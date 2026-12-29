import { describe, expect, it } from "vitest";
import { formatSize, lineCount, linesLabel } from "./fileKind";

describe("sizes, lines, notices", () => {
  it("formatSize", () => {
    expect([79, 2048, 2_400_000, 4_400_000].map(formatSize)).toEqual(["79 B", "2 KB", "2.3 MB", "4.2 MB"]);
  });

  it.each([
    ["a whole read", 12, { truncated: false }, "12 lines"],
    ["one line", 1, { truncated: false }, "1 line"],
    ["cut at its end", 24644, { truncated: true }, "first 24644 lines"],
    ["cut at its start", 9, { truncated: false, truncatedStart: true }, "last 9 lines"],
    ["one line cut", 1, { truncated: true }, "first 1 line"],
  ] as const)("linesLabel: %s", (_n, n, read, want) => {
    expect(linesLabel(n, read)).toBe(want);
  });

  it("lineCount", () => {
    expect([lineCount(""), lineCount("a"), lineCount("a\n"), lineCount("a\nb"), lineCount("a\nb\n"), lineCount("\n\n")]).toEqual([0, 1, 1, 2, 2, 2]);
  });
});
