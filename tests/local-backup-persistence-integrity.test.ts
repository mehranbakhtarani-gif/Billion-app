import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const backupSource = fs.readFileSync(path.join(root, 'src/lib/localBackup.ts'), 'utf8');
const operationalDbSource = fs.readFileSync(path.join(root, 'src/lib/operationalDb.ts'), 'utf8');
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

test('local snapshot listing closes IndexedDB on success and failure and handles promotion aborts', () => {
  const start = backupSource.indexOf('export async function listLocalSnapshots');
  const end = backupSource.indexOf('export async function loadLocalSnapshotRecord', start);
  const source = backupSource.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.ok(source.includes('let db: IDBDatabase | null = null'));
  assert.ok(source.includes('tx.onabort = () => resolve()'));
  assert.ok(source.includes('finally {\n    db?.close();'));
});

test('retention cleanup failure does not invalidate an already committed backup', () => {
  const start = backupSource.indexOf('export async function saveLocalSnapshot');
  const end = backupSource.indexOf('function listLocalSnapshotsRaw', start);
  const source = backupSource.slice(start, end);
  assert.ok(source.includes('// Retention cleanup is best-effort; it must not invalidate a snapshot already committed.'));
  assert.ok(source.indexOf('indexedDbSaved = true') < source.indexOf('// Retention cleanup is best-effort'));
});

test('local snapshot settings disclose that automatic device backups are not application-encrypted', () => {
  const settingsSource = fs.readFileSync(path.join(root, 'src/components/SettingsView.tsx'), 'utf8');
  assert.ok(settingsSource.includes('هشدار حریم خصوصی'));
  assert.ok(settingsSource.includes('پشتیبان‌های خودکار داخلی و بافر خروجی'));
  assert.ok(settingsSource.includes('رمزنگاری مستقل در سطح برنامه ندارند'));
  assert.ok(settingsSource.includes('خروجی پشتیبان رمزگذاری‌شده'));
});

test('safety backup inventory closes IndexedDB after successful and failed reads', () => {
  const start = operationalDbSource.indexOf('export async function listPreUpdateSafetyBackups');
  const end = operationalDbSource.indexOf('/** Indexed cursor-based pagination query', start);
  const source = operationalDbSource.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.ok(source.includes('let db: IDBDatabase | null = null'));
  assert.ok(source.includes('finally {\n    db?.close();'));
});

test('new safety snapshots are encrypted at rest and legacy records remain readable', () => {
  const saveStart = operationalDbSource.indexOf('export async function savePreUpdateSafetyBackup');
  const listStart = operationalDbSource.indexOf('export async function listPreUpdateSafetyBackups', saveStart);
  const listEnd = operationalDbSource.indexOf('/** Indexed cursor-based pagination query', listStart);
  const saveSource = operationalDbSource.slice(saveStart, listStart);
  const listSource = operationalDbSource.slice(listStart, listEnd);
  assert.ok(saveSource.includes('getLocalBackupDeviceKey()'));
  assert.ok(saveSource.includes('getOrCreateLocalBackupDeviceKey()'));
  assert.ok(saveSource.includes("backup.encryptionStatus === 'unavailable'"));
  assert.ok(saveSource.indexOf('getLocalBackupDeviceKey()') < saveSource.indexOf('getOrCreateLocalBackupDeviceKey()'));
  assert.ok(saveSource.includes('encryptLocalBackupPayload('));
  assert.ok(saveSource.includes('encryptedPayload'));
  assert.ok(saveSource.includes('JSON.stringify({ snapshotJson: rec.snapshotJson, sha256: rec.sha256 })'));
  assert.ok(!saveSource.includes('sha256: rec.sha256,\n      encryptedPayload'));
  assert.ok(!saveSource.includes('store.put(rec)'));
  assert.ok(listSource.includes('getLocalBackupDeviceKey()'));
  assert.ok(listSource.includes('decryptLocalBackupPayload('));
  assert.ok(listSource.includes("encryptionStatus: 'legacy_plaintext'"));
  assert.ok(listSource.includes("encryptionStatus: 'unavailable'"));
  assert.ok(listSource.includes('Never create a replacement key while reading'));
});

test('legacy safety snapshot is migrated only after successful restore and verified read-back', () => {
  const start = contextSource.indexOf('const restorePreUpdateSafetyBackup');
  const end = contextSource.indexOf('const removeLocalSnapshot', start);
  const source = contextSource.slice(start, end);
  assert.ok(source.includes("selected.encryptionStatus === 'legacy_plaintext'"));
  assert.ok(source.includes('await savePreUpdateSafetyBackup(selected'));
  assert.ok(source.includes('verified.encryptionStatus === \'encrypted\''));
  assert.ok(source.includes('verified.snapshotJson === selected.snapshotJson'));
  assert.ok(source.indexOf('if (!imported)') < source.indexOf("selected.encryptionStatus === 'legacy_plaintext'"));
  assert.ok(source.includes('نسخه ایمنی قدیمی هنوز بدون رمزنگاری باقی مانده'));
});

test('safety backup inventory discloses that local safety snapshots are not application-encrypted', () => {
  const panelSource = fs.readFileSync(path.join(root, 'src/components/SafetyBackupManagerPanel.tsx'), 'utf8');
  assert.ok(panelSource.includes('هشدار حریم خصوصی'));
  assert.ok(panelSource.includes('نسخه‌های قدیمی ممکن است هنوز رمزنگاری مستقل برنامه ندارند'));
  assert.ok(panelSource.includes('رمزگذاری‌شده روی دستگاه'));
  assert.ok(panelSource.includes('رمزگشایی در دسترس نیست'));
  assert.ok(panelSource.includes('role="note"'));
});

test('local snapshot deletion propagates storage failures instead of reporting a false success', () => {
  const start = backupSource.indexOf('export async function deleteLocalSnapshot');
  const end = backupSource.indexOf('export function downloadBackupFileToDevice', start);
  const source = backupSource.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.ok(source.includes('tx.onerror = () => reject'));
  assert.ok(source.includes('tx.onabort = () => reject'));
  assert.ok(source.includes('let fallbackRemovalFailed = false'));
  assert.ok(source.includes('fallbackRemovalFailed = readSyncCloseSnapshot()?.id === snapshotId'));
  assert.ok(source.includes('if (fallbackRemovalFailed || databaseDeletionFailed)'));
  assert.ok(source.indexOf('if (fallbackRemovalFailed || databaseDeletionFailed)') > source.indexOf('finally {\n    db?.close();'));
  assert.ok(!source.includes('catch {\n    // ignore\n  }'));
  assert.ok(source.includes('let fallbackRemovalFailed = false'));
  assert.ok(source.includes('fallbackRemovalFailed = readSyncCloseSnapshot()?.id === snapshotId'));
  assert.ok(source.includes('if (fallbackRemovalFailed || databaseDeletionFailed)'));
  assert.ok(source.indexOf('if (fallbackRemovalFailed || databaseDeletionFailed)') > source.indexOf('finally {\n    db?.close();'));
});

test('local snapshot payload loading rejects invalid checksums and malformed backup structure', () => {
  assert.ok(backupSource.includes('export async function loadLocalSnapshotRecord'));
  assert.ok(backupSource.includes('const integrity = verifyLocalBackupIntegrity(snapshot);'));
  assert.ok(backupSource.includes('return integrity.valid ? snapshot.payloadJson : null;'));
});

test('corrupt synchronous fallback cannot shadow a valid IndexedDB snapshot', () => {
  const listStart = backupSource.indexOf('export async function listLocalSnapshots');
  const listEnd = backupSource.indexOf('export async function loadLocalSnapshotRecord', listStart);
  const listSource = backupSource.slice(listStart, listEnd);
  const loadStart = listEnd;
  const loadEnd = backupSource.indexOf('export async function loadLocalSnapshotPayload', loadStart);
  const loadSource = backupSource.slice(loadStart, loadEnd);
  assert.ok(listSource.includes('if (verifyLocalBackupIntegrity(syncSnap).valid)'));
  assert.ok(listSource.includes('rows.unshift(syncSnap)'));
  assert.ok(loadSource.includes('const matchingFallback = syncSnap?.id === snapshotId ? syncSnap : null'));
  assert.ok(loadSource.includes('if (matchingFallback && verifyLocalBackupIntegrity(matchingFallback).valid) return matchingFallback'));
  assert.ok(loadSource.includes('return indexedRecord ?? matchingFallback'));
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

test('local restore delegates to the same guarded import path used by manual and cloud restores', () => {
  const start = contextSource.indexOf('const restoreFromLocalSnapshot');
  const end = contextSource.indexOf('const restorePreUpdateSafetyBackup', start);
  const source = contextSource.slice(start, end);
  const safeStart = contextSource.indexOf('const restoreBackupJsonSafely');
  const safeEnd = contextSource.indexOf('const resetWorkspaceTables', safeStart);
  const safeSource = contextSource.slice(safeStart, safeEnd);
  assert.ok(start >= 0 && end > start);
  assert.ok(source.includes('loadLocalSnapshotRecord(snapshotId)'));
  assert.ok(source.includes('restoreBackupJsonSafely(selected.payloadJson)'));
  assert.ok(safeSource.includes('verifyLocalBackupIntegrity({'));
  assert.ok(safeSource.includes('dbStats.pendingOutboxCount > 0 || loadOfflineOutbox().length > 0'));
  assert.ok(safeSource.includes("reason: 'pre_migration'"));
  assert.ok(safeSource.includes('verifyLocalBackupIntegrity(guardSnapshot).valid'));
  assert.ok(safeSource.indexOf('verifyLocalBackupIntegrity(guardSnapshot).valid') < safeSource.indexOf('importBackupJson(jsonText)'));
});

test('cloud snapshot download and restore verify the exact server-canonical JSON bytes', () => {
  const workerSource = fs.readFileSync(path.join(root, 'worker/index.js'), 'utf8');
  const clientSource = fs.readFileSync(path.join(root, 'src/lib/supabaseSnapshots.ts'), 'utf8');
  const settingsSource = fs.readFileSync(path.join(root, 'src/components/SettingsView.tsx'), 'utf8');
  const detailStart = workerSource.indexOf('if (detailMatch && method === \'GET\')');
  const detailEnd = workerSource.indexOf('if (detailMatch && method === \'DELETE\')', detailStart);
  const detailRoute = workerSource.slice(detailStart, detailEnd);
  const restoreStart = contextSource.indexOf('const restoreBackupJsonSafely');
  const restoreEnd = contextSource.indexOf('const resetWorkspaceTables', restoreStart);
  const restoreSource = contextSource.slice(restoreStart, restoreEnd);
  assert.ok(detailStart >= 0 && detailEnd > detailStart);
  assert.ok(detailRoute.includes('rpc/holoo_get_verified_workspace_snapshot'));
  assert.ok(detailRoute.includes('result.integrityVerified !== true'));
  assert.ok(detailRoute.includes('snapshotCanonicalJson'));
  assert.ok(clientSource.includes('data.integrityVerified !== true'));
  assert.ok(clientSource.includes('typeof data.snapshotCanonicalJson !== \'string\''));
  assert.ok(restoreSource.includes('actualHash !== snapshotHash'));
  assert.ok(restoreSource.includes('stableJson(canonicalSnapshot) !== stableJson(cloudSnapshot)'));
  assert.ok(restoreSource.includes('metadata.record_count !== cloudSnapshot.records.length'));
  assert.ok(restoreSource.includes('!expectedWorkspaceId || cloudSnapshot.workspaceId !== expectedWorkspaceId'));
  assert.ok(restoreSource.indexOf('verifyLocalBackupIntegrity(guardSnapshot).valid') < restoreSource.indexOf('importBackupJson(jsonText)'));
  assert.ok(settingsSource.includes('بازیابی امن'));
  assert.ok(settingsSource.includes('snapshotCanonicalJson: res.snapshotCanonicalJson'));
});

test('Holo 2.0.3 migration fails closed unless its pre-migration snapshot is persisted and verified', () => {
  const start = contextSource.indexOf('const commitHolo203Migration');
  const end = contextSource.indexOf('const result = runHolo203Migration', start);
  const migrationPrelude = contextSource.slice(start, end);
  const backupStart = contextSource.indexOf('// Law #1: Migration must fail closed', start);
  const backupEnd = contextSource.indexOf('setAccounts((prev) => [...prev, ...result.newlyAdded.accounts])', backupStart);
  const guardedMigration = contextSource.slice(start, backupEnd);
  assert.ok(start >= 0 && backupStart > start && backupEnd > backupStart);
  assert.ok(guardedMigration.includes('preBackupMeta = await saveLocalSnapshot'));
  assert.ok(guardedMigration.includes('loadLocalSnapshotRecord(preBackupMeta.id)'));
  assert.ok(guardedMigration.includes('persistedPreBackup.payloadJson !== preBackupJson'));
  assert.ok(guardedMigration.includes('!verifyLocalBackupIntegrity(persistedPreBackup).valid'));
  assert.ok(guardedMigration.includes('result.canCommit = false'));
  assert.ok(guardedMigration.includes('return result;'));
  assert.ok(guardedMigration.indexOf('!persistedPreBackup ||') < guardedMigration.indexOf('if (result.newlyAdded.accounts.length > 0)'));
  assert.ok(!migrationPrelude.includes('saveLocalSnapshot'));
});

console.log('\\nPASS  local backup persistence and restore integrity\\n');
