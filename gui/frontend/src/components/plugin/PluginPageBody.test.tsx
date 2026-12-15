import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyContext } from "@/stores/context";
import { usePluginSurfacesStore } from "@/stores/pluginSurfaces";
import { callFrontend, pagePreferences, watchFrontendEvents, watchFrontendResource } from "@/api/plugin";
import { documentFetch } from "@/api/documentFetch";
import { ViewContext } from "./context";
import { PluginPageBody } from "./PluginPageBody";
import { tabState } from "./pageState";

vi.mock("@/api/documentFetch", () => ({ documentFetch: vi.fn() }));
vi.mock("@/api/plugin", async (orig) => ({ ...(await orig<typeof import("@/api/plugin")>()), ...(await import("@/test/pluginSurfaceFakes")).surfaceFakes, pagePreferences: vi.fn(), callFrontend: vi.fn(), watchFrontendEvents: vi.fn(), watchFrontendResource: vi.fn() }));

/**
 * One document that is given another target, as a file viewer is when its tab goes on to the
 * next file: each message counts for the target it names (PluginPageBody).
 */

const A = "reader/file/file:1:/w/a.ts";
const B = "reader/file/file:1:/w/b.ts";
const bundle = { entry: "ui/index.html", packageSession: "s", assets: {}, events: ["thread"], reads: ["git.file"], commands: ["thread.pin"] };
const messages: Record<string, unknown>[] = [];
const mounts = () => messages.filter((m) => m.type === "mount").map((m) => m.id as string);
const posts = (type?: string) => messages.filter((m) => m.type === "post").map((m) => m.data as Record<string, unknown>).filter((m) => !type || m.type === "cf:view:" + type);
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

function receive(instance: string | undefined, data: object, present = true) {
  act(() => {
    window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id: mounts().at(-1), packet: { type: "message", origin: "null", json: JSON.stringify({ instance, ...data }) }, present } }));
  });
}

const id = (instance: string) => "session-" + instance;
const tabOf = (instance: string) => "tab " + instance;
/** The body as it is for a target. Its place in the tree stays, so the document does too. */
function view(instance: string) {
  const page = { key: "ui/index.html", title: "File", html: "<p>file</p>", preferencesId: id(instance), actions: ["click"], bundle };
  act(() => {
    usePluginSurfacesStore.setState({ watches: { w: { plugin: "reader", surface: "file", context: emptyContext, instance, phase: "live", message: "", pluginState: "running", version: 1, view: { nodes: [], page }, hostRendered: false, error: null } } });
  });
  return (
    <ViewContext value={{ watchKey: "w", instance, viewTab: "", uiContext: emptyContext, inert: false }}>
      <PluginPageBody page={page} version={1} identity={tabOf(instance)} tabId="t-1" provider="Reader">viewer</PluginPageBody>
    </ViewContext>
  );
}

/** A document that shows A. */
async function opened() {
  const tab = render(view(A));
  receive(undefined, { type: "cf:view:ready" });
  await tick();
  expect(posts("snapshot")).toHaveLength(1);
  return tab;
}

beforeEach(() => {
  messages.length = 0;
  vi.stubGlobal("webkit", { messageHandlers: { pageViews: { postMessage: (m: Record<string, unknown>) => messages.push(m) } } });
  vi.mocked(pagePreferences).mockReset().mockImplementation((instance) => Promise.resolve({ state: JSON.stringify({ of: instance }), shared: "" }));
  for (const api of [callFrontend, watchFrontendEvents, watchFrontendResource, documentFetch]) vi.mocked(api).mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("waits for the new target's own values, and keeps the document", async () => {
  const tab = await opened();
  expect(posts("snapshot")[0]).toMatchObject({ instance: A, state: { of: A } });
  let read!: () => void;
  vi.mocked(pagePreferences).mockReturnValueOnce(new Promise((resolve) => { read = () => { resolve({ state: '{"of":"B"}', shared: "" }); }; }));
  tab.rerender(view(B));
  await tick();
  expect(posts("snapshot")).toHaveLength(1);
  read();
  await tick();
  expect(posts("snapshot").at(-1)).toMatchObject({ instance: B, state: { of: "B" } });
  expect(mounts()).toHaveLength(1);
});

it("keeps what the page says of a target for that one, also after it was left", async () => {
  const tab = await opened();
  tab.rerender(view(B));
  await tick();
  receive(A, { type: "cf:view:remember", state: { fold: [1] } });
  receive(A, { type: "cf:view:draft", state: "half a comment" });
  receive(A, { type: "cf:view:scroll", x: 0, y: 700 });
  receive(B, { type: "cf:view:draft", state: "of B" });
  await tick();
  expect(vi.mocked(pagePreferences).mock.calls.filter(([, , change]) => change?.state)).toEqual([[A, id(A), { state: '{"fold":[1]}' }]]);
  expect(tabState(tabOf(A))).toMatchObject({ draft: "half a comment", scroll: { x: 0, y: 700 } });
  expect(tabState(tabOf(B))).toMatchObject({ draft: "of B" });
  expect(tabState(tabOf(B))).not.toHaveProperty("scroll");
  // A target the document was never given is none.
  for (const instance of ["reader/file/file:1:/w/c.ts", undefined]) receive(instance, { type: "cf:view:remember", state: "forged" });
  expect(vi.mocked(pagePreferences).mock.calls.filter(([, , change]) => change?.state)).toHaveLength(1);
  // Back at A, the page has what it saved last.
  tab.rerender(view(A));
  await tick();
  expect(posts("snapshot").at(-1)).toMatchObject({ instance: A, draft: "half a comment", scroll: { x: 0, y: 700 } });
});

it("runs no late call for the new target, whose version is the same, and answers it", async () => {
  const tab = await opened();
  tab.rerender(view(B));
  await tick();
  const sent = posts().length;
  const call = { version: 1, args: {} };
  receive(A, { ...call, type: "cf:view:read", id: 1, command: "git.file" });
  receive(A, { ...call, type: "cf:view:invoke", id: 2, command: "thread.pin" });
  receive(A, { type: "cf:view:fetch", id: 3, args: { url: "https://api.test/", method: "GET", headers: {}, body: "", timeout: 1000 } });
  receive(A, { ...call, type: "cf:view:watchResource", id: 4, command: "git.file" });
  receive(A, { type: "cf:view:act", id: 5, key: "click", version: 1 });
  receive(A, { type: "cf:view:watch", source: "thread" });
  await tick();
  const cancelled = { ok: false, reason: "cancelled", error: "The page was given another target" };
  expect(posts().slice(sent)).toEqual([
    ...[1, 2, 3].map((id) => ({ type: "cf:view:response", id, result: cancelled })),
    { type: "cf:view:resource", id: 4, result: cancelled },
    { type: "cf:view:result", id: 5, ok: false },
  ]);
  for (const api of [callFrontend, watchFrontendEvents, watchFrontendResource, documentFetch]) expect(api).not.toHaveBeenCalled();
  vi.mocked(callFrontend).mockResolvedValue({ ok: true, asked: false, exitCode: 0, data: "B" } as never);
  receive(B, { ...call, type: "cf:view:read", id: 6, command: "git.file" });
  await tick();
  expect(callFrontend).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ instance: B, binding: id(B) }), expect.any(AbortSignal));
});

it("ends what the old target has running", async () => {
  const tab = await opened();
  vi.mocked(callFrontend).mockReturnValue(new Promise(() => {}));
  vi.mocked(watchFrontendEvents).mockImplementation(async function* (_i, _v, _s, signal) {
    await new Promise<void>((resolve) => { signal.addEventListener("abort", () => { resolve(); }); });
    yield* [];
  });
  receive(A, { type: "cf:view:read", id: 1, version: 1, command: "git.file", args: {} });
  receive(A, { type: "cf:view:watch", source: "thread" });
  await tick();
  const signals = [vi.mocked(callFrontend).mock.calls[0]?.[1], vi.mocked(watchFrontendEvents).mock.calls[0]?.[3]];
  expect(signals.map((s) => s?.aborted)).toEqual([false, false]);
  tab.rerender(view(B));
  await tick();
  expect(signals.map((s) => s?.aborted)).toEqual([true, true]);
  receive(B, { type: "cf:view:watch", source: "thread" });
  expect(watchFrontendEvents).toHaveBeenLastCalledWith(B, 1, "thread", expect.any(AbortSignal));
});
