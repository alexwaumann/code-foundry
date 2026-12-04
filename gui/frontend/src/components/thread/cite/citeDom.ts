import { findItemSelector } from "../find/findDom";

/**
 * The DOM side of citations (docs/notes/citations.md): an assistant answer's rendered
 * plain text, offsets into it from DOM points and back, and the painted ranges. Nothing
 * here changes the markdown's DOM: ranges are read, and painted with the CSS Custom
 * Highlight API (`::highlight(cf-cite-…)`, cite.css), or, where it is missing, with
 * fixed boxes in an overlay outside React's tree.
 */

/** The attribute a citable answer's element carries: its item id (TextRow). */
export const CITE_ITEM_ATTR = "data-cite-item";

export function citeItemSelector(itemId: string): string {
  return `[${CITE_ITEM_ATTR}="${CSS.escape(itemId)}"]`;
}

/**
 * The element whose text holds an item's quote: a citable answer, else the item's find
 * text (a user bubble, an answered question's lines; data-find-item, the in-thread find's
 * attribute), so an agent search's hit on any of them can be revealed.
 */
export function quoteItemSelector(itemId: string): string {
  return `${citeItemSelector(itemId)}, ${findItemSelector(itemId)}`;
}

/** Elements that start a new line in the plain text. */
const BLOCKS = new Set(["P", "LI", "PRE", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "TR", "TD", "TH", "UL", "OL", "TABLE", "DIV", "DD", "DT", "HR"]);
/** Containers whose whitespace-only text nodes sit between blocks and do not render. */
const CONTAINERS = new Set(["UL", "OL", "TABLE", "THEAD", "TBODY", "TFOOT", "TR", "BLOCKQUOTE", "DIV", "SECTION"]);

/** An item's rendered text: its text nodes in order, a newline between blocks. */
export interface PlainText {
  text: string;
  /** Each text node and where its text starts in `text`. */
  segments: readonly { node: Text; at: number }[];
}

/** Text the user cannot select as part of the answer: buttons (Copy, Run), hidden helpers; and elements matching `skip`. */
function skipped(node: Text, root: Element, skip: string | undefined): boolean {
  for (let el = node.parentElement; el && el !== root; el = el.parentElement) {
    if (el.tagName === "BUTTON" || el.hasAttribute("data-cite-skip") || el.getAttribute("aria-hidden") === "true") return true;
    if (skip !== undefined && el.matches(skip)) return true;
  }
  return false;
}

function blockOf(node: Text, root: Element): Element {
  for (let el = node.parentElement; el && el !== root; el = el.parentElement) if (BLOCKS.has(el.tagName)) return el;
  return root;
}

/** The rendered plain text of an answer's element. `skip`: a selector for more elements whose text is left out (a user bubble's tags, for find). */
export function plainText(root: Element, skip?: string): PlainText {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let text = "";
  const segments: { node: Text; at: number }[] = [];
  let block: Element | null = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n as Text;
    if (t.data === "" || skipped(t, root, skip)) continue;
    const parent = t.parentElement;
    if (/^\s*$/.test(t.data) && (parent === root || (parent !== null && CONTAINERS.has(parent.tagName)))) continue;
    const b = blockOf(t, root);
    if (block !== null && b !== block && text !== "" && !text.endsWith("\n")) text += "\n";
    block = b;
    segments.push({ node: t, at: text.length });
    text += t.data;
  }
  return { text, segments };
}

/** A DOM boundary point (a selection's end) as an offset into the plain text. */
export function offsetOf(pt: PlainText, container: Node, offset: number): number {
  for (const s of pt.segments) if (s.node === container) return s.at + Math.min(offset, s.node.data.length);
  const probe = document.createRange();
  try {
    probe.setStart(container, offset);
  } catch {
    return pt.text.length;
  }
  // The first text node at or after the point starts there.
  for (const s of pt.segments) {
    try {
      if (probe.comparePoint(s.node, 0) >= 0) return s.at;
    } catch {
      // A node outside the probe's tree: not this one.
    }
  }
  return pt.text.length;
}

/** Whether an element's text can be selected: the nearest user-select that is not auto decides (the app's body has none). */
function selectable(el: Element | null): boolean {
  for (let e = el; e; e = e.parentElement) {
    const s = getComputedStyle(e);
    const v = s.getPropertyValue("user-select") || s.getPropertyValue("-webkit-user-select");
    if (v && v !== "auto") return v !== "none";
  }
  return true;
}

/** Whether a range selects text that shows selected: a non-space character of a selectable text node. */
function selectsText(r: Range): boolean {
  const top = r.commonAncestorContainer;
  const nodes: Text[] = [];
  if (top instanceof Text) nodes.push(top);
  else {
    const walker = document.createTreeWalker(top, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (r.intersectsNode(n)) nodes.push(n as Text);
  }
  return nodes.some((t) => {
    const from = t === r.startContainer ? r.startOffset : 0;
    const to = t === r.endContainer ? r.endOffset : t.data.length;
    return /\S/.test(t.data.slice(from, to)) && selectable(t.parentElement);
  });
}

/**
 * The part of a range inside `root` when the rest of it selects no text, else null. A
 * triple-click on a paragraph ends at the start of the next block, which can be in the
 * next row (another answer, past tool rows whose text is not selectable): the selection
 * is still all in this answer.
 */
export function clampToRoot(range: Range, root: Element): Range | null {
  const c = range.cloneRange();
  if (!root.contains(range.startContainer)) {
    const before = range.cloneRange();
    before.setEnd(root, 0);
    if (selectsText(before)) return null;
    c.setStart(root, 0);
  }
  if (!root.contains(range.endContainer)) {
    const after = range.cloneRange();
    after.setStart(root, root.childNodes.length);
    if (selectsText(after)) return null;
    c.setEnd(root, root.childNodes.length);
  }
  return c;
}

/** The text nodes and in-node offsets a plain-text span covers. */
function pieces(pt: PlainText, start: number, end: number): { node: Text; from: number; to: number }[] {
  const out: { node: Text; from: number; to: number }[] = [];
  for (const s of pt.segments) {
    const len = s.node.data.length;
    const from = Math.max(start, s.at);
    const to = Math.min(end, s.at + len);
    if (from < to) out.push({ node: s.node, from: from - s.at, to: to - s.at });
  }
  return out;
}

/** The DOM range of a plain-text span, or null when it covers no text. */
export function rangeOf(pt: PlainText, start: number, end: number): Range | null {
  const ps = pieces(pt, start, end);
  const first = ps[0];
  const last = ps[ps.length - 1];
  if (!first || !last) return null;
  const r = document.createRange();
  r.setStart(first.node, first.from);
  r.setEnd(last.node, last.to);
  return r;
}

/** The line boxes of a plain-text span (text only: a selected block's own box is not a line), in order. */
export function lineRects(pt: PlainText, start: number, end: number): DOMRect[] {
  const out: DOMRect[] = [];
  for (const p of pieces(pt, start, end)) {
    const r = document.createRange();
    r.setStart(p.node, p.from);
    r.setEnd(p.node, p.to);
    for (const rect of Array.from(r.getClientRects())) if (rect.width > 0 && rect.height > 0) out.push(rect);
  }
  return out;
}

/** The painted ranges: the selection kept while the comment field has the keyboard, and a cited quote; the find bar's matches and its current one. */
export type CitePaint = "cf-cite-held" | "cf-cite-mark" | "cf-find" | "cf-find-current" | "cf-search" | "cf-search-current" | "cf-search-quote" | "cf-text-search" | "cf-text-search-current";

interface HighlightRegistryLike {
  set(name: string, h: unknown): void;
  delete(name: string): void;
}

function registry(): HighlightRegistryLike | null {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistryLike } }).CSS;
  return css?.highlights && typeof (globalThis as { Highlight?: unknown }).Highlight === "function" ? css.highlights : null;
}

/** Whether ranges paint with the Custom Highlight API (else the overlay). */
export function highlightsSupported(): boolean {
  return registry() !== null;
}

/**
 * Who paints a range: one layer (a thread body's cite layer, its find bar; the search
 * dialog), so two panes' layers keep their own ranges under one name. Any string unique
 * to the layer while it is mounted (React's useId, or a fixed name for a one-of-a-kind surface).
 */
export type PaintOwner = string;

/** One owner's ranges under a name, and its overlay host where the Highlight API is missing. */
interface Painted {
  ranges: readonly Range[];
  host: HTMLElement | null;
}

/** Every name's ranges by owner: a name's highlight is the union of its owners' ranges. */
const painted = new Map<CitePaint, Map<PaintOwner, Painted>>();

/** The overlay fallback's boxes for one owner's paint, fixed over the page, outside React's tree. */
function overlay(name: CitePaint, rects: readonly DOMRect[]): HTMLElement | null {
  if (rects.length === 0) return null;
  const host = document.createElement("div");
  host.dataset.citeOverlay = name;
  host.className = "cite-overlay";
  for (const r of rects) {
    const box = document.createElement("div");
    box.style.cssText = `left:${String(r.left)}px;top:${String(r.top)}px;width:${String(r.width)}px;height:${String(r.height)}px`;
    host.appendChild(box);
  }
  document.body.appendChild(host);
  return host;
}

/** Paints a range in one of the cite tints for one owner (null clears that owner's). `rects`: its line boxes, for the overlay. */
export function paint(name: CitePaint, owner: PaintOwner, range: Range | null, rects: readonly DOMRect[] = []): void {
  paintAll(name, owner, range ? [range] : [], rects);
}

/**
 * Paints one owner's ranges in one tint, replacing what that owner painted under the name
 * (none clears it); other owners' ranges under the name stay. `rects`: their line boxes, for the overlay.
 */
export function paintAll(name: CitePaint, owner: PaintOwner, ranges: readonly Range[], rects: readonly DOMRect[] = []): void {
  let byOwner = painted.get(name);
  byOwner?.get(owner)?.host?.remove();
  const reg = registry();
  if (ranges.length > 0) {
    if (!byOwner) {
      byOwner = new Map();
      painted.set(name, byOwner);
    }
    byOwner.set(owner, { ranges, host: reg ? null : overlay(name, rects) });
  } else if (byOwner?.delete(owner) && byOwner.size === 0) {
    painted.delete(name);
    byOwner = undefined;
  }
  if (!reg) return;
  const all = byOwner ? Array.from(byOwner.values(), (p) => p.ranges).flat() : [];
  if (all.length > 0) {
    const H = (globalThis as unknown as { Highlight: new (...r: Range[]) => unknown }).Highlight;
    reg.set(name, new H(...all));
  } else reg.delete(name);
}

/** The ranges an owner has painted under a name (empty for none), for tests. */
export function paintedBy(name: CitePaint, owner: PaintOwner): readonly Range[] {
  return painted.get(name)?.get(owner)?.ranges ?? [];
}
