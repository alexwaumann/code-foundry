// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { ThreadView } from "@/api/threads";
import { isWaiting } from "./thread";
import { waitingCount, waitingParts, waitingText } from "./waiting";

describe("isWaiting / waitingCount", () => {
  it.each<[string, ThreadView["status"], string, boolean, number]>([
    ["two children", "idle", "waiting on 2 child threads", true, 2],
    ["one child", "idle", "waiting on 1 child thread", true, 1],
    ["children and a subagent", "idle", "waiting on 2 child threads and 1 subagent", true, 2],
    ["every part", "idle", "waiting on 1 child thread and 2 subagents and 3 shells", true, 1],
    ["a thread it did not create", "idle", "waiting on 1 thread", true, 1],
    ["children and threads", "idle", "waiting on 2 child threads and 1 thread and 1 shell", true, 3],
    ["a subagent alone: no child", "idle", "waiting on 1 subagent", true, 0],
    ["shells alone: no child", "idle", "waiting on 2 shells", true, 0],
    ["a queued wake alone", "idle", "waiting", true, 0],
    ["at its prompt", "idle", "at prompt", false, 0],
    ["a finished turn", "attention", "finished", false, 0],
    ["the reason on another status", "attention", "waiting on 2 child threads", false, 0],
    ["a lookalike", "idle", "waitingroom", false, 0],
  ])("%s", (_name, status, statusReason, waiting, n) => {
    expect(isWaiting({ status, statusReason })).toBe(waiting);
    expect(waitingCount({ status, statusReason })).toBe(n);
  });
  it("is false for an unknown thread", () => {
    expect(isWaiting(undefined)).toBe(false);
  });
});

describe("waitingParts", () => {
  it.each<[string, { children: number; threads: number; subagents: number; shells: number; user?: boolean }]>([
    ["waiting on 2 child threads", { children: 2, threads: 0, subagents: 0, shells: 0 }],
    ["waiting on 1 child thread", { children: 1, threads: 0, subagents: 0, shells: 0 }],
    ["waiting on 2 child threads and 1 subagent", { children: 2, threads: 0, subagents: 1, shells: 0 }],
    ["waiting on 1 child thread and 3 subagents and 2 shells", { children: 1, threads: 0, subagents: 3, shells: 2 }],
    ["waiting on 1 thread", { children: 0, threads: 1, subagents: 0, shells: 0 }],
    ["waiting on 2 threads and 1 shell", { children: 0, threads: 2, subagents: 0, shells: 1 }],
    ["waiting on 1 child thread and 1 thread", { children: 1, threads: 1, subagents: 0, shells: 0 }],
    ["waiting on 1 subagent and 1 shell", { children: 0, threads: 0, subagents: 1, shells: 1 }],
    ["waiting on 4 subagents", { children: 0, threads: 0, subagents: 4, shells: 0 }],
    ["waiting on 1 shell", { children: 0, threads: 0, subagents: 0, shells: 1 }],
    ["waiting", { children: 0, threads: 0, subagents: 0, shells: 0 }],
    ["at prompt", { children: 0, threads: 0, subagents: 0, shells: 0 }],
    ["waiting on 2 goats and 1 subagent", { children: 0, threads: 0, subagents: 1, shells: 0 }],
    ["waiting on the user", { user: true, children: 0, threads: 0, subagents: 0, shells: 0 }],
    ["waiting on the user and 1 shell", { user: true, children: 0, threads: 0, subagents: 0, shells: 1 }],
  ])("%s", (reason, want) => {
    expect(waitingParts(reason)).toEqual({ user: false, ...want });
  });
  it("says the user as you", () => {
    expect(waitingText(waitingParts("waiting on the user and 1 shell"))).toBe("Waiting on you and 1 shell");
  });
});
