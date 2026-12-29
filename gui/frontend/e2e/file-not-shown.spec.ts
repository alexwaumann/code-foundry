import { expect, test, type Page } from "@playwright/test";
import { invoked, invokeAs, mockPost, openApp, resetMock, row, SHOWN_PAGE } from "./fixtures";
import { nativePages } from "./page-port";

/**
 * A File tab whose file pages may not read, in the built-in File Viewer: the tab offers Show in place of the page until the user shows it the file, and the page reads it
 * after (internal/store/filegrant). One that the user may not show either says so, and opens in the
 * editor. What the daemon refuses is tested in Go, the card's states in FileView.test.tsx.
 * SHOTS=<dir> saves the card and the page after Show, and the card of a file never shown, in both
 * schemes.
 */
const NPMRC = "/Users/dev/.npmrc";
/** Code Foundry's own data, which no page reads and the user may not show one. */
const OWN = "/Users/dev/.code-foundry/daemon.log";
const viewer = (page: Page) => page.frameLocator(SHOWN_PAGE);

/** The app, and a thread that opens ~/.npmrc: none of the user's doing. */
async function openedByThread(page: Page) {
  await mockPost("thread?state=idle"); // s-r1, in the project
  await mockPost(`fs/write?path=${encodeURIComponent(NPMRC)}&text=${encodeURIComponent("registry=https://registry.npmjs.org/\n")}`);
  await nativePages(page);
  await openApp(page);
  await row(page, "s:s-r1").click();
  expect(await invokeAs("s-r1", "file.open", { path: NPMRC })).toMatchObject({ ok: true });
}

/** The app, and a thread that opens a file of Code Foundry's own. */
async function ownOpenedByThread(page: Page) {
  await mockPost("thread?state=idle");
  await mockPost(`fs/write?path=${encodeURIComponent(OWN)}&text=${encodeURIComponent("started\n")}`);
  await nativePages(page);
  await openApp(page);
  await row(page, "s:s-r1").click();
  expect(await invokeAs("s-r1", "file.open", { path: OWN })).toMatchObject({ ok: true });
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

test("a file that is never shown says so, with no Retry, and opens in the editor", async ({ page }) => {
  await ownOpenedByThread(page);
  const card = page.getByTestId("file-never-shown");
  await expect(card).toContainText("daemon.log");
  await expect(card).toContainText("Code Foundry does not show this file.");
  await expect(page.locator('[data-native-page="ready"]')).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
  await card.getByRole("button", { name: "Open in Editor" }).click();
  expect((await invoked("file.open-in")).args.path).toBe(OWN);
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
    test("the card of a file never shown", async ({ page }) => {
      await ownOpenedByThread(page);
      await expect(page.getByTestId("file-never-shown")).toBeVisible();
      await page.screenshot({ path: `${String(process.env.SHOTS)}/never-${scheme}.png` });
    });
  });
}
