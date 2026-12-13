import { expect, it, vi } from "vitest";
import { artifactCredential, pageCredential, removeArtifactCredential } from "./pageCredential";

const mocks = vi.hoisted(() => ({ edit: vi.fn(), metadata: vi.fn(), artifact: vi.fn(), configure: vi.fn() }));
vi.mock("../../bindings/github.com/alexwaumann/code-foundry/gui/daemonservice", () => ({ ConfigurePageCredential: mocks.edit, ConfigureArtifactCredential: mocks.configure }));
vi.mock("./endpoint", () => ({ daemon: { client: () => ({ pageCredential: mocks.metadata, artifactCredential: mocks.artifact }) } }));

it("keeps the owner and revision in the host and sends only presence to the document", async () => {
  mocks.metadata.mockResolvedValueOnce({ plugin: "notes", backendAccess: true, updatedAtMs: 9n }).mockResolvedValueOnce({ updatedAtMs: 0n });
  const status = () => pageCredential("view", "instance", "binding", "api", false, new AbortController().signal);
  await expect(status()).resolves.toEqual({ ok: true, data: { saved: true } });
  await expect(status()).resolves.toEqual({ ok: true, data: { saved: false } });
  expect(mocks.metadata.mock.calls[0]?.[0]).toEqual({ instance: "instance", binding: "binding", key: "api" });
  expect(mocks.edit).not.toHaveBeenCalled();
});

it("pins artifact operations to the current file edition and limits replies to saved status", async () => {
  const doc = { path: "/tracker.html", artifactId: "a", documentId: "edition" };
  const signal = new AbortController().signal;
  mocks.artifact.mockResolvedValueOnce({ saved: true, revision: "private", maxBytes: 1800 });
  await expect(artifactCredential("view", doc, "token", false, signal)).resolves.toEqual({ ok: true, data: { saved: true } });
  expect(mocks.artifact.mock.calls[0]?.[0]).toEqual({ ...doc, key: "token" });
  mocks.configure.mockResolvedValueOnce(false);
  await expect(artifactCredential("view", doc, "token", true, signal)).resolves.toMatchObject({ ok: false, reason: "cancelled" });
  expect(mocks.configure).toHaveBeenCalledWith("view", doc.path, "a", "edition", "token");
  mocks.artifact.mockResolvedValueOnce({ cleanupPending: true });
  await expect(removeArtifactCredential(doc, "token", "r2")).resolves.toBe(true);
  expect(mocks.artifact.mock.calls[1]?.[0]).toEqual({ ...doc, key: "token", remove: true, revision: "r2" });
});

it("ties the native prompt to the visible document and cancels pending input", async () => {
  const controller = new AbortController();
  const edit = () => pageCredential("view", "instance", "binding", "api", true, controller.signal);
  mocks.edit.mockResolvedValueOnce(true);
  await expect(edit()).resolves.toEqual({ ok: true, data: { saved: true } });
  expect(mocks.edit).toHaveBeenCalledWith("view", "instance", "binding", "api");
  const cancel = vi.fn();
  mocks.edit.mockReturnValueOnce(Object.assign(Promise.resolve(false), { cancel }));
  const pending = edit();
  controller.abort();
  await expect(pending).resolves.toMatchObject({ ok: false, reason: "cancelled" });
  expect(cancel).toHaveBeenCalledOnce();
  await expect(edit()).rejects.toThrow();
  expect(mocks.edit).toHaveBeenCalledTimes(2);
});
