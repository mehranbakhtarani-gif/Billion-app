import { resolveSupabaseApiBaseUrl } from './dualCloudSync';

export const HOLOO_DEVICE_LABELS = ['مهران', 'احسان', 'مغازه'] as const;
export type HolooDeviceLabel = (typeof HOLOO_DEVICE_LABELS)[number];

export type HolooDeviceRole = 'admin' | 'accountant' | 'store_clerk';

export interface HolooDeviceSession {
  workspaceId: string;
  deviceId: string;
  deviceLabel: HolooDeviceLabel;
  role: HolooDeviceRole;
  sessionId?: string;
  expiresAt: string;
  authMode?: 'trusted_device_signed';
}

const TRUSTED_DEVICE_SECRET_PREFIX = 'holoo_trusted_device_secret_v1:';
const DEVICE_KEYSTORE_DB = 'holoo_apex_device_keystore_v1';
const DEVICE_KEYSTORE_STORE = 'keys';
const DEVICE_WRAPPING_KEY_ID = 'device_secret_wrapping_key_v1';

// In-memory fallback for restricted environments (e.g. headless Node tests without IndexedDB)
const memorySecretFallback = new Map<string, string>();

function generateCryptographicSecretHex(): string {
  const bytes = new Uint8Array(32);
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    throw new Error('محیط مرورگر از تولید کلید رمزنگاری امن (Web Crypto) پشتیبانی نمی‌کند.');
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

interface EncryptedSecretEnvelope {
  v: 1;
  iv: Uint8Array;
  ciphertext: ArrayBuffer;
  migratedAt?: string;
}

function openDeviceKeystoreDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DEVICE_KEYSTORE_DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(DEVICE_KEYSTORE_STORE)) {
          db.createObjectStore(DEVICE_KEYSTORE_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function idbGet<T>(db: IDBDatabase, key: string): Promise<T | undefined> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(DEVICE_KEYSTORE_STORE, 'readonly');
      const store = tx.objectStore(DEVICE_KEYSTORE_STORE);
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result as T | undefined);
      req.onerror = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

function idbPut(db: IDBDatabase, key: string, value: unknown): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(DEVICE_KEYSTORE_STORE, 'readwrite');
      const store = tx.objectStore(DEVICE_KEYSTORE_STORE);
      const req = store.put(value, key);
      req.onsuccess = () => resolve(true);
      req.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

async function getOrCreateNonExtractableWrappingKey(db: IDBDatabase): Promise<CryptoKey | null> {
  const subtle = typeof globalThis.crypto !== 'undefined' ? globalThis.crypto.subtle : undefined;
  if (!subtle) return null;
  try {
    const existing = await idbGet<CryptoKey>(db, DEVICE_WRAPPING_KEY_ID);
    if (existing && existing.type === 'secret' && existing.extractable === false) {
      return existing;
    }
    const generated = await subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false, // non-extractable: scripts cannot export raw wrapping key material
      ['encrypt', 'decrypt']
    );
    await idbPut(db, DEVICE_WRAPPING_KEY_ID, generated);
    return generated;
  } catch {
    return null;
  }
}

async function sealSecretWithWrappingKey(
  wrappingKey: CryptoKey,
  secretHex: string
): Promise<EncryptedSecretEnvelope> {
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);
  const encoded = new TextEncoder().encode(secretHex);
  const ciphertext = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    wrappingKey,
    encoded
  );
  return { v: 1, iv, ciphertext };
}

async function unsealSecretWithWrappingKey(
  wrappingKey: CryptoKey,
  envelope: EncryptedSecretEnvelope
): Promise<string | null> {
  try {
    const ivBytes =
      envelope.iv instanceof Uint8Array ? envelope.iv : new Uint8Array(envelope.iv as ArrayLike<number>);
    const ivCopy = new Uint8Array(ivBytes.byteLength);
    ivCopy.set(ivBytes);
    const decrypted = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: ivCopy },
      wrappingKey,
      envelope.ciphertext
    );
    const hex = new TextDecoder().decode(decrypted);
    return /^[a-f0-9]{64}$/.test(hex) ? hex : null;
  } catch {
    return null;
  }
}

function readLegacyPlaintextSecret(storageKey: string): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(storageKey);
    return raw && /^[a-f0-9]{64}$/.test(raw) ? raw : null;
  } catch {
    return null;
  }
}

function purgeLegacyPlaintextSecret(storageKey: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(storageKey);
    }
  } catch {
    // Ignore storage access errors
  }
}

/**
 * Synchronous in-memory accessor (never persists plaintext secrets to localStorage).
 * Prefer `getOrCreateProtectedTrustedDeviceSecret` for durable WebCrypto-encrypted storage.
 */
export function getOrCreateTrustedDeviceSecret(workspaceId: string, deviceInstanceId: string): string {
  const memKey = `${workspaceId}:${deviceInstanceId}`;
  const existingMem = memorySecretFallback.get(memKey);
  if (existingMem && /^[a-f0-9]{64}$/.test(existingMem)) {
    return existingMem;
  }
  const legacyKey = `${TRUSTED_DEVICE_SECRET_PREFIX}${workspaceId}:${deviceInstanceId}`;
  const legacy = readLegacyPlaintextSecret(legacyKey);
  if (legacy) {
    memorySecretFallback.set(memKey, legacy);
    return legacy;
  }
  const created = generateCryptographicSecretHex();
  memorySecretFallback.set(memKey, created);
  return created;
}

/**
 * Retrieves or creates the physical device's local 256-bit cryptographic trust secret,
 * sealed inside IndexedDB (`holoo_apex_device_keystore_v1`) with a non-extractable
 * WebCrypto AES-GCM wrapping key. Any legacy plaintext `localStorage` secret is
 * automatically migrated to encrypted IndexedDB and purged from `localStorage`.
 */
export async function getOrCreateProtectedTrustedDeviceSecret(
  workspaceId: string,
  deviceInstanceId: string
): Promise<string> {
  const memKey = `${workspaceId}:${deviceInstanceId}`;
  const idbSecretKey = `secret:${workspaceId}:${deviceInstanceId}`;
  const legacyStorageKey = `${TRUSTED_DEVICE_SECRET_PREFIX}${workspaceId}:${deviceInstanceId}`;

  const db = await openDeviceKeystoreDb();
  const wrappingKey = db ? await getOrCreateNonExtractableWrappingKey(db) : null;

  if (db && wrappingKey) {
    try {
      const existingEnv = await idbGet<EncryptedSecretEnvelope>(db, idbSecretKey);
      if (existingEnv && existingEnv.v === 1 && existingEnv.ciphertext) {
        const unsealed = await unsealSecretWithWrappingKey(wrappingKey, existingEnv);
        if (unsealed) {
          memorySecretFallback.set(memKey, unsealed);
          purgeLegacyPlaintextSecret(legacyStorageKey);
          return unsealed;
        }
      }

      // Migrate any legacy plaintext secret seamlessly without breaking existing device enrollment
      const legacySecret = readLegacyPlaintextSecret(legacyStorageKey);
      const targetSecret = legacySecret || memorySecretFallback.get(memKey) || generateCryptographicSecretHex();
      const envelope = await sealSecretWithWrappingKey(wrappingKey, targetSecret);
      if (legacySecret) {
        envelope.migratedAt = new Date().toISOString();
      }
      const saved = await idbPut(db, idbSecretKey, envelope);
      if (saved) {
        purgeLegacyPlaintextSecret(legacyStorageKey);
      }
      memorySecretFallback.set(memKey, targetSecret);
      return targetSecret;
    } finally {
      try {
        db.close();
      } catch {
        // Ignore close error
      }
    }
  }

  // Fallback for Node tests or browsers without WebCrypto subtle/IDB
  return getOrCreateTrustedDeviceSecret(workspaceId, deviceInstanceId);
}

/**
 * Trusted device-selection login (مهران / احسان / مغازه).
 * Daily operation requires only tapping the device name (zero password prompt), while the
 * server/Worker verifies the physical device's cryptographic secret hash, applies persistent
 * global rate limiting, and issues an HMAC-SHA256 signed HttpOnly `sbd2.` session cookie.
 */
export async function loginWithHolooDevice(
  label: HolooDeviceLabel,
  workspaceId = 'atlasris_main',
  deviceInstanceId: string,
  enrollmentCode?: string
): Promise<HolooDeviceSession> {
  if (!HOLOO_DEVICE_LABELS.includes(label)) {
    throw new Error('نام دستگاه معتبر نیست (فقط مهران، احسان یا مغازه مجاز است).');
  }
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(deviceInstanceId)) {
    throw new Error('شناسه یکتای این دستگاه معتبر نیست.');
  }
  const apiBase = await resolveSupabaseApiBaseUrl();
  if (apiBase === null) {
    throw new Error('ورود دستگاهی در نسخه بدون سرور فعال نیست.');
  }
  const deviceSecret = await getOrCreateProtectedTrustedDeviceSecret(workspaceId, deviceInstanceId);
  const apiUrl = apiBase
    ? `${apiBase.replace(/\/$/, '')}/api/supabase/auth/device/login`
    : '/api/supabase/auth/device/login';

  const payload: Record<string, string> = {
    workspaceId,
    deviceLabel: label,
    deviceInstanceId,
    deviceSecret,
  };
  if (enrollmentCode && enrollmentCode.trim().length > 0) {
    payload.enrollmentCode = enrollmentCode.trim();
  }

  const response = await fetch(apiUrl, {
    method: 'POST',
    credentials: 'include',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'HolooApex' },
    body: JSON.stringify(payload),
  });
  const data = (await response.json().catch(() => ({}))) as Partial<HolooDeviceSession> & {
    error?: string;
    code?: string;
  };
  if (!response.ok) {
    const err = new Error(data.error || `ورود دستگاه ناموفق بود (HTTP ${response.status}).`) as Error & {
      code?: string;
    };
    err.code = data.code;
    throw err;
  }
  if (!data.workspaceId || !data.deviceId || !data.deviceLabel || !data.expiresAt) {
    throw new Error('پاسخ ورود دستگاه معتبر نیست.');
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('holoo:supabase-device-session'));
  }
  return data as HolooDeviceSession;
}
