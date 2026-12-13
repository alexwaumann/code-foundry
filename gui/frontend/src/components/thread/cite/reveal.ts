import { CITE_EDGE, CITE_REST, locateQuote, type CitationBody, type CitePin } from "@/lib/citation";
import { getTimeline } from "@/stores/cite";
import { messageFoldKey, setRowExpanded, useThreadStore } from "@/stores/thread";
import { foldHides } from "../foldDom";
import { lineRects, plainText, quoteItemSelector, type PlainText } from "./citeDom";

/** Hidden panels stay in the citation text so offsets survive tab changes and remounts. */
export function revealVisualText(root: Element, node: Node) {
  if (!root.hasAttribute("data-reply-visual")) return;
  for (let el = node instanceof HTMLElement ? node : node.parentElement; el && el !== root; el = el.parentElement) {
    if (el instanceof HTMLDetailsElement) el.open = true;
    if (el.hidden && el.hasAttribute("data-tab") && el.parentElement) {
      const panels = Array.from(el.parentElement.querySelectorAll(":scope > [data-tab]"));
      el.parentElement.querySelectorAll<HTMLButtonElement>(":scope > .visual-switch > button")[panels.indexOf(el)]?.click();
    }
  }
}

/** The next animation frame. */
export function frame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      resolve();
    });
  });
}

/** The top of the composer (or the agents strip on it) in a thread body: what the timeline's visible part ends at. */
export function dockTop(pane: HTMLElement): number {
  const dock = pane.querySelector(".dock");
  const tops = dock ? Array.from(dock.children, (c) => c.getBoundingClientRect()).filter((r) => r.height > 0).map((r) => r.top) : [];
  return tops.length > 0 ? Math.min(...tops) : pane.getBoundingClientRect().bottom;
}

/**
 * The lowest the comment popover rests at, CITE_REST above what the dock shows: the pill over
 * the composer when there is one, else the composer (the composer row is always there at its
 * height, empty without the pill: dockTop counts it, this does not), or Ember's agents strip.
 */
export function restBottom(pane: HTMLElement): number {
  const dock = pane.querySelector(".dock");
  const tops: number[] = [];
  for (const child of dock ? Array.from(dock.children) : []) {
    const el = child.classList.contains("composer-row") ? child.querySelector('[data-testid="composer-pill"]') : child;
    const r = el?.getBoundingClientRect();
    if (r && r.height > 0) tops.push(r.top);
  }
  return (tops.length > 0 ? Math.min(...tops) : pane.getBoundingClientRect().bottom) - CITE_REST;
}

/**
 * The highest the comment popover rests at, CITE_REST under the thread body's top, or under
 * what rests over the top of the conversation where it would lie over it horizontally: the
 * running-threads line pinned at the top (WorkerPin, its opened lines too) and the find bar.
 */
export function restTop(pane: HTMLElement, left: number, width: number): number {
  let top = pane.getBoundingClientRect().top;
  for (const el of pane.querySelectorAll('[data-testid="thread-workers-pin"][data-pinned], [data-testid="thread-find"]')) {
    const r = el.getBoundingClientRect();
    if (r.height > 0 && r.left < left + width && r.right > left) top = Math.max(top, r.bottom);
  }
  return top + CITE_REST;
}

/**
 * Which edge a quote whose row is not mounted (the virtualizer dropped it, far off screen)
 * is past: its row's place in the list against the list's scroll. Undefined when the
 * thread's timeline does not have the row (its turn folded) or is not there.
 */
export function quoteEdge(threadId: string, itemId: string): CitePin | undefined {
  const tl = getTimeline(threadId);
  if (!tl) return undefined;
  const i = tl.rowKeys().indexOf(itemId);
  const start = i < 0 ? undefined : tl.rowStart(i);
  if (start === undefined) return undefined;
  return start < tl.scroller.scrollTop ? "top" : "bottom";
}

/**
 * A thread body's box less the thread info card laid over its right (ThreadInfoCard, a
 * child of the body): where the cite surfaces may hang. The whole body without the card.
 */
export function paneBox(pane: HTMLElement): DOMRect {
  const box = pane.getBoundingClientRect();
  const card = pane.querySelector(':scope > [data-testid="thread-info"] > [data-testid="thread-info-card"]')?.getBoundingClientRect();
  if (!card || card.left >= box.right) return box;
  return DOMRect.fromRect({ x: box.left, y: box.top, width: Math.max(0, card.left - box.left), height: box.height });
}

/** Whether an item is one of the thread's items (Go to source needs it on screen). */
function hasItem(threadId: string, itemId: string): boolean {
  return useThreadStore.getState().logs[threadId]?.byId[itemId] !== undefined;
}

/**
 * The top of the timeline's visible part for lines in `rects`: the list's top, or below the
 * find bar where the bar lies over them (the info card closed or floating: the bar sits
 * over the conversation; beside an inline card it is over the card's column, not the text).
 */
export function visibleTop(pane: HTMLElement, scroller: HTMLElement, rects: readonly DOMRect[]): number {
  const top = scroller.getBoundingClientRect().top;
  const bar = pane.querySelector('[data-testid="thread-find"]')?.getBoundingClientRect();
  if (!bar || bar.height === 0) return top;
  const under = rects.some((r) => r.left < bar.right && r.right > bar.left);
  return under ? Math.max(top, bar.bottom) : top;
}

/** Scrolls the timeline so the quote's lines sit in the middle of its visible part (top-aligned when taller), unless they are in view (the find bar's matches too). */
export function scrollToQuote(threadId: string, pane: HTMLElement, pt: PlainText, at: { start: number; end: number }): void {
  const tl = getTimeline(threadId);
  const rects = lineRects(pt, at.start, at.end);
  const first = rects[0];
  const last = rects[rects.length - 1];
  if (!tl || !first || !last) return;
  const top = visibleTop(pane, tl.scroller, rects) + CITE_EDGE;
  const bottom = dockTop(pane) - CITE_EDGE;
  if (first.top >= top && last.bottom <= bottom) return;
  const height = last.bottom - first.top;
  const want = height > bottom - top ? top : top + (bottom - top - height) / 2;
  tl.unpin();
  tl.scroller.scrollTop += first.top - want;
}

/** Mount a cited answer, including earlier work folded into an Ember or thread row. */
export async function showCitedRow(threadId: string, itemId: string, alive: () => boolean = () => true) {
  if (!hasItem(threadId, itemId)) return null;
  const tl = getTimeline(threadId);
  if (!tl) return null;
  // A thread's folded turn hides its texts before the reply (docs/notes/turn-gutter.md), and
  // Ember's chat folds a turn's earlier texts into a work row: `unfold` opens either.
  if (!tl.showRow(itemId)) {
    if (!tl.unfold?.(itemId)) return null;
    await frame();
    await frame();
    if (!alive() || !tl.showRow(itemId)) return null;
  }
  return tl;
}

export async function expandCitedRow(threadId: string, itemId: string, root: Element, rects: readonly DOMRect[]) {
  if (!foldHides(root, rects)) return;
  setRowExpanded(threadId, messageFoldKey(itemId), true);
  await frame();
  await frame();
}

/**
 * Brings a citation's quote into view in the timeline: opens what folds its text away (a
 * thread's folded turn, for a text before the turn's reply; in Ember's chat, the work row
 * its text folded into), scrolls the row in, waits for it to render, finds the quote (lib/citation locateQuote), opens a long
 * message whose fold hides it (it stays open: the user went there) and scrolls it to the
 * middle. Resolves with
 * the quote's offsets in the answer's plain text, or null when the answer is not in
 * this thread, its row does not render, or the quote is no longer in it.
 */
export async function revealQuote(threadId: string, pane: HTMLElement, cite: CitationBody): Promise<{ start: number; end: number } | null> {
  if (!(await showCitedRow(threadId, cite.itemId))) return null;
  for (let i = 0; i < 60; i++) {
    const root = pane.querySelector(quoteItemSelector(cite.itemId));
    if (root) {
      // The virtualizer measures the rows it just mounted: settle, then place the quote.
      await frame();
      const pt = plainText(root);
      const at = locateQuote(pt.text, cite);
      if (!at) return null;
      if (root.hasAttribute("data-reply-visual")) {
        const first = pt.segments.find(s => s.at + s.node.length > at.start);
        if (first) revealVisualText(root, first.node);
        await frame();
      }
      await expandCitedRow(threadId, cite.itemId, root, lineRects(pt, at.start, at.end));
      scrollToQuote(threadId, pane, pt, at);
      await frame();
      scrollToQuote(threadId, pane, plainText(pane.querySelector(quoteItemSelector(cite.itemId)) ?? root), at);
      return at;
    }
    await frame();
  }
  return null;
}
