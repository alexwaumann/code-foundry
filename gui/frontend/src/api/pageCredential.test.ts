import { expect, it, vi } from "vitest";
import { artifactCredential, credentialFetch, pageCredential, removeArtifactCredential } from "./pageCredential";

const mocks = vi.hoisted(() => ({ edit: vi.fn(), metadata: vi.fn(), artifact: vi.fn(), configure: vi.fn() }));
vi.mock("../../bindings/github.com/alexwaumann/code-foundry/gui/daemonservice", () => ({ ConfigurePageCredential: mocks.edit, ConfigureArtifactCredential: mocks.configure }));
// One PageService.credential for both kinds of page, told apart by the PageRef.
const kindOf = (req: { page: { page: { case: string } } }) => req.page.page.case;
vi.mock("./endpoint", () => ({ daemon: { client: () => ({ credential: (req: never, options: never): unknown => (kindOf(req) === "plugin" ? mocks.metadata : mocks.artifact)(req, options) }) } }));
const plugin = (instance: string, binding: string) => ({ page: { case: "plugin", value: { instance, binding, version: 0n } } });
const html = (doc: { path: string; artifactId: string; documentId: string }) => ({ page: { case: "html", value: doc } });

it("keeps the owner and revision in the host and sends only presence to the document", async () => {
  mocks.metadata.mockResolvedValueOnce({ plugin: "notes", backendAccess: true, updatedAtMs: 9n }).mockResolvedValueOnce({ updatedAtMs: 0n });
  const status = () => pageCredential("view", "instance", "binding", "api", false, new AbortController().signal);
  await expect(status()).resolves.toEqual({ ok: true, data: { saved: true } });
  await expect(status()).resolves.toEqual({ ok: true, data: { saved: false } });
  expect(mocks.metadata.mock.calls[0]?.[0]).toEqual({ page: plugin("instance", "binding"), key: "api" });
  expect(mocks.edit).not.toHaveBeenCalled();
});

it("pins artifact operations to the current file edition and limits replies to saved status", async () => {
  const doc = { path: "/tracker.html", artifactId: "a", documentId: "edition" };
  const signal = new AbortController().signal;
  mocks.artifact.mockResolvedValueOnce({ saved: true, revision: "private", maxBytes: 1800 });
  await expect(artifactCredential("view", doc, "token", false, signal)).resolves.toEqual({ ok: true, data: { saved: true } });
  expect(mocks.artifact.mock.calls[0]?.[0]).toEqual({ page: html(doc), key: "token" });
  mocks.configure.mockResolvedValueOnce(false);
  await expect(artifactCredential("view", doc, "token", true, signal)).resolves.toMatchObject({ ok: false, code: "declined" });
  expect(mocks.configure).toHaveBeenCalledWith("view", doc.path, "a", "edition", "token", "");
  mocks.artifact.mockResolvedValueOnce({ cleanupPending: true });
  await expect(removeArtifactCredential(doc, "token", "r2")).resolves.toBe(true);
  expect(mocks.artifact.mock.calls[1]?.[0]).toEqual({ page: html(doc), key: "token", remove: true, revision: "r2" });
});

it("delivers the answer as fetch has it, and of a failure no detail", async () => {
  const p = { instance: "test", binding: "live" };
  const url = "https://api.test/read";
  const signal = new AbortController().signal;
  mocks.metadata.mockResolvedValueOnce({ httpStatus: 401, statusText: "401 Unauthorized", headers: { "content-type": "application/json" }, body: '{"expired":true}' });
  await expect(credentialFetch(p, "key", url, signal)).resolves.toEqual({ ok: true, data: { status: 401, statusText: "401 Unauthorized", url, headers: { "content-type": "application/json" }, body: '{"expired":true}' } });
  expect(mocks.metadata).toHaveBeenLastCalledWith({ page: plugin(p.instance, p.binding), key: "key", fetchUrl: url }, { signal, timeoutMs: 15000 });
  const doc = { path: "/a.html", artifactId: "a", documentId: "doc" };
  mocks.artifact.mockRejectedValueOnce(new Error("private transport detail"));
  const reply = await credentialFetch(doc, "key", url, signal);
  expect(reply.ok).toBe(false);
  expect(JSON.stringify(reply)).not.toContain("private");
});

it("ties the native prompt to the visible document and cancels pending input", async () => {
  const controller = new AbortController();
  const edit = () => pageCredential("view", "instance", "binding", "api", true, controller.signal);
  mocks.edit.mockResolvedValueOnce(true);
  await expect(edit()).resolves.toEqual({ ok: true, data: { saved: true } });
  expect(mocks.edit).toHaveBeenCalledWith("view", "instance", "binding", "api", "");
  const cancel = vi.fn();
  mocks.edit.mockReturnValueOnce(Object.assign(Promise.resolve(false), { cancel }));
  const pending = edit();
  controller.abort();
  await expect(pending).resolves.toMatchObject({ ok: false, code: "cancelled" });
  expect(cancel).toHaveBeenCalledOnce();
  await expect(edit()).rejects.toThrow();
  expect(mocks.edit).toHaveBeenCalledTimes(2);
});
