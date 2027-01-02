/**
 * The page that a pane showed stands in for the one that takes its place there, until that one
 * has drawn or STAND_MS have passed, so that the pane does not show empty in between: another tab
 * of the pane whose page is not drawn yet, or the same tab with another target (a gallery opened
 * again with other images). It stays drawn and inert, blocked as a page under a dialog is: no
 * click or key, out of the accessibility tree, and what it says is not present (NativePage). The
 * new page is held invisible meanwhile (`held`: alpha 0 in the window), so that neither view has
 * to move above the other. After the limit the new page shows as it did before (with its cover
 * while it draws): the last tab's content under the new tab's name is right for a few frames only.
 *
 * Only in the same pane at the same place, and only while a page comes there: not for a tab the
 * app draws itself, a pane out of sight (another space), or a tab closed for good, whose page goes
 * as it always has.
 *
 * A move between the views of one family in the same tab (the Projects tab's overview and pages,
 * drawn by two plugins) stands up to FAMILY_STAND_MS: the tab's name does not change, so the last
 * view is right for longer, and a cold page of another plugin (about 200 ms) never shows the pane
 * empty.
 */
import { pagePort } from "./pagePort";
import { findTab } from "@/shell/host";
import { useLayoutStore } from "@/stores/layout";

export const STAND_MS = 150;
export const FAMILY_STAND_MS = 500;

/** Whether tab tabId is still the one that pane paneId shows: a page of it left for another of the same tab. */
export function stillShown(paneId: string, tabId: string): boolean {
  return useLayoutStore.getState().panes[paneId]?.active === tabId;
}

export type Box = { x: number; y: number; w: number; h: number };

interface Standing {
  id: string;
  tabId: string;
  box: Box;
  /** A tab of the pane took its document back (pageDocuments): it is that tab's to show then. */
  taken: boolean;
  /** When the first page of a run of changes in the pane left: the limit counts from then. */
  since: number;
  end: (hide: boolean) => void;
}

/** By pane id. */
const standing = new Map<string, Standing>();
const ended = new Set<(paneId: string) => void>();

/** What says that a page comes to the pane: one being drawn, or a plugin's view opening. */
const coming = "[data-native-page], [data-page-opening]";

function paneOf(paneId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`section[data-pane-id="${CSS.escape(paneId)}"]`);
}

const same = (a: Box, b: Box) => Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1 && Math.abs(a.w - b.w) < 1 && Math.abs(a.h - b.h) < 1;

/**
 * The page with document id, on screen at box in tab tabId of the pane, leaves the screen. It
 * stands in when it may, and says so; else the caller hides it as before. `family`: it leaves for
 * another view of its family, which stands longer if that comes to the same tab.
 */
export function standIn(paneId: string, tabId: string, id: string, box: Box, family = false): boolean {
  const pane = paneOf(paneId);
  const port = pagePort();
  if (!port || !pane || box.w <= 0 || box.h <= 0 || pane.getClientRects().length === 0 || !findTab("current", tabId)) return false;
  const before = standing.get(paneId);
  before?.end(true);
  // Tab after tab in quick succession: no page stands longer than the limit from the first change.
  const since = before?.since ?? performance.now();
  const left = (family && stillShown(paneId, tabId) ? FAMILY_STAND_MS : STAND_MS) - (performance.now() - since);
  if (left <= 0) return false;
  port.postMessage({ type: "layout", id, ...box, blocked: true, exclude: [] });
  // The hole in the pane that the page shows through (nativePage.css), while no page of its own
  // makes one there.
  const panel = pane.getBoundingClientRect();
  const top = box.y - panel.y - pane.clientTop;
  pane.style.setProperty("--page-standing-top", String(top) + "px");
  pane.style.setProperty("--page-standing-bottom", String(top + box.h) + "px");
  pane.setAttribute("data-page-standing", "");
  const entry: Standing = {
    id, tabId, box, taken: false, since,
    end(hide) {
      if (standing.get(paneId) !== entry) return;
      clearTimeout(timer);
      standing.delete(paneId);
      pane.removeAttribute("data-page-standing");
      pane.style.removeProperty("--page-standing-top");
      pane.style.removeProperty("--page-standing-bottom");
      if (hide && !entry.taken) pagePort()?.postMessage({ type: "layout", id, x: 0, y: 0, w: 0, h: 0, blocked: true, exclude: [] });
      for (const f of ended) f(paneId);
    },
  };
  const timer = setTimeout(() => { entry.end(true); }, left);
  standing.set(paneId, entry);
  // Once the tab has rendered with what takes the page's place: none, or one drawn already.
  queueMicrotask(() => {
    if (!pane.isConnected || !pane.querySelector(coming) || pane.querySelector('[data-native-page="ready"]')) entry.end(true);
  });
  return true;
}

/**
 * Whether the page with document id, about to be laid out at box in the pane while it has not
 * drawn, is held invisible behind the one that stands in. Another place ends the stand-in, and
 * so does the standing page's own tab laying it out again (back within the limit, a dialog over
 * it): it is that tab's page on screen then, not to be hidden when the limit comes.
 */
export function heldBehind(paneId: string, id: string, box: Box): boolean {
  const s = standing.get(paneId);
  if (!s) return false;
  if (s.id === id) {
    if (box.w > 0 && box.h > 0) s.end(false);
    return false;
  }
  if (box.w > 0 && box.h > 0 && !same(s.box, box)) {
    s.end(true);
    return false;
  }
  return box.w > 0 && box.h > 0;
}

/** The page with document id has drawn in the pane: what stood in for it goes. */
export function drawnIn(paneId: string, id: string): void {
  const s = standing.get(paneId);
  if (s) s.end(s.id !== id);
}

/** A tab took the document that stands in (pageDocuments.takeDocument): it is that tab's to show. */
export function takenBack(id: string): void {
  for (const s of standing.values()) if (s.id === id) s.taken = true;
}

/** Whether the document stands in for the page that comes to tab tabId of the pane, where it was. */
export function standsIn(id: string, paneId: string, tabId: string): boolean {
  const s = standing.get(paneId);
  return s?.id === id && s.tabId === tabId;
}

/** Whether the document stands in: then it stays where it is until that ends. */
export function stands(id: string): boolean {
  return [...standing.values()].some((s) => s.id === id);
}

/** The document is closed, or what drew it is gone (the plugin stopped, its trust ended): it stands in no more. */
export function forget(id: string): void {
  for (const s of standing.values()) if (s.id === id) s.end(true);
}

/**
 * The tab that kept the standing document behind it lets it go. It stands on only if a tab of the
 * pane takes it in the same commit (the cache handing it on); else it goes at once.
 */
export function letGo(id: string): void {
  queueMicrotask(() => {
    for (const s of standing.values()) if (s.id === id && !s.taken) s.end(true);
  });
}

/** A page of the pane failed or misses a file: nothing stands in front of it, nor holds it unseen. */
export function failedIn(paneId: string, id: string): void {
  forget(id);
  standing.get(paneId)?.end(true);
}

/** Tells when a stand-in in a pane has gone, for a page held behind it to show. */
export function onStandInEnded(f: (paneId: string) => void): () => void {
  ended.add(f);
  return () => { ended.delete(f); };
}
