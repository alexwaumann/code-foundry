import { expect, test, type Page } from "@playwright/test";
import { MOCK_TOKEN } from "../playwright.config";
import { mockUrl, resetMock } from "./fixtures";

/**
 * The shot page (src/shot/main.tsx, docs/notes/plugin-surface-shot-page.md) in a real
 * browser against the mock: the third Vite input loads, the stage is the window's width,
 * and the ready mark appears. The controller's waits, failures and replacing are
 * unit-tested in src/shot/controller.test.ts.
 */

const shotPath = (q: string) => `/shot.html?daemon=${encodeURIComponent(mockUrl)}&token=${MOCK_TOKEN}&${q}`;

test.beforeEach(async () => {
  await resetMock();
});

async function openDemo(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 700 });
  await page.goto(shotPath("plugin=hello&surface=demo&scope=thread:s-3"));
  await expect(page.locator("html")).toHaveAttribute("data-shot-ready", /^\d+$/);
}

test("the stage is the window's width and the ready mark carries the full height", async ({ page }) => {
  await openDemo(page, 420);
  const stage = page.getByTestId("shot-stage");
  expect((await stage.boundingBox())?.width).toBe(420);
  await expect(stage.getByTestId("plugin-surface")).toHaveAttribute("data-phase", "live");
  // The demo's overview is taller than the window: the mark is its unrolled height.
  expect(Number(await page.locator("html").getAttribute("data-shot-ready"))).toBeGreaterThan(700);
});
