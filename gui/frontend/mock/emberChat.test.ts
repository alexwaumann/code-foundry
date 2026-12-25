// @vitest-environment node
import { expect, it } from "vitest";
import { seededAgo } from "./emberChat";

const at = (h: number, m: number) => new Date(2026, 11, 25, h, m).getTime();
const midnight = at(0, 0);

it("keeps the seeded day of Ember in today, in the same order", () => {
  // In the afternoon the minutes are minutes.
  expect(seededAgo(at(14, 0))(121, 12).getTime()).toBe(at(11, 59) + 12_000);
  // Just after midnight two hours back would be yesterday: the chat and the task it closed stay today.
  const ago = seededAgo(at(0, 30));
  const story = [ago(125), ago(125, 6), ago(121), ago(121, 12), ago(120), ago(1)].map((d) => d.getTime());
  expect(story.every((t) => t >= midnight && t <= at(0, 30))).toBe(true);
  expect(story).toEqual([...story].sort((a, b) => a - b));
});
