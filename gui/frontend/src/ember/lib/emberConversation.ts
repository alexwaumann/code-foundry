import type { EmberTaskView } from "@/ember/api/ember";
import type { ThreadItemView } from "@/api/thread";
import { splitTaskLinks, type EmberRow, type EmberRows } from "./ember";
import type { FollowUpRow } from "./emberFollowUpJournal";
import { reviewIndex } from "./emberReviewDecision";
import { focusedRequest } from "@/lib/threadDraft";

/** A family's card under the reply that delivered it; `itemId` is that reply's text item. */
type Result = { type: "result"; key: string; taskId: string; itemId: string };
/** The slim lines under the reply that started work: one per task family, each saying whether its card is in the chat yet. */
export type LiveRow = { type: "live"; key: string; tasks: { id: string; card: boolean }[] };
type Text = Extract<EmberRow, { type: "text" }>;
type Prompt = Extract<EmberRow, { type: "user" | "steer" }>;

/**
 * A task link is drawn by the row beside its reply ("here": the live line or the card
 * under it) or points to the row that stands for the task (its card once delivered, its
 * live line before), above or below the reply that names it.
 */
type ResultLink = "here" | { key: string; below: boolean };
export type ResultLinks = ReadonlyMap<string, ResultLink>;
export type ConversationRow =
  | Exclude<EmberRow, Prompt | Text | { type: "header" | "gutter" | "tool" | "group" | "thinking" | "strip" }>
  | ((Prompt | (Text & { links?: ResultLinks })) & { focusId?: string; request?: boolean })
  | { type: "failure"; key: string; id: string }
  | FollowUpRow
  | LiveRow
  | Result
  /** "New since 9:16 AM · 1 blocked": above what came after the user left (ember/lib/emberSince). */
  | { type: "since"; key: string; at: number | null; work: string };

export interface EmberConversation {
  rows: ConversationRow[];
  turnOf: string[];
  reviews: ReturnType<typeof reviewIndex>;
  since: string;
}

/** Only these items can change the conversation independently of the structural keys. */
export function conversationItem(it: ThreadItemView): boolean {
  if (it.parentToolUseId || it.streaming) return false;
  if (it.kind === "turnEnd") return it.interrupted || it.isError;
  if (it.kind === "user") return it.text.startsWith("Review ") || it.text.startsWith("Continue request [");
  return it.kind === "text" && !it.apiError && it.text.includes("cf-task://");
}

export const resultRowKey = (taskId: string) => `ember-result:${taskId}`;
export const liveRowKey = (turn: string) => `ember-live:${turn}`;

/**
 * When each top-level task last finished (done or cancelled) or became blocked: from then
 * on the next reply naming it delivers its card. A blocked task has no time of its own for
 * that, so its last change stands in; a task with no time at all is delivered by the
 * first reply naming it.
 */
export function finishedTimes(tasks: readonly EmberTaskView[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const t of tasks) {
    if (t.parentId) continue;
    if (t.state === "done" || t.state === "cancelled") out.set(t.id, t.doneAtMs ?? t.updatedAtMs ?? 0);
    else if (t.state === "blocked") out.set(t.id, t.updatedAtMs ?? 0);
  }
  return out;
}

/** Where each task family shows in the chat: the turn whose reply started it and the one whose reply delivered it. */
interface Placement {
  start: string;
  delivered?: string;
  /** The text item of the delivering reply that names it. */
  by?: string;
}

/**
 * One resident conversation, in transcript order. Results show up where they arrive:
 *
 * - The reply that starts work shows one live line per task family (a subtask's link
 *   counts for its parent). A durable request starts its families under its own reply,
 *   even when that reply never names them; older work (or a missing prompt) starts at the
 *   first reply that links it.
 * - A family that finished or became blocked (`finished`: when, for the top-level task)
 *   gets its card under the first reply that names it at or after that moment. A later
 *   mention is only a link and never moves it; a reopened task that settles again moves
 *   its card to the reply that delivers it then. Until a reply delivers it, the live line
 *   stands for it. A reply that both starts and delivers a family shows the card alone.
 * - Every other mention points to the family's card, or to its live line before the card.
 *
 * The journal and Activity never fold one another. Keep every message key for Find,
 * citations and prompt navigation. Focus annotates an exchange without moving it.
 */
export function buildEmberConversation(
  timeline: EmberRows,
  items: readonly ThreadItemView[],
  parents: ReadonlyMap<string, string>,
  anchors: ReadonlyMap<string, string> = new Map(),
  finished: ReadonlyMap<string, number> = new Map(),
): EmberConversation {
  const text = new Map<string, string>();
  const created = new Map<string, number>();
  const focused = new Map<string, string>();
  const failed = new Set<string>();
  for (const it of items) {
    if (!conversationItem(it)) continue;
    if (it.kind === "user" && !it.from && !it.wake) {
      const request = focusedRequest(it);
      if (request) focused.set(it.id, request);
    }
    if (it.kind === "turnEnd") failed.add(it.id);
    if (it.kind === "text") {
      text.set(it.id, it.text);
      created.set(it.id, it.createdAtMs ?? 0);
    }
  }
  const replies = new Map<string, string>();
  const copies = new Map<string, string>();
  const prompts = new Set<string>();
  for (const row of timeline.rows) {
    if (row.type === "user" || row.type === "steer") prompts.add(row.id);
    if (row.type !== "gutter" || !row.reply) continue;
    const ids = row.reply.split("\n");
    for (const id of ids) replies.set(id, row.turn);
    copies.set(ids[0] ?? "", row.reply);
  }

  /** A link's family: its top-level task, one level up. */
  const family = (id: string) => {
    const parent = parents.get(id);
    return parent && parents.has(parent) ? parent : id;
  };
  /** The reply a text row belongs to (its turn), or none for prose between tools. */
  const replyOf = (row: Text, i: number) =>
    (!row.final && !replies.has(row.id)) || !text.has(row.id) ? undefined : replies.get(row.id) ?? (timeline.turnOf[i] || row.id);

  // First pass: where each family starts and which reply delivers it.
  const place = new Map<string, Placement>();
  const requests = new Set(anchors.values());
  for (const [taskId, itemId] of anchors) {
    if (prompts.has(itemId) && parents.has(taskId) && !place.has(taskId)) place.set(taskId, { start: itemId });
  }
  for (const [i, row] of timeline.rows.entries()) {
    if (row.type !== "text") continue;
    const reply = replyOf(row, i);
    if (reply === undefined) continue;
    for (const part of splitTaskLinks(text.get(row.id) ?? "")) {
      if (part.kind !== "task" || !parents.has(part.id)) continue;
      const taskId = family(part.id);
      const p = place.get(taskId) ?? { start: reply };
      place.set(taskId, p);
      const at = finished.get(taskId);
      if (p.delivered === undefined && at !== undefined && (created.get(row.id) ?? 0) >= at) {
        p.delivered = reply;
        p.by = row.id;
      }
    }
  }
  // Each turn's live line and cards, in the order their families were placed.
  const lives = new Map<string, LiveRow>();
  const cards = new Map<string, Result[]>();
  for (const [taskId, p] of place) {
    if (p.delivered !== undefined) cards.set(p.delivered, [...(cards.get(p.delivered) ?? []), { type: "result", key: resultRowKey(taskId), taskId, itemId: p.by ?? "" }]);
    if (p.delivered === p.start) continue;
    const live = lives.get(p.start) ?? { type: "live", key: liveRowKey(p.start), tasks: [] };
    live.tasks.push({ id: taskId, card: p.delivered !== undefined });
    lives.set(p.start, live);
  }
  const target = (taskId: string) => {
    const p = place.get(taskId);
    return p?.delivered !== undefined ? resultRowKey(taskId) : p ? liveRowKey(p.start) : "";
  };

  const rows: ConversationRow[] = [];
  const turnOf: string[] = [];
  /** The turns this walk has reached whose live line and cards are still to come. */
  const reached: string[] = [];
  const keyed = new Map<string, number>();
  let since = "";
  let focusId: string | undefined;
  const add = (r: ConversationRow, turn: string) => {
    keyed.set(r.key, rows.length);
    rows.push(r);
    turnOf.push(turn);
  };
  const settled = new Set<string>();
  const settle = (turn: string) => {
    const i = reached.indexOf(turn);
    if (i < 0) return;
    reached.splice(i, 1);
    settled.add(turn);
    const live = lives.get(turn);
    if (live) add(live, turn);
    cards.get(turn)?.forEach((r) => { add(r, turn); });
  };
  const reach = (turn: string) => {
    if ((lives.has(turn) || cards.has(turn)) && !settled.has(turn) && !reached.includes(turn)) reached.push(turn);
  };
  /** Links resolved once every row's index is known (a target may come later in the chat). */
  const pending: { at: number; links: Map<string, string> }[] = [];
  for (const [i, row] of timeline.rows.entries()) {
    const turn = timeline.turnOf[i] ?? "";
    switch (row.type) {
      case "header":
        if (row.live) since = row.since;
        continue;
      case "tool":
        // The thread normally nests permissions in their tool. Keep the control
        // here when the call itself is only in Activity.
        if (row.permissionId) add({ type: "permission", key: row.permissionId, id: row.permissionId }, turn);
        continue;
      case "strip":
      case "group":
      case "thinking":
        continue;
      case "gutter":
        if (failed.has(row.id)) add({ type: "failure", key: row.key, id: row.id }, turn);
        reach(row.turn);
        settle(row.turn);
        focusId = undefined;
        continue;
      case "user":
      case "steer": {
        // A new prompt: every turn before it has ended, gutter or not (a cut turn).
        if (row.type === "user") [...reached].forEach(settle);
        const request = focused.get(row.id);
        // A queued or undelivered steer cannot redirect an in-flight reply.
        if (row.type === "user" || (row.delivery !== "queued" && row.delivery !== "unsent" && !row.from)) focusId = request;
        add({ ...row, ...(request && { focusId: request }), request: requests.has(row.id) }, turn);
        if (row.type === "user") reach(row.id);
        continue;
      }
      case "text":
        break;
      default:
        add(row, turn);
        continue;
    }
    const message = { ...row, ...(focusId && { focusId }), answer: copies.get(row.id) ?? "" };
    const reply = replyOf(row, i);
    if (reply === undefined) {
      add(message, turn);
      continue;
    }
    reach(reply);
    const links = new Map<string, string>();
    for (const part of splitTaskLinks(text.get(row.id) ?? "")) {
      if (part.kind !== "task" || !parents.has(part.id)) continue;
      const taskId = family(part.id);
      const p = place.get(taskId);
      links.set(part.id, p && (p.start === reply || p.delivered === reply) ? "here" : target(taskId));
    }
    if (links.size) pending.push({ at: rows.length, links });
    add(message, turn);
  }
  // The live turn has no gutter yet: its lines and cards follow its rows.
  [...reached].forEach(settle);
  for (const { at, links } of pending) {
    const row = rows[at];
    if (row?.type !== "text") continue;
    const resolved = new Map<string, ResultLink>();
    for (const [id, key] of links) resolved.set(id, key === "here" ? "here" : { key, below: (keyed.get(key) ?? -1) > at });
    rows[at] = { ...row, links: resolved };
  }
  return { rows, turnOf, since, reviews: reviewIndex(items) };
}
