import { describe, expect, it } from "vitest";
import type { UndoView } from "@/api/undo";
import { themeCardUndo, type ThemeCardUndo } from "./themeCards";

// The card's Undo from the daemon's undo of the save (internal/command commands_theme_undo.go):
// where undo.list says what it took stands, and whether the card's item says it was used.
const names: Record<string, string> = { ocean: "Ocean", nord: "Nord" };
const name = (id: string) => names[id] ?? id;
const other: ThemeCardUndo = { scheme: "dark", id: "ocean", previous: "nord", undoId: "u-1", undone: false };
const own: ThemeCardUndo = { ...other, previous: "ocean" };
const listed = (stands?: UndoView["stands"], why?: string): UndoView => ({ id: "u-1", label: "Ocean applied to dark", action: "Undo", ...(stands && { stands }), ...(why && { why }) });

describe("themeCardUndo", () => {
  it.each([
    { name: "back to another theme", card: other, u: listed("as-left"), want: { kind: "undo", undo: listed("as-left"), tip: "Back to Nord" } },
    { name: "its own colours back: no tooltip", card: own, u: listed("as-left"), want: { kind: "undo", undo: listed("as-left"), tip: null } },
    { name: "the slot is back on it", card: other, u: listed("as-before", "the dark theme is Nord again"), want: { kind: "undone", tip: "The dark theme is Nord again" } },
    { name: "its colours are back", card: own, u: listed("as-before"), want: { kind: "undone", tip: "Ocean has its previous colors again" } },
    { name: "used, whoever used it", card: { ...other, undone: true }, u: undefined, want: { kind: "undone", tip: "The dark theme is Nord again" } },
    { name: "the slot moved on", card: other, u: listed("moved", "the dark theme is Dracula now"), want: { kind: "none" } },
    { name: "what it puts back is gone", card: other, u: listed("gone", "nord was deleted"), want: { kind: "gone", tip: "Nord was deleted" } },
    { name: "not in the list", card: other, u: undefined, want: { kind: "none" } },
    { name: "a card without an undo", card: { ...other, undoId: "" }, u: listed("as-left"), want: { kind: "none" } },
  ])("$name", ({ card, u, want }) => {
    expect(themeCardUndo(card, u, name)).toEqual(want);
  });
});
