import React, { useMemo } from 'react';
import {
  Activity, ArrowDownLeft, ArrowUpLeft, Bell, BookOpen, ChartNoAxesCombined,
  ChevronLeft, CircleDollarSign, FileText, Landmark, ReceiptText, Search,
  ShieldCheck, Wallet, Wifi, WifiOff
} from 'lucide-react';
import { formatCompactMoney, toPersianDigits } from '../../lib/format';
import './BillionResortOverview.css';

type Props = {
  companyName: string; fiscalYear: number | string; online: boolean; balanced: boolean;
  liquidity: number; sales: number; receivables: number; payables: number;
  productCount: number; voucherCount: number; accountCount: number; pendingCount: number;
  invoiceCount?: number; unit: 'IRR' | 'IRT';
  chart: Array<{ month?: string; درآمد?: number; هزینه?: number; سود?: number }>;
  onNavigate: (module: any, intent?: string, subKey?: string) => void;
  onOpenCopilot?: () => void; onOpenSearch?: () => void; onOpenIntelligenceTab?: () => void;
  themeMode: 'dark' | 'light' | 'paper'; onCycleTheme: () => void;
};

const money = (value: number, unit: 'IRR' | 'IRT') => formatCompactMoney(Number.isFinite(value) ? value : 0, unit);
const navItems = [
  { label: 'نمای کلی', icon: ChartNoAxesCombined, module: 'dashboard' },
  { label: 'دفتر کل', icon: BookOpen, module: 'vouchers' },
  { label: 'فاکتورها', icon: ReceiptText, module: 'invoices' },
  { label: 'خزانه‌داری', icon: Wallet, module: 'treasury' },
  { label: 'گزارش‌ها', icon: Activity, module: 'reports' },
];

export const BillionResortOverview: React.FC<Props> = (p) => {
  const bars = useMemo(() => p.chart.slice(-8), [p.chart]);
  const max = Math.max(1, ...bars.flatMap((item) => [Number(item.درآمد) || 0, Number(item.هزینه) || 0]));
  const mixTotal = Math.max(1, Math.abs(p.liquidity) + Math.abs(p.receivables) + Math.abs(p.payables));
  const cash = Math.round(Math.abs(p.liquidity) / mixTotal * 100);
  const receivable = Math.round(Math.abs(p.receivables) / mixTotal * 100);
  const payable = Math.max(0, 100 - cash - receivable);
  const openSearch = p.onOpenSearch ?? p.onOpenCopilot;

  return (
    <main className="billion-resort-overview" dir="rtl">
      <header className="bro-topbar">
        <div className="bro-brand"><span className="bro-brand-mark"><Landmark size={21}/></span><span><b>Billion</b><small>سامانه مدیریت مالی</small></span></div>
        <button className="bro-search" type="button" onClick={openSearch}><Search size={17}/><span>جست‌وجوی اسناد، فاکتورها و حساب‌ها</span><kbd>⌘ K</kbd></button>
        <div className="bro-top-actions">
          <span className={p.online ? 'bro-sync-state' : 'bro-sync-state is-offline'}>{p.online ? <Wifi size={14}/> : <WifiOff size={14}/>} {p.online ? 'همگام‌سازی فعال' : 'حالت آفلاین'}</span>
          <button className="bro-icon-button" type="button" aria-label="اعلان‌ها"><Bell size={17}/><i/></button>
          <div className="bro-user"><span className="bro-user-avatar">B</span><span><b>مدیریت مالی</b><small>{p.companyName || 'فضای کاری بیلیون'}</small></span></div>
        </div>
      </header>

      <div className="bro-main">
        <aside className="bro-sidebar">
          <div className="bro-sidebar-label">فضای کاری</div>
          {navItems.map(({label,icon:Icon,module},index)=><button key={module} type="button" className={index===0?'active':''} onClick={()=>p.onNavigate(module)}><Icon size={17}/><span>{label}</span>{index===0&&<i/>}</button>)}
          <div className="bro-sidebar-label bro-sidebar-bottom-label">دسترسی سریع</div>
          <button type="button" onClick={()=>p.onNavigate('accounts')}><Wallet size={17}/><span>طرف‌حساب‌ها</span></button>
          <button type="button" onClick={()=>p.onNavigate('inventory')}><CircleDollarSign size={17}/><span>انبار و کالا</span></button>
          <div className="bro-sidebar-footer"><ShieldCheck size={16}/><span><b>{p.balanced?'دفاتر متوازن':'نیازمند بررسی'}</b><small>وضعیت کنترل حسابداری</small></span></div>
        </aside>

        <section className="bro-content">
          <div className="bro-page-heading">
            <div><span className="bro-eyebrow">داشبورد مدیریتی · سال مالی {toPersianDigits(p.fiscalYear)}</span><h1>نمای کلی کسب‌وکار</h1><p>وضعیت مالی و عملیاتی مجموعه در یک نگاه</p></div>
            <div className="bro-heading-actions"><button type="button" onClick={()=>p.onNavigate('reports')}><ChartNoAxesCombined size={16}/> گزارش‌ها</button><button className="bro-primary-action" type="button" onClick={()=>p.onNavigate('invoices','new')}><span>＋</span> ثبت فاکتور</button></div>
          </div>

          <div className="bro-kpi-grid">
            <button type="button" className="bro-kpi bro-kpi-cash" onClick={()=>p.onNavigate('treasury')}><span className="bro-kpi-top"><i><Landmark size={17}/></i><small>نقد و بانک</small></span><b>{money(p.liquidity,p.unit)}</b><span className="bro-kpi-foot"><span>مانده نقدینگی</span><ArrowUpLeft size={14}/></span></button>
            <button type="button" className="bro-kpi bro-kpi-sales" onClick={()=>p.onNavigate('invoices')}><span className="bro-kpi-top"><i><ReceiptText size={17}/></i><small>فروش ثبت‌شده</small></span><b>{money(p.sales,p.unit)}</b><span className="bro-kpi-foot"><span>{toPersianDigits(p.invoiceCount??0)} فاکتور</span><ArrowUpLeft size={14}/></span></button>
            <button type="button" className="bro-kpi bro-kpi-receivable" onClick={()=>p.onNavigate('accounts')}><span className="bro-kpi-top"><i><ArrowDownLeft size={17}/></i><small>مطالبات</small></span><b>{money(p.receivables,p.unit)}</b><span className="bro-kpi-foot"><span>مانده دریافتنی‌ها</span><ArrowUpLeft size={14}/></span></button>
            <button type="button" className="bro-kpi bro-kpi-payable" onClick={()=>p.onNavigate('treasury')}><span className="bro-kpi-top"><i><Wallet size={17}/></i><small>بدهی‌ها</small></span><b>{money(p.payables,p.unit)}</b><span className="bro-kpi-foot"><span>مانده پرداختنی‌ها</span><ArrowUpLeft size={14}/></span></button>
          </div>

          <div className="bro-primary-grid">
            <article className="bro-panel bro-chart-panel">
              <div className="bro-panel-heading"><div><span className="bro-eyebrow">گزارش عملکرد</span><h2>روند درآمد و هزینه</h2><p>مقایسه ماهانه در سال مالی جاری</p></div><button type="button" onClick={()=>p.onNavigate('reports')}>مشاهده گزارش <ChevronLeft size={14}/></button></div>
              <div className="bro-chart-legend"><span><i/> درآمد</span><span><i/> هزینه</span></div>
              <div className="bro-chart" role="img" aria-label="نمودار ماهانه درآمد و هزینه">
                {bars.map((item,index)=><div className="bro-chart-column" key={index}><div className="bro-chart-bars"><i style={{height:`${Math.max(2,(Number(item.درآمد)||0)/max*100)}%`}}/><i style={{height:`${Math.max(2,(Number(item.هزینه)||0)/max*100)}%`}}/></div><small>{toPersianDigits(String(item.month||'').slice(0,3))}</small></div>)}
              </div>
              <div className="bro-chart-footer"><span>مجموع فروش ثبت‌شده</span><b>{money(p.sales,p.unit)}</b></div>
            </article>
            <article className="bro-panel bro-balance-panel">
              <div className="bro-panel-heading"><div><span className="bro-eyebrow">ساختار مانده‌ها</span><h2>ترکیب وضعیت مالی</h2><p>سهم هر بخش از مانده‌های جاری</p></div></div>
              <div className="bro-donut-wrap"><div className="bro-donut" style={{background:`conic-gradient(#62b6d7 0 ${cash}%,#8bc9b2 ${cash}% ${cash+receivable}%,#d7a66e ${cash+receivable}% 100%)`}}><div><b>{toPersianDigits(p.accountCount)}</b><small>حساب فعال</small></div></div></div>
              <div className="bro-legend"><span><i className="mix-cash"/> نقد و بانک <b>{toPersianDigits(cash)}٪</b></span><span><i className="mix-receivable"/> مطالبات <b>{toPersianDigits(receivable)}٪</b></span><span><i className="mix-payable"/> بدهی‌ها <b>{toPersianDigits(payable)}٪</b></span></div>
            </article>
          </div>

          <div className="bro-secondary-grid">
            <article className="bro-panel bro-reconciliation">
              <div className="bro-panel-heading"><div><span className="bro-eyebrow">کنترل حسابداری</span><h2>وضعیت تراز آزمایشی</h2></div><span className={p.balanced?'bro-status-pill good':'bro-status-pill warn'}>{p.balanced?'متوازن':'نیازمند بررسی'}</span></div>
              <div className="bro-reconciliation-body"><span className={p.balanced?'bro-status-dot is-good':'bro-status-dot is-warning'}/><div><b>{p.balanced?'اسناد حسابداری در وضعیت متوازن هستند':'اختلاف در تراز حساب‌ها شناسایی شده'}</b><small>{toPersianDigits(p.voucherCount)} سند ثبت‌شده · {toPersianDigits(p.pendingCount)} مورد در انتظار</small></div><strong>{p.balanced?'✓':'!'}</strong></div>
              <div className="bro-progress"><i style={{width:p.balanced?'100%':'72%'}}/></div>
            </article>
            <article className="bro-panel bro-activity">
              <div className="bro-panel-heading"><div><span className="bro-eyebrow">خلاصه عملیات</span><h2>فعالیت‌های ثبت‌شده</h2></div><button type="button" onClick={()=>p.onNavigate('audit')}>همه فعالیت‌ها <ChevronLeft size={14}/></button></div>
              <button className="bro-activity-row" type="button" onClick={()=>p.onNavigate('vouchers')}><span className="bro-activity-icon"><BookOpen size={16}/></span><span><b>اسناد حسابداری</b><small>تعداد اسناد ثبت‌شده</small></span><strong>{toPersianDigits(p.voucherCount)}</strong></button>
              <button className="bro-activity-row" type="button" onClick={()=>p.onNavigate('invoices')}><span className="bro-activity-icon"><ReceiptText size={16}/></span><span><b>فاکتورها</b><small>فاکتورهای فروش و خرید</small></span><strong>{toPersianDigits(p.invoiceCount??0)}</strong></button>
              <button className="bro-activity-row" type="button" onClick={()=>p.onNavigate('inventory')}><span className="bro-activity-icon"><CircleDollarSign size={16}/></span><span><b>کالاهای انبار</b><small>اقلام تعریف‌شده</small></span><strong>{toPersianDigits(p.productCount)}</strong></button>
            </article>
          </div>
        </section>
      </div>
    </main>
  );
};
