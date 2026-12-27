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
 */
import { onQuit, quitFront, setQuitAsks } from "@/api/app";
import { tildify } from "@/lib/path";
import { draftsUnwritten, onDraftsUnwritten, saveComposerDrafts } from "@/shell/composerDrafts";
import { flushUnsaved, handInPageTexts, onWindowOnlyTexts, useFileEditStore, windowOnlyTexts } from "./fileEdit";
import { useHealthStore } from "./health";
import { useLayoutStore } from "./layout";
import { HAND_IN_WAIT_MS, anyUnheld, confirmDropUnheld, handInFirst, isUnheld, onUnheldChange } from "./pageUnheld";

/** Whether the window has typed text that only it or a page has, a composer draft not written yet too. */
export function hasOwnText(): boolean {
  return anyUnheld() || windowOnlyTexts().length > 0 || draftsUnwritten();
}

/**
 * Before the window goes: has every text that only it or a page has handed in, waits for them up
 * to HAND_IN_WAIT_MS, then asks about each one still only here, unless `asks` is false (a
 * relaunch, which asked before it or that nobody here asked for). `front` brings the window to the
 * front for the first question. True when the window may go.
 */
export async function beforeQuit(asks: boolean, front: () => Promise<void> = quitFront): Promise<boolean> {
  const tabs = Object.values(useLayoutStore.getState().tabs).filter((t) => isUnheld(t.id));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((done) => {
    timer = setTimeout(done, HAND_IN_WAIT_MS);
  });
  const [still] = await Promise.all([
    handInFirst(tabs.map((t) => t.id)),
    Promise.race([Promise.all([flushUnsaved(), handInPageTexts()]), late]),
    // After the attachments still being staged, at most as long: then written whatever is left.
    saveComposerDrafts(HAND_IN_WAIT_MS),
  ]);
  clearTimeout(timer);
  if (!asks) return true;
  const layout = useLayoutStore.getState();
  const names = new Map<string, string>();
  for (const t of tabs) if (still.has(t.id)) names.set(t.id, t.name || t.title);
  for (const { tabId, path } of windowOnlyTexts()) {
    const tab = layout.tabs[tabId];
    const key = tab ? tabId : path;
    if (!names.has(key)) names.set(key, tab ? tab.name || tab.title : tildify(path));
  }
  if (names.size === 0) return true;
  await front();
  for (const name of names.values()) if (!(await confirmDropUnheld(name))) return false;
  return true;
}

/** Tells the host whether the window has text of its own, and answers its question before a quit. Returns the stop. */
export function startQuitFirst(): () => void {
  // The host takes each call on a goroutine of its own, so that two on their way may land in
  // either order, and a page's mark goes on, off and on again within a render. So one word is on
  // its way at a time, and once it is answered the window's word as it is then follows.
  let told: boolean | null = null;
  let telling = false;
  let stopped = false;
  const tell = () => {
    if (telling || stopped) return;
    const own = hasOwnText();
    if (own === told) return;
    told = own;
    telling = true;
    void setQuitAsks(own).finally(() => {
      telling = false;
      tell();
    });
  };
  const stops = [onUnheldChange(tell), onWindowOnlyTexts(tell), onDraftsUnwritten(tell), useFileEditStore.subscribe(tell), useHealthStore.subscribe(tell), onQuit((asks) => beforeQuit(asks))];
  tell();
  return () => {
    stopped = true;
    for (const stop of stops) stop();
  };
}
