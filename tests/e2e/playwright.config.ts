import { defineConfig, devices } from "@playwright/test";

// The tests run against the local cluster from `task up`; `task test:e2e` sets the address.
const origin = process.env.NACHO_E2E_ORIGIN ?? "https://app.nacho.localhost:8443";

export default defineConfig({
  testDir: ".",
  outputDir: "test-results",
  globalSetup: "./support/global-setup.ts",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  // A failure is an error, not a reason for a second attempt.
  retries: 0,
  timeout: 60_000,
  reporter: process.env.CI ? [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]] : "list",
  use: {
    baseURL: origin,
    locale: "de-DE",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] }, testIgnore: "phone.spec.ts" },
    // A phone in portrait, in the engines of Android and iOS (docs/specification.md 3.16).
    { name: "phone-chromium", use: { ...devices["Pixel 7"] }, testMatch: "phone.spec.ts" },
    // WebKit hides the caret for Playwright's screenshot with an inline <style>, which the CSP rejects and the guard
    // reports; the trace keeps the pictures of a failure.
    { name: "phone-webkit", use: { ...devices["iPhone 13"], screenshot: "off" }, testMatch: "phone.spec.ts" },
  ],
});
