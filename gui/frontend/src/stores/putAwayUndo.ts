/**
 * The Undo toast after this window put threads away. A snooze (a time, the default chord, Save
 * for later) or an archive the user ran from this window, by any path (a row's buttons, a menu,
 * the bulk menu, a key, the palette, a drop on the Snoozed or Archived header), shows one
 * neutral toast in the window's bottom-left corner: what happened, which threads, and Undo
 * (cmd+z while it shows; Escape closes it). It is the app's one undo toast (stores/undoToast.ts),
 * so a newer put-away replaces the one showing, and its Undo undoes only that.
 *
 * It hears of the put-away through the command runner's watchers (stores/commands.ts
 * watchCommands): what reached runCommandForResult without a `caller`, so never a plugin's, a
 * page's, the CLI's, another window's or a thread's own put-away. A failure or a declined
 * confirmation shows nothing. An unsnooze and an unarchive are no put-away: an unsnooze's undo
 * shows in the daemon's own words (stores/undos.ts).
 *
 * The Undo is the daemon's (internal/command/commands_thread_snooze_undo.go and
 * commands_thread_archive_undo.go), which this window's toast offers in its own words
 * (stores/undos.ts lookUndos). A snooze's brings back the reminder each thread had, or none; an
 * archive's brings back the threads, the workers archived with them, the pins, the reminders and
 * the subscriptions. What is only the window's comes back here once this window's undo.run of it
 * succeeded, keyed by the undo of the put-away's answer: an archived thread's tab where it was,
 * with its unsent draft (shell/composerDrafts.ts restoreArchivedDraft); a snoozed thread that had
 * no reminder goes back to the place the next thread took (the daemon's layout brings back its
 * tab elsewhere). The thread whose tab had the focus gets it back.
 */
import { createElement } from "react";
import { AlarmClock, Archive, Bookmark } from "lucide-react";
import type { UiContextView } from "@/api/command";
import type { ThreadView } from "@/api/threads";
import { applyLayoutOp } from "@/api/layout";
import { isSnoozed, snoozeUntilPhrase } from "@/lib/snooze";
import { severalThreads, threadTargets } from "@/lib/threadBatch";
import { focusTabNow, runLayoutCommand } from "@/shell/commands";
import { createdUnder } from "@/lib/inSidebar";
import { restoreArchivedDraft } from "@/shell/composerDrafts";
import { runCommandForResult, watchCommands, type CommandResult } from "./commands";
import { useLayoutStore, type LayoutState, type TabEntry } from "./layout";
import { focusedTab } from "./selectionBridge";
import { useThreadsStore, type ThreadsData } from "./threads";
import { lookUndos, whenUndone, type UndoLook } from "./undos";

/** How long Undo waits for a woken thread's tab to come back before it focuses it anyway. */
const BACK_MS = 2000;

export type PutAwayKind = "snooze" | "save" | "archive";

/** What a command puts away. */
export interface PutAwayAction {
  kind: PutAwayKind;
  ids: string[];
  /** A snooze's wake time (epoch ms); null when the command gave none this window can read. */
  untilMs: number | null;
}

/** Where a thread's tab was when it was put away: its pane and its place in the strip. */
export interface TabPlace {
  pane: string;
  index: number;
}

/** A put-away the toast can undo. */
export interface PutAway extends PutAwayAction {
  /** The threads' names then (a name, else the id), in the order given. */
  names: string[];
  /** The thread whose tab was the window's focused tab then; "" for none. */
  focused: string;
  /** Where each thread's tab was, for the threads that had one open. */
  places: Record<string, TabPlace>;
  /** The thread the window opened in the place of the last one put away (stores/nextThread.ts); absent: none. */
  next?: string;
  /** An archive's worker threads: every thread below one of `ids`, not one of them, live then (the archive takes them with it). */
  workers?: string[];
  /** A snooze's threads that had no reminder: its Undo brings them back to the list. */
  listed?: string[];
  /** A partial result replaces the usual title with both counts. */
  summary?: string;
  /** An archive that ended Claude's turn while it worked: the title says that Claude stopped (the question that went, 61). */
  stopped?: boolean;
}

/**
 * What a command run with these args puts away, or null: anything that is not a snooze, a save
 * for later or an archive (an unsnooze, an unarchive, another command, an archive of a thread's
 * descendants). thread.archive without `archived` toggles one thread (archives it unless it is
 * archived now, `archivedNow`) and archives several.
 */
export function putAwayOf(name: string, args: Readonly<Record<string, string>>, ctx: UiContextView, archivedNow: (id: string) => boolean = isArchived): PutAwayAction | null {
  if ((name !== "thread.archive" && name !== "thread.snooze") || args["descendants-of"] || args.snoozed === "false") return null;
  const ids = threadTargets(args, ctx, useThreadsStore.getState());
  const first = ids[0];
  if (first === undefined) return null;
  if (name === "thread.archive") {
    const archiving = args.archived === undefined || args.archived === "" ? severalThreads(args) || !archivedNow(first) : args.archived !== "false";
    return archiving ? { kind: "archive", ids, untilMs: null } : null;
  }
  if (args.save === "true") return { kind: "save", ids, untilMs: null };
  const until = args.at ? Date.parse(args.at) : Number.NaN;
  return { kind: "snooze", ids, untilMs: Number.isFinite(until) ? until : null };
}

function isArchived(id: string): boolean {
  return (useThreadsStore.getState().byId[id]?.archivedAtMs ?? null) !== null;
}

/** "Snoozed until tomorrow, 9:00 AM", "Saved 3 threads for later", "Archived". */
export function undoTitle(p: PutAwayAction & Pick<PutAway, "stopped">, now: number): string {
  const n = p.ids.length;
  const many = n > 1 ? ` ${String(n)} threads` : "";
  switch (p.kind) {
    case "archive":
      return `Archived${many}${p.stopped ? ", Claude stopped" : ""}`;
    case "save":
      return `Saved${many} for later`;
    case "snooze":
      return p.untilMs === null ? `Snoozed${many}` : `Snoozed${many} until ${snoozeUntilPhrase(p.untilMs, now)}`;
  }
}

/**
 * The thread's name; for several, the first two and how many more ("a, b and 3 more"). With
 * workers the archive took along: "Lead and its 2 worker threads" for one thread, "a and b and
 * 2 worker threads" for several.
 */
export function undoDescription(names: readonly string[], workers = 0): string {
  const [a = "", b = "", ...rest] = names;
  const picked = names.length <= 1 ? a : names.length === 2 ? `${a} and ${b}` : `${a}, ${b} and ${String(rest.length)} more`;
  if (workers === 0) return picked;
  const counted = workers === 1 ? "worker thread" : `${String(workers)} worker threads`;
  return names.length <= 1 ? `${picked} and its ${counted}` : `${picked} and ${workers === 1 ? "1 " : ""}${counted}`;
}

const ICONS = { snooze: AlarmClock, save: Bookmark, archive: Archive } as const;

/** What the undo toast of p says, and where it shows. */
export function putAwayLook(p: PutAway, now: number): UndoLook & { title: string; level: "neutral" } {
  return {
    level: "neutral",
    position: "bottom-left",
    icon: createElement(ICONS[p.kind]),
    title: p.summary ?? undoTitle(p, now),
    description: createElement("span", { className: "block truncate", "data-undo-names": "" }, undoDescription(p.names, p.workers?.length ?? 0)),
  };
}

/** Whether the next thread's tab is in the pane thread id's tab was put away from. */
function nextHolds(p: PutAway, id: string): boolean {
  const s = useLayoutStore.getState();
  const pane = p.next ? s.panes[p.places[id]?.pane ?? ""] : undefined;
  return (
    pane?.tabIds.some((t) => {
      const tab = s.tabs[t];
      return tab?.kind === "thread" && tab.thread === p.next;
    }) ?? false
  );
}

function threadTab(s: LayoutState, id: string): TabEntry | undefined {
  return Object.values(s.tabs).find((t) => t.kind === "thread" && t.thread === id);
}

/**
 * Opens an unarchived thread's tab where it was: in place of the New thread tab the archive left
 * in its pane, while nothing was typed in it; else in its pane at its old place; else where a
 * thread's tab opens. A thread whose tab was not open stays closed, as an unarchive leaves it.
 */
async function reopen(id: string, at: TabPlace | undefined, focus: boolean): Promise<void> {
  if (!at) return;
  const s = useLayoutStore.getState();
  const pane = s.panes[at.pane];
  const there = pane ? s.tabs[pane.tabIds[at.index] ?? ""] : undefined;
  const flag: Record<string, string> = focus ? { focus: "true" } : {};
  try {
    if (there?.kind === "compose" && !there.params.draft) {
      await applyLayoutOp({ op: "open_thread", thread: id, compose: there.id, focus });
      return;
    }
    // Refused quietly (the pane moved to another space with its tabs): it falls back below.
    if (pane && (await runCommandForResult("thread.open", { thread: id, pane: pane.id, index: String(at.index), ...flag }, { quiet: true, expected: () => true }))) return;
  } catch {
    // The composer went meanwhile: it opens where a thread's tab opens.
  }
  await runLayoutCommand("thread.open", { thread: id, ...flag });
}

/** Focuses a woken thread's tab once the daemon has put it back (or, after a while, opens it). */
async function focusWhenBack(id: string): Promise<void> {
  const tab = await new Promise<TabEntry | undefined>((resolve) => {
    const now = threadTab(useLayoutStore.getState(), id);
    if (now) {
      resolve(now);
      return;
    }
    const done = (t: TabEntry | undefined) => {
      clearTimeout(timer);
      unsub();
      resolve(t);
    };
    const timer = setTimeout(() => {
      done(undefined);
    }, BACK_MS);
    const unsub = useLayoutStore.subscribe((s) => {
      const t = threadTab(s, id);
      if (t) done(t);
    });
  });
  if (tab) await focusTabNow(tab.id);
  else await runLayoutCommand("thread.open", { thread: id, focus: "true" });
}

/**
 * What this window's put-aways closed of their own, by the undo of the put-away's answer, until
 * this window takes that undo back (drawBack). The oldest go past KEPT, as many as undo.list keeps.
 */
const kept = new Map<string, PutAway>();
const KEPT = 50;

function keep(undoId: string, p: PutAway): void {
  kept.set(undoId, p);
  for (const old of kept.keys()) if (kept.size > KEPT) kept.delete(old);
}

/** Brings back what is only the window's of the threads that this window's undo.run of undoId put back. */
async function drawBack(undoId: string, res: CommandResult): Promise<void> {
  const p = kept.get(undoId);
  if (!p) return;
  let ran: { done?: string[]; kept?: string[] };
  try {
    ran = JSON.parse(res.resultJson || "{}") as typeof ran;
  } catch {
    return;
  }
  const done = new Set(ran.done ?? []);
  const back = p.ids.filter((id) => done.has(id));
  // What the undo keeps for another run comes back then.
  const rest = p.ids.filter((id) => !done.has(id));
  if (rest.length && ran.kept?.length) kept.set(undoId, { ...p, ids: rest });
  else kept.delete(undoId);
  if (p.kind !== "archive") {
    await wake(p, back.filter((id) => p.listed?.includes(id)));
    return;
  }
  // Before the tabs open, so each opens with its text.
  for (const id of back) restoreArchivedDraft(id);
  for (const id of back) await reopen(id, p.places[id], p.focused === id);
}

/**
 * The woken threads of a snooze's undo: one whose place the next thread took (stores/nextThread.ts)
 * goes back there with the focus it had. Under Tabs the next thread stays open beside it; under
 * Panes and Single, where the wake cannot share the pane, it replaces the next thread as any open
 * does. Reinstating a reminder leaves the thread snoozed: only a woken thread's tab comes back.
 */
async function wake(p: PutAway, woken: readonly string[]): Promise<void> {
  const took = woken.filter((id) => nextHolds(p, id));
  for (const id of took) await reopen(id, p.places[id], p.focused === id);
  if (woken.includes(p.focused) && !took.includes(p.focused)) await focusWhenBack(p.focused);
}

/** What the window shows of the threads a command is about to put away. */
function snapshot(a: PutAwayAction, byId: ThreadsData["byId"], s: LayoutState, picked: readonly string[], next = ""): PutAway {
  const front = s.loaded ? focusedTab(s) : null;
  const places: Record<string, TabPlace> = {};
  for (const id of a.ids) {
    const tab = s.loaded ? threadTab(s, id) : undefined;
    const pane = tab ? s.panes[tab.paneId] : undefined;
    if (tab && pane) places[id] = { pane: pane.id, index: pane.tabIds.indexOf(tab.id) };
  }
  return {
    ...a,
    names: a.ids.map((id) => byId[id]?.name || id),
    focused: front?.kind === "thread" && a.ids.includes(front.thread) ? front.thread : "",
    places,
    ...(next ? { next } : {}),
    ...(a.kind === "archive" ? archiveTakes(a.ids, byId, picked) : { listed: a.ids.filter((id) => !snoozedNow(byId[id])) }),
  };
}

/** Whether t has a reminder (a time, a save for later or an event). */
function snoozedNow(t: ThreadView | undefined): boolean {
  return t !== undefined && isSnoozed(t);
}

/** The live threads below ids that archiving them takes along (the daemon's cascade, the createdBy tree), for the toast. */
function archiveTakes(ids: readonly string[], byId: ThreadsData["byId"], requested: readonly string[]): Pick<PutAway, "workers"> {
  const picked = new Set(requested);
  return {
    workers: Object.values(byId)
      .filter((t) => !picked.has(t.id) && t.archivedAtMs === null && ids.some((root) => createdUnder(byId, t.id, root)))
      .map((t) => t.id),
  };
}

/** The put-away that a command about to run makes, read from the window as it is, once it answers: null for none. */
function putAwayAfter(name: string, args: Readonly<Record<string, string>>, ctx: UiContextView): ((res: CommandResult) => PutAway | null) | null {
  const a = putAwayOf(name, args, ctx);
  if (!a) return null;
  // A list or layout event can arrive before Invoke answers. Use the immutable snapshots
  // from before the call, but only for rows the daemon actually put away.
  const { byId } = useThreadsStore.getState();
  const layout = useLayoutStore.getState();
  return ({ batch }) => {
    const done = batch && new Set(batch.done);
    const ids = done ? a.ids.filter((id) => done.has(id)) : a.ids;
    if (!ids.length) return null;
    const p = snapshot({ ...a, ids }, byId, layout, a.ids, args.next);
    if (batch?.failed.length) p.summary = batch.summary;
    // The archive does not ask before it ends a turn that works: it says so instead.
    if (a.kind === "archive" && ids.some((id) => byId[id]?.status === "busy")) p.stopped = true;
    return p;
  };
}

/** Starts showing the undo toast after this window's put-aways; returns the stop. */
export function startPutAwayUndo(): () => void {
  // What only the window keeps of a put-away, for the daemon's undo of it.
  const stopWatch = watchCommands((name, args, ctx) => {
    const after = putAwayAfter(name, args, ctx);
    if (!after) return null;
    return (res) => {
      const p = after(res);
      if (p && res.undo) keep(res.undo.id, p);
      return false; // its toast is the daemon's undo's (lookUndos below)
    };
  });
  // A put-away's undo, in the words and the place of a put-away.
  const stopLook = lookUndos((name, args, ctx) => {
    const after = putAwayAfter(name, args, ctx);
    if (!after) return null;
    return (res) => {
      const p = after(res);
      return p && putAwayLook(p, Date.now());
    };
  });
  const stopUndone = whenUndone((undoId, res) => void drawBack(undoId, res));
  return () => {
    stopWatch();
    stopLook();
    stopUndone();
    kept.clear();
  };
}
