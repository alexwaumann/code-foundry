import { afterEach, describe, expect, it } from "vitest";
import { addThreads, thread } from "@/test/projectsWorld";
import { emptyThreads, useThreadsStore } from "@/stores/threads";
import { promptReads } from "./usePromptHistory";

afterEach(() => {
  useThreadsStore.setState({ ...emptyThreads });
});

describe("promptReads", () => {
  it("reads a scope: one thread, the source's projects, every thread", () => {
    expect(promptReads("thread", "s-1", {})).toEqual([{ thread: "s-1" }]);
    expect(promptReads("project", "", { projectIds: ["repo-cf"] })).toEqual([{ projects: ["repo-cf"] }]);
    expect(promptReads("project", "", {})).toEqual([{ projects: [] }]);
    expect(promptReads("all", "s-1", { threadId: "s-1" })).toEqual(["all"]);
  });

  it("reads a thread's Project as its projects, and a child the sidebar does not show on its own too", () => {
    addThreads(
      thread("lead", { projectIds: ["repo-cf", "repo-gp"] }),
      thread("child", { projectIds: ["repo-cf"], createdBy: "lead" }),
      thread("orphan", { projectIds: [], createdBy: "gone" }),
      thread("plugin's", { projectIds: ["repo-cf"], createdBy: "lead", owner: "notes" }),
    );
    expect(promptReads("project", "lead", { threadId: "lead" })).toEqual([{ projects: ["repo-cf", "repo-gp"] }]);
    expect(promptReads("project", "child", { threadId: "child" })).toEqual([{ projects: ["repo-cf"] }, { thread: "child" }]);
    expect(promptReads("project", "orphan", { threadId: "orphan" })).toEqual([{ projects: [] }]);
    expect(promptReads("project", "plugin's", { threadId: "plugin's" })).toEqual([{ projects: ["repo-cf"] }]);
    // Not listed yet: its own prompts.
    expect(promptReads("project", "new", { threadId: "new" })).toEqual([{ thread: "new" }]);
  });
});
