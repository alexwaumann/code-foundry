import { expect, it, vi } from "vitest";
import { pageCredential } from "./pageCredential";

const mocks = vi.hoisted(() => ({ edit: vi.fn(), metadata: vi.fn() }));
vi.mock("../../bindings/github.com/alexwaumann/code-foundry/gui/daemonservice", () => ({ ConfigurePageCredential: mocks.edit }));
vi.mock("./endpoint", () => ({ daemon: { client: () => ({ pageCredential: mocks.metadata }) } }));

it("keeps the owner and revision in the host and sends only presence to the document", async () => {
  mocks.metadata.mockResolvedValueOnce({ plugin: "notes", backendAccess: true, updatedAtMs: 9n }).mockResolvedValueOnce({ updatedAtMs: 0n });
  const status = () => pageCredential("view", "instance", "binding", "api", false, new AbortController().signal);
  await expect(status()).resolves.toEqual({ ok: true, data: { saved: true } });
  await expect(status()).resolves.toEqual({ ok: true, data: { saved: false } });
  expect(mocks.metadata.mock.calls[0]?.[0]).toEqual({ instance: "instance", binding: "binding", key: "api" });
  expect(mocks.edit).not.toHaveBeenCalled();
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
