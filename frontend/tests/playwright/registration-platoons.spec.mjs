import { expect, test } from '@playwright/test';

test('public registration loads platoon choices without exposing database internals', async ({ page }) => {
  await page.route('**/api/public/platoons', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ success: true, platoons: ['Senior Division', 'Senior Wing'] }),
  }));

  await page.goto('/register');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Real PostgreSQL duplicate validation is active on Email, Regimental Number, and College Roll Number.')).toHaveCount(0);
  await expect(dialog.getByText(/PostgreSQL|validating with database|database migration/i)).toHaveCount(0);

  const platoon = dialog.locator('select[name="requestedPlatoonName"]');
  await expect(platoon).toBeEnabled();
  await expect(platoon.locator('option')).toContainText(['Senior Division', 'Senior Wing']);
});
