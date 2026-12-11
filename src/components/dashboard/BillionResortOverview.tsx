import React from 'react';
import {
  Activity, Bell, BookOpen, CheckCircle2, ChevronLeft, LayoutDashboard,
  MessageCircle, Search, Settings2, Sun, Moon, Wallet, Wifi, WifiOff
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

const money = (value: number, unit: 'IRR' | 'IRT') => formatCompactMoney(value, unit);
const navItems = [
  { label: 'داشبورد', icon: LayoutDashboard, module: 'dashboard', workspaceTab: undefined },
  { label: 'دفتر کل', icon: BookOpen, module: 'vouchers', workspaceTab: undefined },
  { label: 'حساب‌ها', icon: Wallet, module: 'accounts', workspaceTab: undefined },
  { label: 'فعالیت', icon: Activity, module: 'audit', workspaceTab: undefined },
  { label: 'پیام‌ها', icon: MessageCircle, module: 'dashboard', workspaceTab: 'intelligence' as const },
  { label: 'تنظیمات', icon: Settings2, module: 'settings', workspaceTab: undefined },
];

export const BillionResortOverview: React.FC<Props> = (p) => {
  const bars = p.chart.slice(-12);
  const max = Math.max(1, ...bars.flatMap((x) => [Number(x.درآمد) || 0, Number(x.هزینه) || 0, Number(x.سود) || 0]));
  const totalMix = Math.max(1, p.liquidity + p.receivables + p.payables);
  const cashShare = Math.round((p.liquidity / totalMix) * 100);
  const receivableShare = Math.round((p.receivables / totalMix) * 100);
  const payablesShare = Math.max(0, 100 - cashShare - receivableShare);
  const themeIcon = p.themeMode === 'dark' ? <Moon size={15}/> : p.themeMode === 'light' ? <Sun size={15}/> : <BookOpen size={15}/>;

  return (
    <main className="billion-resort-overview" dir="rtl">
      <header className="bro-topbar">
        <div className="bro-brand">
          <span className="bro-brand-mark">B</span>
          <span className="bro-brand-copy"><b>Billion.co</b><small>سامانه حسابداری و مدیریت مالی</small></span>
        </div>
        <button className="bro-search" type="button" onClick={p.onOpenSearch ?? p.onOpenCopilot} aria-label="جستجوی اسناد و حساب‌ها">
          <Search size={16}/><span>جستجوی اسناد، حساب‌ها، اشخاص و کالاها…</span>
        </button>
        <div className="bro-top-actions">
          <span className={p.online ? 'bro-online' : 'bro-offline'}>{p.online ? <Wifi size={13}/> : <WifiOff size={13}/>} {p.online ? 'همگام' : 'آفلاین'}</span>
          <button className="bro-icon-button bro-theme-toggle" type="button" onClick={p.onCycleTheme} aria-label="تغییر پوسته">{themeIcon}</button>
          <button className="bro-icon-button" type="button" aria-label="اعلان‌ها"><Bell size={17}/><i/></button>
          <div className="bro-user"><span className="bro-user-avatar">م</span><div><b>مدیر مالی</b><small>{p.companyName || 'مدیر سیستم'}</small></div></div>
        </div>
      </header>

      <div className="bro-layout">
        <aside className="bro-rail" aria-label="ناوبری اصلی">
          {navItems.map(({ label, icon: Icon, module, workspaceTab }) => (
            <button key={label} type="button" title={label} aria-label={label} onClick={() => workspaceTab && p.onOpenIntelligenceTab ? p.onOpenIntelligenceTab() : p.onNavigate(module)} className={module === 'dashboard' && !workspaceTab ? 'active' : ''}>
              <Icon size={18}/><span>{label}</span>
            </button>
          ))}
        </aside>

        <section className="bro-scene">
          <div className="bro-scene-meta">
            <span className="bro-live-count">● نمای زنده مالی · {toPersianDigits(p.accountCount)} حساب فعال</span>
            <span className="bro-balance-state"><CheckCircle2 size={13}/> {p.balanced ? 'تراز مالی متوازن' : 'نیازمند بررسی تراز'}</span>
          </div>
          <section className="bro-finance-stage" aria-label="نمای کلی وضعیت مالی">
            <div className="bro-stage-heading">
              <span className="bro-stage-kicker">BILLION FINANCIAL WORKSPACE</span>
              <h2>نمای یکپارچه امور مالی</h2>
              <p>وضعیت حساب‌ها، اسناد و جریان مالی کسب‌وکار در یک نگاه</p>
            </div>
            <div className="bro-stage-status">
              <span><i/> {toPersianDigits(p.accountCount)} حساب فعال</span>
              <span><i/> {p.balanced ? 'تراز آزمایشی متوازن' : 'تراز آزمایشی نیازمند بررسی'}</span>
              <span><i/> {toPersianDigits(p.pendingCount)} سند در انتظار پیگیری</span>
            </div>
            <nav className="bro-stage-links" aria-label="دسترسی سریع مالی">
              <button type="button" onClick={() => p.onNavigate('accounts')}>دفتر حساب‌ها <ChevronLeft size={14}/></button>
              <button type="button" onClick={() => p.onNavigate('vouchers')}>اسناد حسابداری <ChevronLeft size={14}/></button>
              <button type="button" onClick={() => p.onNavigate('reports')}>گزارش‌های مالی <ChevronLeft size={14}/></button>
            </nav>
          </section>
          <div className="bro-bottom-grid">
            <article className="bro-glass bro-mix">
              <div className="bro-card-title"><div><h2>ترکیب مانده حساب‌ها</h2><small>سهم گروه‌های حساب از کل مانده</small></div></div>
              <div className="bro-mix-content">
                <div className="bro-donut" style={{background:`conic-gradient(#69c9f0 0 ${cashShare}%,#a7dff5 ${cashShare}% ${cashShare + receivableShare}%,#edf7fc ${cashShare + receivableShare}% 100%)`}}>
                  <div><b>{toPersianDigits(p.accountCount)}</b><small>حساب</small></div>
                </div>
                <div className="bro-legend">
                  <span><i className="cyan"/> بانک و صندوق <b>{toPersianDigits(cashShare)}٪</b></span>
                  <span><i className="blue"/> دریافتنی‌ها <b>{toPersianDigits(receivableShare)}٪</b></span>
                  <span><i className="white"/> پرداختنی‌ها <b>{toPersianDigits(payablesShare)}٪</b></span>
                </div>
              </div>
            </article>
            <article className="bro-glass bro-bookings">
              <div className="bro-card-title"><div><h2>روند فروش و خرید</h2><small>گردش مالی ماهانه · ۱۲ ماه اخیر</small></div><button type="button" onClick={() => p.onNavigate('reports')}>گزارش کامل <ChevronLeft size={14}/></button></div>
              <div className="bro-chart" dir="ltr">
                {bars.map((v, i) => <div className={'bro-bar-group ' + (i === bars.length - 1 ? 'current' : '')} key={i}>
                  <i style={{height: ((Number(v.درآمد) || 0) / max * 100) + '%'}}/>
                  <i style={{height: ((Number(v.هزینه) || 0) / max * 100) + '%'}}/>
                  <i style={{height: ((Number(v.سود) || 0) / max * 100) + '%'}}/>
                </div>)}
              </div>
              <div className="bro-months" dir="ltr">{bars.map((v, i) => <span key={i}>{String(v.month || '').slice(0, 3)}</span>)}</div>
            </article>
          </div>
        </section>

        <aside className="bro-overview">
          <h1>خلاصه مالی</h1>
          <div className="bro-kpi-grid">
            <button type="button" onClick={() => p.onNavigate('treasury')} className="bro-kpi bro-kpi-cash">
              <small>مانده نقد و بانک</small><b>{money(p.liquidity, p.unit)}</b><span>به‌روز</span><div className="bro-kpi-spark spark-cash"/>
            </button>
            <button type="button" onClick={() => p.onNavigate('vouchers')} className="bro-kpi bro-kpi-alerts">
              <small>اسناد معوق</small><b>{toPersianDigits(p.pendingCount)}</b><span>نیازمند بررسی</span><div className="bro-lollipop">{[48,66,54,43,82,60].map((h,i)=><i key={i} style={{height:h+'%'}}/>)}</div>
            </button>
            <button type="button" onClick={() => p.onNavigate('invoices')} className="bro-kpi bro-kpi-sales">
              <small>فروش ماه جاری</small><b>{money(p.sales, p.unit)}</b><span>این ماه</span><div className="bro-kpi-spark spark-sales"/>
            </button>
            <button type="button" onClick={() => p.onNavigate('accounts')} className="bro-kpi bro-kpi-receivable">
              <small>مطالبات باز</small><b>{money(p.receivables, p.unit)}</b><span>دریافتنی‌ها</span><div className="bro-gauge"><i/></div>
            </button>
          </div>

          <article className="bro-task">
            <div className="bro-task-meta">در انتظار پیگیری · {toPersianDigits(p.pendingCount)} مورد</div>
            <h2>اسناد و چک‌های نیازمند بررسی</h2>
            <div className="bro-task-owner"><span>م</span><div><b>مدیر مالی</b><small>وضعیت دفاتر · سال مالی {toPersianDigits(p.fiscalYear)}</small></div></div>
            <div className="bro-progress"><i style={{width: p.pendingCount ? '28%' : '100%'}}/></div>
            <small className="bro-progress-caption">{p.pendingCount ? 'موارد نیازمند اقدام' : 'مورد معوقی ثبت نشده است'}</small>
          </article>

          <article className="bro-messages">
            <div className="bro-card-title"><h2>فعالیت‌های اخیر</h2><Activity size={17}/></div>
            <button type="button" className="bro-activity-row" onClick={() => p.onNavigate('invoices')}>
              <span className="bro-activity-avatar">ف</span><span><b>فاکتورهای فروش</b><small>{toPersianDigits(p.invoiceCount ?? 0)} فاکتور ثبت‌شده</small></span><ChevronLeft size={14}/>
            </button>
            <button type="button" className="bro-activity-row" onClick={() => p.onNavigate('vouchers')}>
              <span className="bro-activity-avatar">س</span><span><b>اسناد حسابداری</b><small>{toPersianDigits(p.voucherCount)} سند ثبت‌شده</small></span><ChevronLeft size={14}/>
            </button>
            <button type="button" className="bro-activity-row" onClick={() => p.onNavigate('inventory')}>
              <span className="bro-activity-avatar">ا</span><span><b>موجودی انبار</b><small>{toPersianDigits(p.productCount)} قلم کالا</small></span><ChevronLeft size={14}/>
            </button>
          </article>
        </aside>
      </div>
    </main>
  );
};
