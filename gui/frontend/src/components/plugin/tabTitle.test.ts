// @vitest-environment node
import { describe, expect, it } from "vitest";
import { MAX_TAB_TITLE, tabTitleOf } from "./tabTitle";

describe("tabTitleOf", () => {
  it.each([
    ["#142 Fix the thing", "#142 Fix the thing"],
    ["  two\nlines\tand\u0007 a bell ", "two lines and a bell"],
    ["   ", ""],
    ["", ""],
  ])("%j is %j", (text, want) => {
    expect(tabTitleOf(text)).toBe(want);
  });

  it("cuts a long title without splitting a character", () => {
    const title = tabTitleOf("😺".repeat(MAX_TAB_TITLE + 5));
    expect(Array.from(title)).toHaveLength(MAX_TAB_TITLE);
    expect(title.endsWith("😺")).toBe(true);
  });
});
