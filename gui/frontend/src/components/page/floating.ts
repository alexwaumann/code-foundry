/**
 * What floats over a plugin's page, or over a page's dialog, and keeps its pixels there: a toast, or
 * a control marked as a cover. The window leaves their rectangles out of the page's view
 * (NativePage's layout `exclude`) and out of a page dialog's view (PageDialogs.tsx, a hole).
 */
export const floating = '[data-page-input="cover"], [data-sonner-toast]';

const starts = ["transitionrun", "animationstart"] as const;
const settles = ["transitionend", "transitioncancel", "animationend", "animationcancel"] as const;

/**
 * Follows what floats as it moves. A toast slides into its place, and moves when another stacks on it,
 * the stack opens under the pointer or one below it goes, by a transform: neither a mutation nor a
 * resize. `schedule` is called as a move starts and as it ends or stops short, and `moving()` says
 * whether one still moves, for the caller to measure again at the next frame. Measured only at the
 * end, its rectangle stayed where it came from meanwhile, and a click on its button there went to the
 * page. Only the control's own move counts: one inside it (a loading toast's spinner turns for as long
 * as it is there) leaves the control's rectangle where it is.
 */
export function followFloating(schedule: () => void): { moving: () => boolean; stop: () => void } {
  /** The floating controls that move now, and what of each moves. */
  const moving = new Map<Element, Set<string>>();
  const part = (e: Event) => ("animationName" in e ? "animation " + String(e.animationName) : (e as TransitionEvent).propertyName);
  const moves = (e: Event) => {
    if (!(e.target instanceof Element) || !e.target.matches(floating)) return;
    moving.set(e.target, (moving.get(e.target) ?? new Set()).add(part(e)));
    schedule();
  };
  const moved = (e: Event) => {
    if (!(e.target instanceof Element) || !e.target.closest(floating)) return;
    const parts = moving.get(e.target);
    parts?.delete(part(e));
    if (parts?.size === 0) moving.delete(e.target);
    schedule();
  };
  for (const type of starts) document.addEventListener(type, moves, true);
  for (const type of settles) document.addEventListener(type, moved, true);
  return {
    moving: () => {
      for (const cover of moving.keys()) if (!cover.isConnected) moving.delete(cover);
      return moving.size > 0;
    },
    stop: () => {
      for (const type of starts) document.removeEventListener(type, moves, true);
      for (const type of settles) document.removeEventListener(type, moved, true);
    },
  };
}
