/**
 * A tab whose page has text typed in it that Code Foundry does not hold (stores/pageUnheld.ts)
 * asks before the user takes it out of its pane, as before it closes: its page is a document of
 * that pane (shell/pageCache.ts keeps one per tab and pane), so a tab put away with its thread or
 * moved to another pane or space loads its page afresh, and nothing else has the text.
 *
 * Asked: snoozing or saving a thread for later (thread.snooze), closing a thread's tab (tab.close
 * of it, --thread, --others, and pane.close of its pane), which puts its linked tabs away, moving
 * a thread to another space (thread.space.move, and pane.move --space for the threads whose tabs
 * the pane holds), moving a tab out of its pane (tab.move into another pane or space, a split, an
 * edge) and merging a pane into another (pane.move --into). The tabs these close themselves ask
 * through their own surface (shell/closeTab.ts). Not asked, as the page stays: a pane moved whole
 * (beside a pane, to an edge, trading places, to another space with its own tabs), a tab moved
 * within its strip, a space switch, and a thread run in another checkout (thread.move).
 *
 * Text Code Foundry holds asks nothing here: it comes back with the tab. Only the window's own
 * calls ask (stores/commandGuards.ts); the daemon's own snoozes (threads.auto_save_after), and a
 * thread's, a page's or the CLI's calls, ask nobody.
 */
import type { UiContextView } from "@/api/command";
import type { LineageData } from "@/lib/lineage";
import { threadTargets } from "@/lib/threadBatch";
import { registerCommandGuard } from "./commandGuards";
import { spaceOfThread, useLayoutStore, type LayoutState, type TabEntry } from "./layout";
import { confirmDropUnheld, isUnheld } from "./pageUnheld";
import { useThreadsStore } from "./threads";

type Args = Readonly<Record<string, string>>;
type Layout = Pick<LayoutState, "currentSpaceId" | "spaceOrder" | "spaces" | "panes" | "tabs" | "threads" | "defaultSpaceId">;

/**
 * Asks first about each tab that `goes` takes out of its pane whose page has such text; then
 * `then`, the guard's own questions. Keep editing at any stops the command.
 */
export function unheldFirst(goes: (tab: TabEntry) => boolean, then: () => Promise<boolean> | true = () => true): Promise<boolean> | true {
  const tabs = Object.values(useLayoutStore.getState().tabs).filter((t) => isUnheld(t.id) && goes(t));
  if (tabs.length === 0) return then();
  return (async () => {
    for (const t of tabs) if (!(await confirmDropUnheld(t.name || t.title))) return false;
    return then();
  })();
}

/** The space a command's space argument names, resolved as the daemon does (resolveSpace); "" when none matches. */
export function spaceByRef(ref: string, layout: Pick<LayoutState, "spaceOrder" | "spaces">): string {
  if (ref in layout.spaces) return ref;
  const spaces = layout.spaceOrder.flatMap((id) => layout.spaces[id] ?? []);
  const byName = spaces.filter((sp) => sp.name.toLowerCase() === ref.toLowerCase());
  if (byName.length > 0) return byName.length === 1 ? (byName[0]?.id ?? "") : "";
  const bySuffix = ref.length >= 4 ? spaces.filter((sp) => sp.id.endsWith(ref)) : [];
  return bySuffix.length === 1 ? (bySuffix[0]?.id ?? "") : "";
}

const spaceOfTab = (l: Pick<LayoutState, "panes">, tab: TabEntry): string => l.panes[tab.paneId]?.spaceId ?? "";

function threadTab(l: Pick<LayoutState, "tabs">, thread: string): TabEntry | undefined {
  return Object.values(l.tabs).find((t) => t.kind === "thread" && t.thread === thread);
}

/** The current space's focused tab, which a tab.move without a tab moves. */
function focusedTab(l: Layout): TabEntry | undefined {
  const pane = l.panes[l.spaces[l.currentSpaceId]?.focus ?? ""];
  return pane ? l.tabs[pane.active] : undefined;
}

/**
 * A thread followed by its creators, nearest first, as the layout has a linked tab's owners
 * (internal/layout/owners.go): a child's linked tab is its lead's too. The chain stops at a
 * creator that is gone, and at a cycle.
 */
function owners(thread: string): string[] {
  const { byId } = useThreadsStore.getState();
  const chain = [thread];
  for (let up = byId[thread]?.createdBy ?? ""; up !== "" && byId[up] !== undefined && !chain.includes(up); up = byId[up]?.createdBy ?? "") chain.push(up);
  return chain;
}

/**
 * The linked tabs that go with these threads as they leave a space (internal/layout/owners.go
 * closesWith): `from` gives the space each leaves; a tab there, linked to it or to a thread it
 * created and with "Closes with thread" on, goes when no other of its owners has its own tab open
 * in that space. `keep` stays whatever goes (tab.close --others).
 */
function goesWith(l: Layout, threads: readonly string[], from: (thread: string) => string, keep = ""): (tab: TabEntry) => boolean {
  const leaving = new Map(threads.map((id) => [id, from(id)]));
  return (tab) => {
    if (tab.thread === "" || tab.kind === "thread" || tab.stays === true || tab.id === keep) return false;
    const space = spaceOfTab(l, tab);
    let goes = false;
    for (const o of owners(tab.thread)) {
      const left = leaving.get(o);
      if (left !== undefined) {
        goes ||= left === space;
        continue;
      }
      const own = threadTab(l, o);
      if (own && spaceOfTab(l, own) === space) return false;
    }
    return goes;
  };
}

/** Where a thread's tab closes or its snooze puts its linked tabs away from: its tab's space, or the space it lives in. */
function closesFrom(l: Layout): (thread: string) => string {
  return (thread) => {
    const own = threadTab(l, thread);
    return own ? spaceOfTab(l, own) : spaceOfThread(l, thread);
  };
}

/** Every thread, as threadTargets resolves a reference among them. */
function lineage(): LineageData {
  const { byId } = useThreadsStore.getState();
  return { byId, order: Object.keys(byId) };
}

/** thread.snooze, for the user's snooze or save for later (not the end of one: snoozed=false): what its threads put away. */
export function snoozeTakes(args: Args, ctx: Pick<UiContextView, "activeThreadId">, l: Layout): (tab: TabEntry) => boolean {
  if (args.snoozed === "false") return () => false;
  return goesWith(l, threadTargets(args, ctx, lineage()), closesFrom(l));
}

/** thread.space.move: the linked tabs its threads take from the spaces they live in (internal/layout MoveThreadToSpace). */
export function spaceMoveTakes(args: Args, ctx: Pick<UiContextView, "activeThreadId">, l: Layout): (tab: TabEntry) => boolean {
  const to = spaceByRef(args.space ?? "", l);
  if (!to) return () => false;
  const moving = threadTargets(args, ctx, lineage()).filter((id) => spaceOfThread(l, id) !== to);
  return goesWith(l, moving, (id) => spaceOfThread(l, id));
}

/**
 * tab.close: the linked tabs of the threads whose tabs it closes (the thread's with --thread; the
 * thread tabs among those it names, or among the others of its pane with --others), but the tabs
 * it closes itself, whose surfaces ask.
 */
export function tabCloseTakes(args: Args, ctx: Pick<UiContextView, "activeThreadId">, l: Layout): (tab: TabEntry) => boolean {
  if (args.thread !== undefined) {
    const id = args.thread === "active" || args.thread === "" ? ctx.activeThreadId : threadTargets({ thread: args.thread }, ctx, lineage())[0];
    return id ? goesWith(l, [id], closesFrom(l)) : () => false;
  }
  const named = (args.tab ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  const first = named.length > 0 ? l.tabs[named[0] ?? ""] : focusedTab(l);
  let closed: TabEntry[];
  let keep = "";
  if (args.others === "true") {
    if (!first) return () => false;
    keep = first.id;
    closed = (l.panes[first.paneId]?.tabIds ?? []).flatMap((id) => (id === keep ? [] : (l.tabs[id] ?? [])));
  } else {
    closed = named.length > 0 ? named.flatMap((id) => l.tabs[id] ?? []) : first ? [first] : [];
  }
  return closedAlongside(l, closed, keep);
}

/** pane.close: the linked tabs elsewhere of the threads whose tabs the pane holds. */
export function paneCloseTakes(args: Args, l: Layout): (tab: TabEntry) => boolean {
  const pane = l.panes[args.pane || (l.spaces[l.currentSpaceId]?.focus ?? "")];
  return closedAlongside(l, (pane?.tabIds ?? []).flatMap((id) => l.tabs[id] ?? []));
}

/** What closing `closed` puts away besides: its thread tabs' linked tabs, but `closed` itself. */
function closedAlongside(l: Layout, closed: readonly TabEntry[], keep = ""): (tab: TabEntry) => boolean {
  const threads = closed.filter((t) => t.kind === "thread").map((t) => t.thread);
  if (threads.length === 0) return () => false;
  const self = new Set(closed.map((t) => t.id));
  const goes = goesWith(l, threads, closesFrom(l), keep);
  return (tab) => !self.has(tab.id) && goes(tab);
}

/**
 * tab.move: its tab (default: the focused one) when it leaves its pane: into another pane, a new
 * one (a split, beside a pane, an edge) or another space. Moved within its own pane's strip, or
 * to its own space's focused pane when that is its pane, it stays.
 */
export function tabMoveTakes(args: Args, l: Layout): (tab: TabEntry) => boolean {
  const moved = args.tab ? l.tabs[args.tab] : focusedTab(l);
  if (!moved) return () => false;
  return (tab) => tab.id === moved.id && leavesPane(args, moved, l);
}

function leavesPane(args: Args, tab: TabEntry, l: Layout): boolean {
  if (["beside", "edge", "outer"].some((k) => (args[k] ?? "") !== "")) return true;
  if (args.pane) return args.pane !== tab.paneId;
  if (!args.space) return false; // no place: the daemon refuses it
  const to = spaceByRef(args.space, l);
  return to !== "" && !(to === spaceOfTab(l, tab) && l.spaces[to]?.focus === tab.paneId);
}

/**
 * pane.move (default: the focused pane): with --into, its tabs, which join another pane; with
 * --space, the linked tabs in other panes of the threads whose tabs it holds and that live in its
 * space (internal/layout MovePane.toSpace), as its own tabs keep their pane. Any other move keeps
 * the pane, and so its pages.
 */
export function paneMoveTakes(args: Args, l: Layout): (tab: TabEntry) => boolean {
  const pane = l.panes[args.pane || (l.spaces[l.currentSpaceId]?.focus ?? "")];
  if (!pane) return () => false;
  if (args.into) return (tab) => args.into !== pane.id && tab.paneId === pane.id;
  if (!args.space) return () => false;
  const to = spaceByRef(args.space, l);
  if (!to || to === pane.spaceId) return () => false;
  const threads = new Set(pane.tabIds.flatMap((id) => {
    const t = l.tabs[id];
    return t?.kind === "thread" && spaceOfThread(l, t.thread) === pane.spaceId ? [t.thread] : [];
  }));
  return (tab) => tab.paneId !== pane.id && tab.kind !== "thread" && threads.has(tab.thread) && spaceOfTab(l, tab) === pane.spaceId;
}

/** Each command, and what it would take out of its pane; asked only when such a tab is among them. */
const TAKES: Readonly<Record<string, (args: Args, ctx: UiContextView, l: Layout) => (tab: TabEntry) => boolean>> = {
  "thread.snooze": snoozeTakes,
  "thread.space.move": spaceMoveTakes,
  "tab.close": tabCloseTakes,
  "pane.close": (args, _ctx, l) => paneCloseTakes(args, l),
  "tab.move": (args, _ctx, l) => tabMoveTakes(args, l),
  "pane.move": (args, _ctx, l) => paneMoveTakes(args, l),
};

/** Registers the guards; returns their removal. */
export function startUnheldGuards(): () => void {
  const removals = Object.entries(TAKES).map(([name, takes]) =>
    registerCommandGuard(name, (args, ctx) => unheldFirst(takes(args, ctx, useLayoutStore.getState()))),
  );
  return () => {
    for (const remove of removals) remove();
  };
}
