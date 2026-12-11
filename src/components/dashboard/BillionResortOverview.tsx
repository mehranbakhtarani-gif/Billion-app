import React from 'react';
import { Activity, Bell, BookOpen, Boxes, ChartNoAxesColumnIncreasing, CircleDollarSign, ClipboardList, FileText, LayoutDashboard, MessageCircle, Package, Search, Settings2, ShieldCheck, ShoppingCart, Sparkles, Sun, Moon, Users, Wallet, Wifi, WifiOff } from 'lucide-react';
import { formatCompactMoney, toPersianDigits } from '../../lib/format';
import './BillionResortOverview.css';

type Props = {
  companyName: string; fiscalYear: number | string; online: boolean; balanced: boolean;
  liquidity: number; sales: number; receivables: number; inventory: number;
  productCount: number; voucherCount: number; bankCount: number; pendingCount: number;
  unit: 'IRR' | 'IRT'; chart: Array<{ month?: string; درآمد?: number; هزینه?: number; سود?: number }>;
  onNavigate: (module: any, intent?: string, subKey?: string) => void;
  onOpenCopilot?: () => void;
  themeMode: 'dark' | 'light' | 'paper';
  onCycleTheme: () => void;
};
const money = (value:number, unit:'IRR'|'IRT') => formatCompactMoney(value, unit);
const navItems = [
  {label:'نمای کلی',icon:LayoutDashboard,module:'dashboard'},
  {label:'فاکتورها',icon:FileText,module:'invoices'},
  {label:'حساب‌ها',icon:Wallet,module:'accounts'},
  {label:'طرف‌حساب‌ها',icon:Users,module:'parties'},
  {label:'انبار',icon:Boxes,module:'inventory'},
  {label:'اسناد',icon:BookOpen,module:'vouchers'},
  {label:'گزارش‌ها',icon:ChartNoAxesColumnIncreasing,module:'reports'},
];
export const BillionResortOverview:React.FC<Props> = (p) => {
 const max=Math.max(1,...p.chart.slice(-12).flatMap(x=>[Number(x.درآمد)||0,Number(x.هزینه)||0,Number(x.سود)||0]));
 const bars=p.chart.slice(-12);
 return <main className="billion-resort-overview" dir="rtl">
  <header className="bro-topbar">
   <div className="bro-brand"><span className="bro-brand-mark">B</span><span><b>Billion</b><small>{p.companyName}</small></span></div>
   <div className="bro-search"><Search size={16}/><span>جست‌وجوی فاکتور، حساب، کالا و اسناد...</span><kbd>⌘ K</kbd></div>
   <div className="bro-top-actions"><button className="bro-theme-toggle" type="button" onClick={p.onCycleTheme} title={p.themeMode==='dark'?'پوسته تاریک — تغییر به روشن':p.themeMode==='light'?'پوسته روشن — تغییر به کاغذی':'پوسته کاغذی — تغییر به تاریک'} aria-label="تغییر پوسته">{p.themeMode==='dark'?<Moon size={16}/>:p.themeMode==='light'?<Sun size={16}/>:<BookOpen size={16}/>}<span>{p.themeMode==='dark'?'تاریک':p.themeMode==='light'?'روشن':'کاغذی'}</span></button><span className={p.online?'bro-online':'bro-offline'}>{p.online?<Wifi size={14}/>:<WifiOff size={14}/>} {p.online?'همگام':'آفلاین'}</span><button aria-label="اعلان‌ها"><Bell size={17}/><i/></button><div className="bro-user"><span>م</span><div><b>مدیر سیستم</b><small>سال مالی {toPersianDigits(p.fiscalYear)}</small></div></div></div>
  </header>
  <div className="bro-layout">
   <aside className="bro-rail" aria-label="دسترسی سریع">{navItems.map(({label,icon:Icon,module})=><button key={module} title={label} aria-label={label} onClick={()=>p.onNavigate(module)} className={module==='dashboard'?'active':''}><Icon size={18}/><span>{label}</span></button>)}<div className="bro-rail-bottom"><button aria-label="تنظیمات" onClick={()=>p.onNavigate('settings')}><Settings2 size={18}/></button><button aria-label="دستیار هوشمند" onClick={p.onOpenCopilot}><Sparkles size={18}/></button></div></aside>
   <section className="bro-scene">
    <div className="bro-scene-head"><div><span className="bro-eyebrow"><i/> نمای زنده کسب‌وکار</span><h1>مرکز عملیات مالی</h1><p>نمای یکپارچه وضعیت مالی، فروش و موجودی</p></div><div className="bro-scene-tools"><span><ShieldCheck size={14}/> {p.balanced?'تراز متوازن':'نیازمند بررسی'}</span><button onClick={()=>p.onNavigate('reports')}>گزارش مدیریتی <ChartNoAxesColumnIncreasing size={15}/></button></div></div>
    <div className="bro-scene-image">
     <div className="bro-image-shade"/>
     <div className="bro-map-label bro-label-a"><i/> دفتر کل <b>فعال</b></div>
     <div className="bro-map-label bro-label-b"><i/> بانک و صندوق <b>{toPersianDigits(p.bankCount)} حساب</b></div>
     <div className="bro-map-label bro-label-c"><i/> گردش اسناد <b>{toPersianDigits(p.voucherCount)}</b></div>
     <div className="bro-map-label bro-label-d"><i/> انبار و موجودی <b>{toPersianDigits(p.productCount)} قلم</b></div>
     <div className="bro-image-caption"><span>LIVE · BILLION ERP</span><b>داشبورد اجرایی</b><small>تصویر عملیاتی یکپارچه</small></div>
     <div className="bro-scene-shortcuts"><button onClick={()=>p.onNavigate('invoices')}>فروش</button><button onClick={()=>p.onNavigate('treasury')}>خزانه</button><button onClick={()=>p.onNavigate('inventory')}>انبار</button><button onClick={()=>p.onNavigate('vouchers')}>اسناد</button></div>
    </div>
    <div className="bro-bottom-grid">
     <article className="bro-glass bro-mix"><div className="bro-card-title"><div><small>FINANCIAL MIX</small><h2>ترکیب دارایی جاری</h2></div><CircleDollarSign size={19}/></div><div className="bro-mix-content"><div className="bro-donut"><div><b>{toPersianDigits(p.bankCount)}</b><small>حساب بانکی</small></div></div><div className="bro-legend"><span><i className="cyan"/>نقدینگی <b>{money(p.liquidity,p.unit)}</b></span><span><i className="blue"/>مطالبات <b>{money(p.receivables,p.unit)}</b></span><span><i className="ice"/>موجودی انبار <b>{money(p.inventory,p.unit)}</b></span></div></div></article>
     <article className="bro-glass bro-bookings"><div className="bro-card-title"><div><small>PERFORMANCE · LAST 12 PERIODS</small><h2>روند فروش و سود</h2></div><button onClick={()=>p.onNavigate('reports')}>مشاهده گزارش <span>↗</span></button></div><div className="bro-chart" dir="ltr">{bars.map((v,i)=><div className={'bro-bar-group '+(i===bars.length-1?'current':'')} key={i}><i style={{height:((Number(v.درآمد)||0)/max*100)+'%'}}/><i style={{height:((Number(v.هزینه)||0)/max*100)+'%'}}/><i style={{height:((Number(v.سود)||0)/max*100)+'%'}}/></div>)}</div><div className="bro-months" dir="ltr">{bars.map((v,i)=><span key={i}>{String(v.month||'').slice(0,3)}</span>)}</div><div className="bro-chart-legend"><span><i/>درآمد</span><span><i/>هزینه</span><span><i/>سود</span></div></article>
    </div>
   </section>
   <aside className="bro-overview">
    <div className="bro-profile"><span className="bro-avatar">م</span><div><b>سلام، مدیر عزیز</b><small>خلاصه عملکرد امروز</small></div><button aria-label="اعلان‌ها"><Bell size={16}/></button></div>
    <h2>خلاصه مدیریتی</h2>
    <div className="bro-kpi-grid">
     <button onClick={()=>p.onNavigate('treasury')}><small>نقدینگی</small><b>{money(p.liquidity,p.unit)}</b><span>نقد و بانک <Wallet size={15}/></span><div className="bro-sparkline"><i/><i/><i/><i/><i/><i/><i/></div></button>
     <button onClick={()=>p.onNavigate('invoices')}><small>فروش خالص</small><b>{money(p.sales,p.unit)}</b><span>دوره مالی <ShoppingCart size={15}/></span><div className="bro-sparkline"><i/><i/><i/><i/><i/><i/><i/></div></button>
     <button onClick={()=>p.onNavigate('inventory')}><small>موجودی انبار</small><b>{money(p.inventory,p.unit)}</b><span>{toPersianDigits(p.productCount)} قلم کالا <Package size={15}/></span><div className="bro-kpi-track"><i style={{width:'68%'}}/></div></button>
     <button onClick={()=>p.onNavigate('treasury','cheques','tr-cheques')}><small>چک‌های در انتظار</small><b>{toPersianDigits(p.pendingCount)}</b><span>نیازمند پیگیری <Activity size={15}/></span><div className="bro-kpi-track"><i style={{width:Math.min(100,p.pendingCount*12)+'%'}}/></div></button>
    </div>
    <article className="bro-task"><div className="bro-card-title"><div><small>WORKFLOW · TODAY</small><h3>پیگیری‌های مالی</h3></div><ClipboardList size={17}/></div><div className="bro-task-row"><span className="bro-task-icon"><FileText size={16}/></span><div><b>اسناد در انتظار تأیید</b><small>{toPersianDigits(p.voucherCount)} سند ثبت‌شده</small></div><button onClick={()=>p.onNavigate('vouchers')}>›</button></div><div className="bro-task-row"><span className="bro-task-icon"><Package size={16}/></span><div><b>کنترل موجودی کالا</b><small>بازبینی وضعیت انبار</small></div><button onClick={()=>p.onNavigate('inventory')}>›</button></div></article>
    <article className="bro-messages"><div className="bro-card-title"><div><small>ACTIVITY FEED</small><h3>فعالیت‌های اخیر</h3></div><MessageCircle size={17}/></div><div className="bro-message"><span>م</span><div><b>سامانه حسابداری</b><small>داده‌های مالی روی این دستگاه در دسترس است.</small></div><time>اکنون</time></div><div className="bro-status"><i/> داده‌های محلی و وضعیت دفاتر آماده نمایش است.</div></article>
   </aside>
  </div>
 </main>;
};
