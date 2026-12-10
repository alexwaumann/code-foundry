import { expect, test, type Page } from "@playwright/test";
import { openHelloDemo, pluginActs, resetMock } from "./fixtures";
import { fullScreenSurface, setSurfaceWidth } from "./shell-surfaces";

/**
 * Plugin tables in a real browser (docs/notes/plugin-table.md) against the mock's hello
 * demo (the Runs tab's Builds table): in a pane the side panel's width the least important
 * columns are gone and no cell reaches past the table's edge, the header lines up with the
 * cells, the pane full screen brings every column and the Rerun buttons back, and a header click
 * comes back from the plugin sorted. Which columns show at which width, the sort acts, the
 * groups and the menus: src/components/plugin/table.test.ts and tablenode.test.tsx.
 */

const surface = (page: Page) => page.getByTestId("plugin-surface");
const builds = (page: Page) => surface(page).locator('[data-testid="plugin-table"][data-key="builds"]');
const box = (page: Page) => builds(page).getByTestId("plugin-table-box");

/** Thread s-3 open, the hello demo's Runs tab beside it, the Builds table in view. */
async function openRuns(page: Page): Promise<void> {
  await openHelloDemo(page);
  await surface(page).getByRole("tab", { name: "Runs" }).click();
  await builds(page).scrollIntoViewIfNeeded();
}

/** The table's right edge, and every shown cell's and header's box (x, right) in the first rows. */
async function geometry(page: Page) {
  return box(page).evaluate((el) => {
    const right = el.getBoundingClientRect().right;
    const head = [...(el.firstElementChild?.querySelectorAll<HTMLElement>("[data-col]") ?? [])].map((h) => ({ col: h.dataset.col ?? "", x: h.getBoundingClientRect().x, right: h.getBoundingClientRect().right }));
    const cells = [...el.querySelectorAll<HTMLElement>('[data-testid="plugin-table-row"] [data-col]')].slice(0, 40).map((c) => ({ col: c.dataset.col ?? "", x: c.getBoundingClientRect().x, right: c.getBoundingClientRect().right }));
    const overflow = [...el.querySelectorAll<HTMLElement>('[data-testid="plugin-table-row"] *')].filter((c) => c.getBoundingClientRect().right > right + 0.5).length;
    return { right, head, cells, overflow };
  });
}

test.beforeEach(async () => {
  await resetMock();
});

test("a narrow pane drops columns without overflow; full screen, every column and the buttons; the header lines up with the cells", async ({ page }) => {
  await openRuns(page);
  await setSurfaceWidth(page, "plugin-surface", 420);
  await expect(box(page)).toHaveAttribute("data-columns", "b-num,b-branch,b-dur,b-age");
  await expect(box(page)).toHaveAttribute("data-folded", "true");
  let g = await geometry(page);
  expect(g.overflow).toBe(0);
  for (const c of g.cells) {
    const h = g.head.find((x) => x.col === c.col);
    expect(h && Math.abs(h.x - c.x) <= 1).toBe(true);
  }

  await fullScreenSurface(page, "plugin-surface");
  await expect(box(page)).toHaveAttribute("data-columns", "b-num,b-status,b-branch,b-cause,b-by,b-dur,b-age");
  await expect(box(page)).not.toHaveAttribute("data-folded");
  await expect(builds(page).locator('[data-testid="plugin-table-row"][data-key="b-1285"]').getByTestId("plugin-button")).toHaveText("Rerun");
  g = await geometry(page);
  expect(g.overflow).toBe(0);
  for (const c of g.cells) {
    const h = g.head.find((x) => x.col === c.col);
    // An end-aligned column lines up on its right edge.
    expect(h && (Math.abs(h.x - c.x) <= 1 || Math.abs(h.right - c.right) <= 1)).toBe(true);
  }
});

test("a header click comes back from the plugin sorted, its arrow on the column", async ({ page }) => {
  await openRuns(page);
  const first = () => builds(page).getByTestId("plugin-table-row").first();
  await expect(first()).toHaveAttribute("data-key", "b-1288");
  await builds(page).getByRole("button", { name: "Sort by Duration" }).click();
  await expect(first()).toHaveAttribute("data-key", "b-1285");
  await expect(builds(page).getByRole("button", { name: "Duration, sorted descending" })).toBeVisible();
  await expect.poll(async () => (await pluginActs()).some((a) => a.includes(" b-dur ") && a.includes("value=desc"))).toBe(true);
});
