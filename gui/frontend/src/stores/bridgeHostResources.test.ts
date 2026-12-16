import { Code, ConnectError } from "@connectrpc/connect";
import { beforeEach, expect, it, vi } from "vitest";
import type { ArtifactQuery } from "@/api/artifactResources";
import { framedResources } from "@/components/files/framedResources";
import { HEARTBEAT } from "@/api/stream";

/** cf.read and cf.watch at the app: the host with the frame's real reads and watches, over a daemon the test plays. */
const daemon = vi.hoisted(() => ({ read: vi.fn(), watch: vi.fn(), hold: vi.fn() }));
vi.mock("@/api/artifactResources", async (orig) => ({
  ...(await orig<typeof import("@/api/artifactResources")>()),
  readArtifactResource: daemon.read,
  watchArtifactResource: daemon.watch,
  holdArtifact: daemon.hold,
}));
const { createBridgeHost } = await import("./bridgeHost");

const PAGE = "/Users/me/p/page.html";
const data = (value: unknown) => ({ ok: true, data: value });

/** Streams that stay open: `send` gives the values, and `open` has those not ended. */
function streams() {
  const open: { query: ArtifactQuery; send: (value: unknown) => void }[] = [];
  daemon.watch.mockImplementation(async function* (query: ArtifactQuery, signal: AbortSignal) {
    const queue: unknown[] = [];
    let wake = () => {};
    const stream = { query, send: (value: unknown) => { queue.push(value); wake(); } };
    signal.addEventListener("abort", () => { wake(); });
    open.push(stream);
    try {
      while (!signal.aborted) {
        if (queue.length > 0) yield queue.shift();
        else await new Promise<void>((r) => { wake = r; });
      }
    } finally {
      open.splice(open.indexOf(stream), 1);
    }
  });
  return open;
}

function host(trusted = true) {
  const posts: Record<string, unknown>[] = [];
  const errors: { call: string; code: string; message: string }[] = [];
  const stale = vi.fn();
  const busy = { n: 0 };
  const start = (check: boolean) => createBridgeHost({
    page: trusted ? { kind: "trusted", path: PAGE, thread: "" } : { kind: "refused", error: { code: "unavailable", message: "this page is not trusted to use Code Foundry" } },
    pageName: "page.html",
    resources: framedResources,
    userPresent: () => true,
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
});

it("reads for the page by its path alone, with the fields it selects", async () => {
  daemon.read.mockResolvedValue(data({ number: 7 }));
  const { start, posts } = host();
  start(false).receive(call("read", "r1", "pr.detail", { repo: "o/r", number: 7 }, ["number"]));
  await vi.waitFor(() => {
    expect(posts).toEqual([{ type: "cf:resource", id: "r1", result: data({ number: 7 }) }]);
  });
  expect(daemon.read).toHaveBeenCalledExactlyOnceWith(
    { path: PAGE, artifactId: "", documentId: "", resource: "pr.detail", argsJson: '{"repo":"o/r","number":7}', select: ["number"] }, expect.any(AbortSignal));
});

it("ends a read that the page gave up on, and answers nothing for it", async () => {
  let signal: AbortSignal | undefined;
  daemon.read.mockImplementation((_q, s: AbortSignal) => new Promise((_, reject) => {
    signal = s;
    s.addEventListener("abort", () => { reject(new ConnectError("aborted", Code.Canceled)); });
  }));
  const { start, posts } = host();
  const h = start(false);
  h.receive(call("read", "r1", "pr.viewer"));
  h.receive({ cf: 1, type: "cf:cancel", id: "r1" });
  expect(signal?.aborted).toBe(true);
  await new Promise((r) => setTimeout(r, 0));
  expect(posts).toEqual([]);
});

it("gives a watch each value until the page stops it, goes or is closed", async () => {
  const open = streams();
  const { start, posts } = host();
  const h = start(false);
  h.receive(call("watch", "w1", "pr.viewer", {}, ["login"]));
  h.receive(call("watch", "w2", "pr.dashboard"));
  await vi.waitFor(() => { expect(open).toHaveLength(2); });
  expect(open[0]?.query).toMatchObject({ path: PAGE, documentId: "", resource: "pr.viewer", select: ["login"] });
  open[0]?.send(data({ login: "a" }));
  open[0]?.send(HEARTBEAT);
  open[0]?.send(data({ login: "b" }));
  await vi.waitFor(() => {
    expect(posts).toEqual(["a", "b"].map((login) => ({ type: "cf:resource", id: "w1", result: data({ login }) })));
  });
  h.receive({ cf: 1, type: "cf:unwatch", id: "w1" });
  await vi.waitFor(() => { expect(open.map((s) => s.query.resource)).toEqual(["pr.dashboard"]); });

  // Another document in the frame has none of the last one's, and is another view.
  const first = open[0]?.query.viewId;
  h.receive({ cf: 1, type: "cf:bye" });
  await vi.waitFor(() => { expect(open).toEqual([]); });
  h.receive(call("watch", "w1", "pr.dashboard"));
  await vi.waitFor(() => { expect(open).toHaveLength(1); });
  expect(first).toBeTruthy();
  expect(open[0]?.query.viewId).not.toBe(first);
  h.dispose();
  await vi.waitFor(() => { expect(open).toEqual([]); });
});

it("reads a value that lasts while its page is open under the view it holds", async () => {
  daemon.hold.mockImplementation(async function* (_q, _view, signal: AbortSignal) {
    yield "held";
    await new Promise<void>((r) => { signal.addEventListener("abort", () => { r(); }); });
  });
  daemon.read.mockResolvedValue(data({ url: "http://x/" }));
  const { start, posts } = host();
  const h = start(false);
  h.receive(call("read", "r1", "file.url", { path: "a.png" }));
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
  h.receive(call("read", "r1", "pr.viewer"));
  h.receive(call("watch", "w1", "pr.viewer"));
  const result = { ok: false, code: "unavailable", error: "this page is not trusted to use Code Foundry" };
  expect(posts).toEqual([{ type: "cf:resource", id: "r1", result }, { type: "cf:resource", id: "w1", result }]);
  expect([daemon.read, daemon.watch].flatMap((fn) => fn.mock.calls)).toEqual([]);
  expect(errors).toEqual([]);
});

it("asks for the grant when the daemon refuses the page, and tells the page", async () => {
  daemon.read.mockRejectedValue(new ConnectError("refused", Code.PermissionDenied));
  daemon.watch.mockImplementation(async function* () {
    yield await Promise.reject(new ConnectError("refused", Code.PermissionDenied));
  });
  const { start, posts, errors, stale } = host();
  const h = start(false);
  h.receive(call("read", "r1", "pr.viewer"));
  h.receive(call("watch", "w1", "pr.viewer"));
  await vi.waitFor(() => { expect(posts).toHaveLength(2); });
  for (const post of posts) expect(post.result).toMatchObject({ ok: false, revoked: true });
  expect(stale).toHaveBeenCalledOnce();
  expect(errors).toEqual([]);
});

it("reports a page's own mistakes, not what is only away", async () => {
  const { start, posts, errors } = host();
  const h = start(false);
  h.receive(call("read", "r1", "no.such"));
  daemon.read.mockRejectedValue(new ConnectError("offline", Code.Unavailable));
  h.receive(call("read", "r2", "pr.viewer"));
  await vi.waitFor(() => { expect(posts).toHaveLength(2); });
  expect(errors).toEqual([expect.objectContaining({ call: 'cf.read("no.such")', code: "failed" })]);
});

it("a check waits for a read and for a watch's first value", async () => {
  const open = streams();
  daemon.read.mockResolvedValue(data({}));
  const { start, posts, busy } = host();
  const h = start(true);
  h.receive(call("read", "r1", "pr.viewer"));
  h.receive(call("watch", "w1", "pr.viewer"));
  h.receive(call("watch", "w2", "pr.dashboard"));
  expect(busy.n).toBe(3);
  await vi.waitFor(() => { expect(open).toHaveLength(2); });
  for (const value of [1, 2]) open[0]?.send(data({ value }));
  await vi.waitFor(() => { expect(posts).toHaveLength(3); });
  expect(busy.n).toBe(1);
  h.dispose();
  expect(busy.n).toBe(0);
});
