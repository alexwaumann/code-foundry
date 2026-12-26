/**
 * The gallery's moves, as the app's own gallery has them (gui/frontend/src/components/gallery/layout.ts):
 * what can be worked out without a browser. Pure.
 */

/**
 * What a key does in the single view at image `at` of `count`: the image to show, "grid" to go
 * back, or null when it is not the view's key. The ends hold: there is no wrap to lose your
 * place in.
 */
export function singleKey(key: string, at: number, count: number): number | "grid" | null {
  switch (key) {
    case "Escape":
      return "grid";
    case "ArrowLeft":
    case "ArrowUp":
      return Math.max(0, at - 1);
    case "ArrowRight":
    case "ArrowDown":
      return Math.min(count - 1, at + 1);
    default:
      return null;
  }
}

/**
 * The image open when the tab says `path` is: `at` while it is that file, so that the second of
 * two copies of one file stays open, else the first image of that path, else null for the grid.
 */
export function openIndex(paths: readonly string[], path: string | null, at: number | null): number | null {
  if (path === null) return null;
  if (at !== null && paths[at] === path) return at;
  const i = paths.indexOf(path);
  return i < 0 ? null : i;
}

/** The scrollLeft that brings [start, start+width) into a strip `view` wide at `scroll`, the least move: the filmstrip's current frame. */
export function stripScroll(scroll: number, view: number, start: number, width: number, gap: number): number {
  if (start - gap < scroll) return Math.max(0, start - gap);
  if (start + width + gap > scroll + view) return start + width + gap - view;
  return scroll;
}

/**
 * The first and last frames within a strip's width of its view, scrolled to `scroll` and `view`
 * wide: frames `width` wide with `gap` between them and before the first. Before the strip is
 * measured, the first screen of it.
 */
export function framesNear(scroll: number, view: number, width: number, gap: number): [number, number] {
  const step = width + gap;
  const span = view > 0 ? view : 1000;
  return [Math.max(0, Math.floor((scroll - span - gap) / step)), Math.ceil((scroll + 2 * span) / step)];
}

/**
 * Where a gallery is: `at` the image open (null for the grid), `seen` the tab's path when it last
 * changed, and `pending` the paths this page gave the tab and has not had back. Each comes back
 * a moment later, after the arrows may have moved on: only another path is a move from outside,
 * such as a reload's.
 */
export interface GalleryNav { at: number | null; seen: string | null; pending: readonly (string | null)[] }

/** How many of its own moves a page waits to have back: the arrows held down. */
const MAX_PENDING = 64;

/** A gallery that starts at the tab's path. */
export function startNav(paths: readonly string[], open: string | null): GalleryNav {
  return { at: openIndex(paths, open, null), seen: open, pending: [] };
}

/** The page moves to `at`, and gives the tab `path`. */
export function moveNav(nav: GalleryNav, at: number | null, path: string | null): GalleryNav {
  return { ...nav, at, pending: [...nav.pending.slice(-MAX_PENDING), path] };
}

/** The tab's path is `open` now: one of the page's own moves coming back, or a move from outside. */
export function followNav(nav: GalleryNav, paths: readonly string[], open: string | null): GalleryNav {
  if (open === nav.seen) return nav;
  const mine = nav.pending.indexOf(open);
  if (mine >= 0) return { at: nav.at, seen: open, pending: nav.pending.slice(mine + 1) };
  return { at: openIndex(paths, open, nav.at), seen: open, pending: [] };
}
