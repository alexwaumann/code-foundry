import { expect, test, type Page } from "@playwright/test";
import { mockPost, resetMock } from "./fixtures";
import { nativePages } from "./page-port";
import { pageIn } from "./prPages";
import { navRow, pageSection, projectsTab, type At } from "./projectsPages";
import { openLayout, sizePane } from "./shell-pages";
import { paneNode, rowNode, threadTab } from "./shell";

/**
 * The Projects tab's three views in a narrow pane beside a thread, and a project whose folder is
 * gone: screenshots only (the behaviour is the package's tests and projects-page.spec.ts). SHOTS=<dir>
 * saves each at 360, 460 and 560 px, in both schemes (WebKit, 1280x800 at 2x).
 */

test.beforeEach(async () => {
  await resetMock();
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`projects narrow shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.beforeEach(({ browserName }) => {
      test.skip(!process.env.SHOTS || browserName !== "webkit", "SHOTS=<dir> with WebKit only");
    });

    async function open(page: Page, at: At, label: string) {
      await nativePages(page);
      await openLayout(page, rowNode([paneNode("p-1", [projectsTab(at)]), paneNode("p-2", [threadTab("s-1")])]), "p-1");
      await expect(pageSection(await pageIn(page, "p-1"), label)).toBeVisible();
    }
    const shot = async (page: Page, name: string) => {
      for (const width of [360, 460, 560]) {
        await sizePane(page, "p-1", width);
        await page.waitForTimeout(400);
        await page.screenshot({ path: `${String(process.env.SHOTS)}/${name}-${String(width)}-${scheme}.png` });
      }
    };

    test("the overview, a project's page and a workspace's page", async ({ page }) => {
      const shop = (await mockPost("workspace?name=shop&projects=repo-gp,repo-cf")) as { id: string };
      await mockPost(`workspace-thread?workspace=shop&project=repo-gp&name=driver&status=busy`);
      await open(page, {}, "Projects");
      await shot(page, "overview");
      await open(page, { project: "repo-cf" }, "code-foundry");
      await shot(page, "project");
      await open(page, { workspace: shop.id }, "shop");
      await shot(page, "workspace");
    });

    test("a workspace's member rows, at rest, hovered and with the keyboard's cursor", async ({ page }) => {
      const shop = (await mockPost("workspace?name=shop&projects=repo-gp,repo-cf")) as { id: string };
      await open(page, { workspace: shop.id }, "shop");
      const frame = await pageIn(page, "p-1");
      const row = navRow(frame, `wm:${shop.id}:repo-cf`);
      for (const width of [360, 460]) {
        await sizePane(page, "p-1", width);
        await page.mouse.move(0, 0);
        await page.waitForTimeout(400);
        await page.screenshot({ path: `${String(process.env.SHOTS)}/members-${String(width)}-rest-${scheme}.png` });
        // On the name, clear of the actions, which a press would run.
        await row.hover({ position: { x: 60, y: 20 } });
        await page.waitForTimeout(400);
        await page.screenshot({ path: `${String(process.env.SHOTS)}/members-${String(width)}-hover-${scheme}.png` });
        await row.click({ position: { x: 60, y: 20 } });
        await page.mouse.move(0, 0);
        await page.waitForTimeout(400);
        await page.screenshot({ path: `${String(process.env.SHOTS)}/members-${String(width)}-cursor-${scheme}.png` });
      }
    });

    test("a project whose folder is gone", async ({ page }) => {
      await mockPost(`fs/remove?path=${encodeURIComponent("/Users/dev/src/ghostty-playground")}`);
      await open(page, {}, "Projects");
      await shot(page, "gone-overview");
      await open(page, { project: "repo-gp" }, "ghostty-playground");
      await shot(page, "gone-project");
      // Locate's folder step, over the page.
      await pageSection(await pageIn(page, "p-1"), "ghostty-playground").getByRole("button", { name: "Locate project folder…" }).click();
      await expect(page.getByRole("dialog").getByText("The folder the project is in now").first()).toBeVisible();
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${String(process.env.SHOTS)}/gone-locate-step-560-${scheme}.png` });
    });
  });
}
