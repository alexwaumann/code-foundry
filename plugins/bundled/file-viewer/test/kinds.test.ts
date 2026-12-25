import { expect, test } from "bun:test";
import { hasLongLine } from "../src/format";
import { readRecords, recordOrder, recordsTsv } from "../src/jsonl";
import { filterCount, logDoc, pieces, plainText, shows } from "../src/logDoc";
import { ERROR, INFO, WARN } from "../src/logLine";
import { patchCounts } from "../src/patch";
import { columnOf, nextSort, sortedOrder, toTsv } from "../src/table";

test("a log's levels: its own, a line that goes on with the one above, and the filter's counts", () => {
  const doc = logDoc([
    "2026-01-02T10:00:00.123Z INFO started port=8080",
    "2026-01-02T10:00:01Z [warn] slow request path=/a ms=900",
    "  at handler (a.ts:3)",
    '{"time":"2026-01-02T10:00:02Z","level":"error","msg":"failed","code":7}',
    "level=fatal msg=gone",
    "2026-01-02T10:00:03Z a line of its own",
  ].join("\n"), true);
  expect([...doc.levels]).toEqual([INFO, WARN, WARN, ERROR, 6, 0]);
  expect([...doc.own]).toEqual([1, 1, 0, 1, 1, 0]);
  expect(filterCount(doc, String(WARN))).toBe(2);
  // Error has fatal lines too.
  expect(filterCount(doc, String(ERROR))).toBe(2);
  expect([0, 1, 2, 3, 4, 5].filter((i) => shows(doc, i, String(ERROR)))).toEqual([3, 4]);
  expect(doc.timeCols).toBe(12);
  const json = doc.view(3);
  expect(json.text).toBe("failed code=7");
  expect(pieces(json, []).map((piece) => [piece.text, piece.role])).toEqual([["failed ", undefined], ["code=", "key"], ["7", "value"]]);
});

test("terminal output keeps its colours in the pieces of a line, and is copied without them", () => {
  const doc = logDoc("10:00:00 \x1b[31mred\x1b[0m key=v\n", true);
  expect(doc.plain).toEqual(["10:00:00 red key=v"]);
  expect(pieces(doc.view(0), [{ text: "10:00:00 " }, { text: "red", style: { color: "x" } }, { text: " key=v" }]).map((piece) => [piece.text, piece.role, !!piece.run])).toEqual([
    ["red", undefined, true], [" ", undefined, false], ["key=", "key", false], ["v", "value", false]]);
  expect(plainText(logDoc("\x1b[1mA\x1b[0m\n10%\r100%", false))).toBe("A\n100%\n");
});

test("a table sorts up, down and back, numbers as numbers and empty cells last, and copies as shown", () => {
  expect(nextSort(null, 1)).toEqual({ column: 1, descending: false });
  expect(nextSort({ column: 1, descending: false }, 1)).toEqual({ column: 1, descending: true });
  expect(nextSort({ column: 1, descending: true }, 1)).toBeNull();
  const values = ["10", "9", "", "1,200"];
  const key = (row: number) => values[row] === "" ? null : Number(values[row]!.replace(",", ""));
  expect(sortedOrder(4, { column: 0, descending: false }, key)).toEqual([1, 0, 3, 2]);
  expect(sortedOrder(4, { column: 0, descending: true }, key)).toEqual([3, 0, 1, 2]);
  expect(columnOf("qty", values)).toEqual({ name: "qty", numeric: true, width: 5 });
  expect(columnOf("name", ["pear", "3"]).numeric).toBe(false);
  expect(toTsv([["a", "b\tc"], ['say "hi"', "x"]])).toBe('a\t"b\tc"\n"say ""hi"""\tx\n');
});

test("JSON Lines: a column for each key, lines that are no JSON, and the copy in the order shown", () => {
  const table = readRecords('{"id":2,"name":"b"}\n\n{"id":1,"tags":[1,2]}\nnot json\n[1]\n');
  expect(table.columns.map((column) => [column.name, column.numeric])).toEqual([["id", true], ["name", false], ["tags", false]]);
  expect(table.records.map((record) => record.line)).toEqual([1, 3, 4, 5]);
  expect(table.invalid).toBe(1);
  const order = recordOrder(table, { column: 0, descending: false });
  expect(order).toEqual([1, 0, 2, 3]);
  expect(recordsTsv(table, order)).toBe('id\tname\ttags\n1\t\t[1,2]\n2\tb\t\nnot json\n[1]\n');
  // A text that is not all of the file leaves out its last line, which may be cut.
  expect(readRecords('{"a":1}\n{"a":', false).records).toHaveLength(1);
});

test("a patch's files and lines, counted by its hunks", () => {
  const patch = [
    "From abc Mon Sep 17 00:00:00 2001", "Subject: [PATCH] two", "", "---",
    "diff --git a/a.ts b/a.ts", "--- a/a.ts", "+++ b/a.ts", "@@ -1,2 +1,2 @@", "-old", "+new", " same",
    "diff --git a/b.ts b/b.ts", "new file mode 100644", "--- /dev/null", "+++ b/b.ts", "@@ -0,0 +1,2 @@", "+++ looks like a header", "+two",
  ].join("\n");
  expect(patchCounts(patch)).toEqual({ files: 2, added: 3, deleted: 1 });
  expect(patchCounts("--- a\n+++ b\n@@ -1 +1 @@\n-a\n+b\n")).toEqual({ files: 1, added: 1, deleted: 1 });
});

test("a line too long to wrap", () => {
  expect(hasLongLine("a\n" + "x".repeat(50_000))).toBe(false);
  expect(hasLongLine("a\n" + "x".repeat(50_001) + "\nb")).toBe(true);
});
