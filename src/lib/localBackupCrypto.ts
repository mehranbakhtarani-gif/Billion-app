/**
 * Device-local encryption primitives for local backup artifacts.
 *
 * Rolling and pre-update safety backup stores use these primitives through
 * versioned encrypted envelopes. The device key is non-extractable and stored
 * separately from backup records; this is not protection against active same-origin
 * script execution or a compromised browser profile.
 */

const KEY_DB_NAME = 'billion_local_backup_crypto_v1';
const KEY_DB_VERSION = 1;
const KEY_STORE = 'deviceKeys';
const DEVICE_KEY_RECORD_ID = 'local-backup-device-key-v1';
const ENVELOPE_FORMAT = 'billion-local-backup-encrypted';
const ENVELOPE_VERSION = 1;
const ALGORITHM = 'AES-256-GCM';

export type LocalBackupRecordType = 'rolling_snapshot' | 'safety_snapshot';

export interface LocalBackupCryptoContext {
  recordId: string;
  recordType: LocalBackupRecordType;
  schemaVersion: number;
  createdAt: string;
}

interface DeviceKeyRecord {
  id: typeof DEVICE_KEY_RECORD_ID;
  keyId: string;
  key: CryptoKey;
  createdAt: string;
}

interface LocalBackupEncryptedEnvelope {
  format: typeof ENVELOPE_FORMAT;
  version: typeof ENVELOPE_VERSION;
  algorithm: typeof ALGORITHM;
  keyId: string;
  context: LocalBackupCryptoContext;
  iv: string;
  ciphertext: string;
}

function ensureCrypto(): Crypto {
  if (!globalThis.crypto?.subtle || !globalThis.crypto.getRandomValues) {
    throw new Error('رمزنگاری پشتیبان محلی در این مرورگر در دسترس نیست.');
  }
  return globalThis.crypto;
}

function validateContext(context: LocalBackupCryptoContext): void {
  if (
    !context ||
    typeof context.recordId !== 'string' ||
    context.recordId.length < 1 ||
    context.recordId.length > 256 ||
    (context.recordType !== 'rolling_snapshot' && context.recordType !== 'safety_snapshot') ||
    !Number.isSafeInteger(context.schemaVersion) ||
    context.schemaVersion < 1 ||
    typeof context.createdAt !== 'string' ||
    !Number.isFinite(Date.parse(context.createdAt))
  ) {
    throw new Error('زمینه رمزنگاری پشتیبان محلی نامعتبر است.');
  }
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer as ArrayBuffer;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error('Invalid base64 value.');
  }
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function additionalData(context: LocalBackupCryptoContext): Uint8Array {
  validateContext(context);
  return new TextEncoder().encode(JSON.stringify([
    ENVELOPE_FORMAT,
    ENVELOPE_VERSION,
    context.recordId,
    context.recordType,
    context.schemaVersion,
    context.createdAt,
  ]));
}

function isUsableDeviceKey(value: unknown): value is CryptoKey {
  if (!value || typeof value !== 'object') return false;
  const key = value as CryptoKey;
  return (
    key.type === 'secret' &&
    key.extractable === false &&
    key.algorithm?.name === 'AES-GCM' &&
    (key.algorithm as AesKeyAlgorithm).length === 256 &&
    key.usages.includes('encrypt') &&
    key.usages.includes('decrypt')
  );
}

function openKeyDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB برای نگهداری کلید دستگاه در دسترس نیست.'));
      return;
    }
    const request = indexedDB.open(KEY_DB_NAME, KEY_DB_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(KEY_STORE)) {
        request.result.createObjectStore(KEY_STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error || new Error('Opening local backup key store failed.'));
    request.onblocked = () => reject(new Error('Local backup key store is blocked by another tab.'));
  });
}

/** Reads the current device key without generating or rotating one. */
export async function getLocalBackupDeviceKey(): Promise<{ keyId: string; key: CryptoKey }> {
  let db: IDBDatabase | null = null;
  try {
    db = await openKeyDb();
    return await new Promise((resolve, reject) => {
      const tx = db!.transaction(KEY_STORE, 'readonly');
      const request = tx.objectStore(KEY_STORE).get(DEVICE_KEY_RECORD_ID);
      let result: { keyId: string; key: CryptoKey } | null = null;
      let operationError: Error | null = null;
      request.onsuccess = () => {
        const existing = request.result as DeviceKeyRecord | undefined;
        if (
          !existing ||
          typeof existing.keyId !== 'string' ||
          existing.keyId.length < 16 ||
          !isUsableDeviceKey(existing.key)
        ) {
          operationError = new Error('کلید رمزنگاری قبلی دستگاه یافت نشد یا معتبر نیست.');
          return;
        }
        result = { keyId: existing.keyId, key: existing.key };
      };
      request.onerror = () => {
        operationError = request.error || new Error('Reading local backup device key failed.');
      };
      tx.oncomplete = () => {
        if (operationError) reject(operationError);
        else if (result) resolve(result);
        else reject(new Error('Local backup device key is unavailable.'));
      };
      tx.onerror = () => reject(operationError || tx.error || new Error('Reading local backup device key failed.'));
      tx.onabort = () => reject(operationError || tx.error || new Error('Reading local backup device key aborted.'));
    });
  } finally {
    db?.close();
  }
}

async function containsEncryptedPayload(dbName: string, storeName: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName);
    request.onupgradeneeded = () => {
      // The rolling-backup database uses version 1; create its store when the key-loss
      // inventory check is the first code path to open it.
      if (
        dbName === 'holoo_apex_local_backups_v1' &&
        !request.result.objectStoreNames.contains(storeName)
      ) {
        request.result.createObjectStore(storeName, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(storeName)) {
        db.close();
        resolve(false);
        return;
      }
      const tx = db.transaction(storeName, 'readonly');
      const rows = tx.objectStore(storeName).getAll();
      let found = false;
      rows.onsuccess = () => {
        found = ((rows.result as Array<{ encryptedPayload?: unknown }>) || [])
          .some((row) => typeof row?.encryptedPayload === 'string');
      };
      rows.onerror = () => reject(rows.error || new Error('Encrypted backup inventory read failed.'));
      tx.oncomplete = () => {
        db.close();
        resolve(found);
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error || new Error('Encrypted backup inventory transaction failed.'));
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error || new Error('Encrypted backup inventory transaction aborted.'));
      };
    };
    request.onerror = () => reject(request.error || new Error('Opening encrypted backup inventory failed.'));
    request.onblocked = () => reject(new Error('Encrypted backup inventory is blocked by another tab.'));
  });
}

async function hasExistingEncryptedBackupRecords(): Promise<boolean> {
  if (typeof indexedDB === 'undefined') throw new Error('IndexedDB unavailable for backup-key recovery check.');
  let localFallbackEncrypted = false;
  try {
    const raw = localStorage.getItem('holoo_apex_last_close_snapshot_v1');
    if (raw) {
      const parsed = JSON.parse(raw) as { encryptedPayload?: unknown };
      localFallbackEncrypted = typeof parsed.encryptedPayload === 'string';
    }
  } catch {
    throw new Error('Cannot inspect local backup fallback before device-key creation.');
  }
  if (localFallbackEncrypted) return true;
  const [rolling, safety] = await Promise.all([
    containsEncryptedPayload('holoo_apex_local_backups_v1', 'snapshots'),
    containsEncryptedPayload('holoo_apex_operational_db_v1', 'preUpdateBackups'),
  ]);
  return rolling || safety;
}

/**
 * Creates one non-extractable AES-256-GCM key per browser installation.
 * The read/write transaction serializes competing tabs; a losing tab uses
 * the winner's key rather than persisting a second key. Key creation is
 * refused if any encrypted backup exists but the original key is missing.
 */
export async function getOrCreateLocalBackupDeviceKey(): Promise<{ keyId: string; key: CryptoKey }> {
  try {
    return await getLocalBackupDeviceKey();
  } catch {
    if (await hasExistingEncryptedBackupRecords()) {
      throw new Error('Encrypted local backups exist but their device key is unavailable; automatic key replacement is blocked.');
    }
  }
  const cryptoApi = ensureCrypto();
  const candidate = await cryptoApi.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
  if (!isUsableDeviceKey(candidate)) {
    throw new Error('کلید رمزنگاری دستگاه قابل استفاده یا غیرقابل‌استخراج نیست.');
  }

  let db: IDBDatabase | null = null;
  try {
    db = await openKeyDb();
    return await new Promise((resolve, reject) => {
      const tx = db!.transaction(KEY_STORE, 'readwrite');
      const store = tx.objectStore(KEY_STORE);
      const request = store.get(DEVICE_KEY_RECORD_ID);
      let result: { keyId: string; key: CryptoKey } | null = null;
      let operationError: Error | null = null;

      request.onsuccess = () => {
        const existing = request.result as DeviceKeyRecord | undefined;
        if (existing) {
          if (
            typeof existing.keyId !== 'string' ||
            existing.keyId.length < 16 ||
            !isUsableDeviceKey(existing.key)
          ) {
            operationError = new Error('کلید رمزنگاری ذخیره‌شده دستگاه نامعتبر است؛ کلید جایگزین خودکار ساخته نشد.');
            try { tx.abort(); } catch { /* transaction may already be aborting */ }
            return;
          }
          result = { keyId: existing.keyId, key: existing.key };
          return;
        }

        const randomId = new Uint8Array(16);
        cryptoApi.getRandomValues(randomId);
        const keyId = Array.from(randomId, (byte) => byte.toString(16).padStart(2, '0')).join('');
        store.add({
          id: DEVICE_KEY_RECORD_ID,
          keyId,
          key: candidate,
          createdAt: new Date().toISOString(),
        } satisfies DeviceKeyRecord);
        result = { keyId, key: candidate };
      };
      request.onerror = () => {
        operationError = request.error || new Error('Reading local backup device key failed.');
        try { tx.abort(); } catch { /* transaction may already be aborting */ }
      };
      tx.oncomplete = () => {
        if (operationError) reject(operationError);
        else if (result) resolve(result);
        else reject(new Error('Local backup device key transaction completed without a key.'));
      };
      tx.onerror = () => reject(operationError || tx.error || new Error('Local backup device key transaction failed.'));
      tx.onabort = () => reject(operationError || tx.error || new Error('Local backup device key transaction aborted.'));
    });
  } finally {
    db?.close();
  }
}

export function isEncryptedLocalBackupEnvelope(value: string): boolean {
  try {
    const envelope = JSON.parse(value) as Partial<LocalBackupEncryptedEnvelope>;
    return (
      envelope.format === ENVELOPE_FORMAT &&
      envelope.version === ENVELOPE_VERSION &&
      envelope.algorithm === ALGORITHM
    );
  } catch {
    return false;
  }
}

export async function encryptLocalBackupPayload(
  plaintext: string,
  context: LocalBackupCryptoContext,
  deviceKey: { keyId: string; key: CryptoKey },
): Promise<string> {
  if (
    typeof plaintext !== 'string' ||
    plaintext.length === 0 ||
    new TextEncoder().encode(plaintext).byteLength > 18_000_000
  ) {
    throw new Error('محتوای پشتیبان محلی خالی یا بیش از حد بزرگ است.');
  }
  validateContext(context);
  if (!deviceKey || typeof deviceKey.keyId !== 'string' || deviceKey.keyId.length < 16 || !isUsableDeviceKey(deviceKey.key)) {
    throw new Error('کلید رمزنگاری پشتیبان محلی نامعتبر است.');
  }

  const cryptoApi = ensureCrypto();
  const iv = cryptoApi.getRandomValues(new Uint8Array(12));
  const ciphertext = await cryptoApi.subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(additionalData(context)), tagLength: 128 },
    deviceKey.key,
    toArrayBuffer(new TextEncoder().encode(plaintext)),
  );
  const envelope: LocalBackupEncryptedEnvelope = {
    format: ENVELOPE_FORMAT,
    version: ENVELOPE_VERSION,
    algorithm: ALGORITHM,
    keyId: deviceKey.keyId,
    context,
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(ciphertext)),
  };
  return JSON.stringify(envelope);
}

export async function decryptLocalBackupPayload(
  envelopeText: string,
  expectedContext: LocalBackupCryptoContext,
  deviceKey: { keyId: string; key: CryptoKey },
): Promise<string> {
  try {
    if (typeof envelopeText !== 'string' || envelopeText.length > 25_000_000) throw new Error('Invalid envelope size.');
    validateContext(expectedContext);
    const envelope = JSON.parse(envelopeText) as Partial<LocalBackupEncryptedEnvelope>;
    if (
      envelope.format !== ENVELOPE_FORMAT ||
      envelope.version !== ENVELOPE_VERSION ||
      envelope.algorithm !== ALGORITHM ||
      typeof envelope.keyId !== 'string' ||
      envelope.keyId !== deviceKey.keyId ||
      !envelope.context ||
      envelope.context.recordId !== expectedContext.recordId ||
      envelope.context.recordType !== expectedContext.recordType ||
      envelope.context.schemaVersion !== expectedContext.schemaVersion ||
      envelope.context.createdAt !== expectedContext.createdAt ||
      typeof envelope.iv !== 'string' ||
      typeof envelope.ciphertext !== 'string' ||
      !isUsableDeviceKey(deviceKey.key)
    ) {
      throw new Error('Invalid envelope metadata.');
    }

    const iv = fromBase64(envelope.iv);
    const ciphertext = fromBase64(envelope.ciphertext);
    if (iv.length !== 12 || ciphertext.length < 16) throw new Error('Invalid encrypted payload.');
    const plaintext = await ensureCrypto().subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(additionalData(expectedContext)), tagLength: 128 },
      deviceKey.key,
      toArrayBuffer(ciphertext),
    );
    return new TextDecoder().decode(plaintext);
  } catch {
    throw new Error('رمزگشایی پشتیبان محلی ناموفق بود؛ کلید، زمینه یا محتوای ذخیره‌شده معتبر نیست.');
  }
}
