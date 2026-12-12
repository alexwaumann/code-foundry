import { expect, it } from "vitest";
import type { EmberRequestView } from "@/api/ember";
import type { ThreadItemView } from "@/api/thread";
import { EmberWorld } from "@/test/emberBoard";
import { reviewMessage } from "./emberReviewDecision";
import { completedDuringFocus, shelfEntries, shelfSlots } from "./emberShelf";

const now = Date.now();
function request(id: string, createdAtMs: number, ...taskIds: string[]): EmberRequestView {
  return { id, itemId: id, title: id, taskIds, decisionIds: [], followupIds: [], createdAtMs, updatedAtMs: now - createdAtMs };
}
const release = request("release", 2, "t-1a2b3c4d", "t-9c0d1e2f");
const testFix = request("test", 1, "t-3a4b5c6d");
const api = request("api", 3, "t-4c5d6e7f");
const ignored = [request("cancelled", 0, "t-7e8f9a0b"), request("missing", 4, "missing")];

it("groups roots and subtasks by message, with a real worker question distinct from a blocked task", () => {
  const world = new EmberWorld(now);
  world.status("s-ember-team-put", "attention", "question: Which response?");
  const board = { ...world.board(), requests: [api, ...ignored, release, testFix] };
  const rows = shelfEntries(board, [], now);
  expect(rows.map((row) => [row.request.id, row.status])).toEqual([["test", "ready"], ["release", "blocked"], ["api", "needs"]]);
  expect(rows[1]?.tasks).toHaveLength(4);
  expect(rows[2]?.decision?.worker).toBe("s-ember-team-put");
  expect(shelfEntries({ ...board, requests: [testFix, release, api] }, [], now)).toEqual(rows);
  expect(shelfEntries({ ...board, requests: [] }, [], now)).toEqual([]);
});

it("retires only a delivered approval of the current revision or an old result, keeping Focus pinned", () => {
  const board = { ...new EmberWorld(now).board(), requests: [testFix] };
  const task = board.tasks.find((t) => t.id === testFix.taskIds[0]);
  if (!task) throw new Error("Missing task");
  const approval: ThreadItemView = {
    kind: "user", id: "approved", ordinal: 1, text: reviewMessage(task, testFix.id, "approve", "").text,
    parentToolUseId: "", streaming: false, attachments: [], composerText: "", createdAtMs: now, updatedAtMs: now,
  };
  expect(shelfEntries(board, [approval], now)).toEqual([]);
  expect(shelfEntries(board, [approval], now, "test")[0]?.status).toBe("reviewed");
  expect(shelfEntries(board, [{ ...approval, delivery: "queued" }], now)).toHaveLength(1);
  expect(shelfEntries({ ...board, tasks: [{ ...task, updatedAtMs: now }] }, [approval], now)).toHaveLength(1);
  expect(shelfEntries(board, [], now + 2 * 86_400_000)).toEqual([]);
});

it("keeps the focused request, a quick look and a question accessible under overflow", () => {
  const world = new EmberWorld(now);
  world.status("s-ember-team-put", "attention", "permission: Write");
  const extra = ["a", "b", "c"].map((id, index) => {
    world.addTask(id, id);
    return request(id, index + 4, id);
  });
  const rows = shelfEntries({ ...world.board(), requests: [release, testFix, api, ...extra] }, [], now);
  const { visible, more } = shelfSlots(rows, "test", "c");
  expect(visible.map((row) => row.request.id)).toEqual(["test", "release", "api", "c"]);
  expect(more.map((row) => row.request.id)).toEqual(["a", "b"]);
});

it("catches up only on fresh completions outside all the requests visited during Focus", () => {
  const world = new EmberWorld(now);
  const before = shelfEntries({ ...world.board(), requests: [api, release, testFix] }, [], now);
  world.task("t-4c5d6e7f", { state: "done", outcome: "Validated" });
  const after = shelfEntries({ ...world.board(), requests: [api, release, testFix] }, [], now);
  expect(completedDuringFocus(before, after, new Set(["release"]))).toEqual(["api"]);
  expect(completedDuringFocus(before, after, new Set(["api", "release"]))).toEqual([]);
  expect(completedDuringFocus(after, after, new Set())).toEqual([]);
});
