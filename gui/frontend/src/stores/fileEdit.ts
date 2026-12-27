/**
 * Editing a file in the File tab: one session per file per thread (its key is the thread's
 * panel key, "" for an unlinked tab, and the file's path), so the session follows the file's
 * identity, not its place: a tab that moves to another pane or space, or is put away with its
 * thread and comes back, finds its draft again.
 *
 * Unsaved edits are never discarded unless the user says so: a session whose tab is gone ends only
 * when it is clean. A dirty one waits for its file to be opened again for that thread; the user's
 * own closes that would end it for good ask first (stores/fileRequest.ts confirmCloseFile,
 * confirmEndEdits), as they do about text only the daemon holds, which no session reads in.
 *
 * The edited text itself is the library's (lib/codeEditor.ts), and the daemon holds a copy in
 * its memory (api/unsaved.ts), so that it outlives this window: a reload, a crash, a close. It is
 * handed in a moment after typing stops (HAND_IN_MS), and at once before a save, a close, a
 * hidden window and a restart: never a call per keystroke, and nothing that touches the editor.
 * After a reload a tab finds its file's text there again (resumeEdit); after the daemon restarts
 * under this window, every unsaved text is handed in again (startUnsavedSync). Memory only, by
 * design: file contents are often secrets. This store is never persisted, the panel state never
 * holds a draft, and nothing here is logged; the daemon ends them when it ends, and asks first.
 *
 * One file has one unsaved text in the daemon, whichever tabs show it. Each hand-in names the one
 * before it, so of two tabs typed in at once the one that is behind is refused, keeps its text and
 * says so (`behind`), until its user takes the newer text or hands theirs in over it.
 *
 * The rule the tab's reads go through (observeRead): while a session has a document, no
 * read reaches the editor on its own, because a new `file` prop replaces the document
 * and so the draft. A dirty session compares the read's size and time with its baseline
 * and raises a conflict instead; a clean one starts over on the new version.
 */
import { create } from "zustand";
import { blankFile, canEdit, readFile, type FileReadView } from "@/api/files";
import { errorMessage, isUnreachable } from "@/api/stream";
import { pageFailure } from "@/api/pageFailure";
import { dropText, handInPageText, handInText, isChanged, listUnsaved, readText, saveText, type UnsavedFile } from "@/api/unsaved";
import { draftText, forgetDraft, loadCodeEditor, type EditorHandle, type EditorPlace } from "@/lib/codeEditor";
import { resolvePath } from "@/lib/filePath";
import { deepActiveElement } from "@/lib/keyTarget";
import { afterRev } from "@/shell/commands";
import { shownTab, tabPlace, targetOf } from "@/shell/host";
import { fileOfTab, fileTab } from "@/surfaces/fileTarget";
import { getUiContext } from "./context";
import { useHealthStore } from "./health";
import { useLayoutStore, type LayoutState, type TabEntry } from "./layout";
import { pageSaveOf } from "./pageOnSave";
import { useUiStore } from "./ui";

/** What is wrong with the draft's baseline: the file was changed, or is gone. */
export type EditConflict = "changed" | "deleted";

/** Where a file really is and who can read it. */
export type FileWhere = Pick<FileReadView, "path" | "realPath" | "mode">;

export interface FileEdit {
  /** This session's own id, which the next session of the same tab does not share: what the daemon holds of its text is kept by it. */
  sid: string;
  panelKey: string;
  tabId: string;
  /** The tab's checkout, as for readFile. */
  base: string;
  /** The resolved path it started on, for good: every read and write of the session is of this file. */
  path: string;
  /** What the latest read says of the file's place, kept apart from `view`: a chmod or a new link moves neither size nor time, and the baseline must not move. */
  where: FileWhere;
  /** No file is there yet: the document is empty to start with, and a save makes the file, never replacing one that appeared. */
  creating: boolean;
  /** The version being edited, its text the baseline of `dirty`. Null when a clean session left the screen: the tab's next read starts it again. */
  view: FileReadView | null;
  /** What the editor's document started from. It stays put after a save: a new `file` prop would reset the document. */
  seed: string;
  /** The library's key for this document's draft. */
  stateKey: string;
  /** Goes up when the document starts over (Discard, Reload, a clean re-read), which remounts the editor. */
  revision: number;
  dirty: boolean;
  conflict: EditConflict | null;
  /** What the latest read of the file found, by its etag; "" for nothing there. Overwrite replaces that version, and none newer. */
  onDisk: string;
  /** What went wrong last, as a sentence: a save or a reload, in the daemon's words. */
  failure: string | null;
  /** A write or a reload is out: nothing else may touch the document or the baseline until it answers. */
  busy: boolean;
  /** A read that started before this moment says nothing about the baseline (editClock). */
  readsFrom: number;
  /**
   * Another tab or window handed in newer unsaved text of this file: this tab's text is not the
   * one held, and it hands in nothing until its user takes that text (takeHeldText) or hands
   * theirs in over it (keepOwnText).
   */
  behind: boolean;
}

interface FileEditState {
  sessions: Readonly<Record<string, FileEdit>>;
  /**
   * The files whose unsaved text the daemon holds, by where their links lead and by the path as
   * it was asked: what a tab with no session yet marks and opens again. It changes when a file
   * gains or loses its text, never as the user types.
   */
  held: Readonly<Record<string, string>>;
  /**
   * Whether `held` is what the daemon holds: false until a list of it came in, and after a read
   * of it that failed. Unknown is never taken for nothing held: a log out asks then.
   */
  heldKnown: boolean;
}

export const useFileEditStore = create<FileEditState>()(() => ({ sessions: {}, held: {}, heldKnown: false }));

/** A tab's session key: the panel key of its thread ("" for none) and the File tab's seam id (its path). */
export function fileEditKey(panelKey: string, tabId: string): string {
  return `${panelKey}\u0000${tabId}`;
}

/** The session key of a layout File tab, wherever it is; null for any other tab. */
export function fileEditKeyOfTab(tab: Pick<TabEntry, "kind" | "thread" | "params">): string | null {
  if (tab.kind !== "file") return null;
  const target = fileOfTab(tab);
  return target ? fileEditKey(tab.thread ? `thread:${tab.thread}` : "", fileTab(target).id) : null;
}

/** The tab's session, for its body (a session changes when its state does, not per keystroke). */
export function useFileEdit(key: string): FileEdit | undefined {
  return useFileEditStore((s) => s.sessions[key]);
}

/** Whether the tab has unsaved edits: its own, or for a tab with none open yet, its file's in the daemon (`path` as asked). */
export function useFileDirty(key: string, path?: string): boolean {
  return useFileEditStore((s) => {
    const own = s.sessions[key];
    return own ? own.dirty : path !== undefined && s.held[path] !== undefined;
  });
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

/** A session's file, as markHeld takes it. */
function heldFile(s: Pick<FileEdit, "path" | "where">): HeldFile {
  return { real: s.where.realPath, path: s.path };
}

/** The files the daemon holds unsaved text of, as this window last heard, each once (where its links lead). */
export function heldFiles(): string[] {
  return [...new Set(Object.values(useFileEditStore.getState().held))].sort();
}

/** Whether heldFiles is what the daemon holds, as far as the window can tell: false while a list of it could not be read. */
export function heldKnown(): boolean {
  return useFileEditStore.getState().heldKnown;
}

function session(key: string): FileEdit | undefined {
  return useFileEditStore.getState().sessions[key];
}

/** The tab's session right now, outside a render. */
export function fileEditOf(key: string): FileEdit | undefined {
  return session(key);
}

function patch(key: string, change: Partial<FileEdit>): void {
  useFileEditStore.setState((s) => {
    const was = s.sessions[key];
    return was ? { sessions: { ...s.sessions, [key]: { ...was, ...change } } } : s;
  });
}

let stateKeys = 0;

/** The library's key for a new document; also on the editor's DOM (CodeFile), so focus can tell whose it is. */
function nextStateKey(): string {
  stateKeys += 1;
  return `draft-${String(stateKeys)}`;
}

// The editors on screen, and where the keyboard goes when a tab's next one attaches.
const editors = new Map<string, EditorHandle>();
// A place or null: the caret scrolled into view there (or where it was); `lineEnd`: at the end of
// that line, scrolled to; `here`: the view stays put, with the caret at a place on screen.
const nextFocus = new Map<string, EditorPlace | { lineEnd: number } | { here: EditorPlace | null } | null>();

/** The end of a zero-based line of the tab's document; of its last line past the end. */
function lineEnd(key: string, line: number): EditorPlace {
  const s = session(key);
  const lines = ((s && draftText(s.stateKey)) ?? s?.seed ?? "").split("\n");
  const at = Math.min(line, lines.length - 1);
  return { line: at, character: (lines[at] ?? "").replace(/\r$/, "").length };
}

/** The tab's editor is on screen. It takes the keyboard if it was asked to. */
export function noteEditor(key: string, editor: EditorHandle): void {
  editors.set(key, editor);
  const s = session(key);
  if (s) opened.add(s.stateKey);
  const at = nextFocus.get(key);
  if (at === undefined) return;
  nextFocus.delete(key);
  if (at !== null && "here" in at) editor.focusInPlace(at.here);
  else editor.focus(at === null ? undefined : "lineEnd" in at ? lineEnd(key, at.lineEnd) : at);
}

/** Puts the keyboard back in the tab's editor, if it is on screen. */
export function focusEditor(key: string): void {
  editors.get(key)?.focus();
}

/** Selects a span of the tab's document and gives its editor the keyboard (a find's match as the find closes). False with no editor on screen. */
export function selectInEditor(key: string, from: EditorPlace, to: EditorPlace): boolean {
  const editor = editors.get(key);
  editor?.select(from, to);
  return editor !== undefined;
}

/**
 * The next editor of this tab takes the keyboard (the pencil, Discard, Reload) without moving
 * the view: the caret goes `here`, where the reader is (stores/fileFind.ts readerPlaceOf), or, with no
 * place known, where the library puts it.
 */
export function focusNextEditor(key: string, here: EditorPlace | null): void {
  nextFocus.set(key, { here });
}

/** The tab's editor takes the keyboard at the end of a 1-based line, now or when it is on screen (a thread's --focus). */
export function focusEditorLine(key: string, line: number | undefined): void {
  const editor = editors.get(key);
  if (editor) editor.focus(line === undefined ? undefined : lineEnd(key, line - 1));
  else nextFocus.set(key, line === undefined ? null : { lineEnd: line - 1 });
}

/** The session whose editor has the keyboard (its find field too); null when none does. */
function editorWithFocus(): string | null {
  const stateKey = document.activeElement?.closest("[data-code-editor]")?.getAttribute("data-code-editor");
  if (!stateKey) return null;
  const found = Object.entries(useFileEditStore.getState().sessions).find(([, s]) => s.stateKey === stateKey);
  return found ? found[0] : null;
}

/** The keyboard is in an editor's find field, not its document. */
function findHasKeyboard(): boolean {
  return deepActiveElement()?.closest("[data-search-panel]") != null;
}

// The palette's input has the keyboard while it is open, so cmd+S's rule cannot see the
// editor that had it: that is kept here from the moment the palette opens, before it mounts.
let paletteEditor: string | null = null;

useUiStore.subscribe((s, prev) => {
  if (s.palette.open && !prev.palette.open) paletteEditor = editorWithFocus();
});

/** The edit session whose editor has the keyboard (its find field too); null when none does. */
export function typingIn(): FileEdit | null {
  const at = editorWithFocus();
  return (at !== null && session(at)) || null;
}

/** The session whose editor the user was in: the palette's, while it covers the window. */
function editorInUse(): string | null {
  if (!useUiStore.getState().palette.open) return editorWithFocus();
  return paletteEditor !== null && session(paletteEditor) ? paletteEditor : null;
}

/** The palette is closing on a command that was for this editor: the keyboard goes back in, which the palette's focus return cannot do through a shadow root. */
export function returnFromPalette(key: string): void {
  if (!useUiStore.getState().palette.open || paletteEditor !== key) return;
  requestAnimationFrame(() => {
    focusEditor(key);
  });
}

// The documents whose editor has opened: before that, a document's text is its seed (a session
// made from the daemon's text has no editor yet), after it the library's.
const opened = new Set<string>();

/** The session's text now: the library's draft, or its seed while no editor has opened on it; null when the library let the draft go. */
function textOf(s: FileEdit): string | null {
  return draftText(s.stateKey) ?? (opened.has(s.stateKey) ? null : s.seed);
}

/** How long typing rests before the text goes to the daemon: no call per keystroke. */
export const HAND_IN_MS = 400;

/**
 * What the daemon holds of a session's text. Kept out of the store: it moves as the user types,
 * and nothing on screen draws it.
 */
interface HandIn {
  /** Stands for what the daemon holds from this session: the next hand-in, save or drop names it. Null when it holds none from it. */
  etag: string | null;
  /** The text `etag` stands for; null when none. */
  sent: string | null;
  /**
   * Texts handed in whose answer never came, since one that did: the first and the latest. Each
   * named the same `etag`, so the daemon took one of them at most, and that one is the session's
   * own (ownLost).
   */
  lost: string[];
  timer: ReturnType<typeof setTimeout> | undefined;
  /** What a failed hand-in said in the tab: typing does not clear it, the next hand-in that goes does. */
  failed: string | null;
  /** Each call about the session waits for the one before: a save goes after the hand-in of what it saves. */
  chain: Promise<unknown>;
  /** The calls on the chain that are not answered yet. */
  pending: number;
}

const handIns = new Map<string, HandIn>();

function handInOf(s: Pick<FileEdit, "sid">): HandIn {
  let h = handIns.get(s.sid);
  if (!h) {
    h = { etag: null, sent: null, lost: [], timer: undefined, failed: null, chain: Promise.resolve(), pending: 0 };
    handIns.set(s.sid, h);
  }
  return h;
}

let sids = 0;

/** An id for a new session (FileEdit.sid). */
function nextSid(): string {
  sids += 1;
  return `edit-${String(sids)}`;
}

/** Runs `job` once the session's calls before it are answered. */
function inTurn<T>(h: HandIn, job: () => Promise<T>): Promise<T> {
  h.pending += 1;
  const run = h.chain.then(job, job).finally(() => {
    h.pending -= 1;
    windowOnlyMoved();
  });
  h.chain = run.catch(() => undefined);
  return run;
}

/** The session at `key`, if it is still the one with this id. */
function sessionOf(key: string, sid: string): FileEdit | undefined {
  const s = session(key);
  return s?.sid === sid ? s : undefined;
}

/** Changes the session at `key`, if it is still the one with this id. */
function patchOf(key: string, sid: string, change: Partial<FileEdit>): void {
  if (sessionOf(key, sid)) patch(key, change);
}

/** The text goes once typing rests. */
function handInSoon(key: string): void {
  const s = session(key);
  if (!s) return;
  const h = handInOf(s);
  clearTimeout(h.timer);
  h.timer = setTimeout(() => {
    h.timer = undefined;
    void inTurn(h, () => sendText(key, s.sid));
  }, HAND_IN_MS);
  windowOnlyMoved();
}

/** The text goes now, after whatever is out: before a save, a close, a hidden window, a restart. */
export function handInNow(key: string): Promise<void> {
  const s = session(key);
  if (!s) return Promise.resolve();
  const h = handInOf(s);
  clearTimeout(h.timer);
  h.timer = undefined;
  return inTurn(h, () => sendText(key, s.sid));
}

/**
 * Hands in the session's text as it is now, or lets the daemon's copy go when the document is
 * the file's again. A tab that is behind hands in nothing: the newer text is another's.
 */
async function sendText(key: string, sid: string): Promise<void> {
  const s = sessionOf(key, sid);
  if (!s?.view || s.behind) return;
  const text = textOf(s);
  if (text === null) return;
  if (!s.dirty) {
    await letGo(s, handInOf(s));
    return;
  }
  await handIn(key, s, text);
}

/** Hands `text` in for the session, typed over what the daemon holds from it, else over the version it edits. */
async function handIn(key: string, s: FileEdit, text: string): Promise<void> {
  const h = handInOf(s);
  if (text === h.sent || !s.view) return;
  try {
    await handInOver(s.path, s.view.etag, h, text);
    markHeld(heldFile(s), true);
    if (h.failed !== null && sessionOf(key, s.sid)?.failure === h.failed) patch(key, { failure: null });
    h.failed = null;
  } catch (err) {
    // Newer text of the file came from another tab or window: this one says so and waits.
    if (isChanged(err)) patchOf(key, s.sid, { behind: true });
    // Gone for now: handed in again once the daemon answers (startUnsavedSync).
    else if (!isUnreachable(err)) {
      h.failed = `Only this tab has these edits: ${errorMessage(err)}`;
      patchOf(key, s.sid, { failure: h.failed });
    }
  }
}

/**
 * Hands `text` in, typed over what the daemon holds from the session, else over the version
 * (`base`) the session edits. A refusal can be of the session's own text, when the daemon took a
 * hand-in whose answer never came: the session then goes on from that one.
 */
async function handInOver(path: string, base: string, h: HandIn, text: string, ctx = getUiContext()): Promise<void> {
  const send = async () => {
    try {
      h.etag = await handInText(ctx, path, text, h.etag ?? base);
    } catch (err) {
      // No answer: the daemon may have taken it all the same.
      if (isUnreachable(err)) noteLost(h, text);
      throw err;
    }
  };
  try {
    await send();
  } catch (err) {
    if (!isChanged(err) || !(await ownLost(path, base, h, ctx))) throw err;
    if (h.sent !== text) await send();
  }
  h.sent = text;
  h.lost = [];
}

/** Notes a hand-in of `text` whose answer never came. */
function noteLost(h: HandIn, text: string): void {
  if (h.lost.includes(text)) return;
  if (h.lost.length < 2) h.lost.push(text);
  else h.lost[1] = text;
}

/**
 * Whether what the daemon holds is a hand-in of the session's whose answer never came: one of
 * its lost texts, typed over the version (`base`) it edits. The session then takes it up, as if
 * the answer had come.
 */
async function ownLost(path: string, base: string, h: HandIn, ctx = getUiContext()): Promise<boolean> {
  if (h.lost.length === 0) return false;
  let held: UnsavedFile | null;
  try {
    held = await readText(ctx, path);
  } catch {
    return false;
  }
  const lost = h.lost;
  h.lost = [];
  if (held?.text === undefined || held.base !== base || !lost.includes(held.text)) return false;
  h.etag = held.etag;
  h.sent = held.text;
  return true;
}

/** Drops what the daemon holds from the session, if it is still that; whether it was. A call that does not get there is tried again (startUnsavedSync). */
async function letGo(s: Pick<FileEdit, "path" | "where" | "view">, h: HandIn): Promise<boolean> {
  // A text typed back to the file's after a hand-in whose answer never came: that hand-in goes too.
  if (h.etag === null && s.view) await ownLost(s.path, s.view.etag, h);
  const { etag, sent } = h;
  if (etag === null || sent === null) return false;
  h.etag = null;
  h.sent = null;
  try {
    const dropped = await dropText(getUiContext(), s.path, etag);
    if (dropped) {
      markHeld(heldFile(s), false);
      // What a page of the file typed into that text went with it.
      for (const path of [s.where.realPath, s.path]) forgetPageTexts({ path });
    }
    return dropped;
  } catch (err) {
    if (isUnreachable(err)) {
      h.etag = etag;
      h.sent = sent;
    }
    return false;
  }
}

/**
 * The session's text is thrown away: the daemon's copy goes, if it is this session's. Another
 * session of the file whose text it was not then hands its own in, as nothing stands before it.
 */
function release(key: string, s: FileEdit): Promise<void> {
  const h = handInOf(s);
  return inTurn(h, async () => {
    if (!(await letGo(s, h))) return;
    for (const [other, o] of Object.entries(useFileEditStore.getState().sessions)) {
      if (other === key || o.path !== s.path || !o.dirty) continue;
      handInOf(o).sent = null;
      if (o.behind) patch(other, { behind: false });
      void handInNow(other);
    }
  });
}

/** Every call about every session, answered. */
async function settled(): Promise<void> {
  await Promise.all([...handIns.values()].map((h) => h.chain));
}

/**
 * Hands in every text that has not gone yet and waits for every call: before a relaunch or a
 * question about what ends, and when the window hides or goes.
 */
export async function flushUnsaved(): Promise<void> {
  await Promise.all(Object.keys(useFileEditStore.getState().sessions).map((key) => handInNow(key)));
  await settled();
}

/**
 * Ends a session and drops the library's draft (an editor still on screen drops it in
 * editorDetached). `daemon` says what becomes of the daemon's copy of its text: `keep` hands in
 * what has not gone yet and leaves it there for the next tab of the file, `leave` leaves it as it
 * is, `release` throws it away; by default, a clean session's last hand-in goes.
 */
function end(key: string, daemon: "keep" | "leave" | "release" | "clean" = "clean"): void {
  const was = session(key);
  if (!was) return;
  const text = daemon === "keep" && was.dirty && !was.behind ? textOf(was) : null;
  const h = handInOf(was);
  clearTimeout(h.timer);
  h.timer = undefined;
  editors.delete(key);
  nextFocus.delete(key);
  heldReads.delete(key);
  useFileEditStore.setState((s) => {
    const { [key]: _gone, ...rest } = s.sessions;
    return { sessions: rest };
  });
  forgetDraft(was.stateKey);
  opened.delete(was.stateKey);
  if (daemon === "release") void release(key, was);
  else if (text !== null) void inTurn(h, () => handIn(key, was, text));
  else if (daemon === "clean") void inTurn(h, () => letGo(was, h));
  void h.chain.then(() => handIns.delete(was.sid));
}

/** Whether a File tab in the layout that `ends` does not end (by its session key) shows `path`, and so keeps its unsaved text. */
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
 * The user said to throw the session's unsaved edits away (Discard in a close question): it ends,
 * draft and all, whether or not its tab is open. The daemon's copy of the file's text goes too,
 * unless a File tab that `ends` does not end (the tabs the same question ends) shows the file:
 * that tab has it still.
 */
export function discardEdit(key: string, ends: (key: string) => boolean = (k) => k === key): void {
  const s = session(key);
  if (!s) return;
  end(key, shownBy(s.path, ends) ? "leave" : "release");
}

/** Whether any File tab is editing, dirty or not: what a restart's guard has to settle. */
export function hasEdits(): boolean {
  return Object.keys(useFileEditStore.getState().sessions).length > 0;
}

/** The sessions with unsaved edits whose keys `keep` accepts (a thread's: its panel key). */
export function dirtyEdits(keep: (s: FileEdit) => boolean): string[] {
  return Object.entries(useFileEditStore.getState().sessions).flatMap(([key, s]) => (s.dirty && keep(s) ? [key] : []));
}

/** The session keys of every File tab in the layout, in any space. */
function liveKeys(l: Pick<LayoutState, "tabs">): Set<string> {
  const out = new Set<string>();
  for (const t of Object.values(l.tabs)) {
    const key = fileEditKeyOfTab(t);
    if (key !== null) out.add(key);
  }
  return out;
}

/**
 * Whatever removes a File tab (a close, its thread put away, a model's tab.close, a removed
 * space), a clean session goes with it. A dirty one stays: its draft waits in the library for the
 * file to be opened again for the same thread. Run when the tabs change and when a session does
 * (a save leaves a tab-less session clean).
 */
function prune(): void {
  const l = useLayoutStore.getState();
  if (!l.loaded) return;
  const live = liveKeys(l);
  for (const [key, s] of Object.entries(useFileEditStore.getState().sessions)) {
    if (!s.dirty && !s.busy && !live.has(key)) end(key);
  }
}

useLayoutStore.subscribe((l, prev) => {
  if (l.tabs !== prev.tabs) prune();
});
useFileEditStore.subscribe((s, prev) => {
  if (s.sessions !== prev.sessions && Object.entries(s.sessions).some(([key, x]) => !x.dirty && !x.busy && (prev.sessions[key]?.dirty === true || prev.sessions[key]?.busy === true))) prune();
});

/**
 * The panel's thread was removed: its sessions end. A removal the window asked about saved or
 * discarded every unsaved one first (stores/fileEditGuards.ts); one it did not (the CLI, a
 * thread) leaves their text in the daemon, where the next tab of the file finds it.
 */
export function dropPanelDrafts(panelKey: string): void {
  for (const [key, s] of Object.entries(useFileEditStore.getState().sessions)) {
    if (s.panelKey === panelKey) end(key, "keep");
  }
}

/**
 * The tab's page takes the session's text over, as the user switches the tab from the app's own
 * viewer back to the view's built-in (FileView): the text goes to the daemon at once, and once the
 * daemon holds all of it the session ends and leaves it there, where the page takes it up as it
 * opens (a window reload's way). A session that cannot leave it there keeps it, and the viewer
 * with it: null when it ended, else why not, as the window tells the user.
 */
export async function handOver(key: string): Promise<string | null> {
  const was = session(key);
  if (!was) return null;
  const before = keeps(was);
  if (before) return before;
  await handInNow(key);
  const s = sessionOf(key, was.sid);
  if (!s) return null;
  const now = keeps(s);
  if (now) return now;
  // Dirty, the daemon holds this very text; clean, none from it.
  const h = handInOf(s);
  if (s.dirty ? textOf(s) !== h.sent : h.etag !== null) return "Code Foundry could not take them yet: switch again in a moment.";
  end(key, "leave");
  return null;
}

/** What on the session's band only its own tab can settle, which keeps its text there; null when nothing. */
function keeps(s: FileEdit): string | null {
  if (s.behind) return "Another tab has newer unsaved edits of this file: keep yours or take theirs, then switch.";
  if (s.conflict !== null) return "The file changed on disk under them: settle that, then switch.";
  if (s.busy) return "They are being written: switch again in a moment.";
  if (s.failure !== null) return "Code Foundry could not hold them: switch again once it can.";
  return null;
}

// Reads and writes race: a read that left before a save and answers after it reports the
// old version, which must not look like someone else's change. Each read is stamped with
// the clock when it left, and a write moves the clock.
let clock = 0;
const readStarts = new WeakMap<FileReadView, number>();

/** The file a tab's reads must be of while it has a session; null without one. */
export function editPath(key: string): string | null {
  return session(key)?.path ?? null;
}

/** The moment a read starts, for noteRead. */
export function editClock(): number {
  return clock;
}

/** Records when a read left. */
export function noteRead(view: FileReadView, started: number): void {
  readStarts.set(view, started);
}

function whereOf(view: FileReadView): FileWhere {
  return { path: view.path, realPath: view.realPath, mode: view.mode };
}

/** A read's etag; "" for nothing there. */
function foundOf(view: FileReadView): string {
  return view.notFound ? "" : view.etag;
}

/** By the etags when both have one: a write within the same millisecond to the same size is another version. */
function sameVersion(a: FileReadView, b: FileReadView): boolean {
  if (a.etag && b.etag) return a.etag === b.etag;
  return a.size === b.size && a.modifiedAtMs === b.modifiedAtMs;
}

/**
 * The session starts over on `view`: a new document, nothing to save, nothing wrong. `creating`:
 * still no file behind it. What the daemon held of the old document goes.
 */
function adopt(key: string, was: FileEdit, view: FileReadView, creating = false): void {
  clock += 1;
  forgetDraft(was.stateKey);
  opened.delete(was.stateKey);
  void release(key, was);
  patch(key, { creating, where: view === was.view ? was.where : whereOf(view), view, seed: view.text ?? "", stateKey: nextStateKey(), revision: was.revision + 1, dirty: false, conflict: null, onDisk: foundOf(view), failure: null, busy: false, readsFrom: clock, behind: false });
}

// A read a find field kept off the screen: a new document would close the field under the
// user's fingers and leave the keyboard nowhere. It lands when the field lets go. Nothing
// says so: the library's field closes without a focus event anyone outside it can hear, and
// the keyboard goes to the body. So it is looked for, only while a read is held.
const heldReads = new Map<string, FileReadView>();
const HELD_READ_CHECK_MS = 200;
let heldReadCheck: ReturnType<typeof setInterval> | undefined;

function holdRead(key: string, view: FileReadView): void {
  heldReads.set(key, view);
  heldReadCheck ??= setInterval(landHeldReads, HELD_READ_CHECK_MS);
}

function landHeldReads(): void {
  if (heldReads.size > 0 && findHasKeyboard()) return;
  clearInterval(heldReadCheck);
  heldReadCheck = undefined;
  const held = [...heldReads];
  heldReads.clear();
  for (const [key, view] of held) observeRead(key, view);
}

/**
 * A clean document follows the file. The new editor keeps the keyboard and the caret, if the
 * old one had them. With the keyboard in its find field, the document waits for the field
 * instead: it stays, and what the user types stays in it.
 */
function follow(key: string, was: FileEdit, view: FileReadView): void {
  if (editorWithFocus() === key) {
    if (findHasKeyboard()) {
      holdRead(key, view);
      return;
    }
    nextFocus.set(key, editors.get(key)?.caret() ?? null);
  }
  adopt(key, was, view);
}

/**
 * Turns the editor on for a tab. Loads it first, so the tab flips once it can. A session
 * already there stays: a second click must not reset a draft. `create`: a read that found
 * nothing starts an empty document, which a save makes into the file.
 */
export async function startEdit(key: string, target: { panelKey: string; tabId: string; base: string }, read: FileReadView, opts: { create?: boolean } = {}): Promise<void> {
  await loadCodeEditor();
  const creating = opts.create === true && read.notFound;
  const view = creating ? blankFile(read.path, read.realPath) : read;
  if (session(key) || !canEdit(view)) return;
  useFileEditStore.setState((s) => ({
    sessions: {
      ...s.sessions,
      [key]: { ...target, sid: nextSid(), path: view.path, where: whereOf(view), creating, view, seed: view.text ?? "", stateKey: nextStateKey(), revision: 0, dirty: false, conflict: null, onDisk: foundOf(read), failure: null, busy: false, readsFrom: clock, behind: false },
    },
  }));
}

// The tabs whose text is on its way back from the daemon.
const resuming = new Set<string>();

/**
 * A tab with no session whose file has unsaved text in the daemon (after a reload, a crash, a
 * closed window, or another tab's typing) opens on that text, as it was left: dirty, and with
 * the conflict band when the file moved on from the version it was typed over. `read` is what
 * the tab read of the file just now.
 */
export async function resumeEdit(key: string, target: { panelKey: string; tabId: string; base: string }, read: FileReadView): Promise<void> {
  if (session(key) || resuming.has(key) || read.isDir) return;
  resuming.add(key);
  try {
    let draft: UnsavedFile | null;
    try {
      draft = await readText(getUiContext(), read.path);
    } catch {
      return;
    }
    if (draft?.text === undefined) {
      markHeld({ real: read.realPath, path: read.path }, false);
      return;
    }
    await loadCodeEditor();
    if (session(key)) return;
    const creating = draft.base === "";
    const blank = creating || read.notFound;
    if (!blank && !canEdit(read)) return;
    const on = blank ? blankFile(read.path, read.realPath) : read;
    // The version the text was typed over, as far as the tab knows it: the read when it is that one.
    const view = on.etag === draft.base ? on : { ...on, etag: draft.base };
    const sid = nextSid();
    const h = handInOf({ sid });
    h.etag = draft.etag;
    h.sent = draft.text;
    h.lost = [];
    useFileEditStore.setState((s) => ({
      sessions: {
        ...s.sessions,
        [key]: { ...target, sid, path: read.path, where: whereOf(read), creating, view, seed: draft.text ?? "", stateKey: nextStateKey(), revision: 0, dirty: draft.text !== view.text, conflict: null, onDisk: foundOf(read), failure: null, busy: false, readsFrom: clock, behind: false },
      },
    }));
    observeRead(key, read);
  } finally {
    resuming.delete(key);
  }
}

/**
 * The tab is behind: it takes the newer text another tab or window handed in, and drops its
 * own. With none held any more, it reads the file again.
 */
export async function takeHeldText(key: string): Promise<void> {
  const s = session(key);
  if (!s?.view || s.busy) return;
  patch(key, { busy: true });
  try {
    const draft = await readText(getUiContext(), s.path);
    // Typed over a version the tab does not know: what it is dirty against is read from the file.
    const disk = draft?.text !== undefined && draft.base !== s.view.etag ? await readFile(s.base, s.path).catch(() => null) : null;
    const now = session(key);
    if (now?.stateKey !== s.stateKey || !now.view) {
      patch(key, { busy: false });
      return;
    }
    if (draft?.text === undefined) {
      patch(key, { busy: false, behind: false });
      await reloadDraft(key);
      return;
    }
    clock += 1;
    forgetDraft(now.stateKey);
    opened.delete(now.stateKey);
    const h = handInOf(now);
    h.etag = draft.etag;
    h.sent = draft.text;
    h.lost = [];
    const over = now.view.etag === draft.base ? { view: now.view, dirty: draft.text !== now.view.text } : baseline({ ...now, view: now.view }, draft.base, draft.text, disk);
    patch(key, { ...over, seed: draft.text, stateKey: nextStateKey(), revision: now.revision + 1, failure: null, busy: false, behind: false, readsFrom: clock });
  } catch (err) {
    patch(key, { busy: false, failure: `Could not take the other text: ${errorMessage(err)}` });
  }
}

/**
 * What a held text typed over the version `base` is dirty against, in a tab that knows another
 * version, whose text it is not: the file as it is now (`disk`). When that is `base`, that
 * version's own text. When the file moved on, what is there now, and the band says so. With no
 * telling, it is dirty.
 */
function baseline(s: FileEdit & { view: FileReadView }, base: string, text: string, disk: FileReadView | null): Pick<FileEdit, "view" | "creating" | "dirty" | "conflict" | "onDisk"> {
  if (disk?.notFound === true) {
    // Typed as a new file, and there is still none: it is a new file's text.
    if (base === "") return { view: blankFile(s.path, disk.realPath), creating: true, dirty: text !== "", conflict: null, onDisk: "" };
    return { view: { ...s.view, etag: base }, creating: s.creating, dirty: true, conflict: "deleted", onDisk: "" };
  }
  if (disk !== null && canEdit(disk)) {
    const dirty = text !== disk.text;
    return { view: disk, creating: false, dirty, conflict: dirty && disk.etag !== base ? "changed" : null, onDisk: disk.etag };
  }
  return { view: { ...s.view, etag: base }, creating: s.creating, dirty: true, conflict: s.conflict, onDisk: s.onDisk };
}

/** The tab is behind: its own text goes in over the newer one another tab or window handed in, which is then gone. */
export async function keepOwnText(key: string): Promise<void> {
  const s = session(key);
  if (!s?.view || s.busy) return;
  try {
    const held = await readText(getUiContext(), s.path);
    const h = handInOf(s);
    h.etag = held?.etag ?? s.view.etag;
    h.sent = null;
    h.lost = [];
    patch(key, { behind: false });
    await handInNow(key);
  } catch (err) {
    patch(key, { failure: `Could not keep this text: ${errorMessage(err)}` });
  }
}

/** Back to the viewer. Only a clean document leaves: a dirty one keeps its draft, whatever asked. */
export function stopEdit(key: string): void {
  if (session(key)?.dirty === false) end(key);
}

/** The editor's document changed. Its text goes to the daemon once typing rests. */
export function noteDraft(key: string, text: string): void {
  const s = session(key);
  if (!s?.view) return;
  const dirty = text !== s.view.text;
  opened.add(s.stateKey);
  const h = handInOf(s);
  // A hand-in's failure stays until a hand-in goes: typing alone does not fix it.
  const clear = s.failure !== null && s.failure !== h.failed;
  if (dirty !== s.dirty || clear) patch(key, clear ? { dirty, failure: null } : { dirty });
  if (!s.behind && (dirty || h.sent !== null)) handInSoon(key);
}

/**
 * What the tab just read, whichever trigger read it (mount, Refresh, the window coming back,
 * a worktree event, the thread's own edit, the file's stamp). Nothing here feeds a dirty
 * document: at most it raises the conflict band. A file that went says so, clean or dirty.
 * A clean document follows the file, and leaves edit mode if the file is no longer one it can
 * edit. A read of any other file is no news about this one (one that left before the session).
 * A document with no file behind it expects to find nothing; a file that appeared is a
 * conflict like any other, and a clean one follows it.
 */
export function observeRead(key: string, view: FileReadView): void {
  const s = session(key);
  // The session's own version, handed back to the tab's read (FileTab's replace), is no news.
  if (!s || s.busy || view === s.view || view.path !== s.path || (readStarts.get(view) ?? Infinity) < s.readsFrom) return;
  if (view !== s.view && (!view.notFound || s.creating) && (view.realPath !== s.where.realPath || view.mode !== s.where.mode)) patch(key, { where: whereOf(view) });
  if (s.creating && view.notFound) {
    if (!s.view) adopt(key, s, blankFile(s.path, view.realPath), true);
    else if (s.conflict !== null) patch(key, { conflict: null });
  } else if (!s.view) {
    if (canEdit(view)) adopt(key, s, view);
    else end(key);
  } else if (view.notFound) {
    if (s.conflict !== "deleted" || s.onDisk !== "") patch(key, { conflict: "deleted", onDisk: "" });
  } else if (sameVersion(s.view, view)) {
    if (s.conflict !== null || s.onDisk !== view.etag) patch(key, { conflict: null, onDisk: view.etag });
  } else if (s.dirty) {
    if (s.conflict !== "changed" || s.onDisk !== view.etag) patch(key, { conflict: "changed", onDisk: view.etag });
  } else if (canEdit(view)) follow(key, s, view);
  else end(key);
}

/** Says what went wrong in the tab, as a sentence, in the band a failed save uses. */
export function noteEditFailure(key: string, failure: string): void {
  patch(key, { failure });
}

export type SaveOutcome = "saved" | "conflict" | "failed" | "skipped";

/** The library keeps so many dormant drafts (EditStateManager's LRU) that the oldest went. */
const DRAFT_LOST = "The unsaved edits here are gone: only the 100 most recent tabs' drafts are kept.";

/**
 * Writes the draft (Save, cmd+S, the close dialog; `force` is Overwrite) to the session's file,
 * through the daemon: the text is handed in, exactly as it is now, and the daemon saves what it
 * holds over the version it was typed over (Overwrite: over what is there now). Works whether or
 * not the tab is on screen. The returned etag becomes the baseline, so the read that follows sees
 * nothing new. Whatever goes wrong, the draft stays. The tab keeps editing.
 *
 * The daemon records the save on the file's requests to edit it (askSaved), wherever they show.
 * `tell` is one of them, which it answers once the save stood: it ends the request and tells
 * its thread, and `untold` hears why when that thread was not told. The save resolves once the
 * layout shows what it did to the requests.
 */
export async function saveFile(key: string, opts: { force?: boolean; tell?: string; untold?: (why: string) => void } = {}): Promise<SaveOutcome> {
  const s = session(key);
  if (!s?.view || s.busy || !(s.dirty || opts.force === true)) return "skipped";
  const text = textOf(s);
  if (text === null) {
    patch(key, { failure: DRAFT_LOST });
    return "failed";
  }
  const { view } = s;
  const force = opts.force === true;
  clock += 1;
  patch(key, { busy: true, failure: null, readsFrom: clock });
  // The answer is about this document: the session may have let it go meanwhile (a clean tab left the screen).
  const current = () => {
    const now = session(key);
    return now?.stateKey === s.stateKey ? now : null;
  };
  const h = handInOf(s);
  clearTimeout(h.timer);
  h.timer = undefined;
  const ctx = getUiContext();
  let how: { etag?: string; create?: boolean } = {};
  // Whether a refusal came while the text was handed in (another tab is ahead) or from the save itself.
  const step = { handing: true, layout: 0 };
  try {
    // In turn, and the session settled in the same turn: a hand-in of what was typed meanwhile goes after, over the saved version.
    const out = await inTurn(h, async (): Promise<SaveOutcome> => {
      if (text !== h.sent) await handInOver(s.path, view.etag, h, text, ctx);
      step.handing = false;
      // Overwrite: over the version the band told of, or making the file again where nothing was.
      if (force) how = s.onDisk === "" ? { create: true } : { etag: s.onDisk };
      const r = await saveText(ctx, s.path, opts.tell ? { ...how, tell: opts.tell } : how);
      h.etag = null;
      h.sent = null;
      h.lost = [];
      markHeld(heldFile(s), r.unsaved);
      // Saved here, as when a page's tab was switched to this editor: what the page typed does not come back.
      if (!r.unsaved) for (const path of [r.path, s.path]) forgetPageTexts({ path });
      if (r.untold !== undefined) opts.untold?.(r.untold);
      step.layout = r.layoutRevision ?? 0;
      clock += 1;
      const saved = { ...view, text, size: r.size, etag: r.etag, modifiedAtMs: Date.now(), notFound: false };
      const now = current();
      if (!now) {
        patchOf(key, s.sid, { busy: false, readsFrom: clock });
        return "saved";
      }
      // Edits typed while the write ran are still unsaved: they go to the daemon over what was saved.
      const dirty = textOf(now) !== text;
      patch(key, { creating: false, view: saved, dirty, conflict: null, onDisk: r.etag, busy: false, readsFrom: clock });
      if (dirty) handInSoon(key);
      return "saved";
    });
    // Outside the turn, so that a hand-in of what is typed meanwhile does not wait on it.
    if (step.layout > 0) await afterRev(step.layout);
    return out;
  } catch (err) {
    if (!current()) {
      patchOf(key, s.sid, { busy: false });
      return "failed";
    }
    if (isChanged(err) && step.handing) {
      patch(key, { busy: false, behind: true });
      return "failed";
    }
    const found = isChanged(err) ? await conflictOf(s, how) : null;
    if (found !== null) {
      patch(key, { busy: false, conflict: found.conflict, onDisk: found.onDisk, readsFrom: clock });
      return "conflict";
    }
    // What the daemon held is not this text (it restarted between the two): the next save hands it in again.
    if (isChanged(err)) h.sent = null;
    patch(key, { busy: false, failure: `Could not save: ${errorMessage(err)}` });
    return "failed";
  }
}

/**
 * Why the daemon would not save: the file is not the version the save was over (changed, or
 * gone), and what is there now; null when it is, and something else was wrong.
 */
async function conflictOf(s: FileEdit, how: { etag?: string; create?: boolean }): Promise<{ conflict: EditConflict; onDisk: string } | null> {
  try {
    const disk = await readFile(s.base, s.path);
    const over = how.create === true || (s.creating && how.etag === undefined) ? "" : (how.etag ?? s.view?.etag ?? "");
    if (foundOf(disk) === over) return null;
    return { conflict: disk.notFound ? "deleted" : "changed", onDisk: foundOf(disk) };
  } catch {
    return null;
  }
}

/**
 * Reads the file again and starts the document over on it. When that cannot be (it went, or
 * it is no longer one to edit), `giveUp` says what happens to the draft.
 */
async function readBack(key: string, giveUp: (s: FileEdit, fresh: FileReadView) => void): Promise<void> {
  const s = session(key);
  if (!s?.view || s.busy) return;
  patch(key, { busy: true });
  try {
    const fresh = await readFile(s.base, s.path);
    const now = session(key);
    if (now?.stateKey !== s.stateKey) patch(key, { busy: false });
    else if (canEdit(fresh)) adopt(key, now, fresh);
    else giveUp(now, fresh);
  } catch (err) {
    nextFocus.delete(key);
    patch(key, { busy: false, failure: `Could not reload: ${errorMessage(err)}` });
    focusEditor(key);
  }
}

/** Reload: the document goes to what is on disk. If there is nothing to take, the draft stays and the tab says why. */
export function reloadDraft(key: string): Promise<void> {
  return readBack(key, (now, fresh) => {
    nextFocus.delete(key);
    if (fresh.notFound) patch(key, { busy: false, conflict: now.creating ? null : "deleted" });
    else patch(key, { busy: false, failure: "Could not reload: the file on disk is no longer text this tab can edit." });
    focusEditor(key);
  });
}

/** Discard: the draft goes, as asked. Against a file that moved on, that means what is on disk now, or leaving edit mode when there is nothing to show. */
export async function discardDraft(key: string): Promise<void> {
  const s = session(key);
  if (!s?.view || s.busy) return;
  if (s.conflict === "deleted") end(key, "release");
  else if (s.conflict) {
    await readBack(key, () => {
      end(key, "release");
    });
  } else if (s.dirty) adopt(key, s, s.view, s.creating);
}

/**
 * The tab's editor went: its tab left the screen, or its document started over. A dirty
 * draft waits in the library for the tab to come back; anything else is contents with no
 * reason to stay. A clean session keeps edit mode without them, and reads when it returns.
 */
export function editorDetached(key: string, stateKey: string): void {
  const s = session(key);
  if (s?.stateKey !== stateKey) {
    forgetDraft(stateKey);
    return;
  }
  editors.delete(key);
  if (s.dirty) {
    void handInNow(key);
    return;
  }
  heldReads.delete(key);
  forgetDraft(stateKey);
  opened.delete(stateKey);
  patch(key, { view: null, seed: "", stateKey: nextStateKey() });
}

/**
 * An editor is about to open on `stateKey`. The first one opens on the seed. Later, a dirty
 * draft should be waiting in the library; if its memory pushed the draft out, the document
 * opens on what the daemon holds of it. With nothing there either, the tab must not pretend:
 * it says so, on the last version it knows.
 */
export function editorOpening(key: string, stateKey: string): void {
  if (!opened.has(stateKey)) {
    opened.add(stateKey);
    return;
  }
  const s = session(key);
  if (s?.stateKey !== stateKey || !s.dirty || !s.view || draftText(stateKey) !== null) return;
  const sent = handIns.get(s.sid)?.sent ?? null;
  opened.delete(stateKey);
  if (sent !== null) {
    patch(key, { seed: sent, stateKey: nextStateKey(), revision: s.revision + 1, dirty: sent !== s.view.text });
    return;
  }
  adopt(key, s, s.view, s.creating);
  patch(key, { failure: DRAFT_LOST });
}

/**
 * The session cmd+S means. The editor with the keyboard, if there is one: group focus moves
 * without it, so the focused group's tab may be another file. Otherwise the focused group's
 * active tab, if it is really on screen: a draft the user cannot see is not saved.
 */
export function focusedEdit(): string | null {
  const focused = editorInUse();
  if (focused !== null) return focused;
  const panelKey = targetOf(useUiStore.getState().selection);
  if (panelKey === null) return null;
  const place = tabPlace(panelKey);
  const tab = place.shown ? shownTab(place) : null;
  const key = tab ? fileEditKey(panelKey, tab.id) : null;
  return key !== null && editors.has(key) ? key : null;
}

/**
 * The Save of a page that saves for itself (cfView.onSave), when no editor of the window's takes
 * cmd+S: the focused pane's tab. A page has one only while it is on screen.
 */
export function pageSaveInFront(): (() => void) | null {
  if (focusedEdit() !== null) return null;
  const { spaces, currentSpaceId, panes } = useLayoutStore.getState();
  const pane = panes[spaces[currentSpaceId]?.focus ?? ""];
  return (pane && pageSaveOf(pane.active)) ?? null;
}

/** Whether cmd+S (file.write without text) would do anything here: the palette lists it only then. */
export function canSaveFile(): boolean {
  return focusedEdit() !== null || pageSaveInFront() !== null;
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
 * A plugin's view of a File tab handed in, saved or dropped the user's unsaved text, as the
 * window's own editor does: the window learns what the daemon holds now, for the tab's dot, the
 * question before a close or a restart, and the app's own viewer, which shows the text when the
 * view goes. One read at a time, and one more for what came while it ran.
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
 * The daemon answers again. After a gap, what did not get there goes now; a new daemon (another
 * pid) holds nothing, so every unsaved text is handed in again, each over the version it was typed
 * over, and a tab that was behind tries again too: the first to get there holds the file's text.
 */
async function rejoin(restarted: boolean): Promise<void> {
  for (const [key, s] of Object.entries(useFileEditStore.getState().sessions)) {
    const h = handIns.get(s.sid);
    // A new daemon holds nothing from before, of what was answered or not.
    if (restarted && h) {
      h.sent = null;
      h.lost = [];
    }
    if (restarted && s.behind) patch(key, { behind: false });
    if (h || s.dirty) void handInNow(key);
  }
  const pages = handInPagesAgain();
  await settled();
  await pages;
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
 * hand-in that the daemon took marks its file as held at once, as the window's own editor's does.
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
    // Refused: a newer text is held, or the page may not hand this file in. It never goes again.
    pageTexts.delete(tabId);
    if (result.code !== "changed") admitted.delete(tabId);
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
      // Refused, as when a newer text is held, which is the file's now. Out of reach, it goes when the daemon answers.
      if (pageTexts.get(tabId) === kept && !PASSING.has(pageFailure(err).code)) pageTexts.delete(tabId);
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
 * (stores/quitFirst.ts): a File tab's that is not handed in yet, is behind another's or could not
 * go, and a page's that the daemon has not taken since it went or restarted. While the daemon is
 * away, every one of them, as it may have restarted.
 */
export function windowOnlyTexts(): WindowOnlyText[] {
  const { status, health } = useHealthStore.getState();
  const away = status !== "ok";
  const out: WindowOnlyText[] = [];
  for (const s of Object.values(useFileEditStore.getState().sessions)) {
    if (!s.dirty) continue;
    const h = handIns.get(s.sid);
    if (away || s.behind || !h || h.timer !== undefined || h.pending > 0 || h.failed !== null || h.etag === null) out.push({ tabId: s.tabId, path: s.path });
  }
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
 * Keeps the daemon's copy of the window's unsaved text current: the files it holds, read once
 * and again whenever the window comes back or the daemon does; every text handed in when the
 * window hides or goes, and again after the daemon restarted under it. Returns the stop.
 */
export function startUnsavedSync(): () => void {
  let pid = useHealthStore.getState().health?.pid ?? null;
  void refreshHeld();
  const unsubscribe = useHealthStore.subscribe((h, prev) => {
    if (h.status !== "ok" || !h.health) return;
    const restarted = pid !== null && h.health.pid !== pid;
    pid = h.health.pid;
    if (restarted || prev.status !== "ok") void rejoin(restarted);
  });
  const onVisibility = () => {
    if (document.visibilityState === "hidden") void flushUnsaved();
    else void refreshHeld();
  };
  const onPageHide = () => {
    void flushUnsaved();
  };
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("pagehide", onPageHide);
  return () => {
    unsubscribe();
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("pagehide", onPageHide);
  };
}
