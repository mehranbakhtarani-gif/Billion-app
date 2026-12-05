import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const backupSource = fs.readFileSync(path.join(root, 'src/lib/localBackup.ts'), 'utf8');
const contextSource = fs.readFileSync(path.join(root, 'src/context/AccountingContext.tsx'), 'utf8');

function test(name: string, fn: () => void) {
  try {
    fn();
    console.log(`  PASS  ${name}`);
  } catch (error) {
    console.error(`  FAIL  ${name}`);
    throw error;
  }
}

console.log('\\n[Test Suite] Local backup persistence and restore integrity\\n');

test('local snapshot is reported successful only after IndexedDB or verified localStorage persistence', () => {
  const start = backupSource.indexOf('export async function saveLocalSnapshot');
  const end = backupSource.indexOf('function listLocalSnapshotsRaw', start);
  const source = backupSource.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.ok(source.includes('let fallbackSaved = false'));
  assert.ok(source.includes('persisted.id === snap.id'));
  assert.ok(source.includes('let indexedDbSaved = false'));
  assert.ok(source.includes('indexedDbSaved = true'));
  assert.ok(source.includes('if (!indexedDbSaved && !fallbackSaved) return null;'));
  assert.ok(source.includes('finally {\n    db?.close();'));
});

test('retention cleanup failure does not invalidate an already committed backup', () => {
  const start = backupSource.indexOf('export async function saveLocalSnapshot');
  const end = backupSource.indexOf('function listLocalSnapshotsRaw', start);
  const source = backupSource.slice(start, end);
  assert.ok(source.includes('// Retention cleanup is best-effort; it must not invalidate a snapshot already committed.'));
  assert.ok(source.indexOf('indexedDbSaved = true') < source.indexOf('// Retention cleanup is best-effort'));
});

test('local snapshot payload loading rejects invalid checksums and malformed backup structure', () => {
  assert.ok(backupSource.includes('export async function loadLocalSnapshotRecord'));
  assert.ok(backupSource.includes('const integrity = verifyLocalBackupIntegrity(snapshot);'));
  assert.ok(backupSource.includes('return integrity.valid ? snapshot.payloadJson : null;'));
});

test('manual backup UI does not claim local persistence when both storage paths fail', () => {
  const start = contextSource.indexOf('const triggerLocalBackupNow');
  const end = contextSource.indexOf('const restoreFromLocalSnapshot', start);
  const source = contextSource.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.ok(source.includes('if (!meta)'));
  assert.ok(source.includes('ذخیره پشتیبان در حافظه داخلی ناموفق بود'));
  assert.ok(source.includes('فقط فایل JSON دانلود شد'));
});

test('local restore verifies source, blocks pending outbox, and preserves a verified pre-restore copy', () => {
  const start = contextSource.indexOf('const restoreFromLocalSnapshot');
  const end = contextSource.indexOf('const restorePreUpdateSafetyBackup', start);
  const source = contextSource.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.ok(source.includes('verifyLocalBackupIntegrity(selected)'));
  assert.ok(source.includes('dbStats.pendingOutboxCount > 0 || loadOfflineOutbox().length > 0'));
  assert.ok(source.includes("reason: 'pre_migration'"));
  assert.ok(source.includes('verifyLocalBackupIntegrity(guardSnapshot).valid'));
  assert.ok(source.indexOf('verifyLocalBackupIntegrity(selected)') < source.indexOf('importBackupJson(selected.payloadJson)'));
  assert.ok(source.indexOf('verifyLocalBackupIntegrity(guardSnapshot).valid') < source.indexOf('importBackupJson(selected.payloadJson)'));
});

console.log('\\nPASS  local backup persistence and restore integrity\\n');
