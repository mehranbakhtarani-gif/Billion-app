import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  IrrBoundaryError,
  addIrr,
  allocateProportionalIrr,
  assertStrictIntegerIrr,
  isStrictSafeIntegerIrr,
  mulDivRoundIrr,
  mulQtyByIrr,
  subIrr,
  sumIrr,
  sumIrrBigInt,
  toExactIrr,
  toExactIrrBigInt,
} from '../src/lib/moneyMath';
import {
  buildInvoiceVoucherLines,
  computeAuditReport,
  computeBalanceSheet,
  computeIncomeStatement,
  computeTrialBalance,
  computeVoucherIntegrityHash,
  planAtomicInvoiceCommit,
  validateVoucherPayload,
  verifyVoucherIntegrityHash,
} from '../src/lib/accountingEngine';
import {
  applyInventoryMovementStep,
  planWarehouseTransfer,
  recalculateInventoryLedger,
} from '../src/lib/inventoryCostingEngine';
import {
  getFiscalYearEndShamsiDate,
  isJalaliLeapYear,
  isValidJalaliDate,
} from '../src/lib/jalaliCalendar';
import {
  assertOperationalVoucherBalanced,
  OperationalRevisionConflictError,
  saveOperationalWorkspaceTx,
} from '../src/lib/operationalDb';
import {
  mergeWorkspacesDeterministicLWW,
  tagSnapshotWithSyncMetadata,
} from '../src/lib/localFolderDexieDb';
import {
  allocateDeviceInventoryQuotas,
  checkOfflineQuotaAvailability,
  detectMultiDeviceInventoryOversell,
} from '../src/lib/offlineInventoryQuota';
import { resequenceNewVoucherMutations } from '../src/hooks/useDualCloudSync';
import { createHolooSeedData } from '../src/data/holooSeed';
import type { Invoice, Party, Product, Voucher } from '../src/types/accounting';
import worker from '../worker/index.js';

const INITIAL_ACCOUNTS = createHolooSeedData('atlasris_main').accounts;

const ORIGIN = 'https://mehranbakhtarani-gif.github.io';
const SUPABASE_URL = 'https://hardeningaudit.supabase.co';
const SERVICE_KEY = 'sb_secret_hardening_audit_service_key_2026_holoo';
const ENROLL_SECRET = 'HOLOO-AUDIT-ENROLL-9942';

function makeCustomer(): Party {
  return {
    id: 'cust_audit_1',
    ownerId: 'atlasris_main',
    code: '101',
    name: 'مشتری ممیزی عمیق',
    partyType: 'customer',
    phone: '09120001122',
    creditLimit: 0,
    openingBalance: 0,
    accountCode: '10401',
  };
}

function makeProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: 'prod_audit_1',
    ownerId: 'atlasris_main',
    sku: 'YRN-AUDIT-1',
    name: 'نخ اکریلیک صادراتی',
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
        layerId: 'layer_open_1',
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
    ...overrides,
  };
}

function testMonetaryPrecisionAndAccountingEngine() {
  // 1. Strict integer IRR guards
  assert.equal(isStrictSafeIntegerIrr(0), true);
  assert.equal(isStrictSafeIntegerIrr(1_500_000), true);
  assert.equal(isStrictSafeIntegerIrr(100.5), false);
  assert.equal(isStrictSafeIntegerIrr(Number.NaN), false);
  assert.equal(isStrictSafeIntegerIrr(Number.MAX_SAFE_INTEGER + 10), false);
  assert.throws(() => assertStrictIntegerIrr(123.45, 'مبلغ تست'), /عدد صحیح ریالی/);
  assert.equal(toExactIrrBigInt(4_500_000_000_000_000), 4_500_000_000_000_000n);
  assert.equal(sumIrrBigInt([4_500_000_000_000_000, 4_500_000_000_000_000, 1]), 9_000_000_000_000_001n);
  assert.throws(() => sumIrrBigInt([5_000_000_000_000_000, 5_000_000_000_000_000, 1]), IrrBoundaryError);
  assert.throws(() => sumIrr([6_000_000_000_000_000, 6_000_000_000_000_000]), IrrBoundaryError);
  assert.throws(() => addIrr(Number.MAX_SAFE_INTEGER, 1), IrrBoundaryError);
  assert.throws(() => subIrr(-Number.MAX_SAFE_INTEGER, 1), IrrBoundaryError);
  assert.throws(() => toExactIrr('9007199254740992'), IrrBoundaryError);
  assert.throws(() => mulQtyByIrr(Number.MAX_SAFE_INTEGER, 2), IrrBoundaryError);

  // 2. BigInt exact proportional allocation & mulDivRoundIrr above 2^53-1 intermediate product
  const hugeTotal = 3_000_000_000_000_001; // > 3e15 IRR
  const shares = allocateProportionalIrr(hugeTotal, [1, 1, 1]);
  assert.equal(sumIrrBigInt(shares), BigInt(hugeTotal), 'BigInt Hamilton allocation must conserve exact Rial sum');
  assert.equal(mulDivRoundIrr(9_000_000_000_000_000, 1.25, 3.75), 3_000_000_000_000_000);

  // 3. validateVoucherPayload rejects fractional Rials and non-numeric strings
  const fracRes = validateVoucherPayload({
    accounts: INITIAL_ACCOUNTS,
    payload: {
      date: '1405/01/15',
      description: 'سند با اعشار ریالی نامعتبر',
      voucherType: 'general',
      lines: [
        { accountCode: '10101', accountTitle: 'صندوق', description: 'بدهکار', debit: 1000.5, credit: 0 },
        { accountCode: '60101', accountTitle: 'فروش', description: 'بستانکار', debit: 0, credit: 1000.5 },
      ],
    },
  });
  assert.equal(fracRes.valid, false);
  assert.match(fracRes.errors.join(' '), /صحیح ریالی/);

  const strRes = validateVoucherPayload({
    accounts: INITIAL_ACCOUNTS,
    payload: {
      date: '1405/01/15',
      description: 'سند با مقدار متنی نامعتبر',
      voucherType: 'general',
      lines: [
        { accountCode: '10101', accountTitle: 'صندوق', description: 'بدهکار', debit: 'abc' as unknown as number, credit: 0 },
        { accountCode: '60101', accountTitle: 'فروش', description: 'بستانکار', debit: 0, credit: 1000 },
      ],
    },
  });
  assert.equal(strRes.valid, false);

  // 4. BigInt Trial Balance, Balance Sheet, Income Statement & Audit Report catch 1-Rial drift cleanly within MAX_SAFE_INTEGER
  //    and reject aggregates > Number.MAX_SAFE_INTEGER
  const hugeAmt = 4_500_000_000_000_000; // 4.5e15; 2 * 4.5e15 + 1 = 9_000_000_000_000_001 <= Number.MAX_SAFE_INTEGER
  const v1: Voucher = {
    id: 'v_huge_1',
    ownerId: 'atlasris_main',
    voucherNumber: 1,
    date: '1405/01/01',
    fiscalYear: '1405',
    description: 'سند کلان ۱',
    voucherType: 'general',
    status: 'permanent',
    totalDebit: hugeAmt,
    totalCredit: hugeAmt,
    lines: [
      { accountCode: '10101', accountTitle: 'صندوق', description: 'د', debit: hugeAmt, credit: 0 },
      { accountCode: '50101', accountTitle: 'سرمایه', description: 'ب', debit: 0, credit: hugeAmt },
    ],
  };
  const v2Drift: Voucher = {
    id: 'v_huge_2',
    ownerId: 'atlasris_main',
    voucherNumber: 2,
    date: '1405/01/02',
    fiscalYear: '1405',
    description: 'سند کلان با اختلاف ۱ ریال',
    voucherType: 'general',
    status: 'permanent',
    totalDebit: hugeAmt + 1,
    totalCredit: hugeAmt,
    lines: [
      { accountCode: '10201', accountTitle: 'بانک', description: 'د', debit: hugeAmt + 1, credit: 0 },
      { accountCode: '60101', accountTitle: 'فروش', description: 'ب', debit: 0, credit: hugeAmt },
    ],
  };
  const tb = computeTrialBalance(INITIAL_ACCOUNTS, [v1, v2Drift]);
  const tbDebitBig = sumIrrBigInt(tb.map((r) => r.balanceDebit));
  const tbCreditBig = sumIrrBigInt(tb.map((r) => r.balanceCredit));
  assert.equal(tbDebitBig - tbCreditBig, 1n, 'Trial balance BigInt sum must preserve exact 1-Rial imbalance within MAX_SAFE_INTEGER');
  const bsDrift = computeBalanceSheet(tb);
  assert.equal(bsDrift.isBalanced, false, 'Balance Sheet MUST detect 1-Rial imbalance');
  assert.throws(
    () =>
      computeTrialBalance(INITIAL_ACCOUNTS, [
        { ...v1, totalDebit: 6_000_000_000_000_000, totalCredit: 6_000_000_000_000_000, lines: [
          { accountCode: '10101', accountTitle: 'صندوق', description: 'د', debit: 6_000_000_000_000_000, credit: 0 },
          { accountCode: '50101', accountTitle: 'سرمایه', description: 'ب', debit: 0, credit: 6_000_000_000_000_000 },
        ]},
        { ...v2Drift, totalDebit: 6_000_000_000_000_000, totalCredit: 6_000_000_000_000_000, lines: [
          { accountCode: '10101', accountTitle: 'صندوق', description: 'د', debit: 6_000_000_000_000_000, credit: 0 },
          { accountCode: '50101', accountTitle: 'سرمایه', description: 'ب', debit: 0, credit: 6_000_000_000_000_000 },
        ]},
      ]),
    IrrBoundaryError
  );
  const audit = computeAuditReport({
    accounts: INITIAL_ACCOUNTS,
    vouchers: [v1, v2Drift],
    invoices: [],
    parties: [],
    products: [],
    cheques: [],
    trialBalance: tb,
    balanceSheet: bsDrift,
    partyBalances: new Map<string, number>(),
  });
  const vchCheck = audit.checks.find((c) => c.id === 'voucher-balance');
  const tbCheck = audit.checks.find((c) => c.id === 'trial-balance');
  assert.equal(vchCheck?.status, 'error', 'Audit voucher-balance MUST flag error on 1-Rial drift above 2^53-1');
  assert.equal(tbCheck?.status, 'error', 'Audit trial-balance MUST flag error on 1-Rial drift above 2^53-1');

  // Balanced large voucher checks for IncomeStatement & BalanceSheet
  const v2Balanced: Voucher = {
    ...v2Drift,
    totalDebit: hugeAmt,
    totalCredit: hugeAmt,
    lines: [
      { accountCode: '10201', accountTitle: 'بانک', description: 'د', debit: hugeAmt, credit: 0 },
      { accountCode: '60101', accountTitle: 'فروش', description: 'ب', debit: 0, credit: hugeAmt },
    ],
  };
  const tbBalanced = computeTrialBalance(INITIAL_ACCOUNTS, [v1, v2Balanced]);
  const pnl = computeIncomeStatement(tbBalanced);
  assert.equal(pnl.grossSales, hugeAmt);
  const bs = computeBalanceSheet(tbBalanced);
  assert.equal(bs.isBalanced, true);

  // 5. buildInvoiceVoucherLines & planAtomicInvoiceCommit reject vat > grandTotal, discount > subtotal & fractional Rials
  const cust = makeCustomer();
  const prod = makeProduct();

  assert.throws(() => {
    buildInvoiceVoucherLines(
      {
        id: 'inv_bad_vat',
        ownerId: 'atlasris_main',
        invoiceNumber: 'INV-BAD-VAT',
        invoiceType: 'sale',
        date: '1405/01/10',
        partyId: cust.id,
        partyName: cust.name,
        warehouse: 'انبار مرکزی',
        status: 'settled',
        items: [],
        subtotal: 1_000_000,
        discount: 0,
        vatAmount: 1_500_000,
        grandTotal: 1_000_000,
        paidCash: 1_000_000,
        paidBank: 0,
        paidCheque: 0,
        creditAmount: 0,
      } as Invoice,
      0
    );
  }, /مالیات/);

  assert.throws(() => {
    planAtomicInvoiceCommit({
      invoiceId: 'inv_frac_price',
      voucherId: 'vch_frac_price',
      nextVoucherNumber: 2,
      ownerId: 'atlasris_main',
      deviceId: 'dev_audit_1',
      products: [prod],
      party: cust,
      payload: {
        invoiceNumber: 'SL-FRAC',
        invoiceType: 'sale',
        date: '1405/01/12',
        partyId: cust.id,
        partyName: cust.name,
        warehouse: 'انبار مرکزی',
        status: 'settled',
        items: [
          {
            productId: prod.id,
            sku: prod.sku,
            productName: prod.name,
            unit: prod.unit,
            quantity: 1,
            unitPrice: 100_000.5,
            discount: 0,
            vatAmount: 0,
            lineTotal: 100_000.5,
          },
        ],
        subtotal: 100_000.5,
        discount: 0,
        vatAmount: 0,
        grandTotal: 100_000.5,
        paidCash: 100_000.5,
        paidBank: 0,
        paidCheque: 0,
        creditAmount: 0,
      },
    });
  }, /صحیح ریالی/);

  assert.throws(() => {
    planAtomicInvoiceCommit({
      invoiceId: 'inv_bad_disc',
      voucherId: 'vch_bad_disc',
      nextVoucherNumber: 2,
      ownerId: 'atlasris_main',
      deviceId: 'dev_audit_1',
      products: [prod],
      party: cust,
      payload: {
        invoiceNumber: 'SL-DISC',
        invoiceType: 'sale',
        date: '1405/01/12',
        partyId: cust.id,
        partyName: cust.name,
        warehouse: 'انبار مرکزی',
        status: 'settled',
        items: [
          {
            productId: prod.id,
            sku: prod.sku,
            productName: prod.name,
            unit: prod.unit,
            quantity: 1,
            unitPrice: 300_000,
            discount: 0,
            vatAmount: 0,
            lineTotal: 300_000,
          },
        ],
        subtotal: 300_000,
        discount: 400_000,
        vatAmount: 0,
        grandTotal: 0,
        paidCash: 0,
        paidBank: 0,
        paidCheque: 0,
        creditAmount: 0,
      },
    });
  }, /تخفیف/);

  // 6. Jalali leap year boundaries
  assert.equal(isJalaliLeapYear(1403), true);
  assert.equal(isJalaliLeapYear(1404), false);
  assert.equal(isValidJalaliDate('1403/12/30'), true);
  assert.equal(isValidJalaliDate('1404/12/30'), false);
  assert.equal(getFiscalYearEndShamsiDate('1403'), '1403/12/30');
  assert.equal(getFiscalYearEndShamsiDate('1404'), '1404/12/29');
  console.log('  ✓ 1. Monetary precision, BigInt >2^53-1 ledger guards, invoice rejection & Jalali calendar passed');
}

function testInventoryAndCostingHardening() {
  // 1. 4-decimal fractional weights preserved without 2-decimal truncation in FIFO, MWA, Periodic & Kardex
  const prod = makeProduct({
    stock: 12.3455,
    buyPrice: 200_000,
    inventoryValueIrr: 2_469_100,
    costLayers: [
      {
        layerId: 'l_dec',
        date: '1405/01/01',
        sourceRef: 'opening_balance',
        warehouse: 'انبار مرکزی',
        originalQty: 12.3455,
        remainingQty: 12.3455,
        unitCostIrr: 200_000,
        totalCostIrr: 2_469_100,
      },
    ],
  });

  const ledgerFifo = recalculateInventoryLedger({
    productId: prod.id,
    costingMethod: 'fifo',
    openingQty: 12.3455,
    openingValueIrr: 2_469_100,
    openingDate: '1405/01/01',
    warehouse: 'انبار مرکزی',
    movements: [
      {
        id: 'm1',
        date: '1405/01/05',
        kind: 'sale',
        productId: prod.id,
        warehouse: 'انبار مرکزی',
        qty: 3.1255,
      },
    ],
  });
  assert.equal(ledgerFifo.finalState.stockQty, 9.22, 'FIFO closingQty must retain 4-decimal precision');
  const saleKardex = ledgerFifo.kardex.find((k) => k.movementId === 'm1');
  assert.ok(saleKardex, 'Sale movement must appear in Kardex');
  assert.equal(saleKardex.outQty, 3.1255, 'Kardex outQty MUST NOT truncate 4-decimal weights to 2 decimals');
  assert.equal(saleKardex.balanceQty, 9.22);
  assert.equal(ledgerFifo.totalSalesQty, 3.1255);
  assert.equal(
    2_469_100 + ledgerFifo.totalPurchasesValueIrr - ledgerFifo.totalCogsIrr,
    ledgerFifo.finalState.totalValueIrr,
    'Inventory valuation conservation must hold with 0 IRR delta'
  );

  const ledgerMwa = recalculateInventoryLedger({
    productId: prod.id,
    costingMethod: 'moving_average',
    openingQty: 12.3455,
    openingValueIrr: 2_469_100,
    openingDate: '1405/01/01',
    warehouse: 'انبار مرکزی',
    movements: [
      {
        id: 'm1',
        date: '1405/01/05',
        kind: 'sale',
        productId: prod.id,
        warehouse: 'انبار مرکزی',
        qty: 3.1255,
      },
    ],
  });
  assert.equal(ledgerMwa.finalState.stockQty, 9.22);
  assert.equal(
    2_469_100 + ledgerMwa.totalPurchasesValueIrr - ledgerMwa.totalCogsIrr,
    ledgerMwa.finalState.totalValueIrr,
    'MWA valuation conservation must hold with 0 IRR delta'
  );

  // 2. planWarehouseTransfer preserves 4-decimal weight (no roundQty2 truncation)
  const transfer = planWarehouseTransfer({
    state: {
      productId: prod.id,
      costingMethod: 'fifo',
      stockQty: prod.stock,
      totalValueIrr: prod.inventoryValueIrr!,
      weightedAvgUnitCostIrr: prod.buyPrice,
      layers: prod.costLayers!,
    },
    fromWarehouse: 'انبار مرکزی',
    toWarehouse: 'انبار کارگاه',
    qty: 2.3455,
    date: '1405/01/06',
    transferId: 'TR-100',
  });
  assert.equal(transfer.qty, 2.3455, 'Warehouse transfer must preserve 4-decimal weight');
  assert.equal(transfer.pnlImpactIrr, 0);

  // 3. Negative cost explicitly rejected (never clamped silently to 0)
  assert.throws(() => {
    applyInventoryMovementStep(
      {
        productId: prod.id,
        costingMethod: 'fifo',
        stockQty: 5,
        totalValueIrr: 1_000_000,
        weightedAvgUnitCostIrr: 200_000,
        layers: [
          {
            layerId: 'l1',
            date: '1405/01/01',
            sourceRef: 'open',
            warehouse: 'انبار مرکزی',
            originalQty: 5,
            remainingQty: 5,
            unitCostIrr: 200_000,
            totalCostIrr: 1_000_000,
          },
        ],
      },
      {
        id: 'neg_cost',
        date: '1405/01/02',
        kind: 'purchase',
        productId: prod.id,
        warehouse: 'انبار مرکزی',
        qty: 2,
        unitCostIrr: -50_000,
      }
    );
  }, /منفی/);

  // 4. Negative stock hard-blocked
  assert.throws(() => {
    applyInventoryMovementStep(
      {
        productId: prod.id,
        costingMethod: 'fifo',
        stockQty: 5,
        totalValueIrr: 1_000_000,
        weightedAvgUnitCostIrr: 200_000,
        layers: [
          {
            layerId: 'l1',
            date: '1405/01/01',
            sourceRef: 'open',
            warehouse: 'انبار مرکزی',
            originalQty: 5,
            remainingQty: 5,
            unitCostIrr: 200_000,
            totalCostIrr: 1_000_000,
          },
        ],
      },
      {
        id: 'over_sale',
        date: '1405/01/02',
        kind: 'sale',
        productId: prod.id,
        warehouse: 'انبار مرکزی',
        qty: 6,
        allowNegativeStock: false,
      }
    );
  }, /موجودی/);

  // 5. Large IRR (> 10^14) proportional cost allocation via BigInt mulDivRoundIrr
  const hugeStep = applyInventoryMovementStep(
    {
      productId: 'prod_huge',
      costingMethod: 'fifo',
      stockQty: 3,
      totalValueIrr: 300_000_000_000_001,
      weightedAvgUnitCostIrr: 100_000_000_000_000,
      layers: [
        {
          layerId: 'l_huge',
          date: '1405/01/01',
          sourceRef: 'open',
          warehouse: 'انبار مرکزی',
          originalQty: 3,
          remainingQty: 3,
          unitCostIrr: 100_000_000_000_000,
          totalCostIrr: 300_000_000_000_001,
        },
      ],
    },
    {
      id: 'huge_sale',
      date: '1405/01/03',
      kind: 'sale',
      productId: 'prod_huge',
      warehouse: 'انبار مرکزی',
      qty: 1,
    }
  );
  assert.equal(
    hugeStep.cogsOrCostIrr + hugeStep.nextState.totalValueIrr,
    300_000_000_000_001,
    'Huge IRR FIFO split must conserve exact Rials'
  );
  console.log('  ✓ 2. Inventory 4-decimal precision, negative cost/stock blocks & BigInt valuation conservation passed');
}

async function testOperationalDbAndMultiTabGuards() {
  // 1. assertOperationalVoucherBalanced rejects fractional Rials & header mismatch
  assert.throws(() => {
    assertOperationalVoucherBalanced({
      id: 'v_op_frac',
      ownerId: 'atlasris_main',
      voucherNumber: 1,
      date: '1405/01/10',
      fiscalYear: '1405',
      description: 'اعشار',
      voucherType: 'general',
      status: 'draft',
      totalDebit: 100.5,
      totalCredit: 100.5,
      lines: [
        { accountCode: '10101', accountTitle: 'صندوق', description: 'د', debit: 100.5, credit: 0 },
        { accountCode: '60101', accountTitle: 'فروش', description: 'ب', debit: 0, credit: 100.5 },
      ],
    });
  }, /صحیح ریالی/);

  assert.throws(() => {
    assertOperationalVoucherBalanced({
      id: 'v_op_hdr',
      ownerId: 'atlasris_main',
      voucherNumber: 2,
      date: '1405/01/10',
      fiscalYear: '1405',
      description: 'عدم تطابق سربرگ',
      voucherType: 'general',
      status: 'draft',
      totalDebit: 2000,
      totalCredit: 2000,
      lines: [
        { accountCode: '10101', accountTitle: 'صندوق', description: 'د', debit: 1000, credit: 0 },
        { accountCode: '60101', accountTitle: 'فروش', description: 'ب', debit: 0, credit: 1000 },
      ],
    });
  }, /سربرگ/);

  // 2. OperationalRevisionConflictError carries exact expected vs actual revision
  const err = new OperationalRevisionConflictError(4, 7);
  assert.equal(err.code, 'LOCAL_REVISION_CONFLICT');
  assert.equal(err.expectedRevision, 4);
  assert.equal(err.actualRevision, 7);

  // 3. Mock IndexedDB stale-tab revision conflict verification via dbOverride in saveOperationalWorkspaceTx
  const storeData = new Map<string, Map<string, unknown>>();
  storeData.set('meta', new Map([['workspace_meta', { key: 'workspace_meta', localRevision: 9, updatedAt: new Date().toISOString() }]]));

  const mockDb = {
    objectStoreNames: { contains: () => true },
    transaction() {
      const tx: Record<string, unknown> = {
        objectStore(name: string) {
          if (!storeData.has(name)) storeData.set(name, new Map());
          const m = storeData.get(name)!;
          return {
            get(key: string) {
              const r: Record<string, unknown> = {};
              queueMicrotask(() => {
                r.result = m.get(key);
                if (typeof r.onsuccess === 'function') (r.onsuccess as () => void)();
              });
              return r;
            },
            put(val: Record<string, unknown>) {
              const k = String(val.id ?? val.code ?? val.key ?? val.operationId ?? '');
              m.set(k, val);
            },
            delete(key: string) {
              m.delete(key);
            },
            clear() {
              m.clear();
            },
          };
        },
        abort() {
          queueMicrotask(() => {
            if (typeof tx.onabort === 'function') (tx.onabort as () => void)();
          });
        },
      };
      return tx;
    },
    close() {},
  };

  await assert.rejects(
    () =>
      saveOperationalWorkspaceTx(
        {
          profile: {
            companyName: 'شرکت',
            fiscalYear: '1405',
            economicCode: '',
            nationalId: '',
            phone: '',
            address: '',
            defaultTaxRate: 10,
            defaultCostingMethod: 'fifo',
          } as unknown as Parameters<typeof saveOperationalWorkspaceTx>[0]['profile'],
          accounts: [],
          parties: [],
          products: [],
          vouchers: [],
          invoices: [],
          cheques: [],
          employees: [],
          assets: [],
          costCenters: [],
          currencies: [],
          exchangeRates: [],
          importDossiers: [],
          salesOrders: [],
          subcontractJobs: [],
          rbacOperators: [],
          auditLogs: [],
          localRevision: 5,
        },
        { expectedLocalRevision: 5, dbOverride: mockDb as unknown as IDBDatabase }
      ),
    (e: unknown) => e instanceof OperationalRevisionConflictError && e.expectedRevision === 5 && e.actualRevision === 9
  );
  console.log('  ✓ 3. IndexedDB operational voucher lock & multi-tab optimistic revision conflict passed');
}

function testLwwPermanentVoucherProtectionAndOversellPolicy() {
  // Scenario H: Stale/skewed clock attempting to overwrite OR tombstone-delete a permanent voucher
  const permanentVoucher: Voucher = {
    id: 'vch_sealed_101',
    ownerId: 'atlasris_main',
    voucherNumber: 101,
    date: '1405/01/15',
    fiscalYear: '1405',
    description: 'سند قطعی فروش اصلی',
    voucherType: 'sales',
    status: 'permanent',
    totalDebit: 1_000_000,
    totalCredit: 1_000_000,
    lines: [
      { accountCode: '10101', accountTitle: 'صندوق', description: 'نقد', debit: 1_000_000, credit: 0 },
      { accountCode: '60101', accountTitle: 'فروش', description: 'فروش', debit: 0, credit: 1_000_000 },
    ],
  };
  permanentVoucher.integrityHash = computeVoucherIntegrityHash(permanentVoucher);

  const localSnapJson = tagSnapshotWithSyncMetadata(
    JSON.stringify({ vouchers: [permanentVoucher] }),
    'device-mehran',
    '2026-04-04T10:00:00.000Z'
  );

  // Remote device has skewed future clock (+10 hours) attempting to tamper with the permanent voucher
  const tamperedRemoteJson = JSON.stringify({
    vouchers: [
      {
        ...permanentVoucher,
        description: 'تغییر غیرمجاز با ساعت جعلی',
        totalDebit: 500_000,
        totalCredit: 500_000,
        _updatedAt: '2026-04-04T20:00:00.000Z',
        _deviceId: 'device-ehsan',
      },
    ],
  });

  const mergeTamper = mergeWorkspacesDeterministicLWW(localSnapJson, tamperedRemoteJson, 'device-mehran');
  const mergedVouchers = (JSON.parse(mergeTamper.mergedSnapshotJson) as { vouchers: Voucher[] }).vouchers;
  assert.equal(mergedVouchers.length, 1);
  assert.equal(mergedVouchers[0].description, 'سند قطعی فروش اصلی', 'Permanent voucher MUST NOT be overwritten by skewed remote clock');
  assert.equal(mergedVouchers[0].totalDebit, 1_000_000);
  assert.equal(verifyVoucherIntegrityHash(mergedVouchers[0]), true);
  assert.ok(mergeTamper.protectedFinancialConflicts.length >= 1, 'Conflict MUST be logged in protectedFinancialConflicts');
  assert.match(mergeTamper.protectedFinancialConflicts[0].reason, /سند قطعی/);

  // Remote device with skewed future clock attempts to tombstone-delete the permanent voucher
  const remoteDeleteAttemptJson = JSON.stringify({
    vouchers: [
      {
        ...permanentVoucher,
        _deleted: true,
        _deletedAt: '2026-04-04T20:00:00.000Z',
        _updatedAt: '2026-04-04T20:00:00.000Z',
        _deviceId: 'device-ehsan',
      },
    ],
  });
  const mergeDelete = mergeWorkspacesDeterministicLWW(localSnapJson, remoteDeleteAttemptJson, 'device-mehran');
  const afterDelVouchers = (JSON.parse(mergeDelete.mergedSnapshotJson) as { vouchers: Voucher[] }).vouchers;
  assert.equal(afterDelVouchers.length, 1);
  assert.equal((afterDelVouchers[0] as unknown as Record<string, unknown>)._deleted, undefined, 'Permanent voucher MUST NOT be tombstone-deleted by LWW');
  assert.ok(mergeDelete.protectedFinancialConflicts.length >= 1);

  // Scenario E: 3-device offline overselling policy (stock = 10; مهران offline sells 7, احسان offline sells 6 => 13 > 10)
  const quotas = allocateDeviceInventoryQuotas({
    productId: 'prod_yarn_10',
    productName: 'نخ پنبه ۱۰ عددی',
    totalAvailableStock: 10,
    shares: [
      { deviceId: 'dev-mehran', deviceLabel: 'مهران', weight: 4 },
      { deviceId: 'dev-ehsan', deviceLabel: 'احسان', weight: 3 },
      { deviceId: 'dev-shop', deviceLabel: 'مغازه', weight: 3 },
    ],
  });
  assert.equal(
    quotas.reduce((s, q) => s + q.allocatedQuotaQty, 0),
    10,
    'Sum of independent offline device quotas must never exceed physical stock 10'
  );
  const mehranQuotaCheck = checkOfflineQuotaAvailability({
    productId: 'prod_yarn_10',
    productName: 'نخ پنبه ۱۰ عددی',
    deviceId: 'dev-mehran',
    deviceLabel: 'مهران',
    deviceQuotaQty: quotas[0].allocatedQuotaQty, // 4
    deviceAlreadySoldOfflineQty: 0,
    requestedQty: 7,
  });
  assert.equal(mehranQuotaCheck.allowed, false);
  assert.equal(mehranQuotaCheck.code, 'OFFLINE_DEVICE_QUOTA_EXCEEDED');

  // Even if both devices bypassed quotas, post-reconnect oversell detector MUST quarantine shortage = -3
  const oversell = detectMultiDeviceInventoryOversell({
    baselineProducts: [{ id: 'prod_yarn_10', name: 'نخ پنبه ۱۰ عددی', stock: 10 }],
    baselineInvoices: [],
    localProducts: [{ id: 'prod_yarn_10', name: 'نخ پنبه ۱۰ عددی', stock: 3 }],
    remoteProducts: [{ id: 'prod_yarn_10', name: 'نخ پنبه ۱۰ عددی', stock: 4 }],
    localInvoices: [
      {
        id: 'inv_m_off',
        invoiceType: 'sale',
        status: 'issued',
        items: [{ productId: 'prod_yarn_10', quantity: 7 }],
      },
    ],
    remoteInvoices: [
      {
        id: 'inv_e_off',
        invoiceType: 'sale',
        status: 'issued',
        items: [{ productId: 'prod_yarn_10', quantity: 6 }],
      },
    ],
  });
  assert.equal(oversell.hasOversellConflict, true);
  assert.equal(oversell.conflicts.length, 1);
  assert.equal(oversell.conflicts[0].combinedSoldQty, 13);
  assert.equal(oversell.conflicts[0].resultingCombinedStock, -3);
  assert.equal(oversell.conflicts[0].shortageQty, 3);
  console.log('  ✓ 4. LWW permanent-voucher protection (Scenario H) & 3-device offline oversell quota/detection (Scenario E) passed');
}

async function testWorkerThreeDeviceScenariosAndSecurityPocs() {
  const trustedDevices = new Map<string, Record<string, unknown>>();
  const bootstrapTokenAudit = 'hboot_hardening_mehran_01';
  const enrollmentGrants = new Map<string, Record<string, unknown>>([
    [
      'grant_boot_hardening_01',
      {
        grant_id: 'grant_boot_hardening_01',
        workspace_id: 'atlasris_main',
        target_label: 'مهران',
        target_role: 'admin',
        grant_token_hash: crypto.createHash('sha256').update(`atlasris_main:مهران:${bootstrapTokenAudit}`).digest('hex'),
        expires_at: new Date(Date.now() + 600_000).toISOString(),
        consumed_at: null,
        consumed_by_device: null,
      },
    ],
  ]);
  const sessions = new Map<string, Record<string, unknown>>();
  const records = new Map<string, Record<string, unknown>>();
  const events: Array<Record<string, unknown>> = [];
  const voucherCounters = new Map<string, number>();
  const opLedger = new Map<string, { requestHash: string; result: unknown }>();
  const workspaceSnapshots = new Map<string, Record<string, unknown>>();
  let nextEventId = 1;

  const jsonResp = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const u = new URL(urlStr);
    const method = (init?.method || 'GET').toUpperCase();
    const bodyText = typeof init?.body === 'string' ? init.body : '';

    if (u.pathname.endsWith('/rpc/holoo_check_and_increment_rate_limit')) {
      return jsonResp({ allowed: true });
    }
    if (u.pathname.endsWith('/holoo_apex_audit_log')) {
      return new Response('', { status: 201 });
    }
    if (u.pathname.endsWith('/holoo_apex_enrollment_grants')) {
      if (method === 'POST') {
        const row = JSON.parse(bodyText) as Record<string, unknown>;
        enrollmentGrants.set(String(row.grant_id), { ...row, consumed_at: null, consumed_by_device: null });
        return new Response('', { status: 201 });
      }
      return jsonResp([]);
    }
    if (u.pathname.endsWith('/rpc/holoo_enroll_trusted_device') && method === 'POST') {
      const args = JSON.parse(bodyText) as Record<string, unknown>;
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
    if (u.pathname.endsWith('/holoo_apex_trusted_devices')) {
      if (method === 'GET') {
        const wid = (u.searchParams.get('workspace_id') || '').replace(/^eq\./, '');
        const did = (u.searchParams.get('device_id') || '').replace(/^eq\./, '');
        const lbl = (u.searchParams.get('device_label') || '').replace(/^eq\./, '');
        if (did) {
          const row = trustedDevices.get(`${wid}:${did}`);
          return jsonResp(row ? [row] : []);
        }
        if (lbl) {
          const matched = Array.from(trustedDevices.values()).filter(
            (d) => d.workspace_id === wid && d.device_label === lbl && d.status === 'active'
          );
          return jsonResp(matched);
        }
        return jsonResp([]);
      }
      if (method === 'POST') {
        const row = JSON.parse(bodyText) as Record<string, unknown>;
        trustedDevices.set(`${row.workspace_id}:${row.device_id}`, row);
        return new Response('', { status: 201 });
      }
      if (method === 'PATCH') return new Response('', { status: 204 });
    }
    if (u.pathname.endsWith('/holoo_apex_device_sessions')) {
      if (method === 'GET') {
        const sid = (u.searchParams.get('session_id') || '').replace(/^eq\./, '');
        const row = sessions.get(sid);
        return jsonResp(row ? [row] : []);
      }
      if (method === 'POST') {
        const row = JSON.parse(bodyText) as Record<string, unknown>;
        sessions.set(String(row.session_id), row);
        return new Response('', { status: 201 });
      }
      if (method === 'PATCH') {
        const sid = (u.searchParams.get('session_id') || '').replace(/^eq\./, '');
        const row = sessions.get(sid);
        if (row) row.revoked_at = new Date().toISOString();
        return new Response('', { status: 204 });
      }
    }
    if (u.pathname.endsWith('/holoo_apex_workspaces')) {
      if (method === 'GET') {
        const owner = (u.searchParams.get('owner_id') || '').replace(/^eq\./, '');
        const row = workspaceSnapshots.get(owner);
        return jsonResp(row ? [row] : []);
      }
      if (method === 'POST') {
        const row = JSON.parse(bodyText) as Record<string, unknown>;
        workspaceSnapshots.set(String(row.owner_id), row);
        return new Response('', { status: 201 });
      }
    }
    if (u.pathname.endsWith('/rpc/holoo_reserve_voucher_number')) {
      const args = JSON.parse(bodyText) as {
        p_workspace_id: string;
        p_fiscal_year: string;
        p_fallback_max: number;
        p_operation_id: string;
      };
      const k = `${args.p_workspace_id}:${args.p_fiscal_year}`;
      const next = Math.max(voucherCounters.get(k) ?? 0, args.p_fallback_max) + 1;
      voucherCounters.set(k, next);
      return jsonResp({ ok: true, number: next, operationId: args.p_operation_id });
    }
    if (u.pathname.endsWith('/rpc/holoo_apply_accounting_batch')) {
      const args = JSON.parse(bodyText) as {
        p_workspace_id: string;
        p_device_id: string;
        p_operation_id: string;
        p_request_hash: string;
        p_mutations: Array<{
          collectionName: string;
          recordId: string;
          action?: string;
          expectedVersion: number;
          fiscalYear?: string;
          sequenceNo?: number;
          payload?: Record<string, unknown>;
        }>;
      };
      const opKey = `${args.p_workspace_id}:${args.p_operation_id}`;
      const prior = opLedger.get(opKey);
      if (prior) {
        if (prior.requestHash !== args.p_request_hash) {
          return jsonResp({ code: '22023', message: 'Idempotency key reused' }, 400);
        }
        return jsonResp(prior.result);
      }

      const stage = new Map(records);
      const stageEv: Array<Record<string, unknown>> = [];
      const resRows: Array<Record<string, unknown>> = [];
      const now = new Date().toISOString();

      for (const m of args.p_mutations) {
        const key = `${args.p_workspace_id}:${m.collectionName}:${m.recordId}`;
        const cur = stage.get(key);
        if (m.expectedVersion === 0) {
          if (cur && !cur.deleted_at) {
            return jsonResp({ code: '23505', message: 'duplicate key value violates unique constraint "holoo_apex_records_pkey"' }, 409);
          }
        } else if (!cur || cur.deleted_at || Number(cur.record_version) !== m.expectedVersion) {
          return jsonResp({ code: '40001', message: 'Accounting batch version conflict' }, 409);
        }

        if (m.collectionName === 'vouchers' && m.action !== 'delete') {
          for (const row of stage.values()) {
            if (
              row.workspace_id === args.p_workspace_id &&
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
          const ck = `${args.p_workspace_id}:${m.fiscalYear}`;
          if ((m.sequenceNo || 0) > (voucherCounters.get(ck) ?? 0)) {
            voucherCounters.set(ck, Number(m.sequenceNo));
          }
        }

        const nextVer = m.expectedVersion + 1;
        const row = {
          workspace_id: args.p_workspace_id,
          collection_name: m.collectionName,
          record_id: m.recordId,
          payload: m.payload || {},
          record_version: nextVer,
          fiscal_year: m.fiscalYear || null,
          sequence_no: m.sequenceNo ?? null,
          updated_by_device: args.p_device_id,
          created_at: (cur?.created_at as string) || now,
          updated_at: now,
          deleted_at: m.action === 'delete' ? now : null,
        };
        stage.set(key, row);
        resRows.push(row);
        stageEv.push({
          event_id: String(nextEventId + stageEv.length),
          workspace_id: args.p_workspace_id,
          collection_name: m.collectionName,
          record_id: m.recordId,
          record_version: nextVer,
          action: m.action || 'upsert',
          payload: row.payload,
          deleted_at: row.deleted_at,
          created_at: now,
        });
      }

      records.clear();
      for (const [k, v] of stage) records.set(k, v);
      events.push(...stageEv);
      nextEventId += stageEv.length;

      const result = { ok: true, operationId: args.p_operation_id, records: resRows };
      opLedger.set(opKey, { requestHash: args.p_request_hash, result: { ...result, idempotentReplay: true } });
      return jsonResp(result);
    }
    if (u.pathname.endsWith('/holoo_apex_change_events')) {
      const wid = (u.searchParams.get('workspace_id') || '').replace(/^eq\./, '');
      const after = Number((u.searchParams.get('event_id') || 'gt.0').replace(/^gt\./, ''));
      return jsonResp(events.filter((e) => e.workspace_id === wid && Number(e.event_id) > after));
    }
    throw new Error(`Unexpected Supabase URL: ${urlStr}`);
  }) as typeof fetch;

  const TEST_SHARED_PIN = '123456';
  const TEST_PIN_PEPPER = 'deep-erp-isolated-pin-pepper-32bytes';
  const TEST_PIN_SALT = '0123abcdef4567890123abcdef456789';
  const TEST_PIN_HASH = crypto.scryptSync(TEST_SHARED_PIN + ':' + TEST_PIN_PEPPER, TEST_PIN_SALT, 32, {
    N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024,
  }).toString('hex');
  const env = {
    SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
    DEVICE_ENROLLMENT_SECRET: ENROLL_SECRET,
    SESSION_SIGNING_SECRET: 'hardening-audit-signing-secret-2026-xyz',
    SHARED_DEVICE_LOGIN_PIN_VERIFIER: 'scrypt$16384$8$1$' + TEST_PIN_SALT + '$' + TEST_PIN_HASH,
    SHARED_DEVICE_LOGIN_PIN_PEPPER: TEST_PIN_PEPPER,
  };
  const ctx = { waitUntil: () => {} };

  const mkReq = (
    p: string,
    method: string,
    body?: unknown,
    cookie?: string,
    opts?: { omitCsrf?: boolean; origin?: string }
  ) => {
    const requestBody = p === '/api/supabase/auth/device/login' && body && typeof body === 'object'
      ? { ...(body as Record<string, unknown>), pin: (body as Record<string, unknown>).pin ?? TEST_SHARED_PIN }
      : body;
    return new Request(`https://worker.test${p}`, {
      method,
      headers: {
        Origin: opts?.origin ?? ORIGIN,
        ...(opts?.omitCsrf ? {} : { 'X-Requested-With': 'HolooApex' }),
        ...(requestBody !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: requestBody !== undefined ? JSON.stringify(requestBody) : undefined,
    });
  };

  try {
    // --- Security PoCs ---
    // PoC 1: Untrusted CORS origin blocked with 403
    const badOrigin = await worker.fetch(
      mkReq('/api/supabase/auth/device/login', 'POST', {}, undefined, { origin: 'https://evil-attacker.example' }),
      env,
      ctx
    );
    assert.equal(badOrigin.status, 403);
    assert.equal(((await badOrigin.json()) as { code?: string }).code, 'CORS_ORIGIN_DENIED');

    // PoC 2: Missing X-Requested-With CSRF header blocked with 403
    const noCsrf = await worker.fetch(
      mkReq('/api/supabase/auth/device/login', 'POST', {}, undefined, { omitCsrf: true }),
      env,
      ctx
    );
    assert.equal(noCsrf.status, 403);
    assert.equal(((await noCsrf.json()) as { code?: string }).code, 'CSRF_DENIED');

    // PoC 3: Unenrolled device without DEVICE_ENROLLMENT_SECRET blocked with 403
    const noEnroll = await worker.fetch(
      mkReq('/api/supabase/auth/device/login', 'POST', {
        workspaceId: 'atlasris_main',
        deviceLabel: 'مهران',
        deviceInstanceId: 'dev_mehran_audit',
        deviceSecret: 'secret_mehran_audit_long_enough_2026',
        enrollmentCode: 'WRONG-CODE',
      }),
      env,
      ctx
    );
    assert.equal(noEnroll.status, 403);
    assert.equal(((await noEnroll.json()) as { code?: string }).code, 'INVALID_ENROLLMENT_GRANT');

    // Enroll مهران (initial out-of-band admin bootstrap) then issue single-use grants for احسان & مغازه
    const enroll = async (label: string, id: string, secret: string, code: string) => {
      const r = await worker.fetch(
        mkReq('/api/supabase/auth/device/login', 'POST', {
          workspaceId: 'atlasris_main',
          deviceLabel: label,
          deviceInstanceId: id,
          deviceSecret: secret,
          enrollmentCode: code,
        }),
        env,
        ctx
      );
      assert.equal(r.status, 200, `Enroll ${label} must succeed`);
      return (r.headers.get('set-cookie') || '').split(';')[0];
    };
    const cookieMehran = await enroll('مهران', 'dev_mehran_audit', 'secret_mehran_audit_long_enough_2026', bootstrapTokenAudit);
    const mintGrant = async (targetLabel: string) => {
      const gr = await worker.fetch(
        mkReq('/api/supabase/auth/device/enrollment-grant', 'POST', { targetLabel }, cookieMehran),
        env,
        ctx
      );
      assert.equal(gr.status, 200, `Admin grant for ${targetLabel} must succeed`);
      return ((await gr.json()) as { enrollmentGrantToken: string }).enrollmentGrantToken;
    };
    const grantEhsan = await mintGrant('احسان');
    const grantShop = await mintGrant('مغازه');
    const cookieEhsan = await enroll('احسان', 'dev_ehsan_audit', 'secret_ehsan_audit_long_enough_2026', grantEhsan);
    const cookieShop = await enroll('مغازه', 'dev_shop_audit', 'secret_shop_audit_long_enough_2026', grantShop);

    // PoC 4: Spoofing enrolled device with wrong secret blocked with 403 DEVICE_SPOOFING_BLOCKED
    const spoofResp = await worker.fetch(
      mkReq('/api/supabase/auth/device/login', 'POST', {
        workspaceId: 'atlasris_main',
        deviceLabel: 'مهران',
        deviceInstanceId: 'dev_mehran_audit',
        deviceSecret: 'stolen_or_guessed_wrong_secret_2026',
      }),
      env,
      ctx
    );
    assert.equal(spoofResp.status, 403);
    assert.equal(((await spoofResp.json()) as { code?: string }).code, 'DEVICE_SPOOFING_BLOCKED');

    // PoC 5: Cross-workspace backup access blocked with 403
    const crossWsBackup = await worker.fetch(
      mkReq('/api/supabase/pull?backupId=sbw_other_workspace__bak__12345_1', 'GET', undefined, cookieMehran),
      env,
      ctx
    );
    assert.equal(crossWsBackup.status, 403);

    // --- Worker Financial Validation Parity (F-04) ---
    // Reject fractional Rial on product & invoice in /api/supabase/accounting/transactions
    const fracProdResp = await worker.fetch(
      mkReq(
        '/api/supabase/accounting/transactions',
        'POST',
        {
          operationId: crypto.randomUUID(),
          mutations: [
            {
              collectionName: 'products',
              recordId: 'prod_frac',
              action: 'upsert',
              expectedVersion: 0,
              payload: { id: 'prod_frac', name: 'کالای اعشاری', buyPrice: 100.5, sellPrice: 200, stock: 5 },
            },
          ],
        },
        cookieMehran
      ),
      env,
      ctx
    );
    assert.equal(fracProdResp.status, 422);
    assert.equal(((await fracProdResp.json()) as { code?: string }).code, 'NON_INTEGER_RIAL_REJECTED');

    const badInvDiscountResp = await worker.fetch(
      mkReq(
        '/api/supabase/accounting/transactions',
        'POST',
        {
          operationId: crypto.randomUUID(),
          mutations: [
            {
              collectionName: 'invoices',
              recordId: 'inv_bad_disc',
              action: 'upsert',
              expectedVersion: 0,
              payload: {
                id: 'inv_bad_disc',
                invoiceType: 'sale',
                items: [{ quantity: 1, unitPrice: 100_000, discount: 0, vatAmount: 0, lineTotal: 100_000 }],
                subtotal: 100_000,
                discount: 150_000,
                vatAmount: 0,
                grandTotal: 0,
              },
            },
          ],
        },
        cookieMehran
      ),
      env,
      ctx
    );
    assert.equal(badInvDiscountResp.status, 422);
    assert.equal(((await badInvDiscountResp.json()) as { code?: string }).code, 'INVALID_INVOICE_RECORD');

    // Reject snapshot sync containing invalid/fractional invoice or product
    const badSnapSync = await worker.fetch(
      mkReq(
        '/api/supabase/sync',
        'POST',
        {
          operationId: 'op_bad_snap_1234',
          clientRevision: 0,
          snapshotJson: JSON.stringify({
            vouchers: [],
            products: [{ id: 'p_snap_frac', name: 'کالا', buyPrice: 500.25, sellPrice: 600, stock: 2 }],
          }),
        },
        cookieMehran
      ),
      env,
      ctx
    );
    assert.equal(badSnapSync.status, 422);
    assert.equal(((await badSnapSync.json()) as { code?: string }).code, 'NON_INTEGER_RIAL_REJECTED');

    // --- 3-Device Scenarios A, B, C, D, F, G ---
    const cust = makeCustomer();
    const p1 = makeProduct({ id: 'p_3dev_1', stock: 20, inventoryValueIrr: 4_000_000 });
    p1.costLayers![0].originalQty = 20;
    p1.costLayers![0].remainingQty = 20;
    p1.costLayers![0].totalCostIrr = 4_000_000;

    // Scenario A: Seed & normal online 3-device sync
    const seedVch: Voucher = {
      id: 'vch_1',
      ownerId: 'atlasris_main',
      voucherNumber: 1,
      date: '1405/01/01',
      fiscalYear: '1405',
      description: 'افتتاحیه',
      voucherType: 'opening',
      status: 'permanent',
      totalDebit: 4_000_000,
      totalCredit: 4_000_000,
      lines: [
        { accountCode: '10501', accountTitle: 'موجودی', description: 'د', debit: 4_000_000, credit: 0 },
        { accountCode: '50101', accountTitle: 'سرمایه', description: 'ب', debit: 0, credit: 4_000_000 },
      ],
    };
    seedVch.integrityHash = computeVoucherIntegrityHash(seedVch);
    const seedOp = crypto.randomUUID();
    const seedResp = await worker.fetch(
      mkReq(
        '/api/supabase/accounting/transactions',
        'POST',
        {
          operationId: seedOp,
          mutations: [
            { collectionName: 'products', recordId: p1.id, action: 'upsert', expectedVersion: 0, payload: p1 },
            { collectionName: 'vouchers', recordId: seedVch.id, action: 'upsert', expectedVersion: 0, fiscalYear: '1405', sequenceNo: 1, payload: seedVch },
          ],
        },
        cookieMehran
      ),
      env,
      ctx
    );
    assert.equal(seedResp.status, 200);

    // Scenario F: Idempotent replay with exact same operationId -> returns cached success without duplicate
    const replayResp = await worker.fetch(
      mkReq(
        '/api/supabase/accounting/transactions',
        'POST',
        {
          operationId: seedOp,
          mutations: [
            { collectionName: 'products', recordId: p1.id, action: 'upsert', expectedVersion: 0, payload: p1 },
            { collectionName: 'vouchers', recordId: seedVch.id, action: 'upsert', expectedVersion: 0, fiscalYear: '1405', sequenceNo: 1, payload: seedVch },
          ],
        },
        cookieMehran
      ),
      env,
      ctx
    );
    assert.equal(replayResp.status, 200);
    assert.equal(((await replayResp.json()) as { idempotentReplay?: boolean }).idempotentReplay, true);

    // Scenario B: مهران posts offline sale (Voucher #2, updates p1 v1->v2)
    const mPlan = planAtomicInvoiceCommit({
      invoiceId: 'inv_m_2',
      voucherId: 'vch_m_2',
      nextVoucherNumber: 2,
      ownerId: 'atlasris_main',
      deviceId: 'dev_mehran_audit',
      products: [p1],
      party: cust,
      payload: {
        invoiceNumber: 'SL-M-2',
        invoiceType: 'sale',
        date: '1405/01/10',
        partyId: cust.id,
        partyName: cust.name,
        warehouse: 'انبار مرکزی',
        status: 'settled',
        items: [{ productId: p1.id, sku: p1.sku, productName: p1.name, unit: p1.unit, quantity: 2.5, unitPrice: 300_000, discount: 0, vatAmount: 0, lineTotal: 750_000 }],
        subtotal: 750_000,
        discount: 0,
        vatAmount: 0,
        grandTotal: 750_000,
        paidCash: 750_000,
        paidBank: 0,
        paidCheque: 0,
        creditAmount: 0,
      },
    });
    const mCommit = await worker.fetch(
      mkReq(
        '/api/supabase/accounting/transactions',
        'POST',
        {
          operationId: crypto.randomUUID(),
          mutations: [
            { collectionName: 'products', recordId: p1.id, action: 'upsert', expectedVersion: 1, payload: mPlan.updatedProducts[0] },
            { collectionName: 'invoices', recordId: mPlan.invoice.id, action: 'upsert', expectedVersion: 0, payload: mPlan.invoice },
            { collectionName: 'vouchers', recordId: mPlan.voucher!.id, action: 'upsert', expectedVersion: 0, fiscalYear: '1405', sequenceNo: 2, payload: mPlan.voucher },
          ],
        },
        cookieMehran
      ),
      env,
      ctx
    );
    assert.equal(mCommit.status, 200);

    // Scenario D: احسان concurrently edits p1 using stale expectedVersion 1 -> MUST return 409 VERSION_CONFLICT
    const dConflict = await worker.fetch(
      mkReq(
        '/api/supabase/accounting/transactions',
        'POST',
        {
          operationId: crypto.randomUUID(),
          mutations: [
            { collectionName: 'products', recordId: p1.id, action: 'upsert', expectedVersion: 1, payload: { ...p1, sellPrice: 310_000 } },
          ],
        },
        cookieEhsan
      ),
      env,
      ctx
    );
    assert.equal(dConflict.status, 409);
    assert.equal(((await dConflict.json()) as { code?: string }).code, 'VERSION_CONFLICT');

    // Scenario C: مغازه offline creates independent Voucher #2 -> MUST return 409 VOUCHER_SEQUENCE_CONFLICT -> auto-resequence to #3!
    const shopVch: Voucher = {
      id: 'vch_shop_offline',
      ownerId: 'atlasris_main',
      voucherNumber: 2,
      date: '1405/01/11',
      fiscalYear: '1405',
      description: 'هزینه آب و برق مغازه (آفلاین)',
      voucherType: 'general',
      status: 'permanent',
      totalDebit: 500_000,
      totalCredit: 500_000,
      lines: [
        { accountCode: '80101', accountTitle: 'هزینه', description: 'د', debit: 500_000, credit: 0 },
        { accountCode: '10101', accountTitle: 'صندوق', description: 'ب', debit: 0, credit: 500_000 },
      ],
    };
    shopVch.integrityHash = computeVoucherIntegrityHash(shopVch);
    const shopMuts = [
      {
        collectionName: 'vouchers' as const,
        recordId: shopVch.id,
        action: 'upsert' as const,
        expectedVersion: 0,
        fiscalYear: '1405',
        sequenceNo: 2,
        payload: shopVch as unknown as Record<string, unknown>,
      },
    ];
    const seqConflict = await worker.fetch(
      mkReq('/api/supabase/accounting/transactions', 'POST', { operationId: crypto.randomUUID(), mutations: shopMuts }, cookieShop),
      env,
      ctx
    );
    assert.equal(seqConflict.status, 409);
    assert.equal(((await seqConflict.json()) as { code?: string }).code, 'VOUCHER_SEQUENCE_CONFLICT');

    const reseq = await resequenceNewVoucherMutations(shopMuts, async (params) => {
      const r = await worker.fetch(mkReq('/api/supabase/accounting/vouchers/reserve-number', 'POST', params, cookieShop), env, ctx);
      return (await r.json()) as { ok: boolean; number?: number; error?: string };
    });
    assert.equal(reseq.ok, true);
    assert.equal(reseq.renumberedVoucherIds.get(shopVch.id), 3);
    const shopRetry = await worker.fetch(
      mkReq('/api/supabase/accounting/transactions', 'POST', { operationId: crypto.randomUUID(), mutations: reseq.mutations }, cookieShop),
      env,
      ctx
    );
    assert.equal(shopRetry.status, 200);

    // Scenario G: Long-offline device pulls full change feed from afterEventId=0 and receives every event in strict order
    const feedResp = await worker.fetch(mkReq('/api/supabase/accounting/changes?afterEventId=0', 'GET', undefined, cookieEhsan), env, ctx);
    assert.equal(feedResp.status, 200);
    const feedBody = (await feedResp.json()) as { events: Array<{ record_id: string }> };
    assert.ok(feedBody.events.some((e) => e.record_id === 'vch_m_2'));
    assert.ok(feedBody.events.some((e) => e.record_id === 'vch_shop_offline'));

    // PoC 6: Logout revokes session -> subsequent API call rejected with 401
    const logoutResp = await worker.fetch(mkReq('/api/supabase/auth/logout', 'POST', {}, cookieShop), env, ctx);
    assert.equal(logoutResp.status, 200);
    const afterLogout = await worker.fetch(mkReq('/api/supabase/accounting/changes?afterEventId=0', 'GET', undefined, cookieShop), env, ctx);
    assert.equal(afterLogout.status, 401);
  } finally {
    globalThis.fetch = origFetch;
  }
  console.log('  ✓ 5. Worker 3-device Scenarios A/B/C/D/F/G, validation parity & 6 Security PoCs passed');
}

function testSyncOutboxAndMeshStaticRegressions() {
  // Scenario I: useDualCloudSync preserves state.pending on transient errors (keeps stable operationId)
  const dualSyncSrc = fs.readFileSync(path.resolve('src/hooks/useDualCloudSync.ts'), 'utf8');
  assert.match(dualSyncSrc, /deterministicRejectCodes/, 'useDualCloudSync must distinguish deterministic rejections from transient 5xx errors');
  assert.match(dualSyncSrc, /if \(!isDeterministicReject\)/, 'useDualCloudSync must preserve state.pending on transient errors');

  // Scenario J: useLocalFirstMeshSync never marks unacknowledged newer outbox items & checks financial conflict before folder restore
  const meshSrc = fs.readFileSync(path.resolve('src/hooks/useLocalFirstMeshSync.ts'), 'utf8');
  assert.doesNotMatch(
    meshSrc,
    /!explicitAckIds\.size\s*&&\s*item\.status\s*!==\s*'synced'/,
    'Premature outbox ACK fallback MUST NOT exist in useLocalFirstMeshSync.ts'
  );
  assert.match(
    meshSrc,
    /restoreFromSelectedFolder[\s\S]{0,1800}analyzeAccountingSnapshotConflict/,
    'restoreFromSelectedFolder must run analyzeAccountingSnapshotConflict before importing'
  );

  // Express server.ts parity check for 23505 -> VOUCHER_SEQUENCE_CONFLICT & snapshot invoice/product validation
  const serverSrc = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.match(serverSrc, /VOUCHER_SEQUENCE_CONFLICT/);
  assert.match(serverSrc, /NON_INTEGER_RIAL_REJECTED/);
  assert.match(serverSrc, /parsedSnapshot\.invoices/);
  assert.match(serverSrc, /parsedSnapshot\.products/);
  console.log('  ✓ 6. Outbox durability (Scenario I), P2P ACK / folder conflict guard (Scenario J) & server parity passed');
}

async function main() {
  console.log('Running Deep ERP Hardening & 3-Device Audit Regression Suite...');
  testMonetaryPrecisionAndAccountingEngine();
  testInventoryAndCostingHardening();
  await testOperationalDbAndMultiTabGuards();
  testLwwPermanentVoucherProtectionAndOversellPolicy();
  await testWorkerThreeDeviceScenariosAndSecurityPocs();
  testSyncOutboxAndMeshStaticRegressions();
  console.log('ALL 6 DEEP ERP HARDENING & 3-DEVICE AUDIT REGRESSION GROUPS PASSED ✅');
}

main().catch((err) => {
  console.error('DEEP ERP HARDENING AUDIT FAILED:', err);
  process.exit(1);
});
