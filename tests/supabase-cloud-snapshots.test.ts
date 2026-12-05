import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const migration = fs.readFileSync(path.join(root, 'supabase/migrations/202611300009_workspace_snapshots.sql'), 'utf8');
const worker = fs.readFileSync(path.join(root, 'worker/index.js'), 'utf8');
const server = fs.readFileSync(path.join(root, 'server.ts'), 'utf8');
const client = fs.readFileSync(path.join(root, 'src/lib/supabaseSnapshots.ts'), 'utf8');
const settings = fs.readFileSync(path.join(root, 'src/components/SettingsView.tsx'), 'utf8');
const accountingContext = fs.readFileSync(path.join(root, 'src/context/AccountingContext.tsx'), 'utf8');
const dualSync = fs.readFileSync(path.join(root, 'src/hooks/useDualCloudSync.ts'), 'utf8');

assert.ok(migration.includes('holoo_apex_workspace_snapshots'), 'Dedicated cloud snapshot archive table is required');
assert.ok(migration.includes('pg_advisory_xact_lock'), 'Snapshot retention must serialize concurrent creates');
assert.ok(migration.includes('offset 3'), 'Only the newest three snapshots must be retained');
assert.ok(migration.includes('enable row level security'), 'Snapshot archive must enable RLS');
assert.ok(migration.includes('revoke all on table public.holoo_apex_workspace_snapshots from public, anon, authenticated'), 'Browser roles must not access snapshot payloads directly');
assert.ok(migration.includes('grant all on table public.holoo_apex_workspace_snapshots to service_role'), 'Trusted server role must access snapshots');

assert.ok(worker.includes('async function snapshotRoutes'), 'Worker must implement snapshot routes');
assert.ok(worker.includes('rpc/holoo_create_workspace_snapshot_from_db'), 'Snapshots must be built atomically inside PostgreSQL from normalized records');
assert.ok(worker.includes('MVCC-consistent read'), 'Worker must document the atomic database snapshot boundary');
assert.ok(!worker.includes('holoo_apex_records?'), 'Worker must not page through live records during snapshot creation');
assert.ok(worker.includes('snapshotSizeBytes'), 'Worker must return snapshot size metadata');
assert.ok(server.includes("app.post('/api/supabase/snapshots'"), 'Express must expose snapshot creation');
assert.ok(server.includes("app.get('/api/supabase/snapshots/:snapshotId'"), 'Express must expose snapshot download');
assert.ok(client.includes('/api/supabase/snapshots'), 'Client must use the dedicated snapshot API');
assert.ok(settings.includes('آرشیو Snapshot ابری') && settings.includes('بازیابی مستقیم Snapshot'), 'Settings must disclose current archive and restore capabilities');

assert.ok(server.includes("app.get('/api/supabase/accounting/records/:collection'"), 'Express must expose paginated current normalized records');
assert.ok(worker.includes('recordPageMatch') && worker.includes('records'), 'Worker must expose the same paginated current-record read');
assert.ok(accountingContext.includes('Demo records must only be loaded') && accountingContext.includes('if (isWorkspaceLoading) return;'), 'Empty local startup must not auto-seed demo data or persist before hydration');
assert.ok(dualSync.includes('serverBaselineCapturedAt') && dualSync.includes('fetchSupabaseAccountingRecordPage'), 'Device sync must establish a current server-record baseline before pushing');
assert.ok(dualSync.includes('cloudBootstrapReadyActorRef') && dualSync.includes('فضای کاری دارای نسخه ابری است'), 'Background sync must remain blocked until safe bootstrap completes');
assert.ok(dualSync.includes("collectionName === 'auditLogs'"), 'Authoritative baseline must preserve soft-deleted audit log rows');

console.log('PASS  Supabase cloud snapshot schema, API, and Settings contract');
