/** How long a change waits for more like it before what it changed is read again. */
export const REFRESH_DEBOUNCE_MS = 250;
/** The most a live update waits: a list of changed files stays live on any repository. */
const LIST_PACE_MAX = 3000;

/**
 * How long a live update waits before reading, after a list read took `tookMs`: twice that, in steps
 * so a read's small changes re-render nothing. A read costs what git costs, a large repository's
 * half a second, so it may not take more than about a third of the time however much is going on.
 */
export function listPace(tookMs: number): number {
  return Math.min(LIST_PACE_MAX, Math.max(REFRESH_DEBOUNCE_MS, Math.ceil((tookMs * 2) / REFRESH_DEBOUNCE_MS) * REFRESH_DEBOUNCE_MS));
}
