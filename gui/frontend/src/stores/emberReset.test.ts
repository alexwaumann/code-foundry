import { afterEach, describe, expect, it, vi } from "vitest";
import * as emberApi from "@/api/ember";
import { feedbackKey, type FeedbackDraft } from "@/lib/emberFeedback";
import { checkpointKey } from "@/lib/emberVisit";
import { emberFocusDraftKey, threadDraftKey } from "@/lib/threadDraft";
import { keepTimelinePlace, resetTimelinePlaces, timelinePlace } from "@/lib/timelinePlace";
import { readStored, startComposerDrafts, STORAGE_KEY } from "@/shell/composerDrafts";
import { EMBER_THREAD as threadId, EmberWorld, putEmberThread } from "@/test/emberBoard";
import { useCiteStore } from "./cite";
import { getDraft, updateDraft, useComposeStore } from "./compose";
import { holdEmberBoard, useEmberStore } from "./ember";
import { saveFeedback, useFeedbackStore } from "./emberFeedback";
import { keepMemoryDraft, keepReviewDraft, useEmberNotesStore } from "./emberNotes";
import { applyEmberReset, startEmberResetSync } from "./emberReset";
import { useRecentFilesStore } from "./recentFiles";
import { useSubagentViewStore } from "./subagentView";
import { applyWatchBatch, openPageModal, useThreadStore } from "./thread";
import { editThreadMessage } from "./threadActions";
import { openThreadFind, useThreadFindStore } from "./threadFind";
import { useThreadsStore } from "./threads";

const other = threadId + "-worker";
const main = threadDraftKey(threadId);
const focus = emberFocusDraftKey(threadId, "request:one");
const worker = threadDraftKey(other);
const result = { threadId, resetId: "one", enabled: true, archived: true };
const board = { ...new EmberWorld().board(), tasks: [], resetId: result.resetId };
const feedback: FeedbackDraft = {
  threadId, taskId: "task", requestId: "one", updatedAtMs: 10, version: 1,
  comments: [{ anchor: { kind: "outcome", start: 0, end: 1, quote: "a" }, note: "Change this" }],
};
const storedFocus = focus.slice(threadDraftKey("").length);
const stop: (() => void)[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const release of stop.splice(0)) release();
  useComposeStore.setState(useComposeStore.getInitialState());
  useFeedbackStore.setState(useFeedbackStore.getInitialState());
  useEmberStore.setState(useEmberStore.getInitialState());
  useCiteStore.setState(useCiteStore.getInitialState());
  useThreadStore.setState(useThreadStore.getInitialState());
  useThreadsStore.setState(useThreadsStore.getInitialState());
  useThreadFindStore.setState(useThreadFindStore.getInitialState());
  useRecentFilesStore.setState(useRecentFilesStore.getInitialState());
  resetTimelinePlaces();
  localStorage.clear();
});

describe("Ember reset", () => {
  it("discards only the resident's drafts, attachments, feedback, visits and live conversation state", () => {
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    stop.push(startComposerDrafts());
    for (const [i, key] of [main, focus, worker].entries()) {
      updateDraft(key, { text: key, attachments: [{ id: "a" + String(i), name: "a.png", size: 10, type: "image/png",
        url: "blob:" + key, file: null, kind: "image", stagedPath: "/staged/" + key, pages: null, thumb: null }] });
    }
    updateDraft(main, { emberRequest: { threadId, id: "one", title: "Private" } });
    useComposeStore.setState({ preview: { draftKey: focus, id: "a1", open: true, returnFocus: null } });
    window.dispatchEvent(new Event("pagehide"));
    expect(readStored().records.threads[storedFocus]?.attachments).toHaveLength(1);
    const editing = { [main]: "a", [focus]: "b", [worker]: "c" };
    useCiteStore.setState({ editing, texts: editing });
    const file = { base: "", project: "proj", path: "/example" };
    useRecentFilesStore.setState({ byKey: { [main]: [file], [worker]: [file] } });
    saveFeedback(feedback);
    const elsewhere = { ...feedback, threadId: other };
    saveFeedback(elsewhere);
    const memory = { id: "m1", kind: "personal", text: "Half a thought" } as const;
    keepMemoryDraft(memory, memory);
    keepReviewDraft("t-1", { action: "changes", note: "Keep the links." });
    const key = feedbackKey(feedback);
    useFeedbackStore.setState({ addressed: { [key + "item/1"]: { version: 2, updatedAtMs: 22 } }, sending: { [key]: true } });
    const place = { index: 0, offset: 42, rows: [{ key: "answer" }] };
    for (const id of [threadId, other]) {
      localStorage.setItem(checkpointKey(id), "visit");
      keepTimelinePlace(id, place);
      openThreadFind(id, "search");
      openPageModal(id + "/run", id, "old-page");
    }
    localStorage.setItem("code-foundry.theme", "keep");
    const choices: Record<string, Record<string, boolean>> = { [threadId]: { "msg:one": true }, [other]: { two: true } };
    useThreadStore.setState({ folds: choices, expanded: choices, pending: { [threadId]: { threadId, seq: 1, pending: [] } } });
    useSubagentViewStore.setState({ viewing: { threadId, runId: "run" } });
    useEmberStore.setState({ board: new EmberWorld().board(), lastCelebration: "burst", focus: { id: "task", seq: 1 } });
    applyEmberReset(result);

    expect(Object.keys(useComposeStore.getState().drafts)).toEqual([worker]);
    expect(useComposeStore.getState().preview).toBeNull();
    expect(revoke.mock.calls.flat().sort()).toEqual(["blob:" + main, "blob:" + focus].sort());
    expect(readStored().threads).toEqual({ [other]: worker });
    expect(Object.keys(readStored().records.threads)).toEqual([other]);
    expect(useCiteStore.getState()).toMatchObject({ editing: { [worker]: "c" }, texts: { [worker]: "c" } });
    expect(useCiteStore.getState().texts[focus]).toBeUndefined();
    expect(useFeedbackStore.getState()).toEqual({ drafts: { [feedbackKey(elsewhere)]: elsewhere }, errors: { [feedbackKey(elsewhere)]: "" }, sending: {}, addressed: {} });
    expect(useEmberNotesStore.getState()).toEqual({ memories: [], reviews: {} });
    expect(localStorage.getItem("code-foundry.emberFeedback")).not.toContain('"threadId":"' + threadId + '"');
    expect(localStorage.getItem(checkpointKey(threadId))).toBeNull();
    expect(localStorage.getItem(checkpointKey(other))).toBe("visit");
    expect(localStorage.getItem("code-foundry.theme")).toBe("keep");
    expect(useRecentFilesStore.getState().byKey).toEqual({ [worker]: [file] });
    expect(timelinePlace(threadId)).toBeUndefined();
    expect(timelinePlace(other)).toEqual(place);
    expect(Object.keys(useThreadFindStore.getState().byThread)).toEqual([other]);
    expect(useSubagentViewStore.getState().viewing).toBeNull();
    const state = useThreadStore.getState();
    expect(state.pending).toEqual({});
    expect(Object.keys(state.pageModals)).toEqual([other + "/run"]);
    expect(state.expanded).toEqual({ [other]: { two: true } });
    expect(state.folds).toEqual(state.expanded);
    expect(useEmberStore.getState()).toMatchObject({ board: null, focus: null, lastCelebration: null });
  });

  it("cleans a stale profile before the shell hydrates, including attachment-only drafts and unreferenced quotes", () => {
    const quote = { threadId, itemId: "item", start: 0, end: 1, text: "x", prefix: "", suffix: "", comment: "" };
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      v: 1, threads: { [threadId]: "[Quote](cf-cite://a) [Quote](cf-cite://b)", [storedFocus]: "", [other]: "[Quote](cf-cite://b)" },
      records: { threads: { [storedFocus]: { attachments: [{ id: "a1", name: "img", path: "p", type: "image/png", size: 1, kind: "image", pages: null }] } } },
      texts: { draft: "another" }, spaces: { space: "keep" }, cites: { a: quote, b: quote },
    }));
    stop.push(startEmberResetSync());
    useEmberStore.setState({ board });
    expect(readStored()).toEqual({ threads: { [other]: "[Quote](cf-cite://b)" }, texts: { draft: "another" }, spaces: { space: "keep" },
      records: { texts: {}, threads: {}, spaces: {} }, cites: { b: { ...quote, id: "b" } } });
    stop.push(startComposerDrafts());
    expect(getDraft(main).text).toBe("");
    expect(getDraft(focus).attachments).toHaveLength(0);
  });

  it.each(["board", "reply"])("keeps a new draft when the %s arrives first and across the next launch", (first) => {
    stop.push(startEmberResetSync(), startComposerDrafts());
    const publish = () => { useEmberStore.setState({ board: { ...board } }); };
    const reply = () => { applyEmberReset(result); };
    updateDraft(focus, { text: "old" });
    (first === "board" ? publish : reply)();
    expect(getDraft(focus).text).toBe("");
    updateDraft(main, { text: "new" });
    (first === "board" ? reply : publish)();
    publish();
    expect(getDraft(main).text).toBe("new");
    expect(useEmberStore.getState().reset?.archived).toBe(true);
    stop.pop()?.();
    stop.pop()?.();
    useEmberStore.setState(useEmberStore.getInitialState());
    useComposeStore.setState(useComposeStore.getInitialState());
    stop.push(startEmberResetSync(), startComposerDrafts());
    publish();
    expect(getDraft(main).text).toBe("new");
    useEmberStore.setState({ board: { ...board, resetId: "two" } });
    expect(getDraft(main).text).toBe("");
  });

  it("ignores queued board pushes from before a second reset", async () => {
    vi.spyOn(emberApi, "watchEmberBoard").mockImplementation(async function* (signal) {
      yield board;
      applyEmberReset({ ...result, resetId: "two" });
      updateDraft(main, { text: "new" });
      yield { ...board };
      yield { ...board, resetId: "two" };
      await new Promise<void>((resolve) => { signal.addEventListener("abort", () => { resolve(); }); });
    });
    stop.push(startEmberResetSync(), holdEmberBoard());
    await vi.waitFor(() => { expect(useEmberStore.getState().board?.resetId).toBe("two"); });
    expect(getDraft(main).text).toBe("new");
  });

  it("finishes in memory if storage is blocked after the daemon commits", () => {
    saveFeedback(feedback);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("Blocked", "SecurityError"); });
    updateDraft(main, { text: "before" });
    applyEmberReset(result);
    expect(getDraft(main).text).toBe("");
    expect(useFeedbackStore.getState().drafts).toEqual({});
    expect(useEmberStore.getState().reset?.resetId).toBe(result.resetId);
  });

  it("forgets cached messages and a late message recovery when another window resets with no board held", async () => {
    putEmberThread();
    stop.push(startEmberResetSync());
    applyWatchBatch(threadId, [{ kind: "snapshot", threadId, seq: 1, items: [], pending: [], mcp: null, commands: [], agents: [] }]);
    const recovery = editThreadMessage(threadId, { text: "private", composerText: "", attachments: [] }, focus);
    const key = "code-foundry.ember-reset.v1." + threadId;
    localStorage.setItem(key, result.resetId);
    window.dispatchEvent(new StorageEvent("storage", { key, newValue: result.resetId }));
    updateDraft(focus, { text: "new" });
    expect(await recovery).toBe(false);
    expect(getDraft(focus).text).toBe("new");
    expect(useThreadStore.getState().logs[threadId]).toBeUndefined();
  });
});
