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
 * edge), merging a pane into another (pane.move --into), and an HTML file's tab shown Rendered
 * (file.open --look rendered), as the app's page then takes the place of the one that draws its
 * Source. The tabs these close themselves ask
 * through their own surface (shell/closeTab.ts). Not asked, as the page stays: a pane moved whole
 * (beside a pane, to an edge, trading places, to another space with its own tabs), a tab moved
 * within its strip or split off a pane it is alone in, a space switch, and a thread run in another
 * checkout (thread.move).
 *
 * Under Threads open as Panes or Single a pane shows one thread, and a thread or composer that
 * opens takes the place of one, which closes with its linked tabs (internal/layout modes.go); in
 * every mode a preview takes the place of the space's last one (preview.go). Which thread that is,
 * the daemon decides, and a copy of its rules here would go wrong unseen when they change. So these
 * ask broadly, about every tab with such text that closes with its thread: thread.open (unless its
 * thread's tab is open), composer.open, thread.next (not among waiting, which opens a popup),
 * thread.diff, terminal.open, terminal.quick and terminal.cycle (unless the thread of their tab or
 * terminal is open), and a thread's tab or a composer moved into another pane. Under Tabs only a
 * preview's open asks, about the last preview's tabs. A Discard that then discards nothing leaves
 * the tab and its text.
 *
 * Text Code Foundry holds asks nothing here: it comes back with the tab. The window's own calls
 * ask (stores/commandGuards.ts), and so does a page's act, which comes after the user's press in
 * it (pageActFirst), also about the page's own tab; the daemon's own snoozes
 * (threads.auto_save_after), and a thread's or the CLI's calls, ask nobody.
 */
import type { UiContextView } from "@/api/command";
import type { LineageData } from "@/lib/lineage";
import { resolvePath } from "@/lib/filePath";
import { tildify } from "@/lib/path";
import { threadTargets } from "@/lib/threadBatch";
import { THREADS_OPEN_AS_KEY, threadLikeKind, threadsOpenAsOf } from "@/shell/threadsOpenAs";
import { registerCommandGuard } from "./commandGuards";
import { spaceOfThread, useLayoutStore, type LayoutState, type TabEntry } from "./layout";
import { forgetPageTexts } from "./fileEdit";
import { confirmDropUnheld, handInFirst, isUnheld } from "./pageUnheld";
import { useSettingsStore } from "./settings";
import { useTerminalsStore } from "./terminals";
import { useThreadsStore } from "./threads";

type Args = Readonly<Record<string, string>>;
type Layout = Pick<LayoutState, "currentSpaceId" | "spaceOrder" | "spaces" | "panes" | "tabs" | "threads" | "defaultSpaceId">;
type Takes = (tab: TabEntry) => boolean;
const NOTHING: Takes = () => false;

/**
 * Asks first about each tab that `goes` takes out of its pane whose page has such text; then
 * `then`, the guard's own questions. Keep editing at any stops the command. Their pages hand the
 * text in first (handInFirst): what Code Foundry then holds asks nothing here, and `then` asks
 * about it where it would end.
 */
export function unheldFirst(goes: (tab: TabEntry) => boolean, then: () => Promise<boolean> | true = () => true): Promise<boolean> | true {
  const tabs = Object.values(useLayoutStore.getState().tabs).filter((t) => isUnheld(t.id) && goes(t));
  if (tabs.length === 0) return then();
  return (async () => {
    const still = await handInFirst(tabs.map((t) => t.id));
    for (const t of tabs) if (still.has(t.id) && !(await confirmDropUnheld(t.name || t.title))) return false;
    // Let go of: the window's copy of what their pages typed does not come back either.
    for (const id of still) forgetPageTexts({ tabId: id });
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
  const joins = args.beside || args.edge || args.outer ? NOTHING : joinTakes(moved, args.pane ?? "");
  return (tab) => (tab.id === moved.id && leavesPane(args, moved, l)) || joins(tab);
}

function leavesPane(args: Args, tab: TabEntry, l: Layout): boolean {
  if (args.outer) return true;
  // A pane's only tab split off its own pane (--edge alone, or --beside that pane) is refused.
  if (args.beside || args.edge) return (l.panes[tab.paneId]?.tabIds.length ?? 0) > 1 || (!!args.beside && paneOfRef(args.beside, l) !== tab.paneId);
  if (args.pane) return args.pane !== tab.paneId;
  if (!args.space) return false; // no place: the daemon refuses it
  const to = spaceByRef(args.space, l);
  return to !== "" && !(to === spaceOfTab(l, tab) && l.spaces[to]?.focus === tab.paneId);
}

/** The pane a --beside names, as the daemon reads it (internal/command paneOf): a pane, a tab's, or an open thread's. */
function paneOfRef(ref: string, l: Layout): string {
  return l.panes[ref] ? ref : (l.tabs[ref]?.paneId ?? threadTab(l, ref)?.paneId ?? "");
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
  if (args.into) {
    const joins = joinTakes(pane.tabIds.map((id) => l.tabs[id]).find((t) => threadLikeKind(t?.kind)), args.into);
    return (tab) => (args.into !== pane.id && tab.paneId === pane.id) || joins(tab);
  }
  if (!args.space) return () => false;
  const to = spaceByRef(args.space, l);
  if (!to || to === pane.spaceId) return () => false;
  const threads = new Set(pane.tabIds.flatMap((id) => {
    const t = l.tabs[id];
    return t?.kind === "thread" && spaceOfThread(l, t.thread) === pane.spaceId ? [t.thread] : [];
  }));
  return (tab) => tab.paneId !== pane.id && tab.kind !== "thread" && threads.has(tab.thread) && spaceOfTab(l, tab) === pane.spaceId;
}

/**
 * file.open --look rendered: the File tabs of its file, asked broadly, as the daemon resolves a
 * relative path against the thread's or the project's checkout: a tab of that path, or of one
 * that ends in it.
 */
export function lookTakes(args: Args): Takes {
  const path = resolvePath(args.base ?? "", (args.path ?? "").replace(/^\.\//, ""));
  if (args.look !== "rendered" || path === "") return NOTHING;
  const named = path.startsWith("/") || path.startsWith("~/");
  return (tab) => {
    if (tab.kind !== "file") return false;
    const shown = tildify(resolvePath(tab.params.base ?? "", tab.params.path ?? ""));
    return named ? shown === tildify(path) : shown.endsWith(`/${path}`);
  };
}

/** Threads open as Panes or Single: a thread or composer that opens takes the place of a pane's thread. */
const replaces = (): boolean => threadsOpenAsOf(useSettingsStore.getState().snapshot?.values[THREADS_OPEN_AS_KEY]) !== "tabs";

/** A tab that goes when its thread's tab closes: linked, with "Closes with thread" on. */
const closesWithThread: Takes = (tab) => tab.thread !== "" && tab.kind !== "thread" && tab.stays !== true;

/**
 * What an open of thread `id` may put away, asked broadly (see the top): nothing when its tab is
 * open; under Panes and Single every tab that closes with its thread; under Tabs, for a preview,
 * the tabs of the last preview. "" is a composer, or a thread the command does not name.
 */
function opensTakes(l: Layout, id: string, preview = false): Takes {
  if (id !== "" && threadTab(l, id)) return NOTHING;
  if (replaces()) return closesWithThread;
  return preview ? goesWith(l, Object.values(l.tabs).flatMap((t) => (t.kind === "thread" && t.preview ? [t.thread] : [])), closesFrom(l)) : NOTHING;
}

/** A thread's tab or a composer moved into another pane, which under Panes and Single then closes its thread (modes.go conform). */
function joinTakes(moved: TabEntry | undefined, into: string): Takes {
  return moved && threadLikeKind(moved.kind) && into !== "" && into !== moved.paneId && replaces() ? closesWithThread : NOTHING;
}

/** An open of the thread of the command's tab or terminal; nothing for none, which the daemon refuses. */
const ofThread = (l: Layout, id: string | undefined): Takes => (id ? opensTakes(l, id) : NOTHING);
const tabThread = (args: Args, l: Layout): string | undefined => (args.tab ? l.tabs[args.tab] : focusedTab(l))?.thread;

/** Each command, and what it would take out of its pane; asked only when such a tab is among them. */
const TAKES: Readonly<Record<string, (args: Args, ctx: UiContextView, l: Layout) => (tab: TabEntry) => boolean>> = {
  "thread.open": (args, ctx, l) => opensTakes(l, threadTargets({ thread: args.thread ?? "" }, ctx, lineage())[0] ?? "", args.preview === "true"),
  "composer.open": (_args, _ctx, l) => opensTakes(l, ""),
  "thread.next": (args, _ctx, l) => (args.among === "waiting" ? NOTHING : opensTakes(l, "")),
  "thread.diff": (args, _ctx, l) => ofThread(l, tabThread(args, l)),
  "terminal.cycle": (args, _ctx, l) => ofThread(l, tabThread(args, l)),
  "terminal.quick": (args, ctx, l) => ofThread(l, args.thread ? threadTargets({ thread: args.thread }, ctx, lineage())[0] : tabThread({}, l)),
  "terminal.open": (args, _ctx, l) => ofThread(l, useTerminalsStore.getState().byId[args.terminal ?? ""]?.labels.thread),
  "thread.snooze": snoozeTakes,
  "thread.space.move": spaceMoveTakes,
  "tab.close": tabCloseTakes,
  "pane.close": (args, _ctx, l) => paneCloseTakes(args, l),
  "tab.move": (args, _ctx, l) => tabMoveTakes(args, l),
  "pane.move": (args, _ctx, l) => paneMoveTakes(args, l),
  "file.open": (args) => lookTakes(args),
};

/**
 * What a page must name for the verbs above whose default is the user's focus: from a page, as
 * from inside a thread, the daemon refuses such a default (internal/command implicit), and the
 * act takes nothing.
 */
const PAGE_NAMES: Readonly<Record<string, (args: Args) => boolean>> = {
  "tab.close": (args) => !!args.tab || args.thread !== undefined,
  "pane.close": (args) => !!args.pane,
  "tab.move": (args) => !!args.tab,
  "pane.move": (args) => !!args.pane,
  "terminal.quick": (args) => !!args.thread,
};

/**
 * The tabs that tab.close and pane.close close themselves, which the window's own close asks
 * about through their surfaces (shell/closeTab.ts), and a page's act here: the named ones, the
 * others of the one named with --others, or the pane's.
 */
function closesItself(command: string, args: Args, l: Layout): Takes {
  if (command === "pane.close") return (tab) => tab.paneId === args.pane;
  if (command !== "tab.close" || args.thread !== undefined) return NOTHING;
  const named = (args.tab ?? "").split(",").map((id) => id.trim()).filter(Boolean);
  const kept = l.tabs[named[0] ?? ""];
  if (args.others !== "true") return (tab) => named.includes(tab.id);
  return (tab) => named.length === 1 && !!kept && tab.paneId === kept.paneId && tab.id !== kept.id;
}

/**
 * A page's arguments as the guards read a command's: each by its flag's name, a list's items
 * between commas as the window gives several, and a number, true or false as text. An object,
 * which no guard reads, is left out. Null for no object, which the daemon refuses.
 */
export function guardArgs(argsJson: string): Args | null {
  let given: unknown;
  try {
    given = JSON.parse(argsJson);
  } catch {
    return null;
  }
  if (!given || typeof given !== "object" || Array.isArray(given)) return null;
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(given)) {
    const flag = name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") out[flag] = String(value);
    else if (Array.isArray(value) && value.every((v) => typeof v === "string")) out[flag] = value.join(",");
  }
  return out;
}

/**
 * Before a page's act (api/pageActRun.ts PageAct.before), which comes after the user's press in
 * the page: what the same command would ask from the window, about the tabs it takes out of their
 * panes, and those that tab.close and pane.close close themselves, the asking page's own tab
 * among them. Only text a page holds is asked about: the File tab's own edits the daemon keeps.
 * `thread` is the page's, which the daemon runs the act for: its "active" thread.
 */
export function pageActFirst(command: string, argsJson: string, thread: string): true | Promise<boolean> {
  const takes = TAKES[command];
  const args = takes ? guardArgs(argsJson) : null;
  if (!takes || !args || PAGE_NAMES[command]?.(args) === false) return true;
  const l = useLayoutStore.getState();
  const ctx: UiContextView = { activeThreadId: thread, activeView: "", activeTerminalId: "", activeProjectId: "", activeWorktreePath: "", activeWorkspaceId: "", origin: "page" };
  const goes = takes(args, ctx, l), closes = closesItself(command, args, l);
  return unheldFirst((tab) => goes(tab) || closes(tab));
}

/** Registers the guards; returns their removal. */
export function startUnheldGuards(): () => void {
  const removals = Object.entries(TAKES).map(([name, takes]) =>
    registerCommandGuard(name, (args, ctx) => unheldFirst(takes(args, ctx, useLayoutStore.getState()))),
  );
  return () => {
    for (const remove of removals) remove();
  };
}
