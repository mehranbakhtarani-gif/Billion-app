import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import worker from '../worker/index.js';

const workerSource = fs.readFileSync(new URL('../worker/index.js', import.meta.url), 'utf8');
const persistentLimiterStart = workerSource.indexOf('const checkPersistentAuthRateLimit');
const persistentLimiterEnd = workerSource.indexOf('\nconst ', persistentLimiterStart + 1);
const persistentLimiterSource = workerSource.slice(
  persistentLimiterStart,
  persistentLimiterEnd > persistentLimiterStart ? persistentLimiterEnd : undefined
);
assert.ok(persistentLimiterStart >= 0, 'Worker must use the shared persistent login rate limiter');
assert.doesNotMatch(
  workerSource,
  /authAttempts\s*=\s*new Map/,
  'Worker must never use isolate-local authentication rate-limit counters'
);
assert.match(persistentLimiterSource, /if \(!cfg\) return null;/);
assert.match(persistentLimiterSource, /if \(!r\.ok\) return null;/);
assert.match(persistentLimiterSource, /catch \{\s*return null;\s*\}/);
assert.match(workerSource, /const ip = req\.headers\.get\('cf-connecting-ip'\) \|\| 'unknown';/);
assert.match(workerSource, /`device-login:\$\{ip\}`/);
assert.doesNotMatch(workerSource, /x-forwarded-for/);
assert.match(workerSource, /const pruneExpiredAuthRateLimits = async \(env\) =>/);
assert.match(workerSource, /path === '\/api\/supabase\/auth\/setup'/, 'Worker must preserve legacy workspace setup API compatibility');
assert.match(workerSource, /path === '\/api\/supabase\/auth\/login'/, 'Worker must preserve legacy workspace login API compatibility');
assert.match(workerSource, /scryptSync\(passcode, saltHex, 32\)/, 'Legacy workspace setup must retain the existing scrypt hash format');
assert.match(workerSource, /verifyLegacyWorkspaceToken/, 'Worker must validate legacy sbw1 workspace sessions');
assert.match(workerSource, /updated_at: 'lt\.' \+ cutoff/);
assert.match(workerSource, /method: 'DELETE'/);
assert.match(workerSource, /48 \* 60 \* 60 \* 1000/);

const origin = 'https://mehranbakhtarani-gif.github.io';
const TEST_SHARED_PIN = '123456';
const TEST_PIN_PEPPER = 'test-only-pepper-for-shared-device-login-pin';
const TEST_PIN_SALT = '0123456789abcdef0123456789abcdef';
const TEST_PIN_HASH = crypto.scryptSync(`${TEST_SHARED_PIN}:${TEST_PIN_PEPPER}`, TEST_PIN_SALT, 32, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString('hex');
const env = {
  SUPABASE_URL: 'https://pnzxxdaxvjfacztussxl.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'service_role_test_key',
  SESSION_SIGNING_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef',
  DEVICE_ENROLLMENT_SECRET: 'HOLO-ENROLL-TEST',
  SHARED_DEVICE_LOGIN_PIN_VERIFIER: `scrypt$16384$8$1$${TEST_PIN_SALT}$${TEST_PIN_HASH}`,
  SHARED_DEVICE_LOGIN_PIN_PEPPER: TEST_PIN_PEPPER,
};
const calls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
let workspaceAuthStateResponseMode: 'array' | 'malformed-json' | 'object' = 'array';
const workspaceAuthRecords = new Map<string, Record<string, unknown>>();
const trustedDevices = new Map<string, { workspace_id: string; device_id: string; device_label: string; device_secret_hash: string; role: string; status: string }>();
const BOOT_ADMIN_TOKEN = 'hboot_test_admin_bootstrap_token_0001';
const enrollmentGrants = new Map<string, { grant_id: string; workspace_id: string; target_label: string; target_role: string; expected_device_id?: string | null; grant_token_hash: string; expires_at: string; consumed_at: string | null; consumed_by_device: string | null }>([
  [
    'grant_initial_admin_01',
    {
      grant_id: 'grant_initial_admin_01',
      workspace_id: 'atlasris_main',
      target_label: 'مهران',
      target_role: 'admin',
      expected_device_id: 'dev_test_0001',
      grant_token_hash: crypto.createHash('sha256').update(`atlasris_main:مهران:${BOOT_ADMIN_TOKEN}`).digest('hex'),
      expires_at: new Date(Date.now() + 600_000).toISOString(),
      consumed_at: null,
      consumed_by_device: null,
    },
  ],
]);
const deviceSessions = new Map<string, {
  session_id: string;
  workspace_id: string;
  device_id: string;
  token_hash: string;
  expires_at: string;
  revoked_at: string | null;
}>();
let forceTrustedDeviceStoreError = false;
let rateLimitFailureMode: 'none' | 'http' | 'network' | 'malformed' | 'invalid' = 'none';
const originalFetch = globalThis.fetch;

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const method = String(init?.method || 'GET').toUpperCase();
  let body: Record<string, unknown> | undefined;
  if (typeof init?.body === 'string') body = JSON.parse(init.body) as Record<string, unknown>;
  calls.push({ url, method, body });

  if (url.includes('/rpc/holoo_check_and_increment_rate_limit')) {
    if (rateLimitFailureMode === 'network') throw Error('simulated rate-limit network failure');
    if (rateLimitFailureMode === 'http') {
      return new Response(JSON.stringify({ message: 'rate limit store unavailable' }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (rateLimitFailureMode === 'malformed') {
      return new Response('not-json', { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (rateLimitFailureMode === 'invalid') {
      return new Response(JSON.stringify({ allowed: 'yes' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ allowed: true, attempts: 1, retryAfterSeconds: 0 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (url.includes('holoo_apex_enrollment_grants')) {
    if (method === 'POST' && body) {
      enrollmentGrants.set(String(body.grant_id), {
        grant_id: String(body.grant_id),
        workspace_id: String(body.workspace_id),
        target_label: String(body.target_label),
        target_role: String(body.target_role),
        grant_token_hash: String(body.grant_token_hash),
        expires_at: String(body.expires_at),
        consumed_at: null,
        consumed_by_device: null,
      });
      return new Response('[]', { status: 201, headers: { 'content-type': 'application/json' } });
    }
    return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (url.includes('/rpc/holoo_enroll_trusted_device') && method === 'POST' && body) {
    const wid = String(body.p_workspace_id);
    const did = String(body.p_device_id);
    const label = String(body.p_device_label);
    const hash = String(body.p_device_secret_hash);
    const role = label === 'مهران' ? 'admin' : label === 'احسان' ? 'accountant' : 'store_clerk';
    const grantHash = body.p_grant_token_hash ? String(body.p_grant_token_hash) : '';
    const wsDevs = Array.from(trustedDevices.values()).filter((d) => d.workspace_id === wid);
    if (wsDevs.some((d) => d.device_id === did)) {
      return new Response(JSON.stringify({ message: 'DEVICE_ALREADY_REGISTERED' }), { status: 409, headers: { 'content-type': 'application/json' } });
    }
    if (wsDevs.some((d) => d.device_label === label && d.status === 'active')) {
      return new Response(JSON.stringify({ message: 'DEVICE_LABEL_ALREADY_ACTIVE' }), { status: 409, headers: { 'content-type': 'application/json' } });
    }
    if (!grantHash) {
      return new Response(JSON.stringify({ message: 'ENROLLMENT_GRANT_REQUIRED' }), { status: 403, headers: { 'content-type': 'application/json' } });
    }
    const matched = Array.from(enrollmentGrants.values()).find(
      (g) =>
        g.workspace_id === wid &&
        g.target_label === label &&
        g.grant_token_hash === grantHash &&
        !g.consumed_at &&
        Date.parse(g.expires_at) > Date.now()
    );
    if (!matched) {
      return new Response(JSON.stringify({ message: 'INVALID_ENROLLMENT_GRANT' }), { status: 403, headers: { 'content-type': 'application/json' } });
    }
    if (matched.expected_device_id && matched.expected_device_id !== did) {
      return new Response(JSON.stringify({ message: 'BOOTSTRAP_DEVICE_MISMATCH' }), { status: 403, headers: { 'content-type': 'application/json' } });
    }
    matched.consumed_at = new Date().toISOString();
    matched.consumed_by_device = did;
    const grantId = matched.grant_id;
    trustedDevices.set(did, {
      workspace_id: wid,
      device_id: did,
      device_label: label,
      device_secret_hash: hash,
      role,
      status: 'active',
    });
    return new Response(JSON.stringify({ ok: true, workspaceId: wid, deviceId: did, deviceLabel: label, role, grantId }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (url.includes('holoo_apex_trusted_devices')) {
    if (forceTrustedDeviceStoreError) {
      return new Response(JSON.stringify({ message: 'DB error' }), {
        status: 500,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (method === 'GET') {
      const mDid = url.match(/device_id=eq\.([^&]+)/);
      const mLbl = url.match(/device_label=eq\.([^&]+)/);
      if (mDid) {
        const found = trustedDevices.get(decodeURIComponent(mDid[1]));
        return new Response(JSON.stringify(found ? [found] : []), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (mLbl) {
        const lbl = decodeURIComponent(mLbl[1]);
        const matched = Array.from(trustedDevices.values()).filter((d) => d.device_label === lbl && d.status === 'active');
        return new Response(JSON.stringify(matched), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (url.includes('holoo_apex_device_sessions')) {
    if (method === 'POST' && body) {
      deviceSessions.set(String(body.session_id), {
        session_id: String(body.session_id),
        workspace_id: String(body.workspace_id),
        device_id: String(body.device_id),
        token_hash: String(body.token_hash),
        expires_at: String(body.expires_at),
        revoked_at: null,
      });
      return new Response('[]', { status: 201, headers: { 'content-type': 'application/json' } });
    }
    if (method === 'GET') {
      const m = url.match(/session_id=eq\.([^&]+)/);
      const sid = m ? decodeURIComponent(m[1]) : '';
      const found = deviceSessions.get(sid);
      return new Response(JSON.stringify(found ? [found] : []), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (method === 'PATCH' && body) {
      const m = url.match(/session_id=eq\.([^&]+)/);
      const sid = m ? decodeURIComponent(m[1]) : '';
      const found = deviceSessions.get(sid);
      if (found && 'revoked_at' in body) {
        found.revoked_at = body.revoked_at ? String(body.revoked_at) : null;
      }
      return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (url.includes('holoo_apex_audit_log')) {
    return new Response('[]', { status: 201, headers: { 'content-type': 'application/json' } });
  }
  if (url.includes('/rpc/holoo_apply_accounting_batch')) {
    const mutations = Array.isArray(body?.p_mutations) ? body.p_mutations as Array<Record<string, unknown>> : [];
    const mirrored = mutations.map((m) => ({
      workspace_id: body?.p_workspace_id,
      collection_name: m.collectionName,
      record_id: m.recordId,
      payload: m.payload ?? null,
      record_version: Number(m.expectedVersion || 0) + 1,
    }));
    return new Response(JSON.stringify({
      ok: true,
      operationId: body?.p_operation_id,
      records: mirrored,
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (url.includes('holoo_apex_device_presence')) {
    if (method === 'GET') {
      return new Response(JSON.stringify([{
        device_id: 'dev_test_0001',
        device_label: 'مهران',
        operator_name: 'مهران',
        active_module: 'vouchers',
        editing_record_key: 'voucher:1405:1',
        editing_record_label: 'سند ۱',
        heartbeat_at: new Date().toISOString(),
      }]), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (url.includes('/rpc/holoo_create_workspace_snapshot')) {
    return new Response(JSON.stringify({
      ok: true,
      id: '33333333-3333-4333-8333-333333333333',
      createdAt: new Date().toISOString(),
      prunedCount: 0,
      recordCount: 0,
      snapshotSizeBytes: 64,
      hashVerified: true,
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (url.includes('/rpc/holoo_get_verified_workspace_snapshot')) {
    return new Response(JSON.stringify({
      ok: true,
      integrityVerified: true,
      snapshot: { schemaVersion: 1, workspaceId: 'atlasris_main', records: [] },
      snapshotCanonicalJson: '{"records": [], "schemaVersion": 1, "workspaceId": "atlasris_main"}',
      metadata: {
        id: '33333333-3333-4333-8333-333333333333',
        workspace_id: 'atlasris_main',
        snapshot_hash: 'a'.repeat(64),
        snapshot_size_bytes: 64,
        record_count: 0,
        voucher_count: 0,
        invoice_count: 0,
        product_count: 0,
        device_label: 'مهران',
        created_at: new Date().toISOString(),
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (url.includes('holoo_apex_workspace_snapshots')) {
    if (method === 'DELETE') {
      return new Response(JSON.stringify([{ id: '33333333-3333-4333-8333-333333333333' }]), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.includes('id=eq.')) {
      return new Response(JSON.stringify([{
        id: '33333333-3333-4333-8333-333333333333',
        snapshot_payload: { schemaVersion: 1, records: [] },
        snapshot_hash: 'a'.repeat(64),
      }]), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (url.includes('holoo_apex_workspaces')) {
    if (workspaceAuthStateResponseMode === 'malformed-json') {
      return new Response('{invalid', { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (workspaceAuthStateResponseMode === 'object') {
      return new Response(JSON.stringify({ initialized: false }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (method === 'POST' && body) {
      workspaceAuthRecords.set(String(body.owner_id), body);
      return new Response('[]', { status: 201, headers: { 'content-type': 'application/json' } });
    }
    const parsedUrl = new URL(url);
    const ownerFilter = parsedUrl.searchParams.get('owner_id') || '';
    let matchingRecords: Record<string, unknown>[] = [];
    if (ownerFilter.startsWith('eq.')) {
      const record = workspaceAuthRecords.get(ownerFilter.slice(3));
      if (record) matchingRecords = [record];
    } else if (ownerFilter.startsWith('like.')) {
      const prefix = ownerFilter.slice(5).replace(/\*$/, '');
      matchingRecords = [...workspaceAuthRecords.entries()]
        .filter(([ownerId]) => ownerId.startsWith(prefix))
        .map(([, record]) => record);
    }
    return new Response(JSON.stringify(matchingRecords), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (url.includes('holoo_apex_workspace_extensions')) {
    return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (url.includes('/rpc/holoo_reserve_voucher_number')) {
    return new Response(JSON.stringify({
      number: 1,
      fiscalYear: body?.p_fiscal_year,
      operationId: body?.p_operation_id,
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (method === 'HEAD') {
    return new Response(null, { status: 200, headers: { 'content-range': '0-0/0' } });
  }
  if (url.includes('holoo_apex_change_events')) {
    return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (url.includes('holoo_apex_records')) {
    return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
}) as typeof fetch;

const context = { waitUntil: (_promise: Promise<unknown>) => undefined };
const request = (path: string, method = 'GET', body?: unknown, cookie?: string, omitCsrf = false) => {
  const requestBody = path === '/api/supabase/auth/device/login' && body && typeof body === 'object'
    ? { ...(body as Record<string, unknown>), pin: (body as Record<string, unknown>).pin ?? TEST_SHARED_PIN }
    : body;
  return new Request(
  `https://worker.example${path}`,
  {
    method,
    headers: {
      Origin: origin,
      ...(method !== 'GET'
        ? {
            ...(omitCsrf ? {} : { 'X-Requested-With': 'HolooApex' }),
            'Content-Type': 'application/json',
          }
        : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    ...(requestBody === undefined ? {} : { body: JSON.stringify(requestBody) }),
  },
  );
};

const workspaceAuthStateCallStart = calls.length;
const workspaceAuthState = await worker.fetch(
  request('/api/supabase/auth/state?workspaceId=atlasris_main'),
  env,
  context,
);
assert.equal(workspaceAuthState.status, 200, 'Worker must implement the read-only workspace auth-state endpoint');
const workspaceAuthStateBody = await workspaceAuthState.json() as { workspaceId?: string; initialized?: boolean };
assert.equal(workspaceAuthStateBody.workspaceId, 'atlasris_main');
assert.equal(workspaceAuthStateBody.initialized, false);
const workspaceAuthStateCall = calls.slice(workspaceAuthStateCallStart).find((call) => call.url.includes('holoo_apex_workspaces'));
assert.ok(workspaceAuthStateCall, 'Workspace auth-state check must query the configured workspace table');
assert.equal(workspaceAuthStateCall?.method, 'GET', 'Workspace auth-state check must remain read-only');
const workspaceAuthStateUrl = new URL(workspaceAuthStateCall!.url);
assert.equal(workspaceAuthStateUrl.searchParams.get('owner_id'), 'eq.__sb_auth__atlasris_main');
assert.equal(workspaceAuthStateUrl.searchParams.get('limit'), '1');
const invalidWorkspaceStateCalls = calls.length;
const invalidWorkspaceState = await worker.fetch(
  request('/api/supabase/auth/state?workspaceId=invalid!'),
  env,
  context,
);
assert.equal(invalidWorkspaceState.status, 400, 'Worker must reject malformed workspace IDs');
assert.equal(calls.length, invalidWorkspaceStateCalls, 'Invalid workspace IDs must not reach Supabase');

const unsupportedWorkspaceStateCalls = calls.length;
const unsupportedWorkspaceState = await worker.fetch(
  request('/api/supabase/auth/state?workspaceId=atlasris_main', 'POST', {}),
  env,
  context,
);
assert.equal(unsupportedWorkspaceState.status, 405, 'Workspace auth-state endpoint must remain GET-only');
assert.equal(calls.length, unsupportedWorkspaceStateCalls, 'Non-GET methods must not reach Supabase');

workspaceAuthStateResponseMode = 'malformed-json';
const malformedWorkspaceAuthState = await worker.fetch(
  request('/api/supabase/auth/state?workspaceId=atlasris_main'),
  env,
  context,
);
assert.equal(malformedWorkspaceAuthState.status, 502, 'Malformed JSON must fail closed instead of claiming the workspace is uninitialized');
assert.equal((await malformedWorkspaceAuthState.json() as { code?: string }).code, 'WORKSPACE_AUTH_STATE_INVALID_RESPONSE');

workspaceAuthStateResponseMode = 'object';
const objectWorkspaceAuthState = await worker.fetch(
  request('/api/supabase/auth/state?workspaceId=atlasris_main'),
  env,
  context,
);
assert.equal(objectWorkspaceAuthState.status, 502, 'Unexpected JSON shape must fail closed');
assert.equal((await objectWorkspaceAuthState.json() as { code?: string }).code, 'WORKSPACE_AUTH_STATE_INVALID_RESPONSE');
workspaceAuthStateResponseMode = 'array';

const customStatusCallStart = calls.length;
const customStatusResponse = await worker.fetch(
  request('/api/supabase/status'),
  { ...env, SUPABASE_TABLE_NAME: 'custom_workspace_table' },
  context,
);
assert.equal(customStatusResponse.status, 200);
const customStatusBody = await customStatusResponse.json() as { configured?: boolean; tableReady?: boolean; tableName?: string };
assert.equal(customStatusBody.configured, true);
assert.equal(customStatusBody.tableReady, true);
assert.equal(customStatusBody.tableName, 'custom_workspace_table');
const customStatusCall = calls.slice(customStatusCallStart).find((call) => call.url.includes('custom_workspace_table'));
assert.ok(customStatusCall, 'Worker status probe must use the configured workspace table');
assert.equal(customStatusCall?.method, 'GET');

const anonStatusResponse = await worker.fetch(
  request('/api/supabase/status'),
  { ...env, SUPABASE_SERVICE_ROLE_KEY: 'eyJhbGciOiJub25lIn0.eyJyb2xlIjoiYW5vbiJ9.signature' },
  context,
);
assert.equal(anonStatusResponse.status, 200);
const anonStatusBody = await anonStatusResponse.json() as { configured?: boolean; connected?: boolean; tableReady?: boolean; errorCode?: string };
assert.equal(anonStatusBody.configured, true);
assert.equal(anonStatusBody.connected, true);
assert.equal(anonStatusBody.tableReady, false, 'Read-only anon keys must not be reported as write-ready');
assert.equal(anonStatusBody.errorCode, 'INVALID_ANON_KEY');





const diagnosticCallStart = calls.length;
const diagnosticResponse = await worker.fetch(request('/api/supabase/test', 'POST', {}), env, context);
assert.equal(diagnosticResponse.status, 200);
const diagnosticBody = (await diagnosticResponse.json()) as { rlsWriteReady?: boolean | null; checks?: Array<{ id: string; ok: boolean }> };
assert.equal(diagnosticBody.rlsWriteReady, null, 'Worker health test must not claim write readiness without a write probe');
assert.equal(diagnosticBody.checks?.find((check) => check.id === 'supabase_table')?.ok, true);
const normalizedTables = [
  'holoo_apex_records',
  'holoo_apex_operation_ledger',
  'holoo_apex_change_events',
  'holoo_apex_change_counters',
  'holoo_apex_voucher_counters',
  'holoo_apex_device_sessions',
  'holoo_apex_trusted_devices',
  'holoo_apex_workspace_extensions',
];
for (const table of normalizedTables) {
  const checkId = table === 'holoo_apex_records' ? 'supabase_table' : 'supabase_table_' + table;
  assert.equal(
    diagnosticBody.checks?.find((check) => check.id === checkId)?.ok,
    true,
    `Read-only diagnostic must verify ${table}`,
  );
}
const diagnosticCalls = calls.slice(diagnosticCallStart);
assert.equal(diagnosticCalls.length, normalizedTables.length, 'Diagnostic must probe every normalized sync table exactly once');
assert.equal(
  diagnosticCalls.some((call) => call.method !== 'GET' || !call.url.includes('?select=*&limit=0')),
  false,
  'Read-only Worker diagnostic must use zero-row GET requests only',
);

try {
  const secret1 = crypto.randomBytes(32).toString('hex');
  const secret2 = crypto.randomBytes(32).toString('hex');

  // 1. Trusted device login issues HMAC-SHA256 signed sbd2 session cookie using out-of-band bootstrap grant
  const login = await worker.fetch(request('/api/supabase/auth/device/login', 'POST', {
    workspaceId: 'atlasris_main',
    deviceLabel: 'مهران',
    deviceInstanceId: 'dev_test_0001',
    deviceSecret: secret1,
    enrollmentCode: BOOT_ADMIN_TOKEN,
  }), env, context);
  assert.equal(login.status, 200);
  const loginBody = await login.json() as { ok?: boolean; authMode?: string; workspaceId?: string; deviceId?: string; deviceLabel?: string; sessionId?: string };
  assert.equal(loginBody.ok, true);
  assert.equal(loginBody.authMode, 'trusted_device_signed');
  assert.equal(loginBody.workspaceId, 'atlasris_main');
  assert.equal(loginBody.deviceId, 'dev_test_0001');
  assert.equal(loginBody.deviceLabel, 'مهران');
  assert.ok(loginBody.sessionId, 'Server must issue a revocable sessionId');
  const loginRateLimitCall = calls.find((call) => call.url.includes('/rpc/holoo_check_and_increment_rate_limit'));
  assert.equal(loginRateLimitCall?.body?.p_rate_key, 'device-login:unknown');
  assert.equal(loginRateLimitCall?.body?.p_max_attempts, 10);
  const pinRateLimitCall = calls.filter((call) => call.url.includes('/rpc/holoo_check_and_increment_rate_limit'))[1];
  assert.equal(pinRateLimitCall?.body?.p_rate_key, 'shared-pin:unknown');
  assert.equal(pinRateLimitCall?.body?.p_max_attempts, 5);
  assert.equal(pinRateLimitCall?.body?.p_window_seconds, 900);
  assert.equal(loginRateLimitCall?.body?.p_window_seconds, 180);
  const setCookie = login.headers.get('set-cookie') || '';
  const cookie = setCookie.split(';')[0];
  assert.match(cookie, /^holoo_sb_session=sbd2\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);

  const wrongPin = await worker.fetch(request('/api/supabase/auth/device/login', 'POST', {
    workspaceId: 'atlasris_main', deviceLabel: 'مهران', deviceInstanceId: 'dev_test_0001',
    deviceSecret: secret1, pin: '000000',
  }), env, context);
  assert.equal(wrongPin.status, 401);
  assert.equal(((await wrongPin.json()) as { code?: string }).code, 'INVALID_DEVICE_CREDENTIALS');
  const noVerifier = await worker.fetch(request('/api/supabase/auth/device/login', 'POST', {
    workspaceId: 'atlasris_main', deviceLabel: 'مهران', deviceInstanceId: 'dev_test_0001', deviceSecret: secret1,
  }), { ...env, SHARED_DEVICE_LOGIN_PIN_VERIFIER: '' }, context);
  assert.equal(noVerifier.status, 503);
  assert.equal(((await noVerifier.json()) as { code?: string }).code, 'DEVICE_PIN_AUTH_UNAVAILABLE');
  assert.equal(calls.some((call) => Object.prototype.hasOwnProperty.call(call.body || {}, 'pin')), false,
    'PIN must never be forwarded to Supabase or written to its request logs');

  // 2. Security PoC: missing CSRF header is rejected (403)
  const csrfDenied = await worker.fetch(request('/api/supabase/auth/device/login', 'POST', {
    workspaceId: 'atlasris_main',
    deviceLabel: 'مهران',
    deviceInstanceId: 'dev_test_0001',
    deviceSecret: secret1,
  }, undefined, true), env, context);
  assert.equal(csrfDenied.status, 403);

  // 3. Security PoC: login without stable deviceInstanceId or deviceSecret is rejected (400)
  const missingInstance = await worker.fetch(request('/api/supabase/auth/device/login', 'POST', {
    workspaceId: 'atlasris_main',
    deviceLabel: 'احسان',
  }), env, context);
  assert.equal(missingInstance.status, 400);

  // 4. Security PoC: impersonating an enrolled device with wrong deviceSecret is blocked (403)
  const spoofAttempt = await worker.fetch(request('/api/supabase/auth/device/login', 'POST', {
    workspaceId: 'atlasris_main',
    deviceLabel: 'مهران',
    deviceInstanceId: 'dev_test_0001',
    deviceSecret: 'f'.repeat(64),
  }), env, context);
  assert.equal(spoofAttempt.status, 403);
  const spoofBody = await spoofAttempt.json() as { code?: string };
  assert.equal(spoofBody.code, 'DEVICE_SPOOFING_BLOCKED');

  // 5. Security PoC: forged unsigned legacy sbd0 token is rejected (401)
  const forgedUnsignedPayload = Buffer.from(JSON.stringify({
    wid: 'atlasris_main',
    label: 'مهران',
    did: 'dev_test_0001',
    exp: Date.now() + 60_000,
    v: 1,
  })).toString('base64url');
  const forgedSbd0 = await worker.fetch(
    request('/api/supabase/accounting/records/accounts', 'GET', undefined, `holoo_sb_session=sbd0.${forgedUnsignedPayload}`),
    env,
    context
  );
  assert.equal(forgedSbd0.status, 401);

  // 6. Security PoC: tampered sbd2 signature is rejected (401)
  const tamperedCookie = `${cookie.slice(0, -4)}AAAA`;
  const tamperedResp = await worker.fetch(
    request('/api/supabase/accounting/records/accounts', 'GET', undefined, tamperedCookie),
    env,
    context
  );
  assert.equal(tamperedResp.status, 401);

  // 7. Authenticated /auth/me resolves signed device session
  const me = await worker.fetch(request('/api/supabase/auth/me', 'GET', undefined, cookie), env, context);
  const meBody = await me.json() as { authenticated?: boolean; authSource?: string; workspaceId?: string; deviceLabel?: string };
  assert.equal(meBody.authenticated, true);
  assert.equal(meBody.authSource, 'supabase_device');
  assert.equal(meBody.workspaceId, 'atlasris_main');
  assert.equal(meBody.deviceLabel, 'مهران');

  // 8. Live presence write/read/delete across multiple devices
  const presenceWrite = await worker.fetch(request('/api/supabase/presence', 'POST', {
    activeModule: 'vouchers',
    editingRecordKey: 'voucher:1405:1',
    editingRecordLabel: 'سند ۱',
  }, cookie), env, context);
  assert.equal(presenceWrite.status, 200);
  const presenceCall = calls.find((call) => call.url.includes('holoo_apex_device_presence') && call.method === 'POST');
  assert.equal(presenceCall?.body?.workspace_id, 'atlasris_main');
  assert.equal(presenceCall?.body?.device_id, 'dev_test_0001');
  assert.equal(presenceCall?.body?.device_label, 'مهران');
  assert.equal(presenceCall?.body?.editing_record_key, 'voucher:1405:1');

  // Rogue second device claiming 'مهران' using legacy shared DEVICE_ENROLLMENT_SECRET MUST be blocked
  const rogueAdminAttempt = await worker.fetch(request('/api/supabase/auth/device/login', 'POST', {
    workspaceId: 'atlasris_main',
    deviceLabel: 'مهران',
    deviceInstanceId: 'dev_rogue_admin_99',
    deviceSecret: crypto.randomBytes(32).toString('hex'),
    enrollmentCode: env.DEVICE_ENROLLMENT_SECRET,
  }), env, context);
  assert.equal(rogueAdminAttempt.status, 403);
  assert.equal(((await rogueAdminAttempt.json()) as { code?: string }).code, 'SHARED_BOOTSTRAP_SECRET_DISABLED');

  // Un-granted second device using global shared secret MUST be blocked
  const ungrantedStore = await worker.fetch(request('/api/supabase/auth/device/login', 'POST', {
    workspaceId: 'atlasris_main',
    deviceLabel: 'مغازه',
    deviceInstanceId: 'dev_test_0002',
    deviceSecret: secret2,
    enrollmentCode: env.DEVICE_ENROLLMENT_SECRET,
  }), env, context);
  assert.equal(ungrantedStore.status, 403);
  assert.equal(((await ungrantedStore.json()) as { code?: string }).code, 'SHARED_BOOTSTRAP_SECRET_DISABLED');

  // Admin مهران issues a single-use grant for مغازه
  const grantResp = await worker.fetch(request('/api/supabase/auth/device/enrollment-grant', 'POST', {
    targetLabel: 'مغازه',
  }, cookie), env, context);
  assert.equal(grantResp.status, 200);
  const grantData = await grantResp.json() as { enrollmentGrantToken?: string };
  assert.ok(grantData.enrollmentGrantToken);

  const secondDeviceLogin = await worker.fetch(request('/api/supabase/auth/device/login', 'POST', {
    workspaceId: 'atlasris_main',
    deviceLabel: 'مغازه',
    deviceInstanceId: 'dev_test_0002',
    deviceSecret: secret2,
    enrollmentCode: grantData.enrollmentGrantToken,
  }), env, context);
  assert.equal(secondDeviceLogin.status, 200);
  const secondDeviceCookie = (secondDeviceLogin.headers.get('set-cookie') || '').split(';')[0];
  const secondPresenceWrite = await worker.fetch(request('/api/supabase/presence', 'POST', {
    activeModule: 'invoices',
  }, secondDeviceCookie), env, context);
  assert.equal(secondPresenceWrite.status, 200);
  const presenceDeviceIds = calls
    .filter((call) => call.url.includes('holoo_apex_device_presence') && call.method === 'POST')
    .map((call) => call.body?.device_id);
  assert.deepEqual(presenceDeviceIds, ['dev_test_0001', 'dev_test_0002']);

  const presenceRead = await worker.fetch(request('/api/supabase/presence', 'GET', undefined, cookie), env, context);
  assert.equal(presenceRead.status, 200);
  const presenceBody = await presenceRead.json() as { ok?: boolean; currentDeviceId?: string; devices?: Array<{ device_id: string; owner_id: string }> };
  assert.equal(presenceBody.ok, true);
  assert.equal(presenceBody.currentDeviceId, 'dev_test_0001');
  assert.equal(presenceBody.devices?.[0]?.device_id, 'dev_test_0001');
  assert.equal(presenceBody.devices?.[0]?.owner_id, 'sbw_atlasris_main');

  const presenceDelete = await worker.fetch(request('/api/supabase/presence', 'DELETE', undefined, cookie), env, context);
  assert.equal(presenceDelete.status, 200);
  const presenceDeleteCall = calls.find((call) => call.url.includes('holoo_apex_device_presence') && call.method === 'DELETE');
  assert.ok(presenceDeleteCall, 'Worker must remove only the current device presence row');

  // 9. Cloud snapshot archive routes
  const snapshotCreate = await worker.fetch(request('/api/supabase/snapshots', 'POST', {}, cookie), env, context);
  assert.equal(snapshotCreate.status, 200);
  const snapshotCreateBody = await snapshotCreate.json() as {
    ok?: boolean; id?: string; recordCount?: number; snapshotSizeBytes?: number; hashVerified?: boolean;
  };
  assert.equal(snapshotCreateBody.ok, true);
  assert.equal(snapshotCreateBody.id, '33333333-3333-4333-8333-333333333333');
  assert.equal(snapshotCreateBody.recordCount, 0);
  assert.equal(snapshotCreateBody.snapshotSizeBytes, 64);
  assert.equal(snapshotCreateBody.hashVerified, true);
  const snapshotRpc = calls.find((call) => call.url.includes('/rpc/holoo_create_workspace_snapshot_from_db'));
  assert.equal(snapshotRpc?.body?.p_workspace_id, 'atlasris_main');
  assert.equal(snapshotRpc?.body?.p_device_id, 'dev_test_0001');
  assert.equal(snapshotRpc?.body?.p_device_label, 'مهران');

  const snapshotList = await worker.fetch(request('/api/supabase/snapshots', 'GET', undefined, cookie), env, context);
  assert.equal(snapshotList.status, 200);
  const snapshotId = '33333333-3333-4333-8333-333333333333';
  const snapshotDownload = await worker.fetch(request(`/api/supabase/snapshots/${snapshotId}`, 'GET', undefined, cookie), env, context);
  assert.equal(snapshotDownload.status, 200);
  const snapshotDownloadBody = await snapshotDownload.json() as { ok?: boolean; integrityVerified?: boolean; snapshotCanonicalJson?: string; metadata?: { workspace_id?: string } };
  assert.equal(snapshotDownloadBody.ok, true);
  assert.equal(snapshotDownloadBody.integrityVerified, true);
  assert.equal(snapshotDownloadBody.metadata?.workspace_id, 'atlasris_main');
  assert.ok(snapshotDownloadBody.snapshotCanonicalJson);
  const verifyRpcCall = calls.find((call) => call.url.includes('/rpc/holoo_get_verified_workspace_snapshot'));
  assert.equal(verifyRpcCall?.body?.p_workspace_id, 'atlasris_main');
  assert.equal(verifyRpcCall?.body?.p_snapshot_id, snapshotId);
  const snapshotDelete = await worker.fetch(request(`/api/supabase/snapshots/${snapshotId}`, 'DELETE', undefined, cookie), env, context);
  assert.equal(snapshotDelete.status, 200);

  // 10. Financial integrity PoC: unbalanced voucher in normalized transaction is rejected (422)
  const unbalancedOp = '44444444-4444-4444-8444-444444444444';
  const unbalancedResp = await worker.fetch(request('/api/supabase/accounting/transactions', 'POST', {
    operationId: unbalancedOp,
    mutations: [{
      collectionName: 'vouchers',
      recordId: 'vch_bad_1',
      action: 'upsert',
      expectedVersion: 0,
      fiscalYear: '1405',
      sequenceNo: 1,
      payload: {
        id: 'vch_bad_1',
        lines: [
          { accountCode: '10101', debit: 1000000, credit: 0 },
          { accountCode: '40101', debit: 0, credit: 900000 },
        ],
      },
    }],
  }, cookie), env, context);
  assert.equal(unbalancedResp.status, 422);
  const unbalancedBody = await unbalancedResp.json() as { code?: string };
  assert.equal(unbalancedBody.code, 'UNBALANCED_VOUCHER_REJECTED');

  // 11. Valid atomic normalized transaction & voucher reservation
  const operationId = '11111111-1111-4111-8111-111111111111';
  const transaction = await worker.fetch(request('/api/supabase/accounting/transactions', 'POST', {
    operationId,
    mutations: [{
      collectionName: 'accounts',
      recordId: 'cash-1',
      action: 'upsert',
      expectedVersion: 0,
      payload: { name: 'Cash' },
    }],
  }, cookie), env, context);
  assert.equal(transaction.status, 200);
  const transactionBody = await transaction.json() as { ok?: boolean; operationId?: string };
  assert.equal(transactionBody.ok, true);
  assert.equal(transactionBody.operationId, operationId);
  const batchCall = calls.find((call) => call.url.includes('/rpc/holoo_apply_accounting_batch'));
  assert.ok(batchCall, 'Worker must call the atomic accounting batch RPC');
  assert.equal(batchCall?.body?.p_workspace_id, 'atlasris_main');
  assert.equal(batchCall?.body?.p_operation_id, operationId);
  assert.match(String(batchCall?.body?.p_request_hash || ''), /^[a-f0-9]{64}$/);

  const reserveId = '22222222-2222-4222-8222-222222222222';
  const reserve = await worker.fetch(request('/api/supabase/accounting/vouchers/reserve-number', 'POST', {
    fiscalYear: '1405',
    fallbackMax: 0,
    operationId: reserveId,
  }, cookie), env, context);
  assert.equal(reserve.status, 200);
  const reserveBody = await reserve.json() as { ok?: boolean; number?: number; operationId?: string };
  assert.equal(reserveBody.ok, true);
  assert.equal(reserveBody.number, 1);
  assert.equal(reserveBody.operationId, reserveId);

  const inventory = await worker.fetch(request('/api/supabase/accounting/migration/inventory', 'GET', undefined, cookie), env, context);
  assert.equal(inventory.status, 200);
  const records = await worker.fetch(request('/api/supabase/accounting/records/accounts', 'GET', undefined, cookie), env, context);
  assert.equal(records.status, 200);
  const changes = await worker.fetch(request('/api/supabase/accounting/changes', 'GET', undefined, cookie), env, context);
  assert.equal(changes.status, 200);

  // 12. Fail-closed enrollment & DB outage protections (missing single-use grant always returns 403 ENROLLMENT_GRANT_REQUIRED)
  const envWithoutEnroll = {
    ...env,
    DEVICE_ENROLLMENT_SECRET: '',
  };
  const missingGrantResp = await worker.fetch(request('/api/supabase/auth/device/login', 'POST', {
    workspaceId: 'atlasris_main',
    deviceLabel: 'احسان',
    deviceInstanceId: 'dev_test_0003',
    deviceSecret: crypto.randomBytes(32).toString('hex'),
  }), envWithoutEnroll, context);
  assert.equal(missingGrantResp.status, 403);
  assert.equal(((await missingGrantResp.json()) as { code?: string }).code, 'ENROLLMENT_GRANT_REQUIRED');

  // Persistent rate-limit outage must fail closed; an isolate-local fallback is bypassable.
  rateLimitFailureMode = 'http';
  try {
    const callsBeforeFailure = calls.length;
    const rateLimitUnavailableResp = await worker.fetch(request('/api/supabase/auth/device/login', 'POST', {
      workspaceId: 'atlasris_main',
      deviceLabel: 'مهران',
      deviceInstanceId: 'dev_test_0001',
      deviceSecret: secret1,
    }), env, context);
    assert.equal(rateLimitUnavailableResp.status, 503);
    assert.equal(((await rateLimitUnavailableResp.json()) as { code?: string }).code, 'AUTH_RATE_LIMIT_STORE_UNAVAILABLE');
    assert.equal(rateLimitUnavailableResp.headers.get('set-cookie'), null, 'Rate-limit outage must not issue an authentication cookie');
    assert.ok(
      calls.slice(callsBeforeFailure).every((call) => call.url.includes('/rpc/holoo_check_and_increment_rate_limit')),
      'Rate-limit outage must stop before trusted-device/session reads or writes'
    );
  } finally {
    rateLimitFailureMode = 'none';
  }

  for (const failureMode of ['network', 'malformed', 'invalid'] as const) {
    rateLimitFailureMode = failureMode;
    try {
      const callsBeforeFailure = calls.length;
      const unavailableResp = await worker.fetch(request('/api/supabase/auth/device/login', 'POST', {
        workspaceId: 'atlasris_main',
        deviceLabel: 'مهران',
        deviceInstanceId: 'dev_test_0001',
        deviceSecret: secret1,
      }), env, context);
      assert.equal(unavailableResp.status, 503, `Rate-limit ${failureMode} failure must fail closed`);
      assert.equal(((await unavailableResp.json()) as { code?: string }).code, 'AUTH_RATE_LIMIT_STORE_UNAVAILABLE');
      assert.equal(unavailableResp.headers.get('set-cookie'), null, `Rate-limit ${failureMode} failure must not issue an authentication cookie`);
      assert.ok(
        calls.slice(callsBeforeFailure).every((call) => call.url.includes('/rpc/holoo_check_and_increment_rate_limit')),
        `Rate-limit ${failureMode} failure must stop before trusted-device/session reads or writes`
      );
    } finally {
      rateLimitFailureMode = 'none';
    }
  }

  forceTrustedDeviceStoreError = true;
  try {
    const dbUnavailableResp = await worker.fetch(request('/api/supabase/auth/device/login', 'POST', {
      workspaceId: 'atlasris_main',
      deviceLabel: 'مهران',
      deviceInstanceId: 'dev_test_0001',
      deviceSecret: secret1,
    }), env, context);
    assert.equal(dbUnavailableResp.status, 503);
    assert.equal(((await dbUnavailableResp.json()) as { code?: string }).code, 'TRUSTED_DEVICE_STORE_UNAVAILABLE');
  } finally {
    forceTrustedDeviceStoreError = false;
  }

  // 13. Strict Integer Rial rejection, costLayers stock reconciliation, and invoice math validation
  const fractionalVoucherResp = await worker.fetch(request('/api/supabase/accounting/transactions', 'POST', {
    operationId: crypto.randomUUID(),
    mutations: [{
      collectionName: 'vouchers',
      recordId: 'vch_frac_1',
      action: 'upsert',
      expectedVersion: 0,
      fiscalYear: '1405',
      sequenceNo: 2,
      payload: {
        id: 'vch_frac_1',
        lines: [
          { accountCode: '10101', debit: 100.5, credit: 0 },
          { accountCode: '40101', debit: 0, credit: 100.5 },
        ],
      },
    }],
  }, cookie), env, context);
  assert.equal(fractionalVoucherResp.status, 422);
  assert.equal(((await fractionalVoucherResp.json()) as { code?: string }).code, 'NON_INTEGER_RIAL_REJECTED');

  const badLayerProductResp = await worker.fetch(request('/api/supabase/accounting/transactions', 'POST', {
    operationId: crypto.randomUUID(),
    mutations: [{
      collectionName: 'products',
      recordId: 'prod_layer_bad',
      action: 'upsert',
      expectedVersion: 0,
      payload: {
        id: 'prod_layer_bad',
        name: 'نخ پنبه',
        buyPrice: 100_000,
        sellPrice: 150_000,
        stock: 10,
        inventoryValueIrr: 1_000_000,
        costLayers: [{ remainingQty: 4, unitCostIrr: 100_000, totalCostIrr: 400_000 }],
      },
    }],
  }, cookie), env, context);
  assert.equal(badLayerProductResp.status, 422);
  assert.equal(((await badLayerProductResp.json()) as { code?: string }).code, 'INVALID_INVENTORY_RECORD');

  const badInvoiceMathResp = await worker.fetch(request('/api/supabase/accounting/transactions', 'POST', {
    operationId: crypto.randomUUID(),
    mutations: [{
      collectionName: 'invoices',
      recordId: 'inv_math_bad',
      action: 'upsert',
      expectedVersion: 0,
      payload: {
        id: 'inv_math_bad',
        invoiceType: 'sale',
        items: [{ productId: 'p1', quantity: 2, unitPrice: 500_000, vatAmount: 0 }],
        subtotal: 1_000_000,
        discount: 0,
        vatAmount: 0,
        grandTotal: 1_500_000,
      },
    }],
  }, cookie), env, context);
  assert.equal(badInvoiceMathResp.status, 422);
  assert.equal(((await badInvoiceMathResp.json()) as { code?: string }).code, 'INVALID_INVOICE_RECORD');

  // 14. Logout revokes session in holoo_apex_device_sessions so token stops working immediately
  const logoutResp = await worker.fetch(request('/api/supabase/auth/logout', 'POST', {}, cookie), env, context);
  assert.equal(logoutResp.status, 200);
  const afterLogoutChanges = await worker.fetch(request('/api/supabase/accounting/changes', 'GET', undefined, cookie), env, context);
  assert.equal(afterLogoutChanges.status, 401, 'Revoked session token MUST be rejected after logout');

  // Scheduled maintenance removes only rate-limit buckets older than the maximum supported window.
  const scheduledCallStart = calls.length;
  const scheduledPromises: Promise<unknown>[] = [];
  worker.scheduled(
    { cron: '0 */6 * * *' } as never,
    env as never,
    { waitUntil: (promise: Promise<unknown>) => scheduledPromises.push(promise) } as never,
  );
  await Promise.all(scheduledPromises);
  const cleanupCall = calls.slice(scheduledCallStart).find((call) =>
    call.method === 'DELETE' && call.url.includes('/rest/v1/holoo_apex_auth_rate_limits?'),
  );
  assert.ok(cleanupCall, 'Scheduled maintenance must prune expired shared auth rate-limit buckets');
  const cleanupUrl = new URL(cleanupCall.url);
  const cleanupCutoff = cleanupUrl.searchParams.get('updated_at') || '';
  assert.match(cleanupCutoff, /^lt\./);
  assert.ok(Date.parse(cleanupCutoff.slice(3)) <= Date.now() - 47 * 60 * 60 * 1000);



  // 15. Legacy workspace password onboarding remains compatible with existing scrypt records and sbw1 sessions.
  const legacySetupCsrf = await worker.fetch(
    request('/api/supabase/auth/setup', 'POST', { workspaceId: 'legacy_test', passcode: 'legacy-passcode-123' }, undefined, true),
    env,
    context,
  );
  assert.equal(legacySetupCsrf.status, 403, 'Legacy workspace setup must retain CSRF protection');

  const legacySetup = await worker.fetch(
    request('/api/supabase/auth/setup', 'POST', { workspaceId: 'legacy_test', passcode: 'legacy-passcode-123' }),
    env,
    context,
  );
  assert.equal(legacySetup.status, 200, 'Legacy workspace setup must be available on Worker');
  const legacySetupBody = await legacySetup.json() as { ok?: boolean; workspaceId?: string; token?: string; expiresAt?: string };
  assert.equal(legacySetupBody.ok, true);
  assert.equal(legacySetupBody.workspaceId, 'legacy_test');
  assert.match(String(legacySetupBody.token || ''), /^sbw1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  const legacyAuthRecord = workspaceAuthRecords.get('__sb_auth__legacy_test');
  assert.ok(legacyAuthRecord, 'Setup must create the auth record under the reserved owner key');
  const legacyAuthPayload = legacyAuthRecord?.snapshot_json as { saltHex?: string; hashHex?: string; kind?: string };
  assert.equal(legacyAuthPayload.kind, 'supabase_workspace_auth_v1');
  assert.match(String(legacyAuthPayload.saltHex || ''), /^[a-f0-9]{32}$/);
  assert.match(String(legacyAuthPayload.hashHex || ''), /^[a-f0-9]{64}$/);
  assert.notEqual(legacyAuthPayload.hashHex, 'legacy-passcode-123', 'Passcodes must never be stored in plaintext');
  const legacySetupCookie = (legacySetup.headers.get('set-cookie') || '').split(';')[0];
  assert.match(legacySetupCookie, /^holoo_sb_session=sbw1\./);

  const legacyDuplicateSetup = await worker.fetch(
    request('/api/supabase/auth/setup', 'POST', { workspaceId: 'legacy_test', passcode: 'another-passcode-123' }),
    env,
    context,
  );
  assert.equal(legacyDuplicateSetup.status, 409, 'Setup must never overwrite an already claimed workspace');

  const legacyBadPassword = await worker.fetch(
    request('/api/supabase/auth/login', 'POST', { workspaceId: 'legacy_test', passcode: 'incorrect-passcode' }),
    env,
    context,
  );
  assert.equal(legacyBadPassword.status, 401, 'Legacy login must reject an incorrect passcode');

  const legacyLogin = await worker.fetch(
    request('/api/supabase/auth/login', 'POST', { workspaceId: 'legacy_test', passcode: 'legacy-passcode-123' }),
    env,
    context,
  );
  assert.equal(legacyLogin.status, 200, 'Legacy login must verify existing scrypt hashes');
  const legacyLoginBody = await legacyLogin.json() as { ok?: boolean; token?: string; workspaceId?: string };
  assert.equal(legacyLoginBody.ok, true);
  assert.equal(legacyLoginBody.workspaceId, 'legacy_test');
  assert.match(String(legacyLoginBody.token || ''), /^sbw1\./);
  const legacyLoginCookie = (legacyLogin.headers.get('set-cookie') || '').split(';')[0];
  const legacyMe = await worker.fetch(
    request('/api/supabase/auth/me', 'GET', undefined, legacyLoginCookie),
    env,
    context,
  );
  assert.equal(legacyMe.status, 200);
  const legacyMeBody = await legacyMe.json() as { authenticated?: boolean; authSource?: string; workspaceId?: string };
  assert.equal(legacyMeBody.authenticated, true);
  assert.equal(legacyMeBody.authSource, 'supabase_workspace');
  assert.equal(legacyMeBody.workspaceId, 'legacy_test');

  // Legacy workspace sessions must remain usable by the old snapshot, pull, and backup APIs.
  const legacyPull = await worker.fetch(
    request('/api/supabase/pull', 'GET', undefined, legacyLoginCookie),
    env,
    context,
  );
  assert.equal(legacyPull.status, 200, 'Legacy workspace session must authenticate snapshot pull');
  assert.equal(((await legacyPull.json()) as { found?: boolean }).found, false,
    'An empty legacy workspace must return a clean not-found snapshot result');

  const legacyBackups = await worker.fetch(
    request('/api/supabase/backups', 'GET', undefined, legacyLoginCookie),
    env,
    context,
  );
  assert.equal(legacyBackups.status, 200, 'Legacy workspace session must authenticate cloud backup listing');
  assert.deepEqual(((await legacyBackups.json()) as { backups?: unknown[] }).backups, []);

  const legacySyncWithoutCsrf = await worker.fetch(
    request('/api/supabase/sync', 'POST', { snapshotJson: '{}' }, legacyLoginCookie, true),
    env,
    context,
  );
  assert.equal(legacySyncWithoutCsrf.status, 403, 'Legacy snapshot sync must retain CSRF protection');

  const legacySyncEmpty = await worker.fetch(
    request('/api/supabase/sync', 'POST', {}, legacyLoginCookie),
    env,
    context,
  );
  assert.equal(legacySyncEmpty.status, 400, 'Legacy snapshot sync must recognize the authenticated session before payload validation');

  const legacySnapshot = { vouchers: [], invoices: [], products: [], workspaceLabel: 'legacy-test' };
  const legacySync = await worker.fetch(
    request('/api/supabase/sync', 'POST', {
      operationId: 'legacy-sync-0001',
      deviceId: 'legacy-test-device',
      deviceLabel: 'Legacy Test Device',
      conflictPolicy: 'last_write_wins',
      clientRevision: 0,
      clientUpdatedAt: new Date().toISOString(),
      companyName: 'Legacy Test Workspace',
      fiscalYear: '1405',
      voucherCount: 0,
      invoiceCount: 0,
      productCount: 0,
      snapshotJson: JSON.stringify(legacySnapshot),
    }, legacyLoginCookie),
    env,
    context,
  );
  assert.equal(legacySync.status, 200, 'Legacy workspace session must complete a first snapshot sync');
  const legacySyncBody = await legacySync.json() as { status?: string; serverRevision?: number };
  assert.equal(legacySyncBody.status, 'synced');
  assert.equal(legacySyncBody.serverRevision, 1);

  const legacyPullAfterSync = await worker.fetch(
    request('/api/supabase/pull', 'GET', undefined, legacyLoginCookie),
    env,
    context,
  );
  assert.equal(legacyPullAfterSync.status, 200);
  const legacyPulledBody = await legacyPullAfterSync.json() as { found?: boolean; snapshotJson?: string; revision?: number };
  assert.equal(legacyPulledBody.found, true);
  assert.equal(legacyPulledBody.revision, 1);
  const legacyPulledSnapshot = JSON.parse(String(legacyPulledBody.snapshotJson)) as Record<string, unknown>;
  assert.deepEqual({
    vouchers: legacyPulledSnapshot.vouchers,
    invoices: legacyPulledSnapshot.invoices,
    products: legacyPulledSnapshot.products,
    workspaceLabel: legacyPulledSnapshot.workspaceLabel,
  }, legacySnapshot);
  assert.equal((legacyPulledSnapshot._syncMeta as { lastOperationId?: string })?.lastOperationId, 'legacy-sync-0001');

  const legacyBackupsAfterSync = await worker.fetch(
    request('/api/supabase/backups', 'GET', undefined, legacyLoginCookie),
    env,
    context,
  );
  assert.equal(legacyBackupsAfterSync.status, 200);
  const legacyBackupsBody = await legacyBackupsAfterSync.json() as { backups?: Array<{ id?: string }> };
  assert.equal(legacyBackupsBody.backups?.length, 1);
  assert.match(String(legacyBackupsBody.backups?.[0]?.id), /^sbw_legacy_test__bak__/);

  // A repeated operation ID must be idempotent and must not create another backup.
  const legacySyncReplay = await worker.fetch(
    request('/api/supabase/sync', 'POST', {
      operationId: 'legacy-sync-0001',
      deviceId: 'legacy-test-device',
      deviceLabel: 'Legacy Test Device',
      conflictPolicy: 'last_write_wins',
      clientRevision: 0,
      clientUpdatedAt: new Date().toISOString(),
      companyName: 'Legacy Test Workspace',
      fiscalYear: '1405',
      voucherCount: 0,
      invoiceCount: 0,
      productCount: 0,
      snapshotJson: JSON.stringify(legacySnapshot),
    }, legacyLoginCookie),
    env,
    context,
  );
  assert.equal(legacySyncReplay.status, 200);
  const legacySyncReplayBody = await legacySyncReplay.json() as { status?: string; idempotentReplay?: boolean; serverRevision?: number };
  assert.equal(legacySyncReplayBody.status, 'idempotent_replay');
  assert.equal(legacySyncReplayBody.idempotentReplay, true);
  assert.equal(legacySyncReplayBody.serverRevision, 1);

  // Restore is a read of the selected workspace-owned backup; foreign backup IDs are rejected.
  const legacyBackupId = String(legacyBackupsBody.backups?.[0]?.id || '');
  const legacyBackupRestore = await worker.fetch(
    request('/api/supabase/pull?backupId=' + encodeURIComponent(legacyBackupId), 'GET', undefined, legacyLoginCookie),
    env,
    context,
  );
  assert.equal(legacyBackupRestore.status, 200);
  const legacyBackupRestoreBody = await legacyBackupRestore.json() as { found?: boolean; backupId?: string; revision?: number; snapshotJson?: string };
  assert.equal(legacyBackupRestoreBody.found, true);
  assert.equal(legacyBackupRestoreBody.backupId, legacyBackupId);
  assert.equal(legacyBackupRestoreBody.revision, 1);
  const restoredLegacySnapshot = JSON.parse(String(legacyBackupRestoreBody.snapshotJson)) as Record<string, unknown>;
  assert.deepEqual({
    vouchers: restoredLegacySnapshot.vouchers,
    invoices: restoredLegacySnapshot.invoices,
    products: restoredLegacySnapshot.products,
    workspaceLabel: restoredLegacySnapshot.workspaceLabel,
  }, legacySnapshot);
  assert.equal((restoredLegacySnapshot._syncMeta as { lastOperationId?: string })?.lastOperationId, 'legacy-sync-0001');

  const legacyForeignBackupRestore = await worker.fetch(
    request('/api/supabase/pull?backupId=sbw_other_workspace__bak__1700000000000_1', 'GET', undefined, legacyLoginCookie),
    env,
    context,
  );
  assert.equal(legacyForeignBackupRestore.status, 403, 'A workspace must not restore another workspace backup');

  // Backup deletion must reject CSRF-less requests and foreign workspace IDs before any DELETE reaches Supabase.
  const deleteCallsBeforeGuards = calls.filter((call) => call.method === 'DELETE' && call.url.includes('holoo_apex_workspaces')).length;
  const legacyDeleteWithoutCsrf = await worker.fetch(
    request('/api/supabase/backups/' + encodeURIComponent(legacyBackupId), 'DELETE', undefined, legacyLoginCookie, true),
    env,
    context,
  );
  assert.equal(legacyDeleteWithoutCsrf.status, 403, 'Backup deletion must retain CSRF protection');
  const legacyForeignBackupDelete = await worker.fetch(
    request('/api/supabase/backups/' + encodeURIComponent('sbw_other_workspace__bak__1700000000000_1'), 'DELETE', undefined, legacyLoginCookie),
    env,
    context,
  );
  assert.equal(legacyForeignBackupDelete.status, 403, 'A workspace must not delete another workspace backup');
  const malformedBackupDelete = await worker.fetch(
    request('/api/supabase/backups/%E0%A4%A', 'DELETE', {}, legacyLoginCookie),
    env,
    context,
  );
  assert.equal(malformedBackupDelete.status, 400, 'Malformed percent-encoding in backup IDs must be rejected cleanly');
  assert.equal(((await malformedBackupDelete.json()) as { code?: string }).code, 'BACKUP_ID_INVALID');
  assert.equal(
    calls.filter((call) => call.method === 'DELETE' && call.url.includes('holoo_apex_workspaces')).length,
    deleteCallsBeforeGuards,
    'CSRF and foreign-owner deletion rejections must occur before any Supabase DELETE',
  );

  // Existing Express installations may use an explicit SUPABASE_SESSION_SECRET.
  const explicitSessionSecret = 'legacy-explicit-session-secret-0123456789';
  const explicitPayload = Buffer.from(JSON.stringify({
    wid: 'legacy_test',
    exp: Date.now() + 60_000,
    v: 1,
  })).toString('base64url');
  const explicitSignature = crypto.createHmac('sha256', explicitSessionSecret).update(explicitPayload).digest('base64url');
  const explicitLegacyCookie = 'holoo_sb_session=sbw1.' + explicitPayload + '.' + explicitSignature;
  const explicitLegacyMe = await worker.fetch(
    request('/api/supabase/auth/me', 'GET', undefined, explicitLegacyCookie),
    { ...env, SUPABASE_SESSION_SECRET: explicitSessionSecret },
    context,
  );
  assert.equal(explicitLegacyMe.status, 200);
  assert.equal(((await explicitLegacyMe.json()) as { authenticated?: boolean }).authenticated, true,
    'Worker must verify legacy sbw1 sessions signed with an explicitly configured server secret');

  rateLimitFailureMode = 'network';
  try {
    const legacyRateLimitFailure = await worker.fetch(
      request('/api/supabase/auth/login', 'POST', { workspaceId: 'legacy_test', passcode: 'legacy-passcode-123' }),
      env,
      context,
    );
    assert.equal(legacyRateLimitFailure.status, 503, 'Legacy login must fail closed if persistent rate limiting is unavailable');
    assert.equal(((await legacyRateLimitFailure.json()) as { code?: string }).code, 'AUTH_RATE_LIMIT_STORE_UNAVAILABLE');
  } finally {
    rateLimitFailureMode = 'none';
  }

  console.log('PASS  Cloudflare Worker signed device auth, security PoC blocks, and normalized accounting API integration');
} finally {
  globalThis.fetch = originalFetch;
}
