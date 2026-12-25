import { expect, test } from "@playwright/test";
import { invocations, invoked, openApp, resetMock } from "./fixtures";
import { openHeaderMenu, openRowThread } from "./shell-threads";

test.beforeEach(async () => {
  await resetMock();
});

// "sidebar new-thread button opens the project picker, then the composer", shortened. The button enabled with nothing selected: src/components/command/CommandButton.test.tsx; No project
// highlighted first and a search's top hit: src/components/compose/ProjectPicker.test.tsx; thread.new's
// args and context: src/lib/compose.test.ts. This keeps the flow through the real editor to the new thread.
test("sidebar new-thread button: the project picker, then typing in the composer starts the thread", async ({ page }) => {
  await openApp(page);
  // s-2 waits on the user: its row's first line opens it (the title opens its Needs-you popup).
  await openRowThread(page, "s-2");
  await page.getByTestId("sidebar-new-thread").click();
  const palette = page.getByTestId("palette");
  await expect(palette).toHaveAttribute("data-mode", "projects");
  await page.keyboard.type("ghostty");
  await page.keyboard.press("Enter");
  await expect(palette).toHaveCount(0);
  await expect(page.getByTestId("composer-project-name")).toHaveText("ghostty-playground");
  await expect(page.getByTestId("composer-input")).toBeFocused();
  await page.keyboard.type("Port the renderer");
  await page.keyboard.press("Enter");

  expect((await invoked("thread.new")).args).toMatchObject({ project: "repo-gp", prompt: "Port the renderer" });
  const created = page.locator('[data-row-kind="thread"][aria-selected="true"]');
  await expect(created).toHaveAttribute("data-row-key", /^s:s-[0-9a-f]{12}$/);
  await expect(page.getByTestId("thread-pane")).toBeVisible();
});

// "status row buttons toggle settings, open help and the palette": src/components/sidebar/SidebarStatus.test.tsx;
// the click on the gear under the sheet's backdrop is e2e/settings-sheet.spec.ts's.

// "thread pane header: the title's menu renames; the crumb is not a button; no Close; fork is palette-only",
// shortened. The shell header's chip and its one menu: src/components/shell/linkedTabs.test.tsx.
test("thread pane header: the title's menu renames in the sidebar; fork is palette-only", async ({ page }) => {
  await openApp(page);
  await openRowThread(page, "s-1");
  // The header's one menu: Rename, presented inline in the sidebar, as from the palette.
  const menu = await openHeaderMenu(page);
  await menu.getByTestId("menu-rename").click();
  await expect(page.getByTestId("rename-input")).toBeFocused();
  await page.keyboard.press("Escape");

  // Fork stays in the palette: it runs with the thread's context and the daemon selects the fork.
  await page.keyboard.press("Meta+k");
  await page.keyboard.type("Fork Thread");
  await page.getByTestId("palette").locator('[data-command="thread.fork"]').click();
  // The fork's tab opening after it (thread.open) may come last.
  const fork = async () => (await invocations()).find((i) => i.name === "thread.fork");
  await expect.poll(async () => (await fork())?.context?.activeThreadId).toBe("s-1");
  await expect(page.locator('[data-row-kind="thread"][aria-selected="true"]')).toHaveAttribute("data-row-key", /^s:s-[0-9a-f]{12}$/);
});

test("plugins that arrive while the pointer is on an item of the menu do not move it: they are there the next time", async ({ page }) => {
  await openApp(page);
  await openRowThread(page, "s-1");
  // Every answer is held, and let go together: a development build asks twice (StrictMode opens
  // the menu, closes it and opens it again), and the first answer must wait as well.
  const isMenu = (r: { postData(): string | null }) => (r.postData() ?? "").includes("command.list");
  let sent = 0;
  let finished = 0;
  page.on("request", (r) => {
    if (isMenu(r)) sent++;
  });
  page.on("requestfinished", (r) => {
    if (isMenu(r)) finished++;
  });
  const held: (() => void)[] = [];
  let released = false;
  await page.route("**/*CommandService/Invoke*", async (route) => {
    if (!isMenu(route.request())) return route.fallback();
    if (!released) await new Promise<void>((go) => held.push(go));
    await route.continue();
  });
  const menu = await openHeaderMenu(page);
  await expect.poll(() => held.length).toBeGreaterThan(0);
  const rename = menu.getByTestId("menu-rename");
  await rename.hover();
  const before = await rename.boundingBox();
  await page.mouse.down();
  released = true;
  for (const go of held) go();
  await expect.poll(() => finished).toBe(sent);
  // Two frames: an answer that was drawn would have moved the item by now.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  expect(await rename.boundingBox()).toEqual(before);
  await page.mouse.up();
  await expect(page.getByTestId("rename-input")).toBeFocused();
  // Reopened while it fades out, it is still the same menu.
  await expect(menu).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect((await openHeaderMenu(page)).getByTestId("menu-plugins")).toBeVisible();
});

test("the pointer leaving the header menu's Rename while the menu fades out leaves the rename its keyboard", async ({ page }) => {
  await openApp(page);
  // The fade (70 ms) lasts long enough for the pointer to leave within it, every time.
  await page.addStyleTag({ content: '.cf-menu-fade[data-state="closed"] { animation-duration: 500ms !important; }' });
  await openRowThread(page, "s-1");
  const menu = await openHeaderMenu(page);
  await menu.getByTestId("menu-rename").click();
  await page.mouse.move(700, 600);
  await expect(menu).toHaveCount(0);
  await expect(page.getByTestId("rename-input")).toBeFocused();
});
