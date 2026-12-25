// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { CompareFileView } from "@/api/compare";
import { buildFileRows, CODE_MIN, fileTotals, filterRows, lineShown, stepRow, TOP_ROWS, topListFit } from "./changes";

const file = (path: string, o: Partial<CompareFileView> = {}): CompareFileView => ({ path, oldPath: "", status: "M", added: 1, deleted: 1, binary: false, submodule: false, ...o });

describe("buildFileRows", () => {
  it("conflicts first, the rest in the daemon's order", () => {
    const rows = buildFileRows([file("a.ts"), file("b.ts", { status: "U" }), file("c.ts")]);
    expect(rows.map((r) => r.path)).toEqual(["b.ts", "a.ts", "c.ts"]);
    expect(rows[0]).toMatchObject({ conflict: true, key: "f:b.ts", name: "b.ts", dir: "" });
  });
});

describe("fileTotals", () => {
  it("counts", () => {
    expect(fileTotals([file("a", { added: 2, deleted: 3 }), file("b", { added: 4, deleted: 0 })])).toEqual({ count: 2, added: 6, deleted: 3 });
  });
});

describe("filterRows", () => {
  const rows = buildFileRows([file("src/Tree.ts"), file("docs/new.md", { oldPath: "docs/old.md", status: "R" })]);
  it.each([
    ["", 2],
    ["  ", 2],
    ["tree", 1],
    ["SRC/", 1],
    ["old.md", 1],
    ["nope", 0],
  ])("%j finds %i", (q, n) => {
    expect(filterRows(rows, q)).toHaveLength(n);
  });
});

describe("stepRow", () => {
  const rows = buildFileRows([file("a"), file("b"), file("c")]);
  it("steps, and stops at the ends", () => {
    expect(stepRow(rows, rows[1] ?? null, 1)?.path).toBe("c");
    expect(stepRow(rows, rows[1] ?? null, -1)?.path).toBe("a");
    expect(stepRow(rows, rows[2] ?? null, 1)).toBeNull();
    expect(stepRow(rows, rows[0] ?? null, -1)).toBeNull();
    expect(stepRow([], null, 1)).toBeNull();
  });
});

describe("topListFit with something under the rows", () => {
  it("leaves the code its share", () => {
    expect(topListFit(800, 30, 10, false).rows).toBe(5);
    expect(topListFit(420, 30, 10, false).rows).toBe(3);
    expect(topListFit(420, 30, 10, false, 32).rows).toBe(2);
    expect(topListFit(420, 30, 10, false, 122)).toEqual({ rows: 2, fold: true });
  });
});

describe("topListFit", () => {
  const ROW = 30;
  const CHROME = 44 + 36 + 48;
  it.each([
    // height, files, filter, rows, fold
    ["tall: the most it shows", 900, 8, true, TOP_ROWS, false],
    ["a stacked group at 1280x800", 386, 8, true, 2, true],
    ["the same, without a filter", 386, 4, false, 2, false],
    ["short", 300, 8, true, 2, true],
    ["short, one file that still fits", 340, 1, false, 2, false],
    ["no room even for that", 200, 1, false, 2, true],
  ])("%s", (_name, height, files, filter, rows, fold) => {
    expect(topListFit(height, ROW, files, filter)).toEqual({ rows, fold });
  });

  it("an unfolded list never leaves the code less than CODE_MIN when it fits by itself", () => {
    for (let height = 200; height < 1000; height += 7) {
      const filter = true;
      const fit = topListFit(height, ROW, 100, filter);
      if (!fit.fold) expect(height - CHROME - 32 - fit.rows * ROW).toBeGreaterThanOrEqual(CODE_MIN);
    }
  });
});

describe("lineShown", () => {
  // Lines 10 to 16 of the base and 10 to 18 of the head, and the head's 40 to 42.
  const hunks = [{ deletionStart: 10, deletionCount: 7, additionStart: 10, additionCount: 9 }, { deletionStart: 38, deletionCount: 3, additionStart: 40, additionCount: 3 }];
  it.each([
    [10, "head", true], [18, "head", true], [19, "head", false], [17, "base", false], [16, "base", true],
    [41, "head", true], [41, "base", false], [1, "head", false],
  ] as const)("line %i of the %s side: %s", (line, side, shown) => {
    expect(lineShown(hunks, line, side)).toBe(shown);
  });
});
