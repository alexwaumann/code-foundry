import { expect, test, type Page } from "@playwright/test";
import { invokeAs, mockPost, resetMock } from "./fixtures";
import { openProjectsPage } from "./projectsPages";

/**
 * cmd+z the moment the Undo toast shows after a dialog's Enter: a user who renames from the
 * palette and takes it back at once. What needs the whole app: the palette leaving, the answer
 * arriving and the key meeting both, from the window and from a page's frame. Where the toast
 * takes cmd+z and draws its chord is vitest (stores/putAwayUndo.test.ts), and what a refused undo
 * says too (stores/undos.test.ts); here, that the chord is there in the toast's first frame.
 */

const palette = (page: Page) => page.getByTestId("palette");

async function workspaceName(id: string): Promise<string> {
  const { resultJson } = await invokeAs("", "workspace.list", { workspace: id });
  return (JSON.parse(resultJson) as { items: { name: string }[] }).items[0]?.name ?? "";
}

test.beforeEach(async () => {
  await resetMock();
});

for (const from of ["the window", "the page"] as const)
  for (const late of [false, true])
    test(`Rename Workspace… from the palette opened in ${from}${late ? ", answered once the palette is gone" : ""}: cmd+z the moment the toast shows puts the name back`, async ({ page }) => {
      // A daemon slower than the palette's exit: the rename's answer waits until the palette is gone,
      // and the keyboard has gone back to where it was.
      let answer: () => void = () => undefined;
      const gone = new Promise<void>((resolve) => (answer = resolve));
      if (late)
        await page.route("**/codefoundry.v1.CommandService/Invoke", async (route) => {
          if (route.request().postDataBuffer()?.includes("workspace.rename")) await gone;
          await route.continue();
        });
      const shop = (await mockPost("workspace?name=shop&projects=repo-gp,repo-cf")) as { id: string };
      const frame = await openProjectsPage(page, { workspace: shop.id });
      if (from === "the page") await frame.locator("body").click({ position: { x: 4, y: 4 } });

      await page.keyboard.press("Meta+k");
      await expect(palette(page)).toHaveAttribute("data-mode", "commands");
      await page.keyboard.type("rename workspace");
      await page.keyboard.press("Enter");
      await expect(palette(page)).toHaveAttribute("data-mode", "args");
      // The toast as it is first drawn: its chord is there from the start, not gained a moment later.
      await page.evaluate(() => {
        new MutationObserver((_, seen) => {
          const chord = [...document.querySelectorAll("[data-sonner-toast]")].find((t) => t.textContent.includes("Renamed"))?.querySelector("[data-chord]");
          if (!chord) return;
          document.body.dataset.firstChord = chord.getAttribute("data-chord") ?? "";
          seen.disconnect();
        }).observe(document.body, { subtree: true, childList: true });
      });
      await page.keyboard.type("market");
      await page.keyboard.press("Enter");
      if (late) {
        await expect(palette(page)).toHaveCount(0);
        answer();
      }

      const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Renamed “shop” to “market”" });
      await expect(toast.locator("[data-chord]")).toHaveText("⌘Z");
      await expect(page.locator("body")).toHaveAttribute("data-first-chord", "");
      await page.keyboard.press("Meta+z");
      await expect(toast).toHaveCount(0);
      await expect.poll(() => workspaceName(shop.id)).toBe("shop");
    });
