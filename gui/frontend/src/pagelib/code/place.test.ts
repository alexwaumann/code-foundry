// @vitest-environment node
import { describe, expect, it } from "vitest";
import { movedLine, movedRange, PLACES_KEY, savedPlace, withPlace } from "./place";

const lines = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `line ${String(from + i)}`);
const text = (...parts: (string | string[])[]) => parts.flat().join("\n") + "\n";
const file = text(lines(1, 100));

describe("movedLine", () => {
  it.each([
    ["the text is the same", file, 50, 50],
    ["lines go in above", text("new", "new 2", lines(1, 100)), 50, 52],
    ["lines go in just above", text(lines(1, 49), "line 5 is new", lines(50, 100)), 50, 51],
    ["lines go away above", text(lines(11, 100)), 50, 40],
    ["lines change below", text(lines(1, 60), "other"), 50, 50],
    ["lines go in above and below", text("new", lines(1, 70), "also new", lines(71, 100)), 50, 51],
    ["the line itself goes and more changes around it", text("new", lines(1, 48), lines(52, 80)), 50, 50],
    ["the file is shorter than that", "other\n", 50, 2],
    ["the file is empty", "", 50, 1],
  ])("follows the line when %s", (_, after, line, want) => {
    expect(movedLine(file, after, line)).toBe(want);
  });

  it("leaves the top of the file at its top", () => {
    expect(movedLine(file, text("new", lines(1, 100)), 1)).toBe(1);
  });

  it("takes the nearest of several blocks that are the same", () => {
    const block = ["if (x) {", "  y()", "}"];
    const before = text("a", block, "b", block, "c");
    expect(movedLine(before, text("new", "a", block, "b", block, "c2"), 6)).toBe(7);
  });

  it("moves both ends of a range and never turns it around", () => {
    expect(movedRange(file, text("new", lines(1, 100)), { start: 10, end: 12 })).toEqual({ start: 11, end: 13 });
    expect(movedRange(file, "one\n", { start: 10, end: 12 })).toEqual({ start: 2, end: 2 });
  });
});

describe("a page's places", () => {
  const place = { line: 9, offset: -3, left: 40, reveal: 2 };

  it("keeps a place beside what the page keeps itself", () => {
    const draft = withPlace({ filter: "x" }, "a.ts", place);
    expect(draft).toMatchObject({ filter: "x" });
    expect(savedPlace(draft, "a.ts")).toEqual(place);
    expect(savedPlace(draft, "toString")).toBeUndefined();
  });

  it("starts from nothing when the draft is no record, and ignores a place it cannot read", () => {
    expect(withPlace("text", "a.ts", place)).toEqual({ [PLACES_KEY]: { "a.ts": place } });
    expect(withPlace([1], "a.ts", place)).toEqual({ [PLACES_KEY]: { "a.ts": place } });
    expect(savedPlace({ [PLACES_KEY]: { "a.ts": { line: "9" } } }, "a.ts")).toBeUndefined();
    expect(savedPlace(null, "a.ts")).toBeUndefined();
  });

  it("forgets the file read longest ago first", () => {
    let draft: unknown = null;
    for (let i = 0; i < 50; i++) draft = withPlace(draft, `${String(i)}.ts`, place);
    draft = withPlace(draft, "0.ts", place);
    draft = withPlace(draft, "new.ts", place);
    expect(savedPlace(draft, "0.ts")).toEqual(place);
    expect(savedPlace(draft, "1.ts")).toBeUndefined();
    expect(savedPlace(draft, "new.ts")).toEqual(place);
  });
});
