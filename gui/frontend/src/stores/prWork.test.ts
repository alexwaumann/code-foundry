import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PrWorkView } from "@/api/prWork";

/** The watches of pr.get's work, by "slug#n thread": a test pushes their values and sees them open and close. */
const watch = vi.hoisted(() => {
  const pushes = new Map<string, (w: PrWorkView | null) => void>();
  const queued = new Map<string, PrWorkView[]>();
  const open = new Map<string, number>();
  return {
    opens: [] as string[],
    open,
    send(key: string, w: PrWorkView) {
      const push = pushes.get(key);
      if (push) push(w);
      else queued.set(key, [...(queued.get(key) ?? []), w]);
    },
    async *watch(ref: { slug: string; number: number }, thread: string, signal: AbortSignal): AsyncGenerator<PrWorkView> {
      const key = `${ref.slug}#${String(ref.number)} ${thread}`;
      watch.opens.push(key);
      open.set(key, (open.get(key) ?? 0) + 1);
      try {
        while (!signal.aborted) {
          const next = queued.get(key)?.shift() ?? (await new Promise<PrWorkView | null>((resolve) => {
            pushes.set(key, resolve);
            signal.addEventListener("abort", () => { resolve(null); }, { once: true });
          }));
          pushes.delete(key);
          if (next) yield next;
        }
      } finally {
        open.set(key, (open.get(key) ?? 1) - 1);
      }
    },
  };
});

vi.mock("@/api/prWork", () => ({ watchPrWork: (ref: { slug: string; number: number }, thread: string, signal: AbortSignal) => watch.watch(ref, thread, signal) }));

const { usePrWork, usePrWorkStore } = await import("./prWork");

const REF = { slug: "o/r", number: 7 };
/** Work whose fix goes to thread ("" for a new one). */
const goes = (thread: string): PrWorkView => {
  const place = { threadId: thread, asks: thread !== "", opens: false };
  return { fix: { goes: place, places: [place] }, review: { goes: place, places: [place] }, reviewed: null, clones: "" };
};

describe("usePrWork", () => {
  it("one watch per pull request and thread, whatever shows it", async () => {
    const a = renderHook(() => usePrWork(REF, "s-a"));
    const b = renderHook(() => usePrWork(REF, "s-a"));
    expect(a.result.current).toBeNull();
    act(() => { watch.send("o/r#7 s-a", goes("s-a")); });
    await vi.waitFor(() => { expect(a.result.current?.fix.goes.threadId).toBe("s-a"); });
    expect(b.result.current?.fix.goes.threadId).toBe("s-a");
    expect(watch.open.get("o/r#7 s-a")).toBe(1);
    a.unmount();
    b.unmount();
    await vi.waitFor(() => { expect(watch.open.get("o/r#7 s-a")).toBe(0); });
    // Nothing shows the pull request: no answer is kept for it.
    expect(usePrWorkStore.getState()).toEqual({ byKey: {}, last: {} });
  });

  it("keeps the last answer while the one for another thread loads", async () => {
    const { result, rerender, unmount } = renderHook<PrWorkView | null, { thread: string | null }>(({ thread }) => usePrWork(REF, thread), { initialProps: { thread: "s-a" } });
    act(() => { watch.send("o/r#7 s-a", goes("s-a")); });
    await vi.waitFor(() => { expect(result.current?.fix.goes.threadId).toBe("s-a"); });
    rerender({ thread: null });
    // No answer for no thread yet: the button keeps what it showed.
    expect(result.current?.fix.goes.threadId).toBe("s-a");
    await vi.waitFor(() => { expect(watch.open.get("o/r#7 s-a")).toBe(0); });
    expect(watch.open.get("o/r#7 ")).toBe(1);
    act(() => { watch.send("o/r#7 ", goes("")); });
    await vi.waitFor(() => { expect(result.current?.fix.goes.threadId).toBe(""); });
    unmount();
  });

  it("with exact, waits for the answer for its own thread", async () => {
    const shown = renderHook(() => usePrWork(REF, "s-a"));
    act(() => { watch.send("o/r#7 s-a", goes("s-a")); });
    await vi.waitFor(() => { expect(shown.result.current?.fix.goes.threadId).toBe("s-a"); });
    const { result, unmount } = renderHook(() => usePrWork(REF, "s-page", true));
    expect(result.current).toBeNull();
    act(() => { watch.send("o/r#7 s-page", goes("")); });
    await vi.waitFor(() => { expect(result.current?.fix.goes.threadId).toBe(""); });
    unmount();
    shown.unmount();
  });

  it("follows the daemon's later answers", async () => {
    const { result, unmount } = renderHook(() => usePrWork(REF, "s-b"));
    act(() => { watch.send("o/r#7 s-b", goes("")); });
    await vi.waitFor(() => { expect(result.current?.fix.goes.threadId).toBe(""); });
    // The thread linked the pull request since.
    act(() => { watch.send("o/r#7 s-b", goes("s-b")); });
    await vi.waitFor(() => { expect(result.current?.fix.goes.threadId).toBe("s-b"); });
    unmount();
  });
});
