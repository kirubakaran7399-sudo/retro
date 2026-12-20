import { defineConfig } from '@playwright/test';

// Requires `@playwright/test` to be installed before running `npm run test:e2e`.
// E2E tests launch the built Electron app (`_electron.launch`) against an isolated --user-data-dir.
export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  workers: 1,
  retries: 0,
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  outputDir: './test-results',
});
