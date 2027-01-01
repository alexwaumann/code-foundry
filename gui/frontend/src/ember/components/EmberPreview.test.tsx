import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompareSideView, CompareView } from "@/api/compare";
import type { EmberPictureView } from "@/ember/api/ember";
import { getEmberVersion, getEmberVersionFile, listEmberVersions, type EmberVersionView } from "@/ember/api/emberVersions";
import { ThreadContext } from "@/components/thread/context";
import { useFeedbackStore } from "@/ember/stores/emberFeedback";
import { useEmberStore } from "@/ember/stores/ember";
import { EMBER_THREAD, EmberWorld, setEmberEnabled } from "@/ember/test/emberBoard";
import { EmberResult } from "./EmberResult";
import { EmberPreview } from "./EmberPreview";
import { FocusBar, PreviewButton } from "./EmberFocus";
import { EmberFocusContext, useEmberFocus } from "./useEmberFocus";

const command = vi.hoisted(() => vi.fn());
vi.mock("@/stores/commands", async (orig) => ({ ...(await orig<typeof import("@/stores/commands")>()), runCommandForResult: command }));
vi.mock("@/stores/threadActions", async (orig) => ({ ...(await orig<typeof import("@/stores/threadActions")>()), threadContext: (activeThreadId: string) => ({ activeView: "thread", activeThreadId }) }));
vi.mock("@/ember/api/emberVersions", () => ({ listEmberVersions: vi.fn(), getEmberVersion: vi.fn(), getEmberVersionFile: vi.fn() }));

const root = "t-1a2b3c4d";
const request = { id: "u", itemId: "u", taskIds: [root], followupIds: [], decisionIds: [], title: "Release notes", createdAtMs: 1, updatedAtMs: 2 };
const snapshot = (version: number): EmberVersionView => ({
  taskId: root, version, updatedAtMs: version * 10, title: "Draft", branch: "feature/notes",
  warning: version === 1 ? "One file skipped" : "", outcome: version === 1 ? "First pass" : "Updated with links",
});
const files = (path = "preview.png"): CompareView => ({
  base: { label: "origin/main", sha: "a".repeat(40), source: { kind: "merge-base" } },
  head: { label: "Working tree", sha: "", source: { kind: "working" } },
  baseRef: "origin/main", error: "", totalFiles: 1, totalAdded: 0, totalDeleted: 0, skippedNames: 0, refusedFiles: 0, truncated: false,
  files: [{ path, status: "A", oldPath: "", added: 0, deleted: 0, binary: true, submodule: false }],
});
const absent: CompareSideView = { present: false, binary: false, text: "", truncated: false, submodule: false };

function Preview({ journal = false }: { journal?: boolean }) {
  const state = useEmberFocus(EMBER_THREAD, true);
  return (
    <ThreadContext.Provider value={{ threadId: EMBER_THREAD, cwd: "/resident" }}>
      <EmberFocusContext.Provider value={state}>
        {journal ? <EmberResult taskId={root} rowKey={"ember-result:" + root} /> : <PreviewButton taskId={root} />}
        <FocusBar />
        {state.taskId && <EmberPreview taskId={root} />}
        {state.stale && "Unavailable"}
      </EmberFocusContext.Provider>
    </ThreadContext.Provider>
  );
}

const click = (name: string) => { fireEvent.click(screen.getByRole("button", { name })); };
const poster: EmberPictureView = { version: 2, path: "preview.png", width: 400, height: 200 };
function publish(id = "u", updatedAtMs = 20, picture: EmberPictureView | null = poster) {
  const board = new EmberWorld().board();
  useEmberStore.setState({
    board: { ...board, requests: [{ ...request, id, itemId: id }], tasks: board.tasks.map((t) => t.id === root ? { ...t, state: "done", updatedAtMs, picture } : t) },
    error: null,
  });
}

beforeEach(() => {
  setEmberEnabled(true);
  publish();
  command.mockResolvedValue({ message: "", resultJson: "" });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  URL.createObjectURL = () => "blob:preview";
  URL.revokeObjectURL = vi.fn();
  vi.mocked(listEmberVersions).mockResolvedValue([snapshot(2), snapshot(1)]);
  vi.mocked(getEmberVersion).mockResolvedValue(files());
  vi.mocked(getEmberVersionFile).mockResolvedValue({ old: absent, new: { ...absent, binary: true, present: true, bytes: new Uint8Array([0]) }, status: "A", error: "" });
});

afterEach(() => {
  cleanup();
  useFeedbackStore.setState(useFeedbackStore.getInitialState(), true);
  vi.resetAllMocks();
  useEmberStore.setState({ board: null });
});

describe("journal deliverables", () => {
  it("opens the matching saved capture and removes the second image while Preview is open", async () => {
    render(<Preview journal />);
    const image = await screen.findByAltText("Preview v2 · preview.png");
    expect(image.getAttribute("src")).toBe("blob:preview");
    // The board names the picture: the card reads its bytes and nothing else.
    expect(getEmberVersionFile).toHaveBeenCalledExactlyOnceWith(root, 2, "preview.png", expect.any(AbortSignal));
    expect(listEmberVersions).not.toHaveBeenCalled();
    expect(getEmberVersion).not.toHaveBeenCalled();
    fireEvent.click(image);
    await screen.findByAltText("v2: preview.png");
    expect(screen.queryByAltText(/Preview v/)).toBeNull();
    click("Close preview");
    expect(await screen.findByAltText("Preview v2 · preview.png")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Review / })).toBeTruthy();

    // Opening Preview resumes a previous choice. Clicking the picture
    // directly must instead land on the revision shown in the journal.
    click("Open preview");
    await screen.findByAltText("v2: preview.png");
    click("v1 · Original");
    await screen.findByAltText("v1: preview.png");
    click("Close preview");
    click("Open preview");
    await screen.findByAltText("v1: preview.png");
    click("Close preview");
    fireEvent.click(await screen.findByAltText("Preview v2 · preview.png"));
    await screen.findByAltText("v2: preview.png");
    expect(screen.queryByAltText("v1: preview.png")).toBeNull();
  });

  it("draws the picture's box at once, with its ratio, before its bytes come", () => {
    // A version of its own: the saved bytes of one the card showed before stay cached.
    publish("u", 70, { ...poster, version: 7 });
    vi.mocked(getEmberVersionFile).mockReturnValue(new Promise(() => {}));
    render(<Preview journal />);
    const box = screen.getByTestId("ember-poster-box");
    expect(box.style.aspectRatio).toBe("400 / 200");
    expect(screen.getByRole("button", { name: "Preview v7 · preview.png" })).toBeTruthy();
    expect(screen.queryByAltText(/Preview v/)).toBeNull();
  });

  it("draws no picture and reads no bytes when the board names none", () => {
    publish("u", 30, null);
    render(<Preview journal />);
    expect(screen.queryByTestId("ember-poster-box")).toBeNull();
    expect(getEmberVersionFile).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Open preview" })).toBeTruthy();
  });

  it("keeps the picture's box, quiet, when its saved bytes cannot be shown", async () => {
    publish("u", 50, { ...poster, version: 5 });
    vi.mocked(getEmberVersionFile).mockResolvedValue({ old: absent, new: { ...absent, present: true, truncated: true, bytes: new Uint8Array([1]) }, status: "A", error: "" });
    render(<Preview journal />);
    await waitFor(() => { expect(getEmberVersionFile).toHaveBeenCalledTimes(1); });
    const box = screen.getByTestId("ember-poster-box");
    await waitFor(() => { expect(box.querySelector("svg")).not.toBeNull(); });
    expect(box.style.aspectRatio).toBe("400 / 200");
    expect(screen.queryByAltText(/Preview v/)).toBeNull();
    expect(screen.getByRole("button", { name: "Preview v5 · preview.png" })).toBeTruthy();
  });

  it("keeps the box when the image itself does not load", async () => {
    render(<Preview journal />);
    fireEvent.error(await screen.findByAltText("Preview v2 · preview.png"));
    expect(screen.queryByAltText(/Preview v/)).toBeNull();
    expect(screen.getByTestId("ember-poster-box").querySelector("svg")).not.toBeNull();
  });
});

describe("Ember preview", () => {
  it("reads only the opened task, retains the version across Back, and never retargets a draft", async () => {
    render(<Preview />);
    expect(listEmberVersions).not.toHaveBeenCalled();
    click("Open preview");
    expect(await screen.findByAltText("v2: preview.png")).toBeTruthy();
    expect(getEmberVersionFile).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Main chat")).toBeTruthy();
    click("v1 · Original");
    click("Focus on Release notes");
    expect(await screen.findByAltText("v1: preview.png")).toBeTruthy();
    expect(screen.getByText("One file skipped")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Approve/ })).toBeNull();
    act(() => { publish("other"); });
    expect(screen.getByText("Unavailable")).toBeTruthy();
    click("Back to main chat");
    expect(screen.getByText("First pass")).toBeTruthy();
    expect(screen.queryByText("Unavailable")).toBeNull();
    expect(listEmberVersions).toHaveBeenCalledTimes(1);
    click("Close preview");
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(command).not.toHaveBeenCalled();
  });

  it("compares saved result bytes and approves only the matching version through the resident", async () => {
    render(<Preview />);
    click("Open preview");
    await screen.findByAltText("v2: preview.png");
    click("Compare with v1");
    await screen.findByAltText("v1: preview.png");
    expect(screen.getByAltText("v2: preview.png")).toBeTruthy();
    expect(getEmberVersionFile).toHaveBeenCalledWith(root, 1, "preview.png", expect.any(AbortSignal));
    expect(getEmberVersionFile).toHaveBeenCalledWith(root, 2, "preview.png", expect.any(AbortSignal));
    click("Approve v2");
    click("Approve v2");
    await waitFor(() => { expect(command).toHaveBeenCalledTimes(1); });
    expect(command).toHaveBeenCalledWith("thread.send", expect.objectContaining({
      thread: EMBER_THREAD, text: "Review request [u]\nApproved [t-1a2b3c4d@20]\nI accept this result only. This does not authorize merging, publishing or deploying.",
    }), expect.anything());
  });

  it("distinguishes a missing capture from a deletion, and keeps a pinned older version read-only", async () => {
    vi.mocked(getEmberVersion).mockImplementation((_, n) => Promise.resolve(files(n === 1 ? "older.png" : "preview.png")));
    render(<Preview />);
    click("Open preview");
    await screen.findByAltText("v2: preview.png");
    click("v2 · Latest");
    click("Compare with v1");
    await screen.findByText("This path wasn’t captured in v1.");
    expect(getEmberVersionFile).toHaveBeenCalledTimes(1);
    vi.mocked(listEmberVersions).mockResolvedValue([snapshot(3), snapshot(2), snapshot(1)]);
    act(() => { publish("u", 30); });
    await screen.findByText("View v3");
    expect(screen.queryByRole("button", { name: /Approve/ })).toBeNull();
    click("View v3");
    expect(await screen.findByRole("button", { name: "Approve v3" })).toBeTruthy();
  });

  it("says that a version's private files were not saved, also when it has nothing else", async () => {
    vi.mocked(getEmberVersion).mockResolvedValue({ ...files(), refusedFiles: 2 });
    render(<Preview />);
    click("Open preview");
    await screen.findByAltText("v2: preview.png");
    expect(screen.getByTestId("saved-refused-files").textContent).toBe("2 private files not shown");
    click("Close preview");

    vi.mocked(getEmberVersion).mockResolvedValue({ ...files(), files: [], totalFiles: 0, refusedFiles: 1 });
    click("Open preview");
    expect(await screen.findByText("1 private file not shown")).toBeTruthy();
    expect(screen.queryByText(/No file changes/)).toBeNull();
  });

  it("labels a legacy checkout separately and never substitutes it on a snapshot error", async () => {
    vi.mocked(listEmberVersions).mockResolvedValueOnce([]);
    render(<Preview />);
    click("Open preview");
    await screen.findByText(/Showing the live checkout/);
    expect(screen.getByRole("button", { name: "Approve result" })).toBeTruthy();
    click("Close preview");
    vi.mocked(listEmberVersions).mockRejectedValueOnce(new Error("Offline"));
    click("Open preview");
    await screen.findByText(/Couldn’t load saved versions/);
    expect(screen.queryByText(/live checkout/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Approve/ })).toBeNull();
    click("Retry");
    await screen.findByAltText("v2: preview.png");
  });

  it("offers the full history when a task has many revisions", async () => {
    vi.mocked(listEmberVersions).mockResolvedValue([1, 2, 3, 4, 5].map(snapshot));
    publish("u", 50);
    render(<Preview />);
    click("Open preview");
    const selector = await screen.findByRole("combobox", { name: "Saved version" });
    fireEvent.keyDown(selector, { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "v3" }));
    await screen.findByAltText("v3: preview.png");
    expect(screen.getByRole("button", { name: "Compare with v2" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Approve/ })).toBeNull();
  });
  it("isolates pending feedback by request, task and receipt through navigation and a failed send", async () => {
    render(<Preview />);
    click("Open preview");
    await screen.findByAltText("v2: preview.png");
    const selectOutcome = () => {
      click("Comment on outcome");
      const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Select outcome text" });
      box.setSelectionRange(0, 7);
      fireEvent.select(box);
      click("Comment on selection");
    };
    const comment = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Comment" });
    selectOutcome();
    fireEvent.change(comment(), { target: { value: "Unfinished" } });
    click("Close preview");
    click("Open preview");
    await screen.findByAltText("v2: preview.png");
    expect(comment().value).toBe("Unfinished");
    click("Add comment");
    selectOutcome();
    fireEvent.change(comment(), { target: { value: "Drop this one" } });
    click("Add comment");
    click("Remove comment 2");
    click("Edit comment 1");
    fireEvent.change(comment(), { target: { value: "More detail" } });
    click("Save comment");
    click("v1 · Original");
    await screen.findByAltText("v1: preview.png");
    expect(screen.queryByRole("button", { name: /Comment on|Request changes|Approve/ })).toBeNull();
    click("View v2");
    await screen.findByAltText("v2: preview.png");
    command.mockResolvedValueOnce(null);
    click("Send as feedback only");
    await screen.findByText(/Feedback wasn’t sent/);
    expect(command).toHaveBeenCalledWith("thread.send", expect.objectContaining({
      thread: EMBER_THREAD, text: expect.stringContaining("Feedback sent [t-1a2b3c4d@20]") as unknown,
      "composer-text": "Feedback sent · Add release notes for 0.20 · v2\n1. Outcome\nMore detail",
    }), expect.anything());
    expect(screen.getByText("More detail")).toBeTruthy();
    act(() => { publish("moved"); });
    expect(screen.queryByRole("button", { name: "Request changes" })).toBeNull();
    expect(screen.getByText(/Unsent feedback on v2/)).toBeTruthy();
    act(() => { publish(); });
    expect(screen.getByRole("button", { name: "Request changes" })).toBeTruthy();
    vi.mocked(listEmberVersions).mockResolvedValue([snapshot(3), snapshot(2)]);
    act(() => { publish("u", 30); });
    await screen.findByAltText("v3: preview.png");
    expect(screen.getByText(/Unsent feedback on v2/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Request changes" })).toBeNull();
    expect(command).toHaveBeenCalledTimes(1);
  });

  it("uses the selected subtask’s saved receipt while retaining the parent’s request", async () => {
    const piece = "t-2b3c4d5e";
    const board = useEmberStore.getState().board;
    if (!board) throw new Error("missing board");
    useEmberStore.setState({ board: { ...board, tasks: board.tasks.map((t) => t.id === piece ? { ...t, updatedAtMs: 40 } : t) } });
    vi.mocked(listEmberVersions).mockImplementation((id) => Promise.resolve([id === piece ? { ...snapshot(4), taskId: id } : snapshot(2)]));
    render(<Preview />);
    click("Open preview");
    await screen.findByAltText("v2: preview.png");
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Preview task" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: /t-2b3c4d5e/ }));
    await screen.findByAltText("v4: preview.png");
    click("Comment on outcome");
    const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Select outcome text" });
    box.setSelectionRange(0, 7);
    fireEvent.select(box);
    click("Comment on selection");
    fireEvent.change(screen.getByRole("textbox", { name: "Comment" }), { target: { value: "More examples" } });
    click("Add comment");
    click("Request changes");
    await waitFor(() => { expect(command).toHaveBeenCalledWith("thread.send", expect.objectContaining({
      thread: EMBER_THREAD, text: expect.stringContaining("Review request [u]\nChanges requested [t-2b3c4d5e@40]") as unknown,
    }), expect.anything()); });
  });
});
