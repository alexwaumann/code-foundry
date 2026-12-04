import { describe, expect, it } from "vitest";
import type { LayoutState, PaneEntry, SpaceEntry } from "@/stores/layout";
import { layoutAllows } from "./paletteGates";

type Gate = Parameters<typeof layoutAllows>[1];

const paneOf = (id: string, tabs: number): PaneEntry => ({ id, spaceId: "sp-a", tabIds: Array.from({ length: tabs }, (_, i) => `t-${String(i)}`), active: "t-0" });
const spaceOf = (id: string, focus: string): SpaceEntry => ({ id, name: id, focus, mru: [], drafts: [] });

/** Spaces sp-a.. (sp-a current); sp-a's focused pane has `tabs` tabs, or no pane when null. */
function layout(spaces: number, tabs: number | null, loaded = true): Gate {
  const ids = Array.from({ length: spaces }, (_, i) => `sp-${String.fromCharCode(97 + i)}`);
  const panes: LayoutState["panes"] = tabs === null ? {} : { "p-1": paneOf("p-1", tabs) };
  return {
    loaded,
    spaceOrder: ids,
    currentSpaceId: "sp-a",
    spaces: Object.fromEntries(ids.map((id) => [id, spaceOf(id, id === "sp-a" && tabs !== null ? "p-1" : "")])),
    panes,
  };
}

describe("layoutAllows", () => {
  it.each([
    ["pane.split, no pane", "pane.split", layout(1, null), false],
    ["pane.split, one tab", "pane.split", layout(1, 1), false],
    ["pane.split, two tabs", "pane.split", layout(1, 2), true],
    ["space.remove, one space", "space.remove", layout(1, 2), false],
    ["space.remove, two spaces", "space.remove", layout(2, 2), true],
    ["space.remove, layout not loaded", "space.remove", layout(0, null, false), true],
    ["pane.split, layout not loaded", "pane.split", layout(0, null, false), true],
    ["an unrelated command, one space and no pane", "project.refresh", layout(1, null), true],
  ])("%s", (_name, name, s, want) => {
    expect(layoutAllows(name, s)).toBe(want);
  });
});
