import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/billion-validation.js';

const makeEnv = (overrides = {}) => ({
  BILLION_VALIDATION_TOKEN: 'synthetic-validation-token-0123456789abcdef',
  SUPABASE_VALIDATION_FUNCTION_URL: 'https://pnzxxdaxvjfacztussxl.supabase.co/functions/v1/billion-validation',
  ...overrides,
});

const post = (body, token = 'synthetic-validation-token-0123456789abcdef') =>
  new Request('https://validation.example/validate', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-validation-token': token },
    body: JSON.stringify(body),
  });

test('validation Worker exposes a non-database health check', async () => {
  const response = await worker.fetch(new Request('https://validation.example/health'), makeEnv());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'ok', service: 'billion-validation-worker' });
});

test('validation Worker rejects requests without the dedicated token', async () => {
  const response = await worker.fetch(post({ action: 'run_suite' }, 'wrong-token'), makeEnv());
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, 'VALIDATION_AUTH_REQUIRED');
});

test('validation Worker refuses unknown actions without calling the upstream function', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return Response.json({ status: 'passed' }); };
  try {
    const response = await worker.fetch(post({ action: 'execute_sql', sql: 'select 1' }), makeEnv());
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, 'VALIDATION_ACTION_INVALID');
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('validation Worker forwards only the fixed synthetic suite action', async () => {
  const originalFetch = globalThis.fetch;
  let forwarded;
  globalThis.fetch = async (url, init) => {
    forwarded = { url: String(url), init };
    return Response.json({ status: 'passed', checks: ['workspace', 'idempotency', 'restore-isolation'], remaining_rows: 0 });
  };
  try {
    const response = await worker.fetch(post({ action: 'run_suite', extra: 'must-not-forward' }), makeEnv());
    assert.equal(response.status, 200);
    assert.equal((await response.json()).status, 'passed');
    assert.equal(forwarded.url, makeEnv().SUPABASE_VALIDATION_FUNCTION_URL);
    assert.equal(forwarded.init.method, 'POST');
    assert.equal(forwarded.init.headers['x-validation-token'], makeEnv().BILLION_VALIDATION_TOKEN);
    assert.deepEqual(JSON.parse(forwarded.init.body), { action: 'run_suite' });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('validation Worker can benchmark the production scrypt parameters without user data', async () => {
  const response = await worker.fetch(post({ action: 'scrypt_probe' }), makeEnv());
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.status, 'passed');
  assert.equal(body.digest_bytes, 32);
  assert.ok(body.derivation_ms >= 0);
});
