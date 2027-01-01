import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorktreeView } from "@/api/project";
import { useProjectsStore } from "@/stores/projects";

const invokeCommand = vi.hoisted(() => vi.fn());
const previewCleanup = vi.hoisted(() => vi.fn());
const notify = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notify", async (orig) => ({ ...(await orig<typeof import("@/lib/notify")>()), notify }));
// This window's events stream, which an asked dialog answers from.
vi.mock("@/api/events", async (orig) => ({ ...(await orig<typeof import("@/api/events")>()), currentClientId: () => "w1" }));
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), invokeCommand }));
vi.mock("@/api/project", async (orig) => ({ ...(await orig<typeof import("@/api/project")>()), previewCleanup }));
const { presentAskedCleanup } = await import("./openCleanupWorktrees");
const { AppDialogOutlet } = await import("@/components/dialog/AppDialogOutlet");

const P = "/src/app";
const A = "/wt/app/cf-a";
const B = "/wt/app/cf-b";
const answers = () => invokeCommand.mock.calls.filter((c) => c[0] === "dialog.answered").map((c) => (c[2] as Record<string, string>).answer);
/** worktree.cleanup with ask, as the daemon's ShowView names this window. */
const ask = (...picks: string[]) => {
  act(() => {
    presentAskedCleanup({ id: "d1", window: "w1", project: "p1", worktree: picks.join("\n") });
  });
};
const dialog = () => screen.queryByTestId("cleanup-dialog");
const rows = () => within(dialog() as HTMLElement).getAllByTestId("cleanup-row").map((r) => [r.dataset.path, within(r).queryByTestId("cleanup-kind")?.textContent ?? ""]);

function seed() {
  const status = { upstream: "", ahead: 0, behind: 0, staged: 0, modified: 0, untracked: 0, conflicted: 0, dirty: false, refreshedAtMs: 1, baseRef: "origin/main", baseAhead: 0, baseBehind: 0, error: "" };
  const wt = (path: string, branch: string) => ({ projectId: "p1", path, branch, head: "c", detached: false, isMain: path === P, status }) as WorktreeView;
  const project = { id: "p1", path: P, name: "app", defaultBranch: "main", githubSlug: "", remotes: ["origin"], git: true, worktrees: [wt(P, "main"), wt(A, "cf/a"), wt(B, "cf/b")] };
  useProjectsStore.setState({ byId: { p1: project }, order: ["p1"] });
}

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe("worktree.cleanup with ask", () => {
  beforeEach(() => {
    invokeCommand.mockReset();
    invokeCommand.mockResolvedValue({ message: "", resultJson: "" });
    notify.mockReset();
    previewCleanup.mockReset();
    previewCleanup.mockResolvedValue([{ path: A, branch: "cf/a", kind: "squash-merged", baseRef: "origin/main" }]);
    seed();
    render(<AppDialogOutlet />);
  });
  afterEach(() => {
    cleanup();
  });

  it("shows the picked worktrees at once, each taking its kind from worktree.cleanable when it answers", async () => {
    ask(A, B);
    expect(rows()).toEqual([
      [A, ""],
      [B, ""],
    ]);
    await settle();
    expect(rows()).toEqual([
      [A, "Squash-merged"],
      [B, ""],
    ]);
  });

  it("Remove runs worktree.cleanup on the picks with the dialog's arguments, confirmed: that run answers the caller", async () => {
    ask(A, B);
    fireEvent.click(within(dialog() as HTMLElement).getByTestId("cleanup-ok"));
    await settle();
    expect(invokeCommand).toHaveBeenCalledWith("worktree.cleanup", expect.anything(), { project: "p1", worktree: `${A}\n${B}`, dialog: "d1", window: "w1" }, undefined, { confirmed: true });
    expect(answers()).toEqual([]);
  });

  it("what went is the caller's to say when it waits, and the window's when nobody does", async () => {
    invokeCommand.mockResolvedValue({ message: "", resultJson: JSON.stringify({ projectId: "p1", removed: [{ path: A, branch: "cf/a" }] }) });
    ask(A);
    fireEvent.click(within(dialog() as HTMLElement).getByTestId("cleanup-ok"));
    await settle();
    expect(notify).not.toHaveBeenCalled();
    act(() => {
      presentAskedCleanup({ id: "d2", window: "w1", project: "p1", worktree: A, ack: "true" });
    });
    fireEvent.click(within(dialog() as HTMLElement).getByTestId("cleanup-ok"));
    await settle();
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: "Removed 1 worktree" }));
  });

  it("Cancel declines; picks the window does not have open nothing", async () => {
    ask("/wt/app/gone");
    expect(dialog()).toBeNull();
    expect(invokeCommand.mock.calls.find((c) => c[0] === "dialog.answered")?.[2]).toMatchObject({ dialog: "d1", answer: "declined", value: "the window does not have those worktrees yet" });
    invokeCommand.mockClear();
    ask(A);
    fireEvent.click(within(dialog() as HTMLElement).getByTestId("cleanup-cancel"));
    await settle();
    expect(answers()).toEqual(["declined"]);
    expect(invokeCommand.mock.calls.some((c) => c[0] === "worktree.cleanup")).toBe(false);
  });

  it("a call that picked none is asked about every worktree that would go, from the dry run", async () => {
    previewCleanup.mockResolvedValue([
      { path: A, branch: "cf/a", kind: "merged", baseRef: "origin/main" },
      { path: B, branch: "cf/b", kind: "no commits", baseRef: "origin/main" },
    ]);
    ask();
    await settle();
    expect(rows()).toEqual([
      [A, "Merged"],
      [B, "No commits"],
    ]);
    fireEvent.click(within(dialog() as HTMLElement).getAllByTestId("cleanup-pick")[1] as HTMLElement);
    fireEvent.click(within(dialog() as HTMLElement).getByTestId("cleanup-ok"));
    await settle();
    expect(invokeCommand).toHaveBeenCalledWith("worktree.cleanup", expect.anything(), { project: "p1", worktree: A, dialog: "d1", window: "w1" }, undefined, { confirmed: true });
  });

  it("a call that picked none, with nothing to go by the time the window looks: the caller hears why", async () => {
    previewCleanup.mockResolvedValue([]);
    ask();
    await settle();
    expect(dialog()).toBeNull();
    expect(invokeCommand.mock.calls.find((c) => c[0] === "dialog.answered")?.[2]).toMatchObject({ answer: "declined", value: "no worktree of the project would go now" });
  });

  it("open already: the caller hears busy, and the one open stays", async () => {
    ask(A);
    ask(B);
    await settle();
    expect(answers()).toEqual(["busy"]);
    expect(rows().map((r) => r[0])).toEqual([A]);
  });
});
