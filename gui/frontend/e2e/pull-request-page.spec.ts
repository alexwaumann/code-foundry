import { expect, test, type FrameLocator, type Locator, type Page } from "@playwright/test";
import { appPath, invocations, invoked, mockPost, resetMock, threadPrompt, threadsOpenAsTabs } from "./fixtures";
import { nativePages } from "./page-port";
import { diffButton, openPrPageBeside, pageIn } from "./prPages";
import { layoutState, openShellApp, paneNode, rowNode, seedLayout, type LayoutNode } from "./shell";
import { openLayout, PR_PANE, prTab, SLUG, tabIn } from "./shell-pages";

/**
 * A pull request's tab, which the app's own plugin draws (plugins/bundled/pull-requests), beside
 * its Pull Requests page, against the mock daemon's fixtures
 * (mock/prDetail.ts): #145 open with failing checks, threads, labels and reviewers; #138 merged and
 * revertable; #131 closed; #140 read-only; #142 mergeable; #139 a teammate's, awaiting the viewer's
 * review; #160-#165 the readiness's other states. What only a browser shows: the readiness, the
 * texts and the actions' arguments are the plugin's own tests (plugins/bundled/pull-requests/test).
 */

test.beforeEach(async ({ page }) => {
  await resetMock();
  await threadsOpenAsTabs();
  // Record copies in every document, the page's too: the async Clipboard API needs a gesture in WebKit.
  await page.addInitScript(() => {
    const w = window as unknown as { __copied: string[] };
    w.__copied = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: (t: string) => { w.__copied.push(t); return Promise.resolve(); } },
    });
  });
});

/** Pull request `n` shown in pane `paneId` as its active tab: the page drawn from the whole read. */
async function showPr(page: Page, n: number, paneId = PR_PANE): Promise<FrameLocator> {
  await page.evaluate(`__cfModule("/src/stores/prPanel.ts").then((m) => m.openPullRequestInPanel({ slug: "${SLUG}", number: ${String(n)} }, "pane:${paneId}"))`);
  const tabId = async () => {
    const find = (node: LayoutNode | null | undefined): string => {
      if (!node) return "";
      if (node.t === "split") return node.kids.map(find).find(Boolean) ?? "";
      if (node.id !== paneId) return "";
      const tab = node.tabs.find((t) => t.kind === "pullrequest" && (t.params as Record<string, string> | undefined)?.number === String(n));
      return typeof tab?.id === "string" ? tab.id : "";
    };
    return find((await layoutState()).spaces[0]?.root);
  };
  await expect.poll(tabId).not.toBe("");
  await page.evaluate(`__cfModule("/src/stores/layout.ts").then((m) => m.applyLayout({ op: "focus_tab", tab: ${JSON.stringify(await tabId())} }))`);
  await expect.poll(async () => (await pageIn(page, paneId)).locator(".review-header .repo").textContent().catch(() => "")).toContain(`#${String(n)}`);
  const frame = await pageIn(page, paneId);
  await expect(frame.locator(".detail-nav .diff")).toBeVisible();
  return frame;
}

/** The app's toast that says `text`: the page says what an action did there, as the app's commands do. */
const toast = (page: Page, text: string | RegExp) => page.locator("[data-sonner-toast]").filter({ hasText: text });

/** What sticks out: of the page, of the header and cards, and a card's or the header's buttons out of them or over each other. */
function problems(frame: FrameLocator): Promise<string[]> {
  return frame.locator("body").evaluate(() => {
    const out: string[] = [];
    const r = (e: Element) => e.getBoundingClientRect();
    const within = (a: DOMRect, b: DOMRect) => a.left >= b.left - 1 && a.right <= b.right + 1;
    const overlap = (a: DOMRect, b: DOMRect) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
    const root = document.scrollingElement;
    if (root && root.scrollWidth > root.clientWidth) out.push(`the page overflows by ${String(root.scrollWidth - root.clientWidth)}`);
    for (const el of document.querySelectorAll(".review-header, .requirement, .detail-nav, .metadata")) {
      if (el.scrollWidth > el.clientWidth + 1) out.push(`${el.className} overflows by ${String(el.scrollWidth - el.clientWidth)}`);
      if (r(el).right > innerWidth + 1) out.push(`${el.className} past the page's edge`);
    }
    for (const card of document.querySelectorAll(".requirement")) {
      for (const b of card.querySelectorAll("button")) if (!within(r(b), r(card))) out.push(`${b.textContent} outside its card`);
    }
    const header = document.querySelector(".review-header");
    const tools = [...document.querySelectorAll(".review-header .decisions > *")];
    const status = document.querySelector(".review-header .status");
    if (header) for (const b of tools) if (!within(r(b), r(header))) out.push(`${b.textContent} outside the header`);
    for (let i = 0; i < tools.length; i++) {
      const a = tools[i] as Element;
      if (status && overlap(r(a), r(status))) out.push(`${a.textContent} overlaps the status`);
      for (let j = i + 1; j < tools.length; j++) if (overlap(r(a), r(tools[j] as Element))) out.push(`${a.textContent} overlaps ${tools[j]?.textContent ?? ""}`);
    }
    return out;
  });
}

/** The copies every document of the window recorded. */
async function copied(page: Page): Promise<string[]> {
  const all = await Promise.all(page.frames().map((f) => f.evaluate(() => (window as unknown as { __copied?: string[] }).__copied ?? []).catch(() => [])));
  return all.flat();
}

// The original is gone: the built-in's tab menu has nothing to switch to (the file view keeps its
// own while the user tries it: bundled-file-viewer-edit.spec.ts).
test("the tab menu has no original to switch to", async ({ page }) => {
  await openPrPageBeside(page, 145);
  await expect((await pageIn(page, PR_PANE)).locator(".review-header .repo")).toContainText("#145");
  await page.locator(`[data-pane-id="${PR_PANE}"]`).locator('[data-testid="shell-tab"][data-kind="pullrequest"]').click({ button: "right" });
  const menu = page.getByTestId("shell-tab-menu");
  await expect(menu.getByRole("menuitem", { name: "Close others" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /^Switch to / })).toHaveCount(0);
  await page.keyboard.press("Escape");
});

// One test a width, as each state is a page of its own to draw.
for (const width of [1000, 760, 560, 420, 320]) {
  test(`at ${String(width)}px the header and the cards fit in every state: nothing overflows or overlaps`, async ({ page }) => {
    // Wide enough for a 1000px pane beside the page's 480px minimum and the sidebar.
    await page.setViewportSize({ width: 1900, height: 900 });
    await openPrPageBeside(page, 145, width);
    for (const n of [145, 160, 161, 162, 163, 164, 165, 142, 139, 140, 131, 138]) {
      const frame = await showPr(page, n);
      expect(await problems(frame), `#${String(n)}`).toEqual([]);
    }
  });
}

test("a pane under 480px tall tightens the header", async ({ page }) => {
  const frame = await openPrPageBeside(page, 142);
  const height = () => frame.locator(".review-header").evaluate((e) => e.getBoundingClientRect().height);
  const tall = await height();
  await page.setViewportSize({ width: 1280, height: 520 });
  await expect.poll(height).toBeLessThan(tall - 8);
});

test("shift+cmd+c copies the link once while the page has the keyboard", async ({ page }) => {
  const frame = await openPrPageBeside(page, 145);
  await frame.locator(".review-header h1").click();
  await page.keyboard.press("Meta+Shift+c");
  await expect.poll(() => copied(page)).toEqual([`https://github.com/${SLUG}/pull/145`]);
});

// Which tabs cmd+w may close from a page is src/keys/frameKeys.test.ts.
test("cmd+w in a pull request's page closes its tab, then in the Pull Requests page closes that one", async ({ page }) => {
  const frame = await openPrPageBeside(page, 145);
  await frame.locator(".review-header h1").click();
  await page.keyboard.press("Meta+w");
  await expect(tabIn(page, PR_PANE, "t-pr-145")).toHaveCount(0);
  // A press on its tab hands the list's page the keyboard, which its first row shows.
  await tabIn(page, "p-1", "t-prs").click();
  await expect((await pageIn(page, "p-1")).locator(".queue-row").first()).toBeFocused();
  await page.keyboard.press("Meta+w");
  await expect(tabIn(page, "p-1", "t-prs")).toHaveCount(0);
});

test("at 280px nothing overflows, the ⋯ menu stays inside the page, and the app's dialogs it opens fit the window", async ({ page }) => {
  const frame = await openPrPageBeside(page, 145, 280);
  expect(await problems(frame)).toEqual([]);
  const insidePage = (selector: string) => frame.locator(selector).last().evaluate((el) => {
    const b = el.getBoundingClientRect();
    return b.width > 0 && b.left >= -1 && b.right <= innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1;
  });

  await frame.getByRole("button", { name: "Pull request actions" }).click();
  await expect(frame.getByRole("menu")).toBeVisible();
  expect(await insidePage('[role="menu"]')).toBe(true);
  await page.keyboard.press("Escape");
  await expect(frame.getByRole("menu")).toHaveCount(0);

  // Request a Review and the review dialog are the app's, over the window.
  const dialog = page.getByRole("dialog");
  for (const name of ["Request a review", "Review"]) {
    await frame.getByRole("button", { name, exact: true }).click();
    await expect(dialog).toBeVisible();
    const fits = await dialog.evaluate((el) => {
      const b = el.getBoundingClientRect();
      return b.left >= 0 && b.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1;
    });
    expect(fits, name).toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  }
});

test("a requested reviewer's ×, shown on hover, withdraws at once; the app's toast's Undo, the page's own button, asks them again", async ({ page }) => {
  const frame = await openPrPageBeside(page, 145);
  const row = frame.locator(".metadata .reviewer").filter({ hasText: "teammate-ana" });
  const withdraw = row.getByRole("button", { name: "Withdraw the review request for teammate-ana" });
  await expect(withdraw).toHaveCSS("opacity", "0");
  await row.hover();
  await expect(withdraw).toHaveCSS("opacity", "1");
  await withdraw.click();
  await expect(withdraw).toHaveCount(0);
  const withdrawn = toast(page, "Review request withdrawn");
  await expect(withdrawn).toContainText("teammate-ana on #145");
  await withdrawn.getByRole("button", { name: "Undo" }).click();
  await expect(withdrawn).toHaveCount(0);
  await expect(withdraw).toHaveCount(1);
  expect((await invocations()).filter((i) => i.name === "pr.request-review").map((i) => i.args.requested ?? "true")).toEqual(["false", "true"]);
});

test("long conversations and timelines draw only what is near the window, and reach their ends", async ({ page }) => {
  await mockPost("gh/pr-comment?number=145&count=45&body=Note");
  const frame = await openPrPageBeside(page, 145);
  await expect(frame.getByRole("button", { name: /^Comments \(\d+\)/ })).toContainText("Comments (54)");
  expect(await frame.locator(".discussion article").count()).toBeLessThan(40);
  // Scrolled to the end, the oldest (the outdated thread) is drawn and in view.
  await expect.poll(async () => {
    await frame.locator("body").evaluate(() => { scrollTo(0, document.scrollingElement?.scrollHeight ?? 0); });
    return frame.getByText("Why remove the size check?").isVisible();
  }).toBe(true);

  await frame.locator("body").evaluate(() => { scrollTo(0, 0); });
  await frame.getByRole("radio", { name: "Activity" }).or(frame.getByRole("tab", { name: "Activity" })).click();
  await expect(frame.locator(".discussion.timeline")).toBeVisible();
  expect(await frame.locator(".discussion.timeline [data-index]").count()).toBeLessThan(55);
  await expect.poll(async () => {
    await frame.locator("body").evaluate(() => { scrollTo(0, document.scrollingElement?.scrollHeight ?? 0); });
    return frame.locator(".discussion.timeline").getByText("opened").last().isVisible();
  }).toBe(true);
});

test("a review location opens the Diff tab at its line; an outdated one opens the file alone", async ({ page }) => {
  const frame = await openPrPageBeside(page, 145);
  /** The pull request's Diff tab's place: its file and the line it marks. */
  const diffTab = async () => {
    const tabs: Record<string, unknown>[] = [];
    const walk = (node: LayoutNode | null | undefined): void => {
      if (!node) return;
      if (node.t === "split") node.kids.forEach(walk);
      else tabs.push(...node.tabs);
    };
    walk((await layoutState()).spaces[0]?.root);
    const params = tabs.find((t) => t.kind === "prdiff")?.params as Record<string, string> | undefined;
    return params && { path: params.path, line: params.line ?? "", side: params.side ?? "" };
  };
  await frame.getByRole("button", { name: "internal/store/terminal/actor.go:214" }).click();
  // The new side is the Diff tab's own default: no side said.
  await expect.poll(diffTab).toEqual({ path: "internal/store/terminal/actor.go", line: "214", side: "" });

  await tabIn(page, PR_PANE, "t-pr-145").locator('[role="tab"]').click();
  await (await pageIn(page, PR_PANE)).getByRole("button", { name: "internal/store/terminal/terminal.go:40" }).click();
  await expect.poll(diffTab).toEqual({ path: "internal/store/terminal/terminal.go", line: "", side: "" });
});

test("a description's task box ticks through the daemon and stays ticked when read again", async ({ page }) => {
  const frame = await openPrPageBeside(page, 145);
  const box = (f: FrameLocator) => f.locator(".markdown").getByRole("checkbox", { name: /resize a thread while it prints/ });
  await expect(box(frame)).not.toBeChecked();
  await box(frame).click();
  await expect(box(frame)).toBeChecked();
  // Read again: this is the mock's body now, not the click's state.
  await openShellApp(page);
  await expect(box(await pageIn(page, PR_PANE))).toBeChecked();
});

test("the fetch landing behind a stale copy leaves the page where it was scrolled", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 500 });
  const frame = await openPrPageBeside(page, 145);
  const scrollTop = (to = -1) => frame.locator("body").evaluate((_, y) => {
    if (y >= 0) scrollTo(0, y);
    return Math.round(scrollY);
  }, to);
  // Scrolled into the header, above the description that the fetch changes.
  await expect.poll(() => scrollTop(80)).toBeGreaterThan(40);
  const before = await scrollTop();

  await mockPost(`gh/pr-stale?repo=${SLUG}&number=145&ms=100&body=Added%20while%20the%20copy%20was%20stale`);
  await mockPost(`gh/pr-comment?repo=${SLUG}&number=145&body=A%20new%20comment`); // the event that brings the read of the copy
  await expect(frame.locator(".discussion")).toContainText("A new comment");
  await expect(frame.locator(".overview .markdown").first()).toContainText("Added while the copy was stale");
  expect(await scrollTop()).toBe(before);
});

// The app's copy is current when asking GitHub again fails: the answer to the refresh says why in
// the app's toast, and the page keeps the copy, says that the refresh failed and marks the copy
// until one lands.
test("a refresh that fails says so and keeps the pull request as its last known version", async ({ page }) => {
  const frame = await openPrPageBeside(page, 145);
  const refresh = frame.getByRole("menuitem", { name: /^Refresh/ });
  await mockPost("gh/pr-fail?command=pr.get");
  await frame.getByRole("button", { name: "Pull request actions" }).click();
  await refresh.click();
  await expect(toast(page, "Could not refresh: github graphql: 502 Bad Gateway")).toBeVisible();
  await expect(frame.locator(".alert.warning")).toHaveText("Last known version. github graphql: 502 Bad Gateway");
  await expect(refresh).toContainText("last fetch failed");
  await expect(frame.locator(".review-header h1")).toContainText("resize race");

  // Refresh keeps the menu open: again, and this one lands.
  await refresh.click();
  await expect(toast(page, "Refreshed")).toBeVisible();
  await expect(frame.locator(".alert.warning")).toHaveCount(0);
  await expect(refresh).not.toContainText("failed");
});

test("Explain this PR starts a thread at once: the page stays, and the toast's Open opens the thread", async ({ page }) => {
  const frame = await openPrPageBeside(page, 145);
  await frame.getByRole("button", { name: "Pull request actions" }).click();
  await frame.getByRole("menuitem", { name: /Explain this PR/ }).click();
  const started = toast(page, "Started “Explain #145”");
  await expect(started).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect((await invoked("pr.task")).args).toEqual({ repo: SLUG, number: "145", kind: "explain" });
  // No thread was selected: the pull request's page is still where the user is.
  await expect(page.locator('[data-row-kind="thread"][aria-selected="true"]')).toHaveCount(0);
  await expect(frame.locator(".review-header h1")).toContainText("resize race");
  await started.getByRole("button", { name: "Open" }).click();
  await expect(page.locator('[data-row-kind="thread"][aria-selected="true"]')).toHaveAttribute("data-row-key", /^s:s-[0-9a-f]{12}$/);
});

test("Ask a question is the page's own dialog: ⌘Enter starts a thread with the question, Escape keeps it for the next open", async ({ page }) => {
  const frame = await openPrPageBeside(page, 145);
  const ask = async () => {
    await frame.getByRole("button", { name: "Pull request actions" }).click();
    await frame.getByRole("menuitem", { name: /Ask a question/ }).click();
    const dialog = frame.getByRole("dialog");
    await expect(dialog).toBeVisible();
    return dialog;
  };
  let dialog = await ask();
  // Three lines: what it does, the pull request, its title; the question has the keyboard.
  await expect(dialog.getByRole("heading")).toHaveText("Ask about this pull request");
  await expect(dialog).toContainText(`${SLUG} #145`);
  await expect(dialog).toContainText("resize race");
  const question = dialog.getByRole("textbox", { name: "Question" });
  await expect(question).toBeFocused();
  await expect(dialog.getByRole("button", { name: "Ask in new thread" })).toBeDisabled();
  await question.fill("Why does attach wait for the first output?");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect((await invocations()).filter((i) => i.name === "pr.task")).toHaveLength(0);

  dialog = await ask();
  await expect(dialog.getByRole("textbox", { name: "Question" })).toHaveValue("Why does attach wait for the first output?");
  // Opened again with nothing typed, a page's dialog waits a moment before it takes a press.
  await expect(dialog.getByRole("button", { name: "Ask in new thread" })).not.toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Meta+Enter");
  await expect(dialog).toBeHidden();
  const started = toast(page, "Started “Ask about #145”");
  await expect(started).toBeVisible();
  expect((await invoked("pr.task")).args).toEqual({ repo: SLUG, number: "145", kind: "ask", text: "Why does attach wait for the first output?" });
  // The page stays where the user is, and the question was used up.
  await expect(page.locator('[data-row-kind="thread"][aria-selected="true"]')).toHaveCount(0);
  dialog = await ask();
  await expect(dialog.getByRole("textbox", { name: "Question" })).toHaveValue("");
});

test("Close acts at once, and the toast's Reopen, the page's own button, opens it again", async ({ page }) => {
  const frame = await openPrPageBeside(page, 145);
  await frame.getByRole("button", { name: "Pull request actions" }).click();
  await frame.getByRole("menuitem", { name: "Close pull request" }).click();
  const closed = toast(page, "Closed #145");
  await expect(closed).toBeVisible();
  // No question: the page said yes itself, and the toast is the way back.
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  expect((await invoked("pr.close")).args).toEqual({ repo: SLUG, number: "145" });
  await expect(frame.locator(".review-header .status")).toContainText("Closed");
  await closed.getByRole("button", { name: "Reopen" }).click();
  await expect.poll(async () => (await invocations()).filter((i) => i.name === "pr.close").map((i) => i.args.closed ?? "")).toEqual(["", "false"]);
  await expect(frame.locator(".review-header .status")).not.toContainText("Closed");
});

test("a toast's button over the page takes a click at every frame of its slide in", async ({ page }) => {
  const frame = await openPrPageBeside(page, 145);
  // At each frame from the toast's first: whether its button's middle is over the page, whether it
  // moved, and whether a click there reaches the button rather than the page (NativePage watchLayout).
  type Frame = { over: boolean; moved: boolean; hit: boolean };
  const sampled = page.evaluate(() => new Promise<Frame[]>((resolve) => {
    const out: Frame[] = [];
    let last = "";
    const tick = () => {
      const button = document.querySelector("[data-sonner-toast] button[data-action]");
      if (button) {
        const b = button.getBoundingClientRect();
        const x = b.x + b.width / 2;
        const y = b.y + b.height / 2;
        const docs = Array.from(document.querySelectorAll<HTMLElement>("[data-testid=native-page]")).filter((f) => f.style.zIndex !== "-1").map((f) => f.getBoundingClientRect());
        const over = y < innerHeight && docs.some((f) => x > f.left && x < f.right && y > f.top && y < f.bottom);
        out.push({ over, moved: `${String(x)},${String(y)}` !== last, hit: button.contains(document.elementFromPoint(x, y)) });
        last = `${String(x)},${String(y)}`;
      }
      if (out.length < 45) requestAnimationFrame(tick);
      else resolve(out);
    };
    requestAnimationFrame(tick);
  }));
  await frame.getByRole("button", { name: "Pull request actions" }).click();
  await frame.getByRole("menuitem", { name: "Close pull request" }).click();
  const frames = await sampled;
  expect(frames.filter((f) => f.over && f.moved).length).toBeGreaterThan(5);
  expect(frames.filter((f) => f.over).map((f) => f.hit)).not.toContain(false);
});

test("Revert acts at once, the page stays, and the toast's Open shows the new pull request", async ({ page }) => {
  const frame = await openPrPageBeside(page, 138);
  await frame.locator(".review-header .decisions").getByRole("button", { name: "Revert" }).click();
  const opened = toast(page, /^Opened #\d+, which reverts #138/);
  await expect(opened).toBeVisible();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(frame.locator(".review-header .repo")).toContainText("#138");
  const n = /#(\d+)/.exec((await opened.textContent()) ?? "")?.[1] ?? "";
  await opened.getByRole("button", { name: "Open" }).click();
  await expect.poll(async () => (await pageIn(page, PR_PANE)).locator(".review-header .repo").textContent().catch(() => "")).toContain(`#${n}`);
});

/** Pull request #145 in PR_PANE beside a pane whose tabs are the threads `ids`, in that order: its page drawn. */
async function openPrBesideThreads(page: Page, ids: readonly string[]): Promise<FrameLocator> {
  await nativePages(page);
  await openLayout(page, rowNode([paneNode("p-1", ids.map((thread) => ({ id: `t-${thread}`, kind: "thread", thread }))), paneNode(PR_PANE, [prTab(145)])], [0.55, 0.45]), PR_PANE);
  const frame = await pageIn(page, PR_PANE);
  await expect(diffButton(frame)).toBeVisible();
  return frame;
}

/** The ⋯ menu opened from the keyboard, and its Link to thread's threads with them: the rows. */
async function linkRowsByKeyboard(page: Page, frame: FrameLocator): Promise<Locator> {
  await frame.getByRole("button", { name: "Pull request actions" }).focus();
  await page.keyboard.press("Enter");
  const item = frame.getByRole("menuitem", { name: /^Link to thread/ });
  await expect(item).toBeVisible();
  await page.keyboard.type("Link");
  await expect(item).toBeFocused();
  await page.keyboard.press("ArrowRight");
  return frame.locator(".link-threads").getByRole("menuitem");
}

test("Link to thread lists the space's threads in tab order, says Linked on those that link it, and links one from the keyboard", async ({ page }) => {
  const frame = await openPrBesideThreads(page, ["s-3", "s-1", "s-5"]);
  const rows = await linkRowsByKeyboard(page, frame);
  await expect(rows).toHaveText([/^Fix resize race/, /^Refactor sidebar tree/, /^Write thread docs/]);
  await expect(rows.first()).toBeFocused();
  // Wide enough to read a name in a page too narrow for it beside the menu: it lies over the
  // menu, inside the page, rather than squeezed into the room beside it.
  const box = await frame.locator(".link-threads").evaluate((el) => {
    const r = el.getBoundingClientRect(), menu = document.querySelector(".pr-actions")?.getBoundingClientRect();
    return { width: Math.round(r.width), inside: r.left >= 0 && r.right <= innerWidth, over: !!menu && r.left < menu.right && r.right > menu.left, roomBeside: !!menu && Math.max(menu.left, innerWidth - menu.right) >= 288 };
  });
  expect(box).toEqual({ width: 280, inside: true, over: true, roomBeside: false });
  // s-3 works on #145's branch, so it links it already: "Linked", and Enter there does nothing.
  await expect(rows.first()).toContainText("Linked");
  await expect(rows.first()).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Enter");
  await expect(rows).toHaveCount(3);
  await page.keyboard.press("ArrowDown");
  await expect(rows.nth(1)).toBeFocused();
  await expect(rows.nth(1)).not.toContainText("Linked");
  await page.keyboard.press("Enter");
  // The menu closes once the thread shows the link, which is when the action answers.
  await expect(frame.getByRole("menuitem", { name: /^Link to thread/ })).toHaveCount(0);
  expect((await invoked("thread.pr.link")).args).toMatchObject({ thread: "s-1", repo: SLUG, number: "145" });
  const again = await linkRowsByKeyboard(page, frame);
  await expect(again.nth(1)).toContainText("Linked");
  // Left closes the threads and gives the keyboard back to the item; Escape closes the menu.
  await page.keyboard.press("ArrowLeft");
  await expect(again).toHaveCount(0);
  await expect(frame.getByRole("menuitem", { name: /^Link to thread/ })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(frame.getByRole("menuitem", { name: /^Link to thread/ })).toHaveCount(0);
});

test("Link to thread with many threads open scrolls inside the page, and the keyboard reaches the last", async ({ page }) => {
  const ids = (await mockPost("threads?project=repo-cf&count=40&status=idle&prefix=Job")) as string[];
  const frame = await openPrBesideThreads(page, ids);
  const rows = await linkRowsByKeyboard(page, frame);
  await expect(rows).toHaveCount(40);
  const list = frame.locator(".link-threads");
  expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight && el.getBoundingClientRect().bottom <= innerHeight)).toBe(true);
  await page.keyboard.press("End");
  await expect(rows.last()).toBeFocused();
  await expect(rows.last()).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(list).toHaveCount(0);
  expect((await invoked("thread.pr.link")).args).toMatchObject({ thread: ids.at(-1), number: "145" });
});

test("Link to thread with no thread open in the space says so and opens nothing", async ({ page }) => {
  const frame = await openPrPageBeside(page, 145);
  await frame.getByRole("button", { name: "Pull request actions" }).click();
  const item = frame.getByRole("menuitem", { name: /^Link to thread/ });
  await expect(item).toContainText("No threads open in this space");
  await expect(item).toHaveAttribute("data-disabled", "");
  await item.click({ force: true });
  await expect(frame.locator(".link-threads")).toHaveCount(0);
});

test("a readiness task's button hands it over at once, and its menu to another thread", async ({ page }) => {
  const frame = await openPrPageBeside(page, 145);
  // The page's words come from pr.get's work for the page's thread: no thread asks, so a new one.
  const card = frame.locator(".requirement", { hasText: "checks failing" });
  const button = card.getByRole("button", { name: "Fix in new thread" });
  await expect(button).toBeVisible();
  await card.getByRole("button", { name: "Choose where it goes" }).click();
  const menu = frame.getByRole("menu");
  await expect(menu.getByRole("menuitem")).toHaveText(["In “Fix resize race”", "In a new thread"]);
  await menu.getByRole("menuitem", { name: "In “Fix resize race”" }).click();
  await expect(toast(page, "Sent “Fix the checks of #145”")).toContainText("To “Fix resize race”.");
  expect((await invoked("pr.task")).args).toEqual({ repo: SLUG, number: "145", kind: "checks", thread: "s-3" });
  await button.click();
  await expect(toast(page, "Started “Fix the checks of #145”")).toBeVisible();
  expect((await invoked("pr.task")).args).toEqual({ repo: SLUG, number: "145", kind: "checks" });
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("#142 merges from its page after one question, and the dashboard moves it to recently merged", async ({ page }) => {
  const frame = await openPrPageBeside(page, 142);
  await frame.locator(".review-header").getByRole("button", { name: "Merge…" }).click();
  // The app's merge dialog (pr.merge with ask), whose button arms once it has been on screen a moment.
  const dialog = page.getByTestId("pr-merge-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("pr-merge-dialog-confirm")).toBeEnabled();
  await dialog.getByTestId("pr-merge-dialog-confirm").click();
  await expect(dialog).toHaveCount(0);
  await expect(frame.locator(".review-header .status")).toContainText("Merged");
  // The daemon announces the dashboard change: the row moves to recently merged.
  const board = await pageIn(page, "p-1");
  const card = (name: string) => board.locator(".queue-groups button", { hasText: name });
  await card("Merged").click();
  await expect(board.locator(".queue-row", { hasText: "#142" })).toBeVisible();
  await card("Your pull requests").click();
  await expect(board.locator(".queue-row", { hasText: "#142" })).toHaveCount(0);
  // The page's call, which leaves the merge to the dialog (ask), and the dialog's own, which merges once.
  expect((await invocations()).filter((i) => i.name === "pr.merge").map((i) => [!!i.ask, i.args.method])).toEqual([[true, undefined], [false, "squash"]]);
});

test("the header fills one button: Merge… in the theme's primary colour, or Review when the user's review is asked", async ({ page }) => {
  const header = (await openPrPageBeside(page, 142)).locator(".review-header");
  await expect(header.getByRole("button", { name: "Merge…" })).toHaveAttribute("data-variant", "default");
  await expect(header.getByRole("button", { name: "Review" })).toHaveAttribute("data-variant", "outline");
  // #165 can merge, and the user's review is asked.
  const asked = (await showPr(page, 165)).locator(".review-header");
  await expect(asked.getByRole("button", { name: "Review" })).toHaveAttribute("data-variant", "default");
  await expect(asked.getByRole("button", { name: "Merge…" })).toHaveAttribute("data-variant", "outline");
});

test("Review on #139 opens the app's dialog with its box focused; Enter is a newline and cmd+Enter submits", async ({ page }) => {
  const frame = await openPrPageBeside(page, 139);
  await frame.getByRole("button", { name: "Review", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const input = dialog.getByRole("textbox");
  await expect(input.first()).toBeFocused();
  await page.keyboard.type("Read it through.");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Ship it.");
  await expect(dialog).toBeVisible();
  // A page's request arms its answer once the keys have rested (useArmed): typing straight on
  // into cmd+Enter would end on it.
  await expect(dialog.getByRole("button", { name: "Approve" }).last()).toBeEnabled();
  await page.keyboard.press("Meta+Enter");
  await expect(dialog).toHaveCount(0);
  await expect(frame.locator(".review-header")).toContainText("You approved");
  // The page's call, which leaves the review to the dialog (ask), and the dialog's own, which answers it.
  const reviews = (await invocations()).filter((i) => i.name === "pr.review");
  expect(reviews.map((i) => [!!i.ask, i.args.verdict, i.args.body])).toEqual([[true, undefined, undefined], [false, "approve", "Read it through.\nShip it."]]);
  expect(reviews.map((i) => i.args.head)).toEqual(["1390000000000000000000000000000000000000", "1390000000000000000000000000000000000000"]);
});

test("Go to Pull Request typed fast into cmd+k: Enter opens the pull request's page in its tab", async ({ page }) => {
  await nativePages(page);
  const root = { t: "pane", id: "p-1", tabs: [{ id: "t-s-1", kind: "thread", thread: "s-1" }], active: "t-s-1" } as LayoutNode;
  await seedLayout(root, "p-1");
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(appPath);
  await threadPrompt(page).click();
  await page.keyboard.press("Meta+k");
  await page.keyboard.type("#142");
  await expect(page.getByTestId("palette")).toHaveAttribute("data-mode", "pullrequests");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("palette")).toHaveCount(0);
  await expect(page.locator('[data-testid="shell-tab"][data-kind="pullrequest"][data-active="true"]')).toHaveCount(1);
  const pane = await page.locator('[data-testid="shell-pane"]', { has: page.locator('[data-testid="shell-tab"][data-kind="pullrequest"][data-active="true"]') }).getAttribute("data-pane-id");
  await expect((await pageIn(page, String(pane))).locator(".review-header .repo")).toContainText("#142");
});
