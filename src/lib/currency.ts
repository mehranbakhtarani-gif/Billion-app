import {
  CurrencyDefinition,
  CurrencyUnit,
  ExchangeRateEntry,
  ExchangeRateType,
  VoucherLine,
} from '../types/accounting';
import { formatMoney, toPersianDigits } from './format';
import { assertSafeIrrNumber, IrrBoundaryError, toExactIrrBigInt } from './moneyMath';

export const BASE_CURRENCY_CODE = 'IRR';

export const RATE_TYPE_LABELS: Record<ExchangeRateType, string> = {
  market: 'بازار آزاد',
  exchange_center: 'مرکز مبادله ارز و طلا',
  nima: 'حواله / نیما',
  agreed: 'نرخ توافقی',
};

export function normalizeCurrencyCode(code?: string): string {
  const clean = (code || BASE_CURRENCY_CODE).trim().toUpperCase();
  return clean || BASE_CURRENCY_CODE;
}

export function isForeignCurrency(code?: string): boolean {
  return normalizeCurrencyCode(code) !== BASE_CURRENCY_CODE;
}

function roundDivideHalfAwayFromZero(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new IrrBoundaryError('مخرج محاسباتی باید بزرگ‌تر از صفر باشد.');
  const sign = numerator < 0n ? -1n : 1n;
  const absolute = numerator < 0n ? -numerator : numerator;
  const quotient = absolute / denominator;
  const remainder = absolute % denominator;
  return sign * (quotient + (remainder * 2n >= denominator ? 1n : 0n));
}

/** Converts a finite JS decimal to a fixed-point integer without binary-float multiplication. */
function decimalToScaledBigInt(value: number, scaleDigits: number, fieldLabel: string): bigint {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new IrrBoundaryError(`مقدار «${fieldLabel}» باید عدد متناهی باشد.`);
  }
  const match = /^([+-]?)(\\d+)(?:\\.(\\d*))?(?:e([+-]?\\d+))?$/i.exec(String(value));
  if (!match) throw new IrrBoundaryError(`قالب مقدار «${fieldLabel}» معتبر نیست.`);
  const sign = match[1] === '-' ? -1n : 1n;
  const fraction = match[3] || '';
  const exponent = Number(match[4] || 0) - fraction.length + scaleDigits;
  let scaled = BigInt(`${match[2]}${fraction}`);
  if (exponent >= 0) scaled *= 10n ** BigInt(exponent);
  else scaled = roundDivideHalfAwayFromZero(scaled, 10n ** BigInt(-exponent));
  return sign * scaled;
}

function resolveCurrencyDecimals(decimalPlaces: number): number {
  if (!Number.isInteger(decimalPlaces) || decimalPlaces < 0 || decimalPlaces > 4) {
    throw new IrrBoundaryError('تعداد رقم اعشار ارز باید عدد صحیحی بین صفر تا چهار باشد.');
  }
  return decimalPlaces;
}

export function roundCurrency(amount: number, decimalPlaces = 2): number {
  const decimals = resolveCurrencyDecimals(decimalPlaces);
  const scaled = decimalToScaledBigInt(amount, decimals, 'مبلغ ارزی');
  return assertSafeIrrNumber(scaled, 'مبلغ ارزی پس از گردکردن') / 10 ** decimals;
}

export function convertForeignToIrr(foreignAmount: number, rateToIrr: number): number {
  if (!Number.isFinite(foreignAmount)) {
    throw new IrrBoundaryError('مبلغ ارز خارجی باید عدد متناهی باشد.');
  }
  if (!Number.isFinite(rateToIrr) || rateToIrr <= 0) {
    throw new IrrBoundaryError('نرخ تبدیل ارز باید عدد متناهی و بزرگ‌تر از صفر باشد.');
  }
  if (foreignAmount === 0) return 0;

  // Six decimal places on both operands; multiplication and final Rial rounding stay in BigInt.
  const amountScaled = decimalToScaledBigInt(foreignAmount, 6, 'مبلغ ارز خارجی');
  const rateScaled = decimalToScaledBigInt(rateToIrr, 6, 'نرخ تبدیل ارز');
  if (rateScaled <= 0n) throw new IrrBoundaryError('نرخ تبدیل ارز پس از نرمال‌سازی باید بزرگ‌تر از صفر باشد.');
  const rialBig = roundDivideHalfAwayFromZero(amountScaled * rateScaled, 1_000_000_000_000n);
  return assertSafeIrrNumber(rialBig, 'حاصل تبدیل ارز به ریال');
}

export function convertIrrToForeign(
  irrAmount: number,
  rateToIrr: number,
  decimalPlaces = 2
): number {
  const decimals = resolveCurrencyDecimals(decimalPlaces);
  const irrBig = toExactIrrBigInt(irrAmount);
  if (!Number.isFinite(rateToIrr) || rateToIrr <= 0) {
    throw new IrrBoundaryError('نرخ تبدیل ارز باید عدد متناهی و بزرگ‌تر از صفر باشد.');
  }
  if (irrBig === 0n) return 0;
  const rateScaled = decimalToScaledBigInt(rateToIrr, 6, 'نرخ تبدیل ارز');
  if (rateScaled <= 0n) throw new IrrBoundaryError('نرخ تبدیل ارز پس از نرمال‌سازی باید بزرگ‌تر از صفر باشد.');
  const foreignScaled = roundDivideHalfAwayFromZero(
    irrBig * (10n ** BigInt(decimals)) * 1_000_000n,
    rateScaled
  );
  return assertSafeIrrNumber(foreignScaled, 'مبلغ ارز خارجی پس از تبدیل') / 10 ** decimals;
}

export interface EffectiveExchangeRateResult {
  currencyCode: string;
  rateToIrr: number;
  rateDate: string | null;
  rateType: ExchangeRateType | 'default' | 'base';
  isExactDate: boolean;
}

/**
 * Resolves the effective daily exchange rate (in IRR per 1 unit of foreign currency)
 * for a given currency and Shamsi date YYYY/MM/DD:
 *  1. Base currency (IRR) always returns 1.
 *  2. Exact match on `shamsiDate` if recorded.
 *  3. Most recent rate on or before `shamsiDate`.
 *  4. Most recent recorded rate for that currency.
 *  5. Currency definition's `defaultRateToIrr`.
 */
export function getEffectiveExchangeRate(
  currencyCode: string | undefined,
  shamsiDate: string,
  exchangeRates: ExchangeRateEntry[],
  currencies: CurrencyDefinition[]
): EffectiveExchangeRateResult {
  const code = normalizeCurrencyCode(currencyCode);
  const def = currencies.find((c) => normalizeCurrencyCode(c.code) === code);

  if (code === BASE_CURRENCY_CODE || def?.isBase) {
    return {
      currencyCode: BASE_CURRENCY_CODE,
      rateToIrr: 1,
      rateDate: shamsiDate,
      rateType: 'base',
      isExactDate: true,
    };
  }

  const matching = exchangeRates
    .filter((r) => normalizeCurrencyCode(r.currencyCode) === code && r.rateToIrr > 0)
    .sort((a, b) => b.date.localeCompare(a.date));

  const exact = matching.find((r) => r.date === shamsiDate);
  if (exact) {
    return {
      currencyCode: code,
      rateToIrr: exact.rateToIrr,
      rateDate: exact.date,
      rateType: exact.rateType,
      isExactDate: true,
    };
  }

  const onOrBefore = matching.find((r) => r.date <= shamsiDate);
  if (onOrBefore) {
    return {
      currencyCode: code,
      rateToIrr: onOrBefore.rateToIrr,
      rateDate: onOrBefore.date,
      rateType: onOrBefore.rateType,
      isExactDate: false,
    };
  }

  if (matching.length > 0) {
    // matching is sorted descending by date; pick the earliest historical rate rather than a far-future rate
    const earliest = matching[matching.length - 1];
    return {
      currencyCode: code,
      rateToIrr: earliest.rateToIrr,
      rateDate: earliest.date,
      rateType: earliest.rateType,
      isExactDate: false,
    };
  }

  if (def?.defaultRateToIrr && def.defaultRateToIrr > 0) {
    return {
      currencyCode: code,
      rateToIrr: def.defaultRateToIrr,
      rateDate: null,
      rateType: 'default',
      isExactDate: false,
    };
  }

  // Never silently pretend 1 foreign unit === 1 IRR when no rate or default exists
  return {
    currencyCode: code,
    rateToIrr: 0,
    rateDate: null,
    rateType: 'default',
    isExactDate: false,
  };
}

export interface CurrencyRateSnapshot {
  currency: CurrencyDefinition;
  latestRateToIrr: number;
  latestDate: string | null;
  latestRateType: ExchangeRateType | 'default' | 'base';
  previousRateToIrr: number | null;
  deltaIrr: number | null;
  deltaPercent: number | null;
  historyCount: number;
}

export function getCurrencyRateSnapshot(
  currency: CurrencyDefinition,
  exchangeRates: ExchangeRateEntry[]
): CurrencyRateSnapshot {
  if (currency.isBase || normalizeCurrencyCode(currency.code) === BASE_CURRENCY_CODE) {
    return {
      currency,
      latestRateToIrr: 1,
      latestDate: null,
      latestRateType: 'base',
      previousRateToIrr: null,
      deltaIrr: null,
      deltaPercent: null,
      historyCount: 0,
    };
  }

  const code = normalizeCurrencyCode(currency.code);
  const matching = exchangeRates
    .filter((r) => normalizeCurrencyCode(r.currencyCode) === code && r.rateToIrr > 0)
    .sort((a, b) => b.date.localeCompare(a.date));

  if (matching.length === 0) {
    return {
      currency,
      latestRateToIrr: currency.defaultRateToIrr,
      latestDate: null,
      latestRateType: 'default',
      previousRateToIrr: null,
      deltaIrr: null,
      deltaPercent: null,
      historyCount: 0,
    };
  }

  const latest = matching[0];
  const prev = matching.length > 1 ? matching[1] : null;
  const deltaIrr = prev ? latest.rateToIrr - prev.rateToIrr : null;
  const deltaPercent =
    prev && prev.rateToIrr > 0
      ? Number((((latest.rateToIrr - prev.rateToIrr) / prev.rateToIrr) * 100).toFixed(2))
      : null;

  return {
    currency,
    latestRateToIrr: latest.rateToIrr,
    latestDate: latest.date,
    latestRateType: latest.rateType,
    previousRateToIrr: prev?.rateToIrr ?? null,
    deltaIrr,
    deltaPercent,
    historyCount: matching.length,
  };
}

export function formatForeignNumber(amount: number, decimalPlaces = 2): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const formatted = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: decimalPlaces,
    maximumFractionDigits: decimalPlaces,
  }).format(safe);
  return toPersianDigits(formatted);
}

export function formatForeignMoney(
  amount: number,
  currencyCode: string,
  currencies?: CurrencyDefinition[],
  explicitDecimals?: number
): string {
  const code = normalizeCurrencyCode(currencyCode);
  const def = currencies?.find((c) => normalizeCurrencyCode(c.code) === code);
  const decimals = explicitDecimals ?? def?.decimalPlaces ?? (code === BASE_CURRENCY_CODE ? 0 : 2);
  const num = formatForeignNumber(amount, decimals);
  const label = def?.symbol ? `${def.symbol} ${code}` : code;
  return `${num} ${label}`;
}

export function formatExchangeRate(rateToIrr: number, displayUnit: CurrencyUnit): string {
  return formatMoney(Math.round(rateToIrr), displayUnit);
}

/**
 * Annotates Rial-balanced double-entry voucher lines with proportional foreign-currency
 * debit/credit equivalents when an invoice is issued in a foreign currency.
 * Preserves the exact integer Rial debit/credit so ledger equilibrium is never perturbed.
 */
export function annotateVoucherLinesWithCurrency(
  lines: VoucherLine[],
  exchangeRate: number,
  decimalPlaces = 2
): VoucherLine[] {
  if (!exchangeRate || exchangeRate <= 0) return lines;
  return lines.map((l) => ({
    ...l,
    ...(l.debit > 0 ? { foreignDebit: convertIrrToForeign(l.debit, exchangeRate, decimalPlaces) } : {}),
    ...(l.credit > 0 ? { foreignCredit: convertIrrToForeign(l.credit, exchangeRate, decimalPlaces) } : {}),
  }));
}

/**
 * Converts foreign-currency voucher lines (`foreignDebit` / `foreignCredit`) to exact integer
 * IRR debit/credit amounts and absorbs any ±1..N IRR rounding residual onto the largest credit
 * (or debit) line so double-entry equilibrium (∑debit === ∑credit) is mathematically guaranteed
 * when foreign totals are balanced.
 */
export function convertForeignLinesToBalancedIrr(
  lines: VoucherLine[],
  exchangeRate: number,
  decimalPlaces = 2
): { lines: VoucherLine[]; totalDebitIrr: number; totalCreditIrr: number; roundingAdjustmentIrr: number } {
  const rate = Number(exchangeRate) || 0;
  if (rate <= 0 || lines.length === 0) {
    const td = lines.reduce((s, l) => s + Math.max(0, Math.round(Number(l.debit) || 0)), 0);
    const tc = lines.reduce((s, l) => s + Math.max(0, Math.round(Number(l.credit) || 0)), 0);
    return { lines, totalDebitIrr: td, totalCreditIrr: tc, roundingAdjustmentIrr: 0 };
  }

  let foreignDebitSum = 0;
  let foreignCreditSum = 0;
  const converted: VoucherLine[] = lines.map((l) => {
    const fd = roundCurrency(Math.max(0, Number(l.foreignDebit) || 0), decimalPlaces);
    const fc = roundCurrency(Math.max(0, Number(l.foreignCredit) || 0), decimalPlaces);
    foreignDebitSum += fd;
    foreignCreditSum += fc;
    const debitIrr = fd > 0 ? convertForeignToIrr(fd, rate) : Math.max(0, Math.round(Number(l.debit) || 0));
    const creditIrr = fc > 0 ? convertForeignToIrr(fc, rate) : Math.max(0, Math.round(Number(l.credit) || 0));
    return {
      ...l,
      ...(fd > 0 ? { foreignDebit: fd } : {}),
      ...(fc > 0 ? { foreignCredit: fc } : {}),
      debit: debitIrr,
      credit: creditIrr,
    };
  });

  let totalDebitIrr = converted.reduce((s, l) => s + l.debit, 0);
  let totalCreditIrr = converted.reduce((s, l) => s + l.credit, 0);
  let roundingAdjustmentIrr = 0;

  // Only apply residual rounding absorption when foreign totals themselves are balanced
  const fxDiff = Math.abs(roundCurrency(foreignDebitSum - foreignCreditSum, decimalPlaces));
  const irrDiff = totalDebitIrr - totalCreditIrr;
  if (fxDiff <= Math.pow(10, -Math.max(2, decimalPlaces)) && irrDiff !== 0 && Math.abs(irrDiff) <= lines.length * 2) {
    if (irrDiff > 0) {
      // Find largest credit line and add residual
      let targetIdx = -1;
      for (let i = 0; i < converted.length; i++) {
        if (converted[i].credit > 0 && (targetIdx === -1 || converted[i].credit > converted[targetIdx].credit)) {
          targetIdx = i;
        }
      }
      if (targetIdx !== -1) {
        converted[targetIdx] = { ...converted[targetIdx], credit: converted[targetIdx].credit + irrDiff };
        totalCreditIrr += irrDiff;
        roundingAdjustmentIrr = irrDiff;
      }
    } else {
      const absDiff = Math.abs(irrDiff);
      let targetIdx = -1;
      for (let i = 0; i < converted.length; i++) {
        if (converted[i].debit > 0 && (targetIdx === -1 || converted[i].debit > converted[targetIdx].debit)) {
          targetIdx = i;
        }
      }
      if (targetIdx !== -1) {
        converted[targetIdx] = { ...converted[targetIdx], debit: converted[targetIdx].debit + absDiff };
        totalDebitIrr += absDiff;
        roundingAdjustmentIrr = -absDiff;
      }
    }
  }

  return { lines: converted, totalDebitIrr, totalCreditIrr, roundingAdjustmentIrr };
}
