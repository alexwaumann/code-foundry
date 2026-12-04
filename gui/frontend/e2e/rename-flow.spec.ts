import { expect, test, type Page } from "@playwright/test";
import { invocations, mockPost, openApp, resetMock, row } from "./fixtures";
import { openHeaderMenu } from "./shell-threads";

/**
 * The sidebar rename where only a browser shows it (docs/notes/rename-flow.md): the list's real
 * scrolling to an off-screen row, and the keyboard staying in the field while the thread opens.
 * Which section opens, the palette's prompt for a thread with no row, the typed text across a
 * section move and the end of a rename whose field went away: src/stores/sidebarRename.test.ts,
 * src/components/sidebar/shell/ShellSidebarList.test.tsx, src/components/sidebar/SidebarRow.test.tsx.
 */

test.beforeEach(async () => {
  await resetMock();
});

/** Two frames: a focus request made as the opened tab is drawn has been served. */
async function frames(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            r();
          });
        })));
}

/** s-3 opens with its prompt focused, among 150 more threads, and the list scrolls to its far end: s-3's row is not drawn. */
async function openScrolledAway(page: Page): Promise<void> {
  await mockPost("threads?project=repo-cf&count=150&status=idle&prefix=Job");
  await openApp(page);
  await expect.poll(async () => ((await mockPost("thread/focus?id=s-3")) as { delivered: number }).delivered).toBeGreaterThan(0);
  await expect(page.locator('[data-testid="thread-pane"][data-thread-id="s-3"]')).toBeVisible();
  await expect(page.locator('[data-testid="thread-composer"] [data-testid="composer-input"]:focus')).toHaveCount(1);
  const main = page.getByTestId("sidebar-main");
  await expect
    .poll(() =>
      main.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
        return Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop) < 1;
      }),
    )
    .toBe(true);
  await expect(row(page, "s:s-3")).toHaveCount(0);
}

test("cmd+R on the open thread scrolled out of the list: the list scrolls to its row and the field takes the keyboard; cmd+1 works after Escape", async ({ page }) => {
  await openScrolledAway(page);
  const main = page.getByTestId("sidebar-main");
  const key = "s:s-3";

  await page.keyboard.press("Meta+r");
  const input = row(page, key).getByTestId("rename-input");
  await expect(input).toBeFocused();
  const inView = async () => {
    const [box, list] = await Promise.all([input.boundingBox(), main.boundingBox()]);
    return box !== null && list !== null && box.y >= list.y && box.y + box.height <= list.y + list.height;
  };
  await expect.poll(inView).toBe(true);

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("rename-input")).toHaveCount(0);
  await main.evaluate((el) => {
    el.scrollTop = 0;
  });
  // cmd+1 (off while a rename is on) jumps to the list's first thread.
  const first = main.locator('[data-row-kind="thread"]').first();
  await expect(first).toBeVisible();
  const firstKey = (await first.getAttribute("data-row-key")) ?? "";
  expect(firstKey).not.toBe(key);
  await page.keyboard.press("Meta+1");
  await expect(page.locator(`[data-testid="thread-pane"][data-thread-id="${firstKey.slice(2)}"]`)).toBeVisible();
});

test("F2 or a double click on a row that is not open: the field keeps the keyboard after the thread's tab is drawn", async ({ page }) => {
  await openApp(page);
  const target = row(page, "s:s-3");
  await expect(target).toHaveAttribute("aria-selected", "false");
  await page.getByTestId("thread-list").focus();
  for (let i = 0; i < 20 && (await target.getAttribute("data-cursor")) !== "true"; i++) await page.keyboard.press("ArrowDown");
  await expect(target).toHaveAttribute("data-cursor", "true");

  await page.keyboard.press("F2");
  const input = target.getByTestId("rename-input");
  await expect(input).toBeFocused();
  await expect(page.locator('[data-testid="thread-pane"][data-thread-id="s-3"]')).toBeVisible();
  await frames(page);
  await expect(input).toBeFocused();
  await input.fill("Resize race, take two");
  await page.keyboard.press("Enter");
  await expect(target.getByTestId("thread-name")).toHaveText("Resize race, take two");

  // A double click on another closed row: its first click opens the thread, the second renames.
  const other = row(page, "s:s-4");
  await expect(other).toHaveAttribute("aria-selected", "false");
  await other.dblclick();
  const field = other.getByTestId("rename-input");
  await expect(field).toBeFocused();
  await expect(page.locator('[data-testid="thread-pane"][data-thread-id="s-4"]')).toBeVisible();
  await frames(page);
  await expect(field).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("rename-input")).toHaveCount(0);
});

test("Rename from a child thread's header menu: the palette's name prompt keeps the keyboard after the menu closes, and renames that thread", async ({ page }) => {
  await mockPost("lineage");
  await openApp(page);
  await expect.poll(async () => ((await mockPost("thread/focus?id=s-l-child")) as { delivered: number }).delivered).toBeGreaterThan(0);
  await expect(page.locator('[data-testid="thread-pane"][data-thread-id="s-l-child"]')).toBeVisible();
  const menu = await openHeaderMenu(page);
  await menu.getByTestId("menu-rename").click();
  const input = page.getByTestId("palette").locator("input").first();
  await expect(input).toBeFocused();
  await frames(page);
  await expect(input).toBeFocused();
  await page.keyboard.type("Child renamed");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await invocations()).at(-1)).toMatchObject({ name: "thread.rename", args: { name: "Child renamed" }, context: { activeThreadId: "s-l-child" } });
});

/** SHOTS=<dir>: the PR's screenshots, WebKit, 1280x800, dark and light: cmd+R on the open thread scrolled out of the list, then typing. */
for (const scheme of ["dark", "light"] as const) {
  test.describe(`screenshots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2 });
    test("rename on a row scrolled out of the list", async ({ page }, info) => {
      const shots = process.env.SHOTS;
      test.skip(!shots || info.project.name !== "webkit", "SHOTS=<dir> with WebKit only");
      await openScrolledAway(page);
      await page.keyboard.press("Meta+r");
      await frames(page);
      await frames(page);
      await page.keyboard.type("Resize race");
      await frames(page);
      await page.screenshot({ path: `${shots ?? ""}/rename-offscreen-${process.env.SHOTS_TAG ?? "after"}-${scheme}.png` });
    });
  });
}
