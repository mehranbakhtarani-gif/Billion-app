import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import worker from '../worker/billion-validation.js';

const makeEnv = (overrides = {}) => ({
  BILLION_VALIDATION_TOKEN: 'a'.repeat(64),
  SUPABASE_VALIDATION_FUNCTION_URL: 'https://pnzxxdaxvjfacztussxl.supabase.co/functions/v1/billion-validation',
  ...overrides,
});

const post = (body: unknown) =>
  new Request('https://validation.example/validate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body) ?? 'null',
  });

test('Supabase validation function uses strict one-time token auth without JWT gateway verification', () => {
  const config = readFileSync(resolve(process.cwd(), 'supabase/config.toml'), 'utf8');
  const edgeFunction = readFileSync(
    resolve(process.cwd(), 'supabase/functions/billion-validation/index.ts'),
    'utf8',
  );
  assert.match(config, /\\[functions\\.billion-validation\\][\\s\\S]*verify_jwt = false/);
  assert.ok(edgeFunction.includes('token.length !== 64'));
  assert.ok(edgeFunction.includes('!/^[0-9a-f]{64}$/.test(token)'));
});

test('validation Worker exposes a non-database health check', async () => {
  const response = await worker.fetch(new Request('https://validation.example/health'), makeEnv());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'ok', service: 'billion-validation-worker' });
});

test('validation Worker refuses to run when its one-time secret is not configured', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return Response.json({ status: 'passed' }); };
  try {
    const response = await worker.fetch(post({ action: 'run_suite' }), makeEnv({ BILLION_VALIDATION_TOKEN: '' }));
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, 'VALIDATION_BACKEND_NOT_CONFIGURED');
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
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

test('validation Worker forwards only the fixed synthetic suite action and runs scrypt locally', async () => {
  const originalFetch = globalThis.fetch;
  let forwarded: { url: string; init: RequestInit } | undefined;
  globalThis.fetch = async (url, init) => {
    assert.ok(init);
    forwarded = { url: String(url), init };
    return Response.json({
      status: 'passed',
      checks: ['workspace', 'idempotency', 'restore-isolation'],
      remaining_rows: 0,
    });
  };
  try {
    const response = await worker.fetch(post({ action: 'run_suite', extra: 'must-not-forward' }), makeEnv());
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, 'passed');
    assert.equal(body.remaining_rows, 0);
    assert.equal(body.scrypt.digest_bytes, 32);
    assert.equal(body.scrypt.reference_match, true);
    assert.equal(body.scrypt.iterations, 1);
    assert.ok(body.scrypt.derivation_ms >= 0);
    assert.ok(forwarded);
    assert.equal(forwarded.url, makeEnv().SUPABASE_VALIDATION_FUNCTION_URL);
    assert.equal(forwarded.init.method, 'POST');
    const headers = forwarded.init.headers as Record<string, string>;
    assert.equal(headers['x-validation-token'], makeEnv().BILLION_VALIDATION_TOKEN);
    assert.equal(typeof forwarded.init.body, 'string');
    assert.deepEqual(JSON.parse(forwarded.init.body as string), { action: 'run_suite' });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('validation Worker allows a single-purpose GET trigger for the one-time suite', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (_url, init) => {
    calls += 1;
    assert.ok(init);
    assert.equal(init.method, 'POST');
    assert.equal(typeof init.body, 'string');
    assert.deepEqual(JSON.parse(init.body as string), { action: 'run_suite' });
    return Response.json({ status: 'passed', checks: ['one-time-token'], remaining_rows: 0 });
  };
  try {
    const response = await worker.fetch(new Request('https://validation.example/validate'), makeEnv());
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, 'passed');
    assert.equal(body.scrypt.digest_bytes, 32);
    assert.equal(body.scrypt.reference_match, true);
    assert.equal(body.scrypt.iterations, 1);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('validation Worker does not disclose upstream errors', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ status: 'failed', error: 'sensitive database detail' }, { status: 500 });
  try {
    const response = await worker.fetch(post({ action: 'run_suite' }), makeEnv());
    assert.equal(response.status, 502);
    const body = await response.json();
    assert.equal(body.code, 'SYNTHETIC_VALIDATION_FAILED');
    assert.equal(JSON.stringify(body).includes('sensitive database detail'), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('validation Worker normalizes a trailing slash before checking its route', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return Response.json({ status: 'passed' }); };
  try {
    const response = await worker.fetch(
      new Request('https://validation.example/validate/'),
      makeEnv({ BILLION_VALIDATION_TOKEN: '' }),
    );
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, 'VALIDATION_BACKEND_NOT_CONFIGURED');
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
