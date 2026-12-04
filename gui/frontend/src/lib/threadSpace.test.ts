import { describe, expect, it } from "vitest";
import { livesInNoSpace } from "./threadSpace";

describe("livesInNoSpace", () => {
  it.each([
    { archived: false, tabOpen: false, want: false },
    { archived: false, tabOpen: true, want: false },
    { archived: true, tabOpen: true, want: false },
    { archived: true, tabOpen: false, want: true },
  ])("archived $archived, tab open $tabOpen: $want", ({ archived, tabOpen, want }) => {
    expect(livesInNoSpace(archived, tabOpen)).toBe(want);
  });
});
