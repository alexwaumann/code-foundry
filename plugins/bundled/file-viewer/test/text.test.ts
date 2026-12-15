import { expect, test } from "bun:test";
import { ansiLine } from "../src/ansi";
import { parseRows } from "../src/csv";
import { ago, countLines, formatSize } from "../src/format";
import { anchor, linkLines, localPath, shownFolder } from "../src/paths";
import { quoteLines } from "../src/quote";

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

test("a link is a file beside the document unless it is an address", () => {
  expect(["docs/a%20b.md#x", "../a.png?raw=1", "100%.png", "https://a.example/x", "//a.example", "#top", "mailto:a@b.example"].map(localPath))
    .toEqual(["docs/a b.md", "../a.png", "100%.png", null, null, null, null]);
});

test("the lines and the heading a link names", () => {
  expect(["a.ts#L28", "a.ts#L28-L35", "a.ts#L2-3", "a.ts", "a.md#Lines"].map(linkLines))
    .toEqual([{ line: 28 }, { line: 28, endLine: 35 }, { line: 2, endLine: 3 }, {}, {}]);
  expect(["Run it, twice", "`file.open` & more", "Größe_1"].map(anchor)).toEqual(["run-it-twice", "fileopen--more", "größe_1"]);
});

test("a comment has the place, the lines and the words, and leaves out a long quote", () => {
  const text = "a\n\n  b\nc";
  expect(quoteLines("src/a.ts", text, { start: 2, end: 3 }, " Why? ")).toBe("src/a.ts:2-3\n>\n>   b\nWhy?");
  expect(quoteLines("src/a.ts", text, { start: 4, end: 4 }, "")).toBe("src/a.ts:4\n> c");
  expect(quoteLines("src/a.ts", "x".repeat(9000), { start: 1, end: 1 }, "Long")).toBe("src/a.ts:1\nLong");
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
