import { describe, expect, it } from "vitest";
import { fileCountLabel, LONG_LINE, MAX_LINE_PAINTS, paintedMatches } from "./fileFind";

describe("fileCountLabel", () => {
  it.each([
    { query: "", index: 0, total: 3, capped: false, want: "" },
    { query: "a", index: -1, total: 3, capped: false, want: "0 of 3" },
    { query: "a", index: 1, total: 3, capped: false, want: "2 of 3" },
    { query: "a", index: 0, total: 10000, capped: true, want: "1 of 10000+" },
    { query: "a", index: -1, total: 0, capped: false, want: "0 of 0" },
  ])("count label $want", ({ query, index, total, capped, want }) => {
    expect(fileCountLabel(query, index, total, capped)).toBe(want);
  });
});

describe("paintedMatches: what a line paints", () => {
  const range = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i);
  it.each<[string, number, number, number, number[]]>([
    ["a short line: every match", 80, 3, 1, [0, 1, 2]],
    ["a short line without the current one: every match", 80, 3, -1, [0, 1, 2]],
    ["no matches", 80, 0, -1, []],
    ["many matches: the bound around the current one", LONG_LINE, 1000, 500, range(400, MAX_LINE_PAINTS)],
    ["many matches, the current one near the start", LONG_LINE, 1000, 10, range(0, MAX_LINE_PAINTS)],
    ["many matches, the current one near the end", LONG_LINE, 1000, 990, range(800, MAX_LINE_PAINTS)],
    ["many matches, none current: the first ones", LONG_LINE, 1000, -1, range(0, MAX_LINE_PAINTS)],
    ["a long line (a minified file): nothing", 280_000, 2361, 1200, []],
    ["just over the limit: nothing", LONG_LINE + 1, 5, 0, []],
    ["at the limit: every match", LONG_LINE, 5, 0, [0, 1, 2, 3, 4]],
  ])("%s", (_name, length, count, current, want) => {
    expect(paintedMatches(length, count, current)).toEqual(want);
  });
});
