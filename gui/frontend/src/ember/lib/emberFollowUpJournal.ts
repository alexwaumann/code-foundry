import type { EmberFollowUpProposalView, EmberFollowUpView } from "@/ember/api/emberFollowUps";
import type { ThreadItemView } from "@/api/thread";
import type { EmberConversation } from "./emberConversation";

type Entry = { followUp: EmberFollowUpView; index: number };
export type FollowUpRow =
  | { type: "proposal"; key: string; proposal: EmberFollowUpProposalView }
  | { type: "followUp"; key: string; entries: Entry[]; atMs: number; check: boolean };

const starts = new Set(["running", "run", "answered"]);
const results = new Set(["asked", "delivered", "missed"]);
const checkKey = (at: number) => "ember-check:" + String(at);

export function followUpResultKey(f: EmberFollowUpView): string | undefined {
  const event = f.events.at(-1);
  if (!event || !(starts.has(event.kind) || results.has(event.kind))) return;
  const launch = f.events.at(-2);
  return checkKey(results.has(event.kind) && launch && starts.has(launch.kind) ? launch.atMs : event.atMs);
}

/** A wake doesn't have a visible prompt. Only an explicit ID and revision may
 * attach a check to its reply. Never infer a link from nearby chat text. */
function wakeAnchors(items: readonly ThreadItemView[]) {
  const anchors = new Map<string, string>();
  for (const item of items) {
    if (item.kind !== "user" || !item.wake?.json) continue;
    try {
      const wake = JSON.parse(item.wake.json) as { kind: string; followUps: { id: string; revision: number }[] };
      // A chat from before has followup.
      if ((wake.kind !== "follow-up" && wake.kind !== "followup") || !Array.isArray(wake.followUps)) continue;
      for (const f of wake.followUps) anchors.set(f.id + "/" + String(f.revision), item.id);
    } catch {
      // Unknown wake data still has a chronological fallback.
    }
  }
  return anchors;
}

/** Add local receipts to the virtual journal, never to the model transcript.
 * Concurrent checks share their launch time, including while only some have
 * reported. Earlier questions stay at the original check after an answer. */
export function withFollowUps(
  journal: EmberConversation, items: readonly ThreadItemView[],
  followUps: readonly EmberFollowUpView[], proposals: readonly EmberFollowUpProposalView[],
): EmberConversation {
  if (!followUps.length && !proposals.length) return journal;
  const anchors = wakeAnchors(items);
  const times = new Map(items.map((it) => [it.id, it.createdAtMs ?? 0]));
  const end = new Map<string, number>();
  const dated: [number, number][] = [];
  journal.rows.forEach((row, i) => {
    const turn = journal.turnOf[i];
    if (turn) end.set(turn, i);
    if (row.type === "user" || row.type === "steer") end.set(row.id, i);
    const at = times.get(row.key);
    if (at) dated.push([at, i]);
  });
  dated.reverse();
  const inserts = new Map<number, FollowUpRow[]>();
  function place(row: FollowUpRow, itemId: string, atMs: number) {
    const position = end.get(itemId) ?? dated.find(([time]) => time <= atMs)?.[1] ?? (dated.length ? -1 : journal.rows.length - 1);
    const group = inserts.get(position) ?? [];
    group.push(row);
    inserts.set(position, group);
  }
  const grouped = new Map<string, { row: Extract<FollowUpRow, { type: "followUp" }>; anchor: string }>();
  for (const f of followUps) {
    f.events.forEach((event, index) => {
      const check = starts.has(event.kind) || event.kind === "missed";
      if (!event.itemId && !check) return;
      if (event.kind === "missed" && starts.has(f.events[index - 1]?.kind ?? "")) return;
      const anchor = check ? anchors.get(f.id + "/" + String(index + 1)) ?? "" : event.itemId;
      const key = check ? checkKey(event.atMs) : "ember-schedule:" + anchor;
      const receipt = grouped.get(key) ?? { row: { type: "followUp", key, check, entries: [], atMs: event.atMs }, anchor };
      const next = f.events[index + 1];
      receipt.row.entries.push({ followUp: f, index: check && next && results.has(next.kind) ? index + 1 : index });
      grouped.set(key, receipt);
    });
  }
  for (const { row, anchor } of [...grouped.values()].sort((a, b) => a.row.atMs - b.row.atMs)) place(row, anchor, row.atMs);
  for (const p of proposals) place({ type: "proposal", key: "ember-proposal:" + p.id, proposal: p }, p.itemId, p.createdAtMs);
  const rows: EmberConversation["rows"] = [];
  const turnOf: string[] = [];
  function append(index: number) {
    for (const extra of inserts.get(index) ?? []) {
      rows.push(extra);
      turnOf.push("");
    }
  }
  append(-1);
  journal.rows.forEach((row, i) => {
    rows.push(row);
    turnOf.push(journal.turnOf[i] ?? "");
    append(i);
  });
  return { ...journal, rows, turnOf };
}
