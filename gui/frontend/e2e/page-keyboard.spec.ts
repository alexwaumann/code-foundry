import { expect, test, type Page } from "@playwright/test";
import { devPlugin } from "./devPlugin";
import { CF, invokeAs, mockPost, openApp, resetMock, row, threadPrompt } from "./fixtures";
import { nativePages } from "./page-port";

/**
 * A plugin's page takes the keyboard when the user goes to its tab, as the view it stands for does, for what only a
 * browser shows: a real focus event in the page's own document, its keys at once, and the app's chords from there.
 * When it is asked to and when not is src/components/page/NativePage.keyboard.test.tsx's and the shell's tests'.
 */
const manifest = JSON.stringify({
  name: "keys", displayName: "Keys", version: "0.1.0", protocol: 2,
  surfaces: [{ id: "main", title: "Page", scope: "file", provides: "file", entry: "ui/index.html" }],
});

// What the page heard: its window's focus events, and the keys typed in it.
const PAGE = `<p>Rows</p><script>
  window.focuses = 0;
  window.heard = [];
  addEventListener("focus", () => { focuses++; });
  addEventListener("keydown", (e) => { if (!e.metaKey && !e.ctrlKey) heard.push(e.key); });
</script>`;

const viewer = (page: Page) => page.frameLocator('[data-testid="native-page"]:not([style*="width: 0px"])');
const heard = (page: Page) => viewer(page).locator("body").evaluate(() => ({ focuses: (window as unknown as { focuses: number }).focuses, keys: (window as unknown as { heard: string[] }).heard.join("") }));
const fileTab = (page: Page) => page.locator('[data-testid="shell-tab"][data-kind="file"]').getByRole("tab");

/** Thread s-r1 selected, its prompt with the keyboard, and the thread opening a file in the plugin's page without the user's focus. */
async function opened(page: Page) {
  await mockPost("thread?state=idle");
  await devPlugin("/Users/dev/src/keys", { "ui/index.html": PAGE, "plugin.json": manifest });
  await mockPost("settings/external?plugins.file_view=plugin.keys.main");
  await nativePages(page, { "ui/index.html": PAGE, "plugin.json": manifest });
  await openApp(page);
  await row(page, "s:s-r1").click();
  await expect(threadPrompt(page)).toBeFocused();
  expect(await invokeAs("s-r1", "file.open", { path: `${CF}/src/app.ts` })).toMatchObject({ ok: true });
  await expect(page.locator('[data-native-page="ready"]')).toHaveCount(1);
}

test.beforeEach(async () => { await resetMock(); });

test("a page a thread opened leaves the keyboard in the prompt; a click on its tab gives it the keyboard, its keys at once", async ({ page }) => {
  await opened(page);
  await expect(threadPrompt(page)).toBeFocused();
  expect(await heard(page)).toEqual({ focuses: 0, keys: "" });

  await fileTab(page).click();
  await expect.poll(async () => (await heard(page)).focuses).toBeGreaterThan(0);
  await page.keyboard.press("j");
  await page.keyboard.press("ArrowDown");
  await expect.poll(async () => (await heard(page)).keys).toBe("jArrowDown");
  await expect(threadPrompt(page)).not.toBeFocused();

  // The app's chords, as after a click in the page: the palette, and the keyboard back in the page after it.
  await page.keyboard.press("Meta+k");
  await expect(page.getByTestId("palette")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("palette")).toBeHidden();
  await page.keyboard.press("k");
  await expect.poll(async () => (await heard(page)).keys).toBe("jArrowDownk");
  // ⌘F: the app's bar over the page.
  await page.keyboard.press("Meta+f");
  await expect(page.getByTestId("page-find-input")).toBeFocused();
});

test("moving to the page's pane by key gives it the keyboard; a click in the prompt takes it back", async ({ page }) => {
  await opened(page);
  const x = async (inside: string) => (await page.getByTestId("shell-pane").filter({ has: page.locator(inside) }).boundingBox())?.x ?? 0;
  const side = (await x('[data-testid="plugin-document"]')) > (await x('[data-testid="thread-composer"]')) ? "ArrowRight" : "ArrowLeft";
  const back = side === "ArrowRight" ? "ArrowLeft" : "ArrowRight";

  await page.keyboard.press(`Control+Meta+${side}`);
  await expect.poll(async () => (await heard(page)).focuses).toBe(1);
  await page.keyboard.press("j");
  await expect.poll(async () => (await heard(page)).keys).toBe("j");

  // From the page, the pane keys are the app's: back to the thread, whose prompt takes the keyboard.
  await page.keyboard.press(`Control+Meta+${back}`);
  await expect(threadPrompt(page)).toBeFocused();
  await page.keyboard.type("x");
  expect((await heard(page)).keys).toBe("j");
  await page.keyboard.press(`Control+Meta+${side}`);
  await expect.poll(async () => (await heard(page)).focuses).toBe(2);
  await page.keyboard.press("k");
  await expect.poll(async () => (await heard(page)).keys).toBe("jk");
});
