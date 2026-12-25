import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { layoutOf, pane, seedLayout, space, tab } from "@/test/shellLayout";
import { resetLayout, useLayoutStore } from "@/stores/layout";
import { beginSpaceDrop, clearSpaceDropCue, landed, useSpaceDropCue } from "./spaceDropCue";

const home = space(null, "");
const target = space(pane("p", [tab("t", "prs")]), "p", { id: "review" });

beforeEach(async () => {
  const layout = layoutOf([home, target], 5);
  await seedLayout({ ...layout, threads: ["a", "b"].map((threadId) => ({
    threadId, spaceId: "review", quick: null, remembered: [], rememberedPaneId: "", info: null,
  })) });
});

afterEach(() => {
  cleanup();
  clearSpaceDropCue();
  resetLayout();
  vi.useRealTimers();
});

it("checks every target in the committed layout, including a whole group", () => {
  const s = useLayoutStore.getState();
  const moved = (name: string, args: Record<string, string>, rev = 5) => landed(s, { name, args: { space: "review", ...args } }, rev);
  expect(moved("tab.move", { tab: "t" })).toBe(true);
  expect(moved("pane.move", { pane: "p" })).toBe(true);
  expect(moved("thread.space.move", { thread: "a" })).toBe(true);
  expect(moved("thread.space.move", { thread: "a,b" })).toBe(true);
  expect(moved("thread.space.move", { thread: "a,b,c" })).toBe(false);
  expect(moved("pane.move", { pane: "p" }, 6)).toBe(false);
  expect(moved("tab.move", { tab: "t" }, 0)).toBe(false);
  expect(moved("tab.move", { tab: "gone" })).toBe(false);
  expect(moved("pane.move", { pane: "p", space: "gone" })).toBe(false);
});

it("only the latest drop can turn the pending outline into a short acknowledgement", () => {
  vi.useFakeTimers();
  const { result } = renderHook(() => useSpaceDropCue("review"));
  let finish: (ok: boolean) => void = vi.fn();
  act(() => {
    const old = beginSpaceDrop("review");
    finish = beginSpaceDrop("review");
    old(true);
  });
  expect(result.current).toBe("pending");
  act(() => { finish(true); });
  expect(result.current).toBe("received");
  act(() => { vi.advanceTimersByTime(350); });
  expect(result.current).toBeNull();
});

it("cancels on refusal, Escape, removal or leaving the original space", async () => {
  const { result } = renderHook(() => useSpaceDropCue("review"));
  act(() => { beginSpaceDrop("review")(false); });
  expect(result.current).toBeNull();
  act(() => {
    const finish = beginSpaceDrop("review");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    finish(true);
  });
  expect(result.current).toBeNull();
  await act(async () => {
    const finish = beginSpaceDrop("review");
    await seedLayout(layoutOf([home], 6));
    finish(true);
  });
  expect(result.current).toBeNull();
  await act(async () => {
    await seedLayout(layoutOf([home, target], 7));
    beginSpaceDrop("review")(true);
    await seedLayout({ ...layoutOf([home, target], 8), currentSpaceId: "review" });
  });
  expect(result.current).toBeNull();
});
