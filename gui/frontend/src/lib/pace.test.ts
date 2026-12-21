// @vitest-environment node
import { describe, expect, it } from "vitest";
import { listPace } from "./pace";

describe("listPace", () => {
  it.each([
    [0, 250],
    [60, 250],
    [125, 250],
    [130, 500],
    [500, 1000],
    [1400, 3000],
    [60000, 3000],
  ])("a read of %ims waits %ims", (took, want) => {
    expect(listPace(took)).toBe(want);
  });
});
