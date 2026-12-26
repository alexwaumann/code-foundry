import { expect, test } from "@playwright/test";
import { mockPost, originalPrViews, resetMock } from "./fixtures";
import { openPrBesidePage } from "./shell-pages";

/**
 * A pull request answered from a stale copy: what only a browser shows, the surface's scroll
 * staying put when the fetch lands (in a pull request's tab). The tab, the cue, the banner and
 * the readiness: src/components/pr/PullRequestSurface.test.tsx.
 */

const SLUG = "alexwaumann/code-foundry";

test.beforeEach(async () => {
  await resetMock();
  await originalPrViews();
});

test("the fetch landing behind a stale copy leaves the panel where it was scrolled", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 500 });
  await openPrBesidePage(page, 145);
  await page.getByTestId("pr-tab-activity").click();
  const scrollTop = (to = -1) =>
    page.getByTestId("pr-surface").evaluate((surface, y) => {
      let el: Element = surface;
      while (!(el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY))) {
        if (!el.parentElement) throw new Error("the surface does not scroll");
        el = el.parentElement;
      }
      if (y >= 0) el.scrollTop = y;
      return el.scrollTop;
    }, to);
  // Scrolled into the header, above the timeline: a new entry at the timeline's top would move
  // what is under it, and scroll anchoring would then move scrollTop with it, as it should.
  // The timeline arrives after the tab is picked; until it has, the surface has nothing to scroll.
  await expect.poll(() => scrollTop(80).catch(() => -1)).toBeGreaterThan(40);
  const before = await scrollTop();

  await mockPost(`gh/pr-stale?repo=${SLUG}&number=145&ms=100&body=Added%20while%20the%20copy%20was%20stale`);
  await mockPost(`gh/pr-comment?repo=${SLUG}&number=145&body=A%20new%20comment`); // the event that brings the read of the copy
  await expect(page.getByTestId("pr-surface")).toContainText("A new comment");
  const landed = () =>
    page.evaluate(async () => {
      const w = window as unknown as { __cfModule: (p: string) => Promise<{ pullRequestDetailResource: { store: { getState: () => { entries: Record<string, { data: { body: string } | null } | undefined> } } } }> };
      const { pullRequestDetailResource } = await w.__cfModule("/src/stores/gh.ts");
      const d = pullRequestDetailResource.store.getState().entries["alexwaumann/code-foundry#145"]?.data;
      return d?.body.includes("Added while the copy was stale") ?? false;
    });
  await expect.poll(landed).toBe(true);
  expect(await scrollTop()).toBe(before);
  await expect(page.getByTestId("pr-tab-activity")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("pr-loading")).toHaveCount(0);
});
