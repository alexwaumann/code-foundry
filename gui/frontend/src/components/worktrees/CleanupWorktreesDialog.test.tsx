import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CleanupRowView } from "@/api/project";

vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
const preview = vi.hoisted(() => ({ rows: [] as CleanupRowView[], fail: false, calls: [] as [string, string][] }));
vi.mock("@/api/project", async (orig) => ({
  ...(await orig<typeof import("@/api/project")>()),
  previewCleanup: (project: string, path = "") => {
    preview.calls.push([project, path]);
    return preview.fail ? Promise.reject(new Error("unavailable")) : Promise.resolve(preview.rows);
  },
}));
const notify = vi.hoisted(() => vi.fn<(n: { level: string; title: string; description?: React.ReactNode; action?: { label: string; onClick: () => void } }) => void>());
vi.mock("@/lib/notify", () => ({ notify, notifyProgress: vi.fn(), dismissNotice: vi.fn() }));

const { ConfirmDialog } = await import("@/components/confirm/ConfirmDialog");
const { CleanupWorktreesDialog } = await import("./CleanupWorktreesDialog");
const { cleanupMergedWorktrees } = await import("@/stores/projectActions");
const { runCommand } = await import("@/stores/commands");
const { confirmFirst, invocationsOf, resetDaemon } = await import("@/test/daemonFakes");
const { seedWorld } = await import("@/test/projectsWorld");

/**
 * worktree.cleanup's own confirm (stores/cleanupWorktrees.tsx): the rows from the
 * daemon's dry run (branch and why in a word, no paths, nothing kept), each ticked for the
 * user to pick which go, and the result toast naming only what went.
 */

const WT = "/Users/dev/.code-foundry/worktrees/alexwaumann/code-foundry";
const row = (branch: string, kind: CleanupRowView["kind"]): CleanupRowView => ({ path: `${WT}/${branch.replace("/", "-")}`, branch, kind, baseRef: "origin/main" });

/** The daemon removes what the dry run listed and answers with its JSON. */
function fakeCleanup(removed: readonly CleanupRowView[]) {
  confirmFirst("worktree.cleanup", "Remove merged worktrees?", () => ({
    message: "",
    resultJson: JSON.stringify({ projectId: "repo-cf", removed: removed.map((r) => ({ path: r.path, branch: r.branch, kind: "merged", reason: "merged" })) }),
  }));
}

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

/** Starts the cleanup the way the project menu does (or the leftover list's button: `inView`) and waits for its question; `done` settles with its answer. */
async function start(source: { inView?: boolean } = {}): Promise<{ done: Promise<boolean> }> {
  let done!: Promise<boolean>;
  act(() => {
    done = cleanupMergedWorktrees("repo-cf", source);
  });
  await settle();
  return { done };
}

beforeEach(() => {
  resetDaemon();
  seedWorld();
  preview.rows = [];
  preview.fail = false;
  preview.calls = [];
  notify.mockClear();
  render(
    <>
      <ConfirmDialog />
      <CleanupWorktreesDialog />
    </>,
  );
});
afterEach(() => {
  cleanup();
});

describe("CleanupWorktreesDialog", () => {
  it("lists what goes, branch and why in a word, no paths, each ticked; Remove runs it confirmed on those and the toast names only what went", async () => {
    preview.rows = [row("cf/usage-polish", "merged"), row("cf/prs-shrink-gui", "squash-merged"), row("cf/try-oxlint", "no commits")];
    fakeCleanup(preview.rows);
    const { done } = await start();
    expect(preview.calls).toEqual([["repo-cf", ""]]);
    const dialog = screen.getByTestId("cleanup-dialog");
    expect(screen.queryByTestId("confirm-dialog")).toBeNull();
    expect(within(dialog).getByTestId("cleanup-title").textContent).toBe("Clean up worktrees");
    expect(within(dialog).getByTestId("cleanup-project").textContent).toBe("code-foundry");
    expect(within(dialog).getByTestId("cleanup-about").textContent).toBe("Their work is already in main");
    expect(within(dialog).getByTestId("cleanup-body").textContent).toBe("The folders are deleted. The branches stay.");
    const rows = within(dialog).getAllByTestId("cleanup-row");
    expect(rows.map((r) => [within(r).getByTestId("cleanup-branch").textContent, within(r).getByTestId("cleanup-kind").textContent, r.hasAttribute("data-picked")])).toEqual([
      ["cf/usage-polish", "Merged", true],
      ["cf/prs-shrink-gui", "Squash-merged", true],
      ["cf/try-oxlint", "No commits", true],
    ]);
    expect(dialog.textContent).not.toContain(WT);
    expect(within(dialog).getByTestId("cleanup-ok").textContent).toBe("Remove 3 worktrees");

    fireEvent.click(within(dialog).getByTestId("cleanup-ok"));
    expect(await done).toBe(true);
    expect(invocationsOf("worktree.cleanup").map((i) => [i.confirmed, i.args])).toEqual([
      [false, { project: "repo-cf" }],
      [true, { project: "repo-cf", worktree: preview.rows.map((r) => r.path).join("\n") }],
    ]);
    expect(notify).toHaveBeenCalledTimes(1);
    const opts = notify.mock.calls[0]?.[0];
    expect(opts).toMatchObject({ level: "success", title: "Removed 3 worktrees" });
    render(<>{opts?.description}</>);
    expect(screen.getByTestId("cleanup-toast-branches").textContent).toBe("cf/usage-polishcf/prs-shrink-guicf/try-oxlint");
  });

  it("the user picks which go: an unticked row stays, and with none ticked Remove does nothing", async () => {
    preview.rows = [row("cf/usage-polish", "merged"), row("cf/prs-shrink-gui", "squash-merged"), row("cf/try-oxlint", "no commits")];
    const [a, b, c] = preview.rows as [CleanupRowView, CleanupRowView, CleanupRowView];
    fakeCleanup([a, c]);
    const { done } = await start();
    const dialog = screen.getByTestId("cleanup-dialog");
    const pick = (i: number) => within(within(dialog).getAllByTestId("cleanup-row")[i] as HTMLElement).getByTestId("cleanup-pick");
    for (const i of [0, 1, 2]) fireEvent.click(pick(i));
    const ok = within(dialog).getByTestId("cleanup-ok");
    expect(ok.textContent).toBe("Remove 0 worktrees");
    expect(ok.hasAttribute("disabled")).toBe(true);
    fireEvent.keyDown(dialog, { key: "Enter", metaKey: true });
    await settle();
    expect(screen.getByTestId("cleanup-dialog")).toBeTruthy();
    fireEvent.click(pick(2));
    expect(ok.textContent).toBe("Remove 1 worktree");
    expect(within(dialog).getByTestId("cleanup-body").textContent).toBe("Its folder is deleted. The branch stays.");
    fireEvent.click(pick(0));
    // Ticked again, a row keeps its place in the list.
    fireEvent.keyDown(dialog, { key: "Enter", metaKey: true });
    expect(await done).toBe(true);
    expect(invocationsOf("worktree.cleanup").at(-1)?.args).toEqual({ project: "repo-cf", worktree: `${a.path}\n${c.path}` });
    expect(b.path).not.toBe(a.path);
  });

  it("a call that named its worktrees is asked about those alone: the picks only narrow it", async () => {
    preview.rows = [row("cf/usage-polish", "merged"), row("cf/prs-shrink-gui", "squash-merged")];
    const [a] = preview.rows as [CleanupRowView, CleanupRowView];
    fakeCleanup([a]);
    let done!: Promise<boolean>;
    act(() => {
      done = runCommand("worktree.cleanup", { project: "repo-cf", worktree: a.path });
    });
    await settle();
    const dialog = screen.getByTestId("cleanup-dialog");
    expect(within(dialog).getAllByTestId("cleanup-branch").map((b) => b.textContent)).toEqual(["cf/usage-polish"]);
    fireEvent.click(within(dialog).getByTestId("cleanup-ok"));
    expect(await done).toBe(true);
    expect(invocationsOf("worktree.cleanup").at(-1)?.args).toEqual({ project: "repo-cf", worktree: a.path });
  });

  it("one worktree: singular words", async () => {
    preview.rows = [row("cf/usage-polish", "merged")];
    fakeCleanup(preview.rows);
    const { done } = await start();
    const dialog = screen.getByTestId("cleanup-dialog");
    expect(within(dialog).getByTestId("cleanup-about").textContent).toBe("Its work is already in main");
    expect(within(dialog).getByTestId("cleanup-body").textContent).toBe("Its folder is deleted. The branch stays.");
    expect(within(dialog).getByTestId("cleanup-ok").textContent).toBe("Remove 1 worktree");
    fireEvent.click(within(dialog).getByTestId("cleanup-ok"));
    await done;
    expect(notify.mock.calls[0]?.[0].title).toBe("Removed 1 worktree");
  });

  it("from the leftover list's button (inView) the rows going are the result: no toast", async () => {
    preview.rows = [row("cf/usage-polish", "merged")];
    fakeCleanup(preview.rows);
    const { done } = await start({ inView: true });
    fireEvent.click(within(screen.getByTestId("cleanup-dialog")).getByTestId("cleanup-ok"));
    expect(await done).toBe(true);
    expect(notify).not.toHaveBeenCalled();
  });

  it("nothing merged right now: no dialog, a toast that says so, with a fetch and a look again", async () => {
    fakeCleanup([]);
    const { done } = await start();
    expect(await done).toBe(false);
    expect(screen.queryByTestId("cleanup-dialog")).toBeNull();
    expect(screen.queryByTestId("confirm-dialog")).toBeNull();
    expect(invocationsOf("worktree.cleanup").map((i) => i.confirmed)).toEqual([false]);
    const toast = notify.mock.calls.at(-1)?.[0];
    expect(toast).toMatchObject({ level: "info", title: "No merged worktrees", action: { label: "Fetch and look again" } });

    // After the fetch, what would go now opens the dialog.
    preview.rows = [row("cf/usage-polish", "merged")];
    fakeCleanup(preview.rows);
    act(() => {
      toast?.action?.onClick();
    });
    await settle();
    await settle();
    expect(invocationsOf("git.fetch").map((i) => i.args)).toEqual([{ project: "repo-cf" }]);
    expect(within(screen.getByTestId("cleanup-dialog")).getAllByTestId("cleanup-row")).toHaveLength(1);
  });

  it("Cancel runs nothing and toasts nothing", async () => {
    preview.rows = [row("cf/usage-polish", "merged")];
    fakeCleanup(preview.rows);
    const { done } = await start();
    fireEvent.click(within(screen.getByTestId("cleanup-dialog")).getByTestId("cleanup-cancel"));
    expect(await done).toBe(false);
    expect(invocationsOf("worktree.cleanup").map((i) => i.confirmed)).toEqual([false]);
    expect(notify).not.toHaveBeenCalled();
  });

  it("a failed dry run falls back to the daemon's words in the generic confirm", async () => {
    preview.fail = true;
    fakeCleanup([]);
    const { done } = await start();
    expect(screen.queryByTestId("cleanup-dialog")).toBeNull();
    const generic = screen.getByTestId("confirm-dialog");
    expect(generic.textContent).toContain("Remove merged worktrees?");
    fireEvent.click(within(generic).getByTestId("confirm-ok"));
    expect(await done).toBe(true);
  });
});
