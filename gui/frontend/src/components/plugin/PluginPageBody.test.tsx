import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyContext } from "@/stores/context";
import { usePluginSurfacesStore } from "@/stores/pluginSurfaces";
import { callFrontend, pagePreferences, reportPageErrors, watchFrontendEvents, watchFrontendResource } from "@/api/plugin";
import { documentFetch } from "@/api/documentFetch";
import { ViewContext } from "./context";
import { PluginPageBody } from "./PluginPageBody";
import { tabState } from "./pageState";

vi.mock("@/api/documentFetch", () => ({ documentFetch: vi.fn() }));
vi.mock("@/api/plugin", async (orig) => ({ ...(await orig<typeof import("@/api/plugin")>()), ...(await import("@/test/pluginSurfaceFakes")).surfaceFakes, pagePreferences: vi.fn(), reportPageErrors: vi.fn(), callFrontend: vi.fn(), watchFrontendEvents: vi.fn(), watchFrontendResource: vi.fn() }));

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
function view(instance: string, version = 1) {
  const page = { key: "ui/index.html", title: "File", html: "<p>file</p>", preferencesId: id(instance), actions: ["click"], bundle };
  act(() => {
    usePluginSurfacesStore.setState({ watches: { w: { plugin: "reader", surface: "file", context: emptyContext, instance, phase: "live", message: "", pluginState: "running", version, view: { nodes: [], page }, hostRendered: false, error: null } } });
  });
  return (
    <ViewContext value={{ watchKey: "w", instance, viewTab: "", uiContext: emptyContext, inert: false }}>
      <PluginPageBody page={page} version={version} identity={tabOf(instance)} tabId="t-1" provider="Reader">viewer</PluginPageBody>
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
  vi.mocked(reportPageErrors).mockReset().mockResolvedValue();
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

const failure = () => screen.queryByTestId("page-failure")?.textContent;
const reported = () => vi.mocked(reportPageErrors).mock.calls;
const native = (packet: object) => { act(() => { window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id: mounts().at(-1), packet } })); }); };
const retry = () => { fireEvent.click(screen.getByRole("button", { name: "Retry Reader" })); };
const broken = { type: "cf:view:failed", kind: "error", message: "TypeError: no <b>rows</b>", where: "cf-package://bundle/ui/app.js:4:28" };
const unloaded = { type: "cf:view:failed", kind: "load", message: "cf-package://bundle/ui/app.js", where: "" };

it("says why a page failed, as text under the line, and tells the daemon", async () => {
  render(view(A));
  receive(undefined, broken);
  await tick();
  expect(screen.getByRole("status").textContent).toBe("Custom view failed");
  expect(failure()).toBe("TypeError: no <b>rows</b> (ui/app.js:4:28)");
  const doc = { instance: A, preferencesId: id(A), version: 1 };
  expect(reported()).toEqual([[doc, [{ message: "TypeError: no <b>rows</b> (ui/app.js:4:28)", failed: true, count: 1 }]]]);
  // A new document starts with a clean slate, here and there.
  retry();
  await tick();
  expect(failure()).toBeUndefined();
  expect(reported().slice(1)).toEqual([[doc, []]]);
});

it("names the line of an inline script and the file that an import misses", async () => {
  render(view(A));
  const doc = String(messages.find(m => m.type === "mount")?.srcDoc);
  receive(undefined, { ...broken, message: "x", where: `cf-document://plugin/A/index.html:${String(doc.split("\n").length + 2)}:7` });
  expect(failure()).toBe("x (ui/index.html:3:7)");
  retry();
  native({ type: "missing", url: "cf-package://bundle/ui/rows.js" });
  receive(undefined, unloaded);
  expect(failure()).toBe("Could not load ui/app.js: ui/rows.js is not in the plugin");
  // What one document missed is not held against the next.
  retry();
  receive(undefined, unloaded);
  expect(failure()).toBe("Could not load ui/app.js or a script it imports");
  retry();
  native({ type: "failed", reason: "The page's process ended" });
  expect(failure()).toBe("The page's process ended");
  await tick();
});

it("keeps what went wrong with the target and the version it is of", async () => {
  const tab = await opened();
  const rejection = { type: "cf:view:error", kind: "rejection", message: "Error: a", where: "" };
  receive(A, rejection);
  await tick();
  expect(reported().at(-1)).toEqual([expect.objectContaining({ instance: A }), [{ message: "Unhandled rejection: Error: a", failed: false, count: 1 }]]);
  tab.rerender(view(B));
  // Work that the page still had for A fails now. B has nothing to do with it.
  receive(A, rejection);
  await tick();
  expect(reported()).toHaveLength(1);
  receive(B, broken);
  await tick();
  expect(reported().at(-1)).toEqual([expect.objectContaining({ instance: B }), [expect.objectContaining({ failed: true })]]);
  expect(failure()).toBeTruthy();
  tab.rerender(view(A));
  expect(failure()).toBeUndefined();
  receive(undefined, broken);
  expect(failure()).toBeTruthy();
  // The author saved the fix: the page opens again by itself.
  const before = mounts().length;
  tab.rerender(view(A, 2));
  expect(failure()).toBeUndefined();
  expect(mounts()).toHaveLength(before + 1);
  await tick();
});
