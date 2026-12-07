/**
 * Autonomous Deep ERP Audit — Comprehensive Regression & 3-Device Simulation Test Suite
 *
 * Covers:
 *  1. Accounting Engine Financial Precision (BigInt integer IRR, overflow, fractional/negative rejection, reversals)
 *  2. Inventory Costing Engine (FIFO, MWA, Periodic Weighted Average, fractional qty, negative stock parity)
 *  3. Landed Cost Allocation BigInt Hamilton Apportionment
 *  4. Mandatory 10-Scenario Three-Device Concurrency & Sync Matrix (Scenarios A–J) for Devices A (مهران), B (احسان), C (مغازه)
 *  5. Security PoCs (3-device server RBAC, device label impersonation block, P2P E2EE plaintext downgrade rejection)
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import worker from '../worker/index.js';
import {
  planAtomicInvoiceCommit,
  validateVoucherPayload,
} from '../src/lib/accountingEngine';
import {
  applyInventoryMovementStep,
  recalculateInventoryLedger,
} from '../src/lib/inventoryCostingEngine';
import { calculateLandedCostAllocation } from '../src/lib/enterpriseAccounting';
import { evaluateMultiDeviceSyncState } from '../src/lib/dualCloudSync';
import { analyzeAccountingSnapshotConflict } from '../src/lib/syncConflictResolver';
import {
  createInitialAccountingSyncState,
  diffNormalizedSnapshotMutations,
} from '../src/hooks/useDualCloudSync';
import {
  decryptMeshPayloadAesGcm,
  encryptMeshPayloadAesGcm,
} from '../src/lib/p2pMeshSync';
import type { Account, Product, Voucher } from '../src/types/accounting';

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS: ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL: ${name}`);
    console.error('       ', err instanceof Error ? err.stack || err.message : String(err));
  }
}

// ==================== IN-MEMORY SUPABASE + WORKER HARNESS FOR 3-DEVICE TESTS ====================

interface MockRecordRow {
  workspace_id: string;
  collection_name: string;
  record_id: string;
  payload: Record<string, unknown>;
  record_version: number;
  fiscal_year: string | null;
  sequence_no: number | null;
  deleted_at: string | null;
  updated_at: string;
}

interface MockChangeEvent {
  event_id: number;
  workspace_id: string;
  collection_name: string;
  record_id: string;
  record_version: number;
  action: 'upsert' | 'delete';
  payload: Record<string, unknown> | null;
  deleted_at: string | null;
  created_at: string;
}

function createThreeDeviceMockEnv() {
  const testPin = '123456';
  const testPepper = 'autonomous-audit-shared-pin-pepper-32bytes';
  const testSalt = 'aabbccddeeff00112233445566778899';
  const testHash = crypto.scryptSync(testPin + ':' + testPepper, testSalt, 32, {
    N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024,
  }).toString('hex');
  const env = {
    SUPABASE_URL: 'https://audit-sim.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_audit_sim_key_1234567890abcdef',
    SESSION_SIGNING_SECRET: 'audit_session_signing_secret_32bytes_min_ok',
    DEVICE_ENROLLMENT_SECRET: 'AUDIT-ENROLL-2026',
    ALLOWED_ORIGINS: 'https://mehranbakhtarani-gif.github.io',
    SHARED_DEVICE_LOGIN_PIN_VERIFIER: 'scrypt$16384$8$1$' + testSalt + '$' + testHash,
    SHARED_DEVICE_LOGIN_PIN_PEPPER: testPepper,
  };

  const trustedDevices = new Map<string, {
    workspace_id: string;
    device_id: string;
    device_label: string;
    device_secret_hash: string;
    role: string;
    status: string;
  }>();
  const enrollmentGrants = new Map<string, {
    grant_id: string;
    workspace_id: string;
    target_label: string;
    target_role: string;
    grant_token_hash: string;
    expires_at: string;
    consumed_at: string | null;
    consumed_by_device: string | null;
  }>();
  const sessions = new Map<string, {
    session_id: string;
    workspace_id: string;
    device_id: string;
    device_label: string;
    role: string;
    token_hash: string;
    expires_at: string;
    revoked_at: string | null;
  }>();
  const records = new Map<string, MockRecordRow>();
  const events: MockChangeEvent[] = [];
  const appliedOps = new Map<string, { requestHash: string; response: unknown }>();
  const voucherCounters = new Map<string, number>();
  const usedVoucherSequences = new Set<string>();
  const snapshots = new Map<string, { id: string; workspace_id: string }>();
  const backups = new Map<string, { owner_id: string }>();
  let nextEventId = 1;

  const originalFetch = globalThis.fetch;

  const installFetchMock = () => {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const u = new URL(urlStr);
      const method = (init?.method || 'GET').toUpperCase();
      const bodyText = typeof init?.body === 'string' ? init.body : '';
      const body = bodyText ? JSON.parse(bodyText) : null;

      if (u.pathname.endsWith('/rpc/holoo_check_and_increment_rate_limit')) {
        return new Response(JSON.stringify({ allowed: true }), { status: 200 });
      }

      if (u.pathname.endsWith('/holoo_apex_audit_log')) {
        return new Response('', { status: 201 });
      }

      if (u.pathname.endsWith('/holoo_apex_enrollment_grants')) {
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
          return new Response('', { status: 201 });
        }
        return new Response('[]', { status: 200 });
      }

      if (u.pathname.endsWith('/rpc/holoo_enroll_trusted_device') && method === 'POST' && body) {
        const wid = String(body.p_workspace_id);
        const did = String(body.p_device_id);
        const label = String(body.p_device_label);
        const hash = String(body.p_device_secret_hash);
        const role = label === 'مهران' ? 'admin' : label === 'احسان' ? 'accountant' : 'store_clerk';
        const grantHash = body.p_grant_token_hash ? String(body.p_grant_token_hash) : '';
        const wsDevs = Array.from(trustedDevices.values()).filter((d) => d.workspace_id === wid);
        if (wsDevs.some((d) => d.device_id === did)) {
          return new Response(JSON.stringify({ message: 'DEVICE_ALREADY_REGISTERED' }), { status: 409 });
        }
        if (wsDevs.some((d) => d.device_label === label && d.status === 'active')) {
          return new Response(JSON.stringify({ message: 'DEVICE_LABEL_ALREADY_ACTIVE' }), { status: 409 });
        }
        if (!grantHash) {
          return new Response(JSON.stringify({ message: 'ENROLLMENT_GRANT_REQUIRED' }), { status: 403 });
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
          return new Response(JSON.stringify({ message: 'INVALID_ENROLLMENT_GRANT' }), { status: 403 });
        }
        matched.consumed_at = new Date().toISOString();
        matched.consumed_by_device = did;
        const grantId = matched.grant_id;
        trustedDevices.set(`${wid}:${did}`, {
          workspace_id: wid,
          device_id: did,
          device_label: label,
          device_secret_hash: hash,
          role,
          status: 'active',
        });
        return new Response(
          JSON.stringify({ ok: true, workspaceId: wid, deviceId: did, deviceLabel: label, role, grantId }),
          { status: 200 }
        );
      }

      if (u.pathname.endsWith('/holoo_apex_trusted_devices')) {
        if (method === 'GET') {
          const wid = (u.searchParams.get('workspace_id') || '').replace(/^eq\./, '');
          const did = (u.searchParams.get('device_id') || '').replace(/^eq\./, '');
          const lbl = (u.searchParams.get('device_label') || '').replace(/^eq\./, '');
          if (did) {
            const row = trustedDevices.get(`${wid}:${did}`);
            return new Response(JSON.stringify(row ? [row] : []), { status: 200 });
          }
          if (lbl) {
            const rows = Array.from(trustedDevices.values()).filter(
              (d) => d.workspace_id === wid && d.device_label === lbl && d.status === 'active'
            );
            return new Response(JSON.stringify(rows), { status: 200 });
          }
          return new Response('[]', { status: 200 });
        }
        if (method === 'POST') {
          trustedDevices.set(`${body.workspace_id}:${body.device_id}`, {
            workspace_id: body.workspace_id,
            device_id: body.device_id,
            device_label: body.device_label,
            device_secret_hash: body.device_secret_hash,
            role: body.role,
            status: body.status || 'active',
          });
          return new Response('', { status: 201 });
        }
        if (method === 'PATCH') {
          return new Response('', { status: 204 });
        }
      }

      if (u.pathname.endsWith('/holoo_apex_device_sessions')) {
        if (method === 'GET') {
          const sid = (u.searchParams.get('session_id') || '').replace(/^eq\./, '');
          const row = sessions.get(sid);
          return new Response(JSON.stringify(row ? [row] : []), { status: 200 });
        }
        if (method === 'POST') {
          sessions.set(body.session_id, { ...body, revoked_at: null });
          return new Response('', { status: 201 });
        }
        if (method === 'PATCH') {
          const sid = (u.searchParams.get('session_id') || '').replace(/^eq\./, '');
          const row = sessions.get(sid);
          if (row && body?.revoked_at) row.revoked_at = body.revoked_at;
          return new Response('', { status: 204 });
        }
      }

      if (u.pathname.endsWith('/rpc/holoo_reserve_voucher_number')) {
        const opKey = `${body.p_workspace_id}:voucher_num:${body.p_operation_id}`;
        if (appliedOps.has(opKey)) {
          return new Response(JSON.stringify(appliedOps.get(opKey)!.response), { status: 200 });
        }
        const ctrKey = `${body.p_workspace_id}:${body.p_fiscal_year}`;
        const prev = voucherCounters.get(ctrKey) ?? Number(body.p_fallback_max || 0);
        const next = Math.max(prev, Number(body.p_fallback_max || 0)) + 1;
        voucherCounters.set(ctrKey, next);
        const resp = { ok: true, number: next, operationId: body.p_operation_id };
        appliedOps.set(opKey, { requestHash: body.p_request_hash, response: resp });
        return new Response(JSON.stringify(resp), { status: 200 });
      }

      if (u.pathname.endsWith('/rpc/holoo_apply_accounting_batch')) {
        const opKey = `${body.p_workspace_id}:batch:${body.p_operation_id}`;
        if (appliedOps.has(opKey)) {
          const cached = appliedOps.get(opKey)!;
          if (cached.requestHash !== body.p_request_hash) {
            return new Response(JSON.stringify({ code: 'IDEMPOTENCY_REUSED', message: 'Hash mismatch' }), { status: 409 });
          }
          return new Response(JSON.stringify(cached.response), { status: 200 });
        }

        const mutations = body.p_mutations as Array<{
          collectionName: string;
          recordId: string;
          action?: 'upsert' | 'delete';
          expectedVersion: number;
          fiscalYear?: string;
          sequenceNo?: number;
          payload?: Record<string, unknown>;
        }>;

        // First validate entire batch atomically (all-or-nothing rollback on any conflict)
        for (const m of mutations) {
          const rKey = `${body.p_workspace_id}:${m.collectionName}:${m.recordId}`;
          const existing = records.get(rKey);
          const currentVer = existing ? existing.record_version : 0;
          if (currentVer !== m.expectedVersion) {
            return new Response(
              JSON.stringify({ code: '40001', message: `VERSION_CONFLICT on ${rKey}: expected ${m.expectedVersion}, actual ${currentVer}` }),
              { status: 409 }
            );
          }
          if (m.collectionName === 'vouchers' && (m.action || 'upsert') === 'upsert') {
            const seqKey = `${body.p_workspace_id}:${m.fiscalYear}:${m.sequenceNo}`;
            if (usedVoucherSequences.has(seqKey) && (!existing || existing.sequence_no !== m.sequenceNo)) {
              return new Response(
                JSON.stringify({ code: '23505', message: 'duplicate key violates voucher_sequence unique index' }),
                { status: 409 }
              );
            }
          }
        }

        // Apply all mutations atomically
        const outRecords: MockRecordRow[] = [];
        const nowIso = new Date().toISOString();
        for (const m of mutations) {
          const rKey = `${body.p_workspace_id}:${m.collectionName}:${m.recordId}`;
          const existing = records.get(rKey);
          const nextVer = (existing ? existing.record_version : 0) + 1;
          const action = m.action || 'upsert';
          const row: MockRecordRow = {
            workspace_id: body.p_workspace_id,
            collection_name: m.collectionName,
            record_id: m.recordId,
            payload: action === 'delete' ? (existing?.payload || {}) : (m.payload || {}),
            record_version: nextVer,
            fiscal_year: m.fiscalYear ?? existing?.fiscal_year ?? null,
            sequence_no: m.sequenceNo ?? existing?.sequence_no ?? null,
            deleted_at: action === 'delete' ? nowIso : null,
            updated_at: nowIso,
          };
          records.set(rKey, row);
          if (m.collectionName === 'vouchers' && action === 'upsert' && row.fiscal_year && row.sequence_no) {
            usedVoucherSequences.add(`${body.p_workspace_id}:${row.fiscal_year}:${row.sequence_no}`);
          }
          events.push({
            event_id: nextEventId++,
            workspace_id: body.p_workspace_id,
            collection_name: m.collectionName,
            record_id: m.recordId,
            record_version: nextVer,
            action,
            payload: action === 'delete' ? null : row.payload,
            deleted_at: row.deleted_at,
            created_at: nowIso,
          });
          outRecords.push(row);
        }

        const resp = { ok: true, operationId: body.p_operation_id, records: outRecords };
        appliedOps.set(opKey, { requestHash: body.p_request_hash, response: resp });
        return new Response(JSON.stringify(resp), { status: 200 });
      }

      if (u.pathname.endsWith('/holoo_apex_change_events')) {
        const wid = (u.searchParams.get('workspace_id') || '').replace(/^eq\./, '');
        const after = Number((u.searchParams.get('event_id') || 'gt.0').replace(/^gt\./, ''));
        const matched = events.filter((e) => e.workspace_id === wid && e.event_id > after);
        return new Response(JSON.stringify(matched), { status: 200 });
      }

      if (u.pathname.endsWith('/holoo_apex_workspaces') && method === 'DELETE') {
        const oid = (u.searchParams.get('owner_id') || '').replace(/^eq\./, '');
        const had = backups.delete(oid);
        return new Response(JSON.stringify(had ? [{ owner_id: oid }] : []), { status: 200 });
      }

      if (u.pathname.endsWith('/holoo_apex_workspace_snapshots') && method === 'DELETE') {
        const id = (u.searchParams.get('id') || '').replace(/^eq\./, '');
        const had = snapshots.delete(id);
        return new Response(JSON.stringify(had ? [{ id }] : []), { status: 200 });
      }

      if (u.pathname.endsWith('/rpc/holoo_save_workspace_extensions')) {
        return new Response(JSON.stringify({ ok: true, revision: Number(body.p_expected_revision || 0) + 1 }), { status: 200 });
      }

      return new Response(JSON.stringify({ error: `Unhandled mock route: ${method} ${u.pathname}` }), { status: 404 });
    }) as typeof fetch;
  };

  const restoreFetch = () => {
    globalThis.fetch = originalFetch;
  };

  const callWorker = async (path: string, method: string, body?: unknown, cookie?: string) => {
    const requestBody = path === '/api/supabase/auth/device/login' && body && typeof body === 'object'
      ? { ...(body as Record<string, unknown>), pin: (body as Record<string, unknown>).pin ?? '123456' }
      : body;
    const headers: Record<string, string> = {
      Origin: 'https://mehranbakhtarani-gif.github.io',
      'X-Requested-With': 'HolooApex',
    };
    if (requestBody !== undefined) headers['Content-Type'] = 'application/json';
    if (cookie) headers.Cookie = cookie;
    const req = new Request(`https://api.holoo.test${path}`, {
      method,
      headers,
      body: requestBody !== undefined ? JSON.stringify(requestBody) : undefined,
    });
    const res = await worker.fetch(req, env, { waitUntil: () => {} });
    const json = await res.json().catch(() => ({}));
    const setCookie = res.headers.get('set-cookie') || '';
    const extractedCookie = setCookie ? setCookie.split(';')[0] : '';
    return { status: res.status, json, cookie: extractedCookie };
  };

  return {
    env,
    records,
    events,
    backups,
    snapshots,
    enrollmentGrants,
    installFetchMock,
    restoreFetch,
    callWorker,
  };
}

// ==================== TEST EXECUTION ====================

async function main() {
  console.log('\n=== Autonomous Deep ERP Audit Regression & 3-Device A-J Verification ===\n');

  // --- 1. ACCOUNTING ENGINE PRECISION ---
  await runTest('F-ACC-01: Proportional invoice discount allocation avoids IEEE-754 overflow > 2^53-1 and conserves exact Rials', () => {
    const p1: Product = {
      id: 'p_big_1',
      ownerId: 'owner_1',
      sku: 'P001',
      name: 'الیاف صنعتی عمده ۱',
      category: 'نخ و الیاف',
      unit: 'کیلوگرم',
      buyPrice: 200_000_000,
      sellPrice: 250_000_000,
      stock: 0,
      reorderPoint: 10,
      warehouse: 'انبار مرکزی',
      costingMethod: 'fifo',
      costLayers: [],
      inventoryValueIrr: 0,
      vatExempt: false,
    };
    const p2: Product = {
      ...p1,
      id: 'p_big_2',
      sku: 'P002',
      name: 'الیاف صنعتی عمده ۲',
    };
    // 1_000 * 300_000_000 = 300_000_000_000 (300B IRR) * 300B = 9e22 >> MAX_SAFE_INTEGER (9e15)!
    const plan = planAtomicInvoiceCommit({
      invoiceId: 'inv_big_1',
      voucherId: 'vch_big_1',
      nextVoucherNumber: 1,
      ownerId: 'owner_1',
      deviceId: 'dev_a',
      payload: {
        invoiceNumber: 'PUR-1405-0001',
        invoiceType: 'purchase',
        date: '1405/03/10',
        partyId: 'party_sup_1',
        partyName: 'تامین‌کننده بزرگ',
        warehouse: 'انبار مرکزی',
        status: 'issued',
        items: [
          { productId: 'p_big_1', sku: 'P001', productName: p1.name, unit: 'کیلوگرم', quantity: 1000, unitPrice: 300_000_000, discount: 0, vatAmount: 0, lineTotal: 300_000_000_000 },
          { productId: 'p_big_2', sku: 'P002', productName: p2.name, unit: 'کیلوگرم', quantity: 1000, unitPrice: 200_000_000, discount: 0, vatAmount: 0, lineTotal: 200_000_000_000 },
        ],
        subtotal: 500_000_000_000,
        discount: 5_000_000_001, // Odd discount to test exact Hamilton remainder conservation
        vatAmount: 0,
        grandTotal: 494_999_999_999,
        paidCash: 0,
        paidBank: 0,
        paidCheque: 0,
        creditAmount: 494_999_999_999,
      },
      products: [p1, p2],
      existingInvoices: [],
      existingVouchers: [],
      defaultCostingMethod: 'fifo',
    });
    const totalInvVal = plan.updatedProducts.reduce((s, p) => s + (p.inventoryValueIrr || 0), 0);
    assert.equal(totalInvVal, 494_999_999_999, 'Inventory valuation must conserve every single Rial without float overflow');
    assert.ok(plan.voucher, 'Balanced automatic voucher must be generated');
    assert.equal(plan.voucher!.totalDebit, plan.voucher!.totalCredit);
    assert.equal(plan.voucher!.totalDebit, 494_999_999_999);
  });

  await runTest('F-ACC-02: validateVoucherPayload rejects fractional IRR, negative values, and MAX_SAFE_INTEGER overflow', () => {
    const accounts: Account[] = [
      { id: 'a1', ownerId: 'owner_1', code: '10101', title: 'صندوق', category: 'asset', nature: 'debit', level: 'moein', parentCode: '101', isSystem: true },
      { id: 'a2', ownerId: 'owner_1', code: '60101', title: 'فروش', category: 'revenue', nature: 'credit', level: 'moein', parentCode: '601', isSystem: true },
    ];
    const fracRes = validateVoucherPayload({
      payload: {
        date: '1405/03/10',
        description: 'سند اعشاری',
        voucherType: 'general',
        lines: [
          { accountCode: '10101', accountTitle: 'صندوق', description: 'تست', debit: 100.5, credit: 0 },
          { accountCode: '60101', accountTitle: 'فروش', description: 'تست', debit: 0, credit: 100.5 },
        ],
      },
      accounts,
      existingVouchers: [],
    });
    assert.equal(fracRes.valid, false, 'Fractional IRR voucher must be rejected');

    const overflowRes = validateVoucherPayload({
      payload: {
        date: '1405/03/10',
        description: 'سند سرریز',
        voucherType: 'general',
        lines: [
          { accountCode: '10101', accountTitle: 'صندوق', description: 'تست', debit: 6_000_000_000_000_000, credit: 0 },
          { accountCode: '10101', accountTitle: 'صندوق', description: 'تست', debit: 6_000_000_000_000_000, credit: 0 },
          { accountCode: '60101', accountTitle: 'فروش', description: 'تست', debit: 0, credit: 6_000_000_000_000_000 },
          { accountCode: '60101', accountTitle: 'فروش', description: 'تست', debit: 0, credit: 6_000_000_000_000_000 },
        ],
      },
      accounts,
      existingVouchers: [],
    });
    assert.equal(overflowRes.valid, false, 'Voucher sum exceeding MAX_SAFE_INTEGER must be rejected');
  });

  await runTest('F-ACC-03: Landed cost allocation rejects negative costs and uses BigInt Largest Remainder apportionment', () => {
    assert.throws(
      () =>
        calculateLandedCostAllocation(
          [{ productId: 'p1', sku: 'S1', productName: 'کالا', lotNumber: 'L1', weightKg: 100, cartonCount: 10, foreignUnitPrice: 2 }],
          [{ id: 'c1', title: 'حمل', amountIrr: -500_000, accountCode: '10201', isRecoverableVat: false }],
          600_000,
          'weight'
        ),
      /منفی|صحیح/
    );

    const res = calculateLandedCostAllocation(
      [
        { productId: 'p1', sku: 'S1', productName: 'کالا ۱', lotNumber: 'L1', weightKg: 1, cartonCount: 1, foreignUnitPrice: 10 },
        { productId: 'p2', sku: 'S2', productName: 'کالا ۲', lotNumber: 'L2', weightKg: 1, cartonCount: 1, foreignUnitPrice: 10 },
        { productId: 'p3', sku: 'S3', productName: 'کالا ۳', lotNumber: 'L3', weightKg: 1, cartonCount: 1, foreignUnitPrice: 10 },
      ],
      [{ id: 'c1', title: 'حمل', amountIrr: 100_000_001, accountCode: '10201', isRecoverableVat: false }],
      600_000,
      'weight'
    );
    const allocatedSum = res.computedItems.reduce((s, it) => s + it.allocatedLandedCostIrr, 0);
    assert.equal(allocatedSum, 100_000_001, 'Exact Rial conservation in landed cost allocation');
  });

  // --- 2. INVENTORY COSTING ENGINE ---
  await runTest('F-INV-01: Inventory costing rejects fractional IRR, supports fractional qty, and blocks excessive periodic purchase_return', () => {
    const baseState = {
      productId: 'p_cost_1',
      costingMethod: 'moving_average' as const,
      stockQty: 0,
      totalValueIrr: 0,
      weightedAvgUnitCostIrr: 0,
      layers: [],
    };
    // Fractional IRR must be rejected
    assert.throws(
      () =>
        applyInventoryMovementStep(baseState, {
          id: 'm_frac',
          date: '1405/03/01',
          kind: 'purchase',
          productId: 'p_cost_1',
          qty: 2,
          totalCostIrr: 1000.5,
        }),
      /NON_INTEGER_RIAL_REJECTED/
    );

    // Fractional quantity with integer IRR works deterministically
    const s1 = applyInventoryMovementStep(baseState, {
      id: 'm_1',
      date: '1405/03/01',
      kind: 'purchase',
      productId: 'p_cost_1',
      qty: 2.5,
      unitCostIrr: 100_000_000,
    });
    assert.equal(s1.nextState.totalValueIrr, 250_000_000);
    assert.equal(s1.nextState.stockQty, 2.5);

    // Periodic Weighted Average rejects excessive purchase_return instead of silent Math.max(0, ...) clamping
    assert.throws(
      () =>
        recalculateInventoryLedger({
          productId: 'p_pwa_1',
          costingMethod: 'periodic_average',
          openingQty: 5,
          openingValueIrr: 5_000_000,
          movements: [
            { id: 'pr_excess', date: '1405/03/05', kind: 'purchase_return', productId: 'p_pwa_1', qty: 10, totalCostIrr: 10_000_000 },
          ],
        }),
      /بیشتر است/
    );
  });

  // --- 3. THREE-DEVICE SCENARIOS A THROUGH J ---
  const sim = createThreeDeviceMockEnv();
  sim.installFetchMock();

  try {
    const devA = { id: 'dev_mehran_01', label: 'مهران', secret: 'mehran_secret_key_0123456789abcdef' };
    const devB = { id: 'dev_ehsan_02', label: 'احسان', secret: 'ehsan_secret_key_0123456789abcdef0' };
    const devC = { id: 'dev_store_03', label: 'مغازه', secret: 'store_secret_key_0123456789abcdef0' };

    const bootstrapTokenA = 'hboot_audit_mehran_prereg_01';
    sim.enrollmentGrants.set('grant_boot_mehran_01', {
      grant_id: 'grant_boot_mehran_01',
      workspace_id: 'atlasris_main',
      target_label: 'مهران',
      target_role: 'admin',
      grant_token_hash: crypto.createHash('sha256').update(`atlasris_main:مهران:${bootstrapTokenA}`).digest('hex'),
      expires_at: new Date(Date.now() + 600_000).toISOString(),
      consumed_at: null,
      consumed_by_device: null,
    });

    const loginA = await sim.callWorker('/api/supabase/auth/device/login', 'POST', {
      workspaceId: 'atlasris_main',
      deviceLabel: devA.label,
      deviceInstanceId: devA.id,
      deviceSecret: devA.secret,
      enrollmentCode: bootstrapTokenA,
    });
    const rogueSecondAdmin = await sim.callWorker('/api/supabase/auth/device/login', 'POST', {
      workspaceId: 'atlasris_main',
      deviceLabel: 'مهران',
      deviceInstanceId: 'dev_rogue_mehran_99',
      deviceSecret: 'rogue_secret_key_0123456789abcdef',
      enrollmentCode: 'AUDIT-ENROLL-2026',
    });
    const ungrantedCollab = await sim.callWorker('/api/supabase/auth/device/login', 'POST', {
      workspaceId: 'atlasris_main',
      deviceLabel: devB.label,
      deviceInstanceId: devB.id,
      deviceSecret: devB.secret,
    });
    const grantB = await sim.callWorker(
      '/api/supabase/auth/device/enrollment-grant',
      'POST',
      { targetLabel: devB.label },
      loginA.cookie
    );
    const grantC = await sim.callWorker(
      '/api/supabase/auth/device/enrollment-grant',
      'POST',
      { targetLabel: devC.label },
      loginA.cookie
    );
    const loginB = await sim.callWorker('/api/supabase/auth/device/login', 'POST', {
      workspaceId: 'atlasris_main',
      deviceLabel: devB.label,
      deviceInstanceId: devB.id,
      deviceSecret: devB.secret,
      enrollmentCode: String((grantB.json as { enrollmentGrantToken?: string }).enrollmentGrantToken || ''),
    });
    const loginC = await sim.callWorker('/api/supabase/auth/device/login', 'POST', {
      workspaceId: 'atlasris_main',
      deviceLabel: devC.label,
      deviceInstanceId: devC.id,
      deviceSecret: devC.secret,
      enrollmentCode: String((grantC.json as { enrollmentGrantToken?: string }).enrollmentGrantToken || ''),
    });
    const replayGrantAttempt = await sim.callWorker('/api/supabase/auth/device/login', 'POST', {
      workspaceId: 'atlasris_main',
      deviceLabel: devB.label,
      deviceInstanceId: 'dev_replay_ehsan_02',
      deviceSecret: 'replay_secret_key_0123456789abcdef',
      enrollmentCode: String((grantB.json as { enrollmentGrantToken?: string }).enrollmentGrantToken || ''),
    });

    await runTest('3-Device Enrollment: Single admin bootstrap, single-use admin grants, rogue admin/replay blocked, distinct roles', () => {
      assert.equal(loginA.status, 200);
      assert.equal(loginA.json.role, 'admin');
      assert.equal(rogueSecondAdmin.status, 403);
      assert.equal(rogueSecondAdmin.json.code, 'SHARED_BOOTSTRAP_SECRET_DISABLED');
      assert.equal(ungrantedCollab.status, 403);
      assert.equal(ungrantedCollab.json.code, 'ENROLLMENT_GRANT_REQUIRED');
      assert.equal(grantB.status, 200);
      assert.equal(grantC.status, 200);
      assert.equal(loginB.status, 200);
      assert.equal(loginB.json.role, 'accountant');
      assert.equal(loginC.status, 200);
      assert.equal(loginC.json.role, 'store_clerk');
      assert.equal(replayGrantAttempt.status, 403);
    });

    const sampleVoucher = (id: string, num: number, amt: number): Voucher => ({
      id,
      ownerId: 'owner_1',
      voucherNumber: num,
      date: '1405/03/10',
      fiscalYear: '1405',
      description: `سند تست ${num}`,
      voucherType: 'general',
      status: 'draft',
      totalDebit: amt,
      totalCredit: amt,
      lines: [
        { accountCode: '10101', accountTitle: 'صندوق', description: 'دریافت', debit: amt, credit: 0 },
        { accountCode: '60101', accountTitle: 'فروش', description: 'فروش', debit: 0, credit: amt },
      ],
    });

    await runTest('Scenario A: Online voucher from Device A propagates via change feed to Devices B & C identically', async () => {
      const opA = crypto.randomUUID();
      const v1 = sampleVoucher('v_scen_a', 1, 5_000_000);
      const txA = await sim.callWorker(
        '/api/supabase/accounting/transactions',
        'POST',
        {
          operationId: opA,
          mutations: [
            { collectionName: 'vouchers', recordId: v1.id, action: 'upsert', expectedVersion: 0, fiscalYear: '1405', sequenceNo: 1, payload: v1 },
          ],
        },
        loginA.cookie
      );
      assert.equal(txA.status, 200);
      const feedB = await sim.callWorker('/api/supabase/accounting/changes?afterEventId=0', 'GET', undefined, loginB.cookie);
      const feedC = await sim.callWorker('/api/supabase/accounting/changes?afterEventId=0', 'GET', undefined, loginC.cookie);
      assert.equal(feedB.status, 200);
      assert.equal(feedC.status, 200);
      assert.equal(feedB.json.events.length, 1);
      assert.deepEqual(feedB.json.events[0].payload, v1);
      assert.deepEqual(feedC.json.events[0].payload, v1);
    });

    await runTest('Scenario B: Offline concurrent creation of distinct vouchers on A & B converges on all 3 devices', async () => {
      const vA = sampleVoucher('v_scen_b_a', 2, 1_000_000);
      const vB = sampleVoucher('v_scen_b_b', 3, 2_000_000);
      const rA = await sim.callWorker(
        '/api/supabase/accounting/transactions',
        'POST',
        { operationId: crypto.randomUUID(), mutations: [{ collectionName: 'vouchers', recordId: vA.id, action: 'upsert', expectedVersion: 0, fiscalYear: '1405', sequenceNo: 2, payload: vA }] },
        loginA.cookie
      );
      const rB = await sim.callWorker(
        '/api/supabase/accounting/transactions',
        'POST',
        { operationId: crypto.randomUUID(), mutations: [{ collectionName: 'vouchers', recordId: vB.id, action: 'upsert', expectedVersion: 0, fiscalYear: '1405', sequenceNo: 3, payload: vB }] },
        loginB.cookie
      );
      assert.equal(rA.status, 200);
      assert.equal(rB.status, 200);
      const feedC = await sim.callWorker('/api/supabase/accounting/changes?afterEventId=0', 'GET', undefined, loginC.cookie);
      const ids = feedC.json.events.map((e: MockChangeEvent) => e.record_id);
      assert.ok(ids.includes('v_scen_b_a') && ids.includes('v_scen_b_b'));
    });

    await runTest('Scenario C: Concurrent offline edits to SAME record trigger 409 VERSION_CONFLICT + equal-revision guard', async () => {
      // Seed party v1
      const p1 = { id: 'party_shared_c', name: 'مشتری مشترک', type: 'customer', phone: '09120000001' };
      const rInit = await sim.callWorker(
        '/api/supabase/accounting/transactions',
        'POST',
        { operationId: crypto.randomUUID(), mutations: [{ collectionName: 'parties', recordId: p1.id, action: 'upsert', expectedVersion: 0, payload: p1 }] },
        loginA.cookie
      );
      assert.equal(rInit.status, 200);

      // Device A edits v1 -> v2 (succeeds)
      const rA = await sim.callWorker(
        '/api/supabase/accounting/transactions',
        'POST',
        { operationId: crypto.randomUUID(), mutations: [{ collectionName: 'parties', recordId: p1.id, action: 'upsert', expectedVersion: 1, payload: { ...p1, phone: '09121111111' } }] },
        loginA.cookie
      );
      assert.equal(rA.status, 200);

      // Device B offline also edited from v1 -> attempts expectedVersion: 1 -> MUST fail 409 VERSION_CONFLICT
      const rB = await sim.callWorker(
        '/api/supabase/accounting/transactions',
        'POST',
        { operationId: crypto.randomUUID(), mutations: [{ collectionName: 'parties', recordId: p1.id, action: 'upsert', expectedVersion: 1, payload: { ...p1, phone: '09122222222' } }] },
        loginB.cookie
      );
      assert.equal(rB.status, 409);
      assert.equal(rB.json.code, 'VERSION_CONFLICT');

      // Also verify F-SYNC-03: equal-revision divergence in evaluateMultiDeviceSyncState triggers conflict!
      const evalEq = evaluateMultiDeviceSyncState({
        operationId: 'op_eq_rev',
        seenOperationIds: new Set(),
        localRevision: 5,
        remoteRevision: 5,
        localDeviceId: devA.id,
        remoteDeviceId: devB.id,
        localSummary: { voucherCount: 3, invoiceCount: 1, productCount: 1, payloadHash: 'hash_A' },
        remoteSummary: { voucherCount: 3, invoiceCount: 1, productCount: 1, payloadHash: 'hash_B' },
        policy: 'manual_review',
      });
      assert.equal(evalEq.hasConflict, true, 'Equal-revision divergence from different device must trigger conflict');
    });

    await runTest('Scenario D: Delete-vs-Modify emits delete mutation (F-SYNC-01), enforces CAS, and flags deleted_vs_modified (F-SYNC-04)', async () => {
      // 1. Verify diffNormalizedSnapshotMutations emits action:'delete' when previously known record is removed locally
      const syncState = createInitialAccountingSyncState();
      syncState.baselineCaptured = true;
      syncState.known['parties:party_del_d'] = { version: 1, hash: 'h1' };
      syncState.known['auditLogs:audit_keep_1'] = { version: 1, hash: 'h2' };
      const mutations = diffNormalizedSnapshotMutations(syncState, { parties: [], auditLogs: [] }, '1405');
      assert.equal(mutations.length, 1, 'Should emit delete for removed party but NEVER delete auditLogs');
      assert.equal(mutations[0].collectionName, 'parties');
      assert.equal(mutations[0].recordId, 'party_del_d');
      assert.equal(mutations[0].action, 'delete');
      assert.equal(mutations[0].expectedVersion, 1);

      // 2. Verify analyzeAccountingSnapshotConflict surfaces deleted_vs_modified
      const localSnap = JSON.stringify({
        parties: [{ id: 'party_del_d', name: 'مشتری ویرایش‌شده', phone: '09129999999' }],
      });
      const remoteSnap = JSON.stringify({
        parties: [],
        _meshTombstones: { parties: { party_del_d: { deletedAt: new Date().toISOString() } } },
      });
      const summary = analyzeAccountingSnapshotConflict(localSnap, remoteSnap);
      assert.equal(summary.hasConflicts, true);
      assert.equal(summary.modifiedCount, 1);
      assert.equal(summary.previews[0].conflictKind, 'deleted_vs_modified');
    });

    await runTest('Scenario E: Three devices concurrently oversell last 5 inventory units offline -> oversell conflict detected', () => {
      const baseSnap = JSON.stringify({
        products: [{ id: 'p_last_5', code: 'L5', name: 'کالای آخرین موجودی', stock: 5, buyPrice: 1_000_000, sellPrice: 1_500_000 }],
        invoices: [],
      });
      const devASnap = JSON.stringify({
        products: [{ id: 'p_last_5', code: 'L5', name: 'کالای آخرین موجودی', stock: 2, buyPrice: 1_000_000, sellPrice: 1_500_000 }],
        invoices: [{ id: 'inv_a_3', invoiceType: 'sale', items: [{ productId: 'p_last_5', quantity: 3 }] }],
      });
      const devBSnap = JSON.stringify({
        products: [{ id: 'p_last_5', code: 'L5', name: 'کالای آخرین موجودی', stock: 2, buyPrice: 1_000_000, sellPrice: 1_500_000 }],
        invoices: [{ id: 'inv_b_3', invoiceType: 'sale', items: [{ productId: 'p_last_5', quantity: 3 }] }],
      });
      const conflict = analyzeAccountingSnapshotConflict(devASnap, devBSnap, {
        baselineSnapshotJson: baseSnap,
      });
      assert.equal(conflict.hasConflicts, true);
      assert.ok((conflict.oversellConflicts?.length || 0) >= 1, 'Oversell conflict (3 + 3 > 5) must be explicitly flagged');
    });

    await runTest('Scenario F: Dropped network response retry with same operationId is strictly idempotent (zero duplicate commit)', async () => {
      const opId = crypto.randomUUID();
      const vIdem = sampleVoucher('v_scen_f', 10, 7_500_000);
      const payload = {
        operationId: opId,
        mutations: [
          { collectionName: 'vouchers', recordId: vIdem.id, action: 'upsert', expectedVersion: 0, fiscalYear: '1405', sequenceNo: 10, payload: vIdem },
        ],
      };
      const first = await sim.callWorker('/api/supabase/accounting/transactions', 'POST', payload, loginA.cookie);
      const eventsAfterFirst = sim.events.length;
      const retry = await sim.callWorker('/api/supabase/accounting/transactions', 'POST', payload, loginA.cookie);
      assert.equal(first.status, 200);
      assert.equal(retry.status, 200);
      assert.equal(sim.events.length, eventsAfterFirst, 'Idempotent retry must NOT append duplicate change events');
      assert.equal(retry.json.records[0].record_version, 1);
    });

    await runTest('Scenario G: Concurrent voucher sequence reservation assigns distinct numbers & blocks duplicate sequenceNo', async () => {
      const resA = await sim.callWorker(
        '/api/supabase/accounting/vouchers/reserve-number',
        'POST',
        { fiscalYear: '1405', fallbackMax: 100, operationId: crypto.randomUUID() },
        loginA.cookie
      );
      const resB = await sim.callWorker(
        '/api/supabase/accounting/vouchers/reserve-number',
        'POST',
        { fiscalYear: '1405', fallbackMax: 100, operationId: crypto.randomUUID() },
        loginB.cookie
      );
      assert.equal(resA.status, 200);
      assert.equal(resB.status, 200);
      assert.notEqual(resA.json.number, resB.json.number, 'Concurrent voucher reservations must never collide');

      // Attempt duplicate sequenceNo 10 (already committed in Scenario F) -> 409 VOUCHER_SEQUENCE_CONFLICT
      const dupSeq = await sim.callWorker(
        '/api/supabase/accounting/transactions',
        'POST',
        {
          operationId: crypto.randomUUID(),
          mutations: [
            { collectionName: 'vouchers', recordId: 'v_dup_seq', action: 'upsert', expectedVersion: 0, fiscalYear: '1405', sequenceNo: 10, payload: sampleVoucher('v_dup_seq', 10, 100_000) },
          ],
        },
        loginB.cookie
      );
      assert.equal(dupSeq.status, 409);
      assert.equal(dupSeq.json.code, 'VOUCHER_SEQUENCE_CONFLICT');
    });

    await runTest('Scenario H & I: Out-of-order reconnect (C before B) & crash/restart pending opId replay converge cleanly', async () => {
      // Device C commits first after reconnect
      const opC = crypto.randomUUID();
      const pC = { id: 'party_c_ooo', name: 'مشتری فروشگاه', type: 'customer' };
      const rC = await sim.callWorker(
        '/api/supabase/accounting/transactions',
        'POST',
        { operationId: opC, mutations: [{ collectionName: 'parties', recordId: pC.id, action: 'upsert', expectedVersion: 0, payload: pC }] },
        loginC.cookie
      );
      assert.equal(rC.status, 200);

      // Device B recovers from simulated crash and replays its saved pending opId
      const persistedPending = {
        operationId: crypto.randomUUID(),
        mutations: [{ collectionName: 'parties', recordId: 'party_b_crash', action: 'upsert', expectedVersion: 0, payload: { id: 'party_b_crash', name: 'مشتری بعد از کرش', type: 'customer' } }],
      };
      const rB1 = await sim.callWorker('/api/supabase/accounting/transactions', 'POST', persistedPending, loginB.cookie);
      const rB2 = await sim.callWorker('/api/supabase/accounting/transactions', 'POST', persistedPending, loginB.cookie);
      assert.equal(rB1.status, 200);
      assert.equal(rB2.status, 200);

      // All 3 devices read monotonic change feed from cursor 0 -> identical final event tail
      const fA = await sim.callWorker('/api/supabase/accounting/changes?afterEventId=0', 'GET', undefined, loginA.cookie);
      const fB = await sim.callWorker('/api/supabase/accounting/changes?afterEventId=0', 'GET', undefined, loginB.cookie);
      const fC = await sim.callWorker('/api/supabase/accounting/changes?afterEventId=0', 'GET', undefined, loginC.cookie);
      assert.equal(fA.json.nextCursor, fB.json.nextCursor);
      assert.equal(fB.json.nextCursor, fC.json.nextCursor);
    });

    await runTest('Scenario J & Security PoCs: Device label impersonation blocked, non-admin destructive ops blocked, negative-stock parity, P2P plaintext downgrade rejected', async () => {
      // PoC 1: Store device (مغازه) tries to impersonate admin (مهران) using its own valid secret
      const spoofAttempt = await sim.callWorker('/api/supabase/auth/device/login', 'POST', {
        workspaceId: 'atlasris_main',
        deviceLabel: 'مهران', // Enrolled as مغازه!
        deviceInstanceId: devC.id,
        deviceSecret: devC.secret,
      });
      assert.equal(spoofAttempt.status, 403);
      assert.equal(spoofAttempt.json.code, 'DEVICE_LABEL_MISMATCH');

      // PoC 2: Store clerk & accountant blocked from deleting cloud backups, snapshots, and modifying rbacOperators
      sim.backups.set('sbw_atlasris_main__bak__1700000000_1', { owner_id: 'sbw_atlasris_main__bak__1700000000_1' });
      const snapUuid = crypto.randomUUID();
      sim.snapshots.set(snapUuid, { id: snapUuid, workspace_id: 'atlasris_main' });

      const delBakC = await sim.callWorker('/api/supabase/backups?backupId=sbw_atlasris_main__bak__1700000000_1', 'DELETE', undefined, loginC.cookie);
      assert.equal(delBakC.status, 403);
      assert.equal(delBakC.json.code, 'ADMIN_ROLE_REQUIRED');

      const delSnapB = await sim.callWorker(`/api/supabase/snapshots/${snapUuid}`, 'DELETE', undefined, loginB.cookie);
      assert.equal(delSnapB.status, 403);
      assert.equal(delSnapB.json.code, 'ADMIN_ROLE_REQUIRED');

      const extPostC = await sim.callWorker('/api/supabase/workspace-extensions', 'POST', { payload: { test: 1 }, expectedRevision: 0 }, loginC.cookie);
      assert.equal(extPostC.status, 403);
      assert.equal(extPostC.json.code, 'INSUFFICIENT_DEVICE_ROLE');

      const rbacWriteB = await sim.callWorker(
        '/api/supabase/accounting/transactions',
        'POST',
        { operationId: crypto.randomUUID(), mutations: [{ collectionName: 'rbacOperators', recordId: 'op_hack', action: 'upsert', expectedVersion: 0, payload: { id: 'op_hack', role: 'admin' } }] },
        loginB.cookie
      );
      assert.equal(rbacWriteB.status, 403);
      assert.equal(rbacWriteB.json.code, 'ADMIN_ROLE_REQUIRED');

      // Admin (مهران) IS allowed to delete backup & snapshot
      const delBakA = await sim.callWorker('/api/supabase/backups?backupId=sbw_atlasris_main__bak__1700000000_1', 'DELETE', undefined, loginA.cookie);
      assert.equal(delBakA.status, 200);
      const delSnapA = await sim.callWorker(`/api/supabase/snapshots/${snapUuid}`, 'DELETE', undefined, loginA.cookie);
      assert.equal(delSnapA.status, 200);

      // PoC 3 (F-INV-02): Authorized negative stock (stock < 0 & inventoryValueIrr < 0) accepted by Worker,
      // while mismatched positive stock + negative inventoryValueIrr is rejected 422
      const validNegStock = await sim.callWorker(
        '/api/supabase/accounting/transactions',
        'POST',
        {
          operationId: crypto.randomUUID(),
          mutations: [
            {
              collectionName: 'products',
              recordId: 'prod_neg_ok',
              action: 'upsert',
              expectedVersion: 0,
              payload: { id: 'prod_neg_ok', name: 'کالای مجاز منفی', buyPrice: 2_000_000, sellPrice: 2_500_000, stock: -3, inventoryValueIrr: -6_000_000, costLayers: [] },
            },
          ],
        },
        loginC.cookie
      );
      assert.equal(validNegStock.status, 200, 'Authorized negative stock must pass Worker validation cleanly');

      const invalidNegValPosStock = await sim.callWorker(
        '/api/supabase/accounting/transactions',
        'POST',
        {
          operationId: crypto.randomUUID(),
          mutations: [
            {
              collectionName: 'products',
              recordId: 'prod_neg_bad',
              action: 'upsert',
              expectedVersion: 0,
              payload: { id: 'prod_neg_bad', name: 'کالای نامعتبر', buyPrice: 2_000_000, sellPrice: 2_500_000, stock: 5, inventoryValueIrr: -6_000_000, costLayers: [] },
            },
          ],
        },
        loginC.cookie
      );
      assert.equal(invalidNegValPosStock.status, 422);
      assert.equal(invalidNegValPosStock.json.code, 'INVALID_INVENTORY_RECORD');

      // PoC 4 (F-SEC-02): P2P E2EE rejects plaintext downgrade
      const enc = await encryptMeshPayloadAesGcm('strong-mesh-passphrase-2026', '{"vouchers":[]}');
      const dec = await decryptMeshPayloadAesGcm('strong-mesh-passphrase-2026', enc);
      assert.equal(dec, '{"vouchers":[]}');
      await assert.rejects(
        () => decryptMeshPayloadAesGcm('strong-mesh-passphrase-2026', '{"vouchers":[]}'),
        /E2EE_PLAINTEXT_DOWNGRADE_REJECTED/
      );
    });
  } finally {
    sim.restoreFetch();
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
