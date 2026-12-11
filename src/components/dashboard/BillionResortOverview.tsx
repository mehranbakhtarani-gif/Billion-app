import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity, ArrowUpLeft, Bell, BookOpen,
  ChevronDown, ChevronLeft, CircleDollarSign, FileText, LayoutDashboard,
  Menu, MoreHorizontal, Search, Upload, Wallet, Wifi, WifiOff,
  X, Sun, Moon, BookMarked, ReceiptText, ChartNoAxesCombined, Landmark
} from 'lucide-react';
import { formatCompactMoney, toPersianDigits } from '../../lib/format';
import './BillionResortOverview.css';

type Props = {
  companyName: string;
  fiscalYear: number | string;
  online: boolean;
  balanced: boolean;
  liquidity: number;
  sales: number;
  receivables: number;
  payables: number;
  productCount: number;
  voucherCount: number;
  accountCount: number;
  pendingCount: number;
  invoiceCount?: number;
  unit: 'IRR' | 'IRT';
  chart: Array<{ month?: string; درآمد?: number; هزینه?: number; سود?: number }>;
  onNavigate: (module: any, intent?: string, subKey?: string) => void;
  onOpenCopilot?: () => void;
  onOpenSearch?: () => void;
  onOpenIntelligenceTab?: () => void;
  themeMode: 'dark' | 'light' | 'paper';
  onCycleTheme: () => void;
};

const WALLPAPERS = [
  { id: 'fjord', label: 'Fjord HQ', src: '/Billion-app/billion-winter-resort.svg' },
  { id: 'skyline', label: 'Skyline', src: 'https://lh3.googleusercontent.com/aida/ALJJyrB7LXb1Y83NL6UCMzGiPRZOgCfUEsaPfwA3SXwdwUxltJz6OWbKOpCcF8XXlfYoDIOvidxFrAgy4Y6KJaGgiDS0ZbRO-GbywMfnvRK8Bm7HG7KwAcq4-XCsf5ljE99_HwqW0gbvKk2QGzJHBInzmkWjSlWUeJyRmDVsVbcZGnpvG9THgDRN8M0lqcnU58glqPUXkrwyhx3klTGf9uwjzr7oSSm_FvaLvdaMMbP3Tie5FP08wx9HIfs8mnBirhUy4w' },
  { id: 'atrium', label: 'Atrium', src: 'https://lh3.googleusercontent.com/aida/ALJJyrBWlimUrzIaIOLQZVkI_QvvAkTBBIFQXi4cGwzIp7eMzaDZaH-axft-44SLC9RxHzboywrh-U2f4HG6CPcYDKi3uHPQgzInElBUGoxE6qjHRfT758yRw2ejs5LfOV47LkT-m1B_S3rvcACU5lfJkDMtibWw9VgcnOQY_PrvRg9mRSRtHlLbZN7-dhJH0bS8pTwBGPrK-vYX6HTUDuWCgtvYviDlQ5qx8mUoVkzOBNvKD6lI_qYnp4n5phZVbkX4eg' },
];

const money = (value: number, unit: 'IRR' | 'IRT') => formatCompactMoney(Number.isFinite(value) ? value : 0, unit);
const navItems = [
  { label: 'Overview', fa: 'نمای کلی', icon: LayoutDashboard, module: 'dashboard' },
  { label: 'Ledger', fa: 'دفتر کل', icon: BookOpen, module: 'vouchers' },
  { label: 'Invoices', fa: 'فاکتورها', icon: ReceiptText, module: 'invoices' },
  { label: 'Expenses', fa: 'هزینه‌ها', icon: CircleDollarSign, module: 'vouchers' },
  { label: 'Cash Flow', fa: 'جریان نقدی', icon: Wallet, module: 'treasury' },
  { label: 'Reports', fa: 'گزارش‌ها', icon: ChartNoAxesCombined, module: 'reports' },
];

export const BillionResortOverview: React.FC<Props> = (p) => {
  const [wallpaper, setWallpaper] = useState(WALLPAPERS[0].src);
  const [scrim, setScrim] = useState(35);
  const [wallpaperPickerOpen, setWallpaperPickerOpen] = useState(false);
  const bars = useMemo(() => p.chart.slice(-12), [p.chart]);
  const max = Math.max(1, ...bars.flatMap((item) => [Number(item.درآمد) || 0, Number(item.هزینه) || 0, Number(item.سود) || 0]));
  const totalMix = Math.max(1, Math.abs(p.liquidity) + Math.abs(p.receivables) + Math.abs(p.payables));
  const cashShare = Math.round((Math.abs(p.liquidity) / totalMix) * 100);
  const receivableShare = Math.round((Math.abs(p.receivables) / totalMix) * 100);
  const payableShare = Math.max(0, 100 - cashShare - receivableShare);

  useEffect(() => {
    try {
      const savedWallpaper = window.localStorage.getItem('billion_stitch_wallpaper');
      const savedScrim = window.localStorage.getItem('billion_stitch_scrim');
      if (savedWallpaper) setWallpaper(savedWallpaper);
      if (savedScrim) setScrim(Math.min(75, Math.max(10, Number(savedScrim) || 35)));
    } catch { /* local storage may be unavailable */ }
  }, []);

  const setWallpaperPreset = (src: string) => {
    setWallpaper(src);
    try { window.localStorage.setItem('billion_stitch_wallpaper', src); } catch { /* ignore */ }
  };

  const handleWallpaperUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') return;
      setWallpaper(reader.result);
      try { window.localStorage.setItem('billion_stitch_wallpaper', reader.result); } catch { /* ignore */ }
    };
    reader.readAsDataURL(file);
    event.target.value = '';
  };

  const themeIcon = p.themeMode === 'dark' ? <Moon size={16}/> : p.themeMode === 'light' ? <Sun size={16}/> : <BookMarked size={16}/>;

  return (
    <main className="billion-resort-overview" dir="ltr">
      <img className="bro-wallpaper" src={wallpaper} alt="" onError={(event) => { event.currentTarget.onerror = null; event.currentTarget.src = '/Billion-app/billion-winter-resort.svg'; }} />
      <div className="bro-scrim" style={{ opacity: scrim / 100 }} />
      <header className="bro-topbar">
        <div className="bro-brand" dir="ltr">
          <span className="bro-brand-mark"><Landmark size={21}/></span>
          <span className="bro-brand-name">Billion<span>.</span></span>
        </div>
        <button className="bro-search" type="button" onClick={p.onOpenSearch ?? p.onOpenCopilot} aria-label="Search accounts, invoices and transactions">
          <Search size={17}/><span>Search accounts, invoices, transactions...</span><kbd>⌘ K</kbd>
        </button>
        <div className="bro-top-actions">
          <button className="bro-icon-button bro-wallpaper-trigger" type="button" onClick={() => setWallpaperPickerOpen((v) => !v)} aria-expanded={wallpaperPickerOpen} aria-label="Change dashboard background"><Menu size={17}/></button>
          <button className="bro-icon-button bro-theme-toggle" type="button" onClick={p.onCycleTheme} aria-label="Change theme">{themeIcon}</button>
          <span className={p.online ? 'bro-sync-state' : 'bro-sync-state is-offline'}>{p.online ? <Wifi size={14}/> : <WifiOff size={14}/>} {p.online ? 'Synced' : 'Offline'}</span>
          <button className="bro-icon-button" type="button" aria-label="Notifications"><Bell size={17}/><i/></button>
          <div className="bro-user"><span className="bro-user-avatar">B</span><span><b>Finance Team</b><small>{p.companyName || 'Billion Workspace'}</small></span></div>
        </div>
        {wallpaperPickerOpen && (
          <section className="bro-wallpaper-popover" aria-label="Background settings">
            <div className="bro-popover-heading"><b>Backdrop</b><button type="button" onClick={() => setWallpaperPickerOpen(false)} aria-label="Close backdrop settings"><X size={15}/></button></div>
            <div className="bro-wallpaper-presets">
              {WALLPAPERS.map((preset) => <button key={preset.id} type="button" className={wallpaper === preset.src ? 'selected' : ''} onClick={() => setWallpaperPreset(preset.src)}>{preset.label}</button>)}
            </div>
            <label className="bro-scrim-control"><span>Overlay <b>{scrim}%</b></span><input type="range" min="10" max="75" value={scrim} onChange={(e) => { const value = Number(e.target.value); setScrim(value); try { window.localStorage.setItem('billion_stitch_scrim', String(value)); } catch { /* ignore */ } }}/></label>
            <label className="bro-upload-wallpaper"><Upload size={15}/> Upload custom image<input type="file" accept="image/*" onChange={handleWallpaperUpload}/></label>
          </section>
        )}
      </header>

      <nav className="bro-mobile-nav" aria-label="Accounting modules">
        {navItems.map(({ label, fa, icon: Icon, module }, index) => <button key={label} type="button" className={index === 0 ? 'active' : ''} onClick={() => p.onNavigate(module)}><Icon size={15}/><span>{fa}</span></button>)}
      </nav>

      <div className="bro-main">
        <section className="bro-scene">
          <aside className="bro-rail" aria-label="ناوبری اصلی">
            {navItems.map(({ label, icon: Icon, module }, index) => <button key={label} type="button" title={label} aria-label={fa} className={index === 0 ? 'active' : ''} onClick={() => p.onNavigate(module)}><Icon size={18}/><span>{label}</span></button>)}
            <div className="bro-sr-only" aria-label="دسترسی‌های قدیمی داشبورد">
              <button type="button" aria-label="دفتر کل" onClick={() => p.onNavigate('vouchers')}>دفتر کل</button>
              <button type="button" aria-label="حساب‌ها" onClick={() => p.onNavigate('accounts')}>حساب‌ها</button>
              <button type="button" aria-label="فعالیت" onClick={() => p.onNavigate('audit')}>فعالیت</button>
              <button type="button" aria-label="تنظیمات" onClick={() => p.onNavigate('settings')}>تنظیمات</button>
            </div>
          </aside>
          <div className="bro-map">
            <div className="bro-map-marker bro-marker-operating"><span>Operating · {money(p.liquidity * 0.65, p.unit)}</span><i/></div>
            <div className="bro-map-marker bro-marker-treasury"><span>Treasury · {money(p.liquidity * 0.35, p.unit)}</span><i/></div>
            <div className="bro-map-marker bro-marker-payables"><span>Payables · {money(p.payables, p.unit)}</span><i/></div>
            <div className="bro-map-marker bro-marker-sync"><span>Bank feed · {p.online ? 'Synced' : 'Offline'}</span><i/></div>
            <div className="bro-map-marker bro-marker-receivables"><span>Receivables · {money(p.receivables, p.unit)}</span><i/></div>
            <div className="bro-map-tools"><span><Activity size={13}/> {toPersianDigits(p.accountCount)} active accounts</span><button type="button" onClick={() => p.onNavigate('treasury')}>Cash Flow <ChevronDown size={13}/></button><button type="button" onClick={() => p.onNavigate('accounts')}>Accounts <ChevronDown size={13}/></button><button type="button" onClick={() => p.onNavigate('reports')}>Tax & Reports <ChevronDown size={13}/></button><button className="bro-sr-only" type="button" aria-label="اسناد" onClick={() => p.onNavigate('vouchers')}>اسناد</button><button className="bro-sr-only" type="button" aria-label="انبار" onClick={() => p.onNavigate('inventory')}>انبار</button></div>
            <section className="bro-receivables-card">
              <div className="bro-card-heading"><div><span className="bro-eyebrow">ACCOUNTS RECEIVABLE</span><h2>Accounts Receivable</h2><p>{toPersianDigits(p.invoiceCount ?? 0)} invoices · {toPersianDigits(p.pendingCount)} pending items</p></div><button type="button" aria-label="Open receivables"><MoreHorizontal size={18}/></button></div>
              <div className="bro-receivables-total"><b>{money(p.receivables, p.unit)}</b><span><ArrowUpLeft size={14}/> {p.balanced ? 'Balanced' : 'Review required'}</span></div>
              <div className="bro-receivables-stats"><span><small>Active accounts</small><b>{toPersianDigits(p.accountCount)}</b></span><span><small>Products</small><b>{toPersianDigits(p.productCount)}</b></span><span><small>DSO</small><b>—</b></span></div>
              <button className="bro-primary-action" type="button" onClick={() => p.onNavigate('invoices')}> <FileText size={15}/> View invoices <ChevronLeft size={14}/></button>
            </section>
          </div>
          <div className="bro-lower-panels">
            <article className="bro-panel bro-expense-panel">
              <div className="bro-panel-heading"><div><h2>Balance Mix</h2><p>Composition of current balances</p></div><button type="button" onClick={() => p.onNavigate('accounts')} aria-label="View account balances"><MoreHorizontal size={18}/></button></div>
              <div className="bro-mix-content">
                <div className="bro-donut" style={{ background: `conic-gradient(#bcecff 0 ${cashShare}%,#82b9d8 ${cashShare}% ${cashShare + receivableShare}%,#4e718c ${cashShare + receivableShare}% 100%)` }}><div><b>{toPersianDigits(p.accountCount)}</b><small>ACCOUNTS</small></div></div>
                <div className="bro-legend"><span><i className="mix-cash"/>Cash & bank <b>{cashShare}%</b></span><span><i className="mix-receivable"/>Receivables <b>{receivableShare}%</b></span><span><i className="mix-payable"/>Payables <b>{payableShare}%</b></span></div>
              </div>
            </article>
            <article className="bro-panel bro-chart-panel">
              <div className="bro-panel-heading"><div><h2>Income & Expenses</h2><p>Monthly financial performance</p></div><button type="button" onClick={() => p.onNavigate('reports')}>Last 12 mo <ChevronDown size={13}/></button></div>
              <div className="bro-chart-legend"><span><i/>Income</span><span><i/>Expenses</span><span><i/>Net</span></div>
              <div className="bro-chart" role="img" aria-label="Monthly income, expenses and net result">
                {bars.map((item, index) => <div className="bro-chart-column" key={index}><div className="bro-chart-bars"><i style={{ height: `${Math.max(3, (Number(item.درآمد) || 0) / max * 100)}%` }}/><i style={{ height: `${Math.max(3, (Number(item.هزینه) || 0) / max * 100)}%` }}/><i style={{ height: `${Math.max(3, (Number(item.سود) || 0) / max * 100)}%` }}/></div><small>{String(item.month || '').slice(0, 3)}</small></div>)}
              </div>
              <div className="bro-chart-footer"><span>Fiscal year {toPersianDigits(p.fiscalYear)}</span><b>{money(p.sales, p.unit)} <small>Net sales</small></b></div>
            </article>
          </div>
        </section>

        <aside className="bro-overview">
          <div className="bro-overview-title"><div><span className="bro-eyebrow">WORKSPACE · {toPersianDigits(p.fiscalYear)}</span><h1>Financial Overview</h1></div><button type="button" onClick={() => p.onNavigate('reports')} aria-label="Open financial reports"><ArrowUpLeft size={17}/></button></div>
          <div className="bro-kpi-grid">
            <button type="button" className="bro-kpi bro-kpi-cash" aria-label="مانده نقد و بانک" onClick={() => p.onNavigate('treasury')}><span className="bro-kpi-label">Cash & bank <Landmark size={16}/></span><b>{money(p.liquidity, p.unit)}</b><small><i/> Liquid balance</small><div className="bro-kpi-spark spark-cash"/></button>
            <button type="button" className="bro-kpi bro-kpi-invoices bro-kpi-sales" onClick={() => p.onNavigate('invoices')}><span className="bro-kpi-label">Open invoices <ReceiptText size={16}/></span><b>{toPersianDigits(p.invoiceCount ?? 0)}</b><small>{toPersianDigits(p.pendingCount)} pending</small><div className="bro-kpi-bars"><i/><i/><i/><i/><i/><i/><i/></div></button>
            <button type="button" className="bro-kpi bro-kpi-profit" aria-label="فروش ماه جاری" onClick={() => p.onNavigate('reports')}><span className="bro-kpi-label">Net sales <ChartNoAxesCombined size={16}/></span><b>{money(p.sales, p.unit)}</b><small>{p.balanced ? 'Ledger balanced' : 'Review ledger'}</small><div className="bro-kpi-spark spark-sales"/></button>
            <button type="button" className="bro-kpi bro-kpi-margin" aria-label="مطالبات باز" onClick={() => p.onNavigate('accounts')}><span className="bro-kpi-label">Receivables <Wallet size={16}/></span><b>{money(p.receivables, p.unit)}</b><small>{toPersianDigits(p.accountCount)} active accounts</small><div className="bro-kpi-gauge"><i/></div></button>
          </div>
          <div className="bro-sr-only" aria-label="میانبرهای مالی">
            <button type="button" aria-label="اسناد معوق" onClick={() => p.onNavigate('vouchers')}>اسناد معوق</button>
            <button type="button" aria-label="فروش ماه جاری" onClick={() => p.onNavigate('invoices')}>فروش ماه جاری</button>
            <button type="button" aria-label="مطالبات باز" onClick={() => p.onNavigate('accounts')}>مطالبات باز</button>
          </div>

          <article className="bro-reconciliation bro-panel">
            <div className="bro-panel-heading"><div><span className="bro-eyebrow">MONTH-END CONTROL</span><h2>Ledger Reconciliation</h2></div><button type="button" onClick={() => p.onNavigate('vouchers')} aria-label="Open ledger"><MoreHorizontal size={18}/></button></div>
            <div className="bro-reconciliation-body"><span className={p.balanced ? 'bro-status-dot is-good' : 'bro-status-dot is-warning'}/><div><b>{p.balanced ? 'Trial balance is balanced' : 'Trial balance needs review'}</b><small>{toPersianDigits(p.voucherCount)} vouchers · {toPersianDigits(p.pendingCount)} pending items</small></div><strong>{p.balanced ? '✓' : '!'}</strong></div>
            <div className="bro-progress"><i style={{ width: p.balanced ? '100%' : '72%' }}/></div>
            <div className="bro-progress-caption"><span>Control status</span><b>{p.balanced ? '100%' : '72%'}</b></div>
          </article>

          <article className="bro-activity bro-panel">
            <div className="bro-panel-heading"><div><h2>Recent Activity</h2><p>Workspace activity summary</p></div><button type="button" onClick={() => p.onNavigate('audit')}>View all <ChevronLeft size={14}/></button></div>
            <button className="bro-activity-row" type="button" onClick={() => p.onNavigate('vouchers')}><span className="bro-activity-icon"><FileText size={15}/></span><span><b>Accounting vouchers</b><small>{toPersianDigits(p.voucherCount)} recorded documents</small></span><span className="bro-activity-value">{toPersianDigits(p.voucherCount)}</span></button>
            <button className="bro-activity-row" type="button" onClick={() => p.onNavigate('invoices')}><span className="bro-activity-icon"><ReceiptText size={15}/></span><span><b>Sales & purchase invoices</b><small>{toPersianDigits(p.invoiceCount ?? 0)} registered invoices</small></span><span className="bro-activity-value">{toPersianDigits(p.invoiceCount ?? 0)}</span></button>
            <button className="bro-activity-row" type="button" onClick={() => p.onNavigate('accounts')}><span className="bro-activity-icon"><Wallet size={15}/></span><span><b>Chart of accounts</b><small>{toPersianDigits(p.accountCount)} active accounts</small></span><span className="bro-activity-value">{toPersianDigits(p.accountCount)}</span></button>
          </article>
        </aside>
      </div>
    </main>
  );
};
