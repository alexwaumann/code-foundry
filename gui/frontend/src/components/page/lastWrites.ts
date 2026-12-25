/**
 * A page saves what it must not lose as it goes (`pagehide`), which is when its frame or its native
 * view is already out of the window. What it posts then comes a moment later, once nobody here shows
 * it any more, so whoever showed it hears the window for that while (HtmlFrame).
 */

/** Longer than a native view waits for its page to have said all (leavePage in gui/pageview_darwin.m). */
export const LAST_WRITES_MS = 2000;

/** Whether a page's message stores something, which is all that still counts of a page that went. */
export function isWrite(data: unknown): boolean {
  return typeof data === "object" && data !== null && (data as { type?: unknown }).type === "cf:store";
}

/**
 * Hears an event of the window for LAST_WRITES_MS from now. The listener ends with its own signal,
 * so the end looks nothing up on the window: a test's window is gone once its file ends.
 */
export function hearAWhile(type: string, hear: (e: Event) => void): void {
  const heard = new AbortController();
  window.addEventListener(type, hear, { signal: heard.signal });
  setTimeout(() => { heard.abort(); }, LAST_WRITES_MS);
}
