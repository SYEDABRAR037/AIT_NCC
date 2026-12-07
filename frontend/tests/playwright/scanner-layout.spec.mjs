import { expect, test } from '@playwright/test';

for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
test(`scanner confirmation, camera and counters fit ${viewport.width}x${viewport.height}`, async ({ page }, testInfo) => {
  await page.setViewportSize(viewport);
  await page.goto('/tests/fixtures/scanner-layout.html');

  for (const removed of ['Full screen', 'Release my scanner lease', 'LOCAL DEV SYNTHETIC FIXTURE PREVIEW', 'Simulation only:']) {
    await expect(page.getByText(removed, { exact: false })).toHaveCount(0);
  }
  await expect(page.getByTestId('scanner-diagnostic-statuses')).toBeHidden();
  await expect(page.getByText('Local volunteer only:', { exact: false })).toBeHidden();

  for (const label of ['Switch to Manual', 'End Attendance', 'Close scanner']) {
    const control = page.getByRole('button', { name: label });
    await expect(control).toBeVisible();
    const bounds = await control.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height);
  }

  const confirmation = page.getByTestId('scanner-success-confirmation');
  await expect(confirmation).toHaveText('MH24SDA100301 — Cadet One — Marked Present');
  await expect(page.getByTestId('active-liveness-prompt')).toHaveCount(0);
  const confirmationBox = await confirmation.boundingBox();
  expect(confirmationBox.height).toBeLessThanOrEqual(70);
  const confirmationStyle = await confirmation.evaluate((node) => ({
    fontSize: Number.parseFloat(getComputedStyle(node).fontSize),
    fontWeight: Number.parseInt(getComputedStyle(node).fontWeight, 10),
  }));
  expect(confirmationStyle.fontSize).toBeGreaterThanOrEqual(viewport.width < 600 ? 18 : 24);
  expect(confirmationStyle.fontSize).toBeLessThanOrEqual(28);
  expect(confirmationStyle.fontWeight).toBeLessThanOrEqual(600);
  const timingWeight = await page.getByTestId('face-seen-to-present').evaluate((node) => Number.parseInt(getComputedStyle(node).fontWeight, 10));
  expect(timingWeight).toBe(400);

  const circle = await page.locator('.circular-ring-wrapper').boundingBox();
  expect(circle).not.toBeNull();
  expect(circle.x).toBeGreaterThanOrEqual(0);
  expect(circle.y).toBeGreaterThanOrEqual(0);
  expect(circle.x + circle.width).toBeLessThanOrEqual(viewport.width);
  expect(circle.y + circle.height).toBeLessThanOrEqual(viewport.height);
  for (const counter of await page.getByTestId('scanner-counter').all()) {
    const bounds = await counter.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height);
    const overlapsCamera = bounds.x < circle.x + circle.width && bounds.x + bounds.width > circle.x
      && bounds.y < circle.y + circle.height && bounds.y + bounds.height > circle.y;
    expect(overlapsCamera).toBe(false);
  }

  const dimensions = await page.evaluate(() => ({
    scrollHeight: document.documentElement.scrollHeight,
    innerHeight: window.innerHeight,
  }));
  expect(dimensions.scrollHeight).toBeLessThanOrEqual(dimensions.innerHeight);

  await page.screenshot({ path: `/tmp/ncc-scanner-final-${viewport.width}x${viewport.height}.png`, fullPage: false });
  await page.getByRole('button', { name: /Diagnostics/ }).click();
  await expect(page.getByTestId('diagnostic-row')).toHaveCount(5);
  await expect(page.getByTestId('scanner-diagnostic-statuses')).toBeVisible();
  await expect(page.getByText('Local volunteer only:', { exact: false })).toBeVisible();
  const diagnosticBox = await page.locator('#diagnostics-box').boundingBox();
  expect(diagnosticBox.height).toBeLessThanOrEqual(200);
});
}
