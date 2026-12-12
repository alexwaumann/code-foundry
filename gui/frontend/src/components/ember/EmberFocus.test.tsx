import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadItemView } from "@/api/thread";
import { emberFocusDraftKey, threadDraftKey } from "@/lib/threadDraft";
import { clearDraft, getDraft, updateDraft } from "@/stores/compose";
import { useDictationStore } from "@/stores/dictation";
import { useEmberStore } from "@/stores/ember";
import { EMBER_THREAD as threadId, EmberWorld } from "@/test/emberBoard";
import { FocusBar, PreviewButton } from "./EmberFocus";
import { focusSummary } from "./focusSummary";
import { EmberFocusContext, useEmberFocus } from "./useEmberFocus";

const command = vi.hoisted(() => vi.fn());
vi.mock("@/stores/commands", async (orig) => ({ ...(await orig<typeof import("@/stores/commands")>()), runCommandForResult: command }));
vi.mock("@/stores/threadActions", async (orig) => ({ ...(await orig<typeof import("@/stores/threadActions")>()), threadContext: (activeThreadId: string) => ({ activeView: "thread", activeThreadId }) }));

const first = "t-1a2b3c4d";
const second = "t-9c0d1e2f";
const notes = { id: "r-1", itemId: "u-1", title: "Release notes", taskIds: [first], followupIds: [], decisionIds: ["d"], createdAtMs: 1, updatedAtMs: 2 };
const build = { ...notes, id: "r-2", itemId: "u-2", title: "Build", taskIds: [second], decisionIds: [] };
const board = { ...new EmberWorld().board(), requests: [notes, build] };
const main = threadDraftKey(threadId);
const a = emberFocusDraftKey(threadId, notes.itemId);
const b = emberFocusDraftKey(threadId, build.itemId);

beforeEach(() => {
  useEmberStore.setState({ board, error: null });
  command.mockReset().mockResolvedValue({ message: "", resultJson: "" });
});

afterEach(() => {
  cleanup();
  useEmberStore.setState({ board: null, error: null });
  useDictationStore.setState({ active: null });
  for (const key of [a, b, main]) clearDraft(key);
});

describe("atomic Focus switches", () => {
  it("uses the original item, switches directly and retains each draft and the original preview", () => {
    const { result } = renderHook(() => useEmberFocus(threadId, true));
    updateDraft(main, { text: "Later", emberRequest: { threadId, id: "r-3", title: "Other" } });
    act(() => { result.current.preview(first); });
    const obsolete = result.current.switchTo;
    act(() => { result.current.focus(); });
    expect(result.current.draftKey).toBe(a);
    updateDraft(a, { text: "First" });
    act(() => { result.current.switchTo(second, build.itemId); });
    expect(result.current.draftKey).toBe(b);
    updateDraft(b, { text: "Second" });
    act(() => { obsolete(first, notes.itemId); });
    expect(result.current.draftKey).toBe(b);
    act(() => { result.current.preview(first); });
    expect(result.current.draftKey).toBe(b);
    act(() => { result.current.switchTo(first, notes.itemId); });
    expect(getDraft(result.current.draftKey).text).toBe("First");
    act(() => { result.current.switchTo(second, build.itemId); });
    expect(getDraft(result.current.draftKey).text).toBe("Second");
    act(() => { result.current.back(); });
    expect(result.current.taskId).toBe(first);
    expect(getDraft(result.current.draftKey)).toMatchObject({ text: "Later", emberRequest: { id: "r-3" } });
    expect(command).not.toHaveBeenCalled();
  });

  it.each([
    ["disconnected", { error: "Disconnected" }],
    ["wrong resident", { board: { ...board, status: { ...board.status, threadId: "another" } } }],
    ["off", { board: { ...board, status: { ...board.status, enabled: false } } }],
    ["missing task", { board: { ...board, tasks: board.tasks.filter((t) => t.id !== second) } }],
    ["changed destination", { board: { ...board, requests: [notes, { ...build, itemId: "moved" }] } }],
    ["stale source", { board: { ...board, requests: [build] } }],
  ] as const)("rejects a switch at click time with a %s board", (_, change) => {
    const { result } = renderHook(() => useEmberFocus(threadId, true));
    act(() => { result.current.switchTo(first, notes.itemId); });
    act(() => {
      useEmberStore.setState(change);
      result.current.switchTo(second, build.itemId);
    });
    expect(result.current.draftKey).toBe(a);
    act(() => { result.current.back(); });
    expect(result.current.draftKey).toBe(main);
    expect(command).not.toHaveBeenCalled();
  });

  it.each([main, b])("checks recording and sending in %s before switching", (key) => {
    const { result } = renderHook(() => useEmberFocus(threadId, true));
    act(() => { result.current.switchTo(second, build.id); });
    expect(result.current.draftKey).toBe(main);
    act(() => {
      updateDraft(key, { phase: "attaching" });
      result.current.switchTo(second, build.itemId);
    });
    expect(result.current.draftKey).toBe(main);
    act(() => {
      updateDraft(key, { phase: "idle" });
      useDictationStore.setState({ active: { clientId: key + "@editor", phase: "listening", sessionId: "mic", startedAtMs: 42 } });
      result.current.switchTo(second, build.itemId);
    });
    expect(result.current.draftKey).toBe(main);
    expect(result.current.taskId).toBe("");
  });
});

const base = { ordinal: 1, createdAtMs: 1, updatedAtMs: 1, parentToolUseId: "", streaming: false };
const prompt = { ...base, id: "p", kind: "user", attachments: [], text: "Continue request [u-1]\n[Focus]\nAdd links", composerText: "Add links" } as const;
const reply = { ...base, id: "a", kind: "text", text: "I added the links.\n[Notes](cf-task://t-1a2b3c4d)" } as const;
const end = { ...base, id: "e", kind: "turnEnd", subtype: "success", isError: false, interrupted: false, stopReason: "", terminalReason: "",
  durationMs: 1, numTurns: 1, costUsd: 0, turnCostUsd: 0, model: "", inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, errors: [] } as const;
const task = board.tasks.find((t) => t.id === first) ?? (() => { throw new Error("Missing task"); })();

describe("summary sources", () => {
  it("quotes only the visible decision, current outcome and completed answer for this request", () => {
    const summary = focusSummary(notes, { ...task, state: "done", outcome: "Ready for review." }, [
      { ...prompt, id: "d", text: "Review request [r-1]\nInternal", composerText: "Leave out the beta" },
      { ...end, id: "d-end" }, prompt, reply, end,
      { ...prompt, id: "other", text: "Continue request [u-2]\n[Focus]\nBuild" },
      { ...reply, id: "else", text: "Built!" }, { ...end, id: "e2" },
    ]);
    expect(summary.split("\n")).toEqual(["Focus summary · Release notes", task.title + " · Ready for review.", "Decision · Leave out the beta", "Ember · I added the links."]);
  });

  const excluded: ThreadItemView[][] = [
    [prompt, reply], [prompt, reply, { ...end, isError: true }], [prompt, reply, { ...end, interrupted: true }],
    [prompt, reply, { ...prompt, id: "steer" }, end], [prompt, { ...reply, streaming: true }, end],
    [{ ...prompt, composerText: prompt.text }, reply, end], [{ ...prompt, id: "d", delivery: "queued" }],
    [{ ...prompt, id: "d", delivery: "unsent" }], [{ ...prompt, id: "d", wake: { title: "Timer", json: "{}" } }],
  ];
  it.each(excluded.map((items) => ({ items })))("omits ambiguous or incomplete evidence %#", ({ items }) => {
    expect(focusSummary(notes, task, items)).toBe("");
  });
});

function Panel() {
  const pane = useEmberFocus(threadId, true);
  return <EmberFocusContext.Provider value={pane}><PreviewButton taskId={second} /><FocusBar /></EmberFocusContext.Provider>;
}
const click = (name: string | RegExp) => { fireEvent.click(screen.getByRole("button", { name })); };
function leave() {
  click("Open preview");
  click("Focus on Build");
  click("Back to main chat");
}

describe("optional summary", () => {
  it("never sends on return, dismissal or resuming the same work", () => {
    render(<Panel />);
    leave();
    click("Skip summary");
    click("Focus on Build");
    click("Back to main chat");
    expect(screen.queryByRole("button", { name: /Review summary/ })).toBeNull();
    expect(command).not.toHaveBeenCalled();
  });

  it("keeps unsent summary edits on a return with the same evidence", async () => {
    render(<Panel />);
    leave();
    click(/Review summary/);
    const field = await screen.findByRole("textbox", { name: "Edit summary" });
    fireEvent.change(field, { target: { value: "Wait for the toolchain." } });
    fireEvent.keyDown(field, { key: "Escape" });
    click("Focus on Build");
    click("Back to main chat");
    click(/Review summary/);
    expect((await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Edit summary" })).value).toBe("Wait for the toolchain.");
    expect(command).not.toHaveBeenCalled();
  });

  it("retries the edited text through the resident without taking the Main chat draft", async () => {
    updateDraft(main, { text: "Later", emberRequest: { threadId, id: "r-1", title: "Release notes" } });
    command.mockResolvedValueOnce(null);
    render(<Panel />);
    leave();
    click(/Review summary/);
    const field = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Edit summary" });
    expect(field.value).toContain("wails v3.1 needs Go");
    fireEvent.change(field, { target: { value: "Wait for the toolchain." } });
    expect(command).not.toHaveBeenCalled();
    act(() => { useEmberStore.setState({ error: "Offline" }); });
    click("Share in main chat");
    expect(command).not.toHaveBeenCalled();
    act(() => { useEmberStore.setState({ error: null }); });
    click("Share in main chat");
    expect(await screen.findByText(/wasn’t sent/)).toBeTruthy();
    click("Share in main chat");
    await waitFor(() => { expect(screen.queryByRole("button", { name: /Review summary/ })).toBeNull(); });
    expect(command).toHaveBeenCalledTimes(2);
    expect(command).toHaveBeenLastCalledWith("thread.send", { id: threadId, text: "Wait for the toolchain." }, expect.anything());
    expect(getDraft(main)).toMatchObject({ text: "Later", emberRequest: { id: "r-1" } });
  });
});
