import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EmberWorld, putEmberThread, setEmberEnabled } from "@/test/emberBoard";

// The board stream is the store's (one WatchBoard however many views: ember.spec.ts); the test publishes boards itself.
vi.mock("@/stores/ember", async (orig) => ({ ...(await orig<typeof import("@/stores/ember")>()), holdEmberBoard: () => () => undefined }));
const runCommandForResult = vi.hoisted(() => vi.fn(() => Promise.resolve({ message: "", resultJson: "" })));
vi.mock("@/stores/commands", async (orig) => ({ ...(await orig<typeof import("@/stores/commands")>()), runCommandForResult }));

const { BoardSurface } = await import("./BoardSurface");
const { focusEmberTask, useEmberStore } = await import("@/stores/ember");
const { useUiStore } = await import("@/stores/ui");
const { useNeedsStore } = await import("@/stores/needs");
const { useThreadStore } = await import("@/stores/thread");
const { registerEmberQuestions, useEmberAskStore } = await import("@/stores/emberAsk");
const { registerTimeline } = await import("@/stores/cite");
const { getDraft, clearDraft } = await import("@/stores/compose");
const { threadDraftKey } = await import("@/lib/threadDraft");
const { takeBoardReply, resetBoardReply } = await import("./boardReply");
const { EMBER_THREAD } = await import("@/test/emberBoard");

/**
 * The Board panel (docs/notes/ember-3-gui.md, ember-fixes-1-gui.md, ember-fixes-2-gui.md,
 * ember-fixes-2-timers.md, ember-fixes-3-board.md) over the mock's seeded board: its
 * sections and counts, the cards and their worker rows, a lead's team, the Scheduled list
 * and its ×, and the task a link asked for. lib/ember.test.ts has the rules.
 */

let world: EmberWorld;

const board = () => screen.getByTestId("ember-board");
const counts = () => screen.getByTestId("ember-board-counts").textContent;
const card = (id: string) => {
  const el = board().querySelector<HTMLElement>(`[data-testid="ember-task"][data-task="${id}"]`);
  if (!el) throw new Error(`no card ${id}`);
  return el;
};
const worker = (thread: string) => {
  const el = board().querySelector<HTMLElement>(`[data-testid="ember-worker"][data-thread="${thread}"]`);
  if (!el) throw new Error(`no worker row ${thread}`);
  return el;
};
const text = (el: HTMLElement, id: string) => within(el).queryByTestId(id)?.textContent ?? null;
const ids = (section: string) => [...screen.getByTestId(`ember-section-${section}`).querySelectorAll("[data-testid=ember-task]")].map((e) => e.getAttribute("data-task"));
const sections = () => [...board().querySelectorAll("section[data-testid^='ember-section-']")].map((e) => e.getAttribute("data-testid"));
const count = (section: string) => within(screen.getByTestId(`ember-section-${section}`)).getByTestId("ember-section-count").textContent;

beforeEach(() => {
  setEmberEnabled(true);
  putEmberThread();
  world = new EmberWorld();
  world.publish();
  runCommandForResult.mockClear();
});

afterEach(() => {
  cleanup();
  useEmberStore.setState({ board: null, error: null, focus: null });
  useNeedsStore.setState({ popup: null, popupRequest: null });
  useThreadStore.setState({ pending: {} });
});

describe("BoardSurface", () => {
  it("In progress (blocked first) and Done today in board order with their counts, no empty sections; a new todo lands in Up next, live", () => {
    render(<BoardSurface />);
    expect(counts()).toBe("3 in progress · 0 up next");
    expect(ids("in-progress")).toEqual(["t-9c0d1e2f", "t-1a2b3c4d", "t-4c5d6e7f"]);
    expect(count("in-progress")).toBe("3");
    expect(ids("done-today")).toEqual(["t-3a4b5c6d", "t-7e8f9a0b"]);
    expect(count("done-today")).toBe("2");
    expect(screen.queryByTestId("ember-section-needs-you")).toBeNull();
    expect(screen.queryByTestId("ember-section-up-next")).toBeNull();
    expect(screen.queryByTestId("ember-section-scheduled")).toBeNull();
    act(() => {
      world.addTask("t-0f0f0f0f", "Same for thread read");
    });
    expect(counts()).toBe("3 in progress · 1 up next");
    expect(ids("up-next")).toEqual(["t-0f0f0f0f"]);
    expect(count("up-next")).toBe("1");
  });

  it("a parent's card: x of y done, its worker and its pieces always shown; the done piece's outcome in its row, its branch under it; short ages", () => {
    render(<BoardSurface />);
    const notes = card("t-1a2b3c4d");
    expect(text(notes, "ember-task-meta")).toBe("1 of 2 done");
    expect(notes.querySelector("[data-icon]")?.getAttribute("data-icon")).toBe("working");
    expect(within(notes).getAllByTestId("ember-worker")).toHaveLength(3);
    const piece = notes.querySelector<HTMLElement>('[data-testid="ember-worker"][data-subtask]');
    if (!piece) throw new Error("no piece");
    expect(text(piece, "ember-worker-title")).toBe("List the PRs merged since v0.19.1");
    expect(text(piece, "ember-worker-meta")).toBe("42 PRs in docs/release-notes/prs.txt");
    expect(text(notes, "ember-worker-outcome")).toBeNull();
    expect(text(notes, "ember-worker-branch")).toBe("cf/release-notes-prs");
    const todo = within(notes).getAllByTestId("ember-worker")[2];
    if (!todo) throw new Error("no todo piece");
    expect(text(todo, "ember-worker-meta")).toBe("Queued");
    expect(text(worker("s-ember-notes"), "ember-worker-age")).toBe("1m");
  });

  it("the tree line: each row's elbow, the line on to a later sibling, and a lead's team one level deeper", () => {
    render(<BoardSurface />);
    const lines = (row: HTMLElement) => [row.querySelector("[data-elbow]")?.getAttribute("data-elbow"), [...row.querySelectorAll("[data-rail]")].map((r) => r.getAttribute("data-rail"))];
    // The notes card: three rows on one line, the last ending it; the branch line under the done piece carries it on.
    expect(within(card("t-1a2b3c4d")).getAllByTestId("ember-worker").map(lines)).toEqual([["0", ["0"]], ["0", ["0"]], ["0", []]]);
    // The lead's card: the lead, its line down to its team, which hangs one level deeper.
    expect(within(card("t-4c5d6e7f")).getAllByTestId("ember-worker").map(lines)).toEqual([["0", ["1"]], ["1", ["1"]], ["1", ["1"]], ["1", []]]);
    // A card with one row: its elbow alone.
    expect(within(card("t-9c0d1e2f")).getAllByTestId("ember-worker").map(lines)).toEqual([["0", []]]);
  });

  it("a lead's team: its rows under the lead's, counted as working; a member finishing, live; a row opens its thread", () => {
    render(<BoardSurface />);
    const lead = card("t-4c5d6e7f");
    // The lead waits on its team: Working, not Idle.
    expect(text(lead, "ember-task-meta")).toBe("Working");
    const rows = within(lead).getAllByTestId("ember-worker");
    expect(rows.map((r) => [r.dataset.thread, r.dataset.team ?? ""])).toEqual([
      ["s-ember-lead", ""],
      ["s-ember-team-schema", "true"],
      ["s-ember-team-post", "true"],
      ["s-ember-team-put", "true"],
    ]);
    // The lead's report names its workers by id: the board says their names.
    expect(text(worker("s-ember-lead"), "ember-worker-meta")).toBe("Schema done; handlers in Notes API: validate POST /notes and Notes API: validate PUT /notes/:id");
    expect(text(worker("s-ember-team-schema"), "ember-worker-meta")).toBe("Schema in internal/api/notes_schema.go");
    expect(text(worker("s-ember-team-post"), "ember-worker-meta")).toBe("Working");
    expect(worker("s-ember-team-post").querySelector("[data-dot]")?.getAttribute("data-dot")).toBe("doing");
    act(() => {
      world.status("s-ember-team-post", "attention", "finished");
    });
    expect(text(worker("s-ember-team-post"), "ember-worker-meta")).toBe("Finished");
    fireEvent.click(worker("s-ember-team-put"));
    expect(useUiStore.getState().selection).toEqual({ kind: "thread", id: "s-ember-team-put" });
    fireEvent.click(worker("s-ember-notes"));
    expect(useUiStore.getState().selection).toEqual({ kind: "thread", id: "s-ember-notes" });
  });

  it("a worker waiting on the user: Needs input on its row and its card; a budget stop says so", () => {
    render(<BoardSurface />);
    act(() => {
      world.status("s-ember-team-put", "attention", "question: 404 or 422 for a bad id?");
      world.status("s-ember-notes", "attention", "budget reached");
    });
    expect(text(worker("s-ember-team-put"), "ember-worker-meta")).toBe("Needs input");
    expect(text(card("t-4c5d6e7f"), "ember-task-meta")).toBe("Needs input");
    // A budget stop waits on the user too (waitingThreads): its card says why.
    expect(ids("needs-you")).toEqual(["t-1a2b3c4d", "t-4c5d6e7f"]);
    expect(text(card("t-1a2b3c4d"), "ember-task-ask-text")).toBe("Stopped at budget");
    expect(text(worker("s-ember-notes"), "ember-worker-meta")).toBe("Stopped at budget");
  });

  it("Needs you comes first, amber, with its count: the question and Answer, which opens the asking thread", () => {
    render(<BoardSurface />);
    act(() => {
      world.status("s-ember-team-put", "attention", "question: 404 or 422 for a bad id?");
    });
    expect(sections()[0]).toBe("ember-section-needs-you");
    expect(count("needs-you")).toBe("1");
    expect(ids("in-progress")).toEqual(["t-9c0d1e2f", "t-1a2b3c4d"]);
    const lead = card("t-4c5d6e7f");
    expect(lead.dataset.asks).toBe("true");
    expect(lead.querySelector("[data-icon]")?.getAttribute("data-icon")).toBe("asks");
    expect(text(lead, "ember-task-ask-text")).toBe("404 or 422 for a bad id?");
    const answer = within(lead).getByRole("button", { name: "Answer: Validate notes API input" });
    fireEvent.click(answer);
    expect(useUiStore.getState().selection).toEqual({ kind: "thread", id: "s-ember-team-put" });
    expect(useNeedsStore.getState().popup).toBeNull();
  });

  it("a permission request: its line on the card, and Answer opens it in the Needs you popup", () => {
    render(<BoardSurface />);
    act(() => {
      useThreadStore.setState({ pending: { "s-ember-notes": { threadId: "s-ember-notes", seq: 1, pending: [{ requestId: "r-1", itemId: "i-1", question: false, toolName: "Bash", summary: "Bash gh release edit v0.19.1" }] } } });
      world.status("s-ember-notes", "attention", "permission: Bash");
    });
    expect(ids("needs-you")).toEqual(["t-1a2b3c4d"]);
    const notes = card("t-1a2b3c4d");
    expect(text(notes, "ember-task-ask-text")).toBe("Bash gh release edit v0.19.1");
    fireEvent.click(within(notes).getByTestId("ember-task-answer"));
    expect(useNeedsStore.getState()).toMatchObject({ popup: "s-ember-notes", popupRequest: "r-1" });
  });

  it("a lead reporting done waits on Ember's check: reported done, the waiting line, a done dot; closed, it leaves In progress", () => {
    render(<BoardSurface />);
    act(() => {
      for (const id of ["s-ember-team-post", "s-ember-team-put", "s-ember-lead"]) world.status(id, "attention", "finished");
      world.report("s-ember-lead", "done", "POST and PUT /notes validated; pushed cf/notes-validation");
    });
    const lead = card("t-4c5d6e7f");
    expect(text(lead, "ember-task-meta")).toBe("Reported done");
    expect(text(lead, "ember-task-unclosed")).toBe("Worker reported done, waiting for Ember to check");
    expect(worker("s-ember-lead").querySelector("[data-dot]")?.getAttribute("data-dot")).toBe("done");
    act(() => {
      world.task("t-4c5d6e7f", { state: "done" });
    });
    expect(ids("in-progress")).toEqual(["t-9c0d1e2f", "t-1a2b3c4d"]);
  });

  it("Scheduled: Ember's timers soonest first, between Up next and Done today; the × cancels through thread.unsubscribe", async () => {
    render(<BoardSurface />);
    const note = "Remind the user to review the PWA branch (t-aa39dec3)";
    act(() => {
      world.addTimer("sub-once", 90, { note });
      world.addTimer("sub-ping", 2, { every: "2m" });
    });
    const scheduled = screen.getByTestId("ember-section-scheduled");
    const timers = () => within(scheduled).queryAllByTestId("ember-timer");
    expect(timers().map((t) => t.dataset.timer)).toEqual(["sub-ping", "sub-once"]);
    expect(counts()).toBe("3 in progress · 0 up next · 2 scheduled");
    expect(sections()).toEqual(["ember-section-in-progress", "ember-section-scheduled", "ember-section-done-today"]);
    const [ping, once] = timers();
    if (!ping || !once) throw new Error("no timers");
    // A ping has no note: Reminder.
    expect(text(ping, "ember-timer-note")).toBe("Reminder");
    expect(text(ping, "ember-timer-every")).toBe("every 2m");
    expect(text(once, "ember-timer-note")).toBe(note);
    expect(text(once, "ember-timer-every")).toBeNull();
    expect(text(once, "ember-timer-when")).toMatch(/^(\w{3} )?\d{1,2}:\d{2} [AP]M$/);
    expect(within(once).getByTestId("ember-timer-cancel").getAttribute("aria-label")).toBe(`Cancel the timer: ${note}`);
    await act(async () => {
      fireEvent.click(within(once).getByTestId("ember-timer-cancel"));
      await Promise.resolve();
    });
    expect(runCommandForResult).toHaveBeenCalledWith("thread.unsubscribe", { subscription: "sub-once" }, { quiet: true });
    // The row goes with the board's next update.
    act(() => {
      world.removeTimer("sub-once");
    });
    expect(timers().map((t) => t.dataset.timer)).toEqual(["sub-ping"]);
    expect(counts()).toBe("3 in progress · 0 up next · 1 scheduled");
    act(() => {
      world.removeTimer("sub-ping");
    });
    expect(screen.queryByTestId("ember-section-scheduled")).toBeNull();
    expect(counts()).toBe("3 in progress · 0 up next");
  });

  it("reveals the linked result even beyond the ten latest cards or after midnight", () => {
    Element.prototype.scrollIntoView = vi.fn();
    const old = new EmberWorld(Date.now() - 2 * 24 * 60 * 60 * 1000);
    for (let i = 1; i <= 12; i++) {
      const id = "today-" + String(i);
      old.addTask(id, id);
      old.task(id, { state: "done" });
    }
    old.publish();
    render(<BoardSurface />);
    expect(ids("done-today")).toHaveLength(10);
    act(() => { focusEmberTask("today-12"); });
    expect(card("today-12").dataset.focused).toBe("true");
    act(() => { focusEmberTask("t-3a4b5c6d"); });
    expect(ids("earlier")).toEqual(["t-3a4b5c6d"]);
    expect(card("t-3a4b5c6d").dataset.focused).toBe("true");
  });

  it("the task a link asks for is marked; a piece marks its parent's card", () => {
    Element.prototype.scrollIntoView = vi.fn();
    render(<BoardSurface />);
    expect(board().querySelector("[data-focused]")).toBeNull();
    act(() => {
      focusEmberTask("t-9c0d1e2f");
    });
    expect(card("t-9c0d1e2f").dataset.focused).toBe("true");
    act(() => {
      focusEmberTask("t-2b3c4d5e");
    });
    expect(card("t-1a2b3c4d").dataset.focused).toBe("true");
    expect(card("t-9c0d1e2f").dataset.focused).toBeUndefined();
  });
});

describe("BoardSurface: Answer and Reply lead to Ember's chat", () => {
  const key = threadDraftKey(EMBER_THREAD);
  const asking = () => {
    act(() => {
      useThreadStore.setState({ pending: { "s-ember-notes": { threadId: "s-ember-notes", seq: 1, pending: [{ requestId: "r-1", itemId: "i-1", question: false, toolName: "Bash", summary: "Bash gh release edit v0.19.1" }] } } });
      world.status("s-ember-notes", "attention", "permission: Bash");
    });
  };
  /** The board with a request (the user's message u7) linking the notes task. */
  const linked = () => {
    act(() => {
      useEmberStore.setState((s) => ({ board: s.board && { ...s.board, requests: [{ id: "r-7", title: "Release notes", itemId: "u7", createdAtMs: 1, updatedAtMs: 1, taskIds: ["t-1a2b3c4d"], decisionIds: [], followupIds: [] }] } }));
    });
  };
  afterEach(() => {
    clearDraft(key);
    resetBoardReply();
    useEmberAskStore.setState({ folded: false, front: null });
  });

  it("Answer brings the worker's question up above Ember's composer while it is there, else the Needs you popup", () => {
    render(<BoardSurface />);
    asking();
    const shown = registerEmberQuestions();
    useEmberAskStore.setState({ folded: true });
    fireEvent.click(within(card("t-1a2b3c4d")).getByTestId("ember-task-answer"));
    expect(useEmberAskStore.getState()).toMatchObject({ folded: false, front: { worker: "s-ember-notes" } });
    expect(useNeedsStore.getState().popup).toBeNull();
    shown();
    fireEvent.click(within(card("t-1a2b3c4d")).getByTestId("ember-task-answer"));
    expect(useNeedsStore.getState()).toMatchObject({ popup: "s-ember-notes", popupRequest: "r-1" });
  });

  it("Reply quotes the task by title and id from the request's message into the composer on screen", () => {
    render(<BoardSurface />);
    linked();
    const off = registerTimeline(EMBER_THREAD, { scroller: document.createElement("div"), showRow: () => true, unpin: () => undefined, rowKeys: () => [], rowStart: () => undefined, topRow: () => 0 });
    try {
      const reply = within(card("t-1a2b3c4d")).getByRole("button", { name: "Reply about Add release notes for 0.20" });
      fireEvent.click(reply);
      expect(Object.values(getDraft(key).citations)).toMatchObject([{ threadId: EMBER_THREAD, itemId: "u7", text: "Add release notes for 0.20 (task t-1a2b3c4d)", comment: "" }]);
      expect(useUiStore.getState().selection).not.toEqual({ kind: "thread", id: EMBER_THREAD });
      expect(takeBoardReply(EMBER_THREAD)).toBeNull();
    } finally {
      off();
    }
  });

  it("Reply with Ember's chat not on screen opens it, and the quote waits for its composer", () => {
    render(<BoardSurface />);
    fireEvent.click(within(card("t-1a2b3c4d")).getByRole("button", { name: "Reply about Add release notes for 0.20" }));
    expect(useUiStore.getState().selection).toEqual({ kind: "thread", id: EMBER_THREAD });
    expect(Object.values(getDraft(key).citations)).toEqual([]);
    // No request links it: the quote has no message to go back to.
    expect(takeBoardReply(EMBER_THREAD)).toMatchObject({ itemId: "", text: "Add release notes for 0.20 (task t-1a2b3c4d)" });
    expect(takeBoardReply(EMBER_THREAD)).toBeNull();
  });
});
