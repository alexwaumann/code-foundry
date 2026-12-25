import { describe, expect, it, vi } from "vitest";
import { elsewhereOf } from "./elsewhere";

const openUrl = vi.hoisted(() => vi.fn());
const runCommand = vi.hoisted(() => vi.fn());
vi.mock("@/stores/gh", () => ({ openUrl }));
vi.mock("@/stores/commands", () => ({ runCommand }));

describe("where a built-in's thing opens elsewhere", () => {
  it.each([
    ["prs", "", "Open on GitHub", "https://github.com/pulls"],
    ["pr", "pr:owner/repo#42", "Open on GitHub", "https://github.com/owner/repo/pull/42"],
    ["pr-diff", "pr:owner/repo#42", "Open on GitHub", "https://github.com/owner/repo/pull/42/files"],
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

  it("nothing for a target it cannot read", () => {
    expect(elsewhereOf("pr", "pr:nonsense")).toBeNull();
    expect(elsewhereOf("file", "")).toBeNull();
    expect(elsewhereOf("diff", "worktree:")).toBeNull();
  });
});
