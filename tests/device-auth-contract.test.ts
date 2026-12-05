import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const server = fs.readFileSync(path.join(root, 'server.ts'), 'utf8');
const client = fs.readFileSync(path.join(root, 'src/lib/deviceAuth.ts'), 'utf8');
const app = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
const hook = fs.readFileSync(path.join(root, 'src/hooks/useDualCloudSync.ts'), 'utf8');
const worker = fs.readFileSync(path.join(root, 'worker/index.js'), 'utf8');
const authMigration = fs.readFileSync(
  path.join(root, 'supabase/migrations/202611300011_secure_device_auth_sessions_and_ratelimit.sql'),
  'utf8'
);

// 1. Server & Worker must enforce HMAC-SHA256 signed sbd2 sessions (ZERO forgeable unsigned sbd0 tokens!)
assert.ok(server.includes("app.post('/api/supabase/auth/device/login'"), 'Express device login endpoint must exist');
assert.ok(server.includes("'مهران', 'احسان', 'مغازه'"), 'Only the three approved device labels may log in');
assert.ok(server.includes("authMode: 'trusted_device_signed'"), 'Express must issue trusted_device_signed sessions');
assert.ok(server.includes("token.startsWith('sbd2.')"), 'Express must verify signed sbd2 tokens');
assert.ok(!server.includes("token.startsWith('sbd0.')"), 'Express must NOT accept forgeable unsigned sbd0 tokens');
assert.ok(server.includes('crypto.createHmac') && server.includes('crypto.timingSafeEqual'), 'Express must use HMAC-SHA256 and constant-time comparison');
assert.ok(server.includes('holoo_apex_trusted_devices') && server.includes('DEVICE_SPOOFING_BLOCKED'), 'Express must verify physical device secrets against spoofing');
assert.ok(server.includes('holoo_check_and_increment_rate_limit'), 'Express must use persistent global rate limiting');

assert.ok(worker.includes('async function authRoutes(req, u, env, allow, allowedSet, reply)'), 'Worker auth routes must receive the request-scoped reply helper');
assert.ok(worker.includes('authRoutes(req, u, env, allow, allowedSet, reply)'), 'Worker must pass request-scoped reply helper into auth routes');
assert.ok(worker.includes('/api/supabase/auth/device/login'), 'Worker must implement device login');
assert.ok(worker.includes("token.startsWith('sbd2.')"), 'Worker must verify signed sbd2 tokens');
assert.ok(!worker.includes("token.startsWith('sbd0.')"), 'Worker must NOT accept forgeable unsigned sbd0 tokens');
assert.ok(worker.includes('createHmac') && worker.includes('timingSafeEqual'), 'Worker must sign & verify tokens with HMAC-SHA256 + timingSafeEqual');
assert.ok(worker.includes('holoo_apex_trusted_devices') && worker.includes('DEVICE_SPOOFING_BLOCKED'), 'Worker must block device spoofing');
assert.ok(worker.includes('holoo_check_and_increment_rate_limit'), 'Worker must use persistent global rate limiting');
assert.ok(worker.includes("authSource: 'supabase_device'"), 'Worker must identify device sessions');

// 2. Migration 0011 security schema
assert.ok(authMigration.includes('create table if not exists public.holoo_apex_trusted_devices'));
assert.ok(authMigration.includes('create table if not exists public.holoo_apex_device_sessions'));
assert.ok(authMigration.includes('create table if not exists public.holoo_apex_auth_rate_limits'));
assert.ok(authMigration.includes('create or replace function public.holoo_check_and_increment_rate_limit'));

// 3. Client & UI contracts (one-tap daily UX backed by local per-device cryptographic secret)
assert.ok(client.includes("'/api/supabase/auth/device/login'"), 'Client must call device login');
assert.ok(client.includes('deviceLabel: label'), 'Client must send the selected label');
assert.ok(client.includes('deviceInstanceId'), 'Client must send a stable physical device identifier');
assert.ok(client.includes('deviceSecret'), 'Client must send the local cryptographic device secret');
assert.ok(app.includes('loginWithDeviceAuth(label)'), 'UI must expose the three device choices');
assert.ok(hook.includes('loginWithHolooDevice(label, supabaseWorkspaceId, deviceId'), 'Supabase hook must pass stable deviceInstanceId');

const deviceLoginStart = hook.indexOf('const loginWithDeviceAuth');
const deviceLoginEnd = hook.indexOf('const logoutIndependentSupabase', deviceLoginStart);
const deviceLoginSource = hook.slice(deviceLoginStart, deviceLoginEnd);
assert.ok(deviceLoginSource.includes('sbBootstrappedActorRef.current = null;'), 'Device login must allow the auth-state bootstrap effect to run');
assert.ok(deviceLoginSource.includes('cloudBootstrapReadyActorRef.current = null;'), 'Device login must block auto-sync until normalized baseline bootstrap completes');
assert.ok(!deviceLoginSource.includes('await pullNormalizedAccountingChangesRef.current(true);'), 'Device login must not call normalized pull with stale pre-login auth state');
assert.ok(hook.includes("if (supabaseAuthSource === 'supabase_device') {") && hook.includes('await pullNormalizedAccountingChangesRef.current(silent);') && hook.includes('await pushNormalizedAccountingChangesRef.current(silent);'), 'Device bootstrap must use the normalized pull-then-push path after auth state commits');

// 4. Workspace extensions optimistic concurrency contracts
const extensions = fs.readFileSync(path.join(root, 'src/context/WorkspaceExtensionsContext.tsx'), 'utf8');
const syncClient = fs.readFileSync(path.join(root, 'src/lib/dualCloudSync.ts'), 'utf8');
const extensionMigration = fs.readFileSync(path.join(root, 'supabase/migrations/202611300006_workspace_extensions.sql'), 'utf8');
assert.ok(server.includes("app.get('/api/supabase/workspace-extensions'"), 'Node server must read workspace extensions');
assert.ok(server.includes("app.post('/api/supabase/workspace-extensions'"), 'Node server must save workspace extensions');
assert.ok(worker.includes('/api/supabase/workspace-extensions'), 'Cloudflare Worker must expose workspace extension routes');
assert.ok(syncClient.includes('loadSupabaseWorkspaceExtensions'), 'Client must load workspace extensions from Supabase');
assert.ok(syncClient.includes('saveSupabaseWorkspaceExtensions'), 'Client must save workspace extensions to Supabase');
assert.ok(extensions.includes('holoo:supabase-device-session'), 'Workspace extensions must hydrate after device login');
assert.ok(extensionMigration.includes('holoo_apex_workspace_extensions'), 'Supabase migration must define workspace extension storage');
assert.ok(extensionMigration.includes('holoo_save_workspace_extensions'), 'Supabase migration must define atomic workspace extension writes');
assert.ok(worker.includes('p_expected_revision: expected'), 'Worker must enforce optimistic concurrency for workspace extensions');
assert.ok(server.includes('p_expected_revision: expectedRevision'), 'Node server must enforce optimistic concurrency for workspace extensions');
assert.ok(syncClient.includes('expectedRevision'), 'Client must send the expected workspace extension revision');
assert.ok(extensions.includes('REVISION_CONFLICT'), 'Workspace extension writes must stop after a concurrent revision conflict');

// 5. Migration 0015 enrollment grants & Express single-record RBAC parity
const grantMigration = fs.readFileSync(
  path.join(root, 'supabase/migrations/202611300015_secure_enrollment_grants_and_admin_guard.sql'),
  'utf8'
);
assert.ok(grantMigration.includes('idx_holoo_apex_trusted_devices_one_active_per_label'));
assert.ok(grantMigration.includes('create table if not exists public.holoo_apex_enrollment_grants'));
assert.ok(grantMigration.includes('create or replace function public.holoo_enroll_trusted_device'));
assert.ok(server.includes('/api/supabase/auth/device/enrollment-grant') && server.includes('holoo_enroll_trusted_device'));
assert.ok(worker.includes('/api/supabase/auth/device/enrollment-grant') && worker.includes('holoo_enroll_trusted_device'));
assert.ok(server.includes('RBAC_COLLECTION_MATRIX') && server.includes('checkCollectionPermission'), 'Express must enforce full RBAC matrix');
assert.ok(worker.includes('RBAC_COLLECTION_MATRIX') && worker.includes('checkCollectionPermission'), 'Worker must enforce full RBAC matrix');
assert.ok(server.includes("'auditLogs'"));


 // 6. Full factory reset must be atomic, primary-admin-only and preserve the active admin identity.
const factoryResetMigration = fs.readFileSync(
  path.join(root, 'supabase/migrations/202612050004_admin_factory_reset.sql'),
  'utf8'
);
const resetCenter = fs.readFileSync(path.join(root, 'src/components/SystemResetCenter.tsx'), 'utf8');
const localDb = fs.readFileSync(path.join(root, 'src/lib/operationalDb.ts'), 'utf8');
assert.ok(factoryResetMigration.includes('holoo_apex_factory_reset'), 'Factory reset RPC must exist');
assert.ok(factoryResetMigration.includes('p_session_id uuid'), 'Factory reset must be bound to the exact admin session');
assert.ok(factoryResetMigration.includes("d.role = 'admin'") && factoryResetMigration.includes("s.role = 'admin'"), 'Factory reset must require active admin device and session');
assert.ok(factoryResetMigration.includes('truncate table') && factoryResetMigration.includes('holoo_apex_records'), 'Factory reset must clear normalized business records');
assert.ok(factoryResetMigration.includes('holoo_apex_audit_log') && factoryResetMigration.includes('holoo_apex_change_events'), 'Factory reset must clear audit and sync history');
assert.ok(factoryResetMigration.includes("'__sb_auth__' || p_workspace_id"), 'Factory reset must retain workspace login credentials');
assert.ok(factoryResetMigration.includes('revoke all on function public.holoo_apex_factory_reset'), 'Factory reset RPC must not be callable by client roles');
assert.ok(factoryResetMigration.includes('delete from public.holoo_apex_device_sessions;') && factoryResetMigration.includes("'requiresAdminRelogin', true"), 'Factory reset must revoke stale sessions while preserving admin device credentials');
assert.ok(server.includes("app.post('/api/supabase/factory-reset'") && server.includes('ADMIN_DEVICE_SESSION_REQUIRED'), 'Express must enforce the admin-device reset endpoint');
assert.ok(worker.includes("'/api/supabase/factory-reset'") && worker.includes('ADMIN_DEVICE_SESSION_REQUIRED'), 'Worker must enforce the admin-device reset endpoint');
assert.ok(hook.includes('factoryReset: options.factoryReset'), 'Cloud sync hook must route full reset separately from ordinary cloud cleanup');
assert.ok(resetCenter.includes('factoryReset: isFactoryReset'), 'Factory reset preset must call the dedicated cloud reset endpoint');
assert.ok(resetCenter.includes('preserveDeviceIdentity: true'), 'Local reset must preserve the stable device identity');
assert.ok(resetCenter.includes('setDisconnectSupabaseAfterWipe(true)'), 'Factory reset must clear the old session after revoking it server-side');
assert.ok(resetCenter.includes("selectedPreset !== 'full_factory'"), 'Factory reset must not create an extra backup of the data being erased');
assert.ok(resetCenter.includes('disconnectSupabaseSession: isFactoryReset ? true'), 'Factory reset must clear the revoked session from the client');
assert.ok(localDb.includes("key === 'holoo_apex_device_id_v1'") && localDb.includes("key === 'holoo_apex_device_label_v1'"), 'Local storage cleanup must preserve the admin device identity');
assert.ok(!localDb.includes("'holoo_apex_device_keystore_v1'"), 'Local database cleanup must not delete the encrypted admin device keystore');

console.log('PASS  signed trusted-device auth and workspace extension contracts');
