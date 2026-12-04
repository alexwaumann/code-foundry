/**
 * Lines too long to wrap. WebKit lays out a wrapped run of more than 65,536 characters with
 * no break opportunity in a time that grows steeply with its length (a 244 KB line froze the
 * window for 13 s; 65,000 characters took 8 ms, 70,000 took 0.4 s, 100,000 took 2.6 s), so a
 * file with a line over WRAP_MAX_LINE scrolls instead of wrapping.
 * docs/notes/fuzz-2026-12-04-git-pr-polish.md has the timings.
 */
export const WRAP_MAX_LINE = 50_000;

/** Whether a line of `text` is longer than `max` characters; one pass, stopping at the first. */
export function hasLongLine(text: string, max: number = WRAP_MAX_LINE): boolean {
  if (text.length <= max) return false;
  for (let start = 0; ; ) {
    const nl = text.indexOf("\n", start);
    const end = nl < 0 ? text.length : nl;
    if (end - start > max) return true;
    if (nl < 0) return false;
    start = nl + 1;
  }
}
