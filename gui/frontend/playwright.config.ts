import { defineConfig, devices } from "@playwright/test";

/**
 * e2e against the mock daemon. Ports differ from `bun run mock` / `wails3 dev` defaults so
 * a running dev setup does not interfere.
 *
 * Every worker drives its own mock daemon: the mock is one world per process, and specs
 * reset it in beforeEach, so workers cannot share one. The runner starts E2E_WORKERS mocks
 * on E2E_MOCK_PORT, +1, +2, … and a worker talks to the one at its parallel index (set by
 * Playwright in the worker process; unset in the runner, which never calls the mock). Vite
 * is stateless and shared. E2E_MOCK_PORT / E2E_VITE_PORT move the ports (e.g. two worktrees
 * running e2e at once: leave E2E_WORKERS ports of room). `--workers` on the command line
 * must not exceed E2E_WORKERS: there is no mock for the extra workers. See e2e/fixtures.ts.
 *
 * The app is a bundled development build served by `vite preview`, rebuilt each run (about a
 * second). Specs reach its stores through `__cfModule("/src/stores/….ts")` (src/devModules.ts),
 * never `import("/src/…")`, which only the dev server answers.
 */
export const WORKERS = Number(process.env.E2E_WORKERS ?? 4);
const MOCK_PORT_BASE = Number(process.env.E2E_MOCK_PORT ?? 7799);
export const MOCK_PORT = MOCK_PORT_BASE + Number(process.env.TEST_PARALLEL_INDEX ?? 0);
export const MOCK_TOKEN = "e2e-token";
export const VITE_PORT = Number(process.env.E2E_VITE_PORT ?? 9255);
/** Where the e2e build of the app goes (gitignored); rebuilt on every run. E2E_DIST moves it (two runs at once in one checkout). */
const E2E_DIST = process.env.E2E_DIST ?? "dist-e2e";

export default defineConfig({
  testDir: "e2e",
  // e2e/live.spec.ts drives a real daemon: playwright.live.config.ts (bun run e2e:live).
  testIgnore: /live(-[a-z]+)?\.spec\.ts$/,
  // What a mock threw after its worker's last test fails the run (mock/faults.ts).
  globalTeardown: "./e2e/teardown.ts",
  timeout: 20_000,
  expect: { timeout: 5_000 },
  // Files run in parallel across workers; the tests of one file stay in order on one worker
  // (a file's tests share its mock and may build on the previous test's view).
  workers: WORKERS,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? "line" : [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${String(VITE_PORT)}`,
    viewport: { width: 1280, height: 800 },
    colorScheme: "dark",
    // No screenshots in the trace: the film of every test holds macOS window surfaces until the
    // browser closes, and the whole suite's took the display server down.
    trace: { mode: "retain-on-failure", screenshots: false, snapshots: true, sources: true },
  },
  // WebKit only: it is what WKWebView (the Wails window) runs, and the app runs nowhere
  // else. A Chromium pass used to double the run and was the flakier of the two.
  projects: [{ name: "webkit", use: { ...devices["Desktop Safari"], viewport: { width: 1280, height: 800 } } }],
  webServer: [
    ...Array.from({ length: WORKERS }, (_, i) => ({
      command: "./node_modules/.bin/tsx mock/server.ts",
      // The app's origin is the one the mock lets call its API, as a dev daemon's CODE_FOUNDRY_DEV_ORIGINS.
      env: { MOCK_PORT: String(MOCK_PORT_BASE + i), MOCK_TOKEN, MOCK_DEV_ORIGINS: String(VITE_PORT) },
      url: `http://127.0.0.1:${String(MOCK_PORT_BASE + i)}/__mock/invocations`,
      reuseExistingServer: false,
      stdout: "ignore" as const,
    })),
    {
      // A bundled development build, not the dev server: the dev server sends the app as
      // ~780 module requests per page load and every test loads it fresh, which cost about a
      // second a test. NODE_ENV=development keeps import.meta.env.DEV (the ?daemon= override,
      // window.__cfModule) and React's dev build.
      command: `./node_modules/.bin/vite build --mode development --outDir ${E2E_DIST} --emptyOutDir --logLevel warn && ./node_modules/.bin/vite preview --mode development --outDir ${E2E_DIST} --host 127.0.0.1 --port ${String(VITE_PORT)} --strictPort`,
      env: { NODE_ENV: "development" },
      url: `http://127.0.0.1:${String(VITE_PORT)}`,
      reuseExistingServer: false,
      stdout: "ignore",
    },
  ],
});
