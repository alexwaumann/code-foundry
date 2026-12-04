import { expect, test, type Page } from "@playwright/test";
import { dragSelect, infoCardOff, mockPost, resetMock } from "./fixtures";
import { openShellApp, paneNode, paneOf, rowNode, seedLayout, threadTab } from "./shell";

// Citation marks per thread (docs/notes/citations.md, "Marks per thread"): two panes show
// two threads, each body's cite layer paints its own quote under the same highlight name,
// and one ending its mark leaves the other's. Only what needs the real highlight registry
// and two mounted layers; the paint owners' union and each stale-mark case are vitest
// (cite/citeDom.test.ts, cite/CiteLayer.test.tsx). SHOTS=<dir> saves the PR's screenshots.

test.beforeEach(async () => {
  await resetMock();
  await infoCardOff();
  await mockPost("thread?state=idle");
  await mockPost("thread?state=idle&id=s-r2");
  await seedLayout(rowNode([paneNode("p-1", [threadTab("s-r1")]), paneNode("p-2", [threadTab("s-r2")])]), "p-1");
});

const answer = (page: Page, pane: string) => paneOf(page, pane).locator('[data-testid="thread-text"][data-final]').last();

/** The text of each range painted under a highlight name, and the pane it is in. */
async function marks(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const h = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get("cf-cite-mark");
    return h ? [...h].map((r) => `${r.startContainer.parentElement?.closest("[data-pane-id]")?.getAttribute("data-pane-id") ?? "?"}: ${r.toString()}`).sort() : [];
  });
}

/** Go to source in s-r2 (pane p-2): its quote flashes, or with `hold` stays until a click or key. */
async function flashInP2(page: Page, hold: boolean): Promise<void> {
  const itemId = await answer(page, "p-2").locator("xpath=ancestor-or-self::*[@data-cite-item]").first().getAttribute("data-cite-item");
  const cite = { threadId: "s-r2", itemId, text: "All 412 tests pass", comment: "", start: -1, end: -1, prefix: "", suffix: "" };
  await page.evaluate(`__cfModule("/src/stores/cite.ts").then((m) => m.requestFlash("s-r2", ${JSON.stringify(cite)}, { hold: ${String(hold)} }))`);
}

test("two panes' quotes are marked at once; one pane's flash ending leaves the other's mark", async ({ page }) => {
  await openShellApp(page);
  await expect(answer(page, "p-1")).toContainText("the branch is pushed");
  await expect(answer(page, "p-2")).toContainText("All 412 tests pass");

  // Pane 1: cite a quote, then click its chip: the edit popover paints it amber.
  await dragSelect(page, answer(page, "p-1"), "the branch is pushed");
  await page.getByTestId("cite-button").click();
  await page.keyboard.press("Enter");
  await paneOf(page, "p-1").locator('[data-testid="prompt-tag"][data-tag-kind="cite"]').click();
  await expect(page.getByTestId("cite-popover")).toBeVisible();
  await expect.poll(() => marks(page)).toEqual(["p-1: the branch is pushed"]);

  // Pane 2: Go to source flashes its quote beside pane 1's; when the flash ends, pane 1's stays.
  await flashInP2(page, false);
  await expect.poll(() => marks(page)).toEqual(["p-1: the branch is pushed", "p-2: All 412 tests pass"]);
  await expect.poll(() => marks(page)).toEqual(["p-1: the branch is pushed"]);
  await expect(page.getByTestId("cite-popover")).toBeVisible();

  const dir = process.env.SHOTS;
  if (!dir) return;
  for (const scheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await flashInP2(page, true);
    await expect.poll(() => marks(page)).toHaveLength(2);
    await page.screenshot({ path: `${dir}/cite-panes-${scheme}.png` });
  }
});
