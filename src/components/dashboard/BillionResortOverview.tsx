import React, { useState } from 'react';
import {
  Activity, Bell, BedDouble, CalendarDays, Camera, ChevronDown, ChevronRight,
  CloudSnow, Gauge, MapPin, MessageCircle, Search, Snowflake, Thermometer,
  Wifi, Wind, ArrowUpRight, CircleDot
} from 'lucide-react';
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

const mapPins = [
  { id: '05', label: 'Igloo 05', status: 'Asleep', x: '16%', y: '51%' },
  { id: '04', label: 'Igloo 04', status: 'Asleep', x: '7%', y: '70%' },
  { id: '03', label: 'Igloo 03', status: 'Asleep', x: '40%', y: '30%' },
  { id: '07', label: 'Igloo 07', status: 'Clear sky', x: '54%', y: '79%', active: true },
];

export const BillionResortOverview: React.FC<Props> = (p) => {
  const [activeTool, setActiveTool] = useState('Sky view');
  const [selectedIgloo, setSelectedIgloo] = useState('07');
  const [showNotifications, setShowNotifications] = useState(false);

  return (
    <main className="billion-resort-overview aurelia-dashboard" dir="ltr">
      <header className="aurelia-topbar">
        <div className="aurelia-brand"><span className="aurelia-brand-mark">A</span><div><b>Aurela.</b><small>IGLOO RESORT OS</small></div></div>
        <button className="aurelia-search" type="button" onClick={p.onOpenSearch ?? p.onOpenCopilot}>
          <Search size={17}/><span>Search igloos, guests, bookings...</span>
        </button>
        <div className="aurelia-top-actions">
          <span className={p.online ? 'aurelia-online' : 'aurelia-offline'}><i/> {p.online ? 'Live sync' : 'Offline'}</span>
          <button type="button" className="aurelia-notification" aria-label="Notifications" onClick={() => setShowNotifications(!showNotifications)}><Bell size={18}/><i/></button>
          <button type="button" className="aurelia-profile" onClick={() => p.onNavigate('settings')}><span>AB</span><b>Anna Berg</b><ChevronDown size={14}/></button>
        </div>
        {showNotifications && <div className="aurelia-notice"><b>Resort updates</b><span>Igloo 07 · Aurora wake-up is in progress.</span></div>}
      </header>

      <section className="aurelia-main">
        <div className="aurelia-map-scene" aria-label="Live resort map">
          <div className="aurelia-map-topline"><span><CircleDot size={12}/> Resort map · Live</span><span>64 suites <b>•</b> 91% occupancy</span></div>
          {mapPins.map(pin => (
            <button key={pin.id} type="button" className={'aurelia-pin ' + (pin.active ? 'is-active ' : '') + (selectedIgloo === pin.id ? 'is-selected' : '')}
              style={{left:pin.x,top:pin.y}} onClick={() => setSelectedIgloo(pin.id)}>
              <span className="aurelia-pin-dot"/><b>{pin.label}</b><small>· {pin.status}</small>
            </button>
          ))}
          <div className="aurelia-map-scale"><span/>20 m</div>
          <div className="aurelia-map-controls" aria-label="Map layers">
            <div className="aurelia-layer-title"><span>Map layers</span><ChevronDown size={13}/></div>
            {[
              {label:'Sky view',icon:Camera},{label:'Occupancy',icon:Gauge},{label:'Heating',icon:Thermometer},{label:'Snow',icon:CloudSnow}
            ].map(({label,icon:Icon}) => <button key={label} type="button" className={activeTool===label?'active':''} onClick={()=>setActiveTool(label)}><Icon size={14}/>{label}</button>)}
          </div>
          <div className="aurelia-selected-igloo"><MapPin size={14}/><b>Igloo {selectedIgloo}</b><span>{selectedIgloo === '07' ? 'Clear sky' : 'Asleep'}</span></div>
        </div>

        <div className="aurelia-analytics">
          <article className="aurelia-panel aurelia-staymix">
            <div className="aurelia-panel-heading"><div><h2>Stay Mix</h2><p>Guests by suite type</p></div><button type="button" onClick={()=>p.onNavigate('reports')} aria-label="Stay mix report"><ArrowUpRight size={16}/></button></div>
            <div className="aurelia-staymix-body">
              <div className="aurelia-ring"><div><b>64</b><small>SUITES</small></div></div>
              <div className="aurelia-legend">
                <span><i/>Glass igloo <b>48%</b></span>
                <span><i/>Aurora cabin <b>32%</b></span>
                <span><i/>Kelo suite <b>20%</b></span>
              </div>
            </div>
          </article>
          <article className="aurelia-panel aurelia-bookings">
            <div className="aurelia-panel-heading"><div><h2>Bookings</h2><p>Nights booked per month, next 12</p></div><button type="button" onClick={()=>p.onNavigate('reports')}>Next 12 mo <ChevronDown size={13}/></button></div>
            <div className="aurelia-bars" aria-label="Monthly bookings chart">
              {[26,58,88,72,61,48,24,7,5,4,16,28].map((h,i)=><button type="button" key={i} title={['Oct','Nov','Dec','Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep'][i]} onClick={()=>p.onNavigate('reports')} className={i===2?'peak':''} style={{height:h+'%'}}/>)}
            </div>
            <div className="aurelia-months"><span>Oct</span><span>Nov</span><span>Dec</span><span>Jan</span><span>Feb</span><span>Mar</span><span>Apr</span><span>May</span><span>Jun</span><span>Jul</span><span>Aug</span><span>Sep</span></div>
          </article>
        </div>
      </section>

      <section className="aurelia-mobile-content">
        <div className="aurelia-mobile-kpis">
          <article><small>Revenue</small><b>€ 13.1k</b><span><ArrowUpRight size={12}/> 12.8%</span><div className="aurelia-mini-line"/></article>
          <article><small>Rooms ready</small><b>58 <em>/ 64</em></b><div className="aurelia-lollipops">{[48,66,54,43,82,60,72].map((h,i)=><i key={i} style={{height:h+'%'}}/>)}</div></article>
          <article><small>Nights booked</small><b>1,860 <em>nights</em></b><span>Rising</span><div className="aurelia-mini-line wave"/></article>
          <article><small>Occupancy</small><b>91%</b><div className="aurelia-occupancy"><i/></div></article>
        </div>
        <article className="aurelia-task-card">
          <div className="aurelia-task-top"><span>Task AW-0712</span><button type="button" onClick={()=>p.onNavigate('tasks')}>•••</button></div>
          <div className="aurelia-task-main"><div><h2>Igloo 07 · Aurora wake-up</h2><small>Night host · Anna Berg</small></div><span className="aurelia-avatar">AB</span></div>
          <div className="aurelia-task-progress"><span>Steps 3/4</span><b>75%</b></div>
          <div className="aurelia-step-bars"><i/><i/><i className="done"/><i/></div>
        </article>
        <article className="aurelia-messages-card">
          <div className="aurelia-panel-heading"><h2>Recent Messages</h2><button type="button" onClick={()=>p.onOpenIntelligenceTab?.()}>View all</button></div>
          <button type="button" className="aurelia-message" onClick={()=>p.onOpenIntelligenceTab?.()}><span className="aurelia-avatar">AB</span><span><b>Anna Berg</b><small>Clear sky over 07, wake them first</small></span><time>1h</time></button>
        </article>
      </section>

      <footer className="aurelia-statusbar"><span><Wifi size={13}/> Resort network online</span><span><Snowflake size={13}/> Snow conditions stable</span><span><Wind size={13}/> -8°C · Light wind</span><button type="button" onClick={()=>p.onNavigate('reports')}>Operations overview <ChevronRight size={13}/></button></footer>
    </main>
  );
};
