import { describe, expect, it, vi } from "vitest";
import { elsewhereOf } from "./elsewhere";

const openUrl = vi.hoisted(() => vi.fn());
const runCommand = vi.hoisted(() => vi.fn());
vi.mock("@/stores/gh", () => ({ openUrl }));
vi.mock("@/stores/commands", () => ({ runCommand }));
vi.mock("@/stores/projects", () => ({ useProjectsStore: { getState: () => ({ byId: { p1: { path: "/r/app" } } }) } }));

describe("where a built-in's thing opens elsewhere", () => {
  it.each([
    ["prs", "", "Open on GitHub", "https://github.com/pulls"],
    ["pr", "pr:owner/repo#42", "Open on GitHub", "https://github.com/owner/repo/pull/42"],
    ["diff", "pr:owner/repo#42", "Open on GitHub", "https://github.com/owner/repo/pull/42/files"],
  ] as const)("%s %s", (view, target, label, url) => {
    const e = elsewhereOf(view, target);
    expect(e?.label).toBe(label);
    e?.run();
    expect(openUrl).toHaveBeenLastCalledWith(url);
  });

  it("a file in the editor, a checkout in Finder", () => {
    elsewhereOf("file", "file:/r/src/a.ts")?.run();
    expect(runCommand).toHaveBeenLastCalledWith("file.open-in", { path: "/r/src/a.ts", base: "/r/src" }, expect.anything());
    for (const target of ["worktree:/r", `worktree:${encodeURIComponent("t-1:main")}:/r`]) {
      const e = elsewhereOf("diff", target);
      expect(e?.label).toBe("Open in Finder");
      e?.run();
      expect(runCommand).toHaveBeenLastCalledWith("file.open-in", { base: "/r", app: "com.apple.finder" });
    }
  });

  it("a project's or a workspace's page in Finder, by its target", () => {
    elsewhereOf("project", "project:p1")?.run();
    expect(runCommand).toHaveBeenLastCalledWith("file.open-in", { base: "/r/app", app: "com.apple.finder" });
    const ws = elsewhereOf("workspace", "workspace:w-1");
    expect(ws?.label).toBe("Open in Finder");
    ws?.run();
    expect(runCommand).toHaveBeenLastCalledWith("file.open-in", { workspace: "w-1", app: "com.apple.finder" });
  });

  it("nothing for a target it cannot read", () => {
    expect(elsewhereOf("projects", "")).toBeNull();
    expect(elsewhereOf("project", "")).toBeNull();
    expect(elsewhereOf("pr", "pr:nonsense")).toBeNull();
    expect(elsewhereOf("file", "")).toBeNull();
    expect(elsewhereOf("diff", "worktree:")).toBeNull();
  });
});
