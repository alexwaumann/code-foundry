import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ArtifactView } from "@/api/artifacts";

/** The watch's values, pushed by a test; each open of the watch is counted. */
const watch = vi.hoisted(() => {
  let push: ((list: ArtifactView[]) => void) | null = null;
  const queued: ArtifactView[][] = [];
  return {
    opens: 0,
    send(list: ArtifactView[]) {
      if (push) push(list);
      else queued.push(list);
    },
    async *open(signal: AbortSignal): AsyncGenerator<ArtifactView[]> {
      watch.opens++;
      while (!signal.aborted) {
        const next = queued.shift() ?? (await new Promise<ArtifactView[] | null>((resolve) => {
          push = resolve;
          signal.addEventListener("abort", () => { resolve(null); }, { once: true });
        }));
        push = null;
        if (next) yield next;
      }
    },
  };
});
const getArtifact = vi.hoisted(() => vi.fn<(id: string) => Promise<ArtifactView | null>>());

vi.mock("@/api/artifacts", () => ({ watchArtifacts: (signal: AbortSignal) => watch.open(signal), getArtifact }));

const { useArtifact, useArtifacts, useArtifactsStore } = await import("./artifacts");

const art = (id: string, title = id): ArtifactView => ({ id, kind: "page", title, files: [`/a/${id}.html`], threadIds: [], saved: false, updatedAtMs: 0 });

afterEach(() => {
  getArtifact.mockReset();
});

describe("artifacts", () => {
  it("one watch for everything that shows them, and its later values reach the card", async () => {
    const opens = watch.opens;
    const card = renderHook(() => useArtifacts(true));
    const tag = renderHook(() => useArtifact("a-1"));
    act(() => { watch.send([art("a-1", "Usage")]); });
    await vi.waitFor(() => { expect(card.result.current.map((a) => a.title)).toEqual(["Usage"]); });
    expect(tag.result.current?.title).toBe("Usage");
    expect(watch.opens - opens).toBe(1);

    // Made since, and renamed: the card offers the list as it is now, though a tag held the watch.
    act(() => { watch.send([art("a-2", "New"), art("a-1", "Usage, renamed")]); });
    await vi.waitFor(() => { expect(card.result.current.map((a) => a.title)).toEqual(["New", "Usage, renamed"]); });
    expect(tag.result.current?.title).toBe("Usage, renamed");
    card.unmount();
    tag.unmount();
    await vi.waitFor(() => { expect(useArtifactsStore.getState().list).toBeNull(); });
  });

  it("a tag past the list's newest is read by its id, and is not found only when the daemon says so", async () => {
    getArtifact.mockImplementation((id) => Promise.resolve(id === "a-old" ? art("a-old", "Old one") : null));
    const old = renderHook(() => useArtifact("a-old"));
    const gone = renderHook(() => useArtifact("a-gone"));
    expect(old.result.current).toBeUndefined();
    act(() => { watch.send([art("a-1")]); });
    await vi.waitFor(() => { expect(old.result.current?.title).toBe("Old one"); });
    await vi.waitFor(() => { expect(gone.result.current).toBeNull(); });
    expect(getArtifact.mock.calls.map(([id]) => id).sort()).toEqual(["a-gone", "a-old"]);

    // A read that fails says nothing either way.
    getArtifact.mockRejectedValue(new Error("unreachable"));
    const unsure = renderHook(() => useArtifact("a-unsure"));
    await vi.waitFor(() => { expect(getArtifact).toHaveBeenCalledWith("a-unsure"); });
    expect(unsure.result.current).toBeUndefined();
    old.unmount();
    gone.unmount();
    unsure.unmount();
  });
});
