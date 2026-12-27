import { describe, expect, it } from "vitest";
import { EmberWorld } from "@/ember/test/emberBoard";
import type { TimelineItem } from "@/lib/threadTimeline";
import { nextDecision, replyCount, sinceVisit, visit } from "./emberVisit";

function item(kind: TimelineItem["kind"], id: string, extra: Partial<TimelineItem> = {}): TimelineItem {
  return { id, kind, name: "", parentToolUseId: "", toolUseId: "", toolStatus: "", requestState: "", streaming: false, ...extra };
}

describe("returning to Ember", () => {
  it("keeps no conversation or task text, ignores live activity and rolls several finishes into one summary", () => {
    const world = new EmberWorld();
    const before = visit(world.board().tasks, "end");
    expect(JSON.stringify(before)).not.toContain("release");
    world.status("s-ember-team-put", "busy", "working");
    expect(sinceVisit(before, world.board().tasks, 0)).toBeNull();
    for (const t of world.tasks.filter((task) => task.state === "doing")) world.task(t.id, { state: "done" });
    const changes = sinceVisit(before, world.board().tasks, 1);
    // The line sits above the replies: it counts the work, not them.
    expect(changes?.work).toBe("2 finished");
    expect(changes?.replies).toBe(1);
    expect(changes?.changed).toHaveLength(2);
    const caughtUp = visit(world.board().tasks, "next");
    world.task("t-1a2b3c4d", { title: "Renamed" });
    expect(sinceVisit(caughtUp, world.board().tasks, 0)).toBeNull();
  });

  it("a worker reporting done is an update until Ember closes the task", () => {
    const world = new EmberWorld();
    const before = visit(world.board().tasks, "end");
    world.report("s-ember-notes", "done", "ready to check");
    const changes = sinceVisit(before, world.board().tasks, 0);
    expect(changes?.work).toBe("1 task updated");
    expect(sinceVisit(before, world.board().tasks, 0, "decisions")).toBeNull();
    // Only a reply: a line with nothing to add about the work.
    expect(sinceVisit(before, world.board().tasks, 1, "decisions")).toMatchObject({ work: "", replies: 1 });
  });

  it("groups by goal, preserves open parents and puts blockers before the results", () => {
    const world = new EmberWorld();
    const before = visit(world.board().tasks, "");
    const parent = "t-1a2b3c4d";
    const piece = "t-5e6f7a8b";
    world.task(piece, { state: "done" });
    const partial = sinceVisit(before, world.board().tasks, 0, "decisions");
    expect(partial?.work).toBe("1 subtask finished");
    expect(partial?.changed).toMatchObject([{ task: { id: parent, state: "doing" }, subtasks: 1 }]);

    world.task(parent, { state: "done" });
    world.task("t-4c5d6e7f", { state: "blocked", outcome: "Needs a decision" });
    const tasks = world.board().tasks;
    const summary = sinceVisit(before, tasks, 0);
    expect(summary?.work).toBe("1 blocked · 1 finished");
    expect(summary?.changed).toMatchObject([
      { task: { state: "blocked", outcome: "Needs a decision" } },
      { task: { id: parent, state: "done" }, subtasks: 1 },
    ]);
    expect(sinceVisit(before, tasks, 0, "frequent")?.changed.map((row) => row.task.id)).toEqual(["t-4c5d6e7f", parent, piece]);
    expect(sinceVisit(before, tasks, 0, "decisions")?.work).toBe("1 blocked · 1 finished");
  });

  it("counts visible answers once across text blocks, quiet wakes and unfinished work", () => {
    expect(replyCount([
      item("user", "u"), item("text", "a"), item("text", "b"), item("turnEnd", "e1"),
      item("user", "wake", { from: "w:1" }), item("text", "c", { quiet: true }), item("turnEnd", "e2"),
      item("user", "page"), item("html", "result"), item("turnEnd", "e3"),
      item("user", "quote"), item("text", "literal", { quiet: true }), item("turnEnd", "e4"),
      item("user", "live"), item("text", "d"),
    ])).toBe(3);
  });

  it("surfaces a real question, then a permission, never treating either as answered on open", () => {
    const world = new EmberWorld();
    expect(nextDecision(world.board().tasks)).toBeNull();
    world.status("s-ember-team-put", "attention", "question: 404 or 422?");
    expect(nextDecision(world.board().tasks)).toMatchObject({ question: "404 or 422?", worker: "s-ember-team-put" });
    world.status("s-ember-notes", "attention", "permission: Bash git push");
    expect(nextDecision(world.board().tasks)).toMatchObject({ count: 2, worker: "s-ember-notes", question: undefined });
    world.status("s-ember-notes", "idle");
    expect(nextDecision(world.board().tasks)?.count).toBe(1);
  });
});
