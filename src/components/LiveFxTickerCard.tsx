import React, { useCallback, useEffect, useState } from 'react';
import { ArrowDownRight, ArrowUpRight, CheckCircle2, ExternalLink, RefreshCw } from 'lucide-react';
import { useAccounting } from '../context/AccountingContext';
import { formatMoney, getTodayShamsi, toPersianDigits } from '../lib/format';
import { buildLocalFxResponseFromRates, isJsonHttpResponse } from '../lib/staticRuntimeGuard';
import { ActiveModule } from '../types/accounting';

interface LiveFxItem {
  code: 'USD' | 'EUR' | 'AED' | 'CNY';
  name: string;
  symbol: string;
  priceIrr: number;
  highIrr?: number;
  lowIrr?: number;
  changeIrr: number;
  changePercent: number;
  direction: 'up' | 'down' | 'flat';
  updatedTime: string;
}

interface LiveFxResponse {
  fetchedAt: number;
  source: string;
  sourceUrl: string;
  items: LiveFxItem[];
  cached?: boolean;
  stale?: boolean;
}

const DISPLAY_ORDER: ('USD' | 'CNY' | 'AED' | 'EUR')[] = ['USD', 'CNY', 'AED', 'EUR'];
const LIVE_FX_API_BASE_URL = 'https://holoo-apex-api.mehranbakhtarani.workers.dev';
const CACHED_FX_STORAGE_KEY = 'holoo_apex_cached_live_fx_v2';
const FX_SOURCE_STORAGE_KEY = 'holoo_apex_live_fx_source_v1';
type FxSourceId = 'tgju' | 'nerkhara' | 'bonbast';

function loadFxSource(): FxSourceId {
  try {
    const saved = localStorage.getItem(FX_SOURCE_STORAGE_KEY);
    return saved === 'nerkhara' || saved === 'bonbast' ? saved : 'tgju';
  } catch {
    return 'tgju';
  }
}

interface CachedLiveFxPayload extends LiveFxResponse {
  savedShamsiDate?: string;
}

function loadCachedFx(source: FxSourceId): CachedLiveFxPayload | null {
  try {
    const raw = localStorage.getItem(`${CACHED_FX_STORAGE_KEY}_${source}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedLiveFxPayload;
    return Array.isArray(parsed?.items) && parsed.items.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function saveCachedFx(payload: LiveFxResponse, source: FxSourceId): CachedLiveFxPayload {
  const enriched: CachedLiveFxPayload = {
    ...payload,
    savedShamsiDate: getTodayShamsi(),
  };
  try {
    localStorage.setItem(`${CACHED_FX_STORAGE_KEY}_${source}`, JSON.stringify(enriched));
  } catch {
    // ignore storage quota issue
  }
  return enriched;
}

export const LiveFxTickerCard: React.FC<{
  onNavigate: (mod: ActiveModule, intent?: string, subKey?: string) => void;
}> = ({ onNavigate }) => {
  const { profile, exchangeRates, upsertExchangeRate, showToast, logActivity } = useAccounting();
  const [source, setSource] = useState<FxSourceId>(() => loadFxSource());
  const [data, setData] = useState<CachedLiveFxPayload | null>(() => {
    const cached = loadCachedFx(source);
    if (cached) return cached;
    const local = buildLocalFxResponseFromRates(exchangeRates);
    return local.items.length > 0 ? local : null;
  });
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [syncingToErp, setSyncingToErp] = useState(false);
  const [isOfflineFallback, setIsOfflineFallback] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const workerBackoffRef = React.useRef(false);

  const fetchRates = useCallback(async (force = false, requestedSource: FxSourceId = source) => {
    const cached = loadCachedFx(requestedSource);
    const localFallback = cached || buildLocalFxResponseFromRates(exchangeRates);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setData(localFallback);
      setIsOfflineFallback(true);
      setError(null);
      setLoading(false);
      setRefreshing(false);
      return;
    }
    if (!force && workerBackoffRef.current) {
      return;
    }

    try {
      setLoading(true);
      if (force) setRefreshing(true);
      setError(null);
      const endpoint = new URL('/api/live-fx', LIVE_FX_API_BASE_URL);
      endpoint.searchParams.set('source', requestedSource);
      if (force) endpoint.searchParams.set('refresh', '1');
      const res = await fetch(endpoint.toString(), { method: 'GET', cache: force ? 'no-store' : 'default' });
      if (!isJsonHttpResponse(res)) throw new Error('پاسخ منبع نرخ ارز معتبر نیست.');
      const json = (await res.json()) as LiveFxResponse & { error?: string; code?: string };
      if (!res.ok) throw new Error(json.error || 'دریافت نرخ از منبع انتخاب‌شده ناموفق بود.');
      if (Array.isArray(json.items) && json.items.length > 0) {
        workerBackoffRef.current = false;
        setData(saveCachedFx(json, requestedSource));
        setIsOfflineFallback(false);
      } else {
        setData(localFallback);
        setIsOfflineFallback(true);
      }
    } catch (caught) {
      workerBackoffRef.current = true;
      setData(localFallback);
      setIsOfflineFallback(true);
      setError(caught instanceof Error ? caught.message : 'دریافت نرخ از منبع انتخاب‌شده ناموفق بود.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [exchangeRates, source]);

  const handleSourceChange = (nextSource: FxSourceId) => {
    setSource(nextSource);
    workerBackoffRef.current = false;
    setError(null);
    const cached = loadCachedFx(nextSource);
    const local = buildLocalFxResponseFromRates(exchangeRates);
    setData(cached || (local.items.length > 0 ? local : null));
    setIsOfflineFallback(true);
    try {
      localStorage.setItem(FX_SOURCE_STORAGE_KEY, nextSource);
    } catch {
      // Keep the selection for this session even if storage is unavailable.
    }
    void fetchRates(true, nextSource);
  };

  useEffect(() => {
    fetchRates(false, source);
    const onOnline = () => {
      workerBackoffRef.current = false;
      void fetchRates(false, source);
    };
    window.addEventListener('online', onOnline);
    const timer = window.setInterval(() => {
      fetchRates(false, source);
    }, 180_000);
    return () => {
      window.removeEventListener('online', onOnline);
      window.clearInterval(timer);
    };
  }, [fetchRates, source]);

  const orderedItems = DISPLAY_ORDER.map((code) => data?.items.find((i) => i.code === code)).filter(
    (x): x is LiveFxItem => Boolean(x)
  );

  const handleApplyToSystem = async () => {
    if (orderedItems.length === 0) return;
    setSyncingToErp(true);
    try {
      const today = getTodayShamsi();
      for (const item of orderedItems) {
        await upsertExchangeRate({
          currencyCode: item.code,
          date: today,
          rateToIrr: item.priceIrr,
          rateType: 'market',
          notes: `همگام‌سازی خودکار از ${data?.source || (source === 'nerkhara' ? 'نرخ‌آرا' : source === 'bonbast' ? 'بن‌بست' : 'TGJU')}`,
        });
      }
      logActivity(
        'ارز و نرخ روز',
        'همگام‌سازی نرخ‌های زنده ارز در سیستم',
        `نرخ دلار، یوان، درهم و یورو بر اساس تابلوی زنده بازار در تاریخ ${today} ذخیره شد.`
      );
      showToast('نرخ لحظه‌ای دلار، یوان، درهم و یورو در تابلوی نرخ روز سیستم ثبت شد.');
    } finally {
      setSyncingToErp(false);
    }
  };

  const unit = profile.currencyUnit;
  const canApplyToSystem = Boolean(data?.items.length) && !isOfflineFallback && !data?.stale;
  const fetchedTimeLabel = data?.fetchedAt
    ? new Date(data.fetchedAt).toLocaleTimeString('fa-IR', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : '';

  return (
    <section
      aria-label="تابلوی زنده قیمت روز ارز"
      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 sm:p-5"
    >
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3.5 border-b border-slate-100 dark:border-slate-800">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              قیمت لحظه‌ای ارزهای تجاری (دلار، یوان، درهم و یورو)
            </h2>
            {data?.sourceUrl && (
              <>
                <span className="text-xs text-slate-400" aria-hidden="true">·</span>
                <a
                  href={data.sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline"
                >
                  <span>منبع: {data.source}</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              </>
            )}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-2">
            {!data?.sourceUrl && <span>{data?.source || 'نرخ‌های ثبت‌شده در سیستم'}</span>}
            {data?.stale && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-semibold text-amber-700 dark:text-amber-400">دادهٔ منبع کهنه است؛ ثبت در نرخ امروز غیرفعال است</span>
              </>
            )}
            {error && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-semibold text-amber-700 dark:text-amber-400">{error}</span>
              </>
            )}
            {isOfflineFallback && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-semibold text-amber-700 dark:text-amber-400">
                  حالت آفلاین — آخرین نرخ معتبر{data?.savedShamsiDate ? ` (${toPersianDigits(data.savedShamsiDate)})` : ''}
                </span>
              </>
            )}
            {fetchedTimeLabel && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-code tabular-nums">آخرین بروزرسانی: {fetchedTimeLabel}</span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-300">
            <span>منبع نرخ</span>
            <select
              aria-label="انتخاب منبع نرخ ارز"
              value={source}
              onChange={(event) => handleSourceChange(event.target.value as FxSourceId)}
              className="min-h-9 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 text-xs text-slate-800 dark:text-slate-100"
            >
              <option value="tgju">TGJU</option>
              <option value="bonbast">بن‌بست (از خوراک نرخ‌آرا)</option>
              <option value="nerkhara">نرخ‌آرا (میانگین دو منبع)</option>
            </select>
          </label>
          <button
            type="button"
            onClick={handleApplyToSystem}
            disabled={syncingToErp || !canApplyToSystem}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>{syncingToErp ? 'در حال ثبت...' : 'اعمال در نرخ امروز سیستم'}</span>
          </button>
          <button
            type="button"
            onClick={() => fetchRates(true)}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>بروزرسانی زنده</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('currencies', 'rates', 'tr-fx-reval')}
            className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline px-1.5 whitespace-nowrap"
          >
            مدیریت ارزها
          </button>
        </div>
      </div>

      {loading && !data ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-4">
          {DISPLAY_ORDER.map((c) => (
            <div
              key={c}
              className="h-20 rounded-lg bg-slate-100/80 dark:bg-slate-800/60 animate-pulse"
            />
          ))}
        </div>
      ) : error && orderedItems.length === 0 ? (
        <div className="pt-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-rose-700 dark:text-rose-400">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => fetchRates(true)}
            className="font-semibold text-teal-700 dark:text-teal-400 hover:underline"
          >
            تلاش مجدد
          </button>
        </div>
      ) : orderedItems.length === 0 ? (
        <div className="pt-5 text-center text-xs text-slate-500 dark:text-slate-400">
          برای نمایش نرخ معتبر، اتصال منبع را برقرار کنید یا ابتدا نرخ ارز را در دفتر محلی ثبت کنید.
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x sm:divide-x-reverse divide-slate-100 dark:divide-slate-800 pt-3">
          {orderedItems.map((item) => {
            const isUp = item.direction === 'up';
            const isDown = item.direction === 'down';
            return (
              <div
                key={item.code}
                className="py-2.5 sm:py-1 sm:px-4 first:sm:pr-0 last:sm:pl-0 flex flex-col justify-between"
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-slate-800 dark:text-slate-100">
                    {item.name}
                  </span>
                  <span className="font-code text-[11px] font-bold text-slate-400">
                    {item.code} ({item.symbol})
                  </span>
                </div>

                <div className="mt-2 flex items-baseline justify-between gap-2">
                  <span className="text-lg font-extrabold font-code tabular-nums text-slate-900 dark:text-white">
                    {formatMoney(item.priceIrr, unit)}
                  </span>
                  <span
                    className={`inline-flex items-center gap-0.5 text-[11px] font-code tabular-nums font-semibold ${
                      isUp
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : isDown
                          ? 'text-rose-700 dark:text-rose-400'
                          : 'text-slate-500'
                    }`}
                  >
                    {isUp && <ArrowUpRight className="w-3.5 h-3.5" />}
                    {isDown && <ArrowDownRight className="w-3.5 h-3.5" />}
                    <span>
                      {item.changePercent > 0 ? '+' : ''}
                      {toPersianDigits(item.changePercent.toFixed(2))}٪
                    </span>
                  </span>
                </div>

                <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 font-code tabular-nums">
                  {item.lowIrr && item.highIrr ? (
                    <span>
                      بازه: {formatMoney(item.lowIrr, unit, false)} – {formatMoney(item.highIrr, unit, false)}
                    </span>
                  ) : (
                    <span>بازار آزاد</span>
                  )}
                  {item.updatedTime && <span>{toPersianDigits(item.updatedTime)}</span>}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
