/**
 * The gallery's moves, as the app's own gallery has them (gui/frontend/src/components/gallery/layout.ts):
 * what can be worked out without a browser. Pure.
 */
/**
 * What a key does in the single view at image `at` of `count`: the image to show, "grid" to go
 * back, or null when it is not the view's key. The ends hold: there is no wrap to lose your
 * place in.
 */
export function singleKey(key, at, count) {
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
export function openIndex(paths, path, at) {
    if (path === null)
        return null;
    if (at !== null && paths[at] === path)
        return at;
    const i = paths.indexOf(path);
    return i < 0 ? null : i;
}
/** The scrollLeft that brings [start, start+width) into a strip `view` wide at `scroll`, the least move: the filmstrip's current frame. */
export function stripScroll(scroll, view, start, width, gap) {
    if (start - gap < scroll)
        return Math.max(0, start - gap);
    if (start + width + gap > scroll + view)
        return start + width + gap - view;
    return scroll;
}
/**
 * The first and last frames within a strip's width of its view, scrolled to `scroll` and `view`
 * wide: frames `width` wide with `gap` between them and before the first. Before the strip is
 * measured, the first screen of it.
 */
export function framesNear(scroll, view, width, gap) {
    const step = width + gap;
    const span = view > 0 ? view : 1000;
    return [Math.max(0, Math.floor((scroll - span - gap) / step)), Math.ceil((scroll + 2 * span) / step)];
}
/** How many of its own moves a page waits to have back: the arrows held down. */
const MAX_PENDING = 64;
/** A gallery that starts at the tab's path. */
export function startNav(paths, open) {
    return { at: openIndex(paths, open, null), seen: open, pending: [] };
}
/** The page moves to `at`, and gives the tab `path`. */
export function moveNav(nav, at, path) {
    return { ...nav, at, pending: [...nav.pending.slice(-MAX_PENDING), path] };
}
/** The tab's path is `open` now: one of the page's own moves coming back, or a move from outside. */
export function followNav(nav, paths, open) {
    if (open === nav.seen)
        return nav;
    const mine = nav.pending.indexOf(open);
    if (mine >= 0)
        return { at: nav.at, seen: open, pending: nav.pending.slice(mine + 1) };
    return { at: openIndex(paths, open, nav.at), seen: open, pending: [] };
}
