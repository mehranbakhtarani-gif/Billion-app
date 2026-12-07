/**
 * Operational Local IndexedDB Engine for Holoo Apex 9.6
 * Elevates IndexedDB from a backup-only store to the primary operational local
 * database with dedicated entity object stores, atomic multi-store commits, and
 * an idempotent multi-device sync outbox.
 */

import {
  decryptLocalBackupPayload,
  encryptLocalBackupPayload,
  getLocalBackupDeviceKey,
  getOrCreateLocalBackupDeviceKey,
} from './localBackupCrypto';

import {
  Account,
  AuditActivityLog,
  Cheque,
  CompanyProfile,
  CostCenter,
  CurrencyDefinition,
  ExchangeRateEntry,
  FixedAsset,
  ImportDossier,
  Invoice,
  Party,
  Product,
  RbacOperator,
  SalesOrder,
  SubcontractJob,
  Voucher,
} from '../types/accounting';

const OP_DB_NAME = 'holoo_apex_operational_db_v1';
export const OP_DB_VERSION = 3;
const OP_DB_REVISION_CHANNEL = 'holoo_apex_opdb_rev_v1';

export class OperationalRevisionConflictError extends Error {
  readonly code = 'LOCAL_REVISION_CONFLICT' as const;
  readonly expectedRevision: number;
  readonly actualRevision: number;
  constructor(expectedRevision: number, actualRevision: number) {
    super(
      `LOCAL_REVISION_CONFLICT: تعارض نسخه محلی بین تب‌های مرورگر (نسخه موردانتظار ${expectedRevision}، نسخه فعلی پایگاه داده ${actualRevision}).`
    );
    this.name = 'OperationalRevisionConflictError';
    this.expectedRevision = expectedRevision;
    this.actualRevision = actualRevision;
  }
}

export function broadcastOperationalRevision(localRevision: number, tabId: string): void {
  try {
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel(OP_DB_REVISION_CHANNEL);
    ch.postMessage({ type: 'opdb_revision', localRevision, tabId, at: Date.now() });
    ch.close();
  } catch {
    // Ignore in environments without BroadcastChannel
  }
}

export function subscribeOperationalRevisionChanges(
  tabId: string,
  onExternalRevision: (localRevision: number, fromTabId: string) => void
): () => void {
  try {
    if (typeof BroadcastChannel === 'undefined') return () => {};
    const ch = new BroadcastChannel(OP_DB_REVISION_CHANNEL);
    ch.onmessage = (evt: MessageEvent) => {
      const msg = evt.data as { type?: string; localRevision?: number; tabId?: string } | null;
      if (
        msg &&
        msg.type === 'opdb_revision' &&
        typeof msg.localRevision === 'number' &&
        msg.tabId &&
        msg.tabId !== tabId
      ) {
        onExternalRevision(msg.localRevision, msg.tabId);
      }
    };
    return () => {
      try {
        ch.close();
      } catch {
        // ignore
      }
    };
  } catch {
    return () => {};
  }
}

/**
 * Strict BigInt double-entry voucher validation for atomic IndexedDB commits.
 * Rejects fractional Rials, negative/zero/dual-sided lines, unbalanced sums (even > 2^53-1),
 * and header-vs-line total mismatches before any object store write commits.
 */
export function assertOperationalVoucherBalanced(v: Voucher): void {
  if (!v || !v.id || !Array.isArray(v.lines) || v.lines.length < 2) {
    throw new Error('ATOMIC_ROLLBACK_INVALID_VOUCHER: سند حسابداری باید حداقل ۲ ردیف معتبر داشته باشد.');
  }
  let sumDBig = 0n;
  let sumCBig = 0n;
  for (const l of v.lines) {
    const rawD = Number(l?.debit ?? 0);
    const rawC = Number(l?.credit ?? 0);
    if (!Number.isSafeInteger(rawD) || !Number.isSafeInteger(rawC) || rawD < 0 || rawC < 0) {
      throw new Error(
        'ATOMIC_ROLLBACK_NON_INTEGER_RIAL: مبالغ آرتیکل سند باید عدد صحیح ریالی غیرمنفی (بدون اعشار) باشند.'
      );
    }
    if ((rawD === 0 && rawC === 0) || (rawD > 0 && rawC > 0)) {
      throw new Error(
        'ATOMIC_ROLLBACK_INVALID_VOUCHER_LINE: آرتیکل صفر یا هم‌زمان بدهکار و بستانکار مجاز نیست.'
      );
    }
    sumDBig += BigInt(rawD);
    sumCBig += BigInt(rawC);
  }
  if (sumDBig <= 0n || sumDBig !== sumCBig) {
    throw new Error(
      `ATOMIC_ROLLBACK_UNBALANCED_VOUCHER: سند حسابداری تراز نیست (بدهکار=${sumDBig.toString()}، بستانکار=${sumCBig.toString()}).`
    );
  }
  if (v.totalDebit !== undefined && v.totalDebit !== null) {
    const hd = Number(v.totalDebit);
    if (!Number.isSafeInteger(hd) || BigInt(hd) !== sumDBig) {
      throw new Error(
        `ATOMIC_ROLLBACK_UNBALANCED_VOUCHER: جمع بدهکار سربرگ سند (${v.totalDebit}) با مجموع آرتیکل‌ها (${sumDBig.toString()}) برابر نیست.`
      );
    }
  }
  if (v.totalCredit !== undefined && v.totalCredit !== null) {
    const hc = Number(v.totalCredit);
    if (!Number.isSafeInteger(hc) || BigInt(hc) !== sumCBig) {
      throw new Error(
        `ATOMIC_ROLLBACK_UNBALANCED_VOUCHER: جمع بستانکار سربرگ سند (${v.totalCredit}) با مجموع آرتیکل‌ها (${sumCBig.toString()}) برابر نیست.`
      );
    }
  }
}

export const OPERATIONAL_STORES = [
  'meta',
  'accounts',
  'parties',
  'products',
  'vouchers',
  'invoices',
  'cheques',
  'employees',
  'assets',
  'costCenters',
  'currencies',
  'exchangeRates',
  'importDossiers',
  'salesOrders',
  'subcontractJobs',
  'rbacOperators',
  'auditLogs',
  'syncOutbox',
  'syncInbox',
  'localProfiles',
  'warehouses',
  'taxReports',
  'preUpdateBackups',
] as const;

export type OperationalStoreName = (typeof OPERATIONAL_STORES)[number];

export interface OperationalWorkspaceData {
  profile: CompanyProfile;
  accounts: Account[];
  parties: Party[];
  products: Product[];
  vouchers: Voucher[];
  invoices: Invoice[];
  cheques: Cheque[];
  employees: import('../types/accounting').Employee[];
  assets: FixedAsset[];
  costCenters: CostCenter[];
  currencies: CurrencyDefinition[];
  exchangeRates: ExchangeRateEntry[];
  importDossiers: ImportDossier[];
  salesOrders: SalesOrder[];
  subcontractJobs: SubcontractJob[];
  rbacOperators: RbacOperator[];
  auditLogs: AuditActivityLog[];
  localRevision?: number;
  updatedAt?: string;
}

export interface SyncOutboxOperation {
  operationId: string;
  target: 'supabase';
  workspaceId: string;
  deviceId: string;
  clientRevision: number;
  payloadHash: string;
  createdAt: string;
  retryCount: number;
  nextRetryAt?: string;
  lastError?: string;
  status: 'pending' | 'synced' | 'conflict' | 'archived_before_remote_restore';
  archivedAt?: string;
  preRestoreBackupId?: string;
  archiveReason?: string;
}

export interface SyncInboxRecord {
  operationId: string;
  sourceDeviceId: string;
  payloadHash: string;
  receivedAt: string;
}

export interface OperationalDbStats {
  supported: boolean;
  ready: boolean;
  dbName: string;
  storeCount: number;
  totalRecords: number;
  pendingOutboxCount: number;
  localRevision: number;
  lastCommitAt: string | null;
}

function isIndexedDbAvailable(): boolean {
  return typeof window !== 'undefined' && typeof window.indexedDB !== 'undefined';
}

function openOperationalDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!isIndexedDbAvailable()) {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = window.indexedDB.open(OP_DB_NAME, OP_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      const upgradeTx = req.transaction;
      for (const storeName of OPERATIONAL_STORES) {
        let store: IDBObjectStore;
        if (!db.objectStoreNames.contains(storeName)) {
          if (storeName === 'meta') {
            store = db.createObjectStore(storeName, { keyPath: 'key' });
          } else if (storeName === 'syncOutbox' || storeName === 'syncInbox') {
            store = db.createObjectStore(storeName, { keyPath: 'operationId' });
          } else if (storeName === 'localProfiles') {
            store = db.createObjectStore(storeName, { keyPath: 'workspaceId' });
          } else {
            store = db.createObjectStore(storeName, { keyPath: 'id' });
          }
        } else if (upgradeTx) {
          store = upgradeTx.objectStore(storeName);
        } else {
          continue;
        }

        const ensureIndex = (name: string, keyPath: string) => {
          if (!store.indexNames.contains(name)) {
            store.createIndex(name, keyPath, { unique: false });
          }
        };

        if (storeName === 'syncOutbox') {
          ensureIndex('status', 'status');
          ensureIndex('createdAt', 'createdAt');
          ensureIndex('nextRetryAt', 'nextRetryAt');
        } else if (storeName === 'syncInbox') {
          ensureIndex('receivedAt', 'receivedAt');
        } else if (storeName === 'vouchers') {
          ensureIndex('date', 'date');
          ensureIndex('status', 'status');
          ensureIndex('voucherNumber', 'voucherNumber');
        } else if (storeName === 'invoices') {
          ensureIndex('date', 'date');
          ensureIndex('partyId', 'partyId');
          ensureIndex('status', 'status');
        } else if (storeName === 'products') {
          ensureIndex('warehouse', 'warehouse');
          ensureIndex('sku', 'sku');
        } else if (storeName === 'cheques') {
          ensureIndex('dueDate', 'dueDate');
          ensureIndex('status', 'status');
        } else if (storeName === 'preUpdateBackups') {
          ensureIndex('createdAt', 'createdAt');
        } else if (storeName === 'taxReports') {
          ensureIndex('period', 'period');
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open operational IndexedDB'));
    req.onblocked = () =>
      reject(new Error('Operational IndexedDB is blocked by another open tab/connection'));
  });
}

function readAllFromStore<T>(tx: IDBTransaction, storeName: OperationalStoreName): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve((req.result as T[]) ?? []);
    req.onerror = () => reject(req.error);
  });
}

const lastCommittedStoreSignatures = new Map<OperationalStoreName, Map<string, string>>();

function computeRecordSignature(item: unknown): string {
  try {
    return JSON.stringify(item);
  } catch {
    return String(Date.now());
  }
}

export function resetOperationalDiffCache(): void {
  lastCommittedStoreSignatures.clear();
}

function syncStoreContentsIncremental<T extends { id: string }>(
  tx: IDBTransaction,
  storeName: OperationalStoreName,
  items: T[]
): void {
  const store = tx.objectStore(storeName);
  const prevMap = lastCommittedStoreSignatures.get(storeName);
  const nextMap = new Map<string, string>();

  if (!prevMap) {
    // First write in this session: synchronize full store and seed diff cache
    store.clear();
    for (const item of items) {
      if (item && typeof item.id === 'string' && item.id.length > 0) {
        store.put(item);
        nextMap.set(item.id, computeRecordSignature(item));
      }
    }
    lastCommittedStoreSignatures.set(storeName, nextMap);
    return;
  }

  for (const item of items) {
    if (!item || typeof item.id !== 'string' || item.id.length === 0) continue;
    const sig = computeRecordSignature(item);
    nextMap.set(item.id, sig);
    if (prevMap.get(item.id) !== sig) {
      store.put(item);
    }
  }

  for (const oldId of prevMap.keys()) {
    if (!nextMap.has(oldId)) {
      store.delete(oldId);
    }
  }

  lastCommittedStoreSignatures.set(storeName, nextMap);
}

/**
 * Persists the operational accounting dataset atomically in a single
 * IndexedDB readwrite transaction using incremental per-record diffing
 * so unchanged stores and records are never unnecessarily cleared or rewritten.
 */
export async function saveOperationalWorkspaceTx(
  data: OperationalWorkspaceData,
  options?: {
    expectedLocalRevision?: number;
    dbOverride?: IDBDatabase;
    tabId?: string;
  }
): Promise<{ localRevision: number; committedAt: string } | null> {
  const usingOverride = Boolean(options?.dbOverride);
  if (!usingOverride && !isIndexedDbAvailable()) return null;

  const runCommit = async (): Promise<{ localRevision: number; committedAt: string }> => {
    const db = options?.dbOverride ?? (await openOperationalDb());
    const committedAt = new Date().toISOString();
    const closeIfOwned = () => {
      if (!usingOverride) {
        try {
          db.close();
        } catch {
          // ignore
        }
      }
    };

    return new Promise((resolve, reject) => {
      const entityStores: OperationalStoreName[] = [
        'meta',
        'accounts',
        'parties',
        'products',
        'vouchers',
        'invoices',
        'cheques',
        'employees',
        'assets',
        'costCenters',
        'currencies',
        'exchangeRates',
        'importDossiers',
        'salesOrders',
        'subcontractJobs',
        'rbacOperators',
        'auditLogs',
      ];
      let settled = false;
      let conflictErr: OperationalRevisionConflictError | null = null;
      try {
        const tx = db.transaction(entityStores, 'readwrite');
        const metaStore = tx.objectStore('meta');
        const revReq = metaStore.get('workspace_meta');

        let nextRevision = Math.max(1, Number(data.localRevision) || 1);

        revReq.onsuccess = () => {
          const existing = revReq.result as { localRevision?: number } | undefined;
          const currentRev =
            existing && typeof existing.localRevision === 'number' ? existing.localRevision : 0;

          if (
            options?.expectedLocalRevision !== undefined &&
            currentRev > options.expectedLocalRevision
          ) {
            conflictErr = new OperationalRevisionConflictError(
              options.expectedLocalRevision,
              currentRev
            );
            try {
              tx.abort();
            } catch {
              // ignore if already aborting
            }
            return;
          }

          if (currentRev > 0) {
            nextRevision = Math.max(nextRevision, currentRev + 1);
          }

          metaStore.put({
            key: 'profile',
            value: data.profile,
            updatedAt: committedAt,
          });
          metaStore.put({
            key: 'workspace_meta',
            localRevision: nextRevision,
            updatedAt: committedAt,
            schemaVersion: OP_DB_VERSION,
          });

          syncStoreContentsIncremental(tx, 'accounts', data.accounts);
          syncStoreContentsIncremental(tx, 'parties', data.parties);
          syncStoreContentsIncremental(tx, 'products', data.products);
          syncStoreContentsIncremental(tx, 'vouchers', data.vouchers);
          syncStoreContentsIncremental(tx, 'invoices', data.invoices);
          syncStoreContentsIncremental(tx, 'cheques', data.cheques);
          syncStoreContentsIncremental(tx, 'employees', data.employees);
          syncStoreContentsIncremental(tx, 'assets', data.assets);
          syncStoreContentsIncremental(tx, 'costCenters', data.costCenters);
          syncStoreContentsIncremental(tx, 'currencies', data.currencies);
          syncStoreContentsIncremental(tx, 'exchangeRates', data.exchangeRates);
          syncStoreContentsIncremental(tx, 'importDossiers', data.importDossiers);
          syncStoreContentsIncremental(tx, 'salesOrders', data.salesOrders);
          syncStoreContentsIncremental(tx, 'subcontractJobs', data.subcontractJobs);
          syncStoreContentsIncremental(tx, 'rbacOperators', data.rbacOperators);
          syncStoreContentsIncremental(tx, 'auditLogs', data.auditLogs);
        };

        tx.oncomplete = () => {
          if (settled) return;
          settled = true;
          closeIfOwned();
          if (options?.tabId) {
            broadcastOperationalRevision(nextRevision, options.tabId);
          }
          resolve({ localRevision: nextRevision, committedAt });
        };
        tx.onerror = () => {
          if (settled) return;
          settled = true;
          resetOperationalDiffCache();
          closeIfOwned();
          reject(conflictErr ?? tx.error ?? new Error('Operational IndexedDB commit failed'));
        };
        tx.onabort = () => {
          if (settled) return;
          settled = true;
          resetOperationalDiffCache();
          closeIfOwned();
          reject(conflictErr ?? tx.error ?? new Error('Operational IndexedDB transaction aborted'));
        };
      } catch (err) {
        if (!settled) {
          settled = true;
          resetOperationalDiffCache();
          closeIfOwned();
          reject(err);
        }
      }
    });
  };

  // Serialize cross-tab IndexedDB commits via Web Locks API when available in browser
  const navLocks =
    !usingOverride && typeof navigator !== 'undefined'
      ? (navigator as Navigator & {
          locks?: { request: <T>(name: string, cb: () => Promise<T>) => Promise<T> };
        }).locks
      : undefined;
  if (navLocks && typeof navLocks.request === 'function') {
    return navLocks.request('holoo_apex_opdb_write_lock', runCommit);
  }
  return runCommit();
}

/**
 * Atomic Invoice Commit directly in Operational IndexedDB:
 * Writes updated products (inventory/FIFO), double-entry voucher (ledger),
 * optional Sayadi cheque(s) (treasury), invoice, and workspace revision metadata
 * in a SINGLE IndexedDB readwrite transaction.
 *
 * If ANY entity fails integrity validation (e.g., unbalanced voucher, missing ID)
 * or ANY IndexedDB store write errors, `tx.abort()` immediately rolls back ALL
 * 5 object stores so zero partial writes can ever persist.
 */
export async function commitInvoiceOperationalTx(
  payload: {
    updatedProducts: Product[];
    voucher?: Voucher;
    cheque?: Cheque;
    cheques?: Cheque[];
    invoice: Invoice;
    outboxOperation?: SyncOutboxOperation;
  },
  options?: {
    dbOverride?: IDBDatabase;
    expectedLocalRevision?: number;
    tabId?: string;
  }
): Promise<boolean> {
  const runCommit = async (): Promise<boolean> => {
    const usingOverride = Boolean(options?.dbOverride);
    if (!usingOverride && !isIndexedDbAvailable()) return false;
    const db = options?.dbOverride ?? (await openOperationalDb());
    const committedAt = new Date().toISOString();

    const closeIfOwned = () => {
      if (!usingOverride) {
        try {
          db.close();
        } catch {
          // ignore close errors
        }
      }
    };

    const stores: OperationalStoreName[] = payload.outboxOperation
      ? ['meta', 'products', 'vouchers', 'cheques', 'invoices', 'syncOutbox']
      : ['meta', 'products', 'vouchers', 'cheques', 'invoices'];

    return new Promise((resolve, reject) => {
      let tx: IDBTransaction | null = null;
      let settled = false;
      let nextLocalRevision = 1;
      const abortAndReject = (err: unknown) => {
        if (tx) {
          try {
            tx.abort();
          } catch {
            // ignore if transaction already finished/aborted
          }
        }
        if (!settled) {
          settled = true;
          closeIfOwned();
          reject(err instanceof Error ? err : new Error(String(err || 'Atomic invoice IndexedDB rollback')));
        }
      };

      try {
        tx = db.transaction(stores, 'readwrite');

        // 1. Inventory (Products & FIFO/MWA layers)
        const prodStore = tx.objectStore('products');
        for (const prod of payload.updatedProducts) {
          if (!prod || typeof prod.id !== 'string' || !prod.id.trim() || !Number.isFinite(prod.stock)) {
            throw new Error('ATOMIC_ROLLBACK_INVALID_PRODUCT: شناسه یا موجودی کالا نامعتبر است.');
          }
          const req = prodStore.put(prod);
          req.onerror = () => abortAndReject(req.error ?? new Error('Product store write failed'));
        }

        // 2. General Ledger (Double-Entry Voucher) — enforce strict BigInt integer-Rial Debit === Credit balance
        if (payload.voucher) {
          assertOperationalVoucherBalanced(payload.voucher);
          const req = tx.objectStore('vouchers').put(payload.voucher);
          req.onerror = () => abortAndReject(req.error ?? new Error('Voucher store write failed'));
        }

        // 3. Treasury (Sayadi Cheques — single or multiple on create/cancel)
        const allCheques: Cheque[] = [
          ...(payload.cheque ? [payload.cheque] : []),
          ...(Array.isArray(payload.cheques) ? payload.cheques : []),
        ];
        if (allCheques.length > 0) {
          const chequeStore = tx.objectStore('cheques');
          for (const chq of allCheques) {
            if (!chq || typeof chq.id !== 'string' || !chq.id.trim() || !Number.isFinite(chq.amount) || chq.amount <= 0) {
              throw new Error('ATOMIC_ROLLBACK_INVALID_CHEQUE: اطلاعات چک خزانه نامعتبر است.');
            }
            const req = chequeStore.put(chq);
            req.onerror = () => abortAndReject(req.error ?? new Error('Cheque store write failed'));
          }
        }

        // 4. Invoice Document
        if (!payload.invoice || typeof payload.invoice.id !== 'string' || !payload.invoice.id.trim()) {
          throw new Error('ATOMIC_ROLLBACK_INVALID_INVOICE: شناسه فاکتور نامعتبر است.');
        }
        const invReq = tx.objectStore('invoices').put(payload.invoice);
        invReq.onerror = () => abortAndReject(invReq.error ?? new Error('Invoice store write failed'));

        // 5. Optional Atomic Sync Outbox Enqueue (same IndexedDB transaction = zero crash gap)
        if (payload.outboxOperation) {
          const outReq = tx.objectStore('syncOutbox').put(payload.outboxOperation);
          outReq.onerror = () => abortAndReject(outReq.error ?? new Error('Sync outbox write failed'));
        }

        // 6. Monotonic Workspace Revision Metadata + Optional Multi-Tab Optimistic Revision Guard
        const metaStore = tx.objectStore('meta');
        const revReq = metaStore.get('workspace_meta');
        revReq.onsuccess = () => {
          try {
            const existing = revReq.result as { localRevision?: number } | undefined;
            const currentRev = existing?.localRevision ?? 0;
            if (
              typeof options?.expectedLocalRevision === 'number' &&
              currentRev !== options.expectedLocalRevision
            ) {
              abortAndReject(new OperationalRevisionConflictError(options.expectedLocalRevision, currentRev));
              return;
            }
            nextLocalRevision = currentRev + 1;
            const metaPutReq = metaStore.put({
              key: 'workspace_meta',
              localRevision: nextLocalRevision,
              updatedAt: committedAt,
              schemaVersion: OP_DB_VERSION,
            });
            metaPutReq.onerror = () => abortAndReject(metaPutReq.error ?? new Error('Workspace meta write failed'));
          } catch (err) {
            abortAndReject(err);
          }
        };
        revReq.onerror = () => abortAndReject(revReq.error ?? new Error('Workspace meta read failed'));

        tx.oncomplete = () => {
          resetOperationalDiffCache();
          if (options?.tabId) {
            broadcastOperationalRevision(nextLocalRevision, options.tabId);
          }
          if (!settled) {
            settled = true;
            closeIfOwned();
            resolve(true);
          }
        };
        tx.onerror = () => {
          resetOperationalDiffCache();
          if (!settled) {
            settled = true;
            closeIfOwned();
            reject(tx?.error ?? new Error('Atomic invoice IndexedDB commit failed'));
          }
        };
        tx.onabort = () => {
          resetOperationalDiffCache();
          if (!settled) {
            settled = true;
            closeIfOwned();
            reject(tx?.error ?? new Error('Atomic invoice IndexedDB transaction aborted (ROLLBACK complete)'));
          }
        };
      } catch (err) {
        abortAndReject(err);
      }
    });
  };

  if (
    !options?.dbOverride &&
    typeof navigator !== 'undefined' &&
    navigator.locks &&
    typeof navigator.locks.request === 'function'
  ) {
    return navigator.locks.request('holoo_apex_opdb_write_lock', runCommit);
  }
  return runCommit();
}

/**
 * Hydrates the full operational workspace from IndexedDB on application boot.
 * Returns null if the operational database has not been seeded yet.
 */
export async function loadOperationalWorkspace(): Promise<OperationalWorkspaceData | null> {
  if (!isIndexedDbAvailable()) return null;
  try {
    const db = await openOperationalDb();
    const entityStores: OperationalStoreName[] = [
      'meta',
      'accounts',
      'parties',
      'products',
      'vouchers',
      'invoices',
      'cheques',
      'employees',
      'assets',
      'costCenters',
      'currencies',
      'exchangeRates',
      'importDossiers',
      'salesOrders',
      'subcontractJobs',
      'rbacOperators',
      'auditLogs',
    ];
    const tx = db.transaction(entityStores, 'readonly');
    const [
      metaRows,
      accounts,
      parties,
      products,
      vouchers,
      invoices,
      cheques,
      employees,
      assets,
      costCenters,
      currencies,
      exchangeRates,
      importDossiers,
      salesOrders,
      subcontractJobs,
      rbacOperators,
      auditLogs,
    ] = await Promise.all([
      readAllFromStore<{ key: string; value?: unknown; localRevision?: number; updatedAt?: string }>(
        tx,
        'meta'
      ),
      readAllFromStore<Account>(tx, 'accounts'),
      readAllFromStore<Party>(tx, 'parties'),
      readAllFromStore<Product>(tx, 'products'),
      readAllFromStore<Voucher>(tx, 'vouchers'),
      readAllFromStore<Invoice>(tx, 'invoices'),
      readAllFromStore<Cheque>(tx, 'cheques'),
      readAllFromStore<import('../types/accounting').Employee>(tx, 'employees'),
      readAllFromStore<FixedAsset>(tx, 'assets'),
      readAllFromStore<CostCenter>(tx, 'costCenters'),
      readAllFromStore<CurrencyDefinition>(tx, 'currencies'),
      readAllFromStore<ExchangeRateEntry>(tx, 'exchangeRates'),
      readAllFromStore<ImportDossier>(tx, 'importDossiers'),
      readAllFromStore<SalesOrder>(tx, 'salesOrders'),
      readAllFromStore<SubcontractJob>(tx, 'subcontractJobs'),
      readAllFromStore<RbacOperator>(tx, 'rbacOperators'),
      readAllFromStore<AuditActivityLog>(tx, 'auditLogs'),
    ]);
    db.close();

    const profileRow = metaRows.find((r) => r.key === 'profile');
    const wsMeta = metaRows.find((r) => r.key === 'workspace_meta');
    if (!profileRow?.value || accounts.length === 0) {
      return null;
    }

    return {
      profile: profileRow.value as CompanyProfile,
      accounts,
      parties,
      products,
      vouchers: vouchers.sort((a, b) => a.voucherNumber - b.voucherNumber),
      invoices: invoices.sort((a, b) => b.date.localeCompare(a.date)),
      cheques,
      employees,
      assets,
      costCenters,
      currencies,
      exchangeRates,
      importDossiers,
      salesOrders,
      subcontractJobs,
      rbacOperators,
      auditLogs,
      localRevision: wsMeta?.localRevision ?? 1,
      updatedAt: wsMeta?.updatedAt,
    };
  } catch {
    return null;
  }
}

export async function enqueueSyncOutboxOperation(op: SyncOutboxOperation): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  let db: IDBDatabase | null = null;
  try {
    db = await openOperationalDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction('syncOutbox', 'readwrite');
      tx.objectStore('syncOutbox').put(op);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('Outbox write aborted'));
    });
  } catch (err) {
    const errName = (err as { name?: string } | null)?.name;
    if (errName === 'QuotaExceededError') {
      throw new Error('QUOTA_EXCEEDED_OUTBOX: حافظه مرورگر برای صف همگام‌سازی آفلاین پر شده است.');
    }
    throw err;
  } finally {
    try {
      db?.close();
    } catch {
      // ignore close errors
    }
  }
}

export async function listPendingSyncOutboxOperations(): Promise<SyncOutboxOperation[]> {
  if (!isIndexedDbAvailable()) return [];
  try {
    const db = await openOperationalDb();
    const tx = db.transaction('syncOutbox', 'readonly');
    const all = await readAllFromStore<SyncOutboxOperation>(tx, 'syncOutbox');
    db.close();
    return all
      .filter((item) => item.status === 'pending')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  } catch {
    return [];
  }
}

export async function markSyncOutboxOperationStatus(
  operationId: string,
  status: 'synced' | 'conflict' | 'archived_before_remote_restore'
): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  try {
    const db = await openOperationalDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('syncOutbox', 'readwrite');
      const store = tx.objectStore('syncOutbox');
      if (status === 'synced') {
        store.delete(operationId);
      } else {
        const req = store.get(operationId);
        req.onsuccess = () => {
          const item = req.result as SyncOutboxOperation | undefined;
          if (item) {
            store.put({
              ...item,
              status,
              retryCount: item.retryCount + 1,
              ...(status === 'archived_before_remote_restore'
                ? { archivedAt: new Date().toISOString() }
                : {}),
            });
          }
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore silently
  }
}

export interface OperationalOutboxArchiveResult {
  ok: boolean;
  expectedCount: number;
  archivedCount: number;
  verifiedRemainingPendingCount: number;
  preRestoreBackupId: string;
  code?:
    | 'OUTBOX_ARCHIVE_IDB_UNAVAILABLE'
    | 'OUTBOX_ARCHIVE_TX_FAILED'
    | 'OUTBOX_ARCHIVE_INCOMPLETE';
  error?: string;
}

/**
 * Fail-closed IndexedDB syncOutbox pre-restore archival:
 * 1. Fails closed when IndexedDB is unavailable (never silently returns 0).
 * 2. Counts pending/conflict records before archival (`expectedCount`).
 * 3. Atomically transitions all pending/conflict records to `archived_before_remote_restore`.
 * 4. Runs a fresh post-commit readonly transaction to verify `verifiedRemainingPendingCount === 0`
 *    and that all `expectedCount` items were persisted with `preRestoreBackupId`.
 */
export async function archivePendingSyncOutboxOperationsBeforeRestore(
  preRestoreBackupId: string,
  archiveReasonOrOptions:
    | string
    | { archiveReason?: string; dbOverride?: IDBDatabase } = 'pre_remote_restore_guard'
): Promise<OperationalOutboxArchiveResult> {
  const options =
    typeof archiveReasonOrOptions === 'string'
      ? { archiveReason: archiveReasonOrOptions }
      : archiveReasonOrOptions || {};
  const archiveReason = options.archiveReason || 'pre_remote_restore_guard';
  const usingOverride = Boolean(options.dbOverride);

  if (!usingOverride && !isIndexedDbAvailable()) {
    return {
      ok: false,
      expectedCount: -1,
      archivedCount: 0,
      verifiedRemainingPendingCount: -1,
      preRestoreBackupId,
      code: 'OUTBOX_ARCHIVE_IDB_UNAVAILABLE',
      error:
        'OUTBOX_ARCHIVE_IDB_UNAVAILABLE: IndexedDB برای بایگانی ایمن صف syncOutbox در دسترس نیست؛ بازگردانی ابری متوقف شد.',
    };
  }

  let db: IDBDatabase | null = null;
  let expectedCount = 0;
  let archivedCount = 0;

  try {
    db = options.dbOverride ?? (await openOperationalDb());
    const archivedAt = new Date().toISOString();

    // 1. Pre-count pending + conflict items before mutation
    expectedCount = await new Promise<number>((resolve, reject) => {
      const tx = db!.transaction(['syncOutbox'], 'readonly');
      const req = tx.objectStore('syncOutbox').getAll();
      req.onsuccess = () => {
        const all = (req.result as SyncOutboxOperation[]) || [];
        const pending = all.filter(
          (item) => item && (item.status === 'pending' || item.status === 'conflict')
        );
        resolve(pending.length);
      };
      req.onerror = () => reject(req.error || new Error('syncOutbox_precount_failed'));
      tx.onerror = () => reject(tx.error || new Error('syncOutbox_precount_tx_failed'));
      tx.onabort = () => reject(tx.error || new Error('syncOutbox_precount_tx_aborted'));
    });

    // 2. Atomic readwrite transaction marking pending/conflict records as archived
    if (expectedCount > 0) {
      await new Promise<void>((resolve, reject) => {
        const tx = db!.transaction(['syncOutbox'], 'readwrite');
        const store = tx.objectStore('syncOutbox');
        const req = store.getAll();
        req.onsuccess = () => {
          const all = (req.result as SyncOutboxOperation[]) || [];
          for (const item of all) {
            if (item && (item.status === 'pending' || item.status === 'conflict')) {
              const putReq = store.put({
                ...item,
                status: 'archived_before_remote_restore',
                archivedAt,
                preRestoreBackupId,
                archiveReason,
              });
              putReq.onerror = () => reject(putReq.error || new Error('syncOutbox_put_failed'));
              archivedCount += 1;
            }
          }
        };
        req.onerror = () => reject(req.error || new Error('syncOutbox_read_failed'));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('syncOutbox_archive_tx_failed'));
        tx.onabort = () => reject(tx.error || new Error('syncOutbox_archive_tx_aborted'));
      });
    }

    // 3. Fresh post-commit verification query confirming zero remaining pending/conflict items
    const verification = await new Promise<{
      remainingPendingCount: number;
      verifiedArchivedForBackup: number;
    }>((resolve, reject) => {
      const tx = db!.transaction(['syncOutbox'], 'readonly');
      const req = tx.objectStore('syncOutbox').getAll();
      req.onsuccess = () => {
        const allAfter = (req.result as SyncOutboxOperation[]) || [];
        const remainingPendingCount = allAfter.filter(
          (item) => item && (item.status === 'pending' || item.status === 'conflict')
        ).length;
        const verifiedArchivedForBackup = allAfter.filter(
          (item) =>
            item &&
            item.status === 'archived_before_remote_restore' &&
            item.preRestoreBackupId === preRestoreBackupId
        ).length;
        resolve({ remainingPendingCount, verifiedArchivedForBackup });
      };
      req.onerror = () => reject(req.error || new Error('syncOutbox_verify_failed'));
      tx.onerror = () => reject(tx.error || new Error('syncOutbox_verify_tx_failed'));
      tx.onabort = () => reject(tx.error || new Error('syncOutbox_verify_tx_aborted'));
    });

    if (
      verification.remainingPendingCount > 0 ||
      verification.verifiedArchivedForBackup < expectedCount ||
      archivedCount < expectedCount
    ) {
      return {
        ok: false,
        expectedCount,
        archivedCount: verification.verifiedArchivedForBackup,
        verifiedRemainingPendingCount: verification.remainingPendingCount,
        preRestoreBackupId,
        code: 'OUTBOX_ARCHIVE_INCOMPLETE',
        error: `OUTBOX_ARCHIVE_INCOMPLETE: تایید بایگانی کامل syncOutbox ناموفق بود (موردانتظار: ${expectedCount}، بایگانی‌شده: ${verification.verifiedArchivedForBackup}، باقیمانده: ${verification.remainingPendingCount}).`,
      };
    }

    return {
      ok: true,
      expectedCount,
      archivedCount: verification.verifiedArchivedForBackup,
      verifiedRemainingPendingCount: 0,
      preRestoreBackupId,
    };
  } catch (cause) {
    return {
      ok: false,
      expectedCount,
      archivedCount,
      verifiedRemainingPendingCount: Math.max(0, expectedCount - archivedCount),
      preRestoreBackupId,
      code: 'OUTBOX_ARCHIVE_TX_FAILED',
      error: `OUTBOX_ARCHIVE_TX_FAILED: بایگانی ایمن صف همگام‌سازی (syncOutbox) در IndexedDB ناموفق بود؛ عملیات بازگردانی متوقف شد (${cause instanceof Error ? cause.message : 'idb_error'}).`,
    };
  } finally {
    if (db && !usingOverride) {
      try {
        db.close();
      } catch {
        // Ignore close error
      }
    }
  }
}

export async function listArchivedSyncOutboxOperations(
  preRestoreBackupId?: string,
  options?: { dbOverride?: IDBDatabase }
): Promise<SyncOutboxOperation[]> {
  const usingOverride = Boolean(options?.dbOverride);
  if (!usingOverride && !isIndexedDbAvailable()) return [];
  let db: IDBDatabase | null = null;
  try {
    db = options?.dbOverride ?? (await openOperationalDb());
    const tx = db.transaction('syncOutbox', 'readonly');
    const all = await readAllFromStore<SyncOutboxOperation>(tx, 'syncOutbox');
    return all
      .filter(
        (item) =>
          item.status === 'archived_before_remote_restore' &&
          (!preRestoreBackupId || item.preRestoreBackupId === preRestoreBackupId)
      )
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  } catch {
    return [];
  } finally {
    if (db && !usingOverride) {
      try {
        db.close();
      } catch {
        // Ignore close error
      }
    }
  }
}

export async function clearPendingSyncOutboxOperations(options?: {
  preserveArchived?: boolean;
}): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  const preserveArchived = options?.preserveArchived !== false;
  try {
    const db = await openOperationalDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['syncOutbox'], 'readwrite');
      const store = tx.objectStore('syncOutbox');
      if (!preserveArchived) {
        store.clear();
      } else {
        const req = store.getAll();
        req.onsuccess = () => {
          const all = (req.result as SyncOutboxOperation[]) || [];
          for (const item of all) {
            if (item.status !== 'archived_before_remote_restore') {
              store.delete(item.operationId);
            }
          }
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore silently
  }
}

/** Records a processed inbound sync operation in durable syncInbox for duplicate detection */
export async function recordInboxOperation(rec: SyncInboxRecord): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  try {
    const db = await openOperationalDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['syncInbox'], 'readwrite');
      tx.objectStore('syncInbox').put(rec);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore
  }
}

/** Checks whether an inbound operationId was already durably applied to this device */
export async function isInboxOperationProcessed(operationId: string): Promise<boolean> {
  if (!isIndexedDbAvailable()) return false;
  try {
    const db = await openOperationalDb();
    const exists = await new Promise<boolean>((resolve, reject) => {
      const tx = db.transaction(['syncInbox'], 'readonly');
      const req = tx.objectStore('syncInbox').get(operationId);
      req.onsuccess = () => resolve(Boolean(req.result));
      req.onerror = () => reject(req.error);
    });
    db.close();
    return exists;
  } catch {
    return false;
  }
}

/** Atomic Stocktaking Adjustment commit in Operational IndexedDB (products + permanent voucher) */
export async function commitStockAdjustmentOperationalTx(
  payload: {
    updatedProducts: Product[];
    voucher?: Voucher | null;
    outboxOperation?: SyncOutboxOperation;
  },
  options?: {
    expectedLocalRevision?: number;
    tabId?: string;
  }
): Promise<boolean> {
  const runCommit = async (): Promise<boolean> => {
    if (!isIndexedDbAvailable()) return false;
    const db = await openOperationalDb();
    const committedAt = new Date().toISOString();
    const stores: OperationalStoreName[] = payload.outboxOperation
      ? ['meta', 'products', 'vouchers', 'syncOutbox']
      : ['meta', 'products', 'vouchers'];

    return new Promise((resolve, reject) => {
      let tx: IDBTransaction | null = null;
      let nextLocalRevision = 1;
      let settled = false;
      const fail = (err: unknown) => {
        if (tx) {
          try {
            tx.abort();
          } catch {
            // ignore
          }
        }
        if (!settled) {
          settled = true;
          resetOperationalDiffCache();
          db.close();
          reject(err instanceof Error ? err : new Error(String(err || 'Atomic stock adjustment aborted')));
        }
      };
      try {
        tx = db.transaction(stores, 'readwrite');
        const prodStore = tx.objectStore('products');
        for (const p of payload.updatedProducts) {
          if (!p || typeof p.id !== 'string' || !p.id.trim() || !Number.isFinite(p.stock)) {
            throw new Error('ATOMIC_ROLLBACK_INVALID_PRODUCT: شناسه یا موجودی کالا نامعتبر است.');
          }
          prodStore.put(p);
        }
        if (payload.voucher) {
          assertOperationalVoucherBalanced(payload.voucher);
          tx.objectStore('vouchers').put(payload.voucher);
        }
        if (payload.outboxOperation) {
          tx.objectStore('syncOutbox').put(payload.outboxOperation);
        }
        const metaStore = tx.objectStore('meta');
        const revReq = metaStore.get('workspace_meta');
        revReq.onsuccess = () => {
          const existing = revReq.result as { localRevision?: number } | undefined;
          const currentRev = existing?.localRevision ?? 0;
          if (
            typeof options?.expectedLocalRevision === 'number' &&
            currentRev !== options.expectedLocalRevision
          ) {
            fail(new OperationalRevisionConflictError(options.expectedLocalRevision, currentRev));
            return;
          }
          nextLocalRevision = currentRev + 1;
          metaStore.put({
            key: 'workspace_meta',
            localRevision: nextLocalRevision,
            updatedAt: committedAt,
            schemaVersion: OP_DB_VERSION,
          });
        };
        tx.oncomplete = () => {
          resetOperationalDiffCache();
          if (options?.tabId) {
            broadcastOperationalRevision(nextLocalRevision, options.tabId);
          }
          if (!settled) {
            settled = true;
            db.close();
            resolve(true);
          }
        };
        tx.onerror = () => fail(tx?.error ?? new Error('Atomic stock adjustment IndexedDB commit failed'));
        tx.onabort = () => fail(tx?.error ?? new Error('Atomic stock adjustment IndexedDB transaction aborted'));
      } catch (err) {
        fail(err);
      }
    });
  };

  if (
    typeof navigator !== 'undefined' &&
    navigator.locks &&
    typeof navigator.locks.request === 'function'
  ) {
    return navigator.locks.request('holoo_apex_opdb_write_lock', runCommit);
  }
  return runCommit();
}

function countStoreRecords(tx: IDBTransaction, storeName: OperationalStoreName): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = tx.objectStore(storeName).count();
    req.onsuccess = () => resolve(typeof req.result === 'number' ? req.result : 0);
    req.onerror = () => reject(req.error);
  });
}

function countStoreByIndex(
  tx: IDBTransaction,
  storeName: OperationalStoreName,
  indexName: string,
  query: IDBValidKey
): Promise<number> {
  return new Promise((resolve, reject) => {
    try {
      const req = tx.objectStore(storeName).index(indexName).count(query);
      req.onsuccess = () => resolve(typeof req.result === 'number' ? req.result : 0);
      req.onerror = () => reject(req.error);
    } catch {
      resolve(0);
    }
  });
}

function readSingleRecord<T>(
  tx: IDBTransaction,
  storeName: OperationalStoreName,
  key: IDBValidKey
): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

export async function getOperationalDbStats(): Promise<OperationalDbStats> {
  if (!isIndexedDbAvailable()) {
    return {
      supported: false,
      ready: false,
      dbName: OP_DB_NAME,
      storeCount: 0,
      totalRecords: 0,
      pendingOutboxCount: 0,
      localRevision: 0,
      lastCommitAt: null,
    };
  }
  try {
    const db = await openOperationalDb();
    const tx = db.transaction([...OPERATIONAL_STORES], 'readonly');
    let totalRecords = 0;
    let pendingOutboxCount = 0;
    let localRevision = 0;
    let lastCommitAt: string | null = null;

    for (const storeName of OPERATIONAL_STORES) {
      if (storeName === 'meta') {
        const meta = await readSingleRecord<Record<string, unknown>>(tx, 'meta', 'workspace_meta');
        localRevision = Number(meta?.localRevision || 0);
        lastCommitAt = typeof meta?.updatedAt === 'string' ? meta.updatedAt : null;
      } else if (storeName === 'syncOutbox') {
        pendingOutboxCount = await countStoreByIndex(tx, 'syncOutbox', 'status', 'pending');
      } else if (storeName === 'syncInbox') {
        // Inbox rows track processed inbound operations
      } else {
        totalRecords += await countStoreRecords(tx, storeName);
      }
    }
    db.close();
    return {
      supported: true,
      ready: totalRecords > 0,
      dbName: OP_DB_NAME,
      storeCount: OPERATIONAL_STORES.length,
      totalRecords,
      pendingOutboxCount,
      localRevision,
      lastCommitAt,
    };
  } catch {
    return {
      supported: true,
      ready: false,
      dbName: OP_DB_NAME,
      storeCount: OPERATIONAL_STORES.length,
      totalRecords: 0,
      pendingOutboxCount: 0,
      localRevision: 0,
      lastCommitAt: null,
    };
  }
}

export interface OperationalStoreCount {
  store: OperationalStoreName;
  label: string;
  count: number;
}

export interface OperationalDbDetailedReport extends OperationalDbStats {
  dbVersion: number;
  probeLatencyMs: number;
  outboxBreakdown: {
    pending: number;
    synced: number;
    conflict: number;
    total: number;
  };
  storeBreakdown: OperationalStoreCount[];
  errorMessage: string | null;
}

const OPERATIONAL_STORE_LABELS: Record<OperationalStoreName, string> = {
  meta: 'ابرداده و نسخه محلی (meta)',
  accounts: 'کدینگ حساب‌ها (accounts)',
  parties: 'طرف‌حساب‌ها (parties)',
  products: 'کالاها و انبار (products)',
  vouchers: 'اسناد حسابداری (vouchers)',
  invoices: 'فاکتورها (invoices)',
  cheques: 'چک‌های صیادی (cheques)',
  employees: 'پرسنل و حقوق (employees)',
  assets: 'اموال و دارایی‌ها (assets)',
  costCenters: 'مراکز هزینه (costCenters)',
  currencies: 'ارزها (currencies)',
  exchangeRates: 'نرخ‌های ارز (exchangeRates)',
  importDossiers: 'پرونده‌های واردات (importDossiers)',
  salesOrders: 'سفارش‌ها و باسکول (salesOrders)',
  subcontractJobs: 'پیمانکاری رنگرزی (subcontractJobs)',
  rbacOperators: 'اپراتورها و دسترسی (rbacOperators)',
  auditLogs: 'گزارش فعالیت‌ها (auditLogs)',
  syncOutbox: 'صف خروجی سینک (syncOutbox)',
  syncInbox: 'صندوق ورودی سینک (syncInbox)',
  localProfiles: 'پروفایل‌های محلی آفلاین (localProfiles)',
  warehouses: 'انبارها (warehouses)',
  taxReports: 'گزارش‌های مالیاتی و کش‌شده (taxReports)',
  preUpdateBackups: 'پشتیبان ایمنی پیش از بروزرسانی (preUpdateBackups)',
};

export interface PreUpdateSafetyBackupRecord {
  id: string;
  reason: 'pwa_update' | 'schema_migration' | 'manual_guard' | 'pre_remote_restore_guard';
  schemaVersion: number;
  sha256: string;
  snapshotJson: string;
  createdAt: string;
  encryptionStatus?: 'encrypted' | 'legacy_plaintext' | 'unavailable';
  metadata?: Record<string, unknown>;
}

interface StoredPreUpdateSafetyBackupRecord extends Omit<PreUpdateSafetyBackupRecord, 'snapshotJson' | 'sha256' | 'encryptionStatus'> {
  snapshotJson?: string;
  sha256?: string;
  encryptedPayload?: string;
}

/** Maximum retained safety snapshots; the newest and explicitly protected snapshots are kept. */
export const MAX_PRE_UPDATE_SAFETY_BACKUPS = 12;

/**
 * Saves a safety snapshot and prunes old entries in the same IndexedDB transaction.
 * preserveIds is used by restore flows so the selected source snapshot cannot be pruned
 * while the current state is being protected.
 */
export async function savePreUpdateSafetyBackup(
  rec: PreUpdateSafetyBackupRecord,
  options: { preserveIds?: string[] } = {}
): Promise<boolean> {
  if (!isIndexedDbAvailable() || !rec.snapshotJson || rec.snapshotJson.length > 8_000_000) return false;
  let db: IDBDatabase | null = null;
  try {
    let deviceKey: { keyId: string; key: CryptoKey };
    try {
      deviceKey = await getLocalBackupDeviceKey();
    } catch {
      const priorBackups = await listPreUpdateSafetyBackups();
      if (priorBackups.some((backup) => backup.encryptionStatus === 'unavailable')) {
        throw new Error('کلید نسخه‌های ایمنی رمزگذاری‌شده در دسترس نیست؛ از ساخت کلید جایگزین خودکار جلوگیری شد.');
      }
      deviceKey = await getOrCreateLocalBackupDeviceKey();
    }
    const encryptedPayload = await encryptLocalBackupPayload(
      JSON.stringify({
        snapshotJson: rec.snapshotJson,
        sha256: rec.sha256,
        metadata: rec.metadata ?? null,
      }),
      {
        recordId: rec.id,
        recordType: 'safety_snapshot',
        schemaVersion: rec.schemaVersion,
        createdAt: rec.createdAt,
      },
      deviceKey,
    );
    const storedRecord: StoredPreUpdateSafetyBackupRecord = {
      id: rec.id,
      reason: rec.reason,
      schemaVersion: rec.schemaVersion,
      createdAt: rec.createdAt,
      encryptedPayload,
    };

    db = await openOperationalDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(['preUpdateBackups'], 'readwrite');
      const store = tx.objectStore('preUpdateBackups');
      store.put(storedRecord);
      const rowsRequest = store.getAll();
      rowsRequest.onsuccess = () => {
        const byId = new Map<string, StoredPreUpdateSafetyBackupRecord>();
        for (const row of (rowsRequest.result as StoredPreUpdateSafetyBackupRecord[]) || []) {
          if (row && typeof row.id === 'string') byId.set(row.id, row);
        }
        byId.set(storedRecord.id, storedRecord);
        const rows = [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        const protectedIds = new Set([rec.id, ...(options.preserveIds || [])]);
        let excess = Math.max(0, rows.length - MAX_PRE_UPDATE_SAFETY_BACKUPS);
        for (const row of rows) {
          if (excess <= 0) break;
          if (protectedIds.has(row.id)) continue;
          store.delete(row.id);
          excess -= 1;
        }
      };
      rowsRequest.onerror = () => reject(rowsRequest.error);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Safety backup transaction aborted'));
    });
    const verifiedRows = await listPreUpdateSafetyBackups();
    const verified = verifiedRows.find((item) => item.id === rec.id);
    const persistedAndVerified = Boolean(
      verified &&
      verified.encryptionStatus === 'encrypted' &&
      verified.snapshotJson === rec.snapshotJson &&
      verified.sha256 === rec.sha256
    );
    db.close();
    db = null;
    return persistedAndVerified;
  } catch {
    try { db?.close(); } catch { /* ignore */ }
    return false;
  }
}

export async function listPreUpdateSafetyBackups(): Promise<PreUpdateSafetyBackupRecord[]> {
  if (!isIndexedDbAvailable()) return [];
  let db: IDBDatabase | null = null;
  try {
    db = await openOperationalDb();
    const tx = db.transaction(['preUpdateBackups'], 'readonly');
    const rows = (await readAllFromStore<StoredPreUpdateSafetyBackupRecord>(tx, 'preUpdateBackups'))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    db.close();
    db = null;

    const encryptedRows = rows.filter((row) => typeof row.encryptedPayload === 'string');
    let deviceKey: { keyId: string; key: CryptoKey } | null = null;
    if (encryptedRows.length > 0) {
      try {
        // Never create a replacement key while reading: that would strand old ciphertext.
        deviceKey = await getLocalBackupDeviceKey();
      } catch {
        deviceKey = null;
      }
    }

    return await Promise.all(rows.map(async (row): Promise<PreUpdateSafetyBackupRecord> => {
      const {
        encryptedPayload,
        snapshotJson: legacySnapshotJson,
        sha256: legacySha256,
        ...metadata
      } = row;
      if (typeof encryptedPayload === 'string') {
        if (!deviceKey) {
          return {
            ...metadata,
            sha256: typeof legacySha256 === 'string' ? legacySha256 : '',
            snapshotJson: '',
            encryptionStatus: 'unavailable',
          };
        }
        try {
          const decrypted = JSON.parse(await decryptLocalBackupPayload(
            encryptedPayload,
            {
              recordId: row.id,
              recordType: 'safety_snapshot',
              schemaVersion: row.schemaVersion,
              createdAt: row.createdAt,
            },
            deviceKey,
          )) as { snapshotJson?: unknown; sha256?: unknown; metadata?: unknown };
          if (
            typeof decrypted.snapshotJson !== 'string' ||
            typeof decrypted.sha256 !== 'string' ||
            !/^[0-9a-f]{64}$/i.test(decrypted.sha256) ||
            (
              decrypted.metadata !== null &&
              decrypted.metadata !== undefined &&
              (typeof decrypted.metadata !== 'object' || Array.isArray(decrypted.metadata))
            )
          ) {
            throw new Error('Invalid decrypted safety snapshot payload.');
          }
          return {
            ...metadata,
            ...(decrypted.metadata && typeof decrypted.metadata === 'object'
              ? { metadata: decrypted.metadata as Record<string, unknown> }
              : {}),
            snapshotJson: decrypted.snapshotJson,
            sha256: decrypted.sha256,
            encryptionStatus: 'encrypted',
          };
        } catch {
          return {
            ...metadata,
            sha256: typeof legacySha256 === 'string' ? legacySha256 : '',
            snapshotJson: '',
            encryptionStatus: 'unavailable',
          };
        }
      }
      // Legacy plaintext records remain readable and are not deleted or silently rewritten.
      return {
        ...metadata,
        sha256: typeof legacySha256 === 'string' ? legacySha256 : '',
        snapshotJson: typeof legacySnapshotJson === 'string' ? legacySnapshotJson : '',
        encryptionStatus: 'legacy_plaintext',
      };
    }));
  } catch {
    return [];
  } finally {
    db?.close();
  }
}

/**
 * Deletes a safety backup only after a separately stored encrypted replacement
 * has been read back and verified by the caller.
 */
export async function deletePreUpdateSafetyBackup(id: string): Promise<boolean> {
  if (!isIndexedDbAvailable() || !id || typeof id !== 'string') return false;
  let db: IDBDatabase | null = null;
  try {
    db = await openOperationalDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(['preUpdateBackups'], 'readwrite');
      tx.objectStore('preUpdateBackups').delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Safety backup deletion aborted'));
    });
    const checkTx = db.transaction(['preUpdateBackups'], 'readonly');
    const remaining = await new Promise<boolean>((resolve, reject) => {
      const request = checkTx.objectStore('preUpdateBackups').get(id);
      request.onsuccess = () => resolve(Boolean(request.result));
      request.onerror = () => reject(request.error);
    });
    return !remaining;
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

/** Indexed cursor-based pagination query for high-volume IndexedDB operational stores */
export async function queryOperationalStorePaginated<T>(
  storeName: OperationalStoreName,
  options: { page?: number; pageSize?: number; indexName?: string; direction?: IDBCursorDirection } = {}
): Promise<{ items: T[]; total: number; page: number; pageSize: number }> {
  const page = Math.max(1, Math.trunc(options.page ?? 1));
  const pageSize = Math.max(1, Math.min(500, Math.trunc(options.pageSize ?? 50)));
  if (!isIndexedDbAvailable()) {
    return { items: [], total: 0, page, pageSize };
  }
  try {
    const db = await openOperationalDb();
    const result = await new Promise<{ items: T[]; total: number }>((resolve, reject) => {
      const tx = db.transaction([storeName], 'readonly');
      const store = tx.objectStore(storeName);
      const source: IDBObjectStore | IDBIndex =
        options.indexName && store.indexNames.contains(options.indexName)
          ? store.index(options.indexName)
          : store;
      const countReq = source.count();
      let total = 0;
      countReq.onsuccess = () => {
        total = countReq.result;
      };
      const items: T[] = [];
      const offset = (page - 1) * pageSize;
      let skipped = false;
      const cursorReq = source.openCursor(null, options.direction ?? 'prev');
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor || items.length >= pageSize) {
          return;
        }
        if (!skipped && offset > 0) {
          skipped = true;
          cursor.advance(offset);
          return;
        }
        items.push(cursor.value as T);
        cursor.continue();
      };
      tx.oncomplete = () => resolve({ items, total });
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return { items: result.items, total: result.total, page, pageSize };
  } catch {
    return { items: [], total: 0, page, pageSize };
  }
}

export async function getOperationalDbDetailedReport(): Promise<OperationalDbDetailedReport> {
  const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const emptyOutbox = { pending: 0, synced: 0, conflict: 0, total: 0 };

  if (!isIndexedDbAvailable()) {
    return {
      supported: false,
      ready: false,
      dbName: OP_DB_NAME,
      dbVersion: OP_DB_VERSION,
      storeCount: 0,
      totalRecords: 0,
      pendingOutboxCount: 0,
      localRevision: 0,
      lastCommitAt: null,
      probeLatencyMs: 0,
      outboxBreakdown: emptyOutbox,
      storeBreakdown: [],
      errorMessage: 'مرورگر فعلی از IndexedDB پشتیبانی نمی‌کند یا دسترسی محدود شده است.',
    };
  }

  try {
    const db = await openOperationalDb();
    const tx = db.transaction([...OPERATIONAL_STORES], 'readonly');
    let totalRecords = 0;
    let localRevision = 0;
    let lastCommitAt: string | null = null;
    const outboxBreakdown = { pending: 0, synced: 0, conflict: 0, total: 0 };
    const storeBreakdown: OperationalStoreCount[] = [];

    for (const storeName of OPERATIONAL_STORES) {
      const count = await countStoreRecords(tx, storeName);
      storeBreakdown.push({
        store: storeName,
        label: OPERATIONAL_STORE_LABELS[storeName],
        count,
      });

      if (storeName === 'meta') {
        const meta = await readSingleRecord<Record<string, unknown>>(tx, 'meta', 'workspace_meta');
        localRevision = Number(meta?.localRevision || 0);
        lastCommitAt = typeof meta?.updatedAt === 'string' ? meta.updatedAt : null;
      } else if (storeName === 'syncOutbox') {
        outboxBreakdown.total = count;
        outboxBreakdown.pending = await countStoreByIndex(tx, 'syncOutbox', 'status', 'pending');
        outboxBreakdown.synced = await countStoreByIndex(tx, 'syncOutbox', 'status', 'synced');
        outboxBreakdown.conflict = await countStoreByIndex(tx, 'syncOutbox', 'status', 'conflict');
      } else if (storeName === 'syncInbox') {
        // Inbox rows track processed inbound operations and are not counted as user accounting entities
      } else {
        totalRecords += count;
      }
    }

    db.close();
    const ended = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return {
      supported: true,
      ready: totalRecords > 0,
      dbName: OP_DB_NAME,
      dbVersion: OP_DB_VERSION,
      storeCount: OPERATIONAL_STORES.length,
      totalRecords,
      pendingOutboxCount: outboxBreakdown.pending,
      localRevision,
      lastCommitAt,
      probeLatencyMs: Math.max(1, Math.round(ended - started)),
      outboxBreakdown,
      storeBreakdown,
      errorMessage: null,
    };
  } catch (err) {
    const ended = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return {
      supported: true,
      ready: false,
      dbName: OP_DB_NAME,
      dbVersion: OP_DB_VERSION,
      storeCount: OPERATIONAL_STORES.length,
      totalRecords: 0,
      pendingOutboxCount: 0,
      localRevision: 0,
      lastCommitAt: null,
      probeLatencyMs: Math.max(1, Math.round(ended - started)),
      outboxBreakdown: emptyOutbox,
      storeBreakdown: [],
      errorMessage: err instanceof Error ? err.message : 'خطا در خواندن وضعیت IndexedDB',
    };
  }
}

export const ALL_HOLOO_INDEXED_DBS = [
  OP_DB_NAME,
  'holoo_apex_local_backups_v1',
  'holoo_apex_document_vault_v1',
  'holoo_apex_health_probe_v1',
  'holoo_apex_mesh_dexie_v1',
] as const;

function deleteSingleIndexedDb(dbName: string): Promise<'deleted' | 'blocked' | 'error'> {
  return new Promise((resolve) => {
    if (!isIndexedDbAvailable()) {
      resolve('error');
      return;
    }
    try {
      const req = window.indexedDB.deleteDatabase(dbName);
      req.onsuccess = () => resolve('deleted');
      req.onerror = () => resolve('error');
      req.onblocked = () => resolve('blocked');
    } catch {
      resolve('error');
    }
  });
}

/**
 * Clears all operational IndexedDB stores and deletes all Holoo IndexedDB databases
 * (operational DB, local snapshot vault, document attachment vault, health probe).
 */
export async function wipeAllLocalIndexedDbs(): Promise<{
  deletedDbs: string[];
  blockedDbs: string[];
  failedDbs: string[];
}> {
  const deletedDbs: string[] = [];
  const blockedDbs: string[] = [];
  const failedDbs: string[] = [];

  if (!isIndexedDbAvailable()) {
    return { deletedDbs, blockedDbs, failedDbs: [...ALL_HOLOO_INDEXED_DBS] };
  }

  // First empty every objectStore in the primary operational DB so even blocked handles hold 0 records
  try {
    const db = await openOperationalDb();
    const tx = db.transaction([...OPERATIONAL_STORES], 'readwrite');
    for (const storeName of OPERATIONAL_STORES) {
      tx.objectStore(storeName).clear();
    }
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    db.close();
  } catch {
    // proceed directly to deleteDatabase
  }

  for (const name of ALL_HOLOO_INDEXED_DBS) {
    const outcome = await deleteSingleIndexedDb(name);
    if (outcome === 'deleted') deletedDbs.push(name);
    else if (outcome === 'blocked') blockedDbs.push(name);
    else failedDbs.push(name);
  }

  resetOperationalDiffCache();
  return { deletedDbs, blockedDbs, failedDbs };
}

/**
 * Removes all Holoo Apex localStorage preferences, caches, revisions, and offline outbox entries.
 */
export function clearHolooLocalStorageKeys(options?: { preserveTheme?: boolean }): number {
  if (typeof window === 'undefined' || !window.localStorage) return 0;
  let removed = 0;
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (k) keys.push(k);
    }
    for (const key of keys) {
      if (options?.preserveTheme && (key === 'holoo_theme' || key === 'theme')) {
        continue;
      }
      if (key.startsWith('holoo') || key.startsWith('sbw_') || key.startsWith('atlasris')) {
        window.localStorage.removeItem(key);
        removed += 1;
      }
    }
  } catch {
    // ignore storage access issues
  }
  return removed;
}

const WORKSPACE_EXTENSIONS_META_KEY = 'workspace_extensions';

/** Persists Workspace Extensions state durably in Operational IndexedDB (`meta` store) — Issue #16 */
export async function saveWorkspaceExtensionsIdb(
  payload: Record<string, unknown>
): Promise<boolean> {
  if (!isIndexedDbAvailable() || !payload || typeof payload !== 'object') return false;
  try {
    const db = await openOperationalDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['meta'], 'readwrite');
      tx.objectStore('meta').put({
        key: WORKSPACE_EXTENSIONS_META_KEY,
        payload,
        updatedAt: new Date().toISOString(),
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    db.close();
    return true;
  } catch {
    return false;
  }
}

/** Loads persisted Workspace Extensions state from Operational IndexedDB (`meta` store) — Issue #16 */
export async function loadWorkspaceExtensionsIdb(): Promise<Record<string, unknown> | null> {
  if (!isIndexedDbAvailable()) return null;
  try {
    const db = await openOperationalDb();
    const record = await new Promise<{ payload?: unknown } | undefined>((resolve, reject) => {
      const tx = db.transaction(['meta'], 'readonly');
      const req = tx.objectStore('meta').get(WORKSPACE_EXTENSIONS_META_KEY);
      req.onsuccess = () => resolve(req.result as { payload?: unknown } | undefined);
      req.onerror = () => reject(req.error);
    });
    db.close();
    if (record && record.payload && typeof record.payload === 'object' && !Array.isArray(record.payload)) {
      return record.payload as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}
