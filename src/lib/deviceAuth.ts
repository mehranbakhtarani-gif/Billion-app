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

// Clearly isolated test-only in-memory secret store (for headless Node unit tests without browser DOM/IndexedDB).
// NEVER used in production browsers (`typeof window !== 'undefined'`) and NEVER reads/writes localStorage.
const testOnlyMemorySecretStore = new Map<string, string>();
let testOnlyMemoryFallbackEnabled = false;

export class DeviceSecureKeystoreError extends Error {
  public readonly code = 'DEVICE_SECURE_KEYSTORE_UNAVAILABLE';

  constructor(message: string) {
    super(message);
    this.name = 'DeviceSecureKeystoreError';
  }
}

function isHeadlessTestRuntime(): boolean {
  return typeof window === 'undefined' && typeof indexedDB === 'undefined';
}

/**
 * Explicitly enables or clears the isolated in-memory secret store strictly for headless Node tests.
 * Fails closed if invoked in a browser runtime.
 */
export function setTestOnlyDeviceSecretFallbackForTests(enabled: boolean): void {
  if (typeof window !== 'undefined') {
    throw new DeviceSecureKeystoreError(
      'حالت حافظه موقت تست در محیط مرورگر قابل فعال‌سازی نیست.'
    );
  }
  testOnlyMemoryFallbackEnabled = Boolean(enabled);
  if (!enabled) {
    testOnlyMemorySecretStore.clear();
  }
}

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

function idbGetAllKeys(db: IDBDatabase): Promise<IDBValidKey[]> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(DEVICE_KEYSTORE_STORE, 'readonly');
      const req = tx.objectStore(DEVICE_KEYSTORE_STORE).getAllKeys();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => resolve([]);
    } catch { resolve([]); }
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
    if (existing !== undefined) {
      // Never replace a previously persisted wrapping key: doing so would make every
      // existing encrypted device secret undecryptable and silently orphan this device.
      if (existing && existing.type === 'secret' && existing.extractable === false) {
        return existing;
      }
      return null;
    }
    const generated = await subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false, // non-extractable: scripts cannot export raw wrapping key material
      ['encrypt', 'decrypt']
    );
    const stored = await idbPut(db, DEVICE_WRAPPING_KEY_ID, generated);
    if (!stored) return null;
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
 * Isolated test-only synchronous secret accessor for headless Node unit tests.
 * Fails closed unless explicitly enabled via `setTestOnlyDeviceSecretFallbackForTests(true)`
 * in a non-browser runtime. Never reads or persists secrets in `localStorage`.
 */
export function getOrCreateTrustedDeviceSecret(workspaceId: string, deviceInstanceId: string): string {
  if (!testOnlyMemoryFallbackEnabled || !isHeadlessTestRuntime()) {
    throw new DeviceSecureKeystoreError(
      'دسترسی مستقیم بدون ذخیره‌ساز امن رمزنگاری‌شده دستگاه (IndexedDB + WebCrypto) در محیط عملیاتی مسدود است.'
    );
  }
  const memKey = `${workspaceId}:${deviceInstanceId}`;
  const existingMem = testOnlyMemorySecretStore.get(memKey);
  if (existingMem && /^[a-f0-9]{64}$/.test(existingMem)) {
    return existingMem;
  }
  const created = generateCryptographicSecretHex();
  testOnlyMemorySecretStore.set(memKey, created);
  return created;
}

/**
 * Retrieves or creates the physical device's local 256-bit cryptographic trust secret,
 * sealed inside IndexedDB (`holoo_apex_device_keystore_v1`) with a non-extractable
 * WebCrypto AES-GCM wrapping key.
 *
 * Fail-Closed Production Policy:
 * If IndexedDB, non-extractable WebCrypto AES-GCM wrapping, or persistent IDB write is
 * unavailable, this function FAILS CLOSED with `DeviceSecureKeystoreError` (`DEVICE_SECURE_KEYSTORE_UNAVAILABLE`)
 * and never falls back to plaintext `localStorage` or unsealed persistence.
 * Legacy plaintext `localStorage` secrets are migrated only after encrypted IDB storage succeeds,
 * then immediately purged from `localStorage`.
 */
export async function getOrCreateProtectedTrustedDeviceSecret(
  workspaceId: string,
  deviceInstanceId: string,
  options?: { allowTestOnlyMemoryFallback?: boolean }
): Promise<string> {
  const idbSecretKey = `secret:${workspaceId}:${deviceInstanceId}`;
  const legacyStorageKey = `${TRUSTED_DEVICE_SECRET_PREFIX}${workspaceId}:${deviceInstanceId}`;

  const db = await openDeviceKeystoreDb();
  const wrappingKey = db ? await getOrCreateNonExtractableWrappingKey(db) : null;

  if (db && wrappingKey) {
    try {
      const existingEnv = await idbGet<EncryptedSecretEnvelope>(db, idbSecretKey);
      if (existingEnv !== undefined) {
        if (!existingEnv || existingEnv.v !== 1 || !existingEnv.ciphertext) {
          throw new DeviceSecureKeystoreError(
            'رکورد کلید امن قبلی دستگاه قابل خواندن نیست؛ برای جلوگیری از قطع دسترسی، هیچ کلید تازه‌ای جایگزین نشد.'
          );
        }
        const unsealed = await unsealSecretWithWrappingKey(wrappingKey, existingEnv);
        if (!unsealed) {
          throw new DeviceSecureKeystoreError(
            'کلید رمزنگاری‌شده قبلی دستگاه بازگشایی نشد؛ داده قبلی حفظ شد و از ساخت کلید جایگزین خودداری شد.'
          );
        }
        purgeLegacyPlaintextSecret(legacyStorageKey);
        return unsealed;
      }

      // Only create a secret when no prior encrypted record exists for this device.
      // Migrate any legacy plaintext secret strictly into sealed AES-GCM IndexedDB and purge localStorage
      const legacySecret = readLegacyPlaintextSecret(legacyStorageKey);
      const targetSecret = legacySecret || generateCryptographicSecretHex();
      const envelope = await sealSecretWithWrappingKey(wrappingKey, targetSecret);
      if (legacySecret) {
        envelope.migratedAt = new Date().toISOString();
      }
      const saved = await idbPut(db, idbSecretKey, envelope);
      if (!saved) {
        throw new DeviceSecureKeystoreError(
          'ذخیره کلید رمزنگاری‌شده دستگاه در IndexedDB ناموفق بود؛ برای حفظ امنیت ورود مسدود شد.'
        );
      }
      purgeLegacyPlaintextSecret(legacyStorageKey);
      return targetSecret;
    } finally {
      try {
        db.close();
      } catch {
        // Ignore close error
      }
    }
  }

  if (db) {
    try {
      db.close();
    } catch {
      // Ignore close error
    }
  }

  // Strictly isolated headless test-only opt-in (never triggered in production or normal browser flows)
  if (options?.allowTestOnlyMemoryFallback === true && testOnlyMemoryFallbackEnabled && isHeadlessTestRuntime()) {
    return getOrCreateTrustedDeviceSecret(workspaceId, deviceInstanceId);
  }

  throw new DeviceSecureKeystoreError(
    'ذخیره‌ساز امن دستگاه (IndexedDB و کلید غیرقابل استخراج WebCrypto AES-GCM) در دسترس نیست؛ برای جلوگیری از ذخیره ناامن کلید، ورود مسدود شد.'
  );
}

/**
 * Read-only discovery of previously sealed device credentials for this workspace.
 * Never creates or overwrites a key.
 */
async function findExistingProtectedTrustedDeviceCredentials(
  workspaceId: string
): Promise<Array<{ deviceInstanceId: string; deviceSecret: string }>> {
  const prefix = `secret:${workspaceId}:`;
  const found = new Map<string, string>();
  const db = await openDeviceKeystoreDb();
  if (db) {
    try {
      const wrappingKey = await idbGet<CryptoKey>(db, DEVICE_WRAPPING_KEY_ID);
      if (wrappingKey && wrappingKey.type === 'secret' && wrappingKey.extractable === false) {
        for (const key of await idbGetAllKeys(db)) {
          if (typeof key !== 'string' || !key.startsWith(prefix)) continue;
          const deviceInstanceId = key.slice(prefix.length);
          if (!/^[A-Za-z0-9_-]{6,64}$/.test(deviceInstanceId)) continue;
          const envelope = await idbGet<EncryptedSecretEnvelope>(db, key);
          if (!envelope || envelope.v !== 1 || !envelope.ciphertext) continue;
          const secret = await unsealSecretWithWrappingKey(wrappingKey, envelope);
          if (secret) found.set(deviceInstanceId, secret);
        }
      }
    } finally {
      try { db.close(); } catch { /* ignore */ }
    }
  }
  try {
    if (typeof localStorage !== 'undefined') {
      const legacyPrefix = `${TRUSTED_DEVICE_SECRET_PREFIX}${workspaceId}:`;
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (!key || !key.startsWith(legacyPrefix)) continue;
        const id = key.slice(legacyPrefix.length);
        if (/^[A-Za-z0-9_-]{6,64}$/.test(id) && !found.has(id)) {
          const secret = readLegacyPlaintextSecret(key);
          if (secret) found.set(id, secret);
        }
      }
    }
  } catch { /* best-effort legacy lookup */ }
  return Array.from(found, ([deviceInstanceId, deviceSecret]) => ({ deviceInstanceId, deviceSecret }));
}

async function requestTrustedDeviceSession(
  apiUrl: string, workspaceId: string, label: HolooDeviceLabel,
  deviceInstanceId: string, deviceSecret: string, pin: string, enrollmentCode?: string
): Promise<HolooDeviceSession> {
  const payload: Record<string, string> = { workspaceId, deviceLabel: label, deviceInstanceId, deviceSecret, pin };
  if (enrollmentCode?.trim()) payload.enrollmentGrantToken = enrollmentCode.trim();
  const response = await fetch(apiUrl, {
    method: 'POST', credentials: 'include', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'HolooApex' },
    body: JSON.stringify(payload),
  });
  const data = (await response.json().catch(() => ({}))) as Partial<HolooDeviceSession> & { error?: string; code?: string };
  if (!response.ok) {
    const err = new Error(data.error || `ورود دستگاه ناموفق بود (HTTP ${response.status}).`) as Error & { code?: string };
    err.code = data.code;
    throw err;
  }
  if (!data.workspaceId || !data.deviceId || !data.deviceLabel || !data.expiresAt) {
    throw new Error('پاسخ ورود دستگاه معتبر نیست.');
  }
  return data as HolooDeviceSession;
}

/**
 * Trusted device-selection login (مهران / احسان / مغازه).
 * Routine login requires the selected device plus the shared six-digit PIN. The PIN is
 * sent only in the HTTPS request body and is never persisted; the server/Worker also verifies
 * the protected device secret and issues an HMAC-SHA256 signed HttpOnly `sbd2.` session cookie.
 */
export async function loginWithHolooDevice(
  label: HolooDeviceLabel,
  workspaceId = 'atlasris_main',
  deviceInstanceId: string,
  pin: string,
  enrollmentCode?: string
): Promise<HolooDeviceSession> {
  if (!HOLOO_DEVICE_LABELS.includes(label)) throw new Error('نام دستگاه معتبر نیست (فقط مهران، احسان یا مغازه مجاز است).');
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(deviceInstanceId)) throw new Error('شناسه یکتای این دستگاه معتبر نیست.');
  if (!/^\\d{6}$/.test(pin)) throw new Error('کد ورود باید دقیقاً شش رقم باشد.');
  const apiBase = await resolveSupabaseApiBaseUrl();
  if (apiBase === null) throw new Error('ورود دستگاهی در نسخه بدون سرور فعال نیست.');
  const apiUrl = apiBase ? `${apiBase.replace(/\/$/, '')}/api/supabase/auth/device/login` : '/api/supabase/auth/device/login';

  // Try credentials already sealed in this browser before creating anything new.
  const stored = await findExistingProtectedTrustedDeviceCredentials(workspaceId);
  const candidates = stored.filter((item) => item.deviceInstanceId !== deviceInstanceId);
  const currentStored = stored.find((item) => item.deviceInstanceId === deviceInstanceId);
  if (currentStored) candidates.push(currentStored);
  let lastRecoverableError: (Error & { code?: string }) | null = null;
  for (const candidate of candidates) {
    try {
      const session = await requestTrustedDeviceSession(apiUrl, workspaceId, label, candidate.deviceInstanceId, candidate.deviceSecret, pin);
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('holoo:supabase-device-session'));
      return session;
    } catch (error) {
      const authError = error as Error & { code?: string };
      if (authError.code === 'ENROLLMENT_GRANT_REQUIRED' || authError.code === 'DEVICE_SPOOFING_BLOCKED') {
        lastRecoverableError = authError;
        continue;
      }
      throw error;
    }
  }
  if (candidates.length > 0 && !enrollmentCode) {
    const err = new Error('کلیدهای امن قبلی این مرورگر پیدا شدند، اما هیچ‌کدام با دستگاه ثبت‌شده در سرور تطبیق نکردند. هیچ کلیدی جایگزین یا دستگاهی ثبت نشد.') as Error & { code?: string };
    err.code = lastRecoverableError?.code || 'DEVICE_RECOVERY_NOT_MATCHED';
    throw err;
  }

  // New enrollment only follows the explicit one-time grant flow.
  const deviceSecret = await getOrCreateProtectedTrustedDeviceSecret(workspaceId, deviceInstanceId);
  const session = await requestTrustedDeviceSession(apiUrl, workspaceId, label, deviceInstanceId, deviceSecret, pin, enrollmentCode);
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('holoo:supabase-device-session'));
  return session;
}

export interface HolooEnrollmentGrantResponse {
  ok: true;
  grantId: string;
  workspaceId: string;
  targetLabel: HolooDeviceLabel;
  targetRole: HolooDeviceRole;
  enrollmentGrantToken: string;
  expiresAt: string;
}

/**
 * Admin-only (`مهران`) action to mint a single-use, short-lived enrollment grant
 * token for onboarding `احسان` or `مغازه` (or replacing a revoked physical device).
 */
export async function issueHolooEnrollmentGrant(
  targetLabel: HolooDeviceLabel,
  expiresMinutes = 15
): Promise<HolooEnrollmentGrantResponse> {
  if (!HOLOO_DEVICE_LABELS.includes(targetLabel)) {
    throw new Error('نام دستگاه مقصد معتبر نیست.');
  }
  const apiBase = await resolveSupabaseApiBaseUrl();
  if (apiBase === null) {
    throw new Error('صدور کد ثبت دستگاه در نسخه بدون سرور فعال نیست.');
  }
  const apiUrl = apiBase
    ? `${apiBase.replace(/\/$/, '')}/api/supabase/auth/device/enrollment-grant`
    : '/api/supabase/auth/device/enrollment-grant';

  const response = await fetch(apiUrl, {
    method: 'POST',
    credentials: 'include',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'HolooApex' },
    body: JSON.stringify({ targetLabel, expiresMinutes }),
  });
  const data = (await response.json().catch(() => ({}))) as Partial<HolooEnrollmentGrantResponse> & {
    error?: string;
    code?: string;
  };
  if (!response.ok || !data.ok || !data.enrollmentGrantToken) {
    const err = new Error(data.error || `صدور کد ثبت ناموفق بود (HTTP ${response.status}).`) as Error & {
      code?: string;
    };
    err.code = data.code;
    throw err;
  }
  return data as HolooEnrollmentGrantResponse;
}


export interface HolooTrustedDeviceSummary {
  device_id: string;
  device_label: HolooDeviceLabel;
  role: HolooDeviceRole;
  status: 'active' | 'revoked' | string;
  enrolled_at?: string | null;
  last_seen_at?: string | null;
}

async function trustedDevicesApi(path: string, init?: RequestInit): Promise<Response> {
  const apiBase = await resolveSupabaseApiBaseUrl();
  if (apiBase === null) throw new Error('مدیریت دستگاه‌ها در نسخه بدون سرور فعال نیست.');
  return fetch(`${apiBase.replace(/\/$/, '')}/api/supabase/auth/devices${path}`, {
    ...init,
    credentials: 'include',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'HolooApex',
      ...(init?.headers || {}),
    },
  });
}

export async function fetchHolooTrustedDevices(): Promise<HolooTrustedDeviceSummary[]> {
  const response = await trustedDevicesApi('');
  const data = await response.json().catch(() => ({})) as { devices?: HolooTrustedDeviceSummary[]; error?: string };
  if (!response.ok || !Array.isArray(data.devices)) {
    throw new Error(data.error || `دریافت فهرست دستگاه‌ها ناموفق بود (HTTP ${response.status}).`);
  }
  return data.devices;
}

export async function revokeHolooTrustedDevice(deviceId: string): Promise<void> {
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(deviceId)) throw new Error('شناسه دستگاه معتبر نیست.');
  const apiBase = await resolveSupabaseApiBaseUrl();
  if (apiBase === null) throw new Error('مدیریت دستگاه‌ها در نسخه بدون سرور فعال نیست.');
  const response = await fetch(`${apiBase.replace(/\/$/, '')}/api/supabase/auth/device/revoke`, {
    method: 'POST',
    body: JSON.stringify({ deviceId }),
  });
  const data = await response.json().catch(() => ({})) as { ok?: boolean; error?: string };
  if (!response.ok || !data.ok) {
    throw new Error(data.error || `لغو دسترسی دستگاه ناموفق بود (HTTP ${response.status}).`);
  }
}
