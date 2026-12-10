import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  Cloud,
  FileWarning,
  GitMerge,
  Laptop,
  Layers,
  Network,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import {
  buildSafeManualMergedSnapshot,
  inspectUnacknowledgedLocalMutations,
  type NormalizedDurableConflictView,
  type PendingSyncConflict,
  type SyncConflictResolutionChoice,
} from '../lib/syncConflictResolver';
import { toPersianDigits } from '../lib/format';

export interface SyncConflictResolveOptions {
  mergedSnapshotJson?: string;
  confirmLocalDiscard?: boolean;
}

interface SyncConflictResolutionModalProps {
  conflict: PendingSyncConflict | null;
  normalizedConflicts?: NormalizedDurableConflictView[];
  openNormalizedReview?: boolean;
  pendingOutboxCount?: number;
  isResolving?: boolean;
  onResolve: (
    choice: SyncConflictResolutionChoice,
    rememberAsDefault: boolean,
    options?: SyncConflictResolveOptions
  ) => Promise<boolean> | void;
  onResolveNormalizedConflict?: (
    conflictKey: string,
    resolution: 'local' | 'remote'
  ) => Promise<boolean>;
  onDismiss: () => void;
}

export const SyncConflictResolutionModal: React.FC<SyncConflictResolutionModalProps> = ({
  conflict,
  normalizedConflicts = [],
  openNormalizedReview = false,
  pendingOutboxCount = 0,
  isResolving = false,
  onResolve,
  onResolveNormalizedConflict,
  onDismiss,
}) => {
  const [rememberAsDefault, setRememberAsDefault] = useState(false);
  const [submittingChoice, setSubmittingChoice] = useState<SyncConflictResolutionChoice | null>(
    null
  );
  const [resolvingNormKey, setResolvingNormKey] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'snapshot' | 'normalized'>('snapshot');
  const [manualMergeEnabled, setManualMergeEnabled] = useState(false);
  const [recordChoices, setRecordChoices] = useState<Record<string, 'local' | 'remote'>>({});
  const [mergeError, setMergeError] = useState<string | null>(null);
  const [confirmRemoteDiscard, setConfirmRemoteDiscard] = useState(false);

  useEffect(() => {
    if (conflict) {
      setRememberAsDefault(false);
      setSubmittingChoice(null);
      setManualMergeEnabled(false);
      setMergeError(null);
      setConfirmRemoteDiscard(false);
      setActiveTab('snapshot');
      const defaults: Record<string, 'local' | 'remote'> = {};
      const items = conflict.summary.allConflicts?.length
        ? conflict.summary.allConflicts
        : conflict.summary.previews;
      for (const doc of items) {
        const docKey = `${doc.collection}:${doc.id}`;
        defaults[docKey] = doc.conflictKind === 'remote_only' ? 'remote' : 'local';
      }
      setRecordChoices(defaults);
    } else if (openNormalizedReview && normalizedConflicts.length > 0) {
      setActiveTab('normalized');
    }
  }, [conflict?.id, openNormalizedReview, normalizedConflicts.length]);

  const unackedReport = useMemo(() => {
    if (!conflict) return null;
    return inspectUnacknowledgedLocalMutations({
      localSnapshotJson: conflict.localSnapshotJson,
      remoteSnapshotJson: conflict.remoteSnapshotJson,
      pendingOutboxCount:
        typeof conflict.unacknowledgedLocalCount === 'number'
          ? conflict.unacknowledgedLocalCount
          : pendingOutboxCount,
    });
  }, [conflict, pendingOutboxCount]);

  const isVisible = Boolean(conflict) || (openNormalizedReview && normalizedConflicts.length > 0);
  if (!isVisible) return null;

  const summary = conflict?.summary;
  const allDocs = summary
    ? summary.allConflicts?.length
      ? summary.allConflicts
      : summary.previews
    : [];
  const isP2P = conflict?.source === 'p2p_mesh';
  const remoteTitle = isP2P ? 'نسخه دستگاه همتا (P2P)' : 'نسخه ابری (سرور)';
  const restoreLabel = isP2P ? 'بازگردانی نسخه همتا / ابری' : 'بازگردانی نسخه ابری';
  const needsRemoteDiscardConfirm = Boolean(unackedReport?.hasUnacknowledgedMutations);

  const handleChoose = async (choice: SyncConflictResolutionChoice) => {
    if (!conflict || isResolving || submittingChoice) return;
    setMergeError(null);

    if (choice === 'merge_safe') {
      const merged = buildSafeManualMergedSnapshot({
        localSnapshotJson: conflict.localSnapshotJson,
        remoteSnapshotJson: conflict.remoteSnapshotJson,
        recordChoices,
        includeLocalOnly: true,
        includeRemoteOnly: true,
      });
      if (!merged.ok || !merged.mergedSnapshotJson) {
        setMergeError(merged.error || 'ادغام دستی انتخاب‌شده معتبر نیست.');
        return;
      }
      setSubmittingChoice('merge_safe');
      try {
        // Manual per-record merge is never saved as a blind automatic default policy
        await onResolve('merge_safe', false, {
          mergedSnapshotJson: merged.mergedSnapshotJson,
        });
      } finally {
        setSubmittingChoice(null);
      }
      return;
    }

    if (choice === 'restore_remote' && needsRemoteDiscardConfirm && !confirmRemoteDiscard) {
      setMergeError(
        'برای جایگزینی نسخه ابری/همتا روی تغییرات محلی تاییدنشده، ابتدا کادر تایید پشتیبان ایمنی و جایگزینی را فعال کنید.'
      );
      return;
    }

    setSubmittingChoice(choice);
    try {
      await onResolve(choice, rememberAsDefault, {
        confirmLocalDiscard: confirmRemoteDiscard,
      });
    } finally {
      setSubmittingChoice(null);
    }
  };

  const handleResolveNormalized = async (
    key: string,
    resolution: 'local' | 'remote'
  ) => {
    if (!onResolveNormalizedConflict || resolvingNormKey) return;
    setResolvingNormKey(key);
    try {
      await onResolveNormalizedConflict(key, resolution);
    } finally {
      setResolvingNormKey(null);
    }
  };

  return (
    <div
      className="apex-video-modal-backdrop fixed inset-0 z-[80] flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm no-print"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sync-conflict-modal-title"
    >
      <div className="apex-video-modal-surface w-full max-w-3xl max-h-[92dvh] flex flex-col rounded-2xl bg-white dark:bg-slate-900 border border-amber-300/80 dark:border-amber-700/60 shadow-2xl overflow-hidden text-right">
        {/* Header */}
        <div className="px-5 py-4 bg-amber-50/90 dark:bg-amber-950/40 border-b border-amber-200/80 dark:border-amber-800/60 flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="w-10 h-10 rounded-xl bg-amber-100 dark:bg-amber-900/60 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </span>
            <div>
              <h2
                id="sync-conflict-modal-title"
                className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white"
              >
                {conflict
                  ? 'تداخل در همگام‌سازی اسناد حسابداری شناسایی شد'
                  : 'بررسی و حل تعارض‌های رکوردی ذخیره‌شده'}
              </h2>
              {conflict ? (
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 leading-5">
                  اسناد این دستگاه با{' '}
                  <span className="font-bold text-slate-900 dark:text-white">
                    {conflict.sourceLabel}
                  </span>{' '}
                  ({conflict.remoteDeviceLabel}) همزمان تغییر کرده‌اند. می‌توانید تفاوت فیلدها را بررسی،
                  به صورت دستی و امن ادغام یا یکی از دو نسخه را انتخاب کنید.
                </p>
              ) : (
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 leading-5">
                  {toPersianDigits(normalizedConflicts.length)} تعارض رکوردی در صف بازبینی دائمی ذخیره
                  شده است و بدون انتخاب صریح شما بازنویسی خودکار انجام نمی‌شود.
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            disabled={isResolving || Boolean(submittingChoice)}
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-amber-100/70 dark:hover:bg-white/10 disabled:opacity-50"
            aria-label="بستن پنجره تداخل"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Tabs when both Snapshot and Durable Normalized Conflicts are present */}
        {conflict && normalizedConflicts.length > 0 && (
          <div className="px-5 pt-3 bg-slate-50/70 dark:bg-slate-950/40 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => setActiveTab('snapshot')}
              className={`px-3 py-2 font-bold border-b-2 transition-colors ${
                activeTab === 'snapshot'
                  ? 'border-amber-600 text-amber-800 dark:text-amber-300'
                  : 'border-transparent text-slate-500 hover:text-slate-700'
              }`}
            >
              تداخل اسنپ‌شات جاری ({toPersianDigits(summary?.totalConflictingDocs ?? 0)})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('normalized')}
              className={`inline-flex items-center gap-1.5 px-3 py-2 font-bold border-b-2 transition-colors ${
                activeTab === 'normalized'
                  ? 'border-amber-600 text-amber-800 dark:text-amber-300'
                  : 'border-transparent text-slate-500 hover:text-slate-700'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>تعارض‌های رکوردی ماندگار ({toPersianDigits(normalizedConflicts.length)})</span>
            </button>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {(activeTab === 'normalized' || !conflict) && normalizedConflicts.length > 0 ? (
            <div className="space-y-3">
              {normalizedConflicts.map((nc) => (
                <div
                  key={nc.key}
                  className="p-3.5 rounded-xl border border-amber-200 dark:border-amber-800/70 bg-amber-50/40 dark:bg-slate-950/60 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200 font-bold text-[11px]">
                        {nc.collectionLabel}
                      </span>
                      <span className="font-code font-bold text-slate-800 dark:text-slate-100">
                        {nc.recordId}
                      </span>
                      {nc.remoteAction === 'delete' || nc.remoteDeletedAt ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-100 dark:bg-rose-900/50 text-rose-700 dark:text-rose-200 text-[10.5px] font-bold">
                          <Trash2 className="w-3 h-3" />
                          <span>حذف در سرور ({nc.remoteDeletedAt || '—'})</span>
                        </span>
                      ) : (
                        <span className="font-code text-[11px] text-slate-500">
                          نسخه ابری #{toPersianDigits(nc.remoteVersion)}
                        </span>
                      )}
                    </div>
                    <span className="text-[10.5px] text-slate-500 font-code">
                      {nc.detectedAt}
                    </span>
                  </div>

                  {nc.fieldDiffs.length > 0 && (
                    <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                      <table className="w-full text-[11px]">
                        <thead>
                          <tr className="bg-slate-100/80 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300">
                            <th className="px-2.5 py-1.5 text-right font-bold">فیلد</th>
                            <th className="px-2.5 py-1.5 text-right font-bold text-teal-700 dark:text-teal-300">مقدار محلی</th>
                            <th className="px-2.5 py-1.5 text-right font-bold text-sky-700 dark:text-sky-300">مقدار ابری</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {nc.fieldDiffs.map((fd) => (
                            <tr key={fd.field}>
                              <td className="px-2.5 py-1.5 font-semibold text-slate-700 dark:text-slate-200">{fd.label}</td>
                              <td className="px-2.5 py-1.5 font-code text-teal-800 dark:text-teal-300">{fd.localValue}</td>
                              <td className="px-2.5 py-1.5 font-code text-sky-800 dark:text-sky-300">{fd.remoteValue}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {onResolveNormalizedConflict && (
                    <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        disabled={resolvingNormKey === nc.key}
                        onClick={() => void handleResolveNormalized(nc.key, 'remote')}
                        className="px-3 py-1.5 rounded-lg bg-sky-700 hover:bg-sky-800 text-white font-bold text-[11px] disabled:opacity-50"
                      >
                        اعمال نسخه سرور (ابری)
                      </button>
                      <button
                        type="button"
                        disabled={resolvingNormKey === nc.key}
                        onClick={() => void handleResolveNormalized(nc.key, 'local')}
                        className="px-3 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white font-bold text-[11px] disabled:opacity-50"
                      >
                        حفظ و ارسال نسخه محلی
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : (
            conflict &&
            summary && (
              <>
                {/* Side-by-Side Comparison Cards */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="p-3.5 rounded-xl bg-teal-50/70 dark:bg-teal-950/30 border border-teal-200/80 dark:border-teal-800/70 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-bold text-teal-900 dark:text-teal-200">
                        <Laptop className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                        <span>آخرین تغییر محلی (این دستگاه)</span>
                      </span>
                      {conflict.localRevision > 0 && (
                        <span className="font-code text-[11px] font-semibold text-teal-700 dark:text-teal-300">
                          نسخه #{toPersianDigits(conflict.localRevision)}
                        </span>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-2 pt-1 text-[11px] text-slate-700 dark:text-slate-300">
                      <div className="px-2.5 py-1.5 rounded-lg bg-white/80 dark:bg-slate-900/70 border border-teal-100 dark:border-teal-900/60">
                        اسناد: <strong className="font-code">{toPersianDigits(summary.localCounts.vouchers)}</strong>
                      </div>
                      <div className="px-2.5 py-1.5 rounded-lg bg-white/80 dark:bg-slate-900/70 border border-teal-100 dark:border-teal-900/60">
                        فاکتورها: <strong className="font-code">{toPersianDigits(summary.localCounts.invoices)}</strong>
                      </div>
                      <div className="px-2.5 py-1.5 rounded-lg bg-white/80 dark:bg-slate-900/70 border border-teal-100 dark:border-teal-900/60">
                        کالاها: <strong className="font-code">{toPersianDigits(summary.localCounts.products)}</strong>
                      </div>
                      <div className="px-2.5 py-1.5 rounded-lg bg-white/80 dark:bg-slate-900/70 border border-teal-100 dark:border-teal-900/60">
                        چک و اشخاص:{' '}
                        <strong className="font-code">
                          {toPersianDigits(summary.localCounts.cheques + summary.localCounts.parties)}
                        </strong>
                      </div>
                    </div>
                  </div>

                  <div className="p-3.5 rounded-xl bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200/80 dark:border-sky-800/70 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-bold text-sky-900 dark:text-sky-200">
                        {isP2P ? (
                          <Network className="w-4 h-4 text-sky-700 dark:text-sky-400" />
                        ) : (
                          <Cloud className="w-4 h-4 text-sky-700 dark:text-sky-400" />
                        )}
                        <span>{remoteTitle}</span>
                      </span>
                      {conflict.remoteRevision > 0 && (
                        <span className="font-code text-[11px] font-semibold text-sky-700 dark:text-sky-300">
                          نسخه #{toPersianDigits(conflict.remoteRevision)}
                        </span>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-2 pt-1 text-[11px] text-slate-700 dark:text-slate-300">
                      <div className="px-2.5 py-1.5 rounded-lg bg-white/80 dark:bg-slate-900/70 border border-sky-100 dark:border-sky-900/60">
                        اسناد: <strong className="font-code">{toPersianDigits(summary.remoteCounts.vouchers)}</strong>
                      </div>
                      <div className="px-2.5 py-1.5 rounded-lg bg-white/80 dark:bg-slate-900/70 border border-sky-100 dark:border-sky-900/60">
                        فاکتورها: <strong className="font-code">{toPersianDigits(summary.remoteCounts.invoices)}</strong>
                      </div>
                      <div className="px-2.5 py-1.5 rounded-lg bg-white/80 dark:bg-slate-900/70 border border-sky-100 dark:border-sky-900/60">
                        کالاها: <strong className="font-code">{toPersianDigits(summary.remoteCounts.products)}</strong>
                      </div>
                      <div className="px-2.5 py-1.5 rounded-lg bg-white/80 dark:bg-slate-900/70 border border-sky-100 dark:border-sky-900/60">
                        چک و اشخاص:{' '}
                        <strong className="font-code">
                          {toPersianDigits(summary.remoteCounts.cheques + summary.remoteCounts.parties)}
                        </strong>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Conflicting Documents Breakdown + Record-Level Field Diffs + Deletion Metadata + Manual Merge */}
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 overflow-hidden">
                  <div className="px-3.5 py-2.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-bold text-slate-800 dark:text-slate-100">
                      <FileWarning className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                      <span>
                        مقایسه رکوردی اسناد دارای اختلاف ({toPersianDigits(summary.totalConflictingDocs)} مورد)
                      </span>
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[11px] text-slate-500 dark:text-slate-400 font-code">
                        ویرایش همزمان: {toPersianDigits(summary.modifiedCount)} · حذف/ویرایش:{' '}
                        {toPersianDigits(summary.deletedVsModifiedCount ?? 0)} · فقط محلی:{' '}
                        {toPersianDigits(summary.localOnlyCount)} · فقط ابری:{' '}
                        {toPersianDigits(summary.remoteOnlyCount)}
                      </span>
                      {allDocs.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            const next = !manualMergeEnabled;
                            setManualMergeEnabled(next);
                            setMergeError(null);
                            if (next) setRememberAsDefault(false);
                          }}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors ${
                            manualMergeEnabled
                              ? 'bg-indigo-600 text-white border-indigo-600'
                              : 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 border-indigo-300 dark:border-indigo-700 hover:bg-indigo-50'
                          }`}
                        >
                          <GitMerge className="w-3.5 h-3.5" />
                          <span>{manualMergeEnabled ? 'خروج از ادغام دستی' : 'ادغام امن دستی به تفکیک رکورد'}</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {allDocs.length === 0 ? (
                    <div className="p-3.5 text-[11px] text-slate-600 dark:text-slate-400 leading-5">
                      اختلاف در نسخه متادیتا یا تنظیمات فضای کاری شناسایی شده است. انتخاب شما مشخص می‌کند
                      کدام نسخه به‌عنوان وضعیت نهایی ثبت شود.
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-200/70 dark:divide-slate-800 max-h-64 overflow-y-auto">
                      {allDocs.map((doc) => {
                        const docKey = `${doc.collection}:${doc.id}`;
                        const chosen = recordChoices[docKey] || 'local';
                        return (
                          <div
                            key={`${doc.collection}_${doc.id}`}
                            className="px-3.5 py-3 space-y-2 bg-white/80 dark:bg-slate-900/60"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="font-bold text-slate-800 dark:text-slate-100 truncate">
                                  {doc.title}
                                </span>
                                {doc.deletionMetadata && (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-100 dark:bg-rose-900/50 text-rose-700 dark:text-rose-200 text-[10.5px] font-bold shrink-0">
                                    <Trash2 className="w-3 h-3" />
                                    <span>
                                      {doc.deletionMetadata.deletedSide === 'remote'
                                        ? 'حذف در نسخه مقابل'
                                        : 'حذف در این دستگاه'}
                                    </span>
                                  </span>
                                )}
                              </div>
                              <span className="text-[10.5px] font-semibold px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 shrink-0">
                                {doc.collectionLabel}
                              </span>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px]">
                              <div className="text-teal-800 dark:text-teal-300">
                                <span className="font-semibold">محلی: </span>
                                {doc.localSummary}
                                {doc.localUpdatedAt && (
                                  <span className="block text-[10px] text-slate-400 font-code mt-0.5">
                                    بروزرسانی: {doc.localUpdatedAt}
                                    {doc.localDeviceId ? ` · ${doc.localDeviceId}` : ''}
                                  </span>
                                )}
                              </div>
                              <div className="text-sky-800 dark:text-sky-300">
                                <span className="font-semibold">ابری/همتا: </span>
                                {doc.remoteSummary}
                                {doc.remoteUpdatedAt && (
                                  <span className="block text-[10px] text-slate-400 font-code mt-0.5">
                                    بروزرسانی: {doc.remoteUpdatedAt}
                                    {doc.remoteDeviceId ? ` · ${doc.remoteDeviceId}` : ''}
                                  </span>
                                )}
                              </div>
                            </div>

                            {doc.deletionMetadata && (
                              <div className="text-[10.5px] px-2.5 py-1.5 rounded bg-rose-50/70 dark:bg-rose-950/30 border border-rose-200/70 dark:border-rose-800/60 text-rose-800 dark:text-rose-200">
                                متادیتای حذف ({doc.deletionMetadata.tombstoneSummary}): زمان{' '}
                                <span className="font-code">{doc.deletionMetadata.deletedAt || 'نامشخص'}</span>
                                {doc.deletionMetadata.deletedByDevice
                                  ? ` · دستگاه: ${doc.deletionMetadata.deletedByDevice}`
                                  : ''}
                              </div>
                            )}

                            {doc.fieldDiffs && doc.fieldDiffs.length > 0 && (
                              <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-slate-800">
                                <table className="w-full text-[10.5px]">
                                  <thead>
                                    <tr className="bg-slate-100/80 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300">
                                      <th className="px-2 py-1 text-right font-bold">فیلد</th>
                                      <th className="px-2 py-1 text-right font-bold text-teal-700 dark:text-teal-300">محلی</th>
                                      <th className="px-2 py-1 text-right font-bold text-sky-700 dark:text-sky-300">ابری/همتا</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                    {doc.fieldDiffs.map((fd) => (
                                      <tr key={fd.field}>
                                        <td className="px-2 py-1 font-semibold text-slate-700 dark:text-slate-200">{fd.label}</td>
                                        <td className="px-2 py-1 font-code text-teal-800 dark:text-teal-300">{fd.localValue}</td>
                                        <td className="px-2 py-1 font-code text-sky-800 dark:text-sky-300">{fd.remoteValue}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )}

                            {manualMergeEnabled && (
                              <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px]">
                                <span className="font-bold text-indigo-800 dark:text-indigo-300">
                                  انتخاب برای ادغام دستی:
                                </span>
                                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                  <input
                                    type="radio"
                                    name={`merge_choice_${docKey}`}
                                    checked={chosen === 'local'}
                                    onChange={() =>
                                      setRecordChoices((prev) => ({ ...prev, [docKey]: 'local' }))
                                    }
                                    className="accent-teal-700"
                                  />
                                  <span className="font-semibold text-teal-800 dark:text-teal-300">
                                    نسخه محلی
                                  </span>
                                </label>
                                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                  <input
                                    type="radio"
                                    name={`merge_choice_${docKey}`}
                                    checked={chosen === 'remote'}
                                    onChange={() =>
                                      setRecordChoices((prev) => ({ ...prev, [docKey]: 'remote' }))
                                    }
                                    className="accent-sky-700"
                                  />
                                  <span className="font-semibold text-sky-800 dark:text-sky-300">
                                    نسخه ابری / همتا
                                  </span>
                                </label>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Unacknowledged Local Mutation Guard Warning */}
                {needsRemoteDiscardConfirm && unackedReport && (
                  <div className="p-3.5 rounded-xl bg-rose-50/80 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/70 space-y-2">
                    <div className="flex items-start gap-2 text-rose-800 dark:text-rose-200 font-bold">
                      <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>هشدار حفاظت از داده‌های محلی تاییدنشده پیش از بازگردانی نسخه ابری</span>
                    </div>
                    <ul className="list-disc pr-5 space-y-0.5 text-[11px] text-rose-700 dark:text-rose-300">
                      {unackedReport.reasons.map((r, i) => (
                        <li key={i}>{r}</li>
                      ))}
                    </ul>
                    <label className="flex items-start gap-2 pt-1 cursor-pointer select-none text-[11px] text-slate-800 dark:text-slate-100">
                      <input
                        type="checkbox"
                        checked={confirmRemoteDiscard}
                        onChange={(e) => {
                          setConfirmRemoteDiscard(e.target.checked);
                          if (e.target.checked) setMergeError(null);
                        }}
                        className="mt-0.5 w-4 h-4 accent-rose-700 cursor-pointer"
                      />
                      <span>
                        تایید می‌کنم پیش از بازگردانی نسخه ابری/همتا، یک نسخه پشتیبان ایمنی محلی در IndexedDB و
                        آرشیو صف خروجی ذخیره شود و سپس نسخه مقابل اعمال گردد.
                      </span>
                    </label>
                  </div>
                )}

                {mergeError && (
                  <div className="p-3 rounded-xl bg-rose-100/90 dark:bg-rose-950/60 border border-rose-300 dark:border-rose-700 text-rose-800 dark:text-rose-200 font-semibold text-[11px]">
                    {mergeError}
                  </div>
                )}

                {/* Save as Future Default Checkbox (disabled during manual per-record merge) */}
                {!manualMergeEnabled && (
                  <label className="flex items-start gap-2.5 p-3.5 rounded-xl bg-slate-100/80 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={rememberAsDefault}
                      onChange={(e) => setRememberAsDefault(e.target.checked)}
                      disabled={isResolving || Boolean(submittingChoice)}
                      className="mt-0.5 w-4 h-4 rounded accent-teal-700 cursor-pointer"
                    />
                    <div className="space-y-0.5">
                      <div className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                        <ShieldCheck className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0" />
                        <span>این انتخاب را به‌عنوان پیش‌فرض حل خودکار تداخلات آینده ذخیره کن</span>
                      </div>
                      <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-5">
                        توجه: در صورت وجود اسناد مالی تاییدنشده یا تداخل روی فاکتور/سند حسابداری، سامانه
                        همیشه برای جلوگیری از حذف ناخواسته از شما تایید می‌گیرد.
                      </p>
                    </div>
                  </label>
                )}
              </>
            )
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-4 bg-slate-50 dark:bg-slate-950/60 border-t border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
          <button
            type="button"
            onClick={onDismiss}
            disabled={isResolving || Boolean(submittingChoice)}
            className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            {conflict ? 'تصمیم‌گیری بعدی' : 'بستن'}
          </button>

          {conflict && activeTab === 'snapshot' && (
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              {manualMergeEnabled && (
                <button
                  type="button"
                  onClick={() => void handleChoose('merge_safe')}
                  disabled={isResolving || Boolean(submittingChoice)}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg bg-indigo-700 hover:bg-indigo-800 text-white text-xs font-bold shadow-sm disabled:opacity-50 transition-colors"
                >
                  {submittingChoice === 'merge_safe' ? (
                    <RefreshCw className="w-4 h-4 animate-spin" />
                  ) : (
                    <GitMerge className="w-4 h-4" />
                  )}
                  <span>تایید و اعمال ادغام امن دستی</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => void handleChoose('restore_remote')}
                disabled={
                  isResolving ||
                  Boolean(submittingChoice) ||
                  (needsRemoteDiscardConfirm && !confirmRemoteDiscard)
                }
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg bg-sky-700 hover:bg-sky-800 text-white text-xs font-bold shadow-sm disabled:opacity-50 transition-colors"
              >
                {submittingChoice === 'restore_remote' ? (
                  <RefreshCw className="w-4 h-4 animate-spin" />
                ) : (
                  <ArrowDownToLine className="w-4 h-4" />
                )}
                <span>{restoreLabel}</span>
              </button>

              <button
                type="button"
                onClick={() => void handleChoose('keep_local')}
                disabled={isResolving || Boolean(submittingChoice)}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold shadow-sm disabled:opacity-50 transition-colors"
              >
                {submittingChoice === 'keep_local' ? (
                  <RefreshCw className="w-4 h-4 animate-spin" />
                ) : (
                  <ArrowUpFromLine className="w-4 h-4" />
                )}
                <span>حفظ آخرین تغییر محلی</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
