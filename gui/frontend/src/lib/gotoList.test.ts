import { expect, it } from "vitest";
import { gotoLines, isTitle } from "./gotoList";

// Each run of one group starts with its title; rows in no group ("") have none, and a page
// without groups has rows only.
it.each([
  ["no groups", undefined, [{ index: 0 }, { index: 1 }, { index: 2 }]],
  ["one title per run", (g: string) => g, [{ title: "a" }, { index: 0 }, { index: 1 }, { title: "b" }, { index: 2 }]],
] as const)("%s", (_what, groupOf, want) => {
  expect(gotoLines(["a", "a", "b"], groupOf)).toEqual(want);
});

it("gives rows in no group no title, and titles a group again after another", () => {
  const lines = gotoLines(["a", "", "a"], (g) => g);
  expect(lines).toEqual([{ title: "a" }, { index: 0 }, { index: 1 }, { title: "a" }, { index: 2 }]);
  expect(lines.map(isTitle)).toEqual([true, false, false, true, false]);
  expect(isTitle(undefined)).toBe(false);
});
