import { defineConfig } from "@playwright/test";
import { workingHoursZone } from "./docs/time.ts";

// Takes the screenshots of the user documentation (apps/docs) from a running cluster: `task docs:screenshots`. No test:
// `task test:e2e` does not run it. Each language gets a Space of its own with people and messages in that language.
const origin = process.env.NACHO_DOCS_ORIGIN ?? process.env.NACHO_E2E_ORIGIN ?? "https://app.nacho.localhost:8443";

const use = {
  baseURL: origin,
  viewport: { width: 1200, height: 760 },
  deviceScaleFactor: 2,
  colorScheme: "dark" as const,
  reducedMotion: "reduce" as const,
  timezoneId: workingHoursZone(),
  launchOptions: {
    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
  },
};

export default defineConfig({
  testDir: "docs",
  outputDir: "test-results/docs",
  fullyParallel: true,
  retries: 0,
  timeout: 60_000,
  reporter: "list",
  use,
  // `--no-deps` takes single pictures again in the Space the last run left behind.
  projects: (["en", "de"] as const).flatMap((language) => {
    const locale = language === "en" ? "en-US" : "de-DE";
    return [
      { name: `${language}-setup`, testMatch: "setup.ts", metadata: { language }, use: { locale }, timeout: 240_000 },
      {
        name: language,
        testMatch: "screenshots.ts",
        dependencies: [`${language}-setup`],
        metadata: { language },
        use: { locale },
      },
    ];
  }),
});
