import { test, expect } from '@playwright/test';

test('capture executive dashboard reference view quickly', async ({ page }) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const meshSetup = page.getByRole('dialog', { name: /راه‌اندازی سریع همگام‌سازی/ });
  if (await meshSetup.isVisible().catch(() => false)) {
    await meshSetup.getByRole('button', { name: /ادامه با حافظه داخلی دائمی IndexedDB/ }).click();
    await expect(meshSetup).toBeHidden();
  }
  await expect(page.locator('#root')).not.toBeEmpty();
  await expect(page.locator('.billion-resort-overview')).toBeVisible({ timeout: 20000 });
  await page.waitForTimeout(500);
  const themeToggle = page.getByRole('button', { name: 'تغییر پوسته' });
  const themes = [
    { name: 'dark', expected: 'dark' },
    { name: 'light', expected: 'light' },
    { name: 'paper', expected: 'paper' },
  ];

  for (const [index, theme] of themes.entries()) {
    // The theme control is intentionally hidden on narrow screens.
    await page.setViewportSize({ width: 1440, height: 900 });
    if (index > 0) await themeToggle.click();
    await expect.poll(async () => page.locator('html').evaluate((el) => ({
      dark: el.classList.contains('dark'),
      paper: el.classList.contains('theme-paper'),
    }))).toEqual({
      dark: theme.expected === 'dark',
      paper: theme.expected === 'paper',
    });

    await page.screenshot({ path: `visual-snapshots/dashboard-${theme.name}-desktop.png`, fullPage: false });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: `visual-snapshots/dashboard-${theme.name}-mobile.png`, fullPage: false });
    if (theme.name === 'dark') {
      const overview = page.locator('.billion-resort-overview');
      const dimensions = await overview.evaluate((el) => ({
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      }));
      if (dimensions.scrollHeight > dimensions.clientHeight + 1) {
        await overview.evaluate((el) => el.scrollTo(0, el.scrollHeight));
        await expect.poll(() => overview.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
        await overview.evaluate((el) => el.scrollTo(0, 0));
      }
    }
  }

  await page.setViewportSize({ width: 768, height: 1200 });
  await page.screenshot({ path: 'visual-snapshots/dashboard-reference-portrait.png', fullPage: false });
});
