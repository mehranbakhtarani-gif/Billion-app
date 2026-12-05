import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  HardDriveDownload,
  History,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { useAccounting } from '../context/AccountingContext';
import { toPersianDigits } from '../lib/format';
import {
  listPreUpdateSafetyBackups,
  type PreUpdateSafetyBackupRecord,
} from '../lib/operationalDb';

const GUARDIAN_DAYS_KEY = 'apex_backup_guardian_days_v1';
const LAST_VERIFIED_TS_KEY = 'apex_backup_guardian_last_ts_v1';

function readReminderDays(): number {
  try {
    const raw = window.localStorage.getItem(GUARDIAN_DAYS_KEY);
    const n = Number(raw);
    if ([1, 3, 7].includes(n)) return n;
  } catch {
    // ignore
  }
  return 3;
}

function readLastBackupTs(): number | null {
  try {
    const raw = window.localStorage.getItem(LAST_VERIFIED_TS_KEY);
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return n;
  } catch {
    // ignore
  }
  return null;
}

export const BackupGuardianBadge: React.FC = () => {
  const {
    vouchers,
    balanceSheet,
    localSnapshots,
    lastLocalBackupAt,
    triggerLocalBackupNow,
    restorePreUpdateSafetyBackup,
    showToast,
  } = useAccounting();

  const [open, setOpen] = useState(false);
  const [reminderDays, setReminderDays] = useState<number>(readReminderDays);
  const [lastBackupTs, setLastBackupTs] = useState<number | null>(() => {
    const stored = readLastBackupTs();
    if (stored) return stored;
    const latestSnap = localSnapshots[0]?.savedAt;
    if (latestSnap) {
      const parsed = Date.parse(latestSnap);
      if (Number.isFinite(parsed)) return parsed;
    }
    return null;
  });
  const [isRunning, setIsRunning] = useState(false);
  const [showSafetyBackups, setShowSafetyBackups] = useState(false);
  const [safetyBackups, setSafetyBackups] = useState<PreUpdateSafetyBackupRecord[]>([]);
  const [loadingSafetyBackups, setLoadingSafetyBackups] = useState(false);
  const [restoringBackupId, setRestoringBackupId] = useState<string | null>(null);
  const [lastCheckResult, setLastCheckResult] = useState<{
    balanced: boolean;
    unbalancedVouchers: number;
    checkedAt: string;
  } | null>(null);

  const healthStats = useMemo(() => {
    const unbalancedVouchers = vouchers.filter((v) => {
      const d = v.lines.reduce((s, l) => s + (Number(l.debit) || 0), 0);
      const c = v.lines.reduce((s, l) => s + (Number(l.credit) || 0), 0);
      return Math.abs(d - c) > 0 || v.lines.length < 2;
    }).length;

    const now = Date.now();
    const daysElapsed =
      lastBackupTs !== null ? Math.floor((now - lastBackupTs) / (1000 * 60 * 60 * 24)) : null;
    const backupOverdue = daysElapsed === null || daysElapsed >= reminderDays;
    const hasIntegrityIssue = !balanceSheet.isBalanced || unbalancedVouchers > 0;

    return {
      unbalancedVouchers,
      daysElapsed,
      backupOverdue,
      hasIntegrityIssue,
    };
  }, [vouchers, balanceSheet.isBalanced, lastBackupTs, reminderDays]);

  const handleSetDays = (days: number) => {
    setReminderDays(days);
    try {
      window.localStorage.setItem(GUARDIAN_DAYS_KEY, String(days));
    } catch {
      // ignore
    }
  };

  const handleBackupAndVerify = async () => {
    setIsRunning(true);
    try {
      await triggerLocalBackupNow(false);
      const now = Date.now();
      setLastBackupTs(now);
      try {
        window.localStorage.setItem(LAST_VERIFIED_TS_KEY, String(now));
      } catch {
        // ignore
      }
      const checkedAt = new Date().toLocaleTimeString('fa-IR', {
        hour: '2-digit',
        minute: '2-digit',
      });
      setLastCheckResult({
        balanced: balanceSheet.isBalanced && healthStats.unbalancedVouchers === 0,
        unbalancedVouchers: healthStats.unbalancedVouchers,
        checkedAt,
      });
      if (balanceSheet.isBalanced && healthStats.unbalancedVouchers === 0) {
        showToast('پشتیبان کامل ذخیره شد و سلامت تراز کل اسناد تأیید گردید.');
      } else {
        showToast(
          `پشتیبان ذخیره شد، اما ${toPersianDigits(healthStats.unbalancedVouchers)} سند نامتوازن شناسایی شد.`
        );
      }
    } finally {
      setIsRunning(false);
    }
  };

  const handleToggleSafetyBackups = async () => {
    const nextOpen = !showSafetyBackups;
    setShowSafetyBackups(nextOpen);
    if (!nextOpen) return;
    setLoadingSafetyBackups(true);
    try {
      setSafetyBackups(await listPreUpdateSafetyBackups());
    } finally {
      setLoadingSafetyBackups(false);
    }
  };

  const handleRestoreSafetyBackup = async (backup: PreUpdateSafetyBackupRecord) => {
    const confirmed = window.confirm(
      'این عملیات اطلاعات حسابداری فعلی را با نسخه پشتیبان انتخاب‌شده جایگزین می‌کند. پیش از آن، وضعیت فعلی نیز با مهر صحت ذخیره می‌شود. فقط در صورت اطمینان ادامه دهید.'
    );
    if (!confirmed) return;
    setRestoringBackupId(backup.id);
    try {
      const restored = await restorePreUpdateSafetyBackup(backup.id);
      if (restored) setSafetyBackups(await listPreUpdateSafetyBackups());
    } finally {
      setRestoringBackupId(null);
    }
  };

  const getBackupReasonLabel = (reason: PreUpdateSafetyBackupRecord['reason']) => {
    switch (reason) {
      case 'pre_remote_restore_guard': return 'پیش از جایگزینی نسخه ابری';
      case 'schema_migration': return 'پیش از مهاجرت ساختار';
      case 'pwa_update': return 'پیش از به‌روزرسانی برنامه';
      case 'manual_guard': return 'پشتیبان محافظتی دستی';
      default: return 'پشتیبان ایمنی';
    }
  };
  const statusTone = healthStats.hasIntegrityIssue
    ? 'text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40'
    : healthStats.backupOverdue
      ? 'text-amber-600 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/40'
      : 'text-emerald-700 dark:text-emerald-400 hover:bg-slate-100 dark:hover:bg-white/[0.08]';

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((p) => !p)}
        title="نگهبان پشتیبان‌گیری و سلامت دفاتر"
        aria-label="نگهبان پشتیبان‌گیری و سلامت دفاتر"
        aria-expanded={open}
        className={`inline-flex items-center gap-1.5 px-2.5 py-2 rounded-xl text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${statusTone}`}
      >
        {healthStats.hasIntegrityIssue || healthStats.backupOverdue ? (
          <ShieldAlert className="w-[17px] h-[17px] shrink-0" />
        ) : (
          <ShieldCheck className="w-[17px] h-[17px] shrink-0" />
        )}
        <span className="hidden 2xl:inline">
          {healthStats.hasIntegrityIssue
            ? 'هشدار تراز'
            : healthStats.backupOverdue
              ? 'نیاز به بکاپ'
              : 'دفاتر امن'}
        </span>
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} aria-hidden="true" />
          <div className="fixed inset-x-3 top-20 sm:absolute sm:inset-x-auto sm:left-0 sm:top-auto sm:mt-2 sm:w-88 z-[75] rounded-2xl bg-white dark:bg-[#151A24] border border-slate-200 dark:border-white/12 shadow-2xl text-right overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-white/[0.08] flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-bold text-slate-900 dark:text-white">
                  نگهبان پشتیبان‌گیری و سلامت فایل‌ها
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  پایش دوره بکاپ محلی و تراز دفاتر حسابداری
                </div>
              </div>
              {healthStats.hasIntegrityIssue ? (
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
              ) : (
                <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
              )}
            </div>

            <div className="p-4 space-y-3 text-xs">
              {/* Backup Recency */}
              <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-100 dark:border-white/[0.06]">
                <span className="text-slate-500 dark:text-slate-400">وضعیت آخرین بکاپ محلی:</span>
                <span
                  className={`font-semibold ${
                    healthStats.backupOverdue
                      ? 'text-amber-700 dark:text-amber-400'
                      : 'text-emerald-700 dark:text-emerald-400'
                  }`}
                >
                  {lastLocalBackupAt
                    ? toPersianDigits(lastLocalBackupAt)
                    : healthStats.daysElapsed !== null
                      ? `${toPersianDigits(healthStats.daysElapsed)} روز پیش`
                      : 'هنوز ثبت نشده'}
                </span>
              </div>

              {/* Ledger Equilibrium Status */}
              <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-100 dark:border-white/[0.06]">
                <span className="text-slate-500 dark:text-slate-400">کنترل تراز کل و اسناد:</span>
                <span
                  className={`font-semibold ${
                    healthStats.hasIntegrityIssue
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-emerald-700 dark:text-emerald-400'
                  }`}
                >
                  {healthStats.hasIntegrityIssue
                    ? `${toPersianDigits(healthStats.unbalancedVouchers)} سند نامتوازن`
                    : `تراز کامل (${toPersianDigits(vouchers.length)} سند)`}
                </span>
              </div>

              {/* Reminder Cadence Selector */}
              <div className="space-y-1.5">
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  یادآور خودکار پشتیبان‌گیری هر چند روز؟
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {[1, 3, 7].map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => handleSetDays(d)}
                      className={`py-1.5 rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer ${
                        reminderDays === d
                          ? 'bg-teal-700 text-white border-teal-700'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      هر {toPersianDigits(d)} روز
                    </button>
                  ))}
                </div>
              </div>

              {lastCheckResult && (
                <div
                  className={`p-2.5 rounded-lg border text-[11px] flex items-start gap-2 ${
                    lastCheckResult.balanced
                      ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
                      : 'bg-rose-50/70 dark:bg-rose-950/30 border-rose-200 dark:border-rose-900 text-rose-800 dark:text-rose-300'
                  }`}
                >
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  <div>
                    بررسی ساعت {lastCheckResult.checkedAt}:{' '}
                    {lastCheckResult.balanced
                      ? 'تمامی اسناد تراز و پشتیبان با موفقیت ذخیره شد.'
                      : `${toPersianDigits(lastCheckResult.unbalancedVouchers)} سند نیازمند اصلاح تراز است.`}
                  </div>
                </div>
              )}

              <button
                type="button"
                disabled={isRunning}
                onClick={handleBackupAndVerify}
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white font-semibold transition-colors cursor-pointer"
              >
                <HardDriveDownload className="w-4 h-4" />
                <span>
                  {isRunning
                    ? 'در حال تهیه بکاپ و بررسی...'
                    : 'پشتیبان‌گیری فوری + کنترل تراز کل'}
                </span>
              </button>

              <div className="pt-2 border-t border-slate-100 dark:border-white/[0.06]">
                <button
                  type="button"
                  onClick={handleToggleSafetyBackups}
                  aria-expanded={showSafetyBackups}
                  className="w-full inline-flex items-center justify-between gap-2 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:text-teal-700 dark:hover:text-teal-300"
                >
                  <span className="inline-flex items-center gap-2">
                    <History className="w-4 h-4" />
                    مدیریت پشتیبان‌های ایمنی
                  </span>
                  <span>{showSafetyBackups ? 'بستن' : 'نمایش فهرست'}</span>
                </button>
                {showSafetyBackups && (
                  <div className="mt-2 space-y-2 max-h-64 overflow-y-auto" aria-live="polite">
                    {loadingSafetyBackups ? (
                      <div className="text-[11px] text-slate-500 py-2">در حال خواندن فهرست پشتیبان‌ها...</div>
                    ) : safetyBackups.length === 0 ? (
                      <div className="text-[11px] text-slate-500 py-2">پشتیبان ایمنی قابل بازیابی در این دستگاه ثبت نشده است.</div>
                    ) : (
                      safetyBackups.map((backup) => (
                        <div key={backup.id} className="rounded-xl border border-slate-200 dark:border-white/10 p-2.5 space-y-2">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-[11px] font-semibold text-slate-800 dark:text-slate-100">
                                {getBackupReasonLabel(backup.reason)}
                              </div>
                              <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5" dir="ltr">
                                {new Date(backup.createdAt).toLocaleString('fa-IR')}
                              </div>
                            </div>
                            <span className="text-[10px] text-slate-400 shrink-0">نسخه {toPersianDigits(backup.schemaVersion)}</span>
                          </div>
                          <button
                            type="button"
                            disabled={restoringBackupId !== null}
                            onClick={() => void handleRestoreSafetyBackup(backup)}
                            className="w-full inline-flex items-center justify-center gap-2 min-h-11 rounded-lg border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/30 disabled:opacity-50 text-[11px] font-semibold"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            {restoringBackupId === backup.id ? 'در حال اعتبارسنجی و بازیابی...' : 'اعتبارسنجی و بازیابی این نسخه'}
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
