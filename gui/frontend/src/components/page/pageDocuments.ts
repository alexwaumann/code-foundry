/**
 * The window's native page documents (gui/pageview_darwin.m), apart from the components that
 * show them. A plugin's file page costs a process and a few hundred milliseconds to start, so
 * one whose tab has gone waits a moment for the next tab of its group, which gives it another
 * file instead of opening one of its own (reference/views.md in the plugin skill, "When the page
 * is given another target").
 */
import { frameNonce } from "@/lib/bridge";
import { useLayoutStore } from "@/stores/layout";
import { pagePort } from "./pagePort";
import { forget, stands, takenBack } from "./standIn";

export interface PageDocument {
  readonly id: string;
  /** Whether the next tab can have it. Its tab says so once it runs, and not if anything went wrong in it. */
  fit?: boolean;
  /** What it said while no tab had it. */
  readonly missed: Event[];
  /** The window said that it has put an element in full screen, and not yet that it left (NativePage's windowed). */
  fullscreen?: boolean;
  /** The page had the keyboard when its last tab let it go. */
  keyboard?: boolean;
  /**
   * Where it was on screen as its tab let it go, until the end of that task: a page that takes it
   * there in the same commit goes on drawing it, never blocked in between (FamilyCarry).
   */
  leaving?: { paneId: string; tabId: string };
}

/**
 * By tab, the document that drew there last. A document shows its tab's page as it last was while
 * no other drew there since: the same document moving within itself (the Projects tab's views of
 * one plugin). One that another plugin's page drew over in between shows an older page of the tab.
 */
const drewLast = new Map<string, string>();

/** The document with id has drawn in tab tabId. */
export function drewIn(tabId: string, id: string): void {
  drewLast.set(tabId, id);
}

/** Whether the document with id was the last to draw in tab tabId. */
export function drewLastIn(tabId: string, id: string): boolean {
  return tabId !== "" && drewLast.get(tabId) === id;
}

/** How long one waits. The next tab asks the daemon for its file and its values first. */
const WAIT_MS = 2000;

/**
 * A document left by a move to another plugin's view of its family in the same tab (the Projects
 * tab): it waits as long as the window's page cache keeps a hidden page, so that a move back is
 * warm, but only one per tab and family once the next page is in (keepOne), and never past its
 * tab. One plugin drawing every view of the tab has one document then, several at most two.
 */
export interface Keep {
  tabId: string;
  family: string;
  ms: number;
}

interface Waiting {
  group: string;
  doc: PageDocument;
  keep?: Keep | undefined;
  /** Ends the wait, with the document still there. */
  end: () => void;
}
let waiting: Waiting[] = [];

function tell(doc: PageDocument, packet: object) {
  pagePort()?.postMessage({ ...packet, id: doc.id });
}

export function newDocument(): PageDocument {
  return { id: frameNonce(), missed: [] };
}

export function closeDocument(doc: PageDocument) {
  forget(doc.id);
  for (const [tab, id] of drewLast) if (id === doc.id) drewLast.delete(tab);
  tell(doc, { type: "close" });
}

/** Whether a tab that is done with its document leaves it for the next tab of the group. */
export function leavesFor(group: string | undefined, doc: PageDocument): group is string {
  return !!group && !!doc.fit;
}

/**
 * A tab is done with its document. No one can act in it from now, and it is out of sight at once,
 * unless it stands in for the page that takes its place (standIn.ts).
 */
export function leaveDocument(group: string | undefined, doc: PageDocument, keep?: Keep) {
  if (!leavesFor(group, doc)) {
    closeDocument(doc);
    return;
  }
  if (!stands(doc.id) && !doc.leaving) hideDocument(doc);
  const hear = (event: Event) => {
    if ((event as CustomEvent<{ id: string } | undefined>).detail?.id === doc.id) doc.missed.push(event);
  };
  const close = () => {
    entry.end();
    closeDocument(doc);
  };
  const timer = setTimeout(close, keep?.ms ?? WAIT_MS);
  const untab = keep ? useLayoutStore.subscribe((s) => { if (!Object.hasOwn(s.tabs, keep.tabId)) close(); }) : undefined;
  window.addEventListener("cf-page-view", hear);
  window.addEventListener("pagehide", close);
  const entry: Waiting = {
    group, doc, keep,
    end() {
      clearTimeout(timer);
      untab?.();
      window.removeEventListener("cf-page-view", hear);
      window.removeEventListener("pagehide", close);
      waiting = waiting.filter((w) => w !== entry);
    },
  };
  waiting.push(entry);
}

/** Out of sight, and no one can act in it. */
export function hideDocument(doc: PageDocument) {
  tell(doc, { type: "layout", x: 0, y: 0, w: 0, h: 0, blocked: true, exclude: [] });
}

/** Whether the document waits for the next tab of its group, which no tab has taken yet. */
export function waits(doc: PageDocument): boolean {
  return waiting.some((w) => w.doc === doc);
}

/**
 * A page of the family has its document in tab tabId: of those that wait for the tab, the one left
 * last stays (a move back to it is warm), and the others go. Not as one leaves: the page that comes
 * may be the one whose document waits, and it opens only once its view is there.
 */
export function keepOne(tabId: string, family: string) {
  const kept = waiting.filter((w) => w.keep?.tabId === tabId && w.keep.family === family);
  for (const w of kept.slice(0, -1)) {
    w.end();
    closeDocument(w.doc);
  }
}

/** The document that a tab of the group left last, if one waits. */
export function takeDocument(group: string): PageDocument | undefined {
  const entry = waiting.filter((w) => w.group === group).at(-1);
  entry?.end();
  if (entry) takenBack(entry.doc.id);
  return entry?.doc;
}
