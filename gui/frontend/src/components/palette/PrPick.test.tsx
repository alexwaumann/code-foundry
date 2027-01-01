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
const openedPr = vi.hoisted(() => [] as unknown[]);
vi.mock("@/stores/prPanel", async (orig) => ({
  ...(await orig<typeof import("@/stores/prPanel")>()),
  openPullRequestInPanel: (ref: unknown) => {
    openedPr.push(ref);
    return true;
  },
}));
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/api/gh", async (orig) => ({ ...(await orig<typeof import("@/api/gh")>()), ...(await import("@/test/prWorld")).prGhFakes }));
vi.mock("@/api/events", async (orig) => ({ ...(await orig<typeof import("@/api/events")>()), currentClientId: () => "w1" }));

const { CommandPalette } = await import("./CommandPalette");
const { resetDaemon } = await import("@/test/daemonFakes");
const { seedWorld } = await import("@/test/projectsWorld");
const { seedPrWorld } = await import("@/test/prWorld");
const { pickToComment, pickToMerge, pickToReview } = await import("@/stores/prPick");
const { useGotoPickStore } = await import("@/stores/gotoPick");
const { useUiStore } = await import("@/stores/ui");
const { useThreadsStore } = await import("@/stores/threads");
const { openedDialogs } = await import("@/lib/openDialog");
const { MergePullRequest } = await import("@/components/pr/openMergeDialog");
const { CommentOnPullRequest, ReviewPullRequest } = await import("@/components/pr/openPrTextDialogs");

/**
 * The palette's Merge Pull Request…, Review Pull Request… and Comment on Pull Request…
 * (stores/prPick.ts, lib/pr/palettePick.ts): Go to Pull Request as a pick of the open pull
 * requests (comment's: any the list has), in groups, with those that cannot be merged or reviewed
 * now dimmed and the reason, whose pick opens the dialog.
 */

const rows = () => screen.queryAllByTestId("goto-row");
const keys = () => rows().map((r) => r.dataset.key);
const row = (key: string) => rows().find((r) => r.dataset.key === key) as HTMLElement;
const meta = (key: string) => within(row(key)).getByTestId("goto-row-meta").textContent.replaceAll("\u00a0", " ");
const dimmed = (key: string) => row(key).querySelector("[data-dimmed]") !== null;
const groups = () => screen.queryAllByTestId("goto-group").map((g) => g.textContent);
const CF = "alexwaumann/code-foundry";

async function settle(n = 3) {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function open(pick: () => void) {
  render(<CommandPalette />);
  act(pick);
  await settle();
}

beforeEach(() => {
  resetDaemon();
  seedWorld();
  seedPrWorld();
  openedPr.length = 0;
});
afterEach(() => {
  act(() => {
    useUiStore.getState().closePalette();
  });
  cleanup();
});

/** s-1 in front, linking #145 (a draft of the viewer's) and #138 (merged). */
function inThread() {
  const link = (number: number) => ({ slug: CF, number, url: `https://github.com/${CF}/pull/${String(number)}`, linkedAt: 0, role: "none" as const, reviewHeadSha: "", reviewedAt: null });
  act(() => {
    useThreadsStore.setState((s) => {
      const t = s.byId["s-1"];
      if (!t) throw new Error("the world has no s-1");
      return { byId: { ...s.byId, "s-1": { ...t, linkedPullRequests: [link(145), link(138)] } } };
    });
    useUiStore.getState().select({ kind: "thread", id: "s-1" });
  });
}

describe("Merge Pull Request…", () => {
  it("says what the pick is for: this thread's, those ready to merge, then the other open ones; no merged or closed one", async () => {
    inThread();
    await open(pickToMerge);
    expect(screen.getByTestId("goto-pick").textContent).toBe("Merge a pull request");
    expect(groups()).toEqual(["This thread's", "Ready to merge", "Other open pull requests"]);
    expect(keys().slice(0, 3)).toEqual([`${CF}#145`, `${CF}#142`, "alexwaumann/ghostty-playground#16"]);
    // #138 is merged (the thread's too) and #131 closed: neither dialog could do a thing with them.
    expect(keys()).not.toContain(`${CF}#138`);
    expect(keys()).not.toContain(`${CF}#131`);
    expect(rows().length).toBeGreaterThan(5);
  });

  it("dims what cannot be merged now with what blocks it, in place of its status", async () => {
    await open(pickToMerge);
    expect(groups()).toEqual(["Ready to merge", "Other open pull requests"]);
    expect([dimmed(`${CF}#142`), dimmed(`${CF}#145`), dimmed(`${CF}#149`)]).toEqual([false, true, true]);
    // The draft's status is its failing checks; what blocks the merge is that it is a draft.
    expect(meta(`${CF}#145`)).toBe("code-foundry · Draft");
    // Blocked by its failing checks, which its status says already: said once.
    expect(meta("other-org/lib#81")).toBe("lib · CI failing");
    // Asked for the viewer's review, and blocked waiting on it: the merge's reason alone.
    expect(meta(`${CF}#139`)).toBe("code-foundry · Awaiting review · 1");
    // Not dimmed: its status as on any other page.
    expect(meta(`${CF}#142`)).toBe("code-foundry · Ready to merge");
    expect(dimmed("other-org/lib#81")).toBe(true);
  });

  it("opens the merge dialog for the one picked, a dimmed one too", async () => {
    await open(pickToMerge);
    fireEvent.click(row(`${CF}#145`));
    expect(useUiStore.getState().palette.open).toBe(false);
    expect(useGotoPickStore.getState().pick).toBeNull();
    const merge = openedDialogs.getState().find((e) => e.open && e.definition === (MergePullRequest as unknown));
    expect(merge?.props).toMatchObject({ pr: { slug: CF, number: 145 }, asked: null });
    expect(openedPr).toEqual([]);
  });

  it("says when no open pull request matches", async () => {
    await open(pickToMerge);
    fireEvent.change(screen.getByTestId("goto-input"), { target: { value: "nothing like this" } });
    expect(screen.getByText("No open pull requests match.")).toBeTruthy();
  });
});

describe("Review Pull Request…", () => {
  it("those that wait for the viewer's review, this thread's, then the other open ones; the viewer's own dimmed", async () => {
    inThread();
    await open(pickToReview);
    expect(screen.getByTestId("goto-pick").textContent).toBe("Review a pull request");
    expect(groups()).toEqual(["Waiting for your review", "This thread's", "Other open pull requests"]);
    expect(keys().slice(0, 4)).toEqual([`${CF}#139`, "alexwaumann/ghostty-playground#14", "other-org/lib#77", `${CF}#145`]);
    expect(keys()).not.toContain(`${CF}#138`);
    expect(meta(`${CF}#145`)).toBe("code-foundry · Yours: comment only");
    expect(meta(`${CF}#139`)).toBe("code-foundry · Review requested");
    expect([dimmed(`${CF}#145`), dimmed(`${CF}#142`), dimmed(`${CF}#139`), dimmed(`${CF}#149`)]).toEqual([true, true, false, false]);
  });

  it("opens the review dialog for the one picked", async () => {
    await open(pickToReview);
    fireEvent.click(row(`${CF}#139`));
    expect(useUiStore.getState().palette.open).toBe(false);
    const review = openedDialogs.getState().find((e) => e.open && e.definition === (ReviewPullRequest as unknown));
    expect(review?.props).toMatchObject({ pr: { slug: CF, number: 139 }, asked: null });
  });
});

describe("Comment on Pull Request…", () => {
  it("this thread's, merged too, the other open ones, then the merged and closed ones the list has; none dimmed", async () => {
    inThread();
    await open(pickToComment);
    expect(screen.getByTestId("goto-pick").textContent).toBe("Comment on a pull request");
    expect(groups()).toEqual(["This thread's", "Other open pull requests", "Merged and closed"]);
    expect(keys().slice(0, 2).sort()).toEqual([`${CF}#138`, `${CF}#145`]);
    expect(rows().filter((r) => r.querySelector("[data-dimmed]") !== null)).toEqual([]);
  });

  it("opens the comment dialog for the one picked, a merged one too", async () => {
    inThread();
    await open(pickToComment);
    fireEvent.click(row(`${CF}#138`));
    expect(useUiStore.getState().palette.open).toBe(false);
    const comment = openedDialogs.getState().find((e) => e.open && e.definition === (CommentOnPullRequest as unknown));
    expect(comment?.props).toMatchObject({ pr: { slug: CF, number: 138 }, asked: null });
  });
});
