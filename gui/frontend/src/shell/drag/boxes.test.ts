import { describe, expect, it } from "vitest";
import { clipBox } from "./boxes";

describe("clipBox", () => {
  const strip = { left: 100, top: 10, right: 400, bottom: 40 };
  it.each([
    { name: "inside: unchanged", box: { left: 120, top: 12, right: 200, bottom: 38 }, want: { left: 120, top: 12, right: 200, bottom: 38 } },
    { name: "cut at the left end", box: { left: 60, top: 12, right: 140, bottom: 38 }, want: { left: 100, top: 12, right: 140, bottom: 38 } },
    { name: "cut at the right end", box: { left: 380, top: 12, right: 460, bottom: 38 }, want: { left: 380, top: 12, right: 400, bottom: 38 } },
    { name: "wholly before it: none", box: { left: 0, top: 12, right: 90, bottom: 38 }, want: null },
    { name: "wholly after it: none", box: { left: 420, top: 12, right: 500, bottom: 38 }, want: null },
    { name: "touching its end: none", box: { left: 400, top: 12, right: 480, bottom: 38 }, want: null },
  ])("$name", ({ box, want }) => {
    expect(clipBox(box, strip)).toEqual(want);
  });
});
