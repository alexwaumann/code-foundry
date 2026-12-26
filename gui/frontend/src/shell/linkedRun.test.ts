import { expect, it, vi } from "vitest";
import type { ThreadSurfaceItem } from "./linked";

const pressComparison = vi.hoisted(() => vi.fn());
vi.mock("@/stores/diffPrefetch", () => ({ pressComparison }));
const { pressLinked } = await import("./linkedRun");

const diff = (openTab = ""): ThreadSurfaceItem => ({ kind: "diff", key: "k", label: "Diff", projectId: "p1", path: "/w/app", root: "", openTab });

// A press on a thread's diff in its Open ▸ or "+" menu compares the checkout for that thread's tab.
it("compares ahead the diff that a pick opens, and nothing else", () => {
  pressLinked("s-1", diff());
  pressLinked("s-1", diff("tab-1"));
  pressLinked("s-1", { kind: "pullrequest", key: "o/r#1", label: "PR #1", slug: "o/r", number: 1, openTab: "" });
  pressLinked("s-1", { kind: "terminal", key: "t", label: "Terminal", tabId: "t-1", openTab: "t-1" });
  expect(pressComparison.mock.calls).toEqual([[{ project: "p1", worktree: "/w/app" }, "thread:s-1"]]);
});
