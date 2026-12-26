import { Code, ConnectError } from "@connectrpc/connect";
import { beforeEach, expect, it, vi } from "vitest";
import { framedResources } from "@/components/page/framedResources";
import { NOT_TRUSTED } from "@/lib/bridge";
import { watchDaemon } from "@/test/pageWatchFakes";

/** cf.read and cf.watch at the app: the host with the frame's real reads and watches, over a daemon the test plays. */
const daemon = vi.hoisted(() => ({ read: vi.fn(), hold: vi.fn() }));
vi.mock("@/api/artifactResources", async (orig) => ({
  ...(await orig<typeof import("@/api/artifactResources")>()),
  readArtifactResource: daemon.read,
  holdArtifact: daemon.hold,
}));
vi.mock("@/api/pageWatches", async () => (await import("@/test/pageWatchFakes")).watchFakes);
const { createBridgeHost } = await import("./bridgeHost");

const PAGE = "/Users/me/p/page.html";
const data = (value: unknown) => ({ ok: true, data: value });

function host(trusted = true) {
  const posts: Record<string, unknown>[] = [];
  const errors: { call: string; code: string; message: string }[] = [];
  const stale = vi.fn();
  const busy = { n: 0 };
  const start = (check: boolean) => createBridgeHost({
    page: trusted ? { kind: "trusted", path: PAGE, thread: "" } : { kind: "refused", error: NOT_TRUSTED },
    pageName: "page.html",
    resources: framedResources,
    userPresent: () => true,
    press: () => null,
    sight: () => "shown" as const,
    post: (m) => posts.push(m as unknown as Record<string, unknown>),
    onError: (e) => errors.push(e),
    onStale: stale,
    ...(check && { check: { busy: (d: number) => (busy.n += d), call: () => {}, stored: () => {} } }),
  });
  return { start, posts, errors, stale, busy };
}
const call = (type: "read" | "watch", id: string, name: string, args: object = {}, select?: string[]) => ({ cf: 1, type: `cf:${type}`, id, name, args, ...(select && { select }) });

beforeEach(() => {
  for (const fn of Object.values(daemon)) fn.mockReset();
  watchDaemon.reset();
});

it("reads for the page by its path alone, with the fields it selects", async () => {
  daemon.read.mockResolvedValue(data({ number: 7 }));
  const { start, posts } = host();
  start(false).receive(call("read", "r1", "pr.get", { repo: "o/r", number: 7 }, ["pullRequest.number"]));
  await vi.waitFor(() => {
    expect(posts).toEqual([{ type: "cf:resource", values: [{ id: "r1", result: data({ number: 7 }) }] }]);
  });
  expect(daemon.read).toHaveBeenCalledExactlyOnceWith(
    { path: PAGE, artifactId: "", documentId: "", resource: "pr.get", argsJson: '{"repo":"o/r","number":7}', select: ["pullRequest.number"] }, expect.any(AbortSignal));
});

it("ends a read that the page gave up on, and answers nothing for it", async () => {
  let signal: AbortSignal | undefined;
  daemon.read.mockImplementation((_q, s: AbortSignal) => new Promise((_, reject) => {
    signal = s;
    s.addEventListener("abort", () => { reject(new ConnectError("aborted", Code.Canceled)); });
  }));
  const { start, posts } = host();
  const h = start(false);
  h.receive(call("read", "r1", "pr.list"));
  h.receive({ cf: 1, type: "cf:cancel", id: "r1" });
  expect(signal?.aborted).toBe(true);
  await new Promise((r) => setTimeout(r, 0));
  expect(posts).toEqual([]);
});

it("gives a watch each value until the page stops it, goes or is closed", async () => {
  const { streams } = watchDaemon;
  const { start, posts } = host();
  const h = start(false);
  h.receive(call("watch", "w1", "pr.list", {}, ["account.login"]));
  h.receive(call("watch", "w2", "pr.list"));
  await vi.waitFor(() => { expect(watchDaemon.started()).toHaveLength(2); });
  expect(streams.map((s) => s.page)).toEqual([{ path: PAGE, artifactId: "", documentId: "" }]);
  const [w1, w2] = watchDaemon.started();
  expect(w1).toMatchObject({ resource: "pr.list", select: ["account.login"] });
  const say = (...values: [id: number | undefined, value: object][]) => { streams[0]?.say(values.map(([id, value]) => ({ id: id ?? 0, refused: false, result: { ok: true, data: value } }))); };
  say([w1?.id, { login: "a" }], [w2?.id, {}]);
  say([w1?.id, { login: "b" }]);
  // What comes together goes to the page together.
  await vi.waitFor(() => {
    expect(posts).toEqual([
      { type: "cf:resource", values: [{ id: "w1", result: data({ login: "a" }) }, { id: "w2", result: data({}) }] },
      { type: "cf:resource", values: [{ id: "w1", result: data({ login: "b" }) }] },
    ]);
  });
  h.receive({ cf: 1, type: "cf:unwatch", id: "w1" });
  await vi.waitFor(() => { expect([...streams[0]?.watches.keys() ?? []]).toEqual([w2?.id]); });

  // Another document in the frame has none of the last one's.
  h.receive({ cf: 1, type: "cf:bye" });
  expect(streams[0]?.signal.aborted).toBe(true);
  h.receive(call("watch", "w1", "pr.list"));
  await vi.waitFor(() => { expect(streams[1]?.watches.size).toBe(1); });
  h.dispose();
  expect(streams[1]?.signal.aborted).toBe(true);
});

it("reads a value that lasts while its page is open under the view it holds", async () => {
  daemon.hold.mockImplementation(async function* (_q, _view, signal: AbortSignal) {
    yield "held";
    await new Promise<void>((r) => { signal.addEventListener("abort", () => { r(); }); });
  });
  daemon.read.mockResolvedValue(data({ url: "http://x/" }));
  const { start, posts } = host();
  const h = start(false);
  h.receive(call("read", "r1", "file.stat", { path: "a.png" }));
  await vi.waitFor(() => { expect(posts).toHaveLength(1); });
  const [page, view, signal] = daemon.hold.mock.calls[0] as [object, string, AbortSignal];
  expect(page).toEqual({ path: PAGE, artifactId: "", documentId: "" });
  expect(daemon.read.mock.calls[0]?.[0]).toMatchObject({ viewId: view });
  h.dispose();
  expect(signal.aborted).toBe(true);
});

it("refuses a page that is not trusted without asking the daemon or reporting it", () => {
  const { start, posts, errors } = host(false);
  const h = start(false);
  h.receive(call("read", "r1", "pr.list"));
  h.receive(call("watch", "w1", "pr.list"));
  expect(posts).toEqual(["r1", "w1"].map((id) => ({ type: "cf:resource", values: [{ id, result: NOT_TRUSTED }] })));
  expect(daemon.read).not.toHaveBeenCalled();
  expect(watchDaemon.streams).toEqual([]);
  expect(errors).toEqual([]);
});

it("asks for the grant when the daemon refuses the page, and tells the page", async () => {
  daemon.read.mockRejectedValue(new ConnectError("refused", Code.PermissionDenied));
  const { start, posts, errors, stale } = host();
  const h = start(false);
  h.receive(call("read", "r1", "pr.list"));
  h.receive(call("watch", "w1", "pr.list"));
  await vi.waitFor(() => { expect(watchDaemon.streams).toHaveLength(1); });
  watchDaemon.streams[0]?.end(new ConnectError("refused", Code.PermissionDenied));
  await vi.waitFor(() => { expect(posts).toHaveLength(2); });
  for (const post of posts) expect(post.values).toMatchObject([{ result: { ok: false, code: "untrusted" } }]);
  expect(posts).toContainEqual(expect.objectContaining({ values: [expect.objectContaining({ id: "w1", ended: true })] }));
  expect(stale).toHaveBeenCalledOnce();
  expect(errors).toEqual([]);
});

it("reports a page's own mistakes, not what is only away", async () => {
  const { start, posts, errors } = host();
  const h = start(false);
  h.receive(call("read", "r1", "no.such"));
  daemon.read.mockRejectedValue(new ConnectError("offline", Code.Unavailable));
  h.receive(call("read", "r2", "pr.list"));
  await vi.waitFor(() => { expect(posts).toHaveLength(2); });
  expect(errors).toEqual([expect.objectContaining({ call: 'cf.read("no.such")', code: "invalid" })]);
});

it("a check waits for a read and for a watch's first value", async () => {
  daemon.read.mockResolvedValue(data({}));
  const { start, posts, busy } = host();
  const h = start(true);
  h.receive(call("read", "r1", "pr.list"));
  h.receive(call("watch", "w1", "pr.list"));
  h.receive(call("watch", "w2", "pr.list"));
  expect(busy.n).toBe(3);
  await vi.waitFor(() => { expect(watchDaemon.started()).toHaveLength(2); });
  for (const value of [1, 2]) watchDaemon.streams[0]?.say([{ id: watchDaemon.started()[0]?.id ?? 0, refused: false, result: { ok: true, data: { value } } }]);
  await vi.waitFor(() => { expect(posts).toHaveLength(3); });
  expect(busy.n).toBe(1);
  h.dispose();
  expect(busy.n).toBe(0);
});
