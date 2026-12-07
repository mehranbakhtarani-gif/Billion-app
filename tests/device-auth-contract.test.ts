import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
assert.ok(server.includes('Promise<boolean | null>'), 'Express persistent limiter must distinguish deny from unavailable');
assert.ok(server.includes("code: 'AUTH_RATE_LIMIT_STORE_UNAVAILABLE'"), 'Express login must fail closed when persistent rate limiting is unavailable');
assert.ok(!server.includes('expressAuthRateMap'), 'Express must not fall back to process-local authentication counters');
const expressLoginStart = server.indexOf("app.post('/api/supabase/auth/device/login'");
const expressLoginEnd = server.indexOf("app.post('/api/supabase/auth/device/enrollment-grant'", expressLoginStart);
const expressLoginSource = server.slice(expressLoginStart, expressLoginEnd);
assert.ok(expressLoginSource.includes('req.ip'), 'Express auth rate limiting must use proxy-aware resolved client IP');
assert.ok(!expressLoginSource.includes("req.headers['x-forwarded-for']"), 'Express auth rate limiting must not trust raw caller-supplied X-Forwarded-For');
assert.ok(expressLoginSource.includes('req.body?.pin') && expressLoginSource.includes('verifySharedDeviceLoginPin'), 'Express must enforce the shared PIN server-side');
assert.ok(expressLoginSource.includes('allowed === null || pinRateAllowed === null'), 'Express must fail closed with unavailable status when either persistent login limiter is unavailable');
assert.ok(expressLoginSource.includes('`shared-pin:${ip}`'), 'Express PIN rate limit must not vary by workspace or device label');
assert.ok(server.includes('SHARED_DEVICE_LOGIN_PIN_VERIFIER') && server.includes('SHARED_DEVICE_LOGIN_PIN_PEPPER'), 'Express PIN secrets must remain server-only');
assert.ok(server.includes('crypto.scryptSync') && server.includes('crypto.timingSafeEqual'), 'Express PIN verification must use scrypt and constant-time comparison');



assert.ok(worker.includes('async function authRoutes(req, u, env, allow, allowedSet, reply)'), 'Worker auth routes must receive the request-scoped reply helper');
assert.ok(worker.includes('authRoutes(req, u, env, allow, allowedSet, reply)'), 'Worker must pass request-scoped reply helper into auth routes');
assert.ok(worker.includes('/api/supabase/auth/device/login'), 'Worker must implement device login');
assert.ok(worker.includes("token.startsWith('sbd2.')"), 'Worker must verify signed sbd2 tokens');
assert.ok(!worker.includes("token.startsWith('sbd0.')"), 'Worker must NOT accept forgeable unsigned sbd0 tokens');
assert.ok(worker.includes('createHmac') && worker.includes('timingSafeEqual'), 'Worker must sign & verify tokens with HMAC-SHA256 + timingSafeEqual');
assert.ok(worker.includes('holoo_apex_trusted_devices') && worker.includes('DEVICE_SPOOFING_BLOCKED'), 'Worker must block device spoofing');
assert.ok(worker.includes('device_recovered_by_secret'), 'Worker must recover the existing trusted device when its local ID is lost but its original secret survives');
assert.ok(worker.includes("device_label: 'eq.' + label") && worker.includes("status: 'eq.active'"), 'Secret-based recovery must be limited to the single active device with the selected label');
assert.ok(worker.includes('effectiveDeviceInstanceId'), 'Recovered sessions must retain the original server-side device ID');
assert.ok(worker.includes('no enrollment performed'), 'Secret-based recovery must not enroll or rotate device credentials');
assert.ok(worker.includes('holoo_check_and_increment_rate_limit'), 'Worker must use persistent global rate limiting');
assert.ok(!worker.includes('authAttempts') && !worker.includes('checkAuthRateLimit('), 'Worker must never fall back to isolate-local authentication counters');
const workerRateStart = worker.indexOf('const checkPersistentAuthRateLimit = async');
const workerRateEnd = worker.indexOf('const safeStrEq', workerRateStart);
const workerRateSource = worker.slice(workerRateStart, workerRateEnd);
assert.ok(workerRateSource.includes('return null;'), 'Worker persistent limiter must report unavailable rather than allow locally');
const workerAuthRoutesStart = worker.indexOf('async function authRoutes');
const workerAuthRoutesEnd = worker.indexOf('async function ', workerAuthRoutesStart + 1);
const workerAuthRoutesSource = worker.slice(workerAuthRoutesStart, workerAuthRoutesEnd > workerAuthRoutesStart ? workerAuthRoutesEnd : undefined);
assert.ok(workerAuthRoutesSource.includes('rateAllowed === null'), 'Worker setup, login, and device authentication must detect unavailable persistent rate limiting');
assert.ok(workerAuthRoutesSource.includes('AUTH_RATE_LIMIT_STORE_UNAVAILABLE'), 'Worker authentication must return an explicit unavailable response instead of bypassing rate limiting');
assert.ok(worker.includes("authSource: 'supabase_device'"), 'Worker must identify device sessions');
assert.ok(worker.includes('verifySharedDeviceLoginPin') && worker.includes('SHARED_DEVICE_LOGIN_PIN_VERIFIER'), 'Worker must enforce a server-only shared PIN verifier');
assert.ok(worker.includes('scryptSync') && worker.includes('timingSafeEqual'), 'Worker PIN verifier must use scrypt and constant-time comparison');
assert.ok(worker.includes('`shared-pin:${ip}`'), 'Worker PIN limiter must span workspace and device labels');

// Signed sessions must be revalidated against live session and trusted-device rows on every request.
const workerVerifyStart = worker.indexOf('const verifyDeviceToken = async');
const workerVerifyEnd = worker.indexOf('const validateVoucherLinesCheck', workerVerifyStart);
const workerVerifySource = worker.slice(workerVerifyStart, workerVerifyEnd);
assert.ok(workerVerifySource.includes('holoo_apex_device_sessions'), 'Worker must look up the persisted device session');
assert.ok(workerVerifySource.includes('sess.revoked_at'), 'Worker must reject revoked sessions');
assert.ok(workerVerifySource.includes('sess.expires_at'), 'Worker must enforce the database session expiry');
assert.ok(workerVerifySource.includes('sess.token_hash') && workerVerifySource.includes('tokenHash'), 'Worker must bind the database session to the exact signed token');
assert.ok(workerVerifySource.includes("dev.status !== 'active'"), 'Worker must reject inactive or revoked trusted devices');
assert.ok(workerVerifySource.includes('resolveDeviceRole(dev.role, d.label)'), 'Worker must resolve authorization from the live trusted-device role');

const expressVerifyStart = server.indexOf('async function verifySignedDeviceToken');
const expressVerifyEnd = server.indexOf('async function resolveSupabaseActor', expressVerifyStart);
const expressVerifySource = server.slice(expressVerifyStart, expressVerifyEnd);
assert.ok(expressVerifySource.includes('holoo_apex_device_sessions'), 'Express must look up the persisted device session');
assert.ok(expressVerifySource.includes('sess.revoked_at'), 'Express must reject revoked sessions');
assert.ok(expressVerifySource.includes('sess.expires_at'), 'Express must enforce the database session expiry');
assert.ok(expressVerifySource.includes('sess.token_hash') && expressVerifySource.includes('tokenHash'), 'Express must bind the database session to the exact signed token');
assert.ok(expressVerifySource.includes("dev.status !== 'active'"), 'Express must reject inactive or revoked trusted devices');
assert.ok(expressVerifySource.includes('resolveDeviceRole(dev.role, d.label)'), 'Express must resolve authorization from the live trusted-device role');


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
assert.ok(client.includes('pin: string') && client.includes('deviceSecret, pin'), 'Client must send the shared PIN only in the login request body');
assert.ok(client.includes('if (!/^\\d{6}$/.test(pin))'), 'Client must require exactly six numeric PIN digits');
assert.ok(app.includes('inputMode="numeric"') && app.includes('type="password"'), 'UI must use a masked numeric PIN input after device selection');
const settingsView = fs.readFileSync(path.join(root, 'src/components/SettingsView.tsx'), 'utf8');
assert.ok(settingsView.includes('dualCloud.loginWithDeviceAuth(selectedCloudDeviceLabel, sharedDevicePin)'), 'Settings login must also require the selected device and shared PIN');
const pinGeneratorPath = path.join(root, 'scripts/create-shared-device-pin-verifier.mjs');
execFileSync(process.execPath, ['--check', pinGeneratorPath], { stdio: 'pipe' });
const pinGenerator = fs.readFileSync(pinGeneratorPath, 'utf8');
assert.ok(pinGenerator.includes('process.stdin.setRawMode(true)') && pinGenerator.includes('scryptSync'), 'PIN verifier generator must use hidden terminal input and scrypt');
assert.ok(!pinGenerator.includes('process.argv') && !pinGenerator.includes('process.env'), 'PIN generator must not accept PIN material from command arguments or environment variables');
assert.ok(client.includes('Never replace a previously persisted wrapping key'), 'Recovery must never overwrite an existing device wrapping key');
assert.ok(client.includes('if (existingEnv !== undefined)'), 'Existing encrypted device secrets must be handled as immutable recovery state');
assert.ok(client.includes('findExistingProtectedTrustedDeviceCredentials'), 'Login must discover previously sealed credentials if localStorage device ID changed');
assert.ok(client.includes('getAllKeys()'), 'Recovery must enumerate existing IndexedDB device-key records read-only');
assert.ok(client.includes('DEVICE_RECOVERY_NOT_MATCHED'), 'Recovery must fail closed instead of silently enrolling a replacement device');
assert.ok(client.includes('از ساخت کلید جایگزین خودداری شد'), 'Undecryptable existing device secrets must fail closed instead of silently rotating');
assert.ok(app.includes('setSelectedDeviceLabel(label)') && app.includes('loginWithDeviceAuth(selectedDeviceLabel, deviceLoginPin'), 'UI must select a device before submitting the shared PIN');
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

console.log('PASS  signed trusted-device auth and workspace extension contracts');
