import { describe, expect, it } from "vitest";
import { hasLongLine } from "./longLines";

describe("hasLongLine", () => {
  it.each([
    ["empty", "", false],
    ["short lines", "abc\ndef\n", false],
    ["exactly the limit", "x".repeat(10), false],
    ["one over, as the last line with no newline", `a\n${"x".repeat(11)}`, true],
    ["one over, first of several", `${"x".repeat(11)}\nb\nc\n`, true],
    ["long in all but no line over", `${"x".repeat(10)}\n${"y".repeat(10)}\n${"z".repeat(10)}`, false],
    ["a CRLF line counts its \\r", `${"x".repeat(10)}\r\n`, true],
  ])("%s", (_n, text, want) => {
    expect(hasLongLine(text, 10)).toBe(want);
  });
});
