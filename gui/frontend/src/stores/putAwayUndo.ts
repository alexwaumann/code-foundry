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
 * confirmation shows nothing, and so do an unsnooze and an unarchive. Its toast replaces the
 * command's success toast.
 *
 * A snooze's Undo reinstates the previous reminder (clear only for a new snooze). A woken
 * thread's tab comes back where the snooze closed it (the daemon's layout, in place of the New
 * thread tab the snooze left when nothing was typed in it).
 *
 * An archive's Undo is the daemon's (internal/command/commands_thread_archive_undo.go), which
 * this window's toast offers in its own words (stores/undos.ts lookUndos). It brings back the
 * threads, the workers archived with them, the pins, the reminders and the subscriptions. What
 * is only the window's comes back here once this window's undo.run of it succeeded, keyed by
 * the undo of the archive's answer: each thread's tab where it was, and the unsent draft
 * (shell/composerDrafts.ts restoreArchivedDraft). The thread whose tab had the focus gets it back.
 */
import { createElement } from "react";
import { AlarmClock, Archive, Bookmark } from "lucide-react";
import type { UiContextView } from "@/api/command";
import type { ThreadView } from "@/api/threads";
import { applyLayoutOp } from "@/api/layout";
import { topModal } from "@/lib/modalFocus";
import { snoozeUntilPhrase } from "@/lib/snooze";
import { snoozeEventArgs } from "@/lib/snoozeEvents";
import { severalThreads, threadTargets } from "@/lib/threadBatch";
import { focusTabNow, runLayoutCommand } from "@/shell/commands";
import { createdUnder } from "@/lib/inSidebar";
import { restoreArchivedDraft } from "@/shell/composerDrafts";
import { runCommandForResult, watchCommands, type CommandResult } from "./commands";
import { showUndoToast } from "./undoToast";
import { useLayoutStore, type LayoutState, type TabEntry } from "./layout";
import { focusedTab } from "./selectionBridge";
import { useThreadsStore, type ThreadsData } from "./threads";
import { threadContext } from "./threadActions";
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
  /** A re-snooze's previous reminders, grouped for one command per distinct one. */
  reminders?: ReminderGroup[];
  /** A partial result replaces the usual title with both counts. */
  summary?: string;
  /** An archive that ended Claude's turn while it worked: the title says that Claude stopped (the question that went, 61). */
  stopped?: boolean;
}

/** A snooze or a save for later, which this window undoes itself. */
type Snoozed = PutAway & { kind: "snooze" | "save" };

interface ReminderGroup {
  /** thread.snooze's args; null: the threads had no reminder (thread.snooze --snoozed=false). */
  args: Record<string, string> | null;
  ids: string[];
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
function putAwayLook(p: PutAway, now: number): UndoLook & { title: string; level: "neutral" } {
  return {
    level: "neutral",
    position: "bottom-left",
    icon: createElement(ICONS[p.kind]),
    title: p.summary ?? undoTitle(p, now),
    description: createElement("span", { className: "block truncate", "data-undo-names": "" }, undoDescription(p.names, p.workers?.length ?? 0)),
  };
}

/** Shows the undo toast for a snooze p, in place of one showing; `madeIn` as UndoToast's. */
export function showUndo(p: Snoozed, now = Date.now(), madeIn: Element | null = null): void {
  showUndoToast({ ...putAwayLook(p, now), madeIn, undo: () => void undo(p) });
}

/** A thread command on the threads (`thread`, a comma list), quiet: what it undoes shows. */
async function onIds(name: string, args: Record<string, string>, ids: readonly string[]): Promise<readonly string[]> {
  const first = ids[0] ?? "";
  const all: Record<string, string> = { ...args, thread: ids.join(",") };
  const res = await runCommandForResult(name, all, { ctx: threadContext(first), quiet: true, undo: true });
  return res ? res.batch?.done ?? ids : [];
}

/** Events also set savedAtMs. Restore the target and condition or plugin arguments first. */
function previousReminder(t: ThreadView | undefined): Record<string, string> | null {
  const event = t?.snoozeEvent;
  if (event) return snoozeEventArgs(event);
  if (t?.snoozedUntilMs != null) return { at: new Date(t.snoozedUntilMs).toISOString() };
  if (t?.savedAtMs != null) return { save: "true" };
  return null;
}

function reminderGroups(ids: readonly string[], byId: ThreadsData["byId"]): ReminderGroup[] {
  const groups = new Map<string, ReminderGroup>();
  for (const id of ids) {
    const args = previousReminder(byId[id]);
    const key = JSON.stringify(args);
    const group = groups.get(key);
    if (group) group.ids.push(id);
    else groups.set(key, { args, ids: [id] });
  }
  return [...groups.values()];
}

async function undo(p: Snoozed): Promise<void> {
  // Reinstating a reminder leaves the thread snoozed. Only a successful unsnooze wakes a tab.
  const woken: string[] = [];
  for (const { args, ids } of p.reminders ?? [{ args: null, ids: p.ids }]) {
    const done = await onIds("thread.snooze", args ?? { snoozed: "false" }, ids);
    if (!args) woken.push(...done);
  }
  // A snooze whose place the next thread took (stores/nextThread.ts): the woken thread goes back
  // there with the focus it had. Under Tabs the next thread stays open beside it; under Panes and
  // Single, where the wake cannot share the pane, it replaces the next thread as any open does.
  const took = woken.filter((id) => nextHolds(p, id));
  for (const id of took) await reopen(id, p.places[id], p.focused === id);
  if (woken.includes(p.focused) && !took.includes(p.focused)) await focusWhenBack(p.focused);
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
 * What this window's archives closed of its own, by the undo of the archive's answer, until this
 * window takes that undo back (drawBack). The oldest go past KEPT, as many as undo.list keeps.
 */
const archived = new Map<string, PutAway>();
const KEPT = 50;

function keepArchived(undoId: string, p: PutAway): void {
  archived.set(undoId, p);
  for (const old of archived.keys()) if (archived.size > KEPT) archived.delete(old);
}

/** Opens again the tabs, with their drafts, of the threads that this window's undo.run of undoId put back. */
async function drawBack(undoId: string, res: CommandResult): Promise<void> {
  const p = archived.get(undoId);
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
  if (rest.length && ran.kept?.length) archived.set(undoId, { ...p, ids: rest });
  else archived.delete(undoId);
  // Before the tabs open, so each opens with its text.
  for (const id of back) restoreArchivedDraft(id);
  for (const id of back) await reopen(id, p.places[id], p.focused === id);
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
    ...(a.kind === "archive" ? archiveTakes(a.ids, byId, picked) : { reminders: reminderGroups(a.ids, byId) }),
  };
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
  const stopWatch = watchCommands((name, args, ctx) => {
    const after = putAwayAfter(name, args, ctx);
    if (!after) return null;
    // The dialog it was run in, read before a question of its own opens (stores/undos.ts startUndos).
    const madeIn = topModal();
    return (res) => {
      const p = after(res);
      if (!p) return false;
      if (p.kind === "archive") {
        // Its toast is the daemon's undo's (lookUndos below).
        if (res.undo) keepArchived(res.undo.id, p);
        return false;
      }
      showUndo({ ...p, kind: p.kind }, Date.now(), madeIn);
      return true;
    };
  });
  // An archive's undo, in the words and the place of a snooze's.
  const stopLook = lookUndos((name, args, ctx) => {
    const after = name === "thread.archive" ? putAwayAfter(name, args, ctx) : null;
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
    archived.clear();
  };
}
