import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadView } from "@/api/threads";
import type { SidebarOrderView } from "@/api/ui";
import { layoutOf, pane, seedLayout, space, tab } from "@/test/shellLayout";
import { EMBER_THREAD, putEmberThread, setEmberEnabled } from "@/ember/test/emberBoard";
import { withNeeds } from "@/test/needs";

/**
 * What the window reports of its sidebar (EventService.SetClientState sidebar_order): the orders thread.next
 * goes by, which internal/sidebar chooses from (its tests hold the choice: wrapping, a child's
 * row, Ember first, the next unread). These are the orders the window's own keys walked before
 * the daemon chose.
 */
vi.mock("@/api/events", async (orig) => ({ ...(await orig<typeof import("@/api/events")>()), currentClientId: () => "win-1" }));

const { currentSidebarOrder, carriedOutPopup, sidebarReportSettled, markSidebarChanged, startSidebarReport } = await import("./sidebarReport");
const { sidebarOrderOf, shownOrder, shellThreadOrder } = await import("@/lib/shellSections");
const { getShellListOptions, getShellListThreads } = await import("./shellList");
const { useThreadsStore } = await import("./threads");
const { useUiStore, HOME } = await import("./ui");
const { useShellSidebarStore } = await import("./shellSidebar");
const { openNeedsPopup, resetNeeds } = await import("./needs");
const { resetLayout } = await import("./layout");

const thread = (id: string, o: Partial<ThreadView> = {}) =>
  withNeeds({
    id,
    name: id,
    pinned: false,
    archivedAtMs: null,
    snoozedUntilMs: null,
    savedAtMs: null,
    createdBy: "",
    status: "idle",
    statusReason: "at prompt",
    state: "connected",
    statusChangedAtMs: null,
    lastActivityAtMs: null,
    ...o,
  } as ThreadView);

function setThreads(...ts: ThreadView[]): void {
  useThreadsStore.setState({ byId: Object.fromEntries(ts.map((t) => [t.id, t])), order: ts.map((t) => t.id) });
}

/** The sidebar of the keys' tests: d, f, b, e, c, then under Working: a. */
function seedList(): void {
  setThreads(
    thread("a", { status: "busy" }),
    thread("b", { state: "disconnected", status: "error", statusReason: "interrupted" }),
    thread("c"),
    thread("d", { status: "attention", statusReason: "question: Which?" }),
    thread("e", { status: "attention", statusReason: "finished" }),
    thread("f", { status: "busy", pinned: true }),
  );
}

const order = (): SidebarOrderView => {
  const o = currentSidebarOrder();
  if (!o) throw new Error("no report before the layout");
  return o;
};

beforeEach(async () => {
  resetLayout();
  resetNeeds();
  await seedLayout(layoutOf([space(pane("p-1", [tab("t-c", "thread", "c")]), "p-1")]));
  useUiStore.setState({ selection: HOME, sidebarExpanded: true, workingCollapsed: false, snoozedCollapsed: true, archivedCollapsed: true });
  useShellSidebarStore.setState({ needsCollapsed: false, activeCollapsed: false });
});
afterEach(() => {
  resetLayout();
  resetNeeds();
  setEmberEnabled(false);
});

describe("the list", () => {
  it("is the rows top to bottom, Working's too", () => {
    seedList();
    expect(order()).toMatchObject({ list: ["d", "f", "b", "e", "c", "a"], folded: [] });
  });

  it("leaves out a collapsed Working's rows, even the open thread's (it keeps none)", () => {
    seedList();
    useUiStore.setState({ workingCollapsed: true, selection: { kind: "thread", id: "a" } });
    expect(order()).toMatchObject({ list: ["d", "f", "b", "e", "c"], folded: [] });
  });

  it("on the rail: every Needs you and Active icon, the sections open, and no Working row", () => {
    seedList();
    useShellSidebarStore.setState({ activeCollapsed: true });
    useUiStore.setState({ sidebarExpanded: false });
    expect(order()).toMatchObject({ list: ["d", "f", "b", "e", "c"], folded: [] });
  });

  it("leaves out a hidden child: the daemon starts from its creator's row", () => {
    seedList();
    useThreadsStore.setState((s) => ({ byId: { ...s.byId, g: thread("g", { createdBy: "d" }) }, order: [...s.order, "g"] }));
    expect(order().list).not.toContain("g");
  });

  it("does not change as the focus moves", () => {
    seedList();
    const before = order();
    useUiStore.setState({ selection: { kind: "thread", id: "e" } });
    expect(order()).toEqual(before);
  });

  // The open thread's row under a collapsed Snoozed or Archived: the report folds them, and what
  // it draws with any thread open is the sidebar's own order with that thread open.
  it.each([
    ["Snoozed and Archived collapsed", { snoozedCollapsed: true, archivedCollapsed: true }],
    ["Snoozed open", { snoozedCollapsed: false, archivedCollapsed: true }],
    ["both open", { snoozedCollapsed: false, archivedCollapsed: false }],
    ["Working collapsed too", { workingCollapsed: true, snoozedCollapsed: true, archivedCollapsed: true }],
  ])("%s: the open thread's folded row is drawn where the sidebar draws it", (_name, prefs) => {
    setThreads(
      thread("live"),
      thread("work", { status: "busy" }),
      thread("zz1", { snoozedUntilMs: 2e12 }),
      thread("zz2", { snoozedUntilMs: 3e12 }),
      thread("old", { archivedAtMs: 5 }),
      thread("older", { archivedAtMs: 4 }),
    );
    useUiStore.setState(prefs);
    const report = sidebarOrderOf(getShellListThreads(), getShellListOptions());
    for (const open of [null, "live", "work", "zz1", "zz2", "old", "older"]) {
      expect(shownOrder(report, open), `open: ${String(open)}`).toEqual(shellThreadOrder(getShellListThreads(), { ...getShellListOptions(), openThreadId: open }));
    }
  });
});

describe("waiting and done", () => {
  const asks = () => [
    thread("a", { status: "attention", statusReason: "permission: Bash ls", statusChangedAtMs: 10 }),
    thread("c", { status: "attention", statusReason: "question: Which?", statusChangedAtMs: 20 }),
    thread("d", { status: "attention", statusReason: "finished", statusChangedAtMs: 30 }),
    thread("e", { status: "attention", statusReason: "finished", statusChangedAtMs: 15 }),
  ];

  it("waiting is Needs you's, the most recent ask first; done the unread turns, the most recent first", () => {
    setThreads(...asks());
    expect(order()).toMatchObject({ waiting: ["c", "a"], ember: "", done: ["d", "e"] });
  });

  it("Ember heads waiting while it waits on the user", () => {
    setEmberEnabled(true);
    putEmberThread({ status: "attention", statusReason: "finished" }, asks());
    expect(order()).toMatchObject({ waiting: [EMBER_THREAD, "c", "a"], ember: EMBER_THREAD });
  });

  it("says the popup that is open, and the last one the daemon asked for that it carried out", () => {
    setThreads(...asks());
    openNeedsPopup("a");
    carriedOutPopup(3);
    expect(order()).toMatchObject({ popup: "a", popupSeq: 3 });
  });
});

describe("sending", () => {
  let sent: SidebarOrderView[];
  let release: (() => void) | null;
  let stop: () => void;
  beforeEach(() => {
    sent = [];
    release = null;
    stop = startSidebarReport((_id, o) => {
      sent.push(o);
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    });
  });
  afterEach(() => {
    release?.();
    stop();
  });

  it("many changes in a frame are one report, and none when no order changed", async () => {
    seedList();
    useUiStore.setState({ workingCollapsed: true });
    useUiStore.setState({ workingCollapsed: false });
    await sidebarReportSettledAfterRelease();
    expect(sent).toHaveLength(1);
    markSidebarChanged();
    useUiStore.setState({ selection: { kind: "thread", id: "e" } });
    await sidebarReportSettledAfterRelease();
    expect(sent).toHaveLength(1);
  });

  it("a press waits for the report still to send or on its way; with none it goes in the same tick", async () => {
    seedList();
    await sidebarReportSettledAfterRelease();
    expect(sidebarReportSettled()).toBe(true);
    useUiStore.setState({ workingCollapsed: true });
    const waited = sidebarReportSettled();
    expect(waited).not.toBe(true);
    // The collapse went out at once, before the press.
    expect(sent.at(-1)?.list).toEqual(["d", "f", "b", "e", "c"]);
    let done = false;
    void (waited as Promise<boolean>).then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);
    release?.();
    await waited;
    expect(done).toBe(true);
  });

  /** Sends what waits, and lets every report through. */
  async function sidebarReportSettledAfterRelease(): Promise<void> {
    const p = sidebarReportSettled();
    release?.();
    if (p !== true) await p;
  }
});
