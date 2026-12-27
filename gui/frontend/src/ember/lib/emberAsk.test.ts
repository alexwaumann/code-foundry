import { describe, expect, it } from "vitest";
import { EmberWorld } from "@/ember/test/emberBoard";
import { waitingAsks, waitingLabel } from "./emberAsk";

describe("waitingAsks", () => {
  it("lists nobody while every worker works", () => {
    expect(waitingAsks(new EmberWorld().board().tasks)).toEqual([]);
  });

  it("lists each waiting worker once, a task's own before its team, with the board's hint", () => {
    const world = new EmberWorld();
    world.status("s-ember-team-put", "attention", "question: Return 404 or 422?");
    world.status("s-ember-notes", "attention", "question: Group by feature?");
    const asks = waitingAsks(world.board().tasks);
    expect(asks.map((a) => [a.worker, a.task.id, a.question])).toEqual([
      ["s-ember-notes", "t-1a2b3c4d", "Group by feature?"],
      ["s-ember-team-put", "t-4c5d6e7f", "Return 404 or 422?"],
    ]);
  });

  it("asks nothing for a task that is no longer open", () => {
    const world = new EmberWorld();
    world.status("s-ember-notes", "attention", "question: Group by feature?");
    world.task("t-1a2b3c4d", { state: "done" });
    expect(waitingAsks(world.board().tasks)).toEqual([]);
  });

  it.each([[1, "1 question waiting"], [3, "3 questions waiting"]])("%i: %s", (n, label) => {
    expect(waitingLabel(n)).toBe(label);
  });
});
