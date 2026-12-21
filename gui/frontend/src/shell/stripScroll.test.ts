// @vitest-environment node
import { describe, expect, it } from "vitest";
import { scrollToShow, spanOf } from "./stripScroll";

describe("scrollToShow", () => {
  const strip = { start: 100, end: 300 };
  it.each([
    { name: "inside: no scroll", item: { start: 150, end: 200 }, want: 0 },
    { name: "touching the padded ends: no scroll", item: { start: 101, end: 299 }, want: 0 },
    { name: "before the start: back by the overhang and the pad", item: { start: 40, end: 90 }, want: -61 },
    { name: "partly before the start", item: { start: 95, end: 140 }, want: -6 },
    { name: "after the end: on by the overhang and the pad", item: { start: 320, end: 380 }, want: 81 },
    { name: "partly after the end", item: { start: 280, end: 310 }, want: 11 },
    { name: "longer than the strip, after it: its start shows", item: { start: 250, end: 600 }, want: 149 },
    { name: "longer than the strip, before it: its start shows", item: { start: -200, end: 400 }, want: -301 },
  ])("$name", ({ item, want }) => {
    expect(scrollToShow(strip, item, 1)).toBe(want);
  });

  it("with no pad, the strip's own ends", () => {
    expect(scrollToShow(strip, { start: 280, end: 300 })).toBe(0);
    expect(scrollToShow(strip, { start: 90, end: 120 })).toBe(-10);
  });
});

describe("spanOf", () => {
  const r = { left: 1, right: 2, top: 3, bottom: 4 };
  it("takes the box's extent along the strip's axis", () => {
    expect(spanOf(r, false)).toEqual({ start: 1, end: 2 });
    expect(spanOf(r, true)).toEqual({ start: 3, end: 4 });
  });
});
