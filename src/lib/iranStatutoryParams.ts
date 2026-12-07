/**
 * Configurable Iranian Tax, VAT & Social Security (SSO) Statutory Parameters Engine.
 *
 * Design Rule (Stage 8 Compliance):
 * - Never hardcode tax exemptions, progressive brackets, VAT rates, insurance caps, or labor allowances
 *   without tying them to a specific Shamsi fiscal year and citing the statutory basis.
 * - Any statutory component whose official annual decree (e.g. Supreme Labor Council circular for a
 *   newly enacted year) must be confirmed by the company's accountant is explicitly flagged via
 *   `requiresUserVerification` and `verificationNote`, and every parameter can be overridden per year.
 */

import { IranFiscalYearStatutoryParams, IranTaxBracket } from '../types/accounting';
import { addIrr, mulQtyByIrr, percentOfIrr, subIrr, toExactIrr } from './moneyMath';

export const IRAN_STATUTORY_PRESETS: Record<string, IranFiscalYearStatutoryParams> = {
  '1404': {
    fiscalYear: '1404',
    sourceCitation:
      'قانون بودجه سال ۱۴۰۴ کل کشور (سقف معافیت ماهانه ۲۴۰ میلیون ریال و نرخ ۱۰٪ ارزش افزوده) + قانون تأمین اجتماعی (۳۰٪)',
    verifiedByUser: false,
    verifiedAt: undefined,
    verificationStatus: 'provisional_needs_confirmation',
    requiresUserVerification: true,
    verificationNote:
      'نرخ‌های بودجه ۱۴۰۴ و سقف بیمه به‌صورت پیش‌فرض ثبت شده‌اند. برای سال ۱۴۰۴ معافیت مالیاتی مسکن، اقلام مصرفی و حق اولاد در این موتور به‌طور خودکار اعمال نمی‌شود؛ حسابدار باید مبنای همان سال را جداگانه بررسی و مقادیر قابل اعمال را ثبت کند. شرایط استحقاق حق اولاد نیز باید احراز شود.',
    vatRate: 0.1,
    monthlyTaxExemptionIrr: 240_000_000, // 24 میلیون تومان ماهانه (288 میلیون تومان سالانه)
    monthlyTaxBrackets: [
      { upToMonthlyIrr: 300_000_000, rate: 0.1 }, // مازاد ۲۴ تا ۳۰ میلیون تومان: ۱۰٪
      { upToMonthlyIrr: 380_000_000, rate: 0.15 }, // مازاد ۳۰ تا ۳۸ میلیون تومان: ۱۵٪
      { upToMonthlyIrr: 500_000_000, rate: 0.2 }, // مازاد ۳۸ تا ۵۰ میلیون تومان: ۲۰٪
      { upToMonthlyIrr: 666_666_667, rate: 0.25 }, // مازاد ۵۰ تا ۶۶.۶۷ میلیون تومان: ۲۵٪
      { upToMonthlyIrr: null, rate: 0.3 }, // مازاد ۶۶.۶۷ میلیون تومان: ۳۰٪
    ],
    employeeInsuranceRate: 0.07,
    employerInsuranceRate: 0.23, // 20% کارفرما + 3% بیمه بیکاری
    insurableWageCeilingIrr: 727_367_760, // ۷ × ۳,۴۶۳,۶۵۶ ریال حداقل مزد روزانه × ۳۰ روز
    insurableWageCeilingDailyIrr: 24_245_592,
    childAllowancePerChildIrr: 10_390_968, // ۳ برابر حداقل مزد روزانه ۱۴۰۴ — قابل ویرایش مطابق مصوبه شورای عالی کار
    monthlyHousingAllowanceTaxExemptionIrr: 0,
    monthlyFoodAllowanceTaxExemptionIrr: 0,
    childAllowanceTaxExemptionPerChildIrr: 0,
    maritalAllowancePerMonthIrr: 0,
    maritalAllowanceTaxExemptionIrr: 0,
    overtimeMultiplier: 1.4, // ماده ۵۹ قانون کار
    monthlyWorkingHoursBase: 220, // مبنای ساعات کار ماهانه قانون کار
  },
  '1405': {
    fiscalYear: '1405',
    sourceCitation:
      'قانون بودجه سال ۱۴۰۵ کل کشور (معافیت ماهانه ۴۰۰ میلیون ریال و پلکان ۱۰٪ تا ۳۰٪، ارزش افزوده ۱۰٪) + بخشنامه تأمین اجتماعی ۱۴۰۵/۰۲/۰۷ + بخشنامه مالیاتی ۲۰۰/۱۴۰۵/۵۹ مورخ ۱۴۰۵/۰۷/۲۷',
    verifiedByUser: false,
    verifiedAt: undefined,
    verificationStatus: 'provisional_needs_confirmation',
    requiresUserVerification: true,
    verificationNote:
      'سقف معافیت حقوق و پلکان‌ها مطابق بودجه ۱۴۰۵ است. کمک‌هزینه مسکن تا ۹,۰۰۰,۰۰۰ ریال و اقلام مصرفی تا ۲۲,۰۰۰,۰۰۰ ریال در حدود متعارف مصوب و حق اولاد واجد شرایط از پایه مالیات مستثنا می‌شوند؛ این مبالغ باید با بخشنامه ۲۰۰/۱۴۰۵/۵۹ و مدارک کارکنان تطبیق داده شوند. حداقل مزد روزانه ۵,۵۴۱,۸۵۰ ریال و سقف روزانه بیمه ۷ برابر آن است؛ حق اولاد از پایه بیمه کسر نمی‌شود؛ حق تأهل ماهانه ۵,۰۰۰,۰۰۰ ریال در پایه بیمه منظور می‌شود و معافیت مالیاتی آن تا تأیید حسابدار صفر فرض شده است. پیش از خروجی رسمی، حسابدار مسئول باید مبالغ، تاریخ اثر و استحقاق هر کارمند را تأیید کند.',
    vatRate: 0.1,
    monthlyTaxExemptionIrr: 400_000_000, // 40 میلیون تومان ماهانه (480 میلیون تومان سالانه)
    monthlyTaxBrackets: [
      { upToMonthlyIrr: 800_000_000, rate: 0.1 }, // مازاد ۴۰ تا ۸۰ میلیون تومان: ۱۰٪
      { upToMonthlyIrr: 1_000_000_000, rate: 0.15 }, // مازاد ۸۰ تا ۱۰۰ میلیون تومان: ۱۵٪
      { upToMonthlyIrr: 1_200_000_000, rate: 0.2 }, // مازاد ۱۰۰ تا ۱۲۰ میلیون تومان: ۲۰٪
      { upToMonthlyIrr: 1_400_000_000, rate: 0.25 }, // مازاد ۱۲۰ تا ۱۴۰ میلیون تومان: ۲۵٪
      { upToMonthlyIrr: null, rate: 0.3 }, // مازاد ۱۴۰ میلیون تومان: ۳۰٪
    ],
    employeeInsuranceRate: 0.07,
    employerInsuranceRate: 0.23, // 20% کارفرما + 3% بیمه بیکاری
    insurableWageCeilingIrr: 1_163_788_500, // ۷ × ۵,۵۴۱,۸۵۰ ریال حداقل مزد روزانه × ۳۰ روز
    insurableWageCeilingDailyIrr: 38_792_950, // ۷ × حداقل مزد روزانه ۱۴۰۵
    childAllowancePerChildIrr: 16_625_550, // مبنای مبلغ: ۳ × حداقل مزد روزانه ۱۴۰۵؛ استحقاق تابع مقررات جاری و اصلاحات بعدی است
    monthlyHousingAllowanceTaxExemptionIrr: 9_000_000,
    monthlyFoodAllowanceTaxExemptionIrr: 22_000_000,
    childAllowanceTaxExemptionPerChildIrr: 16_625_550,
    maritalAllowancePerMonthIrr: 5_000_000,
    maritalAllowanceTaxExemptionIrr: 0,
    overtimeMultiplier: 1.4,
    monthlyWorkingHoursBase: 220,
  },
};

export function getStatutoryParamsForYear(
  fiscalYear: string,
  customOverrides?: Record<string, IranFiscalYearStatutoryParams>
): IranFiscalYearStatutoryParams {
  const cleanYear = String(fiscalYear || '1405').trim();
  const custom = customOverrides?.[cleanYear];
  const preset = IRAN_STATUTORY_PRESETS[cleanYear];
  if (custom) {
    const defaults = preset ?? {
      ...IRAN_STATUTORY_PRESETS['1405'],
      fiscalYear: cleanYear,
      monthlyHousingAllowanceTaxExemptionIrr: 0,
      monthlyFoodAllowanceTaxExemptionIrr: 0,
      childAllowanceTaxExemptionPerChildIrr: 0,
      maritalAllowancePerMonthIrr: 0,
      maritalAllowanceTaxExemptionIrr: 0,
    };
    const merged = { ...defaults, ...custom };
    const hasReviewedAllowanceRules =
      Number.isSafeInteger(custom.monthlyHousingAllowanceTaxExemptionIrr) &&
      Number.isSafeInteger(custom.monthlyFoodAllowanceTaxExemptionIrr) &&
      Number.isSafeInteger(custom.childAllowanceTaxExemptionPerChildIrr) &&
      Number.isSafeInteger(custom.maritalAllowancePerMonthIrr) &&
      Number.isSafeInteger(custom.maritalAllowanceTaxExemptionIrr);
    if (!hasReviewedAllowanceRules) {
      return {
        ...merged,
        verifiedByUser: false,
        verifiedAt: undefined,
        verificationStatus: 'provisional_needs_confirmation',
        requiresUserVerification: true,
        verificationNote: 'پارامترهای ذخیره‌شده پیش از ثبت معافیت‌های مالیاتی مسکن، اقلام مصرفی و حق اولاد هستند؛ مقادیر سال را دوباره بررسی و تأیید کنید.',
      };
    }
    return merged;
  }
  if (preset) {
    return preset;
  }
  // Unknown/future fiscal year: inherit latest preset structure and flag mandatory user review
  return {
    ...IRAN_STATUTORY_PRESETS['1405'],
    fiscalYear: cleanYear,
    sourceCitation: `سال مالی ${cleanYear} — ساختار سال ۱۴۰۵ فقط برای پیش‌نمایش؛ همه معافیت‌ها و نرخ‌ها باید برای سال ${cleanYear} جداگانه تأیید شوند`,
    monthlyHousingAllowanceTaxExemptionIrr: 0,
    monthlyFoodAllowanceTaxExemptionIrr: 0,
    childAllowanceTaxExemptionPerChildIrr: 0,
    maritalAllowancePerMonthIrr: 0,
    maritalAllowanceTaxExemptionIrr: 0,
    verifiedByUser: false,
    verifiedAt: undefined,
    verificationStatus: 'provisional_needs_confirmation',
    requiresUserVerification: true,
    verificationNote: `پارامترهای رسمی سال مالی ${cleanYear} به‌صورت خودکار ثبت نشده است؛ لطفاً قبل از صدور سند حقوق یا مالیات، نرخ‌ها را مطابق قانون بودجه سال ${cleanYear} تنظیم کنید.`,
  };
}

/**
 * Calculates VAT from the fiscal-year statutory profile using exact BigInt-backed Rial arithmetic.
 * Exempt items return zero; invalid configured rates fail closed rather than silently using 10%.
 */
export function calculateStatutoryVatIrr(
  amountIrr: number,
  fiscalYear: string,
  customOverrides?: Record<string, IranFiscalYearStatutoryParams>,
  exempt = false
): number {
  if (exempt) return 0;
  const rate = getStatutoryParamsForYear(fiscalYear, customOverrides).vatRate;
  if (!Number.isFinite(rate) || rate < 0 || rate > 0.5) {
    throw new Error(`نرخ ارزش افزوده سال مالی ${fiscalYear} نامعتبر است؛ صدور مبلغ مالیات متوقف شد.`);
  }
  return percentOfIrr(amountIrr, rate, true);
}

/**
 * Validates progressive payroll-tax bands. A missing or misplaced unlimited top band
 * silently under-calculates tax, so the calculator and settings validator share this guard.
 */
function validatePayrollTaxBrackets(
  exemptionIrr: number,
  brackets: IranTaxBracket[] | undefined
): string[] {
  const errors: string[] = [];
  if (!Array.isArray(brackets) || brackets.length === 0) {
    return ['حداقل یک پله مالیاتی باید تعریف شده باشد.'];
  }

  let previousBound = exemptionIrr;
  let previousRate = -Infinity;
  for (let i = 0; i < brackets.length; i++) {
    const bracket = brackets[i];
    if (!Number.isFinite(bracket?.rate) || bracket.rate < 0 || bracket.rate > 0.6) {
      errors.push(`نرخ پله مالیاتی ردیف ${i + 1} نامعتبر است.`);
    } else {
      if (bracket.rate < previousRate) {
        errors.push(`نرخ پله مالیاتی ردیف ${i + 1} نباید از نرخ پله قبلی کمتر باشد.`);
      }
      previousRate = bracket.rate;
    }

    if (bracket?.upToMonthlyIrr === null) {
      if (i !== brackets.length - 1) {
        errors.push('پله مالیاتی بدون سقف باید آخرین پله باشد.');
      }
      continue;
    }
    if (!Number.isSafeInteger(bracket?.upToMonthlyIrr) || bracket.upToMonthlyIrr <= previousBound) {
      errors.push(`سقف پله مالیاتی ردیف ${i + 1} باید عدد صحیح ریالی امن و بزرگ‌تر از پله قبلی باشد.`);
    } else {
      previousBound = bracket.upToMonthlyIrr;
    }
  }

  if (brackets[brackets.length - 1]?.upToMonthlyIrr !== null) {
    errors.push('آخرین پله مالیاتی باید سقف نامحدود داشته باشد تا درآمد مشمول مالیات بدون نرخ باقی نماند.');
  }
  return errors;
}

export function validateStatutoryParams(params: IranFiscalYearStatutoryParams): string[] {
  const errors: string[] = [];
  if (!/^\d{4}$/.test(String(params.fiscalYear || '').trim())) {
    errors.push('سال مالی پارامترهای قانونی باید ۴ رقم شمسی معتبر (مثلاً ۱۴۰۵) باشد.');
  }
  if (!Number.isFinite(params.vatRate) || params.vatRate < 0 || params.vatRate > 0.5) {
    errors.push('نرخ مالیات بر ارزش افزوده باید عددی بین ۰ تا ۵۰ درصد باشد.');
  }
  if (!Number.isSafeInteger(params.monthlyTaxExemptionIrr) || params.monthlyTaxExemptionIrr < 0) {
    errors.push('سقف معافیت مالیات حقوق باید عدد صحیح ریالی امن و غیرمنفی باشد.');
  }
  if (
    !Number.isFinite(params.employeeInsuranceRate) ||
    params.employeeInsuranceRate < 0 ||
    params.employeeInsuranceRate > 0.3
  ) {
    errors.push('نرخ بیمه سهم کارگر نامعتبر است.');
  }
  if (
    !Number.isFinite(params.employerInsuranceRate) ||
    params.employerInsuranceRate < 0 ||
    params.employerInsuranceRate > 0.5
  ) {
    errors.push('نرخ بیمه سهم کارفرما نامعتبر است.');
  }
  if (!Number.isSafeInteger(params.insurableWageCeilingIrr) || params.insurableWageCeilingIrr <= 0) {
    errors.push('سقف دستمزد مشمول بیمه باید عدد صحیح ریالی امن و بزرگ‌تر از صفر باشد.');
  }
  if (params.insurableWageCeilingDailyIrr !== undefined) {
    if (!Number.isSafeInteger(params.insurableWageCeilingDailyIrr) || params.insurableWageCeilingDailyIrr <= 0) {
      errors.push('سقف روزانه دستمزد مشمول بیمه باید عدد صحیح ریالی امن و بزرگ‌تر از صفر باشد.');
    } else if (params.insurableWageCeilingIrr !== params.insurableWageCeilingDailyIrr * 30) {
      errors.push('سقف ماهانه بیمه باید دقیقاً معادل ۳۰ برابر سقف روزانه باشد.');
    }
  }
  if (!Number.isSafeInteger(params.childAllowancePerChildIrr) || params.childAllowancePerChildIrr < 0) {
    errors.push('مبلغ حق اولاد هر فرزند باید عدد صحیح ریالی امن و غیرمنفی باشد.');
  }
  for (const [label, value] of [
    ['معافیت مالیاتی مسکن', params.monthlyHousingAllowanceTaxExemptionIrr],
    ['معافیت مالیاتی اقلام مصرفی', params.monthlyFoodAllowanceTaxExemptionIrr],
    ['معافیت مالیاتی حق اولاد', params.childAllowanceTaxExemptionPerChildIrr],
    ['مبلغ حق تأهل', params.maritalAllowancePerMonthIrr],
    ['معافیت مالیاتی حق تأهل', params.maritalAllowanceTaxExemptionIrr],
  ] as const) {
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
      errors.push(`${label} باید عدد صحیح ریالی امن و غیرمنفی باشد.`);
    }
  }
  if (!Number.isFinite(params.overtimeMultiplier) || params.overtimeMultiplier <= 0 || params.overtimeMultiplier > 3) {
    errors.push('ضریب اضافه‌کاری باید عددی بزرگ‌تر از صفر و حداکثر ۳ باشد.');
  }
  if (!Number.isFinite(params.monthlyWorkingHoursBase) || params.monthlyWorkingHoursBase <= 0 || params.monthlyWorkingHoursBase > 300) {
    errors.push('مبنای ساعات کار ماهانه باید عددی بین ۱ تا ۳۰۰ باشد.');
  }
  errors.push(...validatePayrollTaxBrackets(params.monthlyTaxExemptionIrr, params.monthlyTaxBrackets));
  return errors;
}


/**
 * Blocks statutory file generation until a company accountant explicitly confirms
 * the fiscal-year values. Payroll previews remain available, but official exports
 * must never silently use provisional annual parameters.
 */
export function assertStatutoryParamsVerified(
  params: IranFiscalYearStatutoryParams,
  outputName = 'خروجی رسمی'
): void {
  const errors = validateStatutoryParams(params);
  if (errors.length > 0) {
    throw new Error(`پارامترهای قانونی سال مالی ${params.fiscalYear} نامعتبر است: ${errors.join(' ')}`);
  }
  if (
    params.verifiedByUser !== true ||
    params.verificationStatus !== 'verified' ||
    params.requiresUserVerification !== false ||
    !params.verifiedAt
  ) {
    throw new Error(`صدور ${outputName} متوقف شد: پارامترهای قانونی سال مالی ${params.fiscalYear} هنوز توسط حسابدار شرکت تأیید نشده‌اند. ابتدا بخش «تأیید پارامترهای قانونی» را در تنظیمات تکمیل کنید.`);
  }
}

/**
 * Exact progressive Iranian monthly salary income tax calculation in integer Rials (IRR).
 * Uses safe-integer BigInt-backed IRR arithmetic and throws IrrBoundaryError on overflow.
 * `grossTaxableIncomeIrr` is the monthly income subject to payroll tax (e.g., grossPay - statutory exemptions if applicable).
 */
export function calculateIranMonthlyPayrollTax(
  grossTaxableIncomeIrr: number,
  exemptionIrr: number,
  brackets: IranTaxBracket[]
): number {
  const income = Math.max(0, toExactIrr(grossTaxableIncomeIrr));
  const exempt = Math.max(0, toExactIrr(exemptionIrr));
  const bracketErrors = validatePayrollTaxBrackets(exempt, brackets);
  if (bracketErrors.length > 0) {
    throw new Error(`جدول پلکانی مالیات حقوق نامعتبر است: ${bracketErrors.join(' ')}`);
  }
  if (income <= exempt) return 0;

  let taxIrr = 0;
  let lowerBound = exempt;

  for (const bracket of brackets) {
    if (income <= lowerBound) break;
    const upperBound =
      bracket.upToMonthlyIrr === null
        ? income
        : Math.min(income, toExactIrr(bracket.upToMonthlyIrr));
    if (upperBound > lowerBound) {
      const slice = subIrr(upperBound, lowerBound);
      const sliceTax = mulQtyByIrr(bracket.rate, slice);
      taxIrr = addIrr(taxIrr, sliceTax);
      lowerBound = upperBound;
    }
  }

  return Math.max(0, taxIrr);
}
