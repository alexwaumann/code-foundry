import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ThreadSetupView } from "@/api/threads";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useThreadStore } from "@/stores/thread";
import { useThreadsStore } from "@/stores/threads";
import { thread } from "@/test/projectsWorld";
import { CF, fixStalePrBadge, publishThread } from "@/test/threadWorld";
import { ThreadContext } from "./context";
import { Timeline } from "./Timeline";

/** A setup that finished after a fetch long enough to show: the thread's summary alone gives it a row (its fold line). */
const DONE: ThreadSetupView = {
  phase: "done",
  startedAtMs: 1000,
  endedAtMs: 4000,
  steps: [{ kind: "fetch", projectId: "", projectName: "", ref: "origin/main", branch: "", status: "done", startedAtMs: 1000, endedAtMs: 4000, error: "", warning: "", refAtMs: null, existing: false }],
  error: "",
  background: true,
};

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  // jsdom lays nothing out: the list gets a viewport (the virtualizer reads its offset size), so it mounts the rows in it.
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.dataset.testid === "thread-timeline" ? 1000 : 0;
  });
  useThreadsStore.setState({ byId: { "s-r1": thread("s-r1", { state: "connected", status: "busy", setup: DONE }) }, order: ["s-r1"] });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useThreadStore.setState({ logs: {}, synced: {}, folds: {}, setupShown: {} });
  useThreadsStore.setState({ byId: {}, order: [] });
});

const rows = () => [...screen.getByRole("log").querySelectorAll<HTMLElement>("[data-index]")].map((r) => r.dataset.rowType);

it("has no rows until the thread's log arrives, then its first message is the first row, above the setup's", () => {
  render(
    <TooltipProvider>
      <ThreadContext.Provider value={{ threadId: "s-r1", cwd: CF }}>
        <Timeline threadId="s-r1" working strips={false} bottomInset={0} />
      </ThreadContext.Provider>
    </TooltipProvider>,
  );
  // The setup's fold and a live header, with nothing above them yet, would move down as the message arrives.
  expect(rows()).toEqual([]);
  act(() => {
    publishThread("s-r1", fixStalePrBadge("permission"));
  });
  expect(rows().slice(0, 2)).toEqual(["user", "setup"]);
});
