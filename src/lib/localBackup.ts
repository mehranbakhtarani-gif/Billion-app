import { getTodayShamsi } from './format';
import { computeDeterministicHash256 } from './moneyMath';
import {
  decryptLocalBackupPayload,
  encryptLocalBackupPayload,
  getLocalBackupDeviceKey,
  getOrCreateLocalBackupDeviceKey,
} from './localBackupCrypto';

export type LocalBackupReason = 'auto_change' | 'before_close' | 'manual' | 'pre_migration';

export interface LocalBackupSnapshotMeta {
  id: string;
  schemaVersion?: number;
  checksum256?: string;
  savedAt: string; // ISO string
  savedAtShamsi: string; // Shamsi date + time
  reason: LocalBackupReason;
  deviceId: string;
  deviceLabel: string;
  companyName: string;
  voucherCount: number;
  invoiceCount: number;
  productCount: number;
  sizeKb: number;
  encryptionStatus?: 'encrypted' | 'legacy_plaintext' | 'unavailable';
}

export interface LocalBackupSnapshot extends LocalBackupSnapshotMeta {
  payloadJson: string;
}

interface StoredLocalBackupSnapshot extends Omit<
  LocalBackupSnapshotMeta,
  'checksum256' | 'encryptionStatus' | 'deviceId' | 'deviceLabel' | 'companyName' |
  'voucherCount' | 'invoiceCount' | 'productCount' | 'sizeKb'
> {
  checksum256?: string;
  payloadJson?: string;
  deviceId?: string;
  deviceLabel?: string;
  companyName?: string;
  voucherCount?: number;
  invoiceCount?: number;
  productCount?: number;
  sizeKb?: number;
  encryptedPayload?: string;
}

export interface BackupIntegrityResult {
  valid: boolean;
  checksumVerified: boolean;
  errors: string[];
  warnings: string[];
  parsedSummary?: {
    companyName: string;
    voucherCount: number;
    invoiceCount: number;
    productCount: number;
    accountCount: number;
  };
}

const DB_NAME = 'holoo_apex_local_backups_v1';
const DB_VERSION = 1;
const STORE_NAME = 'snapshots';
const MAX_SNAPSHOTS = 12;

const DEVICE_ID_KEY = 'holoo_apex_device_id_v1';
const DEVICE_LABEL_KEY = 'holoo_apex_device_label_v1';
const LAST_CLOSE_KEY = 'holoo_apex_last_close_snapshot_v1';
const AUTO_CLOSE_PREF_KEY = 'holoo_apex_auto_backup_close_v1';
let localSnapshotWriteGeneration = 0;

/**
 * localStorage is shared by tabs. Compare and write in one synchronous task so
 * an older tab whose encryption finishes late cannot replace a newer close cache.
 */
function writeCloseSlotIfNotOlder(snapshot: StoredLocalBackupSnapshot): boolean {
  try {
    const raw = localStorage.getItem(LAST_CLOSE_KEY);
    if (raw) {
      try {
        const current = JSON.parse(raw) as { id?: unknown; savedAt?: unknown };
        if (typeof current.savedAt === 'string') {
          if (current.savedAt > snapshot.savedAt) return false;
          if (
            current.savedAt === snapshot.savedAt &&
            typeof current.id === 'string' &&
            current.id !== snapshot.id &&
            current.id > snapshot.id
          ) {
            return false;
          }
        }
      } catch {
        // Replace a malformed close slot with a verified encrypted record.
      }
    }
    localStorage.setItem(LAST_CLOSE_KEY, JSON.stringify(snapshot));
    return true;
  } catch {
    return false;
  }
}

function localSnapshotCryptoContext(snapshot: LocalBackupSnapshot) {
  return {
    recordId: snapshot.id,
    recordType: 'rolling_snapshot' as const,
    schemaVersion: snapshot.schemaVersion ?? 2,
    createdAt: snapshot.savedAt,
  };
}

async function getLocalSnapshotDeviceKeyForWrite(): Promise<{ keyId: string; key: CryptoKey }> {
  try {
    return await getLocalBackupDeviceKey();
  } catch {
    let localStorageInspected = false;
    let indexedDbInspected = false;
    let encryptedRecordExists = false;
    try {
      const raw = localStorage.getItem(LAST_CLOSE_KEY);
      localStorageInspected = true;
      if (raw) {
        const parsed = JSON.parse(raw) as { encryptedPayload?: unknown };
        encryptedRecordExists = typeof parsed.encryptedPayload === 'string';
      }
    } catch {
      localStorageInspected = false;
    }

    let db: IDBDatabase | null = null;
    try {
      db = await openBackupDb();
      const rows = await listLocalSnapshotsRaw(db);
      indexedDbInspected = true;
      encryptedRecordExists = encryptedRecordExists || rows.some((row) => typeof row.encryptedPayload === 'string');
    } catch {
      indexedDbInspected = false;
    } finally {
      db?.close();
    }

    if (!localStorageInspected || !indexedDbInspected || encryptedRecordExists) {
      throw new Error('کلید پشتیبان‌های رمزگذاری‌شده موجود نیست؛ ایجاد کلید جایگزین خودکار مجاز نیست.');
    }
    return getOrCreateLocalBackupDeviceKey();
  }
}

async function encodeStoredLocalSnapshot(snapshot: LocalBackupSnapshot): Promise<StoredLocalBackupSnapshot> {
  const deviceKey = await getLocalSnapshotDeviceKeyForWrite();
  const encryptedPayload = await encryptLocalBackupPayload(
    JSON.stringify({
      payloadJson: snapshot.payloadJson,
      checksum256: snapshot.checksum256 ?? '',
      deviceId: snapshot.deviceId,
      deviceLabel: snapshot.deviceLabel,
      companyName: snapshot.companyName,
      voucherCount: snapshot.voucherCount,
      invoiceCount: snapshot.invoiceCount,
      productCount: snapshot.productCount,
      sizeKb: snapshot.sizeKb,
    }),
    localSnapshotCryptoContext(snapshot),
    deviceKey,
  );
  return {
    id: snapshot.id,
    schemaVersion: snapshot.schemaVersion,
    savedAt: snapshot.savedAt,
    savedAtShamsi: snapshot.savedAtShamsi,
    reason: snapshot.reason,
    encryptedPayload,
  };
}

async function decodeStoredLocalSnapshot(stored: StoredLocalBackupSnapshot): Promise<LocalBackupSnapshot> {
  const {
    encryptedPayload,
    payloadJson: legacyPayload,
    checksum256: legacyChecksum,
    ...metadata
  } = stored;
  const baseMetadata = {
    ...metadata,
    deviceId: stored.deviceId ?? '',
    deviceLabel: stored.deviceLabel ?? '',
    companyName: stored.companyName ?? '',
    voucherCount: Number.isSafeInteger(stored.voucherCount) ? stored.voucherCount as number : 0,
    invoiceCount: Number.isSafeInteger(stored.invoiceCount) ? stored.invoiceCount as number : 0,
    productCount: Number.isSafeInteger(stored.productCount) ? stored.productCount as number : 0,
    sizeKb: Number.isSafeInteger(stored.sizeKb) ? stored.sizeKb as number : 0,
  };
  if (typeof encryptedPayload === 'string') {
    try {
      const deviceKey = await getLocalBackupDeviceKey();
      const decoded = JSON.parse(await decryptLocalBackupPayload(
        encryptedPayload,
        {
          recordId: stored.id,
          recordType: 'rolling_snapshot',
          schemaVersion: stored.schemaVersion ?? 2,
          createdAt: stored.savedAt,
        },
        deviceKey,
      )) as { payloadJson?: unknown; checksum256?: unknown; deviceId?: unknown; deviceLabel?: unknown; companyName?: unknown; voucherCount?: unknown; invoiceCount?: unknown; productCount?: unknown; sizeKb?: unknown };
      if (
        typeof decoded.payloadJson !== 'string' ||
        typeof decoded.checksum256 !== 'string' ||
        typeof decoded.deviceId !== 'string' ||
        typeof decoded.deviceLabel !== 'string' ||
        typeof decoded.companyName !== 'string' ||
        !Number.isSafeInteger(decoded.voucherCount) ||
        !Number.isSafeInteger(decoded.invoiceCount) ||
        !Number.isSafeInteger(decoded.productCount) ||
        !Number.isSafeInteger(decoded.sizeKb)
      ) {
        throw new Error('Invalid decrypted local snapshot payload.');
      }
      return {
        ...baseMetadata,
        payloadJson: decoded.payloadJson,
        checksum256: decoded.checksum256,
        deviceId: decoded.deviceId,
        deviceLabel: decoded.deviceLabel,
        companyName: decoded.companyName,
        voucherCount: decoded.voucherCount as number,
        invoiceCount: decoded.invoiceCount as number,
        productCount: decoded.productCount as number,
        sizeKb: decoded.sizeKb as number,
        encryptionStatus: 'encrypted',
      };
    } catch {
      return {
        ...baseMetadata,
        payloadJson: '',
        encryptionStatus: 'unavailable',
      };
    }
  }
  if (typeof legacyPayload === 'string') {
    return {
      ...baseMetadata,
      payloadJson: legacyPayload,
      checksum256: legacyChecksum,
      encryptionStatus: 'legacy_plaintext',
    };
  }
  return {
    ...baseMetadata,
    payloadJson: '',
    encryptionStatus: 'unavailable',
  };
}

async function getStoredLocalSnapshot(db: IDBDatabase, snapshotId: string): Promise<StoredLocalBackupSnapshot | null> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(snapshotId);
    req.onsuccess = () => resolve((req.result as StoredLocalBackupSnapshot | undefined) ?? null);
    req.onerror = () => reject(req.error || new Error('Local backup read failed'));
  });
}

function detectDefaultDeviceLabel(): string {
  if (typeof window === 'undefined') return 'دستگاه کاری';
  const ua = navigator.userAgent || '';
  const width = window.innerWidth || 1024;
  if (/iPad|Tablet/i.test(ua) || (width >= 640 && width < 1024 && 'ontouchstart' in window)) {
    return 'تبلت مالی';
  }
  if (/Mobile|Android|iPhone/i.test(ua) || width < 640) {
    return 'گوشی موبایل';
  }
  return 'کامپیوتر دسکتاپ';
}

export function getOrCreateDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_ID_KEY);
    if (existing && existing.length >= 6) return existing;
    const generated = `dev_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
    localStorage.setItem(DEVICE_ID_KEY, generated);
    return generated;
  } catch {
    return `dev_session_${Date.now().toString(36)}`;
  }
}

export function getDeviceLabel(): string {
  try {
    const existing = localStorage.getItem(DEVICE_LABEL_KEY);
    if (existing && existing.trim()) return existing.trim();
    const detected = detectDefaultDeviceLabel();
    localStorage.setItem(DEVICE_LABEL_KEY, detected);
    return detected;
  } catch {
    return detectDefaultDeviceLabel();
  }
}

export function saveDeviceLabel(label: string): string {
  const clean = label.trim().slice(0, 48) || detectDefaultDeviceLabel();
  try {
    localStorage.setItem(DEVICE_LABEL_KEY, clean);
  } catch {
    // ignore storage quota errors
  }
  return clean;
}

export function getAutoBackupOnClosePref(): boolean {
  try {
    const raw = localStorage.getItem(AUTO_CLOSE_PREF_KEY);
    return raw === null ? true : raw === '1';
  } catch {
    return true;
  }
}

export function setAutoBackupOnClosePref(enabled: boolean): void {
  try {
    localStorage.setItem(AUTO_CLOSE_PREF_KEY, enabled ? '1' : '0');
  } catch {
    // ignore
  }
}

function openBackupDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function buildSnapshotObject(params: {
  payloadJson: string;
  reason: LocalBackupReason;
  companyName: string;
  voucherCount: number;
  invoiceCount: number;
  productCount: number;
}): LocalBackupSnapshot {
  const now = new Date();
  const timeStr = now.toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
  const sizeKb = Math.max(1, Math.round(new Blob([params.payloadJson]).size / 1024));
  const checksum256 = computeDeterministicHash256(params.payloadJson);
  return {
    id: `bak_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    schemaVersion: 2,
    checksum256,
    savedAt: now.toISOString(),
    savedAtShamsi: `${getTodayShamsi()} · ${timeStr}`,
    reason: params.reason,
    deviceId: getOrCreateDeviceId(),
    deviceLabel: getDeviceLabel(),
    companyName: params.companyName,
    voucherCount: params.voucherCount,
    invoiceCount: params.invoiceCount,
    productCount: params.productCount,
    sizeKb,
    payloadJson: params.payloadJson,
  };
}

/**
 * Verifies a local snapshot for accidental JSON corruption, a deterministic fingerprint mismatch,
 * prototype-pollution keys, and essential accounting collections. This synchronous fingerprint
 * is NOT a cryptographic MAC. Local snapshot and safety-backup envelopes use AES-256-GCM authentication; portable backup files use the passphrase-based encrypted export format.
 */
export function verifyLocalBackupIntegrity(
  snapshot: Pick<LocalBackupSnapshot, 'payloadJson' | 'checksum256' | 'voucherCount'>
): BackupIntegrityResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!snapshot || typeof snapshot.payloadJson !== 'string' || !snapshot.payloadJson.trim()) {
    return {
      valid: false,
      checksumVerified: false,
      errors: ['محتوای فایل پشتیبان خالی یا نامعتبر است.'],
      warnings: [],
    };
  }

  let checksumVerified = false;
  if (snapshot.checksum256) {
    const actualHash = computeDeterministicHash256(snapshot.payloadJson);
    if (actualHash !== snapshot.checksum256) {
      errors.push('اثر انگشت ساختاری (Checksum) نسخه پشتیبان مطابقت ندارد؛ فایل ممکن است در ذخیره‌سازی خراب شده باشد.');
    } else {
      checksumVerified = true;
    }
  } else {
    warnings.push('این نسخه پشتیبان مربوط به فرمت قدیمی فاقد Checksum است؛ صرفاً سلامت ساختاری JSON بررسی شد.');
  }

  if (/"(__proto__|constructor|prototype)"\s*:/.test(snapshot.payloadJson)) {
    warnings.push('کلیدهای غیرمجاز شیء در JSON شناسایی و هنگام بازیابی پاکسازی خواهند شد.');
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(snapshot.payloadJson, (key, value) => {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') return undefined;
      return value;
    }) as Record<string, unknown>;
  } catch {
    errors.push('فایل پشتیبان خراب است و JSON آن قابل تجزیه نیست.');
    return { valid: false, checksumVerified, errors, warnings };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    errors.push('ساختار ریشه نسخه پشتیبان نامعتبر است.');
    return { valid: false, checksumVerified, errors, warnings };
  }

  const accounts = Array.isArray(parsed.accounts) ? parsed.accounts : null;
  const vouchers = Array.isArray(parsed.vouchers) ? parsed.vouchers : null;
  const invoices = Array.isArray(parsed.invoices) ? parsed.invoices : [];
  const products = Array.isArray(parsed.products) ? parsed.products : [];

  if (!accounts || accounts.length === 0) {
    errors.push('کدینگ حساب‌ها در فایل پشتیبان یافت نشد یا خالی است.');
  }
  if (!vouchers) {
    errors.push('جدول اسناد حسابداری در فایل پشتیبان یافت نشد.');
  } else if (
    typeof snapshot.voucherCount === 'number' &&
    snapshot.voucherCount > 0 &&
    vouchers.length !== snapshot.voucherCount
  ) {
    errors.push(
      `تعداد اسناد داخل فایل (${vouchers.length}) با متادیتای ثبت‌شده (${snapshot.voucherCount}) همخوانی ندارد.`
    );
  }

  const profileObj = parsed.profile as { companyName?: string } | undefined;

  return {
    valid: errors.length === 0,
    checksumVerified,
    errors,
    warnings,
    parsedSummary: {
      companyName: profileObj?.companyName || 'نامشخص',
      voucherCount: vouchers ? vouchers.length : 0,
      invoiceCount: invoices.length,
      productCount: products.length,
      accountCount: accounts ? accounts.length : 0,
    },
  };
}

/**
 * Asynchronously prepares the encrypted close-slot cache during normal runtime.
 * Close handlers may attempt a final update, but only a previously completed ciphertext
 * is guaranteed to remain if the browser terminates the page before Web Crypto finishes.
 */
export async function saveSyncCloseSnapshot(params: {
  payloadJson: string;
  reason: LocalBackupReason;
  companyName: string;
  voucherCount: number;
  invoiceCount: number;
  productCount: number;
}): Promise<LocalBackupSnapshot | null> {
  const generation = ++localSnapshotWriteGeneration;
  try {
    const snapshot = buildSnapshotObject(params);
    const stored = await encodeStoredLocalSnapshot(snapshot);
    if (generation !== localSnapshotWriteGeneration) return null;
    if (!writeCloseSlotIfNotOlder(stored)) return null;
    const persisted = await readSyncCloseSnapshot();
    if (
      persisted &&
      persisted.id === snapshot.id &&
      persisted.payloadJson === snapshot.payloadJson &&
      persisted.checksum256 === snapshot.checksum256 &&
      persisted.encryptionStatus === 'encrypted'
    ) {
      return persisted;
    }
    return null;
  } catch {
    // Preserve the last successfully encrypted fallback; never replace it with plaintext.
    return null;
  }
}

export async function readSyncCloseSnapshot(): Promise<LocalBackupSnapshot | null> {
  try {
    const raw = localStorage.getItem(LAST_CLOSE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredLocalBackupSnapshot;
    if (!parsed || typeof parsed.id !== 'string' || typeof parsed.savedAt !== 'string') return null;
    return await decodeStoredLocalSnapshot(parsed);
  } catch {
    return null;
  }
}

export async function saveLocalSnapshot(params: {
  payloadJson: string;
  reason: LocalBackupReason;
  companyName: string;
  voucherCount: number;
  invoiceCount: number;
  productCount: number;
}): Promise<LocalBackupSnapshotMeta | null> {
  const generation = ++localSnapshotWriteGeneration;
  const snapshot = buildSnapshotObject(params);
  let storedSnapshot: StoredLocalBackupSnapshot;
  try {
    storedSnapshot = await encodeStoredLocalSnapshot(snapshot);
  } catch {
    // Do not create a new plaintext snapshot if device encryption is unavailable.
    return null;
  }

  let fallbackSaved = false;
  if (generation === localSnapshotWriteGeneration) {
    try {
      if (!writeCloseSlotIfNotOlder(storedSnapshot)) throw new Error('A newer close snapshot already exists.');
      const persisted = await readSyncCloseSnapshot();
      fallbackSaved = Boolean(
        persisted &&
        persisted.id === snapshot.id &&
        persisted.payloadJson === snapshot.payloadJson &&
        persisted.checksum256 === snapshot.checksum256 &&
        persisted.encryptionStatus === 'encrypted'
      );
    } catch {
      // IndexedDB remains the primary durable path when localStorage is unavailable.
    }
  }

  let db: IDBDatabase | null = null;
  let indexedDbSaved = false;
  try {
    db = await openBackupDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(storedSnapshot);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Local backup transaction failed'));
      tx.onabort = () => reject(tx.error || new Error('Local backup transaction aborted'));
    });

    const readBack = await getStoredLocalSnapshot(db, snapshot.id);
    const decoded = readBack ? await decodeStoredLocalSnapshot(readBack) : null;
    indexedDbSaved = Boolean(
      decoded &&
      decoded.encryptionStatus === 'encrypted' &&
      decoded.payloadJson === snapshot.payloadJson &&
      decoded.checksum256 === snapshot.checksum256
    );

    // Retention cleanup is best-effort and runs only after encrypted read-back verification.
    if (indexedDbSaved) {
      try {
        const all = await listLocalSnapshotsRaw(db);
        if (all.length > MAX_SNAPSHOTS) {
          const toDelete = all.slice(MAX_SNAPSHOTS);
          await new Promise<void>((resolve, reject) => {
            const tx = db!.transaction(STORE_NAME, 'readwrite');
            const store = tx.objectStore(STORE_NAME);
            toDelete.forEach((item) => store.delete(item.id));
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error || new Error('Local backup retention failed'));
            tx.onabort = () => reject(tx.error || new Error('Local backup retention aborted'));
          });
        }
      } catch {
        // Keep the successfully committed backup even if pruning older versions fails.
      }
    }
  } catch {
    // A verified encrypted localStorage copy may still provide the fallback.
  } finally {
    db?.close();
  }

  if (!indexedDbSaved && !fallbackSaved) return null;

  const { payloadJson: _ignored, ...meta } = snapshot;
  return { ...meta, encryptionStatus: 'encrypted' };
}

function listLocalSnapshotsRaw(db: IDBDatabase): Promise<StoredLocalBackupSnapshot[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.getAll();
    req.onsuccess = () => {
      const rows = (req.result as StoredLocalBackupSnapshot[]) || [];
      rows.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
      resolve(rows);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function listLocalSnapshots(): Promise<LocalBackupSnapshotMeta[]> {
  const observedGeneration = localSnapshotWriteGeneration;
  const syncSnap = await readSyncCloseSnapshot();
  let db: IDBDatabase | null = null;
  try {
    db = await openBackupDb();
    const storedRows = await listLocalSnapshotsRaw(db);
    const rows = await Promise.all(storedRows.map((row) => decodeStoredLocalSnapshot(row)));

    // Promote the latest close-slot snapshot only after encrypted persistence and read-back verification.
    if (syncSnap) {
      const existingIndex = rows.findIndex((row) => row.id === syncSnap.id);
      if (existingIndex >= 0) {
        // A readable legacy fallback remains a recovery path if its IndexedDB shadow is undecryptable.
        if (
          syncSnap.encryptionStatus === 'legacy_plaintext' &&
          verifyLocalBackupIntegrity(syncSnap).valid
        ) {
          if (rows[existingIndex].encryptionStatus === 'unavailable') {
            rows[existingIndex] = syncSnap;
          } else if (rows[existingIndex].encryptionStatus === 'encrypted') {
            try {
              const stored = await getStoredLocalSnapshot(db, syncSnap.id);
              if (stored && typeof stored.encryptedPayload === 'string' && observedGeneration === localSnapshotWriteGeneration) {
                if (!writeCloseSlotIfNotOlder(stored)) throw new Error('A newer close snapshot already exists.');
                const fallbackReadBack = await readSyncCloseSnapshot();
                if (
                  !fallbackReadBack ||
                  fallbackReadBack.encryptionStatus !== 'encrypted' ||
                  fallbackReadBack.payloadJson !== syncSnap.payloadJson
                ) {
                  rows[existingIndex] = { ...rows[existingIndex], encryptionStatus: 'legacy_plaintext' };
                }
              } else {
                rows[existingIndex] = { ...rows[existingIndex], encryptionStatus: 'legacy_plaintext' };
              }
            } catch {
              rows[existingIndex] = { ...rows[existingIndex], encryptionStatus: 'legacy_plaintext' };
            }
          }
        }
      } else if (
        syncSnap.encryptionStatus !== 'unavailable' &&
        verifyLocalBackupIntegrity(syncSnap).valid
      ) {
        try {
          const encrypted = await encodeStoredLocalSnapshot(syncSnap);
          await new Promise<void>((resolve, reject) => {
            const tx = db!.transaction(STORE_NAME, 'readwrite');
            tx.objectStore(STORE_NAME).put(encrypted);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error || new Error('Local backup promotion failed'));
            tx.onabort = () => reject(tx.error || new Error('Local backup promotion aborted'));
          });
          const readBack = await getStoredLocalSnapshot(db, syncSnap.id);
          const decoded = readBack ? await decodeStoredLocalSnapshot(readBack) : null;
          if (
            decoded &&
            decoded.encryptionStatus === 'encrypted' &&
            decoded.payloadJson === syncSnap.payloadJson &&
            decoded.checksum256 === syncSnap.checksum256
          ) {
            let fallbackEncrypted = observedGeneration === localSnapshotWriteGeneration;
            try {
              if (fallbackEncrypted) fallbackEncrypted = writeCloseSlotIfNotOlder(encrypted);
              const fallbackReadBack = await readSyncCloseSnapshot();
              fallbackEncrypted = Boolean(
                fallbackReadBack &&
                fallbackReadBack.encryptionStatus === 'encrypted' &&
                fallbackReadBack.payloadJson === syncSnap.payloadJson
              );
            } catch {
              fallbackEncrypted = false;
            }
            rows.unshift(
              fallbackEncrypted ? decoded : { ...decoded, encryptionStatus: 'legacy_plaintext' }
            );
          } else {
            rows.unshift(syncSnap);
          }
        } catch {
          rows.unshift(syncSnap);
        }
      } else {
        // Keep unavailable/corrupt fallbacks visible so users can identify and remove them.
        rows.unshift(syncSnap);
      }
      rows.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
    }
    return rows.slice(0, MAX_SNAPSHOTS).map(({ payloadJson: _payload, ...meta }) => meta);
  } catch {
    if (syncSnap) {
      const { payloadJson: _payload, ...meta } = syncSnap;
      return [meta];
    }
    return [];
  } finally {
    db?.close();
  }
}

export async function loadLocalSnapshotRecord(snapshotId: string): Promise<LocalBackupSnapshot | null> {
  const syncSnap = await readSyncCloseSnapshot();
  const matchingFallback = syncSnap?.id === snapshotId ? syncSnap : null;
  if (
    matchingFallback &&
    matchingFallback.encryptionStatus !== 'unavailable' &&
    verifyLocalBackupIntegrity(matchingFallback).valid
  ) {
    return matchingFallback;
  }
  let db: IDBDatabase | null = null;
  try {
    db = await openBackupDb();
    const stored = await getStoredLocalSnapshot(db, snapshotId);
    const indexedRecord = stored ? await decodeStoredLocalSnapshot(stored) : null;
    // A corrupt or undecryptable localStorage shadow must not mask a valid IndexedDB copy.
    if (
      indexedRecord &&
      indexedRecord.encryptionStatus !== 'unavailable' &&
      verifyLocalBackupIntegrity(indexedRecord).valid
    ) {
      return indexedRecord;
    }
    return matchingFallback;
  } catch {
    return matchingFallback;
  } finally {
    db?.close();
  }
}

export async function migrateLegacyLocalSnapshot(snapshotId: string): Promise<boolean> {
  const observedGeneration = localSnapshotWriteGeneration;
  const snapshot = await loadLocalSnapshotRecord(snapshotId);
  if (!snapshot) return false;
  if (snapshot.encryptionStatus === 'encrypted') return true;
  if (snapshot.encryptionStatus !== 'legacy_plaintext' || !verifyLocalBackupIntegrity(snapshot).valid) return false;

  let db: IDBDatabase | null = null;
  try {
    const encrypted = await encodeStoredLocalSnapshot(snapshot);
    db = await openBackupDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(encrypted);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Legacy local snapshot migration failed'));
      tx.onabort = () => reject(tx.error || new Error('Legacy local snapshot migration aborted'));
    });
    const readBack = await getStoredLocalSnapshot(db, snapshotId);
    const decoded = readBack ? await decodeStoredLocalSnapshot(readBack) : null;
    if (
      !decoded ||
      decoded.encryptionStatus !== 'encrypted' ||
      decoded.payloadJson !== snapshot.payloadJson ||
      decoded.checksum256 !== snapshot.checksum256 ||
      !verifyLocalBackupIntegrity(decoded).valid
    ) {
      return false;
    }

    try {
      const raw = localStorage.getItem(LAST_CLOSE_KEY);
      if (raw && (JSON.parse(raw) as { id?: unknown }).id === snapshotId) {
        if (observedGeneration !== localSnapshotWriteGeneration) return false;
        if (!writeCloseSlotIfNotOlder(encrypted)) return false;
        const fallbackReadBack = await readSyncCloseSnapshot();
        if (
          !fallbackReadBack ||
          fallbackReadBack.encryptionStatus !== 'encrypted' ||
          fallbackReadBack.payloadJson !== snapshot.payloadJson
        ) {
          return false;
        }
      }
    } catch {
      return false;
    }
    return true;
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

export async function loadLocalSnapshotPayload(snapshotId: string): Promise<string | null> {
  const snapshot = await loadLocalSnapshotRecord(snapshotId);
  if (!snapshot) return null;
  const integrity = verifyLocalBackupIntegrity(snapshot);
  return integrity.valid ? snapshot.payloadJson : null;
}

export async function deleteLocalSnapshot(snapshotId: string): Promise<void> {
  let fallbackRemovalFailed = false;
  try {
    const raw = localStorage.getItem(LAST_CLOSE_KEY);
    if (raw) {
      const stored = JSON.parse(raw) as { id?: unknown };
      if (stored?.id === snapshotId) {
        localStorage.removeItem(LAST_CLOSE_KEY);
        const remaining = localStorage.getItem(LAST_CLOSE_KEY);
        if (remaining) {
          try {
            fallbackRemovalFailed = (JSON.parse(remaining) as { id?: unknown }).id === snapshotId;
          } catch {
            fallbackRemovalFailed = true;
          }
        }
      }
    }
  } catch {
    fallbackRemovalFailed = true;
  }

  let db: IDBDatabase | null = null;
  let databaseDeletionFailed = false;
  try {
    db = await openBackupDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(snapshotId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Local backup deletion failed'));
      tx.onabort = () => reject(tx.error || new Error('Local backup deletion aborted'));
    });
  } catch {
    databaseDeletionFailed = true;
  } finally {
    db?.close();
  }

  if (fallbackRemovalFailed || databaseDeletionFailed) {
    throw new Error('Local backup deletion was incomplete; one or more local copies may remain.');
  }
}
export function downloadBackupFileToDevice(payloadJson: string, fiscalYear: string): void {
  const stamp = getTodayShamsi().replace(/\//g, '-');
  const blob = new Blob([payloadJson], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `holoo-apex-backup-${fiscalYear}-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
