/**
 * The unsaved text in files, as the window knows it. The text itself is typed in the page of a
 * File tab (pagelib's useUnsavedText), which hands it in to the daemon, and the daemon holds it in
 * its memory (api/unsaved.ts) so that it outlives this window: a reload, a crash, a close. The
 * window keeps two things about it:
 * - which files the daemon holds text of (`held`): what marks a tab as unsaved, and what the
 *   questions before a close, a removal, a restart or a quit ask about (stores/fileRequest.ts,
 *   stores/fileEditGuards.ts, stores/quitFirst.ts);
 * - the last text each page handed in of its tab's own file, which goes in again when the daemon
 *   restarted under the window (startUnsavedSync), and which a quit asks about while no daemon it
 *   reaches holds it.
 *
 * Unsaved text is never discarded unless the user says so. Memory only, by design: file contents
 * are often secrets. This store is never persisted, and nothing here is logged; the daemon ends
 * them when it ends, and asks first.
 */
import { create } from "zustand";
import { pageFailure } from "@/api/pageFailure";
import { handInPageText, listUnsaved, type UnsavedFile } from "@/api/unsaved";
import { resolvePath } from "@/lib/filePath";
import { fileOfTab, fileTab } from "@/surfaces/fileTarget";
import { getUiContext } from "./context";
import { useHealthStore } from "./health";
import { useLayoutStore, type TabEntry } from "./layout";
import { pageSaveOf } from "./pageOnSave";

interface FileEditState {
  /**
   * The files whose unsaved text the daemon holds, by where their links lead and by the path as
   * it was asked: what a tab marks and asks about. It changes when a file gains or loses its text,
   * never as the user types.
   */
  held: Readonly<Record<string, string>>;
  /**
   * Whether `held` is what the daemon holds: false until a list of it came in, and after a read
   * of it that failed. Unknown is never taken for nothing held: a log out asks then.
   */
  heldKnown: boolean;
}

export const useFileEditStore = create<FileEditState>()(() => ({ held: {}, heldKnown: false }));

/** A File tab's key, wherever it is: the panel key of its thread ("" for none) and the tab's seam id (its path). Which tabs a question ends is told by it. */
export function fileEditKey(panelKey: string, tabId: string): string {
  return `${panelKey}\u0000${tabId}`;
}

/** The key of a layout File tab, wherever it is; null for any other tab. */
export function fileEditKeyOfTab(tab: Pick<TabEntry, "kind" | "thread" | "params">): string | null {
  if (tab.kind !== "file") return null;
  const target = fileOfTab(tab);
  return target ? fileEditKey(tab.thread ? `thread:${tab.thread}` : "", fileTab(target).id) : null;
}

/** Whether the daemon holds unsaved text of this file, by its real path or its path as asked. */
export function useHeld(...paths: readonly string[]): boolean {
  return useFileEditStore((s) => paths.some((p) => p !== "" && s.held[p] !== undefined));
}

/** A file as markHeld takes it: where its links lead and its path, either "" when not known. */
interface HeldFile {
  real: string;
  path: string;
}

/** `held` with `file` marked as having unsaved text in the daemon, or not; `held` itself when it already says so. */
function withMark(held: Readonly<Record<string, string>>, file: HeldFile, on: boolean): Readonly<Record<string, string>> {
  const real = file.real || file.path;
  const flips = [file.real, file.path].filter((p) => p !== "" && (held[p] !== undefined) !== on);
  if (flips.length === 0) return held;
  return on ? { ...held, ...Object.fromEntries(flips.map((p) => [p, real])) } : Object.fromEntries(Object.entries(held).filter(([p]) => !flips.includes(p)));
}

/** How many marks the window made (markHeld), and those made while a list of what the daemon holds was out: a list says what was held when it was asked, and these came after (refreshHeld). */
let marks = 0;
const marksSinceList: { n: number; file: HeldFile; on: boolean }[] = [];
/** How many lists of what the daemon holds are out. */
let listsOut = 0;

/**
 * Marks a file as having unsaved text in the daemon, or not, by where its links lead and by its
 * path (either may be "": left out): at once, as the daemon answered a hand-in, a save or a drop,
 * so that a list of it that fails or comes late does not lose what was handed in a moment ago.
 */
function markHeld(file: HeldFile, on: boolean): void {
  marks += 1;
  if (listsOut > 0) marksSinceList.push({ n: marks, file, on });
  useFileEditStore.setState((s) => {
    const held = withMark(s.held, file, on);
    return held === s.held ? s : { held };
  });
}

/** The files the daemon holds unsaved text of, as this window last heard, each once (where its links lead). */
export function heldFiles(): string[] {
  return [...new Set(Object.values(useFileEditStore.getState().held))].sort();
}

/** Whether heldFiles is what the daemon holds, as far as the window can tell: false while a list of it could not be read. */
export function heldKnown(): boolean {
  return useFileEditStore.getState().heldKnown;
}

/** Whether a File tab in the layout that `ends` does not end (by its key, fileEditKeyOfTab) shows `path`, and so keeps its unsaved text. */
export function shownBy(path: string, ends: (key: string) => boolean): boolean {
  return Object.values(useLayoutStore.getState().tabs).some((t) => {
    const key = fileEditKeyOfTab(t);
    if (key === null || ends(key)) return false;
    const target = fileOfTab(t);
    return target !== null && fileTab(target).params.path === path;
  });
}

/** Whether the daemon holds unsaved text of the file at `path` (a tab's path), as this window last heard. */
export function isHeld(path: string): boolean {
  return useFileEditStore.getState().held[path] !== undefined;
}

/**
 * cmd+S (file.write without text): the Save of the page in the focused pane, which saves for
 * itself (cfView.onSave). A page has one only while it is on screen; null without one.
 */
export function pageSaveInFront(): (() => void) | null {
  const { spaces, currentSpaceId, panes } = useLayoutStore.getState();
  const pane = panes[spaces[currentSpaceId]?.focus ?? ""];
  return (pane && pageSaveOf(pane.active)) ?? null;
}

/** Whether cmd+S (file.write without text) would do anything here: the palette lists it only then. */
export function canSaveFile(): boolean {
  return pageSaveInFront() !== null;
}
/** How many lists of what the daemon holds were asked for, which of them came in last, and the last of them that failed. */
let lists = 0;
let listLanded = 0;
let listFailed = 0;

/**
 * Which files the daemon holds unsaved text of, again (the window came back, the daemon did). A
 * list says what was held when it was asked: what the window marked since goes over it, and one
 * that comes in after a list asked later is dropped. One that fails leaves the window not knowing.
 */
async function refreshHeld(): Promise<void> {
  // What the list can say of a page's text: only of one that the daemon took before it was asked.
  const pid = useHealthStore.getState().health?.pid ?? null;
  const asked = answers;
  lists += 1;
  const n = lists;
  const since = marks;
  listsOut += 1;
  let files: UnsavedFile[] | null = null;
  try {
    files = await listUnsaved(getUiContext());
  } catch {
    // Not known, which is never "nothing held".
  }
  listsOut -= 1;
  const later = marksSinceList.filter((m) => m.n > since);
  if (listsOut === 0) marksSinceList.length = 0;
  if (n < listLanded) return;
  if (files === null) {
    listFailed = Math.max(listFailed, n);
    useFileEditStore.setState({ heldKnown: false });
    return;
  }
  listLanded = n;
  const listed: Record<string, string> = {};
  for (const f of files) {
    listed[f.path] = f.path;
    if (f.asked) listed[f.asked] = f.path;
  }
  let held: Readonly<Record<string, string>> = listed;
  for (const m of later) held = withMark(held, m.file, m.on);
  useFileEditStore.setState({ held, heldKnown: n > listFailed });
  if (pid !== null && pid === (useHealthStore.getState().health?.pid ?? null)) forgetLetGo(files, pid, asked);
}

let following: Promise<void> | null = null;
let followAgain = false;

/**
 * The page of a File tab handed in, saved or dropped the user's unsaved text: the window learns
 * what the daemon holds now, for the tab's dot and the question before a close or a restart. One
 * read at a time, and one more for what came while it ran.
 */
export function heldChanged(): void {
  if (following) {
    followAgain = true;
    return;
  }
  following = refreshHeld().finally(() => {
    following = null;
    if (!followAgain) return;
    followAgain = false;
    heldChanged();
  });
}

/** Once the window has heard what the daemon holds after the last change it was told of (heldChanged). */
export async function heldFollowed(): Promise<void> {
  while (following) await following;
}

/** Reads what the daemon holds again (heldChanged), and once that is answered, whether a list asked for after this call came in. */
export async function readHeld(): Promise<boolean> {
  const from = lists;
  heldChanged();
  await heldFollowed();
  return listLanded > from;
}

/**
 * The daemon answers again: what the pages typed that it does not hold goes in again, each over
 * the version it was typed over (a new daemon, another pid, holds nothing), and the window reads
 * what it holds.
 */
async function rejoin(): Promise<void> {
  await handInPagesAgain();
  await refreshHeld();
}
/**
 * What the pages of File tabs typed (pagelib's useUnsavedText), as the window passed each hand-in
 * on (PluginPageBody): by tab, the last text that its page handed in of the tab's own file, whether
 * the daemon took it or not. A daemon that has not taken it, such as one that restarted, is handed
 * it again, also before the page reads the file's text (pageTextFirst), so that a page whose
 * document went meanwhile finds it there; until a page or the user saves or drops it, the daemon
 * refuses it, or the daemon that took it holds it no longer. Memory only, as everything here: never
 * persisted or logged, and given to no page, which reads it only as the daemon's (file.unsaved), as
 * the view of that file.
 *
 * The window hands it in with its own rights, which a page does not have: so only the text of the
 * file that the window gave the tab's page as its own, only for a page whose hand-in of that file a
 * daemon has taken (`admitted`, the daemon's own-file rule), and nothing that a daemon refused.
 */
interface PageText {
  /** The tab's file as the window gave it to the page's view (its target): what goes in again. */
  file: string;
  text: string;
  /** What it is typed over: the daemon's etag of it, or the one that the page's hand-in named. */
  etag: string;
  /** The daemon, by pid, that holds it; null until one said that it does. */
  pid: number | null;
  /** Which of the window's answers said so (answers); 0 for none. */
  heard: number;
  /** Where the file's links lead, as that daemon said: what a save or drop of it names. */
  real: string;
}

const pageTexts = new Map<string, PageText>();
/** The tabs whose page a daemon let hand in the text of the tab's file, and that file. */
const admitted = new Map<string, string>();
/** A hand-in of a page's text again, by its tab, while it is on its way. */
const pageHandIns = new Map<string, Promise<void>>();
/** How many times a daemon said that it took a page's text: a list of what it holds asked before an answer says nothing of that text. */
let answers = 0;

/** The arguments of a page's call, as the bridge passes them on: an object, read field by field. */
type PageArgs = Readonly<Record<string, unknown>>;

/** Whether `given` names `file`: by its path, or one relative to its base. */
function namesFile(given: object, file: string): boolean {
  const { path, base = "" } = given as PageArgs;
  return typeof path === "string" && path !== "" && typeof base === "string" && resolvePath(base, path) === resolvePath("", file);
}

/** A text's etag carries its base and a tilde (internal/store/unsaved etagMark); a file's has none. */
const isTextEtag = (etag: unknown): etag is string => typeof etag === "string" && etag.includes("~");

/** Out of reach, cut off by a restart, or sent to a page that had just changed: the text may still get there. */
const PASSING: ReadonlySet<string> = new Set(["unavailable", "timeout", "cancelled"]);

/**
 * The page in `tabId`, which the window gave `file` as the tab's own, hands in `given` (file.edit's,
 * which the window passes on): the window keeps the text, unless it is of another file.
 */
export function keepPageText(tabId: string, file: string, given: object): void {
  const { text, etag = "" } = given as PageArgs;
  if (file === "" || !namesFile(given, file) || typeof text !== "string" || typeof etag !== "string") return;
  const was = pageTexts.get(tabId);
  pageTexts.set(tabId, { file, text, etag, pid: null, heard: 0, real: was?.file === file ? was.real : "" });
  windowOnlyMoved();
}

/**
 * What came of the file.edit, file.write or file.discard with `given` of the page in `tabId`. A
 * hand-in that the daemon took marks its file as held at once.
 */
export function pageTextAnswered(tabId: string, command: string, given: object, result: { ok: boolean; code?: string; data?: unknown }): void {
  if (command === "file.edit" && result.ok) pageTextTaken(given, result.data);
  const kept = pageTexts.get(tabId);
  if (!kept || !namesFile(given, kept.file)) return;
  try {
    answered(tabId, kept, command, given, result);
  } finally {
    windowOnlyMoved();
  }
}

/** pageTextAnswered for the text that the window keeps for the tab. */
function answered(tabId: string, kept: PageText, command: string, given: object, result: { ok: boolean; code?: string; data?: unknown }): void {
  const args = given as PageArgs;
  const own = kept.text === args.text && kept.etag === (args.etag ?? "");
  if (!result.ok) {
    if (command !== "file.edit" || !own || PASSING.has(result.code ?? "")) return;
    refused(tabId, result.code);
    return;
  }
  // Saved or dropped.
  if (command !== "file.edit") {
    pageTexts.delete(tabId);
    return;
  }
  admitted.set(tabId, kept.file);
  const { etag, path } = (result.data ?? {}) as { etag?: unknown; path?: unknown };
  if (!own) return;
  // Typed back to the file's own, which holds nothing.
  if (!isTextEtag(etag)) pageTexts.delete(tabId);
  else Object.assign(kept, { etag, pid: useHealthStore.getState().health?.pid ?? null, heard: ++answers, real: typeof path === "string" ? path : "" });
}

/**
 * The daemon refused the text that the window keeps for `tabId`. A newer text is held (changed),
 * which is the file's now and the page shows beside its own: this one goes. Any other refusal is
 * the same each time, so it never goes in again by itself; but it stays the window's alone, which
 * a quit asks about, as the page's view says that only it has these edits.
 */
function refused(tabId: string, code: string | undefined): void {
  if (code === "changed") pageTexts.delete(tabId);
  else admitted.delete(tabId);
}

/**
 * A page's hand-in of `given` that the daemon took, answered with `data`: the file is held now,
 * or held no longer when the text was typed back to the file's own.
 */
function pageTextTaken(given: object, data: unknown): void {
  const { path, base = "" } = given as PageArgs;
  const { etag, path: real } = (data ?? {}) as { etag?: unknown; path?: unknown };
  if (typeof path !== "string" || path === "" || typeof base !== "string" || typeof etag !== "string") return;
  markHeld({ real: typeof real === "string" ? real : "", path: resolvePath(base, path) }, isTextEtag(etag));
}

/** The user saved or dropped the daemon's text of `path`, or let go of what the page in `tabId` had alone: it does not come back. */
export function forgetPageTexts(of: { path: string } | { tabId: string }): void {
  for (const [tabId, kept] of pageTexts) {
    if ("tabId" in of ? tabId === of.tabId : of.path !== "" && (kept.real === of.path || namesFile({ path: of.path }, kept.file))) pageTexts.delete(tabId);
  }
  if ("tabId" in of) admitted.delete(of.tabId);
  windowOnlyMoved();
}

/**
 * What daemon `pid` holds, as it listed it when asked after `asked` of its answers: a page's text
 * that it took before then and holds no longer, or holds another of, was saved or dropped
 * elsewhere, or replaced from another tab or window. It does not come back after a restart.
 */
function forgetLetGo(files: readonly UnsavedFile[], pid: number, asked: number): void {
  for (const [tabId, kept] of pageTexts) {
    if (kept.pid !== pid || kept.heard === 0 || kept.heard > asked) continue;
    if (!files.some((f) => f.path === kept.real && f.etag === kept.etag)) pageTexts.delete(tabId);
  }
  windowOnlyMoved();
}

/**
 * The page in `tabId` heard from its watch of a file that the daemon holds no text of it: the window
 * reads what it holds, and lets go of a text of its that was saved or dropped elsewhere.
 */
export function pageFileUnheld(tabId: string): void {
  if (pageTexts.get(tabId)?.heard) heldChanged();
}

/** Hands a page's text in again, to a daemon that has not said that it holds it. */
function handInPageAgain(tabId: string): Promise<void> {
  const on = pageHandIns.get(tabId);
  if (on) return on;
  const kept = pageTexts.get(tabId);
  const pid = useHealthStore.getState().health?.pid ?? null;
  if (!kept || admitted.get(tabId) !== kept.file || (kept.pid !== null && kept.pid === pid)) return Promise.resolve();
  const run = (async () => {
    try {
      const { etag, path } = await handInPageText(getUiContext(), { path: kept.file, base: "" }, kept.text, kept.etag);
      pageTextTaken({ path: kept.file }, { etag, path });
      if (pageTexts.get(tabId) !== kept) return;
      if (isTextEtag(etag)) Object.assign(kept, { etag, pid, heard: ++answers, real: path });
      else pageTexts.delete(tabId);
    } catch (err) {
      // Out of reach, it goes when the daemon answers.
      const { code } = pageFailure(err);
      if (pageTexts.get(tabId) === kept && !PASSING.has(code)) refused(tabId, code);
    } finally {
      pageHandIns.delete(tabId);
      windowOnlyMoved();
    }
  })();
  pageHandIns.set(tabId, run);
  return run;
}

/**
 * Every page's text again, after a restart or a gap: first those that a daemon took, then the
 * rest, so that a text that a daemon held is not refused for one that never got there.
 */
async function handInPagesAgain(): Promise<void> {
  const taken = [...pageTexts].filter(([, kept]) => kept.pid !== null).map(([tabId]) => tabId);
  await Promise.all(taken.map(handInPageAgain));
  await Promise.all([...pageTexts.keys()].map(handInPageAgain));
}

/**
 * Before the page in `tabId` reads the daemon's text of a file (file.unsaved, `given`): a text of
 * that file that the window keeps for it goes in first when the daemon does not hold it, as after
 * a restart, which is looked for now, as it may have come between two of the window's polls.
 */
export async function pageTextFirst(tabId: string, given: object): Promise<void> {
  const kept = pageTexts.get(tabId);
  if (!kept || !namesFile(given, kept.file)) return;
  await useHealthStore.getState().refresh();
  await handInPageAgain(tabId);
}

/** What the window has of a file's typed text that no daemon it reaches holds, and the tab that typed it. */
export interface WindowOnlyText {
  tabId: string;
  path: string;
}

/**
 * The texts that the window has alone, so that quitting it or loading it again would lose them
 * (stores/quitFirst.ts): a page's that the daemon has not taken since it went or restarted. While
 * the daemon is away, every one of them, as it may have restarted.
 */
export function windowOnlyTexts(): WindowOnlyText[] {
  const { status, health } = useHealthStore.getState();
  const away = status !== "ok";
  const out: WindowOnlyText[] = [];
  for (const [tabId, kept] of pageTexts) if (away || kept.pid === null || kept.pid !== health?.pid) out.push({ tabId, path: kept.file });
  return out;
}
/** Hands every page's text in again that the daemon does not hold, as after a restart, once the window has looked for one. */
export async function handInPageTexts(): Promise<void> {
  if (pageTexts.size === 0) return;
  await useHealthStore.getState().refresh();
  await handInPagesAgain();
}

const windowOnlyListeners = new Set<() => void>();

/** Calls `fn` when windowOnlyTexts may have changed outside the stores: a hand-in that goes or is answered. Returns its removal. */
export function onWindowOnlyTexts(fn: () => void): () => void {
  windowOnlyListeners.add(fn);
  return () => {
    windowOnlyListeners.delete(fn);
  };
}

function windowOnlyMoved(): void {
  for (const fn of windowOnlyListeners) fn();
}

/**
 * Keeps the window's word of the daemon's unsaved text current: the files it holds, read once and
 * again whenever the window comes back or the daemon does; the pages' texts handed in again after
 * the daemon restarted under it. Returns the stop.
 */
export function startUnsavedSync(): () => void {
  let pid = useHealthStore.getState().health?.pid ?? null;
  void refreshHeld();
  const unsubscribe = useHealthStore.subscribe((h, prev) => {
    if (h.status !== "ok" || !h.health) return;
    const restarted = pid !== null && h.health.pid !== pid;
    pid = h.health.pid;
    if (restarted || prev.status !== "ok") void rejoin();
  });
  const onVisibility = () => {
    if (document.visibilityState === "visible") void refreshHeld();
  };
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    unsubscribe();
    document.removeEventListener("visibilitychange", onVisibility);
  };
}
