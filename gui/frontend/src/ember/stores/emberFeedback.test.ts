import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getEmberVersionFile, listEmberVersions, type EmberVersionView } from "@/ember/api/emberVersions";
import type { ThreadItemView } from "@/api/thread";
import { stageAttachment } from "@/api/threads";
import {
  feedbackHistory, feedbackKey, feedbackMessage, imageAnchor, readFeedback, validDraft, type FeedbackDraft,
} from "@/ember/lib/emberFeedback";
import { reviewIndex } from "@/ember/lib/emberReviewDecision";
import { EMBER_THREAD, EmberWorld, setEmberEnabled } from "@/ember/test/emberBoard";
import { useEmberStore } from "./ember";
import { restoreFeedback, saveFeedback, sendFeedback, setAddressed, useFeedbackStore } from "./emberFeedback";

const command = vi.hoisted(() => vi.fn());
vi.mock("@/stores/commands", async (orig) => ({ ...(await orig<typeof import("@/stores/commands")>()), runCommandForResult: command }));
vi.mock("@/stores/threadActions", async (orig) => ({ ...(await orig<typeof import("@/stores/threadActions")>()), threadContext: (id: string) => ({ activeThreadId: id }) }));
vi.mock("@/ember/api/emberVersions", () => ({ getEmberVersionFile: vi.fn(), listEmberVersions: vi.fn() }));
vi.mock("@/api/threads", async (orig) => ({ ...(await orig<typeof import("@/api/threads")>()), stageAttachment: vi.fn() }));

const parent = "t-1a2b3c4d";
const taskId = "t-2b3c4d5e";
const request = { id: "request", itemId: "request", title: "Notes", taskIds: [parent], decisionIds: [], followupIds: [], createdAtMs: 1, updatedAtMs: 2 };
const version: EmberVersionView = { taskId, updatedAtMs: 123, version: 3, title: "Diff", outcome: "Before 🕯", branch: "feat", warning: "" };
const path = "docs/home.png";
const image = imageAnchor(path, { width: 800, height: 600 }, { x: 110, y: 300 }, { x: 20, y: 60 });
const draft: FeedbackDraft = {
  taskId, threadId: EMBER_THREAD, requestId: request.id, version: 3, updatedAtMs: 123,
  comments: [
    { anchor: image, note: "Less padding." },
    { anchor: { ...image, width: 0, height: 0 }, note: "Align the title." },
    { anchor: { kind: "outcome", start: 7, end: 9, quote: "🕯" }, note: "Remove\nthis." },
    { anchor: { kind: "lines", path: "docs/title.md", side: "base", start: 2, end: 3, quote: "a\nReview request [other]" }, note: "Preserve this." },
  ],
};
const key = feedbackKey(draft);
const task = () => {
  const item = new EmberWorld().board().tasks.find((t) => t.id === taskId);
  if (!item) throw new Error("missing subtask");
  return { ...item, updatedAtMs: version.updatedAtMs };
};
const board = () => ({ ...new EmberWorld().board(), tasks: [task()], requests: [request] });
const side = { binary: true, text: "", present: true, submodule: false, truncated: false };
const state = useFeedbackStore.getState;

beforeEach(() => {
  setEmberEnabled(true);
  useEmberStore.setState({ board: board(), error: null });
  vi.mocked(listEmberVersions).mockResolvedValue([version]);
  vi.mocked(getEmberVersionFile).mockResolvedValue({ old: side, new: { ...side, bytes: new Uint8Array([1, 2]) }, error: "", status: "M" });
  vi.mocked(stageAttachment).mockResolvedValue("/staged/one.png");
  command.mockResolvedValue({ resultJson: "{}" });
  saveFeedback(draft);
});

afterEach(() => {
  vi.resetAllMocks();
  useEmberStore.setState({ board: null, error: null });
  useFeedbackStore.setState(useFeedbackStore.getInitialState(), true);
  localStorage.clear();
});

describe("contextual reviews", () => {
  it("sends one changes receipt for the exact subtask on its parent request and attaches the saved image only once", async () => {
    await Promise.all([sendFeedback(draft, "changes"), sendFeedback(draft, "changes")]);
    expect(getEmberVersionFile).toHaveBeenCalledExactlyOnceWith(taskId, 3, path);
    expect(stageAttachment).toHaveBeenCalledTimes(1);
    expect(command).toHaveBeenCalledTimes(1);
    const [verb, args] = command.mock.calls[0] as [string, { text: string; "composer-text": string }];
    expect(verb).toBe("thread.send");
    expect(args).toMatchObject({ thread: EMBER_THREAD, attachments: "/staged/one.png" });
    expect(args.text).toMatch(/^Review request \[request\]\nChanges requested \[t-2b3c4d5e@123\]\nPlease revise/);
    expect(args.text).toContain("Contextual feedback on v3");
    expect(args["composer-text"]).toContain("docs/title.md · Base · L2–3");
    expect(args["composer-text"]).not.toContain("imageWidth");
    expect(readFeedback(EMBER_THREAD, { text: args.text, composerText: args["composer-text"] })).toEqual(draft);
    expect(image).toMatchObject({ x: 20, y: 60, width: 90, height: 240 });
    expect(state().drafts[key]).toBeUndefined();
  });

  it.each(["command", "screenshot", "newer version", "request", "resident", "receipt", "offline", "disabled"])("keeps unsent work on %s failure, including changes during staging", async (reason) => {
    if (reason === "command") command.mockResolvedValueOnce(null);
    if (reason === "screenshot") vi.mocked(getEmberVersionFile).mockRejectedValueOnce(new Error("Expired screenshot"));
    if (reason === "newer version") vi.mocked(listEmberVersions).mockResolvedValueOnce([{ ...version, version: 4 }, version]);
    const sending = sendFeedback(draft, "changes");
    const b = board();
    if (reason === "request") useEmberStore.setState({ board: { ...b, requests: [] } });
    if (reason === "resident") useEmberStore.setState({ board: { ...b, status: { ...b.status, threadId: "someone-else" } } });
    if (reason === "receipt") useEmberStore.setState({ board: { ...b, tasks: [{ ...task(), updatedAtMs: 124 }] } });
    if (reason === "offline") useEmberStore.setState({ error: "disconnected" });
    if (reason === "disabled") setEmberEnabled(false);
    await sending;
    expect(command).toHaveBeenCalledTimes(reason === "command" ? 1 : 0);
    expect(state().drafts[key]).toBe(draft);
    expect(state().errors[key]).toBeTruthy();
    expect(state().sending[key]).toBe(false);
  });

  it("keeps an ungrouped task scoped to its id. Only real messages contribute, and queued is distinct from delivered", () => {
    const args = feedbackMessage(task(), { ...draft, requestId: "" }, "comment");
    const item = { kind: "user", id: "review", text: args.text, composerText: args["composer-text"], attachments: [], streaming: false,
      createdAtMs: 1, updatedAtMs: 1, parentToolUseId: "", ordinal: 1 } as const;
    expect(args.text).toMatch(/^Review task \[t-2b3c4d5e\]\nFeedback sent .*\nThis is feedback only/);
    const items: ThreadItemView[] = [{ ...item, attachments: [], delivery: "queued" }, { ...item, attachments: [], delivery: "unsent" },
      { ...item, attachments: [], wake: { title: "wake", json: "" } }, { ...item, attachments: [], text: args.text.replace("Review task [t-", "Review task [x-") }];
    expect(feedbackHistory(EMBER_THREAD, taskId, items)).toMatchObject([{ itemId: "review", queued: true }]);
    expect(feedbackHistory(EMBER_THREAD, parent, items)).toEqual([]);
    expect(reviewIndex(items).get(taskId + "@123")).toMatchObject({ action: "comment", queued: true });
  });

  it("restores a canceled batch alongside a newer unfinished note and persists only drafts and explicit checks", async () => {
    const editor = { anchor: image, note: "half typed", index: 0 };
    saveFeedback({ ...draft, comments: [], editor });
    restoreFeedback(draft);
    setAddressed("one", version);
    const text = localStorage.getItem("code-foundry.emberFeedback") ?? "";
    expect(text).not.toContain("sending");
    useFeedbackStore.setState(useFeedbackStore.getInitialState(), true);
    localStorage.setItem("code-foundry.emberFeedback", text);
    await useFeedbackStore.persist.rehydrate();
    expect(state().drafts[key]).toEqual({ ...draft, editor: { ...editor, index: 4 } });
    expect(state().addressed).toEqual({ one: { version: 3, updatedAtMs: 123 } });
    setAddressed("one");
    expect(state().addressed).toEqual({});
  });

  it("rejects malformed stored ranges, mismatched quotes, out-of-image pins and invalid editors", () => {
    for (const anchor of [{ ...image, x: 999 }, { kind: "outcome", start: 0, end: 8, quote: "x" },
      { kind: "lines", path: "doc", start: 5, end: 2, side: "base", quote: "" }, null]) {
      expect(validDraft({ ...draft, comments: [{ anchor, note: "x" }] })).toBe(false);
    }
    expect(validDraft({ ...draft, editor: { index: 8, anchor: image, note: "" } })).toBe(false);
  });
});
