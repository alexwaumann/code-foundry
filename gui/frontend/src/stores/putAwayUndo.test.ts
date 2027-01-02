import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfirmationView } from "@/api/command";
import type { ThreadView } from "@/api/threads";
import type { Notice } from "@/lib/notify";

const invokeCommand = vi.hoisted(() => vi.fn());
class NeedsConfirm extends Error {
  constructor(readonly confirm: ConfirmationView) {
    super(confirm.message);
  }
}
vi.mock("@/api/command", async (orig) => ({
  ...(await orig<typeof import("@/api/command")>()),
  invokeCommand,
  confirmationOf: (err: unknown) => (err instanceof NeedsConfirm ? err.confirm : null),
}));
const applyLayoutOp = vi.hoisted(() => vi.fn(() => Promise.resolve({ rev: 0 })));
vi.mock("@/api/layout", async (orig) => ({ ...(await orig<typeof import("@/api/layout")>()), applyLayoutOp }));
const notify = vi.hoisted(() => vi.fn<(n: Notice) => string>(() => "id"));
const dismissNotice = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notify", () => ({ notify, notifyProgress: vi.fn(), dismissNotice }));

const { putAwayOf, startPutAwayUndo, undoDescription, undoTitle } = await import("./putAwayUndo");
const { dismissUndo, runUndo, UNDO_TOAST_ID, undoShowing } = await import("./undoToast");
const { archiveThread, saveThreadForLater, snoozeThread, unsnoozeThread } = await import("./threadActions");
const { archiveThreads, markThreadsUnread, removeThreads, saveThreadsForLater, snoozeThreads, unsnoozeThreads } = await import("./bulkThreadActions");
const { moveThreadsToSpace, runSpaceDrop } = await import("@/shell/spaceActions");
const { clearSidebarSelection, selectedSidebarThreads, setSidebarOrder, toggleSidebarRow } = await import("./sidebarSelection");
const { runCommandForResult } = await import("./commands");
const { startUndos } = await import("./undos");
const { answerConfirm, useConfirmStore } = await import("./confirm");
const { useThreadsStore } = await import("./threads");
const { resetLayout } = await import("./layout");
const { handleKeyDown, installKeybindings } = await import("@/keys/bindings");
const { useUiStore } = await import("./ui");
const { layoutOf, pane, row, seedLayout, space, tab } = await import("@/test/shellLayout");
const { resetComposerDrafts, startComposerDrafts } = await import("@/shell/composerDrafts");
const { getDraft, updateDraft, useComposeStore } = await import("./compose");
const { threadDraftKey } = await import("@/lib/threadDraft");

// Wednesday 2026-11-18, 2:12 PM local.
const NOW = new Date(2026, 10, 18, 14, 12).getTime();
const TOMORROW_9 = new Date(2026, 10, 19, 9, 0).getTime();
const ctx = { activeTerminalId: "", activeThreadId: "s-1", activeProjectId: "", activeWorktreePath: "", activeView: "", activeWorkspaceId: "" };

function thread(id: string, name: string, archived = false): ThreadView {
  return { id, name, projectId: "", worktreePath: "", workspaceId: "", archivedAtMs: archived ? 1 : null, snoozedUntilMs: null } as unknown as ThreadView;
}

/** The undo toasts shown so far. */
const undoToasts = () => notify.mock.calls.map((c) => c[0]).filter((n) => n.id === UNDO_TOAST_ID);
/** The last undo toast shown. */
function lastUndo(): Notice {
  const n = undoToasts().at(-1);
  if (!n) throw new Error("no undo toast");
  return n;
}
/** The commands invoked, as name + args. */
const invoked = () => invokeCommand.mock.calls.map((c) => ({ name: c[0] as string, args: c[2] as Record<string, string> }));

let stop: () => void = () => {};

/** The archives the daemon answered with an undo, by the undo's id: the threads each archived. */
const archives = new Map<string, string[]>();

/** The daemon: an archive's answer has an undo, whose undo.run puts back every thread it archived. */
function daemon(name: string, c: typeof ctx, args: Record<string, string>) {
  if (name === "thread.archive" && args.archived !== "false") {
    const id = `u-${String(archives.size + 1)}`;
    const ids = (args.thread || c.activeThreadId).split(",");
    archives.set(id, ids);
    return Promise.resolve({ message: "done", resultJson: "", undo: { id, label: `Archived ${ids.join(", ")}`, action: "Undo" } });
  }
  if (name === "undo.run") return Promise.resolve({ message: "done", resultJson: ran(args.undo ?? "", archives.get(args.undo ?? "") ?? []) });
  return Promise.resolve({ message: "done", resultJson: "" });
}

/** undo.run's answer (pageapi.UndoRan). */
function ran(undoId: string, done: string[], kept: string[] = []): string {
  return JSON.stringify({ undoId, done, refused: kept.map((part) => ({ part, code: "unavailable", error: "busy" })), kept });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  archives.clear();
  invokeCommand.mockImplementation(daemon);
  useThreadsStore.setState({ byId: { "s-1": thread("s-1", "Fix the login bug"), "s-2": thread("s-2", "Write docs"), "s-3": thread("s-3", "") }, order: ["s-1", "s-2", "s-3"] });
  resetLayout();
  const stopUndos = startUndos();
  const stopPutAway = startPutAwayUndo();
  stop = () => {
    stopPutAway();
    stopUndos();
  };
});

afterEach(() => {
  clearSidebarSelection();
  dismissUndo();
  stop();
  vi.useRealTimers();
});

function batch(done: string[], refused: string[]) {
  const failed = refused.map((id) => ({ id, error: "refused" }));
  return { resultJson: JSON.stringify({ done, failed, rev: 0 }), message: "server summary", exitCode: failed.length ? 1 : 0 };
}

/** An archive's batch answer, with the daemon's undo of what it archived. */
function archived(done: string[], refused: string[]) {
  const id = `u-${String(archives.size + 1)}`;
  archives.set(id, done);
  return { ...batch(done, refused), undo: { id, label: `Archived ${done.join(", ")}`, action: "Undo" } };
}

describe("a bulk command with refusals", () => {
  const ids = ["s-1", "s-2", "s-3"];
  beforeEach(() => {
    setSidebarOrder(ids, null);
    for (const id of ids) toggleSidebarRow(id);
  });

  it("names and undoes just the successes in selection order, even when the daemon ran the focused row last", async () => {
    invokeCommand.mockResolvedValueOnce(archived(["s-3", "s-1"], ["s-2"]));
    expect(await archiveThreads(ids, true)).toBe(false);
    expect(selectedSidebarThreads()).toEqual(["s-2"]);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(lastUndo()).toMatchObject({ level: "neutral", title: "2 archived, 1 failed", description: { props: { children: "Fix the login bug and s-3" } } });
    runUndo();
    await vi.waitFor(() => {
      expect(invoked().at(-1)).toEqual({ name: "undo.run", args: { undo: "u-1" } });
    });
    expect(selectedSidebarThreads()).toEqual(["s-2"]);
  });

  it.each([
    { title: "0 archived, 3 failed", run: () => archiveThreads(ids, true) },
    { title: "0 snoozed, 3 failed", run: () => snoozeThreads(ids, TOMORROW_9) },
    { title: "0 saved for later, 3 failed", run: () => saveThreadsForLater(ids) },
  ])("$title leaves the selection and no Undo", async ({ title, run }) => {
    invokeCommand.mockResolvedValueOnce(batch([], ids));
    expect(await run()).toBe(false);
    expect(selectedSidebarThreads()).toEqual(ids);
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ level: "error", title, description: "refused" }));
    expect(runUndo()).toBe(false);
  });

  it.each([
    { title: "removed", run: () => removeThreads(ids) },
    { title: "marked unread", run: () => markThreadsUnread(ids) },
    { title: "unsnoozed", run: () => unsnoozeThreads(ids) },
    { title: "unarchived", run: () => archiveThreads(ids, false) },
    { title: "moved", run: () => moveThreadsToSpace(ids, "sp-b") },
    { title: "moved", run: () => runSpaceDrop({ space: "sp-b", commands: [{ name: "thread.space.move", args: { space: "sp-b", thread: ids.join(",") } }] }) },
  ])("counts threads $title and leaves only refusals selected", async ({ title, run }) => {
    invokeCommand.mockResolvedValueOnce(batch(["s-2"], ["s-1", "s-3"]));
    expect(await run()).toBe(false);
    expect(selectedSidebarThreads()).toEqual(["s-1", "s-3"]);
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ level: "warning", title: `1 ${title}, 2 failed` }));
    expect(runUndo()).toBe(false);
  });

  it("does not guess at Undo when there is a nonzero exit and no readable breakdown", async () => {
    invokeCommand.mockResolvedValueOnce({ resultJson: "?", message: "refused", exitCode: 1 });
    expect(await archiveThreads(ids, true)).toBe(false);
    expect(selectedSidebarThreads()).toEqual(ids);
    expect(runUndo()).toBe(false);
  });
});

describe("putAwayOf", () => {
  const archived = (id: string) => id === "s-9";
  it.each([
    { name: "a snooze until a time", cmd: "thread.snooze", args: { at: new Date(TOMORROW_9).toISOString() }, want: { kind: "snooze", ids: ["s-1"], untilMs: TOMORROW_9 } },
    { name: "save for later", cmd: "thread.snooze", args: { save: "true" }, want: { kind: "save", ids: ["s-1"], untilMs: null } },
    { name: "a snooze of several", cmd: "thread.snooze", args: { thread: "s-1, s-2", at: new Date(TOMORROW_9).toISOString() }, want: { kind: "snooze", ids: ["s-1", "s-2"], untilMs: TOMORROW_9 } },
    { name: "a snooze given an id", cmd: "thread.snooze", args: { thread: "s-2", save: "true" }, want: { kind: "save", ids: ["s-2"], untilMs: null } },
    { name: "a snooze to a time it cannot read", cmd: "thread.snooze", args: { at: "after the meeting" }, want: { kind: "snooze", ids: ["s-1"], untilMs: null } },
    { name: "an unsnooze", cmd: "thread.snooze", args: { snoozed: "false" }, want: null },
    { name: "an archive", cmd: "thread.archive", args: { archived: "true" }, want: { kind: "archive", ids: ["s-1"], untilMs: null } },
    { name: "the archive toggle on a thread not archived", cmd: "thread.archive", args: {}, want: { kind: "archive", ids: ["s-1"], untilMs: null } },
    { name: "the archive toggle on an archived thread (an unarchive)", cmd: "thread.archive", args: { thread: "s-9" }, want: null },
    { name: "the archive toggle on several archives", cmd: "thread.archive", args: { thread: "s-9,s-2" }, want: { kind: "archive", ids: ["s-9", "s-2"], untilMs: null } },
    { name: "an unarchive", cmd: "thread.archive", args: { archived: "false" }, want: null },
    { name: "an archive of the threads below one", cmd: "thread.archive", args: { "descendants-of": "s-1" }, want: null },
    { name: "another command", cmd: "thread.pin", args: { pinned: "true" }, want: null },
  ])("$name", ({ cmd, args, want }) => {
    expect(putAwayOf(cmd, args as Record<string, string>, ctx, archived)).toEqual(want);
  });

  it("is nothing without a thread", () => {
    expect(putAwayOf("thread.archive", { archived: "true" }, { ...ctx, activeThreadId: "" })).toBeNull();
  });
});

describe("an archive of a thread that works", () => {
  it("is not asked about, and its toast says that Claude stopped", async () => {
    useThreadsStore.setState({ byId: { "s-1": { ...thread("s-1", "Refactor sidebar tree"), status: "busy" } }, order: ["s-1"] });
    expect(await archiveThread("s-1", true)).toBe(true);
    expect(lastUndo()).toMatchObject({ title: "Archived, Claude stopped", description: { props: { children: "Refactor sidebar tree" } } });
  });

  it("says nothing of Claude for an idle one", async () => {
    expect(await archiveThread("s-1", true)).toBe(true);
    expect(lastUndo()).toMatchObject({ title: "Archived" });
  });
});

describe("an archive's toast", () => {
  it("is the daemon's undo in the words of a put-away, by the thread list", async () => {
    invokeCommand.mockResolvedValueOnce({ message: "done", resultJson: "", undo: { id: "u-9", label: "Archived “Fix the login bug”", action: "Undo", loses: "Its background work was stopped" } });
    await archiveThread("s-1", true);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(lastUndo()).toMatchObject({ level: "neutral", position: "bottom-left", title: "Archived", description: { props: { children: "Fix the login bug" } } });
    invokeCommand.mockClear();
    runUndo();
    await vi.waitFor(() => {
      expect(invoked()).toEqual([{ name: "undo.run", args: { undo: "u-9" } }]);
    });
  });

  it("is the command's success alone when the daemon gave no undo", async () => {
    invokeCommand.mockResolvedValueOnce({ message: "archived thread s-1", resultJson: "" });
    await archiveThread("s-1", true);
    expect(undoToasts()).toHaveLength(0);
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ level: "success" }));
  });
});

describe("the toast's words", () => {
  it.each([
    { name: "a snooze until tomorrow", p: { kind: "snooze", ids: ["a"], untilMs: TOMORROW_9 }, want: "Snoozed until tomorrow, 9:00 AM" },
    { name: "a snooze later today", p: { kind: "snooze", ids: ["a"], untilMs: NOW + 3_600_000 }, want: "Snoozed until 3:12 PM" },
    { name: "a snooze of three until tomorrow", p: { kind: "snooze", ids: ["a", "b", "c"], untilMs: TOMORROW_9 }, want: "Snoozed 3 threads until tomorrow, 9:00 AM" },
    { name: "a snooze to a time it cannot tell", p: { kind: "snooze", ids: ["a"], untilMs: null }, want: "Snoozed" },
    { name: "save for later", p: { kind: "save", ids: ["a"], untilMs: null }, want: "Saved for later" },
    { name: "save two for later", p: { kind: "save", ids: ["a", "b"], untilMs: null }, want: "Saved 2 threads for later" },
    { name: "an archive", p: { kind: "archive", ids: ["a"], untilMs: null }, want: "Archived" },
    { name: "an archive of three", p: { kind: "archive", ids: ["a", "b", "c"], untilMs: null }, want: "Archived 3 threads" },
    { name: "an archive that stopped Claude", p: { kind: "archive", ids: ["a"], untilMs: null, stopped: true }, want: "Archived, Claude stopped" },
  ] as const)("title: $name", ({ p, want }) => {
    expect(undoTitle({ ...p, ids: [...p.ids] }, NOW)).toBe(want);
  });

  it.each([
    [["Fix the login bug"], "Fix the login bug"],
    [["a", "b"], "a and b"],
    [["a", "b", "c"], "a, b and 1 more"],
    [["a", "b", "c", "d", "e"], "a, b and 3 more"],
  ])("description of %j: %s", (names, want) => {
    expect(undoDescription(names)).toBe(want);
  });

  it.each([
    { names: ["Alpha Lead"], workers: 1, want: "Alpha Lead and its worker thread" },
    { names: ["Alpha Lead"], workers: 2, want: "Alpha Lead and its 2 worker threads" },
    { names: ["a", "b"], workers: 1, want: "a and b and 1 worker thread" },
    { names: ["a", "b", "c"], workers: 2, want: "a, b and 1 more and 2 worker threads" },
    { names: ["a", "b"], workers: 0, want: "a and b" },
  ])("description of $names with $workers workers: $want", ({ names, workers, want }) => {
    expect(undoDescription(names, workers)).toBe(want);
  });
});

describe("after a put-away from this window", () => {
  it("shows one neutral toast bottom left, with Undo and its chord, a close button and the time of every button toast, in place of the success toast", async () => {
    await snoozeThread("s-1", TOMORROW_9);
    expect(notify).toHaveBeenCalledTimes(1);
    const n = lastUndo();
    expect(n).toMatchObject({ level: "neutral", position: "bottom-left", title: "Snoozed until tomorrow, 9:00 AM", closable: true });
    // The time of every toast with a button (lib/notify), none of its own.
    expect(n.duration).toBeUndefined();
    expect(n.action).toMatchObject({ label: "Undo", chord: "cmd+z" });
    expect(undoShowing()).toBe(true);
  });

  it.each([
    { name: "save for later", run: () => saveThreadForLater("s-1"), title: "Saved for later" },
    { name: "an archive from a row's button", run: () => archiveThread("s-1", true, { inView: true }), title: "Archived" },
    { name: "the bulk menu's archive", run: () => archiveThreads(["s-1", "s-2", "s-3"], true), title: "Archived 3 threads" },
    { name: "the bulk menu's snooze", run: () => snoozeThreads(["s-1", "s-2"], TOMORROW_9), title: "Snoozed 2 threads until tomorrow, 9:00 AM" },
    { name: "a key or the palette (the toggle)", run: () => runCommandForResult("thread.archive", {}, { ctx }), title: "Archived" },
  ])("$name: $title", async ({ run, title }) => {
    await run();
    expect(lastUndo().title).toBe(title);
    expect(notify.mock.calls.filter((c) => c[0].level === "success")).toHaveLength(0);
  });

  it("names the thread, or the first two and how many more (a thread without a name by its id)", async () => {
    await snoozeThread("s-3", TOMORROW_9);
    expect(lastUndo().description).toMatchObject({ props: { children: "s-3" } });
    await archiveThreads(["s-1", "s-2", "s-3"], true);
    expect(lastUndo().description).toMatchObject({ props: { children: "Fix the login bug, Write docs and 1 more" } });
  });

  it.each([
    { name: "a failure", run: async () => {
      invokeCommand.mockRejectedValueOnce(new Error("thread s-1 is resident"));
      await snoozeThread("s-1", TOMORROW_9);
    } },
    { name: "a declined confirmation", run: async () => {
      invokeCommand.mockRejectedValueOnce(new NeedsConfirm({ command: "thread.archive", title: "Archive", message: "Claude is still working" }));
      const done = archiveThread("s-1", true);
      await vi.waitFor(() => {
        expect(useConfirmStore.getState().pending).not.toBeNull();
      });
      answerConfirm(false);
      await done;
    } },
    { name: "an unsnooze", run: () => unsnoozeThread("s-1") },
    { name: "an unarchive", run: () => archiveThread("s-1", false) },
    { name: "a plugin's put-away", run: () => runCommandForResult("thread.archive", { archived: "true" }, { ctx, caller: "a plugin" }) },
  ])("shows no undo toast for $name", async ({ run }) => {
    await run();
    expect(undoToasts()).toHaveLength(0);
    expect(undoShowing()).toBe(false);
  });

  it("closing it (its timer, its X) leaves nothing to undo", async () => {
    await snoozeThread("s-1", TOMORROW_9);
    lastUndo().onClose?.();
    expect(undoShowing()).toBe(false);
    expect(runUndo()).toBe(false);
  });
});

describe("Undo", () => {
  it("restores a time, a save, a PR and a plugin, groups new snoozes and leaves a refusal alone", async () => {
    const event = { target: "acme/app#12", kind: "pr" as const, condition: "review", args: {}, label: "review", title: "", pluginName: "", waitingFor: "", sinceMs: NOW };
    const byId = {
      a: { ...thread("a", "A"), snoozedUntilMs: TOMORROW_9 },
      b: { ...thread("b", "B"), savedAtMs: NOW },
      c: { ...thread("c", "C"), savedAtMs: NOW, snoozeEvent: event },
      d: { ...thread("d", "D"), savedAtMs: NOW, snoozeEvent: { ...event, kind: "plugin" as const, target: "hello/tick", args: { thread: "d", every: "10s" } } },
      e: thread("e", "E"),
      f: thread("f", "F"),
      g: { ...thread("g", "G"), savedAtMs: NOW },
    };
    const ids = Object.keys(byId);
    useThreadsStore.setState({ byId, order: ids });
    invokeCommand.mockImplementationOnce(() => {
      // Simulate the new list arriving before the Invoke result.
      useThreadsStore.setState({ byId: Object.fromEntries(ids.map((id) => [id, thread(id, id)])) });
      return Promise.resolve(batch(ids.slice(0, -1), ["g"]));
    });
    await snoozeThreads(ids, TOMORROW_9 + 7 * 86400000);
    expect(lastUndo().title).toBe("6 snoozed, 1 failed");
    invokeCommand.mockClear();
    runUndo();
    await vi.waitFor(() => {
      expect(invoked()).toEqual([
        { name: "thread.snooze", args: { thread: "a", at: new Date(TOMORROW_9).toISOString() } },
        { name: "thread.snooze", args: { thread: "b", save: "true" } },
        { name: "thread.snooze", args: { thread: "c", repo: "acme/app", number: "12", until: "review" } },
        { name: "thread.snooze", args: { thread: "d", plugin: "hello/tick", arg: "every=10s\nthread=d" } },
        { name: "thread.snooze", args: { snoozed: "false", thread: "e,f" } },
      ]);
    });
    expect(undoToasts()).toHaveLength(1);
    expect(undoShowing()).toBe(false);
  });

  it("restores a timed reminder after Save for later without waking the focused preview", async () => {
    useThreadsStore.setState({ byId: { "s-1": { ...thread("s-1", "A"), snoozedUntilMs: TOMORROW_9 } } });
    await seedLayout(layoutOf([space(pane("p-1", [tab("t-1", "thread", "s-1")]), "p-1")]));
    await saveThreadForLater("s-1");
    invokeCommand.mockClear();
    runUndo();
    await vi.waitFor(() => {
      expect(invoked()).toEqual([{ name: "thread.snooze", args: { thread: "s-1", at: new Date(TOMORROW_9).toISOString() } }]);
    });
    expect(undoShowing()).toBe(false);
  });

  it("reports an expired reminder and continues with the next group without clearing the refused one", async () => {
    useThreadsStore.setState({ byId: {
      "s-1": { ...thread("s-1", "A"), snoozedUntilMs: NOW + 1000 },
      "s-2": thread("s-2", "B"),
    } });
    await saveThreadsForLater(["s-1", "s-2"]);
    vi.setSystemTime(NOW + 2000);
    invokeCommand.mockClear().mockRejectedValueOnce(new Error("time has passed"));
    runUndo();
    await vi.waitFor(() => {
      expect(invoked()).toEqual([
        { name: "thread.snooze", args: { thread: "s-1", at: new Date(NOW + 1000).toISOString() } },
        { name: "thread.snooze", args: { snoozed: "false", thread: "s-2" } },
      ]);
    });
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ level: "error", description: "time has passed" }));
    expect(undoShowing()).toBe(false);
  });
  it("unsnoozes the thread", async () => {
    await snoozeThread("s-1", TOMORROW_9);
    invokeCommand.mockClear();
    lastUndo().action?.onClick();
    await vi.waitFor(() => {
      expect(invoked()).toContainEqual({ name: "thread.snooze", args: { snoozed: "false", thread: "s-1" } });
    });
    expect(dismissNotice).toHaveBeenCalledWith(UNDO_TOAST_ID);
    expect(undoShowing()).toBe(false);
    expect(undoToasts()).toHaveLength(1);
  });

  it("takes an archive of several back with the daemon's undo", async () => {
    await archiveThreads(["s-1", "s-2"], true);
    invokeCommand.mockClear();
    expect(runUndo()).toBe(true);
    await vi.waitFor(() => {
      expect(invoked()).toEqual([{ name: "undo.run", args: { undo: "u-1" } }]);
    });
  });

  it("a newer put-away replaces the toast (the same id) and its Undo undoes only the newer", async () => {
    await snoozeThread("s-1", TOMORROW_9);
    await saveThreadForLater("s-2");
    expect(new Set(undoToasts().map((n) => n.id))).toEqual(new Set([UNDO_TOAST_ID]));
    expect(lastUndo().title).toBe("Saved for later");
    // The first toast's close does not end the second's.
    undoToasts()[0]?.onClose?.();
    invokeCommand.mockClear();
    expect(runUndo()).toBe(true);
    await vi.waitFor(() => {
      expect(invoked()).toEqual([{ name: "thread.snooze", args: { snoozed: "false", thread: "s-2" } }]);
    });
  });

  it("gives a woken thread's tab the focus back when it had it, once the daemon has put it back", async () => {
    await seedLayout(layoutOf([space(row("r", [pane("p-1", [tab("t-1", "thread", "s-1")]), pane("p-2", [tab("t-2", "thread", "s-2")])]), "p-1")]));
    await snoozeThread("s-1", TOMORROW_9);
    await seedLayout(layoutOf([space(row("r", [pane("p-1", [tab("t-c", "compose")]), pane("p-2", [tab("t-2", "thread", "s-2")])]), "p-1")], 2));
    invokeCommand.mockClear();
    runUndo();
    await vi.waitFor(() => {
      expect(invoked()).toContainEqual({ name: "thread.snooze", args: { snoozed: "false", thread: "s-1" } });
    });
    expect(invoked().some((c) => c.name === "tab.focus")).toBe(false);
    await seedLayout(layoutOf([space(row("r", [pane("p-1", [tab("t-9", "thread", "s-1")]), pane("p-2", [tab("t-2", "thread", "s-2")])]), "p-1")], 3));
    await vi.waitFor(() => {
      expect(invoked()).toContainEqual({ name: "tab.focus", args: { tab: "t-9", focus: "true" } });
    });
  });

  it("leaves the focus alone when the thread's tab did not have it", async () => {
    await seedLayout(layoutOf([space(row("r", [pane("p-1", [tab("t-1", "thread", "s-1")]), pane("p-2", [tab("t-2", "thread", "s-2")])]), "p-2")]));
    await snoozeThread("s-1", TOMORROW_9);
    invokeCommand.mockClear();
    runUndo();
    await vi.waitFor(() => {
      expect(invoked()).toEqual([{ name: "thread.snooze", args: { snoozed: "false", thread: "s-1" } }]);
    });
  });

  it("opens an unarchived thread's tab in place of the untouched New thread tab the archive left, with the focus it had", async () => {
    await seedLayout(layoutOf([space(pane("p-1", [tab("t-1", "thread", "s-1")]), "p-1")]));
    await archiveThread("s-1", true);
    await seedLayout(layoutOf([space(pane("p-1", [tab("t-c", "compose")]), "p-1")], 2));
    runUndo();
    await vi.waitFor(() => {
      expect(applyLayoutOp).toHaveBeenCalledWith({ op: "open_thread", thread: "s-1", compose: "t-c", focus: true });
    });
    expect(invoked()).toContainEqual({ name: "undo.run", args: { undo: "u-1" } });
  });

  it("opens it beside the composer once the user typed in it (a draft), at its old place", async () => {
    await seedLayout(layoutOf([space(pane("p-1", [tab("t-0", "prs"), tab("t-1", "thread", "s-1")], "t-0"), "p-2")]));
    await archiveThread("s-1", true);
    await seedLayout(layoutOf([space(pane("p-1", [tab("t-0", "prs"), tab("t-c", "compose", "", { params: { draft: "d-1" } })], "t-0"), "p-1")], 2));
    invokeCommand.mockClear();
    runUndo();
    await vi.waitFor(() => {
      expect(invoked()).toContainEqual({ name: "thread.open", args: { thread: "s-1", pane: "p-1", index: "1" } });
    });
    expect(applyLayoutOp).not.toHaveBeenCalled();
  });

  // The window opened the next thread in the put-away one's place.
  it("puts an unarchived thread back in its place where the next thread took it, with the focus (Tabs: beside it; Panes: in place of it, as an open replaces)", async () => {
    await seedLayout(layoutOf([space(pane("p-1", [tab("t-1", "thread", "s-1")]), "p-1")]));
    await runCommandForResult("thread.archive", { thread: "s-1", archived: "true", next: "s-2" }, { ctx });
    await seedLayout(layoutOf([space(pane("p-1", [tab("t-2", "thread", "s-2")]), "p-1")], 2));
    invokeCommand.mockClear();
    runUndo();
    await vi.waitFor(() => {
      expect(invoked()).toEqual([
        { name: "undo.run", args: { undo: "u-1" } },
        { name: "thread.open", args: { thread: "s-1", pane: "p-1", index: "0", focus: "true" } },
      ]);
    });
  });

  it("puts a woken thread back in the place the next thread took, with the focus, without waiting for the wake", async () => {
    await seedLayout(layoutOf([space(row("r", [pane("p-1", [tab("t-1", "thread", "s-1")]), pane("p-2", [tab("t-p", "prs")])]), "p-1")]));
    await runCommandForResult("thread.snooze", { thread: "s-1", at: new Date(TOMORROW_9).toISOString(), next: "s-2" }, { ctx });
    expect(lastUndo().title).toBe("Snoozed until tomorrow, 9:00 AM");
    await seedLayout(layoutOf([space(row("r", [pane("p-1", [tab("t-2", "thread", "s-2")]), pane("p-2", [tab("t-p", "prs")])]), "p-1")], 2));
    invokeCommand.mockClear();
    runUndo();
    await vi.waitFor(() => {
      expect(invoked()).toEqual([
        { name: "thread.snooze", args: { snoozed: "false", thread: "s-1" } },
        { name: "thread.open", args: { thread: "s-1", pane: "p-1", index: "0", focus: "true" } },
      ]);
    });
    expect(invoked().some((c) => c.name === "tab.focus")).toBe(false);
  });

  describe("what an archive took with it", () => {
    /** s-1 leads: w-1 and w-3 are its workers, w-2 is w-1's; w-3 was archived before. s-2 stands alone. */
    beforeEach(() => {
      const t = (id: string, name: string, more: Partial<ThreadView>) => ({ ...thread(id, name), createdBy: "", pinned: false, ...more });
      useThreadsStore.setState({
        byId: {
          "s-1": t("s-1", "Alpha Lead", { pinned: true }),
          "s-2": t("s-2", "Write docs", {}),
          "w-1": t("w-1", "Worker one", { createdBy: "s-1" }),
          "w-2": t("w-2", "Sub-worker", { createdBy: "w-1" }),
          "w-3": t("w-3", "Old worker", { createdBy: "s-1", archivedAtMs: 1 }),
        },
        order: ["s-1", "s-2", "w-1", "w-2", "w-3"],
      });
    });
    /** The daemon's archive as the window hears of it: these threads are archived now. */
    const archivedNow = (...ids: string[]) => {
      const byId = { ...useThreadsStore.getState().byId };
      for (const id of ids) byId[id] = { ...byId[id], archivedAtMs: 7 } as ThreadView;
      useThreadsStore.setState({ byId });
    };

    it("names no worker of a refused lead", async () => {
      invokeCommand.mockResolvedValueOnce(archived(["s-2"], ["s-1"]));
      await archiveThreads(["s-1", "s-2"], true);
      expect(lastUndo().description).toMatchObject({ props: { children: "Write docs" } });
    });

    it("names the workers it takes along, never one archived before", async () => {
      await archiveThread("s-1", true);
      expect(lastUndo().description).toMatchObject({ props: { children: "Alpha Lead and its 2 worker threads" } });
    });

    it("names a worker picked with its lead once", async () => {
      await archiveThreads(["s-2", "w-1"], true);
      expect(lastUndo().description).toMatchObject({ props: { children: "Write docs and Worker one and 1 worker thread" } });
    });

    it("a partial undo leaves a lead it did not put back closed", async () => {
      await seedLayout(layoutOf([space(pane("p-1", [tab("t-1", "thread", "s-1")]), "p-1")]));
      await archiveThreads(["s-1", "s-2"], true);
      archivedNow("s-1", "s-2", "w-1", "w-2");
      await seedLayout(layoutOf([space(pane("p-1", [tab("t-c", "compose")]), "p-1")], 2));
      invokeCommand.mockClear();
      invokeCommand.mockResolvedValueOnce({ message: "put back 1 of 2: s-1 was archived again since", resultJson: ran("u-1", ["s-2"]), exitCode: 1 });
      runUndo();
      await vi.waitFor(() => {
        expect(notify).toHaveBeenCalledWith(expect.objectContaining({ level: "warning" }));
      });
      expect(invoked()).toEqual([{ name: "undo.run", args: { undo: "u-1" } }]);
      expect(applyLayoutOp).not.toHaveBeenCalled();
    });

    it("a snooze's Undo wakes the thread alone: no workers, no pin", async () => {
      await snoozeThread("s-1", TOMORROW_9);
      expect(lastUndo().description).toMatchObject({ props: { children: "Alpha Lead" } });
      invokeCommand.mockClear();
      runUndo();
      await vi.waitFor(() => {
        expect(invoked()).toEqual([{ name: "thread.snooze", args: { snoozed: "false", thread: "s-1" } }]);
      });
    });
  });

  describe("the tabs an archive closed", () => {
    /** s-1 and s-2 side by side, s-1 focused. */
    const both = () => seedLayout(layoutOf([space(row("r", [pane("p-1", [tab("t-1", "thread", "s-1")]), pane("p-2", [tab("t-2", "thread", "s-2")])]), "p-1")]));
    const opened = () => invoked().filter((c) => c.name === "thread.open").map((c) => c.args.thread);
    /** Lets what the answer set off run (only Date is faked here). */
    const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

    it("come back for the threads the undo put back, and the rest once another run of the undo puts them back", async () => {
      await both();
      await archiveThreads(["s-1", "s-2"], true);
      await seedLayout(layoutOf([space(row("r", [pane("p-1", [tab("t-3", "prs")]), pane("p-2", [tab("t-4", "prs")])]), "p-1")], 2));
      invokeCommand.mockClear();
      // s-1's way back waits on something that passes: the undo keeps it for another run.
      invokeCommand.mockResolvedValueOnce({ message: "", resultJson: ran("u-1", ["s-2"], ["s-1"]), exitCode: 1 });
      runUndo();
      await vi.waitFor(() => {
        expect(opened()).toEqual(["s-2"]);
      });
      // Run again from the palette.
      invokeCommand.mockResolvedValueOnce({ message: "", resultJson: ran("u-1", ["s-1"]) });
      await runCommandForResult("undo.run", { undo: "u-1" }, { ctx });
      await vi.waitFor(() => {
        expect(opened()).toEqual(["s-2", "s-1"]);
      });
    });

    it("come back after the palette's undo.run as after the toast's", async () => {
      await both();
      await archiveThread("s-2", true);
      dismissUndo();
      invokeCommand.mockClear();
      await runCommandForResult("undo.run", { undo: "u-1" }, { ctx });
      await vi.waitFor(() => {
        expect(invoked()).toContainEqual({ name: "thread.open", args: { thread: "s-2", pane: "p-2", index: "0" } });
      });
    });

    it.each([
      { name: "an undo.run that failed", answer: () => Promise.reject(new Error("the undo ran out")) },
      { name: "an undo.run that put nothing back", answer: () => Promise.resolve({ message: "", resultJson: ran("u-1", []), exitCode: 1 }) },
      { name: "an answer it cannot read", answer: () => Promise.resolve({ message: "", resultJson: "?" }) },
    ])("stay closed after $name", async ({ answer }) => {
      await both();
      await archiveThread("s-1", true);
      invokeCommand.mockClear();
      invokeCommand.mockImplementationOnce(answer);
      runUndo();
      await vi.waitFor(() => {
        expect(invoked()).toEqual([{ name: "undo.run", args: { undo: "u-1" } }]);
      });
      await settled();
      expect(opened()).toEqual([]);
    });

    it("stay closed after an undo of another change than their archive", async () => {
      await both();
      await archiveThread("s-1", true);
      invokeCommand.mockClear();
      invokeCommand.mockResolvedValueOnce({ message: "", resultJson: ran("u-7", ["s-1"]) });
      await runCommandForResult("undo.run", { undo: "u-7" }, { ctx });
      await settled();
      expect(opened()).toEqual([]);
    });
  });

  it("puts the unsent draft back before the thread's tab opens again", async () => {
    useThreadsStore.setState({ loaded: true });
    const stopDrafts = startComposerDrafts();
    try {
      await seedLayout(layoutOf([space(pane("p-1", [tab("t-1", "thread", "s-1")]), "p-1")]));
      updateDraft(threadDraftKey("s-1"), { text: "one more thing" });
      await archiveThread("s-1", true);
      // The archive's event, after the command's answer (the toast shows on the answer).
      useThreadsStore.setState({ byId: { ...useThreadsStore.getState().byId, "s-1": thread("s-1", "Fix the login bug", true) } });
      expect(useComposeStore.getState().drafts[threadDraftKey("s-1")]).toBeUndefined();
      await seedLayout(layoutOf([space(pane("p-1", [tab("t-c", "compose")]), "p-1")], 2));
      let atOpen = "";
      applyLayoutOp.mockImplementationOnce(() => {
        atOpen = getDraft(threadDraftKey("s-1")).text;
        return Promise.resolve({ rev: 0 });
      });
      runUndo();
      await vi.waitFor(() => {
        expect(applyLayoutOp).toHaveBeenCalled();
      });
      expect(atOpen).toBe("one more thing");
    } finally {
      stopDrafts();
      resetComposerDrafts();
      useComposeStore.setState({ drafts: {} });
    }
  });

  it("leaves an unarchived thread closed when its tab was not open", async () => {
    await archiveThread("s-1", true);
    invokeCommand.mockClear();
    runUndo();
    await vi.waitFor(() => {
      expect(invoked()).toEqual([{ name: "undo.run", args: { undo: "u-1" } }]);
    });
  });
});

describe("keys while an undo toast shows", () => {
  function press(key: string, meta: boolean, target: Element): KeyboardEvent {
    const e = new KeyboardEvent("keydown", { key, metaKey: meta, bubbles: true, cancelable: true });
    Object.defineProperty(e, "target", { value: target });
    handleKeyDown(e);
    return e;
  }

  /** The thread prompt (a contenteditable textbox, as ProseMirror draws it). */
  function field(): HTMLElement {
    document.body.innerHTML = `<div data-region="content"><div data-chord-yield><div role="textbox" contenteditable="true" tabindex="0"></div></div></div>`;
    const el = document.querySelector<HTMLElement>('[role="textbox"]');
    if (!el) throw new Error("no field");
    el.focus();
    return el;
  }

  /** Adds `html` to the page and returns its first element. */
  function add(html: string): HTMLElement {
    document.body.insertAdjacentHTML("beforeend", html);
    return document.body.lastElementChild as HTMLElement;
  }

  describe("left to what else owns the key", () => {
    let uninstall: () => void = () => {};
    beforeEach(async () => {
      uninstall = installKeybindings();
      await archiveThread("s-1", true);
      invokeCommand.mockClear();
    });
    afterEach(() => {
      uninstall();
      useUiStore.setState({ renamingThreadId: null, palette: { open: false, query: "", commandName: null, page: "commands", returnTo: "content" } });
      document.body.innerHTML = "";
    });

    it("cmd+z after the user typed in the field is the field's, every time, until a new toast", async () => {
      const el = field();
      el.dispatchEvent(new Event("input", { bubbles: true }));
      expect(press("z", true, el).defaultPrevented).toBe(false);
      expect(press("z", true, el).defaultPrevented).toBe(false);
      expect(undoShowing()).toBe(true);
      expect(invoked()).toEqual([]);
      // A new put-away's toast takes it again.
      await archiveThread("s-2", true);
      invokeCommand.mockClear();
      expect(press("z", true, el).defaultPrevented).toBe(true);
      expect(undoShowing()).toBe(false);
    });

    it("draws its chord only while cmd+z reaches it: not under a dialog, nor in a field typed in since", async () => {
      const works = undoToasts().at(-1)?.action?.chordWorks;
      const el = field();
      await vi.waitFor(() => {
        expect(works?.now()).toBe(true);
      });
      const dialog = add('<div data-slot="dialog-content" data-state="open"></div>');
      await vi.waitFor(() => {
        expect(works?.now()).toBe(false);
      });
      // Closing: on screen while it animates out, and no longer over the window.
      dialog.setAttribute("data-state", "closed");
      await vi.waitFor(() => {
        expect(works?.now()).toBe(true);
      });
      el.dispatchEvent(new Event("input", { bubbles: true }));
      expect(works?.now()).toBe(false);
      add("<button>x</button>").focus();
      await vi.waitFor(() => {
        expect(works?.now()).toBe(true);
      });
      dismissUndo();
      expect(works?.now()).toBe(false);
    });

    describe("a change made in a dialog", () => {
      const open = '<div data-slot="dialog-content" data-state="open"><button>Forget</button></div>';
      /** Puts s-2 away from a button in a dialog; returns the button and the toast's chord. */
      async function inDialog() {
        dismissUndo();
        const panel = add(open);
        const button = panel.querySelector("button") as HTMLElement;
        button.focus();
        await archiveThread("s-2", true);
        invokeCommand.mockClear();
        return { panel, button, works: lastUndo().action?.chordWorks };
      }

      it("takes cmd+z while that dialog is on top, and not while one opened since is over it; Escape stays the dialog's", async () => {
        const { button, works } = await inDialog();
        expect(works?.now()).toBe(true);
        expect(press("Escape", false, button).defaultPrevented).toBe(false);
        expect(undoShowing()).toBe(true);
        const over = add(open);
        await vi.waitFor(() => {
          expect(works?.now()).toBe(false);
        });
        expect(press("z", true, over).defaultPrevented).toBe(false);
        expect(undoShowing()).toBe(true);
        over.remove();
        await vi.waitFor(() => {
          expect(works?.now()).toBe(true);
        });
        expect(press("z", true, button).defaultPrevented).toBe(true);
        expect(undoShowing()).toBe(false);
        await vi.waitFor(() => {
          expect(invoked()).toContainEqual({ name: "undo.run", args: { undo: "u-2" } });
        });
      });

      it("once that dialog closed, takes cmd+z with no dialog on top, and leaves it to one opened after", async () => {
        const { panel, works } = await inDialog();
        panel.setAttribute("data-state", "closed");
        await vi.waitFor(() => {
          expect(works?.now()).toBe(true);
        });
        // Shown again, it is a dialog opened after the change.
        panel.setAttribute("data-state", "open");
        await vi.waitFor(() => {
          expect(works?.now()).toBe(false);
        });
        expect(press("z", true, panel).defaultPrevented).toBe(false);
        panel.remove();
        await vi.waitFor(() => {
          expect(works?.now()).toBe(true);
        });
      });

      it("still yields cmd+z to a field typed in since", async () => {
        const { panel, works } = await inDialog();
        const input = panel.appendChild(document.createElement("input"));
        input.focus();
        input.dispatchEvent(new Event("input", { bubbles: true }));
        expect(works?.now()).toBe(false);
        expect(press("z", true, input).defaultPrevented).toBe(false);
        expect(undoShowing()).toBe(true);
      });
    });

    it("an edit before the toast showed does not count", async () => {
      dismissUndo();
      const el = field();
      el.dispatchEvent(new Event("input", { bubbles: true }));
      await archiveThread("s-2", true);
      expect(press("z", true, el).defaultPrevented).toBe(true);
    });

    const layers: [string, () => void][] = [
      ["a dialog", () => add('<div data-slot="dialog-content" data-state="open"></div>')],
      ["the palette", () => add('<div data-slot="dialog-content" data-state="open" data-region="palette"></div>')],
    ];
    it.each(layers)("cmd+z and Escape with %s open are left alone", (_name, arrange) => {
      const el = field();
      arrange();
      expect(press("z", true, el).defaultPrevented).toBe(false);
      expect(press("Escape", false, el).defaultPrevented).toBe(false);
      expect(undoShowing()).toBe(true);
    });

    it("cmd+z and Escape in a thread's name field are the field's, typed in or not", () => {
      useUiStore.setState({ renamingThreadId: "s-2" });
      const el = add('<input data-testid="rename-input" />');
      expect(press("z", true, el).defaultPrevented).toBe(false);
      expect(press("Escape", false, el).defaultPrevented).toBe(false);
      expect(undoShowing()).toBe(true);
    });

    const owners: [string, () => Element][] = [
      ["an open menu", () => { const el = field(); add('<div role="menu" data-state="open"></div>'); return el; }],
      ["a rename in progress", () => { useUiStore.setState({ renamingThreadId: "s-2" }); return add('<input data-testid="rename" />'); }],
      ["a text field", () => add("<input />")],
      ["a prompt with its card open (aria-controls)", () => { const el = field(); el.setAttribute("aria-controls", "card"); return el; }],
      ["a terminal", () => add('<div data-terminal-host><textarea></textarea></div>').querySelector("textarea") as Element],
    ];
    it.each(owners)("Escape from %s is left alone", (_name, arrange) => {
      const el = arrange();
      expect(press("Escape", false, el).defaultPrevented).toBe(false);
      expect(undoShowing()).toBe(true);
    });

    it.each<[string, () => Element]>([
      ["a bare prompt", () => field()],
      ["a pane's body", () => add('<div data-region="content"><div tabindex="0" data-testid="thread-pane-body"></div></div>').firstElementChild as Element],
    ])("Escape from %s closes the toast", (_name, arrange) => {
      expect(press("Escape", false, arrange()).defaultPrevented).toBe(true);
      expect(undoShowing()).toBe(false);
    });
  });

  it("cmd+z runs Undo, from a focused prompt too", async () => {
    await snoozeThread("s-1", TOMORROW_9);
    invokeCommand.mockClear();
    const e = press("z", true, field());
    expect(e.defaultPrevented).toBe(true);
    expect(undoShowing()).toBe(false);
    await vi.waitFor(() => {
      expect(invoked()).toContainEqual({ name: "thread.snooze", args: { snoozed: "false", thread: "s-1" } });
    });
  });

  it("Escape closes it without undoing", async () => {
    await archiveThread("s-1", true);
    invokeCommand.mockClear();
    const e = press("Escape", false, field());
    expect(e.defaultPrevented).toBe(true);
    expect(dismissNotice).toHaveBeenCalledWith(UNDO_TOAST_ID);
    expect(undoShowing()).toBe(false);
    expect(invoked()).toEqual([]);
  });

  it("with no undo toast, cmd+z and Escape are left to the field", () => {
    const el = field();
    expect(press("z", true, el).defaultPrevented).toBe(false);
    expect(press("Escape", false, el).defaultPrevented).toBe(false);
    expect(invoked()).toEqual([]);
  });

  it("with no undo toast, cmd+z outside a field does nothing of the toast's", () => {
    document.body.innerHTML = `<div data-region="content"><button>x</button></div>`;
    const b = document.querySelector("button");
    if (!b) throw new Error("no button");
    press("z", true, b);
    expect(dismissNotice).not.toHaveBeenCalled();
    expect(invoked().filter((c) => c.name.startsWith("thread."))).toEqual([]);
  });
});
