import { Code, ConnectError } from "@connectrpc/connect";
import { afterEach, expect, it, vi } from "vitest";
import { readArtifactResource, watchArtifactResource } from "@/api/artifactResources";
import { ArtifactResources } from "./artifactResources";
import type { PageHandle } from "./NativePage";

vi.mock("@/api/artifactResources", async original => ({
  ...await original<typeof import("@/api/artifactResources")>(),
  readArtifactResource: vi.fn(),
  watchArtifactResource: vi.fn(),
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

afterEach(() => { vi.resetAllMocks(); });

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
  expect(client.active).toBe(false);
});

it("does not dispatch other capabilities, actions or malformed messages", () => {
  const { post, client } = open();
  for (const overrides of [{ command: "thread.list" }, { command: "pr.close" }, { version: 2 }, { args: [] }]) {
    client.receive({ ...read, ...overrides });
  }
  client.receive({ ...read, type: "cf:view:invoke" });
  expect(post).toHaveBeenCalledTimes(4);
  expect(readArtifactResource).not.toHaveBeenCalled();
  expect(client.active).toBe(false);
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
  client.setAccess(false);
  client.setAccess(false);
  expect(vi.mocked(watchArtifactResource).mock.calls[0]?.[1].aborted).toBe(true);
  expect(vi.mocked(readArtifactResource).mock.calls[0]?.[1].aborted).toBe(true);
  expect(post.mock.calls[1]?.[0]).toMatchObject({ id: 1, result: { revoked: true, ok: false } });
  expect(post.mock.calls[2]?.[0]).toMatchObject({ id: 2, result: { revoked: true, ok: false } });
  client.setAccess(true);
  client.setAccess(true);
  late.resolve(result);
  await vi.waitFor(() => { expect(post).toHaveBeenCalledTimes(4); });
  expect(post).toHaveBeenLastCalledWith({ type: "cf:view:resource", id: 2, result: { ok: true, data: 1 } }, "*");
  expect(watchArtifactResource).toHaveBeenCalledTimes(2);
  client.receive({ type: "cf:view:unwatchResource", id: 2 });
  expect(vi.mocked(watchArtifactResource).mock.calls[1]?.[1].aborted).toBe(true);
  expect(client.active).toBe(false);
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
  client.setAccess(true);
  await vi.waitFor(() => { expect(client.active).toBe(false); });
  expect(post).toHaveBeenLastCalledWith({ type: "cf:view:resource", id: 2, result: { ok: false, error: "full" } }, "*");
  expect(recheck).toHaveBeenCalledTimes(1);
});

it("bounds outstanding reads and aborts them on close", () => {
  const { post, client } = open();
  vi.mocked(readArtifactResource).mockReturnValue(new Promise(() => {}));
  for (let id = 1; id <= 9; id++) client.receive({ ...read, id });
  expect(readArtifactResource).toHaveBeenCalledTimes(8);
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ id: 9 }), "*");
  client.close();
  expect(vi.mocked(readArtifactResource).mock.calls.every(([, signal]) => signal.aborted)).toBe(true);
  expect(client.active).toBe(false);
});
