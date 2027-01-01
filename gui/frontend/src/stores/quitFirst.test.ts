import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { layoutOf, pane, seedLayout, space, tab } from "@/test/shellLayout";
import type { QuitEnds } from "@/api/app";
import { answerConfirm, useConfirmStore } from "./confirm";
import { useFileEditStore } from "./fileEdit";
import { useHealthStore } from "./health";
import { markUnheld } from "./pageUnheld";
import { emptyEntry, usePluginSurfacesStore, watchKeyOf } from "./pluginSurfaces";
import { beforeEnd, beforeQuit, startQuitFirst } from "./quitFirst";

// The host: what it heard, in order, and the answers it holds back while `holds` is on.
const host = vi.hoisted(() => ({
  asks: [] as boolean[],
  daemonHolds: [] as boolean[],
  holds: false,
  held: [] as (() => void)[],
  quit: null as ((asks: boolean, ends: QuitEnds) => Promise<boolean>) | null,
  front: vi.fn(() => Promise.resolve(true)),
}));
vi.mock("@/api/app", async (orig) => ({
  ...(await orig<typeof import("@/api/app")>()),
  setQuitAsks: (asks: boolean, held: boolean) => {
    host.asks.push(asks);
    host.daemonHolds.push(held);
    return host.holds ? new Promise<void>((done) => host.held.push(done)) : Promise.resolve();
  },
  quitFront: host.front,
  onQuit: (fn: (asks: boolean, ends: QuitEnds) => Promise<boolean>) => {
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

// The daemon: the unsaved text it holds when the window reads it again (readHeld), by where the
// file's links lead, and the paths it was asked by that lead elsewhere.
const daemon = vi.hoisted(() => ({ holds: [] as string[], links: {} as Record<string, string>, reads: 0 }));
vi.mock("./fileEdit", async (orig) => {
  const m = await orig<typeof import("./fileEdit")>();
  return {
    ...m,
    readHeld: () => {
      daemon.reads++;
      m.useFileEditStore.setState({ held: { ...Object.fromEntries(daemon.holds.map((p) => [p, p])), ...daemon.links }, heldKnown: true });
      return Promise.resolve(true);
    },
  };
});

function draftsWaiting(unwritten: boolean): void {
  drafts.unwritten = unwritten;
  for (const fn of drafts.listeners) fn();
}

const marks: (() => void)[] = [];

beforeEach(async () => {
  await seedLayout(layoutOf([space(pane("p-1", [tab("f-1", "file", "", { name: "notes.md" }), tab("f-2", "file", "", { name: "todo.md" })]), "p-1")], 1));
  useHealthStore.setState({ status: "ok", health: { pid: 1, version: "1", uptimeSeconds: 1 }, error: null });
  host.asks = [];
  host.daemonHolds = [];
  host.holds = false;
  host.held = [];
  host.front.mockClear();
  drafts.unwritten = false;
  drafts.save.mockClear();
  daemon.holds = [];
  daemon.links = {};
  daemon.reads = 0;
  usePluginSurfacesStore.setState({ watches: {} });
  useFileEditStore.setState({ held: {}, heldKnown: true });
  asked.length = 0;
});

afterEach(() => {
  for (const unmark of marks.splice(0)) unmark();
  useConfirmStore.setState({ pending: null });
});

/** Until the host has answered what the window told it. */
const told = () => new Promise((done) => setTimeout(done, 0));

/** Every question `answered` saw, in full. */
const asked: NonNullable<ReturnType<typeof useConfirmStore.getState>["pending"]>[] = [];

/** The questions asked, answered with Keep editing at `keepAt` (else Discard each), and whether the window may go. */
async function answered(going: Promise<boolean>, keepAt = -1): Promise<{ titles: string[]; goes: boolean }> {
  const titles: string[] = [];
  let last: unknown = null;
  const take = () => {
    const p = useConfirmStore.getState().pending;
    if (!p || p === last) return;
    last = p;
    asked.push(p);
    titles.push(p.options.title);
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
      await expect(going).resolves.toEqual({ titles: ["Discard your text in notes.md?", "Discard your text in todo.md?"], goes: false });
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

  it("asks nothing once the host no longer asks: the quit went, or was called off while the window came to it", async () => {
    marks.push(markUnheld("f-1", () => Promise.resolve(false)));
    host.front.mockResolvedValueOnce(false);
    await expect(answered(beforeQuit(true))).resolves.toEqual({ titles: [], goes: false });
    daemon.holds = ["/r/a.md"];
    host.front.mockResolvedValueOnce(false);
    await expect(answered(beforeEnd("logout"))).resolves.toEqual({ titles: [], goes: false });
  });

  it("a relaunch has the text handed in but asks nothing", async () => {
    const handIn = vi.fn(() => Promise.resolve(false));
    marks.push(markUnheld("f-1", handIn));
    await expect(answered(beforeQuit(false))).resolves.toEqual({ titles: [], goes: true });
    expect(handIn).toHaveBeenCalledTimes(1);
    expect(host.front).not.toHaveBeenCalled();
  });
});

describe("before a log out, a restart or a shutdown", () => {
  it("with nothing unsaved: goes at once, and nothing comes to the front", async () => {
    await expect(answered(beforeEnd("logout"))).resolves.toEqual({ titles: [], goes: true });
    expect(host.front).not.toHaveBeenCalled();
  });

  it("asks once about all the daemon holds, as it holds it after the hand-in; Cancel calls it off", async () => {
    // A page hands its text in, which the daemon holds then.
    const handIn = vi.fn(() => {
      daemon.holds = ["/r/a.md", "/r/b.md"];
      return Promise.resolve(true);
    });
    marks.push(markUnheld("f-1", handIn));
    await expect(answered(beforeEnd("logout"), 0)).resolves.toEqual({ titles: ["Log out?"], goes: false });
    expect(daemon.reads).toBe(1);
    expect(asked[0]).toMatchObject({ options: { text: "The unsaved text in 2 files (/r/a.md, /r/b.md) is lost.", buttons: [{ label: "Log out" }] } });
    expect(host.front).toHaveBeenCalledTimes(1);
  });

  it("names what is still only here in the same question, and goes on its yes", async () => {
    daemon.holds = ["/r/b.md"];
    marks.push(markUnheld("f-1", () => Promise.resolve(false)));
    await expect(answered(beforeEnd("restart"))).resolves.toEqual({ titles: ["Restart the Mac?"], goes: true });
    expect(asked[0]).toMatchObject({ options: { text: "The unsaved text in 2 files (notes.md, /r/b.md) is lost.", buttons: [{ label: "Restart" }] } });
  });

  it.each([
    { name: "the same path", page: "/r/notes.md", links: {} as Record<string, string> },
    { name: "a link to it", page: "/l/notes.md", links: { "/l/notes.md": "/r/notes.md" } },
  ])("names a file once when its tab has text of its own and the daemon holds an earlier hand-in of it, by $name", async ({ page, links }) => {
    // Both tabs draw the file in a page, which has typed text it has not handed in.
    usePluginSurfacesStore.setState({
      watches: Object.fromEntries(["f-1", "f-2"].map((id) => [watchKeyOf("", id), { ...emptyEntry({ plugin: "files", surface: "file" }), target: `file:${page}` }])),
    });
    daemon.holds = ["/r/notes.md", "/r/b.md"];
    daemon.links = links;
    marks.push(markUnheld("f-1", () => Promise.resolve(false)), markUnheld("f-2", () => Promise.resolve(false)));
    await expect(answered(beforeEnd("logout"), 0)).resolves.toEqual({ titles: ["Log out?"], goes: false });
    expect(asked[0]).toMatchObject({ options: { text: "The unsaved text in 2 files (notes.md, /r/b.md) is lost." } });
  });

  it("writes the composer drafts and asks nothing about them", async () => {
    drafts.unwritten = true;
    await expect(answered(beforeEnd("shutdown"))).resolves.toEqual({ titles: [], goes: true });
    expect(drafts.save).toHaveBeenCalledWith(1000);
    daemon.holds = ["/r/a.md"];
    await expect(answered(beforeEnd("shutdown"))).resolves.toEqual({ titles: ["Shut down the Mac?"], goes: true });
    expect(asked[0]).toMatchObject({ options: { text: "The unsaved text in /r/a.md is lost.", buttons: [{ label: "Shut down" }] } });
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
      await expect(host.quit?.(true, "")).resolves.toBe(true);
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

  it("hears whether the daemon holds unsaved text, and a log out's question is the one about all of it", async () => {
    const stop = startQuitFirst();
    try {
      await told();
      useFileEditStore.setState({ held: { "/r/a.md": "/r/a.md" } });
      await told();
      expect(host.daemonHolds).toEqual([false, true]);
      expect(host.asks).toEqual([false, false]);
      daemon.holds = ["/r/a.md"];
      await expect(answered(host.quit?.(true, "logout") ?? Promise.resolve(false))).resolves.toEqual({ titles: ["Log out?"], goes: true });
      // Quit all applications ends only the app: it asks about nothing the daemon holds.
      await expect(answered(host.quit?.(true, "") ?? Promise.resolve(false))).resolves.toEqual({ titles: [], goes: true });
    } finally {
      stop();
    }
  });
});
