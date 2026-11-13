// Playwright configuration of the e2e, a11y and visual suites (owner: qa; tests/e2e/README.md). Run from the
// project root after `uv sync` and `npm --prefix src/web run build`:
//
//   npm --prefix tests/e2e ci && npm --prefix tests/e2e exec -- playwright install chromium
//   npm --prefix tests/e2e run e2e                       # all three projects
//   npm --prefix tests/e2e run e2e -- --project=a11y     # one of them
//
// The specs live in tests/e2e, tests/a11y, tests/visual and tests/perf/browser; each test starts its own server (fixtures.ts).
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "..",
  // each test owns a server and real library work runs in its worker processes: keep the machine quiet
  workers: process.env.CI ? 1 : 2,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 120_000,
  expect: {
    timeout: 15_000,
    toHaveScreenshot: { maxDiffPixelRatio: 0.002, animations: "disabled", caret: "hide" },
  },
  // one baseline per snapshot name, no per-platform copies (README "Visual": how the pixels are pinned)
  snapshotPathTemplate: "{testDir}/visual/__screenshots__/{arg}{ext}",
  outputDir: "test-results",
  reporter: [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    viewport: { width: 1400, height: 1000 },
    actionTimeout: 15_000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    locale: "en-US",
    timezoneId: "UTC",
  },
  projects: [
    { name: "e2e", testMatch: "e2e/**/*.spec.ts" },
    { name: "a11y", testMatch: "a11y/**/*.spec.ts" },
    { name: "visual", testMatch: "visual/**/*.spec.ts" },
    // real-browser frame budgets (tests/perf/browser); not run by CI, skipped unless QA_PERF_GL is set
    { name: "perf", testMatch: "perf/browser/**/*.spec.ts" },
  ],
});
