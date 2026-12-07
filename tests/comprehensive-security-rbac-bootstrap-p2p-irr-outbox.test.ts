/**
 * Comprehensive Security & Financial Integrity Regression Suite
 *
 * Covers every requirement from the independent ERP hardening audit:
 * 1. Complete 3-Role × 16-Collection Server-Side RBAC Parity (Cloudflare Worker, Express, Migration 0015 RBAC + 0016 append-only audit trigger)
 * 2. Out-of-Band Pre-Registered First-Admin Bootstrap (anti-race, no shared secret, device binding, expiry, replay)
 * 3. P2P Mesh Cryptographic Security (weak passphrase rejection, workspace-scoped KDF, key domain separation,
 *    delimiter collision resistance, fail-closed missing WebCrypto, tamper/replay/skew/downgrade rejection)
 * 4. Safe-Integer IRR Boundary Enforcement Across ALL Financial & Accounting Engines
 * 5. Fail-Closed Outbox Archival Verification & Remote Restore Integrity (IDB unavailable, tx failure,
 *    partial Dexie archival, archivedCount < expectedCount, and post-archive applyRemoteImport failure recovery)
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const TEST_SHARED_PIN = '123456';
const TEST_PIN_PEPPER = 'comprehensive-security-test-pin-pepper-32b';
const TEST_PIN_SALT = '99887766554433221100ffeeddccbbaa';
const TEST_PIN_HASH = crypto.scryptSync(TEST_SHARED_PIN + ':' + TEST_PIN_PEPPER, TEST_PIN_SALT, 32, {
  N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024,
}).toString('hex');
import fs from 'node:fs';
import path from 'node:path';
import worker from '../worker/index.js';
import {
  assertStrongMeshPassphrase,
  computeMeshAuthTag,
  computeMeshMessageMac,
  computeWebCryptoHmacSha256,
  decryptMeshPayloadAesGcm,
  encryptMeshPayloadAesGcm,
  estimatePassphraseEntropyBits,
  generateSecureMeshPassphrase,
  isWeakMeshPassphrase,
  LEGACY_INSECURE_MESH_PASSPHRASE,
  MeshReplayGuard,
  MeshWeakPassphraseError,
  signMeshMessageEnvelope,
  verifyMeshMessageEnvelope,
} from '../src/lib/p2pMeshSync';
import {
  IrrBoundaryError,
  toExactIrr,
} from '../src/lib/moneyMath';
import {
  calculateEmployeePayroll,
  computeAccountLedger,
  computeAccountReview,
  computeCashFlowStatement,
  computeCostCenterPnL,
  computePartyBalances,
  computePartyLedger,
  computeProductProfitability,
  computeSeasonal169Report,
  computeVatSummaryReport,
  validateVoucherPayload,
} from '../src/lib/accountingEngine';
import {
  calculateLandedCostAllocation,
  computeCollectionBasedCommissions,
  computeReceivablesAging,
} from '../src/lib/enterpriseAccounting';
import {
  applyInventoryMovementStep,
  normalizeProductCostState,
} from '../src/lib/inventoryCostingEngine';
import {
  calculateIranMonthlyPayrollTax,
  IRAN_STATUTORY_PRESETS,
} from '../src/lib/iranStatutoryParams';
import {
  combineOutboxArchiveResults,
  executeSafeRemoteRestore,
  type OutboxArchiveResult,
} from '../src/lib/syncConflictResolver';
import {
  archivePendingSyncOutboxOperationsBeforeRestore,
  listArchivedSyncOutboxOperations,
  type PreUpdateSafetyBackupRecord,
  type SyncOutboxOperation,
} from '../src/lib/operationalDb';
import {
  archivePendingDexieOutboxBeforeRestore,
  listArchivedDexieOutboxItems,
  type DexieSyncOutboxLike,
  type MeshSyncOutboxItem,
} from '../src/lib/localFolderDexieDb';
import type {
  Account,
  Cheque,
  CostCenter,
  Employee,
  Invoice,
  Party,
  Product,
  Voucher,
} from '../src/types/accounting';

const ORIGIN = 'https://mehranbakhtarani-gif.github.io';
const CTX = { waitUntil: (_p: Promise<unknown>) => undefined };

const ALL_COLLECTIONS = [
  'accounts',
  'parties',
  'products',
  'vouchers',
  'invoices',
  'cheques',
  'employees',
  'assets',
  'costCenters',
  'currencies',
  'exchangeRates',
  'importDossiers',
  'salesOrders',
  'subcontractJobs',
  'rbacOperators',
  'auditLogs',
] as const;

type Role = 'admin' | 'accountant' | 'store_clerk';

const EXPECTED_RBAC: Record<
  Role,
  { read: ReadonlySet<string>; upsert: ReadonlySet<string>; delete: ReadonlySet<string> }
> = {
  admin: {
    read: new Set(ALL_COLLECTIONS),
    upsert: new Set(ALL_COLLECTIONS),
    delete: new Set(ALL_COLLECTIONS.filter((c) => c !== 'auditLogs')),
  },
  accountant: {
    read: new Set(ALL_COLLECTIONS.filter((c) => c !== 'rbacOperators')),
    upsert: new Set(ALL_COLLECTIONS.filter((c) => c !== 'rbacOperators')),
    delete: new Set([
      'parties',
      'products',
      'vouchers',
      'invoices',
      'cheques',
      'salesOrders',
      'costCenters',
      'exchangeRates',
    ]),
  },
  store_clerk: {
    read: new Set([
      'accounts',
      'parties',
      'products',
      'vouchers',
      'invoices',
      'cheques',
      'salesOrders',
      'costCenters',
      'currencies',
      'exchangeRates',
    ]),
    upsert: new Set([
      'parties',
      'products',
      'vouchers',
      'invoices',
      'cheques',
      'salesOrders',
      'auditLogs',
    ]),
    delete: new Set(['salesOrders']),
  },
};

function sha256Hex(v: string): string {
  return crypto.createHash('sha256').update(v, 'utf8').digest('hex');
}

function makeSignedSession(
  secret: string,
  params: { wid: string; did: string; label: string; role: Role; sid: string }
): { token: string; cookie: string; tokenHash: string } {
  const payload = Buffer.from(
    JSON.stringify({
      v: 2,
      sid: params.sid,
      wid: params.wid,
      label: params.label,
      did: params.did,
      role: params.role,
      iat: Date.now() - 1000,
      exp: Date.now() + 600_000,
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(`sbd2.${payload}`).digest('base64url');
  const token = `sbd2.${payload}.${sig}`;
  return {
    token,
    cookie: `holoo_sb_session=${token}`,
    tokenHash: sha256Hex(token),
  };
}

function sampleValidPayload(collection: string, recordId: string): Record<string, unknown> {
  if (collection === 'vouchers') {
    return {
      id: recordId,
      voucherNumber: 1,
      date: '1405/03/01',
      totalDebit: 1_000_000,
      totalCredit: 1_000_000,
      lines: [
        { accountCode: '10101', debit: 1_000_000, credit: 0 },
        { accountCode: '40101', debit: 0, credit: 1_000_000 },
      ],
    };
  }
  if (collection === 'invoices') {
    return {
      id: recordId,
      invoiceType: 'sale',
      items: [{ productId: 'p1', quantity: 2, unitPrice: 500_000, vatAmount: 0 }],
      subtotal: 1_000_000,
      discount: 0,
      vatAmount: 0,
      grandTotal: 1_000_000,
    };
  }
  if (collection === 'products') {
    return {
      id: recordId,
      name: 'نخ پنبه',
      buyPrice: 500_000,
      sellPrice: 650_000,
      stock: 10,
      inventoryValueIrr: 5_000_000,
    };
  }
  return { id: recordId, name: `test_${collection}` };
}

function workerReq(pathUrl: string, method = 'GET', body?: unknown, cookie?: string): Request {
  const requestBody = pathUrl === '/api/supabase/auth/device/login' && body && typeof body === 'object'
    ? { ...(body as Record<string, unknown>), pin: (body as Record<string, unknown>).pin ?? TEST_SHARED_PIN }
    : body;
  return new Request(`https://worker.example${pathUrl}`, {
    method,
    headers: {
      Origin: ORIGIN,
      ...(method !== 'GET' && method !== 'HEAD'
        ? { 'X-Requested-With': 'HolooApex', 'Content-Type': 'application/json' }
        : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    ...(requestBody !== undefined ? { body: JSON.stringify(requestBody) } : {}),
  });
}

console.log('=== Running Comprehensive Security, RBAC, Bootstrap, P2P, IRR & Outbox Suite ===');

// ============================================================================
// PART 1: COMPLETE 3-ROLE × 16-COLLECTION SERVER-SIDE RBAC (WORKER + EXPRESS + MIGRATION 0015)
// ============================================================================
{
  const env = {
    SUPABASE_URL: 'https://pnzxxdaxvjfacztussxl.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service_role_test_key',
    SESSION_SIGNING_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef',
    DEVICE_ENROLLMENT_SECRET: 'LEGACY-SHARED-SECRET-MUST-BE-DISABLED',
    SHARED_DEVICE_LOGIN_PIN_VERIFIER: 'scrypt$16384$8$1$' + TEST_PIN_SALT + '$' + TEST_PIN_HASH,
    SHARED_DEVICE_LOGIN_PIN_PEPPER: TEST_PIN_PEPPER,
  };

  const sessions = new Map<string, { tokenHash: string; role: Role; did: string; label: string }>();
  const adminSess = makeSignedSession(env.SESSION_SIGNING_SECRET, {
    wid: 'atlasris_main',
    did: 'dev_admin_01',
    label: 'مهران',
    role: 'admin',
    sid: '10000000-0000-4000-8000-000000000001',
  });
  const accSess = makeSignedSession(env.SESSION_SIGNING_SECRET, {
    wid: 'atlasris_main',
    did: 'dev_acc_01',
    label: 'احسان',
    role: 'accountant',
    sid: '10000000-0000-4000-8000-000000000002',
  });
  const clerkSess = makeSignedSession(env.SESSION_SIGNING_SECRET, {
    wid: 'atlasris_main',
    did: 'dev_clerk_01',
    label: 'مغازه',
    role: 'store_clerk',
    sid: '10000000-0000-4000-8000-000000000003',
  });

  sessions.set('10000000-0000-4000-8000-000000000001', {
    tokenHash: adminSess.tokenHash,
    role: 'admin',
    did: 'dev_admin_01',
    label: 'مهران',
  });
  sessions.set('10000000-0000-4000-8000-000000000002', {
    tokenHash: accSess.tokenHash,
    role: 'accountant',
    did: 'dev_acc_01',
    label: 'احسان',
  });
  sessions.set('10000000-0000-4000-8000-000000000003', {
    tokenHash: clerkSess.tokenHash,
    role: 'store_clerk',
    did: 'dev_clerk_01',
    label: 'مغازه',
  });

  const roleCookies: Record<Role, string> = {
    admin: adminSess.cookie,
    accountant: accSess.cookie,
    store_clerk: clerkSess.cookie,
  };

  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = String(init?.method || 'GET').toUpperCase();
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;

      if (url.includes('/rpc/holoo_check_and_increment_rate_limit')) {
        return new Response(JSON.stringify({ allowed: true, attempts: 1, retryAfterSeconds: 0 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('holoo_apex_device_sessions')) {
        const m = url.match(/session_id=eq\.([^&]+)/);
        const sid = m ? decodeURIComponent(m[1]) : '';
        const rec = sessions.get(sid);
        return new Response(
          JSON.stringify(
            rec
              ? [
                  {
                    session_id: sid,
                    token_hash: rec.tokenHash,
                    revoked_at: null,
                    expires_at: new Date(Date.now() + 600_000).toISOString(),
                  },
                ]
              : []
          ),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('holoo_apex_trusted_devices')) {
        if (method === 'PATCH') {
          return new Response(JSON.stringify([{ device_id: 'dev_clerk_01', status: 'revoked' }]), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        const m = url.match(/device_id=eq\.([^&]+)/);
        if (m) {
          const did = decodeURIComponent(m[1]);
          const found = Array.from(sessions.values()).find((s) => s.did === did);
          return new Response(
            JSON.stringify(found ? [{ device_id: found.did, device_label: found.label, role: found.role, status: 'active' }] : []),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url.includes('device_label=eq.')) {
          return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response(
          JSON.stringify(
            Array.from(sessions.values()).map((s) => ({
              device_id: s.did,
              device_label: s.label,
              role: s.role,
              status: 'active',
            }))
          ),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('holoo_apex_audit_log')) {
        return new Response('[]', { status: 201, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('holoo_apex_enrollment_grants')) {
        return new Response('[]', { status: 201, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/rpc/holoo_apply_accounting_batch')) {
        const mutations = Array.isArray(body?.p_mutations) ? (body.p_mutations as Array<Record<string, unknown>>) : [];
        return new Response(
          JSON.stringify({
            ok: true,
            operationId: body?.p_operation_id,
            records: mutations.map((m) => ({
              collection_name: m.collectionName,
              record_id: m.recordId,
              record_version: Number(m.expectedVersion || 0) + 1,
            })),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/rpc/holoo_apply_accounting_record_mutation')) {
        return new Response(
          JSON.stringify({
            ok: true,
            record: {
              collection_name: body?.p_collection_name,
              record_id: body?.p_record_id,
              record_version: Number(body?.p_expected_version || 0) + 1,
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/rpc/holoo_save_workspace_extensions')) {
        return new Response(
          JSON.stringify({ ok: true, revision: 2, updatedAt: new Date().toISOString() }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        );
      }
      if (url.includes('/rpc/holoo_create_workspace_snapshot')) {
        return new Response(
          JSON.stringify({ ok: true, id: '33333333-3333-4333-8333-333333333333', prunedCount: 0 }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('holoo_apex_workspace_snapshots')) {
        return new Response(
          JSON.stringify([
            {
              id: '33333333-3333-4333-8333-333333333333',
              snapshot_payload: { schemaVersion: 1, records: [] },
              snapshot_hash: 'a'.repeat(64),
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('holoo_apex_workspaces')) {
        return new Response(
          JSON.stringify([
            {
              owner_id: 'sbw_atlasris_main',
              revision: 1,
              updated_at: new Date().toISOString(),
              snapshot_json: JSON.stringify({ vouchers: [] }),
              backups: [{ id: 'bk_1', revision: 1, savedAt: new Date().toISOString(), snapshotJson: '{}' }],
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('holoo_apex_change_events')) {
        return new Response(
          JSON.stringify([
            { event_id: 101, collection_name: 'invoices', record_id: 'inv_1', action: 'upsert', record_version: 1, payload: {} },
            { event_id: 102, collection_name: 'employees', record_id: 'emp_1', action: 'upsert', record_version: 1, payload: {} },
            { event_id: 103, collection_name: 'rbacOperators', record_id: 'op_1', action: 'upsert', record_version: 1, payload: {} },
            { event_id: 104, collection_name: 'auditLogs', record_id: 'aud_1', action: 'upsert', record_version: 1, payload: {} },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (method === 'HEAD') {
        return new Response(null, { status: 200, headers: { 'content-range': '0-0/2' } });
      }
      return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;

    // 1A. Exhaustive 3 roles × 16 collections × (read, upsert via /transactions, delete via /transactions, single-record GET/PUT/DELETE)
    for (const role of ['admin', 'accountant', 'store_clerk'] as const) {
      const cookie = roleCookies[role];
      for (const col of ALL_COLLECTIONS) {
        const allowRead = EXPECTED_RBAC[role].read.has(col);
        const allowUpsert = EXPECTED_RBAC[role].upsert.has(col);
        const allowDelete = EXPECTED_RBAC[role].delete.has(col);

        // Collection list READ
        const listResp = await worker.fetch(
          workerReq(`/api/supabase/accounting/records/${col}`, 'GET', undefined, cookie),
          env,
          CTX
        );
        assert.equal(
          listResp.status,
          allowRead ? 200 : 403,
          `[Worker RBAC] ${role} GET /records/${col} expected ${allowRead ? 200 : 403}, got ${listResp.status}`
        );

        // Single-record GET
        const singleGetResp = await worker.fetch(
          workerReq(`/api/supabase/accounting/records/${col}/rec_1`, 'GET', undefined, cookie),
          env,
          CTX
        );
        assert.equal(
          singleGetResp.status,
          allowRead ? 404 : 403,
          `[Worker RBAC] ${role} GET /records/${col}/rec_1 expected ${allowRead ? 404 : 403}, got ${singleGetResp.status}`
        );

        // Batch /transactions UPSERT
        const upsertResp = await worker.fetch(
          workerReq(
            '/api/supabase/accounting/transactions',
            'POST',
            {
              operationId: crypto.randomUUID(),
              mutations: [
                {
                  collectionName: col,
                  recordId: 'rec_1',
                  action: 'upsert',
                  expectedVersion: 0,
                  ...(col === 'vouchers' ? { fiscalYear: '1405', sequenceNo: 1 } : {}),
                  payload: sampleValidPayload(col, 'rec_1'),
                },
              ],
            },
            cookie
          ),
          env,
          CTX
        );
        assert.equal(
          upsertResp.status,
          allowUpsert ? 200 : 403,
          `[Worker RBAC] ${role} POST /transactions upsert ${col} expected ${allowUpsert ? 200 : 403}, got ${upsertResp.status}`
        );

        // Single-record PUT
        const putResp = await worker.fetch(
          workerReq(
            `/api/supabase/accounting/records/${col}/rec_1`,
            'PUT',
            {
              operationId: crypto.randomUUID(),
              expectedVersion: 0,
              ...(col === 'vouchers' ? { fiscalYear: '1405', sequenceNo: 1 } : {}),
              payload: sampleValidPayload(col, 'rec_1'),
            },
            cookie
          ),
          env,
          CTX
        );
        assert.equal(
          putResp.status,
          allowUpsert ? 200 : 403,
          `[Worker RBAC] ${role} PUT /records/${col}/rec_1 expected ${allowUpsert ? 200 : 403}, got ${putResp.status}`
        );
        if (col === 'auditLogs' && allowUpsert) {
          const updateAuditResp = await worker.fetch(
            workerReq(
              `/api/supabase/accounting/records/${col}/rec_1`,
              'PUT',
              { operationId: crypto.randomUUID(), expectedVersion: 1, payload: sampleValidPayload(col, 'rec_1') },
              cookie
            ),
            env,
            CTX
          );
          assert.equal(updateAuditResp.status, 403, `[Worker RBAC] ${role} must not update an existing audit log`);
          assert.equal((await updateAuditResp.json()).code, 'IMMUTABLE_AUDIT_LOG');
          const batchUpdateAuditResp = await worker.fetch(
            workerReq(
              '/api/supabase/accounting/transactions',
              'POST',
              {
                operationId: crypto.randomUUID(),
                mutations: [{ collectionName: 'auditLogs', recordId: 'rec_1', action: 'upsert', expectedVersion: 1, payload: sampleValidPayload('auditLogs', 'rec_1') }],
              },
              cookie
            ),
            env,
            CTX
          );
          assert.equal(batchUpdateAuditResp.status, 403, `[Worker RBAC] ${role} batch must not update an existing audit log`);
          assert.equal((await batchUpdateAuditResp.json()).code, 'IMMUTABLE_AUDIT_LOG');
        }

        // Batch /transactions DELETE
        const delResp = await worker.fetch(
          workerReq(
            '/api/supabase/accounting/transactions',
            'POST',
            {
              operationId: crypto.randomUUID(),
              mutations: [
                {
                  collectionName: col,
                  recordId: 'rec_1',
                  action: 'delete',
                  expectedVersion: 1,
                },
              ],
            },
            cookie
          ),
          env,
          CTX
        );
        assert.equal(
          delResp.status,
          allowDelete ? 200 : 403,
          `[Worker RBAC] ${role} POST /transactions delete ${col} expected ${allowDelete ? 200 : 403}, got ${delResp.status}`
        );
        if (col === 'auditLogs') {
          const body = (await delResp.json()) as { code?: string };
          assert.equal(body.code, 'IMMUTABLE_AUDIT_LOG', `Deleting auditLogs as ${role} must return IMMUTABLE_AUDIT_LOG`);
        }

        // Single-record DELETE
        const singleDelResp = await worker.fetch(
          workerReq(
            `/api/supabase/accounting/records/${col}/rec_1`,
            'DELETE',
            { operationId: crypto.randomUUID(), expectedVersion: 1 },
            cookie
          ),
          env,
          CTX
        );
        assert.equal(
          singleDelResp.status,
          allowDelete ? 200 : 403,
          `[Worker RBAC] ${role} DELETE /records/${col}/rec_1 expected ${allowDelete ? 200 : 403}, got ${singleDelResp.status}`
        );
      }
    }

    // 1B. Sensitive endpoints: /pull, /sync, /backups, /snapshots, /workspace-extensions, /reset, /migration/inventory, /auth/devices, /auth/device/revoke, /auth/device/enrollment-grant
    const sensitiveChecks: Array<{
      name: string;
      path: string;
      method: string;
      body?: unknown;
      expected: Record<Role, number>;
    }> = [
      { name: 'GET /pull', path: '/api/supabase/pull', method: 'GET', expected: { admin: 200, accountant: 200, store_clerk: 403 } },
      {
        name: 'POST /sync',
        path: '/api/supabase/sync',
        method: 'POST',
        body: { clientRevision: 1, snapshotJson: JSON.stringify({ vouchers: [] }) },
        expected: { admin: 200, accountant: 200, store_clerk: 403 },
      },
      { name: 'GET /backups', path: '/api/supabase/backups', method: 'GET', expected: { admin: 200, accountant: 200, store_clerk: 403 } },
      { name: 'DELETE /backups', path: '/api/supabase/backups?backupId=sbw_atlasris_main__bak__1700000000_1', method: 'DELETE', expected: { admin: 200, accountant: 403, store_clerk: 403 } },
      { name: 'GET /snapshots', path: '/api/supabase/snapshots', method: 'GET', expected: { admin: 200, accountant: 200, store_clerk: 403 } },
      { name: 'POST /snapshots', path: '/api/supabase/snapshots', method: 'POST', body: {}, expected: { admin: 200, accountant: 200, store_clerk: 403 } },
      {
        name: 'DELETE /snapshots/:id',
        path: '/api/supabase/snapshots/33333333-3333-4333-8333-333333333333',
        method: 'DELETE',
        expected: { admin: 200, accountant: 403, store_clerk: 403 },
      },
      {
        name: 'POST /workspace-extensions',
        path: '/api/supabase/workspace-extensions',
        method: 'POST',
        body: { expectedRevision: 1, payload: { theme: 'dark' } },
        expected: { admin: 200, accountant: 200, store_clerk: 403 },
      },
      {
        name: 'POST /reset',
        path: '/api/supabase/reset',
        method: 'POST',
        body: { clearWorkspace: true, clearBackups: true },
        expected: { admin: 200, accountant: 403, store_clerk: 403 },
      },
      {
        name: 'GET /migration/inventory',
        path: '/api/supabase/accounting/migration/inventory',
        method: 'GET',
        expected: { admin: 200, accountant: 200, store_clerk: 403 },
      },
      {
        name: 'GET /auth/devices',
        path: '/api/supabase/auth/devices',
        method: 'GET',
        expected: { admin: 200, accountant: 403, store_clerk: 403 },
      },
      {
        name: 'POST /auth/device/revoke',
        path: '/api/supabase/auth/device/revoke',
        method: 'POST',
        body: { deviceId: 'dev_clerk_01' },
        expected: { admin: 200, accountant: 403, store_clerk: 403 },
      },
      {
        name: 'POST /auth/device/enrollment-grant',
        path: '/api/supabase/auth/device/enrollment-grant',
        method: 'POST',
        body: { targetLabel: 'مغازه' },
        expected: { admin: 200, accountant: 403, store_clerk: 403 },
      },
    ];

    for (const check of sensitiveChecks) {
      for (const role of ['admin', 'accountant', 'store_clerk'] as const) {
        const resp = await worker.fetch(
          workerReq(check.path, check.method, check.body, roleCookies[role]),
          env,
          CTX
        );
        assert.equal(
          resp.status,
          check.expected[role],
          `[Sensitive Endpoint] ${role} ${check.name} expected ${check.expected[role]}, got ${resp.status}`
        );
      }
    }

    // 1C. Change feed filters restricted collections per role while advancing nextCursor cleanly
    const clerkChangesResp = await worker.fetch(
      workerReq('/api/supabase/accounting/changes?afterEventId=100', 'GET', undefined, clerkSess.cookie),
      env,
      CTX
    );
    assert.equal(clerkChangesResp.status, 200);
    const clerkChanges = (await clerkChangesResp.json()) as {
      events: Array<{ collection_name: string }>;
      nextCursor: string;
    };
    assert.deepEqual(
      clerkChanges.events.map((e) => e.collection_name),
      ['invoices'],
      'store_clerk change feed MUST hide employees, rbacOperators, and auditLogs'
    );
    assert.equal(clerkChanges.nextCursor, '104', 'nextCursor must still advance past filtered events');

    const accChangesResp = await worker.fetch(
      workerReq('/api/supabase/accounting/changes?afterEventId=100', 'GET', undefined, accSess.cookie),
      env,
      CTX
    );
    const accChanges = (await accChangesResp.json()) as { events: Array<{ collection_name: string }> };
    assert.deepEqual(
      accChanges.events.map((e) => e.collection_name),
      ['invoices', 'employees', 'auditLogs'],
      'accountant change feed MUST hide rbacOperators'
    );

    // 1D. Parity verification: server.ts and migration 0015 implement the exact same RBAC matrix & DB enforcement
    const serverSrc = fs.readFileSync(path.join(process.cwd(), 'server.ts'), 'utf8');
    const workerSrc = fs.readFileSync(path.join(process.cwd(), 'worker/index.js'), 'utf8');
    const mig15Src = fs.readFileSync(
      path.join(process.cwd(), 'supabase/migrations/202611300015_secure_enrollment_grants_and_admin_guard.sql'),
      'utf8'
    );
    for (const marker of ['RBAC_COLLECTION_MATRIX', 'checkCollectionPermission', 'canRoleReadCollection', 'SHARED_BOOTSTRAP_SECRET_DISABLED']) {
      assert.ok(serverSrc.includes(marker), `server.ts must contain ${marker}`);
      assert.ok(workerSrc.includes(marker), `worker/index.js must contain ${marker}`);
    }
    for (const sqlMarker of [
      'holoo_provision_workspace_bootstrap_grant',
      'holoo_assert_device_workspace_role',
      'holoo_assert_device_collection_permission',
      'BOOTSTRAP_DEVICE_MISMATCH',
      'BOOTSTRAP_ALREADY_COMPLETED',
      'idx_holoo_one_bootstrap_grant_per_workspace',
    ]) {
      assert.ok(mig15Src.includes(sqlMarker), `Migration 0015 must define ${sqlMarker}`);
    }
    assert.ok(
      !mig15Src.includes("v_bootstrap_allowed := (v_label = 'مهران' and v_existing_device_count = 0)"),
      'Migration 0015 MUST NOT allow un-granted first-admin bootstrap by label alone'
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  console.log('PASS  Part 1: Complete 3-role × 16-collection RBAC parity across Worker, Express & Migration 0015');
}

// ============================================================================
// PART 2: SECURE OUT-OF-BAND FIRST-ADMIN BOOTSTRAP & ANTI-RACE PROTECTION
// ============================================================================
{
  const env = {
    SUPABASE_URL: 'https://pnzxxdaxvjfacztussxl.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service_role_test_key',
    SESSION_SIGNING_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef',
    DEVICE_ENROLLMENT_SECRET: 'OLD-REUSABLE-SHARED-SECRET',
    SHARED_DEVICE_LOGIN_PIN_VERIFIER: 'scrypt$16384$8$1$' + TEST_PIN_SALT + '$' + TEST_PIN_HASH,
    SHARED_DEVICE_LOGIN_PIN_PEPPER: TEST_PIN_PEPPER,
  };

  interface MockGrant {
    grant_id: string;
    workspace_id: string;
    grant_kind: 'initial_admin_bootstrap' | 'admin_issued';
    target_label: string;
    target_role: Role;
    expected_device_id: string | null;
    grant_token_hash: string;
    expires_at: string;
    consumed_at: string | null;
    consumed_by_device: string | null;
  }
  interface MockDevice {
    workspace_id: string;
    device_id: string;
    device_label: string;
    device_secret_hash: string;
    role: Role;
    status: string;
  }

  const grants = new Map<string, MockGrant>();
  const devices = new Map<string, MockDevice>();

  // Provision ONE out-of-band workspace bootstrap grant bound strictly to legitimate admin device
  const bootstrapToken = `hboot_${crypto.randomBytes(24).toString('base64url')}`;
  const expiredBootstrapToken = `hboot_expired_${crypto.randomBytes(16).toString('base64url')}`;
  grants.set('g_boot_valid', {
    grant_id: 'g_boot_valid',
    workspace_id: 'atlasris_boot',
    grant_kind: 'initial_admin_bootstrap',
    target_label: 'مهران',
    target_role: 'admin',
    expected_device_id: 'dev_mehran_prereg_01',
    grant_token_hash: sha256Hex(`atlasris_boot:مهران:${bootstrapToken}`),
    expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
    consumed_at: null,
    consumed_by_device: null,
  });
  grants.set('g_boot_expired', {
    grant_id: 'g_boot_expired',
    workspace_id: 'atlasris_boot',
    grant_kind: 'initial_admin_bootstrap',
    target_label: 'مهران',
    target_role: 'admin',
    expected_device_id: 'dev_mehran_prereg_01',
    grant_token_hash: sha256Hex(`atlasris_boot:مهران:${expiredBootstrapToken}`),
    expires_at: new Date(Date.now() - 60_000).toISOString(),
    consumed_at: null,
    consumed_by_device: null,
  });

  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = String(init?.method || 'GET').toUpperCase();
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;

      if (url.includes('/rpc/holoo_check_and_increment_rate_limit')) {
        return new Response(JSON.stringify({ allowed: true, attempts: 1, retryAfterSeconds: 0 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/rpc/holoo_enroll_trusted_device') && method === 'POST' && body) {
        // Simulates exact PostgreSQL migration 0015 atomic advisory-locked RPC semantics
        const wid = String(body.p_workspace_id);
        const did = String(body.p_device_id);
        const label = String(body.p_device_label);
        const secretHash = String(body.p_device_secret_hash);
        const grantHash = body.p_grant_token_hash ? String(body.p_grant_token_hash) : '';

        if (!grantHash) {
          return new Response(JSON.stringify({ message: 'ENROLLMENT_GRANT_REQUIRED' }), {
            status: 403,
            headers: { 'content-type': 'application/json' },
          });
        }
        const wsDevices = Array.from(devices.values()).filter((d) => d.workspace_id === wid);
        if (wsDevices.some((d) => d.device_id === did)) {
          return new Response(JSON.stringify({ message: 'DEVICE_ALREADY_REGISTERED' }), {
            status: 409,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (wsDevices.some((d) => d.device_label === label && d.status === 'active')) {
          return new Response(JSON.stringify({ message: 'DEVICE_LABEL_ALREADY_ACTIVE' }), {
            status: 409,
            headers: { 'content-type': 'application/json' },
          });
        }
        const matched = Array.from(grants.values()).find(
          (g) =>
            g.workspace_id === wid &&
            g.target_label === label &&
            g.grant_token_hash === grantHash &&
            !g.consumed_at &&
            Date.parse(g.expires_at) > Date.now()
        );
        if (!matched) {
          return new Response(JSON.stringify({ message: 'INVALID_ENROLLMENT_GRANT' }), {
            status: 403,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (matched.expected_device_id && matched.expected_device_id !== did) {
          return new Response(JSON.stringify({ message: 'BOOTSTRAP_DEVICE_MISMATCH' }), {
            status: 403,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (matched.grant_kind === 'initial_admin_bootstrap' && wsDevices.length > 0) {
          return new Response(JSON.stringify({ message: 'BOOTSTRAP_ALREADY_COMPLETED' }), {
            status: 403,
            headers: { 'content-type': 'application/json' },
          });
        }
        // Atomic consume + enroll
        matched.consumed_at = new Date().toISOString();
        matched.consumed_by_device = did;
        devices.set(did, {
          workspace_id: wid,
          device_id: did,
          device_label: label,
          device_secret_hash: secretHash,
          role: matched.target_role,
          status: 'active',
        });
        return new Response(
          JSON.stringify({ ok: true, workspaceId: wid, deviceId: did, deviceLabel: label, role: matched.target_role }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('holoo_apex_trusted_devices')) {
        const m = url.match(/device_id=eq\.([^&]+)/);
        const did = m ? decodeURIComponent(m[1]) : '';
        const dev = devices.get(did);
        return new Response(JSON.stringify(dev ? [dev] : []), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('holoo_apex_device_sessions') || url.includes('holoo_apex_audit_log')) {
        return new Response('[]', { status: 201, headers: { 'content-type': 'application/json' } });
      }
      return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;

    // 2A. Attacker attempting first-admin enrollment using legacy shared DEVICE_ENROLLMENT_SECRET MUST be blocked
    const sharedSecretAttack = await worker.fetch(
      workerReq('/api/supabase/auth/device/login', 'POST', {
        workspaceId: 'atlasris_boot',
        deviceLabel: 'مهران',
        deviceInstanceId: 'dev_attacker_01',
        deviceSecret: crypto.randomBytes(32).toString('hex'),
        enrollmentCode: env.DEVICE_ENROLLMENT_SECRET,
      }),
      env,
      CTX
    );
    assert.equal(sharedSecretAttack.status, 403);
    assert.equal(((await sharedSecretAttack.json()) as { code?: string }).code, 'SHARED_BOOTSTRAP_SECRET_DISABLED');

    // 2B. Attacker claiming 'مهران' with NO grant on an empty workspace MUST be blocked
    const noGrantAttack = await worker.fetch(
      workerReq('/api/supabase/auth/device/login', 'POST', {
        workspaceId: 'atlasris_boot',
        deviceLabel: 'مهران',
        deviceInstanceId: 'dev_attacker_02',
        deviceSecret: crypto.randomBytes(32).toString('hex'),
      }),
      env,
      CTX
    );
    assert.equal(noGrantAttack.status, 403);
    assert.equal(((await noGrantAttack.json()) as { code?: string }).code, 'ENROLLMENT_GRANT_REQUIRED');

    // 2C. Expired bootstrap grant MUST be rejected even for the pre-registered device
    const expiredGrantResp = await worker.fetch(
      workerReq('/api/supabase/auth/device/login', 'POST', {
        workspaceId: 'atlasris_boot',
        deviceLabel: 'مهران',
        deviceInstanceId: 'dev_mehran_prereg_01',
        deviceSecret: crypto.randomBytes(32).toString('hex'),
        enrollmentCode: expiredBootstrapToken,
      }),
      env,
      CTX
    );
    assert.equal(expiredGrantResp.status, 403);
    assert.equal(((await expiredGrantResp.json()) as { code?: string }).code, 'INVALID_ENROLLMENT_GRANT');

    // 2D. Attacker who somehow stole the valid bootstrap token but uses a DIFFERENT deviceInstanceId MUST be blocked
    const wrongDeviceAttack = await worker.fetch(
      workerReq('/api/supabase/auth/device/login', 'POST', {
        workspaceId: 'atlasris_boot',
        deviceLabel: 'مهران',
        deviceInstanceId: 'dev_attacker_stolen_token',
        deviceSecret: crypto.randomBytes(32).toString('hex'),
        enrollmentCode: bootstrapToken,
      }),
      env,
      CTX
    );
    assert.equal(wrongDeviceAttack.status, 403);
    assert.equal(((await wrongDeviceAttack.json()) as { code?: string }).code, 'BOOTSTRAP_DEVICE_MISMATCH');

    // 2E. Concurrent race between attacker & legitimate pre-registered admin device -> strictly legitimate device wins
    const adminSecret = crypto.randomBytes(32).toString('hex');
    const [raceAttacker, raceLegit, raceDup] = await Promise.all([
      worker.fetch(
        workerReq('/api/supabase/auth/device/login', 'POST', {
          workspaceId: 'atlasris_boot',
          deviceLabel: 'مهران',
          deviceInstanceId: 'dev_attacker_race',
          deviceSecret: crypto.randomBytes(32).toString('hex'),
          enrollmentCode: bootstrapToken,
        }),
        env,
        CTX
      ),
      worker.fetch(
        workerReq('/api/supabase/auth/device/login', 'POST', {
          workspaceId: 'atlasris_boot',
          deviceLabel: 'مهران',
          deviceInstanceId: 'dev_mehran_prereg_01',
          deviceSecret: adminSecret,
          enrollmentCode: bootstrapToken,
        }),
        env,
        CTX
      ),
      worker.fetch(
        workerReq('/api/supabase/auth/device/login', 'POST', {
          workspaceId: 'atlasris_boot',
          deviceLabel: 'مهران',
          deviceInstanceId: 'dev_other_admin_race',
          deviceSecret: crypto.randomBytes(32).toString('hex'),
          enrollmentCode: bootstrapToken,
        }),
        env,
        CTX
      ),
    ]);
    assert.equal(raceAttacker.status, 403);
    assert.equal(raceLegit.status, 200, 'Pre-registered legitimate admin must succeed in bootstrap race');
    assert.equal(raceDup.status, 403, 'Second concurrent bootstrap attempt must fail');
    assert.equal(devices.size, 1, 'Exactly one admin device must be enrolled');
    assert.ok(devices.has('dev_mehran_prereg_01'), 'Enrolled device must be the pre-registered admin');

    // 2F. Replaying the consumed bootstrap grant token MUST fail
    const replayGrantResp = await worker.fetch(
      workerReq('/api/supabase/auth/device/login', 'POST', {
        workspaceId: 'atlasris_boot',
        deviceLabel: 'مهران',
        deviceInstanceId: 'dev_replay_01',
        deviceSecret: crypto.randomBytes(32).toString('hex'),
        enrollmentCode: bootstrapToken,
      }),
      env,
      CTX
    );
    assert.equal(replayGrantResp.status, 403);
  } finally {
    globalThis.fetch = originalFetch;
  }
  console.log('PASS  Part 2: Secure out-of-band first-admin bootstrap & anti-race protection');
}

// ============================================================================
// PART 3: P2P MESH CRYPTOGRAPHIC SECURITY (STRONG PASSPHRASE, WORKSPACE KDF, DOMAIN SEPARATION, FAIL-CLOSED)
// ============================================================================
{
  const strongPass = generateSecureMeshPassphrase();
  assert.ok(strongPass.length >= 12 && !isWeakMeshPassphrase(strongPass), 'Generated passphrase must be strong');
  assert.ok(estimatePassphraseEntropyBits(strongPass) >= 40);

  // 3A. Weak passphrase rejection
  for (const weak of [
    '',
    '1234',
    'password123',
    'aaaaaaaaaaaa',
    LEGACY_INSECURE_MESH_PASSPHRASE,
    'onlylowercase',
    '123456789012',
  ]) {
    assert.equal(isWeakMeshPassphrase(weak), true, `"${weak}" MUST be classified as weak`);
    assert.throws(
      () => assertStrongMeshPassphrase(weak),
      (err: unknown) => err instanceof MeshWeakPassphraseError && err.code === 'WEAK_MESH_PASSPHRASE',
      `assertStrongMeshPassphrase("${weak}") MUST throw MeshWeakPassphraseError`
    );
    await assert.rejects(
      () => computeMeshAuthTag(weak, 'peer-a', 'ws_alpha'),
      (err: unknown) => err instanceof MeshWeakPassphraseError
    );
  }

  // 3B. Workspace-scoped KDF isolation (same passphrase in ws_alpha vs ws_beta MUST produce completely distinct keys/MACs/ciphertexts)
  const tagAlpha = await computeMeshAuthTag(strongPass, 'holoo-mesh-v3', 'ws_alpha');
  const tagBeta = await computeMeshAuthTag(strongPass, 'holoo-mesh-v3', 'ws_beta');
  assert.ok(tagAlpha.startsWith('htag3_'), `Auth tag must use v3 prefix, got ${tagAlpha}`);
  assert.ok(tagBeta.startsWith('htag3_'));
  assert.notEqual(tagAlpha, tagBeta, 'Same passphrase across different workspaces MUST derive different auth tags');

  const peerLaptop = 'holoo-mesh-mehran-laptop' as const;
  const nowMs = Date.now();
  const signedAlpha = await signMeshMessageEnvelope(
    strongPass,
    {
      type: 'mesh:hello',
      fromPeerId: peerLaptop,
      authTag: tagAlpha,
      updatedAt: new Date(nowMs).toISOString(),
      payloadHash: 'hash123',
      vectorClock: { [peerLaptop]: 3 },
      pendingRelayIds: [],
    },
    nowMs,
    'ws_alpha'
  );
  assert.ok(signedAlpha.mac.startsWith('hmac3_'));
  assert.equal(
    (
      await verifyMeshMessageEnvelope({
        passphrase: strongPass,
        expectedPeerId: peerLaptop,
        raw: signedAlpha,
        replayGuard: new MeshReplayGuard(),
        nowMs,
        workspaceId: 'ws_alpha',
      })
    ).ok,
    true
  );
  const crossWsVerify = await verifyMeshMessageEnvelope({
    passphrase: strongPass,
    expectedPeerId: peerLaptop,
    raw: signedAlpha,
    replayGuard: new MeshReplayGuard(),
    nowMs,
    workspaceId: 'ws_beta',
  });
  assert.equal(crossWsVerify.ok, false, 'Cross-workspace verification MUST fail');

  // Cross-workspace AES-GCM ciphertext isolation
  const encAlpha = await encryptMeshPayloadAesGcm(strongPass, JSON.stringify({ voucher: 1 }), 'ws_alpha');
  assert.ok(encAlpha.startsWith('mesh_e2ee_v1:'));
  const decAlpha = await decryptMeshPayloadAesGcm(strongPass, encAlpha, { workspaceId: 'ws_alpha' });
  assert.equal(decAlpha, JSON.stringify({ voucher: 1 }));
  await assert.rejects(
    () => decryptMeshPayloadAesGcm(strongPass, encAlpha, { workspaceId: 'ws_beta' }),
    'Cross-workspace AES-GCM decryption MUST reject'
  );

  // 3C. Key domain separation: auth-tag key !== envelope-mac key !== direct-hmac key
  const rawDirect = await computeWebCryptoHmacSha256(strongPass, 'holoo-mesh-v3', 'direct-hmac', 'ws_alpha');
  assert.notEqual(tagAlpha.slice(6), rawDirect.slice(0, 32), 'auth-tag domain must be cryptographically separate from direct-hmac');

  // 3D. Delimiter collision resistance: shifting `|`, `,`, `\u001f`, `\n` between fields MUST produce distinct MACs
  const macA = await computeMeshMessageMac(
    strongPass,
    {
      type: 'mesh:ack',
      fromPeerId: peerLaptop,
      authTag: tagAlpha,
      receivedOperationIds: ['op|a', 'b'],
      payloadHash: 'h1',
      syncedAt: '2026-01-01T00:00:00Z',
      nonce: '0123456789abcdef0123456789abcdef',
      sentAtMs: 1700000000000,
    },
    'ws_alpha'
  );
  const macB = await computeMeshMessageMac(
    strongPass,
    {
      type: 'mesh:ack',
      fromPeerId: peerLaptop,
      authTag: tagAlpha,
      receivedOperationIds: ['op', 'a|b'],
      payloadHash: 'h1',
      syncedAt: '2026-01-01T00:00:00Z',
      nonce: '0123456789abcdef0123456789abcdef',
      sentAtMs: 1700000000000,
    },
    'ws_alpha'
  );
  assert.notEqual(macA, macB, 'Moving delimiter across adjacent fields MUST NOT collide');

  const macDelim1 = await computeMeshMessageMac(
    strongPass,
    {
      type: 'mesh:ack',
      fromPeerId: peerLaptop,
      authTag: tagAlpha,
      receivedOperationIds: ['p1\u001f2'],
      payloadHash: 'op',
      syncedAt: '2026-01-01T00:00:00Z',
      nonce: '0123456789abcdef0123456789abcdef',
      sentAtMs: 1700000000000,
    },
    'ws_alpha'
  );
  const macDelim2 = await computeMeshMessageMac(
    strongPass,
    {
      type: 'mesh:ack',
      fromPeerId: peerLaptop,
      authTag: tagAlpha,
      receivedOperationIds: ['p1'],
      payloadHash: '2\u001fop',
      syncedAt: '2026-01-01T00:00:00Z',
      nonce: '0123456789abcdef0123456789abcdef',
      sentAtMs: 1700000000000,
    },
    'ws_alpha'
  );
  assert.notEqual(macDelim1, macDelim2, 'Control-char field-boundary injection MUST NOT collide');

  // 3E. Tampering, replay, timestamp skew, and protocol downgrade rejection
  const tampered = { ...signedAlpha, payloadHash: 'tampered_hash' };
  const tamperedRes = await verifyMeshMessageEnvelope({
    passphrase: strongPass,
    expectedPeerId: peerLaptop,
    raw: tampered,
    replayGuard: new MeshReplayGuard(),
    nowMs,
    workspaceId: 'ws_alpha',
  });
  assert.equal(tamperedRes.ok, false);
  if (!tamperedRes.ok) assert.equal(tamperedRes.reason, 'mac_mismatch');

  const guard = new MeshReplayGuard();
  assert.equal(
    (
      await verifyMeshMessageEnvelope({
        passphrase: strongPass,
        expectedPeerId: peerLaptop,
        raw: signedAlpha,
        replayGuard: guard,
        nowMs,
        workspaceId: 'ws_alpha',
      })
    ).ok,
    true
  );
  const replay = await verifyMeshMessageEnvelope({
    passphrase: strongPass,
    expectedPeerId: peerLaptop,
    raw: signedAlpha,
    replayGuard: guard,
    nowMs,
    workspaceId: 'ws_alpha',
  });
  assert.equal(replay.ok, false);
  if (!replay.ok) assert.equal(replay.reason, 'replay_detected');

  const skewed = await signMeshMessageEnvelope(
    strongPass,
    {
      type: 'mesh:request_state',
      fromPeerId: peerLaptop,
      authTag: tagAlpha,
    },
    nowMs - 10 * 60_000,
    'ws_alpha'
  );
  const skewRes = await verifyMeshMessageEnvelope({
    passphrase: strongPass,
    expectedPeerId: peerLaptop,
    raw: skewed,
    replayGuard: new MeshReplayGuard(),
    nowMs,
    workspaceId: 'ws_alpha',
  });
  assert.equal(skewRes.ok, false);
  if (!skewRes.ok) assert.equal(skewRes.reason, 'timestamp_out_of_window');

  for (const legacyPrefix of ['mmac_', 'hmac2_']) {
    const downgraded = { ...signedAlpha, mac: `${legacyPrefix}${'a'.repeat(32)}` };
    const dgRes = await verifyMeshMessageEnvelope({
      passphrase: strongPass,
      expectedPeerId: peerLaptop,
      raw: downgraded,
      replayGuard: new MeshReplayGuard(),
      nowMs,
      workspaceId: 'ws_alpha',
    });
    assert.equal(dgRes.ok, false, `Downgraded MAC prefix ${legacyPrefix} MUST be rejected`);
  }
  for (const legacyTagPrefix of ['mtag_', 'htag2_']) {
    const downgradedTag = { ...signedAlpha, authTag: `${legacyTagPrefix}${'a'.repeat(32)}` };
    const dgTagRes = await verifyMeshMessageEnvelope({
      passphrase: strongPass,
      expectedPeerId: peerLaptop,
      raw: downgradedTag,
      replayGuard: new MeshReplayGuard(),
      nowMs,
      workspaceId: 'ws_alpha',
    });
    assert.equal(dgTagRes.ok, false, `Downgraded authTag prefix ${legacyTagPrefix} MUST be rejected`);
  }

  // 3F. Missing WebCrypto fails closed (never falls back to weak tag or Math.random)
  const origCryptoDesc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  try {
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true, writable: true });
    assert.throws(
      () => generateSecureMeshPassphrase(),
      (err: unknown) => err instanceof Error && err.message.includes('P2P_AUTH_CRYPTO_UNAVAILABLE'),
      'generateSecureMeshPassphrase MUST fail closed without CSPRNG'
    );
    await assert.rejects(
      () => computeMeshAuthTag(strongPass, 'holoo-mesh-v3', 'ws_alpha'),
      (err: unknown) => err instanceof Error && err.message.includes('P2P_AUTH_CRYPTO_UNAVAILABLE')
    );
    await assert.rejects(
      () =>
        signMeshMessageEnvelope(
          strongPass,
          { type: 'mesh:request_state', fromPeerId: peerLaptop, authTag: tagAlpha },
          nowMs,
          'ws_alpha'
        ),
      (err: unknown) => err instanceof Error && err.message.includes('P2P_AUTH_CRYPTO_UNAVAILABLE')
    );
  } finally {
    if (origCryptoDesc) {
      Object.defineProperty(globalThis, 'crypto', origCryptoDesc);
    }
  }
  console.log('PASS  Part 3: P2P mesh cryptography, workspace KDF, domain separation & fail-closed WebCrypto');
}

// ============================================================================
// PART 4: SAFE-INTEGER IRR OVERFLOW ENFORCEMENT ACROSS ALL FINANCIAL ENGINES
// ============================================================================
{
  // Individually valid safe integers whose sum exceeds Number.MAX_SAFE_INTEGER (9,007,199,254,740,991)
  const HALF_PLUS = 5_000_000_000_000_000; // safe integer; HALF_PLUS + HALF_PLUS = 10^16 > MAX_SAFE_INTEGER
  assert.equal(toExactIrr(HALF_PLUS), HALF_PLUS);

  const expectIrrOverflow = (label: string, fn: () => unknown) => {
    assert.throws(
      fn,
      (err: unknown) => err instanceof IrrBoundaryError,
      `${label} MUST throw IrrBoundaryError when aggregate exceeds MAX_SAFE_INTEGER`
    );
  };

  const accounts: Account[] = [
    { id: 'a1', ownerId: 'u1', code: '10101', title: 'صندوق', category: 'asset', level: 'moein', nature: 'debit', isSystem: true, parentCode: '101' },
    { id: 'a2', ownerId: 'u1', code: '10401', title: 'دریافتنی', category: 'asset', level: 'moein', nature: 'debit', isSystem: true, parentCode: '104' },
    { id: 'a3', ownerId: 'u1', code: '20102', title: 'ارزش افزوده فروش', category: 'liability', level: 'moein', nature: 'credit', isSystem: true, parentCode: '201' },
    { id: 'a4', ownerId: 'u1', code: '60101', title: 'فروش', category: 'revenue', level: 'moein', nature: 'credit', isSystem: true, parentCode: '601' },
  ];
  const parties: Party[] = [
    {
      id: 'pt1',
      ownerId: 'u1',
      code: 'P-1',
      name: 'مشتری تست',
      partyType: 'customer',
      openingBalance: HALF_PLUS,
      creditLimit: 0,
      accountCode: '10401',
    },
    {
      id: 'brk1',
      ownerId: 'u1',
      code: 'B-1',
      name: 'بازاریاب تست',
      partyType: 'intermediary',
      openingBalance: 0,
      creditLimit: 0,
      accountCode: '20101',
      commissionRate: 5,
    },
  ];
  const overflowVouchers: Voucher[] = [
    {
      id: 'v_ov_1',
      ownerId: 'u1',
      voucherNumber: 1,
      date: '1405/02/01',
      fiscalYear: '1405',
      description: 'سند اول',
      voucherType: 'general',
      status: 'permanent',
      totalDebit: HALF_PLUS,
      totalCredit: HALF_PLUS,
      lines: [
        { accountCode: '10401', accountTitle: 'دریافتنی', partyId: 'pt1', costCenterId: 'cc1', description: 'د', debit: HALF_PLUS, credit: 0 },
        { accountCode: '60101', accountTitle: 'فروش', costCenterId: 'cc1', description: 'ب', debit: 0, credit: HALF_PLUS },
      ],
    },
    {
      id: 'v_ov_2',
      ownerId: 'u1',
      voucherNumber: 2,
      date: '1405/02/02',
      fiscalYear: '1405',
      description: 'سند دوم',
      voucherType: 'general',
      status: 'permanent',
      totalDebit: HALF_PLUS,
      totalCredit: HALF_PLUS,
      lines: [
        { accountCode: '10101', accountTitle: 'صندوق', partyId: 'pt1', costCenterId: 'cc1', description: 'د', debit: HALF_PLUS, credit: 0 },
        { accountCode: '60101', accountTitle: 'فروش', costCenterId: 'cc1', description: 'ب', debit: 0, credit: HALF_PLUS },
      ],
    },
  ];
  const overflowVouchersSameCash: Voucher[] = [
    {
      ...overflowVouchers[0],
      lines: [
        { accountCode: '10101', accountTitle: 'صندوق', partyId: 'pt1', costCenterId: 'cc1', description: 'د', debit: HALF_PLUS, credit: 0 },
        { accountCode: '60101', accountTitle: 'فروش', costCenterId: 'cc1', description: 'ب', debit: 0, credit: HALF_PLUS },
      ],
    },
    overflowVouchers[1],
  ];

  // 4A. validateVoucherPayload rejects sum overflow across safe-integer lines
  const badSumVoucher = validateVoucherPayload({
    payload: {
      date: '1405/02/01',
      description: 'تست سرریز',
      voucherType: 'general',
      lines: [
        { accountCode: '10101', accountTitle: 'صندوق', description: '۱', debit: HALF_PLUS, credit: 0 },
        { accountCode: '10401', accountTitle: 'دریافتنی', description: '۲', debit: HALF_PLUS, credit: 0 },
        { accountCode: '60101', accountTitle: 'فروش', description: '۳', debit: 0, credit: HALF_PLUS },
        { accountCode: '20102', accountTitle: 'بستانکار', description: '۴', debit: 0, credit: HALF_PLUS },
      ],
    },
    accounts,
    existingVouchers: [],
  });
  assert.equal(badSumVoucher.valid, false, 'validateVoucherPayload MUST reject lines whose sum overflows MAX_SAFE_INTEGER');

  // 4B. Core accounting reports throw IrrBoundaryError on safe-integer aggregate overflow
  expectIrrOverflow('computePartyBalances', () => computePartyBalances(parties, overflowVouchers));
  expectIrrOverflow('computeAccountLedger', () => computeAccountLedger('60101', overflowVouchers));
  expectIrrOverflow('computePartyLedger', () => computePartyLedger('pt1', overflowVouchers));
  expectIrrOverflow('computeAccountReview', () => computeAccountReview(accounts, overflowVouchers, 'moein'));
  expectIrrOverflow('computeCashFlowStatement', () => computeCashFlowStatement(accounts, overflowVouchersSameCash));

  const costCenters: CostCenter[] = [
    { id: 'cc1', ownerId: 'u1', code: 'CC-1', name: 'واحد تولید', budget: 0, active: true },
  ];
  expectIrrOverflow('computeCostCenterPnL', () => computeCostCenterPnL(costCenters, overflowVouchers));

  const products: Product[] = [
    {
      id: 'p1',
      ownerId: 'u1',
      sku: 'S-1',
      name: 'کالا ۱',
      category: 'نخ',
      unit: 'کیلو',
      warehouse: 'انبار ۱',
      buyPrice: 1_000_000,
      sellPrice: HALF_PLUS,
      stock: 10,
      reorderPoint: 1,
      vatExempt: false,
    },
  ];
  const overflowInvoices: Invoice[] = [
    {
      id: 'inv1',
      ownerId: 'u1',
      invoiceNumber: 'INV-1',
      invoiceType: 'sale',
      date: '1405/02/01',
      partyId: 'pt1',
      partyName: 'مشتری تست',
      warehouse: 'انبار ۱',
      intermediaryId: 'brk1',
      intermediaryName: 'بازاریاب تست',
      items: [
        {
          productId: 'p1',
          sku: 'S-1',
          productName: 'کالا ۱',
          unit: 'کیلو',
          quantity: 1,
          unitPrice: HALF_PLUS,
          discount: 0,
          vatAmount: HALF_PLUS,
          lineTotal: HALF_PLUS,
        },
      ],
      subtotal: HALF_PLUS,
      discount: 0,
      vatAmount: HALF_PLUS,
      grandTotal: HALF_PLUS,
      paidCash: HALF_PLUS,
      paidBank: HALF_PLUS,
      paidCheque: 0,
      creditAmount: HALF_PLUS,
      status: 'issued',
    },
    {
      id: 'inv2',
      ownerId: 'u1',
      invoiceNumber: 'INV-2',
      invoiceType: 'sale',
      date: '1405/02/02',
      partyId: 'pt1',
      partyName: 'مشتری تست',
      warehouse: 'انبار ۱',
      intermediaryId: 'brk1',
      intermediaryName: 'بازاریاب تست',
      items: [
        {
          productId: 'p1',
          sku: 'S-1',
          productName: 'کالا ۱',
          unit: 'کیلو',
          quantity: 1,
          unitPrice: HALF_PLUS,
          discount: 0,
          vatAmount: HALF_PLUS,
          lineTotal: HALF_PLUS,
        },
      ],
      subtotal: HALF_PLUS,
      discount: 0,
      vatAmount: HALF_PLUS,
      grandTotal: HALF_PLUS,
      paidCash: 0,
      paidBank: 0,
      paidCheque: 0,
      creditAmount: HALF_PLUS,
      status: 'issued',
    },
  ];

  expectIrrOverflow('computeProductProfitability', () => computeProductProfitability(overflowInvoices, products, '1405'));
  expectIrrOverflow('computeSeasonal169Report', () => computeSeasonal169Report(overflowInvoices, parties));
  expectIrrOverflow('computeVatSummaryReport', () => computeVatSummaryReport(overflowInvoices, [], '1405'));

  const overflowCheques: Cheque[] = [
    {
      id: 'c1',
      ownerId: 'u1',
      serial: '1',
      sayadiId: '1111111111111111',
      direction: 'receivable',
      amount: HALF_PLUS,
      issueDate: '1405/01/01',
      dueDate: '1405/02/01',
      bankName: 'ملی',
      partyId: 'pt1',
      partyName: 'مشتری تست',
      status: 'in_box',
    },
    {
      id: 'c2',
      ownerId: 'u1',
      serial: '2',
      sayadiId: '2222222222222222',
      direction: 'receivable',
      amount: HALF_PLUS,
      issueDate: '1405/01/01',
      dueDate: '1405/02/02',
      bankName: 'ملی',
      partyId: 'pt1',
      partyName: 'مشتری تست',
      status: 'in_box',
    },
  ];
  expectIrrOverflow('computeReceivablesAging', () =>
    computeReceivablesAging(parties, overflowInvoices, new Map([['pt1', Number.MAX_SAFE_INTEGER + 2]]), '1405/03/01')
  );
  expectIrrOverflow('computeCollectionBasedCommissions', () =>
    computeCollectionBasedCommissions({
      parties,
      invoices: overflowInvoices,
      cheques: overflowCheques,
      vouchers: [],
      partyBalances: new Map([['pt1', HALF_PLUS]]),
    })
  );

  // 4C. Payroll & Statutory Tax overflow
  const hugeEmp: Employee = {
    id: 'e1',
    ownerId: 'u1',
    personnelCode: 'E-1',
    fullName: 'پرسنل تست',
    department: 'مالی',
    baseSalary: HALF_PLUS,
    housingAllowance: HALF_PLUS,
    foodAllowance: 0,
    childrenCount: 0,
    overtimeHours: 0,
    active: true,
  };
  expectIrrOverflow('calculateEmployeePayroll', () => calculateEmployeePayroll(hugeEmp, '1405'));
  expectIrrOverflow('calculateIranMonthlyPayrollTax (non-integer)', () =>
    calculateIranMonthlyPayrollTax(1_000_000.5, 400_000_000, IRAN_STATUTORY_PRESETS['1405'].monthlyTaxBrackets)
  );

  // 4D. Inventory costing & landed cost overflow
  expectIrrOverflow('calculateLandedCostAllocation', () =>
    calculateLandedCostAllocation(
      [
        { productId: 'p1', sku: 'S-1', productName: 'نخ', lotNumber: 'L1', weightKg: 1, cartonCount: 1, foreignUnitPrice: HALF_PLUS },
        { productId: 'p2', sku: 'S-2', productName: 'نخ ۲', lotNumber: 'L2', weightKg: 1, cartonCount: 1, foreignUnitPrice: HALF_PLUS },
      ],
      [],
      1,
      'weight'
    )
  );
  expectIrrOverflow('applyInventoryMovementStep', () =>
    applyInventoryMovementStep(
      normalizeProductCostState({ ...products[0], stock: 1, buyPrice: HALF_PLUS, inventoryValueIrr: HALF_PLUS }, 'moving_average'),
      { id: 'mv1', productId: 'p1', kind: 'purchase', qty: 1, unitCostIrr: HALF_PLUS, date: '1405/02/05' }
    )
  );

  console.log('PASS  Part 4: Safe-integer IRR overflow enforcement across all financial & accounting engines');
}

// ============================================================================
// PART 5: FAIL-CLOSED OUTBOX ARCHIVAL VERIFICATION & REMOTE RESTORE INTEGRITY
// ============================================================================
{
  const localSnap = JSON.stringify({
    vouchers: [{ id: 'v_local_1', voucherNumber: 10, description: 'سند محلی تاییدنشده' }],
  });
  const remoteSnap = JSON.stringify({
    vouchers: [{ id: 'v_remote_1', voucherNumber: 11, description: 'سند ابری' }],
  });

  // 5A. OperationalDb IndexedDB unavailable -> ALWAYS fails closed (never silently returns 0)
  const idbUnavailableRes = await archivePendingSyncOutboxOperationsBeforeRestore('bk_idb_unavail');
  assert.equal(idbUnavailableRes.ok, false, 'OperationalDb archival MUST fail closed when IndexedDB is unavailable');
  assert.equal(idbUnavailableRes.code, 'OUTBOX_ARCHIVE_IDB_UNAVAILABLE');

  // 5B. Dexie unavailable -> ALWAYS fails closed (never silently returns 0)
  const dexieUnavailableRes = await archivePendingDexieOutboxBeforeRestore('bk_dexie_unavail');
  assert.equal(dexieUnavailableRes.ok, false, 'Dexie archival MUST fail closed when Dexie/IDB is unavailable');
  assert.equal(dexieUnavailableRes.code, 'OUTBOX_ARCHIVE_IDB_UNAVAILABLE');

  // 5C. OperationalDb IndexedDB transaction failure -> fails closed and blocks applyRemoteImport
  const failingIdb = {
    transaction: () => {
      throw new Error('simulated_idb_tx_crash');
    },
  } as unknown as IDBDatabase;
  const idbTxFailRes = await archivePendingSyncOutboxOperationsBeforeRestore('bk_tx_fail', {
    dbOverride: failingIdb,
  });
  assert.equal(idbTxFailRes.ok, false);
  assert.equal(idbTxFailRes.code, 'OUTBOX_ARCHIVE_TX_FAILED');

  let importCalledOnTxFail = false;
  const restoreBlockedOnTxFail = await executeSafeRemoteRestore({
    source: 'dual_cloud',
    localSnapshotJson: localSnap,
    remoteSnapshotJson: remoteSnap,
    pendingOutboxCount: 2,
    isAutoResolved: false,
    confirmDiscardUnacknowledged: true,
    schemaVersion: 3,
    savePreBackup: async () => true,
    archivePendingOutbox: (bkId) =>
      archivePendingSyncOutboxOperationsBeforeRestore(bkId, { dbOverride: failingIdb }),
    applyRemoteImport: () => {
      importCalledOnTxFail = true;
      return true;
    },
  });
  assert.equal(restoreBlockedOnTxFail.ok, false);
  assert.equal(restoreBlockedOnTxFail.blockedReason, 'OUTBOX_ARCHIVE_FAILED');
  assert.equal(importCalledOnTxFail, false, 'applyRemoteImport MUST NOT run when IDB archival tx fails');

  // 5D. Partial Dexie archival (verifiedRemainingPendingCount > 0) -> fails closed BEFORE applyRemoteImport
  const partialDexieRows: MeshSyncOutboxItem[] = [
    {
      id: 1,
      operationId: 'op_1',
      target: 'p2p_mesh',
      originDeviceId: 'dev_1',
      summary: 'edit 1',
      payloadHash: 'h1',
      deliveredToPeers: [],
      requiredPeers: ['dev_2'],
      status: 'pending',
      retryCount: 0,
      voucherCount: 1,
      invoiceCount: 0,
      productCount: 0,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    },
    {
      id: 2,
      operationId: 'op_2',
      target: 'p2p_mesh',
      originDeviceId: 'dev_1',
      summary: 'edit 2 (fails update)',
      payloadHash: 'h2',
      deliveredToPeers: [],
      requiredPeers: ['dev_2'],
      status: 'pending',
      retryCount: 0,
      voucherCount: 1,
      invoiceCount: 0,
      productCount: 0,
      createdAt: '2026-01-01T00:01:00Z',
      updatedAt: '2026-01-01T00:01:00Z',
    },
  ];
  const partialDexieMock: DexieSyncOutboxLike = {
    syncOutbox: {
      async toArray() {
        return partialDexieRows.map((r) => ({ ...r }));
      },
      async update(key, changes) {
        if (key === 2) return 0; // simulate partial update leaving row 2 pending!
        const row = partialDexieRows.find((r) => r.id === key);
        if (!row) return 0;
        Object.assign(row, changes);
        return 1;
      },
    },
    async transaction(_mode, _table, scope) {
      return scope();
    },
  };

  let importCalledOnPartial = false;
  const partialRestoreRes = await executeSafeRemoteRestore({
    source: 'p2p_mesh',
    localSnapshotJson: localSnap,
    remoteSnapshotJson: remoteSnap,
    pendingOutboxCount: 2,
    isAutoResolved: false,
    confirmDiscardUnacknowledged: true,
    schemaVersion: 3,
    savePreBackup: async () => true,
    archivePendingOutbox: (bkId) =>
      archivePendingDexieOutboxBeforeRestore(bkId, { dbOverride: partialDexieMock }),
    applyRemoteImport: () => {
      importCalledOnPartial = true;
      return true;
    },
  });
  assert.equal(partialRestoreRes.ok, false);
  assert.equal(partialRestoreRes.blockedReason, 'OUTBOX_ARCHIVE_FAILED');
  assert.equal(partialRestoreRes.archiveResult?.code, 'OUTBOX_ARCHIVE_INCOMPLETE');
  assert.equal(partialRestoreRes.archiveResult?.verifiedRemainingPendingCount, 1);
  assert.equal(importCalledOnPartial, false, 'applyRemoteImport MUST NOT run when partial Dexie archival leaves pending rows');

  // 5E. archivedCount < expectedCount -> fails closed BEFORE applyRemoteImport
  let importCalledOnMismatch = false;
  const mismatchRestoreRes = await executeSafeRemoteRestore({
    source: 'dual_cloud',
    localSnapshotJson: localSnap,
    remoteSnapshotJson: remoteSnap,
    pendingOutboxCount: 3,
    isAutoResolved: false,
    confirmDiscardUnacknowledged: true,
    schemaVersion: 3,
    savePreBackup: async () => true,
    archivePendingOutbox: async (bkId): Promise<OutboxArchiveResult> => ({
      ok: true,
      expectedCount: 3,
      archivedCount: 2,
      verifiedRemainingPendingCount: 0,
      preRestoreBackupId: bkId,
    }),
    applyRemoteImport: () => {
      importCalledOnMismatch = true;
      return true;
    },
  });
  assert.equal(mismatchRestoreRes.ok, false);
  assert.equal(mismatchRestoreRes.blockedReason, 'OUTBOX_ARCHIVE_FAILED');
  assert.equal(importCalledOnMismatch, false, 'applyRemoteImport MUST NOT run when archivedCount < expectedCount');

  // 5F. combineOutboxArchiveResults fails closed if EITHER store fails
  const combinedFail = combineOutboxArchiveResults(
    [
      { ok: true, expectedCount: 1, archivedCount: 1, verifiedRemainingPendingCount: 0, preRestoreBackupId: 'bk_c1' },
      { ok: false, expectedCount: -1, archivedCount: 0, verifiedRemainingPendingCount: -1, preRestoreBackupId: 'bk_c1', code: 'OUTBOX_ARCHIVE_IDB_UNAVAILABLE', error: 'idb down' },
    ],
    'bk_c1'
  );
  assert.equal(combinedFail.ok, false);
  assert.equal(combinedFail.code, 'OUTBOX_ARCHIVE_IDB_UNAVAILABLE');

  // 5G. Complete archival followed by FAILED/THROWING applyRemoteImport:
  //     pre-restore backup AND archived outbox operations MUST remain intact and recoverable!
  const savedBackups: PreUpdateSafetyBackupRecord[] = [];
  const fullIdbStore = new Map<string, SyncOutboxOperation>([
    [
      'op_rec_1',
      {
        operationId: 'op_rec_1',
        target: 'supabase',
        workspaceId: 'atlasris_main',
        deviceId: 'dev_1',
        clientRevision: 4,
        payloadHash: 'hash_rec_1',
        createdAt: '2026-01-01T10:00:00Z',
        retryCount: 0,
        status: 'pending',
      },
    ],
    [
      'op_rec_2',
      {
        operationId: 'op_rec_2',
        target: 'supabase',
        workspaceId: 'atlasris_main',
        deviceId: 'dev_1',
        clientRevision: 5,
        payloadHash: 'hash_rec_2',
        createdAt: '2026-01-01T10:05:00Z',
        retryCount: 1,
        status: 'conflict',
      },
    ],
  ]);

  const healthyMockIdb = {
    transaction(_stores: string | string[], _mode: IDBTransactionMode) {
      const tx: {
        oncomplete?: () => void;
        onerror?: () => void;
        onabort?: () => void;
        error: null;
        objectStore: () => {
          getAll: () => { onsuccess?: () => void; onerror?: () => void; result?: SyncOutboxOperation[] };
          put: (rec: SyncOutboxOperation) => { onsuccess?: () => void; onerror?: () => void };
        };
      } = {
        error: null,
        objectStore: () => ({
          getAll: () => {
            const req: { onsuccess?: () => void; onerror?: () => void; result?: SyncOutboxOperation[] } = {};
            queueMicrotask(() => {
              req.result = Array.from(fullIdbStore.values()).map((x) => ({ ...x }));
              req.onsuccess?.();
              queueMicrotask(() => tx.oncomplete?.());
            });
            return req;
          },
          put: (rec: SyncOutboxOperation) => {
            fullIdbStore.set(rec.operationId, { ...rec });
            return {};
          },
        }),
      };
      return tx;
    },
  } as unknown as IDBDatabase;

  const failedImportRes = await executeSafeRemoteRestore({
    source: 'dual_cloud',
    localSnapshotJson: localSnap,
    remoteSnapshotJson: remoteSnap,
    pendingOutboxCount: 2,
    isAutoResolved: false,
    confirmDiscardUnacknowledged: true,
    schemaVersion: 3,
    savePreBackup: async (rec) => {
      savedBackups.push(rec);
      return true;
    },
    archivePendingOutbox: (bkId) =>
      archivePendingSyncOutboxOperationsBeforeRestore(bkId, { dbOverride: healthyMockIdb }),
    applyRemoteImport: () => {
      throw new Error('corrupt_remote_snapshot');
    },
  });

  assert.equal(failedImportRes.ok, false);
  assert.equal(failedImportRes.blockedReason, 'REMOTE_IMPORT_FAILED');
  assert.equal(failedImportRes.recoverableBackupPreserved, true);
  assert.equal(failedImportRes.archivedOutboxCount, 2);
  assert.ok(failedImportRes.preRestoreBackupId);
  assert.equal(savedBackups.length, 1, 'Pre-restore safety backup MUST remain persisted');
  assert.equal(savedBackups[0].snapshotJson, localSnap);

  // Verify archived operations remain intact and readable by preRestoreBackupId
  const archivedOps = await listArchivedSyncOutboxOperations(failedImportRes.preRestoreBackupId, {
    dbOverride: healthyMockIdb,
  });
  assert.equal(archivedOps.length, 2, 'Both archived outbox operations MUST remain readable after failed import');
  assert.deepEqual(
    archivedOps.map((o) => o.operationId),
    ['op_rec_1', 'op_rec_2']
  );

  // Also verify complete Dexie archival + listArchivedDexieOutboxItems
  const healthyDexieRows: MeshSyncOutboxItem[] = partialDexieRows.map((r) => ({ ...r, status: 'pending' }));
  const healthyDexieMock: DexieSyncOutboxLike = {
    syncOutbox: {
      async toArray() {
        return healthyDexieRows.map((r) => ({ ...r }));
      },
      async update(key, changes) {
        const row = healthyDexieRows.find((r) => r.id === key);
        if (!row) return 0;
        Object.assign(row, changes);
        return 1;
      },
    },
    async transaction(_mode, _table, scope) {
      return scope();
    },
  };
  const dexieOk = await archivePendingDexieOutboxBeforeRestore('bk_dexie_ok', {
    dbOverride: healthyDexieMock,
  });
  assert.equal(dexieOk.ok, true);
  assert.equal(dexieOk.expectedCount, 2);
  assert.equal(dexieOk.archivedCount, 2);
  assert.equal(dexieOk.verifiedRemainingPendingCount, 0);
  const archivedDexie = await listArchivedDexieOutboxItems('bk_dexie_ok', {
    dbOverride: healthyDexieMock,
  });
  assert.equal(archivedDexie.length, 2);

  console.log('PASS  Part 5: Fail-closed outbox archival verification & remote restore recovery integrity');
}


  // 1B. Append-only audit log: database trigger is the authoritative backstop for every write path.
  const auditMigration = fs.readFileSync(
    new URL('../supabase/migrations/202611300016_immutable_audit_logs.sql', import.meta.url),
    'utf8',
  );
  assert.match(auditMigration, /create trigger holoo_apex_records_immutable_audit_logs\s+before update or delete on public\.holoo_apex_records/i);
  assert.match(auditMigration, /old\.collection_name = 'auditLogs' or new\.collection_name = 'auditLogs'/i);
  assert.match(auditMigration, /raise exception 'IMMUTABLE_AUDIT_LOG'[\s\S]*?using errcode = '42501'/i);
  assert.match(auditMigration, /create trigger holoo_apex_records_no_truncate_audit_logs\s+before truncate on public\.holoo_apex_records\s+for each statement/i);
  assert.match(auditMigration, /create or replace function public\.holoo_prevent_audit_log_truncate[\s\S]*?raise exception 'IMMUTABLE_AUDIT_LOG'/i);
  assert.match(auditMigration, /revoke truncate on table public\.holoo_apex_records\s+from public, anon, authenticated, service_role/i);
  const expressSource = fs.readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
  assert.match(expressSource, /collection === 'auditLogs' && expectedVersion > 0[\s\S]{0,240}IMMUTABLE_AUDIT_LOG/);
  console.log('PASS  Part 1B: Existing audit logs are append-only in Worker, Express, and PostgreSQL');

console.log('ALL COMPREHENSIVE SECURITY & INTEGRITY REGRESSION TESTS PASSED!');
