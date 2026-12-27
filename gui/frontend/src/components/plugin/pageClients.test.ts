import { afterEach, describe, expect, it, vi } from "vitest";
import CALLS from "../../../../../internal/bridge/calls.js?raw";
import BRIDGE from "../../../../../internal/bridge/bridge.js?raw";
import type { PageResult } from "@/pagelib/result";
import { pageCarries, pageClient, pageTakes } from "./pageCalls";
import { testPageChannel } from "./testPageChannel";

/*
 * One contract for every page: read, watch, invoke and fetch answer the same in an HTML page's
 * bridge (internal/bridge/bridge.js) and in the client of a plugin's page and a self-contained one
 * (pageClient.js). What is particular to one of them is tested beside it.
 */

interface Calls {
  read: (...args: unknown[]) => Promise<PageResult<unknown>>;
  watch: (...args: unknown[]) => () => void;
  invoke: (...args: unknown[]) => Promise<PageResult<unknown>>;
  fetch: (...args: unknown[]) => Promise<PageResult<{ status: number; text: () => string; json: () => unknown }>>;
}
/** A call as the app hears it, whichever client sent it. */
interface Sent { id: unknown; name?: unknown; args?: unknown; select?: unknown; yes?: unknown }
type Kind = "read" | "watch" | "invoke" | "fetch" | "cancel" | "unwatch";
interface Page {
  cf: Calls;
  sent: (kind: Kind) => Sent[];
  answer: (call: Sent | undefined, result: object) => void;
  /** What a watch has now. */
  tell: (call: Sent | undefined, result: object, more?: { ended?: true; cleared?: true }) => void;
}

const NONCE = "n0nce";
const reads = ["pr.get", "pr.list"], actions = ["pr.close", "project.add", "tab.close", "file.edit", "file.write"];

function framed(): Page {
  const posted: Record<string, unknown>[] = [];
  let hear: (e: unknown) => void = () => {};
  const parent = { postMessage: (m: object) => { posted.push(structuredClone(m) as Record<string, unknown>); } };
  const window: Record<string, unknown> = {
    parent, console, requestAnimationFrame: () => 0,
    addEventListener: (type: string, fn: (e: unknown) => void) => { if (type === "message") hear = fn; },
  };
  const document = { body: null, documentElement: null, querySelector: () => null, addEventListener: () => {} };
  // oxlint-disable-next-line typescript/no-implied-eval
  const run = new Function("window", "navigator", "document", "location", pageTakes + pageCarries + CALLS + BRIDGE) as (...globals: unknown[]) => void;
  run(window, { userActivation: { isActive: true } }, document, { search: `?cf-nonce=${NONCE}`, hash: "" });
  const say = (data: object) => { hear({ source: parent, data }); };
  say({ type: "cf:ready", cf: 1, thread: null, verbs: [], actions, storage: {}, refusal: "" });
  return {
    cf: window.cf as Calls,
    sent: kind => posted.filter(m => m.type === `cf:${kind}`).map(({ id, name, args, select, yes, url, method, headers, body, timeout }) => ({
      id, ...(kind === "fetch" ? { args: { url, method, headers, body, timeout } } : { name, args, select, yes }),
    })),
    answer: (call, result) => {
      say(posted.some(m => m.id === call?.id && m.type === "cf:read") ? { type: "cf:resource", values: [{ id: call?.id, result }] } : { type: "cf:result", id: call?.id, result });
    },
    tell: (call, result, more) => { say({ type: "cf:resource", values: [{ id: call?.id, result, ...more }] }); },
  };
}

function plugin(): Page {
  const channel = testPageChannel();
  const window = { postMessage: vi.fn() } as unknown as { cf: Calls };
  const document_ = Object.defineProperties(document.implementation.createHTMLDocument(), {
    currentScript: { value: document.createElement("script") }, fonts: { value: { ready: new Promise(() => undefined) } },
  });
  // oxlint-disable-next-line typescript/no-implied-eval
  const run = new Function("window", "MessageChannel", "document", "addEventListener", pageClient) as (...globals: unknown[]) => void;
  run(window, channel.Channel, document_, () => {});
  channel.receive("snapshot", { instance: "demo", version: 1, theme: {}, scheme: "dark", reads, commands: actions, actions: [] });
  const types: Record<Kind, string[]> = {
    read: ["read"], watch: ["watch"], invoke: ["invoke"], fetch: ["fetch"], unwatch: ["unwatchResource"], cancel: ["cancelRead", "cancelInvoke", "cancelFetch"],
  };
  return {
    cf: window.cf,
    sent: kind => channel.post.mock.calls.map(([m]) => m as Record<string, unknown>)
      .flatMap(m => m.type === "cf:view:watchResources" ? (m.watches as Record<string, unknown>[]).map(w => ({ ...w, type: "cf:view:watch" })) : [m])
      .filter(m => types[kind].some(type => m.type === `cf:view:${type}`)).map(({ id, command, args, select, yes }) => ({ id, name: command, args, select, yes })),
    answer: (call, result) => { channel.receive("response", { id: call?.id, result }); },
    tell: (call, result, more) => { channel.receive("resource", { values: [{ id: call?.id, result, ...more }] }); },
  };
}

const settled = () => new Promise(done => { setTimeout(done, 0); });
const gone = () => { const c = new AbortController(); c.abort(); return c.signal; };

afterEach(() => { vi.useRealTimers(); });

describe.each([["an HTML page's bridge", framed], ["the client of a plugin's page", plugin]])("%s", (_client, open) => {
  // What each call says of what it cannot send, without asking the app.
  const wrong: [string, unknown[], string][] = [
    ["no name", [undefined], "the first argument is the name of an operation"],
    ["args that are a list", ["pr.close", []], "the arguments of pr.close are an object"],
    ["args that are not JSON", ["pr.close", { n: 1n }], "the arguments of pr.close are not JSON"],
    ["a signal in place of the options", ["pr.close", {}, new AbortController().signal], "give the signal in the options, as { signal }"],
    ["options that are no object", ["pr.close", {}, "yes"], "the options of a call are an object"],
    ["a select that is no list", ["pr.close", {}, { select: "title" }], "select is a list of paths to fields"],
    ["a signal that is none", ["pr.close", {}, { signal: {} }], "signal is an AbortSignal"],
    ["args whose toJSON gives nothing", ["pr.close", { toJSON: () => undefined }], "the arguments of pr.close are an object as JSON has it"],
    ["args whose toJSON gives no object", ["pr.close", { toJSON: () => 5 }], "the arguments of pr.close are an object as JSON has it"],
  ];
  it.each(wrong)("refuses %s as invalid: a read, a watch and an action", async (_name, [name, args, options], error) => {
    const { cf, sent } = open();
    const refused = { ok: false, code: "invalid", error: expect.stringContaining(error) as string };
    const heard = vi.fn();
    cf.watch(name, args, heard, options);
    expect(heard).not.toHaveBeenCalled(); // the page has not got what stops it yet
    expect([await cf.read(name, args, options), await cf.invoke(name, args, options)]).toEqual([refused, refused]);
    expect(heard.mock.calls).toEqual([[refused]]);
    await settled();
    expect([...sent("read"), ...sent("watch"), ...sent("invoke")]).toEqual([]);
  });

  it("holds the arguments of a read to 8 KiB, and takes those of an action that has a file's text", async () => {
    const { cf, sent } = open();
    const text = "é".repeat(5000);
    await expect(cf.read("pr.get", { text })).resolves.toMatchObject({ ok: false, code: "invalid", error: "the arguments of pr.get exceed 8 KiB" });
    void cf.invoke("pr.close", { text });
    await settled();
    expect([sent("read").length, sent("invoke").length]).toEqual([0, 1]);
  });

  it("lets file.edit and file.write carry the 1 MiB the app edits however JSON escapes it, and any other action 392 KiB", async () => {
    const { cf, sent } = open();
    const bells = "\u0007".repeat(1024 * 1024);
    void cf.invoke("file.edit", { path: "a.txt", text: bells });
    void cf.invoke("file.write", { path: "a.txt", text: bells });
    await expect(cf.invoke("file.write", { path: "a.txt", text: bells + "\u0007".repeat(2048) })).resolves.toMatchObject({ ok: false, code: "invalid", error: "the arguments of file.write exceed 6152 KiB" });
    await expect(cf.invoke("pr.close", { text: "x".repeat(392 * 1024) })).resolves.toMatchObject({ ok: false, code: "invalid", error: "the arguments of pr.close exceed 392 KiB" });
    await settled();
    expect(sent("invoke").map(c => c.name)).toEqual(["file.edit", "file.write"]);
  });

  it.each([
    ["/api", {}, "not an absolute URL"],
    ["file:///etc/passwd", {}, "fetch takes http and https URLs, not file:"],
    ["https://a.test/", { body: "x" }, "a GET request has no body"],
    ["https://a.test/", { method: "POST", body: new Uint8Array(2) }, "the body of a fetch is text, a form or JSON, not Uint8Array"],
    ["https://a.test/", { method: "POST", body: "é".repeat(600_000) }, "the body of a fetch is at most 1 MiB"],
    ["https://a.test/", { signal: { aborted: false } }, "signal is an AbortSignal"],
  ])("refuses a fetch of %s %o as invalid", async (url, init, error) => {
    const { cf, sent } = open();
    await expect(cf.fetch(url, init)).resolves.toEqual({ ok: false, code: "invalid", error: expect.stringContaining(error) as string });
    await settled();
    expect(sent("fetch")).toEqual([]);
  });

  it("sends arguments as JSON has them, the fields it selects and the page's yes", async () => {
    const { cf, sent } = open();
    const args = { repo: "o/r", number: 7, gone: undefined };
    void cf.read("pr.get", args, { select: ["title"] });
    cf.watch("pr.get", args, () => {}, { select: ["title"] });
    void cf.invoke("pr.close", args, { yes: true });
    void cf.invoke("pr.close", undefined, { yes: "true" });
    await settled();
    const want = { name: "pr.get", args: { repo: "o/r", number: 7 }, select: ["title"] };
    expect(sent("read")).toMatchObject([want]);
    expect(sent("watch")).toMatchObject([want]);
    expect(sent("invoke").map(m => [m.name, m.args, m.yes === true])).toEqual([["pr.close", { repo: "o/r", number: 7 }, true], ["pr.close", {}, false]]);
    for (const m of [...sent("read"), ...sent("watch")]) expect(m.args).not.toHaveProperty("gone");
  });

  it("sends a fetch's method, headers and body as the app takes them", async () => {
    const { cf, sent } = open();
    void cf.fetch(new URL("https://a.test/x"));
    void cf.fetch("https://a.test/y", { method: "put", headers: [["content-type", "text/plain"]], body: { a: 1 }, timeout: 1e9 });
    void cf.fetch("https://a.test/z", { method: "POST", body: new URLSearchParams({ a: "1 2" }) });
    await settled();
    expect(sent("fetch").map(m => m.args)).toEqual([
      { url: "https://a.test/x", method: "GET", headers: {}, body: "", timeout: 30_000 },
      { url: "https://a.test/y", method: "PUT", headers: { "content-type": "text/plain" }, body: '{"a":1}', timeout: 120_000 },
      { url: "https://a.test/z", method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" }, body: "a=1+2", timeout: 30_000 },
    ]);
  });

  it("gives an answer of any status as data, and a fetch without one as a failure", async () => {
    const { cf, sent, answer } = open();
    const missing = cf.fetch("https://a.test/1"), away = cf.fetch("https://a.test/2");
    await settled();
    const [one, two] = sent("fetch");
    answer(one, { ok: true, data: { status: 404, statusText: "Not Found", url: "https://a.test/1", headers: { a: "b" }, body: '{"why":"gone"}' } });
    answer(two, { ok: false, code: "unavailable", error: "no such host" });
    const result = await missing;
    if (!result.ok) throw new Error(result.error);
    const { text, json, ...rest } = result.data;
    expect(rest).toEqual({ status: 404, statusText: "Not Found", url: "https://a.test/1", headers: { a: "b" } });
    expect([text(), json()]).toEqual(['{"why":"gone"}', { why: "gone" }]);
    await expect(away).resolves.toEqual({ ok: false, code: "unavailable", error: "no such host" });
  });

  it("says which host answered with no JSON", async () => {
    const { cf, sent, answer } = open();
    const call = cf.fetch("https://a.test/");
    await settled();
    answer(sent("fetch")[0], { ok: true, data: { status: 502, statusText: "", url: "https://a.test/", headers: {}, body: "<html>" } });
    const result = await call;
    expect(() => result.ok && result.data.json()).toThrow("a.test answered 502 with no JSON: <html>");
  });

  it("gives the app's answers as they are, with the data beside a failure", async () => {
    const { cf, sent, answer } = open();
    const results = [
      { ok: true, data: { number: 7 } }, { ok: true, data: null, message: "Closed" },
      { ok: false, code: "declined", error: "the user declined" }, { ok: false, code: "failed", error: "2 of 3 failed", data: { failed: 2 } },
    ];
    const calls = [cf.read("pr.get"), cf.invoke("pr.close"), cf.invoke("pr.close"), cf.invoke("pr.close")];
    await settled();
    [...sent("read"), ...sent("invoke")].forEach((m, i) => { answer(m, results[i] ?? {}); });
    await expect(Promise.all(calls)).resolves.toEqual(results);
  });

  it("ends a call that the page cancels, before and after it was sent, and tells the app", async () => {
    const { cf, sent } = open();
    const cancelled = { ok: false, code: "cancelled", error: "the page cancelled this call" };
    const early = { signal: gone() };
    await expect(Promise.all([cf.read("pr.get", {}, early), cf.invoke("pr.close", {}, early), cf.fetch("https://a.test/", early)])).resolves.toEqual([cancelled, cancelled, cancelled]);
    const late = new AbortController(), options = { signal: late.signal };
    const calls = [cf.read("pr.get", {}, options), cf.invoke("pr.close", {}, options), cf.fetch("https://a.test/", options)];
    await settled();
    late.abort();
    await expect(Promise.all(calls)).resolves.toEqual([cancelled, cancelled, cancelled]);
    expect(sent("cancel").map(m => m.id)).toEqual([sent("read"), sent("invoke"), sent("fetch")].map(([m]) => m?.id));
  });

  it("ends a call that the app does not answer", async () => {
    vi.useFakeTimers();
    const { cf } = open();
    const calls = Promise.all([cf.read("pr.get"), cf.invoke("tab.close"), cf.fetch("https://a.test/", { timeout: 1000 })]);
    await vi.advanceTimersByTimeAsync(130_000);
    await expect(calls).resolves.toEqual(["pr.get did not answer in 16 s", "tab.close did not answer in 125 s", expect.stringMatching(/a\.test did not answer in 1 s$/)].map(error => ({ ok: false, code: "timeout", error: error as string })));
  });

  it("waits for an action that takes longer as much longer as the app does, and for its answer", async () => {
    vi.useFakeTimers();
    const { cf } = open();
    const close = cf.invoke("pr.close"), clone = cf.invoke("project.add");
    // pr.close takes 2 minutes where the app gives an action 15 s: 105 s more, and 10 s for the answer.
    await vi.advanceTimersByTimeAsync(239_000);
    let ended = false;
    void close.then(() => { ended = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(close).resolves.toEqual({ ok: false, code: "timeout", error: "pr.close did not answer in 240 s" });
    await vi.advanceTimersByTimeAsync(16 * 60_000);
    await expect(clone).resolves.toEqual({ ok: false, code: "timeout", error: "project.add did not answer in 1080 s" });
  });

  it("gives a watch each value, the last one beside a failure until it is cleared, and needs a function", async () => {
    const { cf, sent, tell } = open();
    const heard = vi.fn();
    const stop = cf.watch("pr.get", {}, heard);
    await settled();
    const [watch] = sent("watch");
    const offline = { ok: false, code: "unavailable", error: "offline" };
    tell(watch, { ok: true, data: { title: "One" } });
    tell(watch, offline);
    tell(watch, offline, { cleared: true });
    tell(watch, { ok: false, code: "untrusted", error: "not trusted" }, { ended: true });
    expect(heard.mock.calls).toEqual([
      [{ ok: true, data: { title: "One" } }], [{ ...offline, data: { title: "One" } }], [offline], [{ ok: false, code: "untrusted", error: "not trusted" }],
    ]);
    stop();
    expect(() => cf.watch("pr.get", {}, undefined)).toThrow(TypeError);
  });

  it("has one watch at the app for the same arguments and fields, in any order", async () => {
    const { cf, sent } = open();
    const none = () => {};
    const stops = [
      cf.watch("pr.get", { repo: "o/r", number: 7 }, none, { select: ["title", "number"] }),
      cf.watch("pr.get", { number: 7, repo: "o/r" }, none, { select: ["number", "title", "number"] }),
      cf.watch("pr.get", { number: 7, repo: "o/r" }, none, { select: [] }),
      cf.watch("pr.get", { number: 7, repo: "o/r" }, none),
    ];
    await settled();
    expect(sent("watch")).toHaveLength(2);
    for (const stop of stops) stop();
    await settled();
    expect(sent("unwatch").map(m => m.id)).toEqual(sent("watch").map(m => m.id));
  });

  it("refuses what is too much: a watch past a thousand, a read past the line", async () => {
    const { cf, sent } = open();
    const extra = vi.fn();
    for (let number = 0; number < 1000; number++) cf.watch("pr.get", { number }, () => {});
    cf.watch("pr.get", { number: 1000 }, extra);
    await settled();
    expect(extra.mock.calls).toEqual([[{ ok: false, code: "too-many", error: expect.stringContaining("1000 watches") as string }]]);
    for (let i = 0; i < sent("read").length + 70; i++) void cf.read("pr.list");
    await settled();
    await expect(cf.read("pr.list")).resolves.toEqual({ ok: false, code: "too-many", error: expect.stringContaining("64 calls waiting") as string });
  });

  it("holds a read's place in the line at once, so a burst in one task ends where the line does", async () => {
    const { cf, sent, answer } = open();
    const burst = Array.from({ length: 6 + 64 + 1 }, (_, number) => cf.read("pr.get", { number }));
    await expect(burst.at(-1)).resolves.toEqual({ ok: false, code: "too-many", error: expect.stringContaining("64 calls waiting") as string });
    await settled();
    expect(sent("read")).toHaveLength(6);
    // An answer moves the line on, and a place that is given up goes to the next that asks.
    const full = { ok: false, code: "too-many", error: expect.stringContaining("64 calls waiting") as string };
    const waits = async (read: Promise<unknown>) => await Promise.race([read, settled().then(() => "waiting")]);
    answer(sent("read")[3], { ok: true, data: 3 });
    await expect(burst[3]).resolves.toEqual({ ok: true, data: 3 });
    const late = new AbortController();
    const cancelled = cf.read("pr.get", { number: 99 }, { signal: late.signal });
    await expect(cf.read("pr.get", { number: 100 })).resolves.toEqual(full);
    late.abort();
    await expect(cancelled).resolves.toMatchObject({ ok: false, code: "cancelled" });
    expect(await waits(cf.read("pr.get", { number: 101 }))).toBe("waiting");
    await expect(cf.read("pr.get", { number: 102 })).resolves.toEqual(full);
  });
});
