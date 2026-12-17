import { create } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { expect, it } from "vitest";
import { toFollowUps, type EmberFollowUpView } from "@/api/emberFollowUps";
import type { ThreadItemView } from "@/api/thread";
import { EmberBoardSchema } from "@/gen/codefoundry/v1/ember_pb";
import { EmberWorld } from "@/test/emberBoard";
import { buildEmberRows } from "./ember";
import { buildEmberConversation } from "./emberConversation";
import { followUpResultKey, withFollowUps } from "./emberFollowUpJournal";
import { FOLLOW_UP_DAY, nextFollowUps, waitingFollowUps } from "./emberFollowUps";
import { shelfEntries } from "./emberShelf";
import type { TimelineItem } from "./threadTimeline";

const base = Date.now();
const event = (kind: string, atMs: number, itemId = "") => ({ kind, atMs, itemId, text: kind });
const follow = (id: string, state: EmberFollowUpView["state"], requestId = id): EmberFollowUpView => ({
  id, requestId, state, title: id, atMs: base, updatedAtMs: base, createdAtMs: base - 1000, project: "Atlas",
  instruction: "check", revision: 1, outcome: "", question: "", choices: [], events: [event("scheduled", base - 1000, requestId)],
});
const board = (followUps: EmberFollowUpView[]) => ({
  ...new EmberWorld(base).board(), followUps,
  requests: [...new Set(followUps.map((f) => f.requestId))].map((id) => ({
    id, title: id, itemId: id, createdAtMs: base, updatedAtMs: base, taskIds: [], decisionIds: [], followupIds: [],
  })),
});

it("keeps schedules off the shelf and unresolved questions there indefinitely, one slot per request", () => {
  const data = board([
    { ...follow("later", "scheduled"), atMs: base + 10_000 }, follow("first", "scheduled"), follow("done", "delivered"),
    follow("question", "needs"), follow("concurrent", "running", "question"), follow("offline", "missed"), follow("gone", "canceled"),
  ]);
  expect(nextFollowUps(data).map((f) => f.id)).toEqual(["first", "later"]);
  expect(waitingFollowUps(data).map((f) => f.id)).toEqual(["question", "offline"]);
  expect(shelfEntries(data, [], base + FOLLOW_UP_DAY - 1).map((e) => e.status)).toEqual(["ready", "needs", "needs"]);
  expect(shelfEntries(data, [], base + FOLLOW_UP_DAY).map((e) => e.request.id)).toEqual(["offline", "question"]);
  expect(shelfEntries(data, [], base + 300 * FOLLOW_UP_DAY).map((e) => e.followUps.length)).toEqual([1, 2]);
});

it("never presents a partial approval when a newer daemon adds an unknown change", () => {
  const at = timestampFromDate(new Date(base));
  const result = toFollowUps(create(EmberBoardSchema, {
    followUps: [{ state: "needs", id: "id", revision: 3, at, events: [{ kind: "asked", at }] }, { state: "unknown" }],
    followUpProposals: [
      { id: "old", changes: [{ action: "cancel", previousAt: at }] },
      { id: "new", changes: [{ action: "move", at }, { action: "defer" }] },
    ],
  }));
  expect(result.followUps).toMatchObject([{ id: "id", revision: 3, atMs: base, events: [{ atMs: base }] }]);
  expect(result.followUpProposals).toMatchObject([{ id: "old", changes: [{ previousAtMs: base, atMs: null }] }]);
  expect(result.followUpError).toBeTruthy();
});

const item = (id: string, kind: TimelineItem["kind"]): TimelineItem => ({
  id, kind, name: "", parentToolUseId: "", toolUseId: "", toolStatus: "", requestState: "", streaming: false,
});
const timeline = buildEmberRows([
  item("u", "user"), item("reply", "text"), item("end", "turnEnd"),
  item("wake", "user"), item("combined", "text"), item("end2", "turnEnd"),
  item("later", "user"), item("other", "text"), item("end3", "turnEnd"),
], { self: "ember", working: false });
const journal = buildEmberConversation(timeline, [], new Map());
const wake: ThreadItemView = {
  kind: "user", id: "wake", text: "", ordinal: 4, parentToolUseId: "", attachments: [], composerText: "", streaming: false,
  createdAtMs: base, updatedAtMs: base,
  wake: { title: "Follow-ups", json: JSON.stringify({ kind: "follow-up", followUps: [{ id: "a", revision: 2 }, { id: "b", revision: 2 }] }) },
};

it("preserves each exchange and groups exactly one wake, even after a reply and another check", () => {
  const start = [event("scheduled", base - 300, "u"), event("running", base)];
  const a = { ...follow("a", "delivered"), events: [...start, event("delivered", base + 10)] };
  const b = { ...follow("b", "needs"), events: [...start, event("asked", base + 20)] };
  const key = followUpResultKey(a);
  expect(followUpResultKey(b)).toBe(key);
  const log = withFollowUps(journal, [wake], [a, b], []);
  expect(log.turnOf).toHaveLength(log.rows.length);
  expect(log.rows.map((r) => r.key)).toEqual(["u", "reply", "ember-schedule:u", "wake", "combined", key, "later", "other"]);
  expect(log.rows[5]).toMatchObject({ entries: [{ index: 2 }, { index: 2 }] });
  const answer = { ...b, events: [...b.events, event("answered", base + 100), event("delivered", base + 150)] };
  const updated = withFollowUps(journal, [wake, { ...wake, wake: { json: "{}", title: "other" }, id: "later", createdAtMs: base + 40 }], [a, answer], []);
  expect(updated.rows[5]).toMatchObject({ key, entries: [{ index: 2 }, { index: 2 }] });
  expect(updated.rows.filter((r) => r.key === followUpResultKey(answer))).toHaveLength(1);
  expect(withFollowUps(journal, [], [], [])).toBe(journal);
  // A wake recorded before the words were short.
  const recorded = { ...wake, wake: { title: "Follow-ups", json: (wake.wake?.json ?? "").replace("follow-up", "followup") } };
  expect(withFollowUps(journal, [recorded], [a, b], []).turnOf).toEqual(log.turnOf);
  expect(withFollowUps(journal, [recorded], [a, b], []).rows.map((r) => r.key)).toEqual(log.rows.map((r) => r.key));
});

it("places proposals under the scheduling instruction and missed checks in chronological order", () => {
  const f = { ...follow("x", "missed"), events: [event("missed", base + 20)] };
  const log = withFollowUps(journal, [wake, { ...wake, wake: { json: "{}", title: "other" }, id: "later", createdAtMs: base + 30 }], [f], [
    { id: "p", itemId: "u", createdAtMs: base, changes: [] },
  ]);
  expect(log.rows.map((r) => r.key)).toEqual(["u", "reply", "ember-proposal:p", "wake", followUpResultKey(f), "combined", "later", "other"]);
});
