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

        <section className="bro-dashboard-content" aria-label="داشبورد مالی">
          <div className="bro-dashboard-heading">
            <div><span>پیشخوان مدیریتی</span><h1>داشبورد</h1><small>نمای کلی وضعیت مالی کسب‌وکار · سال مالی {toPersianDigits(p.fiscalYear)}</small></div>
            <div className="bro-heading-status"><i className={p.online ? 'is-online' : ''}/>{p.online ? 'همگام‌سازی فعال' : 'حالت آفلاین'}</div>
          </div>

          <section className="bro-summary-strip" aria-label="شاخص‌های مالی">
            <article className="bro-summary-item summary-cash"><span className="bro-summary-icon"><Wallet size={21}/></span><div><small>مانده نقد و بانک</small><b>{money(p.liquidity,p.unit)}</b><em>موجودی در دسترس</em></div></article>
            <article className="bro-summary-item summary-sales"><span className="bro-summary-icon"><Activity size={21}/></span><div><small>فروش ماه جاری</small><b>{money(p.sales,p.unit)}</b><em>فروش ثبت‌شده</em></div></article>
            <article className="bro-summary-item summary-receivable"><span className="bro-summary-icon"><BookOpen size={21}/></span><div><small>مطالبات باز</small><b>{money(p.receivables,p.unit)}</b><em>حساب‌های دریافتنی</em></div></article>
          </section>

          <section className="bro-dashboard-middle">
            <article className="bro-dashboard-panel bro-sales-panel">
              <div className="bro-panel-heading"><div><h2>روند درآمد، هزینه و سود</h2><small>گردش مالی ماهانه · {toPersianDigits(bars.length)} دوره اخیر</small></div><button type="button" onClick={() => p.onNavigate('reports')}>گزارش کامل <ChevronLeft size={14}/></button></div>
              <div className="bro-chart" dir="ltr">
                {bars.map((v,i)=><div className={'bro-bar-group '+(i===bars.length-1?'current':'')} key={i}>
                  <i style={{height:((Number(v.درآمد)||0)/max*100)+'%'}}/>
                  <i style={{height:((Number(v.هزینه)||0)/max*100)+'%'}}/>
                  <i style={{height:((Number(v.سود)||0)/max*100)+'%'}}/>
                </div>)}
              </div>
              <div className="bro-months" dir="ltr">{bars.map((v,i)=><span key={i}>{String(v.month||'').slice(0,3)}</span>)}</div>
              <div className="bro-chart-legend"><span><i className="legend-income"/> درآمد</span><span><i className="legend-expense"/> هزینه</span><span><i className="legend-profit"/> سود</span></div>
            </article>
            <article className="bro-dashboard-panel bro-mix-panel">
              <div className="bro-panel-heading"><div><h2>ترکیب وضعیت مالی</h2><small>سهم مانده نقد، مطالبات و بدهی‌ها</small></div></div>
              <div className="bro-mix-content">
                <div className="bro-donut" style={{background:`conic-gradient(#2787e8 0 ${cashShare}%,#39bd91 ${cashShare}% ${cashShare+receivableShare}%,#a78bfa ${cashShare+receivableShare}% ${cashShare+receivableShare+payablesShare}%)`}}><div><b>{toPersianDigits(p.accountCount)}</b><small>حساب فعال</small></div></div>
                <div className="bro-legend">
                  <span><i className="cyan"/> نقد و بانک <b>{money(p.liquidity,p.unit)}</b></span>
                  <span><i className="blue"/> مطالبات <b>{money(p.receivables,p.unit)}</b></span>
                  <span><i className="white"/> بدهی‌ها <b>{money(p.payables,p.unit)}</b></span>
                </div>
              </div>
              <div className="bro-account-health"><span><CheckCircle2 size={14}/>{p.balanced?'تراز آزمایشی متوازن':'تراز آزمایشی نیازمند بررسی'}</span><span>{toPersianDigits(p.pendingCount)} سند در انتظار</span></div>
            </article>
          </section>

          <section className="bro-dashboard-panel bro-activity-panel">
            <div className="bro-panel-heading"><div><h2>فعالیت‌های اخیر</h2><small>خلاصه عملیات ثبت‌شده در سامانه</small></div><button type="button" onClick={()=>p.onNavigate('audit')}>مشاهده همه <ChevronLeft size={14}/></button></div>
            <div className="bro-activity-list">
              <button type="button" className="bro-activity-row" onClick={()=>p.onNavigate('invoices')}><span className="bro-activity-avatar">ف</span><span><b>فاکتورهای فروش</b><small>{toPersianDigits(p.invoiceCount??0)} فاکتور ثبت‌شده</small></span><strong>فروش و خرید</strong><ChevronLeft size={15}/></button>
              <button type="button" className="bro-activity-row" onClick={()=>p.onNavigate('vouchers')}><span className="bro-activity-avatar">س</span><span><b>اسناد حسابداری</b><small>{toPersianDigits(p.voucherCount)} سند ثبت‌شده</small></span><strong>دفتر کل</strong><ChevronLeft size={15}/></button>
              <button type="button" className="bro-activity-row" onClick={()=>p.onNavigate('inventory')}><span className="bro-activity-avatar">ا</span><span><b>موجودی انبار</b><small>{toPersianDigits(p.productCount)} قلم کالا</small></span><strong>انبار و کالا</strong><ChevronLeft size={15}/></button>
            </div>
          </section>
        </section>
      </div>
    </main>
  );
};
