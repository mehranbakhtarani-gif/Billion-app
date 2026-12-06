import assert from 'node:assert/strict';
import { createHolooSeedData } from '../src/data/holooSeed';
import {
  computeAuditReport,
  computeBalanceSheet,
  computeInvoiceIntegrityHash,
  computePartyBalances,
  computeTrialBalance,
  computeVoucherIntegrityHash,
  filterVouchersForReport,
  planAtomicInvoiceCommit,
  planInvoiceCancellation,
  verifyInvoiceIntegrityHash,
  verifyVoucherIntegrityHash,
} from '../src/lib/accountingEngine';
import { convertForeignToIrr, convertIrrToForeign, roundCurrency } from '../src/lib/currency';
import { IrrBoundaryError } from '../src/lib/moneyMath';
import { Invoice, InvoiceItem, Party, Product, Voucher } from '../src/types/accounting';

const tests: { name: string; fn: () => void }[] = [];
function test(name: string, fn: () => void) {
  tests.push({ name, fn });
}

function makeVoucher(overrides: Partial<Voucher> = {}): Voucher {
  const base: Voucher = {
    id: 'vch_fx_1',
    ownerId: 'owner_phase1',
    voucherNumber: 1,
    date: '1405/01/02',
    fiscalYear: '1405',
    description: 'سند تسعیر آزمایشی',
    voucherType: 'general',
    status: 'permanent',
    totalDebit: 1000,
    totalCredit: 1000,
    currencyCode: 'USD',
    exchangeRate: 100000.125,
    foreignTotalDebit: 0.01,
    foreignTotalCredit: 0.01,
    referenceId: 'ref_fx_1',
    lines: [
      {
        accountCode: '10101',
        accountTitle: 'صندوق',
        description: 'دریافت ارزی',
        debit: 1000,
        credit: 0,
        foreignDebit: 0.01,
        fxCurrencyCode: 'USD',
      },
      {
        accountCode: '40101',
        accountTitle: 'درآمد',
        description: 'درآمد ارزی',
        debit: 0,
        credit: 1000,
        foreignCredit: 0.01,
        fxCurrencyCode: 'USD',
      },
    ],
  };
  return { ...base, ...overrides };
}

function makeInvoicePayload(
  product: Product,
  party: Party,
  overrides: Partial<Omit<Invoice, 'id' | 'ownerId' | 'voucherId'>> = {}
): Omit<Invoice, 'id' | 'ownerId' | 'voucherId'> {
  const item: InvoiceItem = {
    productId: product.id,
    sku: product.sku,
    productName: product.name,
    unit: product.unit,
    quantity: 1,
    unitPrice: 100,
    discount: 0,
    vatAmount: 0,
    lineTotal: 100,
  };
  return {
    invoiceNumber: 'F-1405-101',
    taxSerial: 'tax-serial-phase1',
    invoiceType: 'sale',
    date: '1405/01/02',
    partyId: party.id,
    partyName: party.name,
    warehouse: product.warehouse,
    subtotal: 100,
    discount: 0,
    vatAmount: 0,
    grandTotal: 100,
    paidCash: 100,
    paidBank: 0,
    paidCheque: 0,
    creditAmount: 0,
    status: 'settled',
    items: [item],
    ...overrides,
  };
}

function makeProduct(seedProduct: Product, overrides: Partial<Product> = {}): Product {
  return {
    ...seedProduct,
    stock: 10,
    buyPrice: 50,
    sellPrice: 100,
    inventoryValueIrr: 500,
    costLayers: [],
    ...overrides,
  };
}

test('FX conversion preserves sub-Rial exchange-rate precision', () => {
  assert.equal(convertForeignToIrr(1000, 0.005), 5);
  assert.equal(convertForeignToIrr(1000, 1.234567), 1235);
  assert.equal(convertIrrToForeign(100, 0.5, 2), 200);
});

test('currency rounding is symmetric for positive and negative midpoint values', () => {
  assert.equal(roundCurrency(1.005, 2), 1.01);
  assert.equal(roundCurrency(-1.005, 2), -1.01);
});

test('FX conversion rejects missing rates and unsafe Rial outputs', () => {
  assert.throws(() => convertForeignToIrr(100, 0), IrrBoundaryError);
  assert.throws(() => convertForeignToIrr(1_000_000_000_000, 1_000_000), IrrBoundaryError);
  assert.throws(() => convertIrrToForeign(100, Number.NaN, 2), IrrBoundaryError);
});

test('v3 voucher seal detects FX rate, foreign amount and narrative tampering', () => {
  const voucher = makeVoucher();
  const integrityHash = computeVoucherIntegrityHash(voucher);
  const sealed = { ...voucher, integrityHash };
  assert.match(integrityHash, /^vseal3_/);
  assert.equal(verifyVoucherIntegrityHash(sealed), true);
  assert.equal(verifyVoucherIntegrityHash({ ...sealed, exchangeRate: 100001 }), false);
  assert.equal(
    verifyVoucherIntegrityHash({
      ...sealed,
      lines: sealed.lines.map((line, index) => index === 0 ? { ...line, foreignDebit: 0.02 } : line),
    }),
    false
  );
  assert.equal(verifyVoucherIntegrityHash({ ...sealed, description: 'شرح دستکاری‌شده' }), false);
  assert.equal(verifyVoucherIntegrityHash({ ...sealed, voucherNumber: 99 }), true);
});

test('invoice seal covers immutable tax, FX and item content but not settlement state', () => {
  const seed = createHolooSeedData('owner_phase1');
  const product = makeProduct(seed.products[0]);
  const party = seed.parties.find((p) => p.partyType === 'customer') || seed.parties[0];
  const payload = makeInvoicePayload(product, party);
  const invoice = {
    id: 'inv_sealed_1',
    ownerId: 'owner_phase1',
    ...payload,
    voucherId: 'vch_sealed_1',
  } as Invoice;
  const integrityHash = computeInvoiceIntegrityHash(invoice);
  const sealed = { ...invoice, integrityHash };
  assert.match(integrityHash, /^iseal1_/);
  assert.equal(verifyInvoiceIntegrityHash(sealed), true);
  assert.equal(verifyInvoiceIntegrityHash({
    ...sealed,
    items: sealed.items.map((item) => ({ ...item, lineTotal: item.lineTotal + 1 })),
  }), false);
  assert.equal(verifyInvoiceIntegrityHash({ ...sealed, vatAmount: 1 }), false);
  assert.equal(verifyInvoiceIntegrityHash({
    ...sealed,
    paidCash: sealed.paidCash + 1,
    creditAmount: sealed.creditAmount - 1,
    status: 'settled',
    lastSettlementVoucherId: 'vch_settlement_1',
  }), true);
});

test('atomic invoice planner returns a verifiable seal for a posted sale', () => {
  const seed = createHolooSeedData('owner_phase1');
  const product = makeProduct(seed.products[0]);
  const party = seed.parties.find((p) => p.partyType === 'customer') || seed.parties[0];
  const plan = planAtomicInvoiceCommit({
    invoiceId: 'inv_valid_sale',
    voucherId: 'vch_valid_sale',
    nextVoucherNumber: 1,
    ownerId: 'owner_phase1',
    deviceId: 'device_phase1',
    payload: makeInvoicePayload(product, party),
    products: [product],
    party,
  });
  assert.ok(plan.voucher);
  assert.ok(plan.invoice.integrityHash);
  assert.equal(verifyInvoiceIntegrityHash(plan.invoice), true);
});

test('fiscal-year reports use explicit voucher fiscalYear rather than date prefix alone', () => {
  const belongsTo1405: Voucher = makeVoucher({
    id: 'vch_1405',
    date: '1404/12/29',
    fiscalYear: '1405',
  });
  const belongsTo1404: Voucher = makeVoucher({
    id: 'vch_1404',
    date: '1405/01/01',
    fiscalYear: '1404',
  });
  assert.deepEqual(
    filterVouchersForReport([belongsTo1405, belongsTo1404], { fiscalYear: '1405' }).map((v) => v.id),
    ['vch_1405']
  );
});

test('audit report fails when a permanent voucher has no integrity seal', () => {
  const seed = createHolooSeedData('owner_phase1');
  const unsealed = makeVoucher({ ownerId: 'owner_phase1', integrityHash: undefined });
  const trialBalance = computeTrialBalance(seed.accounts, [unsealed], { fiscalYear: '1405' });
  const auditProduct = makeProduct(seed.products[0]);
  const auditParty = seed.parties.find((p) => p.partyType === 'customer') || seed.parties[0];
  const unsealedInvoice = {
    id: 'inv_unsealed',
    ownerId: 'owner_phase1',
    ...makeInvoicePayload(auditProduct, auditParty),
  } as Invoice;
  const report = computeAuditReport({
    accounts: seed.accounts,
    vouchers: [unsealed],
    invoices: [unsealedInvoice],
    parties: seed.parties,
    products: seed.products,
    cheques: seed.cheques,
    trialBalance,
    balanceSheet: computeBalanceSheet(trialBalance),
    partyBalances: computePartyBalances(seed.parties, [unsealed], { fiscalYear: '1405' }),
    fiscalYear: '1405',
  });
  assert.equal(report.checks.find((check) => check.id === 'permanent-voucher-seal')?.status, 'error');
  assert.equal(report.checks.find((check) => check.id === 'invoice-integrity-seal')?.status, 'error');
});

test('invoice planner rejects orphaned product references before inventory changes', () => {
  const seed = createHolooSeedData('owner_phase1');
  const product = makeProduct(seed.products[0]);
  const party = seed.parties.find((p) => p.partyType === 'customer') || seed.parties[0];
  const payload = makeInvoicePayload(product, party, {
    items: [{ ...makeInvoicePayload(product, party).items[0], productId: 'missing-product' }],
  });
  assert.throws(() => planAtomicInvoiceCommit({
    invoiceId: 'inv_orphan',
    voucherId: 'vch_orphan',
    nextVoucherNumber: 1,
    ownerId: 'owner_phase1',
    deviceId: 'device_phase1',
    payload,
    products: [product],
    party,
  }), /وجود ندارد/);
});

test('invoice planner rejects header totals that do not reconcile to item totals', () => {
  const seed = createHolooSeedData('owner_phase1');
  const product = makeProduct(seed.products[0]);
  const party = seed.parties.find((p) => p.partyType === 'customer') || seed.parties[0];
  const payload = makeInvoicePayload(product, party, {
    subtotal: 200,
    grandTotal: 200,
    paidCash: 200,
  });
  assert.throws(() => planAtomicInvoiceCommit({
    invoiceId: 'inv_mismatch',
    voucherId: 'vch_mismatch',
    nextVoucherNumber: 1,
    ownerId: 'owner_phase1',
    deviceId: 'device_phase1',
    payload,
    products: [product],
    party,
  }), /تطابق ندارد/);
});

test('invoice planner rejects a zero-value posted purchase that would have no GL voucher', () => {
  const seed = createHolooSeedData('owner_phase1');
  const product = makeProduct(seed.products[0], { stock: 0, buyPrice: 0, sellPrice: 0, inventoryValueIrr: 0 });
  const party = seed.parties.find((p) => p.partyType === 'vendor') || seed.parties[0];
  const base = makeInvoicePayload(product, party, {
    invoiceNumber: 'P-1405-101',
    invoiceType: 'purchase',
    subtotal: 0,
    discount: 0,
    vatAmount: 0,
    grandTotal: 0,
    paidCash: 0,
    creditAmount: 0,
    items: [{
      productId: product.id,
      sku: product.sku,
      productName: product.name,
      unit: product.unit,
      quantity: 1,
      unitPrice: 0,
      discount: 0,
      vatAmount: 0,
      lineTotal: 0,
    }],
  });
  assert.throws(() => planAtomicInvoiceCommit({
    invoiceId: 'inv_zero_value',
    voucherId: 'vch_zero_value',
    nextVoucherNumber: 1,
    ownerId: 'owner_phase1',
    deviceId: 'device_phase1',
    payload: base,
    products: [product],
    party,
  }), /حداقل دو آرتیکل حسابداری/);
});

test('invoice planner rejects foreign invoices with zero or invalid exchange rates', () => {
  const seed = createHolooSeedData('owner_phase1');
  const product = makeProduct(seed.products[0]);
  const party = seed.parties.find((p) => p.partyType === 'customer') || seed.parties[0];
  const base = makeInvoicePayload(product, party);
  const fxItem = {
    ...base.items[0],
    foreignUnitPrice: 1,
    foreignDiscount: 0,
    foreignVatAmount: 0,
    foreignLineTotal: 1,
  };
  const payload = { ...base, currencyCode: 'USD', exchangeRate: 0, items: [fxItem] };
  assert.throws(() => planAtomicInvoiceCommit({
    invoiceId: 'inv_fx_no_rate',
    voucherId: 'vch_fx_no_rate',
    nextVoucherNumber: 1,
    ownerId: 'owner_phase1',
    deviceId: 'device_phase1',
    payload,
    products: [product],
    party,
  }), /نرخ تبدیل معتبر/);
});

test('invoice cancellation cannot proceed without its original permanent voucher', () => {
  const seed = createHolooSeedData('owner_phase1');
  const product = makeProduct(seed.products[0]);
  const party = seed.parties.find((p) => p.partyType === 'customer') || seed.parties[0];
  const invoice = {
    id: 'inv_missing_voucher',
    ownerId: 'owner_phase1',
    ...makeInvoicePayload(product, party),
    voucherId: undefined,
  } as Invoice;
  assert.throws(() => planInvoiceCancellation({
    invoice,
    cancellationDate: '1405/01/03',
    products: [product],
    vouchers: [],
    cheques: [],
    ownerId: 'owner_phase1',
    reversalVoucherId: 'vch_reversal',
    nextVoucherNumber: 2,
    deviceId: 'device_phase1',
  }), /سند قطعی و مرتبط/);
});

async function main() {
  let failed = 0;
  for (const item of tests) {
    try {
      item.fn();
      process.stdout.write('✓ ' + item.name + '\n');
    } catch (error) {
      failed += 1;
      process.stderr.write('✗ ' + item.name + ': ' + (error instanceof Error ? error.message : String(error)) + '\n');
    }
  }
  process.stdout.write('\nPhase 1 financial integrity: ' + (tests.length - failed) + '/' + tests.length + ' passed.\n');
  if (failed > 0) process.exitCode = 1;
}

void main();
