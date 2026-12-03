import type { ConflictResolutionPolicy } from './dualCloudSync';
import { toPersianDigits } from './format';
import { safeParseJsonObject } from './localFolderDexieDb';
import { toExactIrrBigInt } from './moneyMath';
import { computeSnapshotSha256Hex } from './offlineFirstCore';
import {
  detectMultiDeviceInventoryOversell,
  type InventoryOversellConflictItem,
} from './offlineInventoryQuota';
import type { PreUpdateSafetyBackupRecord } from './operationalDb';

export type SyncConflictDefaultMode = 'ask' | 'keep_local' | 'restore_remote';
export type SyncConflictResolutionChoice = 'keep_local' | 'restore_remote' | 'merge_safe';
export type SyncConflictSource = 'supabase' | 'p2p_mesh';

export type AccountingConflictCollection =
  | 'vouchers'
  | 'invoices'
  | 'products'
  | 'parties'
  | 'cheques';

export interface SnapshotEntityCounts {
  vouchers: number;
  invoices: number;
  products: number;
  parties: number;
  cheques: number;
  total: number;
}

export interface ConflictingFieldDiff {
  field: string;
  label: string;
  localValue: string;
  remoteValue: string;
}

export interface DeletionConflictMetadata {
  deletedSide: 'local' | 'remote';
  deletedAt?: string;
  deletedByDevice?: string;
  tombstoneSummary?: string;
}

export interface ConflictingDocPreview {
  collection: AccountingConflictCollection;
  collectionLabel: string;
  id: string;
  title: string;
  conflictKind: 'modified' | 'local_only' | 'remote_only' | 'deleted_vs_modified';
  localSummary: string;
  remoteSummary: string;
  fieldDiffs: ConflictingFieldDiff[];
  localUpdatedAt?: string;
  remoteUpdatedAt?: string;
  localDeviceId?: string;
  remoteDeviceId?: string;
  deletionMetadata?: DeletionConflictMetadata;
}

export interface NormalizedDurableConflictView {
  key: string;
  collectionName: string;
  collectionLabel: string;
  recordId: string;
  remoteAction: string;
  remoteVersion: number;
  localRecord: Record<string, unknown> | null;
  remoteRecord: Record<string, unknown> | null;
  remoteDeletedAt?: string | null;
  detectedAt: string;
  fieldDiffs: ConflictingFieldDiff[];
}

export interface AccountingConflictSummary {
  hasConflicts: boolean;
  totalConflictingDocs: number;
  modifiedCount: number;
  localOnlyCount: number;
  remoteOnlyCount: number;
  deletedVsModifiedCount: number;
  hasFinancialConflicts: boolean;
  localCounts: SnapshotEntityCounts;
  remoteCounts: SnapshotEntityCounts;
  previews: ConflictingDocPreview[];
  allConflicts: ConflictingDocPreview[];
  oversellConflicts?: InventoryOversellConflictItem[];
}

export interface PendingSyncConflict {
  id: string;
  source: SyncConflictSource;
  sourceLabel: string;
  remoteDeviceLabel: string;
  detectedAt: string;
  localRevision: number;
  remoteRevision: number;
  localSnapshotJson: string;
  remoteSnapshotJson: string;
  mergedSnapshotJson?: string;
  summary: AccountingConflictSummary;
  unacknowledgedLocalCount?: number;
  unacknowledgedReasons?: string[];
}

export const SYNC_CONFLICT_DEFAULT_STORAGE_KEY = 'holoo_apex_sync_conflict_default_v1';

const COLLECTION_META: Array<{
  key: AccountingConflictCollection;
  label: string;
}> = [
  { key: 'vouchers', label: 'سند حسابداری' },
  { key: 'invoices', label: 'فاکتور' },
  { key: 'cheques', label: 'چک صیادی' },
  { key: 'products', label: 'کالا و انبار' },
  { key: 'parties', label: 'طرف‌حساب' },
];

const FINANCIAL_COLLECTIONS = new Set<AccountingConflictCollection>([
  'vouchers',
  'invoices',
  'cheques',
  'products',
]);

export function loadSyncConflictDefaultMode(): SyncConflictDefaultMode {
  try {
    const val = localStorage.getItem(SYNC_CONFLICT_DEFAULT_STORAGE_KEY);
    if (val === 'keep_local' || val === 'restore_remote' || val === 'ask') {
      return val;
    }
    return 'ask';
  } catch {
    return 'ask';
  }
}

export function saveSyncConflictDefaultMode(mode: SyncConflictDefaultMode): void {
  try {
    localStorage.setItem(SYNC_CONFLICT_DEFAULT_STORAGE_KEY, mode);
  } catch {
    // ignore storage errors
  }
}

export function syncConflictModeToCloudPolicy(
  mode: SyncConflictDefaultMode
): ConflictResolutionPolicy {
  // When 'ask' is active, probe with 'first_write_wins' so server never silently overwrites
  // remote state before the user decides.
  return mode === 'keep_local' ? 'last_write_wins' : 'first_write_wins';
}

export function resolveConflictDecision(mode: SyncConflictDefaultMode): {
  autoResolved: boolean;
  choice: 'keep_local' | 'restore_remote' | null;
} {
  if (mode === 'keep_local') {
    return { autoResolved: true, choice: 'keep_local' };
  }
  if (mode === 'restore_remote') {
    return { autoResolved: true, choice: 'restore_remote' };
  }
  return { autoResolved: false, choice: null };
}

export function getConflictDefaultModeLabel(mode: SyncConflictDefaultMode): string {
  switch (mode) {
    case 'keep_local':
      return 'خودکار: حفظ آخرین تغییر محلی';
    case 'restore_remote':
      return 'خودکار: بازگردانی نسخه ابری / همتا';
    default:
      return 'پرسش از کاربر هنگام بروز تداخل';
  }
}

/** Extracts the root accounting payload object safely (supports top-level or nested `.data`). */
function extractWorkspacePayload(rawJson: string): Record<string, unknown> {
  const parsed = safeParseJsonObject(rawJson);
  if (!parsed) return {};
  if (
    parsed.data &&
    typeof parsed.data === 'object' &&
    !Array.isArray(parsed.data) &&
    !Array.isArray(parsed.vouchers)
  ) {
    return parsed.data as Record<string, unknown>;
  }
  return parsed;
}

function getCollectionArray(
  payload: Record<string, unknown>,
  key: AccountingConflictCollection
): Record<string, unknown>[] {
  const raw = payload[key];
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is Record<string, unknown> =>
      Boolean(item) && typeof item === 'object' && !Array.isArray(item)
  );
}

function normalizeRecordForComparison(item: Record<string, unknown>): string {
  const cleaned: Record<string, unknown> = {};
  const keys = Object.keys(item).sort();
  for (const k of keys) {
    if (
      k === 'updatedAt' ||
      k === 'deviceId' ||
      k === 'uuid' ||
      k === '_version' ||
      k === 'exportedAt'
    ) {
      continue;
    }
    cleaned[k] = item[k];
  }
  return JSON.stringify(cleaned);
}

function formatMoneyMini(amount: unknown): string {
  const n = Number(amount);
  if (!Number.isFinite(n)) return '—';
  return `${toPersianDigits(Math.round(n).toLocaleString('en-US'))} ریال`;
}

const FIELD_LABELS_FA: Record<string, string> = {
  voucherNumber: 'شماره سند',
  number: 'شماره',
  date: 'تاریخ',
  description: 'شرح',
  status: 'وضعیت',
  totalDebit: 'جمع بدهکار',
  totalCredit: 'جمع بستانکار',
  lines: 'تعداد/مبلغ آرتیکل‌ها',
  invoiceNumber: 'شماره فاکتور',
  invoiceType: 'نوع فاکتور',
  partyName: 'طرف‌حساب',
  subtotal: 'جمع جزء',
  discount: 'تخفیف',
  vatAmount: 'مالیات ارزش‌افزوده',
  grandTotal: 'مبلغ کل',
  paidCash: 'پرداخت نقدی',
  paidBank: 'پرداخت بانکی',
  paidCheque: 'پرداخت چکی',
  creditAmount: 'مانده نسیه',
  items: 'اقلام فاکتور',
  serial: 'سریال چک',
  sayadiId: 'شناسه صیادی',
  amount: 'مبلغ',
  dueDate: 'سررسید',
  bankName: 'بانک',
  direction: 'نوع چک',
  name: 'عنوان',
  sku: 'کد کالا',
  stock: 'موجودی انبار',
  buyPrice: 'قیمت خرید',
  sellPrice: 'قیمت فروش',
  salePrice: 'قیمت فروش',
  warehouse: 'انبار',
  code: 'کد تفصیلی',
  openingBalance: 'مانده اول دوره',
  creditLimit: 'سقف اعتبار',
  phone: 'تلفن',
};

function formatFieldDiffValue(field: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (
    field === 'totalDebit' ||
    field === 'totalCredit' ||
    field === 'grandTotal' ||
    field === 'subtotal' ||
    field === 'discount' ||
    field === 'vatAmount' ||
    field === 'paidCash' ||
    field === 'paidBank' ||
    field === 'paidCheque' ||
    field === 'creditAmount' ||
    field === 'amount' ||
    field === 'buyPrice' ||
    field === 'sellPrice' ||
    field === 'salePrice' ||
    field === 'openingBalance' ||
    field === 'creditLimit'
  ) {
    return formatMoneyMini(value);
  }
  if (field === 'lines' && Array.isArray(value)) {
    const sumD = value.reduce((s, ln) => {
      if (ln && typeof ln === 'object') {
        return s + (Number((ln as Record<string, unknown>).debit) || 0);
      }
      return s;
    }, 0);
    return `${toPersianDigits(value.length)} آرتیکل (${formatMoneyMini(sumD)})`;
  }
  if (field === 'items' && Array.isArray(value)) {
    const qtySum = value.reduce((s, it) => {
      if (it && typeof it === 'object') {
        return s + (Number((it as Record<string, unknown>).quantity) || 0);
      }
      return s;
    }, 0);
    return `${toPersianDigits(value.length)} ردیف (تعداد/وزن: ${toPersianDigits(String(qtySum))})`;
  }
  if (typeof value === 'number') {
    return toPersianDigits(String(value));
  }
  if (typeof value === 'boolean') {
    return value ? 'بله' : 'خیر';
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 48 ? `${trimmed.slice(0, 48)}…` : trimmed;
  }
  const s = JSON.stringify(value);
  return s.length > 48 ? `${s.slice(0, 48)}…` : s;
}

export function buildRecordFieldDiffs(
  localRecord: Record<string, unknown> | null | undefined,
  remoteRecord: Record<string, unknown> | null | undefined
): ConflictingFieldDiff[] {
  if (!localRecord || !remoteRecord) return [];
  const ignoredKeys = new Set([
    'updatedAt',
    'createdAt',
    'deviceId',
    'uuid',
    '_version',
    'exportedAt',
    'ownerId',
    'integrityHash',
  ]);
  const allKeys = Array.from(
    new Set([...Object.keys(localRecord), ...Object.keys(remoteRecord)])
  );
  const diffs: ConflictingFieldDiff[] = [];
  for (const field of allKeys) {
    if (ignoredKeys.has(field)) continue;
    const lv = localRecord[field];
    const rv = remoteRecord[field];
    if (JSON.stringify(lv ?? null) === JSON.stringify(rv ?? null)) continue;
    diffs.push({
      field,
      label: FIELD_LABELS_FA[field] || field,
      localValue: formatFieldDiffValue(field, lv),
      remoteValue: formatFieldDiffValue(field, rv),
    });
  }
  return diffs.slice(0, 12);
}

function describeAccountingRecord(
  collection: AccountingConflictCollection,
  item: Record<string, unknown>
): { title: string; summary: string } {
  const id = String(item.id || item.uuid || 'بدون‌شناسه');

  if (collection === 'vouchers') {
    const rawNum = item.voucherNumber ?? item.number;
    const num = rawNum != null ? `#${toPersianDigits(String(rawNum))}` : id.slice(0, 8);
    const desc =
      typeof item.description === 'string' && item.description.trim()
        ? item.description.trim().slice(0, 42)
        : 'سند حسابداری';
    const statusLabel =
      item.status === 'permanent' || item.status === 'final'
        ? 'قطعی'
        : item.status === 'draft'
          ? 'موقت'
          : String(item.status || 'ثبت‌شده');
    const lines = Array.isArray(item.lines) ? item.lines : [];
    const totalDebit = lines.reduce((sum, ln) => {
      if (ln && typeof ln === 'object') {
        return sum + (Number((ln as Record<string, unknown>).debit) || 0);
      }
      return sum;
    }, 0);
    return {
      title: `سند ${num} — ${desc}`,
      summary: `${statusLabel} · ${toPersianDigits(lines.length)} ردیف · جمع ${formatMoneyMini(totalDebit)}`,
    };
  }

  if (collection === 'invoices') {
    const rawNum = item.invoiceNumber ?? item.number;
    const num = rawNum != null ? `#${toPersianDigits(String(rawNum))}` : id.slice(0, 8);
    const invType = item.invoiceType ?? item.type;
    const kind =
      invType === 'sale'
        ? 'فروش'
        : invType === 'purchase'
          ? 'خرید'
          : invType === 'proforma'
            ? 'پیش‌فاکتور'
            : invType === 'sale_return'
              ? 'برگشت از فروش'
              : invType === 'purchase_return'
                ? 'برگشت از خرید'
                : 'فاکتور';
    const partyName = typeof item.partyName === 'string' ? item.partyName.trim() : '';
    const total = item.grandTotal ?? item.totalAmount ?? item.netTotal;
    return {
      title: `فاکتور ${kind} ${num}${partyName ? ` — ${partyName.slice(0, 28)}` : ''}`,
      summary: `جمع کل: ${formatMoneyMini(total)} · تاریخ ${toPersianDigits(String(item.date || '—'))}`,
    };
  }

  if (collection === 'cheques') {
    const serial = item.serial || item.sayadiId || id.slice(0, 8);
    const amount = formatMoneyMini(item.amount);
    const due = item.dueDate ? toPersianDigits(String(item.dueDate)) : '—';
    return {
      title: `چک ${toPersianDigits(String(serial))}`,
      summary: `مبلغ ${amount} · سررسید ${due}`,
    };
  }

  if (collection === 'products') {
    const name = typeof item.name === 'string' ? item.name.trim() : id;
    const stock = item.stock ?? item.quantity ?? 0;
    const price = item.sellPrice ?? item.salePrice ?? item.unitPrice ?? 0;
    return {
      title: `کالا: ${name.slice(0, 38)}`,
      summary: `موجودی ${toPersianDigits(String(stock))} · قیمت ${formatMoneyMini(price)}`,
    };
  }

  // parties
  const partyName = typeof item.name === 'string' ? item.name.trim() : id;
  const code = item.code ? ` (${toPersianDigits(String(codeStr(item.code)))})` : '';
  return {
    title: `طرف‌حساب: ${partyName.slice(0, 34)}${code}`,
    summary: `مانده/اعتبار: ${formatMoneyMini(item.openingBalance ?? item.creditLimit ?? 0)}`,
  };
}

function codeStr(v: unknown): string {
  return String(v ?? '');
}

function extractDeletionMeta(
  deletedSide: 'local' | 'remote',
  rawTombstone: unknown,
  deletedRow: Record<string, unknown> | undefined
): DeletionConflictMetadata {
  const tomb =
    rawTombstone && typeof rawTombstone === 'object'
      ? (rawTombstone as Record<string, unknown>)
      : {};
  const deletedAtRaw =
    (typeof deletedRow?.deletedAt === 'string' && deletedRow.deletedAt) ||
    (typeof deletedRow?.updatedAt === 'string' && deletedRow.updatedAt) ||
    (typeof tomb.deletedAt === 'string' && tomb.deletedAt) ||
    (typeof tomb.updatedAt === 'string' && tomb.updatedAt) ||
    undefined;
  const deletedByDevice =
    (typeof deletedRow?.deviceId === 'string' && deletedRow.deviceId) ||
    (typeof tomb.deviceId === 'string' && tomb.deviceId) ||
    (typeof tomb.deletedByDevice === 'string' && tomb.deletedByDevice) ||
    undefined;

  return {
    deletedSide,
    deletedAt: deletedAtRaw,
    deletedByDevice,
    tombstoneSummary: deletedSide === 'remote' ? 'سنگ‌قبر حذف از دستگاه مقابل' : 'سنگ‌قبر حذف در این دستگاه',
  };
}

/**
 * Compares local and remote accounting workspace snapshots safely (prototype-pollution safe)
 * and builds full record-level & field-level Persian comparison metadata.
 */
export function analyzeAccountingSnapshotConflict(
  localSnapshotJson: string,
  remoteSnapshotJson: string,
  options?: { baselineSnapshotJson?: string }
): AccountingConflictSummary {
  const localPayload = extractWorkspacePayload(localSnapshotJson);
  const remotePayload = extractWorkspacePayload(remoteSnapshotJson);
  const baselinePayload = options?.baselineSnapshotJson
    ? extractWorkspacePayload(options.baselineSnapshotJson)
    : null;

  const localCounts: SnapshotEntityCounts = {
    vouchers: 0,
    invoices: 0,
    products: 0,
    parties: 0,
    cheques: 0,
    total: 0,
  };
  const remoteCounts: SnapshotEntityCounts = {
    vouchers: 0,
    invoices: 0,
    products: 0,
    parties: 0,
    cheques: 0,
    total: 0,
  };

  const modifiedConflicts: ConflictingDocPreview[] = [];
  const otherConflicts: ConflictingDocPreview[] = [];
  let modifiedCount = 0;
  let localOnlyCount = 0;
  let remoteOnlyCount = 0;
  let deletedVsModifiedCount = 0;

  const localTombstonesRoot =
    localPayload && typeof localPayload._meshTombstones === 'object' && localPayload._meshTombstones
      ? (localPayload._meshTombstones as Record<string, Record<string, unknown>>)
      : {};
  const remoteTombstonesRoot =
    remotePayload && typeof remotePayload._meshTombstones === 'object' && remotePayload._meshTombstones
      ? (remotePayload._meshTombstones as Record<string, Record<string, unknown>>)
      : {};

  for (const { key, label } of COLLECTION_META) {
    const rawLocalItems = getCollectionArray(localPayload, key);
    const rawRemoteItems = getCollectionArray(remotePayload, key);
    const localItems = rawLocalItems.filter((i) => !i.isDeleted);
    const remoteItems = rawRemoteItems.filter((i) => !i.isDeleted);

    const localDeletedRowsById = new Map<string, Record<string, unknown>>();
    for (const item of rawLocalItems) {
      if (item.isDeleted) {
        const id = String(item.id || item.uuid || '');
        if (id) localDeletedRowsById.set(id, item);
      }
    }
    const remoteDeletedRowsById = new Map<string, Record<string, unknown>>();
    for (const item of rawRemoteItems) {
      if (item.isDeleted) {
        const id = String(item.id || item.uuid || '');
        if (id) remoteDeletedRowsById.set(id, item);
      }
    }

    const localDeletedIds = new Set<string>([
      ...localDeletedRowsById.keys(),
      ...Object.keys(localTombstonesRoot[key] || {}),
    ].filter(Boolean));
    const remoteDeletedIds = new Set<string>([
      ...remoteDeletedRowsById.keys(),
      ...Object.keys(remoteTombstonesRoot[key] || {}),
    ].filter(Boolean));

    localCounts[key] = localItems.length;
    remoteCounts[key] = remoteItems.length;
    localCounts.total += localItems.length;
    remoteCounts.total += remoteItems.length;

    const localMap = new Map<string, Record<string, unknown>>();
    for (const item of localItems) {
      const id = String(item.id || item.uuid || '');
      if (id) localMap.set(id, item);
    }

    const remoteMap = new Map<string, Record<string, unknown>>();
    for (const item of remoteItems) {
      const id = String(item.id || item.uuid || '');
      if (id) remoteMap.set(id, item);
    }

    const allIds = new Set<string>([...localMap.keys(), ...remoteMap.keys()]);
    for (const id of allIds) {
      const localItem = localMap.get(id);
      const remoteItem = remoteMap.get(id);

      if (localItem && remoteItem) {
        const localSig = normalizeRecordForComparison(localItem);
        const remoteSig = normalizeRecordForComparison(remoteItem);
        if (localSig !== remoteSig) {
          modifiedCount += 1;
          const locDesc = describeAccountingRecord(key, localItem);
          const remDesc = describeAccountingRecord(key, remoteItem);
          modifiedConflicts.push({
            collection: key,
            collectionLabel: label,
            id,
            title: locDesc.title,
            conflictKind: 'modified',
            localSummary: locDesc.summary,
            remoteSummary: remDesc.summary,
            fieldDiffs: buildRecordFieldDiffs(localItem, remoteItem),
            localUpdatedAt: typeof localItem.updatedAt === 'string' ? localItem.updatedAt : undefined,
            remoteUpdatedAt: typeof remoteItem.updatedAt === 'string' ? remoteItem.updatedAt : undefined,
            localDeviceId: typeof localItem.deviceId === 'string' ? localItem.deviceId : undefined,
            remoteDeviceId: typeof remoteItem.deviceId === 'string' ? remoteItem.deviceId : undefined,
          });
        }
      } else if (localItem && !remoteItem) {
        if (remoteDeletedIds.has(id)) {
          modifiedCount += 1;
          deletedVsModifiedCount += 1;
          const locDesc = describeAccountingRecord(key, localItem);
          const deletionMeta = extractDeletionMeta(
            'remote',
            remoteTombstonesRoot[key]?.[id],
            remoteDeletedRowsById.get(id)
          );
          modifiedConflicts.push({
            collection: key,
            collectionLabel: label,
            id,
            title: locDesc.title,
            conflictKind: 'deleted_vs_modified',
            localSummary: locDesc.summary,
            remoteSummary: 'در دستگاه دیگر حذف شده است (تعارض حذف و ویرایش)',
            fieldDiffs: [
              {
                field: '_deleted',
                label: 'وضعیت رکورد',
                localValue: 'موجود و ویرایش‌شده',
                remoteValue: deletionMeta.deletedAt
                  ? `حذف‌شده در ${deletionMeta.deletedAt}`
                  : 'حذف‌شده (تومب‌استون)',
              },
            ],
            localUpdatedAt: typeof localItem.updatedAt === 'string' ? localItem.updatedAt : undefined,
            remoteUpdatedAt: deletionMeta.deletedAt,
            localDeviceId: typeof localItem.deviceId === 'string' ? localItem.deviceId : undefined,
            remoteDeviceId: deletionMeta.deletedByDevice,
            deletionMetadata: deletionMeta,
          });
        } else {
          localOnlyCount += 1;
          const locDesc = describeAccountingRecord(key, localItem);
          otherConflicts.push({
            collection: key,
            collectionLabel: label,
            id,
            title: locDesc.title,
            conflictKind: 'local_only',
            localSummary: locDesc.summary,
            remoteSummary: 'در نسخه ابری / همتا وجود ندارد',
            fieldDiffs: [],
            localUpdatedAt: typeof localItem.updatedAt === 'string' ? localItem.updatedAt : undefined,
            localDeviceId: typeof localItem.deviceId === 'string' ? localItem.deviceId : undefined,
          });
        }
      } else if (!localItem && remoteItem) {
        if (localDeletedIds.has(id)) {
          modifiedCount += 1;
          deletedVsModifiedCount += 1;
          const remDesc = describeAccountingRecord(key, remoteItem);
          const deletionMeta = extractDeletionMeta(
            'local',
            localTombstonesRoot[key]?.[id],
            localDeletedRowsById.get(id)
          );
          modifiedConflicts.push({
            collection: key,
            collectionLabel: label,
            id,
            title: remDesc.title,
            conflictKind: 'deleted_vs_modified',
            localSummary: 'در این دستگاه حذف شده است (تعارض حذف و ویرایش)',
            remoteSummary: remDesc.summary,
            fieldDiffs: [
              {
                field: '_deleted',
                label: 'وضعیت رکورد',
                localValue: deletionMeta.deletedAt
                  ? `حذف‌شده در ${deletionMeta.deletedAt}`
                  : 'حذف‌شده (تومب‌استون)',
                remoteValue: 'موجود در نسخه مقابل',
              },
            ],
            localUpdatedAt: deletionMeta.deletedAt,
            remoteUpdatedAt: typeof remoteItem.updatedAt === 'string' ? remoteItem.updatedAt : undefined,
            localDeviceId: deletionMeta.deletedByDevice,
            remoteDeviceId: typeof remoteItem.deviceId === 'string' ? remoteItem.deviceId : undefined,
            deletionMetadata: deletionMeta,
          });
        } else {
          remoteOnlyCount += 1;
          const remDesc = describeAccountingRecord(key, remoteItem);
          otherConflicts.push({
            collection: key,
            collectionLabel: label,
            id,
            title: remDesc.title,
            conflictKind: 'remote_only',
            localSummary: 'در نسخه محلی این دستگاه وجود ندارد',
            remoteSummary: remDesc.summary,
            fieldDiffs: [],
            remoteUpdatedAt: typeof remoteItem.updatedAt === 'string' ? remoteItem.updatedAt : undefined,
            remoteDeviceId: typeof remoteItem.deviceId === 'string' ? remoteItem.deviceId : undefined,
          });
        }
      }
    }
  }

  const oversellReport = detectMultiDeviceInventoryOversell({
    baselineProducts: baselinePayload ? getCollectionArray(baselinePayload, 'products') : undefined,
    baselineInvoices: baselinePayload ? getCollectionArray(baselinePayload, 'invoices') : undefined,
    localProducts: getCollectionArray(localPayload, 'products'),
    remoteProducts: getCollectionArray(remotePayload, 'products'),
    localInvoices: getCollectionArray(localPayload, 'invoices'),
    remoteInvoices: getCollectionArray(remotePayload, 'invoices'),
  });

  const oversellPreviews: ConflictingDocPreview[] = oversellReport.conflicts.map((ov) => ({
    collection: 'products',
    collectionLabel: 'کسری فروش هم‌زمان آفلاین',
    id: ov.productId,
    title: `کسری موجودی: ${ov.productName}`,
    conflictKind: 'modified',
    localSummary: `فروش آفلاین این دستگاه: ${toPersianDigits(String(ov.localSoldQty))} (پایه: ${toPersianDigits(String(ov.baselineStock))})`,
    remoteSummary: `فروش همتا: ${toPersianDigits(String(ov.remoteSoldQty))} · جمع ${toPersianDigits(String(ov.combinedSoldQty))} · کسری ${toPersianDigits(String(ov.shortageQty))}`,
    fieldDiffs: [
      {
        field: 'stock',
        label: 'موجودی / فروش هم‌زمان',
        localValue: toPersianDigits(String(ov.localSoldQty)),
        remoteValue: `${toPersianDigits(String(ov.remoteSoldQty))} (کسری ${toPersianDigits(String(ov.shortageQty))})`,
      },
    ],
  }));

  const allConflicts = [...oversellPreviews, ...modifiedConflicts, ...otherConflicts];
  const previews = allConflicts.slice(0, 8);
  const totalConflictingDocs =
    modifiedCount + localOnlyCount + remoteOnlyCount || oversellReport.conflicts.length;
  const hasFinancialConflicts =
    oversellReport.hasOversellConflict ||
    allConflicts.some((c) => FINANCIAL_COLLECTIONS.has(c.collection));

  return {
    hasConflicts: totalConflictingDocs > 0 || oversellReport.hasOversellConflict,
    totalConflictingDocs,
    modifiedCount,
    localOnlyCount,
    remoteOnlyCount,
    deletedVsModifiedCount,
    hasFinancialConflicts,
    localCounts,
    remoteCounts,
    previews,
    allConflicts,
    ...(oversellReport.hasOversellConflict
      ? { oversellConflicts: oversellReport.conflicts }
      : {}),
  };
}

function isVoucherRecordBalanced(v: Record<string, unknown>): boolean {
  const lines = Array.isArray(v.lines) ? v.lines : [];
  if (lines.length < 2) return false;
  try {
    let sumD = 0n;
    let sumC = 0n;
    for (const ln of lines) {
      if (!ln || typeof ln !== 'object') return false;
      const obj = ln as Record<string, unknown>;
      const d = toExactIrrBigInt((obj.debit ?? 0) as number | string | null | undefined);
      const c = toExactIrrBigInt((obj.credit ?? 0) as number | string | null | undefined);
      if (d < 0n || c < 0n || (d === 0n && c === 0n) || (d > 0n && c > 0n)) {
        return false;
      }
      sumD += d;
      sumC += c;
    }
    return sumD > 0n && sumD === sumC;
  } catch {
    return false;
  }
}

export interface SafeManualMergeResult {
  ok: boolean;
  mergedSnapshotJson?: string;
  appliedChoicesCount: number;
  error?: string;
}

/**
 * Safely constructs a merged snapshot JSON when the user picks per-record choices in
 * `SyncConflictResolutionModal`, validating voucher double-entry balance and multi-device
 * inventory oversell invariants before committing.
 */
export function buildSafeManualMergedSnapshot(input: {
  localSnapshotJson: string;
  remoteSnapshotJson: string;
  recordChoices: Record<string, 'local' | 'remote'>;
  includeLocalOnly?: boolean;
  includeRemoteOnly?: boolean;
}): SafeManualMergeResult {
  const localRoot = safeParseJsonObject(input.localSnapshotJson);
  const remoteRoot = safeParseJsonObject(input.remoteSnapshotJson);
  if (!localRoot || !remoteRoot) {
    return {
      ok: false,
      appliedChoicesCount: 0,
      error: 'قالب اسنپ‌شات محلی یا ابری برای ادغام دستی معتبر نیست.',
    };
  }

  const includeLocalOnly = input.includeLocalOnly !== false;
  const includeRemoteOnly = input.includeRemoteOnly !== false;
  const mergedRoot: Record<string, unknown> = { ...localRoot };
  let appliedChoicesCount = 0;

  for (const { key } of COLLECTION_META) {
    const localArr = getCollectionArray(localRoot, key).filter((i) => !i.isDeleted);
    const remoteArr = getCollectionArray(remoteRoot, key).filter((i) => !i.isDeleted);

    const localMap = new Map<string, Record<string, unknown>>();
    for (const r of localArr) {
      const id = String(r.id || r.uuid || '');
      if (id) localMap.set(id, r);
    }
    const remoteMap = new Map<string, Record<string, unknown>>();
    for (const r of remoteArr) {
      const id = String(r.id || r.uuid || '');
      if (id) remoteMap.set(id, r);
    }

    const allIds = Array.from(new Set([...localMap.keys(), ...remoteMap.keys()]));
    const nextRows: Record<string, unknown>[] = [];

    for (const id of allIds) {
      const l = localMap.get(id);
      const r = remoteMap.get(id);
      const choiceKey = `${key}:${id}`;
      const chosenSide = input.recordChoices[choiceKey];

      if (l && r) {
        if (normalizeRecordForComparison(l) === normalizeRecordForComparison(r)) {
          nextRows.push(l);
        } else {
          appliedChoicesCount += 1;
          nextRows.push(chosenSide === 'remote' ? r : l);
        }
      } else if (l && !r) {
        if (chosenSide === 'remote') {
          appliedChoicesCount += 1;
          // User explicitly accepted remote absence/deletion
        } else if (chosenSide === 'local' || includeLocalOnly) {
          if (chosenSide === 'local') appliedChoicesCount += 1;
          nextRows.push(l);
        }
      } else if (!l && r) {
        if (chosenSide === 'local') {
          appliedChoicesCount += 1;
          // User explicitly kept local deletion/absence
        } else if (chosenSide === 'remote' || includeRemoteOnly) {
          if (chosenSide === 'remote') appliedChoicesCount += 1;
          nextRows.push(r);
        }
      }
    }
    mergedRoot[key] = nextRows;
  }

  // Validate accounting invariants on the merged output before allowing commit
  const mergedVouchers = getCollectionArray(mergedRoot, 'vouchers');
  for (const v of mergedVouchers) {
    if (!isVoucherRecordBalanced(v)) {
      const vNum = v.voucherNumber ?? v.id ?? '?';
      return {
        ok: false,
        appliedChoicesCount,
        error: `ادغام دستی متوقف شد: سند #${String(vNum)} در ترکیب انتخاب‌شده تراز دوبل یا مبالغ صحیح ریالی معتبر ندارد.`,
      };
    }
  }

  const oversellCheck = detectMultiDeviceInventoryOversell({
    localProducts: getCollectionArray(mergedRoot, 'products'),
    remoteProducts: getCollectionArray(mergedRoot, 'products'),
    localInvoices: getCollectionArray(mergedRoot, 'invoices'),
    remoteInvoices: getCollectionArray(mergedRoot, 'invoices'),
  });
  if (oversellCheck.hasOversellConflict) {
    return {
      ok: false,
      appliedChoicesCount,
      error: `ادغام دستی متوقف شد: در نتیجه ترکیبی کسری موجودی کالا («${oversellCheck.conflicts[0]?.productName || ''}») وجود دارد.`,
    };
  }

  mergedRoot.exportedAt = new Date().toISOString();
  return {
    ok: true,
    mergedSnapshotJson: JSON.stringify(mergedRoot),
    appliedChoicesCount,
  };
}

export interface UnacknowledgedLocalMutationReport {
  hasUnacknowledgedMutations: boolean;
  outboxCount: number;
  localOnlyCount: number;
  modifiedCount: number;
  deletedVsModifiedCount: number;
  dirtyNormalizedCount: number;
  reasons: string[];
}

export function inspectUnacknowledgedLocalMutations(input: {
  localSnapshotJson: string;
  remoteSnapshotJson?: string | null;
  pendingOutboxCount?: number;
  hasPendingSyncOperation?: boolean;
  dirtyNormalizedCount?: number;
}): UnacknowledgedLocalMutationReport {
  const outboxCount = Math.max(0, Number(input.pendingOutboxCount || 0));
  const dirtyNormalizedCount = Math.max(0, Number(input.dirtyNormalizedCount || 0));
  const reasons: string[] = [];

  if (outboxCount > 0) {
    reasons.push(
      `${toPersianDigits(outboxCount)} عملیات تاییدنشده در صف آفلاین (sync_outbox) منتظر ارسال است.`
    );
  }
  if (input.hasPendingSyncOperation) {
    reasons.push('یک تراکنش همگام‌سازی در حال ارسال و تاییدنشده روی این دستگاه ثبت شده است.');
  }
  if (dirtyNormalizedCount > 0) {
    reasons.push(
      `${toPersianDigits(dirtyNormalizedCount)} تغییر محلی رکوردی هنوز به سرور ارسال نشده است.`
    );
  }

  let localOnlyCount = 0;
  let modifiedCount = 0;
  let deletedVsModifiedCount = 0;
  if (input.remoteSnapshotJson) {
    const diff = analyzeAccountingSnapshotConflict(
      input.localSnapshotJson,
      input.remoteSnapshotJson
    );
    localOnlyCount = diff.localOnlyCount;
    modifiedCount = diff.modifiedCount;
    deletedVsModifiedCount = diff.deletedVsModifiedCount;
    if (localOnlyCount > 0) {
      reasons.push(
        `${toPersianDigits(localOnlyCount)} سند/رکورد فقط روی این دستگاه ایجاد شده و در نسخه ابری وجود ندارد.`
      );
    }
    if (modifiedCount > 0) {
      reasons.push(
        `${toPersianDigits(modifiedCount)} سند/رکورد در این دستگاه با نسخه مقابل تفاوت دارد.`
      );
    }
    if (deletedVsModifiedCount > 0) {
      reasons.push(
        `${toPersianDigits(deletedVsModifiedCount)} مورد تعارض حذف و ویرایش وجود دارد.`
      );
    }
  }

  const hasUnacknowledgedMutations =
    outboxCount > 0 ||
    Boolean(input.hasPendingSyncOperation) ||
    dirtyNormalizedCount > 0 ||
    localOnlyCount > 0 ||
    modifiedCount > 0;

  return {
    hasUnacknowledgedMutations,
    outboxCount,
    localOnlyCount,
    modifiedCount,
    deletedVsModifiedCount,
    dirtyNormalizedCount,
    reasons,
  };
}

export type OutboxArchiveErrorCode =
  | 'OUTBOX_ARCHIVE_IDB_UNAVAILABLE'
  | 'OUTBOX_ARCHIVE_TX_FAILED'
  | 'OUTBOX_ARCHIVE_INCOMPLETE'
  | 'OUTBOX_ARCHIVE_STORAGE_FAILED'
  | 'OUTBOX_ARCHIVE_FAILED';

export interface OutboxArchiveResult {
  ok: boolean;
  expectedCount: number;
  archivedCount: number;
  verifiedRemainingPendingCount: number;
  preRestoreBackupId: string;
  code?: OutboxArchiveErrorCode;
  error?: string;
}

/**
 * Aggregates multiple outbox archival stores (e.g. localStorage offline outbox + IndexedDB syncOutbox)
 * with strict fail-closed semantics: if ANY store fails or leaves remaining pending items, the combined
 * result fails closed (`ok: false`).
 */
export function combineOutboxArchiveResults(
  results: OutboxArchiveResult[],
  preRestoreBackupId: string
): OutboxArchiveResult {
  let expectedCount = 0;
  let archivedCount = 0;
  let verifiedRemainingPendingCount = 0;
  let hasUnknownCount = false;
  let firstFailure: OutboxArchiveResult | null = null;

  for (const res of results) {
    const validCounts =
      Number.isInteger(res.expectedCount) &&
      res.expectedCount >= 0 &&
      Number.isInteger(res.archivedCount) &&
      res.archivedCount >= 0 &&
      Number.isInteger(res.verifiedRemainingPendingCount) &&
      res.verifiedRemainingPendingCount >= 0;

    if (!validCounts) {
      hasUnknownCount = true;
    } else {
      expectedCount += res.expectedCount;
      archivedCount += res.archivedCount;
      verifiedRemainingPendingCount += res.verifiedRemainingPendingCount;
    }

    const storeFailed =
      !res.ok ||
      !validCounts ||
      res.verifiedRemainingPendingCount > 0 ||
      res.archivedCount < res.expectedCount;
    if (storeFailed && !firstFailure) {
      firstFailure = res;
    }
  }

  if (firstFailure || hasUnknownCount || verifiedRemainingPendingCount > 0 || archivedCount < expectedCount) {
    return {
      ok: false,
      expectedCount: hasUnknownCount ? -1 : expectedCount,
      archivedCount,
      verifiedRemainingPendingCount: hasUnknownCount ? -1 : verifiedRemainingPendingCount,
      preRestoreBackupId,
      code: firstFailure?.code ?? 'OUTBOX_ARCHIVE_INCOMPLETE',
      error:
        firstFailure?.error ??
        `بایگانی صف عملیات ناقص ماند (موردانتظار: ${expectedCount}، بایگانی‌شده: ${archivedCount}، باقیمانده: ${verifiedRemainingPendingCount}).`,
    };
  }

  return {
    ok: true,
    expectedCount,
    archivedCount,
    verifiedRemainingPendingCount: 0,
    preRestoreBackupId,
  };
}

export interface SafeRemoteRestoreResult {
  ok: boolean;
  preRestoreBackupId?: string;
  archivedOutboxCount?: number;
  archiveResult?: OutboxArchiveResult;
  recoverableBackupPreserved?: boolean;
  blockedReason?:
    | 'UNACKNOWLEDGED_AUTO_RESTORE_BLOCKED'
    | 'EXPLICIT_CONFIRMATION_REQUIRED'
    | 'PRE_RESTORE_BACKUP_FAILED'
    | 'OUTBOX_ARCHIVE_FAILED'
    | 'REMOTE_IMPORT_FAILED';
  error?: string;
}

/**
 * Safe remote-restore execution guard used by both useDualCloudSync and useLocalFirstMeshSync:
 * 1. NEVER allows automatic silent `restore_remote` to discard unacknowledged local mutations.
 * 2. Requires explicit interactive confirmation whenever unacknowledged local changes exist.
 * 3. Persists a durable `pre_remote_restore_guard` snapshot BEFORE applying remote state; aborts if persistence fails.
 * 4. Archives pending outbox items (`archived_before_remote_restore`) with post-transaction verification;
 *    aborts BEFORE `applyRemoteImport` if archival fails, is partial, or leaves remaining pending items.
 * 5. Preserves both pre-restore safety backup and archived outbox items intact if `applyRemoteImport` fails.
 */
export async function executeSafeRemoteRestore(params: {
  source: 'dual_cloud' | 'p2p_mesh' | 'explicit_pull';
  localSnapshotJson: string;
  remoteSnapshotJson: string;
  pendingOutboxCount?: number;
  hasPendingSyncOperation?: boolean;
  dirtyNormalizedCount?: number;
  isAutoResolved?: boolean;
  confirmDiscardUnacknowledged?: boolean;
  schemaVersion: number;
  savePreBackup: (rec: PreUpdateSafetyBackupRecord) => Promise<boolean>;
  archivePendingOutbox: (preRestoreBackupId: string) => Promise<OutboxArchiveResult | number>;
  applyRemoteImport: (remoteJson: string) => boolean;
}): Promise<SafeRemoteRestoreResult> {
  const unacked = inspectUnacknowledgedLocalMutations({
    localSnapshotJson: params.localSnapshotJson,
    remoteSnapshotJson: params.remoteSnapshotJson,
    pendingOutboxCount: params.pendingOutboxCount,
    hasPendingSyncOperation: params.hasPendingSyncOperation,
    dirtyNormalizedCount: params.dirtyNormalizedCount,
  });

  if (params.isAutoResolved && unacked.hasUnacknowledgedMutations) {
    return {
      ok: false,
      blockedReason: 'UNACKNOWLEDGED_AUTO_RESTORE_BLOCKED',
      error:
        'بازگردانی خودکار نسخه مقابل به‌دلیل وجود تغییرات محلی تاییدنشده مسدود شد؛ تایید کاربر الزامی است.',
    };
  }

  if (unacked.hasUnacknowledgedMutations && !params.confirmDiscardUnacknowledged) {
    return {
      ok: false,
      blockedReason: 'EXPLICIT_CONFIRMATION_REQUIRED',
      error:
        'پیش از جایگزینی نسخه ابری روی تغییرات محلی تاییدنشده، تایید صریح کاربر الزامی است.',
    };
  }

  const backupId = `pre_restore_${params.source}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const sha256 = await computeSnapshotSha256Hex(params.localSnapshotJson);
  const backupSaved = await params.savePreBackup({
    id: backupId,
    reason: 'pre_remote_restore_guard',
    schemaVersion: params.schemaVersion,
    sha256,
    snapshotJson: params.localSnapshotJson,
    createdAt: new Date().toISOString(),
    metadata: {
      source: params.source,
      unacknowledgedReport: unacked,
    },
  });

  if (!backupSaved) {
    return {
      ok: false,
      blockedReason: 'PRE_RESTORE_BACKUP_FAILED',
      error:
        'ذخیره نسخه پشتیبان ایمنی پیش از بازگردانی ابری ناموفق بود؛ برای جلوگیری از از بین رفتن داده‌های محلی بازگردانی متوقف شد.',
    };
  }

  let archivedOutboxCount = 0;
  let archiveResult: OutboxArchiveResult;
  try {
    const rawArchive = await params.archivePendingOutbox(backupId);
    if (typeof rawArchive === 'number') {
      if (!Number.isFinite(rawArchive) || rawArchive < 0) {
        throw new Error('invalid_archived_outbox_count');
      }
      const expectedMin = Math.max(0, Number(params.pendingOutboxCount || 0));
      if (expectedMin > 0 && rawArchive < expectedMin) {
        archiveResult = {
          ok: false,
          expectedCount: expectedMin,
          archivedCount: rawArchive,
          verifiedRemainingPendingCount: expectedMin - rawArchive,
          preRestoreBackupId: backupId,
          code: 'OUTBOX_ARCHIVE_INCOMPLETE',
          error: `بایگانی صف عملیات ناقص است (بایگانی‌شده: ${rawArchive} از ${expectedMin})؛ بازگردانی برای حفظ داده‌ها متوقف شد.`,
        };
      } else {
        archiveResult = {
          ok: true,
          expectedCount: Math.max(expectedMin, rawArchive),
          archivedCount: rawArchive,
          verifiedRemainingPendingCount: 0,
          preRestoreBackupId: backupId,
        };
      }
    } else if (rawArchive && typeof rawArchive === 'object') {
      const validCounts =
        Number.isInteger(rawArchive.expectedCount) &&
        rawArchive.expectedCount >= 0 &&
        Number.isInteger(rawArchive.archivedCount) &&
        rawArchive.archivedCount >= 0 &&
        Number.isInteger(rawArchive.verifiedRemainingPendingCount) &&
        rawArchive.verifiedRemainingPendingCount >= 0;
      const expectedMin = Math.max(0, Number(params.pendingOutboxCount || 0));
      const complete =
        rawArchive.ok === true &&
        validCounts &&
        rawArchive.verifiedRemainingPendingCount === 0 &&
        rawArchive.archivedCount >= rawArchive.expectedCount &&
        (expectedMin === 0 || rawArchive.archivedCount >= expectedMin);

      archiveResult = complete
        ? {
            ...rawArchive,
            ok: true,
            preRestoreBackupId: rawArchive.preRestoreBackupId || backupId,
          }
        : {
            ...rawArchive,
            ok: false,
            preRestoreBackupId: rawArchive.preRestoreBackupId || backupId,
            code: rawArchive.code || 'OUTBOX_ARCHIVE_INCOMPLETE',
            error:
              rawArchive.error ||
              'تایید بایگانی کامل صف عملیات محلی پیش از بازگردانی ناموفق بود؛ عملیات بازگردانی متوقف شد.',
          };
    } else {
      throw new Error('invalid_outbox_archive_result');
    }

    if (!archiveResult.ok) {
      return {
        ok: false,
        preRestoreBackupId: backupId,
        archivedOutboxCount: Math.max(0, Number(archiveResult.archivedCount) || 0),
        archiveResult,
        recoverableBackupPreserved: true,
        blockedReason: 'OUTBOX_ARCHIVE_FAILED',
        error:
          archiveResult.error ||
          'بایگانی ایمن صف عملیات محلی پیش از بازگردانی ناموفق بود؛ برای جلوگیری از حذف داده‌های صف، بازگردانی متوقف شد.',
      };
    }
    archivedOutboxCount = archiveResult.archivedCount;
  } catch (err) {
    const failedResult: OutboxArchiveResult = {
      ok: false,
      expectedCount: Math.max(0, Number(params.pendingOutboxCount || 0)),
      archivedCount: 0,
      verifiedRemainingPendingCount: Math.max(0, Number(params.pendingOutboxCount || 0)),
      preRestoreBackupId: backupId,
      code:
        err instanceof Error && typeof (err as unknown as { code?: unknown }).code === 'string'
          ? (err as unknown as { code: OutboxArchiveErrorCode }).code
          : 'OUTBOX_ARCHIVE_FAILED',
      error:
        err instanceof Error && err.message
          ? err.message
          : 'بایگانی ایمن صف عملیات محلی پیش از بازگردانی ناموفق بود؛ برای جلوگیری از حذف داده‌های صف، بازگردانی متوقف شد.',
    };
    return {
      ok: false,
      preRestoreBackupId: backupId,
      archivedOutboxCount: 0,
      archiveResult: failedResult,
      recoverableBackupPreserved: true,
      blockedReason: 'OUTBOX_ARCHIVE_FAILED',
      error: failedResult.error,
    };
  }

  let imported = false;
  let importErrorDetail: string | null = null;
  try {
    imported = Boolean(params.applyRemoteImport(params.remoteSnapshotJson));
  } catch (err) {
    imported = false;
    importErrorDetail = err instanceof Error && err.message ? err.message : 'remote_import_threw';
  }
  if (!imported) {
    return {
      ok: false,
      preRestoreBackupId: backupId,
      archivedOutboxCount,
      archiveResult,
      recoverableBackupPreserved: true,
      blockedReason: 'REMOTE_IMPORT_FAILED',
      error: importErrorDetail
        ? `اعمال اسنپ‌شات دریافتی با خطا مواجه شد (${importErrorDetail})؛ نسخه پشتیبان محلی و صف بایگانی‌شده شما محفوظ است.`
        : 'اعمال اسنپ‌شات دریافتی با خطا مواجه شد (نسخه پشتیبان محلی و صف بایگانی‌شده شما محفوظ است).',
    };
  }

  return {
    ok: true,
    preRestoreBackupId: backupId,
    archivedOutboxCount,
    archiveResult,
    recoverableBackupPreserved: true,
  };
}
