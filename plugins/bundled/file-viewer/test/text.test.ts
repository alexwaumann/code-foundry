import { expect, test } from "bun:test";
import { ansiLine } from "../src/ansi";
import { parseRows, readTable } from "../src/csv";
import { ago, countLines, formatSize } from "../src/format";
import { shownFolder } from "../src/paths";
import { staged } from "../src/quote";

test("separated values: quotes, line breaks in them, and the last line with or without its break", () => {
  expect(parseRows('a,b\r\n"1, ""x""","two\nlines"\n,\n', ",")).toEqual([["a", "b"], ['1, "x"', "two\nlines"], ["", ""]]);
  expect(parseRows("a\tb", "\t")).toEqual([["a", "b"]]);
  expect(parseRows("", ",")).toEqual([]);
});

test("terminal output: styles until they are reset, other sequences gone, a line written over", () => {
  expect(ansiLine("\x1b[1;31mError\x1b[0m: no\x1b[K")).toEqual([{ text: "Error", style: { bold: true, color: "var(--cf-error-text)" } }, { text: ": no" }]);
  expect(ansiLine("\x1b[38;5;196mA\x1b[48;2;1;2;3mB\x1b[39;49mC")).toEqual([
    { text: "A", style: { color: "rgb(255,0,0)" } }, { text: "B", style: { color: "rgb(255,0,0)", background: "rgb(1,2,3)" } }, { text: "C" }]);
  expect(ansiLine("10%\r100%\r")).toEqual([{ text: "100%" }]);
});

test("a comment has the place, the lines and the words, and leaves out a long quote", () => {
  const text = "a\n\n  b\nc";
  expect(staged("src/a.ts", text, { start: 2, end: 3 }, " Why? ")).toEqual({ text: "Why?", quote: { file: "src/a.ts", lines: "2-3", text: "\n  b" } });
  expect(staged("src/a.ts", text, { start: 4, end: 4 }, "")).toEqual({ text: "", quote: { file: "src/a.ts", lines: "4", text: "c" } });
  expect(staged("src/a.ts", "x".repeat(9000), { start: 1, end: 1 }, "Long")).toEqual({ text: "Long", quote: { file: "src/a.ts", lines: "1", text: "" } });
});

test("the header's words", () => {
  expect([0, 900, 2048, 5 * 1024 * 1024].map(formatSize)).toEqual(["0 B", "900 B", "2 KB", "5.0 MB"]);
  expect(["", "a", "a\n", "a\nb"].map(countLines)).toEqual(["0 lines", "1 line", "1 line", "2 lines"]);
  expect(["2026-01-01T10:00:00Z", "2026-01-01T09:15:00Z", "2025-12-31T10:00:00Z", "2025-12-01T10:00:00Z"].map((t) => ago(t, Date.parse("2026-01-01T10:00:20Z"))))
    .toEqual(["saved just now", "saved 45m ago", "saved 24h ago", "saved 31d ago"]);
  expect(shownFolder("/r/x/src/a.ts", "src/a.ts", false)).toBe("src");
  expect(shownFolder("/r/x/a.ts", "a.ts", false)).toBe("");
  expect(shownFolder("/Users/me/notes/a.md", undefined, false)).toBe("~/notes");
  expect(shownFolder("/tmp/a.md", undefined, true)).toBe("/tmp");
});

test("a table has every cell: of a row that is longer than the first, and of a .TSV", () => {
  expect(readTable("/r/a.csv", "name,qty\npear,3,EXTRA,4\nfig\n")).toEqual({ head: ["name", "qty", "column 3", "column 4"], rows: [["pear", "3", "EXTRA", "4"], ["fig"]] });
  for (const name of ["data/a.tsv", "A.TSV"]) expect(readTable(`/r/${name}`, "a,b\tc\n1\t2").head).toEqual(["a,b", "c"]);
  expect(readTable("/r/empty.csv", "")).toEqual({ head: [], rows: [] });
});
