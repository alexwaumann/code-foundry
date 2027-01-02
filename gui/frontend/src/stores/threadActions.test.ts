import { Code, ConnectError } from "@connectrpc/connect";
import { beforeEach, describe, expect, it, vi } from "vitest";

const commands = vi.hoisted(() => ({ runCommand: vi.fn(), runCommandForResult: vi.fn(), refreshCommands: vi.fn() }));
vi.mock("./commands", async (importOriginal) => ({ ...(await importOriginal<typeof import("./commands")>()), ...commands }));
vi.mock("./context", () => ({ getUiContext: (target: { id: string }) => ({ activeThreadId: target.id }) }));
const notify = vi.hoisted(() => vi.fn<(n: { level: string; title: string; description?: unknown }) => void>());
vi.mock("@/lib/notify", () => ({ notify, notifyProgress: vi.fn(), dismissNotice: vi.fn() }));
/** The levels notify was called with, in order. */
const levels = () => notify.mock.calls.map(([n]) => n.level);


const { archiveThread, renameThread, respondThread, setThreadEffort, setThreadModel, setThreadPermission, THREAD_COMMANDS } = await import("./threadActions");
const { useThreadStore } = await import("./thread");

type Opts = { expected?: (err: unknown) => boolean };

/** runCommandForResult failing with err: calls `expected` like the real one, then resolves null. */
function failWith(err: unknown) {
  commands.runCommandForResult.mockImplementationOnce((_name: string, _args: unknown, opts: Opts) => {
    if (!opts.expected?.(err)) notify({ level: "error", title: "Answer Thread Request failed" });
    return Promise.resolve(null);
  });
}

const answering = () => useThreadStore.getState().answering.s1 ?? {};

beforeEach(() => {
  vi.clearAllMocks();
  commands.runCommand.mockResolvedValue(true);
  useThreadStore.setState({ answering: {} });
});

describe("archiveThread", () => {
  it.each([
    ["archives", true, "true"],
    ["unarchives", false, "false"],
  ] as const)("%s in the thread's context", async (_, archived, arg) => {
    expect(await archiveThread("s3", archived)).toBe(true);
    expect(commands.runCommand).toHaveBeenCalledWith("thread.archive", { archived: arg }, { activeThreadId: "s3" }, {});
    expect(THREAD_COMMANDS.archive).toBe("thread.archive");
  });
});

describe("controls that show their own result", () => {
  it("renameThread (the row's name editor) runs inView: no success toast", async () => {
    await renameThread("s4", "New name");
    expect(commands.runCommand).toHaveBeenCalledWith(THREAD_COMMANDS.rename, expect.anything(), { activeThreadId: "s4" }, { inView: true });
  });

  it.each([
    ["setThreadModel", () => setThreadModel("s4", "opus")],
    ["setThreadPermission", () => setThreadPermission("s4", "auto")],
    ["setThreadEffort", () => setThreadEffort("s4", "high")],
  ] as const)("%s (the composer's picker) offers neither a success toast nor an Undo toast", async (_what, run) => {
    commands.runCommandForResult.mockResolvedValueOnce({ message: "", resultJson: "{}" });
    expect(await run()).toBe(true);
    expect(commands.runCommandForResult).toHaveBeenCalledWith(THREAD_COMMANDS.edit, expect.anything(), { ctx: { activeThreadId: "s4" }, inView: true, undoToast: false });
  });
});

describe("respondThread", () => {
  it("sends the decision, the answers as JSON and a trimmed reason; the prompt leaves", async () => {
    commands.runCommandForResult.mockResolvedValueOnce({ message: "", resultJson: "" });
    expect(await respondThread("s1", "r1", "deny", { message: "  not now " })).toBe(true);
    expect(commands.runCommandForResult).toHaveBeenCalledWith("thread.respond", { thread: "s1", request: "r1", decision: "deny", message: "not now" }, expect.objectContaining({ quiet: true }));
    commands.runCommandForResult.mockResolvedValueOnce({ message: "", resultJson: "" });
    await respondThread("s1", "r2", "allow", { answers: { "Which?": "A, B" } });
    expect(commands.runCommandForResult).toHaveBeenLastCalledWith("thread.respond", { thread: "s1", request: "r2", decision: "allow", answer: '{"Which?":"A, B"}' }, expect.anything());
    expect(answering()).toEqual({ r1: true, r2: true });
  });

  it("a failed answer brings the prompt back once and toasts the error", async () => {
    failWith(new ConnectError("the thread's process has ended", Code.FailedPrecondition));
    expect(await respondThread("s1", "r1", "allow")).toBe(false);
    expect(answering()).toEqual({});
    expect(levels()).toEqual(["error"]);
  });

  it("a request Claude withdrew stays gone with a plain notice, no error", async () => {
    failWith(new ConnectError("Claude withdrew request r1", Code.NotFound));
    expect(await respondThread("s1", "r1", "allow")).toBe(false);
    expect(answering()).toEqual({ r1: true });
    expect(levels()).toEqual(["info"]);
  });
});
