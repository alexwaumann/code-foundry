import type { ConversationRow } from "./emberConversation";

/** Rows and each row's turn, index for index (EmberConversation's). */
export interface SinceRows {
  rows: readonly ConversationRow[];
  turnOf: readonly string[];
}

/** The "New since" line's row key: one per conversation. */
export const SINCE_ROW_KEY = "ember-since";

/** What the line says: when the user left (null when unknown) and what changed with the work since. */
export interface SinceLine {
  at: number | null;
  work: string;
}

/**
 * The conversation with the "New since" line above the first row whose item came after the
 * user left (`isNew`, by item id); at the end when no row did (only the board changed). Rows
 * without an item of their own (live lines, cards) follow their reply and never take it.
 */
export function insertSince({ rows, turnOf }: SinceRows, isNew: (id: string) => boolean, line: SinceLine): SinceRows {
  const row: ConversationRow = { type: "since", key: SINCE_ROW_KEY, at: line.at, work: line.work };
  const found = rows.findIndex((r) => r.type !== "result" && r.type !== "live" && "id" in r && isNew(r.id));
  const at = found < 0 ? rows.length : found;
  // The line is in no turn: a turn's fold never hides it.
  return { rows: [...rows.slice(0, at), row, ...rows.slice(at)], turnOf: [...turnOf.slice(0, at), "", ...turnOf.slice(at)] };
}

/**
 * Where the chat opens with the line in it: at the line when what is new is taller than the
 * view (the reader starts at the first new thing), else at the bottom (it all shows). `newHeight`
 * null: the line is not laid out near the bottom, so what follows it is taller than the view.
 */
export function sinceOpening(newHeight: number | null, view: number): "line" | "bottom" {
  return newHeight === null || newHeight > view ? "line" : "bottom";
}

/** What the chat does when a visit's line comes. */
export interface SinceArrival {
  /** The chat was not on screen before: this visit opens it. */
  opening: boolean;
  /** It sits at its bottom (coming back to a window where it stayed on screen: as the user left it). */
  atBottom: boolean;
  /** The user is scrolling it or has text selected in it. */
  busy: boolean;
  /** How tall what follows the line is (sinceOpening). */
  newHeight: number | null;
  view: number;
}

/**
 * Where the chat goes when a visit's line comes: nowhere while the user scrolls or selects,
 * nor when they come back to a chat they had scrolled up in (they keep their place, the line
 * or not); else as when it opens (sinceOpening).
 */
export function sinceMove(a: SinceArrival): "line" | "bottom" | "stay" {
  if (a.busy || (!a.opening && !a.atBottom)) return "stay";
  return sinceOpening(a.newHeight, a.view);
}
