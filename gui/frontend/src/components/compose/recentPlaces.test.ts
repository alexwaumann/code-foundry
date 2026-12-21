// @vitest-environment node
import { describe, expect, it } from "vitest";
import { fitPlaces, placeKey, placeOf, recentPlaces, type PlaceUse } from "./recentPlaces";

const use = (projectId: string, workspaceId: string, lastActivityAtMs: number | null, createdAtMs: number | null = 0): PlaceUse => ({ projectId, workspaceId, lastActivityAtMs, createdAtMs });
const keys = (threads: PlaceUse[], projects = ["a", "b", "c", "d"], workspaces = ["w1", "w2"]) => recentPlaces(threads, projects, workspaces).map(placeKey);

describe("recentPlaces", () => {
  it.each<[string, PlaceUse[], string[]]>([
    ["no threads: the registry, projects first", [], ["a", "b", "c"]],
    ["most recent first, each place once at its latest", [use("b", "", 10), use("c", "", 30), use("b", "", 40)], ["b", "c", "a"]],
    ["a workspace thread counts for the workspace, not its project", [use("a", "w2", 50), use("c", "", 20)], ["ws:w2", "c", "a"]],
    ["no last activity: the creation time", [use("a", "", null, 5), use("d", "", null, 9)], ["d", "a", "b"]],
    ["threads without a project count for nothing", [use("", "", 99), use("c", "", 1)], ["c", "a", "b"]],
    ["unregistered projects and removed workspaces are skipped", [use("gone", "", 99), use("a", "w-gone", 98), use("d", "", 1)], ["d", "a", "b"]],
    ["more than three worked in: the three latest", [use("a", "", 1), use("b", "", 2), use("c", "", 3), use("d", "", 4), use("a", "w1", 5)], ["ws:w1", "d", "c"]],
  ])("%s", (_name, threads, want) => {
    expect(keys(threads)).toEqual(want);
  });

  it("fills from workspaces once projects run out", () => {
    expect(keys([], ["a"], ["w1", "w2"])).toEqual(["a", "ws:w1", "ws:w2"]);
  });

  it("nothing registered: nothing to offer", () => {
    expect(keys([use("a", "", 1)], [], [])).toEqual([]);
  });

  it("placeOf reads placeKey back", () => {
    expect(placeOf(placeKey({ kind: "workspace", id: "w1" }))).toEqual({ kind: "workspace", id: "w1" });
    expect(placeOf(placeKey({ kind: "project", id: "a" }))).toEqual({ kind: "project", id: "a" });
  });
});

describe("fitPlaces", () => {
  // "or pick" is 50 wide, the gap 6, entries 100, 120 and 80: all three need 50+106+126+86 = 368.
  const w = (avail: number, entries = [100, 120, 80]) => fitPlaces({ avail, lead: 50, entries, gap: 6 });
  it.each<[string, number, { count: number; squeeze: boolean }]>([
    ["room for all three", 400, { count: 3, squeeze: false }],
    ["exactly enough", 368, { count: 3, squeeze: false }],
    ["half a pixel short still fits (fractional widths)", 367.6, { count: 3, squeeze: false }],
    ["a pixel short: two", 367, { count: 2, squeeze: false }],
    ["room for the first only", 200, { count: 1, squeeze: false }],
    ["not even the first whole: it stays, cut", 120, { count: 1, squeeze: true }],
  ])("%s", (_name, avail, want) => {
    expect(w(avail)).toEqual(want);
  });

  it("drops from the end: a wide second entry keeps a narrow third out too", () => {
    expect(w(300, [100, 200, 10])).toEqual({ count: 1, squeeze: false });
  });

  it("no entries: nothing", () => {
    expect(w(400, [])).toEqual({ count: 0, squeeze: false });
  });
});
