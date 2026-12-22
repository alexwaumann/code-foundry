import { describe, expect, it } from "vitest";
import type { RecentDictation } from "@/api/picker";
import { byDay, dayHeading, dictationDetail, dictationTime, searchDictations, step } from "./model";

const now = new Date(2026, 9, 8, 14, 30).getTime();
const at = (day: number, hour: number, minute = 0) => new Date(2026, 9, day, hour, minute).getTime();
const d = (id: number, over: Partial<RecentDictation> = {}): RecentDictation => ({ id, text: `Dictation ${String(id)}`, atMs: now, seconds: 9.4, app: "Slack", fate: "pasted", ...over });

describe("searchDictations", () => {
  const items = [d(3, { text: "Café opens\nat nine" }), d(2, { app: "Mail" }), d(1)];
  it.each([
    ["", [3, 2, 1]],
    ["   ", [3, 2, 1]],
    ["cafe NINE", [3]],
    ["mail", [2]],
    ["mail 2", [2]],
    ["mail 3", []],
  ])("%j", (query, ids) => {
    expect(searchDictations(items, query).map((x) => x.id)).toEqual(ids);
  });
});

describe("days and times", () => {
  it.each([
    [at(8, 14, 28), "Today", "2m ago"],
    [at(8, 14, 30), "Today", "just now"],
    [at(8, 0, 5), "Today", "14h ago"],
    [at(7, 23, 59), "Yesterday", "11:59 PM"],
    [at(7, 16, 12), "Yesterday", "4:12 PM"],
    [at(5, 9), "Monday", "9:00 AM"],
    [at(1, 9), "October 1", "9:00 AM"],
    [at(8, 14, 31), "Today", "just now"], // a clock set back
  ])("%i is %s, %s", (ms, heading, time) => {
    expect(dayHeading(ms, now)).toBe(heading);
    expect(dictationTime(ms, now).replace("\u202f", " ")).toBe(time);
  });

  it("groups by day in the order they came", () => {
    const groups = byDay([d(4), d(3, { atMs: at(8, 9) }), d(2, { atMs: at(7, 9) }), d(1, { atMs: at(1, 9) })], now);
    expect(groups.map((g) => [g.heading, g.items.map((x) => x.id)])).toEqual([["Today", [4, 3]], ["Yesterday", [2]], ["October 1", [1]]]);
  });
});

describe("dictationDetail", () => {
  it.each([
    [{}, "Slack · 9s of speech"],
    [{ seconds: 0.4 }, "Slack · 1s of speech"],
    [{ seconds: 75, app: "" }, "1m 15s of speech"],
    [{ fate: "copied" as const }, "Left on the clipboard · Slack · 9s of speech"],
    [{ fate: "lost" as const }, "Not pasted · Slack · 9s of speech"],
  ])("%j", (over, want) => {
    expect(dictationDetail(d(1, over))).toBe(want);
  });
});

describe("step", () => {
  const items = [d(3), d(2), d(1)];
  it.each([
    [3, 1, 2],
    [3, -1, 3],
    [1, 1, 1],
    [9, 1, 3],
    [null, 1, 3],
  ])("from %j by %i", (id, by, want) => {
    expect(step(items, id, by)).toBe(want);
  });
  it("has none in an empty list", () => {
    expect(step([], null, 1)).toBeNull();
  });
});
