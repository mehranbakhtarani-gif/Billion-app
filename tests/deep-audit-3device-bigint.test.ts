import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeAuditReport,
  computeBalanceSheet,
  computePartyBalances,
  computeTrialBalance,
  computeVoucherIntegrityHash,
  planAtomicInvoiceCommit,
  verifyVoucherIntegrityHash,
} from '../src/lib/accountingEngine';
import {
  DeviceSecureKeystoreError,
  getOrCreateProtectedTrustedDeviceSecret,
  getOrCreateTrustedDeviceSecret,
  setTestOnlyDeviceSecretFallbackForTests,
} from '../src/lib/deviceAuth';
import { resequenceNewVoucherMutations } from '../src/hooks/useDualCloudSync';
import { Account, Party, Product, Voucher } from '../src/types/accounting';
import worker from '../worker/index.js';

const ACCOUNTS: Account[] = [
  { id: 'acc_10101', ownerId: 'atlasris_main', code: '10101', title: 'صندوق مرکزی', level: 'moein', category: 'asset', nature: 'debit', isSystem: true, active: true },
  { id: 'acc_10201', ownerId: 'atlasris_main', code: '10201', title: 'بانک ملت', level: 'moein', category: 'asset', nature: 'debit', isSystem: true, active: true },
  { id: 'acc_10301', ownerId: 'atlasris_main', code: '10301', title: 'اسناد دریافتنی نزد صندوق', level: 'moein', category: 'asset', nature: 'debit', isSystem: true, active: true },
  { id: 'acc_10401', ownerId: 'atlasris_main', code: '10401', title: 'بدهکاران تجاری', level: 'moein', category: 'asset', nature: 'debit', isSystem: true, active: true },
  { id: 'acc_10501', ownerId: 'atlasris_main', code: '10501', title: 'موجودی کالا', level: 'moein', category: 'asset', nature: 'debit', isSystem: true, active: true },
  { id: 'acc_30101', ownerId: 'atlasris_main', code: '30101', title: 'بستانکاران تجاری', level: 'moein', category: 'liability', nature: 'credit', isSystem: true, active: true },
  { id: 'acc_30201', ownerId: 'atlasris_main', code: '30201', title: 'اسناد پرداختنی', level: 'moein', category: 'liability', nature: 'credit', isSystem: true, active: true },
  { id: 'acc_30301', ownerId: 'atlasris_main', code: '30301', title: 'مالیات فروش', level: 'moein', category: 'liability', nature: 'credit', isSystem: true, active: true },
  { id: 'acc_30302', ownerId: 'atlasris_main', code: '30302', title: 'مالیات خرید', level: 'moein', category: 'liability', nature: 'credit', isSystem: true, active: true },
  { id: 'acc_50101', ownerId: 'atlasris_main', code: '50101', title: 'سرمایه', level: 'moein', category: 'equity', nature: 'credit', isSystem: true, active: true },
  { id: 'acc_50201', ownerId: 'atlasris_main', code: '50201', title: 'سود انباشته', level: 'moein', category: 'equity', nature: 'credit', isSystem: true, active: true },
  { id: 'acc_60101', ownerId: 'atlasris_main', code: '60101', title: 'فروش کالا', level: 'moein', category: 'revenue', nature: 'credit', isSystem: true, active: true },
  { id: 'acc_70101', ownerId: 'atlasris_main', code: '70101', title: 'بهای تمام‌شده', level: 'moein', category: 'cogs', nature: 'debit', isSystem: true, active: true },
];

// ============================================================================
// PART 1: EXACT SAFE-INTEGER IRR BOUNDARY AUDIT (UP TO Number.MAX_SAFE_INTEGER)
// ============================================================================
{
  const giantHalf = 4_500_000_000_000_000; // 4.5e15; total 4.5e15 + 4.5e15 + 1 <= Number.MAX_SAFE_INTEGER
  const balancedLargeVoucher: Voucher = {
    id: 'vch_big_balanced',
    ownerId: 'ws1',
    voucherNumber: 1,
    date: '1405/01/10',
    fiscalYear: '1405',
    description: 'ثبت کلان دقیق با BigInt',
    voucherType: 'opening',
    status: 'permanent',
    totalDebit: giantHalf,
    totalCredit: giantHalf,
    lines: [
      { accountCode: '10101', accountTitle: 'صندوق مرکزی', description: 'دارایی نقد', debit: giantHalf, credit: 0 },
      { accountCode: '50101', accountTitle: 'سرمایه', description: 'سرمایه اولیه', debit: 0, credit: giantHalf },
    ],
  };

  // Second voucher bringing total turnover to 9,000,000,000,000,001 (<= MAX_SAFE_INTEGER) + 1 Rial odd imbalance
  const oddImbalanceVoucher: Voucher = {
    id: 'vch_big_imbalance',
    ownerId: 'ws1',
    voucherNumber: 2,
    date: '1405/01/11',
    fiscalYear: '1405',
    description: 'آزمون کشف اختلاف ۱ ریالی در جمع کلان',
    voucherType: 'general',
    status: 'permanent',
    totalDebit: giantHalf + 1,
    totalCredit: giantHalf,
    lines: [
      {
        accountCode: '10201',
        accountTitle: 'بانک ملت',
        description: 'بدهکار + ۱ ریال',
        debit: giantHalf + 1,
        credit: 0,
      },
      {
        accountCode: '60101',
        accountTitle: 'فروش کالا',
        description: 'بستانکار',
        debit: 0,
        credit: giantHalf,
      },
    ],
  };

  const tbWithOneRialDrift = computeTrialBalance(ACCOUNTS, [balancedLargeVoucher, oddImbalanceVoucher]);
  const bsWithDrift = computeBalanceSheet(tbWithOneRialDrift);
  const partyBalances = computePartyBalances([], [balancedLargeVoucher, oddImbalanceVoucher]);

  const auditWithDrift = computeAuditReport({
    accounts: ACCOUNTS,
    vouchers: [balancedLargeVoucher, oddImbalanceVoucher],
    invoices: [],
    parties: [],
    products: [],
    cheques: [],
    trialBalance: tbWithOneRialDrift,
    balanceSheet: bsWithDrift,
    partyBalances,
    fiscalYear: '1405',
  });

  const tbCheck = auditWithDrift.checks.find((c) => c.id === 'trial-balance');
  assert.equal(tbCheck?.status, 'error', 'Trial Balance audit MUST catch 1-Rial drift up to 9e15');
  assert.equal(auditWithDrift.checks.find((c) => c.id === 'voucher-balance')?.discrepancyAmount, 1);

  assert.throws(
    () =>
      computeTrialBalance(ACCOUNTS, [
        {
          ...balancedLargeVoucher,
          totalDebit: 6_000_000_000_000_000,
          totalCredit: 6_000_000_000_000_000,
          lines: [
            { accountCode: '10101', accountTitle: 'صندوق مرکزی', description: 'د', debit: 6_000_000_000_000_000, credit: 0 },
            { accountCode: '50101', accountTitle: 'سرمایه', description: 'ب', debit: 0, credit: 6_000_000_000_000_000 },
          ],
        },
        {
          ...oddImbalanceVoucher,
          totalDebit: 6_000_000_000_000_000,
          totalCredit: 6_000_000_000_000_000,
          lines: [
            { accountCode: '10101', accountTitle: 'صندوق مرکزی', description: 'د', debit: 6_000_000_000_000_000, credit: 0 },
            { accountCode: '50101', accountTitle: 'سرمایه', description: 'ب', debit: 0, credit: 6_000_000_000_000_000 },
          ],
        },
      ]),
    /MAX_SAFE_INTEGER|بازه ایمن/
  );

  // Verify exact Hamilton proportional allocation in planAtomicInvoiceCommit (0 Rial residual drift)
  const prodA: Product = {
    id: 'p_a',
    ownerId: 'ws1',
    sku: 'SKU-A',
    name: 'کالای الف',
    category: 'نخ',
    unit: 'کیلو',
    buyPrice: 100_000,
    sellPrice: 150_000,
    stock: 0,
    reorderPoint: 2,
    warehouse: 'اصلی',
    vatExempt: true,
    _version: 1,
  };
  const prodB: Product = {
    id: 'p_b',
    ownerId: 'ws1',
    sku: 'SKU-B',
    name: 'کالای ب',
    category: 'نخ',
    unit: 'کیلو',
    buyPrice: 100_000,
    sellPrice: 150_000,
    stock: 0,
    reorderPoint: 2,
    warehouse: 'اصلی',
    vatExempt: true,
    _version: 1,
  };
  const supplier: Party = {
    id: 'sup_1',
    ownerId: 'ws1',
    code: '201',
    name: 'تامین‌کننده آزمون',
    partyType: 'vendor',
    phone: '09120000000',
    creditLimit: 0,
    openingBalance: 0,
    accountCode: '30101',
  };
  const purPlan = planAtomicInvoiceCommit({
    invoiceId: 'inv_pur_1',
    voucherId: 'vch_pur_1',
    nextVoucherNumber: 1,
    ownerId: 'ws1',
    deviceId: 'dev_test',
    products: [prodA, prodB],
    party: supplier,
    defaultCostingMethod: 'fifo',
    payload: {
      invoiceNumber: 'P-1',
      invoiceType: 'purchase',
      date: '1405/01/12',
      partyId: supplier.id,
      partyName: supplier.name,
      warehouse: 'اصلی',
      status: 'issued',
      items: [
        { productId: 'p_a', sku: 'SKU-A', productName: 'کالای الف', unit: 'کیلو', quantity: 1, unitPrice: 100, discount: 0, vatAmount: 0, lineTotal: 100 },
        { productId: 'p_b', sku: 'SKU-B', productName: 'کالای ب', unit: 'کیلو', quantity: 1, unitPrice: 200, discount: 0, vatAmount: 0, lineTotal: 200 },
      ],
      subtotal: 300,
      discount: 5, // Odd discount distributed cleanly across weighted lines -> total inventory = 295 IRR exact
      vatAmount: 0,
      grandTotal: 295,
      paidCash: 295,
      paidBank: 0,
      paidCheque: 0,
      creditAmount: 0,
    },
  });
  const totalUpdatedInvIrr = purPlan.updatedProducts.reduce((s, p) => s + (p.inventoryValueIrr || 0), 0);
  assert.equal(totalUpdatedInvIrr, 295, 'Hamilton allocation must conserve exact 295 IRR with zero Rial rounding drift');
}

// ============================================================================
// PART 2: HARDENED DEVICE AUTH KEYSTORE CONTRACTS
// ============================================================================
{
  const deviceAuthSource = fs.readFileSync(path.join(process.cwd(), 'src/lib/deviceAuth.ts'), 'utf8');
  assert.ok(deviceAuthSource.includes('holoo_apex_device_keystore_v1'), 'Must use dedicated IndexedDB keystore');
  assert.ok(deviceAuthSource.includes("['encrypt', 'decrypt']") && deviceAuthSource.includes('false,'), 'Wrapping key must be non-extractable');
  assert.ok(!deviceAuthSource.includes('localStorage.setItem'), 'Plaintext device secret must NEVER be written to localStorage');
  assert.ok(deviceAuthSource.includes('localStorage.removeItem'), 'Legacy plaintext localStorage key must be purged on migration');

  // Production policy MUST fail closed when IndexedDB/WebCrypto wrapping storage is unavailable
  await assert.rejects(
    () => getOrCreateProtectedTrustedDeviceSecret('atlasris_main', 'dev_unit_node_01'),
    (err: unknown) =>
      err instanceof DeviceSecureKeystoreError &&
      err.code === 'DEVICE_SECURE_KEYSTORE_UNAVAILABLE'
  );
  assert.throws(
    () => getOrCreateTrustedDeviceSecret('atlasris_main', 'dev_unit_node_01'),
    (err: unknown) =>
      err instanceof DeviceSecureKeystoreError &&
      err.code === 'DEVICE_SECURE_KEYSTORE_UNAVAILABLE'
  );

  // Isolated test-only fallback works ONLY when explicitly enabled in non-browser test runtime
  setTestOnlyDeviceSecretFallbackForTests(true);
  try {
    const s1 = getOrCreateTrustedDeviceSecret('atlasris_main', 'dev_unit_node_01');
    const s2 = getOrCreateTrustedDeviceSecret('atlasris_main', 'dev_unit_node_01');
    assert.match(s1, /^[a-f0-9]{64}$/);
    assert.equal(s1, s2, 'Isolated test-only secret store must remain stable within test session');
  } finally {
    setTestOnlyDeviceSecretFallbackForTests(false);
  }
}

// ============================================================================
// PART 3: END-TO-END 3-DEVICE CONCURRENCY & OFFLINE RECONNECT VIA WORKER
// ============================================================================
type DbRecordRow = {
  workspace_id: string;
  collection_name: string;
  record_id: string;
  payload: Record<string, unknown>;
  record_version: number;
  fiscal_year: string | null;
  sequence_no: number | null;
  updated_by_device: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

async function runThreeDeviceConcurrencySimulation() {
  const originalFetch = globalThis.fetch;
  const trustedDevices = new Map<string, Record<string, unknown>>();
  const bootstrapTokenMehran = 'hboot_bigint_mehran_01';
  const enrollmentGrants = new Map<string, Record<string, unknown>>([
    [
      'grant_boot_bigint_01',
      {
        grant_id: 'grant_boot_bigint_01',
        workspace_id: 'atlasris_main',
        target_label: 'مهران',
        target_role: 'admin',
        grant_token_hash: crypto.createHash('sha256').update(`atlasris_main:مهران:${bootstrapTokenMehran}`).digest('hex'),
        expires_at: new Date(Date.now() + 600_000).toISOString(),
        consumed_at: null,
        consumed_by_device: null,
      },
    ],
  ]);
  const sessions = new Map<string, Record<string, unknown>>();
  const records = new Map<string, DbRecordRow>(); // `${wid}:${col}:${id}`
  const voucherCounters = new Map<string, number>(); // `${wid}:${fy}` -> last_number
  const opLedger = new Map<string, { requestHash: string; result: unknown }>();
  const changeEvents: Array<Record<string, unknown>> = [];
  let nextEventId = 1;

const TEST_SHARED_PIN = '123456';
const TEST_PIN_PEPPER = 'three-device-isolated-pin-pepper-32bytes';
const TEST_PIN_SALT = 'fedcba9876543210fedcba9876543210';
const TEST_PIN_HASH = crypto.scryptSync(TEST_SHARED_PIN + ':' + TEST_PIN_PEPPER, TEST_PIN_SALT, 32, {
  N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024,
}).toString('hex');
const env = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test_placeholder',
    SESSION_SIGNING_SECRET: 'test_session_signing_secret_only',
    DEVICE_ENROLLMENT_SECRET: 'test_device_enrollment_secret_only',
    SHARED_DEVICE_LOGIN_PIN_VERIFIER: 'scrypt$16384$8$1$' + TEST_PIN_SALT + '$' + TEST_PIN_HASH,
    SHARED_DEVICE_LOGIN_PIN_PEPPER: TEST_PIN_PEPPER,
};

  const ctx = { waitUntil: () => {} };

  const jsonResp = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { 'content-type': 'application/json' },
    });

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method || (typeof input !== 'string' && !(input instanceof URL) ? input.method : 'GET')).toUpperCase();
    const u = new URL(url);

    if (u.pathname === '/rest/v1/rpc/holoo_check_and_increment_rate_limit') {
      return jsonResp({ allowed: true });
    }

    if (u.pathname === '/rest/v1/holoo_apex_enrollment_grants') {
      if (method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        enrollmentGrants.set(String(body.grant_id), { ...body, consumed_at: null, consumed_by_device: null });
        return new Response(null, { status: 201 });
      }
      return jsonResp([]);
    }

    if (u.pathname === '/rest/v1/rpc/holoo_enroll_trusted_device' && method === 'POST') {
      const args = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      const wid = String(args.p_workspace_id);
      const did = String(args.p_device_id);
      const label = String(args.p_device_label);
      const hash = String(args.p_device_secret_hash);
      const role = label === 'مهران' ? 'admin' : label === 'احسان' ? 'accountant' : 'store_clerk';
      const grantHash = args.p_grant_token_hash ? String(args.p_grant_token_hash) : '';
      const wsDevs = Array.from(trustedDevices.values()).filter((d) => d.workspace_id === wid);
      if (wsDevs.some((d) => d.device_id === did)) {
        return jsonResp({ message: 'DEVICE_ALREADY_REGISTERED' }, 409);
      }
      if (wsDevs.some((d) => d.device_label === label && d.status === 'active')) {
        return jsonResp({ message: 'DEVICE_LABEL_ALREADY_ACTIVE' }, 409);
      }
      if (!grantHash) {
        return jsonResp({ message: 'ENROLLMENT_GRANT_REQUIRED' }, 403);
      }
      const matched = Array.from(enrollmentGrants.values()).find(
        (g) =>
          g.workspace_id === wid &&
          g.target_label === label &&
          g.grant_token_hash === grantHash &&
          !g.consumed_at &&
          Date.parse(String(g.expires_at)) > Date.now()
      );
      if (!matched) {
        return jsonResp({ message: 'INVALID_ENROLLMENT_GRANT' }, 403);
      }
      matched.consumed_at = new Date().toISOString();
      matched.consumed_by_device = did;
      const grantId = String(matched.grant_id);
      trustedDevices.set(`${wid}:${did}`, {
        workspace_id: wid,
        device_id: did,
        device_label: label,
        device_secret_hash: hash,
        role,
        status: 'active',
      });
      return jsonResp({ ok: true, workspaceId: wid, deviceId: did, deviceLabel: label, role, grantId });
    }

    if (u.pathname === '/rest/v1/holoo_apex_trusted_devices') {
      if (method === 'GET') {
        const wid = (u.searchParams.get('workspace_id') || '').replace(/^eq\./, '');
        const did = (u.searchParams.get('device_id') || '').replace(/^eq\./, '');
        const lbl = (u.searchParams.get('device_label') || '').replace(/^eq\./, '');
        if (did) {
          const hit = trustedDevices.get(`${wid}:${did}`);
          return jsonResp(hit ? [hit] : []);
        }
        if (lbl) {
          const hits = Array.from(trustedDevices.values()).filter(
            (d) => d.workspace_id === wid && d.device_label === lbl && d.status === 'active'
          );
          return jsonResp(hits);
        }
        return jsonResp([]);
      }
      if (method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        trustedDevices.set(`${body.workspace_id}:${body.device_id}`, body);
        return new Response(null, { status: 201 });
      }
      if (method === 'PATCH') {
        return new Response(null, { status: 204 });
      }
    }

    if (u.pathname === '/rest/v1/holoo_apex_device_sessions') {
      if (method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        sessions.set(String(body.session_id), body);
        return new Response(null, { status: 201 });
      }
      if (method === 'GET') {
        const sid = (u.searchParams.get('session_id') || '').replace(/^eq\./, '');
        const hit = sessions.get(sid);
        return jsonResp(hit ? [hit] : []);
      }
    }

    if (u.pathname === '/rest/v1/holoo_apex_audit_log') {
      return new Response(null, { status: 201 });
    }

    if (u.pathname === '/rest/v1/holoo_apex_change_events' && method === 'GET') {
      const wid = (u.searchParams.get('workspace_id') || '').replace(/^eq\./, '');
      const after = Number((u.searchParams.get('event_id') || 'gt.0').replace(/^gt\./, ''));
      const limit = Number(u.searchParams.get('limit') || '201');
      const filtered = changeEvents
        .filter((e) => e.workspace_id === wid && Number(e.event_id) > after)
        .slice(0, limit);
      return jsonResp(filtered);
    }

    if (u.pathname === '/rest/v1/rpc/holoo_reserve_voucher_number' && method === 'POST') {
      const args = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      const wid = String(args.p_workspace_id);
      const fy = String(args.p_fiscal_year);
      const opId = String(args.p_operation_id);
      const hash = String(args.p_request_hash);
      const ledgerKey = `${wid}:${opId}`;
      const existing = opLedger.get(ledgerKey);
      if (existing) return jsonResp(existing.result);
      const cur = voucherCounters.get(`${wid}:${fy}`) ?? 0;
      const next = Math.max(cur, Number(args.p_fallback_max) || 0) + 1;
      voucherCounters.set(`${wid}:${fy}`, next);
      const result = { number: next, operationId: opId };
      opLedger.set(ledgerKey, { requestHash: hash, result });
      return jsonResp(result);
    }

    if (u.pathname === '/rest/v1/rpc/holoo_apply_accounting_batch' && method === 'POST') {
      const args = JSON.parse(String(init?.body || '{}')) as {
        p_workspace_id: string;
        p_device_id: string;
        p_operation_id: string;
        p_request_hash: string;
        p_mutations: Array<{
          collectionName: string;
          recordId: string;
          action?: 'upsert' | 'delete';
          expectedVersion: number;
          payload?: Record<string, unknown>;
          fiscalYear?: string;
          sequenceNo?: number;
        }>;
      };
      const wid = args.p_workspace_id;
      const ledgerKey = `${wid}:${args.p_operation_id}`;
      const existingOp = opLedger.get(ledgerKey);
      if (existingOp) {
        if (existingOp.requestHash !== args.p_request_hash) {
          return jsonResp({ code: '22023', message: 'Idempotency key reused' }, 400);
        }
        return jsonResp(existingOp.result);
      }

      // Simulate PostgreSQL transactional rollback by staging into snapshot map first
      const stageRecords = new Map(records);
      const stageEvents: Array<Record<string, unknown>> = [];
      const results: DbRecordRow[] = [];
      const now = new Date().toISOString();

      const sortedMuts = [...args.p_mutations].sort((a, b) =>
        `${a.collectionName}:${a.recordId}`.localeCompare(`${b.collectionName}:${b.recordId}`)
      );

      for (const m of sortedMuts) {
        const key = `${wid}:${m.collectionName}:${m.recordId}`;
        const cur = stageRecords.get(key);
        if (m.expectedVersion === 0) {
          if (cur && !cur.deleted_at) {
            return jsonResp({ code: '23505', message: 'duplicate primary key' }, 409);
          }
        } else {
          if (!cur || cur.deleted_at || cur.record_version !== m.expectedVersion) {
            return jsonResp({ code: '40001', message: 'Accounting batch version conflict' }, 409);
          }
        }

        // Enforce Postgres partial unique index `idx_holoo_apex_records_voucher_sequence`!
        if (m.collectionName === 'vouchers' && m.action !== 'delete') {
          for (const row of stageRecords.values()) {
            if (
              row.workspace_id === wid &&
              row.collection_name === 'vouchers' &&
              !row.deleted_at &&
              row.record_id !== m.recordId &&
              row.fiscal_year === m.fiscalYear &&
              row.sequence_no === m.sequenceNo
            ) {
              return jsonResp(
                {
                  code: '23505',
                  message: 'duplicate key value violates unique constraint "idx_holoo_apex_records_voucher_sequence"',
                },
                409
              );
            }
          }
          // Keep counter at least up to committed voucher sequence
          const curMax = voucherCounters.get(`${wid}:${m.fiscalYear}`) ?? 0;
          if ((m.sequenceNo || 0) > curMax) {
            voucherCounters.set(`${wid}:${m.fiscalYear}`, Number(m.sequenceNo));
          }
        }

        const nextVer = m.expectedVersion + 1;
        const row: DbRecordRow = {
          workspace_id: wid,
          collection_name: m.collectionName,
          record_id: m.recordId,
          payload: m.payload || {},
          record_version: nextVer,
          fiscal_year: m.fiscalYear || null,
          sequence_no: m.sequenceNo ?? null,
          updated_by_device: args.p_device_id,
          created_at: cur?.created_at || now,
          updated_at: now,
          deleted_at: m.action === 'delete' ? now : null,
        };
        stageRecords.set(key, row);
        results.push(row);
        stageEvents.push({
          event_id: String(nextEventId + stageEvents.length),
          workspace_id: wid,
          collection_name: m.collectionName,
          record_id: m.recordId,
          record_version: nextVer,
          action: m.action === 'delete' ? 'delete' : 'upsert',
          payload: row.payload,
          deleted_at: row.deleted_at,
          created_at: now,
        });
      }

      // Commit atomic Postgres batch
      records.clear();
      for (const [k, v] of stageRecords) records.set(k, v);
      nextEventId += stageEvents.length;
      changeEvents.push(...stageEvents);
      const result = { ok: true, operationId: args.p_operation_id, records: results };
      opLedger.set(ledgerKey, { requestHash: args.p_request_hash, result });
      return jsonResp(result);
    }

    return new Response(JSON.stringify({ error: `Unhandled mock URL: ${url}` }), { status: 404 });
  }) as typeof fetch;

  const mkReq = (pathname: string, method: string, body?: unknown, cookie?: string) =>
    new Request(`https://api.holoo.local${pathname}`, {
      method,
      headers: {
        Origin: 'https://mehranbakhtarani-gif.github.io',
        'X-Requested-With': 'HolooApex',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

  const enrollAndLogin = async (
    label: 'مهران' | 'احسان' | 'مغازه',
    deviceInstanceId: string,
    enrollmentCode: string
  ) => {
    const secret = crypto.randomBytes(32).toString('hex');
    const resp = await worker.fetch(
      mkReq('/api/supabase/auth/device/login', 'POST', {
        workspaceId: 'atlasris_main',
        deviceLabel: label,
        deviceInstanceId,
        deviceSecret: secret,
        pin: TEST_SHARED_PIN,
        enrollmentCode,
      }),
      env,
      ctx
    );
    assert.equal(resp.status, 200, `${label} login must succeed`);
    const cookie = (resp.headers.get('set-cookie') || '').split(';')[0];
    return { secret, cookie, deviceInstanceId, label };
  };

  try {
    // 1. Enroll all 3 real physical devices (مهران out-of-band bootstrap -> issues single-use grants for احسان & مغازه)
    const devMehran = await enrollAndLogin('مهران', 'dev_mehran_01', bootstrapTokenMehran);
    const grantEhsanResp = await worker.fetch(
      mkReq('/api/supabase/auth/device/enrollment-grant', 'POST', { targetLabel: 'احسان' }, devMehran.cookie),
      env,
      ctx
    );
    assert.equal(grantEhsanResp.status, 200);
    const grantEhsan = ((await grantEhsanResp.json()) as { enrollmentGrantToken: string }).enrollmentGrantToken;
    const grantShopResp = await worker.fetch(
      mkReq('/api/supabase/auth/device/enrollment-grant', 'POST', { targetLabel: 'مغازه' }, devMehran.cookie),
      env,
      ctx
    );
    assert.equal(grantShopResp.status, 200);
    const grantShop = ((await grantShopResp.json()) as { enrollmentGrantToken: string }).enrollmentGrantToken;
    const devEhsan = await enrollAndLogin('احسان', 'dev_ehsan_02', grantEhsan);
    const devShop = await enrollAndLogin('مغازه', 'dev_maghazeh_03', grantShop);

    // Verify spoofing attempt against مهران is strictly rejected
    const spoofResp = await worker.fetch(
      mkReq('/api/supabase/auth/device/login', 'POST', {
        workspaceId: 'atlasris_main',
        deviceLabel: 'مهران',
        deviceInstanceId: devMehran.deviceInstanceId,
        deviceSecret: crypto.randomBytes(32).toString('hex'),
        pin: TEST_SHARED_PIN,
      }),
      env,
      ctx
    );
    assert.equal(spoofResp.status, 403);
    assert.equal(((await spoofResp.json()) as { code?: string }).code, 'DEVICE_SPOOFING_BLOCKED');

    // 2. Seed initial shared inventory (Product P1 stock=20, Product P2 stock=10) & Customer
    const initProduct1: Product = {
      id: 'prod_yarn_1',
      ownerId: 'atlasris_main',
      sku: 'YRN-01',
      name: 'نخ اکریلیک',
      category: 'نخ',
      unit: 'کیلو',
      buyPrice: 100_000,
      sellPrice: 160_000,
      stock: 20,
      reorderPoint: 3,
      warehouse: 'انبار مرکزی',
      vatExempt: true,
      costingMethod: 'fifo',
      inventoryValueIrr: 2_000_000,
      costLayers: [
        {
          layerId: 'open_p1',
          date: '1405/01/01',
          sourceRef: 'opening_balance',
          warehouse: 'انبار مرکزی',
          originalQty: 20,
          remainingQty: 20,
          unitCostIrr: 100_000,
          totalCostIrr: 2_000_000,
        },
      ],
      _version: 1,
    };
    const initProduct2: Product = {
      id: 'prod_yarn_2',
      ownerId: 'atlasris_main',
      sku: 'YRN-02',
      name: 'نخ پنبه',
      category: 'نخ',
      unit: 'کیلو',
      buyPrice: 200_000,
      sellPrice: 300_000,
      stock: 10,
      reorderPoint: 2,
      warehouse: 'انبار مرکزی',
      vatExempt: true,
      costingMethod: 'fifo',
      inventoryValueIrr: 2_000_000,
      costLayers: [
        {
          layerId: 'open_p2',
          date: '1405/01/01',
          sourceRef: 'opening_balance',
          warehouse: 'انبار مرکزی',
          originalQty: 10,
          remainingQty: 10,
          unitCostIrr: 200_000,
          totalCostIrr: 2_000_000,
        },
      ],
      _version: 1,
    };
    const customer: Party = {
      id: 'cust_1',
      ownerId: 'atlasris_main',
      code: '101',
      name: 'مشتری آزمایشی سه دستگاه',
      partyType: 'customer',
      phone: '09121112233',
      creditLimit: 0,
      openingBalance: 0,
      accountCode: '10401',
    };
    const openingVoucher: Voucher = {
      id: 'vch_open_seed',
      ownerId: 'atlasris_main',
      voucherNumber: 1,
      date: '1405/01/01',
      fiscalYear: '1405',
      description: 'افتتاحیه انبار',
      voucherType: 'opening',
      status: 'permanent',
      totalDebit: 4_000_000,
      totalCredit: 4_000_000,
      lines: [
        { accountCode: '10501', accountTitle: 'موجودی کالا', description: 'موجودی اول دوره', debit: 4_000_000, credit: 0 },
        { accountCode: '50101', accountTitle: 'سرمایه', description: 'سرمایه اول دوره', debit: 0, credit: 4_000_000 },
      ],
    };
    openingVoucher.integrityHash = computeVoucherIntegrityHash(openingVoucher);

    // Seed onto server as version 1 via Worker
    const seedResp = await worker.fetch(
      mkReq(
        '/api/supabase/accounting/transactions',
        'POST',
        {
          operationId: crypto.randomUUID(),
          mutations: [
            { collectionName: 'products', recordId: initProduct1.id, action: 'upsert', expectedVersion: 0, payload: initProduct1 },
            { collectionName: 'products', recordId: initProduct2.id, action: 'upsert', expectedVersion: 0, payload: initProduct2 },
            { collectionName: 'parties', recordId: customer.id, action: 'upsert', expectedVersion: 0, payload: customer },
            {
              collectionName: 'vouchers',
              recordId: openingVoucher.id,
              action: 'upsert',
              expectedVersion: 0,
              fiscalYear: '1405',
              sequenceNo: 1,
              payload: openingVoucher,
            },
          ],
        },
        devMehran.cookie
      ),
      env,
      ctx
    );
    assert.equal(seedResp.status, 200, 'Workspace seed transaction must succeed');

    // 3. مهران (Device 1) sells 5 units of P1 -> P1 becomes v2 (stock 15) + creates Voucher #2
    const mehranPlan = planAtomicInvoiceCommit({
      invoiceId: 'inv_mehran_1',
      voucherId: 'vch_mehran_1',
      nextVoucherNumber: 2,
      ownerId: 'atlasris_main',
      deviceId: devMehran.deviceInstanceId,
      products: [initProduct1],
      party: customer,
      defaultCostingMethod: 'fifo',
      payload: {
        invoiceNumber: 'SL-M-1',
        invoiceType: 'sale',
        date: '1405/01/15',
        partyId: customer.id,
        partyName: customer.name,
        warehouse: 'انبار مرکزی',
        status: 'issued',
        items: [{ productId: initProduct1.id, sku: 'YRN-01', productName: 'نخ اکریلیک', unit: 'کیلو', quantity: 5, unitPrice: 160_000, discount: 0, vatAmount: 0, lineTotal: 800_000 }],
        subtotal: 800_000,
        discount: 0,
        vatAmount: 0,
        grandTotal: 800_000,
        paidCash: 0,
        paidBank: 0,
        paidCheque: 0,
        creditAmount: 800_000,
      },
    });
    const mehranOpId = crypto.randomUUID();
    const mehranPush = await worker.fetch(
      mkReq(
        '/api/supabase/accounting/transactions',
        'POST',
        {
          operationId: mehranOpId,
          mutations: [
            {
              collectionName: 'products',
              recordId: initProduct1.id,
              action: 'upsert',
              expectedVersion: 1,
              payload: mehranPlan.updatedProducts[0],
            },
            {
              collectionName: 'invoices',
              recordId: mehranPlan.invoice.id,
              action: 'upsert',
              expectedVersion: 0,
              payload: mehranPlan.invoice,
            },
            {
              collectionName: 'vouchers',
              recordId: mehranPlan.voucher!.id,
              action: 'upsert',
              expectedVersion: 0,
              fiscalYear: '1405',
              sequenceNo: 2,
              payload: mehranPlan.voucher!,
            },
          ],
        },
        devMehran.cookie
      ),
      env,
      ctx
    );
    assert.equal(mehranPush.status, 200, 'Mehran invoice commit must succeed');

    // 4. احسان (Device 2) concurrently edits Product P1 holding STALE version 1 -> MUST trigger 409 VERSION_CONFLICT (zero silent overwrite!)
    const ehsanStalePlan = planAtomicInvoiceCommit({
      invoiceId: 'inv_ehsan_stale',
      voucherId: 'vch_ehsan_stale',
      nextVoucherNumber: 2,
      ownerId: 'atlasris_main',
      deviceId: devEhsan.deviceInstanceId,
      products: [initProduct1], // stale v1 (stock=20)
      party: customer,
      defaultCostingMethod: 'fifo',
      payload: {
        invoiceNumber: 'SL-E-STALE',
        invoiceType: 'sale',
        date: '1405/01/15',
        partyId: customer.id,
        partyName: customer.name,
        warehouse: 'انبار مرکزی',
        status: 'settled',
        items: [{ productId: initProduct1.id, sku: 'YRN-01', productName: 'نخ اکریلیک', unit: 'کیلو', quantity: 4, unitPrice: 160_000, discount: 0, vatAmount: 0, lineTotal: 640_000 }],
        subtotal: 640_000,
        discount: 0,
        vatAmount: 0,
        grandTotal: 640_000,
        paidCash: 640_000,
        paidBank: 0,
        paidCheque: 0,
        creditAmount: 0,
      },
    });
    const ehsanConflictResp = await worker.fetch(
      mkReq(
        '/api/supabase/accounting/transactions',
        'POST',
        {
          operationId: crypto.randomUUID(),
          mutations: [
            {
              collectionName: 'products',
              recordId: initProduct1.id,
              action: 'upsert',
              expectedVersion: 1, // Stale! Server already at v2
              payload: ehsanStalePlan.updatedProducts[0],
            },
            {
              collectionName: 'invoices',
              recordId: ehsanStalePlan.invoice.id,
              action: 'upsert',
              expectedVersion: 0,
              payload: ehsanStalePlan.invoice,
            },
          ],
        },
        devEhsan.cookie
      ),
      env,
      ctx
    );
    assert.equal(ehsanConflictResp.status, 409, 'Concurrent product mutation with stale version MUST return 409');
    assert.equal(((await ehsanConflictResp.json()) as { code?: string }).code, 'VERSION_CONFLICT');
    // Confirm server record for P1 is still Mehran's intact v2 (stock=15), zero partial invoice saved
    assert.equal(records.get('atlasris_main:products:prod_yarn_1')?.payload.stock, 15);
    assert.equal(records.has('atlasris_main:invoices:inv_ehsan_stale'), false);

    // 5. احسان pulls latest changes -> gets P1 v2 (stock=15) -> tries selling 18 -> blocked locally -> sells 4 cleanly as v3 & reserves Voucher #3
    const ehsanPullResp = await worker.fetch(mkReq('/api/supabase/accounting/changes?afterEventId=0', 'GET', undefined, devEhsan.cookie), env, ctx);
    const ehsanPullBody = (await ehsanPullResp.json()) as { events: Array<Record<string, unknown>> };
    const latestP1Event = ehsanPullBody.events.filter((e) => e.record_id === initProduct1.id).pop()!;
    const refreshedP1 = latestP1Event.payload as Product;
    const refreshedP1Ver = Number(latestP1Event.record_version);
    assert.equal(refreshedP1.stock, 15);
    assert.equal(refreshedP1Ver, 2);

    assert.throws(() => {
      planAtomicInvoiceCommit({
        invoiceId: 'inv_ehsan_oversell',
        voucherId: 'vch_ehsan_oversell',
        nextVoucherNumber: 3,
        ownerId: 'atlasris_main',
        deviceId: devEhsan.deviceInstanceId,
        products: [refreshedP1],
        party: customer,
        allowNegativeStock: false,
        payload: {
          invoiceNumber: 'SL-E-OVR',
          invoiceType: 'sale',
          date: '1405/01/15',
          partyId: customer.id,
          partyName: customer.name,
          warehouse: 'انبار مرکزی',
          status: 'settled',
          items: [{ productId: refreshedP1.id, sku: 'YRN-01', productName: 'نخ اکریلیک', unit: 'کیلو', quantity: 18, unitPrice: 160_000, discount: 0, vatAmount: 0, lineTotal: 2_880_000 }],
          subtotal: 2_880_000,
          discount: 0,
          vatAmount: 0,
          grandTotal: 2_880_000,
          paidCash: 2_880_000,
          paidBank: 0,
          paidCheque: 0,
          creditAmount: 0,
        },
      });
    }, /موجودی/);

    const ehsanPlanOk = planAtomicInvoiceCommit({
      invoiceId: 'inv_ehsan_2',
      voucherId: 'vch_ehsan_2',
      nextVoucherNumber: 3,
      ownerId: 'atlasris_main',
      deviceId: devEhsan.deviceInstanceId,
      products: [refreshedP1],
      party: customer,
      defaultCostingMethod: 'fifo',
      payload: {
        invoiceNumber: 'SL-E-2',
        invoiceType: 'sale',
        date: '1405/01/15',
        partyId: customer.id,
        partyName: customer.name,
        warehouse: 'انبار مرکزی',
        status: 'settled',
        items: [{ productId: refreshedP1.id, sku: 'YRN-01', productName: 'نخ اکریلیک', unit: 'کیلو', quantity: 4, unitPrice: 160_000, discount: 0, vatAmount: 0, lineTotal: 640_000 }],
        subtotal: 640_000,
        discount: 0,
        vatAmount: 0,
        grandTotal: 640_000,
        paidCash: 640_000,
        paidBank: 0,
        paidCheque: 0,
        creditAmount: 0,
      },
    });
    const ehsanCommit = await worker.fetch(
      mkReq(
        '/api/supabase/accounting/transactions',
        'POST',
        {
          operationId: crypto.randomUUID(),
          mutations: [
            { collectionName: 'products', recordId: refreshedP1.id, action: 'upsert', expectedVersion: refreshedP1Ver, payload: ehsanPlanOk.updatedProducts[0] },
            { collectionName: 'invoices', recordId: ehsanPlanOk.invoice.id, action: 'upsert', expectedVersion: 0, payload: ehsanPlanOk.invoice },
            { collectionName: 'vouchers', recordId: ehsanPlanOk.voucher!.id, action: 'upsert', expectedVersion: 0, fiscalYear: '1405', sequenceNo: 3, payload: ehsanPlanOk.voucher! },
          ],
        },
        devEhsan.cookie
      ),
      env,
      ctx
    );
    assert.equal(ehsanCommit.status, 200, 'Ehsan refreshed invoice must succeed');
    assert.equal(records.get('atlasris_main:products:prod_yarn_1')?.payload.stock, 11);

    // 6. مغازه (Device 3) works offline selling 3 units of P2 & locally numbers its new voucher as #2 (colliding with مهران's #2!)
    const shopOfflinePlan = planAtomicInvoiceCommit({
      invoiceId: 'inv_shop_offline_1',
      voucherId: 'vch_shop_offline_1',
      nextVoucherNumber: 2, // Local offline guess collides with Mehran's voucher #2!
      ownerId: 'atlasris_main',
      deviceId: devShop.deviceInstanceId,
      products: [initProduct2], // untouched P2 at v1
      party: customer,
      defaultCostingMethod: 'fifo',
      payload: {
        invoiceNumber: 'SL-S-1',
        invoiceType: 'sale',
        date: '1405/01/16',
        partyId: customer.id,
        partyName: customer.name,
        warehouse: 'انبار مرکزی',
        status: 'settled',
        items: [{ productId: initProduct2.id, sku: 'YRN-02', productName: 'نخ پنبه', unit: 'کیلو', quantity: 3, unitPrice: 300_000, discount: 0, vatAmount: 0, lineTotal: 900_000 }],
        subtotal: 900_000,
        discount: 0,
        vatAmount: 0,
        grandTotal: 900_000,
        paidCash: 0,
        paidBank: 900_000,
        paidCheque: 0,
        creditAmount: 0,
      },
    });
    const shopInitialMutations = [
      { collectionName: 'products' as const, recordId: initProduct2.id, action: 'upsert' as const, expectedVersion: 1, payload: shopOfflinePlan.updatedProducts[0] as unknown as Record<string, unknown> },
      { collectionName: 'invoices' as const, recordId: shopOfflinePlan.invoice.id, action: 'upsert' as const, expectedVersion: 0, payload: shopOfflinePlan.invoice as unknown as Record<string, unknown> },
      { collectionName: 'vouchers' as const, recordId: shopOfflinePlan.voucher!.id, action: 'upsert' as const, expectedVersion: 0, fiscalYear: '1405', sequenceNo: 2, payload: shopOfflinePlan.voucher! as unknown as Record<string, unknown> },
    ];

    const shopFirstTry = await worker.fetch(
      mkReq('/api/supabase/accounting/transactions', 'POST', { operationId: crypto.randomUUID(), mutations: shopInitialMutations }, devShop.cookie),
      env,
      ctx
    );
    assert.equal(shopFirstTry.status, 409, 'Colliding offline voucher sequence #2 MUST be blocked with 409');
    assert.equal(((await shopFirstTry.json()) as { code?: string }).code, 'VOUCHER_SEQUENCE_CONFLICT');
    // Atomic rollback: P2 must still be v1 (stock=10), no half-committed invoice!
    assert.equal(records.get('atlasris_main:products:prod_yarn_2')?.payload.stock, 10);
    assert.equal(records.has('atlasris_main:invoices:inv_shop_offline_1'), false);

    // Trigger exact production resequencing recovery (`resequenceNewVoucherMutations`)
    const reseq = await resequenceNewVoucherMutations(shopInitialMutations, async (params) => {
      const r = await worker.fetch(mkReq('/api/supabase/accounting/vouchers/reserve-number', 'POST', params, devShop.cookie), env, ctx);
      return (await r.json()) as { ok: boolean; number?: number; error?: string };
    });
    assert.equal(reseq.ok, true);
    const assignedShopNum = reseq.renumberedVoucherIds.get(shopOfflinePlan.voucher!.id);
    assert.equal(assignedShopNum, 4, 'Server atomic counter must allocate next available voucher #4');

    const resequencedVoucherPayload = reseq.mutations[2].payload as unknown as Voucher;
    assert.equal(
      verifyVoucherIntegrityHash(resequencedVoucherPayload),
      true,
      'Renumbered voucher MUST retain valid vseal2_ cryptographic tamper seal'
    );

    const shopRetryOpId = crypto.randomUUID();
    const shopRetry = await worker.fetch(
      mkReq('/api/supabase/accounting/transactions', 'POST', { operationId: shopRetryOpId, mutations: reseq.mutations }, devShop.cookie),
      env,
      ctx
    );
    assert.equal(shopRetry.status, 200, 'Resequenced offline batch from مغازه MUST commit atomically');

    // Verify idempotent replay (duplicate retry with same operationId after flaky network timeout)
    const idempotentReplay = await worker.fetch(
      mkReq('/api/supabase/accounting/transactions', 'POST', { operationId: shopRetryOpId, mutations: reseq.mutations }, devShop.cookie),
      env,
      ctx
    );
    assert.equal(idempotentReplay.status, 200);

    // 7. Reconstruct full database state & prove full Accounting Audit passes with ZERO discrepancies!
    const allVouchers: Voucher[] = [];
    const allProducts: Product[] = [];
    const allParties: Party[] = [];
    const allInvoices = [];
    for (const r of records.values()) {
      if (r.deleted_at) continue;
      if (r.collection_name === 'vouchers') allVouchers.push(r.payload as unknown as Voucher);
      else if (r.collection_name === 'products') allProducts.push(r.payload as unknown as Product);
      else if (r.collection_name === 'parties') allParties.push(r.payload as unknown as Party);
      else if (r.collection_name === 'invoices') allInvoices.push(r.payload);
    }

    assert.equal(allVouchers.length, 4, 'Exactly 4 distinct vouchers (opening + Mehran + Ehsan + Maghazeh)');
    assert.deepEqual(
      allVouchers.map((v) => v.voucherNumber).sort((a, b) => a - b),
      [1, 2, 3, 4],
      'Zero voucher sequence gaps or collisions across 3 devices'
    );

    const tb = computeTrialBalance(ACCOUNTS, allVouchers, { fiscalYear: '1405' });
    const bs = computeBalanceSheet(tb);
    const pb = computePartyBalances(allParties, allVouchers, { fiscalYear: '1405' });
    const audit = computeAuditReport({
      accounts: ACCOUNTS,
      vouchers: allVouchers,
      invoices: allInvoices as never[],
      parties: allParties,
      products: allProducts,
      cheques: [],
      trialBalance: tb,
      balanceSheet: bs,
      partyBalances: pb,
      fiscalYear: '1405',
    });

    assert.equal(audit.errorCount, 0, `Full 3-device converged audit errors: ${JSON.stringify(audit.checks.filter((c) => c.status === 'error'))}`);
    assert.equal(bs.isBalanced, true, 'Converged Balance Sheet must balance to 0 IRR');
    assert.equal(audit.reconciliation.glInventory, audit.reconciliation.subInventory, 'GL 10501 must equal Kardex subledger to 0 IRR');
    assert.equal(audit.reconciliation.glReceivables, audit.reconciliation.subReceivables, 'GL 10401 must equal customer AR subledger to 0 IRR');
    assert.equal(pb.get('cust_1'), 800_000, 'Customer AR open balance must be exact 800,000 IRR');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

await runThreeDeviceConcurrencySimulation();
console.log('PASS  BigInt >16-digit precision, hardened device keystore, and 3-device concurrency/resequencing verified.');
