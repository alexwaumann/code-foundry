/**
 * What the user does that would end the unsaved text of a File tab's file for good asks first:
 * archiving or removing a thread (thread.archive, thread.remove from a button, a menu, the palette
 * or a key) and removing a space (space.remove: the dialog's removeSpace and the palette or a key).
 * Each file whose text the daemon holds (stores/fileRequest.ts heldTabs) and that would end, its tab
 * open or put away, gets the Save, Discard, Keep editing question; Keep editing stops the whole
 * command. Restarting the app (app.restart) asks one question for all it loses, the daemon's, which
 * names these files with the threads it cuts off; the update dialog's Restart now asks its own. Discard keeps
 * the text of a file that a tab the command leaves shows. A space's removal ends its threads'
 * files when it archives them, and always the File tabs it closes rather than puts away (unlinked
 * ones, and linked ones with "Closes with thread" off). Snoozing, closing a thread's tab or moving
 * it put the files away with their text, so they ask nothing; so do the window's own relaunch
 * (app.restart --window) and daemon.stop, which end the window or the daemon and not both: the
 * daemon holds every text, and a window that stays hands the pages' texts in again when it comes
 * back (stores/fileEdit.ts startUnsavedSync). The daemon asks itself about the text it holds
 * before it stops or restarts. A tab whose page has text typed in it that
 * Code Foundry does not hold asks first in each of these that takes it out of its pane, the
 * window's relaunch too; stores/unheldGuards.ts asks for it in a snooze or a move. With nothing
 * unsaved every guard answers true at once. A thread's model or the CLI asks nobody: the text is
 * kept, in the daemon, and comes back when the file is opened again.
 */
import type { UiContextView } from "@/api/command";
import { subtreeIds } from "@/lib/lineage";
import { threadTargets } from "@/lib/threadBatch";
import { registerCommandGuard } from "./commandGuards";
import { requestConfirm } from "./confirm";
import { fileEditKeyOfTab, heldFiles, heldKnown, readHeld } from "./fileEdit";
import { confirmEndHeld, heldTabs } from "./fileRequest";
import { spaceOfThread, useLayoutStore, type LayoutState, type TabEntry } from "./layout";
import { HAND_IN_WAIT_MS } from "./pageUnheld";
import { beforeQuit, hasOwnText } from "./quitFirst";
import { useThreadsStore } from "./threads";
import { spaceByRef, unheldFirst } from "./unheldGuards";
import { heldNote } from "./unsavedNote";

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

/** The File tabs of these threads, by their keys: what archiving or removing them ends. */
function tabsOfThreads(ids: readonly string[]): (key: string) => boolean {
  const panels = new Set(ids.map((id) => `thread:${id}`));
  return (key) => panels.has(key.slice(0, key.indexOf("\u0000")));
}

/** Asks about the unsaved files of the threads a thread.archive would archive; true when it may run. */
export function guardArchive(args: Readonly<Record<string, string>>, ctx: Pick<UiContextView, "activeThreadId">): Promise<boolean> | true {
  const ids = threadsArchived(args, ctx);
  return unheldFirst(closedWith(ids), () => {
    const held = heldTabs(closedWith(ids), tabsOfThreads(ids));
    if (held.length === 0) return true;
    return confirmEndHeld(held, tabsOfThreads(ids));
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

/** Asks about the unsaved files of the threads a thread.remove would remove; true when it may run. */
export function guardRemove(args: Readonly<Record<string, string>>, ctx: Pick<UiContextView, "activeThreadId">): Promise<boolean> | true {
  const ids = threadsRemoved(args, ctx);
  return unheldFirst(closedWith(ids), () => {
    const held = heldTabs(closedWith(ids), tabsOfThreads(ids));
    if (held.length === 0) return true;
    return confirmEndHeld(held, tabsOfThreads(ids));
  });
}

/**
 * The keys of the File tabs a space's removal closes rather than puts away (internal/layout
 * RemoveSpace: Result.Closed): unlinked ones, and linked ones with "Closes with thread" off. A key
 * that has a File tab in another space too is left out: it stays in view.
 */
function closedFileTabs(layout: Pick<LayoutState, "panes" | "tabs">, space: string): string[] {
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
  let archived: (key: string) => boolean = () => false;
  let archivedTab: (tab: Pick<TabEntry, "thread" | "stays">) => boolean = () => false;
  if (archive) {
    const threads = useThreadsStore.getState();
    const ids = threads.order.filter((id) => threads.byId[id]?.archivedAtMs === null && spaceOfThread(layout, id) === space);
    archived = tabsOfThreads(ids);
    archivedTab = closedWith(ids);
  }
  // A page goes with every tab of the space, closed or put away, and with its archived threads' tabs.
  const goes = (t: TabEntry) => archivedTab(t) || layout.panes[t.paneId]?.spaceId === space;
  return unheldFirst(goes, () => endSpaceText(layout, space, archived, archivedTab));
}

function endSpaceText(layout: Pick<LayoutState, "panes" | "tabs">, space: string, archived: (key: string) => boolean, archivedTab: (tab: Pick<TabEntry, "thread" | "stays">) => boolean): Promise<boolean> | true {
  const closed = new Set(closedFileTabs(layout, space));
  const ends = (key: string) => archived(key) || closed.has(key);
  // Its archived threads' tabs, open or put away, then the tabs it closes.
  const threadHeld = heldTabs(archivedTab, ends);
  const closedHeld = heldTabs((t) => t.paneId !== undefined && layout.panes[t.paneId]?.spaceId === space && (t.thread === "" || t.stays === true), ends).filter((h) => !threadHeld.some((t) => t.path === h.path));
  if (threadHeld.length === 0 && closedHeld.length === 0) return true;
  return (async () => {
    if (threadHeld.length > 0 && !(await confirmEndHeld(threadHeld, ends))) return false;
    return closedHeld.length === 0 || confirmEndHeld(closedHeld, ends);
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
 * Before the app restarts: the text that a page has typed and Code Foundry does not hold is asked
 * about first (unheldFirst), so that it is held and named in the daemon's question; true when it may.
 * The unsaved text the daemon holds is not asked about one file at a time: the daemon's own question
 * names it, with the threads that the restart cuts off, so that one question says all that is lost.
 * The window's own relaunch (`window`) ends none: the daemon keeps them, so it asks only about what
 * the window or a page has alone, as a quit does (stores/quitFirst.ts).
 */
export function guardRestart(args: Readonly<Record<string, string>> = {}): Promise<boolean> | true {
  if (args.window === "true") return hasOwnText() ? beforeQuit(true, () => Promise.resolve(true)) : true;
  return unheldFirst(() => true, () => true);
}

/**
 * The update dialog's Restart now, which is its own question, so the daemon asks none: the
 * unsaved text the daemon still holds after guardRestart (a file no tab has opened since a
 * reload, a removed thread's, another window's) is named, and the restart waits for a yes. True
 * at once when there is none, as this window last heard (stores/fileEdit.ts startUnsavedSync); a
 * list of it that could not be read is not taken for none.
 */
export function confirmRestartOverHeld(): true | Promise<boolean> {
  if (heldFiles().length === 0 && heldKnown()) return true;
  return (async () => {
    // Not known yet is not "could not be read": the first list may still be on its way (the window
    // has just opened), so it is read now, as long as a hand-in may take, before anything is asked.
    const known = heldKnown() || (await readHeldWithin(HAND_IN_WAIT_MS));
    const held = heldFiles();
    if (held.length === 0 && known) return true;
    return requestConfirm({ title: "Restart Code Foundry?", message: heldNote(held, !known), confirmLabel: "Restart", centered: true });
  })();
}

/** Whether a list of what the daemon holds, asked for now, came in within `ms` (readHeld). */
async function readHeldWithin(ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((done) => {
    timer = setTimeout(() => {
      done(false);
    }, ms);
  });
  try {
    return await Promise.race([readHeld(), late]);
  } finally {
    clearTimeout(timer);
  }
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
