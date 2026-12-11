import { test, expect } from '@playwright/test';

const viewports = [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'desktop', width: 1440, height: 900 },
];

async function restoreMainNavigation(page) {
  // Apply deterministic layout preferences before React initializes on the reload.
  // An in-page write can race with the mounted app persisting its previous state.
  await page.addInitScript(() => {
    window.localStorage.setItem('holoo_zen_table_mode_v1', 'false');
    window.localStorage.setItem('apex_sidebar_collapsed_v1', 'false');
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
}

test('application boots without uncaught errors or horizontal overflow', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page).toHaveTitle(/Holo Accounting|Billion\.co/);
  await expect(page.locator('#root')).not.toBeEmpty();

  for (const viewport of viewports) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.waitForTimeout(120);
    const metrics = await page.evaluate(() => ({
      viewportWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      rootHeight: document.querySelector('#root')?.scrollHeight ?? 0,
      loadMs: performance.getEntriesByType('navigation')[0]?.domContentLoadedEventEnd ?? 0,
    }));

    expect(metrics.rootHeight, `${viewport.name}: app root must render`).toBeGreaterThan(0);
    expect(metrics.documentWidth, `${viewport.name}: document must not overflow horizontally`)
      .toBeLessThanOrEqual(metrics.viewportWidth + 3);
    expect(metrics.bodyWidth, `${viewport.name}: body must not overflow horizontally`)
      .toBeLessThanOrEqual(metrics.viewportWidth + 3);
    expect(metrics.loadMs, `${viewport.name}: DOM content load budget`).toBeLessThan(8_000);
  }

  expect(pageErrors, 'uncaught browser runtime errors').toEqual([]);
});

test('three isolated browser contexts can boot independently', async ({ browser }) => {
  const mobileOptions = browser.browserType().name() === 'firefox'
    ? { viewport: { width: 390, height: 844 } }
    : { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
  const contexts = await Promise.all([0, 1, 2].map(() => browser.newContext(mobileOptions)));

  try {
    const pages = await Promise.all(contexts.map((context) => context.newPage()));
    await Promise.all(pages.map(async (page) => {
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      await expect(page.locator('#root')).not.toBeEmpty();
    }));
    const roots = await Promise.all(pages.map((page) => page.locator('#root').evaluate((node) => node.childElementCount)));
    expect(roots.every((count) => count > 0)).toBe(true);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test('dashboard workspace tabs remain interactive and expose the selected state', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  // First-run devices may show the local mesh setup dialog. Complete the
  // safe IndexedDB-only path so the smoke test can exercise dashboard tabs.
  const meshSetup = page.getByRole('dialog', { name: /راه‌اندازی سریع همگام‌سازی/ });
  if (await meshSetup.isVisible().catch(() => false)) {
    await meshSetup.getByRole('button', { name: /ادامه با حافظه داخلی دائمی IndexedDB/ }).click();
    await expect(meshSetup).toBeHidden();
  }
  const rail = page.getByRole('complementary', { name: 'ناوبری اصلی' });
  await expect(rail).toBeVisible();
  for (const label of ['دفتر کل', 'فاکتورها', 'هزینه‌ها', 'جریان نقدی', 'گزارش‌ها']) {
    await expect(rail.getByRole('button', { name: label })).toBeVisible();
  }
  await rail.getByRole('button', { name: 'دفتر کل' }).click();
  await expect(page.locator('#main-accounting-viewport .apex-video-vouchers')).toBeVisible();

  expect(pageErrors, 'dashboard rail navigation must not cause uncaught browser errors').toEqual([]);
});

test('core accounting and inventory workspaces open from navigation', async ({ page, browserName }) => {
  test.setTimeout(120000); // all engines navigate every workspace; Chromium alone records heavy full-page visual baselines
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await restoreMainNavigation(page);
  const meshSetup = page.getByRole('dialog', { name: /راه‌اندازی سریع همگام‌سازی/ });
  if (await meshSetup.isVisible().catch(() => false)) {
    await meshSetup.getByRole('button', { name: /ادامه با حافظه داخلی دائمی IndexedDB/ }).click();
    await expect(meshSetup).toBeHidden();
  }

  // Enter a workspace through the redesigned dashboard rail; the legacy
  // module navigation is restored once the full-screen dashboard unmounts.
  await page.getByRole('complementary', { name: 'ناوبری اصلی' }).getByRole('button', { name: 'دفتر کل' }).click();
  await expect(page.locator('#main-accounting-viewport .apex-video-vouchers')).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'منوی اصلی هلو آپکس' });
  await expect(nav).toBeVisible();
  const groups = nav.locator('button[aria-expanded]');
  for (let index = 0; index < await groups.count(); index += 1) {
    const group = groups.nth(index);
    if (await group.getAttribute('aria-expanded') === 'false') {
      await group.click();
    }
  }

  const main = page.locator('#main-accounting-viewport');
  if (browserName === 'chromium') {
    await expect(page.locator('div[role="status"].fixed')).toBeHidden({ timeout: 8000 }); // exclude transient sync feedback from the reference captures
    await page.waitForTimeout(450); // let dashboard entrance transitions settle
    await page.screenshot({ path: 'test-results/visual/dashboard-desktop.png' });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  if (browserName === 'chromium') {
    await page.screenshot({ path: 'test-results/visual/dashboard-mobile.png' });
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  const routes = [
    { group: 'امور مالی', label: 'آرشیو و مدیریت فاکتورها', selector: '.apex-video-invoices' },
    { group: 'امور مالی', label: 'دفتر روزنامه و مدیریت اسناد', selector: '.apex-video-vouchers' },
    { group: 'امور مالی', label: 'کدینگ حساب‌ها (کل و معین)', selector: '.apex-video-accounts' },
    { group: 'امور مالی', label: 'طرف‌حساب‌ها و اشخاص', selector: '.apex-video-parties' },
    { group: 'انبار و کالا', label: 'فهرست کالاها و موجودی انبار', selector: '.apex-video-inventory' },
    { group: 'امور مالی', label: 'چک صیادی و سررسیدها', selector: '.apex-video-treasury' },
    { group: 'گزارش فعالیت‌ها', label: 'تراز آزمایشی ۲/۴/۶/۸ ستونی', selector: '.apex-video-reports' },
    { group: 'تنظیمات', label: 'تنظیمات شرکتی، ابری و بازنشانی', selector: '.apex-video-settings' },
    { group: 'گزارش فعالیت‌ها', label: 'مرکز حسابرسی و کنترل اسناد', selector: '.apex-video-audit' },
    { group: 'عملیات', label: 'حقوق و دستمزد و فیش حقوقی', selector: '.apex-video-corporate' },
  ];

  for (const [index, route] of routes.entries()) {
    await nav.getByRole('button', { name: route.group, exact: true }).hover();
    const routeButton = nav.getByRole('button', { name: route.label }).first();
    await expect(routeButton, `navigation flyout should open for ${route.group}`).toBeVisible();
    await routeButton.click();
    await expect(main.locator(route.selector), `workspace should render for ${route.label}`).toBeVisible();
    const captureName = `workspace-${String(index + 1).padStart(2, '0')}`;
    if (browserName === 'chromium') {
      await expect(page.locator('div[role="status"].fixed')).toBeHidden({ timeout: 8000 }); // exclude transient feedback from screenshots
      await page.waitForTimeout(450); // avoid capturing mid-transition module states
      await page.screenshot({ path: `test-results/visual/${captureName}-desktop.png` });
    }

    // Check every core workspace at a phone viewport in all three browser engines.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(393);
    if (browserName === 'chromium') {
      await page.screenshot({ path: `test-results/visual/${captureName}-mobile.png` });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  }

  expect(pageErrors, 'core workspace navigation must not cause uncaught browser errors').toEqual([]);
});

test('invoice composer and inventory editor controls open, update locally and close safely', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await restoreMainNavigation(page);
  const meshSetup = page.getByRole('dialog', { name: /راه‌اندازی سریع همگام‌سازی/ });
  if (await meshSetup.isVisible().catch(() => false)) {
    await meshSetup.getByRole('button', { name: /ادامه با حافظه داخلی دائمی IndexedDB/ }).click();
    await expect(meshSetup).toBeHidden();
  }

  // Open invoices from the redesigned dashboard KPI, then exercise the
  // full module navigation and the existing accounting editors.
  await page.locator('.bro-kpi-sales').click();
  await expect(page.locator('#main-accounting-viewport .apex-video-invoices')).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'منوی اصلی هلو آپکس' });
  const main = page.locator('#main-accounting-viewport');

  const financeGroup = nav.getByRole('button', { name: 'امور مالی', exact: true });
  if (await financeGroup.getAttribute('aria-expanded') === 'false') {
    await financeGroup.click();
  } else {
    await financeGroup.hover();
  }
  await nav.getByRole('button', { name: 'آرشیو و مدیریت فاکتورها' }).first().click();
  const invoices = main.locator('.apex-video-invoices');
  await expect(invoices).toBeVisible();
  await invoices.getByRole('button', { name: 'صدور فاکتور هلو ۹.۶' }).click();

  const addYarnRow = invoices.getByRole('button', { name: /افزودن ردیف نخ/ });
  await expect(addYarnRow).toBeVisible();
  const removeRows = invoices.locator('button[title="حذف ردیف"]');
  await addYarnRow.click();
  // The first row becomes removable only after a second row exists.
  await expect(removeRows).toHaveCount(2);
  const rowsAfterFirstAdd = await removeRows.count();
  await addYarnRow.click();
  await expect(removeRows).toHaveCount(rowsAfterFirstAdd + 1);

  await invoices.getByRole('button', { name: 'پنجره امور مالی (F9)' }).click();
  await expect(page.getByText('پنجره امور مالی اتوماتیک فاکتور — هلو اپکس ۹.۶ (F9)')).toBeVisible();
  await page.locator('.fixed.inset-0.z-50').getByRole('button').first().click();
  await invoices.getByRole('button', { name: 'انصراف', exact: true }).click();
  await expect(invoices.getByRole('button', { name: 'صدور فاکتور هلو ۹.۶' })).toBeVisible();

  const inventoryGroup = nav.getByRole('button', { name: 'انبار و کالا', exact: true });
  if (await inventoryGroup.getAttribute('aria-expanded') === 'false') {
    await inventoryGroup.click();
  } else {
    await inventoryGroup.hover();
  }
  await nav.getByRole('button', { name: 'فهرست کالاها و موجودی انبار' }).first().click();
  const inventory = main.locator('.apex-video-inventory');
  await expect(inventory).toBeVisible();
  await inventory.getByRole('button', { name: 'معرفی کالای جدید' }).click();
  await expect(inventory.getByRole('button', { name: 'ثبت کالا در انبار (هلو ۹.۶)' })).toBeVisible();
  await inventory.getByRole('button', { name: 'انصراف', exact: true }).click();
  await expect(inventory.getByRole('button', { name: 'معرفی کالای جدید' })).toBeVisible();

  expect(pageErrors, 'invoice and inventory controls must not cause uncaught browser errors').toEqual([]);
});


test('executive dashboard map markers and financial KPI cards navigate to their source workspaces', async ({ page }) => {
  test.setTimeout(90000);
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  const openDashboard = async () => {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    const meshSetup = page.getByRole('dialog', { name: /راه‌اندازی سریع همگام‌سازی/ });
    if (await meshSetup.isVisible().catch(() => false)) {
      await meshSetup.getByRole('button', { name: /ادامه با حافظه داخلی دائمی IndexedDB/ }).click();
      await expect(meshSetup).toBeHidden();
    }
    const dashboard = page.locator('.billion-resort-overview');
    await expect(dashboard).toBeVisible();
    await expect(page.locator('#billion-splash')).toBeHidden({ timeout: 15000 });
    await page.waitForTimeout(650); // allow map-marker entrance and pulse animation to settle
    return dashboard;
  };

  const checks = [
    { name: 'دفتر کل', selector: '.apex-video-vouchers', scope: '.bro-rail' },
    { name: 'فاکتورها', selector: '.apex-video-invoices', scope: '.bro-rail' },
    { name: 'هزینه‌ها', selector: '.apex-video-finance-ops', scope: '.bro-rail' },
    { name: 'جریان نقدی', selector: '.apex-video-treasury', scope: '.bro-rail' },
    { name: 'گزارش‌ها', selector: '.apex-video-reports', scope: '.bro-rail' },
    { name: 'Accounts', selector: '.apex-video-accounts', scope: '.bro-map-tools' },
    { name: /مانده نقد و بانک/, selector: '.apex-video-treasury', scope: '.bro-overview' },
    { name: /اسناد معوق/, selector: '.apex-video-reports', scope: '.bro-overview' },
    { name: /فروش ماه جاری/, selector: '.apex-video-invoices', scope: '.bro-overview' },
    { name: /مطالبات باز/, selector: '.apex-video-accounts', scope: '.bro-overview' },
  ];

  for (const check of checks) {
    const dashboard = await openDashboard();
    await dashboard.locator(check.scope).getByRole('button', { name: check.name }).first().click();
    await expect(page.locator('#main-accounting-viewport').locator(check.selector)).toBeVisible();
  }

  expect(pageErrors, 'dashboard map and KPI navigation must not cause uncaught browser errors').toEqual([]);
});

test('Billion workspace quick navigation opens all five core workspaces', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const meshSetup = page.getByRole('dialog', { name: /راه‌اندازی سریع همگام‌سازی/ });
  if (await meshSetup.isVisible().catch(() => false)) {
    await meshSetup.getByRole('button', { name: /ادامه با حافظه داخلی دائمی IndexedDB/ }).click();
    await expect(meshSetup).toBeHidden();
  }

  const main = page.locator('#main-accounting-viewport');
  const dashboardRail = page.locator('.bro-rail');
  await expect(dashboardRail).toBeVisible();
  await dashboardRail.getByRole('button', { name: 'دفتر کل' }).click();
  await expect(main.locator('.apex-video-vouchers')).toBeVisible();

  const quickNav = page.getByRole('navigation', { name: 'Billion workspace navigation' });
  await expect(quickNav).toBeVisible();

  const workspaces = [
    { label: 'Ledger', selector: '.apex-video-vouchers' },
    { label: 'Invoices', selector: '.apex-video-invoices' },
    { label: 'Expenses', selector: '.apex-video-finance-ops' },
    { label: 'Cash Flow', selector: '.apex-video-treasury' },
    { label: 'Reports', selector: '.apex-video-reports' },
  ];

  for (const workspace of workspaces) {
    const button = quickNav.getByRole('button', { name: workspace.label, exact: true });
    await button.click();
    await expect(main.locator(workspace.selector), `${workspace.label} quick navigation destination`).toBeVisible();
    await expect(button).toHaveClass(/is-active/);
  }

  expect(pageErrors, 'core workspace quick navigation must not cause uncaught browser errors').toEqual([]);
});

test('core workspaces expose their primary accounting actions without mutating records', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const meshSetup = page.getByRole('dialog', { name: /راه‌اندازی سریع همگام‌سازی/ });
  if (await meshSetup.isVisible().catch(() => false)) {
    await meshSetup.getByRole('button', { name: /ادامه با حافظه داخلی دائمی IndexedDB/ }).click();
    await expect(meshSetup).toBeHidden();
  }

  const main = page.locator('#main-accounting-viewport');
  // The workspace quick-navigation strip is intentionally hidden on the dashboard.
  // Enter Ledger through the dashboard rail before using the five-workspace strip.
  await page.locator('.bro-rail').getByRole('button', { name: 'دفتر کل' }).click();
  await expect(main.locator('.apex-video-vouchers')).toBeVisible();

  const nav = page.getByRole('navigation', { name: 'Billion workspace navigation' });
  const go = async (label, selector) => {
    await nav.getByRole('button', { name: label, exact: true }).click();
    await expect(main.locator(selector)).toBeVisible();
    return main.locator(selector);
  };

  const ledger = await go('Ledger', '.apex-video-vouchers');
  await ledger.getByRole('button', { name: 'ثبت سند جدید' }).click();
  const voucherForm = ledger.locator('form.apex-video-entry-form');
  await expect(voucherForm).toBeVisible();
  await voucherForm.getByRole('button', { name: 'بستن فرم سند' }).click();
  await expect(voucherForm).toBeHidden();

  const expenses = await go('Expenses', '.apex-video-finance-ops');
  await expect(expenses.getByRole('button', { name: 'افزودن به تنخواه' })).toBeVisible();

  const treasury = await go('Cash Flow', '.apex-video-treasury');
  await treasury.getByRole('button', { name: 'ثبت چک صیادی جدید' }).click();
  const chequeForm = treasury.locator('form.apex-video-entry-form');
  await expect(chequeForm).toBeVisible();
  await chequeForm.locator('button').first().click();
  await expect(chequeForm).toBeHidden();

  const reports = await go('Reports', '.apex-video-reports');
  await reports.getByRole('button', { name: 'مقایسه ماه‌به‌ماه' }).click();
  await expect(reports.getByText(/مقایسه ماه‌به‌ماه/).first()).toBeVisible();

  expect(pageErrors, 'primary accounting actions must not cause uncaught browser errors').toEqual([]);
});

test('all sixteen application modules open through the primary sidebar navigation', async ({ page }) => {
  test.setTimeout(120000);
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await restoreMainNavigation(page);
  const meshSetup = page.getByRole('dialog', { name: /راه‌اندازی سریع همگام‌سازی/ });
  if (await meshSetup.isVisible().catch(() => false)) {
    await meshSetup.getByRole('button', { name: /ادامه با حافظه داخلی دائمی IndexedDB/ }).click();
    await expect(meshSetup).toBeHidden();
  }

  const main = page.locator('#main-accounting-viewport');
  // The executive dashboard has its own rail and intentionally hides the
  // legacy module sidebar. Verify it first, then enter a workspace to expose
  // the full application navigation tree.
  // The executive dashboard's stable root and its dedicated rail are the
  // rendered dashboard contract; the inner legacy dashboard class can be
  // absent while its lazy view is transitioning between shells.
  await expect(page.locator('.billion-resort-overview')).toBeVisible();
  await expect(page.locator('.bro-rail')).toBeVisible();
  await page.locator('.bro-rail').getByRole('button', { name: 'دفتر کل' }).click();
  await expect(main.locator('.apex-video-vouchers')).toBeVisible();
  const sidebar = page.locator('.apex-video-sidebar');
  const routes = [
    { group: 'امور مالی', label: 'آرشیو و مدیریت فاکتورها', selector: '.apex-video-invoices' },
    { group: 'امور مالی', label: 'دفتر روزنامه و مدیریت اسناد', selector: '.apex-video-vouchers' },
    { group: 'گزارش فعالیت‌ها', label: 'مرکز حسابرسی و کنترل اسناد', selector: '.apex-video-audit' },
    { group: 'امور مالی', label: 'کدینگ حساب‌ها (کل و معین)', selector: '.apex-video-accounts' },
    { group: 'امور مالی', label: 'طرف‌حساب‌ها و اشخاص', selector: '.apex-video-parties' },
    { group: 'انبار و کالا', label: 'فهرست کالاها و موجودی انبار', selector: '.apex-video-inventory' },
    { group: 'امور مالی', label: 'چک صیادی و سررسیدها', selector: '.apex-video-treasury' },
    { group: 'امور مالی', label: 'ارز، نرخ روز و تسعیر پایان دوره', selector: '.apex-video-currencies' },
    { group: 'انبار و کالا', label: 'پرونده واردات نخ و سرشکن هزینه', selector: '.apex-video-import' },
    { group: 'عملیات', label: 'حقوق و دستمزد و فیش حقوقی', selector: '.apex-video-corporate' },
    { group: 'گزارش فعالیت‌ها', label: 'تراز آزمایشی ۲/۴/۶/۸ ستونی', selector: '.apex-video-reports' },
    { group: 'عملیات', label: 'استودیو اسناد و کاتالوگ', selector: null },
    { group: 'امور مالی', label: 'تنخواه‌گردان و وام بانکی', selector: '.apex-video-finance-ops' },
    { group: 'انبار و کالا', label: 'ردیابی لات رنگرزی و شید رنگ', selector: '.apex-video-warehouse-ops' },
    { group: 'تنظیمات', label: 'تنظیمات شرکتی، ابری و بازنشانی', selector: '.apex-video-settings' },
  ];

  for (const route of routes) {
    if (route.group) {
      const groupButton = sidebar.getByRole('button', { name: route.group, exact: true }).first();
      if (await groupButton.getAttribute('aria-expanded') === 'false') {
        await groupButton.click();
      }
    }
    const routeButton = sidebar.locator('button').filter({ hasText: route.label }).first();
    await expect(routeButton, `module menu item should be visible: ${route.label}`).toBeVisible();
    await routeButton.click();
    if (route.selector) {
      await expect(main.locator(route.selector), route.label).toBeVisible();
    } else {
      await expect(main.locator('.apex-module-enter')).toContainText(/استودیو|کاتالوگ/);
    }
  }

  expect(pageErrors, 'all application modules must navigate without uncaught browser errors').toEqual([]);
});

test('mobile drawer navigation opens a module and closes after selection', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await restoreMainNavigation(page);
  const meshSetup = page.getByRole('dialog', { name: /راه‌اندازی سریع همگام‌سازی/ });
  if (await meshSetup.isVisible().catch(() => false)) {
    await meshSetup.getByRole('button', { name: /ادامه با حافظه داخلی دائمی IndexedDB/ }).click();
    await expect(meshSetup).toBeHidden();
  }

  await page.getByRole('navigation', { name: 'Accounting modules' }).getByRole('button', { name: 'دفتر کل' }).click();
  await expect(page.locator('#main-accounting-viewport .apex-video-vouchers')).toBeVisible();
  await page.getByRole('navigation', { name: 'دسترسی سریع موبایل' })
    .getByRole('button', { name: 'منوها' }).click();
  const closeButton = page.getByRole('button', { name: 'بستن منو' });
  await expect(closeButton).toBeVisible();
  const drawer = page.locator('.fixed.inset-0.z-50').filter({ has: closeButton });
  const drawerNav = drawer.locator('nav');
  const finance = drawerNav.getByRole('button', { name: 'امور مالی', exact: true });
  if (await finance.getAttribute('aria-expanded') === 'false') await finance.click();
  await drawerNav.getByRole('button', { name: 'آرشیو و مدیریت فاکتورها', exact: true }).click();

  await expect(page.locator('#main-accounting-viewport .apex-video-invoices')).toBeVisible();
  await expect(closeButton).toBeHidden();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(393);
  expect(pageErrors, 'mobile drawer navigation must not cause uncaught browser errors').toEqual([]);
});
