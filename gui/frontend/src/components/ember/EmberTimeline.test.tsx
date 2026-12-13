import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadItemView } from "@/api/thread";
import type { ThreadView } from "@/api/threads";

// The list is the thread timeline's virtualized one (Timeline.tsx); here every row renders.
// It registers its unfold as the real list does (stores/cite), for the find bar and cite layer,
// and says whether it was handed a bridge (no chip of its own then) and an overlay (the prompt rail).
vi.mock("@/components/thread/Timeline", async () => {
  const { useEffect, useRef } = await import("react");
  const { registerTimeline } = await import("@/stores/cite");
  type Row = { key: string; type: string };
  return {
    TimelineList: ({
      threadId,
      rows,
      renderRow,
      unfold,
      bridge,
      overlay,
    }: {
      threadId: string;
      rows: Row[];
      renderRow: (r: never) => ReactNode;
      unfold?: (rows: readonly Row[], itemId: string) => boolean;
      bridge?: object;
      overlay?: unknown;
    }) => {
      const latest = useRef(rows);
      latest.current = rows;
      useEffect(
        () =>
          registerTimeline(threadId, {
            scroller: document.createElement("div"),
            showRow: () => true,
            unpin: () => undefined,
            unfold: unfold ? (id) => unfold(latest.current, id) : undefined,
            rowKeys: () => latest.current.map((r) => r.key),
            rowStart: () => undefined,
            topRow: () => 0,
          }),
        [threadId, unfold],
      );
      return (
        <div data-testid="ember-list" data-bridge={bridge ? "" : undefined} data-overlay={overlay ? "" : undefined}>
          {rows.map((r) => (
            <div key={r.key} data-row-type={r.type}>
              {renderRow(r as never)}
            </div>
          ))}
        </div>
      );
    },
  };
});
const { openFileInPanel } = vi.hoisted(() => ({ openFileInPanel: vi.fn<(target: string, file: object) => boolean>(() => true) }));
vi.mock("@/stores/filePanel", () => ({ openFileInPanel }));
vi.mock("@/stores/ember", async (orig) => ({ ...(await orig<typeof import("@/stores/ember")>()), holdEmberBoard: () => () => undefined }));

const { EmberActivity } = await import("./EmberActivity");
const { EmberTimeline } = await import("./EmberTimeline");
const { EmberPathPlace } = await import("./EmberPane");
const { ThreadContext } = await import("@/components/thread/context");
const { TimelineBridge } = await import("@/components/thread/timelineBridge");
const { useThreadStore } = await import("@/stores/thread");
const { useThreadsStore } = await import("@/stores/threads");
const { useUiStore } = await import("@/stores/ui");
const { seedWorld } = await import("@/test/projectsWorld");
const { useEmberStore } = await import("@/stores/ember");
const { request } = await import("@/test/threadWorld");
const { EMBER_THREAD, EmberWorld, putEmberThread, setEmberEnabled } = await import("@/test/emberBoard");
const { closeThreadFind, openThreadFind, openThreadFindItem, useThreadFindStore } = await import("@/stores/threadFind");

/**
 * Small resident conversations over real thread items and board snapshots. The virtual
 * list, scrolling back to a result and opening a disclosure in place are WebKit tests.
 */

const DIR = "/Users/dev/.code-foundry/ember";
const base = { parentToolUseId: "", createdAtMs: Date.now() - 60_000, updatedAtMs: Date.now() - 60_000, streaming: false };
const user = (id: string, text: string, o: Partial<Extract<ThreadItemView, { kind: "user" }>> = {}): ThreadItemView => ({ ...base, id, ordinal: 1, kind: "user", text, attachments: [], composerText: "", ...o });
const text = (id: string, t: string): ThreadItemView => ({ ...base, id, ordinal: 1, kind: "text", text: t });
const bash = (id: string, command: string): ThreadItemView => ({ ...base, id, ordinal: 1, kind: "tool", toolUseId: id, name: "Bash", inputJson: JSON.stringify({ command }), status: "done", output: "", isError: false, resultJson: "" });
const end = (id: string, o: object = {}): ThreadItemView =>
  ({ ...base, id, ordinal: 1, kind: "turnEnd", subtype: "success", interrupted: false, isError: false, durationMs: 5_000, turnCostUsd: 0.18, errors: [], model: "claude-opus-4-8", ...o }) as unknown as ThreadItemView;
const wakeFrom = (id: string, name: string): ThreadItemView =>
  user(id, `[code-foundry wake] Thread "${name}" (s-ember-notes) is idle.`, { wake: { title: `Thread "${name}" (s-ember-notes) is idle.`, json: JSON.stringify({ kind: "thread", thread: { id: "s-ember-notes", name, created_by: EMBER_THREAD } }) } });

function setLog(items: ThreadItemView[]): void {
  act(() => {
    useThreadStore.setState((s) => ({ logs: { ...s.logs, [EMBER_THREAD]: { seq: 1, byId: Object.fromEntries(items.map((it) => [it.id, it])), order: items.map((it) => it.id), pending: [], mcp: null, commands: [], agents: [] } } }));
  });
}

function show(working = false, bridge?: InstanceType<typeof TimelineBridge>) {
  return render(
    <ThreadContext.Provider value={{ threadId: EMBER_THREAD, cwd: DIR }}>
      <EmberPathPlace>
        <EmberActivity threadId={EMBER_THREAD} className="" />
        <EmberTimeline threadId={EMBER_THREAD} working={working} strips={working} bottomInset={0} bridge={bridge} />
      </EmberPathPlace>
    </ThreadContext.Provider>,
  );
}

const replies = () => [...document.querySelectorAll<HTMLElement>('[data-testid="thread-text"][data-final]')];
const texts = () => [...document.querySelectorAll<HTMLElement>('[data-testid="thread-text"]')];

beforeEach(() => {
  seedWorld();
  setEmberEnabled(true);
  const { byId, order } = useThreadsStore.getState();
  putEmberThread({}, order.map((id) => byId[id] as ThreadView));
  useThreadStore.setState({ logs: {}, expanded: {}, folds: {} });
});
afterEach(() => {
  cleanup();
  openFileInPanel.mockClear();
  useEmberStore.setState({ board: null });
});

const rowTypes = () => [...screen.getByTestId("ember-list").children].map((r) => r.getAttribute("data-row-type"));

describe("EmberTimeline", () => {
  it("keeps prose, copy and bylines in the journal and inspects real work separately", () => {
    setLog([
      user("u1", "Validate the notes API input, and the same for thread read."),
      text("t1", "Two pieces, both can start now."),
      bash("b1", "code-foundry ember task start --title 'Validate notes API input'"),
      text("t2", "On it. Two pieces:\n\n[Validate notes API input](cf-task://t-1a2b3c4d)\n[Same for thread read](cf-task://t-00ff00ff)"),
      end("e1"),
    ]);
    show();
    expect(rowTypes()).toEqual(["user", "text", "text"]);
    expect(screen.getAllByText("You")).toHaveLength(1);
    expect(screen.getAllByText("Ember")).toHaveLength(2);
    expect(document.querySelectorAll("time")).toHaveLength(3);
    expect(replies().map((r) => r.textContent.includes("On it. Two pieces"))).toEqual([true]);
    expect(texts()[0]?.textContent).toContain("both can start now");
    expect(texts()[0]?.hasAttribute("data-final")).toBe(false);
    expect(within(replies()[0] as HTMLElement).getAllByTestId("ember-task-link")).toHaveLength(2);
    expect(within(replies()[0] as HTMLElement).getByRole("button", { name: "Copy reply" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy prompt" })).toBeTruthy();
    for (const testId of ["thread-turn-gutter", "thread-turn-header", "thread-tool", "thread-fork-here"]) expect(screen.queryByTestId(testId)).toBeNull();
    const before = texts();
    fireEvent.click(screen.getByRole("button", { name: "Activity" }));
    const activity = screen.getByRole("dialog", { name: "Activity" });
    const summary = within(activity).getByRole("button", { name: /started 1 worker/ });
    expect(summary.textContent).toContain("5.0s");
    fireEvent.click(summary);
    expect(summary.getAttribute("aria-expanded")).toBe("true");
    expect(within(activity).getByTestId("thread-tool").textContent).toContain("ember task start");
    expect(activity.textContent).toContain("1 step · $0.18");
    fireEvent.click(screen.getByRole("button", { name: "Close activity" }));
    expect(texts()[0]).toBe(before[0]);
    expect(texts()[1]).toBe(before[1]);
    expect(rowTypes()).toEqual(["user", "text", "text"]);
  });

  it("keeps a wake's prose while showing its source and quiet wake history only in Activity", () => {
    setLog([
      user("u1", "Write the release notes."),
      text("t1", "Started a worker on it."),
      end("e1"),
      wakeFrom("w1", "Release notes"),
      bash("b1", "code-foundry ember task done t-1 'Notes up' --branch cf/notes"),
      text("t2", "The release notes are up."),
      end("e2"),
      wakeFrom("w2", "Release notes"),
      { ...base, id: "h1", ordinal: 1, kind: "thinking", text: "Nothing to say." },
      end("e3"),
    ]);
    show();
    expect(screen.queryByTestId("thread-wake-note")).toBeNull();
    expect(screen.queryByTestId("thread-worker-card")).toBeNull();
    expect(rowTypes()).toEqual(["user", "text", "text"]);
    expect(screen.queryByText(/wake from Release notes/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Activity" }));
    const history = within(screen.getByRole("dialog", { name: "Activity" }));
    const wakes = history.getAllByRole("button", { name: /wake from Release notes/ });
    expect(wakes).toHaveLength(2);
    expect(wakes[0]?.textContent).toContain("closed 1 task");
    fireEvent.click(wakes[1] as HTMLElement);
    expect(history.getByTestId("thread-thinking")).toBeTruthy();
    expect(rowTypes()).toEqual(["user", "text", "text"]);
  });

  it("keeps one result at the original request through a later question, a wake, and a board arriving late", () => {
    const world = new EmberWorld();
    setLog([
      user("u1", "Write the notes.", { attachments: ["/tmp/notes.png"] }),
      text("a1", "I started **both**.\n\n[Notes](cf-task://t-1a2b3c4d)\n[Piece](cf-task://t-2b3c4d5e)\n[Wails](cf-task://t-9c0d1e2f)\n\nI’ll check back."),
      end("e1"),
      user("u2", "How is the draft?"),
      text("a2", "Still drafting.\n\n[Notes](cf-task://t-1a2b3c4d)"),
      end("e2"),
      wakeFrom("w", "Notes"),
      text("a3", "The first piece is done.\n\n[First piece](cf-task://t-2b3c4d5e)"),
      end("e3"),
    ]);
    show();
    expect(screen.queryByTestId("ember-result")).toBeNull();
    expect(screen.getByTestId("thread-attachment")).toBeTruthy();
    act(() => {
      world.publish();
    });
    expect(rowTypes()).toEqual(["user", "text", "result", "result", "user", "text", "text"]);
    const results = () => screen.getAllByTestId("ember-result");
    expect(results().map((r) => r.dataset.task)).toEqual(["t-1a2b3c4d", "t-9c0d1e2f"]);
    expect(screen.getAllByRole("button", { name: /Go to result/ })).toHaveLength(2);
    expect(replies().map((r) => r.dataset.citeItem)).toEqual(["a1", "a2", "a3"]);
    expect(replies()[0]?.querySelector("strong")?.textContent).toBe("both");
    expect(replies()[0]?.textContent).toContain("I’ll check back.");
    const card = screen.getByRole("region", { name: "Add release notes for 0.20" });
    expect(card.textContent).toContain("1 of 2 done");
    expect(results()[1]?.textContent).toContain("Blocked");
    expect(results()[1]?.textContent).toContain("needs Go 1.27");
    const button = within(card).getByRole("button", { name: "1 thread" });
    fireEvent.click(button);
    expect(card.textContent).toContain("Link each note to its PR");
    act(() => {
      world.task("t-5e6f7a8b", { state: "done" });
      world.task("t-1a2b3c4d", { state: "done", title: "Release notes", outcome: "Published", branch: "cf/notes" });
    });
    expect(results()[0]).toBe(card);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(within(card).getByRole("status").textContent).toBe("Completed");
    for (const word of ["Release notes", "Published", "cf/notes", "2 of 2 done"]) expect(card.textContent).toContain(word);
    expect(results()).toHaveLength(2);
  });

  it("a team member asking for input updates the original card and opens the actual thread", () => {
    const world = new EmberWorld();
    world.publish();
    setLog([user("u", "Validate input."), text("a", "Under way.\n\n[Notes](cf-task://t-4c5d6e7f)"), end("e")]);
    show();
    const card = screen.getByTestId("ember-result");
    const status = within(card).getByRole("status");
    expect(status.textContent).toBe("In progress");
    act(() => {
      world.status("s-ember-team-put", "attention", "question: Return 404 or 422?");
    });
    expect(status.textContent).toBe("Needs input");
    expect(status.className).toContain("text-cf-warning-text");
    fireEvent.click(within(card).getByRole("button", { name: "4 threads" }));
    const put = within(card).getByRole("button", { name: /Open thread.*validate PUT/ });
    expect(put.textContent).toContain("Needs input");
    fireEvent.click(put);
    expect(useUiStore.getState().selection).toEqual({ kind: "thread", id: "s-ember-team-put" });
    act(() => {
      world.status("s-ember-team-put", "busy", "working");
    });
    expect(status.textContent).toBe("In progress");
    expect(put.textContent).not.toContain("Needs input");
  });

  it("keeps draft-only links out of the results and leaves a standalone wake at its own reply", () => {
    new EmberWorld().publish();
    setLog([
      user("u", "[Notes](cf-task://t-1a2b3c4d)"),
      text("draft", "[Bump wails](cf-task://t-9c0d1e2f)"),
      bash("b", "code-foundry ember board"),
      text("answer", "Here is the link format.\n\n```md\n[Notes](cf-task://t-1a2b3c4d)\n```\n\n[Missing](cf-task://t-00000000)"),
      end("e"),
      wakeFrom("w", "Release notes"),
      text("update", "Separate work.\n\n[API input](cf-task://t-4c5d6e7f)"),
      end("e2"),
    ]);
    show();
    const card = screen.getByTestId("ember-result");
    expect(card.dataset.task).toBe("t-4c5d6e7f");
    expect(rowTypes()).toEqual(["user", "text", "text", "text", "result"]);
    expect(screen.getAllByTestId("ember-task-link").map((el) => el.dataset.task)).toEqual(["t-9c0d1e2f", "t-00000000"]);
    fireEvent.click(screen.getByRole("button", { name: "Activity" }));
    expect(screen.getByTestId("ember-result")).toBe(card);
  });

  it("keeps Focus destinations on both messages and the queued and unsent recovery controls", () => {
    const fromFocus = (id: string, body: string, delivery?: "queued" | "unsent") =>
      user(id, "Continue request [u]\n[Focus]\n" + body, { composerText: body, ...(delivery && { delivery }) });
    setLog([user("u", "Write the notes."), text("a", "Done."), end("e"), fromFocus("f", "Shorter please."), text("fa", "Shortened."), end("fe"),
      fromFocus("unsent", "Try again.", "unsent"), fromFocus("queued", "What about the links?", "queued")]);
    const board = new EmberWorld().board();
    useEmberStore.setState({ board: { ...board, requests: [{ id: "r", itemId: "u", taskIds: ["t-1a2b3c4d"], title: "Release notes", followupIds: ["f"], decisionIds: [], createdAtMs: 1, updatedAtMs: 2 }] } });
    show();
    expect(screen.getByRole("heading", { name: "Release notes" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Go to Focus request · Release notes" })).toHaveLength(4);
    expect(screen.getAllByTestId("thread-message-cancel")).toHaveLength(2);
    expect(screen.getByTestId("thread-message-resend")).toBeTruthy();
    expect(screen.getByTestId("ember-list").textContent).not.toContain("Continue request");
  });

  it("never folds away a failed turn's status or a pending question or permission", () => {
    setLog([
      user("u", "Check the build."),
      text("a", "Checking."),
      end("e", { isError: true, subtype: "error" }),
      user("u2", "Try again."),
      { ...base, id: "q", ordinal: 1, kind: "question", request: request({ toolName: "AskUserQuestion", requestId: "ask" }) },
      { ...base, id: "p", ordinal: 2, kind: "permission", request: request({ toolName: "Bash", requestId: "approve" }) },
    ]);
    show();
    expect(rowTypes()).toEqual(["user", "text", "failure", "user", "question", "permission"]);
    expect(screen.getByRole("note").textContent).toContain("Failed");
    expect(screen.getByTestId("thread-question-row").textContent).toContain("waiting for you");
    expect(screen.getByTestId("thread-permission-row").textContent).toContain("waiting for you");
  });

  it("keeps the error and interruption accessible from the journal and Activity", () => {
    setLog([
      user("u", "Check the build."), end("e", { isError: true, errors: ["The build failed."] }),
      user("u2", "Try again."), text("partial", "I started."), end("e2", { interrupted: true }),
    ]);
    show();
    expect(screen.getByTestId("ember-list").textContent).toContain("The build failed.");
    expect(screen.getByTestId("ember-list").textContent).toContain("Interrupted");
    fireEvent.click(screen.getByRole("button", { name: "Activity" }));
    const history = within(screen.getByRole("dialog", { name: "Activity" }));
    fireEvent.click(history.getByRole("button", { name: /Check the build.*Failed/ }));
    expect(history.getByText("The build failed.")).toBeTruthy();
    expect(history.getByRole("button", { name: /Try again.*Interrupted/ })).toBeTruthy();
  });

  it("the row above the composer: the list gets the bridge and the prompt rail; the bridge is told the live turn's message, and none once it ends or the chat goes", () => {
    setLog([user("u1", "List the open PRs."), bash("b1", "gh pr list")]);
    const bridge = new TimelineBridge();
    const view = show(true, bridge);
    const list = screen.getByTestId("ember-list");
    expect(list.hasAttribute("data-bridge")).toBe(true);
    expect(list.hasAttribute("data-overlay")).toBe(true);
    expect(bridge.getSince()).toBe("u1");
    setLog([user("u1", "List the open PRs."), bash("b1", "gh pr list"), text("t1", "Two open."), end("e1")]);
    view.rerender(
      <ThreadContext.Provider value={{ threadId: EMBER_THREAD, cwd: DIR }}>
        <EmberPathPlace>
          <EmberTimeline threadId={EMBER_THREAD} working={false} strips={false} bottomInset={0} bridge={bridge} />
        </EmberPathPlace>
      </ThreadContext.Provider>,
    );
    expect(bridge.getSince()).toBe("");
    // A wake's live turn: its header's message is the wake, which has no row of its own.
    setLog([user("u1", "List the open PRs."), text("t1", "Two open."), end("e1"), wakeFrom("w1", "Release notes"), bash("b2", "gh pr list")]);
    view.rerender(
      <ThreadContext.Provider value={{ threadId: EMBER_THREAD, cwd: DIR }}>
        <EmberPathPlace>
          <EmberTimeline threadId={EMBER_THREAD} working strips bottomInset={0} bridge={bridge} />
        </EmberPathPlace>
      </ThreadContext.Provider>,
    );
    expect(bridge.getSince()).toBe("w1");
    view.unmount();
    expect(bridge.getSince()).toBe("");
  });

  it("paths in a reply: an absolute one under a project is a chip that opens the File tab; relative ones and git ranges stay code", () => {
    setLog([user("u1", "How is the notes API going?"), text("t1", "The notes API team is under way: `/Users/dev/src/code-foundry/README.md`, `README.md` and `main..cf/notes-validation`."), end("e1")]);
    show();
    const reply = replies()[0] as HTMLElement;
    const chips = within(reply).getAllByTestId("path-chip");
    expect(chips).toHaveLength(1);
    expect(within(reply).getAllByTestId("path-plain").map((e) => e.textContent)).toEqual(["README.md"]);
    expect([...reply.querySelectorAll("code")].some((c) => c.textContent === "main..cf/notes-validation")).toBe(true);
    fireEvent.click(chips[0] as HTMLElement);
    expect(openFileInPanel).toHaveBeenCalledWith("current", expect.objectContaining({ path: "/Users/dev/src/code-foundry/README.md" }));
  });

  it("find keeps the original prose and reveal targets intact as it moves between matches", () => {
    setLog([
      user("u1", "Validate the notes API input."),
      text("t1", "Checking the handler first."),
      bash("b1", "rg handler"),
      text("t2", "Done: the handler validates now."),
      end("e1"),
    ]);
    show();
    const before = texts();
    expect(before[0]?.dataset.findItem).toBe("t1");
    expect(before[1]?.dataset.findItem).toBe("t2");
    openThreadFind(EMBER_THREAD, "handler");
    for (const id of ["t1", "t2", "t1"]) {
      act(() => { openThreadFindItem(EMBER_THREAD, id); });
      expect(useThreadFindStore.getState().byThread[EMBER_THREAD]?.opened?.itemId).toBe(id);
      expect(texts()[0]).toBe(before[0]);
      expect(texts()[1]).toBe(before[1]);
    }
    act(() => { closeThreadFind(EMBER_THREAD); });
    expect(rowTypes()).toEqual(["user", "text", "text"]);
    expect(useThreadFindStore.getState().byThread[EMBER_THREAD]).toBeUndefined();
  });
});

vi.mock("@/components/thread/useViewableFile", () => ({ useViewableFile: (path: string | null) => path !== null }));
