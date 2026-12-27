import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readChangedFile, readChanges } from "@/api/changes";
import type { CompareFileView, CompareSideView, CompareView } from "@/api/compare";
import { ThreadContext } from "@/components/thread/context";
import { useEmberStore } from "@/ember/stores/ember";
import { forgetEmberNotes } from "@/ember/stores/emberNotes";
import { EMBER_THREAD, EmberWorld, putEmberThread, setEmberEnabled } from "@/ember/test/emberBoard";
import { CF, FEAT, seedWorld, thread } from "@/test/projectsWorld";
import { EmberResult } from "./EmberResult";
import { EmberReviewHost } from "./EmberReview";

vi.mock("@/api/changes", async (orig) => ({ ...(await orig<typeof import("@/api/changes")>()), readChanges: vi.fn(), readChangedFile: vi.fn() }));

const root = "t-1a2b3c4d";
const piece = "t-2b3c4d5e";
const worker = "s-ember-notes";
const sha = "a".repeat(40);
const empty: CompareView = {
  base: { label: "origin/main", sha, source: { kind: "merge-base" } },
  head: { label: "Working tree", sha: "", source: { kind: "working" } },
  baseRef: "origin/main", error: "", files: [], totalFiles: 0, totalAdded: 0, totalDeleted: 0, skippedNames: 0, refusedFiles: 0, truncated: false,
};
const image = (path: string): CompareFileView => ({ path, status: "A", oldPath: "", added: 0, deleted: 0, binary: true, submodule: false });
const absent: CompareSideView = { present: false, binary: false, text: "", truncated: false, submodule: false };
let world: EmberWorld;

function show(taskId = root) {
  return render(
    <ThreadContext.Provider value={{ threadId: EMBER_THREAD, cwd: "/resident" }}>
      <EmberReviewHost>
        <EmberResult taskId={taskId} rowKey={`ember-result:${taskId}`} />
      </EmberReviewHost>
    </ThreadContext.Provider>,
  );
}

function open() {
  fireEvent.click(screen.getByRole("button", { name: /^Review / }));
  return within(screen.getByRole("dialog", { name: "Review" }));
}

beforeEach(() => {
  seedWorld();
  putEmberThread({}, [thread(worker, { worktreePath: FEAT })]);
  world = new EmberWorld();
  world.task(root, { state: "done", outcome: "Drafted the notes.", branch: "feat/sidebar" });
  vi.mocked(readChanges).mockResolvedValue(empty);
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  forgetEmberNotes();
  useEmberStore.setState({ board: null });
});

describe("review from an Ember result", () => {
  it("opens only for a completed result, reads its worker on demand and keeps its outcome with a clean tree", async () => {
    world.task(root, { state: "doing" });
    show();
    expect(screen.queryByRole("button", { name: /^Review / })).toBeNull();
    act(() => { world.task(root, { state: "done" }); });
    expect(readChanges).not.toHaveBeenCalled();
    const dialog = open();
    expect(await dialog.findByText("No changes in this working tree")).toBeTruthy();
    expect(dialog.getByText("Drafted the notes.")).toBeTruthy();
    expect(dialog.getByText(/aaaaaaaa → Current working tree · feat\/sidebar/)).toBeTruthy();
    expect(vi.mocked(readChanges).mock.calls[0]?.[0]).toEqual({ projectId: "repo-cf", worktree: FEAT, base: { kind: "merge-base" }, head: { kind: "working" } });
    expect(readChangedFile).not.toHaveBeenCalled();
  });

  it("keeps selection by id through identically named tasks and never changes the subject under an open review", async () => {
    world.task(piece, { title: "Add release notes for 0.20" });
    show();
    const dialog = open();
    await dialog.findByText("No changes in this working tree");
    fireEvent.keyDown(dialog.getByRole("combobox"), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: /t-2b3c4d5e/ }));
    expect(await dialog.findByText("42 PRs in docs/release-notes/prs.txt")).toBeTruthy();
    expect(dialog.getByText("This task has no worker thread.")).toBeTruthy();
    act(() => { world.task(piece, { state: "doing" }); });
    expect(dialog.getByText(/no longer available for review/)).toBeTruthy();
    expect(dialog.queryByText("Drafted the notes.")).toBeNull();
    expect(readChanges).toHaveBeenCalledTimes(1);
  });

  it.each(["removed", "unknown", "switched"] as const)("does not substitute a different checkout when the worker is %s", (state) => {
    if (state === "removed") {
      const board = world.board();
      const task = board.tasks.find((t) => t.id === root);
      if (task?.thread) task.thread.removed = true;
      useEmberStore.setState({ board });
    } else if (state === "unknown") putEmberThread();
    else putEmberThread({}, [thread(worker, { worktreePath: CF })]);
    show();
    const dialog = open();
    expect(dialog.getByText("Drafted the notes.")).toBeTruthy();
    expect(dialog.getByTestId("review-unavailable").textContent).toContain({ removed: "removed", unknown: "unavailable", switched: "now on main" }[state]);
    expect(readChanges).not.toHaveBeenCalled();
  });

  it("keeps a result that has only text and no branch, worker or subtasks reviewable", () => {
    world.addTask("t-00000001", "Read the plan");
    world.task("t-00000001", { state: "done", outcome: "No gaps found." });
    show("t-00000001");
    expect(open().getByText("No gaps found.")).toBeTruthy();
    expect(readChanges).not.toHaveBeenCalled();
  });

  it("reports failures and retries without leaving old files on screen", async () => {
    vi.mocked(readChanges).mockResolvedValueOnce({ ...empty, files: [image("a.png")], totalFiles: 1 }).mockRejectedValueOnce(new Error("Offline"));
    vi.mocked(readChangedFile).mockRejectedValueOnce(new Error("Gone"));
    show();
    const dialog = open();
    expect(await dialog.findByText("Gone")).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Refresh comparison" }));
    expect(await dialog.findByText(/Offline/)).toBeTruthy();
    expect(dialog.queryByText("a.png")).toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: "Retry" }));
    expect(await dialog.findByText("No changes in this working tree")).toBeTruthy();
  });

  it.each([["alone", "", "review-mode-only"], ["with an edit", "M", "review-mode"]])("says that a file's mode changed, %s", async (_name, status, testId) => {
    const text = { ...absent, present: true, text: "x\n" };
    const files = [{ ...image("run.sh"), status: "M", binary: false, mode: { from: "100644", to: "100755" } }];
    vi.mocked(readChanges).mockResolvedValue({ ...empty, files, totalFiles: 1 });
    vi.mocked(readChangedFile).mockResolvedValue({ error: "", status, old: text, new: status ? { ...text, text: "y\n" } : text });
    show();
    expect((await open().findByTestId(testId)).textContent).toContain("Its mode changed from 100644 to 100755.");
  });

  it("reads only an explicit pair from the list against its pinned base and never renders a truncated image", async () => {
    const files = [image("app.after.png"), image("app.before.png"), image("other.png")];
    vi.mocked(readChanges).mockResolvedValue({ ...empty, files, totalFiles: 3 });
    vi.mocked(readChangedFile).mockResolvedValue({ error: "", status: "A", old: absent, new: { ...absent, present: true, binary: true, truncated: true } });
    show();
    const dialog = open();
    expect(await dialog.findAllByText(/1 MiB comparison limit/)).toHaveLength(2);
    expect(dialog.queryByRole("img")).toBeNull();
    expect(vi.mocked(readChangedFile).mock.calls.map(([t, path]) => [t.base, path])).toEqual([
      [{ kind: "ref", ref: sha }, "app.before.png"], [{ kind: "ref", ref: sha }, "app.after.png"],
    ]);
  });

  it("says that private files were left out, and a comparison of only those is not one without changes", async () => {
    vi.mocked(readChanges).mockResolvedValueOnce({ ...empty, refusedFiles: 1 });
    show();
    const dialog = open();
    const none = await dialog.findByTestId("review-empty");
    expect(none.textContent).toContain("No files to display");
    expect(none.textContent).toContain("1 private file not shown.");
    expect(none.textContent).not.toContain("No changes");

    cleanup();
    vi.mocked(readChanges).mockResolvedValueOnce({ ...empty, files: [{ ...image("notes.md"), binary: false }], totalFiles: 1, refusedFiles: 2 });
    vi.mocked(readChangedFile).mockResolvedValue({ error: "", status: "A", old: absent, new: { ...absent, present: true, text: "# Notes\n" } });
    show();
    expect((await open().findByTestId("diff-refused-files")).textContent).toBe("2 private files not shown");
  });

  it("aborts the open worker read on close", async () => {
    vi.mocked(readChanges).mockImplementation(() => new Promise(() => {}));
    show();
    fireEvent.click(open().getByRole("button", { name: "Close review" }));
    await waitFor(() => { expect(vi.mocked(readChanges).mock.calls[0]?.[1]?.aborted).toBe(true); });
  });

  it("keeps an unsent note over Escape and a revised result, until Cancel", () => {
    setEmberEnabled(true);
    show();
    let dialog = open();
    fireEvent.click(dialog.getByRole("button", { name: "Request changes" }));
    fireEvent.change(dialog.getByRole("textbox", { name: "Request changes" }), { target: { value: "Keep the links." } });
    const escape = () => { fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }); };
    escape();
    expect(screen.queryByRole("dialog")).toBeNull();
    dialog = open();
    expect(dialog.getByRole<HTMLTextAreaElement>("textbox", { name: "Request changes" }).value).toBe("Keep the links.");
    escape();
    act(() => { 
      world.task(root, { outcome: "Drafted them again." });
      const board = world.board();
      useEmberStore.setState({ board: { ...board, tasks: board.tasks.map((t) => ({ ...t, updatedAtMs: (t.updatedAtMs ?? 0) + 1 })) } });
    });
    dialog = open();
    expect(dialog.getByRole<HTMLTextAreaElement>("textbox", { name: "Request changes" }).value).toBe("Keep the links.");
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    escape();
    dialog = open();
    expect(dialog.queryByRole("textbox")).toBeNull();
    // Opened and left without a word: the choices again.
    fireEvent.click(dialog.getByRole("button", { name: "Feedback" }));
    escape();
    expect(open().queryByRole("textbox")).toBeNull();
  });
});
