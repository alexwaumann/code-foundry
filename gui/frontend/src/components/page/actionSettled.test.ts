import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBridgeHost } from "@/stores/bridgeHost";
import { watchDaemon, watchFakes } from "@/test/pageWatchFakes";
import { ArtifactResources } from "./artifactResources";
import { framedResources } from "./framedResources";
import type { PageHandle } from "./NativePage";

const run = vi.hoisted(() => vi.fn());
vi.mock("@/api/pageWatches", async () => (await import("@/test/pageWatchFakes")).watchFakes);
vi.mock("@/api/artifactActions", async orig => ({ ...(await orig<typeof import("@/api/artifactActions")>()), runArtifactAction: run }));
vi.mock("@/api/pageAct", async orig => ({ ...(await orig<typeof import("@/api/pageAct")>()), actPage: run, answerPage: vi.fn() }));
vi.mock("@/api/command", async orig => ({
  ...(await orig<typeof import("@/api/command")>()),
  listCommands: () => Promise.resolve([{ name: "plugin.demo.add", title: "Add", description: "", category: "", args: [], keybindings: [], available: true }]),
}));

/** What a page was posted, in order: the values of its watch, or how its action ended. */
type Posts = string[];
interface Page { posts: Posts; watch: () => void; act: () => void; cancel: () => void; hide?: () => void }

/** The two kinds of HTML page, each with what it posts for a watch and an action. */
const kinds: Record<string, () => Page> = {
  "a self-contained page": () => {
    const posts: Posts = [];
    const post = (m: { type: string; values?: { result: { data: unknown } }[]; result?: { ok: boolean } }) => {
      posts.push(m.values ? m.values.map(v => String(v.result.data)).join() : m.result?.ok ? "done" : "failed");
    };
    const page = new ArtifactResources({ path: "/a.html", artifactId: "a", documentId: "d" }, { id: "p", post, press: () => 1 } as unknown as PageHandle, vi.fn());
    return {
      posts,
      watch: () => { page.receive({ type: "cf:view:watchResources", watches: [{ id: 1, version: 1, command: "pr.list", args: {} }] }); },
      act: () => { page.receive({ type: "cf:view:invoke", id: 2, version: 1, command: "thread.pin", args: { id: "t-1", pinned: true } }); },
      cancel: () => { page.receive({ type: "cf:view:cancelInvoke", id: 2 }); },
      hide: () => { page.setHidden(true, false); },
    };
  },
  "a page in a frame": () => {
    const posts: Posts = [];
    const host = createBridgeHost({
      page: { kind: "trusted", path: "/a.html", thread: "" }, pageName: "a.html", resources: framedResources, userPresent: () => true, press: () => null, sight: () => "shown" as const,
      post: m => { posts.push(m.type === "cf:resource" ? m.values.map(v => String(v.result.ok ? v.result.data : v.result.error)).join() : m.type === "cf:result" && m.result.ok ? "done" : "failed"); },
    });
    return {
      posts,
      watch: () => { host.receive({ cf: 1, type: "cf:watch", id: "w", name: "pr.list", args: {} }); },
      act: () => { host.receive({ cf: 1, type: "cf:run", id: "r", verb: "plugin.demo.add", args: {} }); },
      cancel: () => { host.receive({ cf: 1, type: "cf:cancel", id: "r" }); },
    };
  },
};
const tick = () => new Promise(resolve => { setTimeout(resolve, 0); });

beforeEach(() => {
  vi.clearAllMocks();
  watchDaemon.reset();
  run.mockResolvedValue({ ok: true, message: "", resultJson: "" });
});

describe.each(Object.entries(kinds))("%s", (_, open) => {
  async function watching() {
    watchDaemon.answer = () => ({ refused: false, result: { ok: true, data: "old" } });
    const page = open();
    page.watch();
    await vi.waitFor(() => { expect(page.posts).toEqual(["old"]); });
    page.posts.length = 0;
    return page;
  }
  const changed = () => { watchDaemon.streams[0]?.say([{ id: 1, refused: false, result: { ok: true, data: "new" } }]); };

  it("has the new value before the result of its action, whose own answer came first", async () => {
    const page = await watching();
    watchDaemon.settle = ({ number }) => number + 1;
    page.act();
    await vi.waitFor(() => { expect(watchFakes.settlePageWatches).toHaveBeenCalledOnce(); });
    await tick();
    expect(page.posts).toEqual([]);
    changed();
    await vi.waitFor(() => { expect(page.posts).toEqual(["new", "done"]); });
  });

  it("hears of a failed action at once, and of one when it watches nothing", async () => {
    const page = await watching();
    watchDaemon.settle = () => new Promise(() => {});
    run.mockRejectedValueOnce(new Error("no"));
    page.act();
    await vi.waitFor(() => { expect(page.posts).toEqual(["failed"]); });
    const other = open();
    other.act();
    await vi.waitFor(() => { expect(other.posts).toEqual(["done"]); });
    expect(watchFakes.settlePageWatches).not.toHaveBeenCalled();
  });

  it("is told nothing of an action that it gave up meanwhile", async () => {
    const page = await watching();
    watchDaemon.settle = ({ number }) => number + 1;
    page.act();
    await vi.waitFor(() => { expect(watchFakes.settlePageWatches).toHaveBeenCalledOnce(); });
    page.cancel();
    changed();
    await vi.waitFor(() => { expect(page.posts).toEqual(["new"]); });
    await tick();
    expect(page.posts).toEqual(["new"]);
  });
});

it("says of an action that is done that it is, though its page went behind another tab meanwhile", async () => {
  const page = kinds["a self-contained page"]?.();
  if (!page) throw new Error("no page");
  page.watch();
  await vi.waitFor(() => { expect(watchDaemon.started()).toHaveLength(1); });
  let settle!: (number: number) => void;
  watchDaemon.settle = () => new Promise(resolve => { settle = resolve; });
  page.act();
  await vi.waitFor(() => { expect(watchFakes.settlePageWatches).toHaveBeenCalledOnce(); });
  page.hide?.();
  expect(page.posts).toEqual([]);
  settle(0);
  await vi.waitFor(() => { expect(page.posts).toEqual(["done"]); });
});

/** The answer of the act that each kind of page makes (runArtifactAction or actPage), with the number for the stream of `session`. */
const replies: Record<string, (session: unknown, number: number) => (...args: unknown[]) => Promise<unknown>> = {
  "a self-contained page": (session, number) => (_doc, action) => {
    const { settle } = action as { settle?: { session?: string; got: (reply: { session: string; number: number }) => void } };
    if (settle && settle.session === session) settle.got({ session: String(session), number });
    return Promise.resolve({ ok: true, message: "", data: null, exitCode: 0, asked: false });
  },
  "a page in a frame": (session, number) => (_ref, _name, _args, opts) =>
    Promise.resolve({ asked: null, message: "", resultJson: "", exitCode: 0, ...((opts as { settle?: string }).settle === session && { settled: number }) }),
};

it.each(Object.keys(kinds))("%s waits for the number that the reply of its act brought, and asks the daemon for none", async (kind) => {
  const page = kinds[kind]?.();
  const reply = replies[kind];
  if (!page || !reply) throw new Error("no page");
  watchDaemon.answer = () => ({ refused: false, result: { ok: true, data: "old" } });
  page.watch();
  await vi.waitFor(() => { expect(page.posts).toEqual(["old"]); });
  page.posts.length = 0;
  const session = watchFakes.watchArtifactResources.mock.calls[0]?.[1];
  run.mockImplementationOnce(reply(session, (watchDaemon.streams[0]?.number ?? 0) + 1));
  page.act();
  await vi.waitFor(() => { expect(run).toHaveBeenCalledOnce(); });
  await tick();
  expect(page.posts).toEqual([]);
  watchDaemon.streams[0]?.say([{ id: 1, refused: false, result: { ok: true, data: "new" } }]);
  await vi.waitFor(() => { expect(page.posts).toEqual(["new", "done"]); });
  expect(watchFakes.settlePageWatches).not.toHaveBeenCalled();
});
