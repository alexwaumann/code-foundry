import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadItemView } from "@/api/thread";
import { requestIndex } from "@/ember/lib/emberRequests";
import { resultKey, reviewIndex, reviewMessage } from "@/ember/lib/emberReviewDecision";
import { threadDraftKey } from "@/lib/threadDraft";
import { clearDraft, getDraft, updateDraft } from "@/stores/compose";
import { useEmberStore } from "@/ember/stores/ember";
import { forgetEmberNotes } from "@/ember/stores/emberNotes";
import { EMBER_THREAD, EmberWorld, setEmberEnabled } from "@/ember/test/emberBoard";
import { EmberAgendaHost } from "./EmberAgendaHost";
import { EmberReviewActions } from "./EmberReviewActions";
import { EmberFocusContext } from "./useEmberFocus";
import { More } from "@/ember/test/emberMore";
import { pickFromMore } from "@/ember/test/emberMorePick";

const command = vi.hoisted(() => vi.fn());
vi.mock("@/stores/commands", async (orig) => ({ ...(await orig<typeof import("@/stores/commands")>()), runCommandForResult: command }));
vi.mock("@/stores/threadActions", async (orig) => ({ ...(await orig<typeof import("@/stores/threadActions")>()), threadContext: (activeThreadId: string) => ({ activeView: "thread", activeThreadId }) }));

const board = new EmberWorld().board();
const task = board.tasks.find((t) => t.id === "t-2b3c4d5e") ?? (() => { throw new Error("Missing subtask"); })();
const request = { id: "r-1", itemId: "u1", title: "Release notes", taskIds: [task.parentId], followupIds: ["u3", "u4"], decisionIds: ["u5"], createdAtMs: 120, updatedAtMs: 140 };
const key = threadDraftKey(EMBER_THREAD);
const user = (id: string, text: string, patch: Partial<Extract<ThreadItemView, { kind: "user" }>> = {}): ThreadItemView => ({
  id, ordinal: 1, text, kind: "user", parentToolUseId: "", streaming: false, attachments: [], composerText: "", createdAtMs: 0, updatedAtMs: 0, ...patch,
});
const click = (name: string) => { fireEvent.click(screen.getByRole("button", { name })); };

beforeEach(() => {
  setEmberEnabled(true);
  useEmberStore.setState({ board: { ...board, requests: [request] } });
  command.mockReset().mockResolvedValue({ message: "", resultJson: "" });
});
afterEach(() => {
  cleanup();
  clearDraft(key);
  forgetEmberNotes();
  useEmberStore.setState({ board: null });
});

describe("resuming a request", () => {
  it("matches last Tuesday by the original local date even after a later update", () => {
    const now = new Date(2026, 11, 12, 7).getTime();
    const recent = { ...request, createdAtMs: new Date(2026, 11, 8, 23).getTime(), updatedAtMs: now };
    const older = { ...request, createdAtMs: new Date(2026, 11, 1, 23).getTime() };
    const list = requestIndex([older, recent], [], [], now);
    expect(list[0]?.search).toContain("last tuesday");
    expect(list[1]?.search).not.toContain("last tuesday");
  });

  it("uses only explicit messages and linked outcomes and keeps requests with missing prompts", () => {
    const list = requestIndex([request, { ...request, itemId: "u2", id: "r-2", updatedAtMs: 0, taskIds: [], followupIds: [], decisionIds: [] }], board.tasks, [
      user("u1", "Keep it short"), user("u2", "Nightly", { wake: { title: "Timer", json: "{}" } }),
      user("u3", "Continue request [r-1]\nSkip internals"), user("u4", "Continue request [r-1]\nNever seen", { delivery: "unsent" }),
      user("u5", "Skip the Wails upgrade"), user("u6", "Continue request [r-1]\nUnlinked"),
    ]);
    expect(list[0]?.prompt).toBe("Keep it short");
    expect(list[0]?.work.map((t) => t.id)).toEqual([task.parentId]);
    expect(list[0]?.messages).toEqual([
      { id: "u3", text: "Continue request [r-1]\nSkip internals", decision: false },
      { id: "u5", text: "Skip the Wails upgrade", decision: true },
    ]);
    expect(list[0]?.search).toContain("skip the wails");
    expect(list[0]?.search).toContain(task.title.toLocaleLowerCase());
    expect(list[1]?.search).not.toContain("skip");
    expect(list[1]?.prompt).toBeUndefined();
  });

  it("searches, then Reply quotes the request by title and id without sending or overwriting the draft", () => {
    updateDraft(key, { text: "My draft" });
    render(<More threadId={EMBER_THREAD} />);
    pickFromMore("Requests");
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "absent" } });
    expect(screen.getByText("No matching requests.")).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "0.20 release" } });
    click("Reply to Release notes");
    expect(Object.values(getDraft(key).citations)).toMatchObject([{ threadId: EMBER_THREAD, itemId: "u1", text: "Release notes (request r-1)", comment: "" }]);
    expect(getDraft(key).text).toContain("My draft");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(command).not.toHaveBeenCalled();
  });
});

describe("Focus, from Requests (the request strip's quick look had it)", () => {
  type Pane = NonNullable<ComponentProps<typeof EmberFocusContext.Provider>["value"]>;
  const pane = (target: Partial<Pane["target"]> | null = null) => ({
    target, busy: false, stale: false, switchTo: vi.fn(), back: vi.fn(),
  });
  const show = (fake: ReturnType<typeof pane>) => render(
    <EmberFocusContext.Provider value={fake as unknown as Pane}><More threadId={EMBER_THREAD} /></EmberFocusContext.Provider>,
  );

  it("focuses on the request's work and closes the drawer; in focus, it is the way back to the main chat", async () => {
    const fake = pane();
    show(fake);
    pickFromMore("Requests");
    click("Focus");
    expect(fake.switchTo).toHaveBeenCalledWith(task.parentId, "u1");
    await waitFor(() => { expect(screen.queryByRole("dialog")).toBeNull(); });
    cleanup();
    const focused = pane({ id: "u1", title: "Release notes", threadId: EMBER_THREAD });
    show(focused);
    pickFromMore("Requests");
    expect(screen.queryByRole("button", { name: "Focus" })).toBeNull();
    click("Back to main chat");
    expect(focused.back).toHaveBeenCalled();
  });

  it("is off while the composer sends or the request's focus has gone", () => {
    show({ ...pane(), busy: true });
    pickFromMore("Requests");
    expect(screen.getByRole("button", { name: "Focus" }).hasAttribute("disabled")).toBe(true);
  });
});

describe("Follow-ups, opened from Requests", () => {
  const more = () => screen.getByRole("button", { name: "More" });
  const agenda = () => screen.findByTestId("ember-agenda");

  it("takes the keyboard once the dialog is gone, closes on Escape and gives it back to Requests", async () => {
    render(<EmberAgendaHost threadId={EMBER_THREAD} header={<More threadId={EMBER_THREAD} />}><textarea /></EmberAgendaHost>);
    // Twice: the second time the panel is already open when the dialog closes over it.
    for (const open of [false, true]) {
      pickFromMore("Requests");
      fireEvent.click(screen.getByRole("button", { name: /^Follow-ups/ }));
      const panel = await agenda();
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(document.activeElement).toBe(panel);
      });
      // Radix hands focus back a task after its dialog is gone.
      await act(() => new Promise((r) => setTimeout(r, 0)));
      expect(document.activeElement).toBe(panel);
      if (!open) continue;
      fireEvent.keyDown(panel, { key: "Escape" });
      expect(screen.queryByTestId("ember-agenda")).toBeNull();
      await waitFor(() => { expect(document.activeElement).toBe(more()); });
    }
  });

  it("dims the chat behind it as every other overlay does, so it never gets lighter", async () => {
    render(<EmberAgendaHost threadId={EMBER_THREAD} header={<More threadId={EMBER_THREAD} />}><textarea /></EmberAgendaHost>);
    pickFromMore("Requests");
    fireEvent.click(screen.getByRole("button", { name: /^Follow-ups/ }));
    await agenda();
    expect(screen.getByRole("button", { name: "Dismiss follow-ups" }).className.split(" ")).toContain("bg-cf-scrim");
  });
});

describe("reviewing a result", () => {
  it("keeps unsent edits with the selected result when comparing two pieces", () => {
    const sent = vi.fn();
    const show = (id: string) => {
      const selected = board.tasks.find((t) => t.id === id);
      if (!selected) throw new Error("Missing result");
      return <EmberReviewActions threadId={EMBER_THREAD} task={selected} onSent={sent} />;
    };
    const { rerender } = render(show(task.id));
    click("Feedback");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Earlier note" } });
    rerender(show("t-3a4b5c6d"));
    expect(screen.queryByRole("textbox")).toBeNull();
    rerender(show(task.id));
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("Earlier note");
    expect(command).not.toHaveBeenCalled();
  });

  it("approves only this result, follows the subtask to its request and sends once", async () => {
    const sent = vi.fn();
    render(<EmberReviewActions threadId={EMBER_THREAD} task={task} onSent={sent} />);
    click("Approve");
    click("Approve");
    await waitFor(() => { expect(sent).toHaveBeenCalledTimes(1); });
    expect(command).toHaveBeenCalledTimes(1);
    expect(command).toHaveBeenCalledWith("thread.send", {
      thread: EMBER_THREAD, "composer-text": "Approved · " + task.title,
      text: "Review request [r-1]\nApproved [" + resultKey(task) + "]\nI accept this result only. This does not authorize merging, publishing or deploying.",
    }, { ctx: { activeView: "thread", activeThreadId: EMBER_THREAD }, quiet: true });
  });

  it.each([["Request changes", "Send request"], ["Feedback", "Send feedback"]])("retains %s on refusal and refuses a changed outcome", async (action, submit) => {
    command.mockResolvedValueOnce(null);
    const sent = vi.fn();
    render(<EmberReviewActions threadId={EMBER_THREAD} task={task} onSent={sent} />);
    click(action);
    click(submit);
    expect(command).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Keep the links." } });
    click(submit);
    await screen.findByRole("alert");
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("Keep the links.");
    expect(command).toHaveBeenCalledTimes(1);
    expect(sent).not.toHaveBeenCalled();
    act(() => { useEmberStore.setState({ board: { ...board, tasks: [{ ...task, updatedAtMs: 12345 }] } }); });
    expect(screen.getByRole("alert").textContent).toContain("result changed");
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Unsent feedback" }).value).toBe("Keep the links.");
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it("reflects queued, delivered, superseded and unsent decisions from the chat, isolating revisions", () => {
    const approved = reviewMessage(task, undefined, "approve", "").text;
    const changes = reviewMessage(task, request.id, "changes", "Keep the links").text;
    const note = reviewMessage(task, request.id, "comment", "Thanks").text;
    const items = [user("u1", approved), user("u2", changes, { delivery: "queued" }), user("u3", note)];
    const reviews = reviewIndex(items);
    expect(reviews.get(resultKey(task))).toEqual({ action: "changes", queued: true, itemId: "u2" });
    expect(reviews.get(resultKey({ ...task, updatedAtMs: 321 }))).toBeUndefined();
    expect(reviewIndex([user("a", approved), user("b", changes, { delivery: "unsent" }), user("c", changes, { parentToolUseId: "tool" })]).get(resultKey(task))?.action).toBe("approve");
  });
});
