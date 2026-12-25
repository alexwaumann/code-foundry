import type { LineRange } from "@cf/view";

/** More than this is named and not quoted: the agent reads the file itself. */
const MOST = 8000;

/**
 * What Add to message stages (composer.stage): the reader's words, and the lines as a quote of
 * the file. The app shows the quote's place first ("src/a.ts:3-4") and each of its lines after
 * "> ", so that nothing quoted reads as the user's own words.
 */
export function staged(path: string, text: string, { start, end }: LineRange, words: string) {
  const quoted = text.split("\n").slice(start - 1, end).join("\n");
  return { text: words.trim(), quote: { file: path, lines: start === end ? `${start}` : `${start}-${end}`, text: quoted.length <= MOST ? quoted : "" } };
}
