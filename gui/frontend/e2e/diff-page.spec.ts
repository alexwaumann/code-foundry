import { expect, test, type FrameLocator, type Locator, type Page } from "@playwright/test";
import { mockPost, placeInPane, resetMock, SHOWN_PAGE, threadPrompt } from "./fixtures";
import { nativePages } from "./page-port";
import { layoutState, openShellApp, paneNode, paneOf, rowNode, seedLayout, threadTab, type LayoutNode } from "./shell";
import { diffButton, openPrPageBeside, pageIn } from "./prPages";
import { PR_PANE } from "./shell-pages";
import { diffTab, seedBeside, setPaneSize, stripTabs } from "./shell-surfaces";

/**
 * e2e/diff-viewer.spec.ts and e2e/pr-diff-tab.spec.ts, the originals of the Diff tabs, against
 * their built-in, the Diff Viewer (plugins/bundled/diff-viewer), in the app's panes. What only a real pane shows: the list beside or above with the pane's own
 * width, a long list and the commits scrolling inside themselves, the controls in reach at every
 * height, and a pull request's diff tab beside its tab.
 *
 * Not here, since the page's own spec (bundled-diff-viewer.spec.ts) has them: a live update that
 * keeps the list's place, the keys to the last file, and a tab opened at lines. The Diff button of
 * a pull request is plugin-diff-viewer.spec.ts's.
 */

/** The page of the tab in view. */
const viewer = (page: Page): FrameLocator => page.frameLocator(SHOWN_PAGE);
/** The frame of the page in view, as large as the tab's body. */
const frame = (page: Page): Locator => page.locator(SHOWN_PAGE);
const files = (page: Page) => viewer(page).getByRole("region", { name: "Files" });
const list = (page: Page) => viewer(page).getByRole("listbox", { name: "Changed files" });
/** The list's own scroller. */
const rows = (page: Page) => list(page).locator(".overflow-y-auto").first();
const shown = (page: Page) => viewer(page).locator("section.shown");
const right = (page: Page) => viewer(page).locator(".right");
const commitList = (page: Page) => viewer(page).getByRole("listbox", { name: "Commits" });
const commitRows = (page: Page) => commitList(page).locator(".overflow-y-auto").first();
const commitsToggle = (page: Page) => viewer(page).locator(".commits .heading");
const commitBand = (page: Page) => viewer(page).getByRole("region", { name: "Commit" });
const layout = async (page: Page) => ((await files(page).getAttribute("class")) ?? "").includes("beside") ? "rail" : "top";

async function box(at: Locator) {
  const found = await at.boundingBox();
  if (!found) throw new Error("no box");
  return found;
}

/** The Diff Viewer draws the Diff tabs, as their built-in. */
async function builtIn(page: Page): Promise<void> {
  await nativePages(page);
}

/** s-1's Diff tab in a pane right of the thread's, `width` px wide. */
async function openDiff(page: Page, width: number): Promise<void> {
  await builtIn(page);
  await seedBeside("s-1", [diffTab("s-1")]);
  await openShellApp(page);
  await setPaneSize(page, "p-2", width);
  await expect(list(page)).toBeVisible();
}

const setPanelWidth = (page: Page, width: number) => setPaneSize(page, "p-2", width);

/**
 * The heights of the page that the original's were sized to. A pane keeps 400 px (PANE_MINIMUM), and
 * the page has the tab's body and its own bar of sides in it, where the original's measure was under
 * that bar: so the shortest page there is is 328 px, the original's 250 px and the bar.
 */
const LEAST = 328;
const HEIGHTS = [600, 500, 432, 400, 360, LEAST];

/** Sizes the window so the page is `h` tall: what is around it does not change. */
async function pageHeight(page: Page, h: number): Promise<void> {
  const now = (await frame(page).boundingBox())?.height ?? 0;
  const window = page.viewportSize();
  await page.setViewportSize({ width: window?.width ?? 1440, height: (window?.height ?? 900) + Math.round(h - now) });
  await expect.poll(async () => Math.round((await frame(page).boundingBox())?.height ?? 0)).toBe(h);
}

/** `inner` lies wholly inside the page, so it can be seen and pressed. Boxes in a frame are the window's. */
async function inPage(page: Page, inner: Locator): Promise<void> {
  const a = await box(inner);
  const b = await box(frame(page));
  expect(a.y).toBeGreaterThanOrEqual(b.y - 1);
  expect(a.y + a.height).toBeLessThanOrEqual(b.y + b.height + 1);
}

/** The list's picked row is inside every box that scrolls around it, and the page. */
const cursorInView = (page: Page) =>
  list(page).evaluate((listbox) => {
    const row = listbox.querySelector('[aria-selected="true"]');
    if (!row) return false;
    const r = row.getBoundingClientRect();
    for (let p = row.parentElement; p; p = p.parentElement) {
      if (!/auto|scroll/.test(getComputedStyle(p).overflowY)) continue;
      const b = p.getBoundingClientRect();
      if (r.top < b.top - 1 || r.bottom > b.bottom + 1) return false;
    }
    return r.top >= 0 && r.bottom <= innerHeight;
  });

test.beforeEach(async ({ page }) => {
  await resetMock();
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("⇧⌘D in a thread shows its diff with the keyboard in the page", async ({ page }) => {
  await builtIn(page);
  await seedLayout(paneNode("p-1", [threadTab("s-1")]), "p-1");
  await openShellApp(page);
  const prompt = threadPrompt(page);
  await prompt.click();
  await page.keyboard.press("Meta+Shift+d");
  await expect(list(page)).toBeVisible();
  // The diff's tab is new: its page took the keyboard though its document was mounted again as the tab settled.
  await expect.poll(() => viewer(page).locator("body").evaluate(() => document.hasFocus())).toBe(true);
  await expect(prompt).not.toBeFocused();
});

/** Picks an item of a tab's menu. */
async function fromTabMenu(page: Page, tab: Locator, item: string): Promise<void> {
  await tab.click({ button: "right" });
  await page.getByTestId("shell-tab-menu").getByRole("menuitem", { name: item }).click();
}

/** A view that has the whole tab: nothing of the other is left in the flow above or below it. */
const wholeTab = { above: 0, below: 0 };

// While the user tries the built-in, the original is one switch away (PluginSurface.test.tsx has
// the switch): what the browser shows is that the page gives way to it in the whole pane, and comes back.
test("the tab menu switches to the original and back to the built-in", async ({ page }) => {
  await openDiff(page, 760);
  const pane = paneOf(page, "p-2");
  const tab = pane.locator('[data-testid="shell-tab"][data-kind="diff"]');
  await fromTabMenu(page, tab, "Switch to Original");
  await expect(pane.getByTestId("diff-surface")).toBeVisible();
  await expect.poll(() => placeInPane(pane.getByTestId("diff-surface"))).toEqual(wholeTab);
  // No page is in view: the thread beside is none.
  await expect(frame(page)).toHaveCount(0);
  await fromTabMenu(page, tab, "Switch to Built-in");
  await expect(pane.getByTestId("diff-surface")).toHaveCount(0);
  await expect(list(page)).toBeVisible();
  await expect.poll(() => placeInPane(pane.getByTestId("plugin-surface"))).toEqual(wholeTab);
});

test("a commit's diff switched to the original shows that commit in the whole pane", async ({ page }) => {
  await mockPost("compare/commits?count=5");
  await openDiff(page, 760);
  await commitsToggle(page).click();
  await commitList(page).getByText("Older commit 0002").click();
  await expect(commitBand(page)).toBeVisible();
  const pane = paneOf(page, "p-2");
  await fromTabMenu(page, pane.locator('[data-testid="shell-tab"][data-kind="diff"]'), "Switch to Original");
  await expect(pane.getByTestId("diff-surface").getByRole("button", { name: "All changes" })).toBeVisible();
  await expect.poll(() => placeInPane(pane.getByTestId("diff-surface"))).toEqual(wholeTab);
  await expect(frame(page)).toHaveCount(0);
});

test("the list follows its pane's own width, not the window's, and keeps the file on screen", async ({ page }) => {
  await openDiff(page, 760);
  expect(await layout(page)).toBe("rail");
  await list(page).getByRole("option").filter({ hasText: "README.md" }).click();
  await expect(shown(page)).toHaveAttribute("aria-label", "README.md");
  const rail = await box(files(page));
  const diff = await box(right(page));
  expect(Math.abs(rail.x + rail.width - diff.x)).toBeLessThanOrEqual(1);
  expect(rail.height).toBeGreaterThan(400);

  // The window stays as wide as it was: only the pane narrows.
  await setPanelWidth(page, 480);
  await expect.poll(() => layout(page)).toBe("top");
  await expect(shown(page)).toHaveAttribute("aria-label", "README.md");
  const top = await box(files(page));
  const under = await box(right(page));
  expect(Math.abs(top.y + top.height - under.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(top.width - under.width)).toBeLessThanOrEqual(1);

  await setPanelWidth(page, 760);
  await expect.poll(() => layout(page)).toBe("rail");
});

test("in a narrow pane the sides keep a few letters of their names, and their list stays inside the page", async ({ page }) => {
  await openDiff(page, 200);
  const names = viewer(page).locator(".bar .side .name");
  await expect(names).toHaveCount(2);
  for (const name of await names.all()) expect((await box(name)).width).toBeGreaterThanOrEqual(20);
  await viewer(page).getByRole("button", { name: /^Old side:/ }).click();
  const sides = viewer(page).locator(".sides");
  await expect(sides.getByRole("option").filter({ hasText: "Working tree" })).toBeVisible();
  const inside = await sides.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
  });
  expect(inside).toBe(true);
});

test("a side's list closes when the page loses the keyboard: a press elsewhere in the app, or its tab left", async ({ page }) => {
  await builtIn(page);
  await seedBeside("s-1", [diffTab("s-1"), { id: "t-usage", kind: "usage", title: "Usage" }]);
  await openShellApp(page);
  await expect(list(page)).toBeVisible();
  const sides = viewer(page).locator(".sides");
  const oldSide = viewer(page).getByRole("button", { name: /^Old side:/ });
  await oldSide.click();
  await expect(sides).toBeVisible();
  const prompt = threadPrompt(page);
  await prompt.click();
  await expect(sides).toHaveCount(0);
  // Closed so, the list gives its trigger no focus, which would take the keyboard back.
  await expect(prompt).toBeFocused();

  await oldSide.click();
  await expect(sides).toBeVisible();
  const tabs = stripTabs(paneOf(page, "p-2"));
  await tabs.nth(1).click();
  await tabs.first().click();
  await expect(list(page)).toBeVisible();
  await expect(sides).toHaveCount(0);
});

test("a long list is virtualized and scrolls inside itself, in both layouts", async ({ page }) => {
  await mockPost("compare/files?count=800");
  await openDiff(page, 760);
  await expect(list(page).getByRole("option").first()).toBeVisible();
  expect(await list(page).getByRole("option").count()).toBeLessThan(120);
  const height = await rows(page).evaluate((e) => e.clientHeight);
  expect(await rows(page).evaluate((e) => e.scrollHeight)).toBeGreaterThan(height * 4);
  await rows(page).evaluate((e) => { e.scrollTop = e.scrollHeight; });
  await expect(list(page).getByRole("option").filter({ hasText: "file-0799.ts" })).toBeVisible();
  await inPage(page, rows(page));

  await setPanelWidth(page, 480);
  await expect.poll(() => layout(page)).toBe("top");
  expect(await list(page).getByRole("option").count()).toBeLessThan(120);
  expect(await rows(page).evaluate((e) => e.clientHeight)).toBeLessThanOrEqual(150);
  expect((await box(shown(page))).height).toBeGreaterThan(300);
});

test("Commits sit at the foot of the list, and a long list scrolls inside itself in both layouts", async ({ page }) => {
  await mockPost("compare/commits?count=800");
  await openDiff(page, 760);
  const atFoot = async () => {
    const foot = await box(viewer(page).locator(".commits"));
    const all = await box(files(page));
    expect(Math.abs(foot.y + foot.height - (all.y + all.height))).toBeLessThanOrEqual(1);
  };
  await expect(commitsToggle(page)).toBeVisible();
  await expect(commitList(page)).toHaveCount(0);
  await atFoot();

  await commitsToggle(page).click();
  await expect(commitList(page).getByRole("option").first()).toBeVisible();
  expect(await commitList(page).getByRole("option").count()).toBeLessThan(120);
  await atFoot();
  expect((await box(rows(page))).height).toBeGreaterThanOrEqual(90);
  // The daemon lists 500 commits of a comparison (CompareCommitsMax), and the original's too: the mock
  // gives the original all of them.
  await commitRows(page).evaluate((e) => { e.scrollTop = e.scrollHeight; });
  await expect(commitList(page).getByText("Older commit 0499")).toBeVisible();
  await expect(viewer(page).getByText("First 500 of 800 commits")).toBeVisible();

  // On top the code keeps its share with the list open.
  await setPanelWidth(page, 480);
  await expect.poll(() => layout(page)).toBe("top");
  await expect(commitList(page)).toBeVisible();
  expect(await commitRows(page).evaluate((e) => e.clientHeight)).toBeLessThanOrEqual(90);
  expect((await box(shown(page))).height).toBeGreaterThan(180);
});

for (const [name, width] of [["top", 480], ["rail", 760]] as const) {
  test(`the Commits toggle stays in reach at every height, ${name}`, async ({ page }) => {
    await mockPost("compare/commits?count=20");
    await openDiff(page, width);
    await expect.poll(() => layout(page)).toBe(name);
    for (const h of HEIGHTS) {
      await pageHeight(page, h);
      await inPage(page, commitsToggle(page));
      await commitsToggle(page).click();
      await expect(commitList(page)).toBeVisible();
      await inPage(page, commitsToggle(page));
      await inPage(page, commitRows(page));
      await commitsToggle(page).click();
      await expect(commitList(page)).toHaveCount(0);
      await inPage(page, commitsToggle(page));
    }
    // Left open as the pane shrinks: it can still be folded.
    await pageHeight(page, 600);
    await commitsToggle(page).click();
    for (const h of HEIGHTS.slice(1)) {
      await pageHeight(page, h);
      await inPage(page, commitsToggle(page));
      await inPage(page, commitRows(page));
      await inPage(page, shown(page));
      // The file's header and some of its code, and in the rail some of the list.
      expect((await box(shown(page))).height).toBeGreaterThanOrEqual(70);
      if (name === "rail") expect((await box(rows(page))).height).toBeGreaterThanOrEqual(60);
    }
    await commitsToggle(page).click();
    await expect(commitList(page)).toHaveCount(0);
  });
}

test("a long subject leaves the diff in reach, and the band keeps its share of a short tab", async ({ page }) => {
  await mockPost("compare/commits?count=3&subject=8000");
  await openDiff(page, 480);
  await commitsToggle(page).click();
  await commitList(page).getByRole("option").first().click();
  await expect(commitBand(page)).toBeVisible();
  for (const [name, width] of [["top", 480], ["rail", 760]] as const) {
    await setPanelWidth(page, width);
    await expect.poll(() => layout(page)).toBe(name);
    for (const h of [800, 400, LEAST]) {
      await pageHeight(page, h);
      expect((await box(commitBand(page).locator(".subject"))).height).toBeLessThanOrEqual(44);
      expect((await box(commitBand(page))).height).toBeLessThanOrEqual(h * 0.4 + 1);
      await inPage(page, shown(page));
      if (h > LEAST) expect((await box(shown(page))).height).toBeGreaterThan(40);
    }
  }
});

test("a click on a commit keeps the rail and the place in the list, and All changes comes back", async ({ page }) => {
  await mockPost("compare/commits?count=80");
  await openDiff(page, 760);
  await commitsToggle(page).click();
  await expect(commitList(page).getByRole("option").first()).toBeVisible();
  await commitRows(page).evaluate((e) => { e.scrollTop = 600; });
  await commitList(page).getByText("Older commit 0020").click();
  await expect(commitBand(page)).toBeVisible();
  await expect(viewer(page).getByRole("button", { name: /^New side: e\d{6}$/ })).toBeVisible();
  expect(await commitRows(page).evaluate((e) => e.scrollTop)).toBe(600);
  // The message sits over the diff, not over the list.
  const band = await box(commitBand(page));
  const diff = await box(shown(page));
  expect(Math.abs(band.y + band.height - diff.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(band.x - diff.x)).toBeLessThanOrEqual(1);

  await viewer(page).getByRole("button", { name: "All changes" }).click();
  await expect(commitBand(page)).toHaveCount(0);
  await expect(viewer(page).getByRole("button", { name: "New side: Working tree" })).toBeVisible();
});

test("the list on top comes back on the current row, not at the top", async ({ page }) => {
  await mockPost("compare/files?count=30");
  await openDiff(page, 480);
  await expect.poll(() => layout(page)).toBe("top");
  const row = list(page).getByRole("option").filter({ hasText: "file-0024.ts" });
  await row.scrollIntoViewIfNeeded();
  await row.click();
  await expect(shown(page)).toHaveAttribute("aria-label", "generated/file-0024.ts");
  await viewer(page).getByRole("button", { name: "Hide files" }).click();
  await expect(list(page)).toHaveCount(0);
  await viewer(page).getByRole("button", { name: "Show files" }).click();
  await expect(list(page)).toBeVisible();
  await expect.poll(() => rows(page).evaluate((e) => e.scrollTop)).toBeGreaterThan(0);
  await expect.poll(() => cursorInView(page)).toBe(true);

  // The width takes the list away and brings it back too.
  await setPanelWidth(page, 760);
  await expect.poll(() => layout(page)).toBe("rail");
  await expect.poll(() => cursorInView(page)).toBe(true);
  await setPanelWidth(page, 480);
  await expect.poll(() => layout(page)).toBe("top");
  await expect.poll(() => cursorInView(page)).toBe(true);
});

// The sizes of diff-viewer.spec.ts's "the list on top leaves the code readable": alone in a pane, and in a
// pane over another, half the height.
for (const [name, w, h, stacked, listed, code] of [
  ["1280x800, alone", 1280, 800, false, true, 320],
  ["1280x900, a stacked split", 1280, 900, true, false, 140],
  ["1920x1080, a stacked split", 1920, 1080, true, true, 180],
] as const) {
  test(`the list on top leaves the code readable: ${name}`, async ({ page }) => {
    await mockPost("compare/files?count=40");
    await page.setViewportSize({ width: w, height: h });
    if (stacked) {
      await builtIn(page);
      const column: LayoutNode = { t: "split", id: "s-c", dir: "col", kids: [paneNode("p-2", [diffTab("s-1")]), paneNode("p-3", [{ id: "t-usage", kind: "usage", title: "Usage" }])], sizes: [0.5, 0.5] };
      await seedLayout(rowNode([paneNode("p-1", [threadTab("s-1")]), column], [0.55, 0.45]), "p-1");
      await openShellApp(page);
      await setPaneSize(page, "p-2", 480);
    } else {
      await openDiff(page, 480);
    }
    await expect(shown(page)).toBeVisible();
    await expect.poll(() => layout(page)).toBe("top");
    await expect(list(page)).toHaveCount(listed ? 1 : 0);
    const whole = await box(shown(page));
    const header = await box(shown(page).locator("header"));
    expect(whole.y + whole.height - (header.y + header.height)).toBeGreaterThanOrEqual(code);
  });
}

// #142: the mock's #145 has no head commit, which a page's read needs and the daemon always has.
const PR = 142;

/** The tabs of the pull request's pane, in strip order, and the one it shows. */
async function prPaneTabs(): Promise<{ kinds: string[]; active: string }> {
  const find = (n: LayoutNode | null): Extract<LayoutNode, { t: "pane" }> | null => (!n ? null : n.t === "pane" ? (n.id === PR_PANE ? n : null) : n.kids.map(find).find((x) => x) ?? null);
  const pane = find((await layoutState()).spaces[0]?.root ?? null);
  const tabs = (pane?.tabs ?? []) as { id: string; kind: string }[];
  return { kinds: tabs.map((t) => t.kind), active: tabs.find((t) => t.id === pane?.active)?.kind ?? "" };
}

test("a pull request's diff opens beside its tab, a second open shows that one, and the code scrolls", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await builtIn(page);
  await diffButton(await openPrPageBeside(page, PR, 760)).click();
  await expect.poll(prPaneTabs).toEqual({ kinds: ["pullrequest", "prdiff"], active: "prdiff" });
  const pane = paneOf(page, PR_PANE);
  await expect(pane.getByTestId("pr-diff")).toHaveCount(0);
  // The Pull Requests page beside is a page too: the viewer is the one in this pane.
  const files = async () => (await pageIn(page, PR_PANE)).getByRole("listbox", { name: "Changed files" });
  await expect(await files()).toBeVisible();
  await expect(pane.locator('[data-testid="shell-tab"][data-kind="prdiff"]')).toContainText(`Diff #${String(PR)}`);

  // Back on the pull request, the button shows the diff tab it has: no second one.
  await pane.locator('[data-testid="shell-tab"][data-kind="pullrequest"] [role="tab"]').click();
  await expect.poll(prPaneTabs).toEqual({ kinds: ["pullrequest", "prdiff"], active: "pullrequest" });
  await diffButton(await pageIn(page, PR_PANE)).click();
  await expect.poll(prPaneTabs).toEqual({ kinds: ["pullrequest", "prdiff"], active: "prdiff" });

  // The longest file's code scrolls inside the tab, under its header.
  await (await files()).getByRole("option").filter({ hasText: "greeting.ts" }).click();
  const viewerShown = (await pageIn(page, PR_PANE)).locator("section.shown");
  const code = viewerShown.getByRole("region");
  await expect(code.locator("[data-line-type='change-addition']").filter({ hasText: "RangeError" }).first()).toBeVisible();
  const header = await box(viewerShown.locator("header"));
  const at = await box(code);
  await page.mouse.move(at.x + 100, at.y + 100);
  await page.mouse.wheel(0, 400);
  await expect.poll(() => code.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  expect(await box(viewerShown.locator("header"))).toEqual(header);
});

// The app answers a refresh that could not ask GitHub with the copy it has and why: the diff stays.
test("a pull request's diff whose Refresh fails says so and keeps the files", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await builtIn(page);
  await diffButton(await openPrPageBeside(page, PR, 760)).click();
  const viewer = await pageIn(page, PR_PANE);
  await expect(viewer.getByRole("listbox", { name: "Changed files" })).toBeVisible();
  await mockPost("gh/pr-fail?command=pr.get");
  await viewer.getByRole("button", { name: "Refresh" }).click();
  await expect(viewer.locator(".notice")).toHaveText("Could not refresh: github graphql: 502 Bad Gateway");
  await expect(viewer.getByRole("listbox", { name: "Changed files" })).toBeVisible();
});

test("Review's button has the keyboard again when the app's dialog that it opened closes", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 700 });
  await builtIn(page);
  await diffButton(await openPrPageBeside(page, PR, 760)).click();
  const review = (await pageIn(page, PR_PANE)).locator("button.review");
  // A click does not focus a button in WebKit: the press tells the page which one opened the dialog.
  await review.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(review).toBeFocused();
  await expect.poll(() => review.evaluate(() => document.hasFocus())).toBe(true);
});

test("a pull request's diff switched to the original takes the whole pane, and switches back", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await builtIn(page);
  await diffButton(await openPrPageBeside(page, PR, 760)).click();
  await expect.poll(prPaneTabs).toEqual({ kinds: ["pullrequest", "prdiff"], active: "prdiff" });
  const pane = paneOf(page, PR_PANE);
  const tab = pane.locator('[data-testid="shell-tab"][data-kind="prdiff"]');
  await expect((await pageIn(page, PR_PANE)).getByRole("listbox", { name: "Changed files" })).toBeVisible();
  await fromTabMenu(page, tab, "Switch to Original");
  await expect(pane.getByTestId("pr-diff")).toBeVisible();
  await expect.poll(() => placeInPane(pane.getByTestId("pr-diff"))).toEqual(wholeTab);
  await fromTabMenu(page, tab, "Switch to Built-in");
  await expect(pane.getByTestId("pr-diff")).toHaveCount(0);
  await expect((await pageIn(page, PR_PANE)).getByRole("listbox", { name: "Changed files" })).toBeVisible();
  // The pull request's tab behind it keeps its own surface in this pane, hidden.
  await expect.poll(() => placeInPane(pane.getByTestId("plugin-surface").filter({ visible: true }))).toEqual(wholeTab);
});

