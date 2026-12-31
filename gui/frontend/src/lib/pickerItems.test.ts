import { describe, expect, it } from "vitest";
import { parsePickerItems, pickerHits, type PickerRow } from "./pickerItems";

const row = (id: string, name: string, more: Partial<PickerRow> = {}): PickerRow => ({ id, name, icon: "", detail: "", group: "", disabled: "", ...more });

describe("a pick's rows", () => {
  it("reads the rows the daemon checked, and nothing else", () => {
    expect(parsePickerItems(`[{"id":"a","name":"A","detail":"d","group":"G","disabled":"why"}]`)).toEqual([row("a", "A", { detail: "d", group: "G", disabled: "why" })]);
    for (const bad of [undefined, "", "{}", "[]", `[{"id":"a"}]`, `[{"name":"A"}]`, `[1]`]) expect(parsePickerItems(bad)).toBeNull();
  });

  it("keeps each group's rows together under it, ungrouped first, groups as they first come", () => {
    const rows = [row("1", "one", { group: "B" }), row("2", "two"), row("3", "three", { group: "A" }), row("4", "four", { group: "B" })];
    expect(pickerHits(rows, "").map((h) => h.row.id)).toEqual(["2", "1", "4", "3"]);
  });

  it("ranks names as Go to Thread does within a group, then matches the muted text and the group", () => {
    const rows = [row("a", "release notes"), row("b", "notes"), row("c", "notes draft"), row("d", "other", { detail: "notes in it" }), row("e", "none")];
    const hits = pickerHits(rows, "notes");
    expect(hits.map((h) => h.row.id)).toEqual(["b", "c", "a", "d"]);
    expect(hits[0]?.match).toEqual([0, 5]);
    expect(hits[3]?.match).toBeNull();
    expect(pickerHits([row("x", "main", { group: "Remote" })], "remote").map((h) => h.row.id)).toEqual(["x"]);
    // Inside a word of the muted text or the group is no match: "a" is in "Team", and keeps nothing.
    expect(pickerHits([row("k", "Kim", { group: "Team", detail: "Away today" })], "eam").map((h) => h.row.id)).toEqual([]);
    expect(pickerHits([row("k", "Kim", { group: "Team", detail: "Away today" })], "tod").map((h) => h.row.id)).toEqual(["k"]);
  });
});
