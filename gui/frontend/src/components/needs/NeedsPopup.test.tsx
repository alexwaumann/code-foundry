import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadItemView, ThreadPendingView } from "@/api/thread";
import { tooltipText } from "@/test/tooltip";

vi.mock("@/stores/thread", async (orig) => ({
  ...(await orig<typeof import("@/stores/thread")>()),
  startThreadWatch: () => () => undefined,
}));
vi.mock("@/components/thread/InlineThread", () => ({ InlineThread: () => <div data-testid="inline-thread" /> }));
const respondThread = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
vi.mock("@/stores/threadActions", async (orig) => ({ ...(await orig<typeof import("@/stores/threadActions")>()), respondThread }));

const { NeedsPopup } = await import("./NeedsPopup");
const { thread } = await import("@/test/projectsWorld");
const { useThreadStore } = await import("@/stores/thread");
const { useThreadsStore } = await import("@/stores/threads");
const { useProjectsStore } = await import("@/stores/projects");
const { HOME, useUiStore } = await import("@/stores/ui");
const { closeNeedsPopup, openNeedsPopup, resetNeeds, useNeedsStore } = await import("@/stores/needs");

/**
 * The Needs-you popup: which thread it shows, Go to thread, closing once the ask is answered, and
 * Escape. Its stream (one Watch, shared, released on close) is e2e's (shell-needs.spec.ts).
 */

const PENDING = { requestId: "req-1", itemId: "perm-1", question: false, toolName: "Bash", summary: "Bash ls" };

function setRequests(id: string, pending: ThreadPendingView[]): void {
  const items: ThreadItemView[] = pending.map((p, i) => ({
    id: p.itemId, ordinal: i, parentToolUseId: "", createdAtMs: 1, updatedAtMs: 1, streaming: false,
    kind: p.question ? "question" : "permission",
    request: {
      requestId: p.requestId, toolName: p.toolName, displayName: "", title: "", description: "", toolUseId: "", agentId: "", blockedPath: "", decisionReason: "",
      inputJson: JSON.stringify(p.question ? { questions: [{question: p.summary, options: [{label: "main"}]}] } : { command: p.summary }),
      suggestionsJson: "", state: "pending", decision: "", message: "", answers: {},
    },
  }));
  useThreadStore.setState({
    logs: { [id]: { seq: 1, byId: Object.fromEntries(items.map((it) => [it.id, it])), order: items.map((it) => it.id), pending, mcp: null, commands: [], agents: [] } },
    synced: { [id]: true },
  });
}

function setPending(id: string, on: boolean) {
  setRequests(id, on ? [PENDING] : []);
}

beforeEach(() => {
  resetNeeds();
  useThreadStore.setState({ logs: {}, pending: {}, synced: {}, answering: {}, drafts: {} });
  useThreadsStore.setState({ byId: { "s-1": thread("s-1", { name: "Fix stale PR badge", status: "attention", statusReason: "permission: Bash ls" }) }, order: ["s-1"], loaded: true });
  useProjectsStore.setState({ byId: { "repo-cf": { id: "repo-cf", name: "code-foundry", git: true, githubSlug: "", remotes: [], worktrees: [] } } as never, order: ["repo-cf"] });
  useUiStore.setState({ selection: HOME });
  setPending("s-1", true);
});

afterEach(() => {
  cleanup();
  respondThread.mockClear();
});

describe("the Needs-you popup", () => {
  it("is the request's card as a dialog: the question its title, the thread and project under it, no second composer", () => {
    render(<NeedsPopup />);
    expect(screen.queryByTestId("needs-popup")).toBeNull();
    act(() => {
      openNeedsPopup("s-1");
    });
    const popup = screen.getByTestId("needs-popup");
    expect(popup.getAttribute("data-thread-id")).toBe("s-1");
    expect(screen.getByRole("dialog", { name: "Allow Claude to run this command?" })).toBe(popup);
    expect(screen.getByTestId("needs-popup-thread").textContent).toBe("Fix stale PR badge in code-foundry");
    expect(screen.queryByTestId("inline-thread")).toBeNull();
    // No ×, no recent messages: Go to thread at the start, then Not now and the card's own, the main one last and filled.
    expect(screen.queryByTestId("needs-popup-close")).toBeNull();
    expect(screen.queryByTestId("needs-recent-toggle")).toBeNull();
    expect([...popup.querySelectorAll(".acts button")].map((b) => [b.textContent, b.className.includes("primary")])).toEqual([
      ["Go to thread", false], ["Not now", false], ["Deny…", false], ["Allow once", true],
    ]);
  });

  it("names the thread alone when it has no project", () => {
    useThreadsStore.setState({ byId: { "s-1": thread("s-1", { name: "Fix stale PR badge", status: "attention", projectId: "", worktreePath: "", projectIds: [] }) } });
    render(<NeedsPopup />);
    act(() => {
      openNeedsPopup("s-1");
    });
    expect(screen.getByTestId("needs-popup-thread").textContent).toBe("Fix stale PR badge");
  });

  it("Not now closes it and leaves the request waiting", () => {
    render(<NeedsPopup />);
    act(() => {
      openNeedsPopup("s-1");
    });
    fireEvent.click(screen.getByTestId("needs-popup-not-now"));
    expect(useNeedsStore.getState().popup).toBeNull();
    expect(useThreadStore.getState().logs["s-1"]?.pending).toEqual([PENDING]);
  });

  it("as a dialog: ⌘Enter presses the main button, plain Enter nothing", () => {
    render(<NeedsPopup />);
    act(() => {
      openNeedsPopup("s-1");
    });
    const card = screen.getByTestId("thread-permission");
    fireEvent.keyDown(card, { key: "Enter" });
    expect(respondThread).not.toHaveBeenCalled();
    fireEvent.keyDown(card, { key: "Enter", metaKey: true });
    expect(respondThread).toHaveBeenCalledWith("s-1", "req-1", "allow", undefined);
  });

  it("a question's own answer: Enter in its field sends nothing, ⌘Enter sends it", () => {
    setRequests("s-1", [{ ...PENDING, question: true, summary: "Which branch?" }]);
    render(<NeedsPopup />);
    act(() => {
      openNeedsPopup("s-1");
    });
    fireEvent.click(screen.getByTestId("thread-question-other"));
    const field = screen.getByLabelText("Other answer");
    fireEvent.change(field, { target: { value: "release/1.0" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(respondThread).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: "Enter", metaKey: true });
    expect(respondThread).toHaveBeenCalledWith("s-1", "req-1", "allow", { answers: { "Which branch?": "release/1.0" } });
  });

  it("opens nothing for a thread the list does not have", () => {
    render(<NeedsPopup />);
    act(() => {
      openNeedsPopup("s-gone");
    });
    expect(screen.queryByTestId("needs-popup")).toBeNull();
  });

  it("Go to thread closes it and selects the thread (its space and tab, through the selection bridge)", () => {
    render(<NeedsPopup />);
    act(() => {
      openNeedsPopup("s-1");
    });
    fireEvent.click(screen.getByTestId("needs-popup-go"));
    expect(useNeedsStore.getState().popup).toBeNull();
    expect(useUiStore.getState().selection).toEqual({ kind: "thread", id: "s-1" });
  });

  it("closes once the thread no longer waits on an answer", () => {
    render(<NeedsPopup />);
    act(() => {
      openNeedsPopup("s-1");
    });
    act(() => {
      setPending("s-1", false);
    });
    expect(useNeedsStore.getState().popup).toBeNull();
    expect(screen.queryByTestId("needs-popup")).toBeNull();
  });

  it("stays open for an ask without a request until it is closed", () => {
    setPending("s-1", false);
    render(<NeedsPopup />);
    act(() => {
      openNeedsPopup("s-1");
    });
    expect(screen.getByTestId("inline-thread")).toBeTruthy();
    fireEvent.click(screen.getByTestId("needs-popup-close"));
    expect(useNeedsStore.getState().popup).toBeNull();
  });

  it("Deny from hover opens the optional field and Escape backs out before dismissing", () => {
    render(<NeedsPopup />);
    act(() => { openNeedsPopup("s-1", null, "req-1", true); });
    const reason = screen.getByTestId("thread-deny-reason");
    expect(document.activeElement).toBe(reason);
    fireEvent.keyDown(reason, { key: "Escape" });
    expect(useNeedsStore.getState().popup).toBe("s-1");
    expect(screen.queryByTestId("thread-deny-reason")).toBeNull();
    fireEvent.keyDown(screen.getByTestId("thread-permission"), { key: "Escape" });
    expect(useNeedsStore.getState().popup).toBeNull();
  });
});

describe("the stepper over several open requests", () => {
  const req = (n: number, question = false) => ({ requestId: `req-${String(n)}`, itemId: `item-${String(n)}`, question, toolName: question ? "AskUserQuestion" : "Bash", summary: question ? "Which base branch?" : `Bash cmd ${String(n)}` });
  const set = (...ids: number[]) => {
    act(() => {
      setRequests("s-1", ids.map((n) => req(n, n === 3)));
    });
  };
  const shown = () => screen.getByTestId("needs-popup").getAttribute("data-request-id");
  const count = () => screen.queryByTestId("needs-stepper-count")?.textContent ?? null;

  const open = (requestId: string | null = null) => {
    render(<NeedsPopup />);
    set(1, 2, 3);
    act(() => {
      openNeedsPopup("s-1", null, requestId);
    });
  };

  it("one request needs no stepper", () => {
    render(<NeedsPopup />);
    act(() => {
      openNeedsPopup("s-1");
    });
    expect(screen.queryByTestId("needs-stepper")).toBeNull();
    expect(shown()).toBe("req-1");
  });

  it("opens on the oldest from the title, its place in the count beside the thread, only that ask docked", () => {
    open();
    expect(count()).toBe("1 of 3");
    expect(screen.queryByTestId("needs-stepper-dot")).toBeNull();
    expect(shown()).toBe("req-1");
    expect(screen.getByTestId("needs-stepper-prev").hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("needs-stepper-next").hasAttribute("disabled")).toBe(false);
  });

  it("opens on a line's request", () => {
    open("req-3");
    expect(shown()).toBe("req-3");
    expect(screen.getByTestId("needs-stepper-next").hasAttribute("disabled")).toBe(true);
  });

  it("the arrows and the left and right keys switch; the thread stays the same", () => {
    open();
    fireEvent.click(screen.getByTestId("needs-stepper-next"));
    expect(shown()).toBe("req-2");
    expect(count()).toBe("2 of 3");
    fireEvent.click(screen.getByTestId("needs-stepper-prev"));
    expect(shown()).toBe("req-1");
    fireEvent.click(screen.getByTestId("needs-stepper-next"));
    fireEvent.click(screen.getByTestId("needs-stepper-next"));
    expect(shown()).toBe("req-3");
    const dialog = screen.getByTestId("needs-popup");
    fireEvent.keyDown(dialog, { key: "ArrowLeft" });
    expect(shown()).toBe("req-2");
    fireEvent.keyDown(dialog, { key: "ArrowRight" });
    fireEvent.keyDown(dialog, { key: "ArrowRight" });
    expect(shown()).toBe("req-3");
    // With a modifier the key is someone else's.
    fireEvent.keyDown(dialog, { key: "ArrowLeft", metaKey: true });
    expect(shown()).toBe("req-3");
    expect(screen.queryByTestId("inline-thread")).toBeNull();
  });

  it("a field keeps its arrows, page and text across switches and closing", () => {
    open("req-3");
    fireEvent.click(screen.getByTestId("thread-question-other"));
    const field = screen.getByLabelText("Other answer");
    fireEvent.change(field, { target: { value: "staging" } });
    fireEvent.keyDown(field, { key: "ArrowLeft" });
    expect(shown()).toBe("req-3");
    fireEvent.click(screen.getByTestId("needs-stepper-prev"));
    expect(document.activeElement).toBe(screen.getByTestId("thread-permission"));
    act(() => { closeNeedsPopup(); });
    act(() => { openNeedsPopup("s-1", null, "req-3"); });
    expect(screen.getByLabelText("Other answer")).toHaveProperty("value", "staging");
    expect(document.activeElement).toBe(screen.getByLabelText("Other answer"));
    fireEvent.click(screen.getByTestId("needs-popup-go"));
    expect(useNeedsStore.getState().destination).toEqual({ threadId: "s-1", requestId: "req-3" });
  });

  it("a denial stays editable across an arriving question and navigation in either direction", () => {
    render(<NeedsPopup />);
    set(1, 2);
    act(() => { openNeedsPopup("s-1", null, "req-2", true); });
    const reason = () => screen.getByTestId("thread-deny-reason");
    fireEvent.change(reason(), { target: { value: "Use a different base" } });
    set(1, 2, 3);
    expect(document.activeElement).toBe(reason());
    for (const [away, back] of [["prev", "next"], ["next", "prev"]] as const) {
      fireEvent.click(screen.getByTestId(`needs-stepper-${away}`));
      expect(screen.queryByTestId("thread-deny-reason")).toBeNull();
      fireEvent.click(screen.getByTestId(`needs-stepper-${back}`));
      expect(document.activeElement).toBe(reason());
      expect(reason()).toHaveProperty("value", "Use a different base");
    }
    fireEvent.keyDown(reason(), { key: "Escape" });
    fireEvent.click(screen.getByTestId("needs-stepper-prev"));
    fireEvent.click(screen.getByTestId("needs-stepper-next"));
    expect(screen.queryByTestId("thread-deny-reason")).toBeNull();
  });

  it("answering the current one moves to the next; after the last the popup closes", () => {
    open();
    set(2, 3);
    expect(shown()).toBe("req-2");
    expect(count()).toBe("1 of 2");
    set(3);
    expect(shown()).toBe("req-3");
    // One left: nothing to count.
    expect(count()).toBeNull();
    set();
    expect(useNeedsStore.getState().popup).toBeNull();
  });

  it("answering the last while earlier ones wait goes back to the first of them", () => {
    open("req-3");
    set(1, 2);
    expect(shown()).toBe("req-1");
    expect(count()).toBe("1 of 2");
  });

  it("answered elsewhere: another one leaves the count and keeps the current; the current one moves to the next", () => {
    open("req-2");
    set(2, 3);
    expect(count()).toBe("1 of 2");
    expect(shown()).toBe("req-2");
    set(1, 3);
    expect(shown()).toBe("req-3");
  });

  it("a request that arrives adds to the count without moving off the current one", () => {
    open("req-2");
    set(1, 2, 3, 4);
    expect(count()).toBe("2 of 4");
    expect(shown()).toBe("req-2");
  });

  it("the arrows say what they do: the screen reader hears the count between them", () => {
    open();
    expect(screen.getByTestId("needs-stepper").getAttribute("aria-label")).toBe("Requests");
    expect(screen.getByTestId("needs-stepper-prev").getAttribute("aria-label")).toBe("Previous request");
    expect(tooltipText(screen.getByTestId("needs-stepper-next"))).toBe("Next request");
  });
});
