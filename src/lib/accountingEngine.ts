import {
  Account,
  Cheque,
  ConsumedCostLayerAllocation,
  CostCenter,
  Employee,
  FixedAsset,
  InventoryCostingMethod,
  InventoryCostLayer,
  Invoice,
  IranFiscalYearStatutoryParams,
  Party,
  Product,
  TrialBalanceRow,
  Voucher,
  VoucherLine,
} from '../types/accounting';
import {
  applyInventoryMovementStep,
  normalizeProductCostState,
  planWarehouseTransfer,
  roundQty,
} from './inventoryCostingEngine';
import {
  calculateIranMonthlyPayrollTax,
  getStatutoryParamsForYear,
} from './iranStatutoryParams';
import { getFiscalYearEndShamsiDate, isValidJalaliDate } from './jalaliCalendar';
import { checkOfflineQuotaAvailability } from './offlineInventoryQuota';
import { convertForeignToIrr, roundCurrency } from './currency';
import {
  addIrr,
  allocateProportionalIrr,
  assertSafeIrrBigInt,
  assertSafeIrrNumber,
  assertStrictIntegerIrr,
  isStrictSafeIntegerIrr,
  mulDivRoundIrr,
  mulQtyByCurrency,
  mulQtyByIrr,
  percentOfIrr,
  subCurrency,
  subIrr,
  sumIrrBigInt,
  toExactIrr,
  toExactIrrBigInt,
} from './moneyMath';

export interface LedgerFilterOptions {
  /** Official reports default to false (excludes draft vouchers). Pass true to preview drafts. */
  includeDrafts?: boolean;
  /** Optional Shamsi fiscal year (e.g. "1405") to isolate vouchers strictly to that fiscal period. */
  fiscalYear?: string;
  /** Exclude year-end closing vouchers (used for Income Statement calculation). */
  excludeClosing?: boolean;
}

/**
 * Filters vouchers for financial reporting:
 * 1. Excludes draft (`status === 'draft'`) vouchers by default so official reports only reflect permanent postings.
 * 2. Isolates a specific fiscal period (`YYYY/`) when `fiscalYear` is provided.
 * 3. Optionally excludes year-end closing vouchers.
 */
export function filterVouchersForReport(
  vouchers: Voucher[],
  options?: LedgerFilterOptions
): Voucher[] {
  const includeDrafts = options?.includeDrafts === true;
  const excludeClosing = options?.excludeClosing === true;
  const requestedFiscalYear = options?.fiscalYear ? String(options.fiscalYear).trim() : '';

  return vouchers.filter((v) => {
    if (!includeDrafts && v.status === 'draft') return false;
    if (excludeClosing && v.voucherType === 'closing') return false;
    if (requestedFiscalYear) {
      const voucherFiscalYear = String(v.fiscalYear || extractFiscalYearFromDate(v.date) || '').trim();
      if (voucherFiscalYear !== requestedFiscalYear) return false;
    }
    return true;
  });
}

export function computeTrialBalance(
  accounts: Account[],
  vouchers: Voucher[],
  options?: LedgerFilterOptions
): TrialBalanceRow[] {
  const accountMap = new Map<string, Account>();
  accounts.forEach((a) => accountMap.set(a.code, a));

  const totals = new Map<
    string,
    { openingDebit: bigint; openingCredit: bigint; periodDebit: bigint; periodCredit: bigint }
  >();

  const scopedVouchers = filterVouchersForReport(vouchers, options);

  for (const v of scopedVouchers) {
    const isOpening = v.voucherType === 'opening';
    for (const line of v.lines) {
      const prev = totals.get(line.accountCode) ?? {
        openingDebit: 0n,
        openingCredit: 0n,
        periodDebit: 0n,
        periodCredit: 0n,
      };
      const d = toExactIrrBigInt(line.debit ?? 0);
      const c = toExactIrrBigInt(line.credit ?? 0);
      if (isOpening) {
        prev.openingDebit += d;
        prev.openingCredit += c;
      } else {
        prev.periodDebit += d;
        prev.periodCredit += c;
      }
      totals.set(line.accountCode, prev);
    }
  }

  const rows: TrialBalanceRow[] = [];
  totals.forEach((vals, code) => {
    const acc = accountMap.get(code);
    const totalDebitBig = vals.openingDebit + vals.periodDebit;
    const totalCreditBig = vals.openingCredit + vals.periodCredit;
    const diffBig = totalDebitBig - totalCreditBig;
    rows.push({
      accountCode: code,
      accountTitle: acc?.title ?? `حساب ${code}`,
      category: acc?.category ?? 'asset',
      openingDebit: assertSafeIrrNumber(vals.openingDebit, `مانده بدهکار افتتاحیه حساب ${code}`),
      openingCredit: assertSafeIrrNumber(vals.openingCredit, `مانده بستانکار افتتاحیه حساب ${code}`),
      periodDebit: assertSafeIrrNumber(vals.periodDebit, `گردش بدهکار دوره حساب ${code}`),
      periodCredit: assertSafeIrrNumber(vals.periodCredit, `گردش بستانکار دوره حساب ${code}`),
      totalDebit: assertSafeIrrNumber(totalDebitBig, `جمع بدهکار حساب ${code}`),
      totalCredit: assertSafeIrrNumber(totalCreditBig, `جمع بستانکار حساب ${code}`),
      balanceDebit: diffBig > 0n ? assertSafeIrrNumber(diffBig, `مانده بدهکار حساب ${code}`) : 0,
      balanceCredit: diffBig < 0n ? assertSafeIrrNumber(-diffBig, `مانده بستانکار حساب ${code}`) : 0,
    });
  });

  return rows.sort((a, b) => a.accountCode.localeCompare(b.accountCode));
}

export interface IncomeStatementSummary {
  grossSales: number;
  salesReturns: number;
  otherRevenue: number;
  fxGain: number;
  netSales: number;
  cogs: number;
  grossProfit: number;
  operatingExpenses: number;
  nonOperatingExpenses: number;
  operatingProfit: number;
  netProfit: number;
  grossMarginPct: number;
  netMarginPct: number;
  expenseRows: { code: string; title: string; amount: number }[];
}

export function computeIncomeStatement(trialRows: TrialBalanceRow[]): IncomeStatementSummary {
  let grossSalesBig = 0n;
  let salesReturnsBig = 0n;
  let otherRevenueBig = 0n;
  let fxGainBig = 0n;
  let cogsBig = 0n;
  let operatingExpensesBig = 0n;
  let nonOperatingExpensesBig = 0n;
  const expenseRows: { code: string; title: string; amount: number }[] = [];

  for (const row of trialRows) {
    const balD = toExactIrrBigInt(row.balanceDebit ?? 0);
    const balC = toExactIrrBigInt(row.balanceCredit ?? 0);
    const netCreditBig = balC - balD;
    const netDebitBig = balD - balC;
    if (row.category === 'revenue') {
      if (row.accountCode.startsWith('602')) {
        salesReturnsBig += netDebitBig;
      } else if (row.accountCode.startsWith('609')) {
        fxGainBig += netCreditBig;
        otherRevenueBig += netCreditBig;
      } else if (row.accountCode.startsWith('603')) {
        otherRevenueBig += netCreditBig;
      } else {
        grossSalesBig += netCreditBig;
      }
    } else if (row.category === 'cogs') {
      cogsBig += netDebitBig;
    } else if (row.category === 'expense') {
      if (row.accountCode.startsWith('809')) {
        nonOperatingExpensesBig += netDebitBig;
      } else {
        operatingExpensesBig += netDebitBig;
      }
      if (netDebitBig !== 0n) {
        expenseRows.push({
          code: row.accountCode,
          title: row.accountTitle,
          amount: assertSafeIrrNumber(netDebitBig, `هزینه حساب ${row.accountCode}`),
        });
      }
    }
  }

  const netSalesBig = grossSalesBig - salesReturnsBig;
  const grossProfitBig = netSalesBig - cogsBig;
  const operatingProfitBig = grossProfitBig - operatingExpensesBig;
  const netProfitBig = operatingProfitBig + otherRevenueBig - nonOperatingExpensesBig;
  const grossSales = assertSafeIrrNumber(grossSalesBig, 'فروش ناخالص');
  const salesReturns = assertSafeIrrNumber(salesReturnsBig, 'برگشت از فروش');
  const otherRevenue = assertSafeIrrNumber(otherRevenueBig, 'سایر درآمدها');
  const fxGain = assertSafeIrrNumber(fxGainBig, 'سود تسعیر ارز');
  const netSales = assertSafeIrrNumber(netSalesBig, 'فروش خالص');
  const cogs = assertSafeIrrNumber(cogsBig, 'بهای تمام‌شده کالای فروش‌رفته');
  const grossProfit = assertSafeIrrNumber(grossProfitBig, 'سود ناخالص');
  const operatingExpenses = assertSafeIrrNumber(operatingExpensesBig, 'هزینه‌های عملیاتی');
  const nonOperatingExpenses = assertSafeIrrNumber(nonOperatingExpensesBig, 'هزینه‌های غیرعملیاتی');
  const operatingProfit = assertSafeIrrNumber(operatingProfitBig, 'سود عملیاتی');
  const netProfit = assertSafeIrrNumber(netProfitBig, 'سود خالص');
  const grossMarginPct = netSales > 0 ? (grossProfit / netSales) * 100 : 0;
  const netMarginPct = netSales > 0 ? (netProfit / netSales) * 100 : 0;

  return {
    grossSales,
    salesReturns,
    otherRevenue,
    fxGain,
    netSales,
    cogs,
    grossProfit,
    operatingExpenses,
    nonOperatingExpenses,
    operatingProfit,
    netProfit,
    grossMarginPct,
    netMarginPct,
    expenseRows,
  };
}

export interface BalanceSheetSummary {
  assets: { code: string; title: string; amount: number }[];
  liabilities: { code: string; title: string; amount: number }[];
  equity: { code: string; title: string; amount: number }[];
  totalAssets: number;
  totalLiabilities: number;
  totalEquity: number;
  currentPeriodProfit: number;
  difference: number;
  isBalanced: boolean;
}

export function computeBalanceSheet(trialRows: TrialBalanceRow[]): BalanceSheetSummary {
  // Compute unclosed current-period net profit directly from the provided trial balance
  // (after year-end closing, temporary accounts are zeroed and profit is already inside 50201, so no double-counting)
  const income = computeIncomeStatement(trialRows);
  const assets: { code: string; title: string; amount: number }[] = [];
  const liabilities: { code: string; title: string; amount: number }[] = [];
  const equity: { code: string; title: string; amount: number }[] = [];

  for (const row of trialRows) {
    const netDebitBig = toExactIrrBigInt(row.balanceDebit ?? 0) - toExactIrrBigInt(row.balanceCredit ?? 0);
    const netCreditBig = -netDebitBig;
    const netDebit = assertSafeIrrNumber(netDebitBig, `ترازنامه بدهکار حساب ${row.accountCode}`);
    const netCredit = assertSafeIrrNumber(netCreditBig, `ترازنامه بستانکار حساب ${row.accountCode}`);
    if (row.category === 'asset' && netDebit !== 0) {
      assets.push({ code: row.accountCode, title: row.accountTitle, amount: netDebit });
    } else if (row.category === 'liability' && netCredit !== 0) {
      // Reclassify debit-balance VAT input credit (30302) as a Current Asset under Iranian accounting standards
      if (row.accountCode === '30302' && netDebit > 0) {
        assets.push({
          code: row.accountCode,
          title: `${row.accountTitle} (اعتبار قابل استرداد)`,
          amount: netDebit,
        });
      } else {
        liabilities.push({ code: row.accountCode, title: row.accountTitle, amount: netCredit });
      }
    } else if (row.category === 'equity' && netCredit !== 0) {
      equity.push({ code: row.accountCode, title: row.accountTitle, amount: netCredit });
    }
  }

  if (income.netProfit !== 0) {
    equity.push({
      code: '90101',
      title: 'سود (زیان) خالص دوره جاری',
      amount: income.netProfit,
    });
  }

  let totalAssetsBig = 0n;
  for (const a of assets) totalAssetsBig += toExactIrrBigInt(a.amount);
  let totalLiabilitiesBig = 0n;
  for (const l of liabilities) totalLiabilitiesBig += toExactIrrBigInt(l.amount);
  let totalEquityBig = 0n;
  for (const e of equity) totalEquityBig += toExactIrrBigInt(e.amount);
  const diffBig = totalAssetsBig - (totalLiabilitiesBig + totalEquityBig);

  return {
    assets,
    liabilities,
    equity,
    totalAssets: assertSafeIrrNumber(totalAssetsBig, 'جمع دارایی‌ها'),
    totalLiabilities: assertSafeIrrNumber(totalLiabilitiesBig, 'جمع بدهی‌ها'),
    totalEquity: assertSafeIrrNumber(totalEquityBig, 'جمع حقوق صاحبان سهام'),
    currentPeriodProfit: income.netProfit,
    difference: assertSafeIrrNumber(diffBig, 'اختلاف ترازنامه'),
    isBalanced: diffBig === 0n,
  };
}

/**
 * Computes exact open account balances for each Party (excluding cheque instruments 103* and 302*
 * so that Party Subsidiary Ledgers reconcile 100% with General Ledger 10401 and 30101).
 */
export function computePartyBalances(
  parties: Party[],
  vouchers: Voucher[],
  options?: LedgerFilterOptions
): Map<string, number> {
  const balancesBig = new Map<string, bigint>();
  for (const p of parties) {
    balancesBig.set(p.id, 0n);
  }
  const scopedVouchers = filterVouchersForReport(vouchers, options);
  for (const v of scopedVouchers) {
    for (const line of v.lines) {
      if (!line.partyId || !balancesBig.has(line.partyId)) continue;
      // Exclude cheque tracking accounts (اسناد دریافتنی/پرداختنی) from open party AR/AP balance
      if (line.accountCode.startsWith('103') || line.accountCode.startsWith('302')) continue;
      const cur = balancesBig.get(line.partyId) ?? 0n;
      const debitBig = toExactIrrBigInt(line.debit ?? 0);
      const creditBig = toExactIrrBigInt(line.credit ?? 0);
      balancesBig.set(line.partyId, cur + debitBig - creditBig);
    }
  }
  const balances = new Map<string, number>();
  for (const [partyId, balBig] of balancesBig.entries()) {
    balances.set(partyId, assertSafeIrrNumber(balBig, `computePartyBalances(${partyId})`));
  }
  return balances;
}

export interface LedgerEntry {
  voucherId: string;
  voucherNumber: number;
  date: string;
  accountCode: string;
  accountTitle: string;
  description: string;
  debit: number;
  credit: number;
  runningBalance: number;
  partyName?: string;
}

export function computeAccountLedger(
  accountCode: string,
  vouchers: Voucher[],
  fromDate?: string,
  toDate?: string,
  options?: LedgerFilterOptions
): LedgerEntry[] {
  const entries: LedgerEntry[] = [];
  let runningBig = 0n;
  const scoped = filterVouchersForReport(vouchers, options);
  const sorted = [...scoped].sort((a, b) => a.voucherNumber - b.voucherNumber);
  for (const v of sorted) {
    if (toDate && v.date > toDate) continue;
    for (const line of v.lines) {
      if (line.accountCode === accountCode || line.accountCode.startsWith(accountCode)) {
        const dBig = toExactIrrBigInt(line.debit ?? 0);
        const cBig = toExactIrrBigInt(line.credit ?? 0);
        runningBig += dBig - cBig;
        const d = assertSafeIrrNumber(dBig, 'computeAccountLedger.debit');
        const c = assertSafeIrrNumber(cBig, 'computeAccountLedger.credit');
        const running = assertSafeIrrNumber(runningBig, 'computeAccountLedger.runningBalance');
        if (fromDate && v.date < fromDate) continue;
        entries.push({
          voucherId: v.id,
          voucherNumber: v.voucherNumber,
          date: v.date,
          accountCode: line.accountCode,
          accountTitle: line.accountTitle,
          description: line.description || v.description,
          debit: d,
          credit: c,
          runningBalance: running,
          partyName: line.partyName,
        });
      }
    }
  }
  return entries;
}

export function computePartyLedger(
  partyId: string,
  vouchers: Voucher[],
  includeCheques = false,
  fromDate?: string,
  toDate?: string,
  options?: LedgerFilterOptions
): LedgerEntry[] {
  const entries: LedgerEntry[] = [];
  let runningBig = 0n;
  const scoped = filterVouchersForReport(vouchers, options);
  const sorted = [...scoped].sort((a, b) => a.voucherNumber - b.voucherNumber);
  for (const v of sorted) {
    if (toDate && v.date > toDate) continue;
    for (const line of v.lines) {
      if (line.partyId !== partyId) continue;
      const isChequeAcc = line.accountCode.startsWith('103') || line.accountCode.startsWith('302');
      if (!includeCheques && isChequeAcc) continue;
      const dBig = toExactIrrBigInt(line.debit ?? 0);
      const cBig = toExactIrrBigInt(line.credit ?? 0);
      runningBig += dBig - cBig;
      const d = assertSafeIrrNumber(dBig, 'computePartyLedger.debit');
      const c = assertSafeIrrNumber(cBig, 'computePartyLedger.credit');
      const running = assertSafeIrrNumber(runningBig, 'computePartyLedger.runningBalance');
      if (fromDate && v.date < fromDate) continue;
      entries.push({
        voucherId: v.id,
        voucherNumber: v.voucherNumber,
        date: v.date,
        accountCode: line.accountCode,
        accountTitle: line.accountTitle,
        description: line.description || v.description,
        debit: d,
        credit: c,
        runningBalance: running,
        partyName: line.partyName,
      });
    }
  }
  return entries;
}

export interface ProductProfitabilityRow {
  productId: string;
  sku: string;
  productName: string;
  soldQty: number;
  returnedQty: number;
  netQty: number;
  netSalesRevenue: number;
  estimatedCogs: number;
  grossProfit: number;
  marginPct: number;
}

export function computeProductProfitability(
  invoices: Invoice[],
  products: Product[],
  fiscalYear?: string
): ProductProfitabilityRow[] {
  const productMap = new Map<string, Product>();
  products.forEach((p) => productMap.set(p.id, p));
  const fyPrefix = fiscalYear ? `${String(fiscalYear).trim()}/` : '';

  const acc = new Map<
    string,
    {
      productId: string;
      sku: string;
      productName: string;
      soldQty: number;
      returnedQty: number;
      netQty: number;
      netSalesRevenueBig: bigint;
      estimatedCogsBig: bigint;
    }
  >();

  for (const inv of invoices) {
    if (inv.status === 'cancelled') continue;
    if (inv.invoiceType !== 'sale' && inv.invoiceType !== 'sale_return') continue;
    if (fyPrefix && typeof inv.date === 'string' && !inv.date.startsWith(fyPrefix)) continue;
    const isReturn = inv.invoiceType === 'sale_return';

    for (const item of inv.items) {
      const prod = productMap.get(item.productId);
      const buyPrice = item.unitCostSnapshot !== undefined ? item.unitCostSnapshot : (prod?.buyPrice ?? 0);
      const grossRev = mulQtyByIrr(item.quantity, toExactIrr(item.unitPrice));
      const netLineRevBig = BigInt(subIrr(grossRev, toExactIrr(item.discount ?? 0)));
      const lineCogsBig =
        item.totalCostIrr !== undefined && Number.isFinite(item.totalCostIrr)
          ? toExactIrrBigInt(item.totalCostIrr)
          : BigInt(mulQtyByIrr(item.quantity, toExactIrr(buyPrice)));

      const row = acc.get(item.productId) ?? {
        productId: item.productId,
        sku: item.sku,
        productName: item.productName,
        soldQty: 0,
        returnedQty: 0,
        netQty: 0,
        netSalesRevenueBig: 0n,
        estimatedCogsBig: 0n,
      };

      if (isReturn) {
        row.returnedQty += item.quantity;
        row.netQty -= item.quantity;
        row.netSalesRevenueBig -= netLineRevBig;
        row.estimatedCogsBig -= lineCogsBig;
      } else {
        row.soldQty += item.quantity;
        row.netQty += item.quantity;
        row.netSalesRevenueBig += netLineRevBig;
        row.estimatedCogsBig += lineCogsBig;
      }

      acc.set(item.productId, row);
    }
  }

  return Array.from(acc.values())
    .map((row) => {
      const netSalesRevenue = assertSafeIrrNumber(
        row.netSalesRevenueBig,
        `computeProductProfitability.netSalesRevenue(${row.productId})`
      );
      const estimatedCogs = assertSafeIrrNumber(
        row.estimatedCogsBig,
        `computeProductProfitability.estimatedCogs(${row.productId})`
      );
      const grossProfit = assertSafeIrrNumber(
        row.netSalesRevenueBig - row.estimatedCogsBig,
        `computeProductProfitability.grossProfit(${row.productId})`
      );
      const marginPct = netSalesRevenue > 0 ? (grossProfit / netSalesRevenue) * 100 : 0;
      return {
        productId: row.productId,
        sku: row.sku,
        productName: row.productName,
        soldQty: row.soldQty,
        returnedQty: row.returnedQty,
        netQty: row.netQty,
        netSalesRevenue,
        estimatedCogs,
        grossProfit,
        marginPct,
      };
    })
    .sort((a, b) => b.grossProfit - a.grossProfit);
}

export interface CostCenterPnLRow {
  costCenter: CostCenter;
  revenue: number;
  cogs: number;
  expenses: number;
  netResult: number;
  budgetUsagePct: number;
}

export function computeCostCenterPnL(
  costCenters: CostCenter[],
  vouchers: Voucher[],
  options?: LedgerFilterOptions
): CostCenterPnLRow[] {
  const stats = new Map<string, { revenue: bigint; cogs: bigint; expenses: bigint }>();
  costCenters.forEach((cc) => stats.set(cc.id, { revenue: 0n, cogs: 0n, expenses: 0n }));

  const scopedVouchers = filterVouchersForReport(vouchers, options);
  for (const v of scopedVouchers) {
    for (const l of v.lines) {
      if (!l.costCenterId || !stats.has(l.costCenterId)) continue;
      const s = stats.get(l.costCenterId)!;
      const d = toExactIrrBigInt(l.debit ?? 0);
      const c = toExactIrrBigInt(l.credit ?? 0);
      if (l.accountCode.startsWith('6')) {
        s.revenue += c - d;
      } else if (l.accountCode.startsWith('7')) {
        s.cogs += d - c;
      } else if (l.accountCode.startsWith('8')) {
        s.expenses += d - c;
      }
    }
  }

  return costCenters.map((cc) => {
    const s = stats.get(cc.id)!;
    const revenue = assertSafeIrrNumber(s.revenue, `computeCostCenterPnL.revenue(${cc.id})`);
    const cogs = assertSafeIrrNumber(s.cogs, `computeCostCenterPnL.cogs(${cc.id})`);
    const expenses = assertSafeIrrNumber(s.expenses, `computeCostCenterPnL.expenses(${cc.id})`);
    const totalCostBig = s.cogs + s.expenses;
    const totalCost = assertSafeIrrNumber(totalCostBig, `computeCostCenterPnL.totalCost(${cc.id})`);
    const netResult = assertSafeIrrNumber(s.revenue - totalCostBig, `computeCostCenterPnL.netResult(${cc.id})`);
    return {
      costCenter: cc,
      revenue,
      cogs,
      expenses,
      netResult,
      budgetUsagePct: cc.budget > 0 ? Math.round((totalCost / cc.budget) * 100) : 0,
    };
  });
}

export type AuditSeverity = 'pass' | 'warning' | 'error';

export interface AuditCheckItem {
  id: string;
  title: string;
  category: string;
  status: AuditSeverity;
  /** Structured severity label for reporting ('critical' | 'warning' | 'info') */
  severity?: 'critical' | 'warning' | 'info';
  summary: string;
  details: string[];
  probableCause?: string;
  relatedRefs?: string[];
  discrepancyAmount?: number;
  suggestedFix?: string;
  targetModule: 'vouchers' | 'reports' | 'parties' | 'inventory' | 'treasury' | 'invoices';
}

export interface AuditReport {
  score: number;
  passedCount: number;
  warningCount: number;
  errorCount: number;
  checks: AuditCheckItem[];
  reconciliation: {
    glReceivables: number;
    subReceivables: number;
    glPayables: number;
    subPayables: number;
    glSalesVat: number;
    invSalesVat: number;
    glPurchaseVat: number;
    invPurchaseVat: number;
    glInventory: number;
    subInventory: number;
    glChequesReceivableBox: number;
    subChequesReceivableBox: number;
    glChequesReceivableBank: number;
    subChequesReceivableBank: number;
    glChequesPayable: number;
    subChequesPayable: number;
    glCogs: number;
    invCogs: number;
  };
}

export function computeAuditReport(input: {
  accounts: Account[];
  vouchers: Voucher[];
  invoices: Invoice[];
  parties: Party[];
  products: Product[];
  cheques: Cheque[];
  trialBalance: TrialBalanceRow[];
  balanceSheet: BalanceSheetSummary;
  partyBalances: Map<string, number>;
  fiscalYear?: string;
  pendingOutboxCount?: number;
}): AuditReport {
  const {
    accounts,
    vouchers,
    invoices,
    parties,
    products,
    cheques,
    trialBalance,
    balanceSheet,
    partyBalances,
    fiscalYear,
    pendingOutboxCount,
  } = input;
  const checks: AuditCheckItem[] = [];
  const requestedFiscalYear = fiscalYear ? String(fiscalYear).trim() : '';
  const scopedVouchers = requestedFiscalYear
    ? vouchers.filter((v) => String(v.fiscalYear || extractFiscalYearFromDate(v.date) || '').trim() === requestedFiscalYear)
    : vouchers;
  const scopedInvoices = requestedFiscalYear
    ? invoices.filter((invoice) => extractFiscalYearFromDate(invoice.date) === requestedFiscalYear)
    : invoices;
  const accountMap = new Map(accounts.map((a) => [a.code, a]));

  // 1. Voucher double-entry mathematical integrity & postable account check (BigInt-exact, zero IEEE-754 loss)
  const unbalancedVouchers: string[] = [];
  const unbalancedRefs: string[] = [];
  let maxUnbalancedDiffBig = 0n;
  for (const v of scopedVouchers) {
    let sumDBig = 0n;
    let sumCBig = 0n;
    let hasZeroOrDual = false;
    let hasNonIntegerRial = false;
    let hasInvalidAcc = false;

    for (const l of v.lines) {
      let rawD = 0;
      let rawC = 0;
      try {
        rawD = assertStrictIntegerIrr(l.debit ?? 0, 'بدهکار آرتیکل سند', false);
        rawC = assertStrictIntegerIrr(l.credit ?? 0, 'بستانکار آرتیکل سند', false);
      } catch {
        hasNonIntegerRial = true;
      }
      if (
        rawD < 0 ||
        rawC < 0 ||
        (rawD === 0 && rawC === 0) ||
        (rawD > 0 && rawC > 0)
      ) {
        hasZeroOrDual = true;
      }
      sumDBig += BigInt(rawD);
      sumCBig += BigInt(rawC);

      const a = accountMap.get(l.accountCode);
      if (!a || a.level === 'group' || a.level === 'kol') {
        hasInvalidAcc = true;
      }
    }

    const diffBig = sumDBig >= sumCBig ? sumDBig - sumCBig : sumCBig - sumDBig;
    let headerD = 0;
    let headerC = 0;
    let headerValid = true;
    try {
      headerD = assertStrictIntegerIrr(v.totalDebit, 'جمع بدهکار سربرگ سند', false);
      headerC = assertStrictIntegerIrr(v.totalCredit, 'جمع بستانکار سربرگ سند', false);
    } catch {
      headerValid = false;
      hasNonIntegerRial = true;
    }
    const headerMismatch =
      !headerValid ||
      BigInt(headerD) !== sumDBig ||
      BigInt(headerC) !== sumCBig;

    if (
      diffBig > 0n ||
      v.lines.length < 2 ||
      headerMismatch ||
      sumDBig <= 0n ||
      hasZeroOrDual ||
      hasNonIntegerRial ||
      hasInvalidAcc
    ) {
      if (diffBig > maxUnbalancedDiffBig) maxUnbalancedDiffBig = diffBig;
      unbalancedRefs.push(v.id);
      unbalancedVouchers.push(
        `سند #${v.voucherNumber} (بدهکار: ${sumDBig.toString()} / بستانکار: ${sumCBig.toString()}${hasNonIntegerRial ? ' — مبلغ ریالی اعشاری/غیرایمن' : ''}${hasZeroOrDual ? ' — آرتیکل صفر یا دوطرفه' : ''}${hasInvalidAcc ? ' — کد حساب نامعتبر/کل' : ''})`
      );
    }
  }
  const maxUnbalancedDiff = maxUnbalancedDiffBig > BigInt(Number.MAX_SAFE_INTEGER)
    ? Number.MAX_SAFE_INTEGER
    : Number(maxUnbalancedDiffBig);
  checks.push({
    id: 'voucher-balance',
    title: 'کنترل تراز دوبل و اعتبار آرتیکل‌های تمامی اسناد حسابداری',
    category: 'هسته حسابداری',
    status: unbalancedVouchers.length === 0 ? 'pass' : 'error',
    severity: unbalancedVouchers.length === 0 ? 'info' : 'critical',
    summary:
      unbalancedVouchers.length === 0
        ? `تمامی ${scopedVouchers.length} سند ثبت‌شده دارای تراز دقیق (بدهکار = بستانکار)، حساب معین معتبر و حداقل ۲ آرتیکل هستند.`
        : `${unbalancedVouchers.length} سند دارای عدم توازن یا خطای ساختاری آرتیکل شناسایی شد.`,
    details: unbalancedVouchers,
    probableCause:
      unbalancedVouchers.length > 0
        ? 'ثبت سند دستی ناتراز، استفاده از کد حساب کل/گروه به جای معین، یا دستکاری داده خام.'
        : undefined,
    relatedRefs: unbalancedRefs,
    discrepancyAmount: maxUnbalancedDiff,
    suggestedFix:
      unbalancedVouchers.length > 0
        ? 'سندهای نامعتبر را بازبینی کرده و در صورت دائم بودن، با صدور سند اصلاحی/معکوس تراز را برقرار کنید.'
        : undefined,
    targetModule: 'vouchers',
  });

  // 2. Per-Fiscal-Year Voucher numbering continuity & chronological date check
  const byYear = new Map<string, Voucher[]>();
  for (const v of scopedVouchers) {
    const yr = v.fiscalYear || extractFiscalYearFromDate(v.date) || 'unknown';
    const arr = byYear.get(yr) || [];
    arr.push(v);
    byYear.set(yr, arr);
  }
  const seqIssues: string[] = [];
  const seqRefs: string[] = [];
  for (const [yr, yrVouchers] of byYear.entries()) {
    const sortedByNum = [...yrVouchers].sort((a, b) => a.voucherNumber - b.voucherNumber);
    for (let i = 0; i < sortedByNum.length; i++) {
      const expected = i + 1;
      if (sortedByNum[i].voucherNumber !== expected) {
        seqIssues.push(
          `سال ${yr} — گسست در شماره سند: انتظار #${expected} اما سند #${sortedByNum[i].voucherNumber} ثبت شده است.`
        );
        seqRefs.push(sortedByNum[i].id);
        break;
      }
      if (i > 0 && sortedByNum[i].date < sortedByNum[i - 1].date) {
        seqIssues.push(
          `سال ${yr} — عدم ترتیب تاریخی بین سند #${sortedByNum[i - 1].voucherNumber} (${sortedByNum[i - 1].date}) و سند #${sortedByNum[i].voucherNumber} (${sortedByNum[i].date}).`
        );
        seqRefs.push(sortedByNum[i].id);
      }
    }
  }
  checks.push({
    id: 'voucher-sequence',
    title: 'کنترل توالی شماره‌گذاری و ترتیب تاریخی اسناد به تفکیک سال مالی',
    category: 'دفاتر قانونی',
    status: seqIssues.length === 0 ? 'pass' : 'warning',
    severity: seqIssues.length === 0 ? 'info' : 'warning',
    summary:
      seqIssues.length === 0
        ? 'شماره اسناد در هر سال مالی از ۱ تا آخرین سند بدون گسست و منطبق بر ترتیب تاریخ شمسی است.'
        : 'گسست شماره یا ناهماهنگی تاریخ در اسناد وجود دارد (قابل اصلاح با مرتب‌سازی سالانه).',
    details: seqIssues,
    probableCause: seqIssues.length > 0 ? 'حذف سند موقت یا ثبت سند عطف به تاریخ گذشته.' : undefined,
    relatedRefs: seqRefs,
    suggestedFix:
      seqIssues.length > 0 ? 'از ابزار «مرتب‌سازی و شماره‌گذاری مجدد اسناد» در بخش اسناد حسابداری استفاده کنید.' : undefined,
    targetModule: 'vouchers',
  });

  // 3. Duplicate Voucher & Duplicate Reference Check
  const dupIssues: string[] = [];
  const dupRefs: string[] = [];
  const seenRefMap = new Map<string, Voucher>();
  const seenFpMap = new Map<string, Voucher>();
  for (const v of scopedVouchers) {
    if (v.referenceId && !v.reversalOfVoucherId) {
      const prevRef = seenRefMap.get(v.referenceId);
      if (prevRef) {
        dupIssues.push(
          `سند تکراری برای مرجع ${v.referenceId}: سند #${prevRef.voucherNumber} و سند #${v.voucherNumber}`
        );
        dupRefs.push(prevRef.id, v.id);
      } else {
        seenRefMap.set(v.referenceId, v);
      }
    }
    if (!v.reversalOfVoucherId && !v.referenceId?.startsWith('settle_') && v.voucherType !== 'opening' && v.voucherType !== 'closing') {
      const fp = computeVoucherFingerprint({
        date: v.date,
        voucherType: v.voucherType,
        lines: v.lines,
      });
      const prevFp = seenFpMap.get(fp);
      if (prevFp) {
        dupIssues.push(
          `سندهای کاملاً همسان (مظنون به ثبت تکراری): سند #${prevFp.voucherNumber} و سند #${v.voucherNumber} در تاریخ ${v.date}`
        );
        dupRefs.push(prevFp.id, v.id);
      } else {
        seenFpMap.set(fp, v);
      }
    }
  }
  checks.push({
    id: 'duplicate-vouchers',
    title: 'کنترل عدم ثبت سند تکراری یا فاکتور دارای دو سند',
    category: 'کنترل داخلی',
    status: dupIssues.length === 0 ? 'pass' : 'error',
    severity: dupIssues.length === 0 ? 'info' : 'critical',
    summary:
      dupIssues.length === 0
        ? 'هیچ سند تکراری یا فاکتور دارای دو سند حسابداری شناسایی نشد.'
        : `${dupIssues.length} مورد سند تکراری یا مرجع همپوشان شناسایی شد.`,
    details: dupIssues,
    probableCause: dupIssues.length > 0 ? 'تکرار ارسال فاکتور یا ثبت دستی مجدد سند اتوماتیک.' : undefined,
    relatedRefs: Array.from(new Set(dupRefs)),
    suggestedFix:
      dupIssues.length > 0 ? 'سند تکراری را با سند معکوس خنثی کرده و مرجع فاکتور را بررسی کنید.' : undefined,
    targetModule: 'vouchers',
  });

  // 4. Invoice-to-Voucher Coverage (Missing & Orphan Vouchers)
  const voucherById = new Map(vouchers.map((v) => [v.id, v]));
  const voucherByRef = new Map<string, Voucher>();
  vouchers.forEach((v) => {
    if (v.referenceId && !v.reversalOfVoucherId) voucherByRef.set(v.referenceId, v);
  });
  const invoiceById = new Map(invoices.map((i) => [i.id, i]));
  const invVoucherIssues: string[] = [];
  const invVoucherRefs: string[] = [];
  for (const inv of scopedInvoices) {
    if (inv.status === 'cancelled' || inv.invoiceType === 'proforma') continue;
    const hasVoucher =
      (inv.voucherId && voucherById.has(inv.voucherId)) || voucherByRef.has(inv.id);
    if (!hasVoucher) {
      invVoucherIssues.push(`فاکتور ${inv.invoiceNumber} (${inv.date}) فاقد سند حسابداری متصل است.`);
      invVoucherRefs.push(inv.id);
    }
  }
  const reversedOriginalIds = new Set<string>();
  const scopedRefCounts = new Map<string, number>();
  for (const rv of scopedVouchers) {
    if (rv.reversalOfVoucherId) reversedOriginalIds.add(rv.reversalOfVoucherId);
    if (rv.referenceId) {
      scopedRefCounts.set(rv.referenceId, (scopedRefCounts.get(rv.referenceId) ?? 0) + 1);
    }
  }
  for (const v of scopedVouchers) {
    if (v.referenceId && v.referenceId.startsWith('inv_')) {
      const inv = invoiceById.get(v.referenceId);
      if (!inv) {
        invVoucherIssues.push(`سند #${v.voucherNumber} به فاکتور ناموجود (${v.referenceId}) ارجاع دارد (سند یتیم).`);
        invVoucherRefs.push(v.id);
      } else if (inv.status === 'cancelled' && !v.reversalOfVoucherId) {
        const hasReversal =
          reversedOriginalIds.has(v.id) || (scopedRefCounts.get(inv.id) ?? 0) > 1;
        if (!hasReversal) {
          invVoucherIssues.push(
            `فاکتور ${inv.invoiceNumber} ابطال شده اما سند #${v.voucherNumber} بدون سند معکوس باقی مانده است.`
          );
          invVoucherRefs.push(v.id);
        }
      }
    }
  }
  checks.push({
    id: 'invoice-voucher-coverage',
    title: 'تطابق یک‌به‌یک فاکتورهای فعال با اسناد حسابداری (عدم وجود سند یتیم یا فاکتور بی‌سند)',
    category: 'حسابرسی تطبیقی',
    status: invVoucherIssues.length === 0 ? 'pass' : 'error',
    severity: invVoucherIssues.length === 0 ? 'info' : 'critical',
    summary:
      invVoucherIssues.length === 0
        ? 'تمامی فاکتورهای رسمی دارای سند حسابداری معتبر بوده و هیچ سند یتیمی وجود ندارد.'
        : `${invVoucherIssues.length} مورد ناهماهنگی بین فاکتورها و اسناد حسابداری یافت شد.`,
    details: invVoucherIssues,
    probableCause:
      invVoucherIssues.length > 0
        ? 'ثبت ناقص فاکتور در نسخه‌های قدیمی یا حذف/ابطال غیرمتقارن سند.'
        : undefined,
    relatedRefs: invVoucherRefs,
    suggestedFix:
      invVoucherIssues.length > 0
        ? 'برای فاکتورهای بی‌سند، سند متناظر صادر کرده و اسناد یتیم را معکوس نمایید.'
        : undefined,
    targetModule: 'invoices',
  });

  // 5. Trial Balance equality (BigInt-exact within strict safe-integer boundary)
  let totDBig = 0n;
  let totCBig = 0n;
  let balDBig = 0n;
  let balCBig = 0n;
  for (const r of trialBalance) {
    totDBig += toExactIrrBigInt(r.totalDebit ?? 0);
    totCBig += toExactIrrBigInt(r.totalCredit ?? 0);
    balDBig += toExactIrrBigInt(r.balanceDebit ?? 0);
    balCBig += toExactIrrBigInt(r.balanceCredit ?? 0);
  }
  const turnDiffBig = totDBig - totCBig;
  const balDiffBig = balDBig - balCBig;
  const absTurnDiffBig = turnDiffBig < 0n ? -turnDiffBig : turnDiffBig;
  const absBalDiffBig = balDiffBig < 0n ? -balDiffBig : balDiffBig;
  const maxTbDiffBig = absTurnDiffBig >= absBalDiffBig ? absTurnDiffBig : absBalDiffBig;
  const tbBalanced = turnDiffBig === 0n && balDiffBig === 0n;
  checks.push({
    id: 'trial-balance',
    title: 'توازن تراز آزمایشی (گردش کل و مانده)',
    category: 'تراز و صورت‌های مالی',
    status: tbBalanced ? 'pass' : 'error',
    severity: tbBalanced ? 'info' : 'critical',
    summary: tbBalanced
      ? 'جمع ستون‌های گردش بدهکار/بستانکار و مانده بدهکار/بستانکار تراز آزمایشی کاملاً برابر است.'
      : `اختلاف در تراز آزمایشی: گردش (${turnDiffBig.toString()}) / مانده (${balDiffBig.toString()}).`,
    details: tbBalanced
      ? []
      : [`اختلاف گردش: ${turnDiffBig.toString()}`, `اختلاف مانده: ${balDiffBig.toString()}`],
    discrepancyAmount: assertSafeIrrNumber(maxTbDiffBig, 'اختلاف تراز آزمایشی'),
    probableCause: !tbBalanced ? 'وجود حداقل یک سند ناتراز در دوره مالی جاری.' : undefined,
    suggestedFix: !tbBalanced ? 'کنترل «تراز دوبل اسناد» را بررسی و سند ناتراز را اصلاح کنید.' : undefined,
    targetModule: 'reports',
  });

  // 6. Balance Sheet equation integrity
  checks.push({
    id: 'balance-sheet',
    title: 'صحت معادله اساسی ترازنامه (دارایی = بدهی + سرمایه)',
    category: 'تراز و صورت‌های مالی',
    status: balanceSheet.isBalanced ? 'pass' : 'error',
    severity: balanceSheet.isBalanced ? 'info' : 'critical',
    summary: balanceSheet.isBalanced
      ? 'معادله ترازنامه با احتساب سود/زیان دوره جاری دقیقاً متوازن است.'
      : `ترازنامه دارای اختلاف ${Math.abs(balanceSheet.difference).toLocaleString('en-US')} ریال است.`,
    details: balanceSheet.isBalanced
      ? []
      : [
          `جمع دارایی‌ها: ${balanceSheet.totalAssets.toLocaleString('en-US')}`,
          `جمع بدهی و حقوق صاحبان سهام: ${(balanceSheet.totalLiabilities + balanceSheet.totalEquity).toLocaleString('en-US')}`,
        ],
    discrepancyAmount: Math.abs(balanceSheet.difference),
    probableCause: !balanceSheet.isBalanced
      ? 'عدم توازن تراز آزمایشی یا دسته‌بندی نادرست ماهیت یکی از حساب‌ها در کدینگ.'
      : undefined,
    suggestedFix: !balanceSheet.isBalanced
      ? 'کدینگ حساب‌ها (دارایی/بدهی/سرمایه/درآمد/هزینه) و تراز اسناد را بررسی کنید.'
      : undefined,
    targetModule: 'reports',
  });

  // 7. Subsidiary Ledger (Party Balances) vs General Ledger (10401 & 30101)
  const gl10401Row = trialBalance.find((r) => r.accountCode === '10401');
  const gl30101Row = trialBalance.find((r) => r.accountCode === '30101');
  const glReceivables = gl10401Row ? gl10401Row.balanceDebit - gl10401Row.balanceCredit : 0;
  const glPayables = gl30101Row ? gl30101Row.balanceCredit - gl30101Row.balanceDebit : 0;

  let subReceivables = 0;
  let subPayables = 0;
  const missingPartyRefs: string[] = [];
  const officialAuditVouchers = filterVouchersForReport(vouchers, {
    includeDrafts: false,
    fiscalYear,
  });
  for (const v of officialAuditVouchers) {
    for (const l of v.lines) {
      if (l.accountCode === '10401') {
        if (l.partyId) subReceivables += (Number(l.debit) || 0) - (Number(l.credit) || 0);
        else missingPartyRefs.push(`سند #${v.voucherNumber} (معین ۱۰۴۰۱ فاقد تفصیلی شخص)`);
      } else if (l.accountCode === '30101') {
        if (l.partyId) subPayables += (Number(l.credit) || 0) - (Number(l.debit) || 0);
        else missingPartyRefs.push(`سند #${v.voucherNumber} (معین ۳۰۱۰۱ فاقد تفصیلی شخص)`);
      }
    }
  }
  const subDiffAr = Math.abs(glReceivables - subReceivables);
  const subDiffAp = Math.abs(glPayables - subPayables);
  checks.push({
    id: 'sub-gl-reconcile',
    title: 'تطبیق دفتر معین بدهکاران/بستانکاران با تفصیلی اشخاص',
    category: 'حسابرسی تطبیقی',
    status: subDiffAr < 1 && subDiffAp < 1 && missingPartyRefs.length === 0 ? 'pass' : 'warning',
    severity: subDiffAr < 1 && subDiffAp < 1 && missingPartyRefs.length === 0 ? 'info' : 'warning',
    summary:
      subDiffAr < 1 && subDiffAp < 1 && missingPartyRefs.length === 0
        ? 'مانده کل معین ۱۰۴۰۱ و ۳۰۱۰۱ به ریال دقیق با جمع گردش تفصیلی طرف‌حساب‌ها منطبق است.'
        : 'برخی آرتیکل‌های ۱۰۴۰۱ یا ۳۰۱۰۱ فاقد انتخاب طرف‌حساب (تفصیلی) هستند.',
    details: [
      ...(subDiffAr >= 1 ? [`اختلاف معین و تفصیلی بدهکاران (۱۰۴۰۱): ${subDiffAr.toLocaleString('en-US')} ریال`] : []),
      ...(subDiffAp >= 1 ? [`اختلاف معین و تفصیلی بستانکاران (۳۰۱۰۱): ${subDiffAp.toLocaleString('en-US')} ریال`] : []),
      ...missingPartyRefs.slice(0, 8),
    ],
    discrepancyAmount: subDiffAr + subDiffAp,
    probableCause:
      subDiffAr >= 1 || subDiffAp >= 1
        ? 'ثبت آرتیکل روی معین ۱۰۴۰۱ یا ۳۰۱۰۱ بدون انتخاب کد تفصیلی شخص.'
        : undefined,
    suggestedFix:
      subDiffAr >= 1 || subDiffAp >= 1
        ? 'سندهای فاقد تفصیلی را اصلاح کرده و طرف‌حساب مربوطه را تخصیص دهید.'
        : undefined,
    targetModule: 'parties',
  });

  // 8. Cash & Bank negative balance check
  const negativeCashRows = trialBalance
    .filter((r) => r.accountCode.startsWith('101') || r.accountCode.startsWith('102'))
    .filter((r) => r.balanceCredit > 0);
  const negativeCash = negativeCashRows.map(
    (r) => `${r.accountCode} — ${r.accountTitle} (مانده بستانکار / منفی: ${r.balanceCredit.toLocaleString('en-US')} ریال)`
  );
  checks.push({
    id: 'cash-negative',
    title: 'کنترل منفی نشدن موجودی صندوق و حساب‌های بانکی',
    category: 'خزانه‌داری',
    status: negativeCash.length === 0 ? 'pass' : 'error',
    severity: negativeCash.length === 0 ? 'info' : 'critical',
    summary:
      negativeCash.length === 0
        ? 'تمامی حساب‌های صندوق و بانک دارای مانده بدهکار (مثبت) معتبر هستند.'
        : `${negativeCash.length} حساب نقدی/بانکی دارای مانده بستانکار (منفی) است!`,
    details: negativeCash,
    discrepancyAmount: negativeCashRows.reduce((s, r) => s + r.balanceCredit, 0),
    probableCause:
      negativeCash.length > 0 ? 'ثبت پرداخت پیش از ثبت دریافت یا اشتباه در انتخاب حساب بانکی.' : undefined,
    suggestedFix:
      negativeCash.length > 0
        ? 'گردش حساب صندوق/بانک مربوطه را در گزارش دفتر معین بررسی و سند مغایر را اصلاح کنید.'
        : undefined,
    targetModule: 'treasury',
  });

  // 9. Cheques Subledger vs Treasury GL (10301, 10302, 30201)
  const gl10301Row = trialBalance.find((r) => r.accountCode === '10301');
  const gl10302Row = trialBalance.find((r) => r.accountCode === '10302');
  const gl30201Row = trialBalance.find((r) => r.accountCode === '30201');
  const glChequesReceivableBox = gl10301Row ? gl10301Row.balanceDebit - gl10301Row.balanceCredit : 0;
  const glChequesReceivableBank = gl10302Row ? gl10302Row.balanceDebit - gl10302Row.balanceCredit : 0;
  const glChequesPayable = gl30201Row ? gl30201Row.balanceCredit - gl30201Row.balanceDebit : 0;

  const subChequesReceivableBox = cheques
    .filter((c) => c.direction === 'receivable' && c.status === 'in_box')
    .reduce((s, c) => s + (Number(c.amount) || 0), 0);
  const subChequesReceivableBank = cheques
    .filter((c) => c.direction === 'receivable' && c.status === 'deposited')
    .reduce((s, c) => s + (Number(c.amount) || 0), 0);
  const subChequesPayable = cheques
    .filter((c) => c.direction === 'payable' && c.status === 'in_box')
    .reduce((s, c) => s + (Number(c.amount) || 0), 0);

  const chqDiffBox = Math.abs(glChequesReceivableBox - subChequesReceivableBox);
  const chqDiffBank = Math.abs(glChequesReceivableBank - subChequesReceivableBank);
  const chqDiffPay = Math.abs(glChequesPayable - subChequesPayable);
  const chqTotalDiff = chqDiffBox + chqDiffBank + chqDiffPay;
  const chqDetails: string[] = [];
  if (chqDiffBox >= 1) {
    chqDetails.push(
      `چک‌های دریافتنی نزد صندوق (۱۰۳۰۱): دفتر ${glChequesReceivableBox.toLocaleString('en-US')} / لیست چک‌ها ${subChequesReceivableBox.toLocaleString('en-US')}`
    );
  }
  if (chqDiffBank >= 1) {
    chqDetails.push(
      `چک‌های در جریان وصول (۱۰۳۰۲): دفتر ${glChequesReceivableBank.toLocaleString('en-US')} / لیست چک‌ها ${subChequesReceivableBank.toLocaleString('en-US')}`
    );
  }
  if (chqDiffPay >= 1) {
    chqDetails.push(
      `اسناد پرداختنی جاری (۳۰۲۰۱): دفتر ${glChequesPayable.toLocaleString('en-US')} / لیست چک‌ها ${subChequesPayable.toLocaleString('en-US')}`
    );
  }
  checks.push({
    id: 'cheques-gl-reconcile',
    title: 'تطبیق دفتر چک‌های صیادی با معین‌های خزانه‌داری (۱۰۳۰۱ / ۱۰۳۰۲ / ۳۰۲۰۱)',
    category: 'خزانه‌داری',
    status: chqTotalDiff < 1 ? 'pass' : 'warning',
    severity: chqTotalDiff < 1 ? 'info' : 'warning',
    summary:
      chqTotalDiff < 1
        ? 'مانده کل چک‌های دریافتنی نزد صندوق، در جریان وصول و چک‌های پرداختنی دقیقاً با دفاتر کل منطبق است.'
        : `اختلاف ${chqTotalDiff.toLocaleString('en-US')} ریال بین لیست چک‌های صیادی و مانده معین‌های خزانه‌داری وجود دارد.`,
    details: chqDetails,
    discrepancyAmount: chqTotalDiff,
    probableCause:
      chqTotalDiff >= 1
        ? 'ثبت دستی سند روی حساب چک بدون ثبت رکورد در ماژول خزانه‌داری یا تغییر وضعیت چک بدون سند متناظر.'
        : undefined,
    suggestedFix:
      chqTotalDiff >= 1
        ? 'لیست چک‌های فعال را با گردش معین‌های ۱۰۳۰۱، ۱۰۳۰۲ و ۳۰۲۰۱ مطابقت دهید.'
        : undefined,
    targetModule: 'treasury',
  });

  // 10. Inventory stock & reorder audit
  const negStock = products.filter((p) => p.stock < 0).map((p) => `${p.sku} — ${p.name} (${p.stock})`);
  const lowStock = products
    .filter((p) => p.stock >= 0 && p.stock <= p.reorderPoint)
    .map((p) => `${p.sku} — ${p.name} (موجودی: ${p.stock} / نقطه سفارش: ${p.reorderPoint})`);
  checks.push({
    id: 'inventory-audit',
    title: 'کنترل موجودی منفی انبار و نقطه سفارش کالاها',
    category: 'انبارداری',
    status: negStock.length > 0 ? 'error' : lowStock.length > 0 ? 'warning' : 'pass',
    severity: negStock.length > 0 ? 'critical' : lowStock.length > 0 ? 'warning' : 'info',
    summary:
      negStock.length > 0
        ? `${negStock.length} کالا دارای موجودی منفی است.`
        : lowStock.length > 0
          ? `موجودی منفی وجود ندارد؛ ${lowStock.length} کالا در نقطه سفارش است.`
          : 'موجودی تمامی کالاها مثبت و بالاتر از نقطه سفارش است.',
    details: [...negStock, ...lowStock],
    probableCause:
      negStock.length > 0 ? 'خروج کالا بدون ثبت فاکتور خرید قبلی یا مغایرت انبارگردانی.' : undefined,
    suggestedFix:
      negStock.length > 0 ? 'فاکتور خرید معوق یا سند تعدیل انبارگردانی را ثبت کنید.' : undefined,
    targetModule: 'inventory',
  });

  // 11. Inventory Subledger (Kardex / exact inventoryValueIrr) vs General Ledger 10501
  const glInvRow = trialBalance.find((r) => r.accountCode === '10501');
  let glInventoryBig = 0n;
  let subInventoryBig = 0n;
  let inventoryAmountsValid = true;
  try {
    glInventoryBig =
      BigInt(assertStrictIntegerIrr(glInvRow?.balanceDebit ?? 0, 'بدهکار حساب کنترل موجودی', false)) -
      BigInt(assertStrictIntegerIrr(glInvRow?.balanceCredit ?? 0, 'بستانکار حساب کنترل موجودی', false));
    for (const product of products) {
      const inventoryValue = product.inventoryValueIrr ?? mulQtyByIrr(product.stock, product.buyPrice);
      subInventoryBig += BigInt(assertStrictIntegerIrr(inventoryValue, 'ارزش موجودی کالا ' + product.id, false));
    }
  } catch {
    inventoryAmountsValid = false;
  }
  const absoluteInventoryDiff = glInventoryBig >= subInventoryBig
    ? glInventoryBig - subInventoryBig
    : subInventoryBig - glInventoryBig;
  const invDiff = absoluteInventoryDiff > BigInt(Number.MAX_SAFE_INTEGER)
    ? Number.MAX_SAFE_INTEGER
    : Number(absoluteInventoryDiff);
  const invMatched = inventoryAmountsValid && absoluteInventoryDiff === 0n;
  const subInventoryDisplay = subInventoryBig > BigInt(Number.MAX_SAFE_INTEGER)
    ? Number.MAX_SAFE_INTEGER
    : Number(subInventoryBig);
  const glInventoryDisplay = glInventoryBig > BigInt(Number.MAX_SAFE_INTEGER)
    ? Number.MAX_SAFE_INTEGER
    : glInventoryBig < BigInt(Number.MIN_SAFE_INTEGER)
      ? Number.MIN_SAFE_INTEGER
      : Number(glInventoryBig);
  const glInventory = glInventoryDisplay;
  const subInventory = subInventoryDisplay;
  checks.push({
    id: 'inventory-gl-reconcile',
    title: 'تطبیق ارزش ریالی انبار (کاردکس/لایه‌های بهای تمام‌شده) با معین ۱۰۵۰۱',
    category: 'حسابرسی انبار و بهای تمام‌شده',
    status: invMatched ? 'pass' : 'error',
    severity: invMatched ? 'info' : 'critical',
    summary: invMatched
      ? 'ارزش ریالی موجودی انبار به ریال دقیق با مانده حساب معین ۱۰۵۰۱ منطبق است.'
      : inventoryAmountsValid
        ? `اختلاف ${invDiff.toLocaleString('en-US')} ریال بین موجودی ریالی انبار و مانده دفتر ۱۰۵۰۱ شناسایی شد.`
        : 'حداقل یک مبلغ موجودی غیرصحیح، منفی یا خارج از محدوده امن است.',
    details: invMatched
      ? []
      : [
          `مانده معین ۱۰۵۰۱ در دفاتر: ${glInventoryDisplay.toLocaleString('en-US')} ریال`,
          `ارزش کل موجودی کالاها (کاردکس): ${subInventoryDisplay.toLocaleString('en-US')} ریال`,
        ],
    discrepancyAmount: invDiff,
    probableCause: !invMatched
      ? 'ثبت سند دستی روی حساب ۱۰۵۰۱ بدون حرکت انبار یا تغییر دستی موجودی/قیمت خرید کالا.'
      : undefined,
    suggestedFix: !invMatched
      ? 'گردش حساب ۱۰۵۰۱ را با کاردکس کالاها مقایسه و در صورت لزوم سند تعدیل بهای تمام‌شده ثبت کنید؛ مبالغ غیرصحیح را با گردکردن پنهان نکنید.'
      : undefined,
    targetModule: 'inventory',
  });

  // 12. COGS Reconciliation (sealed invoice cost snapshots vs GL 70101)
  const glCogsRow = trialBalance.find((r) => r.accountCode === '70101');
  let glCogsBig = 0n;
  let invoiceCogsBig = 0n;
  let cogsAmountsValid = true;
  const missingCogsSnapshots: string[] = [];
  try {
    glCogsBig =
      BigInt(assertStrictIntegerIrr(glCogsRow?.balanceDebit ?? 0, 'بدهکار بهای تمام‌شده دفتر کل', false)) -
      BigInt(assertStrictIntegerIrr(glCogsRow?.balanceCredit ?? 0, 'بستانکار بهای تمام‌شده دفتر کل', false));
    for (const invoice of scopedInvoices) {
      if (invoice.invoiceType !== 'sale' && invoice.invoiceType !== 'sale_return') continue;
      for (const item of invoice.items) {
        if (item.totalCostIrr === undefined) {
          missingCogsSnapshots.push(`فاکتور ${invoice.invoiceNumber} — ${item.productName}`);
          continue;
        }
        const cost = BigInt(assertStrictIntegerIrr(item.totalCostIrr, 'بهای تمام‌شده ردیف فاکتور', false));
        invoiceCogsBig += invoice.invoiceType === 'sale' ? cost : -cost;
      }
    }
  } catch {
    cogsAmountsValid = false;
  }
  const cogsDiffBig = glCogsBig >= invoiceCogsBig
    ? glCogsBig - invoiceCogsBig
    : invoiceCogsBig - glCogsBig;
  const cogsDiff = cogsDiffBig > BigInt(Number.MAX_SAFE_INTEGER)
    ? Number.MAX_SAFE_INTEGER
    : Number(cogsDiffBig);
  const safeSignedCogs = (value: bigint) => value > BigInt(Number.MAX_SAFE_INTEGER)
    ? Number.MAX_SAFE_INTEGER
    : value < BigInt(Number.MIN_SAFE_INTEGER)
      ? Number.MIN_SAFE_INTEGER
      : Number(value);
  const glCogs = safeSignedCogs(glCogsBig);
  const invCogs = safeSignedCogs(invoiceCogsBig);
  const cogsMatched = cogsAmountsValid && missingCogsSnapshots.length === 0 && cogsDiffBig === 0n;
  const cogsHasIncomplete = missingCogsSnapshots.length > 0;
  checks.push({
    id: 'cogs-gl-reconcile',
    title: 'تطبیق بهای تمام‌شده فاکتورهای فروش با حساب ۷۰۱۰۱',
    category: 'حسابرسی انبار و بهای تمام‌شده',
    status: cogsMatched ? 'pass' : cogsHasIncomplete && cogsDiffBig === 0n ? 'warning' : 'error',
    severity: cogsMatched ? 'info' : cogsHasIncomplete && cogsDiffBig === 0n ? 'warning' : 'critical',
    summary: cogsMatched
      ? 'جمع بهای تمام‌شده قطعی فاکتورهای فروش و برگشت فروش با مانده حساب ۷۰۱۰۱ دقیقاً برابر است.'
      : !cogsAmountsValid
        ? 'مبالغ بهای تمام‌شده یا مانده دفتر کل خارج از محدوده عدد صحیح امن است.'
        : cogsHasIncomplete && cogsDiffBig === 0n
          ? `${missingCogsSnapshots.length} ردیف فاقد snapshot بهای تمام‌شده است؛ تطبیق کامل ممکن نیست.`
          : `اختلاف ${cogsDiff.toLocaleString('en-US')} ریال بین snapshot بهای تمام‌شده فاکتورها و مانده حساب ۷۰۱۰۱ وجود دارد.`,
    details: [
      ...missingCogsSnapshots.slice(0, 12),
      ...(cogsDiffBig > 0n ? [
        `بهای تمام‌شده فاکتورها: ${invoiceCogsBig.toString()} ریال`,
        `مانده حساب ۷۰۱۰۱: ${glCogsBig.toString()} ریال`,
      ] : []),
    ],
    discrepancyAmount: cogsDiff,
    probableCause: !cogsMatched
      ? 'حذف snapshot بهای تمام‌شده از فاکتور، تغییر مستقیم کاردکس یا ثبت دستی روی حساب ۷۰۱۰۱.'
      : undefined,
    suggestedFix: !cogsMatched
      ? 'snapshot لایه‌های FIFO/میانگین هر فاکتور را با گردش انبار و آرتیکل‌های ۷۰۱۰۱ تطبیق دهید؛ آستانه تلورانس مالی اعمال نکنید.'
      : undefined,
    targetModule: 'inventory',
  });

  // 13. VAT Reconciliation (Invoices vs GL 30301 & 30302)
  const glSalesVatRow = trialBalance.find((r) => r.accountCode === '30301');
  const glPurchaseVatRow = trialBalance.find((r) => r.accountCode === '30302');
  const glSalesVat = glSalesVatRow ? glSalesVatRow.balanceCredit - glSalesVatRow.balanceDebit : 0;
  const glPurchaseVat = glPurchaseVatRow ? glPurchaseVatRow.balanceDebit - glPurchaseVatRow.balanceCredit : 0;

  const activeInvoices = scopedInvoices.filter(
    (i) => i.status !== 'cancelled' && i.invoiceType !== 'proforma'
  );
  const invSalesVat =
    activeInvoices.filter((i) => i.invoiceType === 'sale').reduce((s, i) => s + i.vatAmount, 0) -
    activeInvoices.filter((i) => i.invoiceType === 'sale_return').reduce((s, i) => s + i.vatAmount, 0);
  const invPurchaseVat =
    activeInvoices.filter((i) => i.invoiceType === 'purchase').reduce((s, i) => s + i.vatAmount, 0) -
    activeInvoices.filter((i) => i.invoiceType === 'purchase_return').reduce((s, i) => s + i.vatAmount, 0);

  const vatDiff = Math.abs(glSalesVat - invSalesVat) + Math.abs(glPurchaseVat - invPurchaseVat);
  const vatMatch = Math.abs(glSalesVat - invSalesVat) < 10 && Math.abs(glPurchaseVat - invPurchaseVat) < 10;
  checks.push({
    id: 'vat-reconcile',
    title: 'تطبیق مالیات ارزش افزوده فاکتورهای مودیان با دفاتر معین (۳۰۳۰۱ / ۳۰۳۰۲)',
    category: 'مالیاتی و مودیان',
    status: vatMatch ? 'pass' : 'warning',
    severity: vatMatch ? 'info' : 'warning',
    summary: vatMatch
      ? 'مالیات ارزش افزوده خرید و فروش در فاکتورها دقیقاً با مانده دفاتر ۳۰۳۰۱ و ۳۰۳۰۲ برابر است.'
      : 'اختلاف بین مالیات فاکتورها و مانده حساب‌های ارزش افزوده (ممکن است بابت سند تسویه اظهارنامه باشد).',
    details: vatMatch
      ? []
      : [
          `مالیات فروش فاکتورها: ${invSalesVat.toLocaleString('en-US')} / دفتر ۳۰۳۰۱: ${glSalesVat.toLocaleString('en-US')}`,
          `مالیات خرید فاکتورها: ${invPurchaseVat.toLocaleString('en-US')} / دفتر ۳۰۳۰۲: ${glPurchaseVat.toLocaleString('en-US')}`,
        ],
    discrepancyAmount: vatDiff,
    probableCause: !vatMatch
      ? 'صدور سند دستی تهاتر/پرداخت مالیات فصلی یا خطای نرخ مالیات در فاکتور.'
      : undefined,
    suggestedFix: !vatMatch
      ? 'اسناد حساب‌های ۳۰۳۰۱ و ۳۰۳۰۲ را با گزارش فصلی ۱۶۹ مطابقت دهید.'
      : undefined,
    targetModule: 'invoices',
  });

  // 14. Date Validity & Fiscal Period Boundary Check
  const invalidDateIssues: string[] = [];
  const invalidDateRefs: string[] = [];
  for (const v of vouchers) {
    if (!isValidShamsiDate(v.date)) {
      invalidDateIssues.push(`سند #${v.voucherNumber} دارای تاریخ شمسی نامعتبر است: «${v.date}»`);
      invalidDateRefs.push(v.id);
    } else if (fiscalYear && v.fiscalYear && v.fiscalYear !== extractFiscalYearFromDate(v.date)) {
      invalidDateIssues.push(
        `سند #${v.voucherNumber} دارای سال مالی ${v.fiscalYear} اما تاریخ ${v.date} است.`
      );
      invalidDateRefs.push(v.id);
    }
  }
  checks.push({
    id: 'date-fiscal-period',
    title: 'کنترل صحت تاریخ شمسی و انطباق اسناد با دوره مالی',
    category: 'دفاتر قانونی',
    status: invalidDateIssues.length === 0 ? 'pass' : 'warning',
    severity: invalidDateIssues.length === 0 ? 'info' : 'warning',
    summary:
      invalidDateIssues.length === 0
        ? 'تاریخ تمامی اسناد معتبر و منطبق با دوره مالی مربوطه است.'
        : `${invalidDateIssues.length} سند با تاریخ نامعتبر یا ناهماهنگ با دوره مالی یافت شد.`,
    details: invalidDateIssues,
    relatedRefs: invalidDateRefs,
    probableCause: invalidDateIssues.length > 0 ? 'ورود تاریخ خارج از فرمت YYYY/MM/DD یا ثبت در سال مالی اشتباه.' : undefined,
    suggestedFix: invalidDateIssues.length > 0 ? 'تاریخ اسناد مشخص‌شده را بررسی و اصلاح کنید.' : undefined,
    targetModule: 'vouchers',
  });

  // 14a. Invoice receivable/payable and settlement-voucher reconciliation.
  const settlementReconciliationIssues: string[] = [];
  const settlementReconciliationRefs: string[] = [];
  for (const invoice of scopedInvoices) {
    if (invoice.invoiceType === 'proforma') continue;
    try {
      const originalVoucher = vouchers.find(
        (voucher) =>
          voucher.id === invoice.voucherId ||
          (voucher.referenceId === invoice.id && !voucher.reversalOfVoucherId)
      );
      if (!originalVoucher || originalVoucher.status !== 'permanent') {
        settlementReconciliationIssues.push('فاکتور ' + invoice.invoiceNumber + ' فاقد سند قطعی مرجع است.');
        settlementReconciliationRefs.push(invoice.id);
        continue;
      }
      const prefix = 'settle_' + invoice.id + '_';
      const settlements = vouchers.filter((voucher) => Boolean(voucher.referenceId?.startsWith(prefix)));
      if (settlements.some((voucher) =>
        voucher.status !== 'permanent' || !voucher.integrityHash || !verifyVoucherIntegrityHash(voucher) ||
        voucher.totalDebit !== voucher.totalCredit
      )) {
        settlementReconciliationIssues.push('فاکتور ' + invoice.invoiceNumber + ' دارای سند تسویه غیرقطعی، نامتوازن یا فاقد مُهر معتبر است.');
        settlementReconciliationRefs.push(invoice.id);
        continue;
      }
      const isReceipt = invoice.invoiceType === 'sale' || invoice.invoiceType === 'purchase_return';
      const initialPaidBig = originalVoucher.lines.reduce((sum, line) => {
        const code = String(line.accountCode || '');
        const paymentAccount = isReceipt
          ? code.startsWith('101') || code.startsWith('102') || code.startsWith('103')
          : code.startsWith('101') || code.startsWith('102') || code.startsWith('302');
        if (!paymentAccount) return sum;
        const amount = isReceipt ? line.debit : line.credit;
        return sum + BigInt(assertStrictIntegerIrr(amount, 'تسویه اولیه در گزارش حسابرسی', false));
      }, 0n);
      const settlementTotalBig = settlements.reduce(
        (sum, voucher) => sum + BigInt(assertStrictIntegerIrr(voucher.totalDebit, 'جمع تسویه در گزارش حسابرسی', false)),
        0n
      );
      const invoicePaidBig =
        BigInt(assertStrictIntegerIrr(invoice.paidCash, 'نقد فاکتور در گزارش حسابرسی', false)) +
        BigInt(assertStrictIntegerIrr(invoice.paidBank, 'بانک فاکتور در گزارش حسابرسی', false)) +
        BigInt(assertStrictIntegerIrr(invoice.paidCheque, 'چک فاکتور در گزارش حسابرسی', false));
      const expectedSettlementBig =
        BigInt(assertStrictIntegerIrr(invoice.grandTotal, 'جمع کل فاکتور در گزارش حسابرسی', false)) -
        initialPaidBig -
        BigInt(assertStrictIntegerIrr(invoice.creditAmount, 'مانده فاکتور در گزارش حسابرسی', false));
      const statusMismatch =
        (invoice.status === 'settled' && invoice.creditAmount !== 0) ||
        (invoice.status === 'issued' && invoice.creditAmount <= 0);
      if (
        expectedSettlementBig < 0n ||
        expectedSettlementBig !== settlementTotalBig ||
        invoicePaidBig !== initialPaidBig + settlementTotalBig ||
        statusMismatch
      ) {
        settlementReconciliationIssues.push('فاکتور ' + invoice.invoiceNumber + ' با مبالغ تسویه خزانه و مانده حساب دریافتنی/پرداختنی تطابق ندارد.');
        settlementReconciliationRefs.push(invoice.id);
        continue;
      }
      if (invoice.status === 'cancelled') {
        const reversal = vouchers.find(
          (voucher) =>
            voucher.status === 'permanent' &&
            voucher.referenceId === invoice.id &&
            voucher.reversalOfVoucherId === originalVoucher.id
        );
        if (
          !reversal ||
          !reversal.reversesVoucherIds?.includes(originalVoucher.id) ||
          settlements.some((settlement) => !reversal.reversesVoucherIds?.includes(settlement.id))
        ) {
          settlementReconciliationIssues.push('ابطال فاکتور ' + invoice.invoiceNumber + ' همه اسناد تسویه مرتبط را معکوس نکرده است.');
          settlementReconciliationRefs.push(invoice.id);
        }
      }
    } catch (error) {
      settlementReconciliationIssues.push(
        'فاکتور ' + invoice.invoiceNumber + ' دارای مبلغ یا ساختار تسویه نامعتبر است: ' +
        (error instanceof Error ? error.message : String(error))
      );
      settlementReconciliationRefs.push(invoice.id);
    }
  }
  checks.push({
    id: 'invoice-settlement-reconciliation',
    title: 'تطبیق فاکتور با اسناد دریافت/پرداخت و تسویه‌های خزانه',
    category: 'حساب‌های دریافتنی و پرداختنی',
    status: settlementReconciliationIssues.length === 0 ? 'pass' : 'error',
    severity: settlementReconciliationIssues.length === 0 ? 'info' : 'critical',
    summary: settlementReconciliationIssues.length === 0
      ? 'مانده و تسویه تمام فاکتورهای ثبت‌شده با اسناد خزانه تطبیق دارد.'
      : settlementReconciliationIssues.length + ' فاکتور دارای مغایرت در سند مرجع، تسویه یا سند برگشت است.',
    details: settlementReconciliationIssues,
    relatedRefs: settlementReconciliationRefs,
    probableCause: settlementReconciliationIssues.length > 0
      ? 'تغییر مانده فاکتور بدون سند خزانه، حذف/عدم ثبت سند تسویه یا ابطال ناقص زنجیره پرداخت.'
      : undefined,
    suggestedFix: settlementReconciliationIssues.length > 0
      ? 'فاکتور، سند مرجع، اسناد تسویه و سند برگشت را با هم تطبیق دهید؛ مانده را مستقیم ویرایش نکنید.'
      : undefined,
    targetModule: 'invoices',
  });

  // 14b. Historical VAT calculation and exemption audit.
  const invoiceVatIssues: string[] = [];
  const invoiceVatRefs: string[] = [];
  const auditProductsById = new Map(products.map((product) => [product.id, product]));
  for (const invoice of scopedInvoices) {
    if (invoice.invoiceType === 'proforma' || invoice.invoiceType === 'waste') continue;
    try {
      if (
        typeof invoice.vatRateApplied !== 'number' ||
        !Number.isFinite(invoice.vatRateApplied) ||
        invoice.vatRateApplied < 0 ||
        invoice.vatRateApplied > 1 ||
        typeof invoice.vatApplied !== 'boolean'
      ) {
        invoiceVatIssues.push('فاکتور ' + invoice.invoiceNumber + ' فاقد نرخ/وضعیت مالیات معتبر و ثبت‌شده است.');
        invoiceVatRefs.push(invoice.id);
        continue;
      }
      const isFxInvoice = String(invoice.currencyCode || 'IRR').trim().toUpperCase() !== 'IRR';
      if (isFxInvoice && (
        !Number.isFinite(invoice.exchangeRate) ||
        (invoice.exchangeRate ?? 0) <= 0 ||
        !Number.isInteger(invoice.fxDecimalsApplied) ||
        (invoice.fxDecimalsApplied ?? -1) < 0 ||
        (invoice.fxDecimalsApplied ?? 7) > 6
      )) {
        invoiceVatIssues.push('فاکتور ارزی ' + invoice.invoiceNumber + ' فاقد نرخ تبدیل یا دقت اعشاری معتبر برای محاسبه مالیات است.');
        invoiceVatRefs.push(invoice.id);
        continue;
      }
      let lineVatTotal = 0;
      for (const item of invoice.items) {
        const product = auditProductsById.get(item.productId);
        const exempt = item.vatExemptSnapshot ?? product?.vatExempt ?? false;
        if (!invoice.vatApplied && !exempt) {
          throw new Error('مالیات برای کالای غیرمعاف غیرفعال شده است.');
        }
        let expectedVat = 0;
        if (invoice.vatApplied && !exempt) {
          if (isFxInvoice) {
            if (item.foreignUnitPrice === undefined) {
              throw new Error('فی ارزی ردیف ثبت نشده است.');
            }
            const decimals = invoice.fxDecimalsApplied as number;
            const foreignGross = mulQtyByCurrency(item.quantity, item.foreignUnitPrice, decimals);
            const foreignNet = subCurrency(foreignGross, item.foreignDiscount || 0, decimals);
            const foreignVat = mulQtyByCurrency(foreignNet, invoice.vatRateApplied, decimals);
            if (roundCurrency(item.foreignVatAmount || 0, decimals) !== foreignVat) {
              throw new Error('مالیات ارزی ردیف با نرخ ذخیره‌شده تطابق ندارد.');
            }
            expectedVat = convertForeignToIrr(foreignVat, invoice.exchangeRate as number);
          } else {
            const gross = mulQtyByIrr(item.quantity, item.unitPrice);
            const net = subIrr(gross, item.discount);
            expectedVat = percentOfIrr(net, invoice.vatRateApplied, true);
          }
        }
        if (item.vatAmount !== expectedVat) {
          throw new Error('مالیات ریالی ردیف با نرخ ذخیره‌شده تطابق ندارد.');
        }
        lineVatTotal = addIrr(lineVatTotal, expectedVat);
      }
      if (lineVatTotal !== invoice.vatAmount) {
        throw new Error('جمع مالیات ردیف‌ها با مالیات سربرگ فاکتور برابر نیست.');
      }
    } catch (error) {
      invoiceVatIssues.push(
        'فاکتور ' + invoice.invoiceNumber + ': ' +
        (error instanceof Error ? error.message : String(error))
      );
      invoiceVatRefs.push(invoice.id);
    }
  }
  checks.push({
    id: 'invoice-vat-calculation',
    title: 'کنترل نرخ قانونی مالیات و معافیت اقلام فاکتور',
    category: 'مالیات و ارزش افزوده',
    status: invoiceVatIssues.length === 0 ? 'pass' : 'error',
    severity: invoiceVatIssues.length === 0 ? 'info' : 'critical',
    summary: invoiceVatIssues.length === 0
      ? 'نرخ و معافیت مالیات تمام فاکتورهای ثبت‌شده با محاسبات ردیفی تطبیق دارد.'
      : invoiceVatIssues.length + ' فاکتور دارای نرخ/معافیت نامعتبر یا مغایرت محاسبه مالیات است.',
    details: invoiceVatIssues,
    relatedRefs: invoiceVatRefs,
    probableCause: invoiceVatIssues.length > 0
      ? 'استفاده از نرخ نادرست سال مالی، غیرفعال‌کردن مالیات برای کالای مشمول یا تغییر داده مالیاتی ردیف.'
      : undefined,
    suggestedFix: invoiceVatIssues.length > 0
      ? 'نرخ قانونی سال مالی و وضعیت معافیت هر کالا را با مستندات مالیاتی تطبیق دهید؛ مالیات را مستقیم در سربرگ اصلاح نکنید.'
      : undefined,
    targetModule: 'invoices',
  });

  // 14b. Posted invoice commercial/tax content seal.
  const unsealedInvoices = scopedInvoices.filter(
    (invoice) => invoice.invoiceType !== 'proforma' && !verifyInvoiceIntegrityHash(invoice)
  );
  checks.push({
    id: 'invoice-integrity-seal',
    title: 'کنترل مُهر اصالت محتوای تجاری و مالی فاکتورها',
    category: 'فاکتور و مالیات',
    status: unsealedInvoices.length === 0 ? 'pass' : 'error',
    severity: unsealedInvoices.length === 0 ? 'info' : 'critical',
    summary: unsealedInvoices.length === 0
      ? 'تمامی فاکتورهای قطعی دارای مُهر اصالت معتبر هستند.'
      : unsealedInvoices.length + ' فاکتور قطعی فاقد مُهر اصالت یا دارای محتوای دستکاری‌شده است.',
    details: unsealedInvoices.map((invoice) =>
      'فاکتور ' + invoice.invoiceNumber + ' (' + invoice.id + ') فاقد مُهر معتبر محتوای تجاری/مالی است.'
    ),
    relatedRefs: unsealedInvoices.map((invoice) => invoice.id),
    probableCause: unsealedInvoices.length > 0
      ? 'فاکتور قدیمی قبل از فعال‌شدن مُهر اصالت ایجاد شده یا داده‌های اقلام، مالیات، نرخ ارز یا مرجع سند تغییر کرده است.'
      : undefined,
    suggestedFix: unsealedInvoices.length > 0
      ? 'فاکتور را با نسخه پشتیبان و سند حسابداری مرتبط تطبیق دهید؛ برای داده قدیمی بدون مُهر، پس از تأیید حسابرس عملیات reseal کنترل‌شده انجام شود.'
      : undefined,
    targetModule: 'invoices',
  });

  // 15. Permanent Voucher Tamper-Seal Integrity Check
  const tamperedIssues: string[] = [];
  const tamperedRefs: string[] = [];
  for (const v of scopedVouchers) {
    if (v.status !== 'permanent') continue;
    if (!v.integrityHash) {
      tamperedIssues.push(`سند دائم #${v.voucherNumber} (${v.date}) فاقد مُهر اصالت است.`);
      tamperedRefs.push(v.id);
      continue;
    }
    if (!verifyVoucherIntegrityHash(v) || !v.integrityHash.startsWith('vseal3_')) {
      tamperedIssues.push(`سند قطعی #${v.voucherNumber} (${v.date}) فاقد مُهر اصالت نسل سوم معتبر است یا تمامیت محتوای آن تأیید نمی‌شود.`);
      tamperedRefs.push(v.id);
    }
  }
  checks.push({
    id: 'permanent-voucher-seal',
    title: 'کنترل مُهر اصالت و عدم دستکاری اسناد دائم (Audit Seal)',
    category: 'امنیت و کنترل داخلی',
    status: tamperedIssues.length === 0 ? 'pass' : 'error',
    severity: tamperedIssues.length === 0 ? 'info' : 'critical',
    summary:
      tamperedIssues.length === 0
        ? 'تمامی اسناد دائم دارای مُهر اصالت معتبر و بدون مغایرت هستند.'
        : `${tamperedIssues.length} سند دائم فاقد مُهر اصالت یا دارای مغایرت مُهر شناسایی شد!`,
    details: tamperedIssues,
    relatedRefs: tamperedRefs,
    probableCause:
      tamperedIssues.length > 0
        ? 'تغییر مستقیم رکورد سند دائم در پایگاه‌داده یا فایل پشتیبان بدون استفاده از سند اصلاحی.'
        : undefined,
    suggestedFix:
      tamperedIssues.length > 0
        ? 'تاریخچه رویدادها (Audit Log) و آخرین بکاپ امن را بررسی و از صحت سند اطمینان حاصل کنید.'
        : undefined,
    targetModule: 'vouchers',
  });

  // 16. Draft vouchers, bounced cheques & credit limit breaches
  const draftVouchers = scopedVouchers.filter((v) => v.status === 'draft');
  const bouncedCheques = cheques.filter((c) => c.status === 'bounced');
  const overLimitParties = parties.filter((p) => {
    const bal = partyBalances.get(p.id) ?? 0;
    return p.creditLimit > 0 && bal > p.creditLimit;
  });
  const opDetails: string[] = [
    ...draftVouchers.map((v) => `سند موقت #${v.voucherNumber} (${v.date}) هنوز دائم نشده است.`),
    ...bouncedCheques.map((c) => `چک برگشتی صیادی ${c.sayadiId} — ${c.partyName}`),
    ...overLimitParties.map((p) => `عبور طرف‌حساب «${p.name}» از سقف اعتبار مصوب.`),
  ];
  checks.push({
    id: 'operational-controls',
    title: 'کنترل اسناد موقت، چک‌های برگشتی و سقف اعتبار مشتریان',
    category: 'کنترل داخلی',
    status: opDetails.length === 0 ? 'pass' : 'warning',
    severity: opDetails.length === 0 ? 'info' : 'warning',
    summary:
      opDetails.length === 0
        ? 'تمامی اسناد دائم هستند، چک برگشتی وجود ندارد و سقف اعتبار مشتریان رعایت شده است.'
        : `${opDetails.length} مورد نیازمند پیگیری حسابدار یا مدیر مالی شناسایی شد.`,
    details: opDetails,
    probableCause:
      opDetails.length > 0
        ? 'اسناد در انتظار قطعی‌سازی، چک وصول‌نشده یا فروش نسیه بیش از حد اعتبار.'
        : undefined,
    suggestedFix:
      opDetails.length > 0
        ? 'اسناد موقت را قطعی کنید، وضعیت چک‌های برگشتی را پیگیری و وصول مطالبات مشتریان را انجام دهید.'
        : undefined,
    targetModule: draftVouchers.length > 0 ? 'vouchers' : bouncedCheques.length > 0 ? 'treasury' : 'parties',
  });

  // 17. Offline Sync Outbox Health (when provided)
  if (typeof pendingOutboxCount === 'number') {
    checks.push({
      id: 'sync-outbox-health',
      title: 'سلامت صف همگام‌سازی آفلاین-اول (Outbox Queue)',
      category: 'همگام‌سازی و زیرساخت',
      status: pendingOutboxCount === 0 ? 'pass' : 'warning',
      severity: pendingOutboxCount === 0 ? 'info' : 'warning',
      summary:
        pendingOutboxCount === 0
          ? 'تمامی عملیات محلی با موفقیت پردازش شده و صف همگام‌سازی پاک (۰) است.'
          : `${pendingOutboxCount} عملیات در صف انتظار همگام‌سازی با ابر قرار دارد.`,
      details:
        pendingOutboxCount === 0
          ? []
          : [`تعداد عملیات معوق در IndexedDB Outbox: ${pendingOutboxCount}`],
      probableCause: pendingOutboxCount > 0 ? 'کار در حالت آفلاین یا قطع موقت دسترسی ابری.' : undefined,
      suggestedFix:
        pendingOutboxCount > 0 ? 'پس از اتصال به اینترنت، دکمه همگام‌سازی را اجرا کنید.' : undefined,
      targetModule: 'vouchers',
    });
  }

  const passedCount = checks.filter((c) => c.status === 'pass').length;
  const warningCount = checks.filter((c) => c.status === 'warning').length;
  const errorCount = checks.filter((c) => c.status === 'error').length;
  const score = Math.round(((passedCount + warningCount * 0.5) / checks.length) * 100);

  return {
    score,
    passedCount,
    warningCount,
    errorCount,
    checks,
    reconciliation: {
      glReceivables,
      subReceivables,
      glPayables,
      subPayables,
      glSalesVat,
      invSalesVat,
      glPurchaseVat,
      invPurchaseVat,
      glInventory,
      subInventory,
      glChequesReceivableBox,
      subChequesReceivableBox,
      glChequesReceivableBank,
      subChequesReceivableBank,
      glChequesPayable,
      subChequesPayable,
      glCogs,
      invCogs,
    },
  };
}

export interface PayrollCalculation {
  employee: Employee;
  fiscalYear: string;
  statutoryParams: IranFiscalYearStatutoryParams;
  overtimePay: number;
  childAllowance: number;
  grossPay: number;
  insurableBase: number;
  employeeInsurance: number;
  employerInsurance: number;
  taxableIncome: number;
  incomeTax: number;
  netPay: number;
  totalEmployerCost: number;
}

export function calculateEmployeePayroll(
  emp: Employee,
  fiscalYear = '1405',
  customStatutoryByYear?: Record<string, IranFiscalYearStatutoryParams>
): PayrollCalculation {
  const statutoryParams = getStatutoryParamsForYear(fiscalYear, customStatutoryByYear);
  const hoursBase = Math.max(1, Math.round(statutoryParams.monthlyWorkingHoursBase || 220));
  const baseSalaryIrr = toExactIrr(emp.baseSalary ?? 0);
  const housingIrr = toExactIrr(emp.housingAllowance ?? 0);
  const foodIrr = toExactIrr(emp.foodAllowance ?? 0);
  const overtimeBaseIrr = mulQtyByIrr(
    (emp.overtimeHours || 0) * (statutoryParams.overtimeMultiplier || 1.4),
    baseSalaryIrr
  );
  const overtimePay = mulDivRoundIrr(overtimeBaseIrr, 1, hoursBase);
  const childAllowance = Math.max(
    0,
    mulQtyByIrr(Math.max(0, emp.childrenCount || 0), toExactIrr(statutoryParams.childAllowancePerChildIrr))
  );
  const grossPay = Math.max(
    0,
    addIrr(baseSalaryIrr, housingIrr, foodIrr, childAllowance, overtimePay)
  );
  const insurableBase = Math.min(grossPay, toExactIrr(statutoryParams.insurableWageCeilingIrr));
  const employeeInsurance = mulQtyByIrr(statutoryParams.employeeInsuranceRate, insurableBase);
  const employerInsurance = mulQtyByIrr(statutoryParams.employerInsuranceRate, insurableBase);

  // Per Iranian Direct Taxes Act (Art. 84 & 85 + annual Budget Law), compute progressive monthly tax
  // on taxable salary base (deducting employee SSO share 2/7 exemption convention or configurable base —
  // here deducting employee insurance share cleanly so total deductions never exceed grossPay).
  const taxableIncome = Math.max(0, subIrr(grossPay, employeeInsurance));
  const incomeTax = toExactIrr(
    calculateIranMonthlyPayrollTax(
      taxableIncome,
      statutoryParams.monthlyTaxExemptionIrr,
      statutoryParams.monthlyTaxBrackets
    )
  );

  const netPay = Math.max(0, subIrr(subIrr(grossPay, employeeInsurance), incomeTax));
  const totalEmployerCost = addIrr(grossPay, employerInsurance);

  return {
    employee: emp,
    fiscalYear: statutoryParams.fiscalYear,
    statutoryParams,
    overtimePay,
    childAllowance,
    grossPay,
    insurableBase,
    employeeInsurance,
    employerInsurance,
    taxableIncome,
    incomeTax,
    netPay,
    totalEmployerCost,
  };
}

export interface EidiAndSeveranceCalculation {
  fiscalYear: string;
  workedDaysInYear: number;
  daysInYear: number;
  /** Documented Labor Law baseline: 60 days base pay, capped only when statutoryCeilingIrr is confirmed by accountant */
  eidiGrossIrr: number;
  /** Severance (سنوات خدمت): 30 days of base salary prorated by workedDaysInYear / daysInYear */
  severanceIrr: number;
  statutoryCeilingApplied: boolean;
  requiresAccountantConfirmation: boolean;
  legalNote: string;
}

/**
 * Computes annual Eidi (عیدی و پاداش) and Severance (سنوات خدمت) per Iranian Labor Law.
 * Does NOT invent an unconfirmed statutory Eidi ceiling: callers may pass `confirmedStatutoryEidiCeilingIrr`
 * from the official annual Supreme Labor Council decree; otherwise the calculation flags `requiresAccountantConfirmation`.
 */
export function calculateEidiAndSeverance(params: {
  monthlyBaseSalaryIrr: number;
  workedDaysInYear: number;
  fiscalYear: string;
  confirmedStatutoryEidiCeilingIrr?: number;
}): EidiAndSeveranceCalculation {
  const monthlyBaseIrr = Math.max(0, toExactIrr(params.monthlyBaseSalaryIrr));
  const endDate = getFiscalYearEndShamsiDate(params.fiscalYear);
  const daysInYear = endDate.endsWith('/30') ? 366 : 365;
  const workedDays = Math.min(daysInYear, Math.max(0, Math.round(params.workedDaysInYear)));

  // 60 days = 2 × monthlyBaseIrr; 30 days = 1 × monthlyBaseIrr, prorated by workedDays / daysInYear
  const rawEidi = mulDivRoundIrr(monthlyBaseIrr, workedDays * 2, daysInYear);
  const hasConfirmedCeiling =
    typeof params.confirmedStatutoryEidiCeilingIrr === 'number' &&
    Number.isFinite(params.confirmedStatutoryEidiCeilingIrr) &&
    params.confirmedStatutoryEidiCeilingIrr > 0;
  const proratedCeiling = hasConfirmedCeiling
    ? mulDivRoundIrr(toExactIrr(params.confirmedStatutoryEidiCeilingIrr as number), workedDays, daysInYear)
    : rawEidi;
  const eidiGrossIrr = hasConfirmedCeiling ? Math.min(rawEidi, proratedCeiling) : rawEidi;
  const severanceIrr = mulDivRoundIrr(monthlyBaseIrr, workedDays, daysInYear);

  return {
    fiscalYear: params.fiscalYear,
    workedDaysInYear: workedDays,
    daysInYear,
    eidiGrossIrr,
    severanceIrr,
    statutoryCeilingApplied: hasConfirmedCeiling && rawEidi > proratedCeiling,
    requiresAccountantConfirmation: !hasConfirmedCeiling,
    legalNote: hasConfirmedCeiling
      ? 'محاسبه عیدی (۶۰ روز مزد با اعمال سقف رسمی تأییدشده) و سنوات (۳۰ روز مزد در سال) بر اساس قانون کار.'
      : 'محاسبه پایه عیدی (۶۰ روز) و سنوات (۳۰ روز) بدون سقف قانونی سالانه انجام شده است؛ پیش از پرداخت نهایی، سقف مصوب شورای عالی کار همان سال را تأیید و وارد کنید.',
  };
}

export function calculateMonthlyDepreciation(asset: FixedAsset): number {
  const depreciable = Math.max(0, subIrr(toExactIrr(asset.purchaseCost), toExactIrr(asset.salvageValue)));
  const remaining = Math.max(0, subIrr(depreciable, toExactIrr(asset.accumulatedDepreciation)));
  if (remaining <= 0) return 0;
  const totalMonths = Math.max(1, Math.round(asset.usefulLifeYears * 12));
  const monthly = mulDivRoundIrr(depreciable, 1, totalMonths);
  return Math.min(monthly, remaining);
}

/**
 * Generates a mathematically balanced double-entry VoucherLine[] for Sales, Purchase, Returns, or Waste Invoices.
 */
export function buildInvoiceVoucherLines(
  invoice: Omit<Invoice, 'id' | 'ownerId' | 'voucherId'>,
  cogsTotal: number,
  purchaseReturnVarianceIrr = 0
): VoucherLine[] {
  const lines: VoucherLine[] = [];

  if (invoice.invoiceType !== 'proforma' && invoice.invoiceType !== 'waste') {
    if (Number(invoice.vatAmount) > Number(invoice.grandTotal)) {
      throw new Error('مبلغ مالیات ارزش افزوده نمی‌تواند از جمع کل فاکتور بیشتر باشد.');
    }
  }

  if (invoice.invoiceType === 'sale') {
    if (invoice.paidCash > 0) {
      lines.push({
        accountCode: '10101',
        accountTitle: 'صندوق مرکزی شرکت',
        costCenterId: invoice.costCenterId,
        description: `دریافت نقدی بابت فاکتور فروش ${invoice.invoiceNumber}`,
        debit: invoice.paidCash,
        credit: 0,
      });
    }
    if (invoice.paidBank > 0) {
      lines.push({
        accountCode: '10201',
        accountTitle: 'بانک ملت — حساب جاری شرکتی',
        costCenterId: invoice.costCenterId,
        description: `واریز بانکی/کارتخوان فاکتور فروش ${invoice.invoiceNumber}`,
        debit: invoice.paidBank,
        credit: 0,
      });
    }
    if (invoice.paidCheque > 0) {
      lines.push({
        accountCode: '10301',
        accountTitle: 'اسناد دریافتنی نزد صندوق',
        partyId: invoice.partyId,
        partyName: invoice.partyName,
        description: `چک صیادی دریافتی فاکتور ${invoice.invoiceNumber}`,
        debit: invoice.paidCheque,
        credit: 0,
      });
    }
    if (invoice.creditAmount > 0) {
      lines.push({
        accountCode: '10401',
        accountTitle: 'بدهکاران تجاری و مشتریان',
        partyId: invoice.partyId,
        partyName: invoice.partyName,
        description: `مانده نسیه فاکتور فروش ${invoice.invoiceNumber}`,
        debit: invoice.creditAmount,
        credit: 0,
      });
    }

    const grandTotalIrr = assertStrictIntegerIrr(invoice.grandTotal, 'جمع کل فاکتور فروش', false);
    const vatAmountIrr = assertStrictIntegerIrr(invoice.vatAmount, 'مالیات ارزش افزوده فروش', false);
    const cogsIrr = assertStrictIntegerIrr(cogsTotal, 'بهای تمام‌شده کالای فروش‌رفته', false);
    const netRevenue = subIrr(grandTotalIrr, vatAmountIrr);
    if (netRevenue > 0) {
      lines.push({
        accountCode: '60101',
        accountTitle: 'فروش رسمی محصولات',
        costCenterId: invoice.costCenterId,
        description: `فروش کالا — فاکتور ${invoice.invoiceNumber}`,
        debit: 0,
        credit: netRevenue,
      });
    }
    if (vatAmountIrr > 0) {
      lines.push({
        accountCode: '30301',
        accountTitle: 'مالیات بر ارزش افزوده فروش (۱۰٪)',
        description: `مالیات ارزش افزوده فاکتور ${invoice.invoiceNumber}`,
        debit: 0,
        credit: vatAmountIrr,
      });
    }

    if (cogsIrr > 0) {
      lines.push({
        accountCode: '70101',
        accountTitle: 'بهای تمام‌شده کالای فروش‌رفته',
        costCenterId: invoice.costCenterId,
        description: `بهای تمام‌شده اقلام فاکتور ${invoice.invoiceNumber}`,
        debit: cogsIrr,
        credit: 0,
      });
      lines.push({
        accountCode: '10501',
        accountTitle: 'موجودی انبار مرکزی',
        description: `خروج کالا از ${invoice.warehouse}`,
        debit: 0,
        credit: cogsIrr,
      });
    }
  } else if (invoice.invoiceType === 'purchase') {
    const grandTotalIrr = assertStrictIntegerIrr(invoice.grandTotal, 'جمع کل فاکتور خرید', false);
    const vatAmountIrr = assertStrictIntegerIrr(invoice.vatAmount, 'مالیات ارزش افزوده خرید', false);
    const paidCashIrr = assertStrictIntegerIrr(invoice.paidCash, 'پرداخت نقدی خرید', false);
    const paidBankIrr = assertStrictIntegerIrr(invoice.paidBank, 'پرداخت بانکی خرید', false);
    const paidChequeIrr = assertStrictIntegerIrr(invoice.paidCheque, 'پرداخت چکی خرید', false);
    const creditAmountIrr = assertStrictIntegerIrr(invoice.creditAmount, 'مانده نسیه خرید', false);
    const netPurchase = subIrr(grandTotalIrr, vatAmountIrr);
    lines.push({
      accountCode: '10501',
      accountTitle: 'موجودی انبار مرکزی',
      costCenterId: invoice.costCenterId,
      description: `ورود کالا به ${invoice.warehouse} — فاکتور خرید ${invoice.invoiceNumber}`,
      debit: netPurchase,
      credit: 0,
    });
    if (vatAmountIrr > 0) {
      lines.push({
        accountCode: '30302',
        accountTitle: 'مالیات بر ارزش افزوده خرید',
        description: `مالیات خرید فاکتور ${invoice.invoiceNumber}`,
        debit: vatAmountIrr,
        credit: 0,
      });
    }
    if (paidCashIrr > 0) {
      lines.push({
        accountCode: '10101',
        accountTitle: 'صندوق مرکزی شرکت',
        description: `پرداخت نقدی فاکتور خرید ${invoice.invoiceNumber}`,
        debit: 0,
        credit: paidCashIrr,
      });
    }
    if (paidBankIrr > 0) {
      lines.push({
        accountCode: '10201',
        accountTitle: 'بانک ملت — حساب جاری شرکتی',
        description: `حواله بانکی فاکتور خرید ${invoice.invoiceNumber}`,
        debit: 0,
        credit: paidBankIrr,
      });
    }
    if (paidChequeIrr > 0) {
      lines.push({
        accountCode: '30201',
        accountTitle: 'اسناد پرداختنی تجاری (چک‌های صادره)',
        partyId: invoice.partyId,
        partyName: invoice.partyName,
        description: `چک صادره بابت خرید ${invoice.invoiceNumber}`,
        debit: 0,
        credit: paidChequeIrr,
      });
    }
    if (creditAmountIrr > 0) {
      lines.push({
        accountCode: '30101',
        accountTitle: 'بستانکاران و تأمین‌کنندگان',
        partyId: invoice.partyId,
        partyName: invoice.partyName,
        description: `مانده نسیه فاکتور خرید ${invoice.invoiceNumber}`,
        debit: 0,
        credit: creditAmountIrr,
      });
    }
  } else if (invoice.invoiceType === 'sale_return') {
    const grandTotalIrr = assertStrictIntegerIrr(invoice.grandTotal, 'جمع کل برگشت از فروش', false);
    const vatAmountIrr = assertStrictIntegerIrr(invoice.vatAmount, 'مالیات برگشت از فروش', false);
    const paidCashIrr = assertStrictIntegerIrr(invoice.paidCash, 'استرداد نقدی برگشت فروش', false);
    const paidBankIrr = assertStrictIntegerIrr(invoice.paidBank, 'استرداد بانکی برگشت فروش', false);
    const paidChequeIrr = assertStrictIntegerIrr(invoice.paidCheque, 'استرداد چکی برگشت فروش', false);
    const cogsIrr = assertStrictIntegerIrr(cogsTotal, 'بهای تمام‌شده برگشت از فروش', false);
    const netRet = subIrr(grandTotalIrr, vatAmountIrr);
    if (netRet > 0) {
      lines.push({
        accountCode: '60201',
        accountTitle: 'برگشت از فروش کالا',
        costCenterId: invoice.costCenterId,
        description: `برگشت از فروش ${invoice.invoiceNumber}`,
        debit: netRet,
        credit: 0,
      });
    }
    if (vatAmountIrr > 0) {
      lines.push({
        accountCode: '30301',
        accountTitle: 'مالیات بر ارزش افزوده فروش (۱۰٪)',
        description: `کاهش مالیات بابت برگشت فروش ${invoice.invoiceNumber}`,
        debit: vatAmountIrr,
        credit: 0,
      });
    }
    if (paidCashIrr > 0) {
      lines.push({
        accountCode: '10101',
        accountTitle: 'صندوق مرکزی شرکت',
        description: `استرداد نقدی بابت برگشت فروش ${invoice.invoiceNumber}`,
        debit: 0,
        credit: paidCashIrr,
      });
    }
    if (paidBankIrr > 0) {
      lines.push({
        accountCode: '10201',
        accountTitle: 'بانک ملت — حساب جاری شرکتی',
        description: `استرداد بانکی بابت برگشت فروش ${invoice.invoiceNumber}`,
        debit: 0,
        credit: paidBankIrr,
      });
    }
    if (paidChequeIrr > 0) {
      lines.push({
        accountCode: '30201',
        accountTitle: 'اسناد پرداختنی تجاری (چک‌های صادره)',
        partyId: invoice.partyId,
        partyName: invoice.partyName,
        description: `چک استردادی بابت برگشت فروش ${invoice.invoiceNumber}`,
        debit: 0,
        credit: paidChequeIrr,
      });
    }
    const creditPartBig =
      BigInt(grandTotalIrr) -
      BigInt(paidCashIrr) -
      BigInt(paidBankIrr) -
      BigInt(paidChequeIrr);
    if (creditPartBig < 0n) {
      throw new Error('مجموع استرداد نقدی، بانکی و چک برگشت از فروش نمی‌تواند از جمع کل فاکتور بیشتر باشد.');
    }
    const creditPart = assertSafeIrrNumber(creditPartBig, 'بستانکاری مشتری بابت برگشت فروش');
    if (creditPart > 0) {
      lines.push({
        accountCode: '10401',
        accountTitle: 'بدهکاران تجاری و مشتریان',
        partyId: invoice.partyId,
        partyName: invoice.partyName,
        description: `بستانکاری مشتری بابت برگشت فروش ${invoice.invoiceNumber}`,
        debit: 0,
        credit: creditPart,
      });
    }
    if (cogsIrr > 0) {
      lines.push({
        accountCode: '10501',
        accountTitle: 'موجودی انبار مرکزی',
        description: `بازگشت کالا به انبار — ${invoice.invoiceNumber}`,
        debit: cogsIrr,
        credit: 0,
      });
      lines.push({
        accountCode: '70101',
        accountTitle: 'بهای تمام‌شده کالای فروش‌رفته',
        description: `تعدیل بهای تمام‌شده برگشت فروش ${invoice.invoiceNumber}`,
        debit: 0,
        credit: cogsIrr,
      });
    }
  } else if (invoice.invoiceType === 'purchase_return') {
    const grandTotalIrr = assertStrictIntegerIrr(invoice.grandTotal, 'جمع کل برگشت از خرید', false);
    const vatAmountIrr = assertStrictIntegerIrr(invoice.vatAmount, 'مالیات برگشت از خرید', false);
    const paidCashIrr = assertStrictIntegerIrr(invoice.paidCash, 'دریافت نقدی برگشت خرید', false);
    const paidBankIrr = assertStrictIntegerIrr(invoice.paidBank, 'دریافت بانکی برگشت خرید', false);
    const paidChequeIrr = assertStrictIntegerIrr(invoice.paidCheque, 'دریافت چکی برگشت خرید', false);
    const netRet = subIrr(grandTotalIrr, vatAmountIrr);
    if (paidCashIrr > 0) {
      lines.push({
        accountCode: '10101',
        accountTitle: 'صندوق مرکزی شرکت',
        description: `دریافت نقدی بابت برگشت خرید ${invoice.invoiceNumber}`,
        debit: paidCashIrr,
        credit: 0,
      });
    }
    if (paidBankIrr > 0) {
      lines.push({
        accountCode: '10201',
        accountTitle: 'بانک ملت — حساب جاری شرکتی',
        description: `دریافت بانکی بابت برگشت خرید ${invoice.invoiceNumber}`,
        debit: paidBankIrr,
        credit: 0,
      });
    }
    if (paidChequeIrr > 0) {
      lines.push({
        accountCode: '10301',
        accountTitle: 'اسناد دریافتنی نزد صندوق',
        partyId: invoice.partyId,
        partyName: invoice.partyName,
        description: `چک دریافتی بابت برگشت خرید ${invoice.invoiceNumber}`,
        debit: paidChequeIrr,
        credit: 0,
      });
    }
    const creditPartBig =
      BigInt(grandTotalIrr) -
      BigInt(paidCashIrr) -
      BigInt(paidBankIrr) -
      BigInt(paidChequeIrr);
    if (creditPartBig < 0n) {
      throw new Error('مجموع دریافتی نقدی، بانکی و چک برگشت از خرید نمی‌تواند از جمع کل فاکتور بیشتر باشد.');
    }
    const creditPart = assertSafeIrrNumber(creditPartBig, 'کاهش بدهی برگشت خرید');
    if (creditPart > 0) {
      lines.push({
        accountCode: '30101',
        accountTitle: 'بستانکاران و تأمین‌کنندگان',
        partyId: invoice.partyId,
        partyName: invoice.partyName,
        description: `کاهش بدهی بابت برگشت خرید ${invoice.invoiceNumber}`,
        debit: creditPart,
        credit: 0,
      });
    }
    const variance = assertStrictIntegerIrr(purchaseReturnVarianceIrr || 0, 'انحراف قیمت برگشت خرید', true);
    const invCredit = subIrr(netRet, variance);
    if (invCredit < 0) {
      throw new Error('انحراف قیمت برگشت از خرید نمی‌تواند از خالص مبلغ برگشتی بیشتر باشد.');
    }
    if (invCredit > 0) {
      lines.push({
        accountCode: '10501',
        accountTitle: 'موجودی انبار مرکزی',
        description: `خروج کالای برگشتی از انبار — ${invoice.invoiceNumber}`,
        debit: 0,
        credit: invCredit,
      });
    }
    if (variance > 0) {
      lines.push({
        accountCode: '70101',
        accountTitle: 'بهای تمام‌شده کالای فروش‌رفته',
        description: `تعدیل انحراف قیمت برگشت از خرید — ${invoice.invoiceNumber}`,
        debit: 0,
        credit: variance,
      });
    } else if (variance < 0) {
      lines.push({
        accountCode: '70101',
        accountTitle: 'بهای تمام‌شده کالای فروش‌رفته',
        description: `تعدیل انحراف قیمت برگشت از خرید — ${invoice.invoiceNumber}`,
        debit: Math.abs(variance),
        credit: 0,
      });
    }
    if (vatAmountIrr > 0) {
      lines.push({
        accountCode: '30302',
        accountTitle: 'مالیات بر ارزش افزوده خرید',
        description: `تعدیل مالیات خرید — ${invoice.invoiceNumber}`,
        debit: 0,
        credit: vatAmountIrr,
      });
    }
  } else if (invoice.invoiceType === 'waste') {
    const subtotalNet = Math.max(0, subIrr(toExactIrr(invoice.subtotal), toExactIrr(invoice.discount)));
    const wasteCost = cogsTotal > 0 ? assertStrictIntegerIrr(cogsTotal, 'بهای تمام‌شده ضایعات', false) : subtotalNet;
    if (wasteCost > 0) {
      lines.push({
        accountCode: '80401',
        accountTitle: 'کسری انبارگردانی و ضایعات کالا',
        costCenterId: invoice.costCenterId,
        description: `ثبت هزینه ضایعات کالا — برگه ${invoice.invoiceNumber}`,
        debit: wasteCost,
        credit: 0,
      });
      lines.push({
        accountCode: '10501',
        accountTitle: 'موجودی انبار مرکزی',
        description: `خروج کالای ضایعاتی از ${invoice.warehouse}`,
        debit: 0,
        credit: wasteCost,
      });
    }
  }

  return lines;
}

export interface AccountReviewRow {
  code: string;
  title: string;
  level: 'group' | 'kol' | 'moein';
  openingDebit: number;
  openingCredit: number;
  periodDebit: number;
  periodCredit: number;
  totalDebit: number;
  totalCredit: number;
  balanceDebit: number;
  balanceCredit: number;
  txCount: number;
}

/**
 * Holoo Signature Report: «مرور حساب‌ها» (Multi-level Drill-Down Review)
 * Aggregates debit/credit turnover & balances by Group (1-digit), Kol (3-digit), or Moein (5-digit)
 * with optional Shamshi date range filtering.
 */
export function computeAccountReview(
  accounts: Account[],
  vouchers: Voucher[],
  level: 'group' | 'kol' | 'moein',
  parentPrefix?: string,
  fromDate?: string,
  toDate?: string,
  options?: LedgerFilterOptions
): AccountReviewRow[] {
  const accountMap = new Map<string, Account>();
  accounts.forEach((a) => accountMap.set(a.code, a));

  const codeLen = level === 'group' ? 1 : level === 'kol' ? 3 : 5;
  const buckets = new Map<
    string,
    { openD: bigint; openC: bigint; perD: bigint; perC: bigint; txCount: number }
  >();

  // Pre-seed known accounts of this level under parentPrefix so even 0-turnover accounts can be inspected if needed
  for (const acc of accounts) {
    if (acc.level === level && (!parentPrefix || acc.code.startsWith(parentPrefix))) {
      buckets.set(acc.code, { openD: 0n, openC: 0n, perD: 0n, perC: 0n, txCount: 0 });
    }
  }

  const scopedVouchers = filterVouchersForReport(vouchers, options);

  for (const v of scopedVouchers) {
    if (toDate && v.date > toDate) continue;
    const isOpening = v.voucherType === 'opening' || (!!fromDate && v.date < fromDate);
    for (const l of v.lines) {
      if (parentPrefix && !l.accountCode.startsWith(parentPrefix)) continue;
      const key = l.accountCode.slice(0, codeLen);
      const prev = buckets.get(key) ?? { openD: 0n, openC: 0n, perD: 0n, perC: 0n, txCount: 0 };
      const d = toExactIrrBigInt(l.debit ?? 0);
      const c = toExactIrrBigInt(l.credit ?? 0);
      if (isOpening) {
        prev.openD += d;
        prev.openC += c;
      } else {
        prev.perD += d;
        prev.perC += c;
      }
      prev.txCount += 1;
      buckets.set(key, prev);
    }
  }

  const rows: AccountReviewRow[] = [];
  buckets.forEach((b, code) => {
    const totalDebitBig = b.openD + b.perD;
    const totalCreditBig = b.openC + b.perC;
    if (totalDebitBig === 0n && totalCreditBig === 0n && b.txCount === 0) return;
    const diffBig = totalDebitBig - totalCreditBig;
    rows.push({
      code,
      title: accountMap.get(code)?.title ?? `حساب ${code}`,
      level,
      openingDebit: assertSafeIrrNumber(b.openD, `computeAccountReview.openD(${code})`),
      openingCredit: assertSafeIrrNumber(b.openC, `computeAccountReview.openC(${code})`),
      periodDebit: assertSafeIrrNumber(b.perD, `computeAccountReview.perD(${code})`),
      periodCredit: assertSafeIrrNumber(b.perC, `computeAccountReview.perC(${code})`),
      totalDebit: assertSafeIrrNumber(totalDebitBig, `computeAccountReview.totalDebit(${code})`),
      totalCredit: assertSafeIrrNumber(totalCreditBig, `computeAccountReview.totalCredit(${code})`),
      balanceDebit: diffBig > 0n ? assertSafeIrrNumber(diffBig, `computeAccountReview.balanceDebit(${code})`) : 0,
      balanceCredit: diffBig < 0n ? assertSafeIrrNumber(-diffBig, `computeAccountReview.balanceCredit(${code})`) : 0,
      txCount: b.txCount,
    });
  });

  return rows.sort((a, b) => a.code.localeCompare(b.code));
}

export interface InvoiceProfitabilityRow {
  invoiceId: string;
  invoiceNumber: string;
  date: string;
  partyName: string;
  netSales: number;
  cogs: number;
  grossProfit: number;
  marginPct: number;
}

export function computeInvoiceProfitability(
  invoices: Invoice[],
  products: Product[],
  fiscalYear?: string
): InvoiceProfitabilityRow[] {
  const productMap = new Map<string, Product>();
  products.forEach((p) => productMap.set(p.id, p));
  const fyPrefix = fiscalYear ? `${String(fiscalYear).trim()}/` : '';

  return invoices
    .filter(
      (inv) =>
        inv.status !== 'cancelled' &&
        inv.invoiceType === 'sale' &&
        (!fyPrefix || (typeof inv.date === 'string' && inv.date.startsWith(fyPrefix)))
    )
    .map((inv) => {
      const netSales = Math.max(0, subIrr(toExactIrr(inv.subtotal), toExactIrr(inv.discount)));
      const cogs = inv.items.reduce((s, it) => {
        if (it.totalCostIrr !== undefined && Number.isFinite(it.totalCostIrr)) {
          return addIrr(s, toExactIrr(it.totalCostIrr));
        }
        const prod = productMap.get(it.productId);
        const unitCost = it.unitCostSnapshot !== undefined ? it.unitCostSnapshot : (prod?.buyPrice ?? 0);
        return addIrr(s, mulQtyByIrr(it.quantity, unitCost));
      }, 0);
      const grossProfit = subIrr(netSales, cogs);
      const marginPct = netSales > 0 ? (grossProfit / netSales) * 100 : 0;
      return {
        invoiceId: inv.id,
        invoiceNumber: inv.invoiceNumber,
        date: inv.date,
        partyName: inv.partyName,
        netSales,
        cogs,
        grossProfit,
        marginPct,
      };
    })
    .sort((a, b) => b.date.localeCompare(a.date));
}

export interface Seasonal169Row {
  partyId: string;
  partyCode: string;
  partyName: string;
  nationalId: string;
  economicCode: string;
  salesNet: number;
  salesVat: number;
  purchasesNet: number;
  purchasesVat: number;
  invoiceCount: number;
}

export function computeSeasonal169Report(
  invoices: Invoice[],
  parties: Party[]
): Seasonal169Row[] {
  const partyMap = new Map<string, Party>();
  parties.forEach((p) => partyMap.set(p.id, p));
  const map = new Map<
    string,
    {
      partyId: string;
      partyCode: string;
      partyName: string;
      nationalId: string;
      economicCode: string;
      salesNetBig: bigint;
      salesVatBig: bigint;
      purchasesNetBig: bigint;
      purchasesVatBig: bigint;
      invoiceCount: number;
    }
  >();

  for (const inv of invoices) {
    if (inv.status === 'cancelled') continue;
    if (inv.invoiceType === 'proforma' || inv.invoiceType === 'waste') continue;
    const p = partyMap.get(inv.partyId);
    const row = map.get(inv.partyId) ?? {
      partyId: inv.partyId,
      partyCode: p?.code ?? '—',
      partyName: p?.name ?? inv.partyName,
      nationalId: p?.nationalId ?? 'ثبت‌نشده',
      economicCode: p?.economicCode ?? 'ثبت‌نشده',
      salesNetBig: 0n,
      salesVatBig: 0n,
      purchasesNetBig: 0n,
      purchasesVatBig: 0n,
      invoiceCount: 0,
    };

    const rawNetBig = toExactIrrBigInt(inv.subtotal ?? 0) - toExactIrrBigInt(inv.discount ?? 0);
    const netBig = rawNetBig > 0n ? rawNetBig : 0n;
    const vatBig = toExactIrrBigInt(inv.vatAmount ?? 0);
    if (inv.invoiceType === 'sale') {
      row.salesNetBig += netBig;
      row.salesVatBig += vatBig;
    } else if (inv.invoiceType === 'sale_return') {
      row.salesNetBig -= netBig;
      row.salesVatBig -= vatBig;
    } else if (inv.invoiceType === 'purchase') {
      row.purchasesNetBig += netBig;
      row.purchasesVatBig += vatBig;
    } else if (inv.invoiceType === 'purchase_return') {
      row.purchasesNetBig -= netBig;
      row.purchasesVatBig -= vatBig;
    }
    row.invoiceCount += 1;
    map.set(inv.partyId, row);
  }

  return Array.from(map.values())
    .map((row) => ({
      partyId: row.partyId,
      partyCode: row.partyCode,
      partyName: row.partyName,
      nationalId: row.nationalId,
      economicCode: row.economicCode,
      salesNet: assertSafeIrrNumber(row.salesNetBig, `computeSeasonal169Report.salesNet(${row.partyId})`),
      salesVat: assertSafeIrrNumber(row.salesVatBig, `computeSeasonal169Report.salesVat(${row.partyId})`),
      purchasesNet: assertSafeIrrNumber(row.purchasesNetBig, `computeSeasonal169Report.purchasesNet(${row.partyId})`),
      purchasesVat: assertSafeIrrNumber(row.purchasesVatBig, `computeSeasonal169Report.purchasesVat(${row.partyId})`),
      invoiceCount: row.invoiceCount,
    }))
    .sort((a, b) => {
      const totalB = BigInt(b.salesNet) + BigInt(b.purchasesNet);
      const totalA = BigInt(a.salesNet) + BigInt(a.purchasesNet);
      return totalB > totalA ? 1 : totalB < totalA ? -1 : 0;
    });
}

export interface AtomicInvoicePlanInput {
  invoiceId: string;
  voucherId: string;
  chequeId?: string;
  nextVoucherNumber: number;
  ownerId: string;
  deviceId: string;
  payload: Omit<Invoice, 'id' | 'ownerId' | 'voucherId'>;
  products: Product[];
  accounts?: Account[];
  parties?: Party[];
  trialBalance?: TrialBalanceRow[];
  party?: Party;
  currentPartyBalance?: number;
  enforceCashOverdraftGuard?: boolean;
  enforceCreditLimitHardBlock?: boolean;
  allowNegativeStock?: boolean;
  defaultCostingMethod?: InventoryCostingMethod;
  originalInvoice?: Invoice;
  existingInvoices?: Invoice[];
  existingVouchers?: Voucher[];
  closedFiscalYears?: string[];
  fxDecimals?: number;
  vatRate?: number;
  deviceLabel?: string;
  offlineDeviceQuotaByProductId?: Record<
    string,
    { quotaQty: number; alreadySoldOfflineQty: number }
  >;
}

export interface AtomicInvoicePlanResult {
  updatedProducts: Product[];
  productDeltas: Map<
    string,
    {
      stock: number;
      buyPrice: number;
      costLayers: InventoryCostLayer[];
      inventoryValueIrr: number;
      prevVersion: number;
    }
  >;
  voucher?: Voucher;
  cheque?: Cheque;
  invoice: Invoice;
  cogsTotal: number;
  purchaseReturnVarianceIrr: number;
  creditLimitWarning?: string;
}

/**
 * Pure deterministic atomic invoice planner.
 * Pre-validates ALL accounting invariants (Shamsi date, closed fiscal year lock, duplicate invoice guard,
 * settlement equality, FIFO / Moving Weighted Average cost layers, historical sale-return cost recovery,
 * purchase-return variance accounting, cash/bank overdrafts, double-entry equilibrium) and constructs all 4
 * correlated records (Inventory updates, sealed Accounting Voucher, Sayadi Cheque, Invoice)
 * BEFORE any storage write executes — guaranteeing strict all-or-nothing atomicity.
 */
export function planAtomicInvoiceCommit(input: AtomicInvoicePlanInput): AtomicInvoicePlanResult {
  const {
    invoiceId,
    voucherId,
    chequeId,
    nextVoucherNumber,
    ownerId,
    deviceId,
    payload,
    products,
    accounts,
    parties,
    trialBalance = [],
    party,
    currentPartyBalance = 0,
    enforceCashOverdraftGuard = false,
    enforceCreditLimitHardBlock = false,
    allowNegativeStock = false,
    defaultCostingMethod = 'moving_average',
    originalInvoice,
    existingInvoices = [],
    existingVouchers = [],
    closedFiscalYears = [],
    deviceLabel = deviceId,
    offlineDeviceQuotaByProductId,
  } = input;

  if (!Array.isArray(payload.items) || payload.items.length === 0) {
    throw new Error('فاکتور باید حداقل یک ردیف کالا داشته باشد.');
  }
  const productMap = new Map(products.map((p) => [p.id, p]));
  for (const item of payload.items) {
    if (!item.productId || !productMap.has(item.productId)) {
      throw new Error(`کالای ردیف «${item.productName || 'بدون نام'}» در فهرست کالاها وجود ندارد؛ ثبت فاکتور متوقف شد.`);
    }
  }
  const statutoryVatRate = input.vatRate;
  if (statutoryVatRate !== undefined && (!Number.isFinite(statutoryVatRate) || statutoryVatRate < 0 || statutoryVatRate > 1)) {
    throw new Error('نرخ قانونی مالیات ارزش افزوده خارج از بازه معتبر است.');
  }
  if (payload.vatRateApplied !== undefined && statutoryVatRate !== undefined && payload.vatRateApplied !== statutoryVatRate) {
    throw new Error('نرخ مالیات ذخیره‌شده در فاکتور با نرخ قانونی سال مالی تطابق ندارد.');
  }
  const vatApplied = payload.vatApplied ?? true;
  const fxCurrencyCode = String(payload.currencyCode || 'IRR').trim().toUpperCase();
  const isFxInvoice = fxCurrencyCode !== 'IRR';
  const fxRate = Number(payload.exchangeRate);
  if (isFxInvoice && (!Number.isFinite(fxRate) || fxRate <= 0)) {
    throw new Error(`برای فاکتور ارزی ${fxCurrencyCode} ثبت نرخ تبدیل معتبر و بزرگ‌تر از صفر الزامی است.`);
  }
  if (payload.invoiceType !== 'waste' && !vatApplied && payload.items.some((item) => !productMap.get(item.productId)?.vatExempt)) {
    throw new Error('برای کالاهای مشمول مالیات، غیرفعال‌کردن مالیات مجاز نیست؛ معافیت باید در شناسنامه کالا ثبت شده باشد.');
  }
  if (['sale', 'purchase', 'sale_return', 'purchase_return'].includes(payload.invoiceType)) {
    if (!payload.partyId || !party || party.id !== payload.partyId) {
      throw new Error('طرف‌حساب فاکتور معتبر نیست یا با شناسه طرف‌حساب انتخاب‌شده تطابق ندارد.');
    }
  }

  // 0. Validate Shamsi date, closed fiscal year lock & duplicate invoice number / voucher
  if (!isValidShamsiDate(payload.date)) {
    throw new Error(`تاریخ فاکتور نامعتبر است («${payload.date}»). قالب صحیح: YYYY/MM/DD`);
  }
  const invoiceFiscalYear = extractFiscalYearFromDate(payload.date);
  if (closedFiscalYears.includes(invoiceFiscalYear)) {
    throw new Error(
      `سال مالی ${invoiceFiscalYear} بسته شده است و امکان ثبت فاکتور جدید در این دوره وجود ندارد.`
    );
  }
  if (
    existingInvoices.some(
      (inv) =>
        inv.status !== 'cancelled' &&
        inv.invoiceNumber.trim() === payload.invoiceNumber.trim() &&
        inv.invoiceType === payload.invoiceType &&
        inv.id !== invoiceId
    )
  ) {
    throw new Error(`شماره فاکتور «${payload.invoiceNumber}» قبلاً ثبت شده است (جلوگیری از ثبت تکراری).`);
  }
  if (existingVouchers.some((v) => v.referenceId === invoiceId && !v.reversalOfVoucherId)) {
    throw new Error('برای این فاکتور قبلاً سند حسابداری صادر شده است.');
  }

  // 1. Validate strict integer IRR arithmetic & settlement totals before any mutation
  const subtotalIrr = assertStrictIntegerIrr(payload.subtotal, 'جمع جزء فاکتور');
  const discountIrr = assertStrictIntegerIrr(payload.discount, 'تخفیف فاکتور');
  const vatIrr = assertStrictIntegerIrr(payload.vatAmount, 'مالیات ارزش افزوده فاکتور');
  const grandTotalIrr = assertStrictIntegerIrr(payload.grandTotal, 'جمع کل فاکتور');
  const paidCashIrr = assertStrictIntegerIrr(payload.paidCash, 'مبلغ پرداخت نقدی');
  const paidBankIrr = assertStrictIntegerIrr(payload.paidBank, 'مبلغ پرداخت بانکی');
  const paidChequeIrr = assertStrictIntegerIrr(payload.paidCheque, 'مبلغ چک');
  const creditIrr = assertStrictIntegerIrr(payload.creditAmount, 'مبلغ نسیه');

  if (discountIrr > subtotalIrr) {
    throw new Error('مبلغ تخفیف فاکتور نمی‌تواند از جمع جزء فاکتور بیشتر باشد.');
  }
  if (payload.invoiceType !== 'proforma' && payload.invoiceType !== 'waste') {
    if (vatIrr > grandTotalIrr) {
      throw new Error('مبلغ مالیات ارزش افزوده نمی‌تواند از جمع کل فاکتور بیشتر باشد.');
    }
    const expectedGrandBig = BigInt(subtotalIrr) - BigInt(discountIrr) + BigInt(vatIrr);
    const grandDiffBig = expectedGrandBig - BigInt(grandTotalIrr);
    if (grandDiffBig !== 0n) {
      throw new Error(
        `جمع کل فاکتور (${grandTotalIrr.toLocaleString('en-US')}) با (جمع ناخالص − تخفیف + مالیات = ${expectedGrandBig.toString()}) برابر نیست.`
      );
    }
    const paymentSumBig =
      BigInt(paidCashIrr) + BigInt(paidBankIrr) + BigInt(paidChequeIrr) + BigInt(creditIrr);
    if (paymentSumBig !== BigInt(grandTotalIrr)) {
      throw new Error('جمع مبالغ تسویه (نقد + بانک + چک + نسیه) باید دقیقاً برابر جمع کل فاکتور باشد.');
    }
  }
  if (payload.invoiceType === 'waste' && (paidCashIrr !== 0 || paidBankIrr !== 0 || paidChequeIrr !== 0 || creditIrr !== 0)) {
    throw new Error('برگه ضایعات نباید دارای دریافت، پرداخت یا مانده نسیه باشد.');
  }

  // Reconcile every item against the invoice header; never trust independently supplied totals.
  let itemSubtotalBig = 0n;
  let itemDiscountBig = 0n;
  let itemVatBig = 0n;
  let itemGrandTotalBig = 0n;
  const fxDecimals = input.fxDecimals ?? 2;
  if (!Number.isInteger(fxDecimals) || fxDecimals < 0 || fxDecimals > 4) {
    throw new Error('تعداد رقم اعشار ارز فاکتور باید عدد صحیحی بین صفر تا چهار باشد.');
  }
  for (const item of payload.items) {
    const qty = roundQty(Number(item.quantity));
    if (!Number.isFinite(qty) || qty <= 0) throw new Error(`مقدار ردیف «${item.productName}» نامعتبر است.`);
    const unitPriceIrr = assertStrictIntegerIrr(item.unitPrice, `فی واحد کالا (${item.productName})`);
    const discount = assertStrictIntegerIrr(item.discount ?? 0, `تخفیف ردیف (${item.productName})`);
    const vat = assertStrictIntegerIrr(item.vatAmount ?? 0, `مالیات ردیف (${item.productName})`);
    const lineTotal = assertStrictIntegerIrr(item.lineTotal, `جمع ردیف (${item.productName})`);
    const product = productMap.get(item.productId)!;
    if (item.vatExemptSnapshot !== undefined && item.vatExemptSnapshot !== product.vatExempt) {
      throw new Error(`وضعیت معافیت مالیاتی ردیف «${item.productName}» با شناسنامه فعلی کالا تطابق ندارد.`);
    }
    const itemVatExempt = item.vatExemptSnapshot ?? product.vatExempt;
    let grossIrr: number;
    let expectedLineTotal: number;
    if (isFxInvoice) {
      if (
        !Number.isFinite(item.foreignUnitPrice) || (item.foreignUnitPrice ?? -1) < 0 ||
        !Number.isFinite(item.foreignDiscount) || (item.foreignDiscount ?? -1) < 0 ||
        !Number.isFinite(item.foreignVatAmount) || (item.foreignVatAmount ?? -1) < 0 ||
        !Number.isFinite(item.foreignLineTotal) || (item.foreignLineTotal ?? -1) < 0
      ) {
        throw new Error(`اطلاعات ارزی ردیف «${item.productName}» ناقص یا نامعتبر است.`);
      }
      const foreignUnit = roundCurrency(item.foreignUnitPrice!, fxDecimals);
      const foreignGross = mulQtyByCurrency(qty, foreignUnit, fxDecimals);
      const foreignDiscount = roundCurrency(item.foreignDiscount!, fxDecimals);
      const foreignVat = roundCurrency(item.foreignVatAmount!, fxDecimals);
      if (foreignDiscount > foreignGross) throw new Error(`تخفیف ارزی ردیف «${item.productName}» از مبلغ ناخالص بیشتر است.`);
      const foreignNet = subCurrency(foreignGross, foreignDiscount, fxDecimals);
      const expectedForeignTotal = roundCurrency(foreignNet + foreignVat, fxDecimals);
      if (roundCurrency(item.foreignLineTotal!, fxDecimals) !== expectedForeignTotal) {
        throw new Error(`جمع ارزی ردیف «${item.productName}» با مبلغ ناخالص، تخفیف و مالیات تطابق ندارد.`);
      }
      const expectedUnitIrr = convertForeignToIrr(foreignUnit, fxRate);
      grossIrr = convertForeignToIrr(foreignGross, fxRate);
      const expectedDiscountIrr = Math.min(grossIrr, convertForeignToIrr(foreignDiscount, fxRate));
      const mustValidateVat = payload.invoiceType === 'waste' || !vatApplied || itemVatExempt || statutoryVatRate !== undefined;
      const expectedForeignVat =
        payload.invoiceType === 'waste' || !vatApplied || itemVatExempt
          ? 0
          : statutoryVatRate === undefined
            ? foreignVat
            : mulQtyByCurrency(foreignNet, statutoryVatRate, fxDecimals);
      if (mustValidateVat && foreignVat !== expectedForeignVat) {
        throw new Error(`مالیات ارزی ردیف «${item.productName}» با نرخ قانونی سال مالی تطابق ندارد.`);
      }
      const expectedVatIrr = convertForeignToIrr(expectedForeignVat, fxRate);
      expectedLineTotal = grossIrr - expectedDiscountIrr + expectedVatIrr;
      if (unitPriceIrr !== expectedUnitIrr || discount !== expectedDiscountIrr || vat !== expectedVatIrr) {
        throw new Error(`مبالغ ریالی ردیف «${item.productName}» با نرخ تبدیل و مقادیر ارزی آن سازگار نیست.`);
      }
    } else {
      grossIrr = mulQtyByIrr(qty, unitPriceIrr);
      if (discount > grossIrr) throw new Error(`تخفیف ردیف «${item.productName}» از مبلغ ناخالص بیشتر است.`);
      const mustValidateVat = payload.invoiceType === 'waste' || !vatApplied || itemVatExempt || statutoryVatRate !== undefined;
      const expectedVat =
        payload.invoiceType === 'waste' || !vatApplied || itemVatExempt
          ? 0
          : statutoryVatRate === undefined
            ? vat
            : percentOfIrr(grossIrr - discount, statutoryVatRate, true);
      if (mustValidateVat && vat !== expectedVat) {
        throw new Error(`مالیات ریالی ردیف «${item.productName}» با نرخ قانونی سال مالی تطابق ندارد.`);
      }
      expectedLineTotal = grossIrr - discount + expectedVat;
    }
    if (lineTotal !== expectedLineTotal) {
      throw new Error(`جمع ردیف «${item.productName}» با مبلغ ناخالص، تخفیف و مالیات تطابق ندارد.`);
    }
    if (vat > grossIrr - discount) throw new Error(`مالیات ردیف «${item.productName}» از مبلغ خالص ردیف بیشتر است.`);
    itemSubtotalBig += BigInt(grossIrr);
    itemDiscountBig += BigInt(discount);
    itemVatBig += BigInt(vat);
    itemGrandTotalBig += BigInt(lineTotal);
  }
  if (
    itemSubtotalBig !== BigInt(subtotalIrr) ||
    itemDiscountBig !== BigInt(discountIrr) ||
    itemVatBig !== BigInt(vatIrr) ||
    itemGrandTotalBig !== BigInt(grandTotalIrr)
  ) {
    throw new Error('جمع جزء، تخفیف، مالیات و جمع کل فاکتور با مجموع واقعی ردیف‌های کالا تطابق ندارد؛ ثبت متوقف شد.');
  }

  // 2. Balance control: prevent cash/bank overdraft on purchases or sale returns when enabled
  if (
    enforceCashOverdraftGuard &&
    (payload.invoiceType === 'purchase' || payload.invoiceType === 'sale_return') &&
    trialBalance.length > 0
  ) {
    const cashRow = trialBalance.find((r) => r.accountCode === '10101');
    const bankRow = trialBalance.find((r) => r.accountCode === '10201');
    const cashBal = cashRow ? cashRow.balanceDebit - cashRow.balanceCredit : 0;
    const bankBal = bankRow ? bankRow.balanceDebit - bankRow.balanceCredit : 0;
    if (payload.paidCash > 0 && payload.paidCash > cashBal + 1) {
      throw new Error(
        `موجودی صندوق (۱۰۱۰۱) برای پرداخت نقدی کافی نیست (موجودی فعلی: ${cashBal.toLocaleString('en-US')} ریال).`
      );
    }
    if (payload.paidBank > 0 && payload.paidBank > bankBal + 1) {
      throw new Error(
        `موجودی بانک جاری (۱۰۲۰۱) برای پرداخت بانکی کافی نیست (موجودی فعلی: ${bankBal.toLocaleString('en-US')} ریال).`
      );
    }
  }

  // 2b. Hard credit limit guard (when explicitly enforced)
  let creditLimitWarning: string | undefined;
  if (
    payload.invoiceType === 'sale' &&
    party &&
    party.creditLimit > 0 &&
    payload.creditAmount > 0 &&
    currentPartyBalance + payload.creditAmount > party.creditLimit
  ) {
    creditLimitWarning = `هشدار سقف اعتبار: مانده جدید «${party.name}» از سقف اعتبار مصوب عبور کرد.`;
    if (enforceCreditLimitHardBlock) {
      throw new Error(
        `ثبت فاکتور نسیه مسدود شد: مانده جدید «${party.name}» (${(currentPartyBalance + payload.creditAmount).toLocaleString('en-US')} ریال) بیش از سقف اعتبار مصوب (${party.creditLimit.toLocaleString('en-US')} ریال) است.`
      );
    }
  }

  // 3. Aggregate duplicate SKU lines & apply exact FIFO / Moving Average inventory engine
  const aggregated = new Map<string, { qty: number; netCostIrr: number; fallbackName: string }>();
  for (const item of payload.items) {
    const qty = roundQty(Number(item.quantity) || 0);
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new Error(`مقدار کالا در ردیف «${item.productName}» باید بزرگ‌تر از صفر باشد.`);
    }
    const unitPriceIrr = assertStrictIntegerIrr(item.unitPrice, `فی واحد کالا (${item.productName})`);
    const itemDiscountIrr = assertStrictIntegerIrr(item.discount ?? 0, `تخفیف ردیف (${item.productName})`);
    if (item.vatAmount !== undefined) {
      assertStrictIntegerIrr(item.vatAmount, `مالیات ردیف (${item.productName})`);
    }
    if (item.lineTotal !== undefined) {
      assertStrictIntegerIrr(item.lineTotal, `جمع ردیف (${item.productName})`);
    }
    const lineGrossIrr = isFxInvoice
      ? convertForeignToIrr(mulQtyByCurrency(qty, roundCurrency(item.foreignUnitPrice!, fxDecimals), fxDecimals), fxRate)
      : mulQtyByIrr(qty, unitPriceIrr);
    if (itemDiscountIrr > lineGrossIrr) {
      throw new Error(`تخفیف ردیف «${item.productName}» نمی‌تواند از مبلغ ناخالص ردیف بیشتر باشد.`);
    }
    const prev = aggregated.get(item.productId) || {
      qty: 0,
      netCostIrr: 0,
      fallbackName: item.productName,
    };
    prev.qty = roundQty(prev.qty + qty);
    prev.netCostIrr += lineGrossIrr - itemDiscountIrr;
    aggregated.set(item.productId, prev);
  }

  // Distribute invoice-level discount proportionally across purchase/purchase_return net costs using BigInt Largest-Remainder (zero overflow)
  const sumItemNetBig = Array.from(aggregated.values()).reduce((s, a) => s + BigInt(a.netCostIrr), 0n);
  const invoiceNetTotal = assertStrictIntegerIrr(
    payload.grandTotal - payload.vatAmount,
    'مبلغ خالص فاکتور (جمع کل منهای مالیات)',
    false
  );
  if (
    (payload.invoiceType === 'purchase' || payload.invoiceType === 'purchase_return') &&
    sumItemNetBig > 0n &&
    BigInt(invoiceNetTotal) !== sumItemNetBig
  ) {
    const entries = Array.from(aggregated.entries());
    const shares = allocateProportionalIrr(
      invoiceNetTotal,
      entries.map(([, info]) => info.netCostIrr)
    );
    for (let i = 0; i < entries.length; i++) {
      const [pid, info] = entries[i];
      info.netCostIrr = shares[i];
      aggregated.set(pid, info);
    }
  }

  const productDeltas = new Map<
    string,
    {
      stock: number;
      buyPrice: number;
      costLayers: InventoryCostLayer[];
      inventoryValueIrr: number;
      prevVersion: number;
    }
  >();
  const updatedProducts: Product[] = [];
  const liveUnitCostMap = new Map<string, number>();
  const liveTotalCostMap = new Map<string, number>();
  const liveConsumedLayersMap = new Map<string, ConsumedCostLayerAllocation[]>();
  let cogsTotal = 0;
  let purchaseReturnVarianceIrr = 0;

  if (payload.invoiceType !== 'proforma') {
    for (const [pid, info] of aggregated.entries()) {
      const prod = productMap.get(pid);
      if (!prod) continue;

      const currentState = normalizeProductCostState(
        prod,
        defaultCostingMethod,
        `${invoiceFiscalYear}/01/01`
      );

      // Historical cost lookup for sale_return from originalInvoice (if linked)
      const origSaleItem =
        payload.invoiceType === 'sale_return'
          ? originalInvoice?.items.find((it) => it.productId === pid)
          : undefined;
      const explicitItemUnitCost =
        payload.invoiceType === 'sale_return'
          ? payload.items.find((it) => it.productId === pid && it.unitCostSnapshot && it.unitCostSnapshot > 0)
              ?.unitCostSnapshot
          : undefined;

      if (
        (payload.invoiceType === 'sale' || payload.invoiceType === 'waste') &&
        offlineDeviceQuotaByProductId &&
        offlineDeviceQuotaByProductId[pid]
      ) {
        const qCfg = offlineDeviceQuotaByProductId[pid];
        const quotaVerdict = checkOfflineQuotaAvailability({
          productId: pid,
          productName: prod.name || info.fallbackName,
          deviceId,
          deviceLabel,
          deviceQuotaQty: qCfg.quotaQty,
          deviceAlreadySoldOfflineQty: qCfg.alreadySoldOfflineQty,
          requestedQty: info.qty,
          allowNegativeStock,
        });
        if (!quotaVerdict.allowed) {
          throw new Error(quotaVerdict.message);
        }
      }

      const step = applyInventoryMovementStep(currentState, {
        id: invoiceId,
        date: payload.date,
        kind: payload.invoiceType,
        productId: pid,
        warehouse: payload.warehouse || prod.warehouse,
        qty: info.qty,
        totalCostIrr:
          payload.invoiceType === 'purchase' || payload.invoiceType === 'purchase_return'
            ? info.netCostIrr
            : undefined,
        unitCostIrr:
          payload.invoiceType === 'sale_return'
            ? origSaleItem?.unitCostSnapshot ?? explicitItemUnitCost
            : undefined,
        sourceRefId: originalInvoice?.id ?? payload.sourceInvoiceId,
        originalConsumedLayers: origSaleItem?.consumedLayers,
        allowNegativeStock,
      });

      if (
        payload.invoiceType === 'sale' ||
        payload.invoiceType === 'sale_return' ||
        payload.invoiceType === 'waste'
      ) {
        cogsTotal += step.cogsOrCostIrr;
      }
      if (payload.invoiceType === 'purchase_return') {
        purchaseReturnVarianceIrr += step.purchaseReturnVarianceIrr;
      }

      liveUnitCostMap.set(pid, step.effectiveUnitCostIrr);
      liveTotalCostMap.set(pid, step.cogsOrCostIrr);
      if (step.consumedLayers) {
        liveConsumedLayersMap.set(pid, step.consumedLayers);
      }

      const prevVersion = prod._version ?? 1;
      productDeltas.set(pid, {
        stock: step.nextState.stockQty,
        buyPrice: step.nextState.weightedAvgUnitCostIrr,
        costLayers: step.nextState.layers,
        inventoryValueIrr: step.nextState.totalValueIrr,
        prevVersion,
      });
      updatedProducts.push({
        ...prod,
        stock: step.nextState.stockQty,
        buyPrice: step.nextState.weightedAvgUnitCostIrr,
        costingMethod: step.nextState.costingMethod,
        costLayers: step.nextState.layers,
        inventoryValueIrr: step.nextState.totalValueIrr,
        _version: prevVersion + 1,
        updatedByDevice: deviceId,
      });
    }
  }

  const reconciledItems = payload.items.map((it) => {
    const prod = productMap.get(it.productId);
    const agg = aggregated.get(it.productId);
    const aggTotalCost = liveTotalCostMap.get(it.productId);
    const itemTotalCost =
      agg && aggTotalCost !== undefined && agg.qty > 0
        ? mulDivRoundIrr(aggTotalCost, it.quantity, agg.qty)
        : undefined;
    const unitCost =
      payload.invoiceType === 'purchase'
        ? it.quantity > 0
          ? mulDivRoundIrr(
              Math.max(0, mulQtyByIrr(it.quantity, it.unitPrice) - (Number(it.discount) || 0)),
              1,
              it.quantity
            )
          : it.unitPrice
        : (liveUnitCostMap.get(it.productId) ?? prod?.buyPrice ?? it.unitCostSnapshot ?? 0);
    return {
      ...it,
      unitCostSnapshot: unitCost,
      ...(itemTotalCost !== undefined ? { totalCostIrr: itemTotalCost } : {}),
      ...(liveConsumedLayersMap.has(it.productId)
        ? { consumedLayers: liveConsumedLayersMap.get(it.productId) }
        : {}),
    };
  });

  // 4. Build and strictly verify balanced double-entry accounting voucher
  let voucher: Voucher | undefined;
  let cheque: Cheque | undefined;

  if (payload.invoiceType !== 'proforma') {
    const lines = buildInvoiceVoucherLines(payload, cogsTotal, purchaseReturnVarianceIrr);
    if (lines.length < 2) {
      throw new Error('فاکتور مالی باید حداقل دو آرتیکل حسابداری معتبر و قابل‌تراز ایجاد کند؛ سند بدون اثر حسابداری صادر نمی‌شود.');
    }
    if (lines.length >= 2) {
      let totalDebitBig = 0n;
      let totalCreditBig = 0n;
      for (const l of lines) {
        const d = assertStrictIntegerIrr(l.debit, 'مبلغ بدهکار آرتیکل اتوماتیک', false);
        const c = assertStrictIntegerIrr(l.credit, 'مبلغ بستانکار آرتیکل اتوماتیک', false);
        if ((d === 0 && c === 0) || (d > 0 && c > 0)) {
          throw new Error('آرتیکل سند اتوماتیک باید دقیقاً در یک سمت و با مبلغ مثبت ثبت شود.');
        }
        totalDebitBig += BigInt(d);
        totalCreditBig += BigInt(c);
      }
      assertSafeIrrBigInt(totalDebitBig, 'جمع بدهکار سند اتوماتیک فاکتور');
      assertSafeIrrBigInt(totalCreditBig, 'جمع بستانکار سند اتوماتیک فاکتور');
      if (totalDebitBig !== totalCreditBig) {
        throw new Error(
          `خطای تراز سند اتوماتیک فاکتور (بدهکار: ${totalDebitBig.toString()} / بستانکار: ${totalCreditBig.toString()}). عملیات به صورت کامل لغو شد.`
        );
      }
      const totalDebit = assertSafeIrrNumber(totalDebitBig, 'جمع بدهکار سند اتوماتیک فاکتور');
      const totalCredit = assertSafeIrrNumber(totalCreditBig, 'جمع بستانکار سند اتوماتیک فاکتور');
      const isFx = Boolean(payload.currencyCode && payload.currencyCode !== 'IRR' && Number(payload.exchangeRate) > 0);
      const vType: Voucher['voucherType'] =
        payload.invoiceType === 'purchase' || payload.invoiceType === 'purchase_return'
          ? 'purchase'
          : payload.invoiceType === 'waste'
            ? 'general'
            : 'sales';
      const fxSuffix =
        isFx && payload.currencyCode && payload.exchangeRate
          ? ` (ارزی ${payload.currencyCode} @ نرخ ${payload.exchangeRate.toLocaleString('en-US')})`
          : '';
      if (accounts) {
        const validation = validateVoucherPayload({
          payload: {
            date: payload.date,
            description: `سند اتوماتیک فاکتور ${payload.invoiceNumber} — ${payload.partyName}${fxSuffix}`,
            voucherType: vType,
            referenceId: invoiceId,
            lines,
          },
          accounts,
          parties: parties || (party ? [party] : []),
          existingVouchers,
          closedFiscalYears,
          allowDuplicate: true,
        });
        if (!validation.valid) {
          throw new Error(`اعتبارسنجی کدینگ/تفصیلی سند اتوماتیک ناموفق بود: ${validation.errors.join('؛ ')}`);
        }
      }
      const baseVoucher: Voucher = {
        id: voucherId,
        ownerId,
        voucherNumber: nextVoucherNumber,
        date: payload.date,
        fiscalYear: invoiceFiscalYear,
        description: `سند اتوماتیک فاکتور ${payload.invoiceNumber} — ${payload.partyName}${fxSuffix}`,
        voucherType: vType,
        status: 'permanent',
        totalDebit,
        totalCredit,
        ...(isFx && payload.currencyCode && payload.exchangeRate
          ? {
              currencyCode: payload.currencyCode,
              exchangeRate: Number(payload.exchangeRate),
            }
          : {}),
        referenceId: invoiceId,
        lines,
        _version: 1,
        updatedByDevice: deviceId,
      };
      voucher = {
        ...baseVoucher,
        integrityHash: computeVoucherIntegrityHash(baseVoucher),
      };
    }

    // 5. Build Sayadi Cheque record atomically if paidCheque > 0 (all 4 invoice types supported!)
    if (
      payload.paidCheque > 0 &&
      (payload.invoiceType === 'sale' ||
        payload.invoiceType === 'purchase' ||
        payload.invoiceType === 'sale_return' ||
        payload.invoiceType === 'purchase_return')
    ) {
      const cId = chequeId || `chq_inv_${invoiceId}`;
      const direction: Cheque['direction'] =
        payload.invoiceType === 'sale' || payload.invoiceType === 'purchase_return'
          ? 'receivable'
          : 'payable';
      cheque = {
        id: cId,
        ownerId,
        sayadiId: `SYD${String(Date.now()).slice(-10)}${Math.floor(100 + Math.random() * 899)}`,
        serial: `INV-${payload.invoiceNumber.slice(-3)}`,
        direction,
        partyId: payload.partyId,
        partyName: payload.partyName,
        bankName: 'بانک ملت',
        branch: 'ثبت خودکار از فاکتور',
        amount: Math.round(payload.paidCheque),
        issueDate: payload.date,
        dueDate: payload.date,
        status: 'in_box',
        notes: `ثبت اتمیک بابت فاکتور ${payload.invoiceNumber}`,
        _version: 1,
        updatedByDevice: deviceId,
      };
    }
  }

  if (payload.invoiceType !== 'proforma') {
    if (payload.invoiceType === 'waste') {
      if (paidCashIrr !== 0 || paidBankIrr !== 0 || paidChequeIrr !== 0 || creditIrr !== 0) {
        throw new Error('برگه ضایعات باید بدون تسویه یا مانده نسیه ثبت شود.');
      }
    } else if (
      !['issued', 'settled'].includes(payload.status) ||
      (payload.status === 'settled' && creditIrr !== 0) ||
      (payload.status === 'issued' && creditIrr <= 0)
    ) {
      throw new Error('وضعیت فاکتور با مانده نسیه و مبالغ تسویه سازگار نیست.');
    }
  }

  const invoiceBase: Invoice = {
    ...payload,
    status: payload.invoiceType === 'waste' ? 'settled' : payload.status,
    vatApplied,
    vatRateApplied: statutoryVatRate ?? payload.vatRateApplied,
    fxDecimalsApplied: fxDecimals,
    items: reconciledItems.map((item) => ({
      ...item,
      vatExemptSnapshot: productMap.get(item.productId)?.vatExempt ?? false,
    })),
    id: invoiceId,
    ownerId,
    voucherId: voucher?.id,
    integrityHash: undefined,
    lastSettlementVoucherId: undefined,
    _version: 1,
    updatedByDevice: deviceId,
  };
  const invoice: Invoice = {
    ...invoiceBase,
    integrityHash: computeInvoiceIntegrityHash(invoiceBase),
  };

  return {
    updatedProducts,
    productDeltas,
    voucher,
    cheque,
    invoice,
    cogsTotal,
    purchaseReturnVarianceIrr,
    creditLimitWarning,
  };
}

// ============================================================================
// STAGE 2: VOUCHER CORE VALIDATION, INTEGRITY HASH & DUPLICATE DETECTION
// ============================================================================

export function isValidShamsiDate(date: string): boolean {
  return isValidJalaliDate(date);
}

export function extractFiscalYearFromDate(date: string): string {
  const match = /^(\d{4})\//.exec(String(date || '').trim());
  return match ? match[1] : '';
}

export function accountRequiresParty(accountCode: string, account?: Account): boolean {
  if (account?.requiresParty === true) return true;
  if (account?.requiresParty === false) return false;
  const code = String(accountCode || '').trim();
  return (
    code.startsWith('104') ||
    code.startsWith('301') ||
    code.startsWith('103') ||
    code.startsWith('302')
  );
}

function fnv1aHex(input: string, seed: number): string {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Pure synchronous FIPS 180-4 SHA-256 (UTF-8) returning 64 lowercase hex chars */
export function sha256HexSync(input: string): string {
  const utf8 = new TextEncoder().encode(input);
  const bitLen = utf8.length * 8;
  const paddedLen = Math.ceil((utf8.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(utf8);
  buf[utf8.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map((x) => x.toString(16).padStart(8, '0')).join('');
}

function buildCanonicalVoucherLines(lines: VoucherLine[]): string {
  return lines
    .map((l) => [
      String(l.accountCode).trim(),
      String(l.partyId || '').trim(),
      String(l.costCenterId || '').trim(),
      String(Math.round(Number(l.debit) || 0)),
      String(Math.round(Number(l.credit) || 0)),
    ].join('|'))
    .join(';');
}

function canonicalOptionalDecimal(value: number | undefined, fieldLabel: string): string | null {
  if (value === undefined || value === null) return null;
  if (!Number.isFinite(value)) throw new Error('مقدار ' + fieldLabel + ' برای مُهر اصالت سند نامعتبر است.');
  return String(value);
}

function buildCanonicalVoucherLinesV3(lines: VoucherLine[]): unknown[] {
  return lines.map((line) => ({
    accountCode: String(line.accountCode || '').trim(),
    partyId: line.partyId ? String(line.partyId).trim() : null,
    partyName: line.partyName ? String(line.partyName).trim() : null,
    costCenterId: line.costCenterId ? String(line.costCenterId).trim() : null,
    description: String(line.description || '').trim(),
    debit: assertStrictIntegerIrr(line.debit, 'بدهکار در مُهر اصالت', false),
    credit: assertStrictIntegerIrr(line.credit, 'بستانکار در مُهر اصالت', false),
    foreignDebit: canonicalOptionalDecimal(line.foreignDebit, 'بدهکار ارزی'),
    foreignCredit: canonicalOptionalDecimal(line.foreignCredit, 'بستانکار ارزی'),
    fxCurrencyCode: line.fxCurrencyCode ? String(line.fxCurrencyCode).trim().toUpperCase() : null,
  }));
}

/**
 * v3 SHA-256 seal covers the full posted financial record, including FX metadata,
 * foreign line amounts, references, reversal lineage and descriptions. Voucher number
 * remains excluded so authorized chronological renumbering does not alter financial integrity.
 */
export function computeVoucherIntegrityHash(
  v: Pick<Voucher, 'id' | 'ownerId' | 'date' | 'voucherType' | 'status' | 'totalDebit' | 'totalCredit' | 'lines'> &
    Partial<Pick<Voucher, 'fiscalYear' | 'description' | 'currencyCode' | 'exchangeRate' | 'foreignTotalDebit' | 'foreignTotalCredit' | 'referenceId' | 'reversalOfVoucherId' | 'reversesVoucherIds'>>
): string {
  const payload = JSON.stringify({
    version: 3,
    voucherId: v.id,
    ownerId: v.ownerId,
    date: String(v.date).trim(),
    fiscalYear: v.fiscalYear || null,
    status: v.status,
    voucherType: v.voucherType,
    description: String(v.description || '').trim(),
    totalDebit: assertStrictIntegerIrr(v.totalDebit, 'جمع بدهکار در مُهر اصالت', false),
    totalCredit: assertStrictIntegerIrr(v.totalCredit, 'جمع بستانکار در مُهر اصالت', false),
    currencyCode: v.currencyCode ? String(v.currencyCode).trim().toUpperCase() : 'IRR',
    exchangeRate: canonicalOptionalDecimal(v.exchangeRate, 'نرخ ارز'),
    foreignTotalDebit: canonicalOptionalDecimal(v.foreignTotalDebit, 'جمع بدهکار ارزی'),
    foreignTotalCredit: canonicalOptionalDecimal(v.foreignTotalCredit, 'جمع بستانکار ارزی'),
    referenceId: v.referenceId || null,
    reversalOfVoucherId: v.reversalOfVoucherId || null,
    reversesVoucherIds: [...(v.reversesVoucherIds || [])].sort(),
    lines: buildCanonicalVoucherLinesV3(v.lines),
  });
  return 'vseal3_' + sha256HexSync(payload);
}

/**
 * Verifies v3 seals and retains verification support for v2 SHA-256 and legacy v1 FNV-1a seals.
 * Missing seals are handled by the audit engine as an explicit control failure.
 */
export function verifyVoucherIntegrityHash(
  v: Pick<Voucher, 'id' | 'ownerId' | 'voucherNumber' | 'date' | 'voucherType' | 'totalDebit' | 'totalCredit' | 'lines' | 'integrityHash'> &
    Partial<Pick<Voucher, 'status' | 'fiscalYear' | 'description' | 'currencyCode' | 'exchangeRate' | 'foreignTotalDebit' | 'foreignTotalCredit' | 'referenceId' | 'reversalOfVoucherId' | 'reversesVoucherIds'>>
): boolean {
  if (!v.integrityHash) return true;
  try {
    if (v.integrityHash.startsWith('vseal3_')) {
      if (!v.status) return false;
      return computeVoucherIntegrityHash({ ...v, status: v.status }) === v.integrityHash;
    }
    if (v.integrityHash.startsWith('vseal2_')) {
      const canonicalLines = buildCanonicalVoucherLines(v.lines);
      const legacyPayload = 'v2|' + String(v.date).trim() + '|' + v.voucherType + '|' +
        Math.round(v.totalDebit) + '|' + Math.round(v.totalCredit) + '|' + canonicalLines;
      return 'vseal2_' + sha256HexSync(legacyPayload) === v.integrityHash;
    }
    if (v.integrityHash.startsWith('vseal_')) {
      const canonicalLines = buildCanonicalVoucherLines(v.lines);
      const legacyPayload = v.voucherNumber + '|' + String(v.date).trim() + '|' + v.voucherType + '|' +
        Math.round(v.totalDebit) + '|' + Math.round(v.totalCredit) + '|' + canonicalLines;
      const expectedLegacy = 'vseal_' +
        fnv1aHex(legacyPayload, 0x811c9dc5) +
        fnv1aHex(legacyPayload.split('').reverse().join(''), 0x9e3779b9);
      return expectedLegacy === v.integrityHash;
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Seal immutable commercial/tax content of an invoice. Settlement amounts, settlement status,
 * and lastSettlementVoucherId are intentionally excluded because each settlement is a separate
 * permanent treasury voucher; all invoice identity, lines, taxes, FX data and voucher linkage are covered.
 */
export function computeInvoiceIntegrityHash(invoice: Invoice): string {
  const payload = JSON.stringify({
    version: 1,
    id: invoice.id,
    ownerId: invoice.ownerId,
    invoiceNumber: invoice.invoiceNumber,
    taxSerial: invoice.taxSerial || null,
    invoiceType: invoice.invoiceType,
    date: invoice.date,
    partyId: invoice.partyId,
    partyName: invoice.partyName,
    warehouse: invoice.warehouse,
    costCenterId: invoice.costCenterId || null,
    intermediaryId: invoice.intermediaryId || null,
    intermediaryName: invoice.intermediaryName || null,
    sourceInvoiceId: invoice.sourceInvoiceId || null,
    currencyCode: invoice.currencyCode ? String(invoice.currencyCode).trim().toUpperCase() : 'IRR',
    exchangeRate: canonicalOptionalDecimal(invoice.exchangeRate, 'نرخ ارز فاکتور'),
    foreignSubtotal: canonicalOptionalDecimal(invoice.foreignSubtotal, 'جمع جزء ارزی فاکتور'),
    foreignDiscount: canonicalOptionalDecimal(invoice.foreignDiscount, 'تخفیف ارزی فاکتور'),
    foreignVatAmount: canonicalOptionalDecimal(invoice.foreignVatAmount, 'مالیات ارزی فاکتور'),
    foreignGrandTotal: canonicalOptionalDecimal(invoice.foreignGrandTotal, 'جمع کل ارزی فاکتور'),
    subtotal: assertStrictIntegerIrr(invoice.subtotal, 'جمع جزء در مُهر فاکتور', false),
    discount: assertStrictIntegerIrr(invoice.discount, 'تخفیف در مُهر فاکتور', false),
    vatAmount: assertStrictIntegerIrr(invoice.vatAmount, 'مالیات در مُهر فاکتور', false),
    vatApplied: invoice.vatApplied ?? true,
    vatRateApplied: canonicalOptionalDecimal(invoice.vatRateApplied, 'نرخ مالیات اعمال‌شده'),
    fxDecimalsApplied: invoice.fxDecimalsApplied ?? null,
    grandTotal: assertStrictIntegerIrr(invoice.grandTotal, 'جمع کل در مُهر فاکتور', false),
    voucherId: invoice.voucherId || null,
    items: invoice.items.map((item) => ({
      productId: item.productId,
      sku: item.sku,
      productName: item.productName,
      unit: item.unit,
      quantity: canonicalOptionalDecimal(item.quantity, 'مقدار کالا'),
      secondaryUnit: item.secondaryUnit || null,
      kgPerCarton: canonicalOptionalDecimal(item.kgPerCarton, 'وزن هر کارتن'),
      cartonCount: canonicalOptionalDecimal(item.cartonCount, 'تعداد کارتن'),
      bobbinUnit: item.bobbinUnit || null,
      bobbinCount: canonicalOptionalDecimal(item.bobbinCount, 'تعداد بوبین'),
      lotNumber: item.lotNumber || null,
      unitPrice: assertStrictIntegerIrr(item.unitPrice, 'فی واحد در مُهر فاکتور', false),
      unitCostSnapshot: item.unitCostSnapshot === undefined ? null : assertStrictIntegerIrr(item.unitCostSnapshot, 'بهای تمام‌شده واحد در مُهر فاکتور', false),
      totalCostIrr: item.totalCostIrr === undefined ? null : assertStrictIntegerIrr(item.totalCostIrr, 'بهای تمام‌شده ردیف در مُهر فاکتور', false),
      discount: assertStrictIntegerIrr(item.discount, 'تخفیف ردیف در مُهر فاکتور', false),
      vatAmount: assertStrictIntegerIrr(item.vatAmount, 'مالیات ردیف در مُهر فاکتور', false),
      vatExemptSnapshot: item.vatExemptSnapshot ?? null,
      lineTotal: assertStrictIntegerIrr(item.lineTotal, 'جمع ردیف در مُهر فاکتور', false),
      foreignUnitPrice: canonicalOptionalDecimal(item.foreignUnitPrice, 'فی ارزی'),
      foreignDiscount: canonicalOptionalDecimal(item.foreignDiscount, 'تخفیف ارزی ردیف'),
      foreignVatAmount: canonicalOptionalDecimal(item.foreignVatAmount, 'مالیات ارزی ردیف'),
      foreignLineTotal: canonicalOptionalDecimal(item.foreignLineTotal, 'جمع ارزی ردیف'),
      consumedLayers: (item.consumedLayers || []).map((layer) => ({
        layerId: layer.layerId,
        qty: canonicalOptionalDecimal(layer.qty, 'مقدار لایه مصرف‌شده'),
        unitCostIrr: assertStrictIntegerIrr(layer.unitCostIrr, 'بهای واحد لایه مصرف‌شده', false),
        totalCostIrr: assertStrictIntegerIrr(layer.totalCostIrr, 'بهای کل لایه مصرف‌شده', false),
      })),
    })),
  });
  return 'iseal1_' + sha256HexSync(payload);
}

export function verifyInvoiceIntegrityHash(invoice: Invoice): boolean {
  if (!invoice.integrityHash || !invoice.integrityHash.startsWith('iseal1_')) return false;
  try {
    return computeInvoiceIntegrityHash(invoice) === invoice.integrityHash;
  } catch {
    return false;
  }
}

/**
 * Order-insensitive canonical fingerprint used to detect accidental duplicate vouchers on the same day.
 */
export function computeVoucherFingerprint(input: {
  date: string;
  voucherType: Voucher['voucherType'];
  lines: VoucherLine[];
}): string {
  const sortedLines = [...input.lines]
    .map(
      (l) =>
        `${String(l.accountCode).trim()}|${String(l.partyId || '').trim()}|${Math.round(Number(l.debit) || 0)}|${Math.round(Number(l.credit) || 0)}`
    )
    .sort()
    .join(';');
  const raw = `${String(input.date).trim()}|${input.voucherType}|${sortedLines}`;
  return `vfp_${fnv1aHex(raw, 0x811c9dc5)}${fnv1aHex(raw, 0x243f6a88)}`;
}

export interface VoucherValidationResult {
  valid: boolean;
  errors: string[];
  sanitizedLines: VoucherLine[];
  totalDebit: number;
  totalCredit: number;
  fiscalYear: string;
  fingerprint: string;
}

export function validateVoucherPayload(input: {
  payload: {
    date: string;
    description: string;
    voucherType: Voucher['voucherType'];
    referenceId?: string;
    reversalOfVoucherId?: string;
    lines: VoucherLine[];
  };
  accounts: Account[];
  parties?: Party[];
  existingVouchers?: Voucher[];
  closedFiscalYears?: string[];
  ignoreVoucherId?: string;
  allowDuplicate?: boolean;
  isReversal?: boolean;
}): VoucherValidationResult {
  const {
    payload,
    accounts,
    parties,
    existingVouchers = [],
    closedFiscalYears = [],
    ignoreVoucherId,
    allowDuplicate = false,
    isReversal = false,
  } = input;

  const errors: string[] = [];
  const accountMap = new Map(accounts.map((a) => [a.code, a]));
  const partySet = parties ? new Set(parties.map((p) => p.id)) : null;

  if (!isValidShamsiDate(payload.date)) {
    errors.push(`تاریخ سند («${payload.date}») فرمت شمسی معتبر (YYYY/MM/DD) ندارد.`);
  }
  const fiscalYear = extractFiscalYearFromDate(payload.date);
  if (fiscalYear && closedFiscalYears.includes(fiscalYear)) {
    errors.push(`سال مالی ${fiscalYear} بسته شده است و ثبت یا ویرایش سند در آن مجاز نیست.`);
  }

  if (!Array.isArray(payload.lines) || payload.lines.length < 2) {
    errors.push('سند حسابداری باید حداقل دارای ۲ آرتیکل (یک بدهکار و یک بستانکار) باشد.');
  } else if (payload.lines.length > MAX_VOUCHER_LINES) {
    errors.push(`تعداد آرتیکل‌های سند (${payload.lines.length}) بیش از سقف مجاز (${MAX_VOUCHER_LINES} ردیف) است.`);
  }

  const sanitizedLines: VoucherLine[] = [];
  let totalDebitBig = 0n;
  let totalCreditBig = 0n;

  (payload.lines || []).forEach((line, idx) => {
    const rowNum = idx + 1;
    const code = String(line.accountCode || '').trim();
    const acc = accountMap.get(code);
    if (!acc) {
      errors.push(`ردیف ${rowNum}: کد حساب «${code || 'خالی'}» در کدینگ حساب‌ها وجود ندارد.`);
    } else {
      if (acc.active === false) {
        errors.push(`ردیف ${rowNum}: حساب «${code} — ${acc.title}» غیرفعال است.`);
      }
      if (acc.level === 'group' || acc.level === 'kol') {
        errors.push(
          `ردیف ${rowNum}: ثبت سند روی حساب سطح ${acc.level === 'group' ? 'گروه' : 'کل'} («${code}») مجاز نیست؛ از حساب معین استفاده کنید.`
        );
      }
    }

    const debitProvided = line.debit !== undefined && line.debit !== null && (line.debit as unknown) !== '';
    const creditProvided = line.credit !== undefined && line.credit !== null && (line.credit as unknown) !== '';
    const debitIntOk = !debitProvided || isStrictSafeIntegerIrr(line.debit);
    const creditIntOk = !creditProvided || isStrictSafeIntegerIrr(line.credit);
    const rawD = debitProvided ? Number(line.debit) : 0;
    const rawC = creditProvided ? Number(line.credit) : 0;

    if (!debitIntOk || !creditIntOk) {
      errors.push(`ردیف ${rowNum}: مبالغ بدهکار و بستانکار باید عدد صحیح ریالی بدون اعشار باشند.`);
    } else if (!Number.isFinite(rawD) || !Number.isFinite(rawC) || rawD < 0 || rawC < 0) {
      errors.push(`ردیف ${rowNum}: مبالغ بدهکار و بستانکار نمی‌توانند منفی یا نامعتبر باشند.`);
    }

    const d = debitIntOk && rawD >= 0 ? rawD : 0;
    const c = creditIntOk && rawC >= 0 ? rawC : 0;
    if (debitIntOk && creditIntOk && rawD >= 0 && rawC >= 0) {
      if (d === 0 && c === 0) {
        errors.push(`ردیف ${rowNum}: آرتیکل بدون مبلغ (بدهکار = ۰ و بستانکار = ۰) مجاز نیست.`);
      }
      if (d > 0 && c > 0) {
        errors.push(`ردیف ${rowNum}: یک آرتیکل نمی‌تواند هم‌زمان بدهکار و بستانکار باشد.`);
      }
    }

    if (acc && accountRequiresParty(code, acc)) {
      if (!line.partyId || !String(line.partyId).trim()) {
        errors.push(`ردیف ${rowNum}: انتخاب طرف‌حساب (تفصیلی شخص) برای حساب «${code} — ${acc.title}» الزامی است.`);
      } else if (partySet && !partySet.has(line.partyId)) {
        errors.push(`ردیف ${rowNum}: طرف‌حساب انتخاب‌شده (${line.partyId}) در لیست اشخاص یافت نشد.`);
      }
    }

    totalDebitBig += BigInt(d);
    totalCreditBig += BigInt(c);
    sanitizedLines.push({
      ...line,
      accountCode: code,
      accountTitle: acc?.title || line.accountTitle,
      debit: d,
      credit: c,
    });
  });

  const debitOverflow = totalDebitBig > BigInt(Number.MAX_SAFE_INTEGER);
  const creditOverflow = totalCreditBig > BigInt(Number.MAX_SAFE_INTEGER);
  if (debitOverflow || creditOverflow) {
    errors.push(
      'جمع مبالغ سند حسابداری از سقف ایمن عدد صحیح جاوااسکریپت (MAX_SAFE_INTEGER) فراتر رفته است.'
    );
  }
  // Never silently clamp overflowing totals to Number.MAX_SAFE_INTEGER; fail closed with 0 when invalid.
  const totalDebit = debitOverflow ? 0 : assertSafeIrrNumber(totalDebitBig, 'جمع بدهکار سند');
  const totalCredit = creditOverflow ? 0 : assertSafeIrrNumber(totalCreditBig, 'جمع بستانکار سند');
  if (totalDebitBig <= 0n || totalCreditBig <= 0n) {
    errors.push('جمع مبالغ سند حسابداری باید بزرگ‌تر از صفر ریال باشد.');
  } else if (totalDebitBig !== totalCreditBig) {
    const diffBig = totalDebitBig >= totalCreditBig ? totalDebitBig - totalCreditBig : totalCreditBig - totalDebitBig;
    errors.push(
      `سند تراز نیست! جمع بدهکار (${totalDebitBig.toString()}) با جمع بستانکار (${totalCreditBig.toString()}) اختلاف ${diffBig.toString()} ریالی دارد.`
    );
  }

  // Duplicate referenceId check (e.g. two vouchers for one invoice)
  if (payload.referenceId && !isReversal && !payload.reversalOfVoucherId) {
    const dupRef = existingVouchers.find(
      (v) =>
        v.id !== ignoreVoucherId &&
        v.referenceId === payload.referenceId &&
        !v.reversalOfVoucherId
    );
    if (dupRef) {
      errors.push(
        `برای مرجع «${payload.referenceId}» قبلاً سند شماره #${dupRef.voucherNumber} ثبت شده است (جلوگیری از ثبت تکراری).`
      );
    }
  }

  const fingerprint = computeVoucherFingerprint({
    date: payload.date,
    voucherType: payload.voucherType,
    lines: sanitizedLines,
  });

  if (
    !allowDuplicate &&
    !isReversal &&
    !payload.reversalOfVoucherId &&
    payload.voucherType !== 'opening' &&
    payload.voucherType !== 'closing'
  ) {
    const dupSame = existingVouchers.find(
      (v) =>
        v.id !== ignoreVoucherId &&
        !v.reversalOfVoucherId &&
        computeVoucherFingerprint({
          date: v.date,
          voucherType: v.voucherType,
          lines: v.lines,
        }) === fingerprint
    );
    if (dupSame) {
      errors.push(
        `سند مشابهی دقیقاً با همین تاریخ و آرتیکل‌ها قبلاً با شماره #${dupSame.voucherNumber} ثبت شده است (جلوگیری از سند تکراری).`
      );
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    sanitizedLines,
    totalDebit,
    totalCredit,
    fiscalYear,
    fingerprint,
  };
}

// ============================================================================
// STAGE 5: CHEQUE LIFECYCLE STATE MACHINE (RECEIVABLE & PAYABLE)
// ============================================================================

export interface ChequeTransitionPlan {
  ok: boolean;
  error?: string;
  description: string;
  lines: VoucherLine[];
  targetPartyId?: string;
}

export function planChequeStatusTransition(input: {
  cheque: Cheque;
  newStatus: Cheque['status'];
  accounts: Account[];
  parties: Party[];
  bankAccountCode?: string;
  endorsePartyId?: string;
}): ChequeTransitionPlan {
  const { cheque, newStatus, accounts, parties, bankAccountCode = '10201', endorsePartyId } = input;
  if (cheque.status === newStatus) {
    return { ok: false, error: 'وضعیت جدید چک با وضعیت فعلی آن یکسان است.', description: '', lines: [] };
  }

  const bankAcc = accounts.find((a) => a.code === bankAccountCode);
  const bankTitle = bankAcc?.title || 'بانک ملت — حساب جاری شرکتی';
  const amount = Math.round(Number(cheque.amount) || 0);
  if (amount <= 0) {
    return { ok: false, error: 'مبلغ چک برای تغییر وضعیت نامعتبر است.', description: '', lines: [] };
  }

  if (cheque.direction === 'receivable') {
    if (cheque.status === 'cleared' || cheque.status === 'cancelled') {
      return {
        ok: false,
        error: `چک دریافتنی با وضعیت نهایی «${cheque.status === 'cleared' ? 'پاس‌شده' : 'ابطال‌شده'}» قابل تغییر وضعیت نیست.`,
        description: '',
        lines: [],
      };
    }

    if (newStatus === 'deposited') {
      if (cheque.status !== 'in_box') {
        return {
          ok: false,
          error: 'فقط چک دریافتنی «در صندوق» می‌تواند به حساب بانکی واگذار شود.',
          description: '',
          lines: [],
        };
      }
      return {
        ok: true,
        description: `واگذاری چک صیادی ${cheque.sayadiId} به بانک جهت وصول`,
        lines: [
          {
            accountCode: '10302',
            accountTitle: 'اسناد دریافتنی در جریان وصول',
            partyId: cheque.partyId,
            partyName: cheque.partyName,
            description: `واگذاری چک ${cheque.serial} به ${bankTitle}`,
            debit: amount,
            credit: 0,
          },
          {
            accountCode: '10301',
            accountTitle: 'اسناد دریافتنی نزد صندوق',
            partyId: cheque.partyId,
            partyName: cheque.partyName,
            description: `خروج چک ${cheque.serial} از صندوق`,
            debit: 0,
            credit: amount,
          },
        ],
      };
    }

    if (newStatus === 'in_box') {
      if (cheque.status === 'deposited') {
        return {
          ok: true,
          description: `استرداد چک صیادی ${cheque.sayadiId} از جریان وصول به صندوق`,
          lines: [
            {
              accountCode: '10301',
              accountTitle: 'اسناد دریافتنی نزد صندوق',
              partyId: cheque.partyId,
              partyName: cheque.partyName,
              description: `بازگشت چک ${cheque.serial} از بانک به صندوق`,
              debit: amount,
              credit: 0,
            },
            {
              accountCode: '10302',
              accountTitle: 'اسناد دریافتنی در جریان وصول',
              partyId: cheque.partyId,
              partyName: cheque.partyName,
              description: `خروج از جریان وصول چک ${cheque.serial}`,
              debit: 0,
              credit: amount,
            },
          ],
        };
      }
      if (cheque.status === 'bounced') {
        return {
          ok: true,
          description: `عودت چک برگشتی ${cheque.sayadiId} به صندوق جهت پیگیری مجدد`,
          lines: [
            {
              accountCode: '10301',
              accountTitle: 'اسناد دریافتنی نزد صندوق',
              partyId: cheque.partyId,
              partyName: cheque.partyName,
              description: `دریافت مجدد چک ${cheque.serial}`,
              debit: amount,
              credit: 0,
            },
            {
              accountCode: '10401',
              accountTitle: 'بدهکاران تجاری و مشتریان',
              partyId: cheque.partyId,
              partyName: cheque.partyName,
              description: `تعدیل بدهکاری مشتری بابت چک ${cheque.serial}`,
              debit: 0,
              credit: amount,
            },
          ],
        };
      }
      return {
        ok: false,
        error: 'بازگردانی این چک دریافتنی به صندوق از وضعیت فعلی مجاز نیست.',
        description: '',
        lines: [],
      };
    }

    if (newStatus === 'cleared') {
      if (cheque.status === 'endorsed') {
        // Endorsed cheque cleared directly at third party's bank: no cash enters our bank
        return {
          ok: true,
          description: `تأیید پاس شدن چک خرج‌شده ${cheque.sayadiId} نزد دارنده ثالث`,
          lines: [],
        };
      }
      if (cheque.status === 'bounced') {
        return {
          ok: true,
          description: `وصول نقدی/بانکی چک برگشتی ${cheque.sayadiId} — ${cheque.partyName}`,
          lines: [
            {
              accountCode: bankAccountCode,
              accountTitle: bankTitle,
              description: `واریز وجه چک برگشتی ${cheque.serial}`,
              debit: amount,
              credit: 0,
            },
            {
              accountCode: '10401',
              accountTitle: 'بدهکاران تجاری و مشتریان',
              partyId: cheque.partyId,
              partyName: cheque.partyName,
              description: `تسویه بدهی چک برگشتی ${cheque.serial}`,
              debit: 0,
              credit: amount,
            },
          ],
        };
      }
      const creditAcc = cheque.status === 'deposited' ? '10302' : '10301';
      const creditTitle =
        cheque.status === 'deposited' ? 'اسناد دریافتنی در جریان وصول' : 'اسناد دریافتنی نزد صندوق';
      return {
        ok: true,
        description: `وصول (پاس شدن) چک دریافتنی ${cheque.sayadiId} — ${cheque.partyName}`,
        lines: [
          {
            accountCode: bankAccountCode,
            accountTitle: bankTitle,
            description: `واریز وجه چک ${cheque.serial}`,
            debit: amount,
            credit: 0,
          },
          {
            accountCode: creditAcc,
            accountTitle: creditTitle,
            partyId: cheque.partyId,
            partyName: cheque.partyName,
            description: `بستن سند دریافتنی چک ${cheque.serial}`,
            debit: 0,
            credit: amount,
          },
        ],
      };
    }

    if (newStatus === 'endorsed') {
      if (cheque.status !== 'in_box') {
        return {
          ok: false,
          error: 'فقط چک دریافتنی «در صندوق» می‌تواند به تأمین‌کننده خرج (واگذار) شود.',
          description: '',
          lines: [],
        };
      }
      const targetParty =
        parties.find((p) => p.id === endorsePartyId) ||
        parties.find((p) => p.partyType === 'vendor' || p.partyType === 'both');
      if (!targetParty) {
        return {
          ok: false,
          error: 'برای خرج کردن چک، انتخاب طرف‌حساب مقصد (تأمین‌کننده) الزامی است.',
          description: '',
          lines: [],
        };
      }
      return {
        ok: true,
        targetPartyId: targetParty.id,
        description: `خرج کردن چک ${cheque.sayadiId} در وجه ${targetParty.name}`,
        lines: [
          {
            accountCode: '30101',
            accountTitle: 'بستانکاران و تأمین‌کنندگان',
            partyId: targetParty.id,
            partyName: targetParty.name,
            description: `تسویه بدهی با خرج چک ${cheque.serial}`,
            debit: amount,
            credit: 0,
          },
          {
            accountCode: '10301',
            accountTitle: 'اسناد دریافتنی نزد صندوق',
            partyId: cheque.partyId,
            partyName: cheque.partyName,
            description: `خروج چک خرج‌شده ${cheque.serial} از صندوق`,
            debit: 0,
            credit: amount,
          },
        ],
      };
    }

    if (newStatus === 'bounced' || newStatus === 'cancelled') {
      if (cheque.status === 'endorsed') {
        if (newStatus === 'cancelled') {
          return {
            ok: false,
            error: 'چک خرج‌شده را نمی‌توان مستقیم ابطال کرد؛ ابتدا وضعیت برگشت آن را ثبت کنید.',
            description: '',
            lines: [],
          };
        }
        const endorsedTarget =
          parties.find((p) => p.id === endorsePartyId) ||
          parties.find((p) => p.partyType === 'vendor' || p.partyType === 'both');
        if (!endorsedTarget) {
          return {
            ok: false,
            error: 'برای برگشت چک خرج‌شده، تعیین تأمین‌کننده دارنده چک الزامی است.',
            description: '',
            lines: [],
          };
        }
        return {
          ok: true,
          description: `برگشت چک خرج‌شده ${cheque.sayadiId} (رجوع به صادرکننده ${cheque.partyName})`,
          lines: [
            {
              accountCode: '10401',
              accountTitle: 'بدهکاران تجاری و مشتریان',
              partyId: cheque.partyId,
              partyName: cheque.partyName,
              description: `بدهکارسازی صادرکننده بابت برگشت چک خرج‌شده ${cheque.serial}`,
              debit: amount,
              credit: 0,
            },
            {
              accountCode: '30101',
              accountTitle: 'بستانکاران و تأمین‌کنندگان',
              partyId: endorsedTarget.id,
              partyName: endorsedTarget.name,
              description: `بستانکارسازی دارنده چک بابت برگشت چک ${cheque.serial}`,
              debit: 0,
              credit: amount,
            },
          ],
        };
      }
      const creditAcc = cheque.status === 'deposited' ? '10302' : '10301';
      const creditTitle =
        cheque.status === 'deposited' ? 'اسناد دریافتنی در جریان وصول' : 'اسناد دریافتنی نزد صندوق';
      return {
        ok: true,
        description: `${newStatus === 'bounced' ? 'برگشت (واخواست)' : 'ابطال'} چک دریافتنی ${cheque.sayadiId} — ${cheque.partyName}`,
        lines: [
          {
            accountCode: '10401',
            accountTitle: 'بدهکاران تجاری و مشتریان',
            partyId: cheque.partyId,
            partyName: cheque.partyName,
            description: `بازگشت بدهی مشتری بابت چک ${cheque.serial}`,
            debit: amount,
            credit: 0,
          },
          {
            accountCode: creditAcc,
            accountTitle: creditTitle,
            partyId: cheque.partyId,
            partyName: cheque.partyName,
            description: `خروج چک ${cheque.serial}`,
            debit: 0,
            credit: amount,
          },
        ],
      };
    }

    return { ok: false, error: 'تغییر وضعیت درخواستی برای چک دریافتنی مجاز نیست.', description: '', lines: [] };
  }

  // ---- PAYABLE CHEQUES ----
  if (cheque.status === 'cleared' || cheque.status === 'cancelled') {
    return {
      ok: false,
      error: `چک پرداختنی با وضعیت نهایی «${cheque.status === 'cleared' ? 'پاس‌شده' : 'ابطال‌شده'}» قابل تغییر وضعیت نیست.`,
      description: '',
      lines: [],
    };
  }
  if (newStatus === 'deposited' || newStatus === 'endorsed') {
    return {
      ok: false,
      error: 'چک پرداختنی صادره شرکت قابل واگذاری به وصول یا خرج کردن نیست.',
      description: '',
      lines: [],
    };
  }
  if (newStatus === 'cleared') {
    if (cheque.status === 'bounced') {
      // Already moved from 30201 back to 30101 on bounce — debit 30101 now so 30201 is NEVER double-debited!
      return {
        ok: true,
        description: `پرداخت و رفع سوءاثر چک پرداختنی برگشتی ${cheque.sayadiId} — ${cheque.partyName}`,
        lines: [
          {
            accountCode: '30101',
            accountTitle: 'بستانکاران و تأمین‌کنندگان',
            partyId: cheque.partyId,
            partyName: cheque.partyName,
            description: `تسویه بدهی چک برگشتی ${cheque.serial}`,
            debit: amount,
            credit: 0,
          },
          {
            accountCode: bankAccountCode,
            accountTitle: bankTitle,
            description: `برداشت بانکی رفع سوءاثر چک ${cheque.serial}`,
            debit: 0,
            credit: amount,
          },
        ],
      };
    }
    return {
      ok: true,
      description: `پاس شدن چک پرداختنی ${cheque.sayadiId} در وجه ${cheque.partyName}`,
      lines: [
        {
          accountCode: '30201',
          accountTitle: 'اسناد پرداختنی تجاری (چک‌های صادره)',
          partyId: cheque.partyId,
          partyName: cheque.partyName,
          description: `تسویه چک صادره ${cheque.serial}`,
          debit: amount,
          credit: 0,
        },
        {
          accountCode: bankAccountCode,
          accountTitle: bankTitle,
          description: `برداشت از حساب بابت چک ${cheque.serial}`,
          debit: 0,
          credit: amount,
        },
      ],
    };
  }
  if (newStatus === 'bounced' || newStatus === 'cancelled') {
    if (cheque.status !== 'in_box') {
      return {
        ok: false,
        error: 'فقط چک پرداختنی جاری (در جریان) می‌تواند برگشت یا ابطال شود.',
        description: '',
        lines: [],
      };
    }
    return {
      ok: true,
      description: `${newStatus === 'bounced' ? 'برگشت خوردن' : 'ابطال'} چک پرداختنی ${cheque.sayadiId} — ${cheque.partyName}`,
      lines: [
        {
          accountCode: '30201',
          accountTitle: 'اسناد پرداختنی تجاری (چک‌های صادره)',
          partyId: cheque.partyId,
          partyName: cheque.partyName,
          description: `حذف سند پرداختنی چک ${cheque.serial}`,
          debit: amount,
          credit: 0,
        },
        {
          accountCode: '30101',
          accountTitle: 'بستانکاران و تأمین‌کنندگان',
          partyId: cheque.partyId,
          partyName: cheque.partyName,
          description: `بازگشت بدهی به ${cheque.partyName} بابت چک ${cheque.serial}`,
          debit: 0,
          credit: amount,
        },
      ],
    };
  }

  return { ok: false, error: 'تغییر وضعیت درخواستی برای چک پرداختنی مجاز نیست.', description: '', lines: [] };
}

// ============================================================================
// STAGE 6: GENERAL JOURNAL, CASH FLOW STATEMENT, VAT & COGS REPORTS
// ============================================================================

export interface GeneralJournalRow {
  voucherId: string;
  voucherNumber: number;
  date: string;
  voucherType: Voucher['voucherType'];
  accountCode: string;
  accountTitle: string;
  partyName?: string;
  description: string;
  debit: number;
  credit: number;
}

export function computeGeneralJournal(
  vouchers: Voucher[],
  options?: LedgerFilterOptions
): GeneralJournalRow[] {
  const scoped = filterVouchersForReport(vouchers, options);
  const sorted = [...scoped].sort((a, b) => {
    const dc = a.date.localeCompare(b.date);
    return dc !== 0 ? dc : a.voucherNumber - b.voucherNumber;
  });
  const rows: GeneralJournalRow[] = [];
  for (const v of sorted) {
    for (const l of v.lines) {
      rows.push({
        voucherId: v.id,
        voucherNumber: v.voucherNumber,
        date: v.date,
        voucherType: v.voucherType,
        accountCode: l.accountCode,
        accountTitle: l.accountTitle,
        partyName: l.partyName,
        description: l.description || v.description,
        debit: toExactIrr(l.debit ?? 0),
        credit: toExactIrr(l.credit ?? 0),
      });
    }
  }
  return rows;
}

export type CashFlowActivity = 'operating' | 'investing' | 'financing';

export interface CashFlowLine {
  voucherId: string;
  voucherNumber: number;
  date: string;
  activity: CashFlowActivity;
  counterpartCode: string;
  counterpartTitle: string;
  description: string;
  amount: number; // + inflow, - outflow
}

export interface CashFlowStatementSummary {
  openingCash: number;
  operatingInflows: number;
  operatingOutflows: number;
  netOperating: number;
  investingInflows: number;
  investingOutflows: number;
  netInvesting: number;
  financingInflows: number;
  financingOutflows: number;
  netFinancing: number;
  netCashChange: number;
  closingCash: number;
  glClosingCash: number;
  isReconciled: boolean;
  lines: CashFlowLine[];
}

function isCashOrBankAccount(code: string): boolean {
  return code.startsWith('101') || code.startsWith('102');
}

function classifyCashCounterpartActivity(code: string): CashFlowActivity {
  if (code.startsWith('2')) return 'investing'; // Fixed / non-current assets
  if (code.startsWith('4') || code.startsWith('5')) return 'financing'; // Long-term debt & equity
  return 'operating';
}

/**
 * Direct-Method Cash Flow Statement (Iranian Accounting Standard 2 / IAS 7).
 * Strictly guarantees: openingCash + netOperating + netInvesting + netFinancing === closingCash === GL(101*+102*).
 * Internal cash↔bank transfers net to 0 and do not distort operating cash flows.
 */
export function computeCashFlowStatement(
  accounts: Account[],
  vouchers: Voucher[],
  options?: LedgerFilterOptions
): CashFlowStatementSummary {
  const accountMap = new Map(accounts.map((a) => [a.code, a]));
  const scoped = filterVouchersForReport(vouchers, options);

  let openingCashBig = 0n;
  let glClosingCashBig = 0n;
  let operatingInflowsBig = 0n;
  let operatingOutflowsBig = 0n;
  let investingInflowsBig = 0n;
  let investingOutflowsBig = 0n;
  let financingInflowsBig = 0n;
  let financingOutflowsBig = 0n;
  const lines: CashFlowLine[] = [];

  for (const v of scoped) {
    let voucherCashNetBig = 0n;
    for (const l of v.lines) {
      if (isCashOrBankAccount(l.accountCode)) {
        const netBig = toExactIrrBigInt(l.debit ?? 0) - toExactIrrBigInt(l.credit ?? 0);
        voucherCashNetBig += netBig;
        glClosingCashBig += netBig;
      }
    }

    if (v.voucherType === 'opening') {
      openingCashBig += voucherCashNetBig;
      continue;
    }

    // Skip vouchers with 0 net cash impact (including pure cash↔bank transfers!)
    if (voucherCashNetBig === 0n) continue;

    // Identify non-cash counterpart lines on the opposite side of cash movement
    const isInflow = voucherCashNetBig > 0n;
    const absVoucherCashBig = voucherCashNetBig < 0n ? -voucherCashNetBig : voucherCashNetBig;
    const counterparts = v.lines
      .filter((l) => !isCashOrBankAccount(l.accountCode))
      .map((l) => {
        const weightBig = isInflow ? toExactIrrBigInt(l.credit ?? 0) : toExactIrrBigInt(l.debit ?? 0);
        return { line: l, weightBig };
      })
      .filter((c) => c.weightBig > 0n);

    const totalWeightBig = counterparts.reduce((s, c) => s + c.weightBig, 0n);

    if (counterparts.length === 0 || totalWeightBig <= 0n) {
      // Fallback: assign directly to operating
      if (isInflow) operatingInflowsBig += absVoucherCashBig;
      else operatingOutflowsBig += absVoucherCashBig;
      lines.push({
        voucherId: v.id,
        voucherNumber: v.voucherNumber,
        date: v.date,
        activity: 'operating',
        counterpartCode: '10101',
        counterpartTitle: 'جریان نقدی عملیاتی',
        description: v.description,
        amount: assertSafeIrrNumber(voucherCashNetBig, 'computeCashFlowStatement.line'),
      });
      continue;
    }

    // Allocate exact integer Rial cash flow across counterparts (exact residual on last line)
    let remainingCashBig = absVoucherCashBig;
    for (let i = 0; i < counterparts.length; i++) {
      const { line, weightBig } = counterparts[i];
      const isLast = i === counterparts.length - 1;
      const rawPortionBig = isLast
        ? remainingCashBig
        : (absVoucherCashBig * weightBig + totalWeightBig / 2n) / totalWeightBig;
      const portionBig = rawPortionBig > remainingCashBig ? remainingCashBig : rawPortionBig;
      remainingCashBig -= portionBig;
      if (portionBig === 0n) continue;

      const signedAmountBig = isInflow ? portionBig : -portionBig;
      const activity = classifyCashCounterpartActivity(line.accountCode);
      if (activity === 'operating') {
        if (isInflow) operatingInflowsBig += portionBig;
        else operatingOutflowsBig += portionBig;
      } else if (activity === 'investing') {
        if (isInflow) investingInflowsBig += portionBig;
        else investingOutflowsBig += portionBig;
      } else {
        if (isInflow) financingInflowsBig += portionBig;
        else financingOutflowsBig += portionBig;
      }

      lines.push({
        voucherId: v.id,
        voucherNumber: v.voucherNumber,
        date: v.date,
        activity,
        counterpartCode: line.accountCode,
        counterpartTitle: accountMap.get(line.accountCode)?.title || line.accountTitle,
        description: line.description || v.description,
        amount: assertSafeIrrNumber(signedAmountBig, 'computeCashFlowStatement.line'),
      });
    }
  }

  const netOperatingBig = operatingInflowsBig - operatingOutflowsBig;
  const netInvestingBig = investingInflowsBig - investingOutflowsBig;
  const netFinancingBig = financingInflowsBig - financingOutflowsBig;
  const netCashChangeBig = netOperatingBig + netInvestingBig + netFinancingBig;
  const closingCashBig = openingCashBig + netCashChangeBig;

  const openingCash = assertSafeIrrNumber(openingCashBig, 'computeCashFlowStatement.openingCash');
  const operatingInflows = assertSafeIrrNumber(operatingInflowsBig, 'computeCashFlowStatement.operatingInflows');
  const operatingOutflows = assertSafeIrrNumber(operatingOutflowsBig, 'computeCashFlowStatement.operatingOutflows');
  const netOperating = assertSafeIrrNumber(netOperatingBig, 'computeCashFlowStatement.netOperating');
  const investingInflows = assertSafeIrrNumber(investingInflowsBig, 'computeCashFlowStatement.investingInflows');
  const investingOutflows = assertSafeIrrNumber(investingOutflowsBig, 'computeCashFlowStatement.investingOutflows');
  const netInvesting = assertSafeIrrNumber(netInvestingBig, 'computeCashFlowStatement.netInvesting');
  const financingInflows = assertSafeIrrNumber(financingInflowsBig, 'computeCashFlowStatement.financingInflows');
  const financingOutflows = assertSafeIrrNumber(financingOutflowsBig, 'computeCashFlowStatement.financingOutflows');
  const netFinancing = assertSafeIrrNumber(netFinancingBig, 'computeCashFlowStatement.netFinancing');
  const netCashChange = assertSafeIrrNumber(netCashChangeBig, 'computeCashFlowStatement.netCashChange');
  const closingCash = assertSafeIrrNumber(closingCashBig, 'computeCashFlowStatement.closingCash');
  const glClosingCash = assertSafeIrrNumber(glClosingCashBig, 'computeCashFlowStatement.glClosingCash');

  return {
    openingCash,
    operatingInflows,
    operatingOutflows,
    netOperating,
    investingInflows,
    investingOutflows,
    netInvesting,
    financingInflows,
    financingOutflows,
    netFinancing,
    netCashChange,
    closingCash,
    glClosingCash,
    isReconciled: closingCash === glClosingCash,
    lines,
  };
}

export interface VatSummaryReport {
  fiscalYear?: string;
  salesNet: number;
  salesReturnsNet: number;
  salesVat: number;
  purchasesNet: number;
  purchaseReturnsNet: number;
  purchasesVat: number;
  netVatPayable: number; // + payable to tax org, - refundable credit
  glSalesVat: number;
  glPurchasesVat: number;
  isReconciled: boolean;
}

export function computeVatSummaryReport(
  invoices: Invoice[],
  trialBalance: TrialBalanceRow[],
  fiscalYear?: string
): VatSummaryReport {
  const fyPrefix = fiscalYear ? `${String(fiscalYear).trim()}/` : '';
  const active = invoices.filter(
    (i) =>
      i.status !== 'cancelled' &&
      i.invoiceType !== 'proforma' &&
      (!fyPrefix || (typeof i.date === 'string' && i.date.startsWith(fyPrefix)))
  );

  let salesNetBig = 0n;
  let salesReturnsNetBig = 0n;
  let salesVatBig = 0n;
  let purchasesNetBig = 0n;
  let purchaseReturnsNetBig = 0n;
  let purchasesVatBig = 0n;

  for (const inv of active) {
    const rawNetBig = toExactIrrBigInt(inv.subtotal ?? 0) - toExactIrrBigInt(inv.discount ?? 0);
    const netBig = rawNetBig > 0n ? rawNetBig : 0n;
    const vatBig = toExactIrrBigInt(inv.vatAmount ?? 0);
    if (inv.invoiceType === 'sale') {
      salesNetBig += netBig;
      salesVatBig += vatBig;
    } else if (inv.invoiceType === 'sale_return') {
      salesReturnsNetBig += netBig;
      salesVatBig -= vatBig;
    } else if (inv.invoiceType === 'purchase') {
      purchasesNetBig += netBig;
      purchasesVatBig += vatBig;
    } else if (inv.invoiceType === 'purchase_return') {
      purchaseReturnsNetBig += netBig;
      purchasesVatBig -= vatBig;
    }
  }

  const salesNet = assertSafeIrrNumber(salesNetBig, 'computeVatSummaryReport.salesNet');
  const salesReturnsNet = assertSafeIrrNumber(salesReturnsNetBig, 'computeVatSummaryReport.salesReturnsNet');
  const salesVat = assertSafeIrrNumber(salesVatBig, 'computeVatSummaryReport.salesVat');
  const purchasesNet = assertSafeIrrNumber(purchasesNetBig, 'computeVatSummaryReport.purchasesNet');
  const purchaseReturnsNet = assertSafeIrrNumber(purchaseReturnsNetBig, 'computeVatSummaryReport.purchaseReturnsNet');
  const purchasesVat = assertSafeIrrNumber(purchasesVatBig, 'computeVatSummaryReport.purchasesVat');
  const netVatPayable = assertSafeIrrNumber(salesVatBig - purchasesVatBig, 'computeVatSummaryReport.netVatPayable');

  const gl30301 = trialBalance.find((r) => r.accountCode === '30301');
  const gl30302 = trialBalance.find((r) => r.accountCode === '30302');
  const glSalesVat = gl30301 ? subIrr(toExactIrr(gl30301.balanceCredit), toExactIrr(gl30301.balanceDebit)) : 0;
  const glPurchasesVat = gl30302 ? subIrr(toExactIrr(gl30302.balanceDebit), toExactIrr(gl30302.balanceCredit)) : 0;

  return {
    fiscalYear,
    salesNet,
    salesReturnsNet,
    salesVat,
    purchasesNet,
    purchaseReturnsNet,
    purchasesVat,
    netVatPayable,
    glSalesVat,
    glPurchasesVat,
    isReconciled:
      Math.abs(subIrr(salesVat, glSalesVat)) < 10 &&
      Math.abs(subIrr(purchasesVat, glPurchasesVat)) < 10,
  };
}

// ============================================================================
// STAGE 7: FISCAL YEAR CLOSING & NEXT-YEAR OPENING BALANCE CARRY-FORWARD
// ============================================================================

export interface YearEndClosingPlan {
  closingVoucher: Voucher;
  nextYearOpeningVoucher: Voucher;
  netProfit: number;
  closedFiscalYear: string;
  nextFiscalYear: string;
}

export function planYearEndClosing(input: {
  accounts: Account[];
  vouchers: Voucher[];
  fiscalYear: string;
  nextVoucherNumber: number;
  ownerId: string;
  deviceId: string;
  closedFiscalYears?: string[];
  allowWithDrafts?: boolean;
}): YearEndClosingPlan {
  const {
    accounts,
    vouchers,
    fiscalYear,
    nextVoucherNumber,
    ownerId,
    deviceId,
    closedFiscalYears = [],
    allowWithDrafts = false,
  } = input;

  const fy = String(fiscalYear || '').trim();
  if (!/^\d{4}$/.test(fy)) {
    throw new Error('سال مالی انتخاب‌شده جهت بستن حساب‌ها نامعتبر است.');
  }
  if (closedFiscalYears.includes(fy)) {
    throw new Error(`سال مالی ${fy} قبلاً بسته و قفل شده است.`);
  }

  const fyVouchers = vouchers.filter((v) => v.date.startsWith(`${fy}/`));
  if (fyVouchers.some((v) => v.voucherType === 'closing' && v.status === 'permanent')) {
    throw new Error(`سند اختتامیه سال مالی ${fy} قبلاً صادر شده است.`);
  }
  if (!allowWithDrafts) {
    const draftCount = fyVouchers.filter((v) => v.status === 'draft').length;
    if (draftCount > 0) {
      throw new Error(
        `امکان بستن سال مالی ${fy} وجود ندارد: ${draftCount} سند موقت (Draft) هنوز دائم نشده است.`
      );
    }
  }

  const tb = computeTrialBalance(accounts, vouchers, {
    includeDrafts: false,
    fiscalYear: fy,
    excludeClosing: true,
  });

  const closingLines: VoucherLine[] = [];
  let totalClosingDebit = 0;
  let totalClosingCredit = 0;

  for (const row of tb) {
    if (row.category === 'revenue' || row.category === 'cogs' || row.category === 'expense') {
      if (row.balanceCredit > 0) {
        closingLines.push({
          accountCode: row.accountCode,
          accountTitle: row.accountTitle,
          description: `بستن حساب موقت سال مالی ${fy}`,
          debit: row.balanceCredit,
          credit: 0,
        });
        totalClosingDebit += row.balanceCredit;
      } else if (row.balanceDebit > 0) {
        closingLines.push({
          accountCode: row.accountCode,
          accountTitle: row.accountTitle,
          description: `بستن حساب موقت سال مالی ${fy}`,
          debit: 0,
          credit: row.balanceDebit,
        });
        totalClosingCredit += row.balanceDebit;
      }
    }
  }

  const netProfit = totalClosingDebit - totalClosingCredit;
  if (closingLines.length === 0) {
    throw new Error(`هیچ حساب موقت (درآمد/هزینه) با مانده باز در سال مالی ${fy} یافت نشد.`);
  }

  if (netProfit > 0) {
    closingLines.push({
      accountCode: '50201',
      accountTitle: 'سود (زیان) انباشته',
      description: `انتقال سود خالص سال مالی ${fy} به سود انباشته`,
      debit: 0,
      credit: netProfit,
    });
  } else if (netProfit < 0) {
    closingLines.push({
      accountCode: '50201',
      accountTitle: 'سود (زیان) انباشته',
      description: `انتقال زیان خالص سال مالی ${fy} به سود (زیان) انباشته`,
      debit: Math.abs(netProfit),
      credit: 0,
    });
  }

  const closeTotalD = closingLines.reduce((s, l) => s + l.debit, 0);
  const closeTotalC = closingLines.reduce((s, l) => s + l.credit, 0);
  if (closeTotalD !== closeTotalC) {
    throw new Error('خطای داخلی در تراز سند اختتامیه.');
  }

  const baseClosingVoucher: Voucher = {
    id: `vch_close_${fy}_${Date.now()}`,
    ownerId,
    voucherNumber: nextVoucherNumber,
    date: getFiscalYearEndShamsiDate(fy),
    fiscalYear: fy,
    description: `سند اختتامیه و بستن حساب‌های موقت سال مالی ${fy}`,
    voucherType: 'closing',
    status: 'permanent',
    totalDebit: closeTotalD,
    totalCredit: closeTotalC,
    lines: closingLines,
    _version: 1,
    updatedByDevice: deviceId,
  };
  const closingVoucher: Voucher = {
    ...baseClosingVoucher,
    integrityHash: computeVoucherIntegrityHash(baseClosingVoucher),
  };

  // Build balanced Next-Year Opening Balance Voucher preserving per-party AR/AP/Cheque subledgers!
  const nextFiscalYear = String(Number(fy) + 1);
  const postClosingVouchers = [...vouchers, closingVoucher];
  const postClosingTb = computeTrialBalance(accounts, postClosingVouchers, {
    includeDrafts: false,
    fiscalYear: fy,
  });

  // Compute per-party balances for party-required permanent accounts (104*, 301*, 103*, 302*)
  const partySubBuckets = new Map<
    string,
    Map<string, { partyName: string; net: number }>
  >();
  const officialClosedVouchers = filterVouchersForReport(postClosingVouchers, {
    includeDrafts: false,
    fiscalYear: fy,
  });
  for (const v of officialClosedVouchers) {
    for (const l of v.lines) {
      if (!accountRequiresParty(l.accountCode)) continue;
      const partyKey = l.partyId || '__unassigned__';
      const byParty = partySubBuckets.get(l.accountCode) || new Map();
      const prev = byParty.get(partyKey) || { partyName: l.partyName || '', net: 0 };
      prev.net += (Number(l.debit) || 0) - (Number(l.credit) || 0);
      if (l.partyName && !prev.partyName) prev.partyName = l.partyName;
      byParty.set(partyKey, prev);
      partySubBuckets.set(l.accountCode, byParty);
    }
  }

  const openingLines: VoucherLine[] = [];
  for (const row of postClosingTb) {
    if (row.category !== 'asset' && row.category !== 'liability' && row.category !== 'equity') continue;
    if (row.balanceDebit === 0 && row.balanceCredit === 0) continue;

    if (accountRequiresParty(row.accountCode) && partySubBuckets.has(row.accountCode)) {
      const byParty = partySubBuckets.get(row.accountCode)!;
      for (const [partyKey, info] of byParty.entries()) {
        if (info.net === 0) continue;
        openingLines.push({
          accountCode: row.accountCode,
          accountTitle: row.accountTitle,
          ...(partyKey !== '__unassigned__' ? { partyId: partyKey, partyName: info.partyName } : {}),
          description: `نقل مانده افتتاحیه از سال مالی ${fy}`,
          debit: info.net > 0 ? info.net : 0,
          credit: info.net < 0 ? Math.abs(info.net) : 0,
        });
      }
    } else {
      openingLines.push({
        accountCode: row.accountCode,
        accountTitle: row.accountTitle,
        description: `نقل مانده افتتاحیه از سال مالی ${fy}`,
        debit: row.balanceDebit,
        credit: row.balanceCredit,
      });
    }
  }

  const openTotalD = openingLines.reduce((s, l) => s + l.debit, 0);
  const openTotalC = openingLines.reduce((s, l) => s + l.credit, 0);
  if (openTotalD !== openTotalC) {
    throw new Error(
      `خطای تراز سند افتتاحیه سال ${nextFiscalYear} (بدهکار: ${openTotalD} / بستانکار: ${openTotalC}).`
    );
  }

  const baseOpeningVoucher: Voucher = {
    id: `vch_open_${nextFiscalYear}_${Date.now()}`,
    ownerId,
    voucherNumber: 1,
    date: `${nextFiscalYear}/01/01`,
    fiscalYear: nextFiscalYear,
    description: `سند افتتاحیه سال مالی ${nextFiscalYear} (نقل مانده از سال ${fy})`,
    voucherType: 'opening',
    status: 'permanent',
    totalDebit: openTotalD,
    totalCredit: openTotalC,
    lines: openingLines,
    _version: 1,
    updatedByDevice: deviceId,
  };
  const nextYearOpeningVoucher: Voucher = {
    ...baseOpeningVoucher,
    integrityHash: computeVoucherIntegrityHash(baseOpeningVoucher),
  };

  return {
    closingVoucher,
    nextYearOpeningVoucher,
    netProfit,
    closedFiscalYear: fy,
    nextFiscalYear,
  };
}

// ============================================================================
// STAGE 8: COMPLETE DOCUMENT LIFECYCLE PLANNERS (PROFORMA -> SALE, CANCELLATION, STOCKTAKE)
// ============================================================================

export interface ProformaConversionInput {
  proforma: Invoice;
  conversionDate: string;
  products: Product[];
  parties: Party[];
  existingInvoices: Invoice[];
  existingVouchers: Voucher[];
  costingMethod?: InventoryCostingMethod;
  allowNegativeStock?: boolean;
  closedFiscalYears?: string[];
  ownerId: string;
  voucherId: string;
  nextVoucherNumber: number;
  chequeId?: string;
  deviceId?: string;
  partyBalances?: Map<string, number>;
  fxDecimals?: number;
  vatRate?: number;
}

/**
 * Atomically plans converting a Proforma invoice into a finalized Sale invoice.
 * Reuses `planAtomicInvoiceCommit` so FIFO/MWA `costLayers`, `inventoryValueIrr`,
 * Sayadi receivable cheques (`paidCheque > 0`), fiscal-year locks, and sealed
 * double-entry vouchers stay 100% synchronized with GL 10501 / 70101 / 10301.
 */
export function planProformaToSaleConversion(input: ProformaConversionInput): AtomicInvoicePlanResult {
  const {
    proforma,
    conversionDate,
    products,
    parties,
    existingInvoices,
    existingVouchers,
    costingMethod = 'fifo',
    allowNegativeStock = false,
    closedFiscalYears = [],
    ownerId,
    voucherId,
    nextVoucherNumber,
    chequeId,
    deviceId = 'local_device',
    partyBalances,
    fxDecimals,
    vatRate,
  } = input;

  if (proforma.invoiceType !== 'proforma') {
    throw new Error('فقط اسناد از نوع «پیش‌فاکتور» قابل تبدیل به فاکتور فروش قطعی هستند.');
  }
  if (proforma.status === 'cancelled') {
    throw new Error('پیش‌فاکتور ابطال‌شده قابل تبدیل به فاکتور فروش نیست.');
  }
  if (!isValidShamsiDate(conversionDate)) {
    throw new Error(`تاریخ تبدیل پیش‌فاکتور («${conversionDate}») فرمت شمسی معتبر (YYYY/MM/DD) ندارد.`);
  }

  const baseSaleNumber = proforma.invoiceNumber.startsWith('PF-')
    ? proforma.invoiceNumber.replace(/^PF-/, 'F-')
    : `F-${proforma.invoiceNumber}`;
  const otherInvoices = existingInvoices.filter((i) => i.id !== proforma.id);

  let finalSaleNumber = baseSaleNumber;
  let suffix = 2;
  while (
    otherInvoices.some(
      (i) => i.status !== 'cancelled' && i.invoiceNumber.trim() === finalSaleNumber.trim()
    )
  ) {
    finalSaleNumber = `${baseSaleNumber}-${suffix++}`;
  }

  const normalizedStatus: Invoice['status'] = proforma.creditAmount <= 0 ? 'settled' : 'issued';
  const matchedParty = parties.find((p) => p.id === proforma.partyId);
  const currentPartyBalance = partyBalances?.get(proforma.partyId) ?? 0;

  const { id: _oldId, ownerId: _oldOwner, voucherId: _oldVId, ...restProforma } = proforma;

  const plan = planAtomicInvoiceCommit({
    payload: {
      ...restProforma,
      invoiceNumber: finalSaleNumber,
      invoiceType: 'sale',
      date: conversionDate,
      status: normalizedStatus,
    },
    products,
    party: matchedParty,
    currentPartyBalance,
    existingInvoices: otherInvoices,
    existingVouchers,
    defaultCostingMethod: costingMethod,
    allowNegativeStock,
    closedFiscalYears,
    ownerId,
    invoiceId: proforma.id,
    voucherId,
    nextVoucherNumber,
    chequeId,
    deviceId,
    fxDecimals,
    vatRate,
  });

  const prevVersion = proforma._version ?? 1;
  plan.invoice = {
    ...plan.invoice,
    _version: prevVersion + 1,
  };

  return plan;
}

export interface InvoiceCancellationPlan {
  updatedProducts: Product[];
  productDeltas: Map<
    string,
    {
      stock: number;
      buyPrice: number;
      costLayers: InventoryCostLayer[];
      inventoryValueIrr: number;
      prevVersion: number;
    }
  >;
  reversalVoucher?: Voucher;
  chequeIdsToCancel: string[];
}

/**
 * Atomically plans cancelling an invoice with full accounting & inventory integrity:
 * 1. Enforces closed fiscal year boundaries.
 * 2. Blocks cancellation if any linked Sayadi cheque is already deposited, endorsed, or cleared.
 * 3. Reverts `stock`, `buyPrice`, `costLayers`, and `inventoryValueIrr` to match GL 10501 reversal to 0 Rial.
 * 4. Builds a sealed reversing voucher with `reversalOfVoucherId` set so audit never flags duplicate `referenceId`.
 */
export function planInvoiceCancellation(input: {
  invoice: Invoice;
  cancellationDate: string;
  products: Product[];
  vouchers: Voucher[];
  cheques: Cheque[];
  costingMethod?: InventoryCostingMethod;
  closedFiscalYears?: string[];
  ownerId: string;
  reversalVoucherId: string;
  nextVoucherNumber: number;
  deviceId?: string;
}): InvoiceCancellationPlan {
  const {
    invoice,
    cancellationDate,
    products,
    vouchers,
    cheques,
    costingMethod = 'fifo',
    closedFiscalYears = [],
    ownerId,
    reversalVoucherId,
    nextVoucherNumber,
    deviceId = 'local_device',
  } = input;

  if (invoice.status === 'cancelled') {
    throw new Error('این فاکتور قبلاً ابطال شده است.');
  }
  if (!isValidShamsiDate(cancellationDate)) {
    throw new Error(`تاریخ ابطال فاکتور («${cancellationDate}») فرمت شمسی معتبر ندارد.`);
  }

  const invFy = extractFiscalYearFromDate(invoice.date);
  const cancelFy = extractFiscalYearFromDate(cancellationDate);
  if (invFy && closedFiscalYears.includes(invFy)) {
    throw new Error(
      `فاکتور ${invoice.invoiceNumber} متعلق به سال مالی بسته‌شده ${invFy} است و قابل ابطال نیست؛ از فاکتور برگشت استفاده کنید.`
    );
  }
  if (cancelFy && closedFiscalYears.includes(cancelFy)) {
    throw new Error(`سال مالی ${cancelFy} بسته شده است و ثبت سند ابطال در آن مجاز نیست.`);
  }

  const linkedCheques = cheques.filter(
    (c) =>
      c.status !== 'cancelled' &&
      (c.id === `chq_inv_${invoice.id}` ||
        (Boolean(c.notes) && c.notes!.includes(invoice.invoiceNumber)))
  );
  const progressedCheque = linkedCheques.find(
    (c) => c.status === 'deposited' || c.status === 'endorsed' || c.status === 'cleared'
  );
  if (progressedCheque) {
    const statusLabel =
      progressedCheque.status === 'cleared'
        ? 'پاس‌شده'
        : progressedCheque.status === 'deposited'
          ? 'واگذارشده به بانک'
          : 'خرج‌شده';
    throw new Error(
      `چک صیادی مرتبط (${progressedCheque.sayadiId}) در وضعیت «${statusLabel}» است. ابتدا وضعیت چک را در خزانه‌داری اصلاح یا از فاکتور برگشت استفاده کنید.`
    );
  }
  const chequeIdsToCancel = linkedCheques
    .filter((c) => c.status === 'in_box')
    .map((c) => c.id);

  if (invoice.invoiceType === 'proforma') {
    return {
      updatedProducts: [],
      productDeltas: new Map(),
      reversalVoucher: undefined,
      chequeIdsToCancel,
    };
  }

  const origVoucher = vouchers.find(
    (v) =>
      v.id === invoice.voucherId ||
      (v.referenceId === invoice.id && !v.reversalOfVoucherId)
  );
  if (!origVoucher || origVoucher.status !== 'permanent') {
    throw new Error('سند قطعی و مرتبط با این فاکتور یافت نشد؛ ابطال بدون سند معکوس مجاز نیست.');
  }
  if (
    !origVoucher.integrityHash ||
    !origVoucher.integrityHash.startsWith('vseal3_') ||
    !verifyVoucherIntegrityHash(origVoucher)
  ) {
    throw new Error('سند مبدا فاقد مُهر اصالت نسل سوم معتبر است؛ برای جلوگیری از برگشت ناقص یا دستکاری، ابتدا باید سند قدیمی با سوابق و تأیید حسابرس تطبیق و reseal شود.');
  }
  if (origVoucher.referenceId && origVoucher.referenceId !== invoice.id) {
    throw new Error('مرجع سند قطعی با شناسه فاکتور تطابق ندارد؛ ابطال متوقف شد.');
  }
  if (!verifyInvoiceIntegrityHash(invoice)) {
    throw new Error('مُهر اصالت فاکتور وجود ندارد یا معتبر نیست؛ پیش از ابطال باید محتوای تجاری/مالی با سند مبدا تطبیق داده شود.');
  }

  const settlementPrefix = 'settle_' + invoice.id + '_';
  const settlementVouchers = vouchers
    .filter((voucher) => Boolean(voucher.referenceId?.startsWith(settlementPrefix)))
    .sort((a, b) => a.voucherNumber - b.voucherNumber);
  for (const settlement of settlementVouchers) {
    if (
      settlement.status !== 'permanent' ||
      !settlement.integrityHash ||
      !settlement.integrityHash.startsWith('vseal3_') ||
      !verifyVoucherIntegrityHash(settlement) ||
      settlement.totalDebit !== settlement.totalCredit
    ) {
      throw new Error('یکی از اسناد تسویه مرتبط با فاکتور قطعی یا دارای مُهر اصالت معتبر نیست؛ ابطال متوقف شد.');
    }
  }

  const isReceiptInvoice = invoice.invoiceType === 'sale' || invoice.invoiceType === 'purchase_return';
  const initialPaidBig = origVoucher.lines.reduce((sum, line) => {
    const code = String(line.accountCode || '');
    const isPaymentAccount = isReceiptInvoice
      ? code.startsWith('101') || code.startsWith('102') || code.startsWith('103')
      : code.startsWith('101') || code.startsWith('102') || code.startsWith('302');
    if (!isPaymentAccount) return sum;
    const amount = isReceiptInvoice ? line.debit : line.credit;
    return sum + BigInt(assertStrictIntegerIrr(amount, 'تسویه اولیه در سند مبدا', false));
  }, 0n);
  const settlementTotalBig = settlementVouchers.reduce(
    (sum, settlement) => sum + BigInt(assertStrictIntegerIrr(settlement.totalDebit, 'جمع سند تسویه', false)),
    0n
  );
  const invoicePaidBig =
    BigInt(assertStrictIntegerIrr(invoice.paidCash, 'دریافت نقدی فاکتور در ابطال', false)) +
    BigInt(assertStrictIntegerIrr(invoice.paidBank, 'دریافت بانکی فاکتور در ابطال', false)) +
    BigInt(assertStrictIntegerIrr(invoice.paidCheque, 'دریافت چکی فاکتور در ابطال', false));
  const expectedSettlementBig =
    BigInt(assertStrictIntegerIrr(invoice.grandTotal, 'جمع کل فاکتور در ابطال', false)) -
    initialPaidBig -
    BigInt(assertStrictIntegerIrr(invoice.creditAmount, 'مانده نسیه فاکتور در ابطال', false));
  if (
    expectedSettlementBig < 0n ||
    expectedSettlementBig !== settlementTotalBig ||
    invoicePaidBig !== initialPaidBig + settlementTotalBig
  ) {
    throw new Error('مانده و مبالغ پرداختی فاکتور با اسناد خزانه تسویه تطابق ندارد؛ پیش از ابطال باید مغایرت‌گیری شود.');
  }
  const sourceVouchers = [origVoucher, ...settlementVouchers];

  const productMap = new Map(products.map((p) => [p.id, p]));
  const aggByProd = new Map<
    string,
    {
      qty: number;
      netPurchaseCostIrr: number;
      recordedCostIrr: number;
      hasRecordedCost: boolean;
      weightedUnitCostIrr: number;
      consumedLayers: ConsumedCostLayerAllocation[];
    }
  >();

  for (const it of invoice.items) {
    const lineGross = mulQtyByIrr(it.quantity, it.unitPrice);
    const lineDisc = assertStrictIntegerIrr(it.discount || 0, 'تخفیف ردیف فاکتور در ابطال', false);
    const netPurchase = Math.max(0, lineGross - lineDisc);
    const prev = aggByProd.get(it.productId) ?? {
      qty: 0,
      netPurchaseCostIrr: 0,
      recordedCostIrr: 0,
      hasRecordedCost: false,
      weightedUnitCostIrr: it.unitCostSnapshot ?? 0,
      consumedLayers: [],
    };
    const nextQty = roundQty(prev.qty + it.quantity);
    const hasCost = typeof it.totalCostIrr === 'number' && Number.isFinite(it.totalCostIrr);
    const itemCost = hasCost
      ? assertStrictIntegerIrr(it.totalCostIrr!, 'بهای تمام‌شده ثبت‌شده ردیف در ابطال', false)
      : mulQtyByIrr(
          it.quantity,
          it.unitCostSnapshot ?? productMap.get(it.productId)?.buyPrice ?? 0
        );
    prev.qty = nextQty;
    prev.netPurchaseCostIrr += netPurchase;
    prev.recordedCostIrr += itemCost;
    prev.hasRecordedCost = prev.hasRecordedCost || hasCost;
    prev.weightedUnitCostIrr =
      nextQty > 0 ? mulDivRoundIrr(prev.recordedCostIrr, 1, nextQty) : prev.weightedUnitCostIrr;
    if (Array.isArray(it.consumedLayers) && it.consumedLayers.length > 0) {
      prev.consumedLayers.push(...it.consumedLayers);
    }
    aggByProd.set(it.productId, prev);
  }

  const updatedProducts: Product[] = [];
  const productDeltas = new Map<
    string,
    {
      stock: number;
      buyPrice: number;
      costLayers: InventoryCostLayer[];
      inventoryValueIrr: number;
      prevVersion: number;
    }
  >();

  for (const [pid, agg] of aggByProd.entries()) {
    const prod = productMap.get(pid);
    if (!prod || agg.qty <= 0) continue;

    const currentState = normalizeProductCostState(prod, costingMethod, cancellationDate);
    let nextQty = currentState.stockQty;
    let nextLayers: InventoryCostLayer[] = currentState.layers.map((l) => ({ ...l }));
    let nextTotalValueIrr = currentState.totalValueIrr;
    let nextWeightedAvg = currentState.weightedAvgUnitCostIrr;

    if (invoice.invoiceType === 'sale' || invoice.invoiceType === 'waste') {
      const step = applyInventoryMovementStep(currentState, {
        id: `cancel_${invoice.id}_${pid}`,
        date: cancellationDate,
        kind: 'sale_return',
        productId: prod.id,
        warehouse: prod.warehouse,
        qty: agg.qty,
        totalCostIrr: agg.recordedCostIrr,
        unitCostIrr: agg.weightedUnitCostIrr || prod.buyPrice,
        sourceRefId: invoice.id,
        originalConsumedLayers: agg.consumedLayers.length > 0 ? agg.consumedLayers : undefined,
        allowNegativeStock: true,
      });
      nextQty = step.nextState.stockQty;
      nextLayers = step.nextState.layers;
      nextTotalValueIrr = step.nextState.totalValueIrr;
      nextWeightedAvg = step.nextState.weightedAvgUnitCostIrr;
    } else if (invoice.invoiceType === 'purchase' || invoice.invoiceType === 'sale_return') {
      if (currentState.stockQty + 0.001 < agg.qty) {
        throw new Error(
          `امکان ابطال فاکتور ${invoice.invoiceNumber} وجود ندارد؛ بخشی از موجودی «${prod.name}» قبلاً فروخته یا مصرف شده است (موجودی فعلی: ${currentState.stockQty}، مقدار فاکتور: ${agg.qty}).`
        );
      }

      const targetRemovalCostIrr =
        invoice.invoiceType === 'purchase' ? agg.netPurchaseCostIrr : agg.recordedCostIrr;

      const matchingLayers = nextLayers.filter((l) => l.sourceRef === invoice.id);
      const matchingQty = roundQty(matchingLayers.reduce((s, l) => s + l.remainingQty, 0));

      if (matchingQty + 0.001 >= agg.qty) {
        let toRemove = agg.qty;
        const rebuilt: InventoryCostLayer[] = [];
        for (const layer of nextLayers) {
          if (layer.sourceRef === invoice.id && toRemove > 0.0001) {
            const take = Math.min(layer.remainingQty, toRemove);
            const rem = roundQty(layer.remainingQty - take);
            toRemove = roundQty(toRemove - take);
            if (rem > 0.0001) {
              const remVal = Math.max(
                0,
                layer.totalCostIrr - mulDivRoundIrr(layer.totalCostIrr, take, layer.remainingQty)
              );
              rebuilt.push({
                ...layer,
                remainingQty: rem,
                totalCostIrr: remVal,
                unitCostIrr: mulDivRoundIrr(remVal, 1, rem),
              });
            }
          } else {
            rebuilt.push(layer);
          }
        }
        nextLayers = rebuilt;
        nextQty = roundQty(currentState.stockQty - agg.qty);
        nextTotalValueIrr = Math.max(0, currentState.totalValueIrr - targetRemovalCostIrr);
        if (nextLayers.length > 0) {
          const layersSum = nextLayers.reduce((s, l) => s + l.totalCostIrr, 0);
          const drift = nextTotalValueIrr - layersSum;
          if (drift !== 0) {
            const last = nextLayers[nextLayers.length - 1];
            last.totalCostIrr = Math.max(0, last.totalCostIrr + drift);
            last.unitCostIrr =
              last.remainingQty > 0
                ? mulDivRoundIrr(last.totalCostIrr, 1, last.remainingQty)
                : last.unitCostIrr;
          }
        }
        nextWeightedAvg =
          nextQty > 0 ? mulDivRoundIrr(nextTotalValueIrr, 1, nextQty) : currentState.weightedAvgUnitCostIrr;
      } else {
        nextQty = roundQty(currentState.stockQty - agg.qty);
        nextTotalValueIrr = Math.max(0, subIrr(currentState.totalValueIrr, targetRemovalCostIrr));
        nextWeightedAvg =
          nextQty > 0 ? mulDivRoundIrr(nextTotalValueIrr, 1, nextQty) : currentState.weightedAvgUnitCostIrr;
        nextLayers =
          nextQty > 0
            ? [
                {
                  layerId: `lyr_cancel_${invoice.id}_${pid}`,
                  date: cancellationDate,
                  sourceRef: `cancel_${invoice.id}`,
                  warehouse: prod.warehouse,
                  originalQty: nextQty,
                  remainingQty: nextQty,
                  unitCostIrr: nextWeightedAvg,
                  totalCostIrr: nextTotalValueIrr,
                },
              ]
            : [];
      }
    } else if (invoice.invoiceType === 'purchase_return') {
      const restoreCost = agg.hasRecordedCost ? agg.recordedCostIrr : agg.netPurchaseCostIrr;
      const step = applyInventoryMovementStep(currentState, {
        id: `cancel_${invoice.id}_${pid}`,
        date: cancellationDate,
        kind: 'surplus',
        productId: prod.id,
        warehouse: prod.warehouse,
        qty: agg.qty,
        totalCostIrr: restoreCost,
        unitCostIrr: agg.qty > 0 ? mulDivRoundIrr(restoreCost, 1, agg.qty) : prod.buyPrice,
        sourceRefId: `cancel_${invoice.id}`,
        allowNegativeStock: true,
      });
      nextQty = step.nextState.stockQty;
      nextLayers = step.nextState.layers;
      nextTotalValueIrr = step.nextState.totalValueIrr;
      nextWeightedAvg = step.nextState.weightedAvgUnitCostIrr;
    }

    const prevVersion = prod._version ?? 1;
    productDeltas.set(pid, {
      stock: nextQty,
      buyPrice: nextWeightedAvg,
      costLayers: nextLayers,
      inventoryValueIrr: nextTotalValueIrr,
      prevVersion,
    });
    updatedProducts.push({
      ...prod,
      stock: nextQty,
      buyPrice: nextWeightedAvg,
      costingMethod: currentState.costingMethod,
      costLayers: nextLayers,
      inventoryValueIrr: nextTotalValueIrr,
      _version: prevVersion + 1,
      updatedByDevice: deviceId,
    });
  }

  let reversalVoucher: Voucher | undefined;
  if (sourceVouchers.length > 0) {
    const revLines: VoucherLine[] = sourceVouchers.flatMap((source) =>
      source.lines.map((line) => ({
        ...line,
        description: 'ابطال و معکوس سند #' + source.voucherNumber + ': ' + (line.description || source.description),
        debit: assertStrictIntegerIrr(line.credit, 'مبلغ بستانکار سند مبدا در معکوس‌سازی', false),
        credit: assertStrictIntegerIrr(line.debit, 'مبلغ بدهکار سند مبدا در معکوس‌سازی', false),
        foreignDebit: line.foreignCredit,
        foreignCredit: line.foreignDebit,
      }))
    );
    const totalDebitBig = revLines.reduce((sum, line) => sum + BigInt(line.debit), 0n);
    const totalCreditBig = revLines.reduce((sum, line) => sum + BigInt(line.credit), 0n);
    assertSafeIrrBigInt(totalDebitBig, 'جمع بدهکار سند معکوس ابطال فاکتور');
    assertSafeIrrBigInt(totalCreditBig, 'جمع بستانکار سند معکوس ابطال فاکتور');
    if (totalDebitBig !== totalCreditBig || totalDebitBig <= 0n) {
      throw new Error('خطا در تراز سند معکوس یکپارچه ابطال فاکتور و اسناد تسویه.');
    }
    const totalDebit = assertSafeIrrNumber(totalDebitBig, 'جمع بدهکار سند معکوس ابطال فاکتور');
    const totalCredit = assertSafeIrrNumber(totalCreditBig, 'جمع بستانکار سند معکوس ابطال فاکتور');
    const sourceCurrency = origVoucher.currencyCode || 'IRR';
    const sourceRate = origVoucher.exchangeRate;
    const hasOneCurrencySnapshot = sourceVouchers.every(
      (source) => (source.currencyCode || 'IRR') === sourceCurrency && source.exchangeRate === sourceRate
    );
    const foreignTotalDebit = hasOneCurrencySnapshot
      ? roundCurrency(sourceVouchers.reduce((sum, source) => sum + (source.foreignTotalCredit || 0), 0), 6)
      : undefined;
    const foreignTotalCredit = hasOneCurrencySnapshot
      ? roundCurrency(sourceVouchers.reduce((sum, source) => sum + (source.foreignTotalDebit || 0), 0), 6)
      : undefined;
    const baseRev: Voucher = {
      id: reversalVoucherId,
      ownerId,
      voucherNumber: nextVoucherNumber,
      date: cancellationDate,
      fiscalYear: cancelFy,
      description:
        'سند برگشت یکپارچه فاکتور ' + invoice.invoiceNumber + ' — ' + invoice.partyName +
        '؛ شامل سند اصلی #' + origVoucher.voucherNumber +
        (settlementVouchers.length > 0 ? ' و ' + settlementVouchers.length + ' سند تسویه' : ''),
      voucherType: 'general',
      status: 'permanent',
      totalDebit,
      totalCredit,
      currencyCode: hasOneCurrencySnapshot ? origVoucher.currencyCode : 'IRR',
      ...(hasOneCurrencySnapshot && origVoucher.exchangeRate
        ? { exchangeRate: origVoucher.exchangeRate }
        : {}),
      ...(hasOneCurrencySnapshot && sourceCurrency !== 'IRR'
        ? { foreignTotalDebit, foreignTotalCredit }
        : {}),
      referenceId: invoice.id,
      reversalOfVoucherId: origVoucher.id,
      reversesVoucherIds: sourceVouchers.map((source) => source.id),
      lines: revLines,
      _version: 1,
      updatedByDevice: deviceId,
    };
    reversalVoucher = {
      ...baseRev,
      integrityHash: computeVoucherIntegrityHash(baseRev),
    };
  }

  return {
    updatedProducts,
    productDeltas,
    reversalVoucher,
    chequeIdsToCancel,
  };
}

export interface StockAdjustmentPlan {
  updatedProduct: Product;
  productDelta: {
    stock: number;
    buyPrice: number;
    costLayers: InventoryCostLayer[];
    inventoryValueIrr: number;
    prevVersion: number;
  };
  voucher?: Voucher;
  diffQty: number;
  adjustmentCostIrr: number;
}

/**
 * Atomically plans an inventory stocktaking / physical count adjustment using
 * the active costing method (FIFO / MWA / PWA) so `costLayers`, `inventoryValueIrr`,
 * and GL 10501 stay reconciled to 0 Rial with zero duplicate `referenceId` risk.
 */
export function planStockAdjustmentWithCostLayers(input: {
  product: Product;
  newStock: number;
  date: string;
  reason?: string;
  costingMethod?: InventoryCostingMethod;
  allowNegativeStock?: boolean;
  closedFiscalYears?: string[];
  accounts: Account[];
  ownerId: string;
  referenceId: string;
  voucherId: string;
  nextVoucherNumber: number;
  deviceId?: string;
}): StockAdjustmentPlan {
  const {
    product,
    newStock,
    date,
    reason,
    costingMethod = 'fifo',
    allowNegativeStock = false,
    closedFiscalYears = [],
    accounts,
    ownerId,
    referenceId,
    voucherId,
    nextVoucherNumber,
    deviceId = 'local_device',
  } = input;

  if (!isValidShamsiDate(date)) {
    throw new Error(`تاریخ تعدیل انبارگردانی («${date}») فرمت شمسی معتبر ندارد.`);
  }
  const fy = extractFiscalYearFromDate(date);
  if (fy && closedFiscalYears.includes(fy)) {
    throw new Error(`سال مالی ${fy} بسته شده است و ثبت سند تعدیل انبارگردانی مجاز نیست.`);
  }

  const rawNewStock = Number(newStock);
  if (!Number.isFinite(rawNewStock)) {
    throw new Error(`موجودی شمارش‌شده کالا («${product.name}») عدد معتبری نیست.`);
  }
  if (rawNewStock < 0 && !allowNegativeStock) {
    throw new Error(`موجودی شمارش‌شده کالا («${product.name}») نمی‌تواند منفی باشد.`);
  }
  const sanitizedStock = roundQty(rawNewStock);
  const diffQty = roundQty(sanitizedStock - product.stock);
  const prevVersion = product._version ?? 1;
  const currentState = normalizeProductCostState(product, costingMethod, date);

  if (Math.abs(diffQty) < 0.001) {
    return {
      updatedProduct: product,
      productDelta: {
        stock: currentState.stockQty,
        buyPrice: currentState.weightedAvgUnitCostIrr,
        costLayers: currentState.layers,
        inventoryValueIrr: currentState.totalValueIrr,
        prevVersion,
      },
      voucher: undefined,
      diffQty: 0,
      adjustmentCostIrr: 0,
    };
  }

  const step = applyInventoryMovementStep(currentState, {
    id: referenceId,
    date,
    kind: diffQty > 0 ? 'surplus' : 'shortage',
    productId: product.id,
    warehouse: product.warehouse,
    qty: Math.abs(diffQty),
    unitCostIrr: product.buyPrice,
    sourceRefId: referenceId,
    allowNegativeStock,
  });

  const adjustmentCostIrr = Math.max(0, Math.round(step.cogsOrCostIrr));
  const updatedProduct: Product = {
    ...product,
    stock: step.nextState.stockQty,
    buyPrice: step.nextState.weightedAvgUnitCostIrr,
    costingMethod: step.nextState.costingMethod,
    costLayers: step.nextState.layers,
    inventoryValueIrr: step.nextState.totalValueIrr,
    _version: prevVersion + 1,
    updatedByDevice: deviceId,
  };

  let voucher: Voucher | undefined;
  if (adjustmentCostIrr > 0) {
    const accMap = new Map(accounts.map((a) => [a.code, a]));
    const invTitle = accMap.get('10501')?.title || 'موجودی کالا و نخ در انبار';
    const gainTitle = accMap.get('60301')?.title || 'سایر درآمدها و سود اضافی انبار';
    const lossTitle = accMap.get('80401')?.title || 'هزینه ضایعات و کسری انبار';

    const lines: VoucherLine[] =
      diffQty > 0
        ? [
            {
              accountCode: '10501',
              accountTitle: invTitle,
              description: `اضافی انبارگردانی ${product.name} (+${diffQty} ${product.unit})`,
              debit: adjustmentCostIrr,
              credit: 0,
            },
            {
              accountCode: '60301',
              accountTitle: gainTitle,
              description: reason || `سود تعدیل اضافی انبارگردانی — کد ${product.sku}`,
              debit: 0,
              credit: adjustmentCostIrr,
            },
          ]
        : [
            {
              accountCode: '80401',
              accountTitle: lossTitle,
              description: reason || `کسری انبارگردانی — ${product.name} (${diffQty} ${product.unit})`,
              debit: adjustmentCostIrr,
              credit: 0,
            },
            {
              accountCode: '10501',
              accountTitle: invTitle,
              description: `کاهش موجودی انبار بابت کسری/انبارگردانی ${product.name}`,
              debit: 0,
              credit: adjustmentCostIrr,
            },
          ];

    const baseV: Voucher = {
      id: voucherId,
      ownerId,
      voucherNumber: nextVoucherNumber,
      date,
      fiscalYear: fy,
      description: `سند تعدیل انبارگردانی «${product.name}» (${diffQty > 0 ? `+${diffQty}` : diffQty} ${product.unit})`,
      voucherType: 'general',
      status: 'permanent',
      totalDebit: adjustmentCostIrr,
      totalCredit: adjustmentCostIrr,
      referenceId,
      lines,
      _version: 1,
      updatedByDevice: deviceId,
    };
    voucher = {
      ...baseV,
      integrityHash: computeVoucherIntegrityHash(baseV),
    };
  }

  return {
    updatedProduct,
    productDelta: {
      stock: step.nextState.stockQty,
      buyPrice: step.nextState.weightedAvgUnitCostIrr,
      costLayers: step.nextState.layers,
      inventoryValueIrr: step.nextState.totalValueIrr,
      prevVersion,
    },
    voucher,
    diffQty,
    adjustmentCostIrr,
  };
}

export const MAX_VOUCHER_LINES = 5000;

export interface BulkStocktakingPlan {
  updatedProducts: Product[];
  productDeltas: Map<string, StockAdjustmentPlan['productDelta']>;
  voucher: Voucher | null;
  adjustedItemsCount: number;
  adjustedCount: number;
  totalSurplusIrr: number;
  totalShortageIrr: number;
}

/**
 * Atomically plans a bulk stocktaking / physical inventory count across
 * 1, 100, 101, 500, or 1,000+ SKU items without any 100-line truncation.
 * Validates all items upfront before returning any state mutation and guarantees
 * that the consolidated permanent voucher's 10501 net delta equals the exact
 * integer-Rial change in total inventory valuation (0-Rial discrepancy).
 */
export function planBulkStocktakingWithCostLayers(input: {
  products: Product[];
  items: { productId: string; countedStock: number }[];
  date: string;
  reason?: string;
  costingMethod?: InventoryCostingMethod;
  allowNegativeStock?: boolean;
  closedFiscalYears?: string[];
  accounts: Account[];
  ownerId: string;
  batchReferenceId: string;
  voucherId: string;
  nextVoucherNumber: number;
  deviceId?: string;
  fallbackFiscalYear?: string;
}): BulkStocktakingPlan {
  const {
    products,
    items,
    date,
    reason = 'انبارگردانی دوره‌ای',
    costingMethod = 'fifo',
    allowNegativeStock = false,
    closedFiscalYears = [],
    accounts,
    ownerId,
    batchReferenceId,
    voucherId,
    nextVoucherNumber,
    deviceId = 'local_device',
    fallbackFiscalYear,
  } = input;

  if (!isValidShamsiDate(date)) {
    throw new Error(`تاریخ انبارگردانی گروهی («${date}») فرمت شمسی معتبر ندارد.`);
  }
  const fy = extractFiscalYearFromDate(date) || fallbackFiscalYear;
  if (fy && closedFiscalYears.includes(fy)) {
    throw new Error(`سال مالی ${fy} بسته شده است و ثبت انبارگردانی گروهی در آن مجاز نیست.`);
  }

  const productMap = new Map(products.map((p) => [p.id, p]));
  const productDeltas = new Map<string, StockAdjustmentPlan['productDelta']>();
  const voucherLines: VoucherLine[] = [];
  let totalSurplusIrr = 0;
  let totalShortageIrr = 0;
  let adjustedItemsCount = 0;

  for (const entry of items) {
    const prod = productMap.get(entry.productId);
    if (!prod) continue;
    const plan = planStockAdjustmentWithCostLayers({
      product: prod,
      newStock: entry.countedStock,
      date,
      reason,
      costingMethod: prod.costingMethod ?? costingMethod,
      allowNegativeStock,
      closedFiscalYears,
      accounts,
      ownerId,
      referenceId: `${batchReferenceId}_${prod.id}`,
      voucherId: `${voucherId}_${prod.id}`,
      nextVoucherNumber,
      deviceId,
    });
    if (Math.abs(plan.diffQty) < 0.001) continue;

    adjustedItemsCount += 1;
    productDeltas.set(prod.id, plan.productDelta);
    if (plan.diffQty > 0) {
      totalSurplusIrr += plan.adjustmentCostIrr;
    } else {
      totalShortageIrr += plan.adjustmentCostIrr;
    }
    if (plan.voucher && plan.voucher.lines.length >= 2) {
      voucherLines.push(...plan.voucher.lines);
    }
  }

  if (voucherLines.length > MAX_VOUCHER_LINES) {
    throw new Error(
      `تعداد آرتیکل‌های سند تجمیعی انبارگردانی (${voucherLines.length}) از سقف مجاز (${MAX_VOUCHER_LINES}) بیشتر است.`
    );
  }

  const updatedProducts = products.map((p) => {
    const delta = productDeltas.get(p.id);
    if (!delta) return p;
    return {
      ...p,
      stock: delta.stock,
      buyPrice: delta.buyPrice,
      costLayers: delta.costLayers,
      inventoryValueIrr: delta.inventoryValueIrr,
      _version: delta.prevVersion + 1,
      updatedByDevice: deviceId,
    };
  });

  let voucher: Voucher | null = null;
  if (voucherLines.length >= 2) {
    const totalDebitBig = sumIrrBigInt(
      voucherLines.map((l) => assertStrictIntegerIrr(l.debit, 'مبلغ بدهکار سند انبارگردانی', false))
    );
    const totalCreditBig = sumIrrBigInt(
      voucherLines.map((l) => assertStrictIntegerIrr(l.credit, 'مبلغ بستانکار سند انبارگردانی', false))
    );
    const totalDebit = assertSafeIrrNumber(totalDebitBig, 'جمع بدهکار سند انبارگردانی');
    const totalCredit = assertSafeIrrNumber(totalCreditBig, 'جمع بستانکار سند انبارگردانی');
    if (totalDebitBig !== totalCreditBig || totalDebitBig <= 0n) {
      throw new Error('سند تجمیعی انبارگردانی تراز نیست؛ کل عملیات لغو شد.');
    }
    const baseVoucher: Voucher = {
      id: voucherId,
      ownerId,
      voucherNumber: nextVoucherNumber,
      date,
      fiscalYear: fy,
      description: `سند تجمیعی انبارگردانی (${adjustedItemsCount} قلم کالا) — ${reason}`.slice(0, 300),
      voucherType: 'general',
      status: 'permanent',
      totalDebit,
      totalCredit,
      referenceId: batchReferenceId,
      lines: voucherLines,
      _version: 1,
      updatedByDevice: deviceId,
    };
    voucher = {
      ...baseVoucher,
      integrityHash: computeVoucherIntegrityHash(baseVoucher),
    };
  }

  return {
    updatedProducts,
    productDeltas,
    voucher,
    adjustedItemsCount,
    adjustedCount: adjustedItemsCount,
    totalSurplusIrr,
    totalShortageIrr,
  };
}

export interface ProductWarehouseTransferPlan {
  updatedProduct: Product;
  productDelta: {
    productId: string;
    warehouse: string;
    stock: number;
    buyPrice: number;
    costLayers: InventoryCostLayer[];
    inventoryValueIrr: number;
    prevVersion: number;
  };
  fromWarehouse: string;
  toWarehouse: string;
  transferredQty: number;
  transferredValueIrr: number;
  voucher: Voucher | null;
  pnlImpactIrr: 0;
}

/**
 * Plans an atomic inter-warehouse product transfer with cost layer relocation,
 * zero P&L impact, and a permanent double-entry transfer voucher on 10501.
 */
export function planProductWarehouseTransferWithVoucher(input: {
  product: Product;
  targetWarehouse: string;
  date: string;
  qty?: number;
  costingMethod?: InventoryCostingMethod;
  closedFiscalYears?: string[];
  accounts: Account[];
  ownerId: string;
  transferId?: string;
  referenceId?: string;
  voucherId: string;
  nextVoucherNumber: number;
  deviceId?: string;
}): ProductWarehouseTransferPlan {
  const {
    product,
    targetWarehouse,
    date,
    costingMethod = 'fifo',
    closedFiscalYears = [],
    accounts,
    ownerId,
    transferId,
    referenceId,
    voucherId,
    nextVoucherNumber,
    deviceId = 'local_device',
  } = input;
  const resolvedRefId = transferId || referenceId || `wh_trf_${product.id}`;

  if (!isValidShamsiDate(date)) {
    throw new Error(`تاریخ حواله انتقال بین انبارها («${date}») معتبر نیست.`);
  }
  const fy = extractFiscalYearFromDate(date);
  if (fy && closedFiscalYears.includes(fy)) {
    throw new Error(`سال مالی ${fy} بسته شده است و ثبت حواله انتقال بین انبارها مجاز نیست.`);
  }

  const fromWarehouse = (product.warehouse || 'انبار مرکزی').trim();
  const toWarehouse = (targetWarehouse || '').trim().slice(0, 80);
  if (!toWarehouse || fromWarehouse === toWarehouse) {
    throw new Error('انبار مبدأ و انبار مقصد در انتقال بین انبارها باید متفاوت باشند.');
  }

  const normalized = normalizeProductCostState(product, product.costingMethod ?? costingMethod, date);
  const sourceLayers = normalized.layers.filter((layer) => (layer.warehouse || fromWarehouse) === fromWarehouse);
  const otherLayers = normalized.layers.filter((layer) => (layer.warehouse || fromWarehouse) !== fromWarehouse);
  const sourceQty = roundQty(sourceLayers.reduce((sum, layer) => sum + layer.remainingQty, 0));
  const sourceValueIrr = sourceLayers.reduce((sum, layer) => addIrr(sum, layer.totalCostIrr), 0);
  const sourceState = {
    ...normalized,
    stockQty: sourceQty,
    totalValueIrr: sourceValueIrr,
    layers: sourceLayers,
  };
  const transferPlan = planWarehouseTransfer({
    state: sourceState,
    fromWarehouse,
    toWarehouse,
    qty: input.qty ?? sourceQty,
    transferId: resolvedRefId,
    date,
  });
  const relocatedLayers: InventoryCostLayer[] = [
    ...otherLayers,
    ...transferPlan.remainingSourceLayers,
    ...transferPlan.transferredLayers,
  ];
  const transferredQty = transferPlan.qty;
  const transferredValueIrr = Math.max(0, Math.round(transferPlan.transferredCostIrr));
  const totalStock = roundQty(relocatedLayers.reduce((sum, layer) => sum + layer.remainingQty, 0));
  const totalValueIrr = relocatedLayers.reduce((sum, layer) => addIrr(sum, layer.totalCostIrr), 0);
  const nextPrimaryWarehouse =
    transferPlan.remainingSourceLayers.length === 0 && otherLayers.length === 0
      ? toWarehouse
      : fromWarehouse;
  const prevVersion =
    typeof product._version === 'number' && Number.isFinite(product._version) && product._version > 0
      ? Math.floor(product._version)
      : 1;

  const updatedProduct: Product = {
    ...product,
    warehouse: nextPrimaryWarehouse,
    stock: totalStock,
    costLayers: relocatedLayers,
    inventoryValueIrr: totalValueIrr,
    _version: prevVersion + 1,
    updatedByDevice: deviceId,
  };

  let voucher: Voucher | null = null;
  if (transferredQty > 0 && transferredValueIrr > 0) {
    const invAcc = accounts.find((a) => a.code === '10501');
    const invTitle = invAcc?.title || 'موجودی کالا و نخ در انبار';
    const lines: VoucherLine[] = [
      {
        accountCode: '10501',
        accountTitle: invTitle,
        description: `ورود انتقالی به «${toWarehouse}» — ${product.name} (${transferredQty} ${product.unit})`,
        debit: transferredValueIrr,
        credit: 0,
      },
      {
        accountCode: '10501',
        accountTitle: invTitle,
        description: `خروج انتقالی از «${fromWarehouse}» — ${product.name} (${transferredQty} ${product.unit})`,
        debit: 0,
        credit: transferredValueIrr,
      },
    ];
    const baseVoucher: Voucher = {
      id: voucherId,
      ownerId,
      voucherNumber: nextVoucherNumber,
      date,
      fiscalYear: fy,
      description: `سند حواله انتقال بین انبارها: «${product.name}» از «${fromWarehouse}» به «${toWarehouse}»`.slice(0, 300),
      voucherType: 'general',
      status: 'permanent',
      totalDebit: transferredValueIrr,
      totalCredit: transferredValueIrr,
      referenceId: resolvedRefId,
      lines,
      _version: 1,
      updatedByDevice: deviceId,
    };
    voucher = {
      ...baseVoucher,
      integrityHash: computeVoucherIntegrityHash(baseVoucher),
    };
  }

  return {
    updatedProduct,
    productDelta: {
      productId: product.id,
      warehouse: nextPrimaryWarehouse,
      stock: totalStock,
      buyPrice: normalized.weightedAvgUnitCostIrr,
      costLayers: relocatedLayers,
      inventoryValueIrr: totalValueIrr,
      prevVersion,
    },
    fromWarehouse,
    toWarehouse,
    transferredQty,
    transferredValueIrr,
    voucher,
    pnlImpactIrr: 0,
  };
}
