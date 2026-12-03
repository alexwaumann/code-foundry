import { describe, expect, it } from "vitest";
import { stepKey } from "./gotoList";

describe("stepKey", () => {
  it.each([
    ["down", ["a", "b", "c"], "a", 1, "b"],
    ["up", ["a", "b", "c"], "b", -1, "a"],
    ["down wraps to the first", ["a", "b", "c"], "c", 1, "a"],
    ["up wraps to the last", ["a", "b", "c"], "a", -1, "c"],
    ["unlisted, down: the first", ["a", "b"], "x", 1, "a"],
    ["unlisted, up: the last", ["a", "b"], "x", -1, "b"],
    ["no rows", [], "a", 1, ""],
  ] as const)("%s", (_name, keys, key, dir, want) => {
    expect(stepKey(keys, key, dir)).toBe(want);
  });
});
