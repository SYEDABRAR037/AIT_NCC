import { expect, test } from '@playwright/test';

test('scanner fits 1280x720, keeps controls visible, and bounds diagnostics to five rows', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/tests/fixtures/scanner-layout.html');

  for (const label of ['Switch to Manual', 'End Attendance', 'Close scanner']) {
    const control = page.getByRole('button', { name: label });
    await expect(control).toBeVisible();
    const bounds = await control.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(1280);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(720);
  }

  const dimensions = await page.evaluate(() => ({
    scrollHeight: document.documentElement.scrollHeight,
    innerHeight: window.innerHeight,
  }));
  expect(dimensions.scrollHeight).toBeLessThanOrEqual(dimensions.innerHeight);

  await page.getByRole('button', { name: /Diagnostics/ }).click();
  await expect(page.getByTestId('diagnostic-row')).toHaveCount(5);
  const diagnosticBox = await page.locator('#diagnostics-box').boundingBox();
  expect(diagnosticBox.height).toBeLessThanOrEqual(200);
});
