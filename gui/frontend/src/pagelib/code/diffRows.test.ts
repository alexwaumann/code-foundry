import { parseDiffFromFile, parsePatchFiles, type FileDiffMetadata } from "@pierre/diffs";
import { describe, expect, it } from "vitest";
import { headLineOf, hiddenAt, rangeOf, selectionOf } from "./diffRows";

const base = Array.from({ length: 30 }, (_, i) => `line ${String(i + 1)}`);
/** Line 10 is another, two are new after 11, and 25 is gone. */
const head = [...base.slice(0, 9), "ten", "line 11", "new a", "new b", ...base.slice(11, 24), ...base.slice(25)];
const text = (lines: string[]) => lines.join("\n") + "\n";
const whole = parseDiffFromFile({ name: "a.txt", contents: text(base) }, { name: "a.txt", contents: text(head) });
const patch = parsePatchFiles(["--- a/a.txt", "+++ b/a.txt", "@@ -9,4 +9,6 @@", " line 9", "-line 10", "+ten", " line 11", "+new a", "+new b", " line 12", "@@ -24,3 +26,2 @@", " line 24", "-line 25", " line 26", ""].join("\n"))[0]?.files[0] as FileDiffMetadata;

describe("selectionOf", () => {
  const read = (diff: FileDiffMetadata, side: "base" | "head", start: number, end: number, endSide?: "base" | "head", split = false) =>
    selectionOf("a.txt", diff, rangeOf({ path: "a.txt", side, start, end, ...(endSide && { endSide }) }), split);

  it.each([["both sides", whole], ["a patch", patch]])("has the lines between with their signs, of %s", (_, diff) => {
    expect(read(diff, "head", 9, 12)).toEqual({ path: "a.txt", side: "head", start: 9, end: 12, text: " line 9\n-line 10\n+ten\n line 11\n+new a" });
    expect(read(diff, "base", 10, 10, "head")).toEqual({ path: "a.txt", side: "base", start: 10, end: 10, endSide: "head", text: "-line 10\n+ten" });
    expect(read(diff, "base", 25, 25)).toMatchObject({ text: "-line 25" });
  });

  it("has one side's lines when they are side by side", () => {
    expect(read(whole, "head", 9, 11, undefined, true)?.text).toBe(" line 9\n+ten\n line 11");
    expect(read(whole, "base", 9, 11, undefined, true)?.text).toBe(" line 9\n-line 10\n line 11");
  });

  it("puts the first line first, whichever way they were selected", () => {
    expect(read(whole, "head", 11, 9)).toEqual(read(whole, "head", 9, 11));
    expect(read(whole, "head", 10, 10, "base")).toEqual(read(whole, "base", 10, 10, "head"));
  });

  it("has lines that the diff leaves out, when it knows them", () => {
    expect(read(whole, "head", 2, 3)?.text).toBe(" line 2\n line 3");
    expect(read(whole, "base", 29, 30)?.text).toBe(" line 29\n line 30");
    expect(read(patch, "head", 2, 3)).toBeNull();
    expect(read(whole, "head", 90, 91)).toBeNull();
  });
});

describe("headLineOf", () => {
  it.each([[1, 1], [9, 9], [10, null], [11, 11], [12, 14], [24, 26], [25, null], [26, 27], [30, 31]])("line %i is %s now", (line, want) => {
    expect(headLineOf(whole, line)).toBe(want);
    expect(headLineOf(patch, line)).toBe(want);
  });
});

describe("hiddenAt", () => {
  it("finds the lines left out that a line is among", () => {
    expect(hiddenAt(patch, "head", 4)).toEqual({ hunk: 0, fromStart: 4, fromEnd: 5 });
    expect(hiddenAt(patch, "base", 15)).toEqual({ hunk: 1, fromStart: 3, fromEnd: 9 });
    expect(hiddenAt(patch, "head", 17)).toEqual({ hunk: 1, fromStart: 3, fromEnd: 9 });
    expect(hiddenAt(patch, "head", 30)).toMatchObject({ hunk: 2, fromStart: 3 });
    expect(hiddenAt(patch, "head", 10)).toBeNull();
    expect(hiddenAt(patch, "base", 25)).toBeNull();
  });
});
