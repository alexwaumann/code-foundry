/**
 * Keeping one item of a scrolling strip in view (the top bar's space tabs, a rail's icons): the
 * arithmetic of components/shell/PaneTabStrip.tsx's active-tab effect, by hand rather than
 * scrollIntoView, which may scroll the strip's ancestors too.
 */

/** A span along one axis in viewport px: a box's left and right, or its top and bottom. */
export interface Span {
  start: number;
  end: number;
}

/** A box's span along the strip's axis. */
export function spanOf(r: { left: number; right: number; top: number; bottom: number }, vertical: boolean): Span {
  return vertical ? { start: r.top, end: r.bottom } : { start: r.left, end: r.right };
}

/**
 * How far to scroll `strip` (added to its scrollLeft or scrollTop) so `item` lies inside it, `pad`
 * px in from each end (room for a focus ring): negative toward the start, 0 when it already does.
 * An item longer than the room shows its start.
 */
export function scrollToShow(strip: Span, item: Span, pad = 0): number {
  const [from, to] = [strip.start + pad, strip.end - pad];
  if (item.start < from) return item.start - from;
  if (item.end > to) return Math.min(item.end - to, item.start - from);
  return 0;
}

/** Scrolls `scroller` along its axis so `item` (an element inside it) shows; does nothing when it does. */
export function keepInView(scroller: HTMLElement, item: HTMLElement, vertical: boolean, pad = 1): void {
  const delta = scrollToShow(spanOf(scroller.getBoundingClientRect(), vertical), spanOf(item.getBoundingClientRect(), vertical), pad);
  if (delta === 0) return;
  if (vertical) scroller.scrollTop += delta;
  else scroller.scrollLeft += delta;
}
