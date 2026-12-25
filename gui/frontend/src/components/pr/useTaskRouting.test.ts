import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PrWorkView, WorkPlaceView } from "@/api/prWork";
import { addThreads, seedWorld, thread } from "@/test/projectsWorld";
import { useThreadsStore } from "@/stores/threads";

/** The daemon's answers by thread, as usePrWork gives them. */
const work = vi.hoisted(() => ({ byThread: new Map<string, PrWorkView>(), asked: [] as (string | null)[] }));
vi.mock("@/stores/prWork", () => ({
  usePrWork: (_ref: unknown, thread: string | null) => {
    work.asked.push(thread);
    return work.byThread.get(thread ?? "") ?? null;
  },
}));

const { rowRouting, useTaskRouting, workThreads } = await import("./useTaskRouting");

const REF = { slug: "o/r", number: 7 };
const place = (threadId: string, o: { asks?: boolean; opens?: boolean } = {}): WorkPlaceView => ({ threadId, asks: o.asks ?? false, opens: o.opens ?? false });
const NEW = place("");

const W: PrWorkView = {
  fix: { goes: place("t-here", { asks: true }), places: [place("t-here", { asks: true }), place("t-old"), NEW] },
  review: { goes: place("t-review"), places: [place("t-review"), NEW] },
  reviewed: { threadId: "t-review", head: "c".repeat(40), current: false },
  clones: "",
};

describe("workThreads", () => {
  it("the threads the answer names, once each", () => {
    expect(workThreads(W)).toEqual(["t-here", "t-old", "t-review"]);
    expect(workThreads(null)).toEqual([]);
  });
});

describe("rowRouting", () => {
  it("names threads by their names, else by their ids", () => {
    const r = rowRouting(W, { "t-old": "Fix the race", "t-review": " " });
    expect(r.tasks.targets.map((t) => (t.kind === "other" ? t.name : t.kind))).toEqual(["this", "Fix the race", "new"]);
    expect(r.review).toMatchObject({ state: "changed", thread: { id: "t-review", name: "t-review" } });
  });
});

describe("useTaskRouting", () => {
  beforeEach(() => {
    seedWorld();
    work.byThread.clear();
    work.asked.length = 0;
    addThreads(thread("t-here", { name: "Here" }), thread("t-old", { name: "Old" }), thread("t-review", { name: "Review" }));
  });

  it("asks the daemon for the thread given, and has nothing before it answers", () => {
    const { result } = renderHook(() => useTaskRouting(REF, "t-here"));
    expect(work.asked).toContain("t-here");
    expect(result.current).toBeNull();
  });

  it("the daemon's answer, with the names that the threads have now", () => {
    work.byThread.set("t-here", W);
    const { result } = renderHook(() => useTaskRouting(REF, "t-here"));
    expect(result.current?.tasks.default).toEqual({ kind: "this", threadId: "t-here" });
    expect(result.current?.tasks.targets.map((t) => (t.kind === "other" ? t.name : t.kind))).toEqual(["this", "Old", "new"]);
    expect(result.current?.review.thread?.name).toBe("Review");
    act(() => {
      useThreadsStore.setState((s) => {
        const old = s.byId["t-old"];
        return old ? { byId: { ...s.byId, "t-old": { ...old, name: "Renamed" } } } : s;
      });
    });
    expect(result.current?.tasks.targets.map((t) => (t.kind === "other" ? t.name : t.kind))).toEqual(["this", "Renamed", "new"]);
  });
});
