import { expect, test, type Page } from "@playwright/test";
import { composeProject, openApp, resetMock } from "./fixtures";
import { openShellApp, paneNode, paneOf, rowNode, seedLayout, threadTab } from "./shell";
import { setPaneSize } from "./shell-surfaces";

/**
 * The new-thread composer's heading, place box and the line under it: screenshots only (the
 * behaviour is ComposerPlace.test.tsx, ComposerSets.test.tsx and composer-place.spec.ts).
 * SHOTS=<dir> saves one project, two projects, No project with its recents, and No project in
 * a narrow pane, in both schemes (WebKit, 1280x800 at 2x).
 */

test.beforeEach(async () => {
  await resetMock();
});

for (const scheme of ["dark", "light"] as const) {
  test.describe(`composer place shots (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
    test.beforeEach(({ browserName }) => {
      test.skip(!process.env.SHOTS || browserName !== "webkit", "SHOTS=<dir> with WebKit only");
    });
    const shot = async (page: Page, name: string) => {
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${String(process.env.SHOTS)}/${name}-${scheme}.png` });
    };

    test("one project, then two", async ({ page }) => {
      await openApp(page);
      await composeProject(page, 1);
      await shot(page, "place-one-project");
      await page.getByTestId("composer-add-project").click();
      await page.getByTestId("composer-add-project-list").getByRole("option").filter({ hasText: "sketches" }).click();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("composer-member")).toHaveCount(2);
      await page.getByTestId("composer-input").click();
      await shot(page, "place-two-projects");
    });

    test("No project", async ({ page }) => {
      await openApp(page);
      await expect(page.getByTestId("composer-project-name")).toHaveText("No project");
      await shot(page, "place-no-project");
    });

    test("No project in a narrow pane", async ({ page }) => {
      await seedLayout(rowNode([paneNode("p-1", [threadTab("s-1")]), paneNode("p-2", [{ id: "t-c", kind: "compose", params: {} }])], [0.6, 0.4]), "p-2");
      await openShellApp(page);
      await setPaneSize(page, "p-2", 480);
      await expect(paneOf(page, "p-2").getByTestId("composer-project-name")).toHaveText("No project");
      await shot(page, "place-no-project-narrow");
    });
  });
}
