import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorktreeView } from "@/api/project";
import { useProjectsStore } from "./projects";

const invokeCommand = vi.hoisted(() => vi.fn());
const previewCleanup = vi.hoisted(() => vi.fn());
// This window's events stream, which an asked dialog answers from.
vi.mock("@/api/events", async (orig) => ({ ...(await orig<typeof import("@/api/events")>()), currentClientId: () => "w1" }));
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), invokeCommand }));
vi.mock("@/api/project", async (orig) => ({ ...(await orig<typeof import("@/api/project")>()), previewCleanup }));
const { answerCleanupWorktrees, openAskedCleanup, useCleanupWorktreesStore } = await import("./cleanupWorktrees");

const P = "/src/app";
const A = "/wt/app/cf-a";
const B = "/wt/app/cf-b";
const asked = { id: "d1", window: "w1" };
const answers = () => invokeCommand.mock.calls.filter((c) => c[0] === "dialog.answered").map((c) => (c[2] as Record<string, string>).answer);

function seed() {
  const status = { upstream: "", ahead: 0, behind: 0, staged: 0, modified: 0, untracked: 0, conflicted: 0, dirty: false, refreshedAtMs: 1, baseRef: "origin/main", baseAhead: 0, baseBehind: 0, error: "" };
  const wt = (path: string, branch: string) => ({ projectId: "p1", path, branch, head: "c", detached: false, isMain: path === P, status }) as WorktreeView;
  const project = { id: "p1", path: P, name: "app", defaultBranch: "main", githubSlug: "", remotes: ["origin"], git: true, worktrees: [wt(P, "main"), wt(A, "cf/a"), wt(B, "cf/b")] };
  useProjectsStore.setState({ byId: { p1: project }, order: ["p1"] });
}

describe("worktree.cleanup with ask", () => {
  beforeEach(() => {
    invokeCommand.mockReset();
    invokeCommand.mockResolvedValue({ message: "", resultJson: "" });
    previewCleanup.mockReset();
    previewCleanup.mockResolvedValue([{ path: A, branch: "cf/a", kind: "squash-merged", baseRef: "origin/main" }]);
    useCleanupWorktreesStore.setState({ pending: null });
    seed();
  });

  it("shows the picked worktrees at once, each taking its kind from worktree.cleanable when it answers", async () => {
    expect(openAskedCleanup("p1", [A], asked)).toBe(true);
    expect(useCleanupWorktreesStore.getState().pending?.rows).toEqual([{ path: A, branch: "cf/a", kind: "", baseRef: "origin/main" }]);
    await vi.waitFor(() => {
      expect(useCleanupWorktreesStore.getState().pending?.rows).toEqual([{ path: A, branch: "cf/a", kind: "squash-merged", baseRef: "origin/main" }]);
    });
  });

  it("Remove runs worktree.cleanup on the picks with the dialog's arguments, confirmed: that run answers the caller", async () => {
    openAskedCleanup("p1", [A, B], asked);
    answerCleanupWorktrees(true);
    await vi.waitFor(() => {
      expect(invokeCommand).toHaveBeenCalledWith("worktree.cleanup", expect.anything(), { project: "p1", worktree: `${A}\n${B}`, dialog: "d1", window: "w1" }, undefined, { confirmed: true });
    });
    expect(answers()).toEqual([]);
  });

  it("Cancel declines; picks the window does not have open nothing", async () => {
    expect(openAskedCleanup("p1", ["/wt/app/gone"], asked)).toBe(false);
    expect(useCleanupWorktreesStore.getState().pending).toBeNull();
    openAskedCleanup("p1", [A], asked);
    answerCleanupWorktrees(false);
    await vi.waitFor(() => {
      expect(answers()).toEqual(["declined"]);
    });
    expect(invokeCommand.mock.calls.some((c) => c[0] === "worktree.cleanup")).toBe(false);
  });
});
