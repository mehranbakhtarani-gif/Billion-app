import Peer, { type DataConnection } from 'peerjs';
import { resolveMeshPeerOptions } from './meshTransportConfig';
import {
  MESH_DEVICES,
  type MeshDevicePeerId,
  type MeshSyncEventLog,
  type MeshSyncOutboxItem,
  type MeshAckReceiptQueueItem,
} from './localFolderDexieDb';

// ==================== TYPES ====================

export type PeerLinkStatus = 'connected' | 'connecting' | 'offline' | 'error';

export interface MeshPeerRuntimeState {
  peerId: MeshDevicePeerId;
  shortLabel: string;
  fullLabel: string;
  deviceType: 'laptop' | 'phone';
  status: PeerLinkStatus;
  lastSeenAt: string | null;
  lastSyncedAt: string | null;
  lastError: string | null;
}

export interface MeshRelayEnvelope {
  operationId: string;
  originDeviceId: string;
  payloadHash: string;
  snapshotJson: string;
  deliveredToPeers: string[];
  requiredPeers: string[];
  createdAt: string;
  summary: string;
}

export function groupAckRoutesByOrigin(
  routes: Array<{ operationId: string; originPeerId: MeshDevicePeerId }>,
  currentPeerId: MeshDevicePeerId,
  relayPath: MeshDevicePeerId[]
): Map<MeshDevicePeerId, Array<{ operationId: string; originPeerId: MeshDevicePeerId }>> {
  const grouped = new Map<MeshDevicePeerId, Array<{ operationId: string; originPeerId: MeshDevicePeerId }>>();
  const visited = new Set(relayPath);
  for (const route of routes) {
    if (route.originPeerId === currentPeerId || visited.has(route.originPeerId)) continue;
    const existing = grouped.get(route.originPeerId) || [];
    existing.push(route);
    grouped.set(route.originPeerId, existing);
  }
  return grouped;
}

export interface MeshBatchConfig {
  /** Quiet window (ms) to coalesce consecutive small updates into a single version-vector exchange */
  batchWindowMs: number;
  /** Flush immediately once this many small updates accumulate in the current batch */
  maxBatchSize: number;
  /** Maximum delay (ms) from first queued update before forcing a flush during sustained bursts */
  maxBatchDelayMs: number;
  /** Minimum interval (ms) between duplicate mesh:hello messages with identical hash to the same peer */
  helloMinIntervalMs: number;
}

export const DEFAULT_MESH_BATCH_CONFIG: MeshBatchConfig = {
  batchWindowMs: 3500,
  maxBatchSize: 5,
  maxBatchDelayMs: 10000,
  helloMinIntervalMs: 1500,
};

export interface BatchedUpdateFlushPayload {
  batchedCount: number;
  operationIds: string[];
}

/**
 * Pure adaptive update coalescer that batches rapid small transaction mutations
 * into fewer version-vector exchanges while bounding maximum latency.
 */
export class MeshUpdateBatcher {
  private readonly config: MeshBatchConfig;
  private readonly onFlush: (payload: BatchedUpdateFlushPayload) => void | Promise<void>;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private maxDelayTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingOpIds = new Set<string>();
  private pendingCount = 0;
  private disposed = false;

  constructor(
    onFlush: (payload: BatchedUpdateFlushPayload) => void | Promise<void>,
    config?: Partial<MeshBatchConfig>
  ) {
    this.onFlush = onFlush;
    this.config = { ...DEFAULT_MESH_BATCH_CONFIG, ...(config || {}) };
  }

  public enqueue(operationId?: string): void {
    if (this.disposed) return;
    this.pendingCount += 1;
    if (operationId) {
      this.pendingOpIds.add(operationId);
    }

    if (this.pendingCount >= this.config.maxBatchSize) {
      void this.flushNow();
      return;
    }

    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      void this.flushNow();
    }, this.config.batchWindowMs);

    if (this.maxDelayTimer === null) {
      this.maxDelayTimer = setTimeout(() => {
        void this.flushNow();
      }, this.config.maxBatchDelayMs);
    }
  }

  public flushNow(): BatchedUpdateFlushPayload | null {
    this.clearTimers();
    if (this.disposed || this.pendingCount === 0) return null;
    const payload: BatchedUpdateFlushPayload = {
      batchedCount: this.pendingCount,
      operationIds: Array.from(this.pendingOpIds),
    };
    this.pendingCount = 0;
    this.pendingOpIds.clear();
    void this.onFlush(payload);
    return payload;
  }

  public getPendingCount(): number {
    return this.pendingCount;
  }

  public clear(): void {
    this.clearTimers();
    this.pendingCount = 0;
    this.pendingOpIds.clear();
  }

  public dispose(): void {
    this.disposed = true;
    this.clear();
  }

  private clearTimers(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.maxDelayTimer !== null) {
      clearTimeout(this.maxDelayTimer);
      this.maxDelayTimer = null;
    }
  }
}

/**
 * Compacts relay envelopes for a specific remote peer:
 * - Excludes envelopes already delivered to that peer.
 * - Strips redundant full snapshotJson copies when the main payloadHash or a newer envelope
 *   from the same origin already carries that state, keeping only operation metadata for ACKs & relay tracking.
 */
export function compactRelayEnvelopesForPeer(
  envelopes: MeshRelayEnvelope[],
  targetPeerId: MeshDevicePeerId,
  mainPayloadHash: string
): MeshRelayEnvelope[] {
  const undelivered = envelopes.filter(
    (env) => !(env.deliveredToPeers || []).includes(targetPeerId)
  );
  if (undelivered.length === 0) return [];

  // Track the single newest envelope per originDeviceId that still needs an explicit snapshotJson
  const newestIndexByOrigin = new Map<string, number>();
  for (let i = 0; i < undelivered.length; i++) {
    const env = undelivered[i];
    const prevIdx = newestIndexByOrigin.get(env.originDeviceId);
    if (prevIdx === undefined) {
      newestIndexByOrigin.set(env.originDeviceId, i);
    } else if ((env.createdAt || '') > (undelivered[prevIdx].createdAt || '')) {
      newestIndexByOrigin.set(env.originDeviceId, i);
    }
  }

  return undelivered.map((env, idx) => {
    const isNewestForOrigin = newestIndexByOrigin.get(env.originDeviceId) === idx;
    const coveredByMainSnapshot = env.payloadHash === mainPayloadHash;
    // Only keep snapshotJson if this is the newest envelope for a different origin AND not already identical to main payload
    const keepSnapshot = isNewestForOrigin && !coveredByMainSnapshot;
    return {
      ...env,
      snapshotJson: keepSnapshot ? env.snapshotJson : '',
    };
  });
}

export interface VectorExchangeDecision {
  inSync: boolean;
  shouldRequestRemoteState: boolean;
  shouldSendLocalState: boolean;
}

/**
 * Deterministic handshake evaluator that prevents redundant bidirectional full-state pushes
 * when two peers exchange version vectors (`mesh:hello`).
 */
export function evaluateVectorExchangeDecision(params: {
  localClock: Record<string, number>;
  remoteClock: Record<string, number>;
  localHash: string;
  remoteHash: string;
  localPeerId: MeshDevicePeerId;
  remotePeerId: MeshDevicePeerId;
  remotePendingRelayIds: string[];
  localPendingRelayCountForRemote: number;
}): VectorExchangeDecision {
  const {
    localClock,
    remoteClock,
    localHash,
    remoteHash,
    localPeerId,
    remotePeerId,
    remotePendingRelayIds,
    localPendingRelayCountForRemote,
  } = params;

  const allKeys = new Set([
    ...Object.keys(localClock || {}),
    ...Object.keys(remoteClock || {}),
  ]);

  let remoteStrictlyNewer = false;
  let localStrictlyNewer = false;

  for (const key of allKeys) {
    const lv = Number(localClock?.[key] || 0);
    const rv = Number(remoteClock?.[key] || 0);
    if (rv > lv) remoteStrictlyNewer = true;
    if (lv > rv) localStrictlyNewer = true;
  }

  const hashesDiffer = Boolean(localHash && remoteHash && localHash !== remoteHash);
  const remoteHasRelays = remotePendingRelayIds.length > 0;
  const localHasRelays = localPendingRelayCountForRemote > 0;

  if (!hashesDiffer && !remoteStrictlyNewer && !localStrictlyNewer && !remoteHasRelays && !localHasRelays) {
    return { inSync: true, shouldRequestRemoteState: false, shouldSendLocalState: false };
  }

  // If hashes differ with equal clocks, use deterministic peerId tie-break to avoid double-pushing simultaneously
  const tieBreakLocalInitiates =
    hashesDiffer && !remoteStrictlyNewer && !localStrictlyNewer && localPeerId < remotePeerId;
  const tieBreakRemoteInitiates =
    hashesDiffer && !remoteStrictlyNewer && !localStrictlyNewer && remotePeerId < localPeerId;

  return {
    inSync: false,
    shouldRequestRemoteState: remoteStrictlyNewer || remoteHasRelays || tieBreakRemoteInitiates,
    shouldSendLocalState: localStrictlyNewer || localHasRelays || tieBreakLocalInitiates,
  };
}

export interface MeshEnvelopeSecurityFields {
  /** Cryptographic random per-message nonce (128-bit hex) preventing replay attacks */
  nonce: string;
  /** Unix epoch milliseconds when the message was signed (enforces ±5 min freshness window) */
  sentAtMs: number;
  /** Keyed 256-bit MAC authenticating header + payload + nonce + timestamp against forgery/tampering */
  mac: string;
}

export type MeshWireMessageBody =
  | {
      type: 'mesh:hello';
      fromPeerId: MeshDevicePeerId;
      authTag: string;
      updatedAt: string;
      payloadHash: string;
      vectorClock: Record<string, number>;
      pendingRelayIds: string[];
      batchedCount?: number;
    }
  | {
      type: 'mesh:request_state';
      fromPeerId: MeshDevicePeerId;
      authTag: string;
    }
  | {
      type: 'mesh:state_payload';
      fromPeerId: MeshDevicePeerId;
      authTag: string;
      updatedAt: string;
      payloadHash: string;
      vectorClock: Record<string, number>;
      snapshotJson: string;
      relayEnvelopes: MeshRelayEnvelope[];
      batchedOperationIds?: string[];
    }
  | {
      type: 'mesh:ack';
      fromPeerId: MeshDevicePeerId;
      authTag: string;
      receivedOperationIds: string[];
      payloadHash: string;
      syncedAt: string;
      /** Original device that durably accepted the operation; preserved through ACK relays. */
      acknowledgedByPeerId?: MeshDevicePeerId;
      /** Ordered authenticated relay path; prevents ACK forwarding loops. */
      relayPath?: MeshDevicePeerId[];
      /** Stable receipt ID used for durable hop-by-hop delivery confirmation. */
      receiptId?: string;
      /** Original device for each operation; ACKs route only to these origins. */
      operationOrigins?: Array<{ operationId: string; originPeerId: MeshDevicePeerId }>;
    }
  | {
      type: 'mesh:ack_confirm';
      fromPeerId: MeshDevicePeerId;
      authTag: string;
      receiptId: string;
    };

export type MeshWireMessage = MeshWireMessageBody & MeshEnvelopeSecurityFields;

export const MAX_MESH_CLOCK_SKEW_MS = 5 * 60 * 1000; // ±5 minutes
export const MAX_SEEN_NONCES = 2048; // Hard memory ceiling for replay protection cache
export const MAX_MESH_SNAPSHOT_BYTES = 16 * 1024 * 1024; // 16 MB max snapshot payload per packet

const DEVICE_ROLE_STORAGE_KEY = 'holoo_apex_mesh_device_peer_id_v1';
const MESH_PASSPHRASE_KEY = 'holoo_apex_mesh_passphrase_v1';
const MESH_CLOCK_STORAGE_KEY = 'holoo_apex_mesh_vector_clock_v1';

export function isValidMeshPeerId(val: unknown): val is MeshDevicePeerId {
  return (
    val === 'holoo-mesh-mehran-laptop' ||
    val === 'holoo-mesh-mehran-phone1' ||
    val === 'holoo-mesh-mehran-phone2'
  );
}

export function loadSelectedMeshPeerId(): MeshDevicePeerId | null {
  try {
    const raw = localStorage.getItem(DEVICE_ROLE_STORAGE_KEY);
    return isValidMeshPeerId(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function saveSelectedMeshPeerId(peerId: MeshDevicePeerId): void {
  try {
    localStorage.setItem(DEVICE_ROLE_STORAGE_KEY, peerId);
  } catch {
    // ignore
  }
}

export const LEGACY_INSECURE_MESH_PASSPHRASE = 'holoo-apex-private-mesh';
export const MESH_PROTOCOL_VERSION = 'v3' as const;
export const DEFAULT_MESH_WORKSPACE_ID = 'atlasris_main';
export const MIN_MESH_PASSPHRASE_LENGTH = 12;
export const MIN_MESH_PASSPHRASE_ENTROPY_BITS = 40;

const COMMON_WEAK_MESH_PASSPHRASES = new Set([
  LEGACY_INSECURE_MESH_PASSPHRASE,
  'password',
  'password123',
  'password1234',
  '123456789012',
  '000000000000',
  'qwertyuiop12',
  'admin1234567',
  'letmein12345',
  'holoo1234567',
]);

export class MeshWeakPassphraseError extends Error {
  public readonly code = 'WEAK_MESH_PASSPHRASE' as const;

  constructor(message: string) {
    super(message);
    this.name = 'MeshWeakPassphraseError';
  }
}

/**
 * Estimates effective Shannon entropy (bits) of a passphrase using character frequency distribution.
 */
export function estimatePassphraseEntropyBits(passphrase: string): number {
  const clean = (passphrase || '').trim();
  if (!clean.length) return 0;
  const counts = new Map<string, number>();
  for (const ch of clean) {
    counts.set(ch, (counts.get(ch) || 0) + 1);
  }
  let bitsPerChar = 0;
  const len = clean.length;
  for (const count of counts.values()) {
    const p = count / len;
    bitsPerChar -= p * Math.log2(p);
  }
  return bitsPerChar * len;
}

/**
 * Evaluates whether a P2P mesh pairing passphrase fails minimum cryptographic strength rules:
 * - Minimum length: 12 characters
 * - Rejects legacy public literal and common weak passwords
 * - Requires at least 6 unique characters (blocks repeated characters like "aaaaaaaaaaaa")
 * - Requires >= 2 character classes (lower/upper/digit/symbol) unless length >= 20
 * - Requires >= 40 bits of Shannon character-distribution entropy
 */
export function isWeakMeshPassphrase(passphrase: string): boolean {
  const clean = (passphrase || '').trim();
  if (clean.length < MIN_MESH_PASSPHRASE_LENGTH) return true;
  if (COMMON_WEAK_MESH_PASSPHRASES.has(clean.toLowerCase())) return true;
  if (new Set(clean).size < 6) return true;
  let classes = 0;
  if (/[a-z]/.test(clean)) classes += 1;
  if (/[A-Z]/.test(clean)) classes += 1;
  if (/[0-9]/.test(clean)) classes += 1;
  if (/[^A-Za-z0-9]/.test(clean)) classes += 1;
  if (classes < 2 && clean.length < 20) return true;
  if (estimatePassphraseEntropyBits(clean) < MIN_MESH_PASSPHRASE_ENTROPY_BITS) return true;
  return false;
}

/**
 * Fail-closed passphrase strength assertion called before any P2P key derivation or persistence.
 */
export function assertStrongMeshPassphrase(passphrase: string): string {
  const clean = typeof passphrase === 'string' ? passphrase.trim() : '';
  if (isWeakMeshPassphrase(clean)) {
    throw new MeshWeakPassphraseError(
      `WEAK_MESH_PASSPHRASE: کلید امنیتی شبکه همتا باید حداقل ${MIN_MESH_PASSPHRASE_LENGTH} کاراکتر، دارای تنوع کافی کاراکتر و آنتروپی معتبر باشد.`
    );
  }
  return clean;
}

export function normalizeMeshWorkspaceId(workspaceId?: string): string {
  const clean = (workspaceId ?? DEFAULT_MESH_WORKSPACE_ID).trim();
  if (!/^[A-Za-z0-9_-]{3,48}$/.test(clean)) {
    throw new Error('INVALID_MESH_WORKSPACE_ID: شناسه فضای کاری برای جداسازی کلیدهای P2P معتبر نیست.');
  }
  return clean;
}

/**
 * Generates a 128-bit cryptographically random pairing passphrase strictly via WebCrypto CSPRNG.
 * Fails closed when `crypto.getRandomValues` is unavailable (zero non-crypto fallback).
 */
export function generateSecureMeshPassphrase(): string {
  if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `hx-${hex.slice(0, 8)}-${hex.slice(8, 16)}-${hex.slice(16, 24)}-${hex.slice(24, 32)}`;
  }
  throw new Error('P2P_AUTH_CRYPTO_UNAVAILABLE: WebCrypto getRandomValues unavailable for secure passphrase generation');
}

export function loadMeshPassphrase(): string {
  try {
    const raw = localStorage.getItem(MESH_PASSPHRASE_KEY);
    if (raw && !isWeakMeshPassphrase(raw)) {
      return raw.trim();
    }
    // Auto-generate and persist a unique per-workspace cryptographic pairing passphrase
    // instead of falling back to a hardcoded public literal or weak legacy passphrase.
    const generated = generateSecureMeshPassphrase();
    localStorage.setItem(MESH_PASSPHRASE_KEY, generated);
    return generated;
  } catch {
    return generateSecureMeshPassphrase();
  }
}

export function saveMeshPassphrase(passphrase: string): void {
  const clean = assertStrongMeshPassphrase(passphrase);
  try {
    localStorage.setItem(MESH_PASSPHRASE_KEY, clean);
    if (localStorage.getItem(MESH_PASSPHRASE_KEY) !== clean) {
      throw new Error('MESH_PASSPHRASE_PERSISTENCE_FAILED: ذخیره کلید امنیتی شبکه تأیید نشد.');
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'unknown storage error';
    throw new Error(`MESH_PASSPHRASE_PERSISTENCE_FAILED: کلید امنیتی در این دستگاه ذخیره نشد (${detail}). اتصال شبکه تغییر نکرد.`);
  }
}

const MESH_E2EE_PREFIX = 'mesh_e2ee_v1:';

function toBase64Bytes(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function fromBase64Bytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Documented P2P Mesh v3 Cryptographic KDF Parameters:
 * - Stage 1 (Slow Password Stretching): PBKDF2-HMAC-SHA256
 *     * Iterations: 100,000
 *     * Output IKM length: 256 bits
 *     * Salt: UTF-8("holoo-mesh-master-kdf-v3::ws:<workspaceId>") — bound to both protocol version (`v3`) and workspace ID.
 * - Stage 2 (Domain-Separated Subkey Expansion): HKDF-SHA256
 *     * HMAC Salt: UTF-8("holoo-mesh-v3::ws:<workspaceId>::salt:<domain>")
 *     * HMAC Info: UTF-8("holoo-mesh-v3::ws:<workspaceId>::hkdf:<domain>")
 *     * AES-GCM Info: UTF-8("holoo-mesh-v3::ws:<workspaceId>::hkdf:aes-gcm-payload") with per-message 128-bit random HKDF salt + 96-bit IV
 *     * Distinct key domains: `auth-tag`, `envelope-mac`, `direct-hmac`, `aes-gcm-payload`
 */
export const MESH_KDF_PARAMS = {
  protocolVersion: MESH_PROTOCOL_VERSION,
  pbkdf2Hash: 'SHA-256' as const,
  pbkdf2Iterations: 100_000,
  pbkdf2OutputBits: 256,
  hkdfHash: 'SHA-256' as const,
  hmacLengthBits: 256,
  aesKeyLengthBits: 256,
} as const;

const MESH_KEY_CACHE_MAX = 16;

export type MeshHmacDomain = 'auth-tag' | 'envelope-mac' | 'direct-hmac';

function buildMasterPbkdf2Salt(workspaceId: string): Uint8Array {
  return new TextEncoder().encode(`holoo-mesh-master-kdf-${MESH_PROTOCOL_VERSION}::ws:${workspaceId}`);
}

function buildHkdfDomainSalt(workspaceId: string, domain: MeshHmacDomain): Uint8Array {
  return new TextEncoder().encode(`holoo-mesh-${MESH_PROTOCOL_VERSION}::ws:${workspaceId}::salt:${domain}`);
}

function buildHkdfDomainInfo(workspaceId: string, domain: MeshHmacDomain): Uint8Array {
  return new TextEncoder().encode(`holoo-mesh-${MESH_PROTOCOL_VERSION}::ws:${workspaceId}::hkdf:${domain}`);
}

function buildHkdfAesInfo(workspaceId: string): Uint8Array {
  return new TextEncoder().encode(`holoo-mesh-${MESH_PROTOCOL_VERSION}::ws:${workspaceId}::hkdf:aes-gcm-payload`);
}

// Bounded in-memory cache of derived non-extractable HKDF CryptoKeys keyed strictly by
// protocol version + workspaceId + SHA-256(passphrase) + domain. Raw passphrases are never cache keys.
const derivedMeshHmacKeyCache = new Map<string, CryptoKey>();
const derivedMeshMasterKeyCache = new Map<string, CryptoKey>();

async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error('P2P_AUTH_CRYPTO_UNAVAILABLE: WebCrypto subtle API unavailable');
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes as unknown as BufferSource);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function deriveMeshMasterHkdfKey(
  passphrase: string,
  workspaceId = DEFAULT_MESH_WORKSPACE_ID
): Promise<{ cacheId: string; workspaceId: string; hkdfKey: CryptoKey }> {
  const cleanPass = assertStrongMeshPassphrase(passphrase);
  const ws = normalizeMeshWorkspaceId(workspaceId);
  if (!globalThis.crypto?.subtle) {
    throw new Error('P2P_AUTH_CRYPTO_UNAVAILABLE: WebCrypto subtle API unavailable');
  }
  const enc = new TextEncoder();
  const passBytes = enc.encode(cleanPass);
  const passDigest = await sha256HexBytes(passBytes);
  const cacheId = `${MESH_PROTOCOL_VERSION}:${ws}:${passDigest}`;

  const cached = derivedMeshMasterKeyCache.get(cacheId);
  if (cached) {
    return { cacheId, workspaceId: ws, hkdfKey: cached };
  }

  const pbkdf2Key = await globalThis.crypto.subtle.importKey(
    'raw',
    passBytes,
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const masterSalt = buildMasterPbkdf2Salt(ws);
  const masterBits = await globalThis.crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: masterSalt as unknown as BufferSource,
      iterations: MESH_KDF_PARAMS.pbkdf2Iterations,
      hash: MESH_KDF_PARAMS.pbkdf2Hash,
    },
    pbkdf2Key,
    MESH_KDF_PARAMS.pbkdf2OutputBits
  );
  const hkdfKey = await globalThis.crypto.subtle.importKey(
    'raw',
    masterBits,
    'HKDF',
    false,
    ['deriveKey']
  );

  if (derivedMeshMasterKeyCache.size >= MESH_KEY_CACHE_MAX) {
    const oldest = derivedMeshMasterKeyCache.keys().next().value;
    if (oldest !== undefined) derivedMeshMasterKeyCache.delete(oldest);
  }
  derivedMeshMasterKeyCache.set(cacheId, hkdfKey);
  return { cacheId, workspaceId: ws, hkdfKey };
}

/**
 * Derives a workspace-scoped, domain-separated 256-bit HMAC-SHA256 CryptoKey using
 * PBKDF2-SHA256 (100,000 iterations) followed by HKDF-SHA256 expansion.
 */
async function deriveMeshHmacKey(
  passphrase: string,
  domain: MeshHmacDomain,
  workspaceId = DEFAULT_MESH_WORKSPACE_ID
): Promise<CryptoKey> {
  const { cacheId, workspaceId: ws, hkdfKey } = await deriveMeshMasterHkdfKey(passphrase, workspaceId);
  const domainKeyId = `${cacheId}:${domain}`;
  const cached = derivedMeshHmacKeyCache.get(domainKeyId);
  if (cached) {
    return cached;
  }

  const info = buildHkdfDomainInfo(ws, domain);
  const salt = buildHkdfDomainSalt(ws, domain);
  const hmacKey = await globalThis.crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: MESH_KDF_PARAMS.hkdfHash,
      salt: salt as unknown as BufferSource,
      info: info as unknown as BufferSource,
    },
    hkdfKey,
    { name: 'HMAC', hash: 'SHA-256', length: MESH_KDF_PARAMS.hmacLengthBits },
    false,
    ['sign']
  );

  if (derivedMeshHmacKeyCache.size >= MESH_KEY_CACHE_MAX * 3) {
    const oldest = derivedMeshHmacKeyCache.keys().next().value;
    if (oldest !== undefined) derivedMeshHmacKeyCache.delete(oldest);
  }
  derivedMeshHmacKeyCache.set(domainKeyId, hmacKey);
  return hmacKey;
}

async function deriveMeshAesKey(
  passphrase: string,
  salt: Uint8Array,
  workspaceId = DEFAULT_MESH_WORKSPACE_ID
): Promise<CryptoKey> {
  const { workspaceId: ws, hkdfKey } = await deriveMeshMasterHkdfKey(passphrase, workspaceId);
  const info = buildHkdfAesInfo(ws);
  return globalThis.crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: MESH_KDF_PARAMS.hkdfHash,
      salt: salt as unknown as BufferSource,
      info: info as unknown as BufferSource,
    },
    hkdfKey,
    { name: 'AES-GCM', length: MESH_KDF_PARAMS.aesKeyLengthBits },
    false,
    ['encrypt', 'decrypt']
  );
}

/**
 * Computes a workspace-scoped, domain-separated WebCrypto HMAC-SHA256 digest (hex) using
 * PBKDF2-SHA256 (100,000 iterations) + HKDF-SHA256. Never imports a raw passphrase directly.
 */
export async function computeWebCryptoHmacSha256(
  passphrase: string,
  message: string,
  domain: MeshHmacDomain = 'direct-hmac',
  workspaceId = DEFAULT_MESH_WORKSPACE_ID
): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error('P2P_AUTH_CRYPTO_UNAVAILABLE: WebCrypto subtle API unavailable');
  }
  const key = await deriveMeshHmacKey(passphrase, domain, workspaceId);
  const sig = await globalThis.crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Deterministic, unambiguous canonical JSON serializer (RFC 8785-style sorted keys).
 * Prevents delimiter-injection collisions across message fields containing `|`, `,`, `\n`, or `\u001f`.
 */
export function canonicalJsonStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sortedKeys = Object.keys(record)
      .filter((k) => record[k] !== undefined)
      .sort();
    const entries = sortedKeys.map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(record[k])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(String(value));
}

/** Encrypts a P2P mesh snapshot payload end-to-end with AES-256-GCM (PBKDF2+HKDF workspace-scoped domain-separated key derivation) */
export async function encryptMeshPayloadAesGcm(
  passphrase: string,
  plaintext: string,
  workspaceId = DEFAULT_MESH_WORKSPACE_ID
): Promise<string> {
  if (!globalThis.crypto?.subtle || typeof globalThis.crypto.getRandomValues !== 'function') {
    throw new Error('E2EE_CRYPTO_UNAVAILABLE: محیط مرورگر از رمزنگاری AES-256-GCM پشتیبانی نمی‌کند؛ ارسال بدون رمزنگاری مسدود شد.');
  }
  const salt = new Uint8Array(16);
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(salt);
  globalThis.crypto.getRandomValues(iv);
  const key = await deriveMeshAesKey(passphrase, salt, workspaceId);
  const cipherBuf = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(plaintext)
  );
  const combined = new Uint8Array(16 + 12 + cipherBuf.byteLength);
  combined.set(salt, 0);
  combined.set(iv, 16);
  combined.set(new Uint8Array(cipherBuf), 28);
  return `${MESH_E2EE_PREFIX}${toBase64Bytes(combined)}`;
}

/** Decrypts an AES-256-GCM P2P mesh payload; rejects plaintext downgrade and tampered/wrong-passphrase/wrong-workspace ciphertext */
export async function decryptMeshPayloadAesGcm(
  passphrase: string,
  payload: string,
  options?: { allowLegacyPlaintext?: boolean; workspaceId?: string }
): Promise<string> {
  if (!payload.startsWith(MESH_E2EE_PREFIX)) {
    if (options?.allowLegacyPlaintext) {
      return payload;
    }
    throw new Error('E2EE_PLAINTEXT_DOWNGRADE_REJECTED: دریافت بسته رمزنگاری‌نشده در شبکه همتا مسدود شد.');
  }
  if (!globalThis.crypto?.subtle) {
    throw new Error('P2P_AUTH_CRYPTO_UNAVAILABLE: WebCrypto subtle API unavailable to decrypt E2EE P2P payload');
  }
  const raw = fromBase64Bytes(payload.slice(MESH_E2EE_PREFIX.length));
  if (raw.length <= 28) {
    throw new Error('Malformed encrypted P2P payload');
  }
  const salt = new Uint8Array(raw.subarray(0, 16));
  const iv = new Uint8Array(raw.subarray(16, 28));
  const ciphertext = new Uint8Array(raw.subarray(28));
  const key = await deriveMeshAesKey(passphrase, salt, options?.workspaceId ?? DEFAULT_MESH_WORKSPACE_ID);
  const plainBuf = await globalThis.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv },
    key,
    ciphertext
  );
  return new TextDecoder().decode(plainBuf);
}

export function loadVectorClock(): Record<string, number> {
  try {
    const raw = localStorage.getItem(MESH_CLOCK_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, number>) : {};
  } catch {
    return {};
  }
}

export function saveVectorClock(clock: Record<string, number>): void {
  try {
    localStorage.setItem(MESH_CLOCK_STORAGE_KEY, JSON.stringify(clock));
  } catch {
    // ignore
  }
}

export function getOtherMeshPeerIds(myPeerId: MeshDevicePeerId): MeshDevicePeerId[] {
  return MESH_DEVICES.map((d) => d.peerId).filter((id) => id !== myPeerId);
}

async function computeStrictSha256Hex(content: string): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error('P2P_AUTH_CRYPTO_UNAVAILABLE: WebCrypto subtle API unavailable');
  }
  const bytes = new TextEncoder().encode(content);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Cryptographic mesh peer authentication tag derived strictly via workspace-scoped PBKDF2+HKDF
 * domain-separated (`auth-tag`) WebCrypto HMAC-SHA256 over canonical JSON.
 * Legacy raw-key `htag2_*` and non-cryptographic `mtag_*` tags are rejected.
 */
export async function computeMeshAuthTag(
  passphrase: string,
  namespace = 'holoo-mesh-v3',
  workspaceId = DEFAULT_MESH_WORKSPACE_ID
): Promise<string> {
  const ws = normalizeMeshWorkspaceId(workspaceId);
  const canonicalInput = canonicalJsonStringify({
    v: 3,
    kind: 'mesh_auth_tag',
    workspaceId: ws,
    namespace,
  });
  const hmacHex = await computeWebCryptoHmacSha256(passphrase, canonicalInput, 'auth-tag', ws);
  return `htag3_${hmacHex}`;
}

/** Constant-time string equality check to resist timing side-channels on MAC/authTag checks */
function constantTimeEqual(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  let diff = a.length ^ b.length;
  const maxLen = Math.max(a.length, b.length);
  for (let i = 0; i < maxLen; i++) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

/** Generates a 128-bit cryptographically random nonce (hex) for each P2P wire message */
export function generateMeshNonce(): string {
  if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  throw new Error('P2P_AUTH_CRYPTO_UNAVAILABLE: WebCrypto getRandomValues unavailable for nonce generation');
}

function normalizeVectorClock(clock: Record<string, number> | undefined): Record<string, number> {
  if (!clock || typeof clock !== 'object') return {};
  const out: Record<string, number> = {};
  for (const k of Object.keys(clock).sort()) {
    const n = Number(clock[k]);
    out[k] = Number.isFinite(n) ? n : 0;
  }
  return out;
}

async function canonicalizeRelayEnvelopesDigest(
  relays: MeshRelayEnvelope[] | undefined
): Promise<string> {
  if (!Array.isArray(relays) || relays.length === 0) return 'empty';
  const structured = await Promise.all(
    relays.map(async (r) => ({
      operationId: String(r.operationId ?? ''),
      originDeviceId: String(r.originDeviceId ?? ''),
      payloadHash: String(r.payloadHash ?? ''),
      snapshotSha256: await computeStrictSha256Hex(typeof r.snapshotJson === 'string' ? r.snapshotJson : ''),
      deliveredToPeers: Array.isArray(r.deliveredToPeers) ? r.deliveredToPeers.map(String).slice().sort() : [],
      requiredPeers: Array.isArray(r.requiredPeers) ? r.requiredPeers.map(String).slice().sort() : [],
      createdAt: String(r.createdAt ?? ''),
      summary: String(r.summary ?? ''),
    }))
  );
  return computeStrictSha256Hex(canonicalJsonStringify(structured));
}

export type UnsignedMeshWireMessage = MeshWireMessageBody & Omit<MeshEnvelopeSecurityFields, 'mac'>;

/**
 * Computes a domain-separated (`envelope-mac`) PBKDF2+HKDF WebCrypto HMAC-SHA256
 * over an unambiguous canonical JSON representation binding every security-critical
 * field of a MeshWireMessage (nonce, timestamp, peer ID, vector clock, snapshot SHA-256,
 * relay envelopes, and operation IDs). Delimiter injection across fields is impossible.
 */
export async function computeMeshMessageMac(
  passphrase: string,
  msg: UnsignedMeshWireMessage,
  workspaceId = DEFAULT_MESH_WORKSPACE_ID
): Promise<string> {
  const ws = normalizeMeshWorkspaceId(workspaceId);
  let bodyStruct: Record<string, unknown> = {};

  if (msg.type === 'mesh:hello') {
    bodyStruct = {
      updatedAt: msg.updatedAt ?? null,
      payloadHash: msg.payloadHash ?? null,
      vectorClock: normalizeVectorClock(msg.vectorClock),
      pendingRelayIds: Array.isArray(msg.pendingRelayIds) ? msg.pendingRelayIds.map(String) : [],
      batchedCount: msg.batchedCount ?? null,
    };
  } else if (msg.type === 'mesh:request_state') {
    bodyStruct = { request: true };
  } else if (msg.type === 'mesh:state_payload') {
    const snapDigest = await computeStrictSha256Hex(
      typeof msg.snapshotJson === 'string' ? msg.snapshotJson : ''
    );
    const relayDigest = await canonicalizeRelayEnvelopesDigest(msg.relayEnvelopes);
    bodyStruct = {
      updatedAt: msg.updatedAt ?? null,
      payloadHash: msg.payloadHash ?? null,
      vectorClock: normalizeVectorClock(msg.vectorClock),
      snapshotSha256: snapDigest,
      relayDigest,
      batchedOperationIds: Array.isArray(msg.batchedOperationIds)
        ? msg.batchedOperationIds.map(String)
        : [],
    };
  } else if (msg.type === 'mesh:ack') {
    bodyStruct = {
      receivedOperationIds: Array.isArray(msg.receivedOperationIds)
        ? msg.receivedOperationIds.map(String)
        : [],
      payloadHash: msg.payloadHash ?? null,
      syncedAt: msg.syncedAt ?? null,
      // Keep legacy v3 ACK MACs verifiable: only authenticate relay metadata
      // when it is actually present on the wire.
      ...(msg.acknowledgedByPeerId
        ? { acknowledgedByPeerId: msg.acknowledgedByPeerId }
        : {}),
      ...(Array.isArray(msg.relayPath) ? { relayPath: msg.relayPath.map(String) } : {}),
      ...(typeof msg.receiptId === 'string' ? { receiptId: msg.receiptId } : {}),
      ...(Array.isArray(msg.operationOrigins)
        ? { operationOrigins: msg.operationOrigins.map((entry) => ({
            operationId: String(entry.operationId),
            originPeerId: String(entry.originPeerId),
          })) }
        : {}),
    };
  } else if (msg.type === 'mesh:ack_confirm') {
    bodyStruct = { receiptId: msg.receiptId ?? null };
  }

  const envelopeCanonical = canonicalJsonStringify({
    v: 3,
    protocol: 'holoo-mesh-envelope-mac-v3',
    workspaceId: ws,
    type: msg.type,
    fromPeerId: msg.fromPeerId,
    authTag: msg.authTag,
    nonce: msg.nonce,
    sentAtMs: msg.sentAtMs,
    body: bodyStruct,
  });

  const hmacHex = await computeWebCryptoHmacSha256(passphrase, envelopeCanonical, 'envelope-mac', ws);
  return `hmac3_${hmacHex}`;
}

/** Signs an outgoing MeshWireMessageBody with a fresh 128-bit nonce, timestamp, and workspace-scoped WebCrypto HMAC-SHA256 MAC */
export async function signMeshMessageEnvelope<T extends MeshWireMessageBody>(
  passphrase: string,
  body: T,
  nowMs = Date.now(),
  workspaceId = DEFAULT_MESH_WORKSPACE_ID
): Promise<T & MeshEnvelopeSecurityFields> {
  const nonce = generateMeshNonce();
  const sentAtMs = Math.trunc(nowMs);
  const unsigned = {
    ...body,
    nonce,
    sentAtMs,
  };
  const mac = await computeMeshMessageMac(passphrase, unsigned as UnsignedMeshWireMessage, workspaceId);
  return {
    ...unsigned,
    mac,
  };
}

export type MeshVerifyFailureReason =
  | 'invalid_structure'
  | 'invalid_peer'
  | 'auth_tag_mismatch'
  | 'missing_security_fields'
  | 'timestamp_out_of_window'
  | 'replay_detected'
  | 'mac_mismatch'
  | 'payload_too_large';

export type MeshVerifyResult =
  | { ok: true }
  | { ok: false; reason: MeshVerifyFailureReason; detail: string };

/**
 * Bounded-memory replay & timestamp-skew guard for P2P mesh packets.
 * Automatically evicts expired nonces and caps resident entries at `maxEntries`
 * so memory consumption stays strictly bounded even under sustained packet floods.
 */
export class MeshReplayGuard {
  private readonly maxSkewMs: number;
  private readonly maxEntries: number;
  private readonly seenNonces = new Map<string, number>();

  constructor(maxSkewMs = MAX_MESH_CLOCK_SKEW_MS, maxEntries = MAX_SEEN_NONCES) {
    this.maxSkewMs = maxSkewMs;
    this.maxEntries = Math.max(16, maxEntries);
  }

  public pruneExpired(nowMs = Date.now()): void {
    const expiryCutoff = nowMs - this.maxSkewMs;
    for (const [key, ts] of this.seenNonces.entries()) {
      if (ts < expiryCutoff) {
        this.seenNonces.delete(key);
      }
    }
  }

  public checkAndRecord(
    fromPeerId: string,
    nonce: string,
    sentAtMs: number,
    nowMs = Date.now()
  ): MeshVerifyResult {
    if (!Number.isFinite(sentAtMs) || Math.abs(nowMs - sentAtMs) > this.maxSkewMs) {
      return {
        ok: false,
        reason: 'timestamp_out_of_window',
        detail: `Message timestamp drift exceeds ±${Math.round(this.maxSkewMs / 1000)}s window`,
      };
    }

    if (typeof nonce !== 'string' || nonce.length < 16 || nonce.length > 128) {
      return {
        ok: false,
        reason: 'missing_security_fields',
        detail: 'Invalid or missing cryptographic nonce',
      };
    }

    this.pruneExpired(nowMs);
    const cacheKey = `${fromPeerId}:${nonce}`;
    if (this.seenNonces.has(cacheKey)) {
      return {
        ok: false,
        reason: 'replay_detected',
        detail: `Duplicate nonce replay detected from ${fromPeerId}`,
      };
    }

    // Enforce strict upper memory bound by evicting oldest entries first (Map preserves insertion order)
    while (this.seenNonces.size >= this.maxEntries) {
      const oldestKey = this.seenNonces.keys().next().value;
      if (oldestKey === undefined) break;
      this.seenNonces.delete(oldestKey);
    }

    this.seenNonces.set(cacheKey, nowMs);
    return { ok: true };
  }

  public getSize(): number {
    return this.seenNonces.size;
  }

  public clear(): void {
    this.seenNonces.clear();
  }
}

/**
 * Verifies an inbound P2P wire message end-to-end:
 * 1. Allowlisted peer identity & expected sender match
 * 2. Shared passphrase authTag (constant-time)
 * 3. Payload size DoS cap (<= 16 MB)
 * 4. Presence of nonce, timestamp, and MAC
 * 5. Keyed 256-bit MAC integrity check (detects any 1-byte tampering or forgery)
 * 6. Timestamp freshness window (±5 min) + bounded-memory nonce replay check
 *
 * Note: MAC is verified BEFORE recording the nonce so an attacker cannot pollute
 * the replay cache with forged packets.
 */
export async function verifyMeshMessageEnvelope(params: {
  passphrase: string;
  expectedPeerId: MeshDevicePeerId;
  raw: unknown;
  replayGuard: MeshReplayGuard;
  nowMs?: number;
  maxPayloadBytes?: number;
  workspaceId?: string;
}): Promise<MeshVerifyResult> {
  const {
    passphrase,
    expectedPeerId,
    raw,
    replayGuard,
    nowMs = Date.now(),
    maxPayloadBytes = MAX_MESH_SNAPSHOT_BYTES,
    workspaceId = DEFAULT_MESH_WORKSPACE_ID,
  } = params;

  if (!raw || typeof raw !== 'object') {
    return { ok: false, reason: 'invalid_structure', detail: 'Non-object wire payload' };
  }

  const msg = raw as Partial<MeshWireMessage>;
  if (!isValidMeshPeerId(msg.fromPeerId) || msg.fromPeerId !== expectedPeerId) {
    return { ok: false, reason: 'invalid_peer', detail: 'Sender peerId is not allowlisted or mismatches connection' };
  }

  const expectedTag = await computeMeshAuthTag(passphrase, 'holoo-mesh-v3', workspaceId);
  if (
    typeof msg.authTag !== 'string' ||
    !msg.authTag.startsWith('htag3_') ||
    !constantTimeEqual(msg.authTag, expectedTag)
  ) {
    return { ok: false, reason: 'auth_tag_mismatch', detail: 'Shared passphrase HKDF-HMAC v3 authTag mismatch' };
  }

  if (
    typeof msg.nonce !== 'string' ||
    typeof msg.sentAtMs !== 'number' ||
    typeof msg.mac !== 'string' ||
    !msg.mac.startsWith('hmac3_')
  ) {
    return {
      ok: false,
      reason: 'missing_security_fields',
      detail: 'Missing nonce, sentAtMs, or HKDF-HMAC-SHA256 MAC v3',
    };
  }

  if (msg.type === 'mesh:ack') {
    const ack = msg as Partial<Extract<MeshWireMessageBody, { type: 'mesh:ack' }>>;
    const acknowledgedBy = ack.acknowledgedByPeerId || ack.fromPeerId;
    const relayPath = Array.isArray(ack.relayPath) ? ack.relayPath : [ack.fromPeerId];
    if (
      !isValidMeshPeerId(acknowledgedBy) ||
      relayPath.length < 1 ||
      relayPath.length > MESH_DEVICES.length ||
      relayPath.some((peerId) => !isValidMeshPeerId(peerId)) ||
      new Set(relayPath).size !== relayPath.length ||
      relayPath[0] !== acknowledgedBy ||
      relayPath[relayPath.length - 1] !== ack.fromPeerId ||
      !Array.isArray(ack.receivedOperationIds) ||
      ack.receivedOperationIds.length > 500 ||
      ack.receivedOperationIds.some((id) => typeof id !== 'string' || id.length < 1 || id.length > 256) ||
      ((ack.receiptId !== undefined || ack.operationOrigins !== undefined) &&
        (typeof ack.receiptId !== 'string' ||
          ack.receiptId.length < 8 ||
          ack.receiptId.length > 128 ||
          !Array.isArray(ack.operationOrigins) ||
          ack.operationOrigins.length !== ack.receivedOperationIds.length ||
          new Set(ack.operationOrigins.map((entry) => entry?.operationId)).size !== ack.operationOrigins.length ||
          ack.operationOrigins.some((entry) =>
            !entry || typeof entry.operationId !== 'string' ||
            !ack.receivedOperationIds?.includes(entry.operationId) ||
            !isValidMeshPeerId(entry.originPeerId)
          )))
    ) {
      return {
        ok: false,
        reason: 'invalid_structure',
        detail: 'Malformed ACK receipt identity, relay path, or operation list',
      };
    }
  }

  if (msg.type === 'mesh:ack_confirm') {
    const confirm = msg as Partial<Extract<MeshWireMessageBody, { type: 'mesh:ack_confirm' }>>;
    if (typeof confirm.receiptId !== 'string' || confirm.receiptId.length < 8 || confirm.receiptId.length > 128) {
      return {
        ok: false,
        reason: 'invalid_structure',
        detail: 'Malformed ACK confirmation receipt ID',
      };
    }
  }

  // Enforce strict memory/DoS cap BEFORE hashing huge strings
  if (msg.type === 'mesh:state_payload') {
    const snapBytes = typeof msg.snapshotJson === 'string' ? msg.snapshotJson.length * 2 : 0;
    const relayBytes = Array.isArray(msg.relayEnvelopes)
      ? msg.relayEnvelopes.reduce((sum, r) => sum + (typeof r?.snapshotJson === 'string' ? r.snapshotJson.length * 2 : 0), 0)
      : 0;
    if (snapBytes + relayBytes > maxPayloadBytes) {
      return {
        ok: false,
        reason: 'payload_too_large',
        detail: `Inbound mesh snapshot exceeds ${Math.round(maxPayloadBytes / (1024 * 1024))}MB safety cap`,
      };
    }
  }

  // Verify timestamp window before heavy MAC hashing if grossly expired/future
  if (!Number.isFinite(msg.sentAtMs) || Math.abs(nowMs - msg.sentAtMs) > MAX_MESH_CLOCK_SKEW_MS) {
    return {
      ok: false,
      reason: 'timestamp_out_of_window',
      detail: 'Message timestamp outside allowed ±5 minute freshness window',
    };
  }

  const expectedMac = await computeMeshMessageMac(passphrase, msg as UnsignedMeshWireMessage, workspaceId);
  if (!constantTimeEqual(msg.mac, expectedMac)) {
    return {
      ok: false,
      reason: 'mac_mismatch',
      detail: 'Message HMAC-SHA256 verification failed (possible forgery or tampering)',
    };
  }

  // Record nonce ONLY after MAC passes to prevent replay-cache pollution
  return replayGuard.checkAndRecord(msg.fromPeerId, msg.nonce, msg.sentAtMs, nowMs);
}

// ==================== PEERJS 3-DEVICE MESH CONTROLLER ====================

export interface MeshSyncCallbacks {
  getLocalSnapshot: () => {
    snapshotJson: string;
    payloadHash: string;
    updatedAt: string;
    vectorClock: Record<string, number>;
  };
  getPendingRelayEnvelopes: () => Promise<MeshRelayEnvelope[]>;
  onRemoteStateReceived: (params: {
    fromPeerId: MeshDevicePeerId;
    snapshotJson: string;
    payloadHash: string;
    vectorClock: Record<string, number>;
    relayEnvelopes: MeshRelayEnvelope[];
    batchedOperationIds?: string[];
  }) => Promise<string[]>;
  onPeerAckReceived: (params: {
    fromPeerId: MeshDevicePeerId;
    receivedOperationIds: string[];
    syncedAt: string;
    acknowledgedByPeerId: MeshDevicePeerId;
  }) => Promise<boolean>;
  persistPendingAckReceipt: (item: MeshAckReceiptQueueItem) => Promise<boolean>;
  listPendingAckReceipts: (targetPeerId: MeshDevicePeerId) => Promise<MeshAckReceiptQueueItem[]>;
  deletePendingAckReceipt: (receiptId: string, targetPeerId: MeshDevicePeerId) => Promise<void>;
  onStatusChange: (peers: MeshPeerRuntimeState[], selfOnline: boolean, selfError: string | null) => void;
  onSyncEvent?: (event: Omit<MeshSyncEventLog, 'id'>) => void;
}

function resolvePeerShortLabel(peerId: string): string {
  const found = MESH_DEVICES.find((d) => d.peerId === peerId);
  return found ? found.shortLabel : peerId;
}

export class HolooPeerMeshManager {
  private peer: Peer | null = null;
  private connections = new Map<MeshDevicePeerId, DataConnection>();
  private peerStates = new Map<MeshDevicePeerId, MeshPeerRuntimeState>();
  private peerLastAckedHash = new Map<MeshDevicePeerId, string>();
  private peerLastHelloSent = new Map<MeshDevicePeerId, { hash: string; sentAt: number }>();
  private peerLastStateSent = new Map<MeshDevicePeerId, { hash: string; sentAt: number }>();
  private myPeerId: MeshDevicePeerId;
  private passphrase: string;
  private workspaceId: string;
  private cachedAuthTag: string | null = null;
  private replayGuard = new MeshReplayGuard();
  private callbacks: MeshSyncCallbacks;
  private batchConfig: MeshBatchConfig;
  private batcher: MeshUpdateBatcher;
  private lastFlushedBatchOpIds: string[] = [];
  private selfOnline = false;
  private selfError: string | null = null;
  private destroyed = false;
  private reconnectTimer: number | null = null;
  private peerReconnectTimers = new Map<MeshDevicePeerId, number>();
  private ackRetryTimers = new Map<MeshDevicePeerId, number>();
  private ackFlushInFlight = new Set<MeshDevicePeerId>();
  private readonly ackRetryIntervalMs = 8_000;

  constructor(
    myPeerId: MeshDevicePeerId,
    passphrase: string,
    callbacks: MeshSyncCallbacks,
    batchConfig?: Partial<MeshBatchConfig> & { workspaceId?: string }
  ) {
    this.myPeerId = myPeerId;
    this.passphrase = passphrase.trim();
    this.workspaceId = normalizeMeshWorkspaceId(batchConfig?.workspaceId);
    this.callbacks = callbacks;
    this.batchConfig = { ...DEFAULT_MESH_BATCH_CONFIG, ...(batchConfig || {}) };
    this.batcher = new MeshUpdateBatcher((batch) => {
      void this.announceBatchedVectorToPeers(batch);
    }, this.batchConfig);

    for (const dev of MESH_DEVICES) {
      if (dev.peerId === myPeerId) continue;
      this.peerStates.set(dev.peerId, {
        ...dev,
        status: 'offline',
        lastSeenAt: null,
        lastSyncedAt: null,
        lastError: null,
      });
    }
  }

  private async getAuthTag(): Promise<string> {
    if (this.cachedAuthTag) return this.cachedAuthTag;
    this.cachedAuthTag = await computeMeshAuthTag(this.passphrase, 'holoo-mesh-v3', this.workspaceId);
    return this.cachedAuthTag;
  }

  public start(): void {
    if (this.destroyed || typeof window === 'undefined') return;
    if (this.peer && !this.peer.destroyed) return;

    this.selfError = null;
    try {
      // Resolve the configured domestic/local signaling endpoint and ICE servers.
      // Empty configuration intentionally retains the legacy public PeerJS fallback.
      const peer = new Peer(this.myPeerId, resolveMeshPeerOptions());

      this.peer = peer;

      peer.on('open', () => {
        if (this.destroyed) return;
        this.selfOnline = true;
        this.selfError = null;
        this.emitStatus();
        this.emitSyncEvent({
          peerId: this.myPeerId,
          eventType: 'connection_open',
          status: 'success',
          direction: 'local',
          summary: `گره P2P دستگاه «${resolvePeerShortLabel(this.myPeerId)}» به شبکه سیگنالینگ متصل شد؛ آغاز اتصال خودکار به ۲ دستگاه دیگر.`,
        });
        // Automatic "On-Open" P2P connect to the other 2 devices
        this.connectToAllPeers();
      });

      peer.on('connection', (conn) => {
        if (this.destroyed) {
          conn.close();
          return;
        }
        const remoteId = conn.peer;
        if (!isValidMeshPeerId(remoteId) || remoteId === this.myPeerId) {
          this.emitSyncEvent({
            peerId: remoteId || 'unknown',
            eventType: 'auth_rejected',
            status: 'failed',
            direction: 'inbound',
            summary: `اتصال ورودی از شناسه غیرمجاز «${remoteId || 'ناشناس'}» مسدود شد.`,
            errorDetail: 'شناسه در فهرست ۳ دستگاه مجاز شبکه نیست.',
          });
          conn.close();
          return;
        }
        this.attachConnection(remoteId, conn);
      });

      peer.on('disconnected', () => {
        if (this.destroyed) return;
        this.selfOnline = false;
        this.emitStatus();
        this.emitSyncEvent({
          peerId: this.myPeerId,
          eventType: 'connection_close',
          status: 'info',
          direction: 'local',
          summary: 'ارتباط با سرور سیگنالینگ PeerJS قطع شد؛ تلاش مجدد خودکار زمان‌بندی گردید.',
        });
        this.scheduleReconnect();
      });

      peer.on('error', (err) => {
        if (this.destroyed) return;
        const errType = (err as { type?: string; message?: string })?.type || 'unknown';
        const errMsg = (err as { message?: string })?.message || '';
        if (errType === 'peer-unavailable') {
          // Normal when one of the other 2 devices is currently asleep/offline
          const targetMatch = errMsg.match(/holoo-mesh-[a-z0-9-]+/i);
          const targetPeer = targetMatch ? targetMatch[0] : 'peer';
          if (isValidMeshPeerId(targetPeer)) this.schedulePeerReconnect(targetPeer);
          else this.schedulePeerReconnect();
          this.emitSyncEvent({
            peerId: targetPeer,
            eventType: 'peer_error',
            status: 'failed',
            direction: 'outbound',
            summary: `دستگاه همتا «${resolvePeerShortLabel(targetPeer)}» در حال حاضر آفلاین یا خاموش است؛ تغییرات در صف sync_outbox برای تحویل بعدی (Mesh Relay) نگهداری می‌شوند.`,
            errorDetail: 'peer-unavailable',
          });
          return;
        }
        if (errType === 'unavailable-id') {
          this.selfError = 'این شناسه دستگاه در تب دیگری باز است.';
        } else if (errType === 'network' || errType === 'server-error' || errType === 'socket-error') {
          this.selfOnline = false;
          this.selfError = 'در انتظار اتصال سیگنالینگ P2P (دستگاه آفلاین است یا اینترنت محدود است).';
          this.scheduleReconnect();
        } else {
          this.selfError = `خطای P2P (${errType})`;
        }
        this.emitSyncEvent({
          peerId: this.myPeerId,
          eventType: 'peer_error',
          status: 'failed',
          direction: 'local',
          summary: this.selfError || `خطای شبکه PeerJS (${errType})`,
          errorDetail: errMsg || errType,
        });
        this.emitStatus();
      });
    } catch (err) {
      this.selfOnline = false;
      this.selfError = 'راه‌اندازی WebRTC P2P در این مرورگر ممکن نشد.';
      this.emitSyncEvent({
        peerId: this.myPeerId,
        eventType: 'peer_error',
        status: 'failed',
        direction: 'local',
        summary: this.selfError,
        errorDetail: err instanceof Error ? err.message : 'WebRTC init error',
      });
      this.emitStatus();
    }
  }

  /**
   * Re-establishes direct data channels when signaling is still healthy but a peer
   * connection itself was lost. This is separate from signaling-server reconnect.
   */
  private schedulePeerReconnect(targetPeerId?: MeshDevicePeerId): void {
    if (this.destroyed) return;
    const targets = targetPeerId ? [targetPeerId] : getOtherMeshPeerIds(this.myPeerId);
    for (const peerId of targets) {
      if (this.peerReconnectTimers.has(peerId)) continue;
      const timer = window.setTimeout(() => {
        this.peerReconnectTimers.delete(peerId);
        if (this.destroyed || !this.selfOnline) return;
        const existing = this.connections.get(peerId);
        if (existing?.open || !this.peer || this.peer.destroyed) return;
        try {
          const conn = this.peer.connect(peerId, { reliable: true, serialization: 'json' });
          this.attachConnection(peerId, conn);
        } catch {
          this.updatePeerState(peerId, { status: 'offline' });
          this.schedulePeerReconnect(peerId);
        }
      }, 8000);
      this.peerReconnectTimers.set(peerId, timer);
    }
  }

  private scheduleReconnect(): void {
    if (this.destroyed || this.reconnectTimer !== null) return;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.destroyed) return;
      if (this.peer && !this.peer.destroyed && this.peer.disconnected) {
        try {
          this.peer.reconnect();
        } catch {
          this.restart();
        }
      } else if (!this.peer || this.peer.destroyed) {
        this.start();
      }
    }, 8000);
  }

  public restart(): void {
    this.stop(false);
    this.destroyed = false;
    this.start();
  }

  public connectToAllPeers(): void {
    if (this.destroyed || !this.peer || this.peer.destroyed || !this.selfOnline) return;
    for (const targetPeerId of getOtherMeshPeerIds(this.myPeerId)) {
      const existing = this.connections.get(targetPeerId);
      if (existing && existing.open) {
        void this.sendHello(existing);
        continue;
      }
      this.updatePeerState(targetPeerId, { status: 'connecting', lastError: null });
      try {
        const conn = this.peer.connect(targetPeerId, {
          reliable: true,
          serialization: 'json',
        });
        this.attachConnection(targetPeerId, conn);
      } catch {
        this.updatePeerState(targetPeerId, { status: 'offline' });
      }
    }
  }

  /**
   * Queues a small local transaction update into the adaptive batcher so rapid bursts
   * coalesce into a single lightweight version-vector (`mesh:hello`) exchange.
   */
  public queueLocalUpdate(operationId?: string): void {
    if (this.destroyed) return;
    this.batcher.enqueue(operationId);
  }

  /**
   * Immediately flushes any buffered transaction updates.
   * When `forceFullBroadcast` is false, sends only a lightweight coalesced version-vector (`mesh:hello`)
   * so peers pull full state only if they are actually behind.
   */
  public async flushBatchedUpdates(forceFullBroadcast = false): Promise<number> {
    if (this.destroyed) return 0;
    const flushed = this.batcher.flushNow();
    if (forceFullBroadcast) {
      return this.broadcastStateToConnectedPeers();
    }
    if (flushed) {
      return this.getConnectedPeerCount();
    }
    return this.announceBatchedVectorToPeers({ batchedCount: 1, operationIds: [] });
  }

  private getConnectedPeerCount(): number {
    let count = 0;
    for (const [, conn] of this.connections.entries()) {
      if (conn.open) count += 1;
    }
    return count;
  }

  private async announceBatchedVectorToPeers(batch: BatchedUpdateFlushPayload): Promise<number> {
    if (this.destroyed) return 0;
    if (batch.operationIds.length > 0) {
      this.lastFlushedBatchOpIds = Array.from(
        new Set([...this.lastFlushedBatchOpIds, ...batch.operationIds])
      ).slice(-40);
    }

    const local = this.callbacks.getLocalSnapshot();
    const pendingRelays = await this.callbacks.getPendingRelayEnvelopes();
    let notified = 0;

    for (const [remotePeerId, conn] of this.connections.entries()) {
      if (!conn.open) continue;
      const compactedRelays = compactRelayEnvelopesForPeer(
        pendingRelays,
        remotePeerId,
        local.payloadHash
      );
      const alreadyAcked =
        this.peerLastAckedHash.get(remotePeerId) === local.payloadHash &&
        compactedRelays.length === 0;
      if (alreadyAcked) continue;

      const sent = await this.sendHello(conn, {
        batchedCount: batch.batchedCount,
        force: batch.batchedCount > 1,
      });
      if (sent) notified += 1;
    }

    if (notified > 0 && batch.batchedCount > 1) {
      this.emitSyncEvent({
        peerId: this.myPeerId,
        eventType: 'vector_hello',
        status: 'success',
        direction: 'outbound',
        summary: `${batch.batchedCount} تغییر کوچک در ۱ تبادل بردار نسخه تجمیع (Batch) و به ${notified} همتا ارسال شد.`,
      });
    }

    return notified;
  }

  public async broadcastStateToConnectedPeers(): Promise<number> {
    if (this.destroyed) return 0;
    this.batcher.clear();
    let sent = 0;
    for (const [, conn] of this.connections.entries()) {
      if (conn.open) {
        const pushed = await this.sendFullState(conn, true);
        if (pushed) sent += 1;
      }
    }
    return sent;
  }

  private attachConnection(remotePeerId: MeshDevicePeerId, conn: DataConnection): void {
    const prev = this.connections.get(remotePeerId);
    if (prev && prev !== conn && prev.open) {
      prev.close();
    }
    this.connections.set(remotePeerId, conn);

    conn.on('open', () => {
      if (this.destroyed) return;
      const peerReconnectTimer = this.peerReconnectTimers.get(remotePeerId);
      if (peerReconnectTimer !== undefined) {
        window.clearTimeout(peerReconnectTimer);
        this.peerReconnectTimers.delete(remotePeerId);
      }
      this.updatePeerState(remotePeerId, {
        status: 'connected',
        lastSeenAt: new Date().toISOString(),
        lastError: null,
      });
      this.emitSyncEvent({
        peerId: remotePeerId,
        eventType: 'connection_open',
        status: 'success',
        direction: 'outbound',
        summary: `کانال مستقیم WebRTC با «${resolvePeerShortLabel(remotePeerId)}» برقرار شد؛ تبادل بردار نسخه آغاز گردید.`,
      });
      void this.sendHello(conn);
      void this.flushPendingAckReceipts(remotePeerId);
    });

    conn.on('data', (raw) => {
      if (this.destroyed) return;
      void this.handleMessage(remotePeerId, conn, raw);
    });

    conn.on('close', () => {
      if (this.connections.get(remotePeerId) === conn) {
        this.connections.delete(remotePeerId);
        this.updatePeerState(remotePeerId, { status: 'offline' });
        this.schedulePeerReconnect(remotePeerId);
        this.emitSyncEvent({
          peerId: remotePeerId,
          eventType: 'connection_close',
          status: 'info',
          direction: 'local',
          summary: `اتصال مستقیم P2P با «${resolvePeerShortLabel(remotePeerId)}» بسته شد.`,
        });
      }
    });

    conn.on('error', (err) => {
      if (this.connections.get(remotePeerId) === conn) {
        this.connections.delete(remotePeerId);
        this.updatePeerState(remotePeerId, {
          status: 'offline',
          lastError: 'دستگاه همتا در دسترس نیست',
        });
        this.schedulePeerReconnect();
        this.emitSyncEvent({
          peerId: remotePeerId,
          eventType: 'peer_error',
          status: 'failed',
          direction: 'outbound',
          summary: `خطا در کانال ارتباطی با «${resolvePeerShortLabel(remotePeerId)}».`,
          errorDetail: err instanceof Error ? err.message : 'DataConnection error',
        });
      }
    });
  }

  private scheduleAckRetry(targetPeerId: MeshDevicePeerId): void {
    if (this.destroyed || this.ackRetryTimers.has(targetPeerId)) return;
    const timer = window.setTimeout(() => {
      this.ackRetryTimers.delete(targetPeerId);
      void this.flushPendingAckReceipts(targetPeerId);
    }, this.ackRetryIntervalMs);
    this.ackRetryTimers.set(targetPeerId, timer);
  }

  private clearAckRetryTimer(targetPeerId: MeshDevicePeerId): void {
    const timer = this.ackRetryTimers.get(targetPeerId);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      this.ackRetryTimers.delete(targetPeerId);
    }
  }

  private async flushPendingAckReceipts(targetPeerId: MeshDevicePeerId): Promise<void> {
    const conn = this.connections.get(targetPeerId);
    if (!conn?.open || this.destroyed || this.ackFlushInFlight.has(targetPeerId)) return;
    this.ackFlushInFlight.add(targetPeerId);
    try {
      const pending = await this.callbacks.listPendingAckReceipts(targetPeerId);
      if (pending.length === 0) {
        this.clearAckRetryTimer(targetPeerId);
        return;
      }

      for (const item of pending) {
        if (!conn.open || this.destroyed) return;
        const authTag = await this.getAuthTag();
        const envelope = await signMeshMessageEnvelope(
          this.passphrase,
          {
            type: 'mesh:ack',
            fromPeerId: this.myPeerId,
            authTag,
            receivedOperationIds: item.receivedOperationIds,
            payloadHash: item.payloadHash,
            syncedAt: item.syncedAt,
            acknowledgedByPeerId: item.acknowledgedByPeerId,
            relayPath: item.relayPath,
            receiptId: item.receiptId,
            operationOrigins: item.operationOrigins,
          },
          Date.now(),
          this.workspaceId
        );
        try {
          if (conn.open) {
            conn.send(envelope);
          }
        } catch {
          // Keep the durable queue entry; reconnect or retry will send it again.
          break;
        }
      }
      if (pending.length > 0 && conn.open) this.scheduleAckRetry(targetPeerId);
    } finally {
      this.ackFlushInFlight.delete(targetPeerId);
    }
  }

  private async queueAckReceipt(item: MeshAckReceiptQueueItem): Promise<boolean> {
    const saved = await this.callbacks.persistPendingAckReceipt(item);
    if (saved) await this.flushPendingAckReceipts(item.targetPeerId);
    return saved;
  }

  private async sendHello(
    conn: DataConnection,
    opts?: { batchedCount?: number; force?: boolean }
  ): Promise<boolean> {
    if (!conn.open) return false;
    const remotePeerId = conn.peer as MeshDevicePeerId;
    const local = this.callbacks.getLocalSnapshot();
    const pendingRelays = await this.callbacks.getPendingRelayEnvelopes();
    const relaysForPeer = compactRelayEnvelopesForPeer(
      pendingRelays,
      remotePeerId,
      local.payloadHash
    );

    const nowMs = Date.now();
    const prevHello = this.peerLastHelloSent.get(remotePeerId);
    if (
      !opts?.force &&
      prevHello &&
      prevHello.hash === local.payloadHash &&
      relaysForPeer.length === 0 &&
      nowMs - prevHello.sentAt < this.batchConfig.helloMinIntervalMs
    ) {
      return false;
    }

    const authTag = await this.getAuthTag();
    const msg = await signMeshMessageEnvelope(
      this.passphrase,
      {
        type: 'mesh:hello',
        fromPeerId: this.myPeerId,
        authTag,
        updatedAt: local.updatedAt,
        payloadHash: local.payloadHash,
        vectorClock: local.vectorClock,
        pendingRelayIds: relaysForPeer.map((r) => r.operationId),
        batchedCount: opts?.batchedCount && opts.batchedCount > 1 ? opts.batchedCount : undefined,
      },
      Date.now(),
      this.workspaceId
    );
    if (!conn.open) return false;
    try {
      conn.send(msg);
      this.peerLastHelloSent.set(remotePeerId, { hash: local.payloadHash, sentAt: nowMs });
      return true;
    } catch (err) {
      this.emitSyncEvent({
        peerId: conn.peer,
        eventType: 'vector_hello',
        status: 'failed',
        direction: 'outbound',
        summary: `ارسال بردار نسخه به «${resolvePeerShortLabel(conn.peer)}» ناموفق بود.`,
        errorDetail: err instanceof Error ? err.message : 'send failed',
      });
      return false;
    }
  }

  private async sendFullState(conn: DataConnection, force = false): Promise<boolean> {
    if (!conn.open) return false;
    const remotePeerId = conn.peer as MeshDevicePeerId;
    const local = this.callbacks.getLocalSnapshot();
    const allPendingRelays = await this.callbacks.getPendingRelayEnvelopes();
    const relayEnvelopes = compactRelayEnvelopesForPeer(
      allPendingRelays,
      remotePeerId,
      local.payloadHash
    );

    const nowMs = Date.now();
    const prevSent = this.peerLastStateSent.get(remotePeerId);
    if (
      !force &&
      prevSent &&
      prevSent.hash === local.payloadHash &&
      relayEnvelopes.length === 0 &&
      nowMs - prevSent.sentAt < this.batchConfig.helloMinIntervalMs
    ) {
      return false;
    }

    const batchedOpIds = Array.from(
      new Set([
        ...this.lastFlushedBatchOpIds,
        ...relayEnvelopes.map((r) => r.operationId),
      ])
    );

    const wireSnapshotJson = await encryptMeshPayloadAesGcm(this.passphrase, local.snapshotJson, this.workspaceId);
    // Relay snapshots can contain the same sensitive accounting data as the primary
    // snapshot. Encrypt each non-empty relay payload independently before it enters
    // the signed wire envelope; an HMAC provides integrity, not confidentiality.
    const wireRelayEnvelopes = await encryptMeshRelayEnvelopes(
      this.passphrase,
      relayEnvelopes,
      this.workspaceId
    );
    const authTag = await this.getAuthTag();
    const msg = await signMeshMessageEnvelope(
      this.passphrase,
      {
        type: 'mesh:state_payload',
        fromPeerId: this.myPeerId,
        authTag,
        updatedAt: local.updatedAt,
        payloadHash: local.payloadHash,
        vectorClock: local.vectorClock,
        snapshotJson: wireSnapshotJson,
        relayEnvelopes: wireRelayEnvelopes,
        batchedOperationIds: batchedOpIds.length > 0 ? batchedOpIds : undefined,
      },
      Date.now(),
      this.workspaceId
    );
    if (!conn.open) return false;
    try {
      conn.send(msg);
      this.peerLastStateSent.set(remotePeerId, { hash: local.payloadHash, sentAt: nowMs });
      this.emitSyncEvent({
        peerId: conn.peer,
        eventType: relayEnvelopes.length > 0 ? 'relay_forwarded' : 'state_push',
        status: 'success',
        direction: 'outbound',
        summary:
          relayEnvelopes.length > 0
            ? `بسته وضعیت بهینه‌شده + ${relayEnvelopes.length} عملیات رله صف (Mesh Relay) به «${resolvePeerShortLabel(conn.peer)}» ارسال شد.`
            : `بسته وضعیت پایگاه داده (${batchedOpIds.length > 1 ? `${batchedOpIds.length} تغییر تجمیع‌شده` : 'نسخه جدید'}) به «${resolvePeerShortLabel(conn.peer)}» ارسال شد.`,
      });
      return true;
    } catch (err) {
      this.emitSyncEvent({
        peerId: conn.peer,
        eventType: 'state_push',
        status: 'failed',
        direction: 'outbound',
        summary: `ارسال بسته وضعیت به «${resolvePeerShortLabel(conn.peer)}» با خطا متوقف شد.`,
        errorDetail: err instanceof Error ? err.message : 'send state failed',
      });
      return false;
    }
  }

  private async handleMessage(
    remotePeerId: MeshDevicePeerId,
    conn: DataConnection,
    raw: unknown
  ): Promise<void> {
    if (!raw || typeof raw !== 'object') return;

    // Strict cryptographic envelope check: allowlist + workspace-scoped HMAC-SHA256 passphrase tag & MAC + ±5m window + nonce replay guard + size cap
    const verification = await verifyMeshMessageEnvelope({
      passphrase: this.passphrase,
      expectedPeerId: remotePeerId,
      raw,
      replayGuard: this.replayGuard,
      workspaceId: this.workspaceId,
    });

    if (!verification.ok) {
      const errorLabel =
        verification.reason === 'replay_detected'
          ? 'بسته تکراری (Replay) مسدود شد'
          : verification.reason === 'timestamp_out_of_window'
            ? 'اختلاف ساعت دستگاه بیش از ۵ دقیقه است'
            : verification.reason === 'mac_mismatch'
              ? 'امضای دیجیتال پیام نامعتبر یا دستکاری‌شده است'
              : verification.reason === 'payload_too_large'
                ? 'حجم بسته دریافتی بیش از حد مجاز امنیتی است'
                : 'کلید امنیتی شبکه ۳ دستگاه مطابقت ندارد';
      this.updatePeerState(remotePeerId, {
        status: 'error',
        lastError: errorLabel,
      });
      this.emitSyncEvent({
        peerId: remotePeerId,
        eventType: 'auth_rejected',
        status: 'failed',
        direction: 'inbound',
        summary: `بسته ورودی از «${resolvePeerShortLabel(remotePeerId)}» به دلیل «${errorLabel}» مسدود شد.`,
        errorDetail: `${verification.reason}: ${verification.detail}`,
      });
      conn.close();
      return;
    }

    const msg = raw as MeshWireMessage;

    const nowIso = new Date().toISOString();
    this.updatePeerState(remotePeerId, { status: 'connected', lastSeenAt: nowIso, lastError: null });

    if (msg.type === 'mesh:hello') {
      const local = this.callbacks.getLocalSnapshot();
      const pendingRelays = await this.callbacks.getPendingRelayEnvelopes();
      const localRelaysForRemote = compactRelayEnvelopesForPeer(
        pendingRelays,
        remotePeerId,
        local.payloadHash
      );

      const decision = evaluateVectorExchangeDecision({
        localClock: local.vectorClock,
        remoteClock: msg.vectorClock || {},
        localHash: local.payloadHash,
        remoteHash: msg.payloadHash,
        localPeerId: this.myPeerId,
        remotePeerId,
        remotePendingRelayIds: Array.isArray(msg.pendingRelayIds) ? msg.pendingRelayIds : [],
        localPendingRelayCountForRemote: localRelaysForRemote.length,
      });

      const batchNote =
        msg.batchedCount && msg.batchedCount > 1
          ? ` (تجمیع ${msg.batchedCount} تغییر)`
          : '';

      this.emitSyncEvent({
        peerId: remotePeerId,
        eventType: 'vector_hello',
        status: 'success',
        direction: 'inbound',
        remoteVectorClock: msg.vectorClock || {},
        summary: decision.inSync
          ? `تبادل بردار نسخه با «${resolvePeerShortLabel(remotePeerId)}»${batchNote} موفق بود — هر دو دستگاه کاملاً همگام هستند (بدون ارسال داده اضافی).`
          : `تبادل بردار نسخه با «${resolvePeerShortLabel(remotePeerId)}»${batchNote} انجام شد — تفاوت نسخه شناسایی و همگام‌سازی هدفمند آغاز گردید.`,
      });

      if (decision.inSync) {
        this.peerLastAckedHash.set(remotePeerId, local.payloadHash);
        this.updatePeerState(remotePeerId, { lastSyncedAt: nowIso });
        return;
      }

      if (decision.shouldRequestRemoteState && conn.open) {
        const authTag = await this.getAuthTag();
        const reqEnvelope = await signMeshMessageEnvelope(
          this.passphrase,
          {
            type: 'mesh:request_state',
            fromPeerId: this.myPeerId,
            authTag,
          },
          Date.now(),
          this.workspaceId
        );
        if (conn.open) {
          conn.send(reqEnvelope);
        }
      }

      if (decision.shouldSendLocalState) {
        await this.sendFullState(conn);
      }
      return;
    }

    if (msg.type === 'mesh:request_state') {
      await this.sendFullState(conn, true);
      return;
    }

    if (msg.type === 'mesh:state_payload') {
      try {
        const plainSnapshotJson = await decryptMeshPayloadAesGcm(this.passphrase, msg.snapshotJson, {
          workspaceId: this.workspaceId,
        });
        const plainRelayEnvelopes = await decryptMeshRelayEnvelopes(
          this.passphrase,
          Array.isArray(msg.relayEnvelopes) ? msg.relayEnvelopes : [],
          this.workspaceId
        );
        const receivedOpIds = await this.callbacks.onRemoteStateReceived({
          fromPeerId: remotePeerId,
          snapshotJson: plainSnapshotJson,
          payloadHash: msg.payloadHash,
          vectorClock: msg.vectorClock || {},
          relayEnvelopes: plainRelayEnvelopes,
          batchedOperationIds: Array.isArray(msg.batchedOperationIds)
            ? msg.batchedOperationIds
            : undefined,
        });
        this.peerLastAckedHash.set(remotePeerId, msg.payloadHash);
        this.updatePeerState(remotePeerId, { lastSyncedAt: nowIso });
        if (receivedOpIds.length > 0) {
          const originByOperation = new Map<string, MeshDevicePeerId>();
          for (const operationId of receivedOpIds) {
            const relay = (Array.isArray(msg.relayEnvelopes) ? msg.relayEnvelopes : [])
              .find((entry) => entry.operationId === operationId);
            originByOperation.set(
              operationId,
              relay && isValidMeshPeerId(relay.originDeviceId) ? relay.originDeviceId : remotePeerId
            );
          }
          const receiptId = `ack_${Date.now()}_${Math.random().toString(36).slice(2, 14)}`;
          await this.queueAckReceipt({
            receiptId,
            targetPeerId: remotePeerId,
            acknowledgedByPeerId: this.myPeerId,
            receivedOperationIds: receivedOpIds,
            payloadHash: msg.payloadHash,
            syncedAt: nowIso,
            relayPath: [this.myPeerId],
            operationOrigins: receivedOpIds.map((operationId) => ({
              operationId,
              originPeerId: originByOperation.get(operationId) || remotePeerId,
            })),
            createdAt: nowIso,
          });
        }
      } catch (err) {
        this.emitSyncEvent({
          peerId: remotePeerId,
          eventType: 'state_pull',
          status: 'failed',
          direction: 'inbound',
          remoteVectorClock: msg.vectorClock || {},
          summary: `ادغام بسته دریافتی از «${resolvePeerShortLabel(remotePeerId)}» با خطا مواجه شد.`,
          errorDetail: err instanceof Error ? err.message : 'merge failed',
        });
      }
      return;
    }

    if (msg.type === 'mesh:ack_confirm') {
      await this.callbacks.deletePendingAckReceipt(msg.receiptId, remotePeerId);
      // A receipt may share the same peer queue with other pending confirmations.
      // Re-read the durable queue immediately rather than waiting for the retry tick.
      this.clearAckRetryTimer(remotePeerId);
      void this.flushPendingAckReceipts(remotePeerId);
      return;
    }

    if (msg.type === 'mesh:ack') {
      if (msg.payloadHash) {
        this.peerLastAckedHash.set(remotePeerId, msg.payloadHash);
      }
      this.updatePeerState(remotePeerId, { lastSyncedAt: msg.syncedAt || nowIso });
      const opIds = Array.isArray(msg.receivedOperationIds) ? msg.receivedOperationIds : [];
      if (opIds.length > 0) {
        const ackedSet = new Set(opIds);
        this.lastFlushedBatchOpIds = this.lastFlushedBatchOpIds.filter((id) => !ackedSet.has(id));
      }
      const acknowledgedByPeerId = msg.acknowledgedByPeerId || remotePeerId;
      const localAckPersisted = await this.callbacks.onPeerAckReceived({
        fromPeerId: remotePeerId,
        acknowledgedByPeerId,
        receivedOperationIds: opIds,
        syncedAt: msg.syncedAt || nowIso,
      });
      if (!localAckPersisted) {
        // Do not confirm this hop if the local outbox update could not be verified.
        return;
      }

      // Route each receipt only to the actual origin device(s), never broadcast it
      // to unrelated peers (which could incorrectly mark their outbox as delivered).
      if (msg.receiptId && Array.isArray(msg.operationOrigins)) {
        const nextPath = Array.from(new Set([
          ...(Array.isArray(msg.relayPath) ? msg.relayPath : [acknowledgedByPeerId]),
          this.myPeerId,
        ]));
        const grouped = groupAckRoutesByOrigin(
          msg.operationOrigins,
          this.myPeerId,
          nextPath
        );
        let forwardingReceiptsPersisted = true;
        for (const [targetPeerId, routes] of grouped.entries()) {
          const saved = await this.queueAckReceipt({
            receiptId: msg.receiptId,
            targetPeerId,
            acknowledgedByPeerId,
            receivedOperationIds: routes.map((route) => route.operationId),
            payloadHash: msg.payloadHash || '',
            syncedAt: msg.syncedAt || nowIso,
            relayPath: nextPath,
            operationOrigins: routes,
            createdAt: nowIso,
          });
          if (!saved) forwardingReceiptsPersisted = false;
        }
        if (!forwardingReceiptsPersisted) return;

        // Confirm this hop only after local processing and durable forwarding queue writes.
        const authTag = await this.getAuthTag();
        const confirm = await signMeshMessageEnvelope(
          this.passphrase,
          {
            type: 'mesh:ack_confirm',
            fromPeerId: this.myPeerId,
            authTag,
            receiptId: msg.receiptId,
          },
          Date.now(),
          this.workspaceId
        );
        if (conn.open) conn.send(confirm);
      }

      this.emitSyncEvent({
        peerId: remotePeerId,
        eventType: 'ack_received',
        status: 'success',
        direction: 'inbound',
        summary: `تایید تحویل (ACK) از «${resolvePeerShortLabel(remotePeerId)}» دریافت شد (${opIds.length} عملیات).`,
      });
      return;
    }  }

  private emitSyncEvent(
    partial: Omit<MeshSyncEventLog, 'id' | 'eventId' | 'timestamp' | 'peerLabel' | 'localVectorClock'> & {
      localVectorClock?: Record<string, number>;
    }
  ): void {
    if (!this.callbacks.onSyncEvent) return;
    const localClock = partial.localVectorClock || this.callbacks.getLocalSnapshot().vectorClock;
    this.callbacks.onSyncEvent({
      eventId: `mevt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      timestamp: new Date().toISOString(),
      peerLabel: resolvePeerShortLabel(partial.peerId),
      localVectorClock: { ...localClock },
      ...partial,
    });
  }

  private updatePeerState(peerId: MeshDevicePeerId, patch: Partial<MeshPeerRuntimeState>): void {
    const existing = this.peerStates.get(peerId);
    if (!existing) return;
    this.peerStates.set(peerId, { ...existing, ...patch });
    this.emitStatus();
  }

  private emitStatus(): void {
    this.callbacks.onStatusChange(
      Array.from(this.peerStates.values()),
      this.selfOnline,
      this.selfError
    );
  }

  public getPeerStates(): MeshPeerRuntimeState[] {
    return Array.from(this.peerStates.values());
  }

  public stop(markDestroyed = true): void {
    if (markDestroyed) {
      this.destroyed = true;
      this.batcher.dispose();
    } else {
      this.batcher.clear();
    }
    this.peerLastAckedHash.clear();
    this.peerLastHelloSent.clear();
    this.peerLastStateSent.clear();
    this.replayGuard.clear();
    this.lastFlushedBatchOpIds = [];
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    for (const timer of this.peerReconnectTimers.values()) window.clearTimeout(timer);
    this.peerReconnectTimers.clear();
    for (const timer of this.ackRetryTimers.values()) window.clearTimeout(timer);
    this.ackRetryTimers.clear();
    this.ackFlushInFlight.clear();
    for (const [, conn] of this.connections.entries()) {
      try {
        conn.close();
      } catch {
        // ignore
      }
    }
    this.connections.clear();
    if (this.peer) {
      try {
        this.peer.destroy();
      } catch {
        // ignore
      }
      this.peer = null;
    }
    this.selfOnline = false;
  }
}

/** Named alias fulfilling the explicit PeerMeshConnector module specification */
export class PeerMeshConnector extends HolooPeerMeshManager {}

/**
 * Encrypts every non-empty relay snapshot before it is included in a P2P wire packet.
 * Empty snapshots are intentional compacted metadata-only envelopes and remain empty.
 */
export async function encryptMeshRelayEnvelopes(
  passphrase: string,
  envelopes: MeshRelayEnvelope[],
  workspaceId = DEFAULT_MESH_WORKSPACE_ID
): Promise<MeshRelayEnvelope[]> {
  return Promise.all(envelopes.map(async (envelope) => ({
    ...envelope,
    snapshotJson: envelope.snapshotJson
      ? await encryptMeshPayloadAesGcm(passphrase, envelope.snapshotJson, workspaceId)
      : '',
  })));
}

/** Decrypts relay snapshot payloads after the enclosing wire message MAC is verified. */
export async function decryptMeshRelayEnvelopes(
  passphrase: string,
  envelopes: MeshRelayEnvelope[],
  workspaceId = DEFAULT_MESH_WORKSPACE_ID
): Promise<MeshRelayEnvelope[]> {
  return Promise.all(envelopes.map(async (envelope) => ({
    ...envelope,
    snapshotJson: envelope.snapshotJson
      ? await decryptMeshPayloadAesGcm(passphrase, envelope.snapshotJson, { workspaceId })
      : '',
  })));
}

export function buildRelayEnvelopesFromOutbox(
  items: MeshSyncOutboxItem[],
  currentSnapshotJson: string
): MeshRelayEnvelope[] {
  return items
    .filter((item) => item.target === 'p2p_mesh' && item.status !== 'synced')
    .slice(0, 15)
    .map((item) => ({
      operationId: item.operationId,
      originDeviceId: item.originDeviceId,
      payloadHash: item.payloadHash,
      snapshotJson: item.snapshotJson || currentSnapshotJson,
      deliveredToPeers: item.deliveredToPeers || [],
      requiredPeers: item.requiredPeers || [],
      createdAt: item.createdAt,
      summary: item.summary,
    }));
}
