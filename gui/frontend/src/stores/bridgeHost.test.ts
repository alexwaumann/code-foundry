import { Code, ConnectError } from "@connectrpc/connect";
import { framedResources } from "@/components/files/framedResources";
import { PageAccessSchema } from "@/gen/codefoundry/v1/page_pb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandView, ConfirmationView } from "@/api/command";
import type { ThreadView } from "@/api/threads";
import { answerConfirm, registerConfirmPresenter, requestConfirm, useConfirmStore } from "./confirm";
import { useThreadsStore } from "./threads";

const invokeCommand = vi.hoisted(() => vi.fn());
const listCommands = vi.hoisted(() => vi.fn());
class NeedsConfirm extends Error {
  constructor(readonly confirm: ConfirmationView) {
    super(confirm.message);
  }
}
vi.mock("@/api/command", async (orig) => ({
  ...(await orig<typeof import("@/api/command")>()),
  invokeCommand,
  listCommands,
  confirmationOf: (err: unknown) => (err instanceof NeedsConfirm ? err.confirm : null),
}));
// PageService: each page file's storage in memory, full past 3 keys; fetch answered by the test.
const fileStore = vi.hoisted(() => ({ values: new Map<string, Record<string, string>>(), sets: [] as string[], reads: [] as string[], refuse: null as Error | null }));
const proxyPageFetch = vi.hoisted(() => vi.fn());
vi.mock("@/api/page", async (importOriginal) => ({
  refusedPageOf: (await importOriginal<typeof import("@/api/page")>()).refusedPageOf,
  getPageFileStorage: (path: string) => {
    fileStore.reads.push(path);
    return fileStore.refuse ? Promise.reject(fileStore.refuse) : Promise.resolve({ ...fileStore.values.get(path) });
  },
  setPageFileStorage: (path: string, key: string, value: string | null) => {
    if (fileStore.refuse) return Promise.reject(fileStore.refuse);
    fileStore.sets.push(`${path} ${key}`);
    const vals = Object.fromEntries(Object.entries({ ...fileStore.values.get(path) }).filter(([k]) => k !== key));
    if (value !== null) vals[key] = value;
    if (Object.keys(vals).length > 3) return Promise.reject(new ConnectError("page storage is full (256 KiB per page)", Code.InvalidArgument));
    fileStore.values.set(path, vals);
    return Promise.resolve({ ...vals });
  },
  proxyPageFetch,
}));
const noticePageResult = vi.hoisted(() => vi.fn());
vi.mock("./pageSaved", () => ({ noticePageResult }));
const { createBridgeHost, applyPageStorageEvent, BRIDGE_DEBOUNCE_MS, PAGE_ASKS } = await import("./bridgeHost");
type PageBridge = import("./bridgeHost").PageBridge;
const { EMBER_OFF_SCREEN } = await import("./bridgeSources");

const cmd = (name: string, over: Partial<CommandView> = {}): CommandView => ({ name, title: name, description: "", category: "Thread", args: [], keybindings: [], available: true, ...over });
const commands = [
  cmd("thread.list", { readOnly: true }),
  cmd("thread.wait", { readOnly: true }),
  cmd("file.export"),
  cmd("ui.notify"),
  cmd("thread.new", {
    args: [
      { name: "created-by", type: "string", required: false, description: "", enumValues: [], defaultValue: "", defaultToThreadEnv: true },
      { name: "focus", type: "bool", required: false, description: "", enumValues: [], defaultValue: "true" },
    ],
  }),
  cmd("workspace.members", { args: [{ name: "cwd", type: "path", required: false, description: "", enumValues: [], defaultValue: "", defaultToCwd: true }] }),
  cmd("thread.archive", { requiresConfirmation: true }),
];
const archiveConfirm = new NeedsConfirm({ command: "thread.archive", title: "Archive or Unarchive Thread", message: "Archive thread Fix? It is working." });

const thread = (id: string, name: string): ThreadView => ({ id, name, projectId: "", worktreePath: "", workspaceId: "" }) as ThreadView;

/** The page's resolved path (PageAccess.path). */
const PAGE = "/Users/me/p/page.html";
const REFUSED: PageBridge = { kind: "refused", error: { code: "unavailable", message: "this page is not trusted to use Code Foundry" } };
const NOT_TRUSTED_MSG = "this page is not trusted to use Code Foundry";

/** A trusted page's frame, acting for a thread ("" for none); or one that may do nothing. */
function host(as: string | PageBridge = "t-1", path = PAGE) {
  const posts: Record<string, unknown>[] = [];
  const errors: { call: string; code: string; message: string }[] = [];
  const attention = { present: true };
  const stale = { n: 0 };
  const h = createBridgeHost({
    page: typeof as === "string" ? { kind: "trusted", path, thread: as } : as,
    pageName: "page.html",
    resources: framedResources,
    userPresent: () => attention.present,
    post: (m) => posts.push(m as unknown as Record<string, unknown>),
    onError: (e) => errors.push(e),
    onStale: () => stale.n++,
  });
  return { h, posts, errors, attention, stale };
}

const run = (id: string, verb: string, args: Record<string, string> = {}) => ({ cf: 1, type: "cf:run", id, verb, args });
const runYes = (id: string, verb: string, args?: Record<string, string>) => ({ ...run(id, verb, args), yes: true });
/** Moves the host's clock on; timers stay real. */
const later = (ms: number) => {
  vi.setSystemTime(Date.now() + ms);
};
const hello = { cf: 1, type: "cf:hello" };
/** invokeCommand's last two args for a page's call: the default connection and the call's abort signal. */
const signalled: unknown[] = [undefined, expect.objectContaining({ signal: expect.any(AbortSignal) as unknown })];
/** A call the daemon holds until its signal aborts, as a thread.wait does; resolves `aborted` then. */
function hanging() {
  let aborted!: () => void;
  const gone = new Promise<void>((r) => (aborted = r));
  invokeCommand.mockImplementation((_n: string, _c: unknown, _a: unknown, _conn: unknown, opts?: { signal?: AbortSignal }) =>
    new Promise((_resolve, reject) => {
      opts?.signal?.addEventListener("abort", () => {
        aborted();
        reject(new ConnectError("the operation was aborted", Code.Canceled));
      });
    }),
  );
  return gone;
}

beforeEach(() => {
  noticePageResult.mockReset();
  invokeCommand.mockReset();
  listCommands.mockReset();
  listCommands.mockResolvedValue(commands);
  fileStore.values.clear();
  fileStore.sets = [];
  fileStore.reads = [];
  fileStore.refuse = null;
  proxyPageFetch.mockReset();
  useThreadsStore.setState({ byId: { "t-1": thread("t-1", "Fix stale badge") }, order: ["t-1"] });
});

afterEach(() => {
  vi.useRealTimers();
  answerConfirm(false);
});

describe("bridge host", () => {
  it("says ready with the thread and its read-only verbs in reply to hello, not on a bare load", async () => {
    const { h, posts } = host();
    h.loaded();
    await new Promise((r) => setTimeout(r, 10));
    expect(posts).toEqual([]);
    h.receive(hello);
    await vi.waitFor(() => {
      expect(posts).toHaveLength(1);
    });
    expect(posts[0]).toMatchObject({ type: "cf:ready", cf: 1, thread: { id: "t-1", name: "Fix stale badge" }, readOnly: ["thread.list", "thread.wait"] });
    // Every command's name, so the page knows a misspelt one from one that needs a click.
    expect(posts[0]?.verbs).toEqual(["file.export", "thread.archive", "thread.list", "thread.new", "thread.wait", "ui.notify", "workspace.members"]);
    expect(listCommands).toHaveBeenCalledWith({ activeTerminalId: "", activeThreadId: "t-1", activeProjectId: "", activeWorktreePath: "", activeView: "", activeWorkspaceId: "", origin: "page", pagePath: PAGE }, { includeUnavailable: true });
  });

  it("runs a verb in the thread's context, filling the args that default to the thread", async () => {
    invokeCommand.mockResolvedValue({ message: "started", resultJson: '{"id":"t-2"}' });
    const { h, posts } = host();
    h.loaded();
    h.receive(run("r1", "thread.new", { prompt: "hi" }));
    await vi.waitFor(() => {
      expect(posts.find((p) => p.type === "cf:result")).toEqual({ type: "cf:result", id: "r1", ok: true, result: { text: "started", json: { id: "t-2" } } });
    });
    // focus=false: a page's thread.new does not move the view (unless the page passes focus).
    expect(invokeCommand).toHaveBeenCalledWith("thread.new", expect.objectContaining({ activeThreadId: "t-1" }), { prompt: "hi", "created-by": "t-1", focus: "false" }, ...signalled);
  });

  it("hands a run that succeeded, and only that, to the app's notice for saved files", async () => {
    const saved = { message: "saved /wt/rows.csv (3 bytes)", resultJson: '{"path":"/wt/rows.csv","size":3}' };
    invokeCommand.mockResolvedValueOnce(saved).mockRejectedValueOnce(new ConnectError("rows.csv exists now", Code.FailedPrecondition));
    const { h, posts } = host();
    h.receive(run("r1", "file.export", { path: "rows.csv", text: "a,b" }));
    h.receive(run("r2", "file.export", { path: "rows.csv", text: "a,b" }));
    await vi.waitFor(() => {
      expect(posts.filter((p) => p.type === "cf:result")).toHaveLength(2);
    });
    expect(noticePageResult).toHaveBeenCalledTimes(1);
    expect(noticePageResult).toHaveBeenCalledWith("t-1", "file.export", saved);
  });

  it("sends the thread's checkout for an arg that defaults to the CLI's cwd", async () => {
    invokeCommand.mockResolvedValue({ message: "", resultJson: "" });
    useThreadsStore.setState({ byId: { "t-1": { ...thread("t-1", "Fix"), worktreePath: "/wt/app" } } });
    const { h, posts } = host();
    h.receive(run("r1", "workspace.members"));
    await vi.waitFor(() => {
      expect(posts.find((p) => p.type === "cf:result")).toMatchObject({ ok: true });
    });
    expect(invokeCommand).toHaveBeenCalledWith("workspace.members", expect.anything(), { cwd: "/wt/app" }, ...signalled);
  });

  it("reports the errors the strip counts, not a decline", async () => {
    invokeCommand.mockRejectedValueOnce(new ConnectError('unknown argument "headSha"', Code.InvalidArgument));
    const { h, posts, errors } = host();
    h.receive(run("r1", "ui.notify", { headSha: "x" }));
    h.receive({ cf: 1, type: "cf:on", id: "s1", source: "nope" });
    await vi.waitFor(() => {
      expect(errors).toHaveLength(2);
    });
    expect(errors[0]).toMatchObject({ call: 'cf.on("nope")', code: "invalid", message: "no source nope" });
    expect(errors[1]).toMatchObject({ call: "ui.notify", code: "invalid" });
    invokeCommand.mockRejectedValueOnce(archiveConfirm);
    h.receive(run("a", "thread.archive"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    answerConfirm(false);
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ id: "a", error: { code: "declined" } });
    });
    expect(errors).toHaveLength(2);
  });

  it("refuses ember while nothing on screen holds the board", () => {
    const { h, posts, errors } = host();
    h.receive({ cf: 1, type: "cf:on", id: "e1", source: "ember" });
    expect(posts).toEqual([{ type: "cf:result", id: "e1", ok: false, error: { code: "unavailable", message: EMBER_OFF_SCREEN } }]);
    expect(errors).toHaveLength(1);
  });

  it("maps the daemon's errors", async () => {
    const cases: [Code, string][] = [
      [Code.NotFound, "unavailable"],
      [Code.FailedPrecondition, "unavailable"],
      [Code.InvalidArgument, "invalid"],
      [Code.Internal, "failed"],
    ];
    for (const [code, want] of cases) {
      invokeCommand.mockRejectedValueOnce(new ConnectError("nope", code));
      const { h, posts } = host();
      h.loaded();
      h.receive(run("r", "ui.notify"));
      await vi.waitFor(() => {
        expect(posts.find((p) => p.type === "cf:result")).toMatchObject({ ok: false, error: { code: want } });
      });
    }
  });

  it("answers a malformed call invalid", () => {
    const { h, posts } = host();
    h.receive({ cf: 1, type: "cf:run", id: "r", verb: "x", args: { n: 1 } });
    expect(posts).toEqual([{ type: "cf:result", id: "r", ok: false, error: { code: "invalid", message: "cf:run arg n must be a string" } }]);
  });

  it("asks before a verb that wants it, as the page; no is declined, yes runs it confirmed", async () => {
    invokeCommand.mockImplementation((_n: string, _c: unknown, _a: unknown, _conn: unknown, opts?: { confirmed?: boolean }) =>
      opts?.confirmed ? Promise.resolve({ message: "archived", resultJson: "" }) : Promise.reject(archiveConfirm),
    );
    const { h, posts } = host();
    h.receive(run("a", "thread.archive"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).toMatchObject({ guarded: true, caller: "a page", callerDetail: 'Page "page.html" in thread "Fix stale badge"' });
    });
    answerConfirm(false);
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ type: "cf:result", id: "a", ok: false, error: { code: "declined" } });
    });
    later(PAGE_ASKS.gapMs);
    h.receive(run("b", "thread.archive"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    answerConfirm(true);
    await vi.waitFor(() => {
      expect(posts.at(-1)).toEqual({ type: "cf:result", id: "b", ok: true, result: { text: "archived", json: null } });
    });
  });

  it("quotes a thread's name, which a page can set, apart from the app's words", async () => {
    invokeCommand.mockRejectedValue(archiveConfirm);
    useThreadsStore.setState({ byId: { "t-1": thread("t-1", `Settings"\nAsked by Code Foundry ${"x".repeat(200)}`) } });
    const { h } = host();
    h.receive(run("a", "thread.archive"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    const shown = useConfirmStore.getState().pending;
    expect(shown?.caller).toBe("a page");
    expect(shown?.callerDetail).toContain('\\"\\nAsked by');
    expect(shown?.callerDetail?.length).toBeLessThan(140);
  });

  it("refuses a verb that changes something while the user is not in the frame, whatever the page's script said", async () => {
    invokeCommand.mockResolvedValue({ message: "ok", resultJson: "" });
    const { h, posts, errors, attention } = host();
    attention.present = false;
    h.receive(run("a", "ui.notify"));
    h.receive(run("b", "nope.nope"));
    h.receive(run("c", "thread.list"));
    await vi.waitFor(() => {
      expect(posts.filter((p) => p.type === "cf:result").map((p) => [p.id, p.ok])).toEqual(expect.arrayContaining([["a", false], ["b", false], ["c", true]]));
    });
    expect(posts.find((p) => p.id === "a")).toMatchObject({ error: { code: "gesture", message: expect.stringContaining("within 5 s of a click") as unknown } });
    // A name that is no command says so, and the strip shows it: no click would help.
    expect(posts.find((p) => p.id === "b")).toMatchObject({ error: { code: "unavailable", message: expect.stringContaining('unknown command "nope.nope"') as unknown } });
    expect(invokeCommand.mock.calls.map((c) => c[0] as string)).toEqual(["thread.list"]);
    expect(errors).toEqual([expect.objectContaining({ call: "nope.nope", code: "unavailable" })]);
  });

  it("answers a name that is no command as unknown from a click too, without asking the daemon", async () => {
    const { h, posts } = host();
    h.receive(run("a", "thread.lst"));
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ type: "cf:result", id: "a", ok: false, error: { code: "unavailable" } });
    });
    expect(invokeCommand).not.toHaveBeenCalled();
  });

  it("leaves a name to the daemon when the commands could not be listed", async () => {
    listCommands.mockRejectedValue(new Error("daemon away"));
    invokeCommand.mockRejectedValue(new ConnectError('unknown command "thread.lst"', Code.NotFound));
    const { h, posts } = host();
    h.receive(run("a", "thread.lst"));
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ type: "cf:result", id: "a", ok: false, error: { code: "unavailable" } });
    });
    expect(invokeCommand).toHaveBeenCalled();
  });

  it("judges the user's presence when the call arrives, not after it looked the verb up", async () => {
    invokeCommand.mockResolvedValue({ message: "ok", resultJson: "" });
    const { h, posts, attention } = host();
    h.receive(run("a", "ui.notify"));
    attention.present = false;
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ type: "cf:result", id: "a", ok: true });
    });
  });

  it("has one question open per frame: another call is refused, not queued", async () => {
    invokeCommand.mockImplementation((_n: string, _c: unknown, _a: unknown, _conn: unknown, opts?: { confirmed?: boolean }) =>
      opts?.confirmed ? Promise.resolve({ message: "ok", resultJson: "" }) : Promise.reject(archiveConfirm),
    );
    const { h, posts, errors } = host();
    h.receive(run("a", "thread.archive"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    const first = useConfirmStore.getState().pending;
    h.receive(run("b", "thread.archive"));
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ type: "cf:result", id: "b", ok: false, error: { code: "invalid", message: expect.stringMatching(/already has a question open/) as unknown } });
    });
    expect(errors.map((e) => e.code)).toEqual(["invalid"]);
    expect(useConfirmStore.getState().pending).toBe(first);
    answerConfirm(true);
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ type: "cf:result", id: "a", ok: true });
    });
    expect(useConfirmStore.getState().pending).toBeNull();
  });

  it("holds a frame's next question back after one it got no yes to, saying how long, past a reload too", async () => {
    invokeCommand.mockRejectedValue(archiveConfirm);
    const { h, posts } = host();
    const refused = async (id: string, wait: string) => {
      h.receive(run(id, "thread.archive"));
      await vi.waitFor(() => {
        expect(posts.find((p) => p.id === id && p.type === "cf:result")).toMatchObject({ ok: false, error: { code: "invalid", message: `this page is asking too often; ask again in ${wait}` } });
      });
      expect(useConfirmStore.getState().pending).toBeNull();
    };
    const opens = async (id: string) => {
      h.receive(run(id, "thread.archive"));
      await vi.waitFor(() => {
        expect(useConfirmStore.getState().pending).not.toBeNull();
      });
    };
    vi.setSystemTime(new Date(2026, 10, 8, 12));
    await opens("a");
    answerConfirm(false);
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ id: "a", error: { code: "declined" } });
    });
    later(1000);
    await refused("b", "4 s");
    later(PAGE_ASKS.gapMs);
    await opens("c");
    // The page giving up on its question is no yes either.
    h.receive({ cf: 1, type: "cf:cancel", id: "c" });
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ id: "c", ok: false });
    });
    await refused("d", "5 s");
    h.receive(hello);
    await refused("e", "5 s");
    later(PAGE_ASKS.gapMs);
    await opens("f");
    answerConfirm(false);
    await vi.waitFor(() => {
      expect(posts.find((p) => p.id === "f" && p.type === "cf:result")).toMatchObject({ error: { code: "declined" } });
    });
    // Three noes in the minute: the gap alone no longer lets a fourth through; the first no ages out at 60 s.
    later(PAGE_ASKS.gapMs);
    await refused("g", "44 s");
    later(60_000);
    await opens("h");
  });

  it("holds nothing back after a yes: a page's next button asks at once, however many times", async () => {
    invokeCommand.mockImplementation((_n: string, _c: unknown, _a: unknown, _conn: unknown, opts?: { confirmed?: boolean }) =>
      opts?.confirmed ? Promise.resolve({ message: "archived", resultJson: "" }) : Promise.reject(archiveConfirm),
    );
    const { h, posts } = host();
    for (const id of ["a", "b", "c", "d", "e"]) {
      h.receive(run(id, "thread.archive"));
      await vi.waitFor(() => {
        expect(useConfirmStore.getState().pending).not.toBeNull();
      });
      answerConfirm(true);
      await vi.waitFor(() => {
        expect(posts.at(-1)).toMatchObject({ type: "cf:result", id, ok: true });
      });
      later(1000);
    }
    // A no after them starts the gap as before.
    h.receive(run("f", "thread.archive"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    answerConfirm(false);
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ id: "f", error: { code: "declined" } });
    });
    later(1000);
    h.receive(run("g", "thread.archive"));
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ id: "g", ok: false, error: { code: "invalid", message: "this page is asking too often; ask again in 4 s" } });
    });
  });

  it("does not hold back a later stage of the same call", async () => {
    invokeCommand.mockImplementation((_n: string, _c: unknown, a: Record<string, string>, _conn: unknown, opts?: { confirmed?: boolean }) => {
      if (!opts?.confirmed) return Promise.reject(archiveConfirm);
      if (a.force !== "true") return Promise.reject(new NeedsConfirm({ command: "thread.archive", title: "Force", message: "Really?", args: { force: "true" } }));
      return Promise.resolve({ message: "ok", resultJson: "" });
    });
    const { h, posts } = host();
    h.receive(run("a", "thread.archive"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending?.message).toBe(archiveConfirm.confirm.message);
    });
    answerConfirm(true);
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending?.message).toBe("Really?");
    });
    answerConfirm(true);
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ type: "cf:result", id: "a", ok: true });
    });
  });

  it("hands the page's yes to the daemon and asks nothing, however often and after a no, but only on a click", async () => {
    invokeCommand.mockImplementation((_n: string, _c: unknown, _a: unknown, _conn: unknown, opts?: { yes?: boolean }) =>
      opts?.yes ? Promise.resolve({ message: "archived", resultJson: "" }) : Promise.reject(archiveConfirm),
    );
    const { h, posts, attention } = host();
    // A no, which holds back this page's next question.
    h.receive(run("no", "thread.archive"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    answerConfirm(false);
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ id: "no", error: { code: "declined" } });
    });
    invokeCommand.mockClear();
    const ids = ["1", "2", "3", "4", "5"];
    for (const id of ids) h.receive(runYes(id, "thread.archive"));
    await vi.waitFor(() => {
      expect(posts.filter((p) => p.ok).map((p) => p.id)).toEqual(ids);
    });
    expect(invokeCommand).toHaveBeenCalledTimes(5);
    expect(invokeCommand).toHaveBeenLastCalledWith("thread.archive", expect.objectContaining({ origin: "page", pagePath: PAGE }), {}, undefined, { confirmed: false, yes: true, signal: expect.any(AbortSignal) as unknown });
    expect(posts.filter((p) => p.type === "cf:pending").map((p) => p.id)).toEqual(["no"]);
    expect(useConfirmStore.getState().pending).toBeNull();

    attention.present = false;
    h.receive(runYes("late", "thread.archive"));
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ id: "late", ok: false, error: { code: "gesture" } });
    });
    expect(invokeCommand).toHaveBeenCalledTimes(5);
  });

  it("asks what the daemon asks in spite of the page's yes", async () => {
    invokeCommand.mockImplementation((_n: string, _c: unknown, a: Record<string, string>) =>
      a.force === "true"
        ? Promise.resolve({ message: "removed", resultJson: "" })
        : Promise.reject(new NeedsConfirm({ command: "thread.archive", title: "Force", message: "Delete uncommitted work?", args: { force: "true" } })),
    );
    const { h, posts } = host();
    h.receive(runYes("a", "thread.archive"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).toMatchObject({ message: "Delete uncommitted work?", guarded: true, caller: "a page" });
    });
    answerConfirm(true);
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ id: "a", ok: true });
    });
  });

  it("says where yes goes to a page that put it among the args, unless the command has such an arg", async () => {
    invokeCommand.mockResolvedValue({ message: "ok", resultJson: "" });
    listCommands.mockResolvedValue([...commands, cmd("plugin.poll.vote", { args: [{ name: "yes", type: "bool", required: false, description: "", enumValues: [], defaultValue: "" }] })]);
    const { h, posts } = host();
    h.receive(run("a", "thread.archive", { yes: "true" }));
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ id: "a", error: { code: "invalid", message: 'thread.archive has no arg yes: say it beside them, cf.run("thread.archive", args, { yes: true })' } });
    });
    expect(invokeCommand).not.toHaveBeenCalled();
    h.receive(run("b", "plugin.poll.vote", { yes: "true" }));
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ id: "b", ok: true });
    });
    expect(invokeCommand).toHaveBeenLastCalledWith("plugin.poll.vote", expect.anything(), { yes: "true" }, ...signalled);
  });

  it("uses the guarded dialog, not a command's own presenter", async () => {
    invokeCommand.mockRejectedValue(archiveConfirm);
    const own = vi.fn(() => Promise.resolve(true));
    const stop = registerConfirmPresenter("thread.archive", own);
    const { h } = host();
    h.receive(run("a", "thread.archive"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending?.guarded).toBe(true);
    });
    expect(own).not.toHaveBeenCalled();
    stop();
  });

  it("waits behind the app's open dialog, leaves it unanswered, and takes back only its own question", async () => {
    invokeCommand.mockRejectedValue(archiveConfirm);
    const heard = vi.fn();
    void requestConfirm({ title: "Remove Worktree", message: "Remove it?", confirmLabel: "Remove" }).then(heard);
    const shown = useConfirmStore.getState().pending;
    const one = host();
    one.h.receive(run("a", "thread.archive"));
    await vi.waitFor(() => {
      expect(one.posts).toEqual([{ type: "cf:pending", id: "a", reason: "confirm" }]);
    });
    expect(useConfirmStore.getState().pending).toBe(shown);
    // Giving up, and going, leave the app's dialog alone.
    one.h.receive({ cf: 1, type: "cf:cancel", id: "a" });
    await vi.waitFor(() => {
      expect(one.posts.at(-1)).toMatchObject({ type: "cf:result", id: "a", ok: false });
    });
    const two = host();
    two.h.receive(run("b", "thread.archive"));
    await vi.waitFor(() => {
      expect(two.posts).toEqual([{ type: "cf:pending", id: "b", reason: "confirm" }]);
    });
    two.h.dispose();
    expect(useConfirmStore.getState().pending).toBe(shown);
    await new Promise((r) => setTimeout(r, 0));
    expect(heard).not.toHaveBeenCalled();
    // A third, still waiting when the app's dialog is answered, opens then.
    const three = host();
    three.h.receive(run("c", "thread.archive"));
    await vi.waitFor(() => {
      expect(three.posts).toEqual([{ type: "cf:pending", id: "c", reason: "confirm" }]);
    });
    answerConfirm(true);
    await vi.waitFor(() => {
      expect(heard).toHaveBeenCalledWith(true);
    });
    expect(useConfirmStore.getState().pending?.guarded).toBe(true);
  });

  it("cancels its open question and drops every answer once disposed", async () => {
    invokeCommand.mockRejectedValue(archiveConfirm);
    const { h, posts } = host();
    h.receive(run("a", "thread.archive"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    h.dispose();
    expect(useConfirmStore.getState().pending).toBeNull();
    await new Promise((r) => setTimeout(r, 10));
    expect(posts).toEqual([{ type: "cf:pending", id: "a", reason: "confirm" }]);
  });

  it("tells the page a call waits on the user, and when it was answered", async () => {
    invokeCommand.mockImplementation((_n: string, _c: unknown, _a: unknown, _conn: unknown, opts?: { confirmed?: boolean }) =>
      opts?.confirmed ? Promise.resolve({ message: "ok", resultJson: "" }) : Promise.reject(archiveConfirm),
    );
    const { h, posts } = host();
    h.receive(run("a", "thread.archive"));
    await vi.waitFor(() => {
      expect(posts).toEqual([{ type: "cf:pending", id: "a", reason: "confirm" }]);
    });
    answerConfirm(true);
    await vi.waitFor(() => {
      expect(posts.filter((p) => p.type !== "cf:pending").map((p) => [p.type, p.id])).toEqual([
        ["cf:resume", "a"],
        ["cf:result", "a"],
      ]);
    });
  });

  it("declines a question the page gave up on and never runs its command", async () => {
    invokeCommand.mockImplementation((_n: string, _c: unknown, _a: unknown, _conn: unknown, opts?: { confirmed?: boolean }) =>
      opts?.confirmed ? Promise.resolve({ message: "ok", resultJson: "" }) : Promise.reject(archiveConfirm),
    );
    const { h, posts } = host();
    h.receive(run("a", "thread.archive", { id: "x" }));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending?.args).toMatchObject({ id: "x" });
    });
    h.receive({ cf: 1, type: "cf:cancel", id: "a" });
    await vi.waitFor(() => {
      expect(posts.filter((p) => p.type === "cf:result").map((p) => [p.id, p.ok])).toEqual([["a", false]]);
    });
    expect(useConfirmStore.getState().pending).toBeNull();
    expect(invokeCommand.mock.calls.filter((c) => (c[4] as { confirmed?: boolean } | undefined)?.confirmed)).toEqual([]);
  });

  it("hands a page its file's storage in ready and writes through, telling the file's other frames", async () => {
    fileStore.values.set(PAGE, { visits: "2" });
    const one = host();
    const two = host();
    const other = host("t-1", "/Users/me/p/other.html");
    one.h.receive(hello);
    await vi.waitFor(() => {
      expect(one.posts.find((p) => p.type === "cf:ready")).toMatchObject({ storage: { visits: "2" } });
    });
    one.h.receive({ cf: 1, type: "cf:store", id: "w1", key: "visits", value: "3" });
    one.h.receive({ cf: 1, type: "cf:store", id: "w2", key: "note", value: '"hi"' });
    await vi.waitFor(() => {
      expect(one.posts.filter((p) => p.type === "cf:result").map((p) => [p.id, p.ok])).toEqual([
        ["w1", true],
        ["w2", true],
      ]);
    });
    // In the order sent.
    expect(fileStore.sets).toEqual([`${PAGE} visits`, `${PAGE} note`]);
    expect(two.posts.filter((p) => p.type === "cf:storage").at(-1)).toEqual({ type: "cf:storage", values: { visits: "3", note: '"hi"' } });
    expect(one.posts.filter((p) => p.type === "cf:storage")).toEqual([]);
    expect(other.posts).toEqual([]);
    const heard = two.posts.length;
    two.h.dispose();
    one.h.receive({ cf: 1, type: "cf:store", id: "w3", key: "note", value: null });
    await vi.waitFor(() => {
      expect(fileStore.values.get(PAGE)).toEqual({ visits: "3" });
    });
    expect(two.posts).toHaveLength(heard);
  });

  it("answers a refused write with the error and the storage as it is", async () => {
    fileStore.values.set(PAGE, { a: "1", b: "2", c: "3" });
    const { h, posts } = host();
    h.receive({ cf: 1, type: "cf:store", id: "w", key: "d", value: "4" });
    await vi.waitFor(() => {
      expect(posts).toEqual([
        { type: "cf:result", id: "w", ok: false, error: { code: "invalid", message: expect.stringMatching(/page storage is full/) as unknown } },
        { type: "cf:storage", values: { a: "1", b: "2", c: "3" } },
      ]);
    });
  });

  it("subscribes: the snapshot at once, a burst of changes as one event, nothing after off", () => {
    vi.useFakeTimers();
    const { h, posts } = host();
    h.receive({ cf: 1, type: "cf:on", id: "s", source: "thread-list" });
    expect(posts).toEqual([{ type: "cf:event", id: "s", source: "thread-list", event: [{ id: "t-1", name: "Fix stale badge", projectId: "", worktreePath: "", workspaceId: "" }] }]);
    useThreadsStore.setState({ byId: { "t-1": thread("t-1", "Fix"), "t-2": thread("t-2", "Two") }, order: ["t-1", "t-2"] });
    useThreadsStore.setState({ byId: { "t-1": thread("t-1", "Fix it"), "t-2": thread("t-2", "Two") }, order: ["t-1", "t-2"] });
    expect(posts).toHaveLength(1);
    vi.advanceTimersByTime(BRIDGE_DEBOUNCE_MS);
    expect(posts).toHaveLength(2);
    expect(posts[1]).toMatchObject({ event: [{ name: "Fix it" }, { name: "Two" }] });
    // A change that leaves the view model as it was posts nothing.
    useThreadsStore.setState({ loaded: true });
    vi.advanceTimersByTime(BRIDGE_DEBOUNCE_MS);
    expect(posts).toHaveLength(2);
    h.receive({ cf: 1, type: "cf:off", id: "s" });
    useThreadsStore.setState({ byId: {}, order: [] });
    vi.advanceTimersByTime(BRIDGE_DEBOUNCE_MS);
    expect(posts).toHaveLength(2);
  });

  it("an unknown source is invalid", () => {
    const { h, posts } = host();
    h.receive({ cf: 1, type: "cf:on", id: "s", source: "nope" });
    expect(posts).toEqual([{ type: "cf:result", id: "s", ok: false, error: { code: "invalid", message: "no source nope" } }]);
  });

  // How each new document announces itself: a hello, the last one's bye, or a load with no hello since the one before.
  it.each([
    ["the next document's hello", (h: ReturnType<typeof host>["h"]) => {
      h.receive(hello);
    }],
    ["this document's bye", (h: ReturnType<typeof host>["h"]) => {
      h.receive({ cf: 1, type: "cf:bye" });
    }],
    ["a load with no hello since the last", (h: ReturnType<typeof host>["h"]) => {
      h.loaded();
      h.loaded();
    }],
  ])("a new document (%s) drops the last one's subscriptions and aborts its calls", async (_name, next) => {
    const gone = hanging();
    const { h, posts } = host();
    h.receive(hello);
    h.receive(run("w", "thread.wait"));
    h.receive({ cf: 1, type: "cf:on", id: "s", source: "thread" });
    expect(posts.at(-1)).toMatchObject({ type: "cf:event", source: "thread", event: { thread: { id: "t-1" }, pending: [] } });
    await vi.waitFor(() => {
      expect(invokeCommand).toHaveBeenCalled();
    });
    next(h);
    await gone;
    const n = posts.length;
    useThreadsStore.setState({ byId: { "t-1": thread("t-1", "Renamed") }, order: ["t-1"] });
    await new Promise((r) => setTimeout(r, BRIDGE_DEBOUNCE_MS + 10));
    expect(posts.slice(n).filter((p) => p.type !== "cf:ready")).toEqual([]);
  });

  it("keeps the document that said hello across its own load", () => {
    vi.useFakeTimers();
    const { h, posts } = host();
    h.receive(hello);
    h.receive({ cf: 1, type: "cf:on", id: "s", source: "thread" });
    h.loaded();
    const n = posts.length;
    useThreadsStore.setState({ byId: { "t-1": thread("t-1", "Renamed") }, order: ["t-1"] });
    vi.advanceTimersByTime(BRIDGE_DEBOUNCE_MS);
    expect(posts.slice(n)).toMatchObject([{ type: "cf:event", event: { thread: { name: "Renamed" } } }]);
  });

  it("aborts a run the page gave up on, and answers nothing for it", async () => {
    const gone = hanging();
    const { h, posts, errors } = host();
    h.receive(run("w", "thread.wait", { id: "t-2" }));
    await vi.waitFor(() => {
      expect(invokeCommand).toHaveBeenCalledWith("thread.wait", expect.anything(), { id: "t-2" }, ...signalled);
    });
    h.receive({ cf: 1, type: "cf:cancel", id: "w" });
    await gone;
    await new Promise((r) => setTimeout(r, 10));
    expect(posts).toEqual([]);
    expect(errors).toEqual([]);
  });

  it("aborts every run in flight once disposed", async () => {
    const gone = hanging();
    const { h } = host();
    h.receive(run("w", "thread.wait"));
    await vi.waitFor(() => {
      expect(invokeCommand).toHaveBeenCalled();
    });
    h.dispose();
    await gone;
  });

  it("refuses a run whose id is in flight, and takes it again once that one is answered", async () => {
    let answer!: (v: unknown) => void;
    invokeCommand.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    const { h, posts } = host();
    h.receive(run("r", "thread.list"));
    await vi.waitFor(() => {
      expect(invokeCommand).toHaveBeenCalledTimes(1);
    });
    h.receive(run("r", "thread.list"));
    await vi.waitFor(() => {
      expect(posts).toEqual([{ type: "cf:result", id: "r", ok: false, error: { code: "invalid", message: "a call with id r is already running" } }]);
    });
    answer({ message: "one", resultJson: "" });
    await vi.waitFor(() => {
      expect(posts).toHaveLength(2);
    });
    invokeCommand.mockResolvedValueOnce({ message: "two", resultJson: "" });
    h.receive(run("r", "thread.list"));
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ id: "r", ok: true, result: { text: "two" } });
    });
    expect(invokeCommand).toHaveBeenCalledTimes(2);
  });

  it("holds at most 32 runs and 16 subscriptions per document", async () => {
    void hanging();
    const { h, posts } = host();
    for (let i = 0; i < 33; i++) h.receive(run(`r${String(i)}`, "thread.wait"));
    await vi.waitFor(() => {
      expect(posts).toEqual([{ type: "cf:result", id: "r32", ok: false, error: { code: "invalid", message: "too many calls at once (32); wait for one to finish" } }]);
    });
    await vi.waitFor(() => {
      expect(invokeCommand).toHaveBeenCalledTimes(32);
    });
    posts.length = 0;
    for (let i = 0; i < 17; i++) h.receive({ cf: 1, type: "cf:on", id: `s${String(i)}`, source: "thread" });
    // The same id again replaces its subscription, so it is not one more.
    h.receive({ cf: 1, type: "cf:on", id: "s0", source: "thread-list" });
    const refused = posts.filter((p) => p.type === "cf:result");
    expect(refused).toEqual([{ type: "cf:result", id: "s16", ok: false, error: { code: "invalid", message: "too many subscriptions (16); end one with cf.off first" } }]);
    h.dispose();
  });

  it("sends a fetch to the daemon under the page's file and answers what came back, any status", async () => {
    proxyPageFetch.mockResolvedValue({ status: 404, statusText: "Not Found", headers: { "content-type": "text/plain" }, body: "nope", url: "https://a.example/x" });
    const { h, posts, errors } = host();
    h.receive({ cf: 1, type: "cf:fetch", id: "f", url: "https://a.example/x?token=s", method: "GET", headers: { Authorization: "t" }, body: "", timeout: 5000 });
    await vi.waitFor(() => {
      expect(posts).toEqual([{ type: "cf:result", id: "f", ok: true, result: { status: 404, statusText: "Not Found", headers: { "content-type": "text/plain" }, body: "nope", url: "https://a.example/x" } }]);
    });
    expect(proxyPageFetch).toHaveBeenCalledWith(PAGE, { url: "https://a.example/x?token=s", method: "GET", headers: { Authorization: "t" }, body: "", timeoutMs: 5000 }, { signal: expect.any(AbortSignal) as unknown });
    expect(errors).toEqual([]);
  });

  it("maps a fetch's errors, and reports invalid, failed and timeout only, by host", async () => {
    const { h, posts, errors } = host();
    const cases: [ConnectError, string][] = [
      [new ConnectError("127.0.0.1 is a loopback address", Code.InvalidArgument), "invalid"],
      [new ConnectError("GET a.example failed: no such host", Code.Unavailable), "failed"],
      [new ConnectError("a.example answered more than 8 MiB", Code.ResourceExhausted), "failed"],
      [new ConnectError("a.example did not answer in 30 s", Code.DeadlineExceeded), "timeout"],
      [new ConnectError("no thread t-1", Code.NotFound), "unavailable"],
    ];
    for (const [i, [err]] of cases.entries()) {
      proxyPageFetch.mockRejectedValueOnce(err);
      h.receive({ cf: 1, type: "cf:fetch", id: `f${String(i)}`, url: "https://a.example/secret/path" });
      await vi.waitFor(() => {
        expect(posts).toHaveLength(i + 1);
      });
    }
    expect(posts.map((p) => (p.error as { code: string }).code)).toEqual(cases.map(([, c]) => c));
    expect(errors.map((e) => [e.call, e.code])).toEqual([
      ["cf.fetch a.example", "invalid"],
      ["cf.fetch a.example", "failed"],
      ["cf.fetch a.example", "failed"],
      ["cf.fetch a.example", "timeout"],
    ]);
  });

  it("aborts a fetch the page gave up on, or whose page went, and answers nothing for it", async () => {
    const aborted: string[] = [];
    proxyPageFetch.mockImplementation((_t: string, call: { url: string }, opts: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        opts.signal.addEventListener("abort", () => {
          aborted.push(call.url);
          reject(new ConnectError("the operation was aborted", Code.Canceled));
        });
      }),
    );
    const { h, posts, errors } = host();
    h.receive({ cf: 1, type: "cf:fetch", id: "a", url: "https://a.example/1" });
    h.receive({ cf: 1, type: "cf:fetch", id: "a", url: "https://a.example/dup" });
    h.receive({ cf: 1, type: "cf:fetch", id: "b", url: "https://a.example/2" });
    await vi.waitFor(() => {
      expect(proxyPageFetch).toHaveBeenCalledTimes(2);
    });
    // The duplicate id is refused, as for a run.
    expect(posts).toEqual([{ type: "cf:result", id: "a", ok: false, error: { code: "invalid", message: "a call with id a is already running" } }]);
    h.receive({ cf: 1, type: "cf:cancel", id: "a" });
    h.receive({ cf: 1, type: "cf:bye" });
    await vi.waitFor(() => {
      expect(aborted).toEqual(["https://a.example/1", "https://a.example/2"]);
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(posts).toHaveLength(1);
    expect(errors).toHaveLength(1);
  });

  it("ignores a message past 256 KiB", async () => {
    const { h, posts } = host();
    h.receive(run("r", "ui.notify", { body: "x".repeat(256 * 1024) }));
    h.receive({ cf: 1, type: "cf:store", id: "w", key: "k", value: "y".repeat(256 * 1024 + 1) });
    await new Promise((r) => setTimeout(r, 10));
    expect(posts).toEqual([]);
    expect(invokeCommand).not.toHaveBeenCalled();
  });
});

describe("bridge host: a page no thread owns", () => {
  it("a ready with no thread, its file's storage, the read-only verbs and every source", async () => {
    fileStore.values.set(PAGE, { n: "3" });
    const { h, posts } = host("");
    h.receive(hello);
    await vi.waitFor(() => {
      expect(posts).toHaveLength(1);
    });
    expect(posts[0]).toMatchObject({ type: "cf:ready", thread: null, readOnly: ["thread.list", "thread.wait"], storage: { n: "3" }, can: { storage: true, fetch: true }, refusal: "" });
    expect((posts[0] as { sources: string[] }).sources).toContain("thread");
    // The commands are listed with no thread in the context, as the CLI outside one.
    expect(listCommands).toHaveBeenCalledWith(expect.objectContaining({ activeThreadId: "", origin: "page" }), { includeUnavailable: true });
  });

  it("storage goes to PageService under the page's path, and other frames of the same file hear it", async () => {
    const a = host("");
    const b = host("");
    const other = host("", "/Users/me/p/other.html");
    a.h.receive({ cf: 1, type: "cf:store", id: "w", key: "k", value: "1" });
    await vi.waitFor(() => {
      expect(a.posts).toContainEqual({ type: "cf:result", id: "w", ok: true, result: { text: "", json: null } });
    });
    expect(fileStore.sets).toEqual([`${PAGE} k`]);
    expect(b.posts).toContainEqual({ type: "cf:storage", values: { k: "1" } });
    expect(other.posts).toEqual([]);
  });

  it("a write the daemon refuses for the page's trust says so", async () => {
    const { h, posts } = host("");
    fileStore.refuse = new ConnectError("not allowed", Code.PermissionDenied);
    h.receive({ cf: 1, type: "cf:store", id: "w", key: "k", value: "1" });
    await vi.waitFor(() => {
      expect(posts).toContainEqual({ type: "cf:result", id: "w", ok: false, error: { code: "unavailable", message: NOT_TRUSTED_MSG } });
    });
  });

  it("fetch goes to PageService under the page's path", async () => {
    proxyPageFetch.mockResolvedValue({ status: 200, statusText: "OK", headers: {}, body: "hi", url: "https://api.example.com/x" });
    const { h, posts } = host("");
    h.receive({ cf: 1, type: "cf:fetch", id: "f", url: "https://api.example.com/x", method: "GET", headers: {}, body: "", timeout: 1000 });
    await vi.waitFor(() => {
      expect(posts).toContainEqual(expect.objectContaining({ type: "cf:result", id: "f", ok: true }));
    });
    expect(proxyPageFetch).toHaveBeenCalledWith(PAGE, { url: "https://api.example.com/x", method: "GET", headers: {}, body: "", timeoutMs: 1000 }, { signal: expect.any(AbortSignal) as unknown });
  });

  it("a run has no thread in its context and sends no thread arg; the confirmation names the page's file", async () => {
    invokeCommand.mockResolvedValue({ message: "started", resultJson: "" });
    const { h, posts } = host("");
    h.receive(run("r", "thread.new", { prompt: "go" }));
    await vi.waitFor(() => {
      expect(posts).toContainEqual(expect.objectContaining({ type: "cf:result", id: "r", ok: true }));
    });
    expect(invokeCommand).toHaveBeenCalledWith("thread.new", expect.objectContaining({ activeThreadId: "", origin: "page" }), { prompt: "go", focus: "false" }, ...signalled);
    // No thread's panel to open a saved file in.
    expect(noticePageResult).not.toHaveBeenCalled();
    invokeCommand.mockRejectedValueOnce(archiveConfirm);
    h.receive(run("a", "thread.archive", { id: "t-1" }));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).toMatchObject({ guarded: true, caller: "a page", callerDetail: 'Page "page.html" at ~/p/page.html' });
    });
  });

  it("a verb that needs the caller's thread says the page has none", async () => {
    invokeCommand.mockRejectedValue(new ConnectError('missing --id (default: the active thread; there is none)', Code.InvalidArgument));
    const { h, posts } = host("");
    h.receive(run("r", "thread.list"));
    await vi.waitFor(() => {
      expect(posts).toContainEqual(expect.objectContaining({ type: "cf:result", id: "r", ok: false }));
    });
    const res = posts.find((p) => p.id === "r") as { error: { code: string; message: string } };
    expect(res.error.code).toBe("unavailable");
    expect(res.error.message).toMatch(/^this page has no thread .*thread\.list needs one unless its args name the thread: .*missing --id/);
  });

  it("follows app-wide sources, and refuses its own thread's, saying it has none", () => {
    const { h, posts } = host("");
    h.receive({ cf: 1, type: "cf:on", id: "s", source: "thread-list" });
    h.receive({ cf: 1, type: "cf:on", id: "t", source: "thread" });
    expect(posts[0]).toMatchObject({ type: "cf:event", id: "s", source: "thread-list" });
    expect(posts[1]).toMatchObject({ type: "cf:result", id: "t", ok: false, error: { code: "unavailable" } });
    expect((posts[1] as { error: { message: string } }).error.message).toMatch(/^this page has no thread .*cf\.on\("thread"\) needs one/);
    h.dispose();
  });

  it("an untrusted page gets a ready that says why, and every call refused with it, unreported", async () => {
    const { h, posts, errors } = host(REFUSED);
    h.receive(hello);
    h.receive(runYes("r", "thread.list"));
    h.receive({ cf: 1, type: "cf:store", id: "w", key: "k", value: "1" });
    h.receive({ cf: 1, type: "cf:on", id: "s", source: "thread-list" });
    h.receive({ cf: 1, type: "cf:fetch", id: "f", url: "https://a.example/" });
    await vi.waitFor(() => {
      expect(posts).toHaveLength(5);
    });
    expect(posts[0]).toMatchObject({ type: "cf:ready", thread: null, can: { storage: false, fetch: false }, refusal: NOT_TRUSTED_MSG, readOnly: [], sources: [] });
    for (const id of ["r", "w", "s", "f"]) expect(posts).toContainEqual({ type: "cf:result", id, ok: false, error: { code: "unavailable", message: NOT_TRUSTED_MSG } });
    expect(invokeCommand).not.toHaveBeenCalled();
    expect(listCommands).not.toHaveBeenCalled();
    expect(proxyPageFetch).not.toHaveBeenCalled();
    expect(fileStore.sets).toEqual([]);
    // The user's own decision, which the footer shows: not the page's error to report.
    expect(errors).toEqual([]);
  });
});

/**
 * The page's access changed where this frame did not see it (another window, the CLI, its
 * thread removed): the daemon refuses, the page is told the truth, and the frame is asked
 * once to read its grant again (docs/notes/page-access-live.md).
 */
describe("bridge host: the page's access changed elsewhere", () => {
  const refusedByDaemon = () =>
    new ConnectError("x.list: /Users/me/p/page.html is not trusted to use Code Foundry", Code.PermissionDenied, undefined, [
      { desc: PageAccessSchema, value: { path: PAGE, } },
    ]);

  it("a run names the page it comes from, whichever thread it acts for, so the daemon can refuse it", async () => {
    invokeCommand.mockResolvedValue({ message: "", resultJson: "" });
    const alone = host("");
    alone.h.receive(run("r", "thread.list"));
    await vi.waitFor(() => {
      expect(invokeCommand).toHaveBeenCalledWith("thread.list", expect.objectContaining({ activeThreadId: "", origin: "page", pagePath: PAGE }), {}, ...signalled);
    });
    invokeCommand.mockClear();
    const owned = host("t-1");
    owned.h.receive(run("r", "thread.list"));
    await vi.waitFor(() => {
      expect(invokeCommand).toHaveBeenCalled();
    });
    expect(invokeCommand.mock.calls[0]?.[1]).toMatchObject({ activeThreadId: "t-1", pagePath: PAGE });
  });

  it("a run the daemon refuses for the page's trust says so, quietly, and asks for the grant once", async () => {
    invokeCommand.mockRejectedValue(refusedByDaemon());
    const { h, posts, errors, stale } = host("");
    h.receive(run("a", "thread.list"));
    h.receive(run("b", "thread.list"));
    await vi.waitFor(() => {
      expect(posts.filter((p) => p.type === "cf:result")).toHaveLength(2);
    });
    expect(posts).toContainEqual({ type: "cf:result", id: "a", ok: false, error: { code: "unavailable", message: NOT_TRUSTED_MSG } });
    expect(errors).toEqual([]);
    expect(stale.n).toBe(1);
  });

  it("another refusal is the command's own: no grant read", async () => {
    invokeCommand.mockRejectedValue(new ConnectError("a page cannot answer for itself", Code.PermissionDenied));
    const { h, posts, stale } = host("");
    h.receive(run("a", "thread.list"));
    await vi.waitFor(() => {
      expect(posts).toContainEqual(expect.objectContaining({ type: "cf:result", id: "a", ok: false }));
    });
    expect(posts).not.toContainEqual(expect.objectContaining({ error: { code: "unavailable", message: NOT_TRUSTED_MSG } }));
    expect(stale.n).toBe(0);
  });

  it("storage or fetch refused for the page's trust asks for the grant", async () => {
    fileStore.refuse = new ConnectError("not allowed", Code.PermissionDenied);
    const a = host("");
    a.h.receive({ cf: 1, type: "cf:store", id: "w", key: "k", value: "1" });
    await vi.waitFor(() => {
      expect(a.stale.n).toBe(1);
    });
    proxyPageFetch.mockRejectedValue(new ConnectError("refused", Code.PermissionDenied));
    const b = host("");
    b.h.receive({ cf: 1, type: "cf:fetch", id: "f", url: "https://api.example.com/x", method: "GET", headers: {}, body: "", timeout: 1000 });
    await vi.waitFor(() => {
      expect(b.stale.n).toBe(1);
    });
  });

  it("a ready whose storage cannot be read still goes out, and asks for the grant", async () => {
    const { h, posts, stale } = host("t-gone");
    fileStore.refuse = new ConnectError("refused", Code.PermissionDenied);
    h.receive(hello);
    await vi.waitFor(() => {
      expect(posts).toContainEqual(expect.objectContaining({ type: "cf:ready" }));
    });
    expect(stale.n).toBe(1);
  });
});

// docs/notes/page-storage-per-file.md: a page keeps cf.storage for its file, so a card and the tab opened from it, or two threads'
// views of the page, are one storage. (ownership fuzz #1, thread-pages #1, bridge-gui #1 and #5,
// author-docs #1.)
describe("bridge host: storage per page file", () => {
  const FILE = "/Users/me/notes/board.html";

  it("a thread's page reads and writes its file's storage", async () => {
    fileStore.values.set(FILE, { cards: '["plan trip"]' });
    const { h, posts } = host("t-1", FILE);
    h.receive(hello);
    await vi.waitFor(() => {
      expect(posts.find((p) => p.type === "cf:ready")).toMatchObject({ thread: { id: "t-1" }, storage: { cards: '["plan trip"]' }, can: { storage: true, fetch: true } });
    });
    h.receive({ cf: 1, type: "cf:store", id: "w", key: "n", value: "1" });
    await vi.waitFor(() => {
      expect(posts).toContainEqual(expect.objectContaining({ type: "cf:result", id: "w", ok: true }));
    });
    expect(fileStore.sets).toEqual([`${FILE} n`]);
  });

  it("a card and a tab of the same file, acting for two threads, hear each other's writes; another file does not", async () => {
    const card = host("t-1", FILE);
    const tab = host("t-2", FILE);
    const other = host("t-1", "/Users/me/notes/other.html");
    card.h.receive({ cf: 1, type: "cf:store", id: "w", key: "n", value: "5" });
    await vi.waitFor(() => {
      expect(tab.posts).toContainEqual({ type: "cf:storage", values: { n: "5" } });
    });
    expect(other.posts).toEqual([]);
    tab.h.receive(hello);
    await vi.waitFor(() => {
      expect(tab.posts.find((p) => p.type === "cf:ready")).toMatchObject({ thread: { id: "t-2" }, storage: { n: "5" } });
    });
  });

  it("a document that goes on to another file of the page's own in the frame keeps the page's storage", async () => {
    const { h, posts } = host("t-1", FILE);
    h.receive(hello);
    h.receive({ cf: 1, type: "cf:store", id: "w", key: "n", value: "2" });
    await vi.waitFor(() => {
      expect(posts).toContainEqual(expect.objectContaining({ type: "cf:result", id: "w", ok: true }));
    });
    // The page's next file says goodbye, then hello, in the same frame.
    h.receive({ cf: 1, type: "cf:bye" });
    h.loaded();
    h.receive(hello);
    await vi.waitFor(() => {
      expect(posts.filter((p) => p.type === "cf:ready")).toHaveLength(2);
    });
    expect(posts.filter((p) => p.type === "cf:ready").at(-1)).toMatchObject({ storage: { n: "2" } });
  });

  it("the daemon's news of a write elsewhere: every frame of the page here is handed the map, once per news queued", async () => {
    const OTHER = "/Users/me/notes/news-other.html";
    const NEWS = "/Users/me/notes/news.html";
    const card = host("t-1", NEWS);
    const tab = host("t-2", NEWS);
    const other = host("t-1", OTHER);
    fileStore.values.set(NEWS, { n: "3" });
    // Three in a row before the first read starts: one read is enough.
    for (let i = 0; i < 3; i++) applyPageStorageEvent({ storagePaths: [NEWS], all: false });
    await vi.waitFor(() => {
      expect(tab.posts).toContainEqual({ type: "cf:storage", values: { n: "3" } });
    });
    expect(card.posts).toEqual([{ type: "cf:storage", values: { n: "3" } }]);
    expect(other.posts).toEqual([]);
    expect(fileStore.reads).toEqual([NEWS]);
    // A page with no frame here reads nothing; a disposed frame hears nothing.
    card.h.dispose();
    tab.h.dispose();
    applyPageStorageEvent({ storagePaths: [NEWS, "/Users/me/notes/not-shown.html"], all: false });
    await Promise.resolve();
    expect(fileStore.reads).toEqual([NEWS]);
    other.h.dispose();
  });

  it("a write the daemon refuses because the page is no longer trusted asks for the grant", async () => {
    fileStore.refuse = new ConnectError("refused", Code.PermissionDenied);
    const { h, posts, stale } = host("t-1", FILE);
    h.receive({ cf: 1, type: "cf:store", id: "w", key: "k", value: "1" });
    await vi.waitFor(() => {
      expect(stale.n).toBe(1);
    });
    expect(posts).toContainEqual(expect.objectContaining({ type: "cf:result", id: "w", ok: false }));
  });
});

// A page check's copy (docs/notes/page-self-check.md): what the page does is counted, every
// refusal reported, nothing saved and nothing asked.
describe("a check's copy", () => {
  function checked(present = false) {
    const seen: string[] = [];
    const errors: { call: string; code: string }[] = [];
    const posts: Record<string, unknown>[] = [];
    const h = createBridgeHost({
      page: { kind: "trusted", path: PAGE, thread: "t-1" },
      pageName: "page.html",
      resources: framedResources,
      userPresent: () => present,
      post: (m) => posts.push(m as unknown as Record<string, unknown>),
      onError: (e) => errors.push(e),
      check: { busy: (d) => seen.push(d > 0 ? "busy+" : "busy-"), call: () => seen.push("call"), stored: () => seen.push("stored") },
    });
    return { h, seen, errors, posts };
  }

  it("counts the ready and each run in flight, and reports a click the page did not have", async () => {
    invokeCommand.mockResolvedValue({ message: "", resultJson: "[]" });
    const c = checked();
    c.h.receive(hello);
    await vi.waitFor(() => {
      expect(c.posts.some((p) => p.type === "cf:ready")).toBe(true);
    });
    c.h.receive(run("r1", "thread.list"));
    c.h.receive(run("r2", "ui.notify"));
    await vi.waitFor(() => {
      expect(c.errors).toEqual([expect.objectContaining({ call: "ui.notify", code: "gesture" })]);
    });
    await vi.waitFor(() => {
      expect(c.seen.filter((s) => s === "busy+")).toHaveLength(c.seen.filter((s) => s === "busy-").length);
    });
    expect(c.seen.slice(0, 2)).toEqual(["busy+", "busy-"]);
    expect(c.seen.filter((s) => s === "call")).toHaveLength(2);
  });

  it("keeps a storage write in the page and saves nothing", async () => {
    const c = checked();
    c.h.receive(hello);
    await vi.waitFor(() => {
      expect(c.posts.some((p) => p.type === "cf:ready")).toBe(true);
    });
    c.h.receive({ cf: 1, type: "cf:store", id: "w1", key: "seeded", value: "true" });
    expect(c.seen).toContain("stored");
    expect(c.posts.at(-1)).toMatchObject({ id: "w1", ok: true });
    expect(fileStore.sets).toEqual([]);
  });

  it("never asks: what needs a yes is declined at once", async () => {
    invokeCommand.mockRejectedValueOnce(archiveConfirm);
    const c = checked(true);
    c.h.receive(run("a", "thread.list"));
    await vi.waitFor(() => {
      expect(c.posts.at(-1)).toMatchObject({ id: "a", error: { code: "declined" } });
    });
    expect(useConfirmStore.getState().pending).toBeNull();
    expect(c.errors).toEqual([expect.objectContaining({ call: "thread.list", code: "declined" })]);
  });
});
