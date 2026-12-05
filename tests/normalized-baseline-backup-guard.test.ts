import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const syncSource = fs.readFileSync(
  path.join(root, 'src/hooks/useDualCloudSync.ts'),
  'utf8'
);
const operationalDbSource = fs.readFileSync(
  path.join(root, 'src/lib/operationalDb.ts'),
  'utf8'
);
const accountingContextSource = fs.readFileSync(
  path.join(root, 'src/context/AccountingContext.tsx'),
  'utf8'
);
const backupGuardianSource = fs.readFileSync(
  path.join(root, 'src/components/BackupGuardianBadge.tsx'),
  'utf8'
);

const contentAuditSource = fs.readFileSync(path.join(root, 'public/safety-backup-content-audit.html'), 'utf8');

test('read-only content audit canonicalizes object keys and JSON-compatible undefined values', () => {
  assert.ok(contentAuditSource.includes('Object.keys(value).sort()'));
  assert.ok(contentAuditSource.includes("v===undefined||typeof v==='function'||typeof v==='symbol'?null:canonicalValue(v)"));
  assert.ok(contentAuditSource.includes('function canonicalJson(value){return JSON.stringify(canonicalValue(value));}'));
});

test('read-only content audit compares local sync hashes and reports only aggregate counts', () => {
  assert.ok(contentAuditSource.includes('function assessLocalSyncState(snapshot,syncState)'));
  assert.ok(contentAuditSource.includes('knownMatched,knownChanged,localOnlyIgnored,localOnlyUnignored,missingKnown'));
  assert.ok(contentAuditSource.includes('const byCollection={}'));
  assert.ok(contentAuditSource.includes('byCollection[collection].knownChanged++'));
  assert.ok(contentAuditSource.includes("$('syncBreakdown').innerHTML"));
  assert.ok(contentAuditSource.includes('recordIdsIncluded:false'));
  assert.ok(contentAuditSource.includes('rawAccountingPayloadsIncluded:false'));
});
function test(name: string, fn: () => void) {
  try {
    fn();
    console.log(`  PASS  ${name}`);
  } catch (error) {
    console.error(`  FAIL  ${name}`);
    throw error;
  }
}

console.log('\\n[Test Suite] Normalized baseline pre-import backup guard\\n');

test('baseline reconciliation merges local-only rows and stages only CAS-safe local edits', () => {
  const reconcileStart = syncSource.indexOf('const reconcileNormalizedServerBaseline');
  const reconcileEnd = syncSource.indexOf('const pullNormalizedAccountingChanges', reconcileStart);
  const reconcileSource = syncSource.slice(reconcileStart, reconcileEnd);
  assert.ok(reconcileStart >= 0 && reconcileEnd > reconcileStart);
  assert.ok(reconcileSource.includes('const mergedSnapshot: Record<string, unknown>'));
  assert.ok(reconcileSource.includes('New local-only records are retained'));
  assert.ok(reconcileSource.includes('serverStillAtKnownVersion'));
  assert.ok(reconcileSource.includes('expectedVersion=0 inserts'));
  assert.ok(reconcileSource.includes('Both sides changed, or the remote row was deleted'));
  assert.ok(reconcileSource.includes('state.conflicts = nextConflicts'));
  assert.ok(reconcileSource.includes('const baselineJson = JSON.stringify(mergedSnapshot)'));
  assert.ok(!reconcileSource.includes('if (dirtyCount > 0)'));
  assert.ok(reconcileSource.includes('serverDeletedByKey'));
  assert.ok(reconcileSource.includes('state.lastEventId = eventCursor'));
  assert.ok(!reconcileSource.includes('state.ignoredIds = {}'));
});

test('immutable audit-log local revisions are appended as new events, never updated', () => {
  assert.ok(syncSource.includes("collectionName === 'auditLogs' && remoteRow"));
  assert.ok(syncSource.includes("operationType: 'reconciliation' as const"));
  assert.ok(syncSource.includes('supersedesId: id'));
  assert.ok(syncSource.includes("entry.collectionName === 'auditLogs' && localRec"));
  assert.ok(syncSource.includes('normalized_audit_log_conflict_resolution'));
  assert.ok(syncSource.includes('pushNormalizedAccountingChangesRef.current(false)'));
  assert.ok(syncSource.includes('گزارش‌های ممیزی حذف‌پذیر نیستند'));
});
test('baseline reconcile persists the local snapshot before importing the server snapshot', () => {
  const backupWrite = syncSource.indexOf('await savePreUpdateSafetyBackup(localBackupRecord)');
  const backupRead = syncSource.indexOf('await listPreUpdateSafetyBackups()', backupWrite);
  const remoteImport = syncSource.indexOf(
    'importBackupJson(baselineJson, { isInternalSync: true })'
  );
  assert.ok(backupWrite >= 0, 'pre-reconcile backup write must exist');
  assert.ok(backupRead > backupWrite, 'backup must be read back after write');
  assert.ok(remoteImport > backupRead, 'server import must happen only after backup verification');
});

test('backup verification checks the persisted schema, digest, and exact snapshot content', () => {
  assert.ok(syncSource.includes('persistedLocalBackup.schemaVersion !== OP_DB_VERSION'));
  assert.ok(syncSource.includes('persistedLocalBackup.sha256 !== localBackupSha256'));
  assert.ok(syncSource.includes('persistedLocalBackup.snapshotJson !== localBackupJson'));
  assert.ok(syncSource.includes('snapshotJson: localBackupJson'));
});

test('backup write or readback failure aborts before server import and baseline advancement', () => {
  const saveFailure = syncSource.indexOf('if (!localBackupSaved)');
  const verifyFailure = syncSource.indexOf('if (\n        !persistedLocalBackup');
  const remoteImport = syncSource.indexOf(
    'importBackupJson(baselineJson, { isInternalSync: true })'
  );
  const baselineAdvance = syncSource.indexOf('state.serverBaselineCapturedAt = new Date().toISOString()');
  assert.ok(saveFailure >= 0 && saveFailure < remoteImport);
  assert.ok(verifyFailure >= 0 && verifyFailure < remoteImport);
  assert.ok(baselineAdvance > remoteImport);
  assert.ok(syncSource.includes('return null;'));
});

test('backup is stored as a pre-remote-restore guard with workspace and feed metadata', () => {
  assert.ok(syncSource.includes("reason: 'pre_remote_restore_guard' as const"));
  assert.ok(syncSource.includes("source: 'normalized_server_baseline_reconcile'"));
  assert.ok(syncSource.includes('serverEventCursor: eventCursor'));
});

test('safety backup retention is bounded and preserves the selected source during restore', () => {
  assert.ok(operationalDbSource.includes('MAX_PRE_UPDATE_SAFETY_BACKUPS = 12'));
  assert.ok(operationalDbSource.includes('options: { preserveIds?: string[] } = {}'));
  assert.ok(operationalDbSource.includes('const protectedIds = new Set([rec.id, ...(options.preserveIds || [])])'));
  assert.ok(operationalDbSource.includes('store.delete(row.id)'));
  assert.ok(operationalDbSource.includes("db!.transaction(['preUpdateBackups'], 'readwrite')"));
});

test('safety restore validates schema, checksum, essential collections, and pending outbox before import', () => {
  const restoreStart = accountingContextSource.indexOf('const restorePreUpdateSafetyBackup');
  const restoreEnd = accountingContextSource.indexOf('const removeLocalSnapshot', restoreStart);
  const restoreSource = accountingContextSource.slice(restoreStart, restoreEnd);
  assert.ok(restoreStart >= 0 && restoreEnd > restoreStart);
  assert.ok(restoreSource.includes('selected.schemaVersion !== OP_DB_VERSION'));
  assert.ok(restoreSource.includes('computeSnapshotSha256Hex(selected.snapshotJson)'));
  assert.ok(restoreSource.includes('actualHash !== selected.sha256'));
  assert.ok(restoreSource.includes('!Array.isArray(parsed.accounts)'));
  assert.ok(restoreSource.includes('!Array.isArray(parsed.vouchers)'));
  assert.ok(restoreSource.includes('dbStats.pendingOutboxCount > 0 || loadOfflineOutbox().length > 0'));
  assert.ok(restoreSource.includes('loadOfflineOutbox().length > 0'));
  assert.ok(restoreSource.indexOf('dbStats.pendingOutboxCount > 0 || loadOfflineOutbox().length > 0') < restoreSource.indexOf('importBackupJson(selected.snapshotJson)'));
});

test('restore protects and readback-verifies the current local snapshot before applying the selected backup', () => {
  const restoreStart = accountingContextSource.indexOf('const restorePreUpdateSafetyBackup');
  const restoreEnd = accountingContextSource.indexOf('const removeLocalSnapshot', restoreStart);
  const restoreSource = accountingContextSource.slice(restoreStart, restoreEnd);
  const save = restoreSource.indexOf('await savePreUpdateSafetyBackup(currentBackup,');
  const readback = restoreSource.indexOf('await listPreUpdateSafetyBackups()', save);
  const verify = restoreSource.indexOf('persistedCurrent.snapshotJson !== currentSnapshotJson', readback);
  const apply = restoreSource.indexOf('importBackupJson(selected.snapshotJson)');
  assert.ok(save >= 0);
  assert.ok(readback > save);
  assert.ok(verify > readback);
  assert.ok(apply > verify);
  assert.ok(restoreSource.includes("reason: 'manual_guard'"));
  assert.ok(restoreSource.includes('preserveIds: [selected.id]'));
});

test('safety backup manager requires explicit confirmation and renders metadata only', () => {
  assert.ok(backupGuardianSource.includes('window.confirm('));
  assert.ok(backupGuardianSource.includes('listPreUpdateSafetyBackups()'));
  assert.ok(backupGuardianSource.includes('handleRestoreSafetyBackup'));
  assert.ok(!backupGuardianSource.includes('backup.snapshotJson'));
  assert.ok(!backupGuardianSource.includes('backup.sha256'));
});
console.log('\\nAll normalized baseline backup guard tests passed.\\n');
