import { defineConfig, devices } from "@playwright/test";

// E2E against an already running stack (gateway + services + `next start`): `pnpm --filter web-frontend e2e`.
// Not part of `pnpm test`. Test data: `pnpm --filter web-frontend e2e:cleanup` afterwards (see the spec's header).
export default defineConfig({
  testDir: "e2e",
  testMatch: "**/*.e2e.ts",
  outputDir: "e2e/.results",
  timeout: 120_000,
  expect: { timeout: 20_000 },
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    locale: "fr-FR",
    timezoneId: "Africa/Douala",
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
