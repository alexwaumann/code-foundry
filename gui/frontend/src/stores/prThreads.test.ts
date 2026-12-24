import type { Notice } from "@/lib/notify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommand = vi.hoisted(() => vi.fn());
const listCommands = vi.hoisted(() => vi.fn(() => Promise.resolve([])));
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), invokeCommand, listCommands }));

const notify = vi.hoisted(() => vi.fn<(n: Notice) => void>());
const notifyProgress = vi.hoisted(() => vi.fn(() => "t1"));
const dismissNotice = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notify", () => ({ notify, notifyProgress, dismissNotice }));

const { FOCUS_GRACE_MS, PREPARING_TOAST_DELAY_MS, openStartedThread, prThreadArgs, startingKey, startPrThread, unlessSelected, usePrThreadsStore } = await import("./prThreads");
const { useUiStore } = await import("./ui");

const REF = { slug: "acme/repo", number: 12 };
const started = (id: string) => ({ message: `Started thread ${id} for PR #12`, resultJson: JSON.stringify({ threadId: id, sent: false, worktreePath: "/w" }) });

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

beforeEach(() => {
  // Fake throughout: a started thread's toast waits FOCUS_GRACE_MS on a timer and a
  // selection subscription, which afterEach ends so none outlives its test.
  vi.useFakeTimers();
  usePrThreadsStore.setState({ starting: {} });
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("prThreadArgs", () => {
  it.each([
    ["explain", "", { repo: "acme/repo", number: "12", kind: "explain" }],
    ["fix", "ignored", { repo: "acme/repo", number: "12", kind: "findings" }],
    ["ask", "  why the lock?\nand the retry  ", { repo: "acme/repo", number: "12", kind: "ask", text: "why the lock?\nand the retry" }],
    ["ask", "", { repo: "acme/repo", number: "12", kind: "ask", text: "" }],
  ] as const)("%s with %j", (kind, question, want) => {
    // No worktree, model or effort: the daemon reads the active worktree from the context
    // and the defaults from settings.
    expect(prThreadArgs(kind, REF, question)).toEqual(want);
  });
});

describe("startPrThread", () => {
  it.each([
    ["explain", "explain", "", {}],
    ["fix", "findings", "", {}],
    ["ask", "ask", "What does this change?", { text: "What does this change?" }],
  ] as const)("%s runs pr.task %s and resolves the new thread's id", async (kind, task, question, extra) => {
    useUiStore.setState({ selection: { kind: "view", name: "pullrequests" } });
    invokeCommand.mockResolvedValueOnce(started("s-9"));
    await expect(startPrThread(kind, REF, question)).resolves.toBe("s-9");
    // No FocusThread selected it within the grace: the toast with Open.
    vi.advanceTimersByTime(FOCUS_GRACE_MS);
    expect(invokeCommand).toHaveBeenCalledWith("pr.task", expect.anything(), { repo: "acme/repo", number: "12", kind: task, ...extra });
    expect(notify).toHaveBeenCalledTimes(1); // runCommandForResult's own toast is skipped
    const opts = notify.mock.calls[0]?.[0];
    expect(opts).toMatchObject({ level: "success", title: "Thread started", description: "Started thread s-9 for PR #12" });
    expect(opts?.action?.label).toBe("Open");
    expect(typeof opts?.action?.onClick).toBe("function");
    expect(usePrThreadsStore.getState().starting).toEqual({});
  });

  it("does not send a blank question", async () => {
    await expect(startPrThread("ask", REF, " \n ")).resolves.toBeNull();
    expect(invokeCommand).not.toHaveBeenCalled();
  });

  it("is busy while running, and a second run of the same command sends nothing", async () => {
    const d = deferred<ReturnType<typeof started>>();
    invokeCommand.mockReturnValueOnce(d.promise);
    const first = startPrThread("explain", REF);
    expect(usePrThreadsStore.getState().starting).toEqual({ [startingKey(REF, "explain")]: true });
    await expect(startPrThread("explain", REF)).resolves.toBeNull();
    expect(invokeCommand).toHaveBeenCalledTimes(1);
    d.resolve(started("s-1"));
    await expect(first).resolves.toBe("s-1");
    expect(usePrThreadsStore.getState().starting).toEqual({});
  });

  it("fix findings shows a preparing toast while it runs and dismisses it after sonner has added it", async () => {
    const d = deferred<ReturnType<typeof started>>();
    invokeCommand.mockReturnValueOnce(d.promise);
    const run = startPrThread("fix", REF);
    expect(notifyProgress).not.toHaveBeenCalled();
    vi.advanceTimersByTime(PREPARING_TOAST_DELAY_MS);
    expect(notifyProgress).toHaveBeenCalledWith({ title: "Preparing worktree for #12…" });
    d.resolve(started("s-2"));
    await run;
    // Deferred to a timeout queued after sonner's own add.
    expect(dismissNotice).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(dismissNotice).toHaveBeenCalledWith("t1");
  });

  it("a quick answer shows no preparing toast", async () => {
    invokeCommand.mockResolvedValueOnce(started("s-2"));
    await startPrThread("fix", REF);
    vi.runAllTimers();
    expect(notifyProgress).not.toHaveBeenCalled();
    expect(dismissNotice).not.toHaveBeenCalled();
  });

  it("explain shows no preparing toast", async () => {
    invokeCommand.mockResolvedValueOnce(started("s-3"));
    await startPrThread("explain", REF);
    expect(notifyProgress).not.toHaveBeenCalled();
  });

  it("a failure is toasted, resolves null and clears the busy flag", async () => {
    invokeCommand.mockRejectedValueOnce(new Error("#12 comes from a fork and no worktree of acme/repo has its head checked out"));
    await expect(startPrThread("fix", REF)).resolves.toBeNull();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]?.[0]).toEqual({ level: "error", title: "pr.task failed", description: "#12 comes from a fork and no worktree of acme/repo has its head checked out" });
    expect(usePrThreadsStore.getState().starting).toEqual({});
  });

  it("a result without a thread id still counts as started, with no Open action", async () => {
    invokeCommand.mockResolvedValueOnce({ message: "Started", resultJson: "" });
    await expect(startPrThread("explain", REF)).resolves.toBe("");
    expect(notify).toHaveBeenCalledWith({ level: "success", title: "Thread started", description: "Started" });
  });

  it("the toast's Open selects the new thread when no FocusThread moved the selection", async () => {
    useUiStore.setState({ selection: { kind: "view", name: "pullrequests" }, promptFocusSeq: 0 });
    invokeCommand.mockResolvedValueOnce(started("s-9"));
    await startPrThread("explain", REF);
    vi.advanceTimersByTime(FOCUS_GRACE_MS);
    notify.mock.calls[0]?.[0].action?.onClick();
    expect(useUiStore.getState().selection).toEqual({ kind: "thread", id: "s-9" });
    expect(useUiStore.getState().promptFocusSeq).toBe(1);
  });
});

describe("Thread started only when the new thread is not the selected one", () => {
  beforeEach(() => {
    useUiStore.setState({ selection: { kind: "view", name: "pullrequests" } });
  });

  it("FocusThread selected it before the answer: no toast", async () => {
    invokeCommand.mockImplementationOnce(() => {
      useUiStore.setState({ selection: { kind: "thread", id: "s-9" } });
      return Promise.resolve(started("s-9"));
    });
    await startPrThread("ask", REF, "Why?");
    vi.runAllTimers();
    expect(notify).not.toHaveBeenCalled();
  });

  it("FocusThread selects it after the answer, within the grace: no toast", async () => {
    invokeCommand.mockResolvedValueOnce(started("s-9"));
    await startPrThread("explain", REF);
    vi.advanceTimersByTime(FOCUS_GRACE_MS / 2);
    useUiStore.setState({ selection: { kind: "thread", id: "s-9" } });
    vi.runAllTimers();
    expect(notify).not.toHaveBeenCalled();
  });

  it("the selection moves elsewhere first: the toast at once", () => {
    const show = vi.fn();
    unlessSelected("s-9", show);
    useUiStore.setState({ selection: { kind: "thread", id: "s-1" } });
    expect(show).toHaveBeenCalledTimes(1);
    vi.runAllTimers();
    expect(show).toHaveBeenCalledTimes(1);
  });

  it("nothing selects it: the toast once the grace is over", () => {
    const show = vi.fn();
    unlessSelected("s-9", show);
    vi.advanceTimersByTime(FOCUS_GRACE_MS - 1);
    expect(show).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(show).toHaveBeenCalledTimes(1);
  });
});

describe("openStartedThread", () => {
  it.each([
    ["the Pull Requests page", { kind: "view", name: "pullrequests" }, 1],
    ["another thread", { kind: "thread", id: "s-1" }, 1],
    // FocusThread got there first: nothing changes (no second prompt focus).
    ["the new thread", { kind: "thread", id: "s-9" }, 0],
  ] as const)("from %s", (_, selection, focusSeq) => {
    useUiStore.setState({ selection, promptFocusSeq: 0 });
    openStartedThread("s-9");
    expect(useUiStore.getState().selection).toEqual({ kind: "thread", id: "s-9" });
    expect(useUiStore.getState().promptFocusSeq).toBe(focusSeq);
  });
});
