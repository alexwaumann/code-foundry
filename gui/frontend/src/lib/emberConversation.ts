import type { ThreadItemView } from "@/api/thread";
import { splitTaskLinks, type EmberRow, type EmberRows } from "./ember";
import type { FollowUpRow } from "./emberFollowUpJournal";
import { reviewIndex } from "./emberReviewDecision";
import { focusedRequest } from "./threadDraft";

type Result = { type: "result"; key: string; taskId: string };
type Text = Extract<EmberRow, { type: "text" }>;
type Prompt = Extract<EmberRow, { type: "user" | "steer" }>;

/** A task link becomes a result here or points back to an earlier reply's result. */
type ResultLink = "here" | { key: string };
export type ResultLinks = ReadonlyMap<string, ResultLink>;
export type ConversationRow =
  | Exclude<EmberRow, Prompt | Text | { type: "header" | "gutter" | "tool" | "group" | "thinking" | "strip" }>
  | ((Prompt | (Text & { links?: ResultLinks })) & { focusId?: string; request?: boolean })
  | { type: "failure"; key: string; id: string }
  | FollowUpRow
  | Result;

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

/**
 * One resident conversation, in transcript order. A durable request owns its task families
 * even when the first reply never mentions them. For older work (or a missing prompt)
 * use the first explicit link. Later mentions, including wakes, point back.
 *
 * The journal and Activity never fold one another. Keep every message key for Find,
 * citations and prompt navigation. Focus annotates an exchange without moving it.
 */
export function buildEmberConversation(
  timeline: EmberRows,
  items: readonly ThreadItemView[],
  parents: ReadonlyMap<string, string>,
  anchors: ReadonlyMap<string, string> = new Map(),
): EmberConversation {
  const text = new Map<string, string>();
  const focused = new Map<string, string>();
  const failed = new Set<string>();
  for (const it of items) {
    if (!conversationItem(it)) continue;
    if (it.kind === "user" && !it.from && !it.wake) {
      const request = focusedRequest(it);
      if (request) focused.set(it.id, request);
    }
    if (it.kind === "turnEnd") failed.add(it.id);
    if (it.kind === "text") text.set(it.id, it.text);
  }
  const replies = new Map<string, string>();
  const copies = new Map<string, string>();
  const prompts = new Set<string>();
  const gutters = new Map<string, string>();
  for (const row of timeline.rows) {
    if (row.type === "user" || row.type === "steer") prompts.add(row.id);
    if (row.type !== "gutter") continue;
    gutters.set(row.turn, row.key);
    if (!row.reply) continue;
    const ids = row.reply.split("\n");
    for (const id of ids) replies.set(id, row.turn);
    copies.set(ids[0] ?? "", row.reply);
  }

  const rows: ConversationRow[] = [];
  const turnOf: string[] = [];
  const owners = new Map<string, string>();
  const requests = new Set(anchors.values());
  const anchored = new Map<string, Result[]>();
  for (const [taskId, itemId] of anchors) {
    if (!prompts.has(itemId) || !parents.has(taskId)) continue;
    const at = gutters.get(itemId) ?? itemId;
    const group = anchored.get(at) ?? [];
    group.push({ type: "result", key: `ember-result:${taskId}`, taskId });
    anchored.set(at, group);
    owners.set(taskId, itemId);
  }

  let since = "";
  let focusId: string | undefined;
  let results: Result[] = [];
  for (const [i, row] of timeline.rows.entries()) {
    const turn = timeline.turnOf[i] ?? "";
    const add = (r: ConversationRow) => {
      rows.push(r);
      turnOf.push(turn);
    };
    switch (row.type) {
      case "header":
        if (row.live) since = row.since;
        continue;
      case "tool":
        // The thread normally nests permissions in their tool. Keep the control
        // here when the call itself is only in Activity.
        if (row.permissionId) add({ type: "permission", key: row.permissionId, id: row.permissionId });
        continue;
      case "strip":
      case "group":
      case "thinking":
        continue;
      case "gutter":
        if (failed.has(row.id)) add({ type: "failure", key: row.key, id: row.id });
        anchored.get(row.key)?.forEach(add);
        results.forEach(add);
        results = [];
        focusId = undefined;
        continue;
      case "user":
      case "steer": {
        const request = focused.get(row.id);
        // A queued or undelivered steer cannot redirect an in-flight reply.
        if (row.type === "user" || (row.delivery !== "queued" && row.delivery !== "unsent" && !row.from)) focusId = request;
        add({ ...row, ...(request && { focusId: request }), request: requests.has(row.id) });
        anchored.get(row.key)?.forEach(add);
        continue;
      }
      case "text":
        break;
      default:
        add(row);
        continue;
    }
    const message = { ...row, ...(focusId && { focusId }), answer: copies.get(row.id) ?? "" };
    if ((!row.final && !replies.has(row.id)) || !text.has(row.id)) {
      add(message);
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
    add(links.size ? { ...message, links } : message);
    // A finished reply can span several text items. Live, there is no gutter yet.
    if (!replies.has(row.id)) {
      results.forEach(add);
      results = [];
    }
  }
  return { rows, turnOf, since, reviews: reviewIndex(items) };
}
