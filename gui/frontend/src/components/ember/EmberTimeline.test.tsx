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

const { EmberTimeline } = await import("./EmberTimeline");
const { EmberRow } = await import("./EmberRow");
const { EmberPathPlace } = await import("./EmberPane");
const { ThreadContext } = await import("@/components/thread/context");
const { TimelineBridge } = await import("@/components/thread/timelineBridge");
const { useThreadStore } = await import("@/stores/thread");
const { useThreadsStore } = await import("@/stores/threads");
const { useUiStore } = await import("@/stores/ui");
const { seedWorld } = await import("@/test/projectsWorld");
const { EMBER_THREAD, EmberWorld, putEmberThread, setEmberEnabled } = await import("@/test/emberBoard");
const { closeThreadFind, openThreadFind, openThreadFindItem, useThreadFindStore } = await import("@/stores/threadFind");

/**
 * Ember's chat (EmberTimeline: lib/ember buildEmberRows, a thread's turns with Ember's
 * quirks, drawn with the thread's rows and Ember's header and gutter) over small
 * conversations like the mock's (mock/emberChat.ts): a turn folds as a thread's, its header
 * saying what the work was; paths in a reply; the line where a restart cut Ember's turn.
 * The row rules are lib/ember.test.ts's; the virtualized list, the wheel and Show work's
 * every turn on screen are e2e (ember.spec.ts).
 */

const DIR = "/Users/dev/.code-foundry/ember";
const base = { parentToolUseId: "", createdAtMs: Date.now() - 60_000, updatedAtMs: Date.now() - 60_000, streaming: false };
const user = (id: string, text: string, o: Partial<Extract<ThreadItemView, { kind: "user" }>> = {}): ThreadItemView => ({ ...base, id, ordinal: 1, kind: "user", text, attachments: [], composerText: "", ...o });
const text = (id: string, t: string): ThreadItemView => ({ ...base, id, ordinal: 1, kind: "text", text: t });
const bash = (id: string, command: string): ThreadItemView => ({ ...base, id, ordinal: 1, kind: "tool", toolUseId: id, name: "Bash", inputJson: JSON.stringify({ command }), status: "done", output: "", isError: false, resultJson: "" });
const end = (id: string, o: object = {}): ThreadItemView =>
  ({ ...base, id, ordinal: 1, kind: "turnEnd", subtype: "success", interrupted: false, isError: false, durationMs: 5_000, turnCostUsd: 0.18, model: "claude-opus-4-8", ...o }) as unknown as ThreadItemView;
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
  useUiStore.setState({ emberShowWork: false });
  useThreadStore.setState({ logs: {}, expanded: {}, folds: {} });
});
afterEach(() => {
  cleanup();
  openFileInPanel.mockClear();
});

const headers = () => screen.getAllByTestId("thread-turn-header");
const rowTypes = () => [...screen.getByTestId("ember-list").children].map((r) => r.getAttribute("data-row-type"));

describe("EmberTimeline", () => {
  it("a turn reads as a thread's: its header says what the work was, the reply alone shows, Copy reply in the gutter with no Fork; the header opens the work", () => {
    setLog([
      user("u1", "Validate the notes API input, and the same for thread read."),
      text("t1", "Two pieces, both can start now."),
      bash("b1", "code-foundry ember task start --title 'Validate notes API input'"),
      text("t2", "On it. Two pieces:\n\n[Validate notes API input](cf-task://t-1a2b3c4d)\n[Same for thread read](cf-task://t-00ff00ff)"),
      end("e1"),
    ]);
    show();
    expect(rowTypes()).toEqual(["user", "header", "text", "gutter"]);
    const head = headers()[0] as HTMLElement;
    expect(head.textContent).toBe("Worked for 5.0s·started 1 worker");
    expect(within(head).getByTestId("ember-work-summary").className).toContain("truncate");
    expect(replies().map((r) => r.textContent.includes("On it. Two pieces"))).toEqual([true]);
    expect(texts().some((t) => t.textContent.includes("both can start now"))).toBe(false);
    expect(within(replies()[0] as HTMLElement).getAllByTestId("ember-task-link")).toHaveLength(2);
    // The gutter: Copy reply, steps, cost, model; no Fork from here.
    const gutter = screen.getByTestId("thread-turn-gutter");
    expect(gutter.hasAttribute("data-shown")).toBe(true);
    expect(within(gutter).getByTestId("thread-copy-reply")).toBeTruthy();
    expect(within(gutter).queryByTestId("thread-fork-here")).toBeNull();
    expect(gutter.textContent).toContain("1 step·$0.18");
    // The header opens the turn's work: the text between tool calls among its rows, not the reply.
    fireEvent.click(within(head).getByRole("button"));
    expect(headers()[0]?.querySelector("button")?.getAttribute("aria-expanded")).toBe("true");
    const note = texts().find((t) => t.textContent.includes("both can start now"));
    expect(note?.hasAttribute("data-final")).toBe(false);
    expect(rowTypes()).toEqual(["user", "header", "text", "tool", "text", "gutter"]);
  });

  it("a wake opens its turn with no wake note: its header names it; a wake Ember only thought about shows nothing", () => {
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
    expect(rowTypes()).toEqual(["user", "header", "text", "gutter", "header", "text", "gutter"]);
    expect(screen.getAllByTestId("ember-work-summary").map((e) => e.textContent)).toEqual(["wake from Release notes, closed 1 task"]);
    // The turn before a wake's carries the space between turns.
    expect(screen.getAllByTestId("thread-turn-gutter")[0]?.parentElement?.hasAttribute("data-turn-end")).toBe(true);
  });

  it("live, its header is a thread's live one with Ember's summary: the working circle, Working shimmering, no spinner", () => {
    setLog([user("u1", "List the open PRs."), bash("b1", "gh pr list")]);
    show(true);
    const head = headers()[0] as HTMLElement;
    expect(head.hasAttribute("data-live")).toBe(true);
    expect(head.querySelector('.ico svg[data-status-circle="working"]')?.getAttribute("class")).toContain("animate-status-working");
    expect(head.querySelector('.shimmer[data-shimmer="head"]')?.textContent).toBe("Working");
    expect(within(head).getByTestId("ember-work-summary").textContent).toBe("ran 1 command");
    expect(head.querySelector(".animate-spin, .lucide-loader-circle")).toBeNull();
    expect(screen.queryByTestId("thread-turn-gutter")).toBeNull();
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

  it("a restart that cut Ember's turn: a line above the cut turn's gutter, Interrupted on the row; the line stays once Ember picks up again", () => {
    const cut = [user("u1", "Add release notes for 0.20."), bash("b1", "code-foundry ember task start --title 'Release notes'"), end("e1", { subtype: "process_ended", interrupted: true, createdAtMs: Date.now() - 30_000 })];
    act(() => {
      useThreadsStore.setState((s) => ({ byId: { ...s.byId, [EMBER_THREAD]: { ...(s.byId[EMBER_THREAD] as ThreadView), status: "error", statusReason: "interrupted" } } }));
    });
    new EmberWorld().publish();
    setLog(cut);
    show();
    render(<EmberRow />);
    const line = () => screen.getAllByTestId("ember-restart");
    expect(line()).toHaveLength(1);
    expect(line()[0]?.textContent).toMatch(/^Code Foundry restarted at \S.* while Ember was working$/);
    expect(rowTypes()).toEqual(["user", "header", "restart", "gutter"]);
    expect(headers()[0]?.textContent).toBe("Interrupted after 5.0s·started 1 worker");
    expect(screen.getByTestId("ember-row-status").textContent).toBe("Interrupted");
    expect(screen.getByTestId("ember-row-status").className).toContain("text-cf-warning-text");

    // The restart notice wakes Ember; it picks the request up; the line stays where the cut was.
    const restarted = new Date(Date.now() - 20_000).toISOString();
    const wake = { title: "The app restarted.", json: JSON.stringify({ kind: "batch", wakes: [{ kind: "restart", restarted_at: restarted, own_turn_interrupted: true }] }) };
    act(() => {
      useThreadsStore.setState((s) => ({ byId: { ...s.byId, [EMBER_THREAD]: { ...(s.byId[EMBER_THREAD] as ThreadView), status: "busy", statusReason: "" } } }));
    });
    setLog([...cut, user("w1", "[code-foundry wake] The app restarted.", { wake }), bash("b2", "code-foundry ember task start --title 'Release notes'"), text("t1", "Picked it up again."), end("e2")]);
    expect(screen.getByTestId("ember-row-status").textContent).not.toBe("Interrupted");
    expect(line()).toHaveLength(1);
    expect(rowTypes()).toEqual(["user", "header", "restart", "gutter", "header", "text", "gutter"]);
    expect(screen.getAllByTestId("ember-work-summary")[1]?.textContent).toBe("restart, started 1 worker");
  });

  it("find: a match in a text the turn's fold hides opens the turn, and moving on or closing puts it back", () => {
    setLog([
      user("u1", "Validate the notes API input."),
      text("t1", "Checking the handler first."),
      bash("b1", "rg handler"),
      text("t2", "Done: the handler validates now."),
      end("e1"),
    ]);
    show();
    const work = () => String(headers()[0]?.querySelector("button")?.getAttribute("aria-expanded") === "true");
    const folded = () => !texts().some((t) => t.textContent.includes("Checking the handler"));
    expect(work()).toBe("false");
    expect(folded()).toBe(true);
    openThreadFind(EMBER_THREAD, "handler");
    act(() => {
      openThreadFindItem(EMBER_THREAD, "t1");
    });
    expect(work()).toBe("true");
    expect(folded()).toBe(false);
    // On to the reply, which shows anyway: the turn folds again.
    act(() => {
      openThreadFindItem(EMBER_THREAD, "t2");
    });
    expect(work()).toBe("false");
    act(() => {
      openThreadFindItem(EMBER_THREAD, "t1");
    });
    expect(work()).toBe("true");
    act(() => {
      closeThreadFind(EMBER_THREAD);
    });
    expect(work()).toBe("false");
    expect(useThreadFindStore.getState().byThread[EMBER_THREAD]).toBeUndefined();
  });
});
