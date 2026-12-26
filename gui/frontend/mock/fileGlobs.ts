/**
 * hostkit's file globs (pluginsdk/unstable/hostkit/file_globs.go): the rules of a surface's files
 * and the pattern the daemon sends the window. mock/fileGlobs.test.ts holds both to the table that
 * Go's test reads.
 */
import { goQuote } from "./invoke";

export const MAX_FILE_GLOBS = 32;
const MAX_LEN = 64;
const MAX_STARS = 2;

/** FileGlobProblem: what is wrong with glob, or "" when nothing is. */
export function fileGlobProblem(glob: string): string {
  if (glob === "" || new TextEncoder().encode(glob).length > MAX_LEN) return `1 to ${String(MAX_LEN)} ASCII characters`;
  // oxlint-disable-next-line no-control-regex
  if (/[^\x20-\x7e]/.test(glob)) return `${goQuote(glob)}: 1 to ${String(MAX_LEN)} ASCII characters, without control characters`;
  const special = /[[\]{}\\]/.exec(glob)?.[0];
  const stars = glob.split("*").length - 1;
  if (glob.replaceAll("*", "") === "") return `${goQuote(glob)} is every file: leave files out`;
  if (glob.includes("/")) return `${goQuote(glob)} is a path: a glob matches a file's name, such as *.md`;
  if (special) return `${goQuote(glob)} uses ${special}, which globs do not have: write one glob for each, such as *.csv and *.tsv`;
  if (glob.includes("**")) return `${goQuote(glob)} has ** in it: one * is already any run of characters`;
  if (stars > MAX_STARS) return `${goQuote(glob)} has ${String(stars)} *: ${String(MAX_STARS)} at most, so that matching a name stays quick`;
  return "";
}

/** FileGlobsPattern: the source the window runs with "isu", "" for no globs. */
export function fileGlobsPattern(globs: readonly string[]): string {
  if (globs.length === 0) return "";
  // regexp.QuoteMeta's set, with * and ? the glob's.
  const alt = (g: string) => g.replace(/[\\.+*?()|[\]{}^$]/g, (c) => (c === "*" ? ".*" : c === "?" ? "." : `\\${c}`));
  return `^(?:${globs.map(alt).join("|")})$`;
}
