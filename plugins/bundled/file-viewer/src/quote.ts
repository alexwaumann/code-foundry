import type { LineRange } from "@cf/view";

/** More than this is named and not quoted: the agent reads the file itself. */
const MOST = 8000;

/** "src/a.ts:3-4", the lines as a quote, and the reader's words. */
export function quoteLines(path: string, text: string, { start, end }: LineRange, words: string): string {
  const quote = text.split("\n").slice(start - 1, end).map((line) => `> ${line}`.trimEnd()).join("\n");
  return [`${path}:${start === end ? start : `${start}-${end}`}`, ...(quote.length <= MOST ? [quote] : []), ...(words.trim() ? [words.trim()] : [])].join("\n");
}
