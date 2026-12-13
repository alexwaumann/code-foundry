import { expect, it } from "bun:test";
import type { PatchFile } from "@cf/view";
import { contextLines, matchingFiles, patchRows } from "../src/patch";

const file: PatchFile = {
  path: "src/now.ts", previousPath: "src/before.ts", status: "renamed", added: 3, deleted: 2, binary: false,
  hunks: [
    { heading: "@@ first", oldStart: 1, newStart: 1, blocks: [
      { type: "context", lines: ["two\n"] }, { type: "change", before: ["old\n"], after: ["a\n", "b\n", "c\n"] },
    ] },
    { heading: "@@ second", oldStart: 4, newStart: 6, blocks: [{ type: "change", before: ["deleted\n"], after: [] }] },
  ],
};
const contents = { text: "one\ntwo\na\nb\nc\nfour\nend", notFound: false, binary: false, truncated: false };

it("numbers both sides across unequal changes, context, and a deletion", () => {
  const split = patchRows(file, true);
  expect(split.count).toBe(7);
  expect(split.at(0)).toEqual({ heading: "@@ first" });
  expect(split.at(1)).toMatchObject({ old: 2, next: 2, context: true });
  expect(split.at(2)).toEqual({ old: 3, next: 3, before: "old\n", after: "a\n" });
  expect(split.at(4)).toEqual({ next: 5, after: "c\n" });
  expect(split.at(6)).toEqual({ old: 5, before: "deleted\n" });
  expect(split.at(7)).toBeUndefined();
  const unified = patchRows(file, false);
  expect(unified.count).toBe(8);
  expect(unified.at(2)).toEqual({ old: 3, before: "old\n" });
  expect(unified.at(3)).toEqual({ next: 3, after: "a\n" });
});

it("reveals verified context from the exact new file, including an unterminated last line", () => {
  const rows = patchRows(file, true, contextLines(file, contents));
  expect(rows.count).toBe(8);
  expect(rows.at(0)).toMatchObject({ old: 1, next: 1, after: "one\n" });
  expect(rows.at(5)).toMatchObject({ old: 4, next: 6, after: "four\n" });
  expect(rows.at(7)).toMatchObject({ old: 6, next: 7, after: "end" });
  for (const bad of [{ binary: true }, { notFound: true }, { truncated: true }, { text: "other" },
    { text: contents.text.replace("two", "changed") }, { text: contents.text.replace("b", "x") }]) {
    expect(() => contextLines(file, { ...contents, ...bad })).toThrow();
  }
});

it("finds both names of a rename and indexes large ranges without building every row", () => {
  expect(matchingFiles([file], " Before")).toEqual([file]);
  expect(matchingFiles([file], "now")).toEqual([file]);
  expect(matchingFiles([file], "nothing")).toEqual([]);
  const head = Array<string>(100000).fill("item\n");
  const rows = patchRows({ ...file, hunks: [] }, false, head);
  expect(rows.at(99999)).toMatchObject({ old: 100000, next: 100000 });
  expect(rows.at(100000)).toBeUndefined();
});

it("keeps aligned inserts in the right column but groups unified removals first", () => {
  const aligned: PatchFile = { ...file, hunks: [{ heading: "@@", oldStart: 0, newStart: 0, blocks: [
    { type: "change", before: [], after: ["top"] }, { type: "change", before: ["old"], after: ["new"] },
  ] }] };
  expect(patchRows(aligned, true).at(1)).toEqual({ next: 1, after: "top" });
  const unified = patchRows(aligned, false);
  expect(unified.at(1)).toEqual({ old: 1, before: "old" });
  expect(unified.at(2)).toEqual({ next: 1, after: "top" });
  expect(unified.at(3)).toEqual({ next: 2, after: "new" });
});

it("locates review lines on the correct side without matching gaps or split padding", () => {
  for (const split of [true, false]) {
    const rows = patchRows(file, split);
    expect(rows.locate({ side: "old", line: 3 })).toBe(2);
    expect(rows.locate({ side: "next", line: 3 })).toBe(split ? 2 : 3);
    expect(rows.locate({ side: "old", line: 4 })).toBe(-1);
    expect(rows.locate({ side: "next", line: 6 })).toBe(-1);
    expect(rows.locate({ side: "old", line: 5 })).toBe(rows.count - 1);
  }
});
