import React, { useCallback, useEffect, useState } from 'react';
import { History, RefreshCw, ShieldCheck } from 'lucide-react';
import {
  listPreUpdateSafetyBackups,
  type PreUpdateSafetyBackupRecord,
} from '../lib/operationalDb';
import { toPersianDigits } from '../lib/format';

function getReasonLabel(reason: PreUpdateSafetyBackupRecord['reason']): string {
  switch (reason) {
    case 'pre_remote_restore_guard':
      return 'پیش از جایگزینی نسخه ابری';
    case 'schema_migration':
      return 'پیش از مهاجرت ساختار داده';
    case 'pwa_update':
      return 'پیش از به‌روزرسانی برنامه';
    case 'manual_guard':
      return 'پشتیبان محافظتی دستی';
    default:
      return 'پشتیبان ایمنی';
  }
}

/**
 * Read-only inventory of safety snapshots stored on this device.
 * Deliberately exposes no restore or delete action in this inspection panel.
 */
export const SafetyBackupManagerPanel: React.FC = () => {
  const [backups, setBackups] = useState<PreUpdateSafetyBackupRecord[]>([]);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setBackups(await listPreUpdateSafetyBackups());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <section
      aria-labelledby="safety-backup-manager-title"
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-3"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-start gap-2.5">
          <span className="w-9 h-9 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 flex items-center justify-center shrink-0">
            <ShieldCheck className="w-4 h-4" />
          </span>
          <div>
            <h3 id="safety-backup-manager-title" className="text-sm font-bold text-slate-900 dark:text-white">
              فهرست پشتیبان‌های ایمنی
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              نسخه‌های محافظتی ذخیره‌شده در حافظه همین دستگاه؛ این بخش فقط اطلاعات پشتیبان‌ها را نمایش می‌دهد.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={loading}
          className="inline-flex min-h-10 items-center justify-center gap-1.5 px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 text-xs font-semibold"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          تازه‌سازی فهرست
        </button>
      </div>

      <div
        role="note"
        aria-label="هشدار امنیتی پشتیبان محلی"
        className="rounded-lg border border-amber-300/70 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/20 px-3 py-2.5 text-[11px] leading-6 text-amber-900 dark:text-amber-200"
      >
        هشدار حریم خصوصی: پشتیبان‌های ایمنی جدید با کلید محلی دستگاه رمزگذاری می‌شوند؛ نسخه‌های قدیمی ممکن است هنوز رمزنگاری مستقل برنامه ندارند تا زمانی که مهاجرت ایمن آن‌ها تکمیل شود. این حفاظت در برابر اجرای کد مخرب در مبدأ برنامه یا دسترسی فعال به نشست مرورگر نیست.
      </div>

      <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
        <History className="w-3.5 h-3.5" />
        {loading ? 'در حال خواندن فهرست...' : `${toPersianDigits(backups.length)} نسخه پشتیبان ایمنی`}
      </div>

      {loading ? (
        <div role="status" className="rounded-lg bg-slate-50 dark:bg-slate-950/50 px-3 py-4 text-center text-xs text-slate-500">
          در حال خواندن پشتیبان‌های ثبت‌شده روی این دستگاه...
        </div>
      ) : backups.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-200 dark:border-slate-700 px-3 py-4 text-center text-xs text-slate-500 dark:text-slate-400">
          هیچ پشتیبان ایمنی در حافظه این دستگاه ثبت نشده است.
        </div>
      ) : (
        <ul className="space-y-2" aria-label="نسخه‌های پشتیبان ایمنی">
          {backups.map((backup) => (
            <li
              key={backup.id}
              className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2.5"
            >
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                  {getReasonLabel(backup.reason)}
                </div>
                <time
                  dateTime={backup.createdAt}
                  className="block mt-1 text-[10px] text-slate-500 dark:text-slate-400"
                  dir="ltr"
                >
                  {Number.isFinite(Date.parse(backup.createdAt))
                    ? new Date(backup.createdAt).toLocaleString('fa-IR')
                    : 'زمان ثبت نامعتبر'}
                </time>
              </div>
              <span className="shrink-0 text-[10px] text-slate-500 dark:text-slate-400">
                {backup.encryptionStatus === 'encrypted'
                  ? 'رمزگذاری‌شده روی دستگاه'
                  : backup.encryptionStatus === 'legacy_plaintext'
                    ? 'قدیمی؛ بدون رمزنگاری'
                    : backup.encryptionStatus === 'unavailable'
                      ? 'رمزگشایی در دسترس نیست'
                      : 'وضعیت رمزنگاری نامشخص'}
                {' · '}نسخه ساختار {toPersianDigits(backup.schemaVersion)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};
