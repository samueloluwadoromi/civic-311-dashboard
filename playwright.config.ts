import { defineConfig, devices } from '@playwright/test';

const port = 4311;
const base = process.env.BASE_PATH ?? '/civic-311-dashboard/';

// Tests the production build: run `npm run build` first.
export default defineConfig({
  testDir: 'tests',
  testMatch: '*.spec.ts',
  // A busy computer can stop drawing for seconds. Passing checks do not wait for these limits.
  timeout: 60_000,
  expect: { timeout: 15_000 },
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: { baseURL: `http://localhost:${port}${base}`, trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    // 320px is the narrowest width WCAG 2.1 asks pages to reflow to.
    { name: 'phone', use: { ...devices['Pixel 7'], viewport: { width: 320, height: 720 } } },
  ],
  webServer: {
    command: `npm run preview -- --port ${port} --strictPort`,
    url: `http://localhost:${port}${base}`,
  },
});
