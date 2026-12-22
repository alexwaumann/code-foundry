import type { ConversationRow } from "./emberConversation";

/** Messages this far apart start a new group under a centred time. */
export const BUBBLE_GAP_MS = 5 * 60_000;

/**
 * How a message sits among its neighbours: `start` opens a group (the first message, a
 * change of speaker, a time, or something between them that is no part of Ember's reply);
 * `tail` closes one (its bubble's corner on the speaker's side is tucked in); `time`, when
 * set, is shown centred above it.
 */
export interface BubbleLayout {
  start: boolean;
  tail: boolean;
  time: number | null;
}

type Speaker = "you" | "ember";

/** The user's own prompt or steer, or Ember's reply; a message another thread sent stays a line of its own. */
export function speakerOf(row: ConversationRow): Speaker | null {
  if ((row.type === "user" || row.type === "steer") && !row.from) return "you";
  if (row.type === "text") return "ember";
  return null;
}

/** What Ember's reply carries under it (its live line, its cards, its pages, a failure), which stays in its group. */
const ATTACHED = new Set<ConversationRow["type"]>(["live", "result", "html", "failure", "followUp", "proposal", "theme"]);

/**
 * Each message's place in its group (rows in order, `times` the message's creation time or
 * null where unknown, by row key). A row between two messages that is none of Ember's
 * attachments (another thread's message, a restart line, a system note) ends the group. A
 * message with no time never shows one and never splits on time.
 */
export function bubbleLayout(rows: readonly ConversationRow[], times: ReadonlyMap<string, number | null>): Map<string, BubbleLayout> {
  const out = new Map<string, BubbleLayout>();
  let prev: { key: string; who: Speaker; at: number | null } | null = null;
  let broken = true;
  for (const row of rows) {
    const who = speakerOf(row);
    if (!who) {
      if (!ATTACHED.has(row.type)) broken = true;
      continue;
    }
    const at = times.get(row.key) ?? null;
    const lastAt: number | null = prev ? prev.at : null;
    const late = at !== null && (prev === null || (lastAt !== null && at - lastAt >= BUBBLE_GAP_MS));
    const start = broken || prev === null || prev.who !== who || late;
    if (prev && start) {
      const p = out.get(prev.key);
      if (p) p.tail = true;
    }
    out.set(row.key, { start, tail: false, time: late || prev === null ? at : null });
    prev = { key: row.key, who, at: at ?? lastAt };
    broken = false;
  }
  if (prev) {
    const p = out.get(prev.key);
    if (p) p.tail = true;
  }
  return out;
}
