// @vitest-environment node
import { describe, expect, it } from "vitest";
import { FRONTEND } from "./scan";

/**
 * The dialog frame's rules that a source can show (components/ui/dialog.tsx and dialog-frame.tsx): a
 * dialog's button row (DialogButtons) holds DialogButtons alone, so no icon and no button of another
 * look gets into it (DialogButton's label is a string, which TypeScript holds); a line of text beside
 * the buttons is the row's note, text alone, rather than a row of the dialog's own around it; and a
 * dialog with a button row has no × (closeButton), since Cancel or Close is in the row and Escape
 * does the same.
 */

// The frame's own files are left out: they define the row and the ×, and their comments show them.
const raw = import.meta.glob<string>(
  ["/src/**/*.tsx", "!/src/**/*.test.tsx", "!/src/components/ui/dialog.tsx", "!/src/components/ui/dialog-frame.tsx", "!/src/components/ui/page-dialog.tsx", "!/src/pagelib/dialog.tsx"],
  { query: "?raw", import: "default", eager: true },
);

/** Each `<DialogButtons …>…</DialogButtons>` in source, with the line it starts on. */
function buttonRows(source: string): { line: number; text: string }[] {
  const rows: { line: number; text: string }[] = [];
  for (let at = source.indexOf("<DialogButtons"); at >= 0; at = source.indexOf("<DialogButtons", at + 1)) {
    const end = source.indexOf("</DialogButtons>", at);
    rows.push({ line: source.slice(0, at).split("\n").length, text: source.slice(at, end < 0 ? undefined : end) });
  }
  return rows;
}

const ROW_PARTS = new Set(["DialogButtons", "DialogButton", "DialogClose"]);

/** The elements in a button row that are not one of its parts. */
function strangers(row: string): string[] {
  return [...row.matchAll(/<([A-Za-z][\w.]*)/g)].map((m) => m[1] ?? "").filter((name) => !ROW_PARTS.has(name));
}

/** A row's `note={…}` value, braces matched, or null when it has none (a `note="…"` string has no elements to find). */
function noteValue(row: string): { from: number; to: number } | null {
  const at = row.indexOf("note={");
  if (at < 0) return null;
  let depth = 0;
  for (let i = at + "note=".length; i < row.length; i++) {
    if (row[i] === "{") depth++;
    else if (row[i] === "}" && --depth === 0) return { from: at, to: i + 1 };
  }
  return { from: at, to: row.length };
}

/** What breaks a rule in one file, as messages that say what to write instead. */
function dialogProblems(file: string, source: string): string[] {
  const rows = buttonRows(source);
  const problems = rows.flatMap(({ line, text }) => {
    const where = `${FRONTEND}${file}:${String(line)}`;
    const note = noteValue(text);
    const own: string[] = [];
    if (note && /<[A-Za-z]/.test(text.slice(note.from, note.to)))
      own.push(`${where}  an element in a DialogButtons note. A note is text, a string or an expression that gives one: the row draws it as a muted line at its left.`);
    // A row pushed right inside a row of the dialog's own, with something at its left.
    if (/^<DialogButtons\b[^>]*className="[^"]*\bml-auto\b/.test(text))
      own.push(`${where}  DialogButtons pushed right in a row around it. What sits at its left goes in the row itself: a line of text in note, buttons in start.`);
    const rest = note ? text.slice(0, note.from) + text.slice(note.to) : text;
    return [
      ...own,
      ...strangers(rest).map(
        (name) => `${where}  <${name}> in a DialogButtons row. Use DialogButton (main, destructive) with words alone: a dialog's buttons have no icons and one look.`,
      ),
    ];
  });
  if (rows.length > 0 && /\bcloseButton\b/.test(source))
    problems.push(`${FRONTEND}${file}  closeButton on a dialog with a DialogButtons row. Leave the × out: Cancel or Close in the row, and Escape, close it.`);
  return problems;
}

describe("dialog frame guard", () => {
  it("no dialog breaks the frame's rules", () => {
    const problems = Object.entries(raw).flatMap(([file, src]) => dialogProblems(file.slice(1), src));
    expect(problems, `\n${problems.join("\n")}\n`).toEqual([]);
  });

  it.each([
    ["DialogButtons alone pass", `<DialogButtons start={<DialogButton>Show diff</DialogButton>}><DialogClose asChild><DialogButton>Cancel</DialogButton></DialogClose><DialogButton main>Go</DialogButton></DialogButtons>`, 0],
    ["an icon in the row", `<DialogButtons><DialogButton main>Go</DialogButton><Trash2 /></DialogButtons>`, 1],
    ["a Button of another look", `<DialogButtons><Button variant="outline">Go</Button></DialogButtons>`, 1],
    ["an icon in the left group", `<DialogButtons start={<span><Github /></span>}><DialogButton main>Go</DialogButton></DialogButtons>`, 2],
    ["a note of text passes", `<DialogButtons note="Saved as you change it"><DialogButton main>Close</DialogButton></DialogButtons>`, 0],
    ["a note from an expression passes", `<DialogButtons note={done ? \`\${day} at \${time}\` : day}><DialogButton main>Snooze</DialogButton></DialogButtons>`, 0],
    ["an element in a note", `<DialogButtons note={<span className="tabular-nums">{day}</span>}><DialogButton main>Snooze</DialogButton></DialogButtons>`, 1],
    ["a line at the left of a row, outside it", `<div className="mt-5 flex"><p>Saved as you change it</p><DialogButtons className="mt-0 ml-auto"><DialogButton main>Close</DialogButton></DialogButtons></div>`, 1],
    ["a × beside a row", `<DialogContent width={448} closeButton><DialogButtons><DialogButton main>Go</DialogButton></DialogButtons></DialogContent>`, 1],
    ["a × with no row", `<DialogContent width={560} closeButton><img /></DialogContent>`, 0],
  ])("%s", (_name, source, count) => {
    expect(dialogProblems("x.tsx", source)).toHaveLength(count);
  });
});
