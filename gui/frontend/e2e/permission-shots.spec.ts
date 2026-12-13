import { expect, test } from "@playwright/test";
import { CF, mockPost, openApp, resetMock, row } from "./fixtures";

for (const scheme of ["dark", "light"] as const) {
  test.describe(`permission prompts (${scheme})`, () => {
    test.use({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { width: 1280, height: 1000 } });
    test.beforeEach(async () => {
      test.skip(!process.env.SHOTS, "SHOTS=<dir>");
      await resetMock();
    });

    test("plugin", async ({ page }) => {
      await openApp(page);
      await row(page, "s:s-3").click();
      await page.keyboard.press("Meta+,");
      await page.getByTestId("settings-nav-plugins").click();
      await page.locator('[data-plugin="acme-data"]').getByTestId("plugin-switch").click();
      await page.getByTestId("consent-dialog").screenshot({ animations: "disabled", path: `${String(process.env.SHOTS)}/plugin-${scheme}.png` });
    });

    test("artifact", async ({ page }) => {
      const path = CF + "/docs/review.html";
      // WebKit in Playwright has no Wails page view. Deliver the request from
      // the mounted view, leaving the permission review to the mock daemon.
      await page.addInitScript(() => {
        function postMessage({ type, id }: { type: string; id: string }) {
          if (type !== "mount") return;
          const groups = ["pr.read", "pr.review", "pr.manage", "pr.tasks", "threads.read", "background.active"];
          const packet = { type: "message", origin: "null", json: JSON.stringify({ type: "cf:view:permissions", id: 1, groups }) };
          queueMicrotask(() => window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id, packet, present: true } })));
        }
        Object.assign(window, { webkit: { messageHandlers: { pageViews: { postMessage } } } });
      });
      const html = "<!-- cf:artifact --><main>Review</main>";
      await mockPost(`fs/write?path=${encodeURIComponent(path)}&text=${encodeURIComponent(html)}`);
      await mockPost(`page?path=${encodeURIComponent(path)}&artifact=review`);
      await openApp(page);
      await row(page, "s:s-3").click();
      const target = JSON.stringify({ project: "repo-cf", base: CF, path });
      await page.evaluate(`__cfModule("/src/stores/filePanel.ts").then(m => m.openFileInPanel("current", ${target}))`);
      const dialog = page.getByTestId("artifact-request");
      await expect(dialog).toBeVisible();
      await dialog.screenshot({ animations: "disabled", path: `${String(process.env.SHOTS)}/artifact-${scheme}.png` });
    });
  });
}
