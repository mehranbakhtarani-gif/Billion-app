import {
  Cheque,
  CompanyProfile,
  CurrencyDefinition,
  Employee,
  ExchangeRateEntry,
  ImportCostAllocationMethod,
  ImportDossierItem,
  ImportLandedCost,
  Invoice,
  Party,
  PartyPricingTier,
  RbacPermissions,
  RbacRoleKey,
  Voucher,
} from '../types/accounting';
import { calculateEmployeePayroll } from './accountingEngine';
import { assertStatutoryParamsVerified, getStatutoryParamsForYear } from './iranStatutoryParams';
import {
  BASE_CURRENCY_CODE,
  convertForeignToIrr,
  getEffectiveExchangeRate,
  isForeignCurrency,
  normalizeCurrencyCode,
  roundCurrency,
} from './currency';
import { getTodayShamsi } from './format';
import { diffShamsiDays } from './chequeAlerts';
import {
  addIrr,
  allocateProportionalIrr,
  assertSafeIrrNumber,
  assertStrictIntegerIrr,
  mulDivRoundIrr,
  mulQtyByIrr,
  percentOfIrr,
  subIrr,
  sumIrrBigInt,
  toExactIrr,
} from './moneyMath';

export const PRICING_TIER_LABELS: Record<PartyPricingTier, { label: string; defaultDiscountPct: number }> = {
  standard: { label: 'تیپ ۱ — نرخ پایه بازار', defaultDiscountPct: 0 },
  wholesale: { label: 'تیپ ۲ — بنکدار و عمده‌فروش (۲٪ تخفیف)', defaultDiscountPct: 2 },
  factory: { label: 'تیپ ۳ — کارخانه‌دار و بافندگی (۳.۵٪ تخفیف)', defaultDiscountPct: 3.5 },
  cash_vip: { label: 'تیپ ۴ — خرید نقدی ویژه (۵٪ تخفیف)', defaultDiscountPct: 5 },
};

export const RBAC_ROLE_LABELS: Record<RbacRoleKey, string> = {
  finance_manager: 'مدیر مالی (دسترسی کامل)',
  accountant: 'حسابدار ارشد',
  warehouse_keeper: 'انباردار و باسکول',
  sales_officer: 'کارشناس فروش و فاکتور',
  treasurer: 'خزانه‌دار و چک صیادی',
  auditor_readonly: 'حسابرس (فقط مشاهده و گزارش)',
};

export const RBAC_ROLE_PRESETS: Record<RbacRoleKey, RbacPermissions> = {
  finance_manager: {
    canCreateVoucher: true,
    canFinalizeVoucher: true,
    canIssueInvoice: true,
    canEditInventory: true,
    canManageTreasury: true,
    canManageCurrencies: true,
    canManageSettings: true,
    canDeleteRecords: true,
  },
  accountant: {
    canCreateVoucher: true,
    canFinalizeVoucher: true,
    canIssueInvoice: true,
    canEditInventory: false,
    canManageTreasury: true,
    canManageCurrencies: true,
    canManageSettings: false,
    canDeleteRecords: false,
  },
  warehouse_keeper: {
    canCreateVoucher: false,
    canFinalizeVoucher: false,
    canIssueInvoice: false,
    canEditInventory: true,
    canManageTreasury: false,
    canManageCurrencies: false,
    canManageSettings: false,
    canDeleteRecords: false,
  },
  sales_officer: {
    canCreateVoucher: false,
    canFinalizeVoucher: false,
    canIssueInvoice: true,
    canEditInventory: false,
    canManageTreasury: false,
    canManageCurrencies: false,
    canManageSettings: false,
    canDeleteRecords: false,
  },
  treasurer: {
    canCreateVoucher: true,
    canFinalizeVoucher: false,
    canIssueInvoice: false,
    canEditInventory: false,
    canManageTreasury: true,
    canManageCurrencies: true,
    canManageSettings: false,
    canDeleteRecords: false,
  },
  auditor_readonly: {
    canCreateVoucher: false,
    canFinalizeVoucher: false,
    canIssueInvoice: false,
    canEditInventory: false,
    canManageTreasury: false,
    canManageCurrencies: false,
    canManageSettings: false,
    canDeleteRecords: false,
  },
};

export const RBAC_PERMISSION_LABELS: Record<keyof RbacPermissions, string> = {
  canCreateVoucher: 'ثبت و ویرایش سند حسابداری',
  canFinalizeVoucher: 'قطعی‌سازی (دائم کردن) اسناد',
  canIssueInvoice: 'صدور، تبدیل و ابطال فاکتور',
  canEditInventory: 'مدیریت انبار، کالا و انبارگردانی',
  canManageTreasury: 'مدیریت خزانه‌داری و چک صیادی',
  canManageCurrencies: 'مدیریت ارزها و نرخ برابری',
  canManageSettings: 'تغییر تنظیمات شرکتی، سال مالی و کاربران',
  canDeleteRecords: 'حذف رکوردها و اسناد موقت',
};

/**
 * Pure RBAC enforcement guard used by AccountingContext mutations and audited in security tests.
 * Ensures inactive operators, read-only auditors, and under-privileged roles cannot invoke protected writes.
 */
export function checkOperatorPermission(
  operator:
    | {
        fullName?: string;
        active?: boolean;
        role?: RbacRoleKey;
        permissions?: Partial<RbacPermissions>;
      }
    | null
    | undefined,
  permission: keyof RbacPermissions
): { allowed: boolean; reason?: string } {
  if (!operator) {
    return { allowed: false, reason: 'اپراتور فعال شناسایی نشد؛ دسترسی انجام عملیات مسدود شد.' };
  }
  if (operator.active === false) {
    return {
      allowed: false,
      reason: `حساب کاربری «${operator.fullName || 'اپراتور'}» غیرفعال است و اجازه تغییر اطلاعات مالی را ندارد.`,
    };
  }
  if (operator.role === 'auditor_readonly') {
    return {
      allowed: false,
      reason: `نقش «حسابرس (فقط مشاهده)» مجاز به «${RBAC_PERMISSION_LABELS[permission]}» نیست.`,
    };
  }
  if (!operator.permissions || operator.permissions[permission] !== true) {
    return {
      allowed: false,
      reason: `عدم دسترسی (RBAC): اپراتور «${operator.fullName || 'فعلی'}» مجوز «${RBAC_PERMISSION_LABELS[permission]}» ندارد.`,
    };
  }
  return { allowed: true };
}

/**
 * Exact integer Rial Landed Cost allocation across yarn import items by weight (kg) or foreign value.
 * Guarantees sum(item.allocatedLandedCostIrr) === totalLandedCostsIrr with zero rounding drift.
 */
export function calculateLandedCostAllocation(
  items: Omit<
    ImportDossierItem,
    'foreignTotal' | 'allocatedLandedCostIrr' | 'finalUnitCostIrr' | 'totalItemLandedIrr'
  >[],
  costs: ImportLandedCost[],
  exchangeRate: number,
  method: ImportCostAllocationMethod
): {
  computedItems: ImportDossierItem[];
  totalForeignAmount: number;
  totalFobIrr: number;
  totalLandedCostsIrr: number;
  totalRecoverableVatIrr: number;
  grandTotalLandedIrr: number;
} {
  // Under IAS 2 / Iranian Standard 8, recoverable 10% customs VAT is debited to 30302 and NOT capitalized into inventory cost
  let totalRecoverableVatBig = 0n;
  let totalLandedCostsBig = 0n;
  for (const c of costs) {
    const amt = assertStrictIntegerIrr(c.amountIrr, `مبلغ هزینه وارداتی (${c.title || c.id})`, false);
    if (c.isRecoverableVat) totalRecoverableVatBig += BigInt(amt);
    else totalLandedCostsBig += BigInt(amt);
  }
  const totalRecoverableVatIrr = assertSafeIrrNumber(totalRecoverableVatBig, 'جمع مالیات ارزش افزوده قابل استرداد واردات');
  const totalLandedCostsIrr = assertSafeIrrNumber(totalLandedCostsBig, 'جمع هزینه‌های ترخیص و حمل واردات');

  const enriched = items.map((it) => {
    if (!Number.isFinite(it.weightKg) || it.weightKg < 0) {
      throw new Error(`وزن کالا در پرونده واردات (${it.productName}) نمی‌تواند منفی یا نامعتبر باشد.`);
    }
    if (!Number.isFinite(it.foreignUnitPrice) || it.foreignUnitPrice < 0) {
      throw new Error(`فی ارزی کالا در پرونده واردات (${it.productName}) نمی‌تواند منفی یا نامعتبر باشد.`);
    }
    const weight = it.weightKg;
    const fxUnit = it.foreignUnitPrice;
    const foreignTotal = roundCurrency(weight * fxUnit, 2);
    const fobIrr = convertForeignToIrr(foreignTotal, exchangeRate);
    return { ...it, weightKg: weight, foreignUnitPrice: fxUnit, foreignTotal, fobIrr };
  });

  const totalForeignAmount = roundCurrency(
    enriched.reduce((s, i) => s + i.foreignTotal, 0),
    2
  );
  const totalFobIrr = assertSafeIrrNumber(
    sumIrrBigInt(enriched.map((i) => i.fobIrr)),
    'جمع ارزش ارزی FOB واردات'
  );
  const weights = enriched.map((i) => (method === 'weight' ? i.weightKg : i.foreignTotal));
  const basisTotal = weights.reduce((s, w) => s + w, 0);
  const allocatedShares =
    basisTotal > 0 ? allocateProportionalIrr(totalLandedCostsIrr, weights) : enriched.map(() => 0);

  const computedItems: ImportDossierItem[] = enriched.map((item, idx) => {
    const share = allocatedShares[idx] ?? 0;
    const totalItemLandedIrr = addIrr(item.fobIrr, share);
    const finalUnitCostIrr =
      item.weightKg > 0 ? mulDivRoundIrr(totalItemLandedIrr, 1, item.weightKg) : 0;

    return {
      productId: item.productId,
      sku: item.sku,
      productName: item.productName,
      lotNumber: item.lotNumber,
      weightKg: item.weightKg,
      cartonCount: item.cartonCount,
      foreignUnitPrice: item.foreignUnitPrice,
      foreignTotal: item.foreignTotal,
      allocatedLandedCostIrr: share,
      totalItemLandedIrr,
      finalUnitCostIrr,
    };
  });

  return {
    computedItems,
    totalForeignAmount,
    totalFobIrr,
    totalLandedCostsIrr,
    totalRecoverableVatIrr,
    grandTotalLandedIrr: addIrr(totalFobIrr, totalLandedCostsIrr),
  };
}

// ---------------- END-OF-PERIOD FX REVALUATION (تسعیر ارز) ----------------
export interface FxRevaluationRow {
  key: string;
  accountCode: string;
  accountTitle: string;
  partyId?: string;
  partyName?: string;
  currencyCode: string;
  netForeignBalance: number; // Positive = Debit foreign balance, Negative = Credit foreign balance
  historicalIrrBalance: number; // Positive = Debit IRR balance, Negative = Credit IRR balance
  currentRateToIrr: number;
  revaluedIrrBalance: number;
  revaluationDiffIrr: number; // Positive = FX Gain (سود تسعیر), Negative = FX Loss (زیان تسعیر)
}

export function computeFxRevaluationReport(
  vouchers: Voucher[],
  exchangeRates: ExchangeRateEntry[],
  currencies: CurrencyDefinition[],
  asOfDate: string = getTodayShamsi()
): FxRevaluationRow[] {
  // Only monetary asset/liability accounts (101xx, 102xx, 103xx, 104xx, 301xx, 302xx) are revalued under IAS 21 / Iranian Accounting Standard 16
  const isMonetaryFxAccount = (code: string) =>
    code.startsWith('101') ||
    code.startsWith('102') ||
    code.startsWith('103') ||
    code.startsWith('104') ||
    code.startsWith('301') ||
    code.startsWith('302');

  const buckets = new Map<
    string,
    {
      accountCode: string;
      accountTitle: string;
      partyId?: string;
      partyName?: string;
      currencyCode: string;
      netForeign: number;
      netIrr: number;
    }
  >();

  for (const v of vouchers) {
    if (v.status === 'draft') continue;
    if (asOfDate && v.date > asOfDate) continue;
    const voucherIsFx = isForeignCurrency(v.currencyCode);
    const voucherCode = voucherIsFx ? normalizeCurrencyCode(v.currencyCode) : '';
    const rate = v.exchangeRate && v.exchangeRate > 0 ? v.exchangeRate : 1;

    for (const line of v.lines) {
      if (!isMonetaryFxAccount(line.accountCode)) continue;

      const lineFxCode = line.fxCurrencyCode && isForeignCurrency(line.fxCurrencyCode)
        ? normalizeCurrencyCode(line.fxCurrencyCode)
        : undefined;
      const effectiveCode = lineFxCode || (voucherIsFx ? voucherCode : undefined);
      if (!effectiveCode) continue;

      const hasExplicitFx = line.foreignDebit !== undefined || line.foreignCredit !== undefined;
      // If a mixed-currency voucher (like import clearance) explicitly marks a Rial line with 0/0 and no fxCurrencyCode, skip it!
      if (
        hasExplicitFx &&
        !lineFxCode &&
        (line.foreignDebit ?? 0) === 0 &&
        (line.foreignCredit ?? 0) === 0
      ) {
        continue;
      }

      const fxDr = hasExplicitFx
        ? Number(line.foreignDebit) || 0
        : line.debit > 0
          ? roundCurrency(line.debit / rate, 2)
          : 0;
      const fxCr = hasExplicitFx
        ? Number(line.foreignCredit) || 0
        : line.credit > 0
          ? roundCurrency(line.credit / rate, 2)
          : 0;

      const key = `${line.accountCode}__${line.partyId || '_'}__${effectiveCode}`;
      const existing = buckets.get(key) || {
        accountCode: line.accountCode,
        accountTitle: line.accountTitle,
        partyId: line.partyId,
        partyName: line.partyName,
        currencyCode: effectiveCode,
        netForeign: 0,
        netIrr: 0,
      };

      existing.netForeign = roundCurrency(existing.netForeign + fxDr - fxCr, 2);
      existing.netIrr = addIrr(existing.netIrr, subIrr(toExactIrr(line.debit ?? 0), toExactIrr(line.credit ?? 0)));
      buckets.set(key, existing);
    }
  }

  const rows: FxRevaluationRow[] = [];
  for (const [key, b] of buckets.entries()) {
    if (Math.abs(b.netForeign) < 0.01 && Math.abs(b.netIrr) < 1) continue;
    const eff = getEffectiveExchangeRate(b.currencyCode, asOfDate, exchangeRates, currencies);
    const revaluedIrr = convertForeignToIrr(b.netForeign, eff.rateToIrr);
    // For net debit (asset > 0): higher revalued IRR = FX Gain (+).
    // For net credit (liability < 0): less negative revalued IRR = FX Gain (+), more negative = FX Loss (-).
    // In both signed cases: diff = revaluedIrr - b.netIrr!
    const revaluationDiffIrr = subIrr(revaluedIrr, b.netIrr);
    rows.push({
      key,
      accountCode: b.accountCode,
      accountTitle: b.accountTitle,
      partyId: b.partyId,
      partyName: b.partyName,
      currencyCode: b.currencyCode,
      netForeignBalance: b.netForeign,
      historicalIrrBalance: b.netIrr,
      currentRateToIrr: eff.rateToIrr,
      revaluedIrrBalance: revaluedIrr,
      revaluationDiffIrr,
    });
  }

  return rows.sort((a, b) => Math.abs(b.revaluationDiffIrr) - Math.abs(a.revaluationDiffIrr));
}

// ---------------- RECEIVABLES AGING REPORT (گزارش سنی مطالبات) ----------------
export interface AgingBucketRow {
  partyId: string;
  partyCode: string;
  partyName: string;
  phone?: string;
  totalReceivable: number;
  bucket0to30: number;
  bucket31to60: number;
  bucket61to90: number;
  bucketOver90: number;
  oldestInvoiceDate?: string;
  maxOverdueDays: number;
}

export function computeReceivablesAging(
  parties: Party[],
  invoices: Invoice[],
  partyBalances: Map<string, number>,
  todayShamsi: string = getTodayShamsi()
): AgingBucketRow[] {
  const rows: AgingBucketRow[] = [];

  for (const p of parties) {
    const balance = toExactIrr(partyBalances.get(p.id) ?? 0);
    if (balance <= 0) continue; // Only positive debtors (مطالبات)

    // Match open receivable balance against most recent credit sales invoices (FIFO settlement)
    const salesInvs = invoices
      .filter((inv) => inv.partyId === p.id && inv.invoiceType === 'sale' && inv.status !== 'cancelled')
      .sort((a, b) => b.date.localeCompare(a.date));

    let remaining = balance;
    let b0 = 0;
    let b31 = 0;
    let b61 = 0;
    let b90 = 0;
    let maxDays = 0;
    let oldestDate: string | undefined;

    for (const inv of salesInvs) {
      if (remaining <= 0) break;
      const cap = Math.max(toExactIrr(inv.creditAmount ?? 0), toExactIrr(inv.grandTotal ?? 0));
      const portion = Math.min(remaining, cap);
      if (portion <= 0) continue;
      const age = Math.max(0, diffShamsiDays(inv.date, todayShamsi) ?? 0);
      if (age > maxDays) {
        maxDays = age;
        oldestDate = inv.date;
      }
      if (age <= 30) b0 = addIrr(b0, portion);
      else if (age <= 60) b31 = addIrr(b31, portion);
      else if (age <= 90) b61 = addIrr(b61, portion);
      else b90 = addIrr(b90, portion);
      remaining = subIrr(remaining, portion);
    }

    // Any residual opening balance older than listed invoices goes to >90 days
    if (remaining > 0) {
      b90 = addIrr(b90, remaining);
      maxDays = Math.max(maxDays, 95);
    }

    rows.push({
      partyId: p.id,
      partyCode: p.code,
      partyName: p.name,
      phone: p.phone,
      totalReceivable: balance,
      bucket0to30: b0,
      bucket31to60: b31,
      bucket61to90: b61,
      bucketOver90: b90,
      oldestInvoiceDate: oldestDate,
      maxOverdueDays: maxDays,
    });
  }

  return rows.sort((a, b) => b.totalReceivable - a.totalReceivable);
}

// ---------------- BROKER / INTERMEDIARY COMMISSIONS ----------------
export interface BrokerCommissionRow {
  partyId: string;
  partyCode: string;
  partyName: string;
  commissionRate: number;
  invoiceCount: number;
  totalSalesIrr: number;
  totalWeightKg: number;
  commissionAmountIrr: number;
}

export function computeBrokerCommissions(
  parties: Party[],
  invoices: Invoice[]
): BrokerCommissionRow[] {
  const brokers = parties.filter((p) => p.partyType === 'intermediary' || (p.commissionRate ?? 0) > 0);
  const validSales = invoices.filter((i) => i.invoiceType === 'sale' && i.status !== 'cancelled');

  return brokers.map((b) => {
    const matched = validSales.filter((inv) => inv.intermediaryId === b.id);
    const totalSalesIrr = matched.reduce(
      (s, i) => addIrr(s, Math.max(0, subIrr(toExactIrr(i.subtotal), toExactIrr(i.discount)))),
      0
    );
    const totalWeightKg = matched.reduce(
      (s, i) => s + i.items.reduce((is, it) => is + (it.quantity || 0), 0),
      0
    );
    const rate = b.commissionRate ?? 1.5;
    const commissionAmountIrr = percentOfIrr(totalSalesIrr, rate);
    return {
      partyId: b.id,
      partyCode: b.code,
      partyName: b.name,
      commissionRate: rate,
      invoiceCount: matched.length,
      totalSalesIrr,
      totalWeightKg,
      commissionAmountIrr,
    };
  });
}

export interface BrokerInvoiceCollectionDetail {
  invoiceId: string;
  invoiceNumber: string;
  date: string;
  customerId: string;
  customerName: string;
  status: Invoice['status'];
  grandTotalIrr: number;
  commissionBaseIrr: number;
  cashBankCollectedIrr: number;
  clearedChequesIrr: number;
  laterCreditCollectedIrr: number;
  pendingChequesIrr: number;
  bouncedChequesIrr: number;
  openCreditIrr: number;
  actualCollectedIrr: number;
  collectionRatioPct: number;
  earnedCommissionIrr: number;
  pendingCommissionIrr: number;
  totalAccrualCommissionIrr: number;
}

export interface BrokerCollectionCommissionRow {
  partyId: string;
  partyCode: string;
  partyName: string;
  commissionRate: number;
  invoiceCount: number;
  returnCount: number;
  totalWeightKg: number;
  totalSalesBaseIrr: number;
  totalReturnsBaseIrr: number;
  netSalesBaseIrr: number;
  totalGrandSalesIrr: number;
  actualCollectedIrr: number;
  cashBankCollectedIrr: number;
  clearedChequesIrr: number;
  laterCreditCollectedIrr: number;
  pendingChequesIrr: number;
  bouncedChequesIrr: number;
  openCreditIrr: number;
  collectionRatioPct: number;
  totalAccrualCommissionIrr: number;
  earnedCommissionIrr: number;
  pendingCommissionIrr: number;
  alreadySettledIrr: number;
  remainingPayableIrr: number;
  remainingAccrualPayableIrr: number;
  invoices: BrokerInvoiceCollectionDetail[];
}

export function computeCollectionBasedCommissions(params: {
  parties: Party[];
  invoices: Invoice[];
  cheques: Cheque[];
  vouchers: Voucher[];
  partyBalances: Map<string, number>;
  excludeVat?: boolean;
}): BrokerCollectionCommissionRow[] {
  const { parties, invoices, cheques, vouchers, partyBalances, excludeVat = true } = params;
  const brokers = parties.filter((p) => p.partyType === 'intermediary' || (p.commissionRate ?? 0) > 0);
  const activeInvoices = invoices.filter((i) => i.status !== 'cancelled');
  const validSales = activeInvoices.filter((i) => i.invoiceType === 'sale');
  const validReturns = activeInvoices.filter((i) => i.invoiceType === 'sale_return');

  // Pre-aggregate customer cheque stats (receivable only)
  const customerChequeStats = new Map<
    string,
    { cleared: number; pending: number; bounced: number }
  >();
  for (const ch of cheques) {
    if (ch.direction !== 'receivable' || ch.status === 'cancelled') continue;
    const prev = customerChequeStats.get(ch.partyId) ?? { cleared: 0, pending: 0, bounced: 0 };
    const amt = toExactIrr(ch.amount ?? 0);
    if (ch.status === 'cleared') prev.cleared = addIrr(prev.cleared, amt);
    else if (ch.status === 'bounced') prev.bounced = addIrr(prev.bounced, amt);
    else prev.pending = addIrr(prev.pending, amt); // in_box, deposited, endorsed
    customerChequeStats.set(ch.partyId, prev);
  }

  // Pre-compute post-invoice credit collection pool per customer (FIFO allocation to open credit invoices)
  const customerCreditAllocation = new Map<string, Map<string, number>>();
  const salesByCustomer = new Map<string, Invoice[]>();
  for (const inv of validSales) {
    const list = salesByCustomer.get(inv.partyId) ?? [];
    list.push(inv);
    salesByCustomer.set(inv.partyId, list);
  }

  for (const [customerId, custInvoices] of salesByCustomer.entries()) {
    const openCreditInvoices = custInvoices
      .filter((inv) => inv.status !== 'settled' && (inv.creditAmount || 0) > 0)
      .sort((a, b) => a.date.localeCompare(b.date));
    const totalOpenCreditInvoiced = openCreditInvoices.reduce(
      (sum, inv) => addIrr(sum, Math.max(0, toExactIrr(inv.creditAmount ?? 0))),
      0
    );
    const currentCustomerDebt = Math.max(0, toExactIrr(partyBalances.get(customerId) ?? 0));
    // Any drop in customer debt below total invoiced open credit means subsequent treasury receipts settled older credit
    let collectedCreditPool = Math.max(0, subIrr(totalOpenCreditInvoiced, currentCustomerDebt));
    const allocMap = new Map<string, number>();
    for (const inv of openCreditInvoices) {
      if (collectedCreditPool <= 0) break;
      const creditPart = Math.max(0, toExactIrr(inv.creditAmount ?? 0));
      const allocated = Math.min(creditPart, collectedCreditPool);
      if (allocated > 0) {
        allocMap.set(inv.id, allocated);
        collectedCreditPool = subIrr(collectedCreditPool, allocated);
      }
    }
    customerCreditAllocation.set(customerId, allocMap);
  }

  // Compute already settled/posted commission amounts per broker from non-reversal vouchers
  const reversedVoucherIds = new Set<string>(
    vouchers.map((v) => v.reversalOfVoucherId).filter((id): id is string => Boolean(id))
  );
  const settledByBroker = new Map<string, number>();
  for (const v of vouchers) {
    if (v.reversalOfVoucherId || reversedVoucherIds.has(v.id)) continue;
    const hasCommissionExpense = v.lines.some(
      (l) => l.accountCode === '80501' && (l.debit || 0) > 0
    );
    if (!hasCommissionExpense) continue;
    const commissionDebit = v.lines
      .filter((l) => l.accountCode === '80501')
      .reduce((s, l) => addIrr(s, toExactIrr(l.debit ?? 0)), 0);
    if (commissionDebit <= 0) continue;

    // Match broker via line.partyId first, then fallback to description matching broker name
    const partyIdsInVoucher = Array.from(
      new Set(v.lines.map((l) => l.partyId).filter((id): id is string => Boolean(id)))
    );
    const matchedBroker =
      brokers.find((b) => partyIdsInVoucher.includes(b.id)) ||
      brokers.find((b) => v.description.includes(b.name));
    if (matchedBroker) {
      settledByBroker.set(
        matchedBroker.id,
        addIrr(settledByBroker.get(matchedBroker.id) ?? 0, commissionDebit)
      );
    }
  }

  return brokers.map((broker) => {
    const rate = broker.commissionRate ?? 1.5;
    const matchedSales = validSales
      .filter((inv) => inv.intermediaryId === broker.id)
      .sort((a, b) => b.date.localeCompare(a.date));
    const matchedSaleIds = new Set(matchedSales.map((s) => s.id));
    const matchedReturns = validReturns.filter(
      (ret) =>
        ret.intermediaryId === broker.id ||
        (ret.sourceInvoiceId ? matchedSaleIds.has(ret.sourceInvoiceId) : false)
    );

    const totalReturnsBaseIrr = matchedReturns.reduce(
      (s, r) =>
        addIrr(
          s,
          excludeVat
            ? Math.max(0, subIrr(toExactIrr(r.subtotal ?? 0), toExactIrr(r.discount ?? 0)))
            : toExactIrr(r.grandTotal ?? 0)
        ),
      0
    );

    let totalSalesBaseIrr = 0;
    let totalGrandSalesIrr = 0;
    let totalWeightKg = 0;
    let actualCollectedIrr = 0;
    let cashBankCollectedIrr = 0;
    let clearedChequesIrr = 0;
    let laterCreditCollectedIrr = 0;
    let pendingChequesIrr = 0;
    let bouncedChequesIrr = 0;
    let openCreditIrr = 0;

    const invoiceDetails: BrokerInvoiceCollectionDetail[] = matchedSales.map((inv) => {
      const grandTotal = Math.max(0, toExactIrr(inv.grandTotal ?? 0));
      const commissionBase = excludeVat
        ? Math.max(0, subIrr(toExactIrr(inv.subtotal ?? 0), toExactIrr(inv.discount ?? 0)))
        : grandTotal;
      const weight = inv.items.reduce((sum, it) => sum + (it.quantity || 0), 0);

      const invCashBank = Math.min(
        grandTotal,
        addIrr(toExactIrr(inv.paidCash ?? 0), toExactIrr(inv.paidBank ?? 0))
      );
      let invClearedCh = 0;
      let invPendingCh = 0;
      let invBouncedCh = 0;
      let invLaterCredit = 0;
      let invOpenCredit = 0;

      if (inv.status === 'settled') {
        invClearedCh = Math.max(0, toExactIrr(inv.paidCheque ?? 0));
        invLaterCredit = Math.max(0, subIrr(grandTotal, addIrr(invCashBank, invClearedCh)));
        invOpenCredit = 0;
      } else {
        const paidCh = Math.max(0, toExactIrr(inv.paidCheque ?? 0));
        if (paidCh > 0) {
          const chStats = customerChequeStats.get(inv.partyId);
          const totalCh = chStats ? addIrr(chStats.cleared, chStats.pending, chStats.bounced) : 0;
          if (totalCh > 0 && chStats) {
            invClearedCh = mulDivRoundIrr(paidCh, chStats.cleared, totalCh);
            invBouncedCh = mulDivRoundIrr(paidCh, chStats.bounced, totalCh);
            invPendingCh = Math.max(0, subIrr(paidCh, addIrr(invClearedCh, invBouncedCh)));
          } else {
            // Cheque entered on invoice without cleared status yet -> stays pending until cleared
            invPendingCh = paidCh;
          }
        }
        const creditPart = Math.max(0, toExactIrr(inv.creditAmount ?? 0));
        const allocatedLater = customerCreditAllocation.get(inv.partyId)?.get(inv.id) ?? 0;
        invLaterCredit = Math.min(creditPart, allocatedLater);
        invOpenCredit = Math.max(0, subIrr(creditPart, invLaterCredit));
      }

      const invCollected = Math.min(grandTotal, addIrr(invCashBank, invClearedCh, invLaterCredit));
      const ratio = grandTotal > 0 ? Math.min(1, invCollected / grandTotal) : 0;
      const totalAccrualComm = percentOfIrr(commissionBase, rate);
      const earnedComm =
        grandTotal > 0 ? mulDivRoundIrr(totalAccrualComm, invCollected, grandTotal) : 0;
      const pendingComm = Math.max(0, subIrr(totalAccrualComm, earnedComm));

      totalSalesBaseIrr = addIrr(totalSalesBaseIrr, commissionBase);
      totalGrandSalesIrr = addIrr(totalGrandSalesIrr, grandTotal);
      totalWeightKg += weight;
      actualCollectedIrr = addIrr(actualCollectedIrr, invCollected);
      cashBankCollectedIrr = addIrr(cashBankCollectedIrr, invCashBank);
      clearedChequesIrr = addIrr(clearedChequesIrr, invClearedCh);
      laterCreditCollectedIrr = addIrr(laterCreditCollectedIrr, invLaterCredit);
      pendingChequesIrr = addIrr(pendingChequesIrr, invPendingCh);
      bouncedChequesIrr = addIrr(bouncedChequesIrr, invBouncedCh);
      openCreditIrr = addIrr(openCreditIrr, invOpenCredit);

      return {
        invoiceId: inv.id,
        invoiceNumber: inv.invoiceNumber,
        date: inv.date,
        customerId: inv.partyId,
        customerName: inv.partyName,
        status: inv.status,
        grandTotalIrr: grandTotal,
        commissionBaseIrr: commissionBase,
        cashBankCollectedIrr: invCashBank,
        clearedChequesIrr: invClearedCh,
        laterCreditCollectedIrr: invLaterCredit,
        pendingChequesIrr: invPendingCh,
        bouncedChequesIrr: invBouncedCh,
        openCreditIrr: invOpenCredit,
        actualCollectedIrr: invCollected,
        collectionRatioPct: Math.round(ratio * 1000) / 10,
        earnedCommissionIrr: earnedComm,
        pendingCommissionIrr: pendingComm,
        totalAccrualCommissionIrr: totalAccrualComm,
      };
    });

    // Deduct sale returns proportionally from commission
    const returnCommissionDeduction = percentOfIrr(totalReturnsBaseIrr, rate);
    const netSalesBaseIrr = Math.max(0, subIrr(totalSalesBaseIrr, totalReturnsBaseIrr));
    const rawAccrualComm = invoiceDetails.reduce((s, d) => addIrr(s, d.totalAccrualCommissionIrr), 0);
    const rawEarnedComm = invoiceDetails.reduce((s, d) => addIrr(s, d.earnedCommissionIrr), 0);
    const totalAccrualCommissionIrr = Math.max(0, subIrr(rawAccrualComm, returnCommissionDeduction));
    const earnedCommissionIrr = Math.max(0, subIrr(rawEarnedComm, returnCommissionDeduction));
    const pendingCommissionIrr = Math.max(0, subIrr(totalAccrualCommissionIrr, earnedCommissionIrr));
    const alreadySettledIrr = settledByBroker.get(broker.id) ?? 0;
    const remainingPayableIrr = Math.max(0, subIrr(earnedCommissionIrr, alreadySettledIrr));
    const remainingAccrualPayableIrr = Math.max(0, subIrr(totalAccrualCommissionIrr, alreadySettledIrr));
    const collectionRatioPct =
      totalGrandSalesIrr > 0
        ? Math.min(100, Math.round((actualCollectedIrr / totalGrandSalesIrr) * 1000) / 10)
        : 0;

    return {
      partyId: broker.id,
      partyCode: broker.code,
      partyName: broker.name,
      commissionRate: rate,
      invoiceCount: matchedSales.length,
      returnCount: matchedReturns.length,
      totalWeightKg: Math.round(totalWeightKg * 100) / 100,
      totalSalesBaseIrr,
      totalReturnsBaseIrr,
      netSalesBaseIrr,
      totalGrandSalesIrr,
      actualCollectedIrr,
      cashBankCollectedIrr,
      clearedChequesIrr,
      laterCreditCollectedIrr,
      pendingChequesIrr,
      bouncedChequesIrr,
      openCreditIrr,
      collectionRatioPct,
      totalAccrualCommissionIrr,
      earnedCommissionIrr,
      pendingCommissionIrr,
      alreadySettledIrr,
      remainingPayableIrr,
      remainingAccrualPayableIrr,
      invoices: invoiceDetails,
    };
  });
}

// ---------------- PERSIAN NUMBER TO WORDS (FOR SAYADI CHEQUE PRINT) ----------------
const ONES = ['', 'یک', 'دو', 'سه', 'چهار', 'پنج', 'شش', 'هفت', 'هشت', 'نه'];
const TEENS = ['ده', 'یازده', 'دوازده', 'سیزده', 'چهارده', 'پانزده', 'شانزده', 'هفده', 'هجده', 'نوزده'];
const TENS = ['', '', 'بیست', 'سی', 'چهل', 'پنجاه', 'شصت', 'هفتاد', 'هشتاد', 'نود'];
const HUNDREDS = ['', 'یکصد', 'دویست', 'سیصد', 'چهارصد', 'پانصد', 'ششصد', 'هفتصد', 'هشتصد', 'نهصد'];
const SCALES = ['', 'هزار', 'میلیون', 'میلیارد', 'هزار میلیارد'];

function threeDigitsToPersian(n: number): string {
  const parts: string[] = [];
  const h = Math.floor(n / 100);
  const rem = n % 100;
  if (h > 0) parts.push(HUNDREDS[h]);
  if (rem >= 10 && rem < 20) {
    parts.push(TEENS[rem - 10]);
  } else {
    const t = Math.floor(rem / 10);
    const o = rem % 10;
    if (t > 0) parts.push(TENS[t]);
    if (o > 0) parts.push(ONES[o]);
  }
  return parts.join(' و ');
}

export function numberToPersianWords(amount: number, suffix = 'ریال تمام'): string {
  const abs = Math.round(Math.abs(Number(amount) || 0));
  if (abs === 0) return `صفر ${suffix}`;
  const groups: string[] = [];
  let n = abs;
  let scaleIdx = 0;
  while (n > 0 && scaleIdx < SCALES.length) {
    const chunk = n % 1000;
    if (chunk > 0) {
      const words = threeDigitsToPersian(chunk);
      groups.unshift(SCALES[scaleIdx] ? `${words} ${SCALES[scaleIdx]}` : words);
    }
    n = Math.floor(n / 1000);
    scaleIdx += 1;
  }
  return `${groups.join(' و ')} ${suffix}`.trim();
}

// ---------------- OFFICIAL STATUTORY EXPORTS (TAMIN DSK / TTMS / MOADIAN JSON) ----------------

/** Escapes CSV cell values and neutralizes spreadsheet formula injection (=, +, -, @, tab, CR). */
export function sanitizeCsvCell(value: string | number | null | undefined, alwaysQuote = false): string {
  const raw = String(value ?? '').replace(/\r?\n/g, ' ').trim();
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  const escaped = safe.replace(/"/g, '""');
  if (alwaysQuote || /[",]/.test(escaped)) {
    return `"${escaped}"`;
  }
  return escaped;
}

export function buildTaminDskFiles(
  employees: Employee[],
  profile: CompanyProfile,
  monthLabel: string,
  periodDays = 30
): { karFile: string; worFile: string } {
  if (!Number.isInteger(periodDays) || periodDays < 1 || periodDays > 31) {
    throw new Error('تعداد روزهای دوره بیمه باید عدد صحیح بین ۱ تا ۳۱ باشد.');
  }
  const active = employees.filter((e) => e.active);
  const fy = profile.fiscalYear || '1405';
  assertStatutoryParamsVerified(getStatutoryParamsForYear(fy, profile.statutoryParamsByYear), 'فایل تأمین اجتماعی');
  if (!/^[0-9]{11}$/.test(String(profile.nationalId || ''))) {
    throw new Error('شناسه ملی ۱۱ رقمی شرکت برای فایل تأمین اجتماعی ثبت نشده یا نامعتبر است.');
  }
  let totalGross = 0;
  let totalEmpIns = 0;
  let totalCompIns = 0;

  const worLines = active.map((emp, idx) => {
    const calc = calculateEmployeePayroll(emp, fy, profile.statutoryParamsByYear, periodDays);
    totalGross += calc.grossPay;
    totalEmpIns += calc.employeeInsurance;
    totalCompIns += calc.employerInsurance;
    return [
      idx + 1,
      sanitizeCsvCell(emp.personnelCode),
      sanitizeCsvCell(emp.fullName, true),
      sanitizeCsvCell(emp.department, true),
      periodDays,
      calc.insurableBase,
      calc.employeeInsurance,
      calc.employerInsurance,
      calc.employeeInsurance + calc.employerInsurance,
    ].join(',');
  });

  const karHeader = 'WORKSHOP_NAME,NATIONAL_ID,FISCAL_YEAR,PERIOD,EMPLOYEE_COUNT,TOTAL_GROSS_IRR,EMP_INS_7PCT,COMP_INS_23PCT,TOTAL_TAMIN_30PCT';
  const karRow = [
    sanitizeCsvCell(profile.companyName, true),
    sanitizeCsvCell(profile.nationalId),
    sanitizeCsvCell(fy),
    sanitizeCsvCell(monthLabel, true),
    active.length,
    totalGross,
    totalEmpIns,
    totalCompIns,
    totalEmpIns + totalCompIns,
  ].join(',');

  const worHeader = 'ROW,PERSONNEL_CODE,FULL_NAME,DEPARTMENT,WORK_DAYS,INSURABLE_WAGE_IRR,EMP_SHARE_7PCT,EMPLOYER_SHARE_23PCT,TOTAL_INSURANCE_IRR';
  return {
    karFile: '\uFEFF' + [karHeader, karRow].join('\n'),
    worFile: '\uFEFF' + [worHeader, ...worLines].join('\n'),
  };
}

export function getIranPayrollTaxBenefitExemptionProration(monthLabel: string, fiscalYear: string): number {
  if (fiscalYear !== '1405') return 0;
  const normalized = String(monthLabel || '')
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .toLowerCase();
  const monthNames = [
    ['فروردین', 'farvardin'],
    ['اردیبهشت', 'ordibehesht'],
    ['خرداد', 'khordad'],
    ['تیر', 'tir'],
    ['مرداد', 'mordad'],
    ['شهریور', 'shahrivar'],
    ['مهر', 'mehr'],
    ['آبان', 'aban'],
    ['آذر', 'azar'],
    ['دی', 'dey'],
    ['بهمن', 'bahman'],
    ['اسفند', 'esfand'],
  ];
  const numericMonth = normalized.match(/(?:^|\D)(0?[1-9]|1[0-2])(?:\D|$)/)?.[1];
  const monthIndex = numericMonth
    ? Number(numericMonth) - 1
    : monthNames.findIndex((aliases) => aliases.some((alias) => normalized.includes(alias)));
  if (monthIndex < 0 || monthIndex > 11) {
    throw new Error('ماه دوره مالیاتی ۱۴۰۵ قابل تشخیص نیست؛ خروجی رسمی مالیات حقوق متوقف شد.');
  }
  if (monthIndex < 6) {
    throw new Error('برای دوره‌های پیش از ۲۷ مهر ۱۴۰۵، قاعده تجمیعی «حد متعارف» بخشنامه ۲۰۰/۱۴۰۳/۳۹ و نسبت سالانه مربوط در این موتور پیاده‌سازی نشده است؛ خروجی رسمی مالیات حقوق تا تطبیق حسابدار متوقف شد.');
  }
  if (monthIndex === 6) {
    throw new Error('بخشنامه جدید از ۲۷ مهر ۱۴۰۵ نافذ است؛ نحوه اعمال آن بر کل ماه مهر یا فقط روزهای پس از صدور نیازمند تأیید حسابدار است و خروجی رسمی متوقف شد.');
  }
  // Circular 200/1405/59 replaced the prior aggregate "customary limit" rule from 1405/07/27.
  return 1;
}

export function buildTtmsSalaryCsv(
  employees: Employee[],
  profile: CompanyProfile,
  monthLabel: string,
  periodDays = 30
): string {
  if (!Number.isInteger(periodDays) || periodDays < 1 || periodDays > 31) {
    throw new Error('تعداد روزهای دوره حقوق باید عدد صحیح بین ۱ تا ۳۱ باشد.');
  }
  const active = employees.filter((e) => e.active);
  const fy = profile.fiscalYear || '1405';
  assertStatutoryParamsVerified(getStatutoryParamsForYear(fy, profile.statutoryParamsByYear), 'فایل مالیات حقوق');
  const taxBenefitExemptionProration = getIranPayrollTaxBenefitExemptionProration(monthLabel, fy);
  if (!/^[0-9]{12}$/.test(String(profile.economicCode || ''))) {
    throw new Error('کد اقتصادی ۱۲ رقمی شرکت برای فایل مالیات حقوق ثبت نشده یا نامعتبر است.');
  }
  const header = 'COMPANY,ECONOMIC_CODE,PERIOD,PERSONNEL_CODE,FULL_NAME,GROSS_SALARY_IRR,INSURANCE_DEDUCTION_IRR,TAXABLE_INCOME_IRR,SALARY_TAX_IRR,NET_PAYABLE_IRR';
  const lines = active.map((emp) => {
    const calc = calculateEmployeePayroll(emp, fy, profile.statutoryParamsByYear, periodDays, taxBenefitExemptionProration);
    return [
      sanitizeCsvCell(profile.companyName, true),
      sanitizeCsvCell(profile.economicCode || ''),
      sanitizeCsvCell(monthLabel, true),
      sanitizeCsvCell(emp.personnelCode),
      sanitizeCsvCell(emp.fullName, true),
      calc.grossPay,
      calc.employeeInsurance,
      calc.taxableIncome,
      calc.incomeTax,
      calc.netPay,
    ].join(',');
  });
  return '\uFEFF' + [header, ...lines].join('\n');
}

export function buildMoadianInvoiceJson(
  invoice: Invoice,
  profile: CompanyProfile,
  party?: Party
): string {
  const statutoryParams = getStatutoryParamsForYear(profile.fiscalYear || '1405', profile.statutoryParamsByYear);
  assertStatutoryParamsVerified(statutoryParams, 'صورتحساب سامانه مؤدیان');
  if (!/^[A-Za-z0-9]{22}$/.test(String(invoice.taxSerial || ''))) {
    throw new Error('شناسه یکتای مالیاتی ۲۲ کاراکتری صورتحساب معتبر نیست؛ شناسه نمونه تولید نمی‌شود.');
  }
  const sellerTaxId = String(profile.economicCode || profile.nationalId || '').trim();
  if (!/^[0-9]{11,12}$/.test(sellerTaxId)) {
    throw new Error('شناسه مالیاتی فروشنده باید شناسه ملی ۱۱ رقمی یا کد اقتصادی ۱۲ رقمی معتبر باشد.');
  }
  const vatRatePercent = Math.round(statutoryParams.vatRate * 100);
  const payload = {
    schema: 'BILLION-MOADIAN-DRAFT-NOT-VALIDATED',
    submissionReady: false,
    schemaStatus: 'draft_not_validated_against_official_sandbox',
    generatedAt: new Date().toISOString(),
    header: {
      taxid: invoice.taxSerial,
      indatim: invoice.date,
      inty: 1, // نوع اول (بنگاه به بنگاه B2B)
      inno: invoice.invoiceNumber,
      inp: 1, // الگوی فروش کالا
      ins: invoice.status === 'cancelled' ? 3 : 1, // 1=اصلی، 3=ابطالی
      tins: sellerTaxId,
      sellerName: profile.companyName,
      tinb: party?.economicCode || party?.nationalId || '',
      buyerName: invoice.partyName,
      tob: party?.nationalId && party.nationalId.length === 11 ? 2 : 1,
      setm: invoice.creditAmount > 0 && invoice.paidCash + invoice.paidBank + invoice.paidCheque > 0 ? 3 : invoice.creditAmount > 0 ? 2 : 1,
      tprdis: invoice.subtotal,
      tdis: invoice.discount,
      tadis: Math.max(0, invoice.subtotal - invoice.discount),
      tvam: invoice.vatAmount,
      tbill: invoice.grandTotal,
      ...(isForeignCurrency(invoice.currencyCode)
        ? {
            cut: normalizeCurrencyCode(invoice.currencyCode),
            exr: invoice.exchangeRate || 1,
            foreignGrandTotal: invoice.foreignGrandTotal ?? 0,
          }
        : { cut: BASE_CURRENCY_CODE }),
    },
    body: invoice.items.map((it, idx) => ({
      row: idx + 1,
      sstid: it.sku,
      sstt: it.productName,
      mu: it.unit,
      am: it.quantity,
      cartonCount: it.cartonCount ?? 0,
      lotNumber: it.lotNumber ?? '',
      fee: it.unitPrice,
      prdis: mulQtyByIrr(it.quantity, it.unitPrice),
      dis: it.discount,
      adis: Math.max(0, subIrr(mulQtyByIrr(it.quantity, it.unitPrice), toExactIrr(it.discount))),
      vra: it.vatAmount > 0 ? vatRatePercent : 0,
      vam: it.vatAmount,
      tsstam: it.lineTotal,
    })),
  };
  return JSON.stringify(payload, null, 2);
}
