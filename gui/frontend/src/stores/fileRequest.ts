/**
 * A thread's request that the user edit a file (file.open --edit) lives in the File tab's params,
 * so it waits for a tab that is not on screen and survives a reload; dropping them finishes it for
 * good. The tab's page shows it and answers it (Save and tell); what the thread hears is one
 * ordinary message from the user, saying the file was saved, which the daemon sends as part of the
 * save (internal/command commands_file_ask.go).
 *
 * What the window asks itself is about the unsaved text of a File tab's file, which the daemon
 * holds (stores/fileEdit.ts): before the tab closes, and before something the user does ends it
 * for good (stores/fileEditGuards.ts). Save writes that text, Save and tell while a request
 * stands; Discard drops it; Keep editing keeps the tab.
 */
import type { LayoutTabView } from "@/api/layout";
import { errorMessage } from "@/api/stream";
import { dropText, listUnsaved, saveText } from "@/api/unsaved";
import { fileName } from "@/lib/filePath";
import { notify } from "@/lib/notify";
import { plainName } from "@/lib/plainText";
import { fileOfTab, fileTab, type FileAsk } from "@/surfaces/fileTarget";
import { ask } from "./confirm";
import { fileEditKey, fileEditKeyOfTab, forgetPageTexts, heldChanged, isHeld, pageSaveInFront, shownBy } from "./fileEdit";
import { afterRev } from "@/shell/commands";
import { activateTab, type Tab } from "@/shell/host";
import { getUiContext } from "./context";
import { holdFailedNotice } from "./failedNotice";
import { useLayoutStore } from "./layout";
import { useThreadsStore } from "./threads";

/** Who asked, as a sentence's subject. The name is model-settable, so it is quoted and cleaned. */
export function askerLabel(name: string | undefined, unnamed = "A thread"): string {
  const shown = plainName(name ?? "");
  return shown ? `Thread "${shown}"` : unnamed;
}

/** The most of a failure a toast says: a removed thread's answer holds its name. */
const MAX_WHY = 200;

/**
 * cmd+S, file.write without text, in this window: the page in front that saves for itself
 * (cfView.onSave). With nothing to save, nothing happens; the command is still handled.
 */
export function presentFileSave(): boolean {
  pageSaveInFront()?.();
  return true;
}

/** What every question about a held file says: whatever ends it, the question is the same. */
const END_LOSES = "This closes the file for good. Unsaved text is lost unless you save it.";

/**
 * Asked before a File tab closes (SurfaceSpec.beforeClose): one whose file has unsaved text in the
 * daemon asks Save, Discard or Keep editing about that text (askEndHeld), unless another tab shows
 * the file, which keeps it. A save that does not go through keeps the tab, on screen, and says why.
 */
export function confirmCloseFile(panelKey: string, tab: Tab): true | Promise<boolean> {
  const key = fileEditKey(panelKey, tab.id);
  const open = Object.values(useLayoutStore.getState().tabs).find((t) => fileEditKeyOfTab(t) === key);
  const held = open && heldTabOf(open, true);
  if (!held || shownBy(held.path, (k) => k === key)) return true;
  return (async () => {
    const drops: HeldDrop[] = [];
    if (!(await askEndHeld(held, { title: tab.title, message: END_LOSES }, (k) => k === key, drops))) return false;
    void dropHeld(drops, false);
    return true;
  })();
}

/**
 * Asked before something the user does ends the unsaved text of File tabs for good (archiving or
 * removing their thread, removing a space, restarting the app: stores/fileEditGuards.ts), one file
 * at a time: Save, Discard or Keep editing. `held`: the tabs whose file's text the daemon holds
 * (heldTabs); `ends` says which File tabs the same question ends (by their keys). Resolves true
 * when every one was saved or discarded; false at the first Keep editing or failed save, and then
 * nothing is to happen. What the user discards goes only once every file has its answer, so a later
 * Keep editing keeps it. `now`: it goes before the call resolves, not once its tab has gone.
 */
export async function confirmEndHeld(held: readonly HeldTab[], ends: (key: string) => boolean, now = false): Promise<boolean> {
  const opts = { title: "", message: END_LOSES };
  const drops: HeldDrop[] = [];
  for (const h of held) {
    if (!(await askEndHeld(h, opts, ends, drops))) return false;
  }
  const dropped = dropHeld(drops, now);
  if (now) await dropped;
  return true;
}

/**
 * A File tab, open or put away with its thread, whose file has unsaved text that the daemon holds.
 * Its question is about that text where it is: nothing of it is read into the window.
 */
export interface HeldTab {
  /** Its key (fileEditKeyOfTab). */
  key: string;
  panelKey: string;
  /** Its id in the layout while it is open; "" put away. */
  tabId: string;
  /** The file, absolute, as the tab names it. */
  path: string;
  ask: FileAsk | null;
}

/** Such a tab, of a tab in the layout (`open`) or one put away with its thread; null for any other. */
function heldTabOf(tab: Pick<LayoutTabView, "id" | "kind" | "thread" | "params">, open: boolean): HeldTab | null {
  const key = fileEditKeyOfTab(tab);
  const target = fileOfTab(tab);
  if (key === null || !target) return null;
  const path = fileTab(target).params.path ?? "";
  return isHeld(path) ? { key, panelKey: tab.thread ? `thread:${tab.thread}` : "", tabId: open ? tab.id : "", path, ask: target.ask ?? null } : null;
}

/**
 * The held tabs that `goes` takes, open (with their pane) or put away with their thread, each file
 * once: not one whose file a tab that `ends` does not end (by its key) shows, which keeps its text.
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
  const answer = await ask(
    {
      title: `Save changes to ${fileName(h.path) || opts.title}?`,
      text: opts.message,
      buttons: [
        { id: "discard", label: "Discard", destructive: true },
        { id: "save", label: h.ask ? "Save and tell thread" : "Save" },
      ],
      cancelLabel: "Keep editing",
      position: "center",
    },
    { plainText: true },
  );
  if (answer.status === "cancelled") return false;
  if (answer.data.button === "discard") {
    if (!shownBy(h.path, ends)) await noteDrop(h, drops);
    return true;
  }
  return saveHeld(h);
}

/**
 * Save, or Save and tell, of the daemon's text. One that fails (the file changed on disk under
 * the text, the daemon out of reach) keeps the tab, in front while it is open, and says why in
 * a toast: the page that draws the tab knows nothing of the window's save. A thread not told is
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
