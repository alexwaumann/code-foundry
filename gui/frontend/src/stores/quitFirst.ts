/**
 * Quitting the app (⌘Q, the menu bar's or the Dock's Quit, closing the window) and loading the
 * window again leave the daemon running with the unsaved text it holds, which a tab of the file
 * finds again: they ask about nothing it holds. What the window or a page has alone goes with
 * them, though: what was typed a moment ago and is not handed in yet, a page's that is behind
 * another tab's newer text, and a page's that the daemon has not taken since it went. So the
 * window tells the host whether it has such text (gui/quit.go), and the host asks it first while
 * it does. Then, as before a close: every page with such text hands it in at once, and so does a
 * File tab of the window's own, the window waits for them up to HAND_IN_WAIT_MS, and asks about
 * each text that is still only here; Keep editing keeps the window. The composer drafts are written
 * then too: a quit runs no pagehide, so the 250 ms after a key would otherwise be lost.
 *
 * A log out, a restart or a shutdown of the Mac ends the daemon too, and the text it holds with it:
 * the window also tells the host whether the daemon holds some, and the host holds such a quit
 * while there is text of either kind. The window hands in as before a quit, then asks once about
 * all that is lost, as before the daemon restarts; Cancel calls the log out off (beforeEnd). What
 * the daemon holds that the window could not read is not taken for nothing: the host holds the log
 * out, and the question says so.
 */
import { onQuit, quitFront, setQuitAsks, type QuitEnds } from "@/api/app";
import { tildify } from "@/lib/path";
import { draftsUnwritten, onDraftsUnwritten, saveComposerDrafts } from "@/shell/composerDrafts";
import { requestConfirm } from "./confirm";
import { flushUnsaved, handInPageTexts, heldFiles, heldKnown, onWindowOnlyTexts, readHeld, useFileEditStore, windowOnlyTexts } from "./fileEdit";
import { useHealthStore } from "./health";
import { useLayoutStore } from "./layout";
import { HAND_IN_WAIT_MS, anyUnheld, confirmDropUnheld, handInFirst, isUnheld, onUnheldChange } from "./pageUnheld";
import { ownFileOfTab } from "./pluginSurfaces";
import { heldNote } from "./unsavedNote";

/** Whether the window has typed text that only it or a page has, a composer draft not written yet too. */
export function hasOwnText(): boolean {
  return anyUnheld() || windowOnlyTexts().length > 0 || draftsUnwritten();
}

/** Resolves after `ms`; the stop clears the timer. */
function after(ms: number): { done: Promise<void>; stop: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  return {
    done,
    stop: () => {
      clearTimeout(timer);
    },
  };
}

/** A text that is still only here: its name in a question, and its file ("" when the window does not know it). */
interface OwnText {
  name: string;
  file: string;
}

/**
 * Has every text that only the window or a page has hand in, and waits for them up to
 * HAND_IN_WAIT_MS. Returns what is still only here: by its tab's id, or by its path when its tab
 * is gone.
 */
async function handInAll(): Promise<Map<string, OwnText>> {
  const tabs = Object.values(useLayoutStore.getState().tabs).filter((t) => isUnheld(t.id));
  const late = after(HAND_IN_WAIT_MS);
  const [still] = await Promise.all([
    handInFirst(tabs.map((t) => t.id)),
    Promise.race([Promise.all([flushUnsaved(), handInPageTexts()]), late.done]),
    // After the attachments still being staged, at most as long: then written whatever is left.
    saveComposerDrafts(HAND_IN_WAIT_MS),
  ]);
  late.stop();
  const layout = useLayoutStore.getState();
  const own = new Map<string, OwnText>();
  for (const t of tabs) if (still.has(t.id)) own.set(t.id, { name: t.name || t.title, file: ownFileOfTab(t.id) });
  for (const { tabId, path } of windowOnlyTexts()) {
    const tab = layout.tabs[tabId];
    const key = tab ? tabId : path;
    if (!own.has(key)) own.set(key, { name: tab ? tab.name || tab.title : tildify(path), file: path });
  }
  return own;
}

/**
 * Before the window goes: has every text that only it or a page has handed in, waits for them up
 * to HAND_IN_WAIT_MS, then asks about each one still only here, unless `asks` is false (a
 * relaunch, which asked before it or that nobody here asked for). `front` brings the window to the
 * front for the first question, and is false when the quit is no longer asked (it went or was
 * called off meanwhile). True when the window may go.
 */
export async function beforeQuit(asks: boolean, front: () => Promise<boolean> = quitFront): Promise<boolean> {
  const own = await handInAll();
  if (!asks || own.size === 0) return true;
  if (!(await front())) return false;
  for (const { name } of own.values()) if (!(await confirmDropUnheld(name))) return false;
  return true;
}

/** The question before what a quit of the Mac's ends. */
const END_QUESTIONS: Record<Exclude<QuitEnds, "">, { title: string; confirmLabel: string }> = {
  logout: { title: "Log out?", confirmLabel: "Log out" },
  restart: { title: "Restart the Mac?", confirmLabel: "Restart" },
  shutdown: { title: "Shut down the Mac?", confirmLabel: "Shut down" },
};

/**
 * Before a log out, a restart or a shutdown, which end the daemon too: hands in as before a quit,
 * then asks once about every text that is lost, what is still only here and what the daemon holds,
 * as before the daemon restarts (confirmRestartOverHeld). A list of what the daemon holds that
 * fails or comes late is not taken for nothing held: the question says that it could not be read.
 * `front` brings the window to the front for it, as beforeQuit's does. True when it may go: at
 * once with nothing unsaved; Cancel calls it off.
 */
export async function beforeEnd(ends: Exclude<QuitEnds, "">, front: () => Promise<boolean> = quitFront): Promise<boolean> {
  const own = await handInAll();
  // What was handed in a moment ago is the daemon's now, which the window marked as it answered:
  // what it holds is read again, as long as a hand-in may take.
  const late = after(HAND_IN_WAIT_MS);
  const known = await Promise.race([readHeld(), late.done.then(() => false)]);
  late.stop();
  // A file is named once, by its tab when it has one: a tab's text and an earlier hand-in of it
  // that the daemon holds are one file to lose. The daemon names a file by where its links lead.
  const { held } = useFileEditStore.getState();
  const lost = new Map<string, string>();
  for (const [key, { name, file }] of own) {
    const at = file === "" ? key : (held[file] ?? file);
    if (!lost.has(at)) lost.set(at, name);
  }
  for (const path of heldFiles()) if (!lost.has(path)) lost.set(path, tildify(path));
  if (lost.size === 0 && known) return true;
  if (!(await front())) return false;
  const { title, confirmLabel } = END_QUESTIONS[ends];
  return requestConfirm({ title, message: heldNote([...lost.values()], !known), confirmLabel, initialFocus: "cancel", centered: true });
}

/** Tells the host whether the window has text of its own and whether the daemon holds some, and answers its question before a quit. Returns the stop. */
export function startQuitFirst(): () => void {
  // The host takes each call on a goroutine of its own, so that two on their way may land in
  // either order, and a page's mark goes on, off and on again within a render. So one word is on
  // its way at a time, and once it is answered the window's word as it is then follows.
  let told: string | null = null;
  let telling = false;
  let stopped = false;
  const tell = () => {
    if (telling || stopped) return;
    const own = hasOwnText();
    // Not knowing what the daemon holds is told as holding some: the host holds a log out then.
    const held = heldFiles().length > 0 || !heldKnown();
    const word = `${String(own)} ${String(held)}`;
    if (word === told) return;
    told = word;
    telling = true;
    void setQuitAsks(own, held).finally(() => {
      telling = false;
      tell();
    });
  };
  const stops = [onUnheldChange(tell), onWindowOnlyTexts(tell), onDraftsUnwritten(tell), useFileEditStore.subscribe(tell), useHealthStore.subscribe(tell), onQuit((asks, ends) => (asks && ends !== "" ? beforeEnd(ends) : beforeQuit(asks)))];
  tell();
  return () => {
    stopped = true;
    for (const stop of stops) stop();
  };
}
