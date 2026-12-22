import { describe, expect, it } from "vitest";
import type { ConversationRow } from "./emberConversation";
import { insertSince, sinceOpening, SINCE_ROW_KEY } from "./emberSince";

const msg = (type: "user" | "text", id: string): ConversationRow => ({ type, key: id, id }) as ConversationRow;
const live = (key: string): ConversationRow => ({ type: "live", key, tasks: [] }) as unknown as ConversationRow;
const result = (key: string, id: string): ConversationRow => ({ type: "result", key, id, taskId: "t", itemId: id }) as unknown as ConversationRow;

const rows = [msg("user", "u1"), msg("text", "a1"), live("live:a1"), result("ember-result:t", "a2"), msg("user", "u2"), msg("text", "a2")];
const turnOf = ["", "u1", "u1", "u1", "", "u2"];
const line = { at: 1, work: "1 finished" };
const keys = (r: readonly ConversationRow[]) => r.map((x) => x.key);

describe("insertSince", () => {
  it.each([
    { name: "above the first new message", isNew: (id: string) => id === "u2" || id === "a2", at: 4 },
    { name: "never above a card or live line, which follow their reply", isNew: (id: string) => id === "a2", at: 5 },
    { name: "at the end when only the board changed", isNew: () => false, at: 6 },
    { name: "at the top when everything is new", isNew: () => true, at: 0 },
  ])("$name", ({ isNew, at }) => {
    const out = insertSince({ rows, turnOf }, isNew, line);
    expect(keys(out.rows).indexOf(SINCE_ROW_KEY)).toBe(at);
    expect(out.rows[at]).toEqual({ type: "since", key: SINCE_ROW_KEY, at: 1, work: "1 finished" });
    // The turns stay index for index with the rows; the line is in none.
    expect(out.turnOf).toHaveLength(out.rows.length);
    expect(out.turnOf[at]).toBe("");
    expect(out.turnOf.filter((_, i) => i !== at)).toEqual(turnOf);
  });
});

describe("sinceOpening", () => {
  it.each([
    { newHeight: 900, view: 550, want: "line" },
    { newHeight: 300, view: 550, want: "bottom" },
    { newHeight: 550, view: 550, want: "bottom" },
    { newHeight: null, view: 550, want: "line" },
  ] as const)("$newHeight px new in a $view px view: $want", ({ newHeight, view, want }) => {
    expect(sinceOpening(newHeight, view)).toBe(want);
  });
});
