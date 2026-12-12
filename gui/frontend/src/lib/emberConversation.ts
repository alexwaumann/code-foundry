import type { ThreadItemView } from "@/api/thread";
import { splitTaskLinks, type EmberRow, type EmberRows } from "./ember";
import { focusedRequest } from "./threadDraft";
import { ownMessage } from "./emberRequests";
import { reviewIndex } from "./emberReviewDecision";

type Header = Extract<EmberRow, { type: "header" }>;
type Gutter = Extract<EmberRow, { type: "gutter" }>;
type Text = Extract<EmberRow, { type: "text" }>;
export interface Discussion { requestId: string; count: number; expanded: boolean }
type Result = { type: "result"; key: string; taskId: string; discussion?: Discussion };

/** A task link becomes a result here or points back to an earlier reply's result. */
type ResultLink = "here" | { key: string };
export type ResultLinks = ReadonlyMap<string, ResultLink>;
export type ConversationRow = (
  | Exclude<EmberRow, Header | Text | Gutter>
  | (Header & { footer?: Gutter })
  | (Gutter & { compact?: boolean })
  | (Text & { links?: ResultLinks })
  | Result) & { focusedReply?: boolean };

export interface EmberConversation {
  rows: ConversationRow[];
  turnOf: string[];
  stretches: EmberRows["stretches"];
  reviews: ReturnType<typeof reviewIndex>;
  hidden: ReadonlyMap<string, string>;
  lastFocusedReply?: string;
}

export interface DiscussionView {
  focused?: string | undefined;
  preview?: string | undefined;
  expanded: ReadonlySet<string>;
}

/** Only these items can change the conversation independently of the structural keys. */
export function conversationItem(it: ThreadItemView): boolean {
  if (it.parentToolUseId || it.streaming) return false;
  if (it.kind === "turnEnd") return it.interrupted || it.isError;
  if (it.kind === "user") return it.text.startsWith("Review ") || it.text.startsWith("Continue request [");
  return it.kind === "text" && !it.apiError && it.text.includes("cf-task://");
}

/**
 * One resident conversation, in transcript order. A durable request owns its task families
 * even when the first reply never mentions them. For older work (or a missing prompt)
 * use the first explicit link. Later mentions, including wakes, point back.
 *
 * Only task and parent IDs go into the virtual list. Progress updates reach the mounted
 * result directly. Use the same reply IDs as Copy and Find even when work is unfolded.
 */
export function buildEmberConversation(
  timeline: EmberRows,
  items: readonly ThreadItemView[],
  parents: ReadonlyMap<string, string>,
  showWork: boolean,
  anchors: ReadonlyMap<string, string> = new Map(),
  view?: DiscussionView,
): EmberConversation {
  const text = new Map<string, string>();
  const focused = new Map<string, string>();
  const failed = new Set<string>();
  for (const it of items) {
    if (!conversationItem(it)) continue;
    if (ownMessage(it) && it.delivery !== "queued") {
      const request = focusedRequest(it);
      if (request) focused.set(it.id, request);
    }
    if (it.kind === "turnEnd") failed.add(it.id);
    if (it.kind === "text") text.set(it.id, it.text);
  }
  const replies = new Map<string, string>();
  const compact = new Set<string>();
  const prompts = new Map<string, string>();
  const gutters = new Map<string, string>();
  for (const row of timeline.rows) {
    if (row.type === "user" || row.type === "steer") prompts.set(row.id, row.key);
    if (row.type !== "gutter") continue;
    gutters.set(row.turn, row.key);
    if (!row.reply) continue;
    for (const id of row.reply.split("\n")) replies.set(id, row.turn);
    if (!showWork && !row.split && !failed.has(row.id)) compact.add(row.turn);
  }

  const rows: ConversationRow[] = [];
  const turnOf: string[] = [];
  const owners = new Map<string, string>();
  const anchored = new Map<string, Result[]>();
  for (const [taskId, itemId] of anchors) {
    const prompt = prompts.get(itemId);
    if (!prompt || !parents.has(taskId)) continue;
    // Finished turns read as prompt → reply → results. A live request or a steer
    // has no gutter of its own, so keep the result with its exact message.
    const at = gutters.get(itemId) ?? prompt;
    const group = anchored.get(at) ?? [];
    group.push({ type: "result", key: `ember-result:${taskId}`, taskId });
    anchored.set(at, group);
    owners.set(taskId, itemId);
  }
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
      anchored.get(row.key)?.forEach(add);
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
      if (row.type === "user" || row.type === "steer") anchored.get(row.key)?.forEach(add);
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
  const chat: EmberConversation = { rows, turnOf, stretches: timeline.stretches, reviews: reviewIndex(items), hidden: new Map() };
  if (!view || !focused.size || showWork) return chat;
  const cards = new Map<string, string>();
  for (const [task, request] of anchors) {
    if (prompts.has(request) && parents.has(task) && (!cards.has(request) || view.preview === task)) cards.set(request, task);
  }
  return groupDiscussions(chat, focused, cards, failed, view);
}

/** Project only complete, unambiguous exchanges. The transcript, including live,
 * mixed, split and failed turns, remains the source of truth. A request with
 * several task families gets a single disclosure beside the previewed result. */
function groupDiscussions(
  chat: EmberConversation, focused: ReadonlyMap<string, string>, cards: ReadonlyMap<string, string>,
  failed: ReadonlySet<string>, view: DiscussionView,
): EmberConversation {
  const groups = new Map<string, { start: number; end: number; requestId: string }[]>();
  const skip = new Set<number>();
  for (const [start, prompt] of chat.rows.entries()) {
    if (prompt.type !== "user" || chat.rows[start - 1]?.type === "user") continue;
    const requestId = focused.get(prompt.id);
    const card = requestId && cards.get(requestId);
    if (!requestId || !card) continue;
    for (let i = start + 1; chat.turnOf[i] === prompt.id; i++) {
      const row = chat.rows[i];
      if (!row || row.type === "result" || row.type === "restart" || row.type === "steer") break;
      const end = row.type === "header" ? row.footer : row.type === "gutter" ? row : undefined;
      if (!end) continue;
      if (end.split || failed.has(end.id) || !end.reply) break;
      const entries = groups.get(card) ?? [];
      entries.push({ start, end: i, requestId });
      groups.set(card, entries);
      for (let n = start; n <= i; n++) skip.add(n);
      break;
    }
  }
  if (!groups.size) return chat;
  const hidden = new Map<string, string>();
  const out: EmberConversation = { ...chat, rows: [], turnOf: [], hidden };
  for (const [i, row] of chat.rows.entries()) {
    if (skip.has(i)) continue;
    const entries = row.type === "result" ? groups.get(row.taskId) : undefined;
    const requestId = entries?.[0]?.requestId;
    out.turnOf.push(chat.turnOf[i] ?? "");
    if (!entries || !requestId || row.type !== "result") {
      out.rows.push(row);
      continue;
    }
    const expanded = view.focused === requestId || view.expanded.has(requestId);
    out.rows.push({ ...row, discussion: { requestId, count: entries.length, expanded } });
    for (const { start, end } of entries) {
      for (let j = start; j <= end; j++) {
        const reply = chat.rows[j];
        if (!reply) continue;
        if (expanded) {
          out.rows.push({ ...reply, focusedReply: true });
          out.turnOf.push(chat.turnOf[j] ?? "");
          if (view.focused === requestId && reply.type === "text") out.lastFocusedReply = reply.key;
        } else {
          hidden.set(reply.key, requestId);
          if ("id" in reply) hidden.set(reply.id, requestId);
        }
      }
    }
  }
  return out;
}
