import { create } from "@bufbuild/protobuf";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ActionEventSchema } from "@/gen/codefoundry/v1/action_pb";
import type { ActionListResult, ActionRunRecord, ActionRunTrigger, ProjectAction } from "@/pagelib/operations";
import { getActionPick, runFromResult, toActionEventView } from "./actions";

/** The project's actions and its runs, newest first: what action.list reads lastRun from. */
const world = vi.hoisted(() => ({ actions: [] as ProjectAction[], records: [] as ActionRunRecord[] }));

// action.list as the daemon answers it: each lastRun is the newest record that passes the filters.
vi.mock("./reads", () => ({
  read: (name: string, args: { thread?: string; trigger?: ActionRunTrigger }): Promise<ActionListResult> => {
    if (name !== "action.list") throw new Error(name);
    const items = world.actions.map((a) => {
      const lastRun = world.records.find((r) => r.actionId === a.id && (!args.thread || r.threadId === args.thread) && (!args.trigger || r.trigger === args.trigger));
      return lastRun ? { ...a, lastRun } : a;
    });
    return Promise.resolve({ items });
  },
}));

describe("toActionEventView", () => {
  it.each([
    ["removed", { case: "removedId" as const, value: "a-1" }, { kind: "removed", id: "a-1" }],
    ["run removed", { case: "runRemovedId" as const, value: "r-1" }, { kind: "runRemoved", id: "r-1" }],
    ["nothing", { case: undefined }, null],
  ])("%s", (_n, event, want) => {
    expect(toActionEventView(create(ActionEventSchema, { event }))).toEqual(want);
  });
});

describe("runFromResult", () => {
  it.each([
    ["a terminal run", '{"id":"r-1","terminalId":"t-9","mode":"ACTION_RUN_MODE_TERMINAL"}', { id: "r-1", terminalId: "t-9" }],
    ["a background run", '{"id":"r-2"}', { id: "r-2", terminalId: "" }],
    ["no run", "{}", null],
    ["empty", "", null],
    ["not JSON", "started", null],
  ])("%s", (_n, json, want) => {
    expect(runFromResult(json)).toEqual(want);
  });
});

describe("getActionPick", () => {
  const action = (id: string, position: number): ProjectAction => ({ id, projectId: "p1", name: id, command: "true", icon: "play", mode: "terminal", onWorktreeCreate: false, position });
  const actions = [action("a-build", 0), action("a-test", 1), action("a-lint", 2)];
  const rec = (actionId: string, threadId: string, trigger: ActionRunTrigger, min: number): ActionRunRecord => ({
    runId: `r-${actionId}${threadId}`, actionId, projectId: "p1", ...(threadId ? { threadId } : {}), mode: "terminal", trigger,
    startedAt: new Date(min * 60_000).toISOString(),
  });
  beforeEach(() => {
    world.actions = actions;
    world.records = [];
  });

  // The cases of the daemon's pick, which the card had from the daemon before.
  it.each<[string, ProjectAction[], ActionRunRecord[], string, "thread" | "project" | "first" | null, string]>([
    ["no actions", [], [rec("a-test", "s1", "user", 3)], "s1", null, ""],
    ["nothing ran: the first action", actions, [], "s1", "first", "a-build"],
    ["the thread's last run wins over a newer one elsewhere", actions, [rec("a-test", "s2", "user", 9), rec("a-lint", "s1", "user", 5), rec("a-build", "s1", "user", 2)], "s1", "thread", "a-lint"],
    ["nothing in the thread: the project's newest", actions, [rec("a-test", "s2", "user", 9), rec("a-lint", "", "user", 5)], "s3", "project", "a-test"],
    ["a worktree's run counts for the project", actions, [rec("a-lint", "", "user", 5)], "s3", "project", "a-lint"],
    ["no thread: the project's newest", actions, [rec("a-test", "s2", "user", 9)], "", "project", "a-test"],
    ["on-worktree-create runs do not count", actions, [rec("a-lint", "s1", "worktree-create", 9), rec("a-build", "s2", "user", 5)], "s1", "project", "a-build"],
    ["a removed action is skipped", actions, [rec("a-gone", "s1", "user", 9), rec("a-test", "s1", "user", 5)], "s1", "thread", "a-test"],
    ["only removed or hook runs: the first action", actions, [rec("a-gone", "s1", "user", 9), rec("a-test", "s1", "worktree-create", 5)], "s1", "first", "a-build"],
  ])("%s", async (_n, acts, records, thread, source, id) => {
    world.actions = acts;
    world.records = records;
    const pick = await getActionPick("p1", thread);
    expect(pick && { source: pick.source, id: pick.action.id }).toEqual(source && { source, id });
    if (pick) expect(pick.last?.actionId ?? null).toBe(pick.source === "first" ? null : id);
  });
});
