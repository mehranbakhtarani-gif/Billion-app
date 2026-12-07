import { requireBackupSessionPassphrase } from './backupSession';

const FORMAT = 'billion-encrypted-backup';
const VERSION = 1;
const CIPHER = 'AES-256-GCM';
const KDF = 'PBKDF2-SHA-256';
const ITERATIONS = 600_000;
const MIN_ITERATIONS = 250_000;
const MAX_ITERATIONS = 2_000_000;
const AAD = new TextEncoder().encode('BILLION_ENCRYPTED_BACKUP_V1');

interface EncryptedBackupEnvelope {
  format: typeof FORMAT;
  version: typeof VERSION;
  cipher: typeof CIPHER;
  kdf: typeof KDF;
  iterations: number;
  salt: string;
  iv: string;
  ciphertext: string;
  createdAt: string;
}

function ensureCrypto(): Crypto {
  if (!globalThis.crypto?.subtle || !globalThis.crypto.getRandomValues) {
    throw new Error('رمزگذاری پشتیبان در این مرورگر پشتیبانی نمی‌شود.');
  }
  return globalThis.crypto;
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
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function deriveKey(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const cryptoApi = ensureCrypto();
  const material = await cryptoApi.subtle.importKey(
    'raw',
    toArrayBuffer(new TextEncoder().encode(passphrase)),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return cryptoApi.subtle.deriveKey(
    { name: 'PBKDF2', salt: toArrayBuffer(salt), iterations, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export function isEncryptedBackupEnvelope(value: string): boolean {
  try {
    const parsed = JSON.parse(value) as Partial<EncryptedBackupEnvelope>;
    return parsed.format === FORMAT && parsed.version === VERSION;
  } catch {
    return false;
  }
}

/** Encrypts a complete backup using a passphrase held only in the in-memory backup session. */
export async function encryptBackupJson(plaintext: string): Promise<string> {
  const passphrase = requireBackupSessionPassphrase();
  const cryptoApi = ensureCrypto();
  const salt = cryptoApi.getRandomValues(new Uint8Array(16));
  const iv = cryptoApi.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt, ITERATIONS);
  const ciphertext = await cryptoApi.subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(AAD), tagLength: 128 },
    key,
    toArrayBuffer(new TextEncoder().encode(plaintext)),
  );

  const envelope: EncryptedBackupEnvelope = {
    format: FORMAT,
    version: VERSION,
    cipher: CIPHER,
    kdf: KDF,
    iterations: ITERATIONS,
    salt: toBase64(salt),
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(ciphertext)),
    createdAt: new Date().toISOString(),
  };
  return JSON.stringify(envelope);
}

/** Decrypts and authenticates a backup envelope; wrong passphrases and tampering fail closed. */
export async function decryptBackupJson(envelopeText: string, passphrase: string): Promise<string> {
  try {
    const envelope = JSON.parse(envelopeText) as Partial<EncryptedBackupEnvelope>;
    if (
      envelope.format !== FORMAT ||
      envelope.version !== VERSION ||
      envelope.cipher !== CIPHER ||
      envelope.kdf !== KDF ||
      !Number.isInteger(envelope.iterations) ||
      (envelope.iterations as number) < MIN_ITERATIONS ||
      (envelope.iterations as number) > MAX_ITERATIONS ||
      typeof envelope.salt !== 'string' ||
      typeof envelope.iv !== 'string' ||
      typeof envelope.ciphertext !== 'string' ||
      passphrase.length < 12
    ) {
      throw new Error('Invalid encrypted backup envelope.');
    }

    const salt = fromBase64(envelope.salt);
    const iv = fromBase64(envelope.iv);
    const ciphertext = fromBase64(envelope.ciphertext);
    if (salt.length !== 16 || iv.length !== 12 || ciphertext.length < 16) {
      throw new Error('Invalid encrypted backup payload.');
    }

    const key = await deriveKey(passphrase, salt, envelope.iterations as number);
    const plaintext = await ensureCrypto().subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(AAD), tagLength: 128 },
      key,
      toArrayBuffer(ciphertext),
    );
    return new TextDecoder().decode(plaintext);
  } catch {
    throw new Error('بازیابی پشتیبان ناموفق بود؛ رمز اشتباه است یا فایل دستکاری شده است.');
  }
}
