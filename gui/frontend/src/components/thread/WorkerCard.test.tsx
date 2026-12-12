import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadView } from "@/api/threads";
import { sentTime } from "@/lib/format";
import type { TimelineRow, WorkerLine, WorkersRow } from "@/lib/threadTimeline";
import { useThreadStore } from "@/stores/thread";
import { useThreadsStore } from "@/stores/threads";
import { PinnedCardContext, ThreadContext } from "./context";
import { TimelineRowView } from "./rows";
import { PinnedLine, WorkerPin } from "./WorkerPin";
import { cardTitle } from "@/lib/workerRuns";

const { openThread, openAgentRun, canOpen } = vi.hoisted(() => ({ openThread: vi.fn(), openAgentRun: vi.fn(), canOpen: vi.fn(() => true) }));
vi.mock("@/stores/subagentActions", async (orig) => ({ ...(await orig<typeof import("@/stores/subagentActions")>()), openAgentRun, useCanOpenAgents: canOpen }));
vi.mock("@/stores/openThread", () => ({ openThread }));

const NOW = new Date("2026-11-19T15:00:00Z").getTime();
const M = 60_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  const t = (id: string, name: string) => ({ id, name }) as ThreadView;
  useThreadsStore.setState({ byId: { W1: t("W1", "PR row project name"), W2: t("W2", "Resize across collapsed panes"), W3: t("W3", "Code block header"), W4: t("W4", "Docs") } });
});

afterEach(() => {
  cleanup();
  openThread.mockClear();
  openAgentRun.mockClear();
  vi.useRealTimers();
  useThreadStore.setState({ folds: {} });
});

function show(row: TimelineRow) {
  return render(
    <ThreadContext.Provider value={{ threadId: "L", cwd: "/w" }}>
      <TimelineRowView row={row} />
    </ThreadContext.Provider>,
  ).container;
}

const live: WorkersRow = {
  type: "workers",
  key: "w:u1",
  live: true,
  folded: false,
  start: NOW - 26 * M,
  end: null,
  lines: [
    { id: "W1", state: "finished", since: NOW - 25 * M, until: NOW - 17 * M },
    { id: "W2", state: "failed", since: NOW - 25 * M, until: NOW - 11 * M },
    { id: "W3", state: "working", since: NOW - 3 * M, until: null },
    { id: "W4", state: "needs", since: NOW - 20 * M, until: null },
    { id: "W9", state: "finished", since: NOW - 9 * M, until: NOW - 6 * M },
  ],
};

const native: WorkerLine = { id: "W1", agent: { name: "Trace the reset", duration: 38_000 }, state: "finished", since: NOW - M, until: NOW - 1000 };
const mixed: WorkersRow = { ...live, lines: [...live.lines.slice(0, 1), native, { ...native, id: "a2", state: "working", agent: { name: "Test shortcuts", duration: null }, until: null }] };

/** What the first title line holds, in order: its parts' classes, a chevron by which way it points. */
function headParts(c: HTMLElement) {
  return [...(c.querySelector(".wh")?.children ?? [])].map((el) => (el.matches("svg.chev") ? (el.getAttribute("class")?.match(/lucide-(chevron-[a-z]+)/)?.[1] ?? "chevron") : el.getAttribute("class")));
}

/** Each line: name, the state's word, its time, and its mark (the working circle or the dot's tone). */
function lines(c: HTMLElement) {
  return [...c.querySelectorAll<HTMLElement>('[data-testid="thread-worker"]')].map((l) => {
    const mark = l.querySelector("[data-status-circle]") ? "circle" : (l.querySelector(".dot")?.className.match(/bg-cf-[a-z-]+/)?.[0] ?? "");
    const word = l.querySelector('[data-testid="thread-worker-state"]');
    const toned = /text-cf-(warning|error)-text/.exec(word?.className ?? "")?.[1] ?? "";
    return [l.querySelector(".tx")?.textContent, word?.textContent, toned, l.querySelector(".tm")?.textContent, mark, l.tagName].join(" | ");
  });
}

describe("the worker card", () => {
  it("live: its title and elapsed time, then a line per worker with its state, how long it worked and its mark", () => {
    const c = show(live);
    expect(c.querySelector(".ttl")?.textContent).toBe("Working with 5 threads");
    expect(c.querySelector('[data-testid="thread-workers-time"]')?.textContent).toBe("26m");
    // The live card has no fold.
    expect(c.querySelector("button.wh")).toBeNull();
    expect(lines(c)).toEqual([
      "PR row project name |  |  | 8m | bg-cf-success | BUTTON",
      "Resize across collapsed panes | failed | error | 14m | bg-cf-error | BUTTON",
      "Code block header |  |  | 3m | circle | BUTTON",
      "Docs | needs you | warning | 20m | bg-cf-warning | BUTTON",
      // Removed: not a link.
      "Removed thread |  |  | 3m | bg-cf-success | DIV",
    ]);
  });

  it.each([
    ["any line live", true, ["working"], "Working with 1 thread"],
    ["none live", true, ["finished", "failed"], "Worked with 2 threads"],
    ["frozen with one working", false, ["working"], "Worked with 1 thread"],
  ] as const)("title: %s", (_n, isLive, states, want) => {
    expect(cardTitle({ live: isLive, lines: states.map((state, i) => ({ id: String(i), state, since: null, until: null })) })).toBe(want);
  });

  it("labels only mixed rows and opens the right kind even when the ids coincide", () => {
    const c = show(mixed);
    expect(c.querySelector(".ttl")?.textContent).toBe("Working with 1 thread and 2 subagents");
    expect([...c.querySelectorAll(".kind")].map((el) => el.textContent)).toEqual(["thread", "subagent", "subagent"]);
    expect(c.querySelectorAll(".st")).toHaveLength(0);
    const agent = within(c).getByRole("button", { name: "Open read-only subagent, Trace the reset, finished, 38s" });
    expect(agent.textContent).not.toContain("finished");
    expect(within(c).getByRole("button", { name: /Test shortcuts, working, 1m/ }).querySelector("[data-status-circle]")).not.toBeNull();
    fireEvent.click(agent);
    expect(openAgentRun).toHaveBeenCalledWith("L", "W1");
    expect(openThread).not.toHaveBeenCalled();
    fireEvent.click(within(c).getByRole("button", { name: /PR row project name/ }));
    expect(openThread).toHaveBeenCalledWith("W1", { from: "L" });
  });

  it("a lone native run needs no type column and is inert when the command is missing", () => {
    canOpen.mockReturnValueOnce(false);
    const c = show({ ...live, lines: [native], end: native.until });
    expect(c.querySelector(".ttl")?.textContent).toBe("Worked with 1 subagent");
    expect(c.querySelector(".kind")).toBeNull();
    expect(c.querySelector(".wl")?.tagName).toBe("DIV");
  });

  it("live with nothing running: the time from its start to its last worker's stop", () => {
    const c = show({ ...live, end: NOW - 6 * M, lines: [{ id: "W1", state: "finished", since: NOW - 25 * M, until: NOW - 6 * M }] });
    expect(c.querySelector(".ttl")?.textContent).toBe("Worked with 1 thread");
    expect(c.querySelector('[data-testid="thread-workers-time"]')?.textContent).toBe("20m");
  });

  it("frozen: its title line only, stamped with the time it froze; a click opens it (the thread's fold choice), and again folds it", () => {
    const row: WorkersRow = { ...live, live: false, folded: true, end: NOW - 5 * M };
    const c = show(row);
    const head = c.querySelector<HTMLButtonElement>("button.wh");
    expect(head?.getAttribute("aria-expanded")).toBe("false");
    expect(head?.getAttribute("aria-label")).toBe("Show the threads: Worked with 5 threads");
    expect(c.querySelector(".ttl")?.textContent).toBe("Worked with 5 threads");
    // Words, the time, then the chevron pointing right, at the end.
    expect(headParts(c)).toEqual(["ttl", "rt", "chevron-right"]);
    expect(c.querySelector('[data-testid="thread-workers-time"]')?.textContent).toBe(sentTime(NOW - 5 * M));
    expect(lines(c)).toEqual([]);
    act(() => {
      if (head) fireEvent.click(head);
    });
    expect(useThreadStore.getState().folds.L?.["w:u1"]).toBe(false);
    cleanup();
    // Open (as the rows give it once folded is false): the lines, as they were.
    const open = show({ ...row, folded: false });
    expect(lines(open)).toHaveLength(5);
    expect(open.querySelector("button.wh")?.getAttribute("aria-label")).toBe("Hide the threads: Worked with 5 threads");
    expect(headParts(open)).toEqual(["ttl", "rt", "chevron-down"]);
    act(() => {
      const b = open.querySelector<HTMLButtonElement>("button.wh");
      if (b) fireEvent.click(b);
    });
    expect(useThreadStore.getState().folds.L?.["w:u1"]).toBe(true);
  });

  it("a line opens its worker's thread, as from its lead", () => {
    const c = show(live);
    const line = c.querySelector<HTMLButtonElement>('[data-testid="thread-worker"][data-thread="W3"]');
    act(() => {
      if (line) fireEvent.click(line);
    });
    expect(openThread).toHaveBeenCalledWith("W3", { from: "L" });
  });
});

describe("the live card's title line", () => {
  it("words and the time only: no working circle (it read as one more working thread) and no chevron, working or not", () => {
    const c = show(live);
    expect(headParts(c)).toEqual(["ttl", "rt"]);
    expect(c.querySelector(".wh [data-status-circle]")).toBeNull();
    cleanup();
    const done = show({ ...live, end: NOW - 6 * M, lines: [{ id: "W1", state: "finished", since: NOW - 25 * M, until: NOW - 6 * M }] });
    expect(headParts(done)).toEqual(["ttl", "rt"]);
  });

  it("is left empty (not removed: nothing moves) when the list draws it as the pinned line", () => {
    const c = render(
      <ThreadContext.Provider value={{ threadId: "L", cwd: "/w" }}>
        <PinnedCardContext.Provider value="w:u1">
          <TimelineRowView row={live} />
        </PinnedCardContext.Provider>
      </ThreadContext.Provider>,
    ).container;
    const head = c.querySelector(".wh");
    expect(head?.classList.contains("wh-under")).toBe(true);
    expect(head?.getAttribute("aria-hidden")).toBe("true");
    expect(c.querySelector("[data-pin-source]")).not.toBeNull();
    // Its lines stay.
    expect(lines(c)).toHaveLength(5);
  });
});

describe("the pinned line", () => {
  function pinned(o: { pinned: boolean; open: boolean }, row = live) {
    const onToggle = vi.fn();
    const onLine = vi.fn();
    const c = render(
      <ThreadContext.Provider value={{ threadId: "L", cwd: "/w" }}>
        <PinnedLine row={row} listId="pl" onToggle={onToggle} onLine={onLine} {...o} />
      </ThreadContext.Provider>,
    ).container;
    return { c, onToggle, onLine };
  }

  it("in the flow: the card's title line as it is, no button, no chevron", () => {
    const { c } = pinned({ pinned: false, open: false });
    expect(c.querySelector("button")).toBeNull();
    expect(c.querySelector(".ttl")?.textContent).toBe("Working with 5 threads");
    expect(c.querySelector('[data-testid="thread-workers-time"]')?.textContent).toBe("26m");
    expect(headParts(c)).toEqual(["ttl", "rt"]);
  });

  it("pinned: a button with the title, the time and a chevron pointing right at the end; a click toggles it", () => {
    const { c, onToggle } = pinned({ pinned: true, open: false });
    const b = c.querySelector<HTMLButtonElement>("button.wh");
    expect(b?.getAttribute("aria-expanded")).toBe("false");
    expect(b?.getAttribute("aria-label")).toBe("Show the threads: Working with 5 threads");
    expect(headParts(c)).toEqual(["ttl", "rt", "chevron-right"]);
    expect(c.querySelector('[data-testid="thread-workers-pin"]')?.getAttribute("data-pinned")).toBe("true");
    expect(lines(c)).toEqual([]);
    act(() => {
      if (b) fireEvent.click(b);
    });
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("opens native runs from the same mixed lines when pinned", () => {
    const { c, onLine } = pinned({ pinned: true, open: true }, mixed);
    expect(c.querySelector(".ttl")?.textContent).toBe("Working with 1 thread and 2 subagents");
    fireEvent.click(within(c).getByRole("button", { name: /Test shortcuts, working/ }));
    expect(openAgentRun).toHaveBeenCalledWith("L", "a2");
    expect(onLine).toHaveBeenCalledOnce();
  });

  it("opened: the card's own lines under it; a line opens its thread and folds the lines", () => {
    const { c, onLine } = pinned({ pinned: true, open: true });
    const b = c.querySelector<HTMLButtonElement>("button.wh");
    expect(b?.getAttribute("aria-expanded")).toBe("true");
    expect(b?.getAttribute("aria-controls")).toBe("pl");
    expect(b?.getAttribute("aria-label")).toBe("Hide the threads: Working with 5 threads");
    expect(headParts(c)).toEqual(["ttl", "rt", "chevron-down"]);
    expect(lines(c)).toEqual([
      "PR row project name |  |  | 8m | bg-cf-success | BUTTON",
      "Resize across collapsed panes | failed | error | 14m | bg-cf-error | BUTTON",
      "Code block header |  |  | 3m | circle | BUTTON",
      "Docs | needs you | warning | 20m | bg-cf-warning | BUTTON",
      "Removed thread |  |  | 3m | bg-cf-success | DIV",
    ]);
    act(() => {
      const line = c.querySelector<HTMLButtonElement>('[data-thread="W4"]');
      if (line) fireEvent.click(line);
    });
    expect(openThread).toHaveBeenCalledWith("W4", { from: "L" });
    expect(onLine).toHaveBeenCalledTimes(1);
  });
});

describe("WorkerPin: when the lines fold", () => {
  /** The pane's list as WorkerPin finds it: the scroller, the track, the line; `title` is where the card's title is on screen (the line sticks at 0). */
  function mount(title: { top: number }) {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const top = this.classList.contains("stick-track") ? title.top : this.getAttribute("data-testid") === "thread-workers-pin" ? Math.max(title.top, 0) : 0;
      return { top, bottom: top + 32, left: 0, right: 0, width: 0, height: 32, x: 0, y: top, toJSON: () => ({}) };
    });
    const r = render(
      <ThreadContext.Provider value={{ threadId: "L", cwd: "/w" }}>
        <div data-testid="thread-timeline">
          <div className="stick-track">
            <WorkerPin row={live} />
          </div>
        </div>
        <p data-testid="elsewhere">elsewhere</p>
      </ThreadContext.Provider>,
    );
    const toggle = () => r.container.querySelector<HTMLButtonElement>("button.wh");
    const open = () => {
      act(() => {
        const b = toggle();
        if (b) fireEvent.click(b);
      });
      expect(r.container.querySelectorAll('[data-testid="thread-workers-pin-lines"] [data-testid="thread-worker"]')).toHaveLength(5);
    };
    const folded = () => r.container.querySelector('[data-testid="thread-workers-pin-lines"]') === null;
    return { ...r, toggle, open, folded };
  }
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("pinned by where it is: the card's title above the edge", () => {
    const m = mount({ top: -100 });
    expect(m.toggle()).not.toBeNull();
    cleanup();
    vi.restoreAllMocks();
    expect(mount({ top: 120 }).toggle()).toBeNull();
  });

  it("a second click, Escape (the focus back on it), a click elsewhere, a wheel over the list and a line fold them", () => {
    const m = mount({ top: -100 });
    m.open();
    act(() => {
      const b = m.toggle();
      if (b) fireEvent.click(b);
    });
    expect(m.folded()).toBe(true);

    m.open();
    act(() => {
      fireEvent.keyDown(document.body, { key: "Escape" });
    });
    expect(m.folded()).toBe(true);
    expect(document.activeElement).toBe(m.toggle());

    m.open();
    act(() => {
      fireEvent.pointerDown(m.getByTestId("elsewhere"));
    });
    expect(m.folded()).toBe(true);

    m.open();
    // A click on one of its own lines is not elsewhere: the line opens its thread, then they fold.
    act(() => {
      const line = m.container.querySelector<HTMLButtonElement>('[data-testid="thread-workers-pin-lines"] [data-thread="W1"]');
      if (line) {
        fireEvent.pointerDown(line);
        fireEvent.click(line);
      }
    });
    expect(openThread).toHaveBeenCalledWith("W1", { from: "L" });
    expect(m.folded()).toBe(true);

    m.open();
    act(() => {
      fireEvent.wheel(m.getByTestId("thread-timeline"));
    });
    expect(m.folded()).toBe(true);
  });

  it("folds when the card comes back into view (the line lets go)", () => {
    const where = { top: -100 };
    const m = mount(where);
    m.open();
    where.top = 50;
    act(() => {
      m.getByTestId("thread-timeline").dispatchEvent(new Event("scroll"));
    });
    expect(m.toggle()).toBeNull();
    expect(m.folded()).toBe(true);
    // Pinned again, they stay folded.
    where.top = -100;
    act(() => {
      m.getByTestId("thread-timeline").dispatchEvent(new Event("scroll"));
    });
    expect(m.toggle()).not.toBeNull();
    expect(m.folded()).toBe(true);
  });
});

describe("a run turn's gutter", () => {
  const gutter = (fold: "folded" | "open" | "none", steps = 2): TimelineRow => ({ type: "gutter", key: "f:k1", id: "e1", turn: "k1", steps, reply: "", latest: true, fold });

  it("its steps count is the turn's fold toggle", () => {
    const c = show(gutter("folded"));
    const b = c.querySelector<HTMLButtonElement>('[data-testid="thread-gutter-steps"]');
    expect(b?.textContent).toBe("2 steps");
    expect(b?.getAttribute("aria-expanded")).toBe("false");
    // Not said twice.
    expect(c.querySelector(".info")?.textContent ?? "").not.toContain("steps");
    act(() => {
      if (b) fireEvent.click(b);
    });
    expect(useThreadStore.getState().folds.L?.k1).toBe(false);
    cleanup();
    const open = show(gutter("open"));
    act(() => {
      const x = open.querySelector<HTMLButtonElement>('[data-testid="thread-gutter-steps"]');
      if (x) fireEvent.click(x);
    });
    expect(useThreadStore.getState().folds.L?.k1).toBe(true);
  });

  it("with nothing to fold, no toggle", () => {
    expect(show(gutter("none", 0)).querySelector('[data-testid="thread-gutter-steps"]')).toBeNull();
  });
});
