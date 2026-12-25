import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShellListThread } from "@/lib/shellSections";

/**
 * Which of this window's commands carry the thread to show next, and with what. The
 * pick itself is lib/nextThread.test.ts.
 */

const invokeCommand = vi.hoisted(() => vi.fn());
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), invokeCommand }));
vi.mock("@/lib/notify", () => ({ notify: vi.fn(() => "id"), notifyProgress: vi.fn(), dismissNotice: vi.fn() }));
const list = vi.hoisted(() => ({ threads: [] as ShellListThread[] }));
vi.mock("./shellList", () => ({
  getShellListThreads: () => list.threads,
  getShellListOptions: () => ({ currentSpaceId: "sp-a", needsScope: "all" }),
}));

const { nextThreadArgs, startNextThread } = await import("./nextThread");
const { runCommandForResult } = await import("./commands");
const { resetLayout, useLayoutStore } = await import("./layout");
const { layoutOf, pane, row, seedLayout, space, tab } = await import("@/test/shellLayout");

const ctx = { activeTerminalId: "", activeThreadId: "s-1", activeProjectId: "", activeWorktreePath: "", activeView: "", activeWorkspaceId: "" };

const t = (id: string, o: Partial<ShellListThread> = {}): ShellListThread => ({ id, pinned: false, group: "idle", archivedAtMs: null, snoozedUntilMs: null, spaceId: "sp-a", ...o });

// The sidebar's Active list: s-1, s-2, s-3 (most recent activity first); s-1 is the thread closed.
const THREADS = [t("s-3", { lastActivityAtMs: 1 }), t("s-2", { lastActivityAtMs: 2 }), t("s-1", { lastActivityAtMs: 3 })];

/** s-1 alone in p-1 (focused), the Pull Requests page in p-2. */
const ALONE = layoutOf([space(row("r", [pane("p-1", [tab("t-1", "thread", "s-1")]), pane("p-2", [tab("t-p", "prs")])]), "p-1")]);

beforeEach(async () => {
  vi.clearAllMocks();
  invokeCommand.mockResolvedValue({ message: "", resultJson: "" });
  list.threads = THREADS;
  resetLayout();
  await seedLayout(ALONE);
});

describe("nextThreadArgs", () => {
  it.each([
    { name: "cmd+w on the thread's tab", cmd: "tab.close", args: {}, want: { next: "s-2" } },
    { name: "a thread tab's ×", cmd: "tab.close", args: { tab: "t-1" }, want: { next: "s-2" } },
    { name: "a page's ×: no thread closes", cmd: "tab.close", args: { tab: "t-p" }, want: null },
    { name: "the header's Close", cmd: "tab.close", args: { thread: "s-1" }, want: { next: "s-2" } },
    { name: "Close Thread Tab", cmd: "tab.close", args: { thread: "active" }, want: { next: "s-2" } },
    { name: "Close Other Tabs: the tab it keeps may be the thread's", cmd: "tab.close", args: { others: "true" }, want: null },
    { name: "several tabs, the thread's among them", cmd: "tab.close", args: { tab: "t-p,t-1" }, want: { next: "s-2" } },
    { name: "Close Pane on the thread's pane", cmd: "pane.close", args: { pane: "p-1" }, want: { next: "s-2" } },
    { name: "Close Pane on a pane of no thread", cmd: "pane.close", args: { pane: "p-2" }, want: null },
    { name: "an archive", cmd: "thread.archive", args: { thread: "s-1", archived: "true" }, want: { next: "s-2" } },
    { name: "an unarchive", cmd: "thread.archive", args: { thread: "s-1", archived: "false" }, want: null },
    { name: "a snooze", cmd: "thread.snooze", args: { thread: "s-1", at: "1h" }, want: { next: "s-2" } },
    { name: "a save for later", cmd: "thread.snooze", args: { save: "true" }, want: { next: "s-2" } },
    { name: "an unsnooze", cmd: "thread.snooze", args: { thread: "s-1", snoozed: "false" }, want: null },
    { name: "a removal", cmd: "thread.remove", args: { thread: "s-1" }, want: { next: "s-2" } },
    { name: "a thread whose tab is not open", cmd: "thread.archive", args: { thread: "s-3", archived: "true" }, want: null },
    { name: "a next given already", cmd: "tab.close", args: { next: "s-3" }, want: null },
    { name: "another command", cmd: "thread.pin", args: { thread: "s-1" }, want: null },
  ])("$name", ({ cmd, args, want }) => {
    expect(nextThreadArgs(cmd, args as Record<string, string>, ctx)).toEqual(want);
  });

  it("nothing while another thread's tab is open in the space (the focus returns there)", async () => {
    await seedLayout(layoutOf([space(row("r", [pane("p-1", [tab("t-1", "thread", "s-1")]), pane("p-2", [tab("t-3", "thread", "s-3")])]), "p-1")], 2));
    expect(nextThreadArgs("tab.close", {}, ctx)).toBeNull();
    expect(nextThreadArgs("thread.archive", { thread: "s-1", archived: "true" }, ctx)).toBeNull();
  });

  it("several put away together count as gone: the last of them open in the space gets the next one, relative to the list once they are all gone", async () => {
    await seedLayout(layoutOf([space(row("r", [pane("p-1", [tab("t-1", "thread", "s-1")]), pane("p-2", [tab("t-2", "thread", "s-2")])]), "p-2")], 2));
    // s-2's tab has the focus: its place is the one taken, its row the one read (below it: s-3).
    expect(nextThreadArgs("thread.archive", { thread: "s-1,s-2", archived: "true" }, ctx)).toEqual({ next: "s-3" });
    expect(nextThreadArgs("thread.snooze", { thread: "s-2,s-1", save: "true" }, ctx)).toEqual({ next: "s-3" });
    expect(nextThreadArgs("thread.remove", { thread: "s-1,s-2" }, ctx)).toEqual({ next: "s-3" });
  });

  it("closing a pane closes every thread in it", async () => {
    await seedLayout(layoutOf([space(pane("p-1", [tab("t-1", "thread", "s-1"), tab("t-2", "thread", "s-2")], "t-1"), "p-1")], 2));
    expect(nextThreadArgs("pane.close", {}, ctx)).toEqual({ next: "s-3" });
  });

  it("a close in another space than the window's: nothing", async () => {
    await seedLayout(layoutOf([space(pane("p-1", [tab("t-p", "prs")]), "p-1"), space(pane("p-9", [tab("t-1", "thread", "s-1")]), "p-9", { id: "sp-b", name: "Two" })], 2));
    expect(nextThreadArgs("thread.archive", { thread: "s-1", archived: "true" }, ctx)).toBeNull();
  });

  it("no thread to show: nothing (the New thread composer shows, as before)", () => {
    list.threads = [t("s-1")];
    expect(nextThreadArgs("tab.close", {}, ctx)).toBeNull();
  });

  it("before the layout loads: nothing", () => {
    resetLayout();
    expect(useLayoutStore.getState().loaded).toBe(false);
    expect(nextThreadArgs("tab.close", {}, ctx)).toBeNull();
  });
});

describe("this window's commands", () => {
  let stop: () => void = () => {};
  beforeEach(() => {
    stop = startNextThread();
  });
  afterEach(() => {
    stop();
  });

  const sent = () => invokeCommand.mock.calls.map((c) => ({ name: c[0] as string, args: c[2] as Record<string, string> }));

  it("carry the next thread to the daemon", async () => {
    await runCommandForResult("tab.close", { tab: "t-1" }, { ctx, quiet: true });
    await runCommandForResult("thread.archive", { thread: "s-1", archived: "true" }, { ctx, quiet: true });
    expect(sent()).toEqual([
      { name: "tab.close", args: { tab: "t-1", next: "s-2" } },
      { name: "thread.archive", args: { thread: "s-1", archived: "true", next: "s-2" } },
    ]);
  });

  it("a plugin's or a page's call (a caller) carries none: the user did not close the thread here", async () => {
    await runCommandForResult("tab.close", { tab: "t-1" }, { ctx, quiet: true, caller: "plugin:x" });
    expect(sent()).toEqual([{ name: "tab.close", args: { tab: "t-1" } }]);
  });
});
