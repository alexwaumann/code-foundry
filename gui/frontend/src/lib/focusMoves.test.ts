import { describe, expect, it } from "vitest";
import { focusMoves } from "./focusMoves";

describe("focusMoves", () => {
  it.each([
    { name: "nothing after the request", after: [], moved: false },
    { name: "a focus change from the request's own gesture (a menu closing)", after: ["moved"], moved: false },
    { name: "a press that moves nothing (typing where the keyboard is)", after: ["input"], moved: false },
    { name: "a press, then the focus changes", after: ["input", "moved"], moved: true },
    { name: "a press, then the focus changes and comes back", after: ["input", "moved", "moved"], moved: true },
  ] as const)("$name: moved $moved", ({ after, moved }) => {
    const m = focusMoves();
    // The press that makes the request and what it focused come before the mark.
    m.input();
    m.moved();
    const mark = m.mark();
    for (const step of after) m[step]();
    expect(m.movedSince(mark)).toBe(moved);
  });

  it("a later request starts afresh", () => {
    const m = focusMoves();
    const first = m.mark();
    m.input();
    m.moved();
    const second = m.mark();
    expect([m.movedSince(first), m.movedSince(second)]).toEqual([true, false]);
  });
});
