import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const migration = fs.readFileSync(path.join(root, 'supabase/migrations/202611300009_workspace_snapshots.sql'), 'utf8');
const atomicMigration = fs.readFileSync(path.join(root, 'supabase/migrations/20261205203000_atomic_cloud_snapshots.sql'), 'utf8');
const integrityMigration = fs.readFileSync(path.join(root, 'supabase/migrations/20261205221804_verify_cloud_snapshot_integrity.sql'), 'utf8');
const workerConfig = fs.readFileSync(path.join(root, 'worker/wrangler.toml'), 'utf8');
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

assert.ok(atomicMigration.includes('holoo_create_workspace_snapshot_from_db'), 'Database must expose atomic server-side snapshot creation');
assert.ok(atomicMigration.includes('jsonb_agg') && atomicMigration.includes('pg_advisory_xact_lock'), 'Atomic snapshot must aggregate one consistent record set and serialize retention');
assert.ok(atomicMigration.includes('extensions.digest') && atomicMigration.includes('grant execute on function'), 'Atomic snapshot must hash content and restrict execution to the trusted server role');
assert.ok(atomicMigration.includes('snapshot_hash = v_hash') && atomicMigration.includes('jsonb_array_length'), 'Atomic snapshot must verify the persisted hash and exact record count before reporting success');
const snapshotRouteStart = worker.indexOf('async function snapshotRoutes');
const snapshotRouteEnd = worker.indexOf('\nasync function ', snapshotRouteStart + 1);
const snapshotRoute = worker.slice(snapshotRouteStart, snapshotRouteEnd > snapshotRouteStart ? snapshotRouteEnd : undefined);
assert.ok(snapshotRouteStart >= 0, 'Worker must implement snapshot routes');
assert.ok(snapshotRoute.includes('rpc/holoo_create_workspace_snapshot_from_db'), 'Snapshots must be built atomically inside PostgreSQL from normalized records');
assert.ok(snapshotRoute.includes('MVCC-consistent read'), 'Worker must document the atomic database snapshot boundary');
assert.ok(!snapshotRoute.includes('holoo_apex_records?'), 'Worker must not page through live records during snapshot creation');
assert.ok(snapshotRoute.includes('snapshotSizeBytes'), 'Worker must return snapshot size metadata');
assert.ok(integrityMigration.includes('holoo_get_verified_workspace_snapshot'), 'Cloud snapshot download must have a server-side verification RPC');
assert.ok(integrityMigration.includes('extensions.digest') && integrityMigration.includes('snapshotCanonicalJson'), 'Snapshot verification must return the exact canonical JSON bytes and verify SHA-256');
assert.ok(integrityMigration.includes("set search_path = ''"), 'Snapshot verification SECURITY DEFINER function must pin an empty search_path');
assert.ok(integrityMigration.includes('revoke all on function public.holoo_get_verified_workspace_snapshot') && integrityMigration.includes('to service_role'), 'Only the trusted server role may call the snapshot verification function');
assert.ok(snapshotRoute.includes('rpc/holoo_get_verified_workspace_snapshot'), 'Snapshot download must verify stored integrity inside PostgreSQL');
assert.ok(snapshotRoute.includes('result.integrityVerified !== true'), 'Snapshot download must reject an invalid stored snapshot');

assert.ok(server.includes("app.post('/api/supabase/snapshots'") && server.includes('rpc/holoo_create_workspace_snapshot_from_db'), 'Express must expose atomic snapshot creation');
assert.ok(server.includes("app.get('/api/supabase/snapshots/:snapshotId'"), 'Express must expose snapshot download');
assert.ok(server.includes('rpc/holoo_get_verified_workspace_snapshot') && server.includes('result.integrityVerified !== true'), 'Express snapshot downloads must verify stored integrity before returning payloads');
assert.ok(client.includes('/api/supabase/snapshots'), 'Client must use the dedicated snapshot API');
assert.ok(worker.includes('async scheduled(controller, env, ctx)') && worker.includes('runDailyCloudSnapshots'), 'Cloudflare must create daily snapshots on a server schedule independent of open app sessions');
assert.ok(worker.includes('24 * 60 * 60 * 1000') && workerConfig.includes('crons = [\"0 */6 * * *\"]'), 'Server backup job must check every six hours and create at most one snapshot per 24 hours');
assert.ok(worker.includes('holoo_apex_trusted_devices') && worker.includes('holoo_create_workspace_snapshot_from_db'), 'Scheduled backups must use an active admin/accountant device and the atomic database snapshot RPC');
assert.ok(!client.includes('maybeCreateDailySupabaseCloudSnapshot') && !dualSync.includes('maybeCreateDailySupabaseCloudSnapshot'), 'Daily cloud snapshots must not depend on a browser timer');
assert.ok(settings.includes('آرشیو Snapshot ابری') && settings.includes('بازیابی امن'), 'Settings must disclose current archive and restore capabilities');
assert.ok(!accountingContext.includes('فایل supabase/schema.sql را در SQL Editor اجرا کنید'), 'Current setup guidance must not point users to the legacy schema bootstrap');
assert.ok(accountingContext.includes('supabase/migrations'), 'Missing schema guidance must point to the ordered migration directory');
const legacySchema = fs.readFileSync(path.join(root, 'supabase/schema.sql'), 'utf8');
assert.ok(legacySchema.includes('LEGACY V1 COMPATIBILITY SCHEMA ONLY'), 'The old bootstrap schema must be clearly marked as legacy');


assert.ok(server.includes("app.get('/api/supabase/accounting/records/:collection'"), 'Express must expose paginated current normalized records');
assert.ok(worker.includes('recordPageMatch') && worker.includes('records'), 'Worker must expose the same paginated current-record read');
assert.ok(accountingContext.includes('Demo records must only be loaded') && accountingContext.includes('if (isWorkspaceLoading) return;'), 'Empty local startup must not auto-seed demo data or persist before hydration');
assert.ok(dualSync.includes('serverBaselineCapturedAt') && dualSync.includes('fetchSupabaseAccountingRecordPage'), 'Device sync must establish a current server-record baseline before pushing');
assert.ok(dualSync.includes('cloudBootstrapReadyActorRef') && dualSync.includes('فضای کاری دارای نسخه ابری است'), 'Background sync must remain blocked until safe bootstrap completes');
assert.ok(dualSync.includes("collectionName === 'auditLogs'"), 'Authoritative baseline must preserve soft-deleted audit log rows');

console.log('PASS  Supabase cloud snapshot schema, API, and Settings contract');
