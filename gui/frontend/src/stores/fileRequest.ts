/**
 * A thread's request that the user edit a file (file.open --edit). The request lives in
 * the File tab's params, so it waits for a tab that is not on screen and survives a reload;
 * dropping them finishes it for good.
 *
 * What the thread hears is one ordinary message from the user, saying the file was saved: it
 * carries the path as the user sees it and nothing from the file. The daemon sends it, as part
 * of the save (internal/command commands_file_ask.go), after a write that stood, never before
 * and never after one that failed or conflicted; a send that fails leaves the save standing and
 * says so. Every save of the file, from whichever tab or window, is recorded on its requests
 * (askSaved), so the band that shows one can tell of a save made elsewhere.
 *
 * While a tab has a request, Save and tell is what cmd+S, the palette's Save File and the
 * close dialog's Save do. Row two's Save writes and leaves the request up. "Saved" must be
 * true: with no write since the request and nothing to write, there is nothing to tell, and
 * cmd+S does nothing, as anywhere.
 */
import type { LayoutTabView } from "@/api/layout";
import { versionStamp } from "@/api/files";
import { errorMessage } from "@/api/stream";
import { dropText, listUnsaved, saveText } from "@/api/unsaved";
import { fileName } from "@/lib/filePath";
import { notify } from "@/lib/notify";
import { tildify } from "@/lib/path";
import { plainLine, plainName, plainPath } from "@/lib/plainText";
import { ASK_PARAMS, fileOfTab, fileTab, withoutParams, type FileAsk } from "@/surfaces/fileTarget";
import { requestChoice } from "./confirm";
import { discardEdit, fileEditKey, fileEditKeyOfTab, fileEditOf, focusEditor, focusedEdit, forgetPageTexts, heldChanged, isHeld, noteEditFailure, pageSaveInFront, returnFromPalette, saveFile, shownBy, type FileEdit, type FileWhere, type SaveOutcome } from "./fileEdit";
import { afterRev } from "@/shell/commands";
import { activateTab, findTab, setTabParams, type Tab } from "@/shell/host";
import { getUiContext } from "./context";
import { holdFailedNotice } from "./failedNotice";
import { useLayoutStore } from "./layout";
import { useThreadsStore } from "./threads";

function tabOf(s: FileEdit): Tab | undefined {
  return findTab(s.panelKey, s.tabId);
}

/** The request standing on a session's tab; null without one. */
function askOf(s: FileEdit | undefined): FileAsk | null {
  const tab = s && tabOf(s);
  return (tab && fileOfTab(tab)?.ask) ?? null;
}

/**
 * Whether Save and tell can run now: something to write, or what is on disk being a write of
 * ours since the request (row two's Save, Overwrite), which only needs telling. The version
 * is compared, so a document that started over on anyone else's, a file that went and one
 * that came back all count for nothing. A conflict is settled first.
 */
export function canTell(s: FileEdit, ask: FileAsk): boolean {
  if (s.view === null || s.busy || s.conflict !== null) return false;
  return s.dirty || (!s.creating && ask.saved === versionStamp(s.view));
}

/** Who asked, as a sentence's subject. The name is model-settable, so it is quoted and cleaned. */
export function askerLabel(name: string | undefined, unnamed = "A thread"): string {
  const shown = plainName(name ?? "");
  return shown ? `Thread "${shown}"` : unnamed;
}

/**
 * What the user should know about where this file really is, as facts: where a save lands
 * when a link leads elsewhere, and who else can read it. Neither is a refusal. A link's target
 * is anyone's text: it is cleaned and cut like a note, and said to be if cleaning changed it.
 */
export function fileFacts(file: FileWhere): string[] {
  const facts: string[] = [];
  if (file.realPath && file.realPath !== file.path) {
    const real = tildify(file.realPath);
    facts.push(`This path is a link: the file is really ${plainPath(real)}${plainLine(real) === real ? "" : " (its name has characters not shown here)"}.`);
  }
  const group = (file.mode & 0o040) !== 0;
  const others = (file.mode & 0o004) !== 0;
  if (group || others) facts.push(`${group && others ? "Group and others" : group ? "Group" : "Others"} can read this file (${file.mode.toString(8).padStart(4, "0")}).`);
  return facts;
}

/**
 * The request is over, unless a newer one took its place while a write was out. Decided on the
 * tab's newest params, those of an update still on its way included (the seam's queue): a newer
 * request sent but not yet landed stands.
 */
function finish(s: FileEdit, ask: FileAsk): void {
  if (askOf(s)?.id !== ask.id) return;
  const end = withoutParams(ASK_PARAMS);
  setTabParams(s.panelKey, s.tabId, (now) => (now.askId === ask.id ? end(now) : now));
}

/** "saved" and told; "untold" when the write stood and the thread did not hear; otherwise the write's outcome and nothing was sent. */
export type TellOutcome = SaveOutcome | "untold";

/** Sessions whose Save and tell is on its way: a second press does nothing. */
const telling = new Set<string>();

/**
 * Writes the draft, and the daemon tells the thread once the write stood, ending the request
 * first, so nothing can send twice. With nothing to write, the save that is on disk since the
 * request is told of.
 */
export async function saveAndTell(key: string): Promise<TellOutcome> {
  const s = fileEditOf(key);
  const ask = askOf(s);
  if (!s || !ask || !canTell(s, ask) || telling.has(key)) return "skipped";
  telling.add(key);
  // The message being sent supersedes a failed prompt the thread's composer offers again.
  const release = holdFailedNotice(ask.thread);
  const told = { why: null as string | null };
  try {
    const untold = (why: string) => {
      told.why = why;
    };
    const written = s.dirty ? await saveFile(key, { tell: ask.id, untold }) : await tellSaved(s, ask, untold);
    if (written !== "saved" || told.why !== null) release();
    if (written !== "saved") return written;
    if (told.why === null) return "saved";
    noteEditFailure(key, `Saved, but ${askerLabel(useThreadsStore.getState().byId[ask.thread]?.name, "the thread")} was not told: ${plainName(told.why, MAX_WHY)}`);
    return "untold";
  } finally {
    telling.delete(key);
  }
}

/** The most of a failure the band says: a removed thread's answer holds its name. */
const MAX_WHY = 200;

/** Save and tell with nothing to write: the daemon tells while the file is still what the user's save since the request left. */
async function tellSaved(s: FileEdit, ask: FileAsk, untold: (why: string) => void): Promise<SaveOutcome> {
  try {
    const r = await saveText(getUiContext(), s.path, { tell: ask.id, saved: true });
    if (r.untold !== undefined) untold(r.untold);
    if (r.layoutRevision) await afterRev(r.layoutRevision);
  } catch (err) {
    untold(errorMessage(err));
  }
  return "saved";
}

/** Dismiss: the request is over and nothing is sent. Editing goes on. */
export function dismissAsk(key: string): void {
  const s = fileEditOf(key);
  const ask = askOf(s);
  if (s && ask) finish(s, ask);
}

/** What saving means for this tab: with a request standing, Save and tell. */
function saveTab(key: string): Promise<TellOutcome> {
  return askOf(fileEditOf(key)) ? saveAndTell(key) : saveFile(key);
}

/**
 * cmd+S, file.write without text, in this window: the window's editor, or else a page in front that saves
 * for itself (cfView.onSave). With nothing to save, nothing happens; the command is still handled.
 */
export function presentFileSave(): boolean {
  const key = focusedEdit();
  if (key === null) {
    pageSaveInFront()?.();
    return true;
  }
  void saveTab(key);
  returnFromPalette(key);
  return true;
}

const CLOSE_LOSES = "Unsaved edits are lost if you discard them.";

/**
 * Asked before a File tab closes (SurfaceSpec.beforeClose): a dirty one asks Save, Discard
 * or Keep editing. A save that does not go through keeps the tab, on screen, showing why.
 * Discard throws the edits away now: a closed tab's dirty session would otherwise wait for the
 * file to come back (stores/fileEdit.ts prune). A tab with no session whose file has unsaved text
 * in the daemon asks the same about that text (askEndHeld), unless another tab shows the file,
 * which keeps it.
 */
export function confirmCloseFile(panelKey: string, tab: Tab): true | Promise<boolean> {
  const key = fileEditKey(panelKey, tab.id);
  const s = fileEditOf(key);
  if (s?.dirty) return askEnd(key, s, { title: tab.title, message: CLOSE_LOSES });
  const open = s ? undefined : Object.values(useLayoutStore.getState().tabs).find((t) => fileEditKeyOfTab(t) === key);
  const held = open && heldTabOf(open, true);
  if (!held || shownBy(held.path, (k) => k === key)) return true;
  return (async () => {
    const drops: HeldDrop[] = [];
    if (!(await askEndHeld(held, { title: tab.title, message: CLOSE_LOSES }, (k) => k === key, drops))) return false;
    void dropHeld(drops, false);
    return true;
  })();
}

/**
 * Asked before something the user does ends dirty edit sessions for good (archiving or
 * removing their thread, removing a space, restarting the app: stores/fileEditGuards.ts), one file at a time: Save, Discard or
 * Keep editing. Resolves true when every one was saved or discarded; false at the first Keep
 * editing or failed save, and then nothing is to happen. `why` says what ends them. `held`: tabs
 * whose file's text only the daemon holds (heldTabs), asked the same after the sessions; what
 * the user discards of theirs goes only once every file has its answer, so a later Keep editing
 * keeps it. `now`: that text goes before the call resolves (a restart), not once its tab has gone.
 */
export async function confirmEndEdits(keys: readonly string[], why: string, ends: (key: string) => boolean = (key) => keys.includes(key), held: readonly HeldTab[] = [], now = false): Promise<boolean> {
  const opts = { title: "", message: `${why} Unsaved edits are lost if you discard them.` };
  for (const key of keys) {
    const s = fileEditOf(key);
    if (!s?.dirty) continue;
    if (!(await askEnd(key, s, opts, ends))) return false;
  }
  const drops: HeldDrop[] = [];
  for (const h of held) {
    if (!(await askEndHeld(h, opts, ends, drops))) return false;
  }
  const dropped = dropHeld(drops, now);
  if (now) await dropped;
  return true;
}

/**
 * A File tab, open or put away with its thread, whose file has unsaved text that only the daemon
 * holds: no session of this window's has it, as a plugin's view typed it, or the window reloaded
 * since. Its question is about that text where it is: nothing of it is read into the window, so
 * no part of a file, nor a binary one, becomes what an edit starts from, and no editor of the
 * window's takes the tab.
 */
export interface HeldTab {
  /** Its session key, which no session has. */
  key: string;
  panelKey: string;
  /** Its id in the layout while it is open; "" put away. */
  tabId: string;
  /** The file, absolute, as the tab names it. */
  path: string;
  ask: FileAsk | null;
}

/** Such a tab, of a tab in the layout (`open`) or one put away with its thread; null for any other. */
export function heldTabOf(tab: Pick<LayoutTabView, "id" | "kind" | "thread" | "params">, open: boolean): HeldTab | null {
  const key = fileEditKeyOfTab(tab);
  const target = fileOfTab(tab);
  if (key === null || !target || fileEditOf(key)) return null;
  const path = fileTab(target).params.path ?? "";
  return isHeld(path) ? { key, panelKey: tab.thread ? `thread:${tab.thread}` : "", tabId: open ? tab.id : "", path, ask: target.ask ?? null } : null;
}

/**
 * The held tabs that `goes` takes, open (with their pane) or put away with their thread, each file
 * once: not one whose file a tab that `ends` does not end (by its session key) shows, which keeps
 * its text.
 */
export function heldTabs(goes: (tab: LayoutTabView & { paneId?: string }) => boolean, ends: (key: string) => boolean): HeldTab[] {
  const l = useLayoutStore.getState();
  const open = Object.values(l.tabs).filter(goes).map((t) => heldTabOf(t, true));
  const away = Object.values(l.threads).flatMap((t) => t.remembered.map((r) => r.tab)).filter(goes).map((t) => heldTabOf(t, false));
  const byPath = new Map<string, HeldTab>();
  for (const h of [...open, ...away]) if (h && !byPath.has(h.path) && !shownBy(h.path, ends)) byPath.set(h.path, h);
  return [...byPath.values()];
}

/**
 * The Save, Discard, Keep editing question about the daemon's text of a held tab; true once it may
 * end. Save writes that text over the version it was typed over (file.write without text), and
 * tells the thread while a request stands. Discard notes that text in `drops` for dropHeld, unless
 * a tab that `ends` does not end shows the file.
 */
async function askEndHeld(h: HeldTab, opts: { title: string; message: string }, ends: (key: string) => boolean, drops: HeldDrop[]): Promise<boolean> {
  const answer = await requestChoice({
    title: `Save changes to ${fileName(h.path) || opts.title}?`,
    message: opts.message,
    confirmLabel: h.ask ? "Save and tell thread" : "Save",
    alternateLabel: "Discard",
    cancelLabel: "Keep editing",
    centered: true,
  });
  if (answer === "cancel") return false;
  if (answer === "alternate") {
    if (!shownBy(h.path, ends)) await noteDrop(h, drops);
    return true;
  }
  return saveHeld(h);
}

/**
 * Save, or Save and tell, of the daemon's text. One that fails (the file changed on disk under
 * the text, the daemon out of reach) keeps the tab, in front while it is open, and says why in
 * a toast: a page that draws the tab knows nothing of the window's save. A thread not told is
 * said the same way, and the tab goes, as the save stood.
 */
async function saveHeld(h: HeldTab): Promise<boolean> {
  const name = fileName(h.path);
  const release = h.ask ? holdFailedNotice(h.ask.thread) : () => {};
  try {
    const r = await saveText(getUiContext(), h.path, h.ask ? { tell: h.ask.id } : {});
    forgetPageTexts({ path: h.path });
    if (r.untold !== undefined) {
      release();
      notify({ level: "warning", title: `Saved ${name}`, description: `${askerLabel(useThreadsStore.getState().byId[h.ask?.thread ?? ""]?.name, "The thread")} was not told: ${plainName(r.untold, MAX_WHY)}` });
    }
    if (r.layoutRevision) await afterRev(r.layoutRevision);
    return true;
  } catch (err) {
    release();
    notify({ level: "error", title: `Could not save ${name}`, description: errorMessage(err) });
    if (h.tabId) activateTab(h.panelKey, h.tabId);
    return false;
  } finally {
    heldChanged();
  }
}

/** The daemon's text of a held tab that the user discarded, as it was then. */
interface HeldDrop {
  h: HeldTab;
  etag: string;
}

/** Notes the daemon's text of `h` as it is now: text handed in later is not what the user discarded. Out of reach, nothing is noted, and so nothing goes. */
async function noteDrop(h: HeldTab, drops: HeldDrop[]): Promise<void> {
  try {
    const etag = (await listUnsaved(getUiContext())).find((f) => f.path === h.path || f.asked === h.path)?.etag;
    if (etag !== undefined) drops.push({ h, etag });
  } catch {
    // Kept, as said.
  }
}

/**
 * How long an open tab's discarded text waits for the tab to go. Archiving a thread takes its tabs
 * once its process, shells and strays have stopped, which takes up to about 15 s on a busy one
 * (internal/store/thread: CloseTimeout, ShellStopGrace, StrayGrace); a close that failed has said
 * so long before.
 */
const DROP_LAPSE_MS = 20_000;

/**
 * Drops the text the user discarded, once every file of the question has its answer, and only as
 * it was then: text handed in since is kept. A tab put away goes at once, as does each with `now`.
 * An open tab's text goes not before the tab has gone, as a page still on screen hands its text in
 * again when the daemon holds none of it (which is how it comes back from a restart); and not at
 * all when the tab is still there after DROP_LAPSE_MS. Then its close did not go through, and a
 * later close that asks nothing (the thread's model or the CLI archiving it) keeps the text, as it
 * keeps any; the next question asks about it again.
 */
async function dropHeld(drops: readonly HeldDrop[], now: boolean): Promise<void> {
  if (drops.length === 0) return;
  const ctx = getUiContext();
  await Promise.all(
    drops.map(async ({ h, etag }) => {
      try {
        if (!now && h.tabId && !(await tabGone(h.tabId, DROP_LAPSE_MS))) return;
        await dropText(ctx, h.path, etag);
        forgetPageTexts({ path: h.path });
      } catch {
        // Kept: out of reach, or newer text came.
      }
    }),
  );
  heldChanged();
}

/** Resolves true once the layout has no tab `id`; false when it still has it after `ms`. */
function tabGone(id: string, ms: number): Promise<boolean> {
  if (!useLayoutStore.getState().tabs[id]) return Promise.resolve(true);
  return new Promise((resolve) => {
    let stop = () => {};
    const timer = setTimeout(() => {
      stop();
      resolve(false);
    }, ms);
    stop = useLayoutStore.subscribe((l) => {
      if (l.tabs[id]) return;
      stop();
      clearTimeout(timer);
      resolve(true);
    });
  });
}

/**
 * The Save, Discard, Keep editing question about one session; true once it may end. `ends` says
 * which File tabs the same question ends (by their session keys): Discard keeps the daemon's text
 * of the file for any other tab that shows it.
 */
async function askEnd(key: string, s: FileEdit, opts: { title: string; message: string }, ends: (key: string) => boolean = (k) => k === key): Promise<boolean> {
  const answer = await requestChoice({
    title: `Save changes to ${fileName(s.view?.path ?? s.path) || opts.title}?`,
    message: opts.message,
    confirmLabel: askOf(s) ? "Save and tell thread" : "Save",
    alternateLabel: "Discard",
    cancelLabel: "Keep editing",
    centered: true,
  });
  if (answer === "cancel") {
    // After the dialog hands focus back, which it cannot do into a shadow root.
    requestAnimationFrame(() => {
      focusEditor(key);
    });
    return false;
  }
  if (answer === "alternate") {
    discardEdit(key, ends);
    return true;
  }
  if ((await saveTab(key)) === "saved") return true;
  // Shown where it is, with why (a tab put away says so when its file is opened again).
  activateTab(s.panelKey, s.tabId);
  return false;
}
