import { expect, test } from '@playwright/test';

const viewports = [{ width: 1280, height: 720 }, { width: 390, height: 844 }];
const syntheticCadets = Array.from({ length: 24 }, (_, index) => ({
  id: `synthetic-cadet-${index + 1}`,
  fullName: `Synthetic Cadet ${String(index + 1).padStart(2, '0')}`,
  regimentalNumber: `TEST-${String(index + 1).padStart(4, '0')}`,
  platoonName: 'Alpha',
  attendanceStatus: index < 5 ? 'PRESENT' : null,
}));

async function expectClickableInViewport(locator, viewport) {
  await expect(locator).toBeVisible();
  const bounds = await locator.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.y).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height);
  expect(await locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return hit === element || element.contains(hit);
  })).toBe(true);
}

async function stubModalApi(page) {
  await page.route('**/api/attendance/sessions/synthetic-layout-session/eligible-cadets', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ success: true, cadets: syntheticCadets }),
  }));
  await page.route('**/api/attendance/sessions/synthetic-layout-session/end', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ success: true, summary: { expected: 24, present: 5, absent: 19, excused: 0 } }),
  }));
}

async function stubScannerApi(page) {
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    let payload = { success: true };
    if (url.pathname.endsWith('/api/biometric/policy')) {
      payload = { success: true, providerCleared: false, biometricEnabled: false };
    } else if (url.pathname.endsWith('/start')) {
      payload = { success: true, session: { status: 'ACTIVE' } };
    } else if (url.pathname.endsWith('/live-stats')) {
      payload = { success: true, stats: { expected: 24, present: 5, remaining: 19 }, sessionStatus: 'ACTIVE' };
    } else if (url.pathname.endsWith('/eligible-cadets')) {
      payload = { success: true, cadets: syntheticCadets };
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) });
  });
}

for (const viewport of viewports) {
  test(`manual attendance popup keeps X and footer clickable after ending at ${viewport.width}x${viewport.height}`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await stubModalApi(page);
    await page.goto('/tests/fixtures/attendance-layout.html');

    const dialog = page.getByTestId('manual-attendance-dialog');
    const body = page.getByTestId('manual-attendance-scroll-body');
    await expect(dialog).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Attendance session' })).toBeVisible();
    await expect(page.getByText('Synthetic Cadet 24')).toBeVisible();
    await expect.poll(() => body.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
    await page.getByRole('button', { name: 'End session' }).click();
    await page.getByRole('button', { name: 'Confirm end' }).click();
    await expect(page.getByText(/Attendance session ended/)).toBeVisible();

    const closeX = page.getByRole('button', { name: 'Close attendance session panel' });
    const closeFooter = page.getByTestId('manual-attendance-footer').getByRole('button', { name: 'Close' });
    await expectClickableInViewport(closeX, viewport);
    await expectClickableInViewport(closeFooter, viewport);
    if (viewport.width === 390 && viewport.height === 844) {
      expect(await closeFooter.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) === element;
      })).toBe(true);
    }
    const documentSize = await page.evaluate(() => ({ scrollHeight: document.documentElement.scrollHeight, innerHeight: window.innerHeight, scrollY: window.scrollY }));
    expect(documentSize.scrollHeight).toBeLessThanOrEqual(documentSize.innerHeight);
    expect(documentSize.scrollY).toBe(0);

    await page.screenshot({ path: testInfo.outputPath(`manual-attendance-ended-${viewport.width}x${viewport.height}.png`) });
    await closeX.click();
    await expect(page.getByTestId('close-count')).toHaveText('1');
    await closeFooter.click();
    await expect(page.getByTestId('close-count')).toHaveText('2');
  });

  test(`scanner controls and counters fit the viewport at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await stubScannerApi(page);
    await page.goto('/tests/fixtures/attendance-layout.html?scanner');

    const header = page.locator('.circular-scanner-header');
    const endAttendance = page.getByRole('button', { name: 'End Attendance' });
    const closeScanner = page.getByRole('button', { name: 'Close scanner' });
    const switchManual = page.getByRole('button', { name: 'Switch to Manual' });
    await expect(header).toBeVisible();
    await expectClickableInViewport(endAttendance, viewport);
    await expectClickableInViewport(closeScanner, viewport);
    await expectClickableInViewport(switchManual, viewport);
    await expect(page.getByText('Camera: Manual / Safe Mode')).toBeVisible();

    const pageSize = await page.evaluate(() => ({ scrollHeight: document.documentElement.scrollHeight, innerHeight: window.innerHeight, scrollY: window.scrollY }));
    expect(pageSize.scrollHeight).toBeLessThanOrEqual(pageSize.innerHeight);
    expect(pageSize.scrollY).toBe(0);

    const stats = page.locator('.circular-stat-grid');
    const ring = page.locator('.circular-ring-wrapper');
    const statsBox = await stats.boundingBox();
    const ringBox = await ring.boundingBox();
    expect(statsBox).not.toBeNull();
    expect(ringBox).not.toBeNull();
    const overlaps = statsBox.x < ringBox.x + ringBox.width
      && statsBox.x + statsBox.width > ringBox.x
      && statsBox.y < ringBox.y + ringBox.height
      && statsBox.y + statsBox.height > ringBox.y;
    expect(overlaps).toBe(false);
  });
}
