import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfirmationView } from "@/api/command";
import type { WorktreeView } from "@/api/project";
import { answerConfirm, useConfirmStore } from "@/stores/confirm";
import { useProjectsStore } from "@/stores/projects";

const invokeCommand = vi.hoisted(() => vi.fn());
class NeedsConfirm extends Error {
  constructor(readonly confirm: ConfirmationView) {
    super(confirm.message);
  }
}
// This window's events stream, which an asked dialog answers from.
vi.mock("@/api/events", async (orig) => ({ ...(await orig<typeof import("@/api/events")>()), currentClientId: () => "w1" }));
vi.mock("@/api/command", async (orig) => ({
  ...(await orig<typeof import("@/api/command")>()),
  invokeCommand,
  confirmationOf: (err: unknown) => (err instanceof NeedsConfirm ? err.confirm : null),
}));
const { invokeConfirmed } = await import("@/stores/commands");
const { RemoveWorktree, presentAskedRemoveWorktree } = await import("./openRemoveWorktree");
const { AppDialogOutlet } = await import("@/components/dialog/AppDialogOutlet");
const { openedDialogs } = await import("@/lib/openDialog");

const P = "/src/app";
const W = "/wt/app/cf-a";
const ctx = { activeTerminalId: "", activeThreadId: "", activeProjectId: "p1", activeWorktreePath: W, activeView: "projects", activeWorkspaceId: "" };
const first = new NeedsConfirm({ command: "worktree.delete", title: "Remove Worktree", message: `Remove worktree ${W}? This deletes files on disk.` });
const second = new NeedsConfirm({ command: "worktree.delete", title: "Delete Uncommitted Work", message: "uncommitted work", args: { force: "true" } });
const ok = { message: `removed worktree ${W}`, resultJson: "" };

/** What worktree.delete answers, call by call (the last one from then on); every other command answers ok. */
function deletes(...script: (NeedsConfirm | Error | typeof ok)[]) {
  invokeCommand.mockImplementation((name: string) => {
    if (name !== "worktree.delete") return Promise.resolve(ok);
    const next = script.length > 1 ? script.shift() : script[0];
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  });
}
const deleteCalls = () => invokeCommand.mock.calls.filter((c) => c[0] === "worktree.delete");

function seed(untracked: number) {
  const status = { upstream: "", ahead: 0, behind: 0, staged: 0, modified: 0, untracked, conflicted: 0, dirty: untracked > 0, refreshedAtMs: 1, baseRef: "origin/main", baseAhead: 0, baseBehind: 0, error: "" };
  const wt = (path: string, isMain: boolean) => ({ projectId: "p1", path, branch: isMain ? "main" : "cf/a", head: "c", detached: false, isMain, status }) as WorktreeView;
  const project = { id: "p1", path: P, name: "app", defaultBranch: "main", githubSlug: "", remotes: ["origin"], git: true, worktrees: [wt(P, true), wt(W, false)] };
  act(() => {
    useProjectsStore.setState({ byId: { p1: project }, order: ["p1"] });
  });
}

/** The worktree removed by something else (the CLI, a thread): its project keeps only the main one. */
function removedElsewhere() {
  act(() => {
    const project = useProjectsStore.getState().byId.p1;
    if (project) useProjectsStore.setState({ byId: { p1: { ...project, worktrees: project.worktrees.filter((w) => w.isMain) } } });
  });
}

/** What the dialog that shows was opened with; undefined when none shows. */
const shown = () => openedDialogs.getState().find((e) => e.open && e.definition === (RemoveWorktree as unknown))?.props;

async function dialogOpen() {
  await vi.waitFor(() => {
    expect(shown()).toMatchObject({ projectId: "p1", path: W });
  });
}

async function press(testId: string) {
  fireEvent.click(await screen.findByTestId(testId));
}

beforeEach(() => {
  render(<AppDialogOutlet />);
});
afterEach(() => {
  cleanup();
});

describe("worktree.delete's own dialog", () => {
  beforeEach(() => {
    invokeCommand.mockReset();
  });

  it("asks in the remove-worktree dialog, not the generic confirm", async () => {
    seed(0);
    deletes(first, ok);
    const done = invokeConfirmed("worktree.delete", { worktree: W }, ctx);
    await dialogOpen();
    expect(useConfirmStore.getState().pending).toBeNull();
    await press("remove-worktree-ok");
    expect(await done).toEqual(ok);
    expect(invokeCommand).toHaveBeenLastCalledWith("worktree.delete", ctx, { worktree: W }, undefined, { confirmed: true });
  });

  it("its worktree removed by something else while it asks: it closes, and nothing runs", async () => {
    seed(0);
    deletes(first, ok);
    const done = invokeConfirmed("worktree.delete", { worktree: W }, ctx);
    await dialogOpen();
    removedElsewhere();
    await vi.waitFor(() => {
      expect(shown()).toBeUndefined();
    });
    expect(await done).toBeNull();
    // Only the call that asked: no confirmed removal follows.
    expect(deleteCalls()).toHaveLength(1);
  });

  it("a yes while it showed the uncommitted files answers the daemon's second stage too", async () => {
    seed(3);
    deletes(first, second, ok);
    const done = invokeConfirmed("worktree.delete", { worktree: W }, ctx);
    await dialogOpen();
    expect(screen.getByTestId("remove-worktree-loss-count").textContent).toBe("3 uncommitted files are lost for good.");
    await press("remove-worktree-ok");
    expect(await done).toEqual(ok);
    expect(useConfirmStore.getState().pending).toBeNull();
    expect(shown()).toBeUndefined();
    expect(invokeCommand).toHaveBeenLastCalledWith("worktree.delete", ctx, { worktree: W, force: "true" }, undefined, { confirmed: true });
  });

  it("files that appeared after it opened: the dialog asks again, now with them", async () => {
    seed(0);
    deletes(first, second, ok);
    const done = invokeConfirmed("worktree.delete", { worktree: W }, ctx);
    await dialogOpen();
    await press("remove-worktree-ok");
    await vi.waitFor(() => {
      expect(deleteCalls()).toHaveLength(2);
    });
    seed(2);
    await dialogOpen();
    expect((await screen.findByTestId("remove-worktree-loss-count")).textContent).toBe("2 uncommitted files are lost for good.");
    await press("remove-worktree-cancel");
    expect(await done).toBeNull();
    expect(deleteCalls()).toHaveLength(2);
  });

  it("without a worktree (the palette's context-only invoke) the generic confirm asks", async () => {
    seed(0);
    deletes(first, ok);
    const done = invokeConfirmed("worktree.delete", {}, ctx);
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending?.options.text).toBe(first.confirm.message);
    });
    expect(shown()).toBeUndefined();
    answerConfirm(false);
    expect(await done).toBeNull();
  });

  it("delete-branch asks in the dialog too, which says the branch goes", async () => {
    seed(0);
    deletes(first, ok);
    const done = invokeConfirmed("worktree.delete", { worktree: W, "delete-branch": "true" }, ctx);
    await dialogOpen();
    expect(shown()).toMatchObject({ deleteBranch: true, force: false });
    expect(screen.getByTestId("remove-worktree-body").textContent).toBe("Its folder is deleted, and its branch too when it is merged.");
    expect(useConfirmStore.getState().pending).toBeNull();
    await press("remove-worktree-ok");
    expect(await done).toEqual(ok);
  });

  it("open already: it stays as the user left it, and the second removal is a no", async () => {
    seed(0);
    deletes(first);
    const one = invokeConfirmed("worktree.delete", { worktree: W }, ctx);
    await dialogOpen();
    const two = invokeConfirmed("worktree.delete", { worktree: W }, ctx);
    expect(await two).toBeNull();
    expect(shown()).toMatchObject({ path: W });
    await press("remove-worktree-cancel");
    expect(await one).toBeNull();
  });
});

describe("worktree.delete with ask", () => {
  const answers = () => invokeCommand.mock.calls.filter((c) => c[0] === "dialog.answered").map((c) => (c[2] as Record<string, string>).answer);
  /** worktree.delete with ask, as the daemon's ShowView names this window. */
  const ask = (params: Record<string, string>) => {
    act(() => {
      presentAskedRemoveWorktree({ id: "d1", window: "w1", project: "p1", ...params });
    });
  };

  beforeEach(() => {
    invokeCommand.mockReset();
    deletes(ok);
  });

  it("Remove runs worktree.delete with the call's arguments and the dialog's, confirmed: that run answers the caller", async () => {
    seed(0);
    ask({ worktree: W, "delete-branch": "true" });
    await dialogOpen();
    await press("remove-worktree-ok");
    await vi.waitFor(() => {
      expect(invokeCommand).toHaveBeenCalledWith("worktree.delete", expect.anything(), { worktree: W, "delete-branch": "true", dialog: "d1", window: "w1" }, undefined, { confirmed: true });
    });
    expect(answers()).toEqual([]);
  });

  it("a yes while it showed the uncommitted files answers the second stage of its run", async () => {
    seed(2);
    deletes(second, ok);
    ask({ worktree: W });
    await dialogOpen();
    await press("remove-worktree-ok");
    await vi.waitFor(() => {
      expect(invokeCommand).toHaveBeenLastCalledWith("worktree.delete", expect.anything(), { worktree: W, dialog: "d1", window: "w1", force: "true" }, undefined, { confirmed: true });
    });
    expect(shown()).toBeUndefined();
    expect(answers()).toEqual([]);
  });

  it("Cancel declines; a worktree the window does not have opens nothing", async () => {
    seed(0);
    ask({ worktree: "/wt/app/gone" });
    expect(shown()).toBeUndefined();
    expect(invokeCommand.mock.calls.find((c) => c[0] === "dialog.answered")?.[2]).toMatchObject({ answer: "declined", value: "the window does not have that worktree yet" });
    invokeCommand.mockClear();
    ask({ worktree: W });
    await dialogOpen();
    await press("remove-worktree-cancel");
    await vi.waitFor(() => {
      expect(answers()).toEqual(["declined"]);
    });
    expect(invokeCommand.mock.calls.some((c) => c[0] === "worktree.delete")).toBe(false);
  });

  it("its worktree removed by something else while it shows: it closes, and the caller hears that the worktree went", async () => {
    seed(0);
    ask({ worktree: W });
    await dialogOpen();
    removedElsewhere();
    await vi.waitFor(() => {
      expect(shown()).toBeUndefined();
    });
    expect(invokeCommand.mock.calls.filter((c) => c[0] === "dialog.answered").map((c) => c[2] as Record<string, string>)).toEqual([{ dialog: "d1", window: "w1", answer: "declined", value: "the worktree was removed while its dialog was open" }]);
    expect(deleteCalls()).toHaveLength(0);
  });

  it("a refusal closes nothing more and tells the caller what the user saw", async () => {
    seed(0);
    deletes(new Error("a thread is on it"));
    ask({ worktree: W });
    await dialogOpen();
    await press("remove-worktree-ok");
    await vi.waitFor(() => {
      expect(answers()).toEqual(["refused"]);
    });
  });
});
