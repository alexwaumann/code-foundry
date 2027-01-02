import { Code, ConnectError } from "@connectrpc/connect";
import { framedResources } from "@/components/page/framedResources";
import { PageAccessSchema } from "@/gen/codefoundry/v1/page_pb";
import { PageCallFailureSchema } from "@/gen/codefoundry/v1/plugin_pb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandView } from "@/api/command";
import { currentClientId } from "@/api/events";
import type { PageActView, PageAskView } from "@/api/pageAct";
import type { PageSight } from "@/components/plugin/pageGesture";
import type { ThreadView } from "@/api/threads";
import { NOT_TRUSTED } from "@/lib/bridge";
import * as notices from "@/lib/notify";
import { closeAsked } from "./askedDialog";
import { answerConfirm, registerConfirmPresenter, requestConfirm, useConfirmStore } from "./confirm";
import { useHealthStore } from "./health";
import { useThreadsStore } from "./threads";

const listCommands = vi.hoisted(() => vi.fn());
const whyNoCommand = vi.hoisted(() => vi.fn<typeof import("@/api/command").whyNoCommand>());
vi.mock("@/api/command", async (orig) => ({
  ...(await orig<typeof import("@/api/command")>()),
  listCommands,
  whyNoCommand,
}));
// The daemon's side of a page's act (api/pageAct.ts): what it ran, or its question and the answer to it.
const acts = vi.hoisted(() => ({ act: vi.fn(), answer: vi.fn() }));
vi.mock("@/api/pageAct", async orig => ({ ...(await orig<typeof import("@/api/pageAct")>()), actPage: acts.act, answerPage: acts.answer }));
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
    if (Object.keys(vals).length > 3) return Promise.reject(new ConnectError("page storage is full (256 KiB per page)", Code.ResourceExhausted, undefined, [{ desc: PageCallFailureSchema, value: { code: "too-large" } }]));
    fileStore.values.set(path, vals);
    return Promise.resolve({ ...vals });
  },
  proxyPageFetch,
}));
const actions = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("@/api/artifactActions", async (orig) => ({ ...(await orig<typeof import("@/api/artifactActions")>()), runArtifactAction: actions.run }));
const noticePageResult = vi.hoisted(() => vi.fn());
vi.mock("./pageSaved", () => ({ noticePageResult }));
const { createBridgeHost, applyPageStorageEvent, PAGE_ASKS } = await import("./bridgeHost");
type PageBridge = import("./bridgeHost").PageBridge;

const cmd = (name: string, over: Partial<CommandView> = {}): CommandView => ({ name, title: name, description: "", category: "Thread", args: [], keybindings: [], available: true, ...over });
/** What the daemon offers a page (Command.List with its origin): a plugin's own commands, which cf.run runs. */
const commands = [
  cmd("plugin.demo.post"),
  // One that starts a thread for its caller.
  cmd("plugin.demo.start", {
    args: [
      { name: "created-by", type: "string", required: false, description: "", enumValues: [], defaultValue: "", defaultToThreadEnv: true },
      { name: "focus", type: "bool", required: false, description: "", enumValues: [], defaultValue: "true" },
    ],
  }),
  cmd("plugin.demo.members", { args: [{ name: "cwd", type: "path", required: false, description: "", enumValues: [], defaultValue: "", defaultToCwd: true }] }),
  cmd("plugin.demo.remove", { requiresConfirmation: true }),
];

/** What the daemon answers when the act ran. */
const done = (message = "ok", resultJson = ""): PageActView => ({ asked: null, message, resultJson, exitCode: 0 });
/** A question of the daemon's, which waits for the user's answer. */
const question = (id = "pq-1", over: Partial<PageAskView> = {}): PageAskView =>
  ({ id, caller: "Page \"page.html\"", title: "Remove Note", message: "Remove the note? It has 3 lines.", detail: "", label: "", tone: "", ...over });
/** The daemon asks before each act unless the page said yes, runs it on a yes and lets it go on a no. */
function asking(result: PageActView = done("removed")) {
  let n = 0;
  acts.act.mockImplementation((_page: unknown, _name: string, _args: string, opts: { yes: boolean }) => Promise.resolve(opts.yes ? result : { asked: question(`pq-${String(++n)}`) }));
  acts.answer.mockImplementation((_page: unknown, _id: string, allow: boolean) => Promise.resolve(allow ? result : done("")));
}
/** The acts the daemon was asked for: name, args, and the page's yes and thread. */
const actsMade = () => (acts.act.mock.calls as [unknown, string, string, object][]).map(([page, name, args, opts]) => ({ page, name, args: JSON.parse(args) as unknown, ...opts }));
/** The answers the window gave: the question's id and whether it was yes. */
const answersGiven = () => (acts.answer.mock.calls as [unknown, string, boolean][]).map(([, id, allow]) => [id, allow]);
const PAGE_REF = { page: { case: "html", value: { path: "/Users/me/p/page.html" } } };

const thread = (id: string, name: string): ThreadView => ({ id, name, projectId: "", worktreePath: "", workspaceId: "" }) as ThreadView;

/** The page's resolved path (PageAccess.path). */
const PAGE = "/Users/me/p/page.html";
const REFUSED: PageBridge = { kind: "refused", error: NOT_TRUSTED };

/** A trusted page's frame, acting for a thread ("" for none); or one that may do nothing. */
function host(as: string | PageBridge = "t-1", path = PAGE) {
  const posts: Record<string, unknown>[] = [];
  const errors: { call: string; code: string; message: string }[] = [];
  // A browser's frame by default (no press: the user's presence lets a page act); `press` a native view's.
  const attention = { present: true, press: null as number | null, sight: "shown" as PageSight };
  const stale = { n: 0 };
  const h = createBridgeHost({
    page: typeof as === "string" ? { kind: "trusted", path, thread: as } : as,
    pageName: "page.html",
    resources: framedResources,
    userPresent: () => attention.present,
    press: () => attention.press,
    sight: () => attention.sight,
    post: (m) => posts.push(m as unknown as Record<string, unknown>),
    onError: (e) => errors.push(e),
    onDocument: () => (errors.length = 0),
    onStale: () => stale.n++,
  });
  return { h, posts, errors, attention, stale };
}

const run = (id: string, verb: string, args: Record<string, string> = {}) => ({ cf: 1, type: "cf:run", id, verb, args });
const okOf = (p: Record<string, unknown>) => (p.result as { ok: boolean } | undefined)?.ok;
const runYes = (id: string, verb: string, args?: Record<string, string>) => ({ ...run(id, verb, args), yes: true });
/** Moves the host's clock on; timers stay real. */
const later = (ms: number) => {
  vi.setSystemTime(Date.now() + ms);
};
/** A call that the host refuses at once, and the strip reports. */
const mistake = { cf: 1, type: "cf:run", id: "bad", verb: "x", args: { n: 1 } };
const hello = { cf: 1, type: "cf:hello", contract: 1 };
/** An act the daemon holds until its signal aborts, as a long command does; resolves `aborted` then. */
function hanging() {
  let aborted!: () => void;
  const gone = new Promise<void>((r) => (aborted = r));
  acts.act.mockImplementation((_p: unknown, _n: string, _a: string, opts: { signal: AbortSignal }) =>
    new Promise((_resolve, reject) => {
      opts.signal.addEventListener("abort", () => {
        aborted();
        reject(new ConnectError("the operation was aborted", Code.Canceled));
      });
    }),
  );
  return gone;
}

beforeEach(() => {
  noticePageResult.mockReset();
  actions.run.mockReset();
  acts.act.mockReset();
  acts.answer.mockReset();
  acts.answer.mockResolvedValue(done(""));
  listCommands.mockReset();
  listCommands.mockResolvedValue(commands);
  whyNoCommand.mockReset();
  whyNoCommand.mockResolvedValue(null);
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
  it("says ready with the thread and the commands cf.run runs in reply to hello, not on a bare load", async () => {
    const { h, posts } = host();
    h.loaded();
    await new Promise((r) => setTimeout(r, 10));
    expect(posts).toEqual([]);
    h.receive(hello);
    await vi.waitFor(() => {
      expect(posts).toHaveLength(1);
    });
    // No plugin command only reads.
    expect(posts[0]).toMatchObject({ type: "cf:ready", cf: 1, thread: { id: "t-1", name: "Fix stale badge" } });
    // Every one's name, so the page knows a misspelt one from one that needs a click.
    expect(posts[0]?.verbs).toEqual(["plugin.demo.members", "plugin.demo.post", "plugin.demo.remove", "plugin.demo.start"]);
    expect(listCommands).toHaveBeenCalledWith({ activeTerminalId: "", activeThreadId: "t-1", activeProjectId: "", activeWorktreePath: "", activeView: "", activeWorkspaceId: "", origin: "page" }, { includeUnavailable: true });
  });

  it("acts for the page in its thread, filling the args that default to the thread", async () => {
    acts.act.mockResolvedValue(done("started", '{"id":"t-2"}'));
    const { h, posts } = host();
    h.loaded();
    h.receive(run("r1", "plugin.demo.start", { prompt: "hi" }));
    await vi.waitFor(() => {
      expect(posts.find((p) => p.type === "cf:result")).toEqual({ type: "cf:result", id: "r1", result: { ok: true, message: "started", data: { id: "t-2" } } });
    });
    // focus=false: a page's run does not move the view (unless the page passes focus).
    expect(actsMade()).toEqual([{ page: PAGE_REF, name: "plugin.demo.start", args: { prompt: "hi", "created-by": "t-1", focus: "false" }, threadId: "t-1", yes: false, signal: expect.any(AbortSignal) as unknown }]);
  });

  it("sends the thread's checkout for an arg that defaults to the CLI's cwd", async () => {
    acts.act.mockResolvedValue(done(""));
    useThreadsStore.setState({ byId: { "t-1": { ...thread("t-1", "Fix"), worktreePath: "/wt/app" } } });
    const { h, posts } = host();
    h.receive(run("r1", "plugin.demo.members"));
    await vi.waitFor(() => {
      expect(posts.find((p) => p.type === "cf:result")).toMatchObject({ result: { ok: true } });
    });
    expect(actsMade()[0]?.args).toEqual({ cwd: "/wt/app" });
  });

  it("reports the errors the strip counts, not a decline", async () => {
    acts.act.mockRejectedValueOnce(new ConnectError('unknown argument "headSha"', Code.InvalidArgument));
    const { h, posts, errors } = host();
    h.receive(run("r1", "plugin.demo.post", { headSha: "x" }));
    await vi.waitFor(() => {
      expect(errors).toHaveLength(1);
    });
    expect(errors[0]).toMatchObject({ call: "plugin.demo.post", code: "invalid" });
    asking();
    h.receive(run("a", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    answerConfirm(false);
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ id: "a", result: { ok: false, code: "declined" } });
    });
    expect(errors).toHaveLength(1);
  });

  it("maps the daemon's errors", async () => {
    const cases: [Code, string][] = [
      [Code.NotFound, "not-found"],
      [Code.FailedPrecondition, "not-applicable"],
      [Code.InvalidArgument, "invalid"],
      [Code.Internal, "failed"],
    ];
    for (const [code, want] of cases) {
      acts.act.mockRejectedValueOnce(new ConnectError("nope", code));
      const { h, posts } = host();
      h.loaded();
      h.receive(run("r", "plugin.demo.post"));
      await vi.waitFor(() => {
        expect(posts.find((p) => p.type === "cf:result")).toMatchObject({ result: { ok: false, code: want } });
      });
    }
  });

  it("answers a malformed call invalid", () => {
    const { h, posts } = host();
    h.receive({ cf: 1, type: "cf:run", id: "r", verb: "x", args: { n: 1 } });
    expect(posts).toEqual([{ type: "cf:result", id: "r", result: { ok: false, code: "invalid", error: "cf:run arg n must be a string" } }]);
  });

  it("shows the daemon's question as the page's; a no lets it go, a yes runs what it asked about", async () => {
    asking();
    const { h, posts } = host();
    h.receive(run("a", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).toMatchObject({
        options: { title: "Remove Note", text: "Remove the note? It has 3 lines.", buttons: [{ label: "Remove Note" }] },
        context: { command: "plugin.demo.remove", guarded: true, caller: "a page", callerDetail: 'Page "page.html" in thread "Fix stale badge"', plainText: true },
      });
    });
    answerConfirm(false);
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ type: "cf:result", id: "a", result: { ok: false, code: "declined", error: "the user declined" } });
    });
    later(PAGE_ASKS.gapMs);
    h.receive(run("b", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    answerConfirm(true);
    await vi.waitFor(() => {
      expect(posts.at(-1)).toEqual({ type: "cf:result", id: "b", result: { ok: true, message: "removed", data: null } });
    });
    expect(answersGiven()).toEqual([["pq-1", false], ["pq-2", true]]);
  });

  it("draws the question as the daemon words it: its button, its tone", async () => {
    acts.act.mockResolvedValue({ asked: question("pq-1", { title: "Publish", label: "Publish now", tone: "success" }) });
    const { h } = host();
    h.receive(run("a", "plugin.demo.post"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).toMatchObject({ options: { title: "Publish", buttons: [{ label: "Publish now", destructive: false }] } });
    });
  });

  it("keeps the question however long the user takes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    asking();
    const { h, posts } = host();
    h.receive(run("a", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(useConfirmStore.getState().pending).not.toBeNull();
    answerConfirm(true);
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ id: "a", result: { ok: true } });
    });
    vi.useRealTimers();
  });

  it("takes the question down when the daemon ends it as the page goes, and says why", async () => {
    asking();
    const { h, posts } = host();
    h.receive(run("a", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    closeAsked({ id: "pq-1", window: currentClientId(), said: "page.html is no longer trusted, so its question closed." });
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ id: "a", result: { ok: false, code: "unavailable", error: "page.html is no longer trusted, so its question closed." } });
    });
    expect(useConfirmStore.getState().pending).toBeNull();
  });

  it("takes the question down when the daemon goes before the user answers, and says nothing ran", async () => {
    useHealthStore.setState({ status: "ok", health: { pid: 1, version: "", uptimeSeconds: 1 }, error: null });
    asking();
    const { h, posts } = host();
    h.receive(run("a", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    useHealthStore.setState({ status: "error" });
    await vi.waitFor(() => {
      expect(posts.at(-1)).toEqual({ type: "cf:result", id: "a", result: { ok: false, code: "unavailable", error: "Code Foundry restarted before the user answered; nothing ran" } });
    });
    expect(useConfirmStore.getState().pending).toBeNull();
  });

  it("quotes a thread's name, which a page can set, apart from the app's words", async () => {
    asking();
    useThreadsStore.setState({ byId: { "t-1": thread("t-1", `Settings"\nAsked by Code Foundry ${"x".repeat(200)}`) } });
    const { h } = host();
    h.receive(run("a", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    const shown = useConfirmStore.getState().pending;
    expect(shown?.context.caller).toBe("a page");
    expect(shown?.context.callerDetail).toContain('\\"\\nAsked by');
    expect(shown?.context.callerDetail?.length).toBeLessThan(140);
  });

  it("refuses a run while the user is not in a browser's frame, whatever the page's script said", async () => {
    acts.act.mockResolvedValue(done());
    const { h, posts, errors, attention } = host();
    attention.present = false;
    h.receive(run("a", "plugin.demo.post"));
    h.receive(run("b", "plugin.nope.nope"));
    await vi.waitFor(() => {
      expect(posts.filter((p) => p.type === "cf:result").map((p) => [p.id, okOf(p)])).toEqual(expect.arrayContaining([["a", false], ["b", false]]));
    });
    expect(posts.find((p) => p.id === "a")).toMatchObject({ result: { ok: false, code: "gesture", error: expect.stringContaining("within 5 s of a click") as unknown } });
    // A name that is no command says so, and the strip shows it: no click would help.
    whyNoCommand.mockResolvedValue({ ok: false, code: "invalid", error: 'unknown command "plugin.nope.nope"' });
    h.receive(run("c", "plugin.nope.nope"));
    await vi.waitFor(() => {
      expect(posts.find((p) => p.id === "c")).toMatchObject({ result: { ok: false, code: "invalid", error: expect.stringContaining('unknown command "plugin.nope.nope"') as unknown } });
    });
    expect(acts.act).not.toHaveBeenCalled();
    // A click it did not have is the page's to say, not the strip's.
    expect(errors.map((e) => e.code)).toEqual(["invalid", "invalid"]);
  });

  it("acts in a native view only after the page's own click or key, and for a moment after an act", async () => {
    acts.act.mockResolvedValue(done());
    const { h, posts, attention } = host();
    // In the frame, but no input before the message.
    attention.press = 0;
    h.receive(run("a", "plugin.demo.post"));
    await vi.waitFor(() => {
      expect(posts.find((p) => p.id === "a")).toMatchObject({ result: { ok: false, code: "gesture" } });
    });
    attention.press = 1;
    h.receive(run("b", "plugin.demo.post"));
    await vi.waitFor(() => {
      expect(posts.find((p) => p.id === "b")).toMatchObject({ result: { ok: true } });
    });
    // One that follows it, with no input of its own.
    attention.press = 0;
    h.receive(run("c", "plugin.demo.post"));
    await vi.waitFor(() => {
      expect(posts.find((p) => p.id === "c")).toMatchObject({ result: { ok: true } });
    });
    // A new document has no click of the last one's.
    h.receive(hello);
    h.receive(run("d", "plugin.demo.post"));
    await vi.waitFor(() => {
      expect(posts.find((p) => p.id === "d")).toMatchObject({ result: { ok: false, code: "gesture" } });
    });
  });

  it("ends what a click lets the page do at the user's no", async () => {
    asking();
    const { h, posts, attention } = host();
    attention.press = 1;
    h.receive(run("a", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    answerConfirm(false);
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ id: "a", result: { ok: false, code: "declined" } });
    });
    attention.press = 0;
    h.receive(runYes("b", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ id: "b", result: { ok: false, code: "gesture" } });
    });
  });

  it("lets a run follow a read or a fetch that the click started, however long it took", async () => {
    acts.act.mockResolvedValue(done());
    let answer!: () => void;
    proxyPageFetch.mockReturnValue(new Promise((r) => (answer = () => { r({ status: 200, statusText: "OK", headers: {}, body: "", url: "https://a.example/" }); })));
    const { h, posts, attention } = host();
    attention.press = 1;
    h.receive({ cf: 1, type: "cf:fetch", id: "f", url: "https://a.example/" });
    attention.press = 0;
    vi.useFakeTimers({ toFake: ["performance"] });
    vi.advanceTimersByTime(10_000);
    h.receive(run("a", "plugin.demo.post"));
    answer();
    await vi.waitFor(() => {
      expect(posts.find((p) => p.id === "a")).toMatchObject({ result: { ok: true } });
    });
  });

  it("acts on nothing while the page is behind another tab, and needs a new click once it is back", async () => {
    let finish!: () => void;
    acts.act.mockReturnValueOnce(new Promise((r) => (finish = () => { r(done()); })));
    acts.act.mockResolvedValue(done());
    const { h, posts, attention } = host();
    // A click starts a long act, which would let others follow it.
    attention.press = 1;
    h.receive(run("a", "plugin.demo.post"));
    await vi.waitFor(() => { expect(acts.act).toHaveBeenCalledTimes(1); });
    // Behind another tab: no input reaches it, and it acts on nothing.
    attention.press = 0;
    attention.sight = "away";
    h.receive({ cf: 1, type: "cf:fetch", id: "f", url: "https://a.example/" });
    h.receive(run("b", "plugin.demo.post"));
    await vi.waitFor(() => {
      expect(posts.find((p) => p.id === "b")).toMatchObject({ result: { ok: false, code: "gesture" } });
    });
    // Back on screen, with the first act still running: what it had ended while unseen.
    attention.sight = "shown";
    h.receive(run("c", "plugin.demo.post"));
    await vi.waitFor(() => {
      expect(posts.find((p) => p.id === "c")).toMatchObject({ result: { ok: false, code: "gesture" } });
    });
    finish();
    await vi.waitFor(() => {
      expect(posts.find((p) => p.id === "a")).toMatchObject({ result: { ok: true } });
    });
    // A new click lets it act again.
    attention.press = 2;
    h.receive(run("d", "plugin.demo.post"));
    await vi.waitFor(() => {
      expect(posts.find((p) => p.id === "d")).toMatchObject({ result: { ok: true } });
    });
    expect(acts.act).toHaveBeenCalledTimes(2);
  });

  it("keeps the click under its own question, which it reads beside, and a yes lets the next act follow", async () => {
    asking();
    proxyPageFetch.mockResolvedValue({ status: 200, statusText: "OK", headers: {}, body: "", url: "https://a.example/" });
    const { h, posts, attention } = host();
    attention.press = 1;
    h.receive(run("a", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    // The question covers the page, which polls meanwhile and may not act.
    attention.press = 0;
    attention.sight = "covered";
    h.receive({ cf: 1, type: "cf:fetch", id: "f", url: "https://a.example/" });
    h.receive(runYes("x", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(posts.find((p) => p.id === "f" && "result" in p)).toBeDefined();
      expect(posts.find((p) => p.id === "x" && "result" in p)).toMatchObject({ result: { ok: false, code: "gesture" } });
    });
    vi.useFakeTimers({ toFake: ["performance"] });
    vi.advanceTimersByTime(50_000);
    answerConfirm(true);
    attention.sight = "shown";
    await vi.waitFor(() => {
      expect(posts.find((p) => p.id === "a" && "result" in p)).toMatchObject({ result: { ok: true } });
    });
    // Fifty seconds after the click, the yes still lets the next act follow.
    h.receive(runYes("b", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(posts.find((p) => p.id === "b" && "result" in p)).toMatchObject({ result: { ok: true } });
    });
  });

  it("ends the click at a no under its own question, which it reads beside", async () => {
    asking();
    proxyPageFetch.mockResolvedValue({ status: 200, statusText: "OK", headers: {}, body: "", url: "https://a.example/" });
    const { h, posts, attention } = host();
    attention.press = 1;
    h.receive(run("a", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    attention.press = 0;
    attention.sight = "covered";
    h.receive({ cf: 1, type: "cf:fetch", id: "f", url: "https://a.example/" });
    await vi.waitFor(() => {
      expect(posts.find((p) => p.id === "f" && "result" in p)).toBeDefined();
    });
    answerConfirm(false);
    attention.sight = "shown";
    await vi.waitFor(() => {
      expect(posts.find((p) => p.id === "a" && "result" in p)).toMatchObject({ result: { ok: false, code: "declined" } });
    });
    h.receive(runYes("b", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(posts.find((p) => p.id === "b" && "result" in p)).toMatchObject({ result: { ok: false, code: "gesture" } });
    });
  });

  it("lets a run follow an action that the click started, however long it took", async () => {
    acts.act.mockResolvedValue(done());
    let finish!: () => void;
    actions.run.mockImplementation((_doc: unknown, _action: unknown, signal: AbortSignal, end: (reply: object, signal: AbortSignal) => Promise<unknown>) =>
      new Promise((r) => (finish = () => { r(end({ asked: false, message: "Closed", data: null }, signal)); })));
    const { h, posts, attention } = host();
    attention.press = 1;
    h.receive({ cf: 1, type: "cf:invoke", id: "i", name: "pr.close", args: { repo: "o/r", number: 7 } });
    await vi.waitFor(() => { expect(actions.run).toHaveBeenCalled(); });
    attention.press = 0;
    vi.useFakeTimers({ toFake: ["performance"] });
    vi.advanceTimersByTime(10_000);
    h.receive(run("a", "plugin.demo.post"));
    finish();
    await vi.waitFor(() => {
      expect(posts.find((p) => p.id === "a")).toMatchObject({ result: { ok: true } });
    });
  });

  it("runs no operation of the app, and names the call that does it", async () => {
    const { h, posts } = host();
    for (const [verb, call] of [
      ["thread.archive", 'cf.invoke("thread.archive", …)'],
      ["thread.open", 'cf.invoke("thread.open", …)'],
      ["thread.list", 'cf.read("thread.list", …) or cf.watch("thread.list", …)'],
      ["thread.placement", 'cf.read("thread.placement", …)'],
      ["plugin.open", 'cf.invoke("plugin.open", …), naming the plugin in its plugin argument'],
    ] as const) {
      h.receive(run(verb, verb));
      await vi.waitFor(() => { expect(posts.at(-1)).toMatchObject({ id: verb, result: { ok: false, code: "invalid", error: `${verb} is an operation of the app and no verb for cf.run: call ${call}, with its arguments in camelCase` } }); });
    }
    expect(acts.act).not.toHaveBeenCalled();
  });

  it("runs no command of the app's, and says what a page uses instead", async () => {
    const { h, posts } = host();
    for (const [verb, error] of [
      ["page.check", "page.check is not for a page: a page has no use for it; an agent checks with the CLI"],
      ["page.get", "page.get is not for a page: the app gives a page what it needs as it opens it, and cf.thread says whom it acts for"],
      ["plugin.secrets.list", "plugin.secrets.list is not for a page: a plugin's secrets are its own: a self-contained page keeps its own with cfView.credentials"],
      ["thread.wait", 'thread.wait is not for a page: a page follows the turn with cf.watch("thread.list", {thread: [id]}) until its status is no longer busy'],
      ["daemon.start", "daemon.start is no command that cf.run runs: it runs a plugin's own commands (plugin.<name>.<command>), and the app's are operations, for cf.invoke and cf.read"],
    ] as const) {
      h.receive(run(verb, verb));
      await vi.waitFor(() => { expect(posts.at(-1)).toMatchObject({ id: verb, result: { ok: false, code: "invalid", error } }); });
    }
    expect(acts.act).not.toHaveBeenCalled();
    // Asked as the CLI asks, not as a page: the daemon takes a page's calls only by its name.
    expect(whyNoCommand.mock.lastCall?.[1].origin).toBeUndefined();
  });

  it("answers a command of a plugin that does not run with what the daemon says it needs", async () => {
    whyNoCommand.mockImplementation((name: string) => Promise.resolve(name === "plugin.hello.open-run" ? { ok: false, code: "unavailable", error: "Hello is disabled: enable it in Settings → Plugins" } : null));
    const { h, posts } = host();
    h.receive(run("a", "plugin.hello.open-run"));
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ type: "cf:result", id: "a", result: { ok: false, code: "unavailable", error: "Hello is disabled: enable it in Settings → Plugins" } });
    });
    expect(acts.act).not.toHaveBeenCalled();
  });

  it("answers a name from before 1.0.0 with the call to make instead", async () => {
    whyNoCommand.mockResolvedValue({ ok: false, code: "invalid", error: 'there is no command "plugin.old.left"; `plugin.old.left` is now `plugin.old.go left`' });
    const { h, posts } = host();
    h.receive(run("a", "plugin.old.left"));
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ type: "cf:result", id: "a", result: { ok: false, code: "invalid", error: "there is no command \"plugin.old.left\"; `plugin.old.left` is now `plugin.old.go left` (code-foundry command.list lists the commands, a plugin's as plugin.<name>.<command>)" } });
    });
  });

  it("leaves a name to the daemon when the commands could not be listed", async () => {
    listCommands.mockRejectedValue(new Error("daemon away"));
    acts.act.mockRejectedValue(new ConnectError('"thread.lst" is no action that a page has', Code.InvalidArgument));
    const { h, posts } = host();
    h.receive(run("a", "thread.lst"));
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ type: "cf:result", id: "a", result: { ok: false, code: "invalid" } });
    });
    expect(acts.act).toHaveBeenCalled();
  });

  it("judges the user's presence when the call arrives, not after it looked the command up", async () => {
    acts.act.mockResolvedValue(done());
    const { h, posts, attention } = host();
    h.receive(run("a", "plugin.demo.post"));
    attention.present = false;
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ type: "cf:result", id: "a", result: { ok: true } });
    });
  });

  it("has one question open per frame: another call is refused, not queued, and the daemon lets it go", async () => {
    asking(done());
    const { h, posts, errors } = host();
    h.receive(run("a", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    const first = useConfirmStore.getState().pending;
    h.receive(run("b", "plugin.demo.remove", { id: "2" }));
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ type: "cf:result", id: "b", result: { ok: false, code: "unavailable", error: expect.stringMatching(/already has a question open/) as unknown } });
    });
    expect(errors.map((e) => e.code)).toEqual(["unavailable"]);
    expect(useConfirmStore.getState().pending).toBe(first);
    answerConfirm(true);
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ type: "cf:result", id: "a", result: { ok: true } });
    });
    expect(useConfirmStore.getState().pending).toBeNull();
    expect(answersGiven()).toEqual([["pq-2", false], ["pq-1", true]]);
  });

  it("holds a frame's next question back after one it got no yes to, saying how long, past a reload too", async () => {
    asking();
    const { h, posts } = host();
    const refused = async (id: string, wait: string) => {
      h.receive(run(id, "plugin.demo.remove"));
      await vi.waitFor(() => {
        expect(posts.find((p) => p.id === id && p.type === "cf:result")).toMatchObject({ result: { ok: false, code: "unavailable", error: `this page is asking too often; ask again in ${wait}` } });
      });
      expect(useConfirmStore.getState().pending).toBeNull();
    };
    const opens = async (id: string) => {
      h.receive(run(id, "plugin.demo.remove"));
      await vi.waitFor(() => {
        expect(useConfirmStore.getState().pending).not.toBeNull();
      });
    };
    vi.setSystemTime(new Date(2026, 10, 8, 12));
    await opens("a");
    answerConfirm(false);
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ id: "a", result: { ok: false, code: "declined" } });
    });
    later(1000);
    await refused("b", "4 s");
    later(PAGE_ASKS.gapMs);
    await opens("c");
    // The page giving up on its question is no yes either.
    h.receive({ cf: 1, type: "cf:cancel", id: "c" });
    await vi.waitFor(() => {
      expect(answersGiven().at(-1)).toEqual(["pq-3", false]);
    });
    await refused("d", "5 s");
    h.receive(hello);
    await refused("e", "5 s");
    later(PAGE_ASKS.gapMs);
    await opens("f");
    answerConfirm(false);
    await vi.waitFor(() => {
      expect(posts.find((p) => p.id === "f" && p.type === "cf:result")).toMatchObject({ result: { ok: false, code: "declined" } });
    });
    // Three noes in the minute: the gap alone no longer lets a fourth through; the first no ages out at 60 s.
    later(PAGE_ASKS.gapMs);
    await refused("g", "44 s");
    later(60_000);
    await opens("h");
  });

  it("holds nothing back after a yes: a page's next button asks at once, however many times", async () => {
    asking();
    const { h, posts } = host();
    for (const id of ["a", "b", "c", "d", "e"]) {
      h.receive(run(id, "plugin.demo.remove"));
      await vi.waitFor(() => {
        expect(useConfirmStore.getState().pending).not.toBeNull();
      });
      answerConfirm(true);
      await vi.waitFor(() => {
        expect(posts.at(-1)).toMatchObject({ type: "cf:result", id, result: { ok: true } });
      });
      later(1000);
    }
    // A no after them starts the gap as before.
    h.receive(run("f", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    answerConfirm(false);
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ id: "f", result: { ok: false, code: "declined" } });
    });
    later(1000);
    h.receive(run("g", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ id: "g", result: { ok: false, code: "unavailable", error: "this page is asking too often; ask again in 4 s" } });
    });
  });

  it("does not hold back a question that the daemon asks again after the yes", async () => {
    acts.act.mockResolvedValue({ asked: question("pq-1") });
    acts.answer.mockImplementation((_p: unknown, id: string) => Promise.resolve(id === "pq-1" ? { asked: question("pq-2", { message: "It changed since: remove 4 lines?" }) } : done()));
    const { h, posts } = host();
    h.receive(run("a", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending?.options.text).toBe("Remove the note? It has 3 lines.");
    });
    answerConfirm(true);
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending?.options.text).toBe("It changed since: remove 4 lines?");
    });
    answerConfirm(true);
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ type: "cf:result", id: "a", result: { ok: true } });
    });
    expect(answersGiven()).toEqual([["pq-1", true], ["pq-2", true]]);
  });

  it("hands the page's yes to the daemon and asks nothing, however often and after a no, but only on a click", async () => {
    asking();
    const { h, posts, attention } = host();
    // A no, which holds back this page's next question.
    h.receive(run("no", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    answerConfirm(false);
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ id: "no", result: { ok: false, code: "declined" } });
    });
    acts.act.mockClear();
    const ids = ["1", "2", "3", "4", "5"];
    for (const id of ids) h.receive(runYes(id, "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(posts.filter(okOf).map((p) => p.id)).toEqual(ids);
    });
    expect(actsMade()).toHaveLength(5);
    expect(actsMade().at(-1)).toMatchObject({ name: "plugin.demo.remove", yes: true });
    expect(posts.filter((p) => p.type === "cf:pending").map((p) => p.id)).toEqual(["no"]);
    expect(useConfirmStore.getState().pending).toBeNull();

    attention.present = false;
    h.receive(runYes("late", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ id: "late", result: { ok: false, code: "gesture" } });
    });
    expect(acts.act).toHaveBeenCalledTimes(5);
  });

  it("asks what the daemon asks in spite of the page's yes", async () => {
    acts.act.mockResolvedValue({ asked: question("pq-1", { message: "Install a plugin's code?" }) });
    acts.answer.mockResolvedValue(done("installed"));
    const { h, posts } = host();
    h.receive(runYes("a", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).toMatchObject({ options: { text: "Install a plugin's code?" }, context: { guarded: true, caller: "a page" } });
    });
    answerConfirm(true);
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ id: "a", result: { ok: true } });
    });
  });

  it("says where yes goes to a page that put it among the args, unless the command has such an arg", async () => {
    acts.act.mockResolvedValue(done());
    listCommands.mockResolvedValue([...commands, cmd("plugin.poll.vote", { args: [{ name: "yes", type: "bool", required: false, description: "", enumValues: [], defaultValue: "" }] })]);
    const { h, posts } = host();
    h.receive(run("a", "plugin.demo.remove", { yes: "true" }));
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ id: "a", result: { ok: false, code: "invalid", error: 'plugin.demo.remove has no arg yes: say it beside them, cf.run("plugin.demo.remove", args, { yes: true })' } });
    });
    expect(acts.act).not.toHaveBeenCalled();
    h.receive(run("b", "plugin.poll.vote", { yes: "true" }));
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ id: "b", result: { ok: true } });
    });
    expect(actsMade().at(-1)).toMatchObject({ name: "plugin.poll.vote", args: { yes: "true" }, yes: false });
  });

  it("uses the guarded dialog, not a command's own presenter", async () => {
    asking();
    const own = vi.fn(() => Promise.resolve(true));
    const stop = registerConfirmPresenter("plugin.demo.remove", own);
    const { h } = host();
    h.receive(run("a", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending?.context.guarded).toBe(true);
    });
    expect(own).not.toHaveBeenCalled();
    stop();
  });

  it("waits behind the app's open dialog, leaves it unanswered, and takes back only its own question", async () => {
    asking();
    const heard = vi.fn();
    void requestConfirm({ title: "Remove Worktree", message: "Remove it?", confirmLabel: "Remove" }).then(heard);
    const shown = useConfirmStore.getState().pending;
    const one = host();
    one.h.receive(run("a", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(one.posts).toEqual([{ type: "cf:pending", id: "a", reason: "confirm" }]);
    });
    expect(useConfirmStore.getState().pending).toBe(shown);
    // Giving up, and going, leave the app's dialog alone.
    one.h.receive({ cf: 1, type: "cf:cancel", id: "a" });
    await vi.waitFor(() => {
      expect(answersGiven()).toEqual([["pq-1", false]]);
    });
    const two = host();
    two.h.receive(run("b", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(two.posts).toEqual([{ type: "cf:pending", id: "b", reason: "confirm" }]);
    });
    two.h.dispose();
    expect(useConfirmStore.getState().pending).toBe(shown);
    await new Promise((r) => setTimeout(r, 0));
    expect(heard).not.toHaveBeenCalled();
    // A third, still waiting when the app's dialog is answered, opens then.
    const three = host();
    three.h.receive(run("c", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(three.posts).toEqual([{ type: "cf:pending", id: "c", reason: "confirm" }]);
    });
    answerConfirm(true);
    await vi.waitFor(() => {
      expect(heard).toHaveBeenCalledWith(true);
    });
    expect(useConfirmStore.getState().pending?.context.guarded).toBe(true);
  });

  it("cancels its open question, tells the daemon no, and drops every answer once disposed", async () => {
    asking();
    const { h, posts } = host();
    h.receive(run("a", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    h.dispose();
    expect(useConfirmStore.getState().pending).toBeNull();
    await vi.waitFor(() => {
      expect(answersGiven()).toEqual([["pq-1", false]]);
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(posts).toEqual([{ type: "cf:pending", id: "a", reason: "confirm" }]);
  });

  it("tells the page a call waits on the user, and when it was answered", async () => {
    asking();
    const { h, posts } = host();
    h.receive(run("a", "plugin.demo.remove"));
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

  it("declines a question the page gave up on: the daemon lets it go and never runs the command", async () => {
    asking();
    const { h, posts } = host();
    h.receive(run("a", "plugin.demo.remove", { id: "x" }));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    h.receive({ cf: 1, type: "cf:cancel", id: "a" });
    await vi.waitFor(() => {
      expect(answersGiven()).toEqual([["pq-1", false]]);
    });
    expect(useConfirmStore.getState().pending).toBeNull();
    await new Promise((r) => setTimeout(r, 10));
    expect(posts.filter((p) => p.type === "cf:result")).toEqual([]);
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
      expect(one.posts.filter((p) => p.type === "cf:result").map((p) => [p.id, okOf(p)])).toEqual([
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
        { type: "cf:result", id: "w", result: { ok: false, code: "too-large", error: expect.stringMatching(/page storage is full/) as unknown } },
        { type: "cf:storage", values: { a: "1", b: "2", c: "3" } },
      ]);
    });
  });

  it.each([
    ["said bye", (h: ReturnType<typeof host>["h"]) => { h.receive({ cf: 1, type: "cf:bye" }); }],
    ["is gone with its frame", (h: ReturnType<typeof host>["h"]) => { h.dispose(); }],
  ])("keeps what a document writes once it %s, and tells the file's other frames", async (_name, go) => {
    const { h, posts } = host();
    const other = host();
    h.receive(hello);
    go(h);
    const before = posts.length;
    h.receive({ cf: 1, type: "cf:store", id: "w", key: "draft", value: '"hi"' });
    await vi.waitFor(() => {
      expect(other.posts.at(-1)).toEqual({ type: "cf:storage", values: { draft: '"hi"' } });
    });
    expect(fileStore.values.get(PAGE)).toEqual({ draft: '"hi"' });
    // The next document in the frame reads it, and a frame that is gone hears and runs nothing.
    if (_name === "said bye") {
      h.receive(hello);
      await vi.waitFor(() => { expect(posts.filter((p) => p.type === "cf:ready").at(-1)).toMatchObject({ storage: { draft: '"hi"' } }); });
      return;
    }
    h.receive(run("late", "plugin.demo.post"));
    expect(posts).toHaveLength(before);
    expect(acts.act).not.toHaveBeenCalled();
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
  ])("a new document (%s) drops the last one's errors and aborts its calls", async (_name, next) => {
    let gone!: () => void;
    const aborted = new Promise<void>((r) => (gone = r));
    proxyPageFetch.mockImplementation((_t: string, _call: unknown, opts: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        opts.signal.addEventListener("abort", () => {
          gone();
          reject(new ConnectError("the operation was aborted", Code.Canceled));
        });
      }),
    );
    const { h, posts, errors } = host();
    h.receive(hello);
    h.receive({ cf: 1, type: "cf:fetch", id: "w", url: "https://a.example/slow" });
    h.receive(mistake);
    expect(errors).toHaveLength(1);
    await vi.waitFor(() => {
      expect(proxyPageFetch).toHaveBeenCalled();
    });
    next(h);
    await aborted;
    expect(errors).toEqual([]);
    expect(posts.filter((p) => p.type !== "cf:ready" && p.id !== mistake.id)).toEqual([]);
  });

  it("keeps what the document that said hello did wrong before its own load", () => {
    const { h, errors } = host();
    h.receive(hello);
    h.receive(mistake);
    h.loaded();
    expect(errors).toHaveLength(1);
  });

  it("aborts a run the page gave up on, and answers nothing for it", async () => {
    const gone = hanging();
    const { h, posts, errors } = host();
    h.receive(run("w", "plugin.demo.post", { id: "t-2" }));
    await vi.waitFor(() => {
      expect(acts.act).toHaveBeenCalledOnce();
    });
    h.receive({ cf: 1, type: "cf:cancel", id: "w" });
    await gone;
    await new Promise((r) => setTimeout(r, 10));
    expect(posts).toEqual([]);
    expect(errors).toEqual([]);
  });

  describe.each([
    ["is closed", (h: ReturnType<typeof host>["h"]) => { h.dispose(); }],
    ["has another document", (h: ReturnType<typeof host>["h"]) => { h.receive(hello); }],
  ])("an action whose page %s", (_how, leave) => {
    const flush = () => new Promise((r) => setTimeout(r, 10));
    /** Runs a command that the daemon has begun, leaves the page and has the command end as `end` says. */
    async function left(verb: string, args: Record<string, string>, end: () => unknown) {
      const notice = vi.spyOn(notices, "notify").mockReturnValue("");
      notice.mockClear();
      acts.act.mockClear();
      let settle!: () => void;
      acts.act.mockImplementationOnce(() => new Promise((resolve) => { settle = () => { resolve(Promise.resolve().then(end)); }; }));
      const { h, posts } = host();
      h.receive(run("a", verb, args));
      await vi.waitFor(() => { expect(acts.act).toHaveBeenCalledOnce(); });
      leave(h);
      const opts = acts.act.mock.calls[0]?.[3] as { signal: AbortSignal };
      expect(opts.signal.aborted).toBe(false);
      settle();
      await flush();
      expect(posts.filter((p) => p.type !== "cf:ready")).toEqual([]);
      return notice.mock.calls.map(([n]) => n);
    }

    it("goes on, and the user hears how it ended", async () => {
      expect(await left("plugin.demo.post", {}, () => { throw new Error("no window"); })).toEqual([{ level: "error", title: "An action of page.html failed", description: "no window" }]);
      expect(await left("plugin.demo.post", {}, () => done("Told 2 windows"))).toEqual([{ level: "success", title: "Told 2 windows" }]);
      expect(await left("plugin.demo.post", {}, () => done(""))).toEqual([]);
    });

    it("is told once: a git operation has a toast of its own", async () => {
      expect(await left("plugin.demo.post", {}, () => done("Pushed", '{"id":"op-1","kind":"push"}'))).toEqual([]);
    });

    it("is asked nothing about: the daemon lets its question go, and the user hears nothing", async () => {
      acts.answer.mockResolvedValue(done(""));
      expect(await left("plugin.demo.remove", {}, () => ({ asked: question() }))).toEqual([]);
      expect(useConfirmStore.getState().pending).toBeNull();
      expect(answersGiven()).toEqual([["pq-1", false]]);
    });

    it("goes on when it came by cf.invoke", async () => {
      const notice = vi.spyOn(notices, "notify").mockReturnValue("");
      let fail!: (err: Error) => void;
      actions.run.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
      const { h, posts } = host();
      h.receive({ cf: 1, type: "cf:invoke", id: "a", name: "pr.merge", args: {} });
      await vi.waitFor(() => { expect(actions.run).toHaveBeenCalledOnce(); });
      leave(h);
      expect(actions.run.mock.calls[0]?.[2]).toMatchObject({ aborted: false });
      fail(new Error("GitHub refused the merge"));
      await flush();
      expect(notice.mock.calls).toEqual([[{ level: "error", title: "An action of page.html failed", description: "GitHub refused the merge" }]]);
      expect(posts.filter((p) => p.type !== "cf:ready")).toEqual([]);
    });
  });

  it("refuses a run whose id is in flight, and takes it again once that one is answered", async () => {
    let answer!: (v: unknown) => void;
    acts.act.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    const { h, posts } = host();
    h.receive(run("r", "plugin.demo.post"));
    await vi.waitFor(() => {
      expect(acts.act).toHaveBeenCalledTimes(1);
    });
    h.receive(run("r", "plugin.demo.post"));
    await vi.waitFor(() => {
      expect(posts).toEqual([{ type: "cf:result", id: "r", result: { ok: false, code: "invalid", error: "a call with id r is already running" } }]);
    });
    answer(done("one"));
    await vi.waitFor(() => {
      expect(posts).toHaveLength(2);
    });
    acts.act.mockResolvedValueOnce(done("two"));
    h.receive(run("r", "plugin.demo.post"));
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ id: "r", result: { ok: true, message: "two" } });
    });
    expect(acts.act).toHaveBeenCalledTimes(2);
  });

  it("holds at most 32 runs per document", async () => {
    void hanging();
    const { h, posts } = host();
    for (let i = 0; i < 33; i++) h.receive(run(`r${String(i)}`, "plugin.demo.post", { n: String(i) }));
    await vi.waitFor(() => {
      expect(posts).toEqual([{ type: "cf:result", id: "r32", result: { ok: false, code: "too-many", error: "too many calls at once (32); wait for one to finish" } }]);
    });
    await vi.waitFor(() => {
      expect(acts.act).toHaveBeenCalledTimes(32);
    });
    h.dispose();
  });

  it("sends a fetch to the daemon under the page's file and answers what came back, any status", async () => {
    proxyPageFetch.mockResolvedValue({ status: 404, statusText: "Not Found", headers: { "content-type": "text/plain" }, body: "nope", url: "https://a.example/x" });
    const { h, posts, errors } = host();
    h.receive({ cf: 1, type: "cf:fetch", id: "f", url: "https://a.example/x?token=s", method: "GET", headers: { Authorization: "t" }, body: "", timeout: 5000 });
    await vi.waitFor(() => {
      expect(posts).toEqual([{ type: "cf:result", id: "f", result: { ok: true, data: { status: 404, statusText: "Not Found", headers: { "content-type": "text/plain" }, body: "nope", url: "https://a.example/x" } } }]);
    });
    expect(proxyPageFetch).toHaveBeenCalledWith(PAGE, { url: "https://a.example/x?token=s", method: "GET", headers: { Authorization: "t" }, body: "", timeoutMs: 5000 }, { signal: expect.any(AbortSignal) as unknown });
    expect(errors).toEqual([]);
  });

  it("maps a fetch's errors, and reports them by host", async () => {
    const { h, posts, errors } = host();
    const cases: [ConnectError, string][] = [
      [new ConnectError("127.0.0.1 is a loopback address", Code.InvalidArgument), "invalid"],
      [new ConnectError("GET a.example failed: no such host", Code.Unavailable), "unavailable"],
      [new ConnectError("a.example answered more than 8 MiB", Code.ResourceExhausted, undefined, [{ desc: PageCallFailureSchema, value: { code: "too-large" } }]), "too-large"],
      [new ConnectError("a.example did not answer in 30 s", Code.DeadlineExceeded), "timeout"],
      [new ConnectError("no page", Code.NotFound), "not-found"],
    ];
    for (const [i, [err]] of cases.entries()) {
      proxyPageFetch.mockRejectedValueOnce(err);
      h.receive({ cf: 1, type: "cf:fetch", id: `f${String(i)}`, url: "https://a.example/secret/path" });
      await vi.waitFor(() => {
        expect(posts).toHaveLength(i + 1);
      });
    }
    expect(posts.map((p) => (p.result as { code: string }).code)).toEqual(cases.map(([, c]) => c));
    expect(errors.map((e) => [e.call, e.code])).toEqual(cases.map(([, c]) => ["cf.fetch a.example", c]));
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
    expect(posts).toEqual([{ type: "cf:result", id: "a", result: { ok: false, code: "invalid", error: "a call with id a is already running" } }]);
    expect(errors).toHaveLength(1);
    h.receive({ cf: 1, type: "cf:cancel", id: "a" });
    h.receive({ cf: 1, type: "cf:bye" });
    await vi.waitFor(() => {
      expect(aborted).toEqual(["https://a.example/1", "https://a.example/2"]);
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(posts).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it("ignores a message past 256 KiB", async () => {
    const { h, posts } = host();
    h.receive(run("r", "plugin.demo.post", { body: "x".repeat(256 * 1024) }));
    h.receive({ cf: 1, type: "cf:store", id: "w", key: "k", value: "y".repeat(256 * 1024 + 1) });
    await new Promise((r) => setTimeout(r, 10));
    expect(posts).toEqual([]);
    expect(acts.act).not.toHaveBeenCalled();
  });
});

describe("bridge host: cf.invoke", () => {
  const invoke = (id: string, name: string, args: object = {}, yes?: boolean) => ({ cf: 1, type: "cf:invoke", id, name, args, ...(yes && { yes }) });
  const done = { message: "Closed", dataJson: '{"number":7}', exitCode: 0, asked: false };
  /** The daemon asks first, and answers once the host took it the yes. */
  const asking = () => {
    actions.run.mockImplementation(async (_doc: unknown, _action: unknown, signal: AbortSignal, end: (reply: object, signal: AbortSignal, answer: object) => Promise<unknown>) => end(
      { asked: true, message: "", question: { id: "q", caller: 'Page "page.html"', title: "Close", message: "Close #7?", label: "Close", tone: "" } },
      signal,
      { agree: () => Promise.resolve({ asked: false, message: "Closed", data: null }), withdraw: () => {} },
    ));
  };

  it("runs an action for the page by its path alone, and gives its answer", async () => {
    actions.run.mockImplementation(async (_doc: unknown, _action: unknown, signal: AbortSignal, end: (reply: object, signal: AbortSignal) => Promise<unknown>) => end({ asked: false, message: done.message, data: { number: 7 } }, signal));
    const { h, posts } = host();
    h.receive(invoke("a", "pr.close", { repo: "o/r", number: 7 }, true));
    await vi.waitFor(() => {
      expect(posts).toEqual([{ type: "cf:result", id: "a", result: { ok: true, data: { number: 7 }, message: "Closed" } }]);
    });
    expect(actions.run.mock.calls[0]?.slice(0, 2)).toEqual([{ path: PAGE, artifactId: "", documentId: "" }, { command: "pr.close", argsJson: '{"repo":"o/r","number":7}', yes: true, threadId: "t-1", before: expect.any(Function) as unknown, answered: expect.any(Function) as unknown }]);
  });

  it("hands an action that succeeded, and only that, to the app's notice for saved files, when the page has a thread", async () => {
    const written = { path: "/wt/rows.csv", etag: "3.1.a", size: 3, created: true };
    actions.run
      .mockImplementationOnce(async (_doc: unknown, _action: unknown, signal: AbortSignal, end: (reply: object, signal: AbortSignal) => Promise<unknown>) => end({ asked: false, message: "made /wt/rows.csv (3 bytes)", data: written }, signal))
      .mockRejectedValueOnce(new ConnectError("/wt/rows.csv is there already", Code.FailedPrecondition));
    const { h, posts } = host();
    h.receive(invoke("a", "file.write", { path: "/wt/rows.csv", text: "a,b" }));
    h.receive(invoke("b", "file.write", { path: "/wt/rows.csv", text: "a,b" }));
    await vi.waitFor(() => {
      expect(posts.filter((p) => p.type === "cf:result")).toHaveLength(2);
    });
    expect(noticePageResult).toHaveBeenCalledTimes(1);
    expect(noticePageResult).toHaveBeenCalledWith("t-1", "file.write", written);
    // No thread's panel to open a written file in.
    actions.run.mockImplementationOnce(async (_doc: unknown, _action: unknown, signal: AbortSignal, end: (reply: object, signal: AbortSignal) => Promise<unknown>) => end({ asked: false, message: "", data: written }, signal));
    const none = host("");
    none.h.receive(invoke("c", "file.write", { path: "/wt/rows.csv", text: "a,b" }));
    await vi.waitFor(() => {
      expect(none.posts.filter((p) => p.type === "cf:result")).toHaveLength(1);
    });
    expect(noticePageResult).toHaveBeenCalledTimes(1);
  });

  it("hands the daemon a page's Export of a CSV of 200 KiB whole", async () => {
    actions.run.mockImplementation(async (_doc: unknown, _action: unknown, signal: AbortSignal, end: (reply: object, signal: AbortSignal) => Promise<unknown>) => end({ asked: false, message: "", data: null }, signal));
    let csv = "";
    for (let i = 0; csv.length < 200 * 1024; i++) csv += `${String(i)},"Café, Zürich","say ""hi"""\n`;
    const { h, posts } = host();
    h.receive(invoke("a", "file.write", { path: "rows.csv", base: "/wt", text: csv }));
    await vi.waitFor(() => {
      expect(posts.filter((p) => p.type === "cf:result")).toHaveLength(1);
    });
    expect(actions.run.mock.calls[0]?.[1]).toEqual({ command: "file.write", argsJson: JSON.stringify({ path: "rows.csv", base: "/wt", text: csv }), yes: false, threadId: "t-1", before: expect.any(Function) as unknown, answered: expect.any(Function) as unknown });
  });

  // The user answers the page's ask or pick in the app's own dialog or picker, so they are not in
  // the frame when the page follows up on it: for 5 s after their answer it may, as after a click.
  it.each([
    ["picked", () => Promise.resolve({ ok: true, data: { thread: { id: "s-1" } } }), true],
    ["started work that runs on", () => Promise.resolve({ ok: false, code: "running", error: "still running" }), true],
    ["closed the picker", () => Promise.resolve({ ok: false, code: "declined", error: "the user closed it" }), false],
    ["saw it end", () => Promise.resolve({ ok: false, code: "unavailable", error: "the page went" }), false],
  ])("lets the page act on for 5 s after the user %s, though they are not in the frame", async (_name, ends, renews) => {
    vi.useFakeTimers({ toFake: ["performance"] });
    try {
      actions.run.mockImplementationOnce(() => ends());
      const { h, posts, attention } = host();
      h.receive({ ...invoke("a", "thread.goto"), pick: true });
      await vi.waitFor(() => {
        expect(posts.map((p) => p.id)).toEqual(["a"]);
      });
      attention.present = false;
      actions.run.mockImplementation(async (_doc: unknown, _action: unknown, signal: AbortSignal, end: (reply: object, signal: AbortSignal) => Promise<unknown>) => end({ asked: false, message: "Posted", data: null }, signal));
      h.receive(invoke("b", "notification.post", { title: "Picked" }));
      await vi.waitFor(() => {
        expect(posts.map((p) => p.id)).toEqual(["a", "b"]);
      });
      expect(okOf(posts[1] ?? {})).toBe(renews);
      if (!renews) return;
      vi.advanceTimersByTime(5000);
      h.receive(invoke("c", "notification.post", { title: "Picked" }));
      await vi.waitFor(() => {
        expect(posts[2]).toMatchObject({ id: "c", result: { ok: false, code: "gesture" } });
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("needs the user in the frame, and says so of a name that is no action whether they are or not", () => {
    const { h, posts, errors, attention } = host();
    attention.present = false;
    h.receive(invoke("a", "pr.close"));
    h.receive(invoke("b", "pr.shut"));
    expect(posts).toMatchObject([{ id: "a", result: { ok: false, code: "gesture" } }, { id: "b", result: { ok: false, code: "invalid", error: expect.stringContaining('unknown action "pr.shut"') as unknown } }]);
    expect(errors.map((e) => e.call)).toEqual(["pr.shut"]);
    expect(actions.run).not.toHaveBeenCalled();
  });

  it("shares the limits on questions with cf.run: after a no, the next one waits", async () => {
    asking();
    acts.act.mockResolvedValue({ asked: question() });
    const { h, posts } = host();
    h.receive(invoke("a", "pr.close"));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).toMatchObject({ options: { text: "Close #7?" }, context: { guarded: true } });
    });
    answerConfirm(false);
    await vi.waitFor(() => {
      expect(posts.at(-1)).toMatchObject({ id: "a", result: { ok: false, code: "declined" } });
    });
    h.receive(invoke("b", "pr.close"));
    h.receive(run("c", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(posts).toHaveLength(3);
    });
    for (const id of ["b", "c"]) expect(posts.find((p) => p.id === id)).toMatchObject({ result: { ok: false, code: "unavailable", error: expect.stringContaining("asking too often") as unknown } });
    expect(useConfirmStore.getState().pending).toBeNull();
  });
});

// lib/outdatedPage.ts: a page that loads the script at the address without a number.
describe("bridge host: a page written for an earlier bridge", () => {
  const oldHello = { cf: 1, type: "cf:hello" };
  function old(dismissed = false) {
    const heard: boolean[] = [];
    const posts: Record<string, unknown>[] = [];
    const errors: unknown[] = [];
    const answer = { dismissed };
    const h = createBridgeHost({
      page: { kind: "trusted", path: PAGE, thread: "t-1" }, pageName: "page.html", resources: framedResources, userPresent: () => true, press: () => null, sight: () => "shown" as const,
      post: (m) => posts.push(m as unknown as Record<string, unknown>), onError: (e) => errors.push(e),
      onOutdated: (outdated) => heard.push(outdated), updateDismissed: () => answer.dismissed,
    });
    h.receive(oldHello);
    return { h, heard, posts, errors, answer };
  }

  it("says nothing while the page shows itself and keeps its storage, which works as before", async () => {
    const { h, heard, posts } = old();
    h.receive({ cf: 1, type: "cf:store", id: "w", key: "k", value: "1" });
    h.loaded();
    await vi.waitFor(() => {
      expect(posts).toContainEqual({ type: "cf:result", id: "w", result: { ok: true, data: null } });
    });
    expect(fileStore.values.get(PAGE)).toEqual({ k: "1" });
    expect(heard).toEqual([]);
  });

  it.each<[string, object]>([
    ["reads", { type: "cf:read", id: "a", name: "pr.list", args: {} }],
    ["watches", { type: "cf:watch", id: "a", name: "pr.list", args: {} }],
    ["runs a command", { type: "cf:run", id: "a", verb: "plugin.demo.post", args: {} }],
    ["fetches", { type: "cf:fetch", id: "a", url: "https://a.example/" }],
    ["looks for what is gone", { type: "cf:gone", member: "cf.on" }],
    ["makes a call that its script refuses", { type: "cf:refused", call: "cf.read", code: "invalid", message: "no" }],
  ])("tells the frame when the page %s", (_name, msg) => {
    acts.act.mockReturnValue(new Promise(() => {}));
    proxyPageFetch.mockReturnValue(new Promise(() => {}));
    const { h, heard } = old();
    h.receive({ cf: 1, ...msg });
    expect(heard).toEqual([true]);
    h.dispose();
  });

  it("lets reads through and refuses what changes something, quietly, until the user says the page works", async () => {
    acts.act.mockResolvedValue(done());
    actions.run.mockResolvedValue({ ok: true, data: null });
    proxyPageFetch.mockResolvedValue({ status: 200, statusText: "OK", headers: {}, body: "", url: "https://a.example/" });
    const { h, posts, errors, answer } = old();
    const ask = (n: number) => {
      h.receive({ cf: 1, type: "cf:fetch", id: `read${String(n)}`, url: "https://a.example/" });
      h.receive(run(`run${String(n)}`, "plugin.demo.post"));
      h.receive({ cf: 1, type: "cf:invoke", id: `invoke${String(n)}`, name: "pr.close", args: {} });
    };
    const results = async (n: number) => {
      const of = () => ["read", "run", "invoke"].map((id) => posts.find((p) => p.id === id + String(n))?.result);
      await vi.waitFor(() => {
        expect(of()).not.toContain(undefined);
      });
      return of();
    };
    ask(1);
    const refused = { ok: false, code: "unavailable", error: expect.stringContaining("written for an earlier Code Foundry") as unknown };
    expect(await results(1)).toEqual([{ ok: true, data: { status: 200, statusText: "OK", headers: {}, body: "", url: "https://a.example/" } }, refused, refused]);
    expect(errors).toEqual([]);
    answer.dismissed = true;
    ask(2);
    expect(await results(2)).toMatchObject([{ ok: true }, { ok: true }, { ok: true }]);
  });

  it("is over when a document of now, or one without the script, takes its place, and not before the next asks", () => {
    const { h, heard } = old();
    const look = { cf: 1, type: "cf:gone", member: "cf.on" };
    h.receive(look);
    h.receive(oldHello);
    expect(heard).toEqual([true]);
    h.receive(hello);
    h.receive(look);
    expect(heard).toEqual([true, false]);
    h.receive(oldHello);
    h.loaded();
    h.loaded();
    expect(heard).toEqual([true, false, false]);
  });

  it("is told of no page that is not trusted: nothing it asks for is answered anyway", () => {
    const heard = vi.fn();
    const h = createBridgeHost({ page: REFUSED, pageName: "page.html", resources: framedResources, userPresent: () => true, press: () => null, sight: () => "shown" as const, post: () => {}, onOutdated: heard });
    h.receive(oldHello);
    h.receive({ cf: 1, type: "cf:read", id: "a", name: "pr.list", args: {} });
    expect(heard).not.toHaveBeenCalled();
  });
});

describe("bridge host: a page no thread owns", () => {
  it("a ready with no thread, its file's storage, and the commands", async () => {
    fileStore.values.set(PAGE, { n: "3" });
    const { h, posts } = host("");
    h.receive(hello);
    await vi.waitFor(() => {
      expect(posts).toHaveLength(1);
    });
    expect(posts[0]).toMatchObject({ type: "cf:ready", thread: null, verbs: ["plugin.demo.members", "plugin.demo.post", "plugin.demo.remove", "plugin.demo.start"], storage: { n: "3" }, refusal: "" });
    // The commands are listed with no thread in the context, as the CLI outside one.
    expect(listCommands).toHaveBeenCalledWith(expect.objectContaining({ activeThreadId: "", origin: "page" }), { includeUnavailable: true });
  });

  it("storage goes to PageService under the page's path, and other frames of the same file hear it", async () => {
    const a = host("");
    const b = host("");
    const other = host("", "/Users/me/p/other.html");
    a.h.receive({ cf: 1, type: "cf:store", id: "w", key: "k", value: "1" });
    await vi.waitFor(() => {
      expect(a.posts).toContainEqual({ type: "cf:result", id: "w", result: { ok: true, data: null } });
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
      expect(posts).toContainEqual({ type: "cf:result", id: "w", result: NOT_TRUSTED });
    });
  });

  it("fetch goes to PageService under the page's path", async () => {
    proxyPageFetch.mockResolvedValue({ status: 200, statusText: "OK", headers: {}, body: "hi", url: "https://api.example.com/x" });
    const { h, posts } = host("");
    h.receive({ cf: 1, type: "cf:fetch", id: "f", url: "https://api.example.com/x", method: "GET", headers: {}, body: "", timeout: 1000 });
    await vi.waitFor(() => {
      expect(posts).toContainEqual(expect.objectContaining({ type: "cf:result", id: "f", result: expect.objectContaining({ ok: true }) as unknown }));
    });
    expect(proxyPageFetch).toHaveBeenCalledWith(PAGE, { url: "https://api.example.com/x", method: "GET", headers: {}, body: "", timeoutMs: 1000 }, { signal: expect.any(AbortSignal) as unknown });
  });

  it("a run acts for no thread and sends no thread arg; the confirmation names the page's file", async () => {
    acts.act.mockResolvedValue(done("started"));
    const { h, posts } = host("");
    h.receive(run("r", "plugin.demo.start", { prompt: "go" }));
    await vi.waitFor(() => {
      expect(posts).toContainEqual(expect.objectContaining({ type: "cf:result", id: "r", result: expect.objectContaining({ ok: true }) as unknown }));
    });
    expect(actsMade()[0]).toMatchObject({ name: "plugin.demo.start", args: { prompt: "go", focus: "false" }, threadId: "" });
    acts.act.mockResolvedValueOnce({ asked: question() });
    h.receive(run("a", "plugin.demo.remove", { id: "t-1" }));
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).toMatchObject({ context: { guarded: true, caller: "a page", callerDetail: 'Page "page.html" at ~/p/page.html' } });
    });
  });

  it("a command that needs the caller's thread says the page has none", async () => {
    acts.act.mockRejectedValue(new ConnectError('missing --id (default: the active thread; there is none)', Code.InvalidArgument));
    const { h, posts } = host("");
    h.receive(run("r", "plugin.demo.post"));
    await vi.waitFor(() => {
      expect(posts).toContainEqual(expect.objectContaining({ type: "cf:result", id: "r", result: expect.objectContaining({ ok: false }) as unknown }));
    });
    const res = posts.find((p) => p.id === "r") as { result: { code: string; error: string } };
    expect(res.result.code).toBe("not-applicable");
    expect(res.result.error).toMatch(/^this page has no thread .*plugin\.demo\.post needs one unless its args name the thread: .*missing --id/);
  });

  it("an untrusted page gets a ready that says why, and every call refused with it, unreported", async () => {
    const { h, posts, errors } = host(REFUSED);
    h.receive(hello);
    h.receive(runYes("r", "plugin.demo.post"));
    h.receive({ cf: 1, type: "cf:store", id: "w", key: "k", value: "1" });
    h.receive({ cf: 1, type: "cf:fetch", id: "f", url: "https://a.example/" });
    await vi.waitFor(() => {
      expect(posts).toHaveLength(4);
    });
    expect(posts[0]).toMatchObject({ type: "cf:ready", thread: null, refusal: NOT_TRUSTED.error, verbs: [], actions: [] });
    for (const id of ["r", "w", "f"]) expect(posts).toContainEqual({ type: "cf:result", id, result: NOT_TRUSTED });
    expect(acts.act).not.toHaveBeenCalled();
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
 * once to read its grant again.
 */
describe("bridge host: the page's access changed elsewhere", () => {
  const refusedByDaemon = () =>
    new ConnectError("x.list: /Users/me/p/page.html is not trusted to use Code Foundry", Code.PermissionDenied, undefined, [
      { desc: PageAccessSchema, value: { path: PAGE, } },
    ]);

  it("a run names the page it comes from, whichever thread it acts for, so the daemon can refuse it", async () => {
    acts.act.mockResolvedValue(done(""));
    const alone = host("");
    alone.h.receive(run("r", "plugin.demo.post"));
    await vi.waitFor(() => {
      expect(actsMade()).toMatchObject([{ page: PAGE_REF, threadId: "" }]);
    });
    acts.act.mockClear();
    const owned = host("t-1");
    owned.h.receive(run("r", "plugin.demo.post"));
    await vi.waitFor(() => {
      expect(actsMade()).toMatchObject([{ page: PAGE_REF, threadId: "t-1" }]);
    });
  });

  it("a run the daemon refuses for the page's trust says so, quietly, and asks for the grant once", async () => {
    acts.act.mockRejectedValue(refusedByDaemon());
    const { h, posts, errors, stale } = host("");
    h.receive(run("a", "plugin.demo.post"));
    h.receive(run("b", "plugin.demo.post", { n: "2" }));
    await vi.waitFor(() => {
      expect(posts.filter((p) => p.type === "cf:result")).toHaveLength(2);
    });
    expect(posts).toContainEqual({ type: "cf:result", id: "a", result: NOT_TRUSTED });
    expect(errors).toEqual([]);
    expect(stale.n).toBe(1);
  });

  it("another refusal is the command's own: no grant read", async () => {
    acts.act.mockRejectedValue(new ConnectError("a page cannot answer for itself", Code.PermissionDenied));
    const { h, posts, stale } = host("");
    h.receive(run("a", "plugin.demo.post"));
    await vi.waitFor(() => {
      expect(posts).toContainEqual(expect.objectContaining({ type: "cf:result", id: "a", result: expect.objectContaining({ ok: false }) as unknown }));
    });
    expect(posts).not.toContainEqual(expect.objectContaining({ result: NOT_TRUSTED }));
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

// A page keeps cf.storage for its file, so a card and the tab opened from it, or two threads'
// views of the page, are one storage.
describe("bridge host: storage per page file", () => {
  const FILE = "/Users/me/notes/board.html";

  it("a thread's page reads and writes its file's storage", async () => {
    fileStore.values.set(FILE, { cards: '["plan trip"]' });
    const { h, posts } = host("t-1", FILE);
    h.receive(hello);
    await vi.waitFor(() => {
      expect(posts.find((p) => p.type === "cf:ready")).toMatchObject({ thread: { id: "t-1" }, storage: { cards: '["plan trip"]' } });
    });
    h.receive({ cf: 1, type: "cf:store", id: "w", key: "n", value: "1" });
    await vi.waitFor(() => {
      expect(posts).toContainEqual(expect.objectContaining({ type: "cf:result", id: "w", result: expect.objectContaining({ ok: true }) as unknown }));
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
      expect(posts).toContainEqual(expect.objectContaining({ type: "cf:result", id: "w", result: expect.objectContaining({ ok: true }) as unknown }));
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
    expect(posts).toContainEqual(expect.objectContaining({ type: "cf:result", id: "w", result: expect.objectContaining({ ok: false }) as unknown }));
  });
});

// A page check's copy: what the page does is counted, every refusal reported, nothing saved
// and nothing asked.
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
      press: () => (present ? 1 : 0),
      sight: () => "shown" as const,
      post: (m) => posts.push(m as unknown as Record<string, unknown>),
      onError: (e) => errors.push(e),
      check: { busy: (d) => seen.push(d > 0 ? "busy+" : "busy-"), call: () => seen.push("call"), stored: () => seen.push("stored") },
    });
    return { h, seen, errors, posts };
  }

  it("counts the ready and each run in flight, and reports a click the page did not have", async () => {
    acts.act.mockResolvedValue(done("", "[]"));
    const c = checked();
    c.h.receive(hello);
    await vi.waitFor(() => {
      expect(c.posts.some((p) => p.type === "cf:ready")).toBe(true);
    });
    c.h.receive(run("r1", "plugin.demo.post"));
    c.h.receive(run("r2", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(c.errors).toEqual([expect.objectContaining({ call: "plugin.demo.post", code: "gesture" }), expect.objectContaining({ call: "plugin.demo.remove", code: "gesture" })]);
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
    expect(c.posts.at(-1)).toMatchObject({ id: "w1", result: { ok: true } });
    expect(fileStore.sets).toEqual([]);
  });

  it("never acts, whatever took the hidden window's focus: nobody is at it", async () => {
    asking();
    const c = checked(true);
    c.h.receive(run("a", "plugin.demo.remove"));
    await vi.waitFor(() => {
      expect(c.posts.at(-1)).toMatchObject({ id: "a", result: { ok: false, code: "gesture" } });
    });
    expect(acts.act).not.toHaveBeenCalled();
    expect(useConfirmStore.getState().pending).toBeNull();
  });
});
