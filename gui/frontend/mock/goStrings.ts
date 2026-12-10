/**
 * Go's white space, for the places the daemon trims or splits text: unicode.IsSpace is the
 * White_Space property, which takes U+0085 and leaves U+FEFF. JavaScript's trim() and \s
 * do the reverse on those two, so a mock that trims where the daemon does uses these.
 */

/** strings.TrimSpace. */
export const trimSpace = (s: string): string => s.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");

/** strings.TrimLeftFunc(s, unicode.IsSpace). */
export const trimLeftSpace = (s: string): string => s.replace(/^\p{White_Space}+/u, "");

/** strings.Fields. */
export const fields = (s: string): string[] => s.split(/\p{White_Space}+/u).filter(Boolean);
