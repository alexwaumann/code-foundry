/**
 * The daemon's consent question (plugin.ConsentText, and the takeover line it may gain) in the
 * frame's parts: the name and version for the title and its first line, where it comes from for
 * the second, the program it runs, and the rest word for word. A text that does not read as
 * expected is shown whole, so that nothing the daemon asks is lost.
 */
export interface ConsentParts {
  name: string;
  version: string;
  /** "the registry https://…", "the folder ~/src/x"; "" when the daemon did not say. */
  from: string;
  /** What it runs as the user (its manifest's exec), "" for a plugin with pages only or a text not parsed. */
  runs: string;
  /** The rest: what it can do, the skills it teaches; all of it when it was not parsed. */
  body: string;
  /** What enabling also does that cannot be undone (a takeover), a line each. */
  warnings: string[];
}

const QUESTION = /^Enable (.+?) (\S+)\? (.+)$/s;
const FROM = /^It comes from (.+?)\. (It .+)$/s;
const RUNS = /^It can read your files and runs programs as you \((.+?)\)\.\s*(.*)$/s;

export function consentParts(text: string): ConsentParts {
  const [first = "", ...warnings] = text.split("\n").filter((line) => line.trim() !== "");
  const question = QUESTION.exec(first);
  if (!question) return { name: "this plugin", version: "", from: "", runs: "", body: first, warnings };
  const [, name = "", version = "", afterQuestion = ""] = question;
  const fromMatch = FROM.exec(afterQuestion);
  const from = fromMatch?.[1] ?? "";
  const rest = fromMatch?.[2] ?? afterQuestion;
  const runsMatch = RUNS.exec(rest);
  if (!runsMatch) return { name, version, from, runs: "", body: rest, warnings };
  const [, runs = "", after = ""] = runsMatch;
  return { name, version, from, runs, body: after, warnings };
}
