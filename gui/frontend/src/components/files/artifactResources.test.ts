import { Code, ConnectError } from "@connectrpc/connect";
import { afterEach, expect, it, vi } from "vitest";
import { readArtifactResource, watchArtifactEvents, watchArtifactResource } from "@/api/artifactResources";
import { documentFetch } from "@/api/documentFetch";
import { artifactCredential, credentialFetch } from "@/api/pageCredential";
import { pageCachePolicy } from "@/shell/pageCache";
import { ArtifactResources } from "./artifactResources";
import type { PageHandle } from "./NativePage";

vi.mock("@/api/documentFetch", () => ({ documentFetch: vi.fn() }));
vi.mock("@/api/pageCredential", () => ({ artifactCredential: vi.fn(), credentialFetch: vi.fn() }));
vi.mock("@/api/artifactResources", async original => ({
  ...await original<typeof import("@/api/artifactResources")>(),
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
  const recheck = vi.fn();
  const client = new ArtifactResources(doc, { post } as unknown as PageHandle, recheck);
  return { post, client, recheck };
}

afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); });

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

it("fetches for the mounted document without a grant, in view or with a background slot", () => {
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
  const session = new ArtifactResources(doc, { id: "view", post, present } as unknown as PageHandle, vi.fn());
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
  expect(session.activeGroups.size).toBe(0);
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
  expect(client.activeGroups.size).toBe(0);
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
  expect(client.activeGroups.size).toBe(0);
});

it("cancels only reads in the revoked group and never replays them on regrant", async () => {
  const { post, client } = open();
  const pending = pendingRead();
  vi.mocked(readArtifactResource).mockReturnValue(pending.promise);
  for (const [i, command] of ["thread.list", "project.list", "workspace.list", "pr.checks"].entries()) {
    client.receive({ ...read, id: i + 1, command, group: "pr.read" });
  }
  expect(client.activeGroups).toEqual(new Set(["threads.read", "projects.read", "pr.read"]));
  client.setAccess("projects.read", false);
  expect(client.activeGroups).toEqual(new Set(["threads.read", "pr.read"]));
  expect(vi.mocked(readArtifactResource).mock.calls.map(([, signal]) => signal.aborted)).toEqual([false, true, true, false]);
  client.setAccess("projects.read", true);
  pending.resolve(result);
  await pending.promise;
  expect(post.mock.calls.map(([msg]) => msg as unknown)).toMatchObject([
    { id: 2, result: { revoked: true } }, { id: 3, result: { revoked: true } },
    { id: 1, result: { ok: true } }, { id: 4, result: { ok: true } },
  ]);
  expect(readArtifactResource).toHaveBeenCalledTimes(4);
  expect(client.activeGroups.size).toBe(0);
});

it("rejects one-shot watches before opening a stream", () => {
  const { post, client } = open();
  for (const command of ["thread.list", "project.list", "pr.checks", "pr.diff", "constructor"]) {
    client.receive({ ...watch, command });
  }
  expect(watchArtifactResource).not.toHaveBeenCalled();
  expect(post).toHaveBeenCalledTimes(5);
  expect(client.activeGroups.size).toBe(0);
});

it("cancels work and clears snapshots on revocation, then opens only fresh watches", async () => {
  const { post, client } = open();
  const late = pendingRead();
  vi.mocked(readArtifactResource).mockReturnValue(late.promise);
  vi.mocked(watchArtifactResource).mockImplementation(async function* (_, signal) {
    yield { ok: true, data: 1 };
    await new Promise(resolve => { signal.addEventListener("abort", resolve); });
    yield { ok: true, data: 2 };
  });
  client.receive(read);
  client.receive(watch);
  await vi.waitFor(() => { expect(post).toHaveBeenCalledTimes(1); });
  client.setAccess("threads.read", false);
  expect(vi.mocked(watchArtifactResource).mock.calls[0]?.[1].aborted).toBe(false);
  client.setAccess("pr.read", false);
  client.setAccess("pr.read", false);
  expect(vi.mocked(watchArtifactResource).mock.calls[0]?.[1].aborted).toBe(true);
  expect(vi.mocked(readArtifactResource).mock.calls[0]?.[1].aborted).toBe(true);
  expect(post.mock.calls[1]?.[0]).toMatchObject({ id: 1, result: { revoked: true, ok: false } });
  expect(post.mock.calls[2]?.[0]).toMatchObject({ id: 2, result: { revoked: true, ok: false } });
  client.setAccess("pr.read", true);
  client.setAccess("pr.read", true);
  late.resolve(result);
  await vi.waitFor(() => { expect(post).toHaveBeenCalledTimes(4); });
  expect(post).toHaveBeenLastCalledWith({ type: "cf:view:resource", id: 2, result: { ok: true, data: 1 } }, "*");
  expect(watchArtifactResource).toHaveBeenCalledTimes(2);
  client.receive({ type: "cf:view:unwatchResource", id: 2 });
  expect(vi.mocked(watchArtifactResource).mock.calls[1]?.[1].aborted).toBe(true);
  expect(client.activeGroups.size).toBe(0);
});

it("rechecks a denied watch and treats a full subscription pool as an ordinary error", async () => {
  const { post, client, recheck } = open();
  vi.mocked(watchArtifactResource).mockImplementationOnce(async function* () {
    yield await Promise.reject(new ConnectError("denied", Code.PermissionDenied));
  }).mockImplementationOnce(async function* () {
    yield await Promise.reject(new ConnectError("full", Code.FailedPrecondition));
  });
  client.receive(watch);
  await vi.waitFor(() => { expect(recheck).toHaveBeenCalledTimes(1); });
  expect(post.mock.lastCall?.[0]).toMatchObject({ result: { revoked: true } });
  client.setAccess("pr.read", true);
  await vi.waitFor(() => { expect(client.activeGroups.size).toBe(0); });
  expect(post).toHaveBeenLastCalledWith({ type: "cf:view:resource", id: 2, result: { ok: false, error: "full" } }, "*");
  expect(recheck).toHaveBeenCalledTimes(1);
});

it("shares one event watch per source and drops old events on revoke, unsubscribe and close", async () => {
  const { post, client } = open();
  const events = vi.mocked(watchArtifactEvents);
  events.mockImplementation(async function* (_, source, signal) {
    yield { snapshot: true, event: { source } };
    await new Promise(resolve => { signal.addEventListener("abort", resolve); });
    yield { snapshot: false, event: { late: true } };
  });
  for (const source of ["threads", "threads", "thread", "settings", "terminal", "ui", "__proto__"]) {
    client.receive({ type: "cf:view:watch", source, path: "/other", group: "pr.read" });
  }
  await vi.waitFor(() => { expect(post).toHaveBeenCalledTimes(3); });
  expect(events.mock.calls.map(([identity, source]) => [identity, source])).toEqual([
    [doc, "threads"], [doc, "thread"], [doc, "settings"],
  ]);
  expect(client.activeGroups).toEqual(new Set(["app.read", "threads.read"]));
  client.setAccess("threads.read", false);
  expect(events.mock.calls.map(([, , signal]) => signal.aborted)).toEqual([true, true, false]);
  for (const source of ["threads", "thread"]) {
    expect(post.mock.calls.map(([message]) => message as unknown)).toContainEqual(expect.objectContaining({ type: "cf:view:eventError", source }));
  }
  client.receive({ type: "cf:view:unwatch", source: "thread" });
  client.setAccess("threads.read", true);
  await vi.waitFor(() => { expect(post).toHaveBeenCalledTimes(6); });
  expect(post).toHaveBeenLastCalledWith({ type: "cf:view:event", source: "threads", snapshot: true, event: { source: "threads" } }, "*");
  expect(events).toHaveBeenCalledTimes(4);
  client.receive({ type: "cf:view:unwatch", source: "settings" });
  client.close();
  expect(events.mock.calls.every(([, , signal]) => signal.aborted)).toBe(true);
  await Promise.resolve();
  expect(post).toHaveBeenCalledTimes(6);
});

it("rechecks a stream rejected by the daemon and resumes only after a fresh grant", async () => {
  const { post, client, recheck } = open();
  vi.mocked(watchArtifactEvents).mockImplementationOnce(async function* () {
    yield await Promise.reject(new ConnectError("denied", Code.PermissionDenied));
  }).mockImplementationOnce(async function* (_, __, signal) {
    yield { snapshot: true, event: { settings: { snapshot: { revision: "7" } } } };
    await new Promise(resolve => { signal.addEventListener("abort", resolve); });
  });
  client.receive({ type: "cf:view:watch", source: "settings" });
  await vi.waitFor(() => { expect(recheck).toHaveBeenCalledTimes(1); });
  expect(post.mock.lastCall?.[0]).toMatchObject({ type: "cf:view:eventError", source: "settings", failure: { revoked: true } });
  client.setAccess("pr.read", true);
  client.setAccess("app.read", false);
  expect(watchArtifactEvents).toHaveBeenCalledTimes(1);
  client.setAccess("app.read", true);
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
  expect(client.activeGroups.size).toBe(0);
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
  expect(post.mock.lastCall?.[0]).toMatchObject({ result: { ok: false, error: "Reads are paused while this tab is hidden." } });
  await vi.advanceTimersByTimeAsync(pageCachePolicy.subscribeMs - 1);
  expect(events).toHaveBeenCalledOnce();
  expect(resources.mock.calls[0]?.[1].aborted).toBe(false);
  client.setHidden(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(resources.mock.calls[0]?.[1].aborted).toBe(true);
  expect(events.mock.calls[0]?.[2].aborted).toBe(true);
  client.receive({ type: "cf:view:unwatch", source: "threads" });
  client.setHidden(false);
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
  expect(post.mock.lastCall?.[0]).toMatchObject({ result: { reason: "cancelled" } });
  client.setAccess("app.read", false);
  client.setHidden(true, true);
  expect(events).toHaveBeenCalledOnce();
  client.setAccess("app.read", true);
  expect(events).toHaveBeenCalledTimes(2);
  hold.resolve(result);
  await hold.promise;
  expect(readArtifactResource).toHaveBeenCalledOnce();
  expect(JSON.stringify(post.mock.calls)).not.toContain("authenticated");
  client.close();
  expect(events.mock.calls[1]?.[2].aborted).toBe(true);
});
