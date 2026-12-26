/**
 * Whether the pointermove being handled moved the pointer. WebKit sends a trusted pointermove
 * after a layout change (a scroll, a list that grew) with the mouse at rest, so a row would
 * read ahead whatever slid under it. That event repeats the last position exactly; movementX is
 * no help, as it is 0 for real moves too in the app's WebKit. The app's lists use the same rule
 * (gui/frontend/src/lib/pointerMotion.ts).
 */
let last: { x: number; y: number } | null = null;
let moved = true;

// Capture on the window runs before any row's handler for the same event.
if (typeof window !== "undefined") {
  window.addEventListener("pointermove", e => {
    moved = last === null || e.clientX !== last.x || e.clientY !== last.y;
    last = { x: e.clientX, y: e.clientY };
  }, { capture: true, passive: true });
}

/** For a pointermove handler: false when this event did not change the pointer's position. */
export function pointerMoved(): boolean {
  return moved;
}
