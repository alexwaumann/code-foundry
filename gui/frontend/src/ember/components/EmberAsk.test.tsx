import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadItemView, ThreadPendingView } from "@/api/thread";
import { TooltipProvider } from "@/components/ui/tooltip";
import { EMBER_THREAD, EmberWorld, putEmberThread, setEmberEnabled } from "@/ember/test/emberBoard";

// The worker's stream is the store's; the test fills the worker's log and pending itself.
vi.mock("@/stores/thread", async (orig) => ({ ...(await orig<typeof import("@/stores/thread")>()), startThreadWatch: () => () => undefined }));

const { EmberAsk } = await import("./EmberAsk");
const { useEmberStore } = await import("@/ember/stores/ember");
const { foldEmberQuestions, showEmberQuestion, useEmberAskStore } = await import("@/ember/stores/emberAsk");
const { useThreadStore } = await import("@/stores/thread");

/**
 * The workers' questions above Ember's composer: one at a time with "1 of N", the worker's
 * own request answered in place, folded to one line, brought to the front by a live line, and
 * never taking the keyboard. That the answer reaches the worker is e2e's (ember-requests-focus.spec.ts).
 */

const NOTES = "s-ember-notes";
const PUT = "s-ember-team-put";

let world: EmberWorld;

function ask(id: string, summary: string, n = 1): ThreadPendingView {
  return { requestId: `req-${id}-${String(n)}`, itemId: `ask-${id}-${String(n)}`, question: true, toolName: "AskUserQuestion", summary };
}

/** The workers' logs as their Watches bring them: each with its one pending question. */
function setRequests(byWorker: Record<string, ThreadPendingView[]>): void {
  const logs: Record<string, unknown> = {};
  const synced: Record<string, true> = {};
  for (const [id, pending] of Object.entries(byWorker)) {
    const items: ThreadItemView[] = pending.map((p, i) => ({
      id: p.itemId, ordinal: i, parentToolUseId: "", createdAtMs: 1, updatedAtMs: 1, streaming: false, kind: "question",
      request: {
        requestId: p.requestId, toolName: p.toolName, displayName: "", title: "", description: "", toolUseId: "", agentId: "", blockedPath: "", decisionReason: "",
        inputJson: JSON.stringify({ questions: [{ question: p.summary, header: "Code", options: [{ label: "404", description: "" }, { label: "422", description: "" }] }] }),
        suggestionsJson: "", state: "pending", decision: "", message: "", answers: {},
      },
    }));
    logs[id] = { seq: 1, byId: Object.fromEntries(items.map((it) => [it.id, it])), order: items.map((it) => it.id), pending, mcp: null, commands: [], agents: [] };
    synced[id] = true;
  }
  useThreadStore.setState({ logs: logs as never, synced, pending: {} });
}

const show = () => render(<TooltipProvider><textarea aria-label="Composer" /><EmberAsk threadId={EMBER_THREAD} /></TooltipProvider>);
const strip = () => screen.getByTestId("ember-ask");

beforeEach(() => {
  setEmberEnabled(true);
  putEmberThread();
  world = new EmberWorld();
  world.publish();
  useEmberAskStore.setState({ folded: false, front: null });
  useThreadStore.setState({ logs: {}, pending: {}, synced: {}, answering: {}, drafts: {} });
});

afterEach(() => {
  cleanup();
  useEmberStore.setState({ board: null, error: null, focus: null });
});

function twoWaiting() {
  world.status(NOTES, "attention", "question: Group by feature?");
  world.status(PUT, "attention", "question: 404 or 422?");
  setRequests({ [NOTES]: [ask(NOTES, "Group by feature?")], [PUT]: [ask(PUT, "404 or 422?")] });
}

describe("EmberAsk", () => {
  it("shows nothing while no worker waits on the user", () => {
    show();
    expect(screen.queryByTestId("ember-ask")).toBeNull();
  });

  it("one question at a time in board order, 1 of 2 with previous and next, each with its worker's own request and a link to its thread", () => {
    twoWaiting();
    show();
    expect(strip().getAttribute("aria-label")).toBe("Question 1 of 2, from Release notes for 0.20");
    expect(strip().textContent).toContain("1 of 2");
    expect(strip().textContent).toContain("Group by feature?");
    expect(screen.getByRole("button", { name: "Open thread Release notes for 0.20" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Previous question" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Next question" }));
    expect(strip().getAttribute("aria-label")).toBe("Question 2 of 2, from Notes API: validate PUT /notes/:id");
    expect(strip().textContent).toContain("404 or 422?");
    expect(strip().textContent).not.toContain("Group by feature?");
    expect(screen.getByRole("button", { name: "Next question" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Previous question" }));
    expect(strip().textContent).toContain("Group by feature?");
  });

  it("a single question has no counter", () => {
    world.status(PUT, "attention", "question: 404 or 422?");
    setRequests({ [PUT]: [ask(PUT, "404 or 422?")] });
    show();
    expect(strip().getAttribute("aria-label")).toBe("Question from Notes API: validate PUT /notes/:id");
    expect(screen.queryByRole("button", { name: "Next question" })).toBeNull();
  });

  it("the chevron folds them to one line, N questions waiting, which opens them again", () => {
    twoWaiting();
    show();
    fireEvent.click(screen.getByRole("button", { name: "Fold the questions" }));
    expect(strip().textContent).toBe("2 questions waiting");
    expect(strip().getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(strip());
    expect(strip().textContent).toContain("Group by feature?");
  });

  it("a live line's click brings its worker's question to the front, unfolded", () => {
    twoWaiting();
    show();
    act(() => {
      foldEmberQuestions(true);
    });
    act(() => {
      showEmberQuestion(PUT);
    });
    expect(strip().textContent).toContain("404 or 422?");
    expect(strip().textContent).toContain("2 of 2");
  });

  it("an answered question leaves at once and the next takes its place, before the board catches up", () => {
    twoWaiting();
    show();
    act(() => {
      setRequests({ [NOTES]: [], [PUT]: [ask(PUT, "404 or 422?")] });
    });
    expect(strip().getAttribute("aria-label")).toBe("Question from Notes API: validate PUT /notes/:id");
  });

  it("a worker asking again right after an answer is back at once, with no board update between", () => {
    world.status(PUT, "attention", "question: 404 or 422?");
    setRequests({ [PUT]: [ask(PUT, "404 or 422?")] });
    show();
    act(() => {
      setRequests({ [PUT]: [] });
    });
    expect(screen.queryByTestId("ember-ask")).toBeNull();
    act(() => {
      setRequests({ [PUT]: [ask(PUT, "Keep the old route?", 2)] });
    });
    expect(strip().getAttribute("aria-label")).toBe("Question from Notes API: validate PUT /notes/:id");
    expect(strip().textContent).toContain("Keep the old route?");
  });

  it("one worker asking again while another's answer is on its way: the one asking is back, the other stays answered", () => {
    twoWaiting();
    show();
    act(() => {
      setRequests({ [NOTES]: [], [PUT]: [ask(PUT, "404 or 422?")] });
    });
    act(() => {
      setRequests({ [NOTES]: [], [PUT]: [] });
    });
    expect(screen.queryByTestId("ember-ask")).toBeNull();
    act(() => {
      setRequests({ [NOTES]: [ask(NOTES, "Link each PR?", 2)], [PUT]: [] });
    });
    expect(strip().getAttribute("aria-label")).toBe("Question from Release notes for 0.20");
    expect(strip().textContent).toContain("Link each PR?");
    act(() => {
      setRequests({ [NOTES]: [ask(NOTES, "Link each PR?", 2)], [PUT]: [ask(PUT, "Return 409?", 2)] });
    });
    expect(strip().textContent).toContain("1 of 2");
  });

  it("never takes the keyboard from someone typing in the composer, as questions come and change", () => {
    world.status(PUT, "attention", "question: 404 or 422?");
    setRequests({ [PUT]: [ask(PUT, "404 or 422?")] });
    show();
    const composer = screen.getByRole("textbox", { name: "Composer" });
    composer.focus();
    act(() => {
      world.status(NOTES, "attention", "question: Group by feature?");
      setRequests({ [NOTES]: [ask(NOTES, "Group by feature?")], [PUT]: [ask(PUT, "404 or 422?")] });
    });
    act(() => {
      showEmberQuestion(NOTES);
    });
    expect(strip().textContent).toContain("Group by feature?");
    expect(document.activeElement).toBe(composer);
  });

  it("before the worker's stream has synced, the board's hint stands in for the question", () => {
    world.status(PUT, "attention", "question: 404 or 422?");
    show();
    expect(strip().textContent).toContain("404 or 422?");
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });
});
