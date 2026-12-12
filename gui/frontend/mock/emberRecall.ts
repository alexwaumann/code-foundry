import { create } from "@bufbuild/protobuf";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError } from "@connectrpc/connect";
import { MessageDelivery, MessageOrigin, ThreadItemSchema, ThreadRequestState, type ThreadItem } from "../src/gen/codefoundry/v1/thread_pb";
import { EMBER_THREAD, type RequestMessage } from "./ember";
import type { World } from "./world";

export interface Evidence {
  at: Date;
  kind: string;
  text: string;
  itemId?: string;
  requestId?: string;
  requestTitle?: string;
  taskId?: string;
  taskTitle?: string;
  state?: string;
  detail?: string;
  branch?: string;
  version?: number;
}

// Only the visible reply of a completed turn. Pick blocks before dropping
// quiet wakes, so a folded draft never takes the place of a hidden marker.
function finalReplies(items: ThreadItem[]) {
  const ids = new Set<string>();
  const tools = new Set<string>();
  let trailing: ThreadItem[] = [];
  let last: ThreadItem | undefined;
  let opening = true;
  let woke = false;
  let failed = false;
  for (const it of items) {
    const p = it.payload;
    if (p.case === "turnEnd" || (failed && p.case === "userMessage" && p.value.delivery !== MessageDelivery.UNSENT)) {
      if (p.case === "turnEnd") {
        for (const block of trailing.length ? trailing : last ? [last] : []) {
          if (block.streaming || block.payload.case !== "assistantText") continue;
          const text = block.payload.value.text.trim();
          if (text && !(woke && /^\x60?\s*\[nothing new\]\.?\s*\x60?$/i.test(text))) ids.add(block.id);
        }
      }
      last = undefined;
      trailing = [];
      tools.clear();
      opening = true;
      woke = failed = false;
      if (p.case === "turnEnd") continue;
    }
    if (opening) {
      if (p.case === "userMessage" && p.value.delivery !== MessageDelivery.UNSENT) {
        woke = p.value.origin === MessageOrigin.WAKE;
        opening = woke;
      } else opening = false;
    }
    if (p.case === "note") continue;
    failed = p.case === "error" || (p.case === "assistantText" && p.value.apiError);
    if (p.case === "assistantText" && !p.value.apiError) {
      last = it;
      trailing.push(it);
      continue;
    }
    if (p.case === "thinking" || (p.case === "permission" && tools.has(p.value.toolUseId))) continue;
    if (p.case === "toolCall") {
      if (p.value.name === "AskUserQuestion") continue;
      tools.add(p.value.toolUseId);
    }
    trailing = [];
  }
  return ids;
}

export function recalledChat(world: World, messages: RequestMessage[], titles: Map<string, string>, around?: string): Evidence[] {
  const items = world.logs.itemsOf(EMBER_THREAD).map((it) => create(ThreadItemSchema, it)).filter((it) => {
    if (it.parentToolUseId) return false;
    const p = it.payload;
    return p.case !== "userMessage" || (!p.value.queued && p.value.delivery !== MessageDelivery.QUEUED && p.value.delivery !== MessageDelivery.CANCELLED);
  });
  const users = new Map(messages.map((m) => [m.itemId, m]));
  const replies = finalReplies(items);
  const entries: Evidence[] = [];
  for (const it of items) {
    if (!it.id || it.streaming || !it.createdAt) continue;
    const p = it.payload;
    const at = timestampDate(it.createdAt);
    const m = users.get(it.id);
    if (m) {
      entries.push({ itemId: it.id, at, kind: m.kind ?? "user", text: [m.text, ...(m.attachments ?? [])].join("\n"),
        ...(m.requestId ? { requestId: m.requestId, requestTitle: titles.get(m.requestId) ?? "" } : {}), ...(m.taskId ? { taskId: m.taskId } : {}) });
    } else if (p.case === "assistantText" && replies.has(it.id)) {
      entries.push({ itemId: it.id, at, kind: "reply", text: p.value.text });
    } else if (p.case === "question" && !p.value.agentId && p.value.state === ThreadRequestState.ALLOWED) {
      const text = Object.keys(p.value.answers).sort().map((q) => `${q} — ${p.value.answers[q] ?? ""}`).join("\n");
      if (text) entries.push({ itemId: it.id, at: it.updatedAt ? new Date(Math.max(+at, +timestampDate(it.updatedAt))) : at, kind: "answer", text });
    }
  }
  if (!around) return entries;
  const i = entries.findIndex((e) => e.itemId === around);
  if (i < 0) throw new ConnectError(`not found: no visible Ember chat item ${around}`, Code.NotFound);
  return entries.slice(Math.max(0, i - 2), i + 3);
}
