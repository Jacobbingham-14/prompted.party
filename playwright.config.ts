import { defineConfig, devices } from '@playwright/test';

// End-to-end multiplayer tests. They run the app locally against the
// prompted-party-test Supabase project (never production): `vite --mode test`
// loads .env.test.local, which points the app at the test project.
const PORT = 5174;

export default defineConfig({
  testDir: './e2e/tests',
  // Games are shared multi-browser state machines; run one game at a time so
  // a slow realtime round in one test can't starve another.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'e2e/report' }]],
  outputDir: 'e2e/results',
  globalSetup: './e2e/global-setup.ts',
  use: {
    // A step that can't find its button/text in time is a stuck screen.
    actionTimeout: 10_000,
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    ...devices['Desktop Chrome'],
  },
  webServer: {
    command: `npx vite --mode test --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
