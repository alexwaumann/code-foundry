/**
 * What the user does that would end a File tab's unsaved edits for good asks first
 * (docs/notes/shell-review-fixes-gui.md, docs/notes/unsaved-edits-remove-restart.md): archiving
 * or removing a thread (thread.archive, thread.remove from a button, a menu, the palette or a
 * key), removing a space (space.remove: the dialog's removeSpace and the palette or a key), and
 * restarting the app (app.restart, app.relaunch; the update dialog's Restart now). Each dirty file
 * that would end, open or put away, gets the Save, Discard, Keep editing question; Keep editing
 * stops the whole command. A space's removal ends its threads' files when it archives them, and
 * always the File tabs it closes rather than puts away (unlinked ones, and linked ones with
 * "Closes with thread" off). Snoozing, closing a thread's tab or moving it put the files away
 * with their edits, so they ask nothing; so does daemon.restart, which leaves the window and its
 * edits up. With nothing dirty every guard answers true at once. A thread's model or the CLI asks
 * nobody: the edits are kept and come back when the file is opened again for that thread.
 */
import type { UiContextView } from "@/api/command";
import { subtreeIds } from "@/lib/lineage";
import { threadTargets } from "@/lib/threadBatch";
import { registerCommandGuard } from "./commandGuards";
import { dirtyEdits, fileEditKeyOfTab, fileEditOf } from "./fileEdit";
import { confirmEndEdits } from "./fileRequest";
import { spaceOfThread, useLayoutStore, type LayoutState } from "./layout";
import { useThreadsStore } from "./threads";

const ARCHIVE = "thread.archive";
const REMOVE = "thread.remove";
const SPACE_REMOVE = "space.remove";
const RESTARTS = ["app.restart", "app.relaunch"] as const;

/** The threads a thread.archive call archives (not those it unarchives); [] when it archives none. */
export function threadsArchived(args: Readonly<Record<string, string>>, ctx: Pick<UiContextView, "activeThreadId">): string[] {
  if (args.archived === "false") return [];
  const ids = (args.ids ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  if (ids.length > 0) return ids;
  const id = args.id || ctx.activeThreadId;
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

function threadName(id: string): string {
  const name = useThreadsStore.getState().byId[id]?.name ?? "";
  return name ? `“${name}”` : "this thread";
}

/** Asks about the dirty files of the threads a thread.archive would archive; true when it may run. */
export function guardArchive(args: Readonly<Record<string, string>>, ctx: Pick<UiContextView, "activeThreadId">): Promise<boolean> | true {
  const ids = threadsArchived(args, ctx);
  const keys = dirtyEditsOfThreads(ids);
  if (keys.length === 0) return true;
  const why = ids.length === 1 ? `Archiving ${threadName(ids[0] ?? "")} closes this file for good.` : "Archiving these threads closes this file for good.";
  return confirmEndEdits(keys, why);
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
  const keys = dirtyEditsOfThreads(ids);
  if (keys.length === 0) return true;
  const why = ids.length === 1 ? `Removing ${threadName(ids[0] ?? "")} closes this file for good.` : "Removing these threads closes this file for good.";
  return confirmEndEdits(keys, why);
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
  return [...here].filter((key) => !elsewhere.has(key) && fileEditOf(key)?.dirty === true);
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
  if (archive) {
    const threads = useThreadsStore.getState();
    const ids = threads.order.filter((id) => threads.byId[id]?.archivedAtMs === null && spaceOfThread(layout, id) === space);
    threadKeys = dirtyEditsOfThreads(ids);
  }
  const asked = new Set(threadKeys);
  const closedKeys = closedFileEdits(layout, space).filter((key) => !asked.has(key));
  if (threadKeys.length === 0 && closedKeys.length === 0) return true;
  return (async () => {
    if (threadKeys.length > 0 && !(await confirmEndEdits(threadKeys, "Removing this space archives its threads, which closes this file for good."))) return false;
    return closedKeys.length === 0 || confirmEndEdits(closedKeys, "Removing this space closes this file.");
  })();
}

/** The space a space.remove call names, resolved as the daemon does (resolveSpace); "" when none matches. */
export function spaceRemoved(args: Readonly<Record<string, string>>, layout: Pick<LayoutState, "spaceOrder" | "spaces" | "currentSpaceId">): string {
  const ref = args.space ?? "";
  if (!ref) return layout.currentSpaceId;
  if (ref in layout.spaces) return ref;
  const spaces = layout.spaceOrder.flatMap((id) => layout.spaces[id] ?? []);
  const byName = spaces.filter((sp) => sp.name.toLowerCase() === ref.toLowerCase());
  if (byName.length > 0) return byName.length === 1 ? (byName[0]?.id ?? "") : "";
  const bySuffix = ref.length >= 4 ? spaces.filter((sp) => sp.id.endsWith(ref)) : [];
  return bySuffix.length === 1 ? (bySuffix[0]?.id ?? "") : "";
}

/** space.remove from the palette or a key: the space it names, archived with `archive`. */
export function guardSpaceRemoveCommand(args: Readonly<Record<string, string>>): Promise<boolean> | true {
  const space = spaceRemoved(args, useLayoutStore.getState());
  return space ? guardRemoveSpace(space, args.archive === "true") : true;
}

/** Asks about every dirty file before the app restarts, which ends them all; true when it may. */
export function guardRestart(): Promise<boolean> | true {
  const keys = dirtyEdits(() => true);
  if (keys.length === 0) return true;
  return confirmEndEdits(keys, "Restarting Code Foundry closes this file.");
}

/** Registers the guards; returns their removal. */
export function startFileEditGuards(): () => void {
  const removals = [
    registerCommandGuard(ARCHIVE, guardArchive),
    registerCommandGuard(REMOVE, guardRemove),
    registerCommandGuard(SPACE_REMOVE, guardSpaceRemoveCommand),
    ...RESTARTS.map((name) => registerCommandGuard(name, guardRestart)),
  ];
  return () => {
    for (const remove of removals) remove();
  };
}
