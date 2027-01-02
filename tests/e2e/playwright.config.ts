import { defineConfig, devices } from "@playwright/test";

// The tests run against the local cluster from `task up`; `task test:e2e` sets the address.
const origin = process.env.NACHO_E2E_ORIGIN ?? "https://app.nacho.localhost:8443";

// Playwright's WebKit calls itself a Mac on Linux too. The application would then wait for ⌘ where the tests press Ctrl.
function safariUserAgent(): string {
  const { userAgent } = devices["Desktop Safari"];
  return process.platform === "linux" ? userAgent.replace(/\(Macintosh[^)]*\)/, "(X11; Linux x86_64)") : userAgent;
}

export default defineConfig({
  testDir: ".",
  outputDir: "test-results",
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
    // The composer's tests once more with the text field with Markdown, which an account can choose instead of the
    // rich-text field (docs/specification.md 3.7, support/composer.ts).
    {
      name: "chromium-markdown",
      use: { ...devices["Desktop Chrome"] },
      metadata: { composer: "markdown" },
      testMatch: [
        "chat.spec.ts",
        "interaction.spec.ts",
        "commands.spec.ts",
        "emoji.spec.ts",
        "scheduled.spec.ts",
        "drafts.spec.ts",
        "files.spec.ts",
        "groups.spec.ts",
        "search.spec.ts",
        "notifications.spec.ts",
        "forwarding.spec.ts",
      ],
    },
    // A phone in portrait, in the engines of Android and iOS (docs/specification.md 3.16).
    { name: "phone-chromium", use: { ...devices["Pixel 7"] }, testMatch: "phone.spec.ts" },
    {
      name: "phone-chromium-markdown",
      use: { ...devices["Pixel 7"] },
      metadata: { composer: "markdown" },
      testMatch: "phone.spec.ts",
    },
    // WebKit hides the caret for Playwright's screenshot with an inline <style>, which the CSP rejects and the guard
    // reports; the trace keeps the pictures of a failure.
    { name: "phone-webkit", use: { ...devices["iPhone 13"], screenshot: "off" }, testMatch: "phone.spec.ts" },
    // Headings, tables and formulas once more in the other engines: each draws formulas and moves the caret in a table in
    // its own way (docs/specification.md 3.7). Without the service worker, which these tests need for nothing: desktop
    // WebKit answers no more under Playwright on macOS once it has taken over the page, and Firefox refuses it without a
    // certificate it knows. Firefox runs in CI alone: Playwright's does not start on every Mac.
    {
      name: "structure-webkit",
      use: { ...devices["Desktop Safari"], userAgent: safariUserAgent(), screenshot: "off", serviceWorkers: "block" },
      testMatch: "rich-text-structure.spec.ts",
    },
    ...(process.env.CI
      ? [
          {
            name: "structure-firefox",
            // It does not read the local certificate authority from the system.
            use: { ...devices["Desktop Firefox"], ignoreHTTPSErrors: true, serviceWorkers: "block" as const },
            testMatch: "rich-text-structure.spec.ts",
          },
        ]
      : []),
  ],
});
