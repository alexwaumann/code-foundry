/**
 * What the user does that would end a File tab's unsaved edits for good asks first: archiving or
 * removing a thread (thread.archive, thread.remove from a button, a menu, the palette or a key),
 * removing a space (space.remove: the dialog's removeSpace and the palette or a key), and
 * restarting the app (app.restart; the update dialog's Restart now). Each dirty file that would
 * end, open or put away, gets the Save, Discard, Keep editing question; Keep editing stops the
 * whole command. Discard keeps the daemon's text of a file that a tab the command leaves shows. A
 * space's removal ends its threads' files when it archives them, and always the File tabs it
 * closes rather than puts away (unlinked ones, and linked ones with "Closes with thread" off).
 * Snoozing, closing a thread's tab or moving it put the files away with their edits, so they ask
 * nothing; so do the window's own relaunch (app.restart --window) and daemon.stop, which end the
 * window or the daemon and not both: the daemon holds every text, and a window that stays hands
 * them in again when it comes back (stores/fileEdit.ts startUnsavedSync). The daemon asks itself
 * about the text it holds before it stops or restarts (command.UnsavedNote). A tab whose page has
 * text typed in it that Code Foundry does not hold asks first in each of these that takes it out
 * of its pane, the window's relaunch too; stores/unheldGuards.ts asks for it in a snooze or a move.
 * With nothing dirty every guard answers true at once. A thread's model or the CLI asks nobody:
 * the edits are kept, in the daemon, and come back when the file is opened again. A File tab
 * whose file's unsaved text only the daemon holds (a plugin's view typed it) asks the same in
 * each, about that text (stores/fileRequest.ts heldTabs).
 */
import type { UiContextView } from "@/api/command";
import { tildify } from "@/lib/path";
import { subtreeIds } from "@/lib/lineage";
import { threadTargets } from "@/lib/threadBatch";
import { registerCommandGuard } from "./commandGuards";
import { requestConfirm } from "./confirm";
import { dirtyEdits, fileEditKeyOfTab, fileEditOf, flushUnsaved, hasEdits, heldFiles } from "./fileEdit";
import { confirmEndEdits, heldTabs } from "./fileRequest";
import { spaceOfThread, useLayoutStore, type LayoutState, type TabEntry } from "./layout";
import { beforeQuit, hasOwnText } from "./quitFirst";
import { useThreadsStore } from "./threads";
import { spaceByRef, unheldFirst } from "./unheldGuards";

/** The tabs that go with these threads when they are archived or removed: their linked tabs, but those that stay. */
function closedWith(ids: readonly string[]): (tab: Pick<TabEntry, "thread" | "stays">) => boolean {
  const of = new Set(ids);
  return (tab) => of.has(tab.thread) && tab.stays !== true;
}

const ARCHIVE = "thread.archive";
const REMOVE = "thread.remove";
const SPACE_REMOVE = "space.remove";
const RESTARTS = ["app.restart"] as const;

/** The threads a thread.archive call archives (not those it unarchives); [] when it archives none. */
export function threadsArchived(args: Readonly<Record<string, string>>, ctx: Pick<UiContextView, "activeThreadId">): string[] {
  if (args.archived === "false") return [];
  const ids = (args.thread ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  if (ids.length > 1) return ids;
  const id = ids[0] || ctx.activeThreadId;
  if (!id) return [];
  // Without `archived` it toggles: an archived thread is unarchived.
  if (args.archived === undefined && (useThreadsStore.getState().byId[id]?.archivedAtMs ?? null) !== null) return [];
  return [id];
}

/** The dirty edit sessions of these threads' files, open or not. */
export function dirtyEditsOfThreads(ids: readonly string[]): string[] {
  const panels = new Set(ids.map((id) => `thread:${id}`));
  return dirtyEdits((s) => panels.has(s.panelKey));
}

/** The File tabs of these threads, by their session keys: what archiving or removing them ends. */
function tabsOfThreads(ids: readonly string[]): (key: string) => boolean {
  const panels = new Set(ids.map((id) => `thread:${id}`));
  return (key) => panels.has(key.slice(0, key.indexOf("\u0000")));
}

function threadName(id: string): string {
  const name = useThreadsStore.getState().byId[id]?.name ?? "";
  return name ? `“${name}”` : "this thread";
}

/** Asks about the dirty files of the threads a thread.archive would archive; true when it may run. */
export function guardArchive(args: Readonly<Record<string, string>>, ctx: Pick<UiContextView, "activeThreadId">): Promise<boolean> | true {
  const ids = threadsArchived(args, ctx);
  return unheldFirst(closedWith(ids), () => {
    const keys = dirtyEditsOfThreads(ids);
    const held = heldTabs(closedWith(ids), tabsOfThreads(ids));
    if (keys.length === 0 && held.length === 0) return true;
    const why = ids.length === 1 ? `Archiving ${threadName(ids[0] ?? "")} closes this file for good.` : "Archiving these threads closes this file for good.";
    return confirmEndEdits(keys, why, tabsOfThreads(ids), held);
  });
}

/** Remove follows the creator tree, including archived children (Manager.removeCascadeTargets).
 * A bulk selection can name both a child and its creator. */
export function threadsRemoved(args: Readonly<Record<string, string>>, ctx: Pick<UiContextView, "activeThreadId">): string[] {
  // The sidebar order omits owned threads. A creator chain can pass through one.
  const { byId } = useThreadsStore.getState();
  const threads = { byId, order: Object.keys(byId) };
  const ids = threadTargets(args, ctx, threads);
  return [...new Set(ids.flatMap((root) => byId[root] ? subtreeIds(threads, root) : [root]))];
}

/** Asks about the dirty files of the threads a thread.remove would remove; true when it may run. */
export function guardRemove(args: Readonly<Record<string, string>>, ctx: Pick<UiContextView, "activeThreadId">): Promise<boolean> | true {
  const ids = threadsRemoved(args, ctx);
  return unheldFirst(closedWith(ids), () => {
    const keys = dirtyEditsOfThreads(ids);
    const held = heldTabs(closedWith(ids), tabsOfThreads(ids));
    if (keys.length === 0 && held.length === 0) return true;
    const why = ids.length === 1 ? `Removing ${threadName(ids[0] ?? "")} closes this file for good.` : "Removing these threads closes this file for good.";
    return confirmEndEdits(keys, why, tabsOfThreads(ids), held);
  });
}

/**
 * The dirty sessions of the File tabs a space's removal closes rather than puts away
 * (internal/layout RemoveSpace: Result.Closed): unlinked ones, and linked ones with "Closes with
 * thread" off. A session that keeps a File tab in another space is left out: it stays in view.
 */
function closedFileEdits(layout: Pick<LayoutState, "panes" | "tabs">, space: string): string[] {
  const here = new Set<string>();
  const elsewhere = new Set<string>();
  for (const tab of Object.values(layout.tabs)) {
    const key = fileEditKeyOfTab(tab);
    if (key === null) continue;
    if (layout.panes[tab.paneId]?.spaceId !== space) elsewhere.add(key);
    else if (tab.thread === "" || tab.stays === true) here.add(key);
  }
  return [...here].filter((key) => !elsewhere.has(key));
}

/**
 * Asks about the unsaved files a space's removal ends: with `archive`, its threads' files (open or
 * put away), first; then the File tabs it closes. True when it may go; true at once for the last
 * space or an unknown one, which the daemon refuses.
 */
export function guardRemoveSpace(space: string, archive: boolean): Promise<boolean> | true {
  const layout = useLayoutStore.getState();
  if (!(space in layout.spaces) || layout.spaceOrder.length < 2) return true;
  let threadKeys: string[] = [];
  let archived: (key: string) => boolean = () => false;
  let archivedTab: (tab: Pick<TabEntry, "thread" | "stays">) => boolean = () => false;
  if (archive) {
    const threads = useThreadsStore.getState();
    const ids = threads.order.filter((id) => threads.byId[id]?.archivedAtMs === null && spaceOfThread(layout, id) === space);
    threadKeys = dirtyEditsOfThreads(ids);
    archived = tabsOfThreads(ids);
    archivedTab = closedWith(ids);
  }
  // A page goes with every tab of the space, closed or put away, and with its archived threads' tabs.
  const goes = (t: TabEntry) => archivedTab(t) || layout.panes[t.paneId]?.spaceId === space;
  return unheldFirst(goes, () => endSpaceEdits(layout, space, threadKeys, archived, archivedTab));
}

function endSpaceEdits(layout: Pick<LayoutState, "panes" | "tabs">, space: string, threadKeys: string[], archived: (key: string) => boolean, archivedTab: (tab: Pick<TabEntry, "thread" | "stays">) => boolean): Promise<boolean> | true {
  const asked = new Set(threadKeys);
  const closed = new Set(closedFileEdits(layout, space));
  const closedKeys = [...closed].filter((key) => fileEditOf(key)?.dirty === true && !asked.has(key));
  const ends = (key: string) => archived(key) || closed.has(key);
  // The text only the daemon holds of the same files: its archived threads' tabs, open or put away, then the tabs it closes.
  const threadHeld = heldTabs(archivedTab, ends);
  const closedHeld = heldTabs((t) => t.paneId !== undefined && layout.panes[t.paneId]?.spaceId === space && (t.thread === "" || t.stays === true), ends).filter((h) => !threadHeld.some((t) => t.path === h.path));
  if (threadKeys.length === 0 && closedKeys.length === 0 && threadHeld.length === 0 && closedHeld.length === 0) return true;
  return (async () => {
    if ((threadKeys.length > 0 || threadHeld.length > 0) && !(await confirmEndEdits(threadKeys, "Removing this space archives its threads, which closes this file for good.", ends, threadHeld))) return false;
    return (closedKeys.length === 0 && closedHeld.length === 0) || confirmEndEdits(closedKeys, "Removing this space closes this file.", ends, closedHeld);
  })();
}

/** The space a space.remove call names, resolved as the daemon does (resolveSpace); "" when none matches. */
export function spaceRemoved(args: Readonly<Record<string, string>>, layout: Pick<LayoutState, "spaceOrder" | "spaces" | "currentSpaceId">): string {
  const ref = args.space ?? "";
  return ref ? spaceByRef(ref, layout) : layout.currentSpaceId;
}

/** space.remove from the palette or a key: the space it names, archived with `archive`. */
export function guardSpaceRemoveCommand(args: Readonly<Record<string, string>>): Promise<boolean> | true {
  const space = spaceRemoved(args, useLayoutStore.getState());
  return space ? guardRemoveSpace(space, args.archive === "true") : true;
}

/**
 * Asks about every dirty file before the app restarts, which ends them all; true when it may.
 * The window's own relaunch (`window`) ends none: the daemon keeps them, so it asks only about
 * what the window or a page has alone, as a quit does (stores/quitFirst.ts). Either way, every
 * call about the texts is answered first, so that the daemon's own question names only what is
 * still held.
 */
export function guardRestart(args: Readonly<Record<string, string>> = {}): Promise<boolean> | true {
  if (args.window === "true") return hasOwnText() ? beforeQuit(true, () => Promise.resolve()) : true;
  return unheldFirst(() => true, restartEdits);
}

function restartEdits(): Promise<boolean> | true {
  const held = heldTabs(() => true, () => true);
  if (!hasEdits() && held.length === 0) return true;
  const keys = dirtyEdits(() => true);
  return (async () => {
    if ((keys.length > 0 || held.length > 0) && !(await confirmEndEdits(keys, "Restarting Code Foundry closes this file.", () => true, held, true))) return false;
    await flushUnsaved();
    return true;
  })();
}

/** command.UnsavedNote: what a restart does to the daemon's unsaved text, as a sentence; "" for none. */
export function unsavedNote(paths: readonly string[]): string {
  if (paths.length === 0) return "";
  let list = paths.slice(0, 3).map(tildify).join(", ");
  if (paths.length > 3) list += ` and ${String(paths.length - 3)} more`;
  return paths.length === 1 ? `The unsaved text of ${list} is lost.` : `The unsaved text of ${String(paths.length)} files (${list}) is lost.`;
}

/**
 * The update dialog's Restart now, which is its own question, so the daemon asks none: the
 * unsaved text the daemon still holds after guardRestart (a file no tab has opened since a
 * reload, a removed thread's, another window's) is named, and the restart waits for a yes. True
 * at once when there is none, as this window last heard (stores/fileEdit.ts startUnsavedSync).
 */
export function confirmRestartOverHeld(): true | Promise<boolean> {
  const held = heldFiles();
  if (held.length === 0) return true;
  return requestConfirm({ title: "Restart Code Foundry?", message: unsavedNote(held), confirmLabel: "Restart", centered: true });
}

/** Registers the guards; returns their removal. */
export function startFileEditGuards(): () => void {
  const removals = [
    registerCommandGuard(ARCHIVE, guardArchive),
    registerCommandGuard(REMOVE, guardRemove),
    registerCommandGuard(SPACE_REMOVE, guardSpaceRemoveCommand),
    ...RESTARTS.map((name) => registerCommandGuard(name, (args) => guardRestart(args))),
  ];
  return () => {
    for (const remove of removals) remove();
  };
}
