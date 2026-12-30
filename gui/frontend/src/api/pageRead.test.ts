import { expect, it, vi } from "vitest";
import { prefetchArtifactResource, readArtifactResource } from "./artifactResources";
import { actPage } from "./pageAct";
import { pluginPageRef } from "./pageRef";
import { readPluginPage } from "./plugin";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), prefetchResource: vi.fn() }));
vi.mock("./endpoint", () => ({ daemon: { client: () => mocks } }));
vi.mock("./events", async (orig) => ({ ...(await orig<typeof import("./events")>()), currentClientId: () => "w1" }));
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

it("reads for a plugin's page by the operation's name, and acts as the page with the gesture", async () => {
  const page = { instance: "i", binding: "b", version: 3, tabId: "t" };
  const ref = pluginPageRef(page);
  mocks.invoke.mockResolvedValueOnce({ resultJson: '"text"' });
  await expect(readPluginPage({ ...page, command: "file.read", argsJson: "{}" }, signal))
    .resolves.toEqual({ message: "", data: "text" });
  expect(mocks.invoke).toHaveBeenLastCalledWith({ name: "file.read", page: ref, argsJson: "{}", select: [] }, expect.objectContaining({ signal }));
  await expect(readPluginPage({ ...page, command: "file.read", argsJson: "{}", prefetch: true }, signal))
    .resolves.toEqual({ message: "", data: null });
  expect(mocks.prefetchResource).toHaveBeenLastCalledWith({ resource: "file.read", argsJson: "{}", page: ref }, { signal });
  mocks.invoke.mockResolvedValueOnce({ message: "Archived", resultJson: "", exitCode: 0 });
  await expect(actPage(ref, "thread.archive", "{}", { threadId: "", yes: true, signal, timeoutMs: 30_000 })).resolves.toEqual({ asked: null, message: "Archived", resultJson: "", exitCode: 0 });
  expect(mocks.invoke).toHaveBeenLastCalledWith(
    { name: "thread.archive", page: ref, argsJson: "{}", gesture: true, yes: true, context: { activeThreadId: "" }, window: "w1" }, { signal, timeoutMs: 30_000 });
});
