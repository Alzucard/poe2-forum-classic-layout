// @ts-check
const { defineConfig } = require('@playwright/test');

// Tests run against the real forum, so keep traffic low: one worker, tests in order,
// a single retry (a retry only happens after a failure).
module.exports = defineConfig({
  testDir: './tests',
  timeout: 90_000,
  workers: 1,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
});
