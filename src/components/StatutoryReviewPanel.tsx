import React, { useEffect, useMemo, useState } from 'react';
import type { CompanyProfile } from '../types/accounting';
import { getStatutoryParamsForYear, IRAN_STATUTORY_PRESETS, validateStatutoryParams } from '../lib/iranStatutoryParams';

interface StatutoryReviewPanelProps {
  profile: CompanyProfile;
  canManage: boolean;
  updateCompanyProfile: (patch: Partial<CompanyProfile>) => Promise<void>;
  showToast: (message: string) => void;
}

interface StatutoryDraft {
  vatRatePercent: number;
  monthlyTaxExemptionIrr: number;
  dailyInsuranceCeilingIrr: number;
  childAllowancePerChildIrr: number;
  monthlyHousingAllowanceTaxExemptionIrr: number;
  monthlyFoodAllowanceTaxExemptionIrr: number;
  childAllowanceTaxExemptionPerChildIrr: number;
  maritalAllowancePerMonthIrr: number;
  maritalAllowanceTaxExemptionIrr: number;
  employeeInsuranceRatePercent: number;
  employerInsuranceRatePercent: number;
  overtimeMultiplier: number;
  monthlyWorkingHoursBase: number;
}

const money = (value: number) => new Intl.NumberFormat('fa-IR').format(value);

export const StatutoryReviewPanel: React.FC<StatutoryReviewPanelProps> = ({
  profile,
  canManage,
  updateCompanyProfile,
  showToast,
}) => {
  const year = profile.fiscalYear || '1405';
  const params = useMemo(
    () => getStatutoryParamsForYear(year, profile.statutoryParamsByYear),
    [year, profile.statutoryParamsByYear],
  );
  const [draft, setDraft] = useState<StatutoryDraft>(() => ({
    vatRatePercent: params.vatRate * 100,
    monthlyTaxExemptionIrr: params.monthlyTaxExemptionIrr,
    dailyInsuranceCeilingIrr: params.insurableWageCeilingDailyIrr
      ?? Math.round(params.insurableWageCeilingIrr / 30),
    childAllowancePerChildIrr: params.childAllowancePerChildIrr,
    monthlyHousingAllowanceTaxExemptionIrr: params.monthlyHousingAllowanceTaxExemptionIrr ?? 0,
    monthlyFoodAllowanceTaxExemptionIrr: params.monthlyFoodAllowanceTaxExemptionIrr ?? 0,
    childAllowanceTaxExemptionPerChildIrr: params.childAllowanceTaxExemptionPerChildIrr ?? 0,
    maritalAllowancePerMonthIrr: params.maritalAllowancePerMonthIrr ?? 0,
    maritalAllowanceTaxExemptionIrr: params.maritalAllowanceTaxExemptionIrr ?? 0,
    employeeInsuranceRatePercent: params.employeeInsuranceRate * 100,
    employerInsuranceRatePercent: params.employerInsuranceRate * 100,
    overtimeMultiplier: params.overtimeMultiplier,
    monthlyWorkingHoursBase: params.monthlyWorkingHoursBase,
  }));
  const [acknowledged, setAcknowledged] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraft({
      vatRatePercent: params.vatRate * 100,
      monthlyTaxExemptionIrr: params.monthlyTaxExemptionIrr,
      dailyInsuranceCeilingIrr: params.insurableWageCeilingDailyIrr
        ?? Math.round(params.insurableWageCeilingIrr / 30),
      childAllowancePerChildIrr: params.childAllowancePerChildIrr,
      monthlyHousingAllowanceTaxExemptionIrr: params.monthlyHousingAllowanceTaxExemptionIrr ?? 0,
      monthlyFoodAllowanceTaxExemptionIrr: params.monthlyFoodAllowanceTaxExemptionIrr ?? 0,
      childAllowanceTaxExemptionPerChildIrr: params.childAllowanceTaxExemptionPerChildIrr ?? 0,
      maritalAllowancePerMonthIrr: params.maritalAllowancePerMonthIrr ?? 0,
      maritalAllowanceTaxExemptionIrr: params.maritalAllowanceTaxExemptionIrr ?? 0,
      employeeInsuranceRatePercent: params.employeeInsuranceRate * 100,
      employerInsuranceRatePercent: params.employerInsuranceRate * 100,
      overtimeMultiplier: params.overtimeMultiplier,
      monthlyWorkingHoursBase: params.monthlyWorkingHoursBase,
    });
    setAcknowledged(false);
    setDirty(false);
  }, [params]);

  const candidate = useMemo(() => ({
    ...params,
    vatRate: draft.vatRatePercent / 100,
    monthlyTaxExemptionIrr: draft.monthlyTaxExemptionIrr,
    insurableWageCeilingDailyIrr: draft.dailyInsuranceCeilingIrr,
    insurableWageCeilingIrr: draft.dailyInsuranceCeilingIrr * 30,
    childAllowancePerChildIrr: draft.childAllowancePerChildIrr,
    monthlyHousingAllowanceTaxExemptionIrr: draft.monthlyHousingAllowanceTaxExemptionIrr,
    monthlyFoodAllowanceTaxExemptionIrr: draft.monthlyFoodAllowanceTaxExemptionIrr,
    childAllowanceTaxExemptionPerChildIrr: draft.childAllowanceTaxExemptionPerChildIrr,
    maritalAllowancePerMonthIrr: draft.maritalAllowancePerMonthIrr,
    maritalAllowanceTaxExemptionIrr: draft.maritalAllowanceTaxExemptionIrr,
    employeeInsuranceRate: draft.employeeInsuranceRatePercent / 100,
    employerInsuranceRate: draft.employerInsuranceRatePercent / 100,
    overtimeMultiplier: draft.overtimeMultiplier,
    monthlyWorkingHoursBase: draft.monthlyWorkingHoursBase,
  }), [params, draft]);
  const validationErrors = useMemo(() => validateStatutoryParams(candidate), [candidate]);
  const hasYearSpecificParameters = Object.prototype.hasOwnProperty.call(IRAN_STATUTORY_PRESETS, year)
    || Boolean(profile.statutoryParamsByYear?.[year]);
  const verified = !dirty
    && params.verifiedByUser === true
    && params.verificationStatus === 'verified'
    && params.requiresUserVerification === false
    && Boolean(params.verifiedAt);

  const updateField = (key: keyof StatutoryDraft, value: string) => {
    const numeric = value === '' ? 0 : Number(value);
    setDraft((current) => ({ ...current, [key]: numeric }));
    setDirty(true);
    setAcknowledged(false);
  };

  const handleVerify = async () => {
    if (!canManage) {
      showToast('برای تأیید پارامترهای قانونی، مجوز مدیریت تنظیمات لازم است.');
      return;
    }
    if (!acknowledged) {
      showToast('ابتدا تأیید کنید که مقادیر با بخشنامه‌های رسمی سال مالی تطبیق داده شده‌اند.');
      return;
    }
    if (validationErrors.length > 0) {
      showToast(validationErrors[0]);
      return;
    }
    setSaving(true);
    try {
      const verifiedParams = {
        ...candidate,
        verifiedByUser: true,
        verifiedAt: new Date().toISOString(),
        verificationStatus: 'verified' as const,
        requiresUserVerification: false,
        verificationNote: 'مقادیر توسط حسابدار شرکت در تنظیمات بازبینی و تأیید شده‌اند.',
      };
      await updateCompanyProfile({
        statutoryParamsByYear: {
          ...(profile.statutoryParamsByYear ?? {}),
          [year]: verifiedParams,
        },
      });
      setDirty(false);
      setAcknowledged(false);
      showToast(`پارامترهای قانونی سال ${year} تأیید و ذخیره شدند.`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'ذخیره تأیید پارامترهای قانونی ناموفق بود.');
    } finally {
      setSaving(false);
    }
  };

  const handleRevoke = async () => {
    if (!canManage) return;
    setSaving(true);
    try {
      await updateCompanyProfile({
        statutoryParamsByYear: {
          ...(profile.statutoryParamsByYear ?? {}),
          [year]: {
            ...params,
            verifiedByUser: false,
            verifiedAt: undefined,
            verificationStatus: 'provisional_needs_confirmation',
            requiresUserVerification: true,
            verificationNote: 'تأیید قبلی لغو شد؛ پیش از خروجی رسمی دوباره بررسی کنید.',
          },
        },
      });
      showToast(`تأیید پارامترهای قانونی سال ${year} لغو شد.`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'لغو تأیید پارامترها ناموفق بود.');
    } finally {
      setSaving(false);
    }
  };

  const fields: Array<{ key: keyof StatutoryDraft; label: string; step?: string }> = [
    { key: 'vatRatePercent', label: 'ارزش افزوده (%)', step: '0.01' },
    { key: 'monthlyTaxExemptionIrr', label: 'معافیت ماهانه مالیات حقوق (ریال)' },
    { key: 'dailyInsuranceCeilingIrr', label: 'سقف روزانه بیمه (ریال)' },
    { key: 'childAllowancePerChildIrr', label: 'حق اولاد هر فرزند (ریال)' },
    { key: 'monthlyHousingAllowanceTaxExemptionIrr', label: 'معافیت ماهانه مالیاتی مسکن (ریال)' },
    { key: 'monthlyFoodAllowanceTaxExemptionIrr', label: 'معافیت ماهانه مالیاتی اقلام مصرفی (ریال)' },
    { key: 'childAllowanceTaxExemptionPerChildIrr', label: 'معافیت مالیاتی حق اولاد هر فرزند (ریال)' },
    { key: 'maritalAllowancePerMonthIrr', label: 'حق تأهل ماهانه (ریال)' },
    { key: 'maritalAllowanceTaxExemptionIrr', label: 'معافیت مالیاتی حق تأهل (ریال)' },
    { key: 'employeeInsuranceRatePercent', label: 'بیمه سهم کارگر (%)', step: '0.01' },
    { key: 'employerInsuranceRatePercent', label: 'بیمه سهم کارفرما (%)', step: '0.01' },
    { key: 'overtimeMultiplier', label: 'ضریب اضافه‌کاری', step: '0.01' },
    { key: 'monthlyWorkingHoursBase', label: 'ساعات کار مبنای ماهانه', step: '0.01' },
  ];

  return (
    <section id="statutory-review" className="rounded-xl border border-amber-300 dark:border-amber-900 bg-white dark:bg-slate-900 p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">بازبینی پارامترهای قانونی و مالیاتی</h3>
          <p className="text-xs text-slate-500 mt-1">سال مالی {year} · مبالغ به ریال</p>
        </div>
        <span className={`rounded-full px-3 py-1 text-xs font-semibold ${verified ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'}`}>
          {verified ? 'تأیید حسابدار ثبت شده' : 'نیازمند تأیید حسابدار'}
        </span>
      </div>

      <p className="text-xs leading-6 text-slate-600 dark:text-slate-300">{params.verificationNote}</p>
      <p className="text-[11px] leading-5 text-slate-500">{params.sourceCitation}</p>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {fields.map((field) => (
          <label key={field.key} className="block space-y-1">
            <span className="text-xs font-medium text-slate-600 dark:text-slate-300">{field.label}</span>
            <input
              type="number"
              min="0"
              step={field.step ?? '1'}
              value={draft[field.key]}
              disabled={!canManage || saving}
              onChange={(event) => updateField(field.key, event.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
          </label>
        ))}
      </div>

      <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 space-y-2">
        <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">پله‌های مالیات حقوق ماهانه</div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-slate-500">
          {candidate.monthlyTaxBrackets.map((bracket, index) => (
            <div key={index}>
              {bracket.upToMonthlyIrr === null ? 'مازاد آخرین پله' : `تا ${money(bracket.upToMonthlyIrr)} ریال`}
              {' — '}
              {(bracket.rate * 100).toLocaleString('fa-IR')}٪
            </div>
          ))}
        </div>
      </div>

      {!hasYearSpecificParameters && (
        <p className="text-xs text-rose-700 dark:text-rose-300">برای سال {year} هنوز جدول قانونی مستقل یا تنظیم سفارشی ثبت نشده است؛ مقادیر سال قبل قابل تأیید برای این سال نیستند.</p>
      )}

      {!verified && (
        <label className="flex items-start gap-2 text-xs leading-6 text-slate-700 dark:text-slate-200">
          <input
            type="checkbox"
            checked={acknowledged}
            disabled={!canManage || !hasYearSpecificParameters || saving || validationErrors.length > 0}
            onChange={(event) => setAcknowledged(event.target.checked)}
            className="mt-1"
          />
          <span>مقادیر و پله‌های بالا را با متن رسمی قانون بودجه و بخشنامه‌های سازمان تأمین اجتماعی همان سال تطبیق داده‌ام و استفاده از آن‌ها برای خروجی رسمی را تأیید می‌کنم.</span>
        </label>
      )}

      {validationErrors.length > 0 && (
        <ul className="text-xs text-rose-700 dark:text-rose-300 list-disc pr-5 space-y-1">
          {validationErrors.map((error) => <li key={error}>{error}</li>)}
        </ul>
      )}

      <div className="flex flex-wrap gap-2">
        {!verified ? (
          <button
            type="button"
            onClick={handleVerify}
            disabled={!canManage || !hasYearSpecificParameters || !acknowledged || validationErrors.length > 0 || saving}
            className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white disabled:opacity-40"
          >
            {saving ? 'در حال ذخیره…' : 'تأیید و فعال‌سازی خروجی رسمی'}
          </button>
        ) : (
          <button
            type="button"
            onClick={handleRevoke}
            disabled={!canManage || saving}
            className="rounded-lg border border-amber-500 px-4 py-2 text-xs font-semibold text-amber-800 dark:text-amber-300 disabled:opacity-40"
          >
            لغو تأیید قانونی
          </button>
        )}
        {params.verifiedAt && verified && (
          <span className="self-center text-[11px] text-slate-500">زمان تأیید: {new Date(params.verifiedAt).toLocaleString('fa-IR')}</span>
        )}
      </div>

      {!canManage && (
        <p className="text-[11px] text-rose-600 dark:text-rose-300">برای ویرایش یا تأیید این مقادیر، مجوز مدیریت تنظیمات لازم است.</p>
      )}
    </section>
  );
};
