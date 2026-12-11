import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import worker from '../worker/index.js';
import {
  convertForeignToIrr,
  convertIrrToForeign,
  getEffectiveExchangeRate,
} from '../src/lib/currency';
import {
  createDefaultDashboardLayout,
  normalizeDashboardLayout,
  reorderIds,
  toggleDashboardWidgetVisibility,
} from '../src/lib/dashboardLayout';

const root = process.cwd();
const menuSource = fs.readFileSync(path.join(root, 'src/lib/holooMenuTree.ts'), 'utf8');
const menuItems = new Map<string, string>();
for (const match of menuSource.matchAll(/key:\s*'([^']+)'[\s\S]{0,300}?module:\s*'([^']+)'/g)) {
  menuItems.set(match[1], match[2]);
}

const dashboardFiles = [
  'src/components/DashboardView.tsx',
  'src/components/DashboardWidget.tsx',
  'src/components/DashboardChequeAlerts.tsx',
  'src/components/LiveFxTickerCard.tsx',
  'src/components/dashboard/AnalyticsSuitePanel.tsx',
  'src/components/dashboard/HolooOperationsPanel.tsx',
  'src/components/dashboard/AccountWatchlistCard.tsx',
  'src/components/dashboard/QuickActionsAndAlertsBentoCard.tsx',
  'src/components/dashboard/RecentInvoicesBentoCard.tsx',
];

let checkedRoutes = 0;
for (const relativePath of dashboardFiles) {
  const source = fs.readFileSync(path.join(root, relativePath), 'utf8');
  for (const match of source.matchAll(/onNavigate\(\s*'([^']+)'\s*,\s*'([^']*)'\s*,\s*'([^']+)'\s*\)/g)) {
    const [, moduleName, , subKey] = match;
    checkedRoutes += 1;
    assert.equal(
      menuItems.get(subKey),
      moduleName,
      `Dashboard route ${relativePath} sends ${subKey} to the wrong or missing module`
    );
  }
}
assert.ok(checkedRoutes >= 50, 'Dashboard route audit should cover all current shortcut links');

const tickerSource = fs.readFileSync(path.join(root, 'src/components/LiveFxTickerCard.tsx'), 'utf8');
const analyticsSource = fs.readFileSync(path.join(root, 'src/components/dashboard/AnalyticsSuitePanel.tsx'), 'utf8');
const dashboardSource = fs.readFileSync(path.join(root, 'src/components/DashboardView.tsx'), 'utf8');
const workerSource = fs.readFileSync(path.join(root, 'worker/index.js'), 'utf8');
assert.ok(tickerSource.includes("onNavigate('currencies', 'rates', 'tr-fx-reval')"), 'FX manage button must use the registered currency submenu');
assert.ok(!analyticsSource.includes('LiveFxTickerCard'), 'The live FX card must not be duplicated in analytics');
assert.ok(dashboardSource.includes('وضعیت مالی و حساب‌ها') && dashboardSource.includes('پیگیری‌ها و عملیات روزانه') && dashboardSource.includes('تحلیل هوشمند و پایش'), 'Executive dashboard cards must be grouped by business purpose');
assert.ok(dashboardSource.indexOf('وضعیت مالی و حساب‌ها') < dashboardSource.indexOf('پیگیری‌ها و عملیات روزانه'), 'Financial cards must precede daily operations');
assert.ok(dashboardSource.indexOf('پیگیری‌ها و عملیات روزانه') < dashboardSource.indexOf('تحلیل هوشمند و پایش'), 'Daily operations must precede intelligence and monitoring');
assert.ok(dashboardSource.includes('Math.max(0, Math.round((p.inventoryValueIrr ?? p.stock * p.buyPrice) / millionDivisor))'), 'Inventory trend must preserve a true zero instead of fabricating a minimum positive value');
const chequeAlertsSource = fs.readFileSync(path.join(root, 'src/components/DashboardChequeAlerts.tsx'), 'utf8');
const treasurySource = fs.readFileSync(path.join(root, 'src/components/TreasuryView.tsx'), 'utf8');
assert.ok(chequeAlertsSource.includes("onNavigate('treasury', 'transfer', 'tr-transfer')") && treasurySource.includes("initialIntent === 'transfer'"), 'Bank shortfall transfer shortcut must open the transfer tab');
assert.ok(tickerSource.includes('aria-label="انتخاب منبع نرخ ارز"') && tickerSource.includes('value="netarz"'), 'FX ticker must expose a selectable second source');
assert.ok(workerSource.includes('NETARZ_FX_API_KEY') && workerSource.includes('/_cache/live-fx/\' + source'), 'Worker must isolate provider credentials and cache entries by source');

const defaults = createDefaultDashboardLayout();
assert.deepEqual(normalizeDashboardLayout(null), defaults);
const reordered = reorderIds(defaults.widgetOrder, 'urgent_cheques', 'recent_invoices');
assert.deepEqual(reordered, ['urgent_cheques', 'recent_invoices', 'quick_actions', 'liquidity_pulse']);
const hidden = toggleDashboardWidgetVisibility(defaults, 'quick_actions');
assert.ok(hidden.hiddenWidgets.includes('quick_actions'));
assert.ok(!toggleDashboardWidgetVisibility(hidden, 'quick_actions').hiddenWidgets.includes('quick_actions'));
const malformed = normalizeDashboardLayout({ widgetOrder: ['unknown', 'quick_actions', 'quick_actions'], hiddenWidgets: ['bad-id'] });
assert.deepEqual(malformed.widgetOrder, ['quick_actions', 'recent_invoices', 'liquidity_pulse', 'urgent_cheques']);
assert.deepEqual(malformed.hiddenWidgets, []);

assert.equal(convertForeignToIrr(1.25, 100_000), 125_000);
assert.equal(convertIrrToForeign(125_000, 100_000, 2), 1.25);
const currencies = [{
  id: 'usd',
  ownerId: 'owner',
  code: 'USD',
  name: 'دلار آمریکا',
  symbol: '$',
  isBase: false,
  decimalPlaces: 2,
  defaultRateToIrr: 900_000,
  active: true,
}];
const exchangeRates = [{
  id: 'rate-1',
  ownerId: 'owner',
  currencyCode: 'USD',
  date: '1405/09/01',
  rateToIrr: 1_000_000,
  rateType: 'market' as const,
}];
assert.equal(getEffectiveExchangeRate('USD', '1405/09/01', exchangeRates, currencies).rateToIrr, 1_000_000);
assert.equal(getEffectiveExchangeRate('USD', '1405/09/02', exchangeRates, currencies).rateToIrr, 1_000_000);
assert.equal(getEffectiveExchangeRate('USD', '1405/08/30', [], currencies).rateToIrr, 900_000);

const originalFetch = globalThis.fetch;
const originalCaches = (globalThis as unknown as { caches?: unknown }).caches;
const cacheEntries = new Map<string, Response>();
const pendingWrites: Promise<unknown>[] = [];
let netarzRequestCount = 0;
(globalThis as unknown as { caches: unknown }).caches = {
  default: {
    match: async (request: Request) => cacheEntries.get(request.url)?.clone() || undefined,
    put: async (request: Request, response: Response) => { cacheEntries.set(request.url, response.clone()); },
  },
};

try {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === 'https://call1.tgju.org/ajax.json') {
      return new Response(JSON.stringify({
        current: {
          price_dollar_rl: { p: '1,000,000', h: '1,010,000', l: '990,000', d: '10,000', dp: '1', dt: 'high', t: '10:00' },
          price_eur: { p: '1,100,000', d: '0', dp: '0', dt: 'flat', t: '10:00' },
          price_aed: { p: '270,000', d: '1,000', dp: '0.4', dt: 'high', t: '10:00' },
          price_cny: { p: '140,000', d: '500', dp: '0.3', dt: 'high', t: '10:00' },
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.startsWith('https://netarz.ir/api/fx/v1/rates?')) {
      netarzRequestCount += 1;
      return new Response(JSON.stringify({
        data: ['USD', 'EUR', 'AED', 'CNY'].map((code) => ({
          code,
          mid: 100_000,
          buy: 99_000,
          sell: 101_000,
          unit: 1,
          change_24h_percent: 0.5,
        })),
        meta: { as_of: '2026-12-06T10:00:00+03:30', quote_currency: 'IRT', delayed_minutes: 15 },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error('Unexpected external request: ' + url);
  }) as typeof fetch;

  const context = { waitUntil: (promise: Promise<unknown>) => pendingWrites.push(promise) };
  const tgjuResponse = await worker.fetch(
    new Request('https://worker.test/api/live-fx?source=tgju&refresh=1'),
    {},
    context as never
  );
  const tgju = await tgjuResponse.json() as { source: string; sourceUrl: string; items: Array<{ code: string; priceIrr: number }> };
  assert.equal(tgjuResponse.status, 200);
  assert.equal(tgju.source, 'شبکه اطلاع‌رسانی طلا و ارز (TGJU)');
  assert.equal(tgju.sourceUrl, 'https://www.tgju.org/');
  assert.equal(tgju.items.find((item) => item.code === 'USD')?.priceIrr, 1_000_000);

  const missingKeyResponse = await worker.fetch(
    new Request('https://worker.test/api/live-fx?source=netarz&refresh=1'),
    {},
    context as never
  );
  const missingKey = await missingKeyResponse.json() as { code?: string };
  assert.equal(missingKeyResponse.status, 503);
  assert.equal(missingKey.code, 'NETARZ_API_KEY_NOT_CONFIGURED');

  const netarzResponse = await worker.fetch(
    new Request('https://worker.test/api/live-fx?source=netarz&refresh=1'),
    { NETARZ_FX_API_KEY: 'test-netarz-key' },
    context as never
  );
  const netarz = await netarzResponse.json() as { source: string; sourceUrl: string; items: Array<{ code: string; priceIrr: number }> };
  assert.equal(netarzResponse.status, 200);
  assert.equal(netarz.source, 'نِت‌اَرز (API نرخ ارز) · تأخیر 15 دقیقه');
  assert.equal(netarz.sourceUrl, 'https://netarz.ir/');
  assert.equal(netarzRequestCount, 1, 'The full currency board should consume one API request');
  assert.match(netarz.source, /۱۵ دقیقه|15 دقیقه/, 'The provider delay must be disclosed in the source label');
  assert.equal(netarz.items.find((item) => item.code === 'USD')?.priceIrr, 1_000_000);
  assert.equal(cacheEntries.size, 2, 'Provider caches must remain isolated');
  await Promise.all(pendingWrites);
} finally {
  globalThis.fetch = originalFetch;
  if (originalCaches === undefined) delete (globalThis as unknown as { caches?: unknown }).caches;
  else (globalThis as unknown as { caches: unknown }).caches = originalCaches;
}

console.log(`✓ Dashboard and FX card audit passed (${checkedRoutes} navigation targets, card layout, currency math, TGJU and NetArz adapters)`);
