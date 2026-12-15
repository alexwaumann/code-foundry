import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PageFetchInit, ViewClient } from "@/pagelib/view";
import { documentSource } from "./documentSource";
import client from "./pageClient.js?raw";
import { testPageChannel } from "./testPageChannel";

// The shipped SDK over a document whose load, fonts and frames the test controls.
function load({ readyState = "complete", fonts = Promise.resolve(), frames = true, text = "" }: { readyState?: string; fonts?: Promise<void>; frames?: boolean; text?: string } = {}) {
  const channel = testPageChannel();
  const page = new EventTarget();
  const bridge = { postMessage: vi.fn(), dispatchEvent: page.dispatchEvent.bind(page) } as unknown as { cfView: ViewClient; reportError: (error: unknown) => void };
  const root = document.createElement("html");
  const body = { innerText: text, querySelectorAll: () => [] };
  const doc = { currentScript: document.createElement("script"), documentElement: root, scrollingElement: root, readyState, fonts: { ready: fonts }, querySelector: (name: string) => name === "body" ? body : null };
  const queued: (() => void)[] = [];
  const frame = (fn: () => void) => { if (frames) setTimeout(fn, 16); else queued.push(fn); };
  // oxlint-disable-next-line typescript/no-implied-eval
  const run = new Function("window", "MessageChannel", "document", "addEventListener", "requestAnimationFrame", client) as (...args: unknown[]) => void;
  run(bridge, channel.Channel, doc, page.addEventListener.bind(page), frame);
  const fetch = (url: string, init?: PageFetchInit) => bridge.cfView.fetch(url, init);
  const sent = (type: string) => channel.post.mock.calls.map(c => c[0] as { type: string; id: number; args: Record<string, unknown>; message?: string }).filter(m => m.type === "cf:view:" + type);
  const open = (capture = false) => { channel.receive("snapshot", { instance: "demo", version: 1, theme: {}, events: [], scheme: "dark", capture }); };
  const reject = (why: unknown) => {
    const event = Object.assign(new Event("unhandledrejection", { cancelable: true }), { reason: why });
    page.dispatchEvent(event);
    return event;
  };
  const crash = (message: string) => { page.dispatchEvent(new ErrorEvent("error", { message, filename: "cf-package://bundle/ui/app.js", lineno: 3, colno: 9 })); };
  // The error of an element is dispatched on it, and passes the window only on its way down.
  const unloaded = (el: object) => { page.dispatchEvent(Object.defineProperty(new Event("error"), "target", { value: { localName: "script", ...el } })); };
  const start = (capture = false) => { page.dispatchEvent(new Event("DOMContentLoaded")); open(capture); };
  return { ...channel, page, body, fetch, sent, open, start, reject, crash, unloaded, view: bridge.cfView, reportError: bridge.reportError, queued };
}
const answer = (status: number, body = "{}") => ({ ok: true, data: { status, statusText: "", url: "https://api.test/", headers: {}, body } });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it("opens the network in the document's policy and keeps frames, plugins, forms and eval out", () => {
  for (const src of [documentSource("<main/>", { entry: "ui/index.html" }), documentSource("<main/>", { artifact: true })]) {
    const policy = new Map(/content="([^"]+)"/.exec(src)?.[1]?.split("; ").map(rule => { const [name = "", ...rest] = rule.split(" "); return [name, rest]; }));
    for (const name of ["script-src", "style-src", "img-src", "font-src", "media-src", "connect-src"]) expect(policy.get(name)).toEqual(expect.arrayContaining(["http:", "https:"]));
    expect(policy.get("connect-src")).toEqual(expect.arrayContaining(["ws:", "wss:"]));
    // The library's stylesheet brings a font.
    expect(policy.get("font-src")).toContain("cf-sdk:");
    expect(policy.get("default-src")).toEqual(["'none'"]);
    expect(policy.get("form-action")).toEqual(["'none'"]);
    expect(policy.get("script-src")).not.toContain("'unsafe-eval'");
    expect([...policy.keys()].filter(name => /frame|child|object|worker/.test(name))).toEqual([]);
  }
});

it("sends a request once the host is ready and gives any HTTP status as an answer", async () => {
  const { fetch, sent, open, receive } = load();
  const reply = fetch("https://api.test/items", { method: "post", headers: { Accept: "application/json" }, body: { a: 1 } });
  expect(sent("fetch")).toEqual([]);
  open();
  expect(sent("fetch")).toEqual([{ type: "cf:view:fetch", id: 1, args: {
    url: "https://api.test/items", method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" }, body: '{"a":1}', timeout: 30_000,
  } }]);
  receive("response", { id: 1, result: answer(404, "nope") });
  const result = await reply;
  if (!result.ok) throw new Error(result.error);
  expect(result.data).toMatchObject({ status: 404, ok: false });
  expect(result.data.text()).toBe("nope");
  expect(() => result.data.json()).toThrow("api.test answered 404 with no JSON: nope");
});

it.each([
  ["file:///etc/passwd", {}, "Only http and https"],
  ["nonsense", {}, ""],
  ["https://api.test/", { body: "x" }, "A GET request has no body"],
  ["https://api.test/", { method: "POST", body: new Uint8Array(2) as never }, "A request body must be"],
  ["https://api.test/", { method: "POST", body: "é".repeat(600_000) }, "The request body exceeds 1 MiB"],
])("refuses %s before it reaches the host", async (url, init, why) => {
  const { fetch, post, open } = load();
  open();
  post.mockClear();
  const result = await fetch(url, init);
  expect(result).toMatchObject({ ok: false, reason: "failed", error: expect.stringContaining(why) as string });
  expect(post).not.toHaveBeenCalled();
});

it("runs eight at once, then the rest in order, and cancels a waiting or a running one", async () => {
  const { fetch, sent, open, receive } = load();
  open();
  const controllers = Array.from({ length: 10 }, () => new AbortController());
  const all = controllers.map((c, i) => fetch("https://api.test/" + String(i), { signal: c.signal }));
  expect(sent("fetch").map(m => m.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  controllers[8]?.abort();
  expect(sent("cancelFetch")).toEqual([]);
  await expect(all[8]).resolves.toMatchObject({ ok: false, reason: "cancelled" });
  controllers[0]?.abort();
  expect(sent("cancelFetch")).toEqual([{ type: "cf:view:cancelFetch", id: 1 }]);
  await expect(all[0]).resolves.toMatchObject({ ok: false, reason: "cancelled" });
  expect(sent("fetch").map(m => m.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 10]);
  receive("response", { id: 10, result: { ok: false, reason: "timeout", error: "slow" } });
  await expect(all[9]).resolves.toEqual({ ok: false, reason: "timeout", error: "slow" });
});

it("ends a request the host never answers", async () => {
  const { fetch, sent, open } = load();
  open();
  const reply = fetch("https://api.test/", { timeout: 1000 });
  await vi.advanceTimersByTimeAsync(6000);
  await expect(reply).resolves.toEqual({ ok: false, reason: "timeout", error: "api.test did not answer in time" });
  expect(sent("cancelFetch")).toHaveLength(1);
});

it("reports a document held up by a remote script as loading until it can draw", () => {
  const { page, sent, queued } = load({ readyState: "loading", frames: false });
  vi.advanceTimersByTime(1500);
  expect([sent("loading").length, sent("ready").length]).toEqual([1, 0]);
  queued.splice(0).forEach(fn => { fn(); });
  expect(sent("ready")).toHaveLength(1);
  page.dispatchEvent(new Event("DOMContentLoaded"));
  expect(sent("ready")).toHaveLength(1);
  const quick = load();
  quick.page.dispatchEvent(new Event("DOMContentLoaded"));
  vi.advanceTimersByTime(5000);
  expect([quick.sent("loading").length, quick.sent("ready").length]).toEqual([0, 1]);
});

it("takes a picture after 4 seconds without the remote resources that never come", async () => {
  const { fetch, open, sent } = load({ readyState: "interactive", fonts: new Promise(() => {}) });
  open(true);
  void fetch("https://api.test/slow");
  await vi.advanceTimersByTimeAsync(3900);
  expect(sent("painted")).toEqual([]);
  await vi.advanceTimersByTimeAsync(300);
  expect(sent("painted").length).toBeGreaterThan(0);
});

it("waits for an SDK request that does answer before taking the picture", async () => {
  const { fetch, open, sent, receive } = load();
  open(true);
  void fetch("https://api.test/");
  await vi.advanceTimersByTimeAsync(1000);
  expect(sent("painted")).toEqual([]);
  receive("response", { id: 1, result: answer(200) });
  await vi.advanceTimersByTimeAsync(200);
  expect(sent("painted").length).toBeGreaterThan(0);
});

// What a page that was left with an uncaught failure told the shell, once everything has run.
async function after(doc: ReturnType<typeof load>, ms = 3000) {
  await vi.advanceTimersByTimeAsync(ms);
  return { failed: doc.sent("failed").map(m => m.message), errors: doc.sent("error") };
}

it("keeps a page that has drawn its content after a late rejection or error, and reports both", async () => {
  const doc = load({ text: "Board" });
  doc.start();
  await vi.advanceTimersByTimeAsync(100);
  doc.reject(new TypeError("Load failed"));
  doc.crash("ReferenceError: totl");
  expect(await after(doc)).toEqual({ failed: [], errors: [
    { type: "cf:view:error", kind: "rejection", message: "TypeError: Load failed", where: expect.any(String) as string },
    { type: "cf:view:error", kind: "error", message: "ReferenceError: totl", where: "cf-package://bundle/ui/app.js:3:9" },
  ] });
});

it("waits for what a page shows when a request fails before it has drawn", async () => {
  const doc = load();
  doc.reject(new TypeError("offline"));
  expect(await after(doc, 1000)).toEqual({ failed: [], errors: [] });
  doc.start();
  await vi.advanceTimersByTimeAsync(500);
  doc.body.innerText = "Board";
  expect(await after(doc)).toMatchObject({ failed: [], errors: [{ message: "TypeError: offline" }] });
});

it("fails a page whose rejection leaves it empty, also when no frame is ever drawn", async () => {
  for (const frames of [true, false]) {
    const doc = load({ frames });
    doc.reject(new Error("no data"));
    doc.start();
    expect(await after(doc, 4000)).toEqual({ failed: ["Error: no data"], errors: [] });
  }
});

it("fails at once on an error before the first content, even over static markup", () => {
  const doc = load({ text: "Heading" });
  doc.crash("SyntaxError: oops");
  expect(doc.sent("failed")).toEqual([{ type: "cf:view:failed", kind: "error", message: "SyntaxError: oops", where: "cf-package://bundle/ui/app.js:3:9" }]);
});

it("fails a page that an error empties, as React does with a root that throws", async () => {
  const doc = load({ text: "Board" });
  doc.start();
  await vi.advanceTimersByTimeAsync(100);
  doc.crash("Error: render");
  doc.body.innerText = "";
  expect(await after(doc)).toEqual({ failed: ["Error: render"], errors: [] });
});

it("leaves a rejection the page handles itself alone", async () => {
  const doc = load({ text: "Board" });
  doc.start();
  await vi.advanceTimersByTimeAsync(100);
  doc.reject(new Error("mine")).preventDefault();
  expect(await after(doc)).toEqual({ failed: [], errors: [] });
});

it("never takes a picture of a page that failed, before or after it drew", async () => {
  const early = load({ text: "Board" });
  early.reject(new Error("early"));
  early.start(true);
  expect(early.sent("failed")).toHaveLength(1);
  const late = load({ text: "Board" });
  late.start(true);
  await vi.advanceTimersByTimeAsync(100);
  late.reject(new Error("late"));
  expect(await after(late)).toEqual({ failed: ["Error: late"], errors: [] });
});

it("stops reporting a failure in a loop", async () => {
  const doc = load({ text: "Board" });
  doc.start();
  await vi.advanceTimersByTimeAsync(100);
  for (let i = 0; i < 300; i++) {
    doc.reject(new Error("again"));
    await vi.advanceTimersByTimeAsync(60);
  }
  expect((await after(doc)).errors).toHaveLength(100);
});

// An error as WebKit makes it, thrown in the page's own code below the library's.
function thrown(message: string) {
  const error = new TypeError(message);
  error.stack = "map@[native code]\nrender@cf-sdk://v1/react-dom.js:9:120\nBoard@cf-package://bundle/ui/render.js:4:28\nwork@cf-sdk://v1/react-dom.js:9:400";
  return error;
}

it("tells what React reports, which WebKit would mute, by the first place of the page's own", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const doc = load();
  doc.start();
  doc.reportError(thrown("rows is undefined"));
  expect(doc.sent("failed")).toMatchObject([{ kind: "error", message: "TypeError: rows is undefined", where: "cf-package://bundle/ui/render.js:4:28" }]);
  expect(console.error).toHaveBeenCalledOnce();
});

it("tells what a listener of the page threw, and goes on with the others", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const doc = load();
  const other = vi.fn();
  doc.view.subscribe(() => { throw thrown("no rows"); });
  doc.view.subscribe(other);
  doc.start();
  expect(other).toHaveBeenCalledOnce();
  expect(doc.sent("failed")).toMatchObject([{ message: "TypeError: no rows", where: "cf-package://bundle/ui/render.js:4:28" }]);
});

it("leaves a reported error to a page that handles it, and takes one that is no error", () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const doc = load();
  const own = (e: Event) => { e.preventDefault(); };
  doc.page.addEventListener("error", own);
  doc.start();
  doc.reportError(new Error("mine"));
  expect(log).not.toHaveBeenCalled();
  doc.reportError(Object.create(null));
  expect(doc.sent("failed").at(-1)).toMatchObject({ message: "An error without a message", where: "" });
});

it("fails a page whose script did not load only when that leaves it empty", async () => {
  const src = "cf-package://bundle/ui/app.js";
  const empty = load();
  empty.unloaded({ src });
  empty.start();
  expect(empty.sent("failed")).toEqual([]);
  await after(empty);
  expect(empty.sent("failed")).toMatchObject([{ kind: "load", message: src, where: "" }]);

  const drawn = load({ text: "Board" });
  drawn.unloaded({ src });
  drawn.start();
  expect(await after(drawn)).toMatchObject({ failed: [], errors: [{ kind: "load", message: src }] });

  const handled = load();
  handled.unloaded({ src, onerror: () => {} });
  handled.unloaded({ localName: "img", src: "cf-package://bundle/ui/a.png" });
  handled.start();
  expect(await after(handled)).toEqual({ failed: [], errors: [] });
});

it("takes no picture without a script of the plugin, and judges one from the network by what is drawn", async () => {
  const own = load({ text: "Board" });
  own.unloaded({ src: "cf-package://bundle/ui/app.js" });
  own.start(true);
  expect(own.sent("failed")).toHaveLength(1);
  const late = load({ text: "Board" });
  late.start(true);
  late.unloaded({ src: "cf-package://bundle/ui/app.js" });
  expect(late.sent("failed")).toHaveLength(1);
  const remote = load({ text: "Board" });
  remote.unloaded({ src: "https://cdn.test/lib.js" });
  remote.start(true);
  expect(await after(remote)).toMatchObject({ failed: [], errors: [{ message: "https://cdn.test/lib.js" }] });
});
