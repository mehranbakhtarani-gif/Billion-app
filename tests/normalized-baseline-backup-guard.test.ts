import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const syncSource = fs.readFileSync(
  path.join(root, 'src/hooks/useDualCloudSync.ts'),
  'utf8'
);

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

console.log('\\nAll normalized baseline backup guard tests passed.\\n');
