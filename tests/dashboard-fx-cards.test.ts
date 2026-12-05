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
const chequeAlertsSource = fs.readFileSync(path.join(root, 'src/components/DashboardChequeAlerts.tsx'), 'utf8');
const treasurySource = fs.readFileSync(path.join(root, 'src/components/TreasuryView.tsx'), 'utf8');
assert.ok(chequeAlertsSource.includes("onNavigate('treasury', 'transfer', 'tr-transfer')") && treasurySource.includes("initialIntent === 'transfer'"), 'Bank shortfall transfer shortcut must open the transfer tab');
assert.ok(tickerSource.includes('aria-label="انتخاب منبع نرخ ارز"') && tickerSource.includes('value="bonbast"') && tickerSource.includes('value="nerkhara"'), 'FX ticker must expose a selectable source providers');
assert.ok(workerSource.includes('nerkhara.com/api/v1/latest.json') && workerSource.includes('nerkhara.com/rates.json') && workerSource.includes('/_cache/live-fx/\' + source'), 'Worker must isolate provider credentials and cache entries by source');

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
let nerkharaRequestCount = 0;
let bonbastRequestCount = 0;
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
          price_dollar_rl: { p: '2,940,000', h: '2,950,000', l: '2,930,000', d: '10,000', dp: '0.3', dt: 'high', t: '23:00:00' },
          price_eur: { p: '3,200,000', d: '0', dp: '0', dt: 'flat', t: '23:00:00' },
          price_aed: { p: '800,000', d: '1,000', dp: '0.4', dt: 'high', t: '23:00:00' },
          price_cny: { p: '440,000', d: '500', dp: '0.3', dt: 'high', t: '23:00:00' },
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url === 'https://nerkhara.com/api/v1/latest.json') {
      nerkharaRequestCount += 1;
      return new Response(JSON.stringify({
        generated_utc: new Date().toISOString(),
        items: ['usd', 'eur', 'aed', 'cny'].map((id) => ({
          id, unit: 'IRT', price: 294700, change_pct: -0.7,
          updated_utc: new Date().toISOString(), stale: false,
        })),
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url === 'https://nerkhara.com/rates.json') {
      bonbastRequestCount += 1;
      return new Response(JSON.stringify({
        generated_utc: new Date().toISOString(), stale: false,
        usd: { timestamp_utc: new Date().toISOString(), sources: [
          { source: 'TGJU', price: 294000 }, { source: 'BONBAST', price: 295400 },
        ] },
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
  assert.equal(tgju.items.find((item) => item.code === 'USD')?.priceIrr, 2_940_000);

  const nerkharaResponse = await worker.fetch(
    new Request('https://worker.test/api/live-fx?source=nerkhara&refresh=1'),
    {},
    context as never
  );
  const nerkhara = await nerkharaResponse.json() as { source: string; stale?: boolean; items: Array<{ code: string; priceIrr: number }> };
  assert.equal(nerkharaResponse.status, 200);
  assert.match(nerkhara.source, /نرخ‌آرا/);
  assert.equal(nerkhara.items.find((item) => item.code === 'USD')?.priceIrr, 2_947_000, 'NerkhAra IRT must convert to IRR exactly once');
  assert.equal(nerkhara.stale, false);
  assert.equal(nerkharaRequestCount, 1);

  const bonbastResponse = await worker.fetch(
    new Request('https://worker.test/api/live-fx?source=bonbast&refresh=1'),
    {},
    context as never
  );
  const bonbast = await bonbastResponse.json() as { source: string; stale?: boolean; items: Array<{ code: string; priceIrr: number }> };
  assert.equal(bonbastResponse.status, 200);
  assert.match(bonbast.source, /بن‌بست/);
  assert.equal(bonbast.items.length, 1, 'Bonbast quote must not be fabricated for unsupported currencies');
  assert.equal(bonbast.items[0].priceIrr, 2_954_000, 'Bonbast Toman must convert to IRR exactly once');
  assert.equal(bonbast.stale, false);
  assert.equal(bonbastRequestCount, 1);

  const unsupportedResponse = await worker.fetch(
    new Request('https://worker.test/api/live-fx?source=unknown&refresh=1'),
    {},
    context as never
  );
  assert.equal(unsupportedResponse.status, 400, 'Unknown providers must not silently fall back to TGJU');
  assert.equal(cacheEntries.size, 3, 'Provider caches must remain isolated');
  await Promise.all(pendingWrites);
} finally {
  globalThis.fetch = originalFetch;
  if (originalCaches === undefined) delete (globalThis as unknown as { caches?: unknown }).caches;
  else (globalThis as unknown as { caches: unknown }).caches = originalCaches;
}

console.log(`✓ Dashboard and FX card audit passed (${checkedRoutes} navigation targets, card layout, currency math, TGJU, NerkhAra and Bonbast adapters)`);
