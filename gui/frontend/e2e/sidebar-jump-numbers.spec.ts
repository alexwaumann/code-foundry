import { expect, test, type Locator, type Page } from "@playwright/test";
import { mockPost, openApp, resetMock } from "./fixtures";

/**
 * cmd+1..9's numbers while cmd is held (docs/notes/sidebar-jump-numbers.md), what only a browser
 * shows: real key events held past the wait, the tile at a row's right (8px in) centred on the
 * whole row, line 1's right slot hidden in place and nothing on the row moving, and on the rail the
 * tile centred where the icon was. When cmd counts as held, which row gets which number and what is
 * suppressed are vitest's (keys/jumpHold.test.ts, components/sidebar/jumpHints.test.tsx,
 * lib/jumpOrder.test.ts). SHOTS=<dir> for the PR's screenshots (WebKit, dark and light).
 */

test.beforeEach(async () => {
  await resetMock();
  await mockPost("status-kinds");
});

const hints = (page: Page) => page.getByTestId("jump-hint");
const box = async (l: Locator) => {
  const b = await l.boundingBox();
  if (!b) throw new Error("no box");
  return b;
};
const visibility = (l: Locator) => l.evaluate((e) => getComputedStyle(e).visibility);

/** Holds cmd alone until the numbers show (the wait is the hold's, keys/jumpHold.ts). */
async function holdCmd(page: Page): Promise<void> {
  await page.keyboard.down("Meta");
  await expect(hints(page).first()).toBeVisible();
}

test("held cmd: each number at its row's right, centred on the row, line 1's right slot hidden in place and nothing moved", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openApp(page);
  await page.mouse.move(900, 600);
  const main = page.getByTestId("sidebar-main");
  const needs = main.locator('[data-row-kind="thread"][data-section="needs"]').first();
  const active = main.locator('[data-row-kind="thread"]:not([data-section="needs"])').first();
  const slots = { needs: needs.getByTestId("row-ask").locator(".."), active: active.getByTestId("row-hover-slot") };
  const before = {
    needs: { row: await box(needs), name: await box(needs.getByTestId("thread-name")), slot: await box(slots.needs) },
    active: { row: await box(active), name: await box(active.getByTestId("thread-name")), slot: await box(slots.active) },
  };

  await holdCmd(page);
  for (const which of ["needs", "active"] as const) {
    const row = which === "needs" ? needs : active;
    const tile = await box(row.getByTestId("jump-hint"));
    const was = before[which];
    expect(tile.width).toBe(22);
    expect(tile.height).toBe(22);
    expect(was.row.x + was.row.width - (tile.x + tile.width)).toBeCloseTo(8, 0);
    expect(tile.y + tile.height / 2).toBeCloseTo(was.row.y + was.row.height / 2, 0);
    expect(await box(row)).toEqual(was.row);
    expect(await box(row.getByTestId("thread-name"))).toEqual(was.name);
    expect(await box(slots[which])).toEqual(was.slot);
    expect(await visibility(slots[which])).toBe("hidden");
  }

  await page.keyboard.up("Meta");
  await expect(hints(page)).toHaveCount(0);
  expect(await visibility(slots.active)).toBe("visible");
});

test("held cmd on the rail: the number centred in the icon's tile, the icon hidden in place", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openApp(page);
  await page.getByTestId("top-bar-sidebar-toggle").click();
  await expect(page.getByTestId("sidebar-rail")).toBeVisible();
  await page.mouse.move(900, 600);
  const icon = page.getByTestId("rail-active").getByTestId("rail-row").first();
  const glyph = icon.getByTestId("rail-row-icon");
  const was = await box(icon);

  await holdCmd(page);
  const tile = await box(icon.getByTestId("jump-hint"));
  expect(tile.x + tile.width / 2).toBeCloseTo(was.x + was.width / 2, 0);
  expect(tile.y + tile.height / 2).toBeCloseTo(was.y + was.height / 2, 0);
  expect(await box(icon)).toEqual(was);
  expect(await visibility(glyph)).toBe("hidden");
  await page.keyboard.up("Meta");
  await expect(hints(page)).toHaveCount(0);
  expect(await visibility(glyph)).toBe("visible");
});

/** SHOTS=<dir>: the expanded sidebar and the rail at rest and with cmd held, dark and light. */
for (const scheme of ["dark", "light"] as const) {
  test(`jump numbers screenshots (${scheme})`, async ({ page }, info) => {
    const shots = process.env.SHOTS;
    test.skip(!shots || info.project.name !== "webkit", "SHOTS=<dir> with WebKit only");
    const at = (name: string) => `${shots ?? ""}/jump-${name}${scheme === "light" ? "-light" : ""}.png`;
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width: 1280, height: 1100 });
    await openApp(page);
    await page.locator('[data-row-key="s:s-3"]').click();
    // The list's top, so the first numbers are in the shot (the click scrolled its row into view).
    await page.getByTestId("sidebar-main").evaluate((e) => {
      e.scrollTop = 0;
    });
    await page.mouse.move(900, 600);
    const sidebar = await box(page.getByTestId("sidebar"));
    const shoot = (name: string, width: number) => page.screenshot({ path: at(name), clip: { x: 0, y: 0, width, height: 1100 } });
    await shoot("expanded-rest", sidebar.width);
    await holdCmd(page);
    await shoot("expanded-held", sidebar.width);
    await page.keyboard.up("Meta");
    await page.getByTestId("top-bar-sidebar-toggle").click();
    await expect(page.getByTestId("sidebar-rail")).toBeVisible();
    await page.mouse.move(900, 600);
    await shoot("rail-rest", 120);
    await holdCmd(page);
    await shoot("rail-held", 120);
    await page.keyboard.up("Meta");
  });
}
