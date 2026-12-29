/**
 * Following the code that @pierre/diffs draws in its shadow root: what changes in it, and bringing
 * a range in it into view. For the palette's text search preview (components/palette/TextPreview.tsx).
 */

/** The nearest scrollable ancestor in each direction, crossing shadow roots, up to `stop`. */
function scrollParents(from: Element, stop: Element): Element[] {
  const out: Element[] = [];
  let el: Element | null = from;
  while (el && el !== stop) {
    const s = getComputedStyle(el);
    if (/(auto|scroll)/.test(s.overflowX) && el.scrollWidth > el.clientWidth) out.push(el);
    const parent: Element | null = el.parentElement ?? ((el.parentNode as ShadowRoot | null)?.host ?? null);
    el = parent;
  }
  return out;
}

/**
 * Scrolls whatever scrolls sideways between `scroller` and the range so the range shows, as
 * little as needed (the text search preview's, whose line is already scrolled to by
 * CodeBody).
 */
export function revealSideways(range: Range, scroller: Element, leftInset = 0): void {
  const start = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  if (!start) return;
  for (const el of scrollParents(start, scroller)) {
    const r = range.getBoundingClientRect();
    const e = el.getBoundingClientRect();
    const left = e.left + leftInset;
    const pad = 24;
    if (r.left < left + pad || r.right > e.right - pad) el.scrollLeft += (r.left - left) - Math.max(0, (el.clientWidth - leftInset) / 2);
  }
}

/** Watches a shadow root that comes and goes under `host` (the library renders it late and replaces it on remount). */
export function observeShadow(host: Element, shadow: () => ShadowRoot | null, onChange: () => void): () => void {
  let watched: ShadowRoot | null = null;
  const inner = new MutationObserver(onChange);
  const attach = () => {
    const sr = shadow();
    if (sr === watched) return;
    inner.disconnect();
    watched = sr;
    if (sr) inner.observe(sr, { subtree: true, childList: true, characterData: true });
  };
  const outer = new MutationObserver(() => {
    attach();
    onChange();
  });
  attach();
  outer.observe(host, { subtree: true, childList: true });
  return () => {
    outer.disconnect();
    inner.disconnect();
  };
}
