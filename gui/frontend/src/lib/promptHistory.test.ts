// @vitest-environment node
import { describe, expect, it } from "vitest";
import { hitRanges, moveSelection, nextScope, opensPicker, pickerAction, type PickerKeyEvent } from "./promptHistory";

function key(k: string, mods: Partial<Omit<PickerKeyEvent, "key">> = {}): PickerKeyEvent {
  return { key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods };
}

describe("pickerAction", () => {
  it.each<[string, PickerKeyEvent, boolean, ReturnType<typeof pickerAction>]>([
    ["Up moves up", key("ArrowUp"), true, { kind: "move", by: -1 }],
    ["Down moves down", key("ArrowDown"), true, { kind: "move", by: 1 }],
    ["Enter uses", key("Enter"), true, { kind: "use" }],
    ["Escape closes", key("Escape"), true, { kind: "close" }],
    ["cmd+Enter shows", key("Enter", { metaKey: true }), true, { kind: "show" }],
    ["cmd+C copies", key("c", { metaKey: true }), true, { kind: "copy" }],
    ["cmd+C with a selection copies the selection", key("c", { metaKey: true }), false, null],
    ["cmd+S cycles the scope", key("s", { metaKey: true }), true, { kind: "scope" }],
    ["cmd+S with caps lock", key("S", { metaKey: true }), true, { kind: "scope" }],
    ["Shift+Enter is the editor's", key("Enter", { shiftKey: true }), true, null],
    ["cmd+shift+S is not the picker's", key("s", { metaKey: true, shiftKey: true }), true, null],
    ["ctrl+Enter is not the picker's", key("Enter", { ctrlKey: true }), true, null],
    ["a letter filters", key("a"), true, null],
    ["Backspace edits the filter", key("Backspace"), true, null],
    ["cmd+A selects the filter", key("a", { metaKey: true }), true, null],
  ])("%s", (_name, e, selectionEmpty, want) => {
    expect(pickerAction(e, selectionEmpty)).toEqual(want);
  });
});

describe("opensPicker", () => {
  it.each<[string, PickerKeyEvent, boolean, boolean]>([
    ["Up in an empty composer", key("ArrowUp"), true, true],
    ["Up when the composer may not open it", key("ArrowUp"), false, false],
    ["Shift+Up selects", key("ArrowUp", { shiftKey: true }), true, false],
    ["cmd+Up moves the caret", key("ArrowUp", { metaKey: true }), true, false],
    ["Down never opens", key("ArrowDown"), true, false],
  ])("%s", (_name, e, canOpen, want) => {
    expect(opensPicker(e, canOpen)).toBe(want);
  });
});

describe("moveSelection", () => {
  it.each([
    [0, 1, 3, 1],
    [2, 1, 3, 0],
    [0, -1, 3, 2],
    [1, -1, 3, 0],
    [0, 1, 0, 0],
    [0, -1, 1, 0],
  ] as const)("from %i by %i of %i is %i", (from, by, count, want) => {
    expect(moveSelection(from, by, count)).toBe(want);
  });
});

describe("nextScope", () => {
  it.each([
    ["thread", true, "project"],
    ["project", true, "all"],
    ["all", true, "thread"],
    ["project", false, "all"],
    ["all", false, "project"],
  ] as const)("%s (thread scope %s) -> %s", (from, threadScope, want) => {
    expect(nextScope(from, threadScope)).toBe(want);
  });
});

describe("hitRanges", () => {
  it.each<[string, string, string, [number, number][]]>([
    ["no query", "The PR badge", "", []],
    ["blank query", "The PR badge", "  ", []],
    ["one hit, any case", "The PR Badge", "badge", [[7, 12]]],
    ["every hit", "badge and badge", "badge", [[0, 5], [10, 15]]],
    ["not overlapping", "aaaa", "aa", [[0, 2], [2, 4]]],
    ["trimmed", "fix the race", " race ", [[8, 12]]],
    ["none", "fix the race", "flake", []],
  ])("%s", (_name, text, query, want) => {
    expect(hitRanges(text, query)).toEqual(want);
  });
});
