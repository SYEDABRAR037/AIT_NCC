import { expect, test } from '@playwright/test';

const syntheticCadets = Array.from({ length: 24 }, (_, index) => ({
  id: `synthetic-cadet-${index + 1}`,
  fullName: `Synthetic Cadet ${String(index + 1).padStart(2, '0')}`,
  regimentalNumber: `TEST-${String(index + 1).padStart(4, '0')}`,
  platoonName: 'Alpha',
  attendanceStatus: index < 5 ? 'PRESENT' : null,
}));

async function expectInViewport(locator, viewport) {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  const receivesClick = await locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return hit === element || element.contains(hit);
  });
  expect(receivesClick).toBe(true);
}

for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
  test(`manual attendance modal pins header and footer after close at ${viewport.width}x${viewport.height}`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await page.route('**/api/attendance/sessions/synthetic-layout-session/eligible-cadets', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, cadets: syntheticCadets }),
      });
    });
    await page.route('**/api/attendance/sessions/synthetic-layout-session/end', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, summary: { expected: 24, present: 5, absent: 19, excused: 0 } }),
      });
    });
    await page.goto('/tests/fixtures/attendance-modal-layout.html');

    const dialog = page.getByTestId('manual-attendance-dialog');
    const scrollBody = page.getByTestId('manual-attendance-scroll-body');
    await expect(dialog).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Attendance session' })).toBeVisible();
    const titleColor = await page.getByRole('heading', { name: 'Attendance session' }).evaluate((node) => getComputedStyle(node).color);
    const dialogColor = await dialog.evaluate((node) => getComputedStyle(node).backgroundColor);
    expect(titleColor).not.toBe(dialogColor);
    await expect(page.getByText('Synthetic Cadet 24')).toBeVisible();
    await expect.poll(() => scrollBody.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
    const initialDocument = await page.evaluate(() => ({
      height: document.documentElement.scrollHeight,
      viewport: window.innerHeight,
      scrollY: window.scrollY,
    }));
    expect(initialDocument.height).toBeLessThanOrEqual(initialDocument.viewport);
    expect(initialDocument.scrollY).toBe(0);

    await page.getByRole('button', { name: 'End session' }).click();
    await page.getByRole('button', { name: 'Confirm end' }).click();
    await expect(page.getByText(/Attendance session ended/)).toBeVisible();
    await expect(page.getByText('Expected: 24')).toBeVisible();

    const closeX = page.getByRole('button', { name: 'Close attendance session panel' });
    const footerClose = page.getByTestId('manual-attendance-footer').getByRole('button', { name: 'Close' });
    await expectInViewport(closeX, viewport);
    await expectInViewport(footerClose, viewport);

    const closedDocument = await page.evaluate(() => ({
      height: document.documentElement.scrollHeight,
      viewport: window.innerHeight,
      scrollY: window.scrollY,
    }));
    expect(closedDocument.height).toBeLessThanOrEqual(closedDocument.viewport);
    expect(closedDocument.scrollY).toBe(0);

    await page.screenshot({ path: testInfo.outputPath(`attendance-modal-${viewport.width}x${viewport.height}.png`), fullPage: true });
    await closeX.click();
    await expect(page.getByTestId('close-count')).toHaveText('1');
    await footerClose.click();
    await expect(page.getByTestId('close-count')).toHaveText('2');
  });
}
