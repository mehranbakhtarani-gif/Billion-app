import assert from 'node:assert/strict';
import {
  analyzeAccountingSnapshotConflict,
  buildSafeManualMergedSnapshot,
  executeSafeRemoteRestore,
  getConflictDefaultModeLabel,
  inspectUnacknowledgedLocalMutations,
  loadSyncConflictDefaultMode,
  resolveConflictDecision,
  saveSyncConflictDefaultMode,
  SYNC_CONFLICT_DEFAULT_STORAGE_KEY,
  syncConflictModeToCloudPolicy,
} from '../src/lib/syncConflictResolver';
import type { PreUpdateSafetyBackupRecord } from '../src/lib/operationalDb';

let passed = 0;
let failed = 0;
const pendingAsync: Promise<void>[] = [];

function runTest(name: string, fn: () => void | Promise<void>) {
  const exec = (async () => {
    try {
      await fn();
      console.log(`  PASS  ${name}`);
      passed += 1;
    } catch (err) {
      console.error(`  FAIL  ${name}`);
      console.error(err);
      failed += 1;
    }
  })();
  pendingAsync.push(exec);
}

// Lightweight localStorage mock for Node test runtime
const memoryStorage = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  get length() {
    return memoryStorage.size;
  },
  clear() {
    memoryStorage.clear();
  },
  getItem(key: string) {
    return memoryStorage.has(key) ? memoryStorage.get(key)! : null;
  },
  key(index: number) {
    return Array.from(memoryStorage.keys())[index] ?? null;
  },
  removeItem(key: string) {
    memoryStorage.delete(key);
  },
  setItem(key: string, value: string) {
    memoryStorage.set(key, String(value));
  },
};

console.log('\n[Test Suite] Automatic & Interactive Accounting Sync Conflict Resolution\n');

runTest('1. Default mode starts as "ask" and persists user choice for future conflicts', () => {
  memoryStorage.clear();
  assert.equal(loadSyncConflictDefaultMode(), 'ask');
  assert.deepEqual(resolveConflictDecision('ask'), { autoResolved: false, choice: null });

  saveSyncConflictDefaultMode('keep_local');
  assert.equal(memoryStorage.get(SYNC_CONFLICT_DEFAULT_STORAGE_KEY), 'keep_local');
  assert.equal(loadSyncConflictDefaultMode(), 'keep_local');
  assert.deepEqual(resolveConflictDecision('keep_local'), {
    autoResolved: true,
    choice: 'keep_local',
  });

  saveSyncConflictDefaultMode('restore_remote');
  assert.equal(loadSyncConflictDefaultMode(), 'restore_remote');
  assert.deepEqual(resolveConflictDecision('restore_remote'), {
    autoResolved: true,
    choice: 'restore_remote',
  });
});

runTest('2. Maps saved conflict default mode safely to Supabase cloud conflictPolicy', () => {
  assert.equal(syncConflictModeToCloudPolicy('ask'), 'first_write_wins');
  assert.equal(syncConflictModeToCloudPolicy('restore_remote'), 'first_write_wins');
  assert.equal(syncConflictModeToCloudPolicy('keep_local'), 'last_write_wins');
  assert.ok(getConflictDefaultModeLabel('keep_local').includes('حفظ'));
  assert.ok(getConflictDefaultModeLabel('restore_remote').includes('بازگردانی'));
});

runTest('3. Detects conflicting vouchers, invoices, and products with field diffs & financial flags', () => {
  const localSnapshot = JSON.stringify({
    vouchers: [
      {
        id: 'v-101',
        voucherNumber: 12,
        description: 'سند فروش نخ پنبه',
        status: 'final',
        lines: [
          { accountId: '101', debit: 45_000_000, credit: 0 },
          { accountId: '401', debit: 0, credit: 45_000_000 },
        ],
        updatedAt: '2026-11-24T10:00:00.000Z',
        deviceId: 'laptop-mehran',
      },
      {
        id: 'v-local-only',
        voucherNumber: 13,
        description: 'سند تنخواه کارگاه',
        status: 'draft',
        lines: [
          { accountId: '102', debit: 2_500_000, credit: 0 },
          { accountId: '101', debit: 0, credit: 2_500_000 },
        ],
      },
    ],
    invoices: [
      {
        id: 'inv-50',
        number: 104,
        type: 'sale',
        partyName: 'بافندگی اطلس',
        grandTotal: 120_000_000,
        date: '1405/08/10',
      },
    ],
    products: [{ id: 'p-1', name: 'نخ پنبه نمره ۳۰', stock: 80, salePrice: 420_000 }],
    parties: [],
    cheques: [],
  });

  const remoteSnapshot = JSON.stringify({
    vouchers: [
      {
        id: 'v-101',
        voucherNumber: 12,
        description: 'سند فروش نخ پنبه (اصلاح ابری)',
        status: 'final',
        lines: [
          { accountId: '101', debit: 50_000_000, credit: 0 },
          { accountId: '401', debit: 0, credit: 50_000_000 },
        ],
        updatedAt: '2026-11-24T10:05:00.000Z',
        deviceId: 'phone-ehsan',
      },
    ],
    invoices: [
      {
        id: 'inv-50',
        number: 104,
        type: 'sale',
        partyName: 'بافندگی اطلس',
        grandTotal: 120_000_000,
        date: '1405/08/10',
      },
      {
        id: 'inv-remote-only',
        number: 105,
        type: 'purchase',
        partyName: 'ریسندگی کویر',
        grandTotal: 75_000_000,
        date: '1405/08/11',
      },
    ],
    products: [{ id: 'p-1', name: 'نخ پنبه نمره ۳۰', stock: 95, salePrice: 420_000 }],
    parties: [],
    cheques: [],
  });

  const summary = analyzeAccountingSnapshotConflict(localSnapshot, remoteSnapshot);
  assert.equal(summary.hasConflicts, true);
  assert.equal(summary.hasFinancialConflicts, true);
  assert.equal(summary.modifiedCount, 2); // v-101 and p-1
  assert.equal(summary.localOnlyCount, 1); // v-local-only
  assert.equal(summary.remoteOnlyCount, 1); // inv-remote-only
  assert.equal(summary.totalConflictingDocs, 4);
  assert.ok((summary.allConflicts?.length ?? 0) >= 4);
  const vPreview = summary.previews.find((p) => p.id === 'v-101');
  assert.ok(vPreview && vPreview.conflictKind === 'modified');
  assert.ok((vPreview.fieldDiffs?.length ?? 0) >= 1);
  assert.ok(summary.previews.some((p) => p.id === 'p-1' && p.collectionLabel === 'کالا و انبار'));
});

runTest('4. Detects deleted-vs-modified tombstone conflicts with explicit deletion metadata', () => {
  const localSnap = JSON.stringify({
    invoices: [
      {
        id: 'inv-del-1',
        number: 210,
        type: 'sale',
        partyName: 'مشتری نمونه',
        grandTotal: 90_000_000,
        updatedAt: '2026-11-28T09:00:00.000Z',
        deviceId: 'laptop-mehran',
      },
    ],
    vouchers: [],
    products: [],
    parties: [],
    cheques: [],
  });
  const remoteSnap = JSON.stringify({
    invoices: [],
    vouchers: [],
    products: [],
    parties: [],
    cheques: [],
    _meshTombstones: {
      invoices: {
        'inv-del-1': {
          deletedAt: '2026-11-28T09:15:00.000Z',
          deviceId: 'store-pc',
        },
      },
    },
  });

  const summary = analyzeAccountingSnapshotConflict(localSnap, remoteSnap);
  assert.equal(summary.deletedVsModifiedCount, 1);
  assert.equal(summary.hasFinancialConflicts, true);
  const conflict = summary.allConflicts.find((c) => c.id === 'inv-del-1');
  assert.ok(conflict);
  assert.equal(conflict.conflictKind, 'deleted_vs_modified');
  assert.equal(conflict.deletionMetadata?.deletedSide, 'remote');
  assert.equal(conflict.deletionMetadata?.deletedByDevice, 'store-pc');
  assert.equal(conflict.deletionMetadata?.deletedAt, '2026-11-28T09:15:00.000Z');
});

runTest('5. Safe manual merge preserves per-record choices and blocks unbalanced/oversell merges', () => {
  const localSnap = JSON.stringify({
    vouchers: [
      {
        id: 'v-1',
        voucherNumber: 1,
        description: 'محلی تراز',
        lines: [
          { accountId: '101', debit: 1_000_000, credit: 0 },
          { accountId: '401', debit: 0, credit: 1_000_000 },
        ],
      },
    ],
    products: [{ id: 'p-1', name: 'نخ اکریلیک', stock: 10 }],
    invoices: [{ id: 'inv-a', type: 'sale', items: [{ productId: 'p-1', quantity: 4 }] }],
    parties: [{ id: 'pt-1', name: 'محلی' }],
    cheques: [],
  });

  const remoteSnap = JSON.stringify({
    vouchers: [
      {
        id: 'v-1',
        voucherNumber: 1,
        description: 'ابری تراز',
        lines: [
          { accountId: '101', debit: 2_000_000, credit: 0 },
          { accountId: '401', debit: 0, credit: 2_000_000 },
        ],
      },
    ],
    products: [{ id: 'p-1', name: 'نخ اکریلیک', stock: 10 }],
    invoices: [],
    parties: [{ id: 'pt-1', name: 'ابری' }],
    cheques: [],
  });

  const okMerge = buildSafeManualMergedSnapshot({
    localSnapshotJson: localSnap,
    remoteSnapshotJson: remoteSnap,
    recordChoices: {
      'vouchers:v-1': 'remote',
      'parties:pt-1': 'local',
    },
  });
  assert.equal(okMerge.ok, true);
  const parsedMerged = JSON.parse(okMerge.mergedSnapshotJson!);
  assert.equal(parsedMerged.vouchers[0].description, 'ابری تراز');
  assert.equal(parsedMerged.parties[0].name, 'محلی');

  // Unbalanced voucher from remote must be rejected
  const badVoucherRemote = JSON.stringify({
    vouchers: [
      {
        id: 'v-1',
        voucherNumber: 1,
        lines: [
          { accountId: '101', debit: 2_000_000, credit: 0 },
          { accountId: '401', debit: 0, credit: 1_500_000 },
        ],
      },
    ],
    products: [{ id: 'p-1', name: 'نخ اکریلیک', stock: 10 }],
    invoices: [],
    parties: [],
    cheques: [],
  });
  const badRes = buildSafeManualMergedSnapshot({
    localSnapshotJson: localSnap,
    remoteSnapshotJson: badVoucherRemote,
    recordChoices: { 'vouchers:v-1': 'remote' },
  });
  assert.equal(badRes.ok, false);
  assert.ok(badRes.error?.includes('تراز دوبل'));
});

runTest('6. executeSafeRemoteRestore never silently discards unacked local changes & backups before import', async () => {
  const localSnap = JSON.stringify({
    vouchers: [
      {
        id: 'v-local-unacked',
        voucherNumber: 99,
        description: 'سند آفلاین',
        lines: [
          { accountId: '101', debit: 500_000, credit: 0 },
          { accountId: '401', debit: 0, credit: 500_000 },
        ],
      },
    ],
    invoices: [],
    products: [],
    parties: [],
    cheques: [],
  });
  const remoteSnap = JSON.stringify({
    vouchers: [],
    invoices: [],
    products: [],
    parties: [],
    cheques: [],
  });

  const report = inspectUnacknowledgedLocalMutations({
    localSnapshotJson: localSnap,
    remoteSnapshotJson: remoteSnap,
    pendingOutboxCount: 2,
  });
  assert.equal(report.hasUnacknowledgedMutations, true);
  assert.equal(report.localOnlyCount, 1);
  assert.equal(report.outboxCount, 2);

  let importCalled = false;
  // Auto-resolved restore_remote MUST be blocked when unacked changes exist
  const autoBlocked = await executeSafeRemoteRestore({
    source: 'dual_cloud',
    localSnapshotJson: localSnap,
    remoteSnapshotJson: remoteSnap,
    pendingOutboxCount: 2,
    isAutoResolved: true,
    schemaVersion: 2,
    savePreBackup: async () => true,
    archivePendingOutbox: async () => 2,
    applyRemoteImport: () => {
      importCalled = true;
      return true;
    },
  });
  assert.equal(autoBlocked.ok, false);
  assert.equal(autoBlocked.blockedReason, 'UNACKNOWLEDGED_AUTO_RESTORE_BLOCKED');
  assert.equal(importCalled, false);

  // Interactive restore without explicit confirmation checkbox MUST be blocked
  const confirmBlocked = await executeSafeRemoteRestore({
    source: 'dual_cloud',
    localSnapshotJson: localSnap,
    remoteSnapshotJson: remoteSnap,
    pendingOutboxCount: 2,
    isAutoResolved: false,
    confirmDiscardUnacknowledged: false,
    schemaVersion: 2,
    savePreBackup: async () => true,
    archivePendingOutbox: async () => 2,
    applyRemoteImport: () => {
      importCalled = true;
      return true;
    },
  });
  assert.equal(confirmBlocked.ok, false);
  assert.equal(confirmBlocked.blockedReason, 'EXPLICIT_CONFIRMATION_REQUIRED');
  assert.equal(importCalled, false);

  // If pre-restore backup fails, abort before touching remote import or outbox
  let archiveCalled = false;
  const backupFailed = await executeSafeRemoteRestore({
    source: 'p2p_mesh',
    localSnapshotJson: localSnap,
    remoteSnapshotJson: remoteSnap,
    pendingOutboxCount: 2,
    confirmDiscardUnacknowledged: true,
    schemaVersion: 2,
    savePreBackup: async () => false,
    archivePendingOutbox: async () => {
      archiveCalled = true;
      return 0;
    },
    applyRemoteImport: () => {
      importCalled = true;
      return true;
    },
  });
  assert.equal(backupFailed.ok, false);
  assert.equal(backupFailed.blockedReason, 'PRE_RESTORE_BACKUP_FAILED');
  assert.equal(archiveCalled, false);
  assert.equal(importCalled, false);

  // Confirmed restore writes pre_remote_restore_guard backup + archives outbox BEFORE import
  const events: string[] = [];
  let savedRec: PreUpdateSafetyBackupRecord | null = null;
  const succeeded = await executeSafeRemoteRestore({
    source: 'dual_cloud',
    localSnapshotJson: localSnap,
    remoteSnapshotJson: remoteSnap,
    pendingOutboxCount: 2,
    confirmDiscardUnacknowledged: true,
    schemaVersion: 2,
    savePreBackup: async (rec) => {
      savedRec = rec;
      events.push(`backup:${rec.reason}`);
      return true;
    },
    archivePendingOutbox: async (id) => {
      events.push(`archive:${id}`);
      return 2;
    },
    applyRemoteImport: () => {
      events.push('import');
      return true;
    },
  });
  assert.equal(succeeded.ok, true);
  assert.equal(succeeded.archivedOutboxCount, 2);
  assert.ok(savedRec && (savedRec as PreUpdateSafetyBackupRecord).reason === 'pre_remote_restore_guard');
  assert.equal(events.length, 3);
  assert.ok(events[0].startsWith('backup:pre_remote_restore_guard'));
  assert.ok(events[1].startsWith('archive:pre_restore_dual_cloud_'));
  assert.equal(events[2], 'import');
});

runTest('7. Ignores volatile sync metadata and strips prototype pollution keys safely', () => {
  const snapA = JSON.stringify({
    vouchers: [
      {
        id: 'v-1',
        number: 1,
        description: 'افتتاحیه',
        lines: [{ debit: 1000, credit: 0 }],
        updatedAt: '2026-11-24T09:00:00.000Z',
        deviceId: 'laptop',
      },
    ],
  });
  const snapB =
    '{"__proto__":{"polluted":true},"vouchers":[{"id":"v-1","number":1,"description":"افتتاحیه","lines":[{"debit":1000,"credit":0}],"updatedAt":"2026-11-24T12:00:00.000Z","deviceId":"phone"}]}';

  const summary = analyzeAccountingSnapshotConflict(snapA, snapB);
  assert.equal(summary.hasConflicts, false);
  assert.equal(summary.totalConflictingDocs, 0);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

void Promise.all(pendingAsync).then(() => {
  console.log(`\nResult: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) {
    process.exit(1);
  }
});
