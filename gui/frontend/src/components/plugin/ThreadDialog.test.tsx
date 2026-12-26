import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CONFIRM_ARM_MS } from "@/components/confirm/useArmed";
import { useThreadPrompt, type ThreadRequest } from "./useThreadPrompt";
import type { ThreadOutcome } from "./pageAction";

const services = vi.hoisted(() => {
  const fresh = { kind: "new", threadId: null, clones: "" };
  // A fix goes to a new thread, listed after the other thread that links the pull request.
  const tasks: { default: object; targets: object[] } = { default: fresh, targets: [{ kind: "other", threadId: "old", name: "Fix resize race" }, fresh] };
  return {
    start: vi.fn(), link: vi.fn(), task: vi.fn(), open: vi.fn(), ids: ["old", "new"], asked: [] as (string | null)[],
    review: { state: "current", thread: { id: "old", name: "Current review" },
      default: { kind: "open", threadId: "old", name: "Current review" },
      targets: [{ kind: "open", threadId: "old", name: "Current review" }, fresh] },
    tasks,
    /** False: the daemon has not answered for the dialog's thread yet. */
    answered: true,
  };
});
vi.mock("@/stores/prThreads", () => ({ startPrThread: services.start }));
vi.mock("@/stores/prPanel", () => ({ linkPullRequestToThread: services.link }));
vi.mock("@/stores/prTasks", () => ({ runPrTask: services.task }));
vi.mock("@/stores/openThread", () => ({ openThread: services.open }));
vi.mock("@/stores/gh", () => ({ pullRequestDetailResource: {}, pullRequestKey: () => "org/repo#2", usePullRequestDetail: () => ({ pullRequest: { headSha: "abc", state: "open", author: "kai" }, viewerCanUpdate: true }), useViewerLogin: () => "aria" }));
vi.mock("@/stores/resource", () => ({ useResource: () => ({ data: {} }) }));
vi.mock("@/lib/pr/useTaskRouting", () => ({
  useTaskRouting: (_pr: unknown, thread: string | null, exact: boolean) => {
    services.asked.push(thread);
    if (!exact) throw new Error("the dialog chooses from its own thread's answer only");
    return services.answered ? { review: services.review, tasks: services.tasks } : null;
  },
}));
vi.mock("@/lib/pr/useReadiness", () => ({ useReadiness: () => ({ rows: [{ task: "review" }, { task: "checks" }] }) }));
vi.mock("@/lib/pr/useSpaceThreads", () => ({
  useSpaceThreads: () => services.ids, links: (_: unknown, id: string) => id === "old",
}));
vi.mock("@/stores/threads", () => ({
  useThreadsStore: (select: (s: unknown) => unknown) => select({ byId: { old: { name: "Linked" }, new: { name: "Another" } } }),
}));
const { default: ThreadDialog } = await import("./ThreadDialog");

const pr = { slug: "org/repo", number: 2 };
const ask = { caller: "Preview", pr, operation: "ask" } as const;
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function mount(intent: ThreadRequest["intent"], recheck = vi.fn(async () => {}), thread?: string) {
  const { result } = renderHook(useThreadPrompt);
  const controller = new AbortController();
  let answer!: Promise<ThreadOutcome>;
  act(() => { answer = result.current.prompt(intent, controller.signal, recheck); });
  const request = result.current.request;
  if (!request) throw new Error("Missing thread request");
  const ui = render(<ThreadDialog {...request} thread={thread} />);
  const arm = () => { act(() => { vi.advanceTimersByTime(CONFIRM_ARM_MS + 10); }); };
  function submit(label: string) {
    fireEvent.click(screen.getByRole("button", { name: label }));
  }
  return { answer, request, recheck, result, controller, arm, submit, ui };
}

it("only sends the user's own question once, after the guard and live grant check", async () => {
  services.start.mockResolvedValue("private thread");
  const { arm, submit, answer, recheck } = mount(ask);
  expect(document.activeElement?.tagName).toBe("TEXTAREA");
  submit("Ask in new thread");
  arm();
  submit("Ask in new thread");
  expect(recheck).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "  Is this tested? " } });
  await act(async () => {
    submit("Ask in new thread");
    submit("Ask in new thread");
    expect(await answer).toBe("done");
  });
  expect(recheck).toHaveBeenCalledOnce();
  expect(services.start).toHaveBeenCalledExactlyOnceWith("ask", pr, "Is this tested?");
});

it("requires a destination and invalidates a link when the tab closes during approval", async () => {
  const { request, arm, submit, answer, ui } = mount({ ...ask, operation: "link" });
  expect(screen.getByRole<HTMLInputElement>("radio", { name: /Linked/ }).disabled).toBe(true);
  fireEvent.click(screen.getByRole("radio", { name: "Another" }));
  arm();
  submit("Link thread");
  services.ids = ["old"];
  ui.rerender(<ThreadDialog {...request} />);
  await act(async () => { expect(await answer).toBe("failed"); });
  services.ids = ["old", "new"];
  expect(services.link).not.toHaveBeenCalled();
});

it("links only the chosen tab and keeps agent commands out of a manual link", async () => {
  services.link.mockResolvedValue(true);
  const { arm, answer, submit } = mount({ ...ask, operation: "link" });
  fireEvent.click(screen.getByRole("radio", { name: "Another" }));
  arm();
  await act(async () => {
    submit("Link thread");
    expect(await answer).toBe("done");
  });
  expect(services.link).toHaveBeenCalledExactlyOnceWith("new", pr);
  expect(services.task).not.toHaveBeenCalled();
  expect(services.start).not.toHaveBeenCalled();
});

it("opens a review on the current head without sending a second task", async () => {
  const { arm, submit, answer } = mount({ ...ask, operation: "task", kind: "review" });
  arm();
  await act(async () => {
    submit("Open thread");
    expect(await answer).toBe("done");
  });
  expect(services.open).toHaveBeenCalledExactlyOnceWith("old");
  expect(services.task).not.toHaveBeenCalled();
});

it("asks where a task goes for the page's own thread, and for none from a page of none", () => {
  services.asked.length = 0;
  mount({ ...ask, operation: "task", kind: "review" }, undefined, "s-page");
  expect(new Set(services.asked)).toEqual(new Set(["s-page"]));
  cleanup();
  services.asked.length = 0;
  mount({ ...ask, operation: "task", kind: "review" });
  expect(new Set(services.asked)).toEqual(new Set([null]));
});

it("opens a task with the place chosen that pr.get's work names, where the page's button says it goes", async () => {
  services.task.mockResolvedValue("new-id");
  const { arm, submit, answer } = mount({ ...ask, operation: "task", kind: "checks" });
  // Listed second, chosen: the daemon sends it to a new thread when nobody picks.
  expect(screen.getAllByRole("radio").map(r => r.closest("label")?.textContent)).toEqual(["In Fix resize race", "In a new thread"]);
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "In a new thread" }).checked).toBe(true);
  arm();
  await act(async () => {
    submit("Start thread");
    expect(await answer).toBe("done");
  });
  expect(services.task).toHaveBeenCalledExactlyOnceWith(pr, "checks", { kind: "new", threadId: null, clones: "" });
});

it("chooses the place once the daemon answers for the page's thread, and not again", () => {
  services.answered = false;
  const { request, ui } = mount({ ...ask, operation: "task", kind: "checks" }, undefined, "s-page");
  expect(screen.queryByRole("radio")).toBeNull();
  services.answered = true;
  ui.rerender(<ThreadDialog {...request} thread="s-page" />);
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "In a new thread" }).checked).toBe(true);
  // The place went (the daemon now sends to the other thread): nothing is chosen, not the new place.
  const tasks = services.tasks;
  services.tasks = { default: { kind: "other", threadId: "old", name: "Fix resize race" }, targets: [{ kind: "other", threadId: "old", name: "Fix resize race" }] };
  ui.rerender(<ThreadDialog {...request} thread="s-page" />);
  services.tasks = tasks;
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "In Fix resize race" }).checked).toBe(false);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send task" }).disabled).toBe(true);
});

it("sends a new review only after explicitly choosing it", async () => {
  services.task.mockResolvedValue("new-id");
  const { arm, submit, answer } = mount({ ...ask, operation: "task", kind: "review" });
  fireEvent.click(screen.getByRole("radio", { name: "New thread" }));
  arm();
  await act(async () => {
    submit("Start thread");
    expect(await answer).toBe("done");
  });
  expect(services.task).toHaveBeenCalledExactlyOnceWith(pr, "review", services.review.targets[1]);
  expect(services.open).not.toHaveBeenCalled();
});

it("does not dispatch a second chooser, a cancelled action or a detached approval", async () => {
  const { result, request, controller, answer, recheck } = mount(ask);
  expect(await result.current.prompt(ask, controller.signal, recheck)).toBe("cancelled");
  const run = vi.fn(() => Promise.resolve(true));
  act(() => {
    request.accept(run);
    controller.abort();
  });
  expect(await answer).toBe("cancelled");
  expect(result.current.request).toBeNull();
  expect(run).not.toHaveBeenCalled();
});

// The daemon's question has the only clock (runPageAct), and ends the chooser through its signal.
it("keeps no time of its own, and ends with its signal without sending or leaving the slot occupied", async () => {
  const { result, answer, recheck, controller } = mount(ask);
  act(() => { vi.advanceTimersByTime(3 * 60_000); });
  expect(result.current.request).not.toBeNull();
  act(() => { controller.abort(); });
  expect(await answer).toBe("cancelled");
  expect(result.current.request).toBeNull();
  expect(recheck).not.toHaveBeenCalled();
});

it("gives a pick's yes and what it runs their own time", async () => {
  services.start.mockResolvedValue("new-thread");
  let agreed!: () => void;
  const recheck = vi.fn(() => new Promise<void>(resolve => { agreed = resolve; }));
  const { arm, submit, answer } = mount(ask, recheck);
  arm();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Why this change?" } });
  act(() => { submit("Ask in new thread"); });
  expect(recheck).toHaveBeenCalledOnce();
  act(() => { vi.advanceTimersByTime(3 * 60_000); });
  await act(async () => {
    agreed();
    expect(await answer).toBe("done");
  });
  expect(services.start).toHaveBeenCalledOnce();
});

it("keeps the question after a failed dispatch and rechecks before retry", async () => {
  services.start.mockResolvedValueOnce(null).mockResolvedValueOnce("new-thread");
  const { arm, submit, answer, recheck } = mount(ask);
  arm();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Why this change?" } });
  await act(async () => { submit("Ask in new thread"); await Promise.resolve(); });
  expect(screen.getByRole("alert").textContent).toContain("Try again");
  expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("Why this change?");
  await act(async () => {
    submit("Ask in new thread");
    expect(await answer).toBe("done");
  });
  expect(recheck).toHaveBeenCalledTimes(2);
});
