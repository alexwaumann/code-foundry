import { describe, expect, it } from "vitest";
import { EmberWorld } from "@/ember/test/emberBoard";
import { liveStatus } from "./emberLive";

describe("liveStatus", () => {
  const family = (world: EmberWorld, id: string) => {
    const tasks = world.board().tasks;
    const task = tasks.find((t) => t.id === id);
    if (!task) throw new Error(id);
    return liveStatus(task, tasks.filter((t) => t.id === id || t.parentId === id));
  };
  it.each([
    ["done", { state: "done" }, { tone: "done", label: "Done" }],
    ["cancelled", { state: "cancelled" }, { tone: "cancelled", label: "Canceled" }],
    ["blocked", { state: "blocked" }, { tone: "blocked", label: "Blocked" }],
    ["queued", { state: "todo" }, { tone: "queued", label: "Queued" }],
  ] as const)("%s", (_, patch, want) => {
    const world = new EmberWorld();
    world.task("t-1a2b3c4d", patch);
    expect(family(world, "t-1a2b3c4d")).toEqual(want);
  });

  it("reads a working task's progress report, and says when a worker waits on the user", () => {
    const world = new EmberWorld();
    expect(family(world, "t-1a2b3c4d")).toEqual({ tone: "working", label: "Drafting the notes" });
    world.status("s-ember-notes", "attention", "question: Which version?");
    expect(family(world, "t-1a2b3c4d")).toEqual({ tone: "needs", label: "Needs you" });
  });

  it("names the threads a report mentions by id, as the card does", () => {
    const { label } = family(new EmberWorld(), "t-4c5d6e7f");
    expect(label).toContain("Schema done");
    expect(label).not.toContain("s-ember-team");
  });
});
