/** Longest title that a page may give its tab. The tab cuts it shorter where it is drawn. */
export const MAX_TAB_TITLE = 200;

/** What a page asked to call its tab, on one line and at most MAX_TAB_TITLE characters; "" for nothing to show. */
export function tabTitleOf(text: string): string {
  // eslint-disable-next-line no-control-regex
  const line = text.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim();
  return Array.from(line).slice(0, MAX_TAB_TITLE).join("").trim();
}
