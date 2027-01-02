import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InvokeResultView } from "@/api/command";

/**
 * A page that the user's own act brought to the front takes the keyboard: after a command the
 * window ran for them (the Pull Requests row, ⇧⌘D), or a page's act after their press in it.
 */

const invokeCommand = vi.hoisted(() => vi.fn<() => Promise<InvokeResultView>>());
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), invokeCommand }));
vi.mock("@/lib/notify", () => ({ notify: vi.fn(), notifyProgress: vi.fn(), dismissNotice: vi.fn() }));

const { keyboardToOpened, startKeyboardFollowsOpen } = await import("./keyboardFollowsOpen");
const { runCommandForResult } = await import("@/stores/commands");
const { resetLayout } = await import("@/stores/layout");
const { requestPaneFocus, resetShellView, useShellViewStore } = await import("@/stores/shellView");
const { askPageKeyboard, onPageKeyboardAsk, resetPageKeyboard, takePageKeyboard } = await import("./pageKeyboard");
const { layoutOf, pane, row, seedLayout, space, tab } = await import("@/test/shellLayout");
const { pageTellsKeyboard, resetKeyboardAt } = await import("./keyboardAt");
const { shellBodyDomId } = await import("./domIds");

const ctx = { activeTerminalId: "", activeThreadId: "", activeProjectId: "", activeWorktreePath: "", activeView: "", activeWorkspaceId: "" };
const request = () => useShellViewStore.getState().focusRequest;
let asks = 0;
/** The tabs whose page was asked for the keyboard since the last look, and how often. */
const asked = () => {
  const tabs = ["t-a", "t-b", "t-c"].filter((id) => takePageKeyboard(id));
  const n = asks;
  asks = 0;
  return { tabs, n };
};
const none = { tabs: [], n: 0 };
/** The task after a reply: its watcher waits out the presenters' microtasks. */
const settle = () => new Promise((r) => setTimeout(r, 0)).then(() => new Promise((r) => setTimeout(r, 0)));

/** Pane p-a shows `front` (of t-a, t-b), pane p-b shows t-c; `focus` is the focused pane. */
const seed = (front: string, focus = "p-a", rev = 1) =>
  seedLayout(layoutOf([space(row("s-r", [pane("p-a", [tab("t-a", "prs"), tab("t-b", "prs")], front), pane("p-b", [tab("t-c", "prs")])]), focus)], rev));

/** A layout verb's reply, the layout event arriving before it, as the daemon's usually does. */
function replies(tabId: string, opts: { front?: string; focus?: string; existing?: boolean } = {}) {
  invokeCommand.mockImplementationOnce(async () => {
    await seed(opts.front ?? tabId, opts.focus, 2);
    return { message: "", resultJson: JSON.stringify({ revision: 2, changed: true, tabId, ...(opts.existing && { existing: true }) }), layoutRevision: 2, layoutTab: tabId };
  });
}

/**
 * A navigation's reply (pr.dashboard.open): its NavigationResult, and for the window the tab that
 * took the focus (`tab`, none from an older daemon), at revision 2 when `front` comes to the front
 * then, after the reply (a task later, or `afterMs`), else at the layout's as it is.
 */
function navigates(focused: boolean, opts: { tab?: string; existing?: boolean; front?: string; afterMs?: number } = {}) {
  invokeCommand.mockImplementationOnce(() => {
    const { front } = opts;
    if (front) setTimeout(() => { void seed(front, "p-a", 2); }, opts.afterMs ?? 0);
    const named = opts.tab ? { layoutRevision: front ? 2 : 1, layoutTab: opts.tab } : {};
    return Promise.resolve({ message: "", resultJson: JSON.stringify({ existing: opts.existing === true, focused }), ...named });
  });
}

let stop = () => {};
let unlisten = () => {};

beforeEach(async () => {
  resetLayout();
  resetShellView();
  resetPageKeyboard();
  asks = 0;
  unlisten = onPageKeyboardAsk(() => { asks++; });
  invokeCommand.mockReset();
  await seed("t-a");
  stop = startKeyboardFollowsOpen();
});

afterEach(() => {
  stop();
  unlisten();
  vi.useRealTimers();
  resetKeyboardAt();
  document.body.replaceChildren();
});

/** Pane p-a's body showing a page, which has the keyboard while `has` says so. */
function pageInFront(has: () => boolean): void {
  const body = document.createElement("div");
  body.id = shellBodyDomId("p-a");
  const slot = document.createElement("div");
  body.append(slot);
  document.body.append(body);
  pageTellsKeyboard(slot, has);
}

describe("a command the window ran for the user", () => {
  it("that brought a tab to the front of the focused pane moves the keyboard into it", async () => {
    replies("t-b");
    await runCommandForResult("tab.open", {}, { ctx });
    await settle();
    expect(asked()).toEqual({ tabs: ["t-b"], n: 1 });
  });

  it("that found its tab open in front moves the keyboard into it, as the row of a page in front does", async () => {
    replies("t-a", { existing: true });
    await runCommandForResult("tab.open", {}, { ctx });
    await settle();
    expect(asked()).toEqual({ tabs: ["t-a"], n: 1 });
  });

  it.each<[string, () => void]>([
    ["names the tab in front without opening it (a tab's menu: pin)", () => { replies("t-a"); }],
    ["puts its tab in front of a pane that is not focused", () => { replies("t-c", { front: "t-a" }); }],
    ["opens a tab that does not take the focus", () => { navigates(false, { front: "t-b" }); }],
  ])("leaves the keyboard where it is when it %s", async (_what, reply) => {
    reply();
    await runCommandForResult("tab.open", {}, { ctx });
    await settle();
    expect(asked()).toEqual(none);
  });

  it("asks nothing after a key's own presenter moved it, whose pane asks the page", async () => {
    replies("t-b");
    // keyPresenters' thenFocus: the keyboard into the focused pane once the commit is in.
    await runCommandForResult("thread.diff", {}, { ctx, quiet: true }).then(() => { requestPaneFocus("p-a"); });
    await settle();
    expect(request()).toEqual({ paneId: "p-a", seq: 1 });
    expect(asked()).toEqual(none);
  });

  it("never moves the keyboard into the pane: a tab of the shell's own keeps it where it puts it (a thread's find bar)", async () => {
    replies("t-b");
    await runCommandForResult("tab.open", {}, { ctx });
    await settle();
    expect(request().seq).toBe(0);
  });

  it("leaves it alone for a page's or a plugin's call", async () => {
    replies("t-b");
    await runCommandForResult("tab.open", {}, { ctx, caller: "a plugin" });
    await settle();
    expect(asked()).toEqual(none);
  });

  it("that took the focus to a page's tab (Pull Requests) moves it once the tab is in front", async () => {
    navigates(true, { tab: "t-b", front: "t-b" });
    await runCommandForResult("pr.dashboard.open", {}, { ctx });
    expect(asks).toBe(0);
    await settle();
    expect(asked()).toEqual({ tabs: ["t-b"], n: 1 });
  });

  it("moves it into a tab that arrives late, well after the reply", async () => {
    vi.useFakeTimers();
    navigates(true, { tab: "t-b", front: "t-b", afterMs: 1500 });
    await runCommandForResult("pr.dashboard.open", {}, { ctx });
    await vi.advanceTimersByTimeAsync(1000);
    expect(asks).toBe(0);
    await vi.advanceTimersByTimeAsync(600);
    expect(asked()).toEqual({ tabs: ["t-b"], n: 1 });
  });

  it("that found its tab in front already moves the keyboard into it", async () => {
    navigates(true, { tab: "t-a", existing: true });
    await runCommandForResult("pr.dashboard.open", {}, { ctx });
    await settle();
    expect(asked()).toEqual({ tabs: ["t-a"], n: 1 });
  });

  it("that found its tab in front does not take the tab of a thread's open after it for its own", async () => {
    navigates(true, { tab: "t-a", existing: true });
    await runCommandForResult("pr.dashboard.open", {}, { ctx });
    await settle();
    asked();
    // A thread's tab.open, well within 2 s: no command that this window ran.
    await seed("t-b", "p-a", 2);
    await settle();
    expect(asked()).toEqual(none);
  });

  it("that found its tab in front leaves a user's click on another tab after it to the click", async () => {
    navigates(true, { tab: "t-a", existing: true });
    await runCommandForResult("pr.dashboard.open", {}, { ctx });
    await settle();
    asked();
    // The click focuses p-b's t-c, and its strip asks the page (PaneTabStrip).
    await seed("t-c", "p-b", 2);
    askPageKeyboard("t-c");
    await settle();
    expect(asked()).toEqual({ tabs: ["t-c"], n: 1 });
  });

  it("whose reply names no tab (an older daemon) moves nothing, and takes no later tab for it", async () => {
    navigates(true, { existing: true });
    await runCommandForResult("pr.dashboard.open", {}, { ctx });
    await seed("t-b", "p-a", 2);
    await settle();
    expect(asked()).toEqual(none);
  });
});

describe("a page's act that opens a tab, after the user's press in the page", () => {
  it("moves the keyboard into the tab that its reply names, once that is in front", async () => {
    keyboardToOpened({ tabId: "t-b", revision: 2 });
    expect(asks).toBe(0);
    await seed("t-b", "p-a", 2);
    await settle();
    expect(asked()).toEqual({ tabs: ["t-b"], n: 1 });
  });

  it("moves it when the tab was in front by the time the act answered", async () => {
    await seed("t-c", "p-b", 2);
    keyboardToOpened({ tabId: "t-c", revision: 2 });
    await settle();
    expect(asked()).toEqual({ tabs: ["t-c"], n: 1 });
  });

  it("that found its tab in front does not take the tab of a thread's open after it for its own", async () => {
    keyboardToOpened({ tabId: "t-a", revision: 1 });
    await settle();
    expect(asked()).toEqual({ tabs: ["t-a"], n: 1 });
    await seed("t-b", "p-a", 2);
    await settle();
    expect(asked()).toEqual(none);
  });

  it("asks nothing when it named its own tab and its page kept the keyboard: the page moved itself", async () => {
    pageInFront(() => true);
    keyboardToOpened({ tabId: "t-a", revision: 1 }, "t-a");
    await settle();
    expect(asked()).toEqual(none);
  });

  it("asks its own tab's page when the keyboard went elsewhere meanwhile", async () => {
    pageInFront(() => false);
    keyboardToOpened({ tabId: "t-a", revision: 1 }, "t-a");
    await settle();
    expect(asked()).toEqual({ tabs: ["t-a"], n: 1 });
  });

  it("asks the page of a tab it opened, though its own page had the keyboard in the same pane", async () => {
    pageInFront(() => true);
    keyboardToOpened({ tabId: "t-b", revision: 2 }, "t-a");
    await seed("t-b", "p-a", 2);
    await settle();
    expect(asked()).toEqual({ tabs: ["t-b"], n: 1 });
  });

  it("leaves it where it is when the tab it names is not in front of the focused pane by then", async () => {
    keyboardToOpened({ tabId: "t-b", revision: 2 });
    await seed("t-c", "p-b", 2);
    await settle();
    expect(asked()).toEqual(none);
  });
});
