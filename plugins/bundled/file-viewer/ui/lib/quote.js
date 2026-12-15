/** More than this is named and not quoted: the agent reads the file itself. */
const MOST = 8000;
/** "src/a.ts:3-4", the lines as a quote, and the reader's words. */
export function quoteLines(path, text, { start, end }, words) {
    const quote = text.split("\n").slice(start - 1, end).map((line) => `> ${line}`.trimEnd()).join("\n");
    return [`${path}:${start === end ? start : `${start}-${end}`}`, ...(quote.length <= MOST ? [quote] : []), ...(words.trim() ? [words.trim()] : [])].join("\n");
}
