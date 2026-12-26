import { expect, it, vi } from "vitest";
import { prefetchArtifactResource, readArtifactResource } from "./artifactResources";
import { callFrontend } from "./plugin";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), prefetchResource: vi.fn(), callFrontend: vi.fn() }));
vi.mock("./endpoint", () => ({ daemon: { client: () => mocks } }));
const signal = new AbortController().signal;

it("reads for an HTML page by the operation's name, with the page in the view that reads", async () => {
  mocks.invoke.mockResolvedValueOnce({ resultJson: '{"items":[]}' });
  const doc = { path: "/a.html", artifactId: "a", documentId: "d" };
  await expect(readArtifactResource({ ...doc, resource: "pr.list", argsJson: "{}", select: ["items"], viewId: "v" }, signal)).resolves.toEqual({ ok: true, data: { items: [] } });
  expect(mocks.invoke).toHaveBeenLastCalledWith(
    { name: "pr.list", page: { page: { case: "html", value: { ...doc, viewId: "v" } } }, argsJson: "{}", select: ["items"] },
    { signal, timeoutMs: 15000 });
  await prefetchArtifactResource({ ...doc, resource: "pr.list", argsJson: "{}" }, signal);
  expect(mocks.prefetchResource).toHaveBeenLastCalledWith({ resource: "pr.list", argsJson: "{}", page: { page: { case: "html", value: { ...doc, viewId: "" } } } }, { signal });
});

it("reads for a plugin's page by the operation's name, and acts through CallFrontend", async () => {
  const page = { instance: "i", binding: "b", version: 3, tabId: "t" };
  const ref = { page: { case: "plugin", value: { ...page, version: 3n } } };
  mocks.invoke.mockResolvedValueOnce({ resultJson: '"text"' });
  await expect(callFrontend({ ...page, command: "file.read", argsJson: "{}", readOnly: true }, signal))
    .resolves.toEqual({ ok: true, message: "", data: "text", exitCode: 0, asked: false });
  expect(mocks.invoke).toHaveBeenLastCalledWith({ name: "file.read", page: ref, argsJson: "{}", select: [] }, expect.objectContaining({ signal }));
  await expect(callFrontend({ ...page, command: "file.read", argsJson: "{}", readOnly: true, prefetch: true }, signal))
    .resolves.toMatchObject({ ok: true, data: null });
  expect(mocks.prefetchResource).toHaveBeenLastCalledWith({ resource: "file.read", argsJson: "{}", page: ref }, { signal });
  mocks.callFrontend.mockResolvedValueOnce({ message: "Archived", dataJson: "", exitCode: 0, asked: false });
  await callFrontend({ ...page, command: "thread.archive", argsJson: "{}", readOnly: false, yes: true }, signal);
  expect(mocks.callFrontend).toHaveBeenLastCalledWith(
    { instance: "i", binding: "b", version: 3n, command: "thread.archive", argsJson: "{}", interactive: true, yes: true, tabId: "t" }, expect.objectContaining({ signal }));
});
