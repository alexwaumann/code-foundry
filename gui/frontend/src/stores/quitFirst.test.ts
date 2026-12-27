import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { layoutOf, pane, seedLayout, space, tab } from "@/test/shellLayout";
import { answerConfirm, useConfirmStore } from "./confirm";
import { useHealthStore } from "./health";
import { markUnheld } from "./pageUnheld";
import { beforeQuit, startQuitFirst } from "./quitFirst";

// The host: what it heard, in order, and the answers it holds back while `holds` is on.
const host = vi.hoisted(() => ({
  asks: [] as boolean[],
  holds: false,
  held: [] as (() => void)[],
  quit: null as ((asks: boolean) => Promise<boolean>) | null,
  front: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/api/app", async (orig) => ({
  ...(await orig<typeof import("@/api/app")>()),
  setQuitAsks: (asks: boolean) => {
    host.asks.push(asks);
    return host.holds ? new Promise<void>((done) => host.held.push(done)) : Promise.resolve();
  },
  quitFront: host.front,
  onQuit: (fn: (asks: boolean) => Promise<boolean>) => {
    host.quit = fn;
    return () => {
      host.quit = null;
    };
  },
}));

// The composer drafts: whether a change waits for its write, and the write.
const drafts = vi.hoisted(() => ({ unwritten: false, listeners: new Set<() => void>(), save: vi.fn<(waitMs: number) => Promise<void>>(() => Promise.resolve()) }));
vi.mock("@/shell/composerDrafts", async (orig) => ({
  ...(await orig<typeof import("@/shell/composerDrafts")>()),
  draftsUnwritten: () => drafts.unwritten,
  onDraftsUnwritten: (fn: () => void) => {
    drafts.listeners.add(fn);
    return () => {
      drafts.listeners.delete(fn);
    };
  },
  saveComposerDrafts: drafts.save,
}));

function draftsWaiting(unwritten: boolean): void {
  drafts.unwritten = unwritten;
  for (const fn of drafts.listeners) fn();
}

const marks: (() => void)[] = [];

beforeEach(async () => {
  await seedLayout(layoutOf([space(pane("p-1", [tab("f-1", "file", "", { name: "notes.md" }), tab("f-2", "file", "", { name: "todo.md" })]), "p-1")], 1));
  useHealthStore.setState({ status: "ok", health: { pid: 1, version: "1", uptimeSeconds: 1 }, error: null });
  host.asks = [];
  host.holds = false;
  host.held = [];
  host.front.mockClear();
  drafts.unwritten = false;
  drafts.save.mockClear();
});

afterEach(() => {
  for (const unmark of marks.splice(0)) unmark();
  useConfirmStore.setState({ pending: null });
});

/** Until the host has answered what the window told it. */
const told = () => new Promise((done) => setTimeout(done, 0));

/** The questions asked, answered with Keep editing at `keepAt` (else Discard each), and whether the window may go. */
async function answered(going: Promise<boolean>, keepAt = -1): Promise<{ titles: string[]; goes: boolean }> {
  const titles: string[] = [];
  let last: unknown = null;
  const take = () => {
    const p = useConfirmStore.getState().pending;
    if (!p || p === last) return;
    last = p;
    titles.push(p.title);
    const yes = titles.length - 1 !== keepAt;
    queueMicrotask(() => {
      answerConfirm(yes);
    });
  };
  const unsub = useConfirmStore.subscribe(take);
  try {
    return { titles, goes: await going };
  } finally {
    unsub();
  }
}

describe("before the window goes", () => {
  it("with nothing of its own: goes, and nothing comes to the front", async () => {
    await expect(answered(beforeQuit(true))).resolves.toEqual({ titles: [], goes: true });
    expect(host.front).not.toHaveBeenCalled();
  });

  it("a page hands its text in at once, and the window goes without a question", async () => {
    const handIn = vi.fn(() => Promise.resolve(true));
    marks.push(markUnheld("f-1", handIn));
    await expect(answered(beforeQuit(true))).resolves.toEqual({ titles: [], goes: true });
    expect(handIn).toHaveBeenCalledTimes(1);
  });

  it("a page that does not answer, or is behind: the window comes to the front and asks about each; Keep editing keeps it", async () => {
    marks.push(markUnheld("f-1", () => new Promise<boolean>(() => {})), markUnheld("f-2", () => Promise.resolve(false)));
    vi.useFakeTimers();
    try {
      const going = answered(beforeQuit(true), 1);
      await vi.advanceTimersByTimeAsync(1000);
      await expect(going).resolves.toEqual({ titles: ["Discard the edits in notes.md?", "Discard the edits in todo.md?"], goes: false });
    } finally {
      vi.useRealTimers();
    }
    expect(host.front).toHaveBeenCalledTimes(1);
    await expect(answered(beforeQuit(true))).resolves.toMatchObject({ goes: true });
  });

  it("writes the composer drafts, after the attachments still being staged for at most the wait, and asks nothing about them", async () => {
    drafts.unwritten = true;
    await expect(answered(beforeQuit(true))).resolves.toEqual({ titles: [], goes: true });
    expect(drafts.save).toHaveBeenCalledWith(1000);
    expect(host.front).not.toHaveBeenCalled();
    drafts.save.mockClear();
    await beforeQuit(false);
    expect(drafts.save).toHaveBeenCalledTimes(1);
  });

  it("a relaunch has the text handed in but asks nothing", async () => {
    const handIn = vi.fn(() => Promise.resolve(false));
    marks.push(markUnheld("f-1", handIn));
    await expect(answered(beforeQuit(false))).resolves.toEqual({ titles: [], goes: true });
    expect(handIn).toHaveBeenCalledTimes(1);
    expect(host.front).not.toHaveBeenCalled();
  });
});

describe("the host", () => {
  it("hears whether the window has text of its own, each time it changes, and gets its answer before a quit", async () => {
    const stop = startQuitFirst();
    try {
      expect(host.asks).toEqual([false]);
      await told();
      const unmark = markUnheld("f-1", () => Promise.resolve(true));
      marks.push(unmark);
      expect(host.asks).toEqual([false, true]);
      await expect(host.quit?.(true)).resolves.toBe(true);
      unmark();
      expect(host.asks).toEqual([false, true, false]);
    } finally {
      stop();
    }
    expect(host.quit).toBeNull();
  });

  it("hears a composer draft that waits for its write as text of the window's own", async () => {
    const stop = startQuitFirst();
    try {
      await told();
      draftsWaiting(true);
      await told();
      draftsWaiting(false);
      await told();
      expect(host.asks).toEqual([false, true, false]);
    } finally {
      stop();
    }
    expect(drafts.listeners.size).toBe(0);
  });

  it("hears one word at a time, as it may take two on their way in either order, and the window's word as it is once it answered", async () => {
    host.holds = true;
    const stop = startQuitFirst();
    try {
      host.held.shift()?.();
      await told();
      // A page's mark goes on, off and on again within a render.
      const first = markUnheld("f-1");
      first();
      marks.push(markUnheld("f-1"));
      expect(host.asks).toEqual([false, true]);
      host.held.shift()?.();
      await told();
      expect(host.asks).toEqual([false, true]);
      // A change on the way is told once the host answered.
      for (const unmark of marks.splice(0)) unmark();
      draftsWaiting(true);
      draftsWaiting(false);
      expect(host.asks).toEqual([false, true, false]);
      host.held.shift()?.();
      await told();
      expect(host.asks).toEqual([false, true, false]);
    } finally {
      stop();
    }
  });
});
