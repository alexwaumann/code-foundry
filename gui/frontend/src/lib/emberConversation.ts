import type { ThreadItemView } from "@/api/thread";
import { splitTaskLinks, type EmberRow, type EmberRows } from "./ember";

type Header = Extract<EmberRow, { type: "header" }>;
type Gutter = Extract<EmberRow, { type: "gutter" }>;
type Text = Extract<EmberRow, { type: "text" }>;
type Result = { type: "result"; key: string; taskId: string };

/** A task link becomes a result here or points back to an earlier reply's result. */
type ResultLink = "here" | { key: string };
export type ResultLinks = ReadonlyMap<string, ResultLink>;
export type ConversationRow =
  | Exclude<EmberRow, Header | Text | Gutter>
  | (Header & { footer?: Gutter })
  | (Gutter & { compact?: boolean })
  | (Text & { links?: ResultLinks })
  | Result;

export interface EmberConversation {
  rows: ConversationRow[];
  turnOf: string[];
  stretches: EmberRows["stretches"];
}

/** Only these items can change the conversation independently of the structural keys. */
export function conversationItem(it: ThreadItemView): boolean {
  if (it.parentToolUseId || it.streaming) return false;
  if (it.kind === "turnEnd") return it.interrupted || it.isError;
  return it.kind === "text" && !it.apiError && it.text.includes("cf-task://");
}

/**
 * One resident conversation, in transcript order. A request owns the task families first
 * linked in its replies. Later mentions (including wakes and follow-ups in another epoch)
 * point back. An unrelated wake stays at its own reply. Neither proximity to a user
 * bubble nor matching a worker name or timestamp establishes ownership.
 *
 * Only task and parent IDs go into the virtual list. Progress updates reach the mounted
 * result directly. Use the same reply IDs as Copy and Find even when work is unfolded.
 */
export function buildEmberConversation(
  timeline: EmberRows,
  items: readonly ThreadItemView[],
  parents: ReadonlyMap<string, string>,
  showWork: boolean,
): EmberConversation {
  const text = new Map<string, string>();
  const failed = new Set<string>();
  for (const it of items) {
    if (!conversationItem(it)) continue;
    if (it.kind === "turnEnd") failed.add(it.id);
    if (it.kind === "text") text.set(it.id, it.text);
  }
  const replies = new Map<string, string>();
  const compact = new Set<string>();
  for (const row of timeline.rows) {
    if (row.type !== "gutter" || !row.reply) continue;
    for (const id of row.reply.split("\n")) replies.set(id, row.turn);
    if (!showWork && !row.split && !failed.has(row.id)) compact.add(row.turn);
  }

  const rows: ConversationRow[] = [];
  const turnOf: string[] = [];
  const owners = new Map<string, string>();
  let folded: Header | undefined;
  let results: Result[] = [];
  for (const [i, row] of timeline.rows.entries()) {
    const turn = timeline.turnOf[i] ?? "";
    const add = (r: ConversationRow) => {
      rows.push(r);
      turnOf.push(turn);
    };
    // Read the reply first. The work disclosure keeps its key when it opens.
    if (row.type === "header" && row.folded && compact.has(row.turn)) {
      folded = row;
      continue;
    }
    if (row.type === "gutter") {
      results.forEach(add);
      results = [];
      if (folded?.turn === row.turn) {
        add(folded.foldable ? { ...folded, footer: row } : { ...row, compact: true });
        folded = undefined;
        continue;
      }
    }
    if (row.type !== "text" || (!row.final && !replies.has(row.id)) || !text.has(row.id)) {
      add(row);
      continue;
    }

    const reply = replies.get(row.id) ?? (turn || row.id);
    const links = new Map<string, ResultLink>();
    for (const part of splitTaskLinks(text.get(row.id) ?? "")) {
      if (part.kind !== "task" || !parents.has(part.id)) continue;
      const parent = parents.get(part.id);
      const taskId = parent && parents.has(parent) ? parent : part.id;
      const key = `ember-result:${taskId}`;
      const owner = owners.get(taskId);
      if (owner === undefined) {
        owners.set(taskId, reply);
        results.push({ type: "result", key, taskId });
      }
      links.set(part.id, owner === undefined || owner === reply ? "here" : { key });
    }
    add(links.size ? { ...row, links } : row);
    // A finished reply can span several text items. Live, there is no gutter yet.
    if (!replies.has(row.id)) {
      results.forEach(add);
      results = [];
    }
  }
  return { rows, turnOf, stretches: timeline.stretches };
}
