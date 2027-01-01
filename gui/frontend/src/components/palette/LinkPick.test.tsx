import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: (o: { count: number; estimateSize: (i: number) => number; getItemKey: (i: number) => string | number }) => {
    const items: { index: number; key: string | number; start: number; size: number; end: number }[] = [];
    let at = 0;
    for (let i = 0; i < o.count; i++) {
      const size = o.estimateSize(i);
      items.push({ index: i, key: o.getItemKey(i), start: at, size, end: at + size });
      at += size;
    }
    return { getVirtualItems: () => items, getTotalSize: () => at, measure: () => undefined, scrollToIndex: () => undefined, scrollToOffset: () => undefined, range: null };
  },
}));
const openThread = vi.fn<(id: string, opts?: unknown) => void>();
vi.mock("@/stores/openThread", async (orig) => ({ ...(await orig<typeof import("@/stores/openThread")>()), openThread: (id: string, opts?: unknown) => { openThread(id, opts); } }));
const notices = vi.hoisted(() => [] as { level: string; title: string; description?: unknown }[]);
vi.mock("@/lib/notify", async (orig) => ({
  ...(await orig<typeof import("@/lib/notify")>()),
  notify: (n: { level: string; title: string; description?: unknown }) => {
    notices.push(n);
    return 0;
  },
}));
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/api/gh", async (orig) => ({ ...(await orig<typeof import("@/api/gh")>()), ...(await import("@/test/prWorld")).prGhFakes }));
vi.mock("@/api/events", async (orig) => ({ ...(await orig<typeof import("@/api/events")>()), currentClientId: () => "w1" }));

const { CommandPalette } = await import("./CommandPalette");
const { daemon, invocationsOf, refuse, resetDaemon } = await import("@/test/daemonFakes");
const { seedWorld } = await import("@/test/projectsWorld");
const { seedPrWorld } = await import("@/test/prWorld");
const { pickToLink, presentLink } = await import("@/stores/prLink");
const { showView } = await import("@/stores/views");
const { closeAsked } = await import("@/stores/askedDialog");
const { useGotoPickStore } = await import("@/stores/gotoPick");
const { useUiStore } = await import("@/stores/ui");
const { useThreadsStore } = await import("@/stores/threads");

/**
 * A pull request linked to a thread from the window (stores/prLink.ts): the palette's Link Pull
 * Request to Thread…, which picks the pull request and then the thread, its Link #142 to a Thread
 * for the one in front, and thread.pr.link with ask, each Go to Thread as a pick with no dialog.
 */

const CF = "alexwaumann/code-foundry";
const rows = () => screen.queryAllByTestId("goto-row");
const keys = () => rows().map((r) => r.dataset.key);
const row = (key: string) => rows().find((r) => r.dataset.key === key) as HTMLElement;
const meta = (key: string) => within(row(key)).getByTestId("goto-row-meta").textContent;
const dimmed = (key: string) => row(key).querySelector("[data-dimmed]") !== null;
const chip = () => screen.getByTestId("goto-pick").textContent;
const answers = () => invocationsOf("dialog.answered").map((i) => [i.args.answer, i.args.value].filter(Boolean).join(":"));
const links = () => invocationsOf("thread.pr.link").map((i) => i.args);

async function settle(n = 3) {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

/** s-3 links #142 already; with `front`, s-1 is selected and links it too, which puts it in front. */
function linked142(front = false) {
  const link = { slug: CF, number: 142, url: `https://github.com/${CF}/pull/142`, linkedAt: 0, role: "none" as const, reviewHeadSha: "", reviewedAt: null };
  act(() => {
    useThreadsStore.setState((s) => {
      const add = (id: string) => ({ ...(s.byId[id] as (typeof s.byId)[string]), linkedPullRequests: [link] });
      return { byId: { ...s.byId, "s-3": add("s-3"), ...(front && { "s-1": add("s-1") }) } };
    });
    if (front) useUiStore.getState().select({ kind: "thread", id: "s-1" });
  });
}

beforeEach(() => {
  resetDaemon();
  seedWorld();
  seedPrWorld();
  notices.length = 0;
  openThread.mockClear();
});
afterEach(() => {
  act(() => {
    useUiStore.getState().closePalette();
  });
  cleanup();
});

describe("Link Pull Request to Thread…", () => {
  it("picks the pull request, then any thread for it, a linked one dimmed, and the pick links it", async () => {
    linked142();
    render(<CommandPalette />);
    act(pickToLink);
    await settle();
    expect(chip()).toBe("Link a pull request to a thread");
    fireEvent.click(row(`${CF}#142`));
    await settle();
    expect(useUiStore.getState().palette).toMatchObject({ open: true, page: "threads" });
    expect(chip()).toBe("Link #142 to a thread");
    // Every thread, another project's too (s-2), not only those with a tab in the space.
    expect(keys()).toEqual(expect.arrayContaining(["s-1", "s-2", "s-3"]));
    expect([dimmed("s-3"), dimmed("s-1")]).toEqual([true, false]);
    expect(meta("s-3")).toContain("Linked");
    fireEvent.click(row("s-1"));
    await settle();
    expect(links()).toEqual([{ repo: CF, number: "142", thread: "s-1" }]);
    expect(useUiStore.getState().palette.open).toBe(false);
    expect(useGotoPickStore.getState().pick).toBeNull();
    expect(openThread).not.toHaveBeenCalled();
    expect(notices.map((n) => [n.title, n.description])).toEqual([["Pull request linked", "#142 is linked to “Refactor sidebar tree”."]]);
  });

  it("a linked thread is still picked, and the toast says that nothing changed", async () => {
    linked142();
    daemon.handlers.set("thread.pr.link", () => ({ message: "thread Fix resize race (s-3) already has it linked", resultJson: JSON.stringify({ linked: false }) }));
    render(<CommandPalette />);
    act(pickToLink);
    await settle();
    fireEvent.click(row(`${CF}#142`));
    await settle();
    fireEvent.click(row("s-3"));
    await settle();
    expect(links()).toEqual([{ repo: CF, number: "142", thread: "s-3" }]);
    expect(notices.map((n) => [n.level, n.title, n.description])).toEqual([["neutral", "Already linked", "“Fix resize race” links #142 already. Nothing changed."]]);
  });

  it("closed on the thread pick links nothing", async () => {
    render(<CommandPalette />);
    act(pickToLink);
    await settle();
    fireEvent.click(row(`${CF}#142`));
    await settle();
    act(() => {
      useUiStore.getState().closePalette();
    });
    await settle();
    expect(links()).toEqual([]);
    expect(answers()).toEqual([]);
  });
});

describe("Link #142 to a Thread", () => {
  it("goes straight to the thread pick for the pull request in front", async () => {
    linked142(true);
    render(<CommandPalette />);
    act(() => {
      expect(presentLink()).toBe(true);
    });
    await settle();
    expect(chip()).toBe("Link #142 to a thread");
    expect([dimmed("s-1"), dimmed("s-3"), dimmed("s-4")]).toEqual([true, true, false]);
  });

  it("with none in front leaves the arguments to the palette", () => {
    expect(presentLink()).toBe(false);
  });
});

describe("thread.pr.link with ask", () => {
  async function asked(params: Record<string, string> = {}) {
    render(<CommandPalette />);
    act(() => {
      showView("thread.pr.link", { id: "d1", window: "w1", caller: 'Page "release-notes.html"', repo: CF, number: "142", ...params });
    });
    await settle();
  }

  it("opens the same thread pick, naming nobody, and the pick's link answers the caller", async () => {
    await asked();
    expect(chip()).toBe("Link #142 to a thread");
    fireEvent.click(row("s-4"));
    await settle();
    expect(links()).toEqual([{ repo: CF, number: "142", thread: "s-4", dialog: "d1", window: "w1" }]);
    expect(answers()).toEqual([]);
  });

  it("a refused link: the caller hears the refusal, and a toast says it", async () => {
    daemon.handlers.set("thread.pr.link", () => {
      throw refuse("thread s-4 has ended");
    });
    await asked();
    fireEvent.click(row("s-4"));
    await settle();
    expect(answers()).toEqual(["refused:thread s-4 has ended"]);
    expect(notices).toEqual([{ level: "error", title: "Could not link #142", description: "thread s-4 has ended" }]);
  });

  it("the palette closed without a pick declines", async () => {
    await asked();
    act(() => {
      useUiStore.getState().closePalette();
    });
    await settle();
    expect(answers()).toEqual(["declined"]);
    expect(links()).toEqual([]);
  });

  it("a caller that goes closes it, and hears nothing", async () => {
    await asked();
    act(() => {
      closeAsked({ id: "d1", window: "w1" });
    });
    await settle();
    expect(useUiStore.getState().palette.open).toBe(false);
    expect(answers()).toEqual([]);
  });

  it("does not take over the palette the user has open: busy", async () => {
    render(<CommandPalette />);
    act(() => {
      useUiStore.getState().openPalette();
    });
    act(() => {
      showView("thread.pr.link", { id: "d1", window: "w1", repo: CF, number: "142" });
    });
    await settle();
    expect(answers()).toEqual(["busy"]);
    expect(screen.queryByTestId("goto-pick")).toBeNull();
  });

  it("a call that names no pull request is one the window cannot show", async () => {
    await asked({ number: "" });
    expect(answers()).toEqual(["declined:the call named no pull request to link"]);
  });
});
