import { test, expect } from '@playwright/test';

test('capture executive dashboard reference view quickly', async ({ page }) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const meshSetup = page.getByRole('dialog', { name: /راه‌اندازی سریع همگام‌سازی/ });
  if (await meshSetup.isVisible().catch(() => false)) {
    await meshSetup.getByRole('button', { name: /ادامه با حافظه داخلی دائمی IndexedDB/ }).click();
    await expect(meshSetup).toBeHidden();
  }
  await expect(page.locator('#root')).not.toBeEmpty();
  await expect(page.locator('#main-accounting-viewport .billion-reference-dashboard')).toBeVisible({ timeout: 20000 });
  await page.waitForTimeout(500);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: 'visual-snapshots/dashboard-desktop.png', fullPage: false });
  await page.setViewportSize({ width: 768, height: 1200 });
  await page.screenshot({ path: 'visual-snapshots/dashboard-reference-portrait.png', fullPage: false });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: 'visual-snapshots/dashboard-mobile.png', fullPage: false });
});
