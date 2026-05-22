import { test } from '@playwright/test';

/**
 * Mirrors index.js flow (see config / index for timings).
 * Set PF_EMAIL and PF_PASSWORD, or skip.
 */
test('login, post-login wait, charts once, DOB search, primary insurance', async ({ page }) => {
  const email = process.env.PF_EMAIL;
  const password = process.env.PF_PASSWORD;
  test.skip(!email || !password, 'Set PF_EMAIL and PF_PASSWORD');

  await page.goto('https://static.practicefusion.com/apps/ehr/index.html#/login');
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page.getByRole('textbox', { name: 'Password' }).fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.waitForTimeout(60_000);

  await page.getByRole('link', { name: /Charts/i }).click();

  await page.getByRole('textbox', { name: 'Search all patients' }).click();
  await page.getByRole('textbox', { name: 'Search all patients' }).fill('10/13/1965');
});
