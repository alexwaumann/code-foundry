import { expect, test } from "bun:test";
import { ansiLine } from "../src/ansi";
import { parseRows, readTable } from "../src/csv";
import { ago, countLines, fitting, formatChord, formatSize, lineCounts } from "../src/format";
import { fileIcon, homeShort, seldomText, shownFolder } from "../src/paths";
import { staged } from "../src/quote";

test("separated values: quotes, line breaks in them, and the last line with or without its break", () => {
  expect(parseRows('a,b\r\n"1, ""x""","two\nlines"\n,\n', ",")).toEqual([["a", "b"], ['1, "x"', "two\nlines"], ["", ""]]);
  expect(parseRows("a\tb", "\t")).toEqual([["a", "b"]]);
  expect(parseRows("", ",")).toEqual([]);
});

test("terminal output: styles until they are reset, other sequences gone, a line written over", () => {
  expect(ansiLine("\x1b[1;31mError\x1b[0m: no\x1b[K")).toEqual([{ text: "Error", style: { bold: true, color: "var(--terminal-ansi-1)" } }, { text: ": no" }]);
  // The bright ones are the theme's other eight, a background too.
  expect(ansiLine("\x1b[93;104mhi")).toEqual([{ text: "hi", style: { color: "var(--terminal-ansi-11)", background: "var(--terminal-ansi-12)" } }]);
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
  expect(shownFolder("/r/x/src/a.ts", "src/a.ts", false, "/Users/me")).toBe("src/");
  expect(shownFolder("/r/x/a.ts", "a.ts", false, "/Users/me")).toBe("");
  expect(shownFolder("/Users/me/notes/a.md", undefined, false, "/Users/me")).toBe("~/notes/");
  expect(shownFolder("/Users/me/a.md", undefined, false, "/Users/me")).toBe("~/");
  expect(shownFolder("/Users/other/a.md", undefined, false, "/Users/me")).toBe("/Users/other/");
  expect(shownFolder("/Users/me/notes/a.md", undefined, false, "")).toBe("/Users/me/notes/");
  expect(shownFolder("/tmp/a.md", undefined, true, "/Users/me")).toBe("/tmp/");
  expect(shownFolder("/a.md", undefined, true, "/Users/me")).toBe("/");
});

test("a table has every cell: of a row that is longer than the first, and of a .TSV", () => {
  expect(readTable("/r/a.csv", "name,qty\npear,3,EXTRA,4\nfig\n")).toEqual({ head: ["name", "qty", "column 3", "column 4"], rows: [["pear", "3", "EXTRA", "4"], ["fig"]] });
  for (const name of ["data/a.tsv", "A.TSV"]) expect(readTable(`/r/${name}`, "a,b\tc\n1\t2").head).toEqual(["a,b", "c"]);
  expect(readTable("/r/empty.csv", "")).toEqual({ head: [], rows: [] });
});

test("the header's icon is the app's: by the kind for video, audio and a patch, else by the type and the name", () => {
  expect(fileIcon("/r/a.mp4", "video/mp4", "video")).toBe("video");
  expect(fileIcon("/r/a.diff", undefined, "patch")).toBe("diff");
  expect(fileIcon("/r/a.svg", "image/svg+xml", "svg")).toBe("image");
  expect(["/r/a.pdf", "/r/a.md", "/r/notes.txt"].map((p) => fileIcon(p, undefined, undefined))).toEqual(["text", "text", "text"]);
  expect(["/r/a.json", "/r/a.zip", "/r/run.sh", "/r/fruit.csv", "/r/server.log", "/r/Makefile", "/r/.env"].map((p) => fileIcon(p, undefined, undefined)))
    .toEqual(["json", "archive", "terminal", "code", "code", "file", "file"]);
});

test("the header's line gives up its least useful parts first, and keeps the last one", () => {
  // "5 rows", "4 columns", "119 B", "saved 2m ago"; the size goes first, then the look's words from their end.
  const widths = [40, 60, 30, 80];
  const drop = [2, 1, 0];
  expect(fitting(widths, drop, 10, 500)).toEqual([true, true, true, true]);
  expect(fitting(widths, drop, 10, 220)).toEqual([true, true, false, true]);
  expect(fitting(widths, drop, 10, 140)).toEqual([true, false, false, true]);
  expect(fitting(widths, drop, 10, 90)).toEqual([false, false, false, true]);
  expect(fitting(widths, drop, 10, 20)).toEqual([false, false, false, true]);
});

test("lineCounts finds a patch's counts and nothing else", () => {
  expect(lineCounts("2 files \u00b7 +3 \u22121 \u00b7 saved 2m ago")).toEqual(["2 files \u00b7 ", "+3", " ", "\u22121", " \u00b7 saved 2m ago"]);
  expect(lineCounts("1,234 rows \u00b7 a+1 \u00b7 +1,200")).toEqual(["1,234 rows \u00b7 a+1 \u00b7 ", "+1,200", ""]);
  expect(lineCounts("10 lines")).toEqual(["10 lines"]);
});

test("homeShort writes the home folder as ~, and nothing for a file outside it", () => {
  expect(homeShort("/Users/ann/src/a.webm", false)).toBe("~/src/a.webm");
  expect(homeShort("/Users/ann/src/a.webm", true)).toBe("/Users/ann/src/a.webm");
  expect(homeShort("/tmp/a.webm", false)).toBe("/tmp/a.webm");
});

test("a chord as the app's menus show it, from a keybinding's setting", () => {
  expect(formatChord("cmd+s")).toBe("⌘S");
  expect(formatChord("cmd+ctrl+alt+shift+arrowup")).toBe("⌃⌥⇧⌘↑");
  expect(formatChord("cmd++")).toBe("⌘+");
  expect(formatChord("cmd+f5")).toBe("⌘F5");
  // Unbound, or what is no chord: nothing to show.
  for (const none of ["", "none", "hyper+s", "cmd+"]) expect(formatChord(none)).toBe("");
});

test("a name that says media or a binary is not read before its stat; one that says text, or nothing, is", () => {
  expect(["/w/a.png", "/w/b.JPG", "/w/c.pdf", "/w/d.mp4", "/w/e.tar.gz", "/w/f.woff2"].map(seldomText)).toEqual([true, true, true, true, true, true]);
  expect(["/w/a.ts", "/w/README.md", "/w/Makefile", "/w/.env", "/w/x.json", "/w/v1.2/notes"].map(seldomText)).toEqual([false, false, false, false, false, false]);
});
