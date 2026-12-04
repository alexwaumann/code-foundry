import { expect, test, type Page } from "@playwright/test";
import { dragSelect, infoCardOff, mockPost, resetMock, threadsOpenAsTabs } from "./fixtures";
import { openShellApp, paneNode, paneOf, rowNode, seedLayout, threadTab } from "./shell";
import { openRowThread } from "./shell-threads";

// The comment popover stays open until Save, Cancel or Escape (docs/notes/citations.md, "The
// comment stays open"), and rests at the thread's top or above the composer while its quote is
// scrolled away. Only what needs the real browser: a click into another pane, a tab switch
// (the layer unmounts and mounts again), and the pinning against the real list, the pinned
// running-threads line and the pill. The clamp, the store and the component's rules are
// vitest (lib/citation.test.ts pinCite, stores/citeComment.test.ts, cite/CiteLayer.test.tsx).
// SHOTS=<dir> saves the PR's screenshots, dark and light.

test.beforeEach(async () => {
  await resetMock();
  await infoCardOff();
});

const popover = (page: Page) => page.getByTestId("cite-popover");
const comment = (page: Page) => page.getByTestId("cite-comment");
const pinnedQuote = (page: Page) => page.getByTestId("cite-pinned-quote");

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.SHOTS;
  if (!dir) return;
  for (const scheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${dir}/${name}-${scheme}.png` });
  }
  await page.emulateMedia({ colorScheme: "dark" });
}

async function hasHighlight(page: Page, name: string): Promise<boolean> {
  return page.evaluate((n) => (globalThis as unknown as { CSS: { highlights?: Map<string, unknown> } }).CSS.highlights?.has(n) ?? false, name);
}

test("a comment survives a click into another pane and the thread's tab switched away and back", async ({ page }) => {
  await threadsOpenAsTabs();
  await mockPost("thread?state=idle");
  await mockPost("thread?state=idle&id=s-r2");
  await seedLayout(rowNode([paneNode("p-1", [threadTab("s-r1"), threadTab("s-1")]), paneNode("p-2", [threadTab("s-r2")])]), "p-1");
  await openShellApp(page);
  const answer = paneOf(page, "p-1").locator('[data-testid="thread-text"][data-final]').last();
  await expect(answer).toContainText("the branch is pushed");

  await dragSelect(page, answer, "the branch is pushed");
  await page.getByTestId("cite-button").click();
  await expect(comment(page)).toBeFocused();
  await page.keyboard.type("Compare with");
  await shot(page, "stays-at-quote");

  // Into the other pane's composer, typing there: the popover stays with its text and paint.
  const other = paneOf(page, "p-2").getByTestId("thread-composer").locator('[contenteditable="true"]');
  await other.click();
  await page.keyboard.type("copied text");
  await page.keyboard.press("Escape");
  await expect(popover(page)).toBeVisible();
  await expect(comment(page)).toHaveValue("Compare with");
  expect(await hasHighlight(page, "cf-cite-held")).toBe(true);
  await shot(page, "stays-other-pane");

  // Back in the field, the text goes on; the thread's tab switched away and back shows it again.
  await comment(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" main");
  const tab = (id: string) => paneOf(page, "p-1").locator(`[data-testid="shell-tab"][data-tab-id="t-${id}"]`);
  await tab("s-1").click();
  await expect(popover(page)).toHaveCount(0);
  expect(await hasHighlight(page, "cf-cite-held")).toBe(false);
  await tab("s-r1").click();
  await expect(popover(page)).toBeVisible();
  await expect(comment(page)).toHaveValue("Compare with main");
  await expect.poll(() => hasHighlight(page, "cf-cite-held")).toBe(true);
  await page.getByTestId("cite-save").click();
  await expect(popover(page)).toHaveCount(0);
  await expect(paneOf(page, "p-1").locator('[data-testid="prompt-tag"][data-tag-kind="cite"]')).toHaveText(["Compare with main"]);
});

/** Scrolls the list by the user's wheel until `done` (the list follows the bottom only until the user scrolls). */
async function wheelUntil(page: Page, dy: number, done: () => Promise<boolean>): Promise<void> {
  const box = await page.getByTestId("thread-timeline").boundingBox();
  await page.mouse.move((box?.x ?? 0) + 200, (box?.y ?? 0) + 200);
  for (let i = 0; i < 80 && !(await done()); i++) {
    await page.mouse.wheel(0, dy);
    await page.waitForTimeout(40);
  }
}

const pinned = async (page: Page) => (await popover(page).getAttribute("data-pinned")) ?? "";

test("scrolled away, the comment rests under the pinned running-threads line or above the pill; its line brings the quote back", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mockPost("workers?state=long");
  await openShellApp(page);
  await openRowThread(page, "s-wl-lead");
  await expect(page.getByTestId("thread-workers-pin")).toHaveAttribute("data-pinned", "true");
  // An answer well above the bottom, brought to the middle of the list by the user's wheel.
  const answer = page.locator('[data-testid="thread-text"]').filter({ hasText: "question 14:" });
  const list = await page.getByTestId("thread-timeline").boundingBox();
  await wheelUntil(page, -90, async () => {
    const b = await answer.boundingBox();
    return b !== null && list !== null && b.y > list.y + 150 && b.y < list.y + list.height / 2;
  });
  await dragSelect(page, answer, "the header keeps its copy button");
  await page.getByTestId("cite-button").click();
  await expect(comment(page)).toBeFocused();
  await page.keyboard.type("Is this still true?");
  await expect(pinnedQuote(page)).toHaveCount(0);

  // Down (the quote leaves at the top): it rests under the pinned line, the quote line pointing up.
  await wheelUntil(page, 60, async () => (await pinned(page)) === "top");
  await expect(popover(page)).toHaveAttribute("data-pinned", "top");
  await page.mouse.wheel(0, 2000);
  await page.waitForTimeout(200);
  const pin = await page.getByTestId("thread-workers-pin").boundingBox();
  const top = await popover(page).boundingBox();
  if (!pin || !top) throw new Error("no boxes");
  expect(Math.abs(top.y - (pin.y + pin.height + 8))).toBeLessThan(1.5);
  await expect(page.getByTestId("cite-pinned-arrow")).toHaveAttribute("data-dir", "up");
  await expect(comment(page)).toBeFocused();
  await expect(comment(page)).toHaveValue("Is this still true?");
  await shot(page, "pinned-top-under-line");

  // Far up (the quote leaves at the bottom, its row unmounted): above the pill over the composer.
  await wheelUntil(page, -600, async () => page.getByTestId("thread-timeline").evaluate((el) => (el.querySelector(".scroller") ?? el).scrollTop === 0));
  await expect(popover(page)).toHaveAttribute("data-pinned", "bottom");
  await expect(answer).toHaveCount(0);
  const pill = await page.getByTestId("composer-pill").boundingBox();
  const bottom = await popover(page).boundingBox();
  if (!pill || !bottom) throw new Error("no boxes");
  expect(Math.abs(bottom.y + bottom.height - (pill.y - 8))).toBeLessThan(1.5);
  await expect(page.getByTestId("cite-pinned-arrow")).toHaveAttribute("data-dir", "down");
  await shot(page, "pinned-bottom-above-pill");

  // The line brings the quote back: at the quote again, the line gone, the text and keyboard kept.
  await pinnedQuote(page).click();
  await expect(answer).toBeInViewport();
  await expect(popover(page)).not.toHaveAttribute("data-pinned", /./);
  await expect(pinnedQuote(page)).toHaveCount(0);
  await expect(comment(page)).toBeFocused();
  await expect(comment(page)).toHaveValue("Is this still true?");
});
