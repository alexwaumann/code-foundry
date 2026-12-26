import { expect, test, type Page } from "@playwright/test";
import { CF, invocations, mockPost, originalPrViews, resetMock, row, threadsOpenAsTabs } from "./fixtures";
import { layoutState, paneNode, paneOf, rowNode, threadTab } from "./shell";
import { openLayout, openPrBesidePage, PR_PANE, prTab, showPr, sizePane, SLUG, tabIn } from "./shell-pages";

/**
 * The Pull request surface in a pull request's tab, beside the Pull Requests page in a pane sized
 * to the width measured at (shell-pages.ts), against the mock daemon's fixtures
 * (mock/prDetail.ts): #145 open with failing checks, threads, labels and reviewers;
 * #138 merged and revertable; #131 closed; #140 read-only; #142 mergeable; #146 from a
 * fork; #139 a teammate's, awaiting the viewer's review; #160-#164 the readiness box's
 * other states.
 */

test.beforeEach(async ({ page }) => {
  await resetMock();
  await originalPrViews();
  // A spec about thread tabs: a reset is a new home, on Panes.
  await threadsOpenAsTabs();
  // Record copies: the async Clipboard API needs a permission (Chromium) or a gesture (WebKit).
  await page.addInitScript(() => {
    const w = window as unknown as { __copied: string[] };
    w.__copied = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: (t: string) => {
          w.__copied.push(t);
          return Promise.resolve();
        },
      },
    });
  });
});

const prRow = (page: Page, section: string, number: number) => page.getByTestId(`prs-${section}`).locator("[data-nav-key]").filter({ hasText: `#${String(number)}` });

/** The pane the pull request is in. */
const PANE = "pr-pane";
async function paneBox(page: Page): Promise<{ x: number; y: number; width: number; height: number }> {
  const b = await paneOf(page, PR_PANE).boundingBox();
  if (!b) throw new Error("the pull request's pane has no box");
  return b;
}

/** How far an element's content overflows it horizontally (0 or less: it fits). */
function overflowX(page: Page, testId: string): Promise<number> {
  return page.getByTestId(testId).evaluate((el) => el.scrollWidth - el.clientWidth);
}

async function boxOf(page: Page, testId: string): Promise<{ x: number; y: number; width: number; height: number }> {
  if (testId === PANE) return paneBox(page);
  const b = await page.getByTestId(testId).boundingBox();
  if (!b) throw new Error(`${testId} has no box`);
  return b;
}

/** Whether `inner` lies horizontally inside `outer` (1px slack for rounding). */
function inside(inner: { x: number; width: number }, outer: { x: number; width: number }): boolean {
  return inner.x >= outer.x - 1 && inner.x + inner.width <= outer.x + outer.width + 1;
}

function copied(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __copied: string[] }).__copied);
}

// "a row on the Pull Requests page opens #145: header, readiness box, reviewers, …": src/components/pr/PullRequestSurface.test.tsx ("#145: header, readiness box, ...").
// The readiness model: src/lib/pr/readiness.test.ts.

/**
 * Nothing in the header, the cards, the tab bar or Overview sticks out of the surface. The
 * header's buttons sit inside it, right-aligned, overlapping neither each other nor the
 * state's words, and on a line of their own they start at its left (they fill it); a card's buttons stay inside their card, and below 480px a task or Approve
 * button sits under its card's text.
 */
async function layoutFits(page: Page): Promise<void> {
  const problems = await page.getByTestId("pr-surface").evaluate((surface) => {
    const out: string[] = [];
    const r = (e: Element) => e.getBoundingClientRect();
    const within = (a: DOMRect, b: DOMRect) => a.left >= b.left - 1 && a.right <= b.right + 1;
    const overlap = (a: DOMRect, b: DOMRect) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
    const sr = r(surface);
    for (const id of ["pr-header", "pr-readiness", "pr-inner-bar", "pr-overview", "pr-details"]) {
      const el = surface.querySelector(`[data-testid="${id}"]`);
      if (!el) continue;
      if (el.scrollWidth > el.clientWidth) out.push(`${id} overflows by ${String(el.scrollWidth - el.clientWidth)}`);
      if (!within(r(el), sr)) out.push(`${id} outside the surface`);
    }
    const status = surface.querySelector('[data-testid="pr-status"]');
    const footer = surface.querySelector('[data-testid="pr-ready-footer"]');
    if (status && footer) {
      const parts = [...footer.querySelectorAll("button")];
      for (const b of parts) if (!within(r(b), r(status))) out.push(`${b.textContent} outside the status line`);
      for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) if (overlap(r(parts[i] as Element), r(parts[j] as Element))) out.push(`header: ${parts[i]?.textContent ?? ""} overlaps ${parts[j]?.textContent ?? ""}`);
      const words = surface.querySelector('[data-testid="pr-ready-headline"]');
      if (words) for (const b of parts) if (overlap(r(words), r(b))) out.push(`${b.textContent} overlaps the state`);
      const last = parts.at(-1);
      if (last && Math.abs(r(last).right - r(status).right) > 1) out.push(`the buttons end ${String(r(status).right - r(last).right)}px short of the right`);
      const first = parts[0];
      if (words && first && r(footer).top >= r(words).bottom - 1 && Math.abs(r(first).left - r(status).left) > 1) out.push(`wrapped, the buttons start ${String(r(first).left - r(status).left)}px in from the left`);
    }
    for (const card of surface.querySelectorAll('[data-testid="pr-readiness"] > [data-testid="pr-ready-row"]')) {
      for (const el of card.querySelectorAll("button")) if (!within(r(el), r(card))) out.push(`${el.textContent} outside its card`);
      const title = card.querySelector('[data-testid="pr-ready-title"]');
      if (sr.width < 480 && title) for (const b of card.querySelectorAll("[data-testid^=pr-task-], [data-testid=pr-approve-workflow]")) if (r(b).top < r(title).bottom - 1) out.push(`${b.textContent} is not under its card's text`);
    }
    return out;
  });
  expect(problems).toEqual([]);
}

// Which words, tone, buttons and cards each state has: src/lib/pr/readiness.test.ts and
// src/components/pr/PullRequestSurface.test.tsx ("the header's status and the Overview's cards", "the merge button", "auto-merge").
test("the header and the cards fit from 320 to 1000px in every state: nothing overflows or overlaps, the buttons right-aligned", async ({ page }) => {
  // Wide enough for a 1000px pane beside the page's 480px minimum and the sidebar.
  await page.setViewportSize({ width: 1900, height: 900 });
  await openPrBesidePage(page, 145);
  for (const width of [1000, 760, 560, 420, 320]) {
    await sizePane(page, PR_PANE, width);
    for (const n of [145, 160, 161, 162, 163, 164, 142, 139, 140, 131, 138]) {
      await showPr(page, n);
      await expect(page.getByTestId("pr-ready-headline")).toBeVisible();
      await layoutFits(page);
    }
  }
});

// Which buttons each state has: src/components/pr/PullRequestSurface.test.tsx ("the header's status and the Overview's cards").
test("the status line: the buttons share it at their natural size when they fit; wrapped onto their own line they fill it, sharing its width", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  // #146 with the viewer's changes requested: the chip and Squash and merge wrap at the pane's 480px minimum.
  await openPrBesidePage(page, 146, 760);
  await page.getByTestId("pr-review-button").click();
  await page.getByTestId("pr-review-dialog-request-changes").click();
  await page.getByTestId("pr-review-dialog-input").fill("Please change this.");
  await page.keyboard.press("Meta+Enter");
  await expect(page.getByTestId("pr-your-review")).toHaveText("You requested changes");
  const parts = () =>
    page.getByTestId("pr-ready-footer").evaluate((f) => {
      const box = (e: Element) => e.getBoundingClientRect();
      const chip = f.querySelector('[data-testid="pr-your-review"]');
      const merge = f.querySelector('[data-testid="pr-merge-button-split"]');
      if (!chip || !merge) throw new Error("no chip or merge button");
      const main = merge.querySelector('[data-testid="pr-merge-button"]') as Element;
      // The space before the icon less the space after the words: 0 when they sit in the middle.
      const off = (b: Element) => Math.abs(box(b.firstElementChild as Element).left - box(b).left - (box(b).right - box(b.lastElementChild as Element).right));
      return {
        chip: box(chip).width,
        merge: box(merge).width,
        chevron: box(merge.querySelector('[data-testid="pr-merge-button-menu-button"]') as Element).width,
        // Icon and words in the middle of the chip and of the merge's main part.
        chipOff: off(chip),
        mainOff: off(main),
      };
    });
  const natural = await parts();
  const words = await boxOf(page, "pr-ready-headline");
  let foot = await boxOf(page, "pr-ready-footer");
  expect(foot.y).toBeLessThan(words.y + words.height);
  await layoutFits(page);
  await sizePane(page, PR_PANE, 480);
  foot = await boxOf(page, "pr-ready-footer");
  expect(foot.y).toBeGreaterThanOrEqual((await boxOf(page, "pr-ready-headline")).y + words.height - 1);
  // layoutFits: the first starts at the line's left, the last ends at its right.
  await layoutFits(page);
  const wrapped = await parts();
  // Both grew by the same share of the line; the chevron kept its width.
  expect(wrapped.chip).toBeGreaterThan(natural.chip + 20);
  expect(Math.abs(wrapped.chip - natural.chip - (wrapped.merge - natural.merge))).toBeLessThanOrEqual(1);
  expect(wrapped.chevron).toBe(natural.chevron);
  expect(wrapped.chipOff).toBeLessThanOrEqual(1);
  expect(wrapped.mainOff).toBeLessThanOrEqual(1);
});

// The rule (the grid grows from 680px) is layout only; what Overview shows: src/components/pr/PullRequestSurface.test.tsx.
test("from 680px the side column's divider runs to the pane's bottom under short content; long content scrolls with no border at its bottom", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await openPrBesidePage(page, 142, 760);
  const scroll = paneOf(page, PR_PANE).getByTestId("shell-surface-scroll");
  const bottoms = () =>
    scroll.evaluate((el) => {
      const q = (id: string) => el.querySelector(`[data-testid="${id}"]`) as HTMLElement;
      const borders = ["pr-surface", "pr-overview", "pr-details"].map((id) => getComputedStyle(q(id)).borderBottomWidth);
      return { scroll: el.getBoundingClientRect().bottom, details: q("pr-details").getBoundingClientRect().bottom, overview: q("pr-overview").getBoundingClientRect().bottom, scrolls: el.scrollHeight > el.clientHeight, borders };
    });
  const short = await bottoms();
  expect(short.scrolls).toBe(false);
  expect(Math.abs(short.details - short.scroll)).toBeLessThanOrEqual(1);
  expect(short.borders).toEqual(["0px", "0px", "0px"]);
  // #145 is taller than the pane: it scrolls, and at the end the column ends with the content, nothing drawn under it.
  await showPr(page, 145);
  await scroll.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  const long = await bottoms();
  expect(long.scrolls).toBe(true);
  expect(Math.abs(long.details - long.overview)).toBeLessThanOrEqual(1);
  expect(Math.abs(long.overview - long.scroll)).toBeLessThanOrEqual(1);
  expect(long.borders).toEqual(["0px", "0px", "0px"]);
});

test("the details are a side column from 680px and a strip over the cards below it", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await openPrBesidePage(page, 145, 760);
  const details = await boxOf(page, "pr-details");
  const cards = await boxOf(page, "pr-readiness");
  expect(details.x).toBeGreaterThanOrEqual(cards.x + cards.width);
  expect(Math.round(details.width)).toBe(216);
  expect(await page.getByTestId("pr-details").evaluate((e) => getComputedStyle(e).borderLeftWidth)).toBe("1px");
  // The side column names each reviewer; the strip shows their faces only.
  await expect(page.getByTestId("pr-reviewer").first()).toContainText("teammate-kim", { useInnerText: true });
  await expect(page.getByTestId("pr-commits-latest")).toBeVisible();
  await sizePane(page, PR_PANE, 560);
  const strip = await boxOf(page, "pr-details");
  expect(strip.y + strip.height).toBeLessThanOrEqual((await boxOf(page, "pr-readiness")).y);
  await expect(page.getByTestId("pr-commits-latest")).toBeHidden();
  await expect(page.getByTestId("pr-reviewer").first()).not.toContainText("teammate-kim", { useInnerText: true });
});

test("a pane under 480px tall tightens the header", async ({ page }) => {
  await openPrBesidePage(page, 142);
  const tall = (await boxOf(page, "pr-header")).height;
  await expect(page.getByTestId("pr-surface")).not.toHaveAttribute("data-short");
  await page.setViewportSize({ width: 1280, height: 520 });
  await expect(page.getByTestId("pr-surface")).toHaveAttribute("data-short", "true");
  expect((await boxOf(page, "pr-header")).height).toBeLessThan(tall - 8);
});

// Timeline's entries, order, commit links and inner tabs per panel tab: src/components/pr/PullRequestSurface.test.tsx ("Timeline").
test("Timeline: from 640px the counts end before the order toggle, which ends before the Diff button; the rail stops at the last entry's icon", async ({ page }) => {
  await openPrBesidePage(page, 145, 660);
  await page.getByTestId("pr-tab-activity").click();
  const entries = page.getByTestId("pr-timeline-entry");
  await expect(entries).toHaveCount(10);
  // The counts' text fits their box, and that box ends before the toggle, which ends before Diff.
  expect(await overflowX(page, "pr-timeline-counts")).toBeLessThanOrEqual(0);
  const counts = await boxOf(page, "pr-timeline-counts");
  const order = await boxOf(page, "pr-timeline-order");
  expect(counts.x + counts.width).toBeLessThanOrEqual(order.x);
  expect(order.x + order.width).toBeLessThanOrEqual((await boxOf(page, "pr-diff-button")).x);
  expect(await overflowX(page, "pr-inner-bar")).toBeLessThanOrEqual(0);
  const lastBox = await entries.last().boundingBox();
  const railBox = await entries.last().getByTestId("pr-timeline-rail").boundingBox();
  expect(railBox && lastBox && railBox.y + railBox.height).toBeLessThanOrEqual((lastBox?.y ?? 0) + 25);
});

// The reviewer picker's requests and recents, the search from 2 characters, toggling requests,
// word matching ("jane doe" finds "Doe, Jane") and a refused request: src/components/pr/PullRequestSurface.test.tsx ("the reviewer picker").

test("an unlinked pull request tab keeps its inner tab across a resize of its pane", async ({ page }) => {
  await openPrBesidePage(page, 145);
  await page.getByTestId("pr-tab-activity").click();
  await expect(page.getByTestId("pr-tab-activity")).toHaveAttribute("aria-selected", "true");
  await sizePane(page, PR_PANE, 500);
  await expect(page.getByTestId("pr-tab-activity")).toHaveAttribute("aria-selected", "true");
});

// What the button reads and which function it calls: src/components/pr/DiffButton.test.tsx.
test("the Diff button gives way: its file count goes under 480px of surface, its counts under 360px; the bar never overflows", async ({ page }) => {
  await openPrBesidePage(page, 145, 760);
  const files = page.getByTestId("pr-diff-button-files");
  const lines = page.getByTestId("pr-diff-button-lines");
  for (const [width, showFiles, showLines] of [
    [760, true, true],
    [482, true, true],
    [478, false, true],
    [362, false, true],
    [358, false, false],
    [280, false, false],
  ] as const) {
    await sizePane(page, PR_PANE, width);
    const surface = await boxOf(page, "pr-surface");
    expect(Math.abs(surface.width - width)).toBeLessThanOrEqual(2);
    await expect(files).toBeVisible({ visible: showFiles });
    await expect(lines).toBeVisible({ visible: showLines });
    for (const tab of ["pr-tab-activity", "pr-tab-overview"]) {
      await page.getByTestId(tab).click();
      expect(await overflowX(page, "pr-inner-bar")).toBeLessThanOrEqual(0);
      expect(inside(await boxOf(page, "pr-diff-button"), await boxOf(page, "pr-inner-bar"))).toBe(true);
    }
  }
});

// The menu's items, Refresh (and a failed one), Open on GitHub and Copy link: src/components/pr/PullRequestSurface.test.tsx ("the ⋯ menu").
test("shift+cmd+c copies the link while the panel has focus", async ({ page }) => {
  await openPrBesidePage(page, 145);
  await page.getByTestId("pr-title").click();
  await page.keyboard.press("Meta+Shift+c");
  await expect.poll(() => copied(page)).toEqual([`https://github.com/${SLUG}/pull/145`]);
  await expect(page.getByText("Link copied")).toBeVisible();
});

// "#138 (merged) offers Revert", "declining the revert's confirmation sends nothing" and "#140 (read
// access) explains the picker and has no revert; #131 is closed; unknown numbers say not found":
// src/components/pr/PullRequestSurface.test.tsx ("the ⋯ menu", "Overview").

// "panel state is per selection; a thread or worktree on a PR branch enables the surface": the side
// panel per selection is gone (a pull request is a tab); which pull requests a thread's + submenu
// offers: src/components/shell/linkedTabs.test.tsx ("lists a diff per checkout and every linked pull request").

// Closing a tab drops its inner state (reopened, it starts on Overview): src/components/pr/PullRequestSurface.test.tsx ("closing a tab drops its inner state").
test("cmd+w from inside the surface closes its tab; the last tab gone, the panel hides", async ({ page }) => {
  await openPrBesidePage(page, 145);
  await expect(paneOf(page, PR_PANE).getByTestId("shell-tab")).toHaveCount(1);
  await page.getByTestId("pr-title").click();
  await page.keyboard.press("Meta+w");
  // Its pane goes with its last tab; the page's pane takes the grid.
  await expect(paneOf(page, PR_PANE)).toHaveCount(0);
  await expect(page.getByTestId("pr-surface")).toHaveCount(0);
  await expect(page.getByTestId("shell-pane")).toHaveCount(1);
  await expect.poll(async () => (await layoutState()).spaces[0]?.root?.t).toBe("pane");
});

test("at 280px nothing overflows: header, cards, inner tab bar, logins, popups; the active tab is revealed", async ({ page }) => {
  await openPrBesidePage(page, 145, 280);
  await expect(page.getByTestId("pr-surface")).toBeVisible();

  // Overview: the header (its buttons wrap), the cards and the bar fit.
  expect(await overflowX(page, "pr-header")).toBeLessThanOrEqual(0);
  expect(await overflowX(page, "pr-inner-bar")).toBeLessThanOrEqual(0);
  await layoutFits(page);
  expect(inside(await boxOf(page, "pr-branches"), await boxOf(page, "pr-header"))).toBe(true);
  expect(inside(await boxOf(page, "pr-reviewers"), await boxOf(page, PANE))).toBe(true);
  // Comment authors are not cut before their verdict.
  const cutComments = await page.getByTestId("pr-comment-author").evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent));
  expect(cutComments).toEqual([]);

  // Timeline: the counts give way; the order toggle stays reachable.
  await page.getByTestId("pr-tab-activity").click();
  expect(await overflowX(page, "pr-inner-bar")).toBeLessThanOrEqual(0);
  await expect(page.getByTestId("pr-timeline-counts")).toBeHidden();
  expect(inside(await boxOf(page, "pr-timeline-order"), await boxOf(page, "pr-inner-bar"))).toBe(true);
  const cut = await page.getByTestId("pr-timeline-author").evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent));
  expect(cut).toEqual([]);
  await page.getByTestId("pr-timeline-order").click();
  await expect(page.getByTestId("pr-timeline")).toHaveAttribute("data-order", "oldest");

  // The popups and the review dialog reached through one: the next test.
  // The side panel's strip scrolling its active tab into view is gone: a pane's strip fits its tabs,
  // going icon-only when tight (src/components/shell/PaneTabStrip.test.tsx, "tight, tabs go icon-only").
});

test("at 280px the surface's popups stay inside its pane: the ⋯ menu and the reviewer picker; the review dialog fits the window", async ({ page }) => {
  await openPrBesidePage(page, 145, 280);
  await page.getByTestId("pr-menu-button").click();
  await expect(page.getByTestId("pr-menu")).toBeVisible();
  expect(inside(await boxOf(page, "pr-menu"), await boxOf(page, PANE))).toBe(true);
  await page.keyboard.press("Escape");
  await page.getByTestId("pr-add-reviewer").click();
  await expect(page.getByTestId("pr-reviewer-picker")).toBeVisible();
  expect(inside(await boxOf(page, "pr-reviewer-picker"), await boxOf(page, PANE))).toBe(true);
  await page.keyboard.press("Escape");
  // Gone (its exit animation over): closing hands focus back to its button.
  await expect(page.getByTestId("pr-reviewer-picker")).toHaveCount(0);
  await expect(page.getByTestId("pr-review-button")).toHaveAccessibleName("Review");
  await page.getByTestId("pr-review-button").click();
  await expect(page.getByTestId("pr-review-dialog")).toBeVisible();
  expect(await overflowX(page, "pr-review-dialog")).toBeLessThanOrEqual(0);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("pr-review-dialog")).toHaveCount(0);
});

test("long conversations and timelines are virtualized in the panel's scroll", async ({ page }) => {
  for (let i = 1; i <= 45; i++) await mockPost(`gh/pr-comment?number=145&body=${encodeURIComponent(`Note ${String(i)}`)}`);
  await openPrBesidePage(page, 145);
  const list = page.getByTestId("pr-comments-list");
  await expect(list).toHaveAttribute("data-virtual", "true");
  await expect(page.getByTestId("pr-comments")).toContainText("Comments(54)");
  expect(await page.getByTestId("pr-comment").count()).toBeLessThan(50);
  // Scrolled to the end, the oldest item (the outdated thread) is mounted and visible. The scroll is
  // the surface's own, in its pane.
  const body = paneOf(page, PR_PANE).locator("[data-pr-scroll]");
  await list.evaluate((el) => {
    for (let p = el.parentElement; p; p = p.parentElement) {
      if (/auto|scroll/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight) {
        p.setAttribute("data-pr-scroll", "");
        return;
      }
    }
    throw new Error("the surface does not scroll");
  });
  await expect
    .poll(async () => {
      await body.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      return page.getByText("Why remove the size check?").isVisible();
    })
    .toBe(true);

  await body.evaluate((el) => {
    el.scrollTop = 0;
  });
  await page.getByTestId("pr-tab-activity").click();
  await expect(page.getByTestId("pr-timeline-list")).toHaveAttribute("data-virtual", "true");
  await expect
    .poll(async () => {
      await body.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      return page.locator('[data-testid="pr-timeline-entry"][data-kind="opened"]').isVisible();
    })
    .toBe(true);
});

// ---- Threads about a pull request (pr.task ask, explain and findings) ----

const selectedThread = (page: Page) => page.locator('[data-row-kind="thread"][aria-selected="true"]');

async function threadInvocations(kind: string): Promise<{ args: Record<string, string>; worktree: string | undefined }[]> {
  return (await invocations()).filter((i) => i.name === "pr.task" && i.args.kind === kind).map((i) => ({ args: i.args, worktree: i.context?.activeWorktreePath }));
}

// Explain's spinner while it starts, its args (no worktree from the page) and the started toast: src/components/pr/PullRequestSurface.test.tsx ("Explain this PR").
test("Explain this PR selects the new thread (the daemon's FocusThread), and the PR tab stays on the Pull Requests page", async ({ page }) => {
  await openPrBesidePage(page, 145);
  await page.getByTestId("pr-menu-button").click();
  await expect(page.getByTestId("pr-menu")).toBeVisible();

  await page.getByTestId("pr-menu-explain").click();
  // The daemon's FocusThread opens the new thread's tab in the focused pane and selects its row.
  await expect(selectedThread(page)).toHaveAttribute("data-row-key", /^s:s-[0-9a-f]{12}$/);
  const id = String(await selectedThread(page).getAttribute("data-row-key")).slice(2);
  await expect(page.locator(`[data-testid="thread-pane"][data-thread-id="${id}"]`)).toBeVisible();

  // The pull request's tab stays where it was: back on it, #145 (menu closed).
  await tabIn(page, PR_PANE, "t-pr-145").locator('[role="tab"]').click();
  await expect(page.getByTestId("pr-title")).toContainText("resize race");
  await expect(page.getByTestId("pr-menu")).toHaveCount(0);
});

// The composer under the header, Escape into the panel, Shift+Enter, Enter sending pr.task ask with the
// thread's worktree in the context: src/components/pr/PullRequestSurface.test.tsx ("Ask a question from a thread").
test("Ask from a thread's panel selects the new thread; back on that thread its panel keeps #145 without the composer", async ({ page }) => {
  // s-1 with #145 as its linked tab beside it.
  await openLayout(page, rowNode([paneNode("p-1", [threadTab("s-1")]), paneNode(PR_PANE, [prTab(145, "s-1")])], [0.55, 0.45]), PR_PANE);
  await expect(page.getByTestId("pr-surface")).toHaveAttribute("data-pr", `${SLUG}#145`);
  await page.getByTestId("pr-menu-button").click();
  await page.getByTestId("pr-menu-ask").click();
  const input = page.getByTestId("pr-ask-input");
  await expect(input).toBeFocused();
  await input.pressSequentially("Why does attach race the first output?");
  await page.keyboard.press("Enter");
  await expect(selectedThread(page)).toHaveAttribute("data-row-key", /^s:s-[0-9a-f]{12}$/);
  expect((await threadInvocations("ask")).map((i) => i.worktree)).toEqual([CF]);

  // Back on s-1 and its pull request's tab: #145, without the composer.
  await row(page, "s:s-1").click();
  await tabIn(page, PR_PANE, "t-pr-145").locator('[role="tab"]').click();
  await expect(page.getByTestId("pr-title")).toContainText("resize race");
  await expect(page.getByTestId("pr-ask")).toHaveCount(0);
});

// "Fix findings: a failure toasts the daemon's hint; a retry prepares the worktree and selects the thread":
// src/components/pr/PullRequestSurface.test.tsx ("Fix findings"); the new thread's selection is the daemon's FocusThread, kept in the Explain test above.
const askInput = (page: Page) => page.getByTestId("pr-ask-input");

async function openAsk(page: Page): Promise<void> {
  await page.getByTestId("pr-menu-button").click();
  await page.getByTestId("pr-menu-ask").click();
  await expect(askInput(page)).toBeFocused();
}

// "Ask from the Pull Requests page sends no worktree; while it starts, Cancel is disabled and Escape does
// nothing" and "a failed pr.task ask is toasted and keeps the question for a retry": src/components/pr/PullRequestSurface.test.tsx
// ("Ask from the Pull Requests page", "a failed pr.task ask").

test("choosing Ask again with the composer open focuses it; the menu reopened right after Ask stays open", async ({ page }) => {
  await openPrBesidePage(page, 145);
  await openAsk(page);
  await askInput(page).pressSequentially("draft");
  // Focus leaves the composer.
  await page.getByTestId("pr-title").click();
  await expect(askInput(page)).not.toBeFocused();

  await openAsk(page);
  await expect(askInput(page)).toHaveValue("draft");
  // And it stays there once the menu's close has run.
  await expect(page.getByTestId("pr-menu")).toHaveCount(0);
  await expect(askInput(page)).toBeFocused();

  // Reopened while the menu is still fading out from choosing Ask: it stays open.
  await page.getByTestId("pr-menu-button").click();
  await page.getByTestId("pr-menu-ask").click();
  await page.getByTestId("pr-menu-button").click();
  await expect(page.getByTestId("pr-menu")).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByTestId("pr-menu")).toBeVisible();
  await expect(page.getByTestId("pr-menu")).toHaveAttribute("data-state", "open");
  // A later close returns focus to the menu button, as usual.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("pr-menu")).toHaveCount(0);
  await expect(page.getByTestId("pr-menu-button")).toBeFocused();
  await expect(askInput(page)).toHaveValue("draft");
  // The ⋯ button still closes an open menu.
  await page.getByTestId("pr-menu-button").click();
  await expect(page.getByTestId("pr-menu")).toHaveAttribute("data-state", "open");
  await page.getByTestId("pr-menu-button").click();
  await expect(page.getByTestId("pr-menu")).toHaveCount(0);
});

// "a pull request's running threads show on every surface that shows it": src/components/pr/PullRequestSurface.test.tsx (same title).

test("at 280px the composer's hint fits and its field grows, then scrolls", async ({ page }) => {
  await openPrBesidePage(page, 145, 280);
  await openAsk(page);
  expect(await overflowX(page, "pr-ask")).toBeLessThanOrEqual(0);
  expect(await page.getByTestId("pr-ask-hint").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(inside(await boxOf(page, "pr-ask-send"), await boxOf(page, PANE))).toBe(true);

  const size = () => askInput(page).evaluate((el) => ({ height: el.clientHeight, scroll: el.scrollHeight }));
  const three = await size();
  await askInput(page).fill("1\n2\n3\n4\n5");
  const five = await size();
  expect(five.height).toBeGreaterThan(three.height);
  expect(five.scroll).toBeLessThanOrEqual(five.height);
  await askInput(page).fill(Array.from({ length: 12 }, (_, i) => `line ${String(i + 1)}`).join("\n"));
  const many = await size();
  // It stops growing, then scrolls.
  expect(many.height).toBeGreaterThanOrEqual(five.height);
  expect(many.scroll).toBeGreaterThan(many.height);
  await askInput(page).fill("short");
  expect((await size()).height).toBe(three.height);
});

// The merge menu's items, the default's tick, a pick as the default, the delete-branch note, the merge
// dialog's rows and Method, pr.merge's args with the head (sent confirmed once), the busy words, the
// toast; draft, read-only and merged pull requests; unchecking the branch, cancelling, a refusal; a
// fork's branch: src/components/pr/PullRequestSurface.test.tsx ("the merge button").
test("#142 merges from the side panel: a pick in the menu, then the merge dialog; the dashboard moves it to recently merged", async ({ page }) => {
  await openPrBesidePage(page, 142);
  await page.getByTestId("pr-merge-button-menu-button").click();
  await expect(page.getByTestId("pr-merge-button-menu")).toBeVisible();
  expect(inside(await boxOf(page, "pr-merge-button-menu"), await boxOf(page, PANE))).toBe(true);

  await page.getByTestId("pr-merge-method-squash").click();
  await expect(page.getByTestId("pr-merge-button-menu")).toHaveCount(0);
  await page.getByTestId("pr-merge-button").click();
  await expect(page.getByTestId("pr-merge-dialog")).toBeVisible();
  // Enter on the focused Merge merges.
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("pr-header")).toHaveAttribute("data-state", "merged");
  // The daemon announces the dashboard change: the row moves to recently merged.
  await expect(prRow(page, "merged", 142)).toBeVisible();
  await expect(prRow(page, "authored", 142)).toHaveCount(0);
});

test("at 280px the merge split button stays inside the header and its dropdown inside the panel", async ({ page }) => {
  await openPrBesidePage(page, 142, 280);
  await expect(page.getByTestId("pr-merge-button")).toBeVisible();
  await layoutFits(page);
  expect(inside(await boxOf(page, "pr-merge-button-split"), await boxOf(page, "pr-header"))).toBe(true);
  await page.getByTestId("pr-merge-button-menu-button").click();
  await expect(page.getByTestId("pr-merge-button-menu")).toBeVisible();
  expect(inside(await boxOf(page, "pr-merge-button-menu"), await boxOf(page, PANE))).toBe(true);
  const cut = await page.getByTestId("pr-merge-button-menu").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(cut).toBeLessThanOrEqual(0);
});

// ---- Review and its dialog (pr.review) ------------------

// The dialog's contents per viewer, the verdicts, the busy words, pr.review's args, a failed submit
// keeping the text, the chip and the review in Comments: src/components/pr/ReviewDialog.test.tsx,
// ReviewButton.test.tsx and PullRequestSurface.test.tsx ("Review and its dialog"). Here: what
// needs a browser, the focus on open, the chord, and focus coming back.
test("Review on #139 sits left of Auto-merge; its dialog opens with the comment box focused, cmd+Enter submits and focus comes back", async ({ page }) => {
  await openPrBesidePage(page, 139);
  const review = page.getByTestId("pr-review-button");
  await expect(review).toHaveText("Review");
  expect((await boxOf(page, "pr-review-button")).x).toBeLessThan((await boxOf(page, "pr-auto-merge-button")).x);
  await review.click();
  const dialog = page.getByTestId("pr-review-dialog");
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId("pr-review-dialog-input")).toBeFocused();
  // Enter is a newline; only cmd+Enter submits.
  await page.keyboard.type("Read it through.");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Ship it.");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Meta+Enter");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("pr-your-review")).toHaveText("You approved");
  expect((await invocations()).filter((i) => i.name === "pr.review").map((i) => i.args)).toEqual([{ repo: SLUG, number: "139", verdict: "approve", body: "Read it through.\nShip it.", head: "139".padEnd(40, "0") }]);
  // Focus is back on the button (now the chip), so the pane's keys keep working.
  await expect(page.getByTestId("pr-your-review")).toBeFocused();
  // Escape cancels.
  await page.getByTestId("pr-your-review").click();
  await expect(page.getByTestId("pr-review-dialog-input")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});
