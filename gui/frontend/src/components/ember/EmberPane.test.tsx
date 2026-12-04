import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadView } from "@/api/threads";
import type { TimelineBridge } from "@/components/thread/timelineBridge";
import { TooltipProvider } from "@/components/ui/tooltip";
import { EMBER_THREAD, EmberWorld, putEmberThread, setEmberEnabled } from "@/test/emberBoard";

// The board stream is the store's; the test publishes boards itself. The chat's rows, its
// composer and its cite layer are their own components' (and ember.spec.ts's): stand-ins
// here, the composer saying which prompt it shows, the chat keeping the bridge it was handed.
const timeline = vi.hoisted(() => ({ bridge: undefined as TimelineBridge | undefined }));
vi.mock("@/stores/ember", async (orig) => ({ ...(await orig<typeof import("@/stores/ember")>()), holdEmberBoard: () => () => undefined }));
vi.mock("./EmberTimeline", () => ({
  EmberTimeline: ({ bridge }: { bridge?: TimelineBridge }) => {
    timeline.bridge = bridge;
    return <div data-testid="ember-timeline" />;
  },
}));
vi.mock("@/components/thread/ThreadComposer", () => ({
  ThreadComposer: ({ placeholder, busyPlaceholder }: { placeholder: string; busyPlaceholder: string }) => <div data-testid="thread-composer" data-placeholder={placeholder} data-busy-placeholder={busyPlaceholder} />,
}));
vi.mock("@/components/thread/cite/CiteLayer", () => ({ CiteLayer: () => null }));
vi.mock("@/api/layout", async (orig) => (await import("@/test/fakeLayout")).fakeLayoutApi(await orig()));

const { EmberBody } = await import("./EmberPane");
const { useEmberStore } = await import("@/stores/ember");
const { openEmberBoard } = await import("@/stores/emberPanel");
const { layoutSettled, resetFakeLayout, threadSeed } = await import("@/test/fakeLayout");
const { layoutTabs } = await import("@/test/layoutTabs");
const { useThreadStore } = await import("@/stores/thread");
const { useThreadsStore } = await import("@/stores/threads");
const { useUiStore } = await import("@/stores/ui");
const { useViewsStore } = await import("@/stores/views");

/**
 * Ember's chat header (docs/notes/ember-3-gui.md, ember-fixes-2-gui.md,
 * ember-fixes-3-board.md): the flame and "Ember", the board's summary with its dot, Board
 * and Show work, no thread buttons, and Ember's prompt.
 */

let world: EmberWorld;

const header = () => screen.getByTestId("thread-header");
const summary = () => screen.getByTestId("ember-header-status");
const dot = () => summary().querySelector("[data-dot]")?.getAttribute("data-dot") ?? null;

beforeEach(async () => {
  await resetFakeLayout(threadSeed(EMBER_THREAD));
  setEmberEnabled(true);
  putEmberThread();
  useUiStore.setState({ selection: { kind: "thread", id: EMBER_THREAD }, emberShowWork: false });
  world = new EmberWorld();
  world.publish();
});

afterEach(() => {
  cleanup();
  useEmberStore.setState({ board: null, error: null, focus: null });
  timeline.bridge = undefined;
});

describe("EmberBody's header", () => {
  it("the flame and Ember, the board's summary, Board and Show work; no archive; Ember's prompt", () => {
    render(<EmberBody threadId={EMBER_THREAD} />);
    expect(screen.getByTestId("ember-title").textContent).toBe("Ember");
    expect(summary().textContent).toBe("4 threads working · 1 blocked · 1 queued");
    // The blocked wails task: amber.
    expect(dot()).toBe("amber");
    expect(screen.getByTestId("ember-board-toggle").getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByTestId("ember-show-work").getAttribute("aria-pressed")).toBe("false");
    expect(header().querySelector('[data-command-button="thread.archive"]')).toBeNull();
    expect(screen.getByTestId("thread-composer").dataset.placeholder).toBe("Tell Ember what you want done…");
    expect(screen.getByTestId("thread-composer").dataset.busyPlaceholder).toBe("Tell Ember more; it reads it mid-turn…");
  });

  it("the summary follows the board: workers waiting on the user first, then timers", () => {
    render(<EmberBody threadId={EMBER_THREAD} />);
    // A team member finishing leaves the count.
    act(() => {
      world.status("s-ember-team-post", "attention", "finished");
    });
    expect(summary().textContent).toBe("3 threads working · 1 blocked · 1 queued");
    act(() => {
      world.status("s-ember-team-post", "busy", "working");
    });
    act(() => {
      world.status("s-ember-team-put", "attention", "question: 404 or 422 for a bad id?");
    });
    expect(summary().textContent).toBe("1 needs you · 3 threads working · 1 blocked · 1 queued");
    act(() => {
      world.status("s-ember-notes", "attention", "permission: Bash git push");
    });
    expect(summary().textContent).toBe("2 need you · 2 threads working · 1 blocked · 1 queued");
    expect(dot()).toBe("amber");
    act(() => {
      world.addTimer("sub-1", 30, { note: "check the notes draft" });
    });
    expect(summary().textContent).toBe("2 need you · 2 threads working · 1 blocked · 1 queued · 1 scheduled");
  });

  it("nothing working: no thread count and no sky dot; a lead's report to check counts; closed, gone", () => {
    render(<EmberBody threadId={EMBER_THREAD} />);
    act(() => {
      world.task("t-1a2b3c4d", { state: "done" });
      for (const id of ["s-ember-notes", "s-ember-team-post", "s-ember-team-put", "s-ember-lead"]) world.status(id, "attention", "finished");
    });
    expect(summary().textContent).toBe("1 blocked · 1 queued");
    act(() => {
      world.report("s-ember-lead", "done", "POST and PUT /notes validated; pushed cf/notes-validation");
    });
    expect(summary().textContent).toBe("1 to check · 1 blocked · 1 queued");
    expect(summary().querySelector('[data-dot="sky"]')).toBeNull();
    act(() => {
      world.task("t-4c5d6e7f", { state: "done" });
    });
    expect(summary().textContent).toBe("1 blocked · 1 queued");
  });

  it("Board opens the board beside the chat, pressed; pressed again it stays", async () => {
    render(<EmberBody threadId={EMBER_THREAD} />);
    const toggle = screen.getByTestId("ember-board-toggle");
    const kinds = () => layoutTabs().map((t) => [t.kind, t.thread]);
    await act(async () => {
      fireEvent.click(toggle);
      await layoutSettled();
    });
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(kinds()).toEqual([
      ["thread", EMBER_THREAD],
      ["ember.board", EMBER_THREAD],
    ]);
    await act(async () => {
      fireEvent.click(toggle);
      await layoutSettled();
    });
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(kinds()).toEqual([
      ["thread", EMBER_THREAD],
      ["ember.board", EMBER_THREAD],
    ]);
  });

  it("a task link's click (TaskPointer) opens the board too, pressed", async () => {
    render(<EmberBody threadId={EMBER_THREAD} />);
    const toggle = screen.getByTestId("ember-board-toggle");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    await act(async () => {
      openEmberBoard("t-9c0d1e2f");
      await layoutSettled();
    });
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
  });

  it("Show work opens every turn and drops the user's own fold choices on them", () => {
    useThreadStore.setState({ folds: { [EMBER_THREAD]: { "u-1": true, "u-2": false }, "s-other": { "u-9": true } }, expanded: { [EMBER_THREAD]: { "t:tool-1": true } } });
    render(<EmberBody threadId={EMBER_THREAD} />);
    const show = screen.getByTestId("ember-show-work");
    fireEvent.click(show);
    expect(show.getAttribute("aria-pressed")).toBe("true");
    expect(useUiStore.getState().emberShowWork).toBe(true);
    expect(useThreadStore.getState().folds[EMBER_THREAD]).toBeUndefined();
    expect(useThreadStore.getState().folds["s-other"]).toEqual({ "u-9": true });
    expect(useThreadStore.getState().expanded[EMBER_THREAD]).toEqual({ "t:tool-1": true });
    fireEvent.click(show);
    expect(useUiStore.getState().emberShowWork).toBe(false);
  });
});

/**
 * The dock (docs/notes/ember-thread-parity.md, PR 2): the thread's row above the composer
 * (ComposerRow) with the bridge the chat was handed, in place of the agents strip. The
 * segments' own rules are ComposerRow.test.tsx's; the Working time on a live turn and Jump to
 * bottom after a scroll are e2e (ember.spec.ts).
 */
describe("EmberBody's dock", () => {
  const ember = (o: Partial<ThreadView>) => {
    act(() => {
      useThreadsStore.setState((s) => ({ byId: { ...s.byId, [EMBER_THREAD]: { ...(s.byId[EMBER_THREAD] as ThreadView), ...o } } }));
    });
  };
  const showBody = () =>
    render(
      <TooltipProvider>
        <EmberBody threadId={EMBER_THREAD} />
      </TooltipProvider>,
    );

  it("the row sits above the composer in the dock; background agents draw no strip", () => {
    ember({ state: "connected", status: "idle", backgroundAgentsRunning: 2 });
    showBody();
    const row = screen.getByTestId("composer-row");
    expect(row.parentElement?.className).toBe("dock");
    expect(row.nextElementSibling).toBe(screen.getByTestId("thread-composer"));
    expect(screen.queryByTestId("agents-strip")).toBeNull();
    // Idle, nothing waited on, at the bottom: an empty row.
    expect(screen.queryByTestId("composer-pill")).toBeNull();
  });

  it("the chat and the row share one bridge: away from the bottom the row shows Jump to bottom, which runs the list's jump", () => {
    showBody();
    const bridge = timeline.bridge;
    expect(bridge).toBeDefined();
    if (!bridge) return;
    const jump = vi.fn();
    bridge.setJump(jump);
    act(() => {
      bridge.setAway(true);
    });
    fireEvent.click(screen.getByTestId("thread-jump-bottom"));
    expect(jump).toHaveBeenCalledOnce();
    act(() => {
      bridge.setAway(false);
    });
    expect(screen.queryByTestId("thread-jump-bottom")).toBeNull();
  });

  it("while Ember works the pill says Working; never a snooze segment", () => {
    ember({ state: "connected", status: "busy" });
    showBody();
    expect(screen.getByTestId("pill-working").textContent).toContain("Working");
    expect(screen.queryByTestId("pill-snooze")).toBeNull();
    ember({ status: "idle" });
    expect(screen.queryByTestId("pill-working")).toBeNull();
  });

  it("the body clips what overflows it, as a thread's", () => {
    showBody();
    expect(screen.getByTestId("ember-pane-body").className).toContain("overflow-hidden");
  });

  it("while Ember is off: the conversation stays, the header says Off, a note with Open Ember settings takes the composer's place; on again, the composer is back", () => {
    useViewsStore.setState({ settingsOpen: false, settingsPage: "" });
    act(() => {
      setEmberEnabled(false);
    });
    showBody();
    expect(screen.getByTestId("ember-timeline")).toBeTruthy();
    expect(summary().textContent).toBe("Off");
    expect(dot()).toBeNull();
    expect(screen.queryByTestId("thread-composer")).toBeNull();
    expect(screen.queryByTestId("ember-board-toggle")).toBeNull();
    const off = screen.getByTestId("ember-off");
    expect(off.textContent).toContain("Ember is off.");
    fireEvent.click(screen.getByRole("button", { name: "Open Ember settings" }));
    expect(useViewsStore.getState()).toMatchObject({ settingsOpen: true, settingsPage: "ember" });

    act(() => {
      setEmberEnabled(true);
    });
    expect(screen.queryByTestId("ember-off")).toBeNull();
    expect(screen.getByTestId("thread-composer")).toBeTruthy();
    expect(summary().textContent).not.toBe("Off");
  });

  it("an empty chat draws the prompt to tell Ember what to do, but not while Ember is off", () => {
    act(() => {
      useThreadStore.setState({ logs: { [EMBER_THREAD]: { seq: 1, byId: {}, order: [], pending: [], mcp: null, commands: [], agents: [] } } });
    });
    showBody();
    expect(screen.getByTestId("ember-empty")).toBeTruthy();
    act(() => {
      setEmberEnabled(false);
    });
    expect(screen.queryByTestId("ember-empty")).toBeNull();
  });
});
