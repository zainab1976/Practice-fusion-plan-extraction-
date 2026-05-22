import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: 'list',
  timeout: 420_000,
  use: {
    ...devices['Desktop Chrome'],
    headless: false,
    trace: 'on-first-retry',
  },
});
