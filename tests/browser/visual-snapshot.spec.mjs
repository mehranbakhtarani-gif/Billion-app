import { test, expect } from '@playwright/test';

test('capture Aurela resort dashboard reference view', async ({ page }) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const meshSetup = page.getByRole('dialog', { name: /راه‌اندازی سریع همگام‌سازی/ });
  if (await meshSetup.isVisible().catch(() => false)) {
    await meshSetup.getByRole('button', { name: /ادامه با حافظه داخلی دائمی IndexedDB/ }).click();
    await expect(meshSetup).toBeHidden();
  }

  const overview = page.locator('.billion-resort-overview');
  await expect(page.locator('#root')).not.toBeEmpty();
  await expect(overview).toBeVisible({ timeout: 20000 });
  await expect(overview.locator('.aurelia-topbar')).toBeVisible();
  await expect(overview.getByText('Aurela.')).toBeVisible();
  await expect(overview.locator('.aurelia-map-scene')).toBeVisible();
  await expect(overview.getByRole('button', { name: /Sky view/ })).toBeVisible();
  await expect(overview.getByRole('button', { name: /Occupancy/ })).toBeVisible();
  await page.waitForTimeout(400);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: 'visual-snapshots/dashboard-dark-desktop.png', fullPage: false });

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(overview.locator('.aurelia-mobile-content')).toBeVisible();
  await expect(overview.getByText('Nights booked', { exact: true })).toBeVisible();
  await expect(overview.getByText('Recent Messages')).toBeVisible();
  await page.screenshot({ path: 'visual-snapshots/dashboard-dark-mobile.png', fullPage: false });

  const dimensions = await overview.evaluate((el) => ({
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
  }));
  if (dimensions.scrollHeight > dimensions.clientHeight + 1) {
    await overview.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect.poll(() => overview.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await overview.evaluate((el) => el.scrollTo(0, 0));
  }

  await page.setViewportSize({ width: 768, height: 1200 });
  await expect(overview.locator('.aurelia-mobile-content')).toBeVisible();
  await expect(overview.getByText('Recent Messages')).toBeVisible();
  await page.screenshot({ path: 'visual-snapshots/dashboard-reference-portrait.png', fullPage: false });
});
