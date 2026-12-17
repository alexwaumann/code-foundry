import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBridgeHost } from "@/stores/bridgeHost";
import { watchDaemon, watchFakes } from "@/test/pageWatchFakes";
import { ArtifactResources } from "./artifactResources";
import { framedResources } from "./framedResources";
import type { PageHandle } from "./NativePage";

const run = vi.hoisted(() => vi.fn());
vi.mock("@/api/pageWatches", async () => (await import("@/test/pageWatchFakes")).watchFakes);
vi.mock("@/api/artifactActions", async orig => ({ ...(await orig<typeof import("@/api/artifactActions")>()), runArtifactAction: run }));
vi.mock("@/api/command", async orig => ({
  ...(await orig<typeof import("@/api/command")>()), invokeCommand: run,
  listCommands: () => Promise.resolve(["thread.pin", "thread.list"].map(name => ({ name, title: name, description: "", category: "", args: [], keybindings: [], available: true, readOnly: name === "thread.list" }))),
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
    const page = new ArtifactResources({ path: "/a.html", artifactId: "a", documentId: "d" }, { id: "p", post, present: () => true } as unknown as PageHandle, vi.fn());
    return {
      posts,
      watch: () => { page.receive({ type: "cf:view:watchResource", id: 1, version: 1, command: "pr.viewer", args: {} }); },
      act: () => { page.receive({ type: "cf:view:invoke", id: 2, version: 1, command: "thread.pin", args: { id: "t-1", pinned: true } }); },
      cancel: () => { page.receive({ type: "cf:view:cancelInvoke", id: 2 }); },
      hide: () => { page.setHidden(true, false); },
    };
  },
  "a page in a frame": () => {
    const posts: Posts = [];
    const host = createBridgeHost({
      page: { kind: "trusted", path: "/a.html", thread: "" }, pageName: "a.html", resources: framedResources, userPresent: () => true,
      post: m => { posts.push(m.type === "cf:resource" ? m.values.map(v => String(v.result.ok ? v.result.data : v.result.error)).join() : m.type === "cf:result" && m.result.ok ? "done" : "failed"); },
    });
    return {
      posts,
      watch: () => { host.receive({ cf: 1, type: "cf:watch", id: "w", name: "pr.viewer", args: {} }); },
      act: () => { host.receive({ cf: 1, type: "cf:run", id: "r", verb: "thread.pin", args: {} }); },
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

it("does not hold the answer of a verb in a frame that only reads", async () => {
  watchDaemon.settle = () => new Promise(() => {});
  const posts: string[] = [];
  const host = createBridgeHost({ page: { kind: "trusted", path: "/a.html", thread: "" }, pageName: "a.html", resources: framedResources, userPresent: () => false, post: m => { posts.push(m.type); } });
  host.receive({ cf: 1, type: "cf:watch", id: "w", name: "pr.viewer", args: {} });
  await vi.waitFor(() => { expect(watchDaemon.started()).toHaveLength(1); });
  host.receive({ cf: 1, type: "cf:run", id: "r", verb: "thread.list", args: {} });
  await vi.waitFor(() => { expect(posts).toEqual(["cf:result"]); });
});
