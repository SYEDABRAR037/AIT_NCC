import { expect, test } from '@playwright/test';

test('registration is streamlined, accessible, and loads public platoon choices', async ({ page }) => {
  await page.route('**/api/public/platoons', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ success: true, platoons: ['Senior Division', 'Senior Wing'] }),
  }));

  await page.goto('/');
  await page.getByRole('button', { name: 'New Cadet Registration' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Cadet registration' })).toBeVisible();
  await expect(dialog.getByText('Real PostgreSQL duplicate validation is active on Email, Regimental Number, and College Roll Number.')).toHaveCount(0);
  await expect(dialog.getByText(/PostgreSQL|validating with database|database migration/i)).toHaveCount(0);
  await expect(dialog.locator('input[type="file"]')).toHaveCount(0);
  await expect(dialog.locator('textarea')).toHaveCount(0);
  await expect(dialog.getByText(/Cadet uniform \/ profile photo|prior certificates|biometric enrollment is optional|face capture is not part of registration/i)).toHaveCount(0);
  await expect(dialog.getByRole('heading', { name: 'Personal information' })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Contact information' })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Academic information' })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Account security' })).toBeVisible();

  const platoon = dialog.locator('select[name="requestedPlatoonName"]');
  await expect(platoon).toBeEnabled();
  await expect(platoon.locator('option')).toContainText(['Senior Division', 'Senior Wing']);

  const identityGrid = dialog.locator('.register-grid--three').first();
  await expect.poll(async () => (await identityGrid.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length))).toBe(3);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => (await identityGrid.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length))).toBe(1);
  expect(await dialog.locator('.register-modal-content').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('mocked registration preserves OTP proof and omits removed optional fields from submission', async ({ page }) => {
  let submittedPayload;
  await page.route('**/api/public/platoons', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ success: true, platoons: ['Senior Division'] }),
  }));
  await page.route('**/api/auth/registration/request-otp', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      success: true,
      challengeId: 'mock-registration-challenge',
      destination: 'c***@example.test',
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      serverNow: new Date().toISOString(),
    }),
  }));
  await page.route('**/api/auth/registration/verify-otp', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ success: true }),
  }));
  await page.route('**/api/auth/register', async (route) => {
    submittedPayload = route.request().postDataJSON();
    await route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, message: 'Application received.' }),
    });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'New Cadet Registration' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('[name="fullName"]').fill('Synthetic Test Applicant');
  await dialog.locator('[name="email"]').fill('cadet@example.test');
  await dialog.getByRole('button', { name: 'Verify Email' }).click();
  for (let index = 1; index <= 6; index += 1) {
    await dialog.getByLabel(`Digit ${index} of 6`).fill('1');
  }
  await dialog.getByRole('button', { name: 'Verify OTP' }).click();
  await expect(dialog.getByText('✓ Email verified', { exact: true })).toBeVisible();

  await dialog.locator('[name="regimentalNumber"]').fill('MH26SDA109998');
  await dialog.locator('[name="collegeRollNumber"]').fill('261098');
  await dialog.locator('[name="phone"]').fill('+919876543210');
  await dialog.locator('[name="requestedPlatoonName"]').selectOption('Senior Division');
  await dialog.locator('[name="password"]').fill('Synthetic!Pass123');
  await dialog.locator('[name="confirmPassword"]').fill('Synthetic!Pass123');
  await dialog.getByRole('button', { name: 'SUBMIT APPLICATION' }).click();
  await expect(dialog.getByText('Application received.')).toBeVisible();

  expect(submittedPayload).toMatchObject({
    fullName: 'Synthetic Test Applicant',
    requestedPlatoonName: 'Senior Division',
    platoon: 'Senior Division',
    emailChallengeId: 'mock-registration-challenge',
  });
  expect(submittedPayload).not.toHaveProperty('profilePhotoUrl');
  expect(submittedPayload).not.toHaveProperty('profilePhoto');
  expect(submittedPayload).not.toHaveProperty('enrollmentDetails');
});
