import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionRunFinishedView } from "@/api/actions";
import type { InvokeResultView } from "@/api/command";

const notify = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notify", () => ({ notify, notifyProgress: vi.fn(), dismissNotice: vi.fn() }));
const runCommandForResult = vi.hoisted(() => vi.fn<(...a: unknown[]) => Promise<InvokeResultView | null>>());
vi.mock("./commands", async (orig) => ({ ...(await orig<typeof import("./commands")>()), runCommandForResult, refreshCommands: vi.fn(() => Promise.resolve()) }));
const invokeCommand = vi.hoisted(() => vi.fn(() => Promise.resolve({ message: "", resultJson: "" })));
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), invokeCommand }));
const focusTerminalTab = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const closeTerminal = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const showTerminal = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
vi.mock("@/shell/terminalActions", async (orig) => ({ ...(await orig<typeof import("@/shell/terminalActions")>()), focusTerminalTab, closeTerminal, showTerminal }));
// The run's output dialog, which ActionRunDialog.test.tsx opens through the app's outlet.
const openActionRunOutput = vi.hoisted(() => vi.fn());
vi.mock("@/components/actions/openActionDialog", async (orig) => ({ ...(await orig<typeof import("@/components/actions/openActionDialog")>()), openActionRunOutput }));

const { onActionRunFinished, openFailedRun, ownerOfTerminal, rerunAction, stopActionRun } = await import("./actionActions");
const { useActionsStore } = await import("./actions");
const { useActionStopsStore } = await import("./actionStops");
const { useTerminalsStore } = await import("./terminals");
const { useThreadsStore } = await import("./threads");
const { useUiStore } = await import("./ui");

const finished = (o: Partial<ActionRunFinishedView>): ActionRunFinishedView => ({
  runId: "r-1",
  actionId: "a-1",
  actionName: "Install deps",
  projectId: "repo-cf",
  threadId: "s-1",
  exitCode: 1,
  mode: "background",
  trigger: "worktree-create",
  terminalId: "",
  ...o,
});

beforeEach(() => {
  runCommandForResult.mockReset();
  useThreadsStore.setState({ byId: {}, order: [] });
  runCommandForResult.mockResolvedValue({ message: "", resultJson: '{"id":"r-9","terminalId":"t-9"}' });
  useActionsStore.setState({ byId: { "a-1": { id: "a-1", projectId: "repo-cf", name: "Test", command: "go test", icon: "test", inTerminal: true, onWorktreeCreate: false, position: 0 } }, byProject: { "repo-cf": ["a-1"] }, runs: {} });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("onActionRunFinished", () => {
  it.each([
    ["a failed setup run toasts", finished({}), true],
    ["a setup run that passed is quiet", finished({ exitCode: 0 }), false],
    ["a user's failed run is quiet (its tab shows it)", finished({ trigger: "user" }), false],
  ])("%s", (_n, f, toasts) => {
    onActionRunFinished(f);
    expect(notify).toHaveBeenCalledTimes(toasts ? 1 : 0);
    if (toasts) expect(notify).toHaveBeenCalledWith(expect.objectContaining({ level: "error", id: "action-run-r-1", title: "Setup action failed", description: "Install deps exited with code 1.", sticky: true }));
  });
});

describe("openFailedRun", () => {
  it("a background run: selects the thread and shows the output", () => {
    useThreadsStore.setState({ byId: { "s-1": { id: "s-1" } as never }, order: ["s-1"] });
    openFailedRun(finished({}));
    expect(useUiStore.getState().selection).toEqual({ kind: "thread", id: "s-1" });
    expect(openActionRunOutput).toHaveBeenCalledExactlyOnceWith("r-1", "Install deps");
    useUiStore.getState().select({ kind: "view", name: "projects" });
  });

  it("a terminal run: its tab (terminal.open), the keyboard in it", () => {
    useTerminalsStore.setState({ byId: { "t-1": { id: "t-1", labels: { kind: "action" } } as never }, order: ["t-1"] });
    openFailedRun(finished({ terminalId: "t-1" }));
    expect(showTerminal).toHaveBeenCalledWith("t-1");
    expect(openActionRunOutput).not.toHaveBeenCalled();
  });

  it("a terminal run whose terminal is gone: the captured output", () => {
    useTerminalsStore.setState({ byId: {}, order: [] });
    openFailedRun(finished({ terminalId: "t-gone" }));
    expect(showTerminal).not.toHaveBeenCalled();
    expect(openActionRunOutput).toHaveBeenCalledExactlyOnceWith("r-1", "Install deps");
  });
});

describe("ownerOfTerminal", () => {
  it.each([
    ["a thread's", { kind: "action", thread: "s-1", project: "r", worktree: "/w" }, { kind: "thread", threadId: "s-1" }],
    ["a worktree's", { kind: "action", project: "r", worktree: "/w" }, { kind: "worktree", projectId: "r", path: "/w" }],
    ["neither", { kind: "action" }, null],
  ])("%s", (_n, labels, want) => {
    expect(ownerOfTerminal(labels)).toEqual(want);
  });
});

describe("runs", () => {
  it("rerunAction: a run that fails keeps the old tab", async () => {
    useTerminalsStore.setState({ byId: { "t-1": { id: "t-1", labels: { kind: "action", thread: "s-1", action: "a-1" } } as never }, order: ["t-1"] });
    runCommandForResult.mockResolvedValueOnce(null);
    await expect(rerunAction("t-1")).resolves.toBeNull();
    expect(closeTerminal).not.toHaveBeenCalled();
  });

  it("rerunAction: a second Rerun of the same tab while one is in flight runs nothing", async () => {
    useTerminalsStore.setState({ byId: { "t-1": { id: "t-1", labels: { kind: "action", thread: "s-1", action: "a-1" } } as never }, order: ["t-1"] });
    const first = rerunAction("t-1");
    await expect(rerunAction("t-1")).resolves.toBeNull();
    await expect(first).resolves.toBe("t-9");
    expect(runCommandForResult).toHaveBeenCalledTimes(1);
    expect(closeTerminal).toHaveBeenCalledTimes(1);
    // Done: the tab (were it still there) could rerun again.
    await expect(rerunAction("t-1")).resolves.toBe("t-9");
  });

  it("stopActionRun marks the terminal stopping before the stop returns", async () => {
    useActionStopsStore.setState({ byId: {} });
    useTerminalsStore.setState({ byId: { "t-2": { id: "t-2", state: "running", labels: { kind: "action", "action.run": "r-2" } } as never }, order: ["t-2"] });
    let release = () => {};
    invokeCommand.mockImplementationOnce(
      () =>
        new Promise((r) => {
          release = () => {
            r({ message: "", resultJson: "" });
          };
        }),
    );
    const done = stopActionRun("t-2");
    expect(useActionStopsStore.getState().byId).toHaveProperty("t-2");
    release();
    await done;
    expect(useActionStopsStore.getState().byId).toHaveProperty("t-2");
  });

  it("a stop that fails on a running terminal goes back to Running (and toasts)", async () => {
    useActionStopsStore.setState({ byId: {} });
    useTerminalsStore.setState({ byId: { "t-3": { id: "t-3", state: "running", labels: { kind: "action", "action.run": "r-3" } } as never }, order: ["t-3"] });
    invokeCommand.mockImplementationOnce(() => Promise.reject(new Error("boom")));
    await stopActionRun("t-3");
    expect(useActionStopsStore.getState().byId).not.toHaveProperty("t-3");
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ level: "error" }));
  });
});
