import { expect, test, type Page } from "@playwright/test";
import { resetMock } from "./fixtures";
import { openShellApp, paneNode, paneOf, rowNode, seedLayout, threadTab } from "./shell";
import { setPaneSize } from "./shell-surfaces";

/**
 * The No project composer's "or pick" line, where only a browser shows it: it stays on one
 * line, leaving off the last places in a narrow pane, and a pick puts the keyboard in the
 * prompt. What it offers, in which order, and what a click does: unit-tested in
 * src/components/compose/recentPlaces.test.ts and ComposerSets.test.tsx.
 */

test.beforeEach(async () => {
  await resetMock();
});

const home = { id: "t-c", kind: "compose", params: {} };

/** The line's entries and whether it is one line that holds them (nothing past its edge, every entry on one row). */
async function line(page: Page, paneId: string) {
  const recents = paneOf(page, paneId).getByTestId("composer-recents");
  await expect(recents).toBeVisible();
  return recents.evaluate((el) => {
    const inner = el.firstElementChild as HTMLElement;
    const entries = [...inner.querySelectorAll<HTMLElement>('[data-testid="composer-recent"]')];
    const tops = new Set(entries.map((b) => Math.round(b.getBoundingClientRect().top)));
    const outer = el.getBoundingClientRect();
    const box = inner.getBoundingClientRect();
    return {
      count: entries.length,
      oneRow: tops.size === 1,
      inside: box.left >= outer.left - 0.5 && box.right <= outer.right + 0.5,
      cut: entries.some((b) => {
        const name = b.lastElementChild as HTMLElement;
        return name.scrollWidth > name.clientWidth;
      }),
    };
  });
}

test("the line keeps to one line: three places in a wide pane, fewer in a narrow one, a cut name only when one alone is too wide", async ({ page }) => {
  await seedLayout(rowNode([paneNode("p-1", [threadTab("s-1")]), paneNode("p-2", [home])], [0.4, 0.6]), "p-2");
  await openShellApp(page);
  expect(await line(page, "p-2")).toEqual({ count: 3, oneRow: true, inside: true, cut: false });

  // The pane at its least (480): the last places go, the line stays one line.
  await setPaneSize(page, "p-2", 480);
  await expect.poll(async () => (await line(page, "p-2")).count).toBeLessThan(3);
  expect(await line(page, "p-2")).toMatchObject({ oneRow: true, inside: true, cut: false });

  // Narrower than any pane gets (the line held to 150px): one place, cut to fit.
  await page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('[data-testid="composer-recents"]');
    if (el) el.style.width = "150px";
  });
  await expect.poll(async () => line(page, "p-2")).toEqual({ count: 1, oneRow: true, inside: true, cut: true });
});

test("a place picked from the line, or the way back to No project: the keyboard lands in the prompt", async ({ page }) => {
  await seedLayout(rowNode([paneNode("p-2", [home])]), "p-2");
  await openShellApp(page);
  const pane = paneOf(page, "p-2");
  await pane.getByTestId("composer-recent").first().click();
  await expect(pane.getByTestId("composer-project-name")).not.toHaveText("No project");
  await expect(pane.getByTestId("composer-input")).toBeFocused();

  await pane.getByTestId("composer-without-project").click();
  await expect(pane.getByTestId("composer-project-name")).toHaveText("No project");
  await expect(pane.getByTestId("composer-input")).toBeFocused();
});
