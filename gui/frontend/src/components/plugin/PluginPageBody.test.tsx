import { Code, ConnectError } from "@connectrpc/connect";
import { PageCallFailureSchema, PageCallNotRunSchema } from "@/gen/codefoundry/v1/plugin_pb";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import * as notices from "@/lib/notify";
import { emptyContext } from "@/stores/context";
import { usePluginSurfacesStore } from "@/stores/pluginSurfaces";
import { readPluginPage, pagePreferences, reportPageErrors, requestPageBackend, type PagePreferencesView } from "@/api/plugin";
import { documentFetch } from "@/api/documentFetch";
import { pageCall } from "@/test/pageActFake";
import { watchDaemon, watchFakes } from "@/test/pageWatchFakes";
import { resetSurfaces, surfaces } from "@/test/pluginSurfaceFakes";
import { ShellPaneContext } from "@/shell/paneContext";
import { ViewContext } from "./context";
import { PluginPageBody } from "./PluginPageBody";
import { CARRY_MS } from "./FamilyCarry";
import { pageClient } from "./pageCalls";
import { rememberTab, tabState } from "./pageState";
import { useMenus } from "./tabMenu";
import { retitleTab } from "@/shell/host";
import { useCacheablePage } from "@/shell/pageCache";
import { forgetPageTexts, heldFiles, heldFollowed, heldKnown, startUnsavedSync, useFileEditStore } from "@/stores/fileEdit";
import { useHealthStore } from "@/stores/health";
import { fakeDaemon, fakeUnsaved, handedIn, resetFakeUnsaved } from "@/test/fakeUnsaved";
import { takePrimes } from "@/components/page/pagePreload";

vi.mock("@/api/documentFetch", () => ({ documentFetch: vi.fn() }));
vi.mock("@/components/page/pagePreload", async (orig) => ({ ...(await orig<typeof import("@/components/page/pagePreload")>()), takePrimes: vi.fn(() => []) }));
vi.mock("@/api/plugin", async (orig) => ({ ...(await orig<typeof import("@/api/plugin")>()), ...(await import("@/test/pluginSurfaceFakes")).surfaceFakes, pagePreferences: vi.fn(), reportPageErrors: vi.fn(), readPluginPage: (await import("@/test/pageActFake")).pageCall, requestPageBackend: vi.fn() }));
vi.mock("@/api/pageAct", async orig => ({ ...(await orig<typeof import("@/api/pageAct")>()), ...(await import("@/test/pageActFake")).pageActFakes }));
vi.mock("@/api/pageWatches", async () => (await import("@/test/pageWatchFakes")).watchFakes);
vi.mock("@/api/unsaved", async (orig) => (await import("@/test/fakeUnsaved")).fakeUnsavedApi(await orig(), () => Promise.reject(new Error("no write here"))));
vi.mock("@/shell/host", async (orig) => ({ ...(await orig<typeof import("@/shell/host")>()), retitleTab: vi.fn() }));
vi.mock("@/shell/pageCache", async (orig) => {
  const real = await orig<typeof import("@/shell/pageCache")>();
  return { ...real, useCacheablePage: vi.fn(real.useCacheablePage) };
});

/**
 * One document that goes from tab to tab and from target to target, as a file viewer's does:
 * which one gets it, what is seen meanwhile, and that each message counts for the target that it
 * names (PluginPageBody, files/pageDocuments.ts).
 */

const A = "reader/file/file:1:/w/a.ts";
const B = "reader/file/file:1:/w/b.ts";
const bundle = { entry: "ui/index.html", packageSession: "s", assets: {}, reads: ["diff.file", "file.unsaved", "file.stat"], commands: ["thread.pin", "file.edit", "file.write"] };
const messages: Record<string, unknown>[] = [];
const mounts = () => messages.filter((m) => m.type === "mount").map((m) => m.id as string);
const posts = (type?: string) => messages.filter((m) => m.type === "post").map((m) => m.data as Record<string, unknown>).filter((m) => !type || m.type === "cf:view:" + type);
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

let presses = 0;
function receive(instance: string | undefined, data: object, { present = true, key = false, doc = mounts().at(-1) } = {}) {
  act(() => {
    window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id: doc, packet: { type: "message", origin: `cf-document://${String(doc)}`, json: JSON.stringify({ instance, ...data }) }, present, press: present ? ++presses : 0, key } }));
  });
}

const id = (instance: string) => "session-" + instance;
const tabOf = (instance: string) => "tab " + instance;
/** The body of the tab that shows a target, in place of the one before. */
function view(instance: string, { pane = "p", session = "s", reusable = true, version = 1, behind = false, preferences = undefined as PagePreferencesView | undefined, target = "", binding = id(instance), opened = undefined as number | undefined } = {}) {
  const page = { key: "ui/index.html", title: "File", html: "<p>file</p>", preferencesId: binding, actions: ["click"], details: { labels: {}, requests: ["save", "file.edit"] }, bundle: { ...bundle, packageSession: session }, ...(preferences && { preferences }) };
  const watchKey = "w " + instance;
  act(() => {
    usePluginSurfacesStore.setState((s) => ({ watches: { ...s.watches, [watchKey]: { plugin: "reader", surface: "file", context: emptyContext, instance, phase: "live", message: "", pluginState: "running", version, page, error: null, notShown: false, neverShown: false, away: false, rejoined: false, opened: { version: opened ?? version, preferencesId: page.preferencesId }, target } } }));
  });
  return (
    <ShellPaneContext key={tabOf(instance)} value={{ paneId: pane, tabId: tabOf(instance), focused: true, ...(behind && { background: true }) }}>
      <ViewContext value={{ watchKey, instance }}>
        <PluginPageBody page={page} version={version} opened={opened ?? version} identity={tabOf(instance)} tabId={tabOf(instance)} provider="Reader" reusable={reusable}>viewer</PluginPageBody>
      </ViewContext>
    </ShellPaneContext>
  );
}

/** A document that shows A. */
async function opened(of = A) {
  const tab = render(view(of));
  receive(undefined, { type: "cf:view:ready" });
  await tick();
  expect(posts("snapshot").at(-1)).toMatchObject({ instance: of });
  return tab;
}
/** The page has taken up its target and drawn it. */
function drawn(instance: string) {
  receive(instance, { type: "cf:view:entered" });
  receive(instance, { type: "cf:view:drawn" });
}
const cover = () => screen.queryByRole("status", { name: "Loading view" });
const closed = () => messages.filter((m) => m.type === "close").map((m) => m.id);

beforeEach(() => {
  messages.length = 0;
  vi.stubGlobal("webkit", { messageHandlers: { pageViews: { postMessage: (m: Record<string, unknown>) => messages.push(m) } } });
  vi.mocked(reportPageErrors).mockReset().mockResolvedValue();
  vi.mocked(pagePreferences).mockReset().mockImplementation((instance) => Promise.resolve({ state: JSON.stringify({ of: instance }), shared: "" }));
  for (const api of [readPluginPage, documentFetch]) vi.mocked(api).mockReset();
  watchDaemon.reset();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  // No document waits for the next test.
  window.dispatchEvent(new Event("pagehide"));
  vi.unstubAllGlobals();
  vi.useRealTimers();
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

it("takes the values that the view brought, and asks Store for them when one may be missing there", async () => {
  const since = performance.now();
  const tab = render(view(A, { preferences: { state: '{"of":"view"}', shared: "", since } }));
  receive(undefined, { type: "cf:view:ready" });
  await tick();
  expect(posts("snapshot").at(-1)).toMatchObject({ instance: A, state: { of: "view" } });
  expect(pagePreferences).not.toHaveBeenCalled();
  // The page hands its state in as it goes to B, and is back at once, before the daemon has it.
  let saved!: () => void;
  vi.mocked(pagePreferences).mockReturnValueOnce(new Promise((resolve) => { saved = () => { resolve({ state: "", shared: "" }); }; }));
  receive(A, { type: "cf:view:remember", state: { of: "handed in" } });
  tab.rerender(view(B, { preferences: { state: '{"of":"B"}', shared: "", since } }));
  await tick();
  tab.rerender(view(A, { preferences: { state: '{"of":"view"}', shared: "", since } }));
  await tick();
  expect(posts("snapshot").at(-1)).toMatchObject({ instance: A, state: { of: "handed in" } });
  // Once it is in, the same view of a stream that opened before it is not taken for the daemon's word.
  saved();
  await tick();
  tab.rerender(view(B, { preferences: { state: '{"of":"B"}', shared: "", since } }));
  await tick();
  vi.mocked(pagePreferences).mockClear();
  tab.rerender(view(A, { preferences: { state: '{"of":"view"}', shared: "", since } }));
  await tick();
  expect(vi.mocked(pagePreferences).mock.calls).toEqual([[A, id(A), {}, expect.any(AbortSignal)]]);
  expect(posts("snapshot").at(-1)).toMatchObject({ instance: A, state: { of: A } });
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

it("tells the page how each of its values was kept, also of a target that it has left", async () => {
  const warn = vi.spyOn(notices, "notify");
  const tab = await opened();
  const answer = (call: number) => posts("response").find((m) => m.id === call)?.result;
  let save!: () => void;
  vi.mocked(pagePreferences).mockReturnValueOnce(new Promise((_, reject) => { save = () => { reject(new Error("the disk is full")); }; }));
  receive(A, { type: "cf:view:draft", id: 1, state: { text: "Hi" } });
  receive(A, { type: "cf:view:remember", id: 2, state: { fold: [1] } });
  receive(A, { type: "cf:view:remember", id: 3, state: { text: "é".repeat(4096) } });
  receive("reader/file/file:1:/w/c.ts", { type: "cf:view:remember", id: 4, state: {} });
  await tick();
  expect(answer(1)).toEqual({ ok: true, data: null });
  expect(answer(2)).toBeUndefined();
  expect(answer(3)).toMatchObject({ ok: false, code: "too-large" });
  expect(answer(4)).toMatchObject({ ok: false, code: "invalid" });
  tab.rerender(view(B));
  await tick();
  save();
  await tick();
  expect(answer(2)).toMatchObject({ ok: false, error: "the disk is full" });
  receive(B, { type: "cf:view:shared", id: 5, patch: { wrap: true }, seq: 1 });
  await tick();
  expect(answer(5)).toEqual({ ok: true, data: null });
  // One that the page refused itself. The user hears of it, and so do the tab's errors.
  warn.mockClear();
  receive(B, { type: "cf:view:oversize", kib: 800, call: "rememberDraft", error: "too much" });
  expect(warn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ level: "warning", title: "Plugin state exceeds the 800 KiB limit" }));
  await tick();
  expect(vi.mocked(reportPageErrors).mock.calls.at(-1)?.[1]).toMatchObject([{ message: "rememberDraft: too much" }]);
});

it("says why it does not run an action of the backend, and leaves a refusal to the page", async () => {
  const notice = vi.spyOn(notices, "notify");
  const tab = await opened();
  onTestFinished(resetSurfaces);
  const act = async (id: number, change: object, more?: { present: boolean }) => {
    receive(A, { type: "cf:view:act", id, command: "click", version: 1, ...change }, more);
    await tick();
    return posts("response").find((m) => m.id === id)?.result;
  };
  expect(await act(1, { command: "gone" })).toEqual({ ok: false, code: "invalid", error: 'the page\'s backend offers no action "gone" now' });
  expect(await act(2, { version: 7 })).toMatchObject({ ok: false, code: "unavailable" });
  expect(await act(3, {}, { present: false })).toMatchObject({ ok: false, code: "gesture" });
  surfaces.answer = () => Promise.reject(new Error("the build is locked"));
  expect(await act(4, {})).toMatchObject({ ok: false, error: "the build is locked" });
  expect(notice).not.toHaveBeenCalled();
  // Nobody is left to show it once the page has gone, so the user is told.
  let refuse!: () => void;
  surfaces.answer = () => new Promise((_, reject) => { refuse = () => { reject(new Error("the build is locked")); }; });
  expect(await act(5, {})).toBeUndefined();
  tab.unmount();
  refuse();
  await tick();
  expect(notice.mock.calls).toEqual([[{ level: "error", title: "click failed", description: "the build is locked" }]]);
});

it("sets no location in a tab that has none, and says so for the target that the page is on", async () => {
  const tab = await opened();
  const change = { path: "b.ts" };
  receive(A, { type: "cf:view:location", change });
  await tick();
  expect(vi.mocked(reportPageErrors).mock.calls.at(-1)?.[1]).toMatchObject([{ message: "setLocation: this tab has no location" }]);
  tab.rerender(view(B));
  await tick();
  vi.mocked(reportPageErrors).mockClear();
  for (const instance of [A, "reader/file/file:1:/w/c.ts", undefined]) receive(instance, { type: "cf:view:location", change });
  await tick();
  expect(reportPageErrors).not.toHaveBeenCalled();
});

it("names the tab of the target that the page names, on one line", async () => {
  vi.mocked(retitleTab).mockClear();
  const tab = await opened();
  receive(A, { type: "cf:view:title", text: "  a.ts\nchanged " });
  tab.rerender(view(B));
  await tick();
  // Late, of the target that the document has left: that one's tab.
  receive(A, { type: "cf:view:title", text: "a.ts again" });
  receive(B, { type: "cf:view:title", text: "b.ts" });
  for (const [instance, text] of [["reader/file/file:1:/w/c.ts", "never shown"], [undefined, "of none"], [B, "   "], [B, 7]] as const) {
    receive(instance, { type: "cf:view:title", text });
  }
  expect(vi.mocked(retitleTab).mock.calls).toEqual([
    ["current", tabOf(A), "a.ts changed"], ["current", tabOf(A), "a.ts again"], ["current", tabOf(B), "b.ts"],
  ]);
});

it("runs no late call for the new target, whose version is the same, and answers it", async () => {
  const tab = await opened();
  tab.rerender(view(B));
  await tick();
  const sent = posts().length;
  const call = { version: 1, args: {} };
  receive(A, { ...call, type: "cf:view:read", id: 1, command: "diff.file" });
  receive(A, { ...call, type: "cf:view:invoke", id: 2, command: "thread.pin" });
  receive(A, { type: "cf:view:fetch", id: 3, args: { url: "https://api.test/", method: "GET", headers: {}, body: "", timeout: 1000 } });
  receive(A, { type: "cf:view:watchResources", watches: [{ ...call, id: 4, command: "diff.file" }] });
  receive(A, { type: "cf:view:act", id: 5, command: "click", version: 1 });
  receive(A, { type: "cf:view:watch", source: "thread" });
  // One that has said yes to the question already runs no more than the others.
  receive(A, { ...call, type: "cf:view:invoke", id: 7, command: "thread.pin", yes: true });
  await tick();
  const cancelled = { ok: false, code: "cancelled", error: "the page was given another target" };
  expect(posts().slice(sent)).toEqual([
    ...[1, 2, 3].map((id) => ({ type: "cf:view:response", id, result: cancelled })),
    { type: "cf:view:resource", id: 4, result: cancelled },
    { type: "cf:view:response", id: 5, result: cancelled },
    { type: "cf:view:response", id: 7, result: cancelled },
  ]);
  for (const api of [readPluginPage, documentFetch]) expect(api).not.toHaveBeenCalled();
  expect(watchDaemon.streams).toEqual([]);
  pageCall.mockResolvedValue({ ok: true, asked: false, exitCode: 0, data: "B" } as never);
  receive(B, { ...call, type: "cf:view:read", id: 6, command: "diff.file" });
  await tick();
  expect(readPluginPage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ instance: B, binding: id(B) }), expect.any(AbortSignal));
});

// A page that reads what it acts on for longer than the 2 s the window gives a message after the
// click acts all the same: the read held the press (PageGesture.hold). One read without it holds nothing.
it("lets a page act after a read of 3 s that the click started, and not after one without the click", async () => {
  vi.useFakeTimers({ toFake: ["performance"] });
  await opened();
  const answer = (call: number) => posts("response").find((m) => m.id === call)?.result;
  for (const [n, present] of [[1, true], [3, false]] as const) {
    vi.advanceTimersByTime(2001);
    let done!: () => void;
    pageCall.mockReturnValueOnce(new Promise((resolve) => { done = () => { resolve({ ok: true, asked: false, exitCode: 0, message: "", data: "text" }); }; }));
    receive(A, { version: 1, type: "cf:view:read", id: n, command: "diff.file", args: {} }, { present });
    vi.advanceTimersByTime(3000);
    done();
    await tick();
    expect(answer(n)).toMatchObject({ ok: true });
    pageCall.mockResolvedValueOnce({ ok: true, asked: false, exitCode: 0, message: "", data: null });
    receive(A, { version: 1, type: "cf:view:invoke", id: n + 1, command: "thread.pin", args: { pinned: true } }, { present: false });
    await tick();
  }
  expect(answer(2)).toMatchObject({ ok: true });
  expect(answer(4)).toMatchObject({ ok: false, code: "gesture" });
});

// After a restart of the daemon a view hands its text in again by itself, with nobody at the keys.
// That one action needs no input, and lets no other follow it; the daemon takes it only for the
// view's own file (internal/command TestTextOfTheFileHoldsNothing).
it("lets a view hand in its text without a click, and nothing after it", async () => {
  await opened();
  const answer = (call: number) => posts("response").find((m) => m.id === call)?.result;
  pageCall.mockResolvedValue({ ok: true, asked: false, exitCode: 0, message: "", data: { path: "/w/a.ts", etag: "e2" } });
  const call = { version: 1, type: "cf:view:invoke" };
  receive(A, { ...call, id: 1, command: "file.edit", args: { path: "/w/a.ts", text: "typed", etag: "e1" } }, { present: false });
  await tick();
  receive(A, { ...call, id: 2, command: "file.write", args: { path: "/w/a.ts" } }, { present: false });
  receive(A, { ...call, id: 3, command: "thread.pin", args: { pinned: true } }, { present: false });
  // A backend's request of that name is no hand-in.
  receive(A, { version: 1, type: "cf:view:request", id: 4, command: "file.edit", args: {} }, { present: false });
  await tick();
  expect(answer(1)).toMatchObject({ ok: true, data: { etag: "e2" } });
  for (const n of [2, 3, 4]) expect(answer(n)).toMatchObject({ ok: false, code: "gesture" });
  expect(pageCall.mock.calls.map(([req]) => req.command)).toEqual(["file.edit"]);
  expect(requestPageBackend).not.toHaveBeenCalled();
  // After a click, the hand-in lets the save follow it, as the save of the skill's example does.
  receive(A, { ...call, id: 5, command: "file.edit", args: { path: "/w/a.ts", text: "more", etag: "e2" } });
  await tick();
  receive(A, { ...call, id: 6, command: "file.write", args: { path: "/w/a.ts" } }, { present: false });
  await tick();
  expect(pageCall.mock.calls.map(([req]) => req.command)).toEqual(["file.edit", "file.edit", "file.write"]);
});

// What was typed just before the tab went behind another still reaches the daemon, which holds it
// for the tab's dot and the question before a close. Nothing else goes from behind a tab.
it("lets a view behind another tab hand in its text, and goes on with one on its way", async () => {
  const tab = await opened();
  const answer = (call: number) => posts("response").find((m) => m.id === call)?.result;
  let answered!: () => void;
  pageCall.mockReturnValueOnce(new Promise((resolve) => { answered = () => { resolve({ ok: true, asked: false, exitCode: 0, message: "", data: { path: "/w/a.ts", etag: "e2" } }); }; }));
  const call = { version: 1, type: "cf:view:invoke" };
  receive(A, { ...call, id: 1, command: "file.edit", args: { path: "/w/a.ts", text: "typed", etag: "e1" } });
  await tick();
  tab.rerender(view(A, { behind: true }));
  await tick();
  answered();
  await tick();
  expect(answer(1)).toMatchObject({ ok: true, data: { etag: "e2" } });
  pageCall.mockResolvedValue({ ok: true, asked: false, exitCode: 0, message: "", data: { path: "/w/a.ts", etag: "e3" } });
  receive(A, { ...call, id: 2, command: "file.edit", args: { path: "/w/a.ts", text: "typed more", etag: "e2" } }, { present: false });
  receive(A, { ...call, id: 3, command: "file.write", args: { path: "/w/a.ts" } }, { present: false });
  await tick();
  expect(answer(2)).toMatchObject({ ok: true, data: { etag: "e3" } });
  expect(answer(3)).toMatchObject({ ok: false, code: "unavailable" });
  expect(pageCall.mock.calls.map(([req]) => req.command)).toEqual(["file.edit", "file.edit"]);
});

// Under a page's dialog the user cannot switch tabs: a switch then is somebody else's, and happens
// behind the dialog. The page is not gone until its dialog closes (pageDialogHost.ts).
it("keeps a page's dialog, and what is run from it, when another tab comes in front", async () => {
  const tab = await opened();
  drawn(A);
  const answer = (call: number) => posts("response").find((m) => m.id === call)?.result;
  const window_ = (op: string, key = "d1") => { receive(A, { type: "cf:view:window", op, key }); };
  window_("open");
  expect(posts("window").at(-1)).toMatchObject({ op: "ready", ok: true });
  tab.rerender(view(A, { behind: true }));
  await tick();
  expect(posts("window").filter((m) => m.op === "gone")).toEqual([]);
  expect(messages.filter((m) => m.type === "dialog-close")).toEqual([]);
  // Kept: neither evicted nor on the cache's clock.
  expect(vi.mocked(useCacheablePage).mock.lastCall?.[4]).toBe(true);
  // Its dialog may open the next one, and its action runs.
  window_("open", "d2");
  expect(posts("window").at(-1)).toMatchObject({ key: "d2", op: "ready", ok: true });
  window_("close", "d2");
  pageCall.mockResolvedValue({ ok: true, asked: false, exitCode: 0, message: "", data: { path: "/w/a.ts", etag: "e2" } });
  const call = { version: 1, type: "cf:view:invoke", command: "file.write", args: { path: "/w/a.ts" } };
  receive(A, { ...call, id: 1 });
  await tick();
  expect(answer(1)).toMatchObject({ ok: true });
  // Its dialog closed, the page is behind another tab as any other.
  window_("close");
  await tick();
  expect(vi.mocked(useCacheablePage).mock.lastCall?.[4]).toBe(false);
  receive(A, { ...call, id: 2 });
  window_("open", "d3");
  await tick();
  expect(answer(2)).toMatchObject({ ok: false, code: "unavailable" });
  expect(posts("window").at(-1)).toMatchObject({ key: "d3", ok: false, error: "the page is not on screen" });
});

// The window hands what a page typed in again after a restart with its own rights, which the page
// does not have: so only the text of the tab's own file, as the window gave it, and nothing that the
// daemon refused (internal/command commands_file_unsaved.go mayHoldText).
describe("what the window keeps of a page's typing, to hand in again", () => {
  const ok = (pid: number) => { useHealthStore.setState({ status: "ok", health: { pid, version: "1", uptimeSeconds: 1 }, error: null }); };
  let stop = () => {};
  beforeEach(() => {
    resetFakeUnsaved();
    ok(10);
    const refresh = useHealthStore.getState().refresh;
    useHealthStore.setState({ refresh: () => Promise.resolve() });
    onTestFinished(() => { useHealthStore.setState({ refresh }); });
    stop = startUnsavedSync();
  });
  afterEach(() => {
    stop();
    forgetPageTexts({ tabId: tabOf(A) });
  });

  /** In A's tab, whose page the window gave `target`, the page hands in `args` and the daemon answers; the page reads the file's text, and the daemon restarts. */
  async function typedThenRestart(target: string, args: { path: string; text: string; etag: string }, answer: () => Promise<unknown>) {
    render(view(A, { target }));
    receive(undefined, { type: "cf:view:ready" });
    await tick();
    pageCall.mockImplementationOnce(answer as never);
    receive(A, { version: 1, type: "cf:view:invoke", id: 1, command: "file.edit", args }, { present: false });
    await tick();
    pageCall.mockResolvedValue({ ok: true, asked: false, exitCode: 0, message: "", data: { files: [] } });
    receive(A, { version: 1, type: "cf:view:read", id: 2, command: "file.unsaved", args: { path: args.path } }, { present: false });
    await tick();
    fakeUnsaved.reset();
    ok(11);
    await tick();
    await tick();
  }
  const took = (path: string) => () => Promise.resolve({ ok: true, asked: false, exitCode: 0, message: "", data: { path, etag: "4:100~1" } });

  it("hands in again the text of the tab's own file that the daemon took", async () => {
    await typedThenRestart("file:/w/a.ts", { path: "/w/a.ts", text: "typed", etag: "4:100" }, took("/w/a.ts"));
    await vi.waitFor(() => { expect(handedIn).toEqual([{ path: "/w/a.ts", text: "typed", etag: "4:100~1" }]); });
  });

  it("marks the file as held as soon as the daemon took the page's hand-in, also when the list of what the daemon holds fails then", async () => {
    render(view(A, { target: "file:/w/a.ts" }));
    receive(undefined, { type: "cf:view:ready" });
    await tick();
    await heldFollowed();
    fakeDaemon.down = true;
    pageCall.mockImplementationOnce(took("/w/a.ts"));
    receive(A, { version: 1, type: "cf:view:invoke", id: 1, command: "file.edit", args: { path: "/w/a.ts", text: "typed", etag: "4:100" } }, { present: false });
    await vi.waitFor(() => { expect(posts("response").find((m) => m.id === 1)?.result).toMatchObject({ ok: true }); });
    await heldFollowed();
    expect(heldFiles()).toEqual(["/w/a.ts"]);
    expect(heldKnown()).toBe(false);
  });

  it("keeps what the page typed while the daemon was away, which the window held back, and hands it in once one is up", async () => {
    render(view(A, { target: "file:/w/a.ts" }));
    receive(undefined, { type: "cf:view:ready" });
    await tick();
    pageCall.mockImplementationOnce(took("/w/a.ts"));
    receive(A, { version: 1, type: "cf:view:invoke", id: 1, command: "file.edit", args: { path: "/w/a.ts", text: "typed", etag: "4:100" } }, { present: false });
    await tick();
    // The page's stream broke off with the daemon.
    act(() => {
      usePluginSurfacesStore.setState((s) => {
        const e = s.watches["w " + A];
        return e ? { watches: { ...s.watches, ["w " + A]: { ...e, error: "connect to daemon: the daemon was stopped" } } } : s;
      });
    });
    receive(A, { version: 1, type: "cf:view:invoke", id: 2, command: "file.edit", args: { path: "/w/a.ts", text: "typed on", etag: "4:100~1" } }, { present: false });
    await tick();
    // The page's own call waits for the run ("a change of the file's text ... while its run is away").
    expect(posts("response").find((m) => m.id === 2)).toBeUndefined();
    expect(pageCall).toHaveBeenCalledTimes(1);
    fakeUnsaved.reset();
    ok(11);
    await vi.waitFor(() => { expect(handedIn).toEqual([{ path: "/w/a.ts", text: "typed on", etag: "4:100~1" }]); });
  });

  it("drops a text that the daemon refused as behind a newer one, which it answers as an error", async () => {
    render(view(A, { target: "file:/w/a.ts" }));
    receive(undefined, { type: "cf:view:ready" });
    await tick();
    pageCall.mockImplementationOnce(took("/w/a.ts"));
    receive(A, { version: 1, type: "cf:view:invoke", id: 1, command: "file.edit", args: { path: "/w/a.ts", text: "typed", etag: "4:100" } }, { present: false });
    await tick();
    // Another tab handed in a newer text meanwhile.
    pageCall.mockRejectedValueOnce(new ConnectError("another tab or window has newer text of the file", Code.FailedPrecondition, undefined, [{ desc: PageCallFailureSchema, value: { code: "changed" } }]));
    receive(A, { version: 1, type: "cf:view:invoke", id: 2, command: "file.edit", args: { path: "/w/a.ts", text: "typed on", etag: "4:100~1" } }, { present: false });
    await vi.waitFor(() => { expect(posts("response").find((m) => m.id === 2)?.result).toMatchObject({ ok: false, code: "changed" }); });
    fakeUnsaved.reset();
    ok(11);
    await tick();
    await tick();
    expect(handedIn).toEqual([]);
  });

  it("lets go of it once its watch of the file says that none is held, as after a save in another window", async () => {
    render(view(A, { target: "file:/w/a.ts" }));
    receive(undefined, { type: "cf:view:ready" });
    await tick();
    const taken = fakeUnsaved.edit("/w/a.ts", "/w/a.ts", "typed", "4:100");
    if (typeof taken === "string") throw new Error(taken);
    pageCall.mockResolvedValueOnce({ ok: true, asked: false, exitCode: 0, message: "", data: { path: "/w/a.ts", etag: taken.etag } });
    receive(A, { version: 1, type: "cf:view:invoke", id: 1, command: "file.edit", args: { path: "/w/a.ts", text: "typed", etag: "4:100" } }, { present: false });
    receive(A, { type: "cf:view:watchResources", watches: [{ version: 1, id: 7, command: "file.stat", args: { path: "/w/a.ts" } }] });
    await vi.waitFor(() => { expect(watchDaemon.streams).toHaveLength(1); });
    await heldFollowed();
    // Saved in another window: the daemon holds nothing of the file, and the page's watch says so.
    fakeUnsaved.discard("/w/a.ts", "");
    watchDaemon.streams[0]?.say([{ id: 7, refused: false, result: { ok: true, data: { unsaved: false, etag: "4:200" } } }]);
    await vi.waitFor(() => { expect(posts("resource")).not.toHaveLength(0); });
    await heldFollowed();
    fakeUnsaved.reset();
    ok(11);
    await tick();
    await tick();
    expect(handedIn).toEqual([]);
  });

  it.each([
    ["another file than the tab's", "file:/w/a.ts", "/w/b.ts", () => Promise.reject(new ConnectError("a view does it only for the file of its own File tab", Code.InvalidArgument))],
    ["a view that is not a File tab's", "pr:o/r#1", "/w/a.ts", took("/w/a.ts")],
    ["a file refused to pages", "file:/w/.env", "/w/.env", () => Promise.reject(new ConnectError("only the app's window and a plugin's view of the file's own File tab do", Code.PermissionDenied))],
  ])("hands in nothing of %s", async (_, target, path, answer) => {
    await typedThenRestart(target, { path, text: "typed", etag: "4:100" }, answer);
    expect(handedIn).toEqual([]);
    expect(fakeUnsaved.get(path)).toBeUndefined();
  });
});

// Its editor comes back as it was, with its undo. A page cannot keep itself loaded: only the user's
// typing does, and only while there is something unsaved.
it("keeps a document loaded while what the user typed in it is unsaved", async () => {
  await opened();
  const kept = () => vi.mocked(useCacheablePage).mock.lastCall?.[4];
  pageCall.mockResolvedValue({ ok: true, asked: false, exitCode: 0, message: "", data: { path: "/w/a.ts", etag: "e2" } });
  const edit = (id: number) => ({ version: 1, type: "cf:view:invoke", id, command: "file.edit", args: { path: "/w/a.ts", text: "typed " + String(id) } });
  // With no input, and after a click.
  receive(A, edit(1), { present: false });
  receive(A, edit(2));
  await tick();
  act(() => { useFileEditStore.setState({ held: { "/w/a.ts": "/w/a.ts" } }); });
  expect(kept()).toBe(false);
  // Typed, and the tab went behind another before the hand-in.
  receive(A, edit(3), { present: false, key: true });
  await tick();
  act(() => { useFileEditStore.setState({ held: { "/w/a.ts": "/w/a.ts" } }); });
  expect(kept()).toBe(true);
  // Saved: what the page hands in by itself after that keeps nothing.
  act(() => { useFileEditStore.setState({ held: {} }); });
  expect(kept()).toBe(false);
  receive(A, edit(4), { present: false });
  await tick();
  act(() => { useFileEditStore.setState({ held: { "/w/a.ts": "/w/a.ts" } }); });
  expect(kept()).toBe(false);
  act(() => { useFileEditStore.setState({ held: {} }); });
});

it("opens one stream with the first watches of a page, and changes it for none of them", async () => {
  await opened();
  watchDaemon.answer = () => ({ refused: false, result: { ok: true, data: "old" } });
  receive(A, { type: "cf:view:watchResources", watches: [1, 2, 3, 4].map((id) => ({ version: 1, args: { id }, id, command: "diff.file" })) });
  await vi.waitFor(() => { expect(posts("resource")).toHaveLength(1); });
  expect(watchDaemon.opened).toEqual([[1, 2, 3, 4]]);
  expect(watchDaemon.changes).toEqual([]);
});

it("says nothing of its watches while its run is away after a restart, and opens them again as soon as the run is back", async () => {
  await opened();
  vi.useFakeTimers();
  watchDaemon.answer = () => ({ refused: false, result: { ok: true, data: "old" } });
  receive(A, { type: "cf:view:watchResources", watches: [{ version: 1, args: { id: 1 }, id: 1, command: "diff.file" }] });
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(posts("resource").map((m) => m.values)).toEqual([[{ id: 1, result: { ok: true, data: "old" } }]]);
  const away = (on: boolean) => {
    act(() => {
      usePluginSurfacesStore.setState((s) => {
        const e = s.watches["w " + A];
        return e ? { watches: { ...s.watches, ["w " + A]: { ...e, away: on } } } : s;
      });
    });
  };
  // The daemon restarted: the run is away, and until the next one is live the daemon refuses the page's watches.
  const open = watchFakes.watchFrontendResources.getMockImplementation();
  onTestFinished(() => { if (open) watchFakes.watchFrontendResources.mockImplementation(open); });
  away(true);
  // oxlint-disable-next-line require-yield -- it fails before it says anything
  watchFakes.watchFrontendResources.mockImplementation(async function* () { await Promise.resolve(); throw new ConnectError("the page changed before this action reached it; try again", Code.FailedPrecondition); });
  watchDaemon.streams[0]?.end(new TypeError("Load failed"));
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(posts("resource")).toHaveLength(1);
  if (open) watchFakes.watchFrontendResources.mockImplementation(open);
  watchDaemon.answer = () => ({ refused: false, result: { ok: true, data: "new" } });
  away(false);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(posts("resource").slice(1).map((m) => m.values)).toEqual([[{ id: 1, result: { ok: true, data: "new" } }]]);
});

describe("a watch that the page starts while its run is away", () => {
  interface Cf { watch: (name: string, args: object, hear: (v: unknown) => void) => () => void }
  /** The page's own client (pageClient.js) in the document on screen: what it sends goes to the view, and what the view posts to the document reaches it. */
  function realClient(): Cf {
    // Its document closes with the test. The client's own timers go on (its ready 1.5 s in,
    // pageClient.js), and would otherwise speak for the document of a later test.
    let closed = false;
    onTestFinished(() => { closed = true; });
    const port = {
      postMessage: (data: object) => {
        if (closed) return;
        window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id: mounts().at(-1), packet: { type: "message", origin: `cf-document://${String(mounts().at(-1))}`, json: JSON.stringify(data) }, present: false, press: 0, key: false } }));
      },
      onmessage: null as ((event: MessageEvent) => void) | null,
    };
    let connected = false;
    class Channel {
      port1: object = port;
      port2: object = {};
      constructor() {
        // The client's own, after the one to its host, are real.
        if (connected) return new MessageChannel();
        connected = true;
      }
    }
    vi.stubGlobal("webkit", { messageHandlers: { pageViews: { postMessage: (m: Record<string, unknown>) => {
      messages.push(m);
      if (m.type === "post") port.onmessage?.(new MessageEvent("message", { data: m.data }));
    } } } });
    const win = { postMessage: vi.fn() } as unknown as { cf: Cf };
    const doc = Object.defineProperties(document.implementation.createHTMLDocument(), {
      currentScript: { value: document.createElement("script") }, fonts: { value: { ready: new Promise(() => undefined) } },
    });
    // oxlint-disable-next-line typescript/no-implied-eval
    const run = new Function("window", "MessageChannel", "document", "addEventListener", pageClient) as (...globals: unknown[]) => void;
    run(win, Channel, doc, () => {});
    return win.cf;
  }
  const entry = (change: object) => {
    act(() => {
      usePluginSurfacesStore.setState((s) => {
        const e = s.watches["w " + A];
        return e ? { watches: { ...s.watches, ["w " + A]: { ...e, ...change } } } : s;
      });
    });
  };

  it.each([
    { name: "the same version and binding", version: 1, binding: id(A) },
    { name: "a new version and binding", version: 2, binding: "session-next" },
  ])("waits, and starts once the run is back with $name", async ({ version, binding }) => {
    const cf = realClient();
    const tab = render(view(A));
    receive(undefined, { type: "cf:view:ready" });
    await tick();
    // The daemon restarted: the run is away, and the daemon refuses the page's watches until the next one is live. The
    // next run goes on with the document on screen, opened with the version before (pluginSurfaces.ts withPage).
    const open = watchFakes.watchFrontendResources.getMockImplementation();
    onTestFinished(() => { if (open) watchFakes.watchFrontendResources.mockImplementation(open); });
    // oxlint-disable-next-line require-yield -- it fails before it says anything
    watchFakes.watchFrontendResources.mockImplementation(async function* () { await Promise.resolve(); throw new ConnectError("the page changed before this action reached it; try again", Code.FailedPrecondition); });
    entry({ error: "connect to daemon: the daemon was stopped", away: true });
    const first = vi.fn(), second = vi.fn();
    cf.watch("diff.file", { id: 1 }, first);
    await tick();
    // The daemon is back, and the plugin's next run opens.
    entry({ error: null, phase: "opening", away: true });
    cf.watch("diff.file", { id: 2 }, second);
    await tick();
    await tick();
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
    if (open) watchFakes.watchFrontendResources.mockImplementation(open);
    watchDaemon.answer = (w) => ({ refused: false, result: { ok: true, data: JSON.parse(w.argsJson) as unknown } });
    tab.rerender(view(A, { version, binding, opened: 1 }));
    await vi.waitFor(() => {
      expect(first).toHaveBeenCalledWith({ ok: true, data: { id: 1 } });
      expect(second).toHaveBeenCalledWith({ ok: true, data: { id: 2 } });
    });
    expect([...first.mock.calls, ...second.mock.calls]).toHaveLength(2);
  });

  it("is told at once of a refusal that is about the watch itself", async () => {
    await opened();
    entry({ error: "connect to daemon: the daemon was stopped", away: true });
    receive(A, { type: "cf:view:watchResources", watches: [{ version: 1, args: {}, id: 9, command: "pr.nope" }] });
    await tick();
    expect(posts("resource")).toMatchObject([{ id: 9, result: { ok: false, code: "invalid" } }]);
  });
});

// A save that the window refused only because the daemon or the page's run was not there goes once
// the run is back, as a watch does: the window refused it before it went, so nothing of it ran.
describe("a change of the file's text that the page makes while its run is away", () => {
  const entry = (change: object) => {
    usePluginSurfacesStore.setState((s) => {
      const e = s.watches["w " + A];
      return e ? { watches: { ...s.watches, ["w " + A]: { ...e, ...change } } } : s;
    });
  };
  const answer = (call: number) => posts("response").find((m) => m.id === call)?.result;
  const save = { version: 1, type: "cf:view:invoke", command: "file.write", args: { path: "/w/a.ts", etag: "4:100" } };
  /** The daemon's refusal of a call before any of it ran (frontend_call.go ErrNotRun). */
  const notRun = () => new ConnectError("the page changed before this action reached it; try again", Code.FailedPrecondition, undefined, [{ desc: PageCallFailureSchema, value: { code: "unavailable" } }, { desc: PageCallNotRunSchema, value: {} }]);
  /** A's page, whose run is away after a restart of the daemon: the page saves with the user's press. */
  async function savedWhileAway() {
    const tab = await opened();
    act(() => { entry({ error: "connect to daemon: the daemon was stopped", away: true }); });
    pageCall.mockResolvedValue({ ok: true, asked: false, exitCode: 0, message: "", data: { path: "/w/a.ts", etag: "4:200" } });
    receive(A, { ...save, id: 1 });
    await tick();
    act(() => { entry({ error: null, phase: "opening", away: true }); });
    await tick();
    expect(answer(1)).toBeUndefined();
    expect(pageCall).not.toHaveBeenCalled();
    return tab;
  }

  it.each([
    { name: "the same binding", binding: id(A) },
    { name: "a new binding, which the document on screen goes on with", binding: "session-next" },
  ])("waits, and goes once the run is back with $name, with what the page sent at the press", async ({ binding }) => {
    const tab = await savedWhileAway();
    act(() => { tab.rerender(view(A, { binding })); });
    await vi.waitFor(() => { expect(answer(1)).toMatchObject({ ok: true, data: { etag: "4:200" } }); });
    expect(pageCall).toHaveBeenCalledTimes(1);
    expect(pageCall.mock.calls[0]?.[0]).toMatchObject({ command: "file.write", instance: A, binding, argsJson: JSON.stringify(save.args), readOnly: false });
  });

  it("waits for the next run's page when the run says that it is live before it sent one", async () => {
    const tab = await savedWhileAway();
    act(() => { entry({ phase: "live", away: false }); });
    await tick();
    expect(pageCall).not.toHaveBeenCalled();
    act(() => { tab.rerender(view(A, { binding: "session-next" })); });
    await vi.waitFor(() => { expect(answer(1)).toMatchObject({ ok: true }); });
    expect(pageCall.mock.calls[0]?.[0]).toMatchObject({ command: "file.write", binding: "session-next" });
  });

  it("goes once a run that is opening with the page on screen is live", async () => {
    await opened();
    act(() => { entry({ phase: "opening" }); });
    pageCall.mockResolvedValue({ ok: true, asked: false, exitCode: 0, message: "", data: { path: "/w/a.ts", etag: "4:200" } });
    receive(A, { ...save, id: 1 });
    await tick();
    expect(answer(1)).toBeUndefined();
    act(() => { entry({ phase: "live" }); });
    await vi.waitFor(() => { expect(answer(1)).toMatchObject({ ok: true }); });
    expect(pageCall).toHaveBeenCalledTimes(1);
  });

  it("is told that the plugin changed when its run comes back with another version of the page", async () => {
    const tab = await savedWhileAway();
    act(() => { tab.rerender(view(A, { version: 2, opened: 1 })); });
    await vi.waitFor(() => { expect(answer(1)).toMatchObject({ ok: false, code: "unavailable", error: "the plugin has just changed: call again" }); });
    expect(pageCall).not.toHaveBeenCalled();
  });

  it("lets no other call go on the press it waits with", async () => {
    await savedWhileAway();
    receive(A, { ...save, id: 2 }, { present: false });
    await tick();
    expect(answer(2)).toMatchObject({ ok: false, code: "gesture" });
  });

  it("goes no more once the page called it off", async () => {
    await savedWhileAway();
    receive(A, { type: "cf:view:cancelInvoke", id: 1 });
    act(() => { entry({ phase: "live", away: false }); });
    await tick();
    await tick();
    expect(pageCall).not.toHaveBeenCalled();
    expect(answer(1)).toBeUndefined();
  });

  it("says why, past 10 s, and nothing is written", async () => {
    await opened();
    // Drawn, so that the window does not end the page while it waits.
    receive(A, { type: "cf:view:drawn" });
    act(() => { entry({ error: "Code Foundry's daemon is not reachable", away: true }); });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    receive(A, { ...save, id: 1 });
    await tick();
    act(() => { vi.advanceTimersByTime(9_000); });
    await tick();
    expect(answer(1)).toBeUndefined();
    act(() => { vi.advanceTimersByTime(1_000); });
    await vi.waitFor(() => { expect(answer(1)).toMatchObject({ ok: false, code: "unavailable", error: "Code Foundry was not back within 10 seconds, so nothing was written: Code Foundry's daemon is not reachable" }); });
    expect(pageCall).not.toHaveBeenCalled();
  });

  // The window had not heard that the run changed: the daemon's refusal says that nothing ran.
  it("goes again with the next run's page when the daemon refused it before any of it ran", async () => {
    const tab = await opened();
    pageCall.mockRejectedValueOnce(new ConnectError("the page changed before this action reached it; try again", Code.FailedPrecondition, undefined, [{ desc: PageCallFailureSchema, value: { code: "unavailable" } }, { desc: PageCallNotRunSchema, value: {} }]));
    pageCall.mockResolvedValue({ ok: true, asked: false, exitCode: 0, message: "", data: { path: "/w/a.ts", etag: "4:200" } });
    receive(A, { ...save, id: 1 });
    await tick();
    expect(answer(1)).toBeUndefined();
    act(() => { tab.rerender(view(A, { binding: "session-next" })); });
    await vi.waitFor(() => { expect(answer(1)).toMatchObject({ ok: true }); });
    expect(pageCall.mock.calls.map(([req]) => [req.binding, req.argsJson])).toEqual([[id(A), JSON.stringify(save.args)], ["session-next", JSON.stringify(save.args)]]);
  });

  it("is told, and goes no more, when the daemon's refusal comes past its 10 s", async () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(1_000);
    onTestFinished(() => { now.mockRestore(); });
    const tab = await opened();
    let refuse!: () => void;
    pageCall.mockReturnValueOnce(new Promise((_, reject) => { refuse = () => { reject(notRun()); }; }));
    receive(A, { ...save, id: 1 });
    await tick();
    now.mockReturnValue(11_001);
    refuse();
    await vi.waitFor(() => { expect(answer(1)).toMatchObject({ ok: false, code: "unavailable", error: "the page changed before this action reached it; try again" }); });
    act(() => { tab.rerender(view(A, { binding: "session-next" })); });
    await tick();
    expect(pageCall).toHaveBeenCalledTimes(1);
  });

  // The press lets it go once, whenever that is, and is no new press for the page: what runs
  // late lets no other call of the page's go, as an action that runs at the press would.
  it.each([
    { name: "after its wait", away: true },
    { name: "again after the daemon's refusal", away: false },
  ])("goes $name and lets no other call go while it runs", async ({ away }) => {
    const now = vi.spyOn(performance, "now").mockReturnValue(1_000);
    onTestFinished(() => { now.mockRestore(); });
    const tab = away ? await savedWhileAway() : await opened();
    if (!away) {
      pageCall.mockRejectedValueOnce(notRun());
      receive(A, { ...save, id: 1 });
      await tick();
    }
    pageCall.mockReturnValue(new Promise(() => {}));
    now.mockReturnValue(6_000);
    act(() => { tab.rerender(view(A, { binding: "session-next" })); });
    await vi.waitFor(() => { expect(pageCall.mock.calls.at(-1)?.[0]).toMatchObject({ command: "file.write", binding: "session-next" }); });
    receive(A, { version: 1, type: "cf:view:invoke", id: 2, command: "thread.pin", args: { pinned: true } }, { present: false });
    await tick();
    expect(answer(2)).toMatchObject({ ok: false, code: "gesture" });
    expect(pageCall.mock.calls.map(([req]) => req.command)).not.toContain("thread.pin");
  });

  it("goes again at once when the next run's page came while the refusal was on its way", async () => {
    const tab = await opened();
    let refuse!: () => void;
    pageCall.mockReturnValueOnce(new Promise((_, reject) => { refuse = () => { reject(new ConnectError("the page changed before this action reached it; try again", Code.FailedPrecondition, undefined, [{ desc: PageCallNotRunSchema, value: {} }])); }; }));
    pageCall.mockResolvedValue({ ok: true, asked: false, exitCode: 0, message: "", data: { path: "/w/a.ts", etag: "4:200" } });
    receive(A, { ...save, id: 1 });
    await tick();
    act(() => { tab.rerender(view(A, { binding: "session-next" })); });
    await tick();
    refuse();
    await vi.waitFor(() => { expect(answer(1)).toMatchObject({ ok: true }); });
    expect(pageCall.mock.calls.map(([req]) => req.binding)).toEqual([id(A), "session-next"]);
  });

  it("is told at once of a refusal that says nothing of whether it ran", async () => {
    await opened();
    pageCall.mockRejectedValueOnce(new ConnectError("this action is already in progress", Code.FailedPrecondition, undefined, [{ desc: PageCallFailureSchema, value: { code: "unavailable" } }]));
    receive(A, { ...save, id: 1 });
    await vi.waitFor(() => { expect(answer(1)).toMatchObject({ ok: false, code: "unavailable" }); });
    expect(pageCall).toHaveBeenCalledTimes(1);
  });

  // Not one whose answer did not come: it may have written, and the page decides what follows.
  it("is never sent again when it went and its answer did not come", async () => {
    await opened();
    pageCall.mockRejectedValueOnce(new ConnectError("fetch failed", Code.Unavailable));
    receive(A, { ...save, id: 1 });
    await vi.waitFor(() => { expect(answer(1)).toMatchObject({ ok: false }); });
    act(() => { entry({ error: "connect to daemon: the daemon was stopped", away: true }); });
    act(() => { entry({ error: null, away: false }); });
    await tick();
    await tick();
    expect(pageCall).toHaveBeenCalledTimes(1);
  });
});

it("hands a page the result of an action, a request or an element after what they changed", async () => {
  const tab = await opened();
  const call = { version: 1, args: {} };
  watchDaemon.answer = () => ({ refused: false, result: { ok: true, data: "old" } });
  receive(A, { type: "cf:view:watchResources", watches: [{ ...call, id: 1, command: "diff.file" }] });
  await vi.waitFor(() => { expect(posts("resource")).toHaveLength(1); });
  pageCall.mockResolvedValue({ ok: true, asked: false, exitCode: 0, message: "", data: null });
  vi.mocked(requestPageBackend).mockResolvedValue({ ok: true, data: 1 });
  watchDaemon.settle = ({ number }) => number + 1;
  const calls = [
    { ...call, type: "cf:view:invoke", id: 2, command: "thread.pin" },
    { ...call, type: "cf:view:request", id: 3, command: "save" },
    { type: "cf:view:act", id: 4, command: "click", version: 1 },
  ];
  for (const msg of calls) {
    const sent = posts().length, asked = watchFakes.settlePageWatches.mock.calls.length;
    receive(A, msg);
    await vi.waitFor(() => { expect(watchFakes.settlePageWatches).toHaveBeenCalledTimes(asked + 1); });
    await tick();
    expect(posts().slice(sent)).toEqual([]);
    watchDaemon.streams[0]?.say([{ id: 1, refused: false, result: { ok: true, data: msg.id } }]);
    await vi.waitFor(() => { expect(posts().slice(sent)).toHaveLength(2); });
    expect(posts().slice(sent)).toMatchObject([{ type: "cf:view:resource", values: [{ id: 1 }] }, { id: msg.id }]);
  }
  expect(posts("response").at(-1)).toMatchObject({ id: 4, result: { ok: true, data: null } });
  // An action says which of the page's watches it can change; a request or an element may change any.
  expect(watchFakes.settlePageWatches.mock.calls.slice(-3).map(c => c[3])).toEqual(["thread.pin", undefined, undefined]);

  // A refused one says so at once.
  watchDaemon.settle = () => new Promise(() => {});
  pageCall.mockRejectedValue(new Error("no"));
  receive(A, { ...call, type: "cf:view:invoke", id: 5, command: "thread.pin" });
  await vi.waitFor(() => { expect(posts("response").at(-1)).toMatchObject({ id: 5, result: { ok: false, error: "no" } }); });
  tab.unmount();
});

it("prefetches for the target in view, and ends that with it", async () => {
  const tab = await opened();
  vi.useFakeTimers();
  pageCall.mockResolvedValue({} as never);
  const sent = posts().length;
  // A hover's, which waits for the dwell.
  const ask = (instance: string, id: number) => { receive(instance, { type: "cf:view:prefetch", id, version: 1, command: "git.log", args: { commit: String(id) } }, { present: false }); };
  ask(A, 1);
  await vi.advanceTimersByTimeAsync(1000);
  expect(pageCall.mock.calls.map(([req]) => req)).toEqual([{ instance: A, binding: id(A), version: 1, command: "git.log", argsJson: '{"commit":"1"}', prefetch: true, tabId: `tab ${A}` }]);
  ask(A, 2);
  tab.rerender(view(B));
  ask(A, 3);
  // Within act, so that B's read and the snapshot it lets go out are done by the end, every time.
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(readPluginPage).toHaveBeenCalledOnce();
  // B's snapshot, and nothing for A; the values that the surface's pages share, the page has already.
  expect(posts().slice(sent).map((m) => m.type)).toEqual(["cf:view:snapshot"]);
});

it("prefetches at once what a pointer press asked for, and after the dwell what a key press did", async () => {
  await opened();
  vi.useFakeTimers();
  pageCall.mockResolvedValue({} as never);
  // Other commits than the test before's, which are still kept (PREFETCH_KEPT_MS).
  const ask = (id: number, key: boolean) => { receive(A, { type: "cf:view:prefetch", id, version: 1, command: "git.log", args: { commit: "pressed " + String(id) } }, { key }); };
  ask(1, false);
  expect(readPluginPage).toHaveBeenCalledOnce();
  ask(2, true);
  expect(readPluginPage).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1000);
  expect(readPluginPage).toHaveBeenCalledTimes(2);
});

// The press that a read ahead comes with (pageHost.js) loads what it opens, and is no click for
// anything else: an action or a question after it, without input of its own, is refused.
it("lets a read ahead that came with a press start nothing else", async () => {
  await opened();
  pageCall.mockResolvedValue({ ok: true, asked: false, exitCode: 0, message: "", data: null });
  vi.mocked(requestPageBackend).mockResolvedValue({ ok: true, data: null } as never);
  const answer = (call: number) => posts("response").find((m) => m.id === call)?.result;
  receive(A, { type: "cf:view:prefetch", id: 1, version: 1, command: "git.log", args: { commit: "came with a press" } });
  receive(A, { version: 1, type: "cf:view:invoke", id: 2, command: "thread.pin", args: { pinned: true } }, { present: false });
  receive(A, { version: 1, type: "cf:view:request", id: 3, command: "save", args: {} }, { present: false });
  await tick();
  for (const n of [2, 3]) expect(answer(n)).toMatchObject({ ok: false, code: "gesture" });
  expect(pageCall.mock.calls.map(([req]) => req.command)).not.toContain("thread.pin");
  expect(requestPageBackend).not.toHaveBeenCalled();
});

it.each(["another target", "nothing"])("tells the user that the plugin's backend refused a request of a page that shows %s by now", async next => {
  const notice = vi.spyOn(notices, "notify");
  const tab = await opened();
  let refuse!: (err: Error) => void;
  const api = vi.mocked(requestPageBackend).mockReset().mockReturnValue(new Promise((_, reject) => { refuse = reject; }));
  receive(A, { type: "cf:view:request", id: 1, version: 1, command: "save", args: {} });
  await tick();
  if (next === "nothing") tab.unmount();
  else tab.rerender(view(B));
  await tick();
  expect(api.mock.calls[0]?.[1].aborted).toBe(false);
  const sent = posts("response").length;
  refuse(new Error("enter a count"));
  await tick();
  expect(notice.mock.calls).toEqual([[{ level: "error", title: "An action of Reader failed", description: "enter a count" }]]);
  expect(posts("response")).toHaveLength(sent);
});

it("ends what the old target has running", async () => {
  const tab = await opened();
  pageCall.mockReturnValue(new Promise(() => {}));
  receive(A, { type: "cf:view:read", id: 1, version: 1, command: "diff.file", args: {} });
  await tick();
  const signal = pageCall.mock.calls[0]?.[1];
  expect(signal?.aborted).toBe(false);
  tab.rerender(view(B));
  await tick();
  expect(signal?.aborted).toBe(true);
});

const failure = () => screen.queryByTestId("page-failure")?.textContent;
const reported = () => vi.mocked(reportPageErrors).mock.calls;
const native = (packet: object) => { act(() => { window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id: mounts().at(-1), packet } })); }); };
const retry = () => { fireEvent.click(screen.getByRole("button", { name: "Retry Reader" })); };
const broken = { type: "cf:view:failed", kind: "error", message: "TypeError: no <b>rows</b>", where: "cf-package://bundle/ui/app.js:4:28" };
const unloaded = { type: "cf:view:failed", kind: "load", message: "cf-package://bundle/ui/app.js", where: "" };

// Its view is made for it (gui/pageview_darwin.m); an HTML page's or an artifact's is not (NativePage.test.tsx).
it("lets a plugin's page put an element in full screen", () => {
  render(view(A));
  expect(messages.find((m) => m.type === "mount")).toMatchObject({ fullscreen: true });
});

it("says why a page failed, as text under the line, and tells the daemon", async () => {
  render(view(A));
  expect(messages.find((m) => m.type === "mount")?.srcDoc).toContain('<base href="cf-package://bundle/ui/">');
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
  tab.rerender(view(A, { version: 2 }));
  expect(failure()).toBeUndefined();
  expect(mounts()).toHaveLength(before + 1);
  await tick();
});

describe("what is seen of it", () => {
  it("is covered, with no menu or input, until the next target is drawn", async () => {
    const tab = await opened();
    receive(A, { type: "cf:view:tabMenu", revision: 1, items: [{ id: "wrap", label: "Wrap" }] });
    expect(useMenus.getState().get(tabOf(A))?.contribution?.items).toHaveLength(1);
    tab.rerender(view(B));
    expect(cover()).toBeTruthy();
    await tick();
    expect(posts("snapshot").at(-1)).toMatchObject({ instance: B, covered: true });
    // What it says of the old one says nothing of the new one.
    drawn(A);
    receive(B, { type: "cf:view:entered" });
    expect(cover()).toBeTruthy();
    expect(screen.getByTestId("plugin-document").dataset.nativePage).toBe("blocked");
    expect(useMenus.getState().get(tabOf(B))?.contribution).toBeUndefined();
    receive(B, { type: "cf:view:drawn" });
    expect(cover()).toBeNull();
    expect(screen.getByTestId("plugin-document").dataset.nativePage).toBe("ready");
    // It told its menu once, for all its targets.
    expect(useMenus.getState().get(tabOf(B))?.contribution?.items).toHaveLength(1);
    expect(mounts()).toHaveLength(1);
  });

  it("is a new document when the old one is busy, with nothing lost of the new target", async () => {
    const tab = await opened();
    const [first] = mounts();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    tab.rerender(view(B));
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(499));
    expect(mounts()).toEqual([first]);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(mounts()).toHaveLength(2);
    expect(closed()).toEqual([first]);
    // Once the old one gets to it, nobody hears it.
    receive(B, { type: "cf:view:remember", state: "late" }, { doc: first });
    act(() => { window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id: mounts().at(-1), packet: { type: "ready" } } })); });
    receive(undefined, { type: "cf:view:ready" });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(posts("snapshot").at(-1)).toMatchObject({ instance: B, state: { of: B } });
    expect(posts("snapshot").at(-1)).not.toHaveProperty("covered");
    expect(cover()).toBeNull();
    // This one is the target's own, so it has all the time it needs.
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(mounts()).toHaveLength(2);
    expect(screen.queryByText("Custom view failed")).toBeNull();
  });

  it("has as long as it needs once it has come to the target", async () => {
    const tab = await opened();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    tab.rerender(view(B));
    await act(() => vi.advanceTimersByTimeAsync(0));
    receive(B, { type: "cf:view:entered" });
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(mounts()).toHaveLength(1);
    expect(cover()).toBeTruthy();
  });
});

describe("a target that has a document of its own", () => {
  async function next(tab: Awaited<ReturnType<typeof opened>>, more?: Parameters<typeof view>[1]) {
    tab.rerender(view(B, more));
    await tick();
    expect(mounts()).toHaveLength(2);
    expect(cover()).toBeTruthy();
    receive(undefined, { type: "cf:view:ready" });
    await tick();
    expect(posts("snapshot").at(-1)).toMatchObject({ instance: B });
    expect(cover()).toBeNull();
  }

  it.each([
    ["another pane", { pane: "q" }],
    ["another package or run of the plugin", { session: "s2" }],
    ["a surface that keeps its documents", { reusable: false }],
  ])("is in %s", async (_name, more) => {
    const tab = await opened();
    await next(tab, more);
  });

  it("follows one whose page had an error", async () => {
    const tab = await opened();
    receive(A, { type: "cf:view:error", message: "no such row" });
    await next(tab);
    expect(closed()).toEqual(mounts().slice(0, 1));
  });

  it("follows one that failed", async () => {
    const tab = await opened();
    receive(A, { type: "cf:view:failed", message: "gone" });
    expect(screen.getByRole("status").textContent).toBe("Custom view failed");
    await next(tab);
  });

  it("follows a switch to the original, and is what the switch back opens", async () => {
    const tab = await opened();
    const menu = (of: string) => useMenus.getState().get(tabOf(of))?.fallback;
    act(() => { menu(A)?.run(); });
    expect(screen.getByText("viewer")).toBeTruthy();
    expect(closed()).toEqual(mounts());
    // The choice is of that tab alone.
    await next(tab);
    act(() => { menu(B)?.run(); });
    act(() => { menu(B)?.run(); });
    expect(mounts()).toHaveLength(3);
    expect(closed()).toEqual(mounts().slice(0, 2));
    tab.rerender(view(A));
    expect(screen.getByText("viewer")).toBeTruthy();
    expect(menu(A)?.title).toBe("Show Reader");
    rememberTab(tabOf(A), tabOf(A), { other: false });
  });

  it("is the second chance of one that fails in a document that another had, and the last", async () => {
    const tab = await opened();
    const [first] = mounts();
    tab.rerender(view(B));
    await tick();
    receive(B, { type: "cf:view:failed", kind: "error", message: "gone", where: "" });
    expect(screen.queryByText("viewer")).toBeNull();
    expect(mounts()).toHaveLength(2);
    expect(closed()).toEqual([first]);
    receive(undefined, { type: "cf:view:ready" });
    await tick();
    expect(posts("snapshot").at(-1)).toMatchObject({ instance: B, state: { of: B } });
    // The user has the file, and whoever develops the plugin can read what happened.
    expect(reported()).toEqual([[expect.objectContaining({ instance: B }), [{ message: "Page opened again: gone", failed: false, count: 1 }]]]);
    receive(B, broken);
    expect(screen.getByText("viewer")).toBeTruthy();
    expect(failure()).toContain("no <b>rows</b>");
    expect(mounts()).toHaveLength(2);
  });

  it("is not for an error that the page survived, which only the next one gets no part of", async () => {
    const tab = await opened();
    tab.rerender(view(B));
    await tick();
    drawn(B);
    // Of A, whose work ended late.
    receive(A, { type: "cf:view:error", kind: "rejection", message: "Error: a fetch", where: "" });
    await tick();
    expect(reported()).toEqual([]);
    receive(B, { type: "cf:view:error", kind: "error", message: "TypeError: a click", where: "" });
    await tick();
    expect(reported()).toEqual([[expect.objectContaining({ instance: B }), [expect.objectContaining({ message: "Uncaught error: TypeError: a click" })]]]);
    expect(mounts()).toHaveLength(1);
    expect(failure()).toBeUndefined();
    tab.rerender(view(A));
    expect(mounts()).toHaveLength(2);
    await tick();
  });
});

it("hears which of a target's writes the shell has, whichever document made them", async () => {
  const tab = await opened();
  receive(A, { type: "cf:view:draft", state: "one", write: 1 });
  receive(A, { type: "cf:view:draft", state: "two", write: 2 });
  tab.rerender(view(B));
  await tick();
  drawn(B);
  expect(posts("snapshot").at(-1)).toMatchObject({ instance: B, writes: 0 });
  tab.rerender(view(A));
  await tick();
  expect(posts("snapshot").at(-1)).toMatchObject({ instance: A, writes: 2, draft: "two" });
  // Another document has written none.
  tab.rerender(view(A, { pane: "q" }));
  receive(undefined, { type: "cf:view:ready" });
  await tick();
  expect(posts("snapshot").at(-1)).toMatchObject({ instance: A, writes: 0, draft: "two" });
});

describe("what the press that opened the tab read ahead", () => {
  const read = (path: string) => ({ command: "diff.file", argsJson: JSON.stringify({ path }) });

  it("is named in the snapshot and read again for the page, and each read has an outcome", async () => {
    // Of a read that the page may not make, nothing is read or named.
    vi.mocked(takePrimes).mockReturnValueOnce([read("a.ts"), read("big.ts"), read("gone.ts"), { command: "pr.get", argsJson: "{}" }]);
    pageCall.mockImplementation(({ argsJson }) => argsJson.includes("a.ts") ? Promise.resolve({ data: "text", message: "" } as never)
      // Over the limit of a read's answer, the daemon refuses it; another fails on its way.
      : Promise.reject(new Error(argsJson.includes("big") ? "the answer is over 2 MiB" : "unavailable")));
    await opened();
    expect(posts("snapshot")[0]?.primes).toEqual([{ name: "diff.file", args: { path: "a.ts" } }, { name: "diff.file", args: { path: "big.ts" } }, { name: "diff.file", args: { path: "gone.ts" } }]);
    expect(pageCall.mock.calls.map(([req]) => req)).toEqual(["a.ts", "big.ts", "gone.ts"].map((path): unknown => expect.objectContaining({ instance: A, binding: id(A), command: "diff.file", argsJson: JSON.stringify({ path }) })));
    await tick();
    const nothing = { ok: false, code: "unavailable", error: expect.any(String) as unknown };
    expect(posts("primed")).toEqual([
      { type: "cf:view:primed", name: "diff.file", args: { path: "a.ts" }, result: { ok: true, data: "text" } },
      { type: "cf:view:primed", name: "diff.file", args: { path: "big.ts" }, result: nothing },
      { type: "cf:view:primed", name: "diff.file", args: { path: "gone.ts" }, result: nothing },
    ]);
  });

  it("never reaches the document once it shows another target", async () => {
    vi.mocked(takePrimes).mockReturnValueOnce([read("a.ts")]);
    let answer!: () => void;
    pageCall.mockReturnValueOnce(new Promise((resolve) => { answer = () => { resolve({ data: "text" } as never); }; }));
    const tab = await opened();
    tab.rerender(view(B));
    await tick();
    answer();
    await tick();
    // The page let go of its waits with the new target (pageClient.js, leaveTarget).
    expect(posts("primed")).toEqual([]);
    // B's snapshot names none: they were the first mount's.
    expect(posts("snapshot").at(-1)).toMatchObject({ instance: B });
    expect(posts("snapshot").at(-1)).not.toHaveProperty("primes");
  });
});

describe("a move to another view of the family", () => {
  // The Projects tab's overview and a project's page, two surfaces of one plugin.
  const INDEX = "reader/page/global";
  const PROJECT = "reader/project/project:p1";
  const OTHER = "reader/other/project:p1";
  const surfaceOf = (instance: string) => instance.split("/")[1] ?? "";
  /** The body of tab `tab` that shows a target of the view its surface draws; `family` the views'. */
  function familyView(instance: string, { tab = "tab P", family = "projects" } = {}) {
    const page = { key: "ui/index.html", title: "Projects", html: "<p>projects</p>", preferencesId: id(instance), actions: [], details: { labels: {}, requests: [] }, bundle, preferences: { state: "", shared: "", since: 0 } };
    const watchKey = "w " + instance;
    act(() => {
      usePluginSurfacesStore.setState((s) => ({ watches: { ...s.watches, [watchKey]: { plugin: "reader", surface: surfaceOf(instance), context: emptyContext, instance, phase: "live", message: "", pluginState: "running", version: 1, page, error: null, notShown: false, neverShown: false, away: false, rejoined: false, opened: { version: 1, preferencesId: page.preferencesId }, target: "" } } }));
    });
    return (
      <ShellPaneContext key={tab} value={{ paneId: "p", tabId: tab, focused: true }}>
        <ViewContext value={{ watchKey, instance }}>
          <PluginPageBody key={instance} page={page} version={1} opened={1} identity={tab + instance} tabId={tab} provider="Reader" reusable family={family || undefined} />
        </ViewContext>
      </ShellPaneContext>
    );
  }
  const layouts = (doc: string) => messages.filter((m) => m.type === "layout" && m.id === doc);

  beforeEach(() => {
    // On screen: where a page is drawn is what it stands in at, or goes on at.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(DOMRect.fromRect({ x: 0, y: 0, width: 800, height: 600 }));
    vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => setTimeout(() => { f(performance.now()); }, 0));
    vi.stubGlobal("cancelAnimationFrame", (n: number) => { clearTimeout(n); });
  });

  async function onIndex() {
    const tab = render(familyView(INDEX));
    receive(undefined, { type: "cf:view:ready" });
    await tick();
    drawn(INDEX);
    await tick();
    expect(layouts(mounts()[0] ?? "").at(-1)).toMatchObject({ blocked: false, w: 800 });
    expect(posts("snapshot").at(-1)).not.toHaveProperty("taken");
    return tab;
  }

  it("goes on in the same document in the same tab, drawn over and never blocked, and the page still says it drew", async () => {
    const tab = await onIndex();
    const [doc = ""] = mounts();
    const before = layouts(doc).length;
    tab.rerender(familyView(PROJECT));
    await tick();
    expect(mounts()).toEqual([doc]);
    expect(cover()).toBeNull();
    expect(layouts(doc).slice(before).some((m) => m.blocked)).toBe(false);
    expect(screen.getByTestId("plugin-document").dataset.nativePage).toBe("ready");
    // What its watches had stays for the new view's first draw (pageClient.js, kept).
    expect(posts("snapshot").at(-1)).toMatchObject({ instance: PROJECT, covered: true, kept: true });
    // One that never says so is as busy as any other, and opens again.
    drawn(PROJECT);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(mounts()).toEqual([doc]);
  });

  it("opens again when the page does not say that it drew the new target", async () => {
    const tab = await onIndex();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    tab.rerender(familyView(PROJECT));
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(mounts()).toHaveLength(2);
  });

  it("taken back in its tab after it let go (a slow watch), drawn over, and takes no press until it has drawn", async () => {
    const tab = await onIndex();
    const [doc = ""] = mounts();
    // Its body goes with no other in its place: the document waits for the next of its group.
    tab.rerender(<></>);
    await tick();
    tab.rerender(familyView(PROJECT));
    await tick();
    expect(mounts()).toEqual([doc]);
    expect(cover()).toBeNull();
    expect(posts("snapshot").at(-1)).toMatchObject({ instance: PROJECT, kept: true });
    expect(layouts(doc).at(-1)).toMatchObject({ blocked: true, w: 800 });
    receive(PROJECT, { type: "cf:view:entered" });
    await tick();
    expect(layouts(doc).at(-1)).toMatchObject({ blocked: true });
    receive(PROJECT, { type: "cf:view:drawn" });
    await tick();
    expect(layouts(doc).at(-1)).toMatchObject({ blocked: false, w: 800 });
  });

  it("takes presses again past the carry's wait when the page never says that it drew", async () => {
    const tab = await onIndex();
    const [doc = ""] = mounts();
    tab.rerender(<></>);
    await tick();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    tab.rerender(familyView(PROJECT));
    await act(() => vi.advanceTimersByTimeAsync(0));
    receive(PROJECT, { type: "cf:view:entered" });
    await act(() => vi.advanceTimersByTimeAsync(CARRY_MS - 1));
    expect(layouts(doc).at(-1)).toMatchObject({ blocked: true });
    await act(() => vi.advanceTimersByTimeAsync(1));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(layouts(doc).at(-1)).toMatchObject({ blocked: false, w: 800 });
    expect(mounts()).toEqual([doc]);
    expect(cover()).toBeNull();
  });

  it("is covered in another tab, as a tab of one surface is", async () => {
    const tab = await onIndex();
    tab.rerender(familyView(PROJECT, { tab: "tab Q" }));
    await tick();
    expect(mounts()).toHaveLength(1);
    expect(cover()).toBeTruthy();
    // The body that took it has none of its watches: the page asks for them again (pageClient.js, retaken).
    expect(posts("snapshot").at(-1)).toMatchObject({ taken: true });
    expect(posts("snapshot").at(-1)).not.toHaveProperty("kept");
  });

  it("is a new document without a family", async () => {
    const tab = render(familyView(PROJECT, { family: "" }));
    receive(undefined, { type: "cf:view:ready" });
    await tick();
    drawn(PROJECT);
    tab.rerender(familyView(OTHER, { family: "" }));
    await tick();
    expect(mounts()).toHaveLength(2);
  });
});
