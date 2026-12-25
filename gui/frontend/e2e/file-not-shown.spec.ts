import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { devPlugin } from "./devPlugin";
import { invokeAs, mockPost, openApp, resetMock, row } from "./fixtures";
import { nativePages } from "./page-port";

/**
 * A File tab whose file pages may not read, with the bundled file viewer chosen for File tabs: the
 * tab offers Show in place of the page until the user shows it the file, and the page reads it
 * after (internal/store/filegrant). What the daemon refuses is tested in Go, the card's states in
 * FileView.test.tsx. SHOTS=<dir> saves the card and the page after Show, in both schemes.
 */
const NPMRC = "/Users/dev/.npmrc";
const viewer = (page: Page) => page.frameLocator('[data-testid="native-page"]:not([style*="width: 0px"])');

/** A bundled plugin's folder, without what it ships of others. */
function bundled(name: string): Record<string, string> {
  const root = fileURLToPath(new URL(`../../../plugins/bundled/${name}/`, import.meta.url));
  const files = ["plugin.json", ...readdirSync(`${root}ui`, { recursive: true }).map((file) => `ui/${String(file)}`)].filter((file) => /\.(?:json|js|html|css)$/.test(file) && !file.includes("vendor"));
  return Object.fromEntries(files.map((file) => [file, readFileSync(root + file, "utf8")]));
}

/** The app with the file viewer chosen for File tabs, and a thread that opens ~/.npmrc: none of the user's doing. */
async function openedByThread(page: Page) {
  const files = bundled("file-viewer");
  await mockPost("thread?state=idle"); // s-r1, in the project
  await mockPost(`fs/write?path=${encodeURIComponent(NPMRC)}&text=${encodeURIComponent("registry=https://registry.npmjs.org/\n")}`);
  await devPlugin("/Users/dev/src/file-viewer", files);
  await mockPost("settings/external?plugins.file_view=plugin.file-viewer.file");
  await nativePages(page, files);
  await openApp(page);
  await row(page, "s:s-r1").click();
  expect(await invokeAs("s-r1", "file.open", { path: NPMRC })).toMatchObject({ ok: true });
}

test.beforeEach(async () => { await resetMock(); });

test("a file that a thread opened waits for Show, and the view reads it once shown", async ({ page }) => {
  await openedByThread(page);
  const card = page.getByTestId("file-not-shown");
  await expect(card).toContainText(".npmrc");
  await expect(page.locator('[data-native-page="ready"]')).toHaveCount(0);
  await card.getByRole("button", { name: "Show" }).click();
  await expect(card).toHaveCount(0);
  await expect(viewer(page).getByText("registry=https://registry.npmjs.org/")).toBeVisible();
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`file not shown shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.skip(!process.env.SHOTS, "SHOTS=<dir>");
    test("the card, then the page", async ({ page }) => {
      await openedByThread(page);
      const card = page.getByTestId("file-not-shown");
      await expect(card).toBeVisible();
      await page.screenshot({ path: `${String(process.env.SHOTS)}/card-${scheme}.png` });
      await card.getByRole("button", { name: "Show" }).click();
      await expect(viewer(page).getByText("registry=https://registry.npmjs.org/")).toBeVisible();
      await expect(viewer(page).locator("[data-cf-loading]")).toHaveCount(0);
      await page.screenshot({ path: `${String(process.env.SHOTS)}/shown-${scheme}.png` });
    });
  });
}
