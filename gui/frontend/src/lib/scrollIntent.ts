/** Where the timeline's scroller was: its scrollTop and scrollHeight. */
export interface ScrollSample {
  top: number;
  height: number;
}

/**
 * Who moved the timeline in a scroll it saw (components/thread/Timeline.tsx): the user, whose
 * scroll away from the bottom unpins the list and ends a held card's hold, or the layout (the
 * virtualizer keeping rows in place, the browser clamping a shrinking list), which the list
 * undoes while pinned.
 *
 * The user's: right after their own input in the list (`input`: a wheel, touch, scroll key or
 * the scrollbar); or, with the pointer over a page's frame (`overFrame`), any upward scroll
 * over content that did not shrink. A wheel over a frame goes to the frame's document, never
 * the app's, and once the page cannot scroll further up WebKit moves the timeline instead,
 * with no event in the app to say so. The layout never moves the list up without the content
 * shrinking (a clamp, a row above measured smaller), so the upward scroll is the reader's.
 * Downward ones are left alone: they end at the bottom, which pins the list anyway.
 */
export function scrollIntent({ input, overFrame, prev, now }: { input: boolean; overFrame: boolean; prev: ScrollSample; now: ScrollSample }): "user" | "layout" {
  if (input) return "user";
  if (overFrame && now.top < prev.top && now.height >= prev.height) return "user";
  return "layout";
}

/** A wheel's deltaY in CSS pixels, by its deltaMode: pixels, lines (16px) or pages (`page`, the scroller's height). */
export function wheelPixels(deltaY: number, mode: number, page: number): number {
  return mode === 1 ? deltaY * 16 : mode === 2 ? deltaY * page : deltaY;
}

/**
 * Whether a wheel of `dy` pixels takes the list out of the pin's `slack` above its bottom: up, and
 * far enough. A nudge that stays in the slack (a trackpad's at the bottom) leaves the list pinned.
 */
export function wheelLeavesBottom({ top, height, client, dy, slack }: { top: number; height: number; client: number; dy: number; slack: number }): boolean {
  return dy < 0 && height - client - Math.max(0, top + dy) >= slack;
}

/**
 * Whether an upward wheel over `target` moves `list`: no scroller between them takes it (one
 * scrolled down some, which moves first, or one that keeps its wheel to itself with
 * overscroll-behavior), and the list is not at its top.
 */
export function wheelMovesListUp(target: Element, list: Element): boolean {
  for (let el: Element | null = target; el !== null && el !== list; el = el.parentElement) {
    if (el.scrollHeight <= el.clientHeight) continue;
    const style = getComputedStyle(el);
    if (style.overflowY !== "auto" && style.overflowY !== "scroll") continue;
    if (el.scrollTop > 0 || (style.overscrollBehaviorY !== "" && style.overscrollBehaviorY !== "auto")) return false;
  }
  return list.scrollTop > 0;
}
