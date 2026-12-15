import { describe, expect, test } from "bun:test";
import { age, commitRows, filterFiles, firstChange, fitTop, inOrder, splitPath, step } from "../src/rows.ts";

test("a path's folder and name", () => {
  expect(splitPath("src/a/b.ts")).toEqual({ folder: "src/a/", name: "b.ts" });
  expect(splitPath("b.ts")).toEqual({ folder: "", name: "b.ts" });
  expect(splitPath("vendor/lib/")).toEqual({ folder: "vendor/", name: "lib/" });
});

describe("the list", () => {
  const files = [{ path: "a.ts" }, { path: "src/b.ts", oldPath: "lib/Old.ts" }, { path: "c.ts" }];
  test("has conflicts first, and untracked files among the others", () => {
    const of = (path: string, status: "modified" | "untracked" | "conflicted") => ({ path, status });
    expect(inOrder([of("z.ts", "conflicted"), of("b.ts", "modified"), of("c.ts", "modified"), of(".env", "untracked")]).map(({ path }) => path)).toEqual(["z.ts", ".env", "b.ts", "c.ts"]);
  });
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
