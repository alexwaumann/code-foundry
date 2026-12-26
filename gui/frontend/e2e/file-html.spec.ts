import { expect, test, type Page } from "@playwright/test";
import { bundledPlugin, devPlugin } from "./devPlugin";
import { CF, invokeAs, mockPost, openApp, resetMock, row, SHOWN_PAGE } from "./fixtures";
import { nativePages } from "./page-port";

/**
 * An HTML file in a File tab: shown Rendered, it is the app's own page whatever view is chosen for
 * File tabs, and its Source is that view's, which edits it, or the app's own viewer's. The look is
 * the tab's, which file.open's look changes in place. Which tab goes to which body:
 * src/components/files/FileView.test.tsx; the page itself: page-*.spec.ts.
 */
const FILE = `${CF}/out/page.html`;
const rendered = (page: Page) => page.frameLocator('[data-testid="file-html-frame"]');
const viewer = (page: Page) => page.frameLocator(SHOWN_PAGE);

test.beforeEach(async () => {
  await resetMock();
  await mockPost("thread?state=idle"); // s-r1, in the project
  await mockPost(`fs/write?path=${encodeURIComponent(FILE)}&text=${encodeURIComponent("<h1>Hello</h1>\n")}`);
});

test("with no view chosen, Source is the app's viewer, whose switch goes back to Rendered in the same tab", async ({ page }) => {
  await openApp(page);
  await row(page, "s:s-r1").click();
  expect(await invokeAs("s-r1", "file.open", { path: FILE })).toMatchObject({ ok: true });
  await expect(rendered(page).getByRole("heading", { name: "Hello" })).toBeVisible();
  await page.getByTestId("file-mode-source").click();
  await expect(page.getByTestId("file-tab")).toHaveAttribute("data-mode", "source");
  await expect(page.getByTestId("file-html-frame")).toHaveCount(0);
  await page.getByTestId("file-mode-rendered").click();
  await expect(rendered(page).getByRole("heading", { name: "Hello" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "page.html" })).toHaveCount(1);
});

test.describe("with the bundled viewer chosen", () => {
  test.beforeEach(async () => {
    await devPlugin("/Users/dev/src/file-viewer", bundledPlugin("file-viewer"));
    await mockPost("settings/external?plugins.file_view=plugin.file-viewer.file");
  });

  test("Rendered is the app's page, and Source hands the tab to the viewer", async ({ page }) => {
    await nativePages(page);
    await openApp(page);
    await row(page, "s:s-r1").click();
    expect(await invokeAs("s-r1", "file.open", { path: FILE })).toMatchObject({ ok: true });
    await expect(rendered(page).getByRole("heading", { name: "Hello" })).toBeVisible();
    await expect(page.getByTestId("file-html-footer")).toBeVisible();
    await expect(page.locator(SHOWN_PAGE)).toHaveCount(0);

    await page.getByTestId("file-mode-source").click();
    await expect(viewer(page).locator('[data-content] [data-line="1"]')).toHaveText("<h1>Hello</h1>");
    await expect(page.getByTestId("file-html-frame")).toHaveCount(0);
  });

  test("a thread's request to edit an HTML file goes to the viewer, which edits it", async ({ page }) => {
    await nativePages(page);
    await openApp(page);
    await row(page, "s:s-r1").click();
    expect(await invokeAs("s-r1", "file.open", { path: FILE, edit: "true", note: "Say hello to the world" })).toMatchObject({ ok: true });
    await expect(viewer(page).locator(".request")).toContainText("Say hello to the world");
    await expect(viewer(page).locator('[data-content][contenteditable="true"] [data-line="1"]')).toHaveText("<h1>Hello</h1>");
    await expect(page.getByTestId("file-html-frame")).toHaveCount(0);
  });

  test("Rendered in the viewer's switch shows the app's page in the same tab", async ({ page }) => {
    await nativePages(page);
    await openApp(page);
    await row(page, "s:s-r1").click();
    expect(await invokeAs("s-r1", "file.open", { path: FILE, look: "source" })).toMatchObject({ ok: true });
    await expect(viewer(page).locator('[data-content] [data-line="1"]')).toHaveText("<h1>Hello</h1>");
    await viewer(page).getByRole("radio", { name: "Rendered" }).click();
    await expect(rendered(page).getByRole("heading", { name: "Hello" })).toBeVisible();
    await expect(page.locator(SHOWN_PAGE)).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "page.html" })).toHaveCount(1);
  });

  test("file.open with look rendered shows the page over text Code Foundry holds, and Source shows that text again", async ({ page }) => {
    // Held before the window starts, which reads what the daemon holds then.
    await mockPost(`unsaved?path=${encodeURIComponent(FILE)}&text=${encodeURIComponent("<h1>Held</h1>\n")}`);
    await nativePages(page);
    await openApp(page);
    await row(page, "s:s-r1").click();
    expect(await invokeAs("s-r1", "file.open", { path: FILE })).toMatchObject({ ok: true });
    const typed = viewer(page).locator('[data-content][contenteditable="true"] [data-line="1"]');
    await expect(typed).toHaveText("<h1>Held</h1>");
    expect(await invokeAs("s-r1", "file.open", { path: FILE, look: "rendered" })).toMatchObject({ ok: true });
    await expect(rendered(page).getByRole("heading", { name: "Hello" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "page.html" }).getByTestId("tab-unsaved")).toBeVisible();
    await page.getByTestId("file-mode-source").click();
    await expect(typed).toHaveText("<h1>Held</h1>");
    await expect(page.getByRole("tab", { name: "page.html" })).toHaveCount(1);
  });

  test("the pencil hands the tab to the viewer with its editor on", async ({ page }) => {
    await nativePages(page);
    await openApp(page);
    await row(page, "s:s-r1").click();
    expect(await invokeAs("s-r1", "file.open", { path: FILE })).toMatchObject({ ok: true });
    await expect(rendered(page).getByRole("heading", { name: "Hello" })).toBeVisible();
    await page.getByTestId("file-edit").click();
    await expect(viewer(page).locator('[data-content][contenteditable="true"] [data-line="1"]')).toHaveText("<h1>Hello</h1>");
    await expect(page.getByTestId("file-html-frame")).toHaveCount(0);
  });
});
