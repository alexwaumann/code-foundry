import { describe, expect, test } from "bun:test";
import { age, besideContents, commitRows, filterFiles, firstChange, fitTop, markOf, splitPath, step } from "../src/rows.ts";

test("a path's folder and name", () => {
  expect(splitPath("src/a/b.ts")).toEqual({ folder: "src/a/", name: "b.ts" });
  expect(splitPath("b.ts")).toEqual({ folder: "", name: "b.ts" });
  expect(splitPath("vendor/lib/")).toEqual({ folder: "vendor/", name: "lib/" });
});

describe("the list", () => {
  const files = [{ path: "a.ts" }, { path: "src/b.ts", oldPath: "lib/Old.ts" }, { path: "c.ts" }];
  test("is filtered by both paths of a rename", () => {
    expect(filterFiles(files, " old ")).toEqual([files[1]!]);
    expect(filterFiles(files, "")).toBe(files);
  });
  test("is walked to its ends, and from the top when the file is not in it", () => {
    expect(step(files, "a.ts", 1)).toBe(files[1]!);
    expect(step(files, "a.ts", -1)).toBeUndefined();
    expect(step(files, "c.ts", 1)).toBeUndefined();
    expect(step(files, "gone.ts", 1)).toBe(files[0]!);
  });
  test("above the diff leaves room for the code, and folds when that is too little", () => {
    expect(fitTop(900, 40, true, 0)).toEqual({ rows: 5, folded: false });
    expect(fitTop(420, 40, true, 0)).toEqual({ rows: 2, folded: false });
    expect(fitTop(380, 40, true, 0)).toEqual({ rows: 2, folded: true });
    expect(fitTop(340, 1, false, 0)).toEqual({ rows: 2, folded: false });
  });
  test("of commits takes a third", () => {
    expect(commitRows(20, 900, true)).toBe(8);
    expect(commitRows(20, 900, false)).toBe(3);
    expect(commitRows(20, 300, true)).toBe(3);
    expect(commitRows(1, 300, true)).toBe(1);
  });
});

test("ages", () => {
  const now = Date.parse("2026-01-31T00:00:00Z");
  const of = (days: number) => age(new Date(now - days * 86_400_000).toISOString(), now);
  expect([0, 5 / 1440, 3 / 24, 13, 14, 59, 60, 365].map(of)).toEqual(["now", "5m", "3h", "13d", "2w", "8w", "2mo", "1y"]);
});

test("the first changed line", () => {
  expect(firstChange("a\nb\nc\n", "a\nB\nc\n")).toBe(2);
  expect(firstChange("a\n", "a\nb\n")).toBe(2);
  expect(firstChange(null, "a\n")).toBeUndefined();
});

test("a file whose contents are the same is listed for something else", () => {
  const mode = { baseMode: "100644", headMode: "100755" };
  const said = "Its mode changed from 100644 to 100755.";
  expect(besideContents({ path: "bin/run.sh", status: "modified", patch: "", ...mode })).toBe(said);
  expect(besideContents({ path: "bin/run.sh", status: "modified", added: 0, deleted: 0, ...mode })).toBe(said);
  expect(besideContents({ path: "empty", status: "added", patch: "diff --git a/empty b/empty\nnew file mode 100644\n" })).toBeUndefined();
  const file = { path: "bin/run.sh", status: "modified", added: 0, deleted: 0 } as const;
  expect(besideContents(file)).toBe("Something else about the file changed.");
  // Their contents did change: past the first MiB, or between the list and the read.
  for (const more of [{ truncated: true }, { added: 1 }, { status: "conflicted" }] as const) expect(besideContents({ ...file, ...more })).toBeUndefined();
});

test("the lines that the tab was opened at are marked in their file alone", () => {
  expect(markOf({ path: "a.ts", line: 40 }, "a.ts")).toEqual({ path: "a.ts", side: "head", start: 40, end: 40 });
  expect(markOf({ path: "a.ts", line: 40, endLine: 44, side: "base" }, "a.ts")).toEqual({ path: "a.ts", side: "base", start: 40, end: 44 });
  // A range that ends before it starts is the one line.
  expect(markOf({ path: "a.ts", line: 40, endLine: 3 }, "a.ts")).toEqual({ path: "a.ts", side: "head", start: 40, end: 40 });
  expect(markOf({ path: "a.ts", line: 40 }, "b.ts")).toBeNull();
  expect(markOf({ path: "a.ts" }, "a.ts")).toBeNull();
  expect(markOf(undefined, "a.ts")).toBeNull();
});
