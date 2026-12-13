import { useEffect, useId, type RefObject } from "react";
import { locateQuote, newCitationId, type CitationBody, type CitationRegion } from "@/lib/citation";
import { getOpenComment, insertCite, getTimeline } from "@/stores/cite";
import { saveComment } from "@/stores/citeComment";
import { findCitation, getDraft, putCitation, stageCitation } from "@/stores/compose";
import { lineRects, paint, plainText, quoteItemSelector, rangeOf } from "./citeDom";
import { captureRegion } from "./capture";
import { expandCitedRow, frame, revealVisualText, dockTop, showCitedRow, visibleTop } from "./reveal";

const ROOT = "[data-cite-item],[data-region-item]";
const TARGET = "svg,img,pre,td,th,table,figure,p,li,blockquote,summary,h1,h2,h3,h4,h5,h6,button,section,article,div";
const whole: CitationRegion["box"] = [0, 0, 1, 1];
type Box = CitationRegion["box"];

export function instantCitation(key: string, body: CitationBody): string {
  if (getOpenComment(key)) saveComment(key, { dropEmpty: true });
  const id = newCitationId();
  putCitation(key, { ...body, id });
  window.getSelection()?.removeAllRanges();
  insertCite(key, id);
  return id;
}

function targetOf(root: Element, node: Element): Element {
  const card = root.hasAttribute("data-region-item");
  const target = node.closest(card ? "img,span:has(>svg),button" : TARGET);
  if (!target || !root.contains(target)) return root;
  return target;
}

function address(root: Element, target: Element): number[] {
  const path: number[] = [];
  for (let el = target; el !== root && el.parentElement; el = el.parentElement) {
    path.unshift(Array.prototype.indexOf.call(el.parentElement.children, el));
  }
  return path;
}

function locate(pane: Element, c: CitationBody): Element | null {
  if (!c.region) return null;
  const id = CSS.escape(c.itemId);
  let node = pane.querySelector(`[data-cite-item="${id}"],[data-region-item="${id}"]`);
  for (const index of c.region.path) node = node?.children.item(index) ?? null;
  return node?.localName === c.region.tag ? node : null;
}

export function relativeBox(bounds: DOMRect, crop: DOMRect): Box {
  return [
    (crop.left - bounds.left) / bounds.width,
    (crop.top - bounds.top) / bounds.height,
    crop.width / bounds.width,
    crop.height / bounds.height,
  ].map((n) => Math.max(0, Math.min(1, n))) as Box;
}

function absolute(el: Element, [x, y, w, h]: Box): DOMRect {
  const r = el.getBoundingClientRect();
  return new DOMRect(r.left + r.width * x, r.top + r.height * y, w * r.width, h * r.height);
}

function overlay() {
  const mark = document.createElement("div");
  mark.className = "cite-area";
  mark.setAttribute("aria-hidden", "true");
  document.body.append(mark);
  return mark;
}

function position(mark: HTMLElement, rect: DOMRect) {
  Object.assign(mark.style, {
    left: `${String(rect.left)}px`,
    top: `${String(rect.top)}px`,
    width: `${String(rect.width)}px`,
    height: `${String(rect.height)}px`,
  });
}

/** Reconstruct the element after a virtualized row remount, open its enclosing
 * disclosures and tabs, and track its live geometry while the highlight lasts. */
export async function revealRegion(threadId: string, pane: HTMLElement, cite: CitationBody, alive: () => boolean): Promise<(() => void) | undefined> {
  const region = cite.region;
  if (!region || cite.threadId !== threadId) return;
  const timeline = await showCitedRow(threadId, cite.itemId, alive);
  if (!timeline) return;
  for (let i = 0; i < 60 && alive(); i++) {
    await frame();
    const el = locate(pane, cite);
    const root = el?.closest(ROOT);
    if (!el || !root || !alive()) continue;
    revealVisualText(root, el);
    await frame();
    if (!alive()) return;
    await expandCitedRow(threadId, cite.itemId, root, [absolute(el, region.box)]);
    if (!alive() || !el.isConnected) return;
    const rect = absolute(el, region.box);
    const top = visibleTop(pane, timeline.scroller, [rect]) + 12;
    const bottom = dockTop(pane) - 12;
    if (rect.top < top || rect.bottom > bottom) {
      timeline.unpin();
      timeline.scroller.scrollTop += rect.top - top - Math.max(0, (bottom - top - rect.height) / 2);
    }
    const mark = overlay();
    mark.dataset.citeRegion = "";
    let raf = 0;
    const update = () => {
      if (!alive() || !el.isConnected) {
        mark.remove();
        return;
      }
      const r = absolute(el, region.box);
      position(mark, r);
      mark.style.clipPath = `inset(${String(Math.max(0, top - r.top))}px 0 ${String(Math.max(0, r.bottom - bottom))}px 0)`;
      raf = requestAnimationFrame(update);
    };
    update();
    return () => {
      cancelAnimationFrame(raf);
      mark.remove();
    };
  }
}

function describe(root: Element, el: Element, partial: boolean): { label: string; context: string } {
  const source = root.getAttribute("aria-label") || "";
  const title = el.getAttribute("aria-label") || el.getAttribute("alt") || el.getAttribute("title") || el.querySelector("title")?.textContent;
  const text = root instanceof HTMLElement ? root.innerText : root.textContent;
  const label =
    title || (el instanceof SVGElement ? source || "Graphic" : el.localName === "img" ? "Image" : el.textContent.trim().slice(0, 55)) || "Selection";
  const content = el.textContent.trim().slice(0, 200);
  const start = Math.max(0, text.indexOf(content) - 160);
  const nearby = text.slice(start, start + 640).trim() || content || label;
  return { label: (partial ? "Area · " : "") + label.slice(0, 80), context: source && source !== nearby ? source + "\n" + nearby : nearby };
}

function capture(key: string, threadId: string, root: Element, el: Element, crop: DOMRect | null) {
  const itemId = root.getAttribute("data-cite-item") || root.getAttribute("data-region-item");
  if (!itemId || getDraft(key).phase !== "idle") return;
  const box = crop ? relativeBox(el.getBoundingClientRect(), crop) : whole;
  const region = { path: address(root, el), tag: el.localName, box, ...describe(root, el, !!crop) };
  // Read layout before inserting the chip can move or virtualize the source.
  const image = captureRegion(el, box);
  const id = instantCitation(key, { threadId, itemId, text: region.label, comment: "", start: 0, end: 0, prefix: "", suffix: "", region });
  stageCitation(key, id, image);
}

interface Drag {
  id: number;
  x: number;
  y: number;
  root: Element;
  target: Element;
}

function selection(d: Drag, e: PointerEvent): DOMRect | null {
  const r = d.root.getBoundingClientRect();
  const x = Math.max(r.left, Math.min(r.right, e.clientX));
  const y = Math.max(r.top, Math.min(r.bottom, e.clientY));
  if (Math.abs(x - d.x) < 4 || Math.abs(y - d.y) < 4) return null;
  return new DOMRect(Math.min(d.x, x), Math.min(d.y, y), Math.abs(x - d.x), Math.abs(y - d.y));
}

/** Hover never scrolls the timeline or switches tabs. Only mark visible sources. */
export function previewSource(pane: HTMLElement, threadId: string, owner: string, c: CitationBody): (() => void) | undefined {
  if (c.threadId !== threadId) return;
  if (c.region) {
    const el = locate(pane, c);
    const timeline = getTimeline(threadId);
    if (!el || !timeline) return;
    const rect = absolute(el, c.region.box);
    const top = visibleTop(pane, timeline.scroller, [rect]);
    const bottom = dockTop(pane);
    if (!rect.width || !rect.height || rect.bottom <= top || rect.top >= bottom) return;
    const mark = overlay();
    mark.dataset.citeHover = "";
    position(mark, rect);
    mark.style.clipPath = `inset(${String(Math.max(0, top - rect.top))}px 0 ${String(Math.max(0, rect.bottom - bottom))}px 0)`;
    return () => {
      mark.remove();
    };
  }
  const root = pane.querySelector(quoteItemSelector(c.itemId));
  if (!root) return;
  const pt = plainText(root);
  const at = locateQuote(pt.text, c);
  if (!at) return;
  paint("cf-cite-mark", owner, rangeOf(pt, at.start, at.end), lineRects(pt, at.start, at.end));
  return () => {
    paint("cf-cite-mark", owner, null);
  };
}

export function setAreaMode(pane: Element, active: boolean) {
  pane.toggleAttribute("data-citing", active);
  pane.querySelector("[data-cite-tool]")?.setAttribute("aria-pressed", String(active));
}

/** Intercept only a deliberate primary gesture inside one assistant answer. */
export function useRegionCitations(paneRef: RefObject<HTMLElement | null>, threadId: string, key: string) {
  const hoverOwner = useId();
  useEffect(() => {
    const pane = paneRef.current;
    if (!pane) return;
    pane.setAttribute("data-cite-pane", "");
    let drag: Drag | undefined;
    let mark: HTMLElement | undefined;
    let suppress = false;
    let unmark: (() => void) | undefined;
    let pointing: Element | undefined;
    const point = (el?: Element) => {
      if (pointing === el) return;
      pointing?.removeAttribute("data-cite-pointing");
      pointing = el;
      el?.setAttribute("data-cite-pointing", "");
    };
    const clearHover = () => {
      unmark?.();
      unmark = undefined;
      point();
    };
    const hover = (e: PointerEvent) => {
      if (drag || !(e.target instanceof Element)) return;
      const id = e.target.closest("[data-cite]")?.getAttribute("data-cite");
      const c = id && findCitation(key, id);
      if (c) {
        clearHover();
        unmark = previewSource(pane, threadId, hoverOwner, c);
      }
    };
    const clear = () => {
      clearHover();
      mark?.remove();
      mark = undefined;
      if (drag && pane.hasPointerCapture(drag.id)) pane.releasePointerCapture(drag.id);
      drag = undefined;
    };
    const down = (e: PointerEvent) => {
      clearHover();
      suppress = false;
      if (!e.isPrimary || e.button !== 0 || !(e.target instanceof Element) || (!e.altKey && !pane.hasAttribute("data-citing"))) return;
      const root = e.target.closest(ROOT);
      if (!root || !root.closest('[data-testid="thread-timeline"]') || !pane.contains(root) || getDraft(key).phase !== "idle") return;
      e.preventDefault();
      e.stopPropagation();
      clear();
      suppress = true;
      const target = targetOf(root, e.target);
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, root, target };
      pane.setPointerCapture(e.pointerId);
      mark = overlay();
      position(mark, target.getBoundingClientRect());
    };
    const move = (e: PointerEvent) => {
      if (!drag) {
        if ((e.altKey || pane.hasAttribute("data-citing")) && e.target instanceof Element) {
          const root = e.target.closest(ROOT);
          point(root && root.closest('[data-testid="thread-timeline"]') ? targetOf(root, e.target) : undefined);
        } else point();
        return;
      }
      if (e.pointerId !== drag.id || !mark) return;
      position(mark, selection(drag, e) ?? drag.target.getBoundingClientRect());
    };
    const up = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return;
      const { root, target } = drag;
      const crop = selection(drag, e);
      const missed = !crop && Math.hypot(drag.x - e.clientX, drag.y - e.clientY) > 6;
      clear();
      setAreaMode(pane, false);
      if (missed || !target.isConnected) return;
      let el = target;
      while (crop && el !== root && el.parentElement) {
        const b = el.getBoundingClientRect();
        if (b.left <= crop.left && b.right >= crop.right && b.top <= crop.top && b.bottom >= crop.bottom) break;
        el = el.parentElement;
      }
      capture(key, threadId, root, el, crop);
    };
    const click = (e: MouseEvent) => {
      if (!suppress || !e.detail) return;
      suppress = false;
      e.preventDefault();
      e.stopPropagation();
    };
    const cancel = () => {
      clear();
      setAreaMode(pane, false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && (drag || pane.hasAttribute("data-citing"))) {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }
    };
    const keyUp = (e: KeyboardEvent) => {
      if (e.key === "Alt") point();
    };
    pane.addEventListener("pointerover", hover);
    pane.addEventListener("pointerout", clearHover);
    pane.addEventListener("scroll", clearHover, true);
    window.addEventListener("keyup", keyUp);
    pane.addEventListener("pointerdown", down, true);
    pane.addEventListener("pointermove", move, true);
    pane.addEventListener("pointerup", up, true);
    pane.addEventListener("pointercancel", cancel);
    pane.addEventListener("click", click, true);
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cancel);
    return () => {
      cancel();
      pane.removeAttribute("data-cite-pane");
      pane.removeEventListener("pointerover", hover);
      pane.removeEventListener("pointerout", clearHover);
      pane.removeEventListener("scroll", clearHover, true);
      window.removeEventListener("keyup", keyUp);
      pane.removeEventListener("pointerdown", down, true);
      pane.removeEventListener("pointermove", move, true);
      pane.removeEventListener("pointerup", up, true);
      pane.removeEventListener("pointercancel", cancel);
      pane.removeEventListener("click", click, true);
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", cancel);
    };
  }, [paneRef, threadId, key, hoverOwner]);
}
