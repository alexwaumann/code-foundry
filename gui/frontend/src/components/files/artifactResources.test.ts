import { Code, ConnectError } from "@connectrpc/connect";
import { afterEach, expect, it, vi } from "vitest";
import { holdArtifact, prefetchArtifactResource, readArtifactResource, watchArtifactEvents, watchArtifactResource } from "@/api/artifactResources";
import { documentFetch } from "@/api/documentFetch";
import { artifactCredential, credentialFetch } from "@/api/pageCredential";
import { PageReadFailureSchema } from "@/gen/codefoundry/v1/plugin_pb";
import { pageCachePolicy } from "@/shell/pageCache";
import { ArtifactResources } from "./artifactResources";
import type { PageHandle } from "./NativePage";

vi.mock("@/api/documentFetch", () => ({ documentFetch: vi.fn() }));
vi.mock("@/api/pageCredential", () => ({ artifactCredential: vi.fn(), credentialFetch: vi.fn() }));
vi.mock("@/api/artifactResources", async original => ({
  ...await original<typeof import("@/api/artifactResources")>(),
  holdArtifact: vi.fn(),
  prefetchArtifactResource: vi.fn(),
  readArtifactResource: vi.fn(),
  watchArtifactResource: vi.fn(),
  watchArtifactEvents: vi.fn(),
}));

const doc = { path: "/boards/a.html", artifactId: "a", documentId: "d" };
const read = { type: "cf:view:read", id: 1, command: "pr.viewer", args: {}, version: 1 };
const watch = { ...read, type: "cf:view:watchResource", id: 2 };
const result = { ok: true, asked: false, message: "", exitCode: 0, data: { authenticated: false } };

function pendingRead() {
  let resolve!: (value: typeof result) => void;
  const promise = new Promise<typeof result>(done => { resolve = done; });
  return { promise, resolve };
}

function open() {
  const post = vi.fn();
  const lost = vi.fn();
  const client = new ArtifactResources(doc, { id: "view", post } as unknown as PageHandle, lost);
  return { post, client, lost };
}

afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); });

it("prefetches in view only, beside the eight calls of the page", async () => {
  vi.useFakeTimers();
  const { client, post } = open();
  const ahead = vi.mocked(prefetchArtifactResource).mockResolvedValue();
  vi.mocked(readArtifactResource).mockReturnValue(new Promise(() => {}));
  const msg = { ...read, type: "cf:view:prefetch", command: "pr.viewer" };
  for (let id = 1; id <= 8; id++) client.receive({ ...read, id });
  client.receive({ ...msg, id: 9 });
  await vi.advanceTimersByTimeAsync(1000);
  expect(ahead.mock.calls.map(([query]) => query)).toEqual([{ ...doc, resource: "pr.viewer", argsJson: "{}" }]);
  client.receive({ ...msg, id: 10, command: "pr.dashboard" });
  client.setHidden(true, true);
  client.receive({ ...msg, id: 11, command: "pr.dashboard" });
  await vi.advanceTimersByTimeAsync(1000);
  expect(ahead).toHaveBeenCalledOnce();
  expect(post).not.toHaveBeenCalled();
  client.close();
});

it("allows service reads only in view or with a background slot, and aborts on eviction", () => {
  const { client } = open();
  const url = "https://api.test/data";
  const msg = { ...read, command: "tracker", type: "cf:view:credentialFetch", args: { url } };
  const api = vi.mocked(credentialFetch).mockReturnValue(new Promise(() => {}));
  client.receive({ ...msg, args: { url, headers: {} } });
  client.receive({ ...msg, args: { url, origin: "https://other.test" } });
  client.setHidden(true);
  client.receive(msg);
  expect(api).not.toHaveBeenCalled();
  client.setHidden(true, true);
  client.receive({ ...msg, artifactId: "forged" });
  expect(api).toHaveBeenCalledWith(doc, "tracker", url, expect.any(AbortSignal));
  client.setHidden(true, true);
  expect(api.mock.calls[0]?.[3].aborted).toBe(false);
  client.setHidden(true, false);
  expect(api.mock.calls[0]?.[3].aborted).toBe(true);
  client.close();
});

it("fetches for the mounted document, in view or with a background slot", () => {
  const { client, post } = open();
  const api = vi.mocked(documentFetch).mockReturnValue(new Promise(() => {}));
  const msg = { type: "cf:view:fetch", id: 1, args: { url: "https://api.test/", method: "GET", headers: {}, body: "", timeout: 1000 }, documentId: "forged" };
  client.receive(msg);
  expect(api).toHaveBeenCalledWith(doc, expect.objectContaining({ url: "https://api.test/" }), expect.any(AbortSignal));
  client.setHidden(true, true);
  expect(api.mock.calls[0]?.[2].aborted).toBe(false);
  client.setHidden(true, false);
  expect(api.mock.calls[0]?.[2].aborted).toBe(true);
  client.receive({ ...msg, id: 2 });
  expect(api).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenLastCalledWith({ type: "cf:view:response", id: 2, result: { ok: false, reason: "failed", error: "Requests are paused while this tab is hidden" } }, "*");
  client.setHidden(false);
  client.receive({ ...msg, id: 3 });
  client.close();
  expect(api.mock.calls[1]?.[2].aborted).toBe(true);
});

it("checks the credential gesture and cancels the editor even on an active hidden tab", async () => {
  const present = vi.fn().mockReturnValue(false);
  const post = vi.fn();
  const session = new ArtifactResources(doc, { id: "view", post, present }, vi.fn());
  const msg = { ...read, type: "cf:view:credential", command: "tracker", artifactId: "forged" };
  const api = vi.mocked(artifactCredential).mockResolvedValueOnce({ ok: true, data: { saved: false } });
  session.receive(msg);
  session.receive({ ...msg, command: "../foreign" });
  expect(api).not.toHaveBeenCalled();
  session.receive({ ...msg, type: "cf:view:credentialStatus" });
  await Promise.resolve();
  expect(api).toHaveBeenCalledWith("view", doc, "tracker", false, expect.any(AbortSignal), undefined);
  present.mockReturnValue(true);
  session.receive({ ...msg, id: 3, args: { value: "test" } });
  session.receive({ ...msg, id: 4 });
  expect(api).toHaveBeenCalledWith("view", doc, "tracker", true, expect.any(AbortSignal), undefined);
  session.setHidden(true, true);
  expect(api.mock.calls[1]?.[4].aborted).toBe(true);
  session.receive({ ...msg, id: 5 });
  expect(api).toHaveBeenCalledTimes(2);
  session.close();
});

it("uses the mounted identity and discards a late read after cancellation, even with id reuse", async () => {
  const { post, client } = open();
  const old = pendingRead();
  vi.mocked(readArtifactResource).mockReturnValueOnce(old.promise).mockResolvedValueOnce(result);
  client.receive({ ...read, path: "/other", artifactId: "other", documentId: "other" });
  expect(readArtifactResource).toHaveBeenCalledWith({ ...doc, resource: read.command, argsJson: "{}" }, expect.any(AbortSignal));
  client.receive({ type: "cf:view:cancelRead", id: 1 });
  expect(vi.mocked(readArtifactResource).mock.calls[0]?.[1].aborted).toBe(true);
  client.receive(read);
  old.resolve({ ...result, data: { authenticated: true } });
  await old.promise;
  expect(post).toHaveBeenCalledExactlyOnceWith({ type: "cf:view:response", id: 1, result }, "*");
});

it("rejects malformed messages and crossing the read and action channels", () => {
  const { post, client } = open();
  for (const overrides of [{ command: "thread.send" }, { command: "pr.close" }, { version: 2 }, { args: [] }]) {
    client.receive({ ...read, ...overrides });
  }
  client.receive({ ...read, type: "cf:view:invoke" });
  expect(post).toHaveBeenCalledTimes(5);
  expect(post.mock.lastCall?.[0]).toMatchObject({ type: "cf:view:response", id: 1, result: { ok: false } });
  expect(readArtifactResource).not.toHaveBeenCalled();
});

it("hands the fields of a read and of a watch on, and refuses what is no list of them", () => {
  const { post, client } = open();
  vi.mocked(readArtifactResource).mockReturnValue(new Promise(() => {}));
  vi.mocked(watchArtifactResource).mockImplementation(async function* () { /* ends at once */ });
  const select = ["viewer.login"];
  client.receive({ ...read, select });
  client.receive({ ...watch, select });
  const query = { ...doc, resource: "pr.viewer", argsJson: "{}", select };
  expect(readArtifactResource).toHaveBeenCalledExactlyOnceWith(query, expect.any(AbortSignal));
  // The view is named too: each has a limit of its own on its watches.
  expect(watchArtifactResource).toHaveBeenCalledExactlyOnceWith({ ...query, viewId: "view" }, expect.any(AbortSignal));
  for (const wrong of ["viewer.login", null, [1], { 0: "viewer" }]) {
    for (const [msg, type] of [[read, "response"], [watch, "resource"]] as const) {
      client.receive({ ...msg, id: 9, select: wrong });
      expect(post).toHaveBeenLastCalledWith({ type: `cf:view:${type}`, id: 9, result: { ok: false, code: "invalid", error: "select is a list of paths to fields" } }, "*");
    }
  }
  expect(readArtifactResource).toHaveBeenCalledOnce();
  expect(watchArtifactResource).toHaveBeenCalledOnce();
  client.close();
});

it("rejects one-shot watches before opening a stream", () => {
  const { post, client } = open();
  for (const command of ["thread.list", "project.list", "pr.checks", "pr.diff", "constructor"]) {
    client.receive({ ...watch, command });
  }
  expect(watchArtifactResource).not.toHaveBeenCalled();
  expect(post).toHaveBeenCalledTimes(5);
});

it("ends a running stream when the page loses its trust, tells the page and the host, and never opens it again", async () => {
  const { post, client, lost } = open();
  let revoke!: () => void;
  const trusted = new Promise<void>(resolve => { revoke = resolve; });
  vi.mocked(watchArtifactResource).mockImplementationOnce(async function* () {
    yield { ok: true, data: 1 };
    await trusted;
    throw new ConnectError("untrusted", Code.PermissionDenied);
  });
  client.receive(watch);
  await vi.waitFor(() => { expect(post).toHaveBeenCalledTimes(1); });
  expect(lost).not.toHaveBeenCalled();
  revoke();
  await vi.waitFor(() => { expect(lost).toHaveBeenCalledTimes(1); });
  expect(post).toHaveBeenLastCalledWith({ type: "cf:view:resource", id: 2, result: { ok: false, revoked: true, error: "This page is no longer trusted to use Code Foundry." } }, "*");
  client.setHidden(true, false);
  client.setHidden(false);
  expect(watchArtifactResource).toHaveBeenCalledTimes(1);
});

it("answers a read refused for the page's trust as revoked", async () => {
  const { post, client } = open();
  vi.mocked(readArtifactResource).mockRejectedValue(new ConnectError("untrusted", Code.PermissionDenied));
  client.receive(read);
  await vi.waitFor(() => { expect(post.mock.lastCall?.[0]).toMatchObject({ id: 1, result: { ok: false, revoked: true } }); });
});

it("gives a failed read the daemon's code, and says when there was no answer", async () => {
  const { post, client } = open();
  const answer = async (err: unknown) => {
    vi.mocked(readArtifactResource).mockRejectedValueOnce(err);
    client.receive(read);
    await vi.waitFor(() => { expect(post).toHaveBeenCalledOnce(); });
    const [{ result }] = post.mock.lastCall as [{ result: unknown }];
    post.mockClear();
    return result;
  };
  const changed = new ConnectError("failed precondition: head changed", Code.FailedPrecondition, undefined, [{ desc: PageReadFailureSchema, value: { code: "changed" } }]);
  expect(await answer(changed)).toEqual({ ok: false, error: "head changed", code: "changed" });
  expect(await answer(new TypeError("Load failed"))).toMatchObject({ ok: false, code: "unavailable" });
  expect(await answer(new ConnectError("slow", Code.DeadlineExceeded))).toEqual({ ok: false, error: "slow", code: "unavailable" });
  // A daemon from before the codes: the text alone.
  expect(await answer(new ConnectError("odd", Code.FailedPrecondition))).toEqual({ ok: false, error: "odd" });
});

it("treats a full subscription pool as an ordinary error", async () => {
  const { post, client, lost } = open();
  vi.mocked(watchArtifactResource).mockImplementationOnce(async function* () {
    yield await Promise.reject(new ConnectError("full", Code.FailedPrecondition));
  });
  client.receive(watch);
  await vi.waitFor(() => { expect(post).toHaveBeenLastCalledWith({ type: "cf:view:resource", id: 2, result: { ok: false, error: "full" } }, "*"); });
  expect(lost).not.toHaveBeenCalled();
});

it("shares one event watch per source and drops old events on unsubscribe and close", async () => {
  const { post, client } = open();
  const events = vi.mocked(watchArtifactEvents);
  events.mockImplementation(async function* (_, source, signal) {
    yield { snapshot: true, event: { source } };
    await new Promise(resolve => { signal.addEventListener("abort", resolve); });
    yield { snapshot: false, event: { late: true } };
  });
  for (const source of ["threads", "threads", "thread", "settings", "terminal", "ui", "__proto__"]) {
    client.receive({ type: "cf:view:watch", source, path: "/other" });
  }
  await vi.waitFor(() => { expect(post).toHaveBeenCalledTimes(3); });
  expect(events.mock.calls.map(([identity, source]) => [identity, source])).toEqual([
    [doc, "threads"], [doc, "thread"], [doc, "settings"],
  ]);
  client.receive({ type: "cf:view:unwatch", source: "thread" });
  expect(events.mock.calls.map(([, , signal]) => signal.aborted)).toEqual([false, true, false]);
  client.receive({ type: "cf:view:unwatch", source: "settings" });
  client.close();
  expect(events.mock.calls.every(([, , signal]) => signal.aborted)).toBe(true);
  await Promise.resolve();
  expect(post).toHaveBeenCalledTimes(3);
});

it("ends an event stream the daemon refuses, and a page still trusted can ask for it again", async () => {
  const { post, client, lost } = open();
  vi.mocked(watchArtifactEvents).mockImplementationOnce(async function* () {
    yield await Promise.reject(new ConnectError("untrusted", Code.PermissionDenied));
  }).mockImplementationOnce(async function* (_, __, signal) {
    yield { snapshot: true, event: { settings: { snapshot: { revision: "7" } } } };
    await new Promise(resolve => { signal.addEventListener("abort", resolve); });
  });
  client.receive({ type: "cf:view:watch", source: "settings" });
  await vi.waitFor(() => { expect(lost).toHaveBeenCalledTimes(1); });
  expect(post.mock.lastCall?.[0]).toMatchObject({ type: "cf:view:eventError", source: "settings", failure: { revoked: true } });
  client.receive({ type: "cf:view:watch", source: "settings" });
  await vi.waitFor(() => { expect(post).toHaveBeenCalledTimes(2); });
  expect(post.mock.lastCall?.[0]).toMatchObject({ type: "cf:view:event", source: "settings", snapshot: true });
  client.close();
});

it("bounds outstanding reads and aborts them on close", () => {
  const { post, client } = open();
  vi.mocked(readArtifactResource).mockReturnValue(new Promise(() => {}));
  for (let id = 1; id <= 9; id++) client.receive({ ...read, id });
  expect(readArtifactResource).toHaveBeenCalledTimes(8);
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ id: 9 }), "*");
  client.close();
  expect(vi.mocked(readArtifactResource).mock.calls.every(([, signal]) => signal.aborted)).toBe(true);
});

it("continues existing feeds for 15 seconds and starts deferred watches with fresh snapshots on return", async () => {
  vi.useFakeTimers();
  const { post, client } = open();
  const resources = vi.mocked(watchArtifactResource);
  const events = vi.mocked(watchArtifactEvents);
  resources.mockImplementation(async function* (_, signal) {
    yield { ok: true, data: resources.mock.calls.length };
    await new Promise(resolve => { signal.addEventListener("abort", resolve); });
    yield { ok: true, data: "late" };
  });
  events.mockImplementation(async function* (_, source, signal) {
    yield { snapshot: true, event: { source } };
    await new Promise(resolve => { signal.addEventListener("abort", resolve); });
  });
  client.receive(watch);
  client.receive({ type: "cf:view:watch", source: "threads" });
  await vi.advanceTimersByTimeAsync(0);
  client.setHidden(true);
  client.receive({ type: "cf:view:watch", source: "settings" });
  client.receive(read);
  expect(readArtifactResource).not.toHaveBeenCalled();
  expect(post.mock.lastCall?.[0]).toEqual({ type: "cf:view:held", id: 1 });
  await vi.advanceTimersByTimeAsync(pageCachePolicy.subscribeMs - 1);
  expect(events).toHaveBeenCalledOnce();
  expect(resources.mock.calls[0]?.[1].aborted).toBe(false);
  client.setHidden(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(resources.mock.calls[0]?.[1].aborted).toBe(true);
  expect(events.mock.calls[0]?.[2].aborted).toBe(true);
  client.receive({ type: "cf:view:unwatch", source: "threads" });
  client.setHidden(false);
  expect(post.mock.calls.filter(([message]) => (message as { type: string }).type === "cf:view:resume")).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(0);
  expect(events.mock.calls.map(([, source]) => source)).toEqual(["threads", "settings"]);
  expect(resources).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(post.mock.calls)).not.toContain("late");
  expect(post.mock.calls.map(([message]) => message as unknown)).toContainEqual({
    type: "cf:view:resource", id: 2, result: { ok: true, data: 2 },
  });
  client.close();
});

it("needs a slot to read in the background and never runs actions even with a stale gesture", async () => {
  const post = vi.fn(), present = vi.fn(() => true);
  const client = new ArtifactResources(doc, { post, present } as unknown as PageHandle, vi.fn());
  const hold = pendingRead();
  vi.mocked(readArtifactResource).mockReturnValue(hold.promise);
  const events = vi.mocked(watchArtifactEvents);
  events.mockImplementation(async function* (_, source, signal) {
    yield { snapshot: true, event: { source } };
    await new Promise(resolve => { signal.addEventListener("abort", resolve); });
  });
  client.setHidden(true, true);
  client.receive({ ...read, type: "cf:view:invoke", command: "pr.show", args: { repo: "org/repo", number: 7 } });
  expect(present).not.toHaveBeenCalled();
  expect(post.mock.lastCall?.[0]).toMatchObject({ result: { ok: false } });
  client.receive(read);
  client.receive({ type: "cf:view:watch", source: "settings" });
  expect(readArtifactResource).toHaveBeenCalledOnce();
  expect(events).toHaveBeenCalledOnce();
  client.setHidden(true, false);
  expect(vi.mocked(readArtifactResource).mock.calls[0]?.[1].aborted).toBe(true);
  expect(events.mock.calls[0]?.[2].aborted).toBe(true);
  expect(post.mock.lastCall?.[0]).toEqual({ type: "cf:view:held", id: 1 });
  client.setHidden(true, true);
  expect(post).toHaveBeenCalledWith({ type: "cf:view:resume" }, "*");
  expect(events).toHaveBeenCalledTimes(2);
  hold.resolve(result);
  await hold.promise;
  expect(readArtifactResource).toHaveBeenCalledOnce();
  expect(JSON.stringify(post.mock.calls)).not.toContain("authenticated");
  client.close();
  expect(events.mock.calls[1]?.[2].aborted).toBe(true);
});

it("holds the page open from the first read whose value lasts as long as it, also in a hidden tab, until the document goes", async () => {
  const post = vi.fn();
  const lost = vi.fn();
  const client = new ArtifactResources(doc, { id: "view", post } as unknown as PageHandle, lost);
  const signals: AbortSignal[] = [];
  let held = () => {};
  vi.mocked(holdArtifact).mockImplementation(async function* (_doc, _view, signal) {
    signals.push(signal);
    await new Promise<void>(resolve => { held = resolve; });
    yield "held";
    await new Promise<void>(resolve => { signal.addEventListener("abort", () => { resolve(); }); });
  });
  const api = vi.mocked(readArtifactResource).mockResolvedValue(result);
  const address = { ...read, command: "file.url", args: { path: "~/shot.png" } };
  client.receive(read);
  expect(holdArtifact).not.toHaveBeenCalled();
  client.receive({ ...address, id: 3 });
  client.receive({ ...address, id: 4 });
  await vi.waitFor(() => { expect(signals).toHaveLength(1); });
  expect(api).toHaveBeenCalledTimes(1);
  held();
  await vi.waitFor(() => { expect(api).toHaveBeenCalledTimes(3); });
  expect(holdArtifact).toHaveBeenCalledExactlyOnceWith(doc, "view", expect.any(AbortSignal));
  expect(api.mock.calls.map(([query]) => query.viewId)).toEqual([undefined, "view", "view"]);
  client.setHidden(true, false);
  expect(signals[0]?.aborted).toBe(false);
  client.close();
  expect(signals[0]?.aborted).toBe(true);
  expect(lost).not.toHaveBeenCalled();
});

it.each([
  ["trust that ended", new ConnectError("refused", Code.PermissionDenied), { ok: false, error: "This page is no longer trusted to use Code Foundry.", revoked: true }, 1],
  ["a daemon that does not answer", new ConnectError("down", Code.Unavailable), { ok: false, error: "down", code: "unavailable" }, 0],
])("answers the read with %s when the page cannot be held, and tries again for the next", async (_, err, told, reloads) => {
  const post = vi.fn();
  const lost = vi.fn();
  const client = new ArtifactResources(doc, { id: "view", post } as unknown as PageHandle, lost);
  vi.mocked(holdArtifact).mockImplementation(async function* () { yield await Promise.reject<"held">(err); });
  const address = { ...read, command: "file.url", args: { path: "~/shot.png" } };
  for (const id of [1, 2]) {
    client.receive({ ...address, id });
    await vi.waitFor(() => { expect(post).toHaveBeenLastCalledWith({ type: "cf:view:response", id, result: told }, "*"); });
  }
  expect(holdArtifact).toHaveBeenCalledTimes(2);
  expect(readArtifactResource).not.toHaveBeenCalled();
  expect(lost).toHaveBeenCalledTimes(2 * reloads);
  client.close();
});

it("gives every read that meets a hidden page back to it, also one of a connected service, and no action", async () => {
  const { post, client } = open();
  const compare = pendingRead();
  vi.mocked(readArtifactResource).mockReturnValueOnce(compare.promise);
  vi.mocked(credentialFetch).mockReturnValue(new Promise(() => {}));
  const service = { ...read, command: "tracker", type: "cf:view:credentialFetch", args: { url: "https://api.test/" } };
  const told = () => post.mock.calls.map(([msg]) => msg as { type: string; id?: number }).map(msg => [msg.type.slice("cf:view:".length), msg.id]);
  client.receive(read);
  client.receive({ ...service, id: 2 });
  client.setHidden(true);
  // The service is the user's: it is not asked for a page out of view, and not left to finish.
  expect(vi.mocked(credentialFetch).mock.calls[0]?.[3].aborted).toBe(true);
  compare.resolve(result);
  await vi.waitFor(() => { expect(told()).toEqual([["held", 2], ["response", 1]]); });
  client.receive({ ...read, id: 3 });
  client.receive({ ...service, id: 4 });
  client.receive({ ...service, type: "cf:view:credentialStatus", args: {}, id: 5 });
  client.receive({ ...service, type: "cf:view:credential", args: {}, id: 6 });
  client.receive({ ...read, type: "cf:view:invoke", command: "pr.show", id: 7 });
  expect(told().slice(2)).toEqual([["held", 3], ["held", 4], ["held", 5], ["response", 6], ["response", 7]]);
  client.setHidden(false);
  expect(told().slice(7)).toEqual([["resume", undefined]]);
  expect(readArtifactResource).toHaveBeenCalledOnce();
  // A page that works in the background goes on with all of them.
  vi.mocked(artifactCredential).mockReturnValue(new Promise(() => {}));
  client.receive({ ...service, type: "cf:view:credentialStatus", args: {}, id: 8 });
  client.setHidden(true, true);
  client.receive({ ...service, id: 9 });
  expect(vi.mocked(artifactCredential).mock.calls[0]?.[4].aborted).toBe(false);
  expect(told()).toHaveLength(8);
  client.close();
});
