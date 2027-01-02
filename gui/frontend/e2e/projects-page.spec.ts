import { expect, test, type FrameLocator, type Locator, type Page, type Route } from "@playwright/test";
import { BACKGROUND, CF, composeProject, invocations, invokeAs, invoked, mockPost, mockUrl, openApp, resetMock, SHOWN_PAGE, threadsOpenAsTabs } from "./fixtures";
import { nativePages } from "./page-port";
import { pageIn } from "./prPages";
import { goToProject, navRow, openProjectsLayout, openProjectsPage, pageList, pageSection, projectsTab, shownProjectsPage } from "./projectsPages";
import { layoutState, openShellApp, paletteRun, paneNode, paneOf, rowNode } from "./shell";
import { openLayout, sizePane } from "./shell-pages";

/**
 * The Projects tab as the app's own plugin draws it (plugins/bundled/projects), against the mock
 * daemon: what only a browser shows. What the pages decide (columns by width, sentences, order,
 * what a menu lists) is the package's own tests (plugins/bundled/projects/test). The mock's
 * projects: code-foundry (repo-cf) and ghostty-playground (repo-gp) on GitHub, dotfiles (repo-dot,
 * a remote that is not GitHub), sketches (repo-sk, git without a remote) and writing (repo-wr,
 * no git).
 */

test.beforeEach(async () => {
  await resetMock();
  // A spec about thread tabs: a reset is a new home, on Panes.
  await threadsOpenAsTabs();
});

const FEAT = `${CF}.worktrees/feat-sidebar`;
const FIX_RESIZE = `${CF}.worktrees/fix-resize`;
// POST /__mock/leftovers: three leftovers (SPIKE, COPY, exp/shaders).
const SPIKE = "/Users/dev/.code-foundry/worktrees/alexwaumann/code-foundry/cf-perf-spike";
const COPY = "/Users/dev/.code-foundry/worktrees/alexwaumann/code-foundry/cf-old-copy";
// With clean=1, one more that the cleanup removes.
const USAGE = "/Users/dev/.code-foundry/worktrees/alexwaumann/code-foundry/cf-usage-polish";

/** The header cells of the table under section heading `heading`. */
const heads = (frame: FrameLocator, heading: string): Locator =>
  frame.locator(`xpath=//h2[normalize-space()="${heading}"]/../following-sibling::div[1]//div[contains(@class,"text-overline")]/span`);

/** The page's content column (the header's sibling), whose width the columns go by. */
const content = (frame: FrameLocator): Locator => frame.locator("section > header + div").first();

/** A colour as the frame's document computes it, for a background to compare with. */
function tints(frame: FrameLocator): Promise<{ none: string; full: string; half: string }> {
  return frame.locator("body").evaluate(() => {
    const probe = (value: string) => {
      const d = document.createElement("div");
      d.style.backgroundColor = value;
      document.body.append(d);
      const c = getComputedStyle(d).backgroundColor;
      d.remove();
      return c;
    };
    return { none: probe("transparent"), full: probe("var(--cf-control-hover)"), half: probe("color-mix(in oklab, var(--cf-control-hover) 50%, transparent)") };
  });
}

/** A checkout's Diff tab, unlinked (as a checkout menu's Show changes opens it from a project's page). */
const diffTab = (path: string): Record<string, unknown> => ({ id: "t-diff", kind: "diff", params: { project: "repo-cf", worktree: path }, title: "Diff · code-foundry" });

/** code-foundry's page in the Projects tab (pane p-1) with a checkout's Diff tab in a pane to its right (p-2). */
async function pageBesideDiff(page: Page, path: string): Promise<FrameLocator> {
  const frame = await openProjectsLayout(page, rowNode([paneNode("p-1", [projectsTab({ project: "repo-cf" })]), paneNode("p-2", [diffTab(path)])], [0.55, 0.45]), "p-1");
  await expect(pageSection(frame, "code-foundry")).toBeVisible();
  return frame;
}

test("narrowing drops Activity, then Updated, then Default branch; Needs a look stays", async ({ page }) => {
  await mockPost("workspace?name=login&projects=repo-cf,repo-gp");
  const frame = await openProjectsPage(page);
  // Sizes the window so the page's content column is `width` wide.
  const contentWidth = async (width: number) => {
    const now = await content(frame).evaluate((el) => el.clientWidth);
    const vp = page.viewportSize() ?? { width: 1280, height: 800 };
    await page.setViewportSize({ width: vp.width + width - now, height: vp.height });
    await expect.poll(() => content(frame).evaluate((el) => el.clientWidth)).toBe(width);
  };
  const steps: [number, string[], string[]][] = [
    [900, ["Project", "Activity", "Default branch", "Needs a look", "Updated"], ["Workspace", "Activity", "Projects", "Contents", "Updated"]],
    [800, ["Project", "Default branch", "Needs a look", "Updated"], ["Workspace", "Projects", "Contents", "Updated"]],
    [650, ["Project", "Default branch", "Needs a look"], ["Workspace", "Projects", "Contents"]],
    [560, ["Project", "Needs a look"], ["Workspace", "Projects"]],
  ];
  for (const [width, projects, workspaces] of steps) {
    await contentWidth(width);
    await expect(heads(frame, "Projects")).toHaveText(projects);
    await expect(heads(frame, "Workspaces")).toHaveText(workspaces);
  }
  // The cells follow their headers, and what needs a look still shows.
  const cf = navRow(frame, "p:repo-cf");
  await expect(cf.locator("span.grid > span")).toHaveCount(2);
  await expect(cf.locator("span.grid > span").last()).toHaveText("2 PRs");
  await expect(navRow(frame, "p:repo-sk").getByRole("button", { name: "Publish to GitHub" })).toBeVisible();
});

test("keyboard: a project page's list has the keyboard; Shift+F10 opens the cursor row's menu, Escape returns", async ({ page }) => {
  const frame = await openProjectsPage(page);
  await goToProject(frame, "repo-cf", "code-foundry");
  await expect(pageList(frame)).toBeFocused();
  // The list has the keyboard before its rows come: End then has nowhere to go.
  await expect(pageList(frame).locator('[role="option"]').first()).toBeVisible();
  await page.keyboard.press("End");
  await page.keyboard.press("Shift+F10");
  const menu = frame.locator('.menu[role="menu"]');
  await expect(menu).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(menu.locator('[role="menuitem"][data-highlighted]')).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(pageList(frame)).toBeFocused();
});

test("a checkout menu's Open in Finder hovers as two blocks: text bright with › dim, › bright with its submenu open", async ({ page }) => {
  const frame = await openProjectsPage(page, { project: "repo-cf" });
  await navRow(frame, `pw:${FEAT}`).click({ button: "right" });
  const split = frame.locator(".menu .open-in-item");
  const more = split.locator("[data-open-in-more]");
  const submenu = frame.locator(".menu-open-in");
  const bg = (pseudo: "::before" | "::after", el = split) => el.evaluate((e, p) => getComputedStyle(e, p).backgroundColor, pseudo);
  // Geometry: the › block is the item's last 32px at its full height; the left block ends 34px short.
  const geo = await more.evaluate((e) => {
    const a = getComputedStyle(e, "::after");
    const item = e.closest('[role="menuitem"]') as HTMLElement;
    return { w: a.width, h: a.height, itemH: `${String(item.offsetHeight)}px`, right: getComputedStyle(item, "::before").right };
  });
  expect(geo).toEqual({ w: "32px", h: geo.itemH, itemH: geo.itemH, right: "34px" });
  const none = await bg("::before");
  await split.hover({ position: { x: 20, y: 8 } });
  await expect(submenu).toHaveCount(0);
  const bright = await bg("::before");
  const half = await bg("::after", more);
  expect(new Set([none, bright, half]).size).toBe(3);
  await more.hover();
  await expect(submenu).toBeVisible();
  await expect.poll(() => bg("::after", more)).toBe(bright);
  await expect.poll(() => bg("::before")).toBe(half);
  // Back on its text: the submenu closes; a click there reveals and closes the menu.
  await split.hover({ position: { x: 20, y: 8 } });
  await expect(submenu).toHaveCount(0);
  await split.click({ position: { x: 20, y: 8 } });
  await expect(frame.locator(".menu")).toHaveCount(0);
});

test("narrow: with the Diff tab open, Sync and the slug drop and Open in Finder shows its icon only", async ({ page }) => {
  const frame = await pageBesideDiff(page, FEAT);
  const slug = frame.getByText("alexwaumann/code-foundry", { exact: true });
  const finder = frame.locator(".split-main");
  await expect(heads(frame, "Checkouts").filter({ hasText: /^Sync$/ })).toHaveCount(0);
  await expect(heads(frame, "Checkouts").last()).toHaveText("Pull request");
  await expect(slug).toHaveCount(0);
  await expect(frame.locator(".title-checks")).toBeVisible();
  await expect(finder).toHaveText("");
  // The table drops by its own width (model.ts checkoutColumns).
  const w = await frame.locator("xpath=//h2[normalize-space()=\"Checkouts\"]/../following-sibling::div[1]").evaluate((e) => e.getBoundingClientRect().width);
  expect(await heads(frame, "Checkouts").filter({ hasText: /^Threads$/ }).count()).toBe(w >= 720 ? 1 : 0);
  // Closing the Diff tab (its pane goes with it) gives the room back.
  await paneOf(page, "p-2").getByTestId("shell-tab-close").click();
  await expect(paneOf(page, "p-2")).toHaveCount(0);
  await expect(heads(frame, "Checkouts").filter({ hasText: /^Sync$/ })).toHaveCount(1);
  await expect(slug).toBeVisible();
  await expect(finder).toHaveText("Open in Finder");
});

test("Details' Open in Finder: two blocks with a 2px seam, the one under the pointer bright, the other half; menu open: only the ⋯", async ({ page }) => {
  const frame = await openProjectsPage(page, { project: "repo-cf" });
  const main = frame.locator(".split-main");
  const more = frame.locator(".split-more");
  const tint = await tints(frame);
  expect(new Set(Object.values(tint)).size).toBe(3);
  const lit = () => Promise.all([main.evaluate((el) => getComputedStyle(el).backgroundColor), more.evaluate((el) => getComputedStyle(el).backgroundColor)]);
  const [a, b] = await Promise.all([main.boundingBox(), more.boundingBox()]);
  expect(Math.round((b?.x ?? 0) - ((a?.x ?? 0) + (a?.width ?? 0)))).toBe(2);
  expect(await lit()).toEqual([tint.none, tint.none]);
  await main.hover();
  await expect.poll(lit).toEqual([tint.full, tint.half]);
  await more.hover();
  await expect.poll(lit).toEqual([tint.half, tint.full]);
  await more.click();
  await expect(frame.locator(".menu-open-in")).toBeVisible();
  await expect.poll(lit).toEqual([tint.none, tint.full]);
  await main.hover({ force: true });
  await expect.poll(lit).toEqual([tint.none, tint.full]);
});

test("the Projects tab keeps its page across a reload; the + menu focuses the space's one tab, on the index", async ({ page }) => {
  let frame = await openProjectsPage(page);
  await goToProject(frame, "repo-dot", "dotfiles");
  // The page is the tab's location (its params, in the daemon's layout): a reload shows it again.
  await openShellApp(page);
  frame = await pageIn(page, "p-1");
  await expect(pageSection(frame, "dotfiles")).toBeVisible();
  const projectsTabs = async () => {
    const root = (await layoutState()).spaces[0]?.root;
    return root?.t === "pane" ? root.tabs.filter((t) => t.kind === "projects").length : -1;
  };
  // A thread takes the pane; the + menu's Projects focuses the same tab, on the index.
  await page.locator('[data-row-key="s:s-1"]').click();
  await expect(page.locator('[data-testid="thread-pane"][data-thread-id="s-1"]')).toBeVisible();
  await paneOf(page, "p-1").getByTestId("pane-plus").click();
  await page.getByTestId("pane-plus-menu").locator('[data-item="projects"]').click();
  frame = await pageIn(page, "p-1");
  await expect(pageSection(frame, "Projects")).toBeVisible();
  expect(await projectsTabs()).toBe(1);
});

test("a page's scroll position comes back to it in the tab; another project's page starts at the top", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 420 });
  const frame = await openProjectsPage(page);
  await goToProject(frame, "repo-cf", "code-foundry");
  // Its headings come before its checkouts' rows, which make the page taller: the bottom is where
  // it ends once they are in.
  await expect(pageList(frame).locator('[role="option"]').first()).toBeVisible();
  const scrollY = () => frame.locator("body").evaluate(() => scrollY);
  const top = await frame.locator("body").evaluate(() => {
    scrollTo(0, document.documentElement.scrollHeight);
    return scrollY;
  });
  expect(top).toBeGreaterThan(0);
  await frame.locator("button.crumb").click();
  await expect(pageSection(frame, "Projects")).toBeVisible();
  await navRow(frame, "p:repo-cf").click();
  await expect(pageSection(frame, "code-foundry")).toBeVisible();
  await expect.poll(scrollY).toBe(top);
  // Another project's page starts at the top.
  await frame.locator(".page-picker").click();
  await frame.locator(".picker-menu").getByRole("menuitem", { name: /ghostty-playground/ }).click();
  await expect(pageSection(frame, "ghostty-playground")).toBeVisible();
  expect(await scrollY()).toBe(0);
});

// The narrowest pane the app allows (src/shell/geometry/rects.ts PANE_MINIMUM).
const NARROWEST_PANE = 480;

test("the narrowest pane: Clean up… stays inside it, and nothing scrolls the page sideways, whatever has the focus or is pressed", async ({ page }) => {
  await mockPost("leftovers?project=repo-cf&clean=1");
  const frame = await pageBesideDiff(page, FEAT);
  await sizePane(page, "p-1", NARROWEST_PANE);
  const body = frame.locator("body");
  // Every box in the page that scrolls sideways, or could: how far past its width, and how far scrolled.
  const sideways = () =>
    body.evaluate((b) => {
      const doc = b.ownerDocument;
      const boxes = [doc.scrollingElement, ...doc.querySelectorAll<HTMLElement>("*")].filter((el): el is Element => !!el && (el === doc.scrollingElement || /auto|scroll/.test(getComputedStyle(el).overflowX)));
      return { over: Math.max(0, ...boxes.map((el) => el.scrollWidth - el.clientWidth)), left: Math.max(0, ...boxes.map((el) => el.scrollLeft)) };
    });
  await expect.poll(sideways).toEqual({ over: 0, left: 0 });
  const cleanup = frame.getByRole("button", { name: "Clean up…" });
  await expect(cleanup).toBeVisible();
  expect(await cleanup.evaluate((el) => el.getBoundingClientRect().right <= el.ownerDocument.documentElement.clientWidth)).toBe(true);
  const focusables = frame.locator("button:visible, a[href]:visible, input:visible, [tabindex]:not([tabindex='-1']):visible");
  const n = await focusables.count();
  expect(n).toBeGreaterThan(5);
  for (let i = 0; i < n; i++) {
    await focusables.nth(i).focus();
    expect(await sideways(), `focus ${String(i)}`).toEqual({ over: 0, left: 0 });
  }
  // A page's worktree.cleanup: the app asks first, and the page waits under its dialog until it closes.
  await cleanup.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect.poll(sideways).toEqual({ over: 0, left: 0 });
});

test("a leftover's Remove worktree and Clean up… are the app's own dialogs; the keyboard comes back to the list", async ({ page }) => {
  await mockPost("leftovers?project=repo-cf&clean=1");
  const frame = await openProjectsPage(page, { project: "repo-cf" });
  // By keyboard: the cursor to cf/perf-spike (the last but one row), its menu, the menu's last item
  // (Remove worktree), then Escape.
  await navRow(frame, `pw:${SPIKE}`).click();
  await expect(pageList(frame)).toBeFocused();
  for (const key of ["End", "ArrowUp", "ArrowUp", "Shift+F10"]) await page.keyboard.press(key);
  await expect(frame.locator('.menu[role="menu"]')).toBeVisible();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("remove-worktree-dialog")).toContainText("code-foundry @ cf/perf-spike");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("remove-worktree-dialog")).toHaveCount(0);
  await expect(pageList(frame)).toBeFocused();
  expect(await pageList(frame).evaluate((el) => el.matches(":focus-visible"))).toBe(true);
  // Clean up… picks in the app's dialog; the row going says what went, so no toast says it too.
  const merged = navRow(frame, `pw:${USAGE}`);
  await expect(merged).toBeVisible();
  await frame.getByRole("button", { name: "Clean up…" }).click();
  await page.getByTestId("cleanup-dialog").getByTestId("cleanup-ok").click();
  await expect(merged).toHaveCount(0);
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Removed" })).toHaveCount(0);
  // The row goes as the page's watch shows the run ahead of its end: the run, which fetches first,
  // ends when the daemon no longer lists the worktree. A run still going would remove the next
  // test's cf/usage-polish after its reset.
  await expect.poll(async () => (await invokeAs("", "worktree.list", { project: "repo-cf" })).resultJson.includes(USAGE)).toBe(false);
});

/**
 * What the pages of `page` hear refused (code and words) and the toasts they post, in each page's
 * window as `__refused` and `__toasts`: the refusals from what the shell hands the page's relay
 * (browserPageRelay.js), by a listener before the relay's; the toasts from the page's port, whose
 * postMessage the relay and the page's kit take after this.
 */
const recordPages = (page: Page) =>
  page.addInitScript(() => {
    const heard: { code: string; error: string }[] = [];
    const toasts: unknown[] = [];
    Object.assign(window, { __refused: heard, __toasts: toasts });
    addEventListener("message", (e: MessageEvent<{ cfHost?: string; data?: { result?: { ok?: boolean; code?: string; error?: string } } } | null>) => {
      const r = e.data?.cfHost === "post" ? e.data.data?.result : undefined;
      if (r?.ok === false) heard.push({ code: r.code ?? "", error: r.error ?? "" });
    }, true);
    const post = Object.getOwnPropertyDescriptor(MessagePort.prototype, "postMessage")?.value as (...args: unknown[]) => void;
    MessagePort.prototype.postMessage = function (this: MessagePort, ...args: unknown[]) {
      const sent = args[0] as { type?: string; command?: string; args?: unknown } | null;
      if (sent?.type === "cf:view:invoke" && sent.command === "notification.post") toasts.push(sent.args);
      Reflect.apply(post, this, args);
    } as typeof MessagePort.prototype.postMessage;
  });

/** Resolves once the page has taken what its port had for it: a message of its own, posted after, comes after it. */
const pageCaughtUp = (frame: FrameLocator) =>
  frame.locator("body").evaluate(() => new Promise<void>((resolve) => {
    const c = new MessageChannel();
    c.port1.onmessage = () => { resolve(); };
    c.port2.postMessage(0);
  }));

// The worktree removed behind the dialog's back (from the command line here): the dialog closes, as
// there is nothing left to ask, and the page that asked hears a cancel, which it keeps quiet about.
// It used to hear that the window could not show the dialog, and said so in a toast.
test("a leftover's Remove worktree dialog whose worktree the command line removes closes, and no toast comes up", async ({ page }) => {
  await mockPost("leftovers?project=repo-cf");
  await recordPages(page);
  const frame = await openProjectsPage(page, { project: "repo-cf" });
  const row = navRow(frame, `pw:${SPIKE}`);
  await row.hover();
  await row.getByRole("button", { name: "Remove worktree" }).click();
  await expect(page.getByTestId("remove-worktree-dialog")).toContainText("code-foundry @ cf/perf-spike");
  expect((await invokeAs("", "worktree.delete", { worktree: SPIKE }, true)).ok).toBe(true);
  await expect(page.getByTestId("remove-worktree-dialog")).toHaveCount(0);
  await expect(row).toHaveCount(0);
  // The page has its answer, which the window hands it once its watches have caught up.
  const inPage = <T,>(read: () => T) => frame.locator("body").evaluate(read);
  await expect.poll(() => inPage(() => (window as { __refused?: unknown[] }).__refused)).toEqual([{ code: "cancelled", error: "the worktree was removed while its dialog was open" }]);
  // Once it has taken it, a toast that it gave would have gone out to the window already.
  await pageCaughtUp(frame);
  expect(await inPage(() => (window as { __toasts?: unknown[] }).__toasts)).toEqual([]);
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
});

/**
 * The daemon's answers to a call of `command`: the page's (its context names the page), else the
 * window's. forPlayground answers the first such call for ghostty-playground, which has nothing to
 * clean up (the same length, so the message stays whole), and lets the others through: the page
 * gives its arguments as JSON, the window as protobuf strings, where the id has no quotes.
 */
const callOf = (page: Page, command: string, who: "page" | "window", handle: (route: Route, body: Buffer) => Promise<void>) =>
  page.route("**/codefoundry.v1.CommandService/Invoke", async (route) => {
    const body = route.request().postDataBuffer() ?? Buffer.alloc(0);
    const mine = body.includes(command) && body.includes(who === "page" ? "page:projects" : "window");
    await (mine ? handle(route, body) : route.fallback());
  });
const forPlayground = (id = '"repo-cf"') => {
  let once = true;
  return (route: Route, body: Buffer) => {
    const swap = once;
    once = false;
    return route.continue(swap ? { postData: Buffer.from(body.toString("latin1").replaceAll(id, id.replace("repo-cf", "repo-gp")), "latin1") } : {});
  };
};

test("Clean up… with nothing that would go says so and opens no dialog, also when the window finds nothing by then; Fetch and look again asks once more", async ({ page }) => {
  await mockPost("leftovers?project=repo-cf&clean=1");
  await recordPages(page);
  const frame = await openProjectsPage(page, { project: "repo-cf" });
  const inPage = <T,>(read: () => T) => frame.locator("body").evaluate(read);
  const posted = () => inPage(() => ((window as { __toasts?: { title?: string }[] }).__toasts ?? []).map((t) => t.title));
  // The worktree went between the page's count and the click: the daemon finds nothing to ask, and
  // answers that none went, which the page says with a fetch and a look again.
  await callOf(page, "worktree.cleanup", "page", forPlayground());
  await frame.getByRole("button", { name: "Clean up…" }).click();
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "No merged worktrees" });
  await expect(toast).toBeVisible();
  await expect(page.getByTestId("cleanup-dialog")).toHaveCount(0);
  // This time the daemon finds it, and the window's own look finds nothing by then: the same, and
  // no refusal.
  await callOf(page, "worktree.cleanable", "window", forPlayground("repo-cf"));
  await toast.getByRole("button", { name: "Fetch and look again" }).click();
  await expect.poll(posted).toEqual(["No merged worktrees", "No merged worktrees"]);
  expect(await inPage(() => (window as { __refused?: unknown[] }).__refused)).toEqual([]);
  await expect(page.getByTestId("cleanup-dialog")).toHaveCount(0);
  await toast.last().getByRole("button", { name: "Fetch and look again" }).click();
  await expect(page.getByTestId("cleanup-dialog")).toBeVisible();
});

test("Clean up… that the window cannot show says why, not that nothing would go", async ({ page }) => {
  await mockPost("leftovers?project=repo-cf&clean=1");
  const frame = await openProjectsPage(page, { project: "repo-cf" });
  // The window's own list of what would go fails: it answers the page unavailable, with that error.
  await callOf(page, "worktree.cleanable", "window", (route) => route.abort());
  await frame.getByRole("button", { name: "Clean up…" }).click();
  const toasts = page.locator("[data-sonner-toast]");
  await expect(toasts.filter({ hasText: "could not show the Clean Up Worktrees dialog" })).toBeVisible();
  await expect(toasts.filter({ hasText: "No merged worktrees" })).toHaveCount(0);
  await expect(page.getByTestId("cleanup-dialog")).toHaveCount(0);
});

test("Worktrees without threads: at the width Show diff leaves, the reason truncates and the icons stay; the menu opens the archived thread", async ({ page }) => {
  await mockPost("leftovers?project=repo-cf");
  const frame = await pageBesideDiff(page, COPY);
  const reasonOf = (path: string) => navRow(frame, `pw:${path}`).locator("span.text-body-sm.truncate");
  const reason = reasonOf(COPY);
  // One Branch column for the header and every row (a subgrid), as wide as the longest branch:
  // every Why it stayed starts at the same x.
  const table = frame.locator("xpath=//h2[normalize-space()=\"Worktrees without threads\"]/../following-sibling::div[1]");
  const reasonsX = await table.locator('[role="option"] span.text-body-sm.truncate').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().x)));
  const headX = await table.locator(".text-overline > span").nth(1).evaluate((el) => Math.round(el.getBoundingClientRect().x));
  expect(reasonsX.length).toBeGreaterThan(1);
  expect(new Set([...reasonsX, headX]).size).toBe(1);
  // The page's content about 480px wide.
  await sizePane(page, "p-1", 520);
  await expect.poll(() => reason.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await expect(table.locator(".text-overline")).toHaveText(/Branch\s*Why it stayed/);
  // Why it stayed keeps its floor (10rem, or 35% of a narrower table) before the branch gives way.
  const tableWidth = await table.evaluate((el) => el.getBoundingClientRect().width);
  expect(await reason.evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThanOrEqual(Math.min(160, tableWidth * 0.35) - 0.5);
  // The icons stay inside the row, at its right end.
  const row = navRow(frame, `pw:${COPY}`);
  const box = await row.boundingBox();
  const remove = await row.getByRole("button", { name: "Remove worktree" }).boundingBox();
  expect(box && remove && remove.x + remove.width <= box.x + box.width).toBe(true);
  await expect(row.getByRole("button", { name: "Show diff" })).toBeVisible();

  // Opened, not unarchived: a global page may not unarchive (its tab offers that).
  await navRow(frame, `pw:${SPIKE}`).click({ button: "right" });
  await frame.locator(".menu").getByRole("menuitem", { name: "Open “Profile the renderer”" }).click();
  await expect(paneOf(page, "p-1").locator('[data-testid="shell-tab"][data-kind="thread"][data-active]')).toHaveText("Profile the renderer");
  await expect(paneOf(page, "p-1").getByTestId("thread-pane")).toBeVisible();
});

test("the Search add field keeps its keys: arrows pick a suggestion, Enter adds it for this project, cmd+Enter for all", async ({ page }) => {
  const frame = await openProjectsPage(page, { project: "repo-cf" });
  const field = frame.getByRole("combobox", { name: "Add a pattern" });
  const pattern = (text: string) => frame.locator(".include-list > div").filter({ has: frame.getByText(text, { exact: true }) });
  await field.click();
  const pop = frame.locator(".suggestions");
  await expect(pop).toBeVisible();
  // Over the page, below the field (it keeps room below itself, though it is the page's last thing), inside the page's view.
  const [at, box, view] = await Promise.all([field.boundingBox(), pop.boundingBox(), frame.owner().boundingBox()]);
  if (!at || !box || !view) throw new Error("not laid out");
  expect(box.y).toBeGreaterThanOrEqual(at.y + at.height - 1);
  expect(box.y >= view.y - 1 && box.y + box.height <= view.y + view.height + 1).toBe(true);
  await page.keyboard.type("scratch");
  await expect(pop.getByRole("option").first()).toContainText("docs/scratch");
  await page.keyboard.press("ArrowDown");
  await expect(field).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(pattern("docs/scratch/")).toHaveCount(1);
  await expect(pattern("docs/scratch/")).not.toContainText("all projects");

  await page.keyboard.type("*.log");
  await page.keyboard.press("Meta+Enter");
  await expect(pattern("*.log")).toContainText("all projects");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("");
});

for (const scheme of ["dark", "light"] as const) {
  test(`${scheme}: Details' Copy path turns to a check in the success colour`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    const frame = await openProjectsPage(page, { project: "repo-cf" });
    const copy = frame.locator("button.copy-path");
    await copy.click();
    await expect(copy).toHaveAccessibleName("Copied");
    const [check, success] = await Promise.all([
      copy.locator("svg[data-copied]").evaluate((svg) => getComputedStyle(svg).color),
      frame.locator("body").evaluate(() => {
        const probe = document.createElement("span");
        probe.style.color = "var(--cf-success-text)";
        document.body.append(probe);
        const c = getComputedStyle(probe).color;
        probe.remove();
        return c;
      }),
    ]);
    expect(check).toBe(success);
  });
}

test("a checkout's New thread here opens the composer on that worktree, with the keyboard; a send starts the thread there", async ({ page }) => {
  const frame = await openProjectsPage(page, { project: "repo-cf" });
  await navRow(frame, `pw:${FIX_RESIZE}`).click({ button: "right" });
  await frame.locator(".menu").getByRole("menuitem", { name: "New thread here" }).click();
  await expect(page.getByTestId("composer-project-name")).toHaveText("code-foundry");
  await expect(page.getByTestId("composer-worktree")).toHaveText("fix/resize");
  // No base ref for an existing worktree.
  await expect(page.getByTestId("composer-base")).toHaveCount(0);
  await expect(page.getByTestId("composer-input")).toBeFocused();
  await page.keyboard.type("Fix the resize race");
  await page.keyboard.press("Enter");
  const last = await invoked("thread.new");
  // compose: the window shell's composer tab, which becomes the thread's tab.
  expect(last.args).toEqual({ ...BACKGROUND, project: "repo-cf", worktree: FIX_RESIZE, model: "claude-opus-5-5[1m]", effort: "medium", permission: "auto", prompt: "Fix the resize race", compose: expect.any(String) as unknown as string });
  // The thread is the newest row, in that worktree, selected and shown.
  const created = page.locator('[data-row-kind="thread"][aria-selected="true"]');
  await expect(created).toBeVisible();
  await expect(created.getByTestId("row-branch")).toHaveText("fix/resize");
  const key = await created.getAttribute("data-row-key");
  // Starting, it sits under Working; once idle it is the newest idle thread: first in its
  // group, right below the waiting ones.
  const firstIdle = () =>
    page
      .getByTestId("thread-list")
      .locator('[data-row-key][data-section="idle"]')
      .evaluateAll((els) => els[0]?.getAttribute("data-row-key"));
  await expect.poll(firstIdle).toBe(key);
  await expect(page.getByTestId("thread-pane")).toHaveAttribute("data-thread-id", (key ?? "").slice(2));
});

// A page that leaves on its own changes its own tab: project.open acts on the space in front and
// takes a click in the page, so through it the page could move the front space's tab, or stay put.
test("a project removed by the CLI while its page shows: the page is on the index, by its own tab", async ({ page }) => {
  const frame = await openProjectsPage(page, { project: "repo-dot" });
  await expect(pageSection(frame, "dotfiles")).toBeVisible();
  expect((await invokeAs("", "project.remove", { project: "repo-dot" }, true)).ok).toBe(true);
  await expect(pageSection(frame, "Projects")).toBeVisible();
  expect((await invocations()).filter((i) => i.name === "project.open" || i.name === "workspace.open")).toEqual([]);
});

test("a project whose folder went says so on its row and its page, and the page fills in again once the folder is back", async ({ page }) => {
  const gp = "/Users/dev/src/ghostty-playground";
  const frame = await openProjectsPage(page);
  await mockPost(`fs/remove?path=${encodeURIComponent(gp)}`);
  await expect(navRow(frame, "p:repo-gp")).toContainText("Its folder is not there: moved or deleted");
  await goToProject(frame, "repo-gp", "ghostty-playground");
  const section = pageSection(frame, "ghostty-playground");
  await expect(section.getByText("Put it back at ~/src/ghostty-playground, locate it where it went, or remove the project.")).toBeVisible();
  await expect(section.getByRole("button", { name: "Remove project" })).toBeVisible();
  // Its tables would only be empty.
  await expect(section.getByText("Checkouts", { exact: true })).toHaveCount(0);
  await mockPost(`fs/write?path=${encodeURIComponent(`${gp}/README.md`)}&text=back`);
  await expect(section.getByText("Checkouts", { exact: true })).toBeVisible();
  await expect(section.getByRole("button", { name: "Remove project" })).toHaveCount(0);
});

// Locate asks for the folder in the app's folder step: the palette at Locate Project Folder…'s
// prompt for this project. The run there answers the page, so the note goes by itself and the page
// stays; closing the step says nothing, and a refusal is told once, by the palette.
test.describe("Locate on a project whose folder went", () => {
  const gp = "/Users/dev/src/ghostty-playground";
  const locate = async (page: Page) => {
    const frame = await openProjectsPage(page);
    await mockPost(`fs/remove?path=${encodeURIComponent(gp)}`);
    await expect(navRow(frame, "p:repo-gp")).toContainText("Its folder is not there");
    await goToProject(frame, "repo-gp", "ghostty-playground");
    const section = pageSection(frame, "ghostty-playground");
    await section.getByRole("button", { name: "Locate project folder…" }).click();
    const palette = page.getByRole("dialog");
    await expect(palette.getByText("The folder the project is in now").first()).toBeVisible();
    return { section, palette, input: palette.getByRole("combobox") };
  };
  const toasts = (page: Page) => page.locator("[data-sonner-toast]");

  test("the folder given there moves the project, and the page stays on it", async ({ page }) => {
    const { section, palette, input } = await locate(page);
    await input.fill("~/Documents/Projects/side-project");
    await input.press("Enter");
    await expect(palette).toHaveCount(0);
    await expect(section.getByText("Checkouts", { exact: true })).toBeVisible();
    await expect(section.getByRole("button", { name: "Locate project folder…" })).toHaveCount(0);
    await expect(section.getByText("~/Documents/Projects/side-project")).toBeVisible();
    await expect(toasts(page).filter({ hasText: "failed" })).toHaveCount(0);
  });

  for (const [how, close] of [
    ["Escape", (page: Page) => page.keyboard.press("Escape")],
    ["going back out of the step", (page: Page) => page.keyboard.press("Backspace")],
  ] as const) {
    test(`closing the step by ${how} says nothing`, async ({ page }) => {
      const { section, palette } = await locate(page);
      await close(page);
      await expect(palette).toHaveCount(0);
      await expect(section.getByRole("button", { name: "Locate project folder…" })).toBeVisible();
      // The caller's answer has arrived once the mock has it: nothing is told after it.
      await expect.poll(async () => (await invocations()).filter((i) => i.name === "dialog.answered").map((i) => i.args.answer)).toEqual(["declined"]);
      await expect(toasts(page)).toHaveCount(0);
    });
  }

  test("a refused folder is told once, in the daemon's words", async ({ page }) => {
    const { section, input } = await locate(page);
    await input.fill("~/product/notes");
    await input.press("Enter");
    const refusal = toasts(page).filter({ hasText: "/Users/dev/product/notes is not a git repository, and ghostty-playground is" });
    await expect(refusal).toHaveCount(1);
    await expect.poll(async () => (await invocations()).filter((i) => i.name === "dialog.answered").map((i) => i.args.answer)).toEqual(["refused"]);
    await expect(toasts(page)).toHaveCount(1);
    await expect(section.getByRole("button", { name: "Locate project folder…" })).toBeVisible();
  });
});

test("a project removed by the CLI while its page is in a space behind leaves the front space as it was, and that space shows the index", async ({ page }) => {
  await nativePages(page);
  const front = { id: "sp-a", name: "Front", root: rowNode([paneNode("p-a", [{ id: "t-s-1", kind: "thread", thread: "s-1" }]), paneNode("p-a2", [{ ...projectsTab(), id: "t-projects-a" }])]), focus: "p-a", mru: [] };
  const behind = { id: "sp-b", name: "Behind", root: paneNode("p-b", [projectsTab({ project: "repo-dot" })]), focus: "p-b", mru: [] };
  const state = { v: 1, current_space: "sp-b", default_space: "sp-a", spaces: [front, behind] };
  expect((await fetch(`${mockUrl}/__mock/layout`, { method: "POST", body: JSON.stringify(state) })).ok).toBe(true);
  await openShellApp(page);
  await expect(pageSection(await pageIn(page, "p-b"), "dotfiles")).toBeVisible();
  await page.locator('[data-testid="space-tab"][data-space-id="sp-a"]').click();
  const index = await pageIn(page, "p-a2");
  await expect(navRow(index, "p:repo-dot")).toBeVisible();
  const frontNow = async () => JSON.stringify((await layoutState()).spaces.find((sp) => sp.id === "sp-a"));
  const before = await frontNow();
  expect((await invokeAs("", "project.remove", { project: "repo-dot" }, true)).ok).toBe(true);
  // The window has heard of it once the front space's index has lost the row.
  await expect(navRow(index, "p:repo-dot")).toHaveCount(0);
  expect(await frontNow()).toBe(before);
  expect((await invocations()).filter((i) => i.name === "project.open" || i.name === "workspace.open")).toEqual([]);
  // The daemon cleared the tab's params: back in its space, the page draws the index.
  await page.locator('[data-testid="space-tab"][data-space-id="sp-b"]').click();
  await expect(pageSection(await pageIn(page, "p-b"), "Projects")).toBeVisible();
});

test("Esc on an empty composer shows its project's page in the Projects tab", async ({ page }) => {
  await nativePages(page);
  await openApp(page);
  await composeProject(page, 3);
  await expect(page.getByTestId("composer-project-name")).toHaveText("ghostty-playground");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("composer")).toHaveCount(0);
  await expect(pageSection(await shownProjectsPage(page), "ghostty-playground")).toBeVisible();
});

// The daemon reads its built-ins once, as it starts, and leaves out one that is not valid
// (builtin.go builtInPackages). What stands in is the app's card, never an empty tab, and the tab
// is still the app's: the palette and the CLI move it as before (PluginSurface.test.tsx has the card).
test("a Projects built-in the daemon left out: the app's card with Retry; the palette and the CLI still move the tab", async ({ page }) => {
  // The three views' package: an entry of it that is not valid leaves out all three.
  await mockPost("built-ins?left-out=projects,project,workspace");
  const shop = (await mockPost("workspace?name=shop&projects=repo-gp,repo-cf")) as { id: string };
  await nativePages(page);
  await openLayout(page, paneNode("p-1", [projectsTab({ project: "repo-cf" })]), "p-1");
  const pane = paneOf(page, "p-1");
  const card = pane.getByTestId("builtin-left-out");
  await expect(card.getByTestId("builtin-failed")).toContainText("Project page could not load");
  await expect(card.getByTestId("builtin-reason")).toHaveText("Code Foundry left this view out as it started. Retry restarts Code Foundry.");
  await expect(card.getByTestId("builtin-elsewhere")).toHaveText("Open in Finder");
  expect(await page.locator(SHOWN_PAGE).count()).toBe(0);
  // For the pull request's pictures: SHOTS=<dir>.
  if (process.env.SHOTS) {
    for (const scheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.screenshot({ path: `${process.env.SHOTS}/left-out-${scheme}.png`, animations: "disabled" });
    }
  }
  const params = async () => {
    const root = (await layoutState()).spaces[0]?.root;
    return root?.t === "pane" ? root.tabs.find((t) => t.kind === "projects")?.params ?? {} : null;
  };
  // Nothing to switch to in the tab's menu.
  await pane.locator('[data-testid="shell-tab"][data-kind="projects"]').click({ button: "right" });
  await expect(page.getByTestId("shell-tab-menu")).toBeVisible();
  await expect(page.getByTestId("shell-tab-menu").getByRole("menuitem", { name: /^Switch to/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await paletteRun(page, "Show Projects", "project.open");
  await expect.poll(params).toEqual({});
  await expect(card.getByTestId("builtin-failed")).toContainText("Projects could not load");
  await expect(card.getByTestId("builtin-elsewhere")).toHaveCount(0);
  expect((await invokeAs("", "workspace.open", { workspace: shop.id })).ok).toBe(true);
  await expect.poll(params).toEqual({ workspace: shop.id });
  await expect(card.getByTestId("builtin-failed")).toContainText("Workspace page could not load");
  expect((await invokeAs("", "project.open", { project: "repo-dot" })).ok).toBe(true);
  await expect.poll(params).toEqual({ project: "repo-dot" });
  await expect(card.getByTestId("builtin-failed")).toContainText("Project page could not load");
  await card.getByTestId("builtin-retry").click();
  await invoked("app.restart");
});

// Never an empty tab: what the card offers is StateNotice.test.tsx's and elsewhere.test.ts's.
test("a page whose document dies has the app's card in its place: why, Open in Finder and Retry", async ({ page }) => {
  await openProjectsPage(page, { project: "repo-cf" });
  await page.evaluate(() => { (window as unknown as { webkit: { messageHandlers: { pageViews: { crash: () => void } } } }).webkit.messageHandlers.pageViews.crash(); });
  const pane = paneOf(page, "p-1");
  await expect(pane.getByTestId("builtin-failed")).toBeVisible();
  await expect(pane.getByTestId("builtin-reason")).toHaveText("The page's process ended");
  await pane.getByTestId("builtin-elsewhere").click();
  expect((await invoked("file.open-in")).args).toMatchObject({ base: CF });
  await pane.getByTestId("builtin-retry").click();
  await expect(pageSection(await pageIn(page, "p-1"), "code-foundry")).toBeVisible();
});

/** Whether the page's document has the keyboard. Its list takes it from there as the window gives it
 * to the page, which the browser's stand-in for the page views does not always tell the page early
 * (pull-requests-page.spec.ts has the same). */
const pageHasKeyboard = (frame: FrameLocator) => frame.locator("body").evaluate(() => document.hasFocus());

test("the sidebar's Projects row and project.open --worktree show the tab; cmd+[ and cmd+] from inside the page walk back and forward", async ({ page }) => {
  await nativePages(page);
  await openApp(page);
  const thread = page.locator('[data-testid="thread-pane"][data-thread-id="s-1"]');
  await page.locator('[data-row-key="s:s-1"]').click();
  await expect(thread).toBeVisible();
  await page.getByTestId("nav-projects").click();
  let frame = await shownProjectsPage(page);
  await expect(pageSection(frame, "Projects")).toBeVisible();
  await expect.poll(() => pageHasKeyboard(frame)).toBe(true);
  await page.keyboard.press("Meta+BracketLeft");
  await expect(thread).toBeVisible();
  await page.keyboard.press("Meta+BracketRight");
  frame = await shownProjectsPage(page);
  await expect.poll(() => pageHasKeyboard(frame)).toBe(true);
  // As a thread opens a project's page on a checkout it made: the cursor goes to that row, which
  // then leaves the tab's params (stores/projectsAsk.ts).
  await page.locator('[data-row-key="s:s-1"]').click();
  await expect(thread).toBeVisible();
  expect((await invokeAs("s-1", "project.open", { project: "repo-cf", worktree: FIX_RESIZE, focus: "true" })).ok).toBe(true);
  frame = await shownProjectsPage(page);
  await expect(navRow(frame, `pw:${FIX_RESIZE}`)).toHaveAttribute("aria-selected", "true");
  await expect.poll(async () => JSON.stringify((await layoutState()).spaces)).not.toContain(FIX_RESIZE);
});

test("cmd+K from inside a project's page offers that project's commands, and runs them on it", async ({ page }) => {
  const frame = await openProjectsPage(page, { project: "repo-gp" });
  await expect.poll(() => pageHasKeyboard(frame)).toBe(true);
  await page.keyboard.press("Meta+k");
  await page.keyboard.type("Rename Project");
  await page.getByTestId("palette").locator('[data-command="project.rename"]').click();
  // The project is the page's: only the name is asked.
  await page.keyboard.type("playground");
  await page.keyboard.press("Enter");
  const renamed = await invoked("project.rename");
  expect(renamed.args).toEqual({ name: "playground" });
  expect(renamed.context?.activeProjectId).toBe("repo-gp");
  await expect(pageSection(frame, "playground")).toBeVisible();
});
