import { afterEach, describe, expect, it, vi } from "vitest";
import SRC from "../../../../internal/bridge/bridge.js?raw";
import { BRIDGE_LIMITS, parsePageMessage } from "./bridge";

/*
 * The daemon's page bridge script (internal/bridge/bridge.js, served as /cf/bridge.js),
 * run against a fake window whose parent records what the page posts: the page side of
 * the page↔host contract (docs/notes/bridge-1-daemon.md).
 */

interface Msg {
  type: string;
  cf?: number;
  id?: string;
  [k: string]: unknown;
}

interface CfError {
  code: string;
  message: string;
}

type Result = { ok: true; data: unknown } | { ok: false; code?: string; error: string; reason?: string };

interface Cf {
  version: number;
  ready: Promise<unknown>;
  thread: { id: string; name: string } | null;
  theme: { id: string; scheme: string; vars: Record<string, string> } | null;
  run(verb: unknown, args?: unknown, opts?: { timeout?: number; yes?: unknown }): Promise<{ text: string; json: unknown }>;
  on(source: string, fn: (event: unknown, source: string) => void, onError?: (e: CfError) => void): () => void;
  off(): void;
  onTheme(fn: (t: unknown) => void): () => void;
  resize(height?: number): void;
  fetch(url: unknown, init?: unknown): Promise<{ status: number; statusText: string; ok: boolean; url: string; headers: Record<string, string>; text(): string; json(): unknown }>;
  read(name: unknown, args?: unknown, options?: unknown): Promise<Result>;
  watch(name: unknown, args: unknown, fn: unknown, options?: unknown): () => void;
  storage(prefix?: string): { get(k: string): unknown; set(k: string, v: unknown): Promise<void>; remove(k: string): Promise<void>; keys(): string[]; clear(): Promise<unknown>; onChange(fn: (keys: string[]) => void): () => void };
}

/** The nonce the fake frame's URL carries (HtmlFrame's `?cf-nonce=<nonce>`). */
const N = "n0nce";

function load(opts: { userActivation?: { isActive: boolean } | null; embedded?: boolean; stylesheet?: boolean; search?: string; hash?: string; url?: string; navigation?: object; origin?: string } = {}) {
  const listeners: Record<string, ((e: unknown) => void)[]> = {};
  const posted: { m: Msg; origin: string }[] = [];
  const parent = {
    postMessage: (m: Msg, origin: string) => {
      posted.push({ m: structuredClone(m), origin });
    },
  };
  const win: Record<string, unknown> = {
    addEventListener: (t: string, fn: (e: unknown) => void) => (listeners[t] ??= []).push(fn),
    getComputedStyle: () => ({ marginTop: "8px", marginBottom: "8px" }),
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
    console,
  };
  win.parent = opts.embedded === false ? win : parent;
  if (opts.navigation) win.navigation = opts.navigation;
  if (opts.origin !== undefined) win.origin = opts.origin;
  const rootStyle: Record<string, string> = {};
  const doc = {
    body: { scrollHeight: 120 },
    documentElement: {
      style: {
        setProperty: (k: string, v: string) => {
          rootStyle[k] = v;
        },
        set colorScheme(v: string) {
          rootStyle["color-scheme"] = v;
        },
      },
    },
    querySelector: () => (opts.stylesheet ? {} : null),
    addEventListener: () => {},
  };
  const nav = { userActivation: opts.userActivation === null ? undefined : (opts.userActivation ?? { isActive: false }) };
  const store = new Map<string, string>();
  const localStorage = {
    get length() {
      return store.size;
    },
    key: (i: number) => [...store.keys()][i] ?? null,
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  };
  const observed: (() => void)[] = [];
  class ResizeObserver {
    constructor(cb: () => void) {
      observed.push(cb);
    }
    observe() {}
  }
  // The script under test, as a page would run it, with these globals.
  // oxlint-disable-next-line typescript/no-implied-eval
  const run = new Function("window", "navigator", "document", "localStorage", "ResizeObserver", "location", SRC) as (...globals: unknown[]) => void;
  const where = opts.url === undefined ? null : new URL(opts.url);
  const went: string[] = [];
  const loc = where
    ? {
        href: where.href,
        origin: where.origin,
        hostname: where.hostname,
        pathname: where.pathname,
        search: where.search,
        hash: where.hash,
        assign: (u: string) => went.push(`assign ${u}`),
        replace: (u: string) => went.push(`replace ${u}`),
      }
    : { search: opts.search ?? `?cf-nonce=${N}`, hash: opts.hash ?? "" };
  run(win, nav, doc, localStorage, ResizeObserver, loc);
  const cf = win.cf as Cf;
  const send = (data: unknown, source: unknown = parent) => {
    for (const fn of listeners.message ?? []) fn({ data, source });
  };
  const fire = (type: string, ev: object = {}) => {
    for (const fn of listeners[type] ?? []) fn(ev);
  };
  const ready = (extra: Record<string, unknown> = {}) => {
    send({
      type: "cf:ready",
      cf: 1, nonce: N,
      thread: { id: "t-1", name: "Thread one" },
      theme: { id: "github-dark", scheme: "dark", vars: { "--cf-text": "#fff" } },
      readOnly: ["thread.get"],
      ...extra,
    });
  };
  const sent = (type: string) => posted.filter((p) => p.m.type === type).map((p) => p.m);
  return { cf, posted, send, ready, sent, fire, nav, store, rootStyle, observed, went };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  vi.useRealTimers();
});

describe("bridge.js", () => {
  it("says hello to its parent with the protocol version and its frame's nonce, to any origin", () => {
    const h = load();
    expect(h.posted[0]).toEqual({ m: { type: "cf:hello", cf: 1, nonce: N }, origin: "*" });
  });

  it("fills thread, theme and ready from cf:ready", async () => {
    const h = load({ stylesheet: true });
    h.ready();
    await expect(h.cf.ready).resolves.toBe(h.cf);
    expect(h.cf.thread).toEqual({ id: "t-1", name: "Thread one" });
    expect(h.cf.theme).toEqual({ id: "github-dark", scheme: "dark", vars: { "--cf-text": "#fff" } });
    expect(h.rootStyle).toEqual({ "--cf-text": "#fff", "color-scheme": "dark" });
  });

  it("runs a read-only verb without a gesture and resolves with text and parsed json", async () => {
    const h = load();
    h.ready();
    const p = h.cf.run("thread.get", { id: "t-2", json: true, last: 3, skip: undefined });
    await flush();
    const [run] = h.sent("cf:run");
    expect(run).toEqual({ type: "cf:run", cf: 1, nonce: N, id: run?.id, verb: "thread.get", args: { id: "t-2", json: "true", last: "3" } });
    h.send({ type: "cf:result", id: run?.id, ok: true, result: { text: "ok", json: '{"a":1}' } });
    await expect(p).resolves.toEqual({ text: "ok", json: { a: 1 } });
  });

  it("goes on after a run once what its listeners draw of the values before it is there", async () => {
    const h = load({ userActivation: { isActive: true } });
    h.ready({ reads: ["pr.viewer"] });
    const task = (run: () => void) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => { port1.close(); run(); };
      port2.postMessage(null);
    };
    const log: string[] = [];
    // As React does with a setState: one task to draw in, and from there one for the effects.
    h.cf.watch("pr.viewer", {}, () => { task(() => { log.push("drawn"); task(() => { log.push("effects"); }); }); });
    const done = h.cf.run("thread.pin").then(({ text }) => { log.push(text); });
    await flush();
    h.send({ type: "cf:resource", cf: 1, nonce: N, values: [{ id: h.sent("cf:watch")[0]?.id, result: { ok: true, data: {} } }] });
    h.send({ type: "cf:result", id: h.sent("cf:run")[0]?.id, ok: true, result: { text: "pinned", json: "" } });
    await done;
    expect(log).toEqual(["drawn", "effects", "pinned"]);
  });

  it("sends yes beside the args only when the page says true, and it stands in for no click", async () => {
    const h = load();
    h.ready();
    await expect(h.cf.run("pr.merge", {}, { yes: true })).rejects.toMatchObject({ code: "gesture" });
    h.nav.userActivation = { isActive: true };
    for (const opts of [{ yes: true }, { yes: "true" }, { timeout: 5 }, undefined]) void h.cf.run("pr.merge", { number: 7 }, opts).catch(() => undefined);
    await flush();
    expect(h.sent("cf:run").map((m) => [m.args, "yes" in m, m.yes])).toEqual([[{ number: "7" }, true, true], ...Array.from({ length: 3 }, () => [{ number: "7" }, false, undefined])]);
  });

  it("refuses a mutating verb outside a gesture, and runs it inside one", async () => {
    const h = load();
    h.ready();
    await expect(h.cf.run("thread.send", { message: "hi" })).rejects.toMatchObject({ code: "gesture" });
    expect(h.sent("cf:run")).toHaveLength(0);
    h.nav.userActivation = { isActive: true };
    const p = h.cf.run("thread.send", { message: "hi" });
    await flush();
    const [run] = h.sent("cf:run");
    expect(run?.verb).toBe("thread.send");
    h.send({ type: "cf:result", id: run?.id, ok: false, error: { code: "declined", message: "the user said no" } });
    await expect(p).rejects.toMatchObject({ code: "declined", message: "the user said no" });
  });

  // A page check hears them (docs/notes/page-self-check.md); the page's own error is unchanged.
  it("tells the app the calls it refused itself: no click, args it cannot send", async () => {
    const h = load();
    h.ready();
    await expect(h.cf.run("thread.send", { message: "hi" })).rejects.toMatchObject({ code: "gesture" });
    await expect(h.cf.run("thread.get", [])).rejects.toMatchObject({ code: "invalid" });
    await expect(h.cf.fetch("/relative")).rejects.toMatchObject({ code: "invalid" });
    expect(h.sent("cf:refused")).toEqual([
      expect.objectContaining({ cf: 1, nonce: N, call: "thread.send", code: "gesture", message: expect.stringContaining("within 5 s of a click") as unknown }),
      expect.objectContaining({ call: "thread.get", code: "invalid", message: "args must be an object of strings" }),
      expect.objectContaining({ call: "cf.fetch", code: "invalid" }),
    ]);
  });

  it("says how long a gesture lasts, and what to do, when a call comes too late", async () => {
    const h = load();
    h.ready({ verbs: ["thread.get", "thread.send"] });
    await expect(h.cf.run("thread.send")).rejects.toMatchObject({
      code: "gesture",
      message: "thread.send changes something, so it runs only within 5 s of a click or key press in the page: start it in the handler, before slow awaits",
    });
  });

  it("sends a name that is no command on to the app, which says so, instead of asking for a click", async () => {
    const h = load();
    h.ready({ verbs: ["thread.get", "thread.send"] });
    const p = h.cf.run("thread.lst");
    await flush();
    const [run] = h.sent("cf:run");
    expect(run?.verb).toBe("thread.lst");
    h.send({ type: "cf:result", id: run?.id, ok: false, error: { code: "unavailable", message: 'unknown command "thread.lst"' } });
    await expect(p).rejects.toMatchObject({ code: "unavailable" });
    // An app from before `verbs`, or one that could not list them: every name not read-only
    // needs the click, as before.
    for (const extra of [{}, { verbs: [] }]) {
      const old = load();
      old.ready(extra);
      await expect(old.cf.run("thread.lst")).rejects.toMatchObject({ code: "gesture" });
      expect(old.sent("cf:run")).toHaveLength(0);
    }
  });

  it("decides the gesture when called, not after waiting for cf:ready", async () => {
    const h = load({ userActivation: { isActive: true } });
    const p = h.cf.run("thread.send");
    h.nav.userActivation = { isActive: false };
    h.ready();
    await flush();
    expect(h.sent("cf:run")).toHaveLength(1);
    h.send({ type: "cf:result", id: h.sent("cf:run")[0]?.id, ok: true, result: { text: "sent" } });
    await expect(p).resolves.toEqual({ text: "sent", json: null });
  });

  it("falls back to a 5 second window after a press without navigator.userActivation", async () => {
    vi.useFakeTimers();
    const h = load({ userActivation: null });
    h.ready();
    await expect(h.cf.run("thread.send")).rejects.toMatchObject({ code: "gesture" });
    h.fire("pointerdown");
    void h.cf.run("thread.send");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.sent("cf:run")).toHaveLength(1);
    vi.advanceTimersByTime(5001);
    await expect(h.cf.run("thread.send")).rejects.toMatchObject({ code: "gesture" });
  });

  it("takes a recent real press even when navigator.userActivation says inactive (the side panel's WebKit)", async () => {
    vi.useFakeTimers();
    const h = load({ userActivation: { isActive: false } });
    h.ready();
    await expect(h.cf.run("thread.send")).rejects.toMatchObject({ code: "gesture" });
    h.fire("click", { isTrusted: true });
    void h.cf.run("thread.send");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.sent("cf:run")).toHaveLength(1);
    vi.advanceTimersByTime(5001);
    await expect(h.cf.run("thread.send")).rejects.toMatchObject({ code: "gesture" });
  });

  it("does not take a page's own synthetic click as a gesture", async () => {
    const h = load({ userActivation: { isActive: false } });
    h.ready();
    h.fire("click", { isTrusted: false });
    await expect(h.cf.run("thread.send")).rejects.toMatchObject({ code: "gesture" });
  });

  it("rejects bad calls as invalid", async () => {
    const h = load();
    h.ready();
    await expect(h.cf.run("")).rejects.toMatchObject({ code: "invalid" });
    await expect(h.cf.run("thread.get", { x: { y: 1 } })).rejects.toMatchObject({ code: "invalid" });
    await expect(h.cf.run("thread.get", ["a"])).rejects.toMatchObject({ code: "invalid" });
  });

  it("times out a run nobody answers", async () => {
    vi.useFakeTimers();
    const h = load();
    h.ready();
    const p = h.cf.run("thread.get", {}, { timeout: 1000 });
    const check = expect(p).rejects.toMatchObject({ code: "timeout", message: "thread.get did not answer in 1 s" });
    await vi.advanceTimersByTimeAsync(1001);
    await check;
  });

  it.each([
    [1500, "1.5 s"],
    [400, "0.4 s"],
    [60_000, "60 s"],
  ])("says a timeout of %d ms as %s", async (ms, said) => {
    vi.useFakeTimers();
    const h = load();
    h.ready();
    const check = expect(h.cf.run("thread.get", {}, { timeout: ms })).rejects.toMatchObject({ message: `thread.get did not answer in ${said}` });
    await vi.advanceTimersByTimeAsync(ms + 1);
    await check;
  });

  it("is unavailable outside the app", async () => {
    const h = load({ embedded: false });
    expect(h.posted).toHaveLength(0);
    await expect(h.cf.ready).rejects.toMatchObject({ code: "unavailable" });
    await expect(h.cf.run("thread.get")).rejects.toMatchObject({ code: "unavailable" });
  });

  it("ignores messages from anything but its parent", async () => {
    const h = load();
    h.send({ type: "cf:ready", thread: { id: "evil", name: "" }, readOnly: ["thread.send"] }, {});
    expect(h.cf.thread).toBeNull();
    h.ready();
    await h.cf.ready;
    expect(h.cf.thread?.id).toBe("t-1");
  });

  it("answers cf.on, which was removed, with an error and no data, and the page goes on", async () => {
    const h = load();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const errs: CfError[] = [], heard = vi.fn();
    const off = h.cf.on("thread-list", heard, (e) => errs.push(e));
    expect(h.sent("cf:removed")).toEqual([{ type: "cf:removed", cf: 1, nonce: N, source: "thread-list" }]);
    expect(logged).toHaveBeenCalledWith(expect.stringMatching(/cf\.on was removed; use cf\.watch/));
    expect(errs).toEqual([]); // not inside the call, whose result the page has not got yet
    await flush();
    expect(errs).toMatchObject([{ code: "unavailable" }]);
    h.cf.on("thread-list", heard);
    off();
    h.cf.off();
    expect(heard).not.toHaveBeenCalled();
    logged.mockRestore();
  });

  it("stops a run's clock while the app asks the user, and gives up out loud", async () => {
    vi.useFakeTimers();
    const h = load({ userActivation: { isActive: true } });
    h.ready();
    const p = h.cf.run("thread.archive", {}, { timeout: 1000 });
    await vi.advanceTimersByTimeAsync(0);
    const id = h.sent("cf:run")[0]?.id;
    await vi.advanceTimersByTimeAsync(400);
    h.send({ type: "cf:pending", id, reason: "confirm" });
    // The dialog stays open far longer than the timeout.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(h.sent("cf:cancel")).toEqual([]);
    h.send({ type: "cf:resume", id });
    // What was left of it: 600 ms.
    await vi.advanceTimersByTimeAsync(599);
    expect(h.sent("cf:cancel")).toEqual([]);
    const check = expect(p).rejects.toMatchObject({ code: "timeout", message: "thread.archive did not answer in 1 s" });
    await vi.advanceTimersByTimeAsync(2);
    await check;
    // The app hears the page gave up, so a question still waiting is never asked.
    expect(h.sent("cf:cancel")).toEqual([{ type: "cf:cancel", cf: 1, nonce: N, id }]);
  });

  it("settles a run that was waiting on the user when its result comes", async () => {
    const h = load({ userActivation: { isActive: true } });
    h.ready();
    const p = h.cf.run("thread.archive");
    await flush();
    const id = h.sent("cf:run")[0]?.id;
    h.send({ type: "cf:pending", id, reason: "confirm" });
    h.send({ type: "cf:result", id, ok: true, result: { text: "archived" } });
    await expect(p).resolves.toEqual({ text: "archived", json: null });
  });

  it("says bye as the page goes", () => {
    const h = load();
    h.fire("pagehide");
    expect(h.sent("cf:bye")).toEqual([{ type: "cf:bye", cf: 1, nonce: N }]);
  });

  it.each([
    ["no query", "", ""],
    ["a query of the page's own", "?tab=2", ""],
    ["an empty nonce", "?cf-nonce=", ""],
    ["a nonce in the fragment, as the app once put it", "", `#cf=${N}`],
  ])("has no bridge in a frame whose URL carries no nonce (%s): only its height and theme ack go out", async (_name, search, hash) => {
    const h = load({ search, hash });
    await expect(h.cf.ready).rejects.toMatchObject({ code: "unavailable", message: /not opened by Code Foundry in this frame/ });
    await expect(h.cf.run("thread.get")).rejects.toMatchObject({ code: "unavailable" });
    h.cf.resize(200);
    h.send({ type: "cf:theme", id: "github-light", scheme: "light", vars: {} });
    expect(h.posted.map((p) => p.m)).toEqual([
      { type: "cf:resize", cf: 1, height: 200 },
      { type: "cf:theme:ack", cf: 1 },
    ]);
  });

  it("finds its nonce after the page's own parameters, and leaves the fragment to the page", () => {
    const h = load({ search: `?tab=2&cf-nonce=${N}`, hash: "#/about" });
    expect(h.posted[0]?.m).toEqual({ type: "cf:hello", cf: 1, nonce: N });
  });

  it("keeps at most 32 runs at the app, the rest waiting here with their clocks running", async () => {
    vi.useFakeTimers();
    const h = load();
    h.ready();
    const runs = Array.from({ length: 34 }, (_, i) => h.cf.run("thread.get", { n: String(i) }, { timeout: i === 33 ? 500 : 0 }));
    const late = expect(runs[33]).rejects.toMatchObject({ code: "timeout" });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.sent("cf:run")).toHaveLength(32);
    // The last one gives up while it waits: the app never heard of it, so no cancel.
    await vi.advanceTimersByTimeAsync(501);
    await late;
    expect(h.sent("cf:cancel")).toEqual([]);
    h.send({ type: "cf:result", id: h.sent("cf:run")[0]?.id, ok: true, result: { text: "0" } });
    await expect(runs[0]).resolves.toMatchObject({ text: "0" });
    expect(h.sent("cf:run")).toHaveLength(33);
    expect(h.sent("cf:run").at(-1)?.args).toEqual({ n: "32" });
  });

  it("fetches through the app: the request as sent, any status resolves with text() and json()", async () => {
    const h = load();
    h.ready();
    const p = h.cf.fetch("https://tracker.example.com/api/issues?state=open", { method: "post", headers: { Authorization: "Bearer t" }, body: { q: 1 }, timeout: 5000 });
    await flush();
    const [f] = h.sent("cf:fetch");
    expect(f).toEqual({
      type: "cf:fetch", cf: 1, nonce: N, id: f?.id, url: "https://tracker.example.com/api/issues?state=open", method: "POST",
      headers: { Authorization: "Bearer t", "Content-Type": "application/json" }, body: '{"q":1}', timeout: 5000,
    });
    h.send({ type: "cf:result", id: f?.id, ok: true, result: { status: 404, statusText: "Not Found", url: "https://tracker.example.com/x", headers: { "content-type": "application/json" }, body: '{"error":"no"}' } });
    const res = await p;
    expect(res).toMatchObject({ status: 404, statusText: "Not Found", ok: false, headers: { "content-type": "application/json" } });
    expect(res.text()).toBe('{"error":"no"}');
    expect(res.json()).toEqual({ error: "no" });
  });

  it("sends a GET by default, keeps a page's own content-type, and sends URLSearchParams as a form", async () => {
    const h = load();
    h.ready();
    void h.cf.fetch(new URL("https://a.example/x"));
    void h.cf.fetch("https://a.example/y", { method: "PUT", headers: [["content-type", "text/plain"]], body: { a: 1 } });
    void h.cf.fetch("https://a.example/z", { method: "POST", body: new URLSearchParams({ a: "1 2" }) });
    await flush();
    const [a, b, c] = h.sent("cf:fetch");
    expect(a).toMatchObject({ method: "GET", headers: {}, body: "", timeout: 30000 });
    expect(b).toMatchObject({ method: "PUT", headers: { "content-type": "text/plain" }, body: '{"a":1}' });
    expect(c).toMatchObject({ headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" }, body: "a=1+2" });
  });

  it("answers a json() that is not JSON with a SyntaxError naming the host", async () => {
    const h = load();
    h.ready();
    const p = h.cf.fetch("https://a.example/");
    await flush();
    h.send({ type: "cf:result", id: h.sent("cf:fetch")[0]?.id, ok: true, result: { status: 502, body: "<html>Bad gateway</html>" } });
    const res = await p;
    expect(() => res.json()).toThrow(/a\.example's answer \(502\) is not JSON: <html>/);
  });

  it("refuses a bad fetch as invalid without sending it, and a page given no fetch as unavailable", async () => {
    const h = load();
    h.ready();
    for (const [url, init] of [
      ["/api/issues", undefined],
      ["ftp://a.example/", undefined],
      ["https://a.example/", { body: "x" }],
      ["https://a.example/", { method: "POST", body: "é".repeat(512 * 1024 + 1) }],
      ["https://a.example/", { method: "POST", body: new Uint8Array(2) }],
      [42, undefined],
    ] as const) {
      await expect(h.cf.fetch(url, init)).rejects.toMatchObject({ code: "invalid" });
    }
    expect(h.sent("cf:fetch")).toHaveLength(0);
    const lone = load();
    lone.ready({ thread: null });
    await expect(lone.cf.fetch("https://a.example/")).rejects.toMatchObject({ code: "unavailable" });
    expect(lone.sent("cf:fetch")).toHaveLength(0);
  });

  it("rejects with the app's error, and gives up (cf:cancel) a while after its own timeout", async () => {
    vi.useFakeTimers();
    const h = load();
    h.ready();
    const failed = h.cf.fetch("https://a.example/1");
    const silent = h.cf.fetch("https://a.example/2", { timeout: 1000 });
    const check = expect(silent).rejects.toMatchObject({ code: "timeout", message: "cf.fetch a.example did not answer in 1 s" });
    await vi.advanceTimersByTimeAsync(0);
    const [one, two] = h.sent("cf:fetch");
    h.send({ type: "cf:result", id: one?.id, ok: false, error: { code: "failed", message: "GET a.example failed: no such host" } });
    await expect(failed).rejects.toMatchObject({ code: "failed", message: "GET a.example failed: no such host" });
    // The app's own timeout answers first; the page's clock is the backstop.
    await vi.advanceTimersByTimeAsync(1001);
    expect(h.sent("cf:cancel")).toEqual([]);
    await vi.advanceTimersByTimeAsync(5000);
    await check;
    expect(h.sent("cf:cancel")).toEqual([expect.objectContaining({ id: two?.id })]);
  });

  it("counts fetches with runs against the 32 at the app", async () => {
    vi.useFakeTimers();
    const h = load();
    h.ready();
    for (let i = 0; i < 32; i++) void h.cf.run("thread.get", { n: String(i) }, { timeout: 0 });
    const f = h.cf.fetch("https://a.example/");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.sent("cf:fetch")).toHaveLength(0);
    h.send({ type: "cf:result", id: h.sent("cf:run")[0]?.id, ok: true, result: { text: "" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.sent("cf:fetch")).toHaveLength(1);
    h.send({ type: "cf:result", id: h.sent("cf:fetch")[0]?.id, ok: true, result: { status: 200, body: "ok" } });
    await expect(f).resolves.toMatchObject({ status: 200, ok: true });
  });

  it("refuses a call or a stored value past 256 KiB without sending it", async () => {
    const h = load();
    h.ready();
    await h.cf.ready;
    const big = "x".repeat(256 * 1024);
    await expect(h.cf.run("thread.get", { body: big })).rejects.toMatchObject({ code: "invalid", message: /too large: 256 KiB of text at most, all together \(base64/ });
    await expect(h.cf.storage().set("k", big)).rejects.toMatchObject({ code: "invalid", message: /too large/ });
    expect(h.cf.storage().get("k")).toBeNull();
    expect(h.sent("cf:run")).toEqual([]);
    expect(h.sent("cf:store")).toEqual([]);
  });

  it("counts a call as the app does (type and id too), so what it sends the app hears", async () => {
    const h = load();
    h.ready();
    await h.cf.ready;
    const max = BRIDGE_LIMITS.messageChars;
    await expect(h.cf.run("thread.get", { body: "x".repeat(max - "thread.getbody".length) })).rejects.toMatchObject({ code: "invalid", message: /too large/ });
    await expect(h.cf.storage().set("k", "x".repeat(max - 10))).rejects.toMatchObject({ code: "invalid", message: /too large/ });
    expect(h.sent("cf:run")).toEqual([]);
    expect(h.sent("cf:store")).toEqual([]);
    void h.cf.run("thread.get", { body: "x".repeat(max - 64) });
    void h.cf.storage().set("k", "x".repeat(max - 64));
    await flush();
    expect(h.sent("cf:run").map(parsePageMessage)).toEqual([expect.objectContaining({ kind: "run" })]);
    expect(h.sent("cf:store").map(parsePageMessage)).toEqual([expect.objectContaining({ kind: "store" })]);
  });

  it("applies cf:theme, tells onTheme, and acks it", () => {
    const h = load({ stylesheet: true });
    const seen: unknown[] = [];
    h.cf.onTheme((t) => seen.push(t));
    h.send({ type: "cf:theme", id: "github-light", scheme: "light", vars: { "--cf-text": "#000" } });
    expect(seen).toEqual([{ id: "github-light", scheme: "light", vars: { "--cf-text": "#000" } }]);
    expect(h.rootStyle).toEqual({ "--cf-text": "#000", "color-scheme": "light" });
    expect(h.sent("cf:theme:ack")).toEqual([{ type: "cf:theme:ack", cf: 1, nonce: N }]);
  });

  it("leaves color-scheme alone on a page without the stylesheet", () => {
    const h = load();
    h.send({ type: "cf:theme", id: "github-light", scheme: "light", vars: { "--cf-text": "#000" } });
    expect(h.rootStyle).toEqual({ "--cf-text": "#000" });
  });

  it("posts its body's height when it changes, and on demand", async () => {
    const h = load();
    for (const cb of h.observed) cb();
    await flush();
    expect(h.sent("cf:resize")).toEqual([{ type: "cf:resize", cf: 1, nonce: N, height: 136 }]);
    for (const cb of h.observed) cb();
    await flush();
    expect(h.sent("cf:resize")).toHaveLength(1); // the same height is not posted again
    h.cf.resize(300.2);
    expect(h.sent("cf:resize").at(-1)).toEqual({ type: "cf:resize", cf: 1, nonce: N, height: 301 });
  });

  it("reads storage from cf:ready and writes it through to the app, under a prefix", async () => {
    const h = load();
    expect(() => h.cf.storage()).toThrow(/await cf.ready/);
    h.ready({ storage: { "todo:items": "[1,2]", visits: "4", odd: "not json" } });
    await h.cf.ready;
    const s = h.cf.storage("todo");
    expect(s.get("items")).toEqual([1, 2]);
    expect(h.cf.storage().get("visits")).toBe(4);
    expect(h.cf.storage().get("odd")).toBe("not json");
    expect(s.get("missing")).toBeNull();
    const done = s.set("items", [1, 2, 3]);
    expect(s.get("items")).toEqual([1, 2, 3]);
    const [w] = h.sent("cf:store");
    expect(w).toEqual({ type: "cf:store", cf: 1, nonce: N, id: w?.id, key: "todo:items", value: "[1,2,3]" });
    h.send({ type: "cf:result", id: w?.id, ok: true, result: { text: "" } });
    await expect(done).resolves.toBeUndefined();
    expect(s.keys()).toEqual(["items"]);
    void s.clear();
    expect(h.sent("cf:store").at(-1)).toMatchObject({ key: "todo:items", value: null });
    expect(s.keys()).toEqual([]);
    expect(h.cf.storage().keys().sort()).toEqual(["odd", "visits"]);
    // Raw localStorage is the page's own, untouched.
    expect(h.store.size).toBe(0);
  });

  it("takes another frame's writes, but not over its own still on the way, and puts back a refused one", async () => {
    const h = load();
    h.ready({ storage: { a: "1", b: "2" } });
    await h.cf.ready;
    const s = h.cf.storage();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const refused = s.set("a", "x".repeat(10));
    h.send({ type: "cf:storage", values: { a: "9", c: "3" } });
    expect(s.get("a")).toBe("xxxxxxxxxx");
    expect(s.get("b")).toBeNull();
    expect(s.get("c")).toBe(3);
    const [w] = h.sent("cf:store");
    h.send({ type: "cf:result", id: w?.id, ok: false, error: { code: "invalid", message: "page storage is full (256 KiB per thread)" } });
    await expect(refused).rejects.toMatchObject({ code: "invalid", message: /full/ });
    expect(error).toHaveBeenCalledWith("cf.storage: page storage is full (256 KiB per thread)");
    error.mockRestore();
    h.send({ type: "cf:storage", values: { a: "1", c: "3" } });
    expect(s.get("a")).toBe(1);
  });
});

describe("bridge.js: a refused write", () => {
  it("leaves no refused key behind at once, so keys() and clear() right after it work", async () => {
    const h = load();
    h.ready({ storage: { a: "1" } });
    await h.cf.ready;
    const s = h.cf.storage("p");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const long = "k".repeat(1025);
    const refused = s.set(long, 1);
    const changed = h.cf.storage().set("a", 2);
    expect(s.keys()).toEqual([long]);
    const [w, v] = h.sent("cf:store");
    for (const m of [w, v]) h.send({ type: "cf:result", id: m?.id, ok: false, error: { code: "invalid", message: "keys are at most 1024 bytes" } });
    await expect(refused).rejects.toMatchObject({ code: "invalid" });
    await expect(changed).rejects.toMatchObject({ code: "invalid" });
    error.mockRestore();
    expect(s.keys()).toEqual([]);
    expect(h.cf.storage().get("a")).toBe(1);
  });

  it("keeps a later write of the same key still on the way", async () => {
    const h = load();
    h.ready({ storage: {} });
    await h.cf.ready;
    const s = h.cf.storage();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const first = s.set("k", 1);
    void s.set("k", 2);
    const [w] = h.sent("cf:store");
    h.send({ type: "cf:result", id: w?.id, ok: false, error: { code: "invalid", message: "full" } });
    await expect(first).rejects.toMatchObject({ code: "invalid" });
    error.mockRestore();
    expect(s.get("k")).toBe(2);
  });
});

describe("bridge.js: cf.storage(prefix).onChange (docs/notes/page-storage-change-event.md)", () => {
  async function storing(values: Record<string, string>, ready: Record<string, unknown> = {}) {
    const h = load();
    h.ready({ storage: values, ...ready });
    await h.cf.ready;
    return h;
  }

  it("calls fn once now with every key of its prefix, as cf.on calls with the value now", async () => {
    const h = await storing({ "board:n": "1", "board:cards": "[]", other: "2" });
    const fn = vi.fn();
    h.cf.storage("board").onChange(fn);
    expect(fn).not.toHaveBeenCalled(); // a microtask later: after onChange returned its unsubscribe
    await flush();
    expect(fn).toHaveBeenCalledTimes(1);
    expect([...((fn.mock.calls[0]?.[0] as string[] | undefined) ?? [])].sort()).toEqual(["cards", "n"]);
    const empty = vi.fn();
    h.cf.storage("none").onChange(empty);
    await flush();
    expect(empty).toHaveBeenCalledWith([]);
  });

  it("tells fn the keys of its prefix another copy set or removed, after the storage holds them", async () => {
    const h = await storing({ "board:n": "1", "board:gone": "true", other: "2" });
    const s = h.cf.storage("board");
    const seen: [string[], unknown][] = [];
    s.onChange((keys) => seen.push([keys.sort(), s.get("n")]));
    await flush();
    seen.length = 0;
    h.send({ type: "cf:storage", values: { "board:n": "2", "board:new": "1", other: "3" } });
    expect(seen).toEqual([[["gone", "n", "new"], 2]]);
  });

  it("hears only its prefix, and the whole storage without one", async () => {
    const h = await storing({ "board:n": "1", "todo:n": "1" });
    const board = vi.fn();
    const all = vi.fn();
    h.cf.storage("board").onChange(board);
    h.cf.storage().onChange(all);
    await flush();
    board.mockClear();
    all.mockClear();
    h.send({ type: "cf:storage", values: { "board:n": "1", "todo:n": "2" } });
    expect(board).not.toHaveBeenCalled();
    expect(all).toHaveBeenCalledWith(["todo:n"]);
  });

  it("is never called for the page's own write, nor for the app's map after it", async () => {
    const h = await storing({ "c:n": "1" });
    const s = h.cf.storage("c");
    const fn = vi.fn();
    s.onChange(fn);
    await flush();
    fn.mockClear();
    const w = s.set("n", 2);
    // Another copy's map that still has the old value, while the write is on its way.
    h.send({ type: "cf:storage", values: { "c:n": "1" } });
    const [m] = h.sent("cf:store");
    h.send({ type: "cf:result", id: m?.id, ok: true });
    await w;
    // The app's map after the write (this window's or the daemon's news): the same value.
    h.send({ type: "cf:storage", values: { "c:n": "2" } });
    expect(fn).not.toHaveBeenCalled();
    expect(s.get("n")).toBe(2);
  });

  it("announces a refused write's value put back, at once and not again with the app's map", async () => {
    const h = await storing({ "c:n": "1" });
    const s = h.cf.storage("c");
    const fn = vi.fn();
    s.onChange(fn);
    await flush();
    fn.mockClear();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const refused = s.set("n", "x".repeat(10));
    expect(fn).not.toHaveBeenCalled();
    const [m] = h.sent("cf:store");
    h.send({ type: "cf:result", id: m?.id, ok: false, error: { code: "invalid", message: "page storage is full" } });
    await expect(refused).rejects.toMatchObject({ code: "invalid" });
    error.mockRestore();
    expect(fn).toHaveBeenCalledWith(["n"]);
    expect(s.get("n")).toBe(1);
    h.send({ type: "cf:storage", values: { "c:n": "1" } });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("stops after the unsubscribe it returned, even before its first call", async () => {
    const h = await storing({ "c:n": "1" });
    const fn = vi.fn();
    const stop = h.cf.storage("c").onChange(fn);
    stop();
    await flush();
    h.send({ type: "cf:storage", values: { "c:n": "2" } });
    expect(fn).not.toHaveBeenCalled();
  });

  it("keeps calling the others when one throws, and needs a function", async () => {
    const h = await storing({});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const fn = vi.fn();
    h.cf.storage().onChange((keys) => {
      if (keys.length > 0) throw new Error("boom");
    });
    h.cf.storage().onChange(fn);
    await flush();
    h.send({ type: "cf:storage", values: { k: "1" } });
    expect(fn).toHaveBeenLastCalledWith(["k"]);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
    expect(() => h.cf.storage().onChange(null as unknown as () => void)).toThrow(/a function/);
  });

  it("an app that never sends cf:storage: fn is called once, then never", async () => {
    const h = await storing({ "c:n": "1" });
    const fn = vi.fn();
    const s = h.cf.storage("c");
    s.onChange(fn);
    await flush();
    const w = s.set("n", 2);
    const [m] = h.sent("cf:store");
    h.send({ type: "cf:result", id: m?.id, ok: true });
    await w;
    await flush();
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe("bridge.js: a page no thread owns (docs/notes/page-ownership-gui.md)", () => {
  it("allowed: storage and fetch work with cf.thread null", async () => {
    const h = load();
    h.ready({ thread: null, storage: { visits: "2" }, can: { storage: true, fetch: true }, refusal: "" });
    await h.cf.ready;
    expect(h.cf.thread).toBeNull();
    expect(h.cf.storage().get("visits")).toBe(2);
    void h.cf.storage().set("visits", 3);
    expect(h.sent("cf:store")).toHaveLength(1);
    void h.cf.fetch("https://a.example/x");
    await flush();
    expect(h.sent("cf:fetch")).toHaveLength(1);
  });

  it("refused: storage and fetch say why, and never that the page should await cf.ready", async () => {
    const why = "this page is not trusted to use Code Foundry";
    const h = load();
    h.ready({ thread: null, readOnly: [], storage: {}, can: { storage: false, fetch: false }, refusal: why });
    await h.cf.ready;
    expect(() => h.cf.storage()).toThrow(`cf.storage: ${why}`);
    await expect(h.cf.fetch("https://a.example/")).rejects.toMatchObject({ code: "unavailable", message: `cf.fetch: ${why}` });
    expect(h.sent("cf:fetch")).toHaveLength(0);
  });

  it("refused: a run goes to the app, which says the page is not trusted, never that it needs a click", async () => {
    const why = "this page is not trusted to use Code Foundry";
    const h = load();
    h.ready({ thread: null, readOnly: [], verbs: [], storage: {}, can: { storage: false, fetch: false }, refusal: why });
    await h.cf.ready;
    const p = h.cf.run("thread.list");
    await flush();
    const [run] = h.sent("cf:run");
    expect(run?.verb).toBe("thread.list");
    h.send({ type: "cf:result", id: run?.id, ok: false, error: { code: "unavailable", message: why } });
    await expect(p).rejects.toMatchObject({ code: "unavailable", message: why });
  });

  it("an app from before `can`: storage and fetch only with a thread, refused as not shown in one", async () => {
    const h = load();
    h.ready({ thread: null });
    await h.cf.ready;
    expect(() => h.cf.storage()).toThrow("cf.storage: this page is not shown in a thread");
    const t = load();
    t.ready();
    await t.cf.ready;
    expect(() => t.cf.storage()).not.toThrow();
  });

  it("cf.ready gives up after 10 s", async () => {
    vi.useFakeTimers();
    const h = load();
    const check = expect(h.cf.ready).rejects.toMatchObject({ code: "unavailable", message: "Code Foundry did not answer this page" });
    await vi.advanceTimersByTimeAsync(10_001);
    await check;
  });
});

describe("bridge.js: cf.read and cf.watch", () => {
  /** A page the app has told of its reads. */
  const open = (ready: Record<string, unknown> = {}) => {
    const h = load();
    h.ready({ can: { storage: true, fetch: true, read: true }, refusal: "", ...ready });
    return { ...h, answer: (m: Msg | undefined, result: unknown) => {
      h.send({ type: "cf:resource", cf: 1, nonce: N, id: m?.id, result });
    } };
  };
  const ok = (data: unknown) => ({ ok: true, data });

  it("tells the app once that the page looks for a part of a result where it was", async () => {
    const h = load();
    h.ready({ can: { read: true }, moved: { "pr.detail": ["detail.pullRequest", "detail.checks"] } });
    const seen: { data: { detail: Record<string, unknown> } }[] = [];
    h.cf.watch("pr.detail", {}, (r: typeof seen[number]) => { seen.push(r); });
    const read = h.cf.read("pr.detail") as Promise<typeof seen[number]>;
    const values = h.cf.read("thread.get") as Promise<typeof seen[number]>;
    await flush();
    const value = () => ok({ detail: { summary: { title: "Fix" }, body: "" } });
    for (const m of [...h.sent("cf:watch"), ...h.sent("cf:read")]) h.send({ type: "cf:resource", cf: 1, nonce: N, id: m.id, result: value() });
    const [watched, answer, other] = [seen[0], await read, await values].map((r) => r?.data.detail ?? {});
    // Nothing that goes through what is there comes across it.
    for (const detail of [watched, answer]) expect(JSON.stringify([detail, { ...detail }, Object.keys(detail ?? {})])).not.toContain("pullRequest");
    expect(other?.pullRequest).toBeUndefined();
    expect(h.sent("cf:removed")).toEqual([]);
    for (const detail of [watched, answer, watched]) expect(detail?.pullRequest).toBeUndefined();
    expect(h.sent("cf:removed")).toEqual([{ type: "cf:removed", cf: 1, nonce: N, source: "pr.detail", field: "detail.pullRequest" }]);
  });

  it("reads through the app once it said hello, and gives its answer, a failure too", async () => {
    const h = load();
    const read = h.cf.read("pr.detail", { repo: "o/r", number: 7, gone: undefined }, { select: ["number", "title"] });
    await flush();
    expect(h.sent("cf:read")).toEqual([]);
    h.ready({ can: { read: true } });
    await flush();
    const [m] = h.sent("cf:read");
    expect(m).toMatchObject({ name: "pr.detail", args: { repo: "o/r", number: 7 }, select: ["number", "title"], nonce: N });
    expect(m?.args).not.toHaveProperty("gone");
    h.send({ type: "cf:resource", cf: 1, nonce: N, id: m?.id, result: ok({ number: 7, title: "Fix" }) });
    await expect(read).resolves.toEqual(ok({ number: 7, title: "Fix" }));

    const other = h.cf.read("pr.detail");
    await flush();
    const last = h.sent("cf:read").at(-1);
    expect(last).toMatchObject({ args: {} });
    // No selection is no field at all, as a page from before it.
    expect(last).not.toHaveProperty("select");
    const gone = { ok: false, code: "not-found", error: "no such pull request" };
    h.send({ type: "cf:resource", cf: 1, nonce: N, id: last?.id, result: gone });
    await expect(other).resolves.toEqual(gone);
  });

  it.each<[string, unknown[], string]>([
    ["no name", [undefined], "the name of a resource"],
    ["args that are a list", ["pr.detail", []], "args must be an object"],
    ["args over 8 KiB", ["pr.detail", { repo: "é".repeat(4100) }], "exceed 8 KiB"],
    ["args that are not JSON", ["pr.detail", { n: 1n }], "not JSON"],
    ["a select that is no list of paths", ["pr.detail", {}, { select: "title" }], "select is a list of paths"],
  ])("answers %s as invalid without asking the app, for a read and a watch", async (_name, [name, args, options], error) => {
    const h = open();
    const want = { ok: false, code: "invalid", error: expect.stringContaining(error) as unknown };
    await expect(h.cf.read(name, args, options)).resolves.toEqual(want);
    const heard = vi.fn();
    h.cf.watch(name, args, heard, options);
    expect(heard).not.toHaveBeenCalled();
    await flush();
    expect(heard.mock.calls).toEqual([[want]]);
    expect([...h.sent("cf:read"), ...h.sent("cf:watch")]).toEqual([]);
  });

  it("gives up on a read when its signal aborts or the app does not answer, telling the app", async () => {
    const h = open();
    const gone = new AbortController();
    const read = h.cf.read("pr.dashboard", {}, { signal: gone.signal });
    await flush();
    gone.abort();
    await expect(read).resolves.toMatchObject({ ok: false, reason: "cancelled" });
    expect(h.sent("cf:cancel").map((m) => m.id)).toEqual(h.sent("cf:read").map((m) => m.id));
    // Aborted before it began, with the signal alone as the options.
    await expect(h.cf.read("pr.dashboard", {}, gone.signal)).resolves.toMatchObject({ ok: false, reason: "cancelled" });
    expect(h.sent("cf:read")).toHaveLength(1);

    vi.useFakeTimers();
    const slow = h.cf.read("pr.dashboard");
    await vi.advanceTimersByTimeAsync(16_000);
    await expect(slow).resolves.toMatchObject({ ok: false, code: "unavailable", reason: "timeout" });
    expect(h.sent("cf:cancel")).toHaveLength(2);
  });

  it("keeps 8 reads at the app, the rest waiting for a place", async () => {
    const h = open();
    const reads = Array.from({ length: 10 }, (_, number) => h.cf.read("pr.detail", { number }));
    await flush();
    expect(h.sent("cf:read")).toHaveLength(8);
    h.answer(h.sent("cf:read")[0], ok(0));
    await reads[0];
    expect(h.sent("cf:read")).toHaveLength(9);
    expect(h.sent("cf:read").at(-1)).toMatchObject({ args: { number: 8 } });
  });

  it("shares one watch at the app between the parts of a page that ask for the same", async () => {
    const h = open();
    const [a, b, c] = [vi.fn(), vi.fn(), vi.fn()];
    const stopA = h.cf.watch("pr.detail", { repo: "o/r", number: 7 }, a, { select: ["title", "number"] });
    const stopB = h.cf.watch("pr.detail", { number: 7, repo: "o/r" }, b, { select: ["number", "title", "number"] });
    await flush();
    expect(h.sent("cf:watch")).toHaveLength(1);
    h.answer(h.sent("cf:watch")[0], ok({ title: "One" }));
    h.answer(h.sent("cf:watch")[0], ok({ title: "Two" }));
    expect(a.mock.calls).toEqual([[ok({ title: "One" })], [ok({ title: "Two" })]]);
    expect(b.mock.calls).toEqual(a.mock.calls);

    // One that comes later has the latest value, and not before watch returned.
    const stopC = h.cf.watch("pr.detail", { repo: "o/r", number: 7 }, c, { select: ["number", "title"] });
    expect(c).not.toHaveBeenCalled();
    await flush();
    expect(c.mock.calls).toEqual([[ok({ title: "Two" })]]);

    stopA();
    stopA();
    stopB();
    h.answer(h.sent("cf:watch")[0], ok({ title: "Three" }));
    expect([a, b, c].map((fn) => fn.mock.calls.length)).toEqual([2, 2, 2]);
    expect(h.sent("cf:unwatch")).toEqual([]);
    // One that comes back in the same task, as React's StrictMode does, keeps the watch.
    stopC();
    const stopD = h.cf.watch("pr.detail", { repo: "o/r", number: 7 }, c, { select: ["number", "title"] });
    await flush();
    expect(h.sent("cf:unwatch")).toEqual([]);
    stopD();
    await flush();
    expect(h.sent("cf:unwatch").map((m) => m.id)).toEqual([h.sent("cf:watch")[0]?.id]);
  });

  it("asks apart for other fields, and once for none and an empty list, which are the whole value", async () => {
    const h = open();
    const none = () => {};
    h.cf.watch("pr.dashboard", {}, none);
    h.cf.watch("pr.dashboard", undefined, none, { select: [] });
    h.cf.watch("pr.dashboard", {}, none, { select: ["polledAt"] });
    h.cf.watch("pr.dashboard", { projects: true }, none);
    await flush();
    expect(h.sent("cf:watch").map((m) => [m.args, m.select])).toEqual([[{}, undefined], [{}, ["polledAt"]], [{ projects: true }, undefined]]);
  });

  it("starts a failed watch again for the next that asks, and the first hears it too", async () => {
    const h = open();
    const [a, b] = [vi.fn(), vi.fn()];
    h.cf.watch("git.changes", {}, a);
    await flush();
    const [first] = h.sent("cf:watch");
    const failed = { ok: false, code: "unavailable", error: "gone" };
    h.answer(first, failed);
    h.cf.watch("git.changes", {}, b);
    await flush();
    expect(h.sent("cf:unwatch").map((m) => m.id)).toEqual([first?.id]);
    expect(b).not.toHaveBeenCalled();
    h.answer(h.sent("cf:watch")[1], ok({}));
    expect(a.mock.calls).toEqual([[failed], [ok({})]]);
    expect(b.mock.calls).toEqual([[ok({})]]);
  });

  it("has every value of a message in place before it tells of one, and keeps an equal one the same object", async () => {
    const h = open();
    const latest: Record<string, unknown> = {};
    const seen: unknown[] = [];
    const follow = (name: string, select: string[]) => h.cf.watch("pr.detail", {}, (r: Result) => {
      latest[name] = r;
      h.cf.watch("pr.detail", {}, (now: unknown) => { seen.push([name, now]); }, { select: ["title"] });
    }, { select });
    follow("state", ["state"]);
    h.cf.watch("pr.detail", {}, (r: Result) => { latest.title = r; }, { select: ["title"] });
    await flush();
    const [state, title] = h.sent("cf:watch").map((m) => m.id);
    const say = (text: string) => { h.send({ type: "cf:resource", cf: 1, nonce: N, values: [{ id: state, result: ok({ state: text }) }, { id: title, result: ok({ title: text }) }] }); };
    say("one");
    // Who joins from within the first one's callback gets the new title, and the old one never.
    await flush();
    expect(seen).toEqual([["state", ok({ title: "one" })]]);
    const before = latest.title as { data: unknown };
    say("one");
    expect(latest.title).not.toBe(before);
    expect((latest.title as { data: unknown }).data).toBe(before.data);
  });

  it("gives the last value with a failure until that is cleared or the watch is over, also to one that joins", async () => {
    const h = open();
    const [a, b] = [vi.fn(), vi.fn()];
    h.cf.watch("git.changes", {}, a);
    await flush();
    const say = (result: object, more: object = {}) => {
      h.send({ type: "cf:resource", cf: 1, nonce: N, values: [{ id: h.sent("cf:watch").at(-1)?.id, result, ...more }] });
      return a.mock.calls.at(-1)?.[0] as { data?: unknown };
    };
    const offline = { ok: false, code: "unavailable", error: "offline" };
    const value = { revision: "1" };
    const { data } = say(ok(value));
    // From the daemon, and from the app while the daemon is away.
    for (const failure of [{ ...offline, data: { ...value } }, { ...offline }]) {
      const heard = say(failure);
      expect(heard).toEqual({ ...offline, data: value });
      expect(heard.data).toBe(data);
    }
    h.cf.watch("git.changes", {}, b);
    await flush();
    expect(b.mock.calls).toEqual([[{ ...offline, data: value }]]);
    expect(say({ ...offline }, { cleared: true })).toEqual(offline);
    expect(say({ ...offline })).toEqual(offline);
    expect(say(ok(value))).toEqual(ok(value));
    expect(say({ ok: false, error: "untrusted", revoked: true }, { ended: true })).toEqual({ ok: false, error: "untrusted", revoked: true });
  });

  it("asks again only for a watch that the app says is over", async () => {
    const h = open();
    const failed = { ok: false, code: "unavailable", error: "offline" };
    const [a, b, c] = [vi.fn(), vi.fn(), vi.fn()];
    h.cf.watch("git.changes", {}, a);
    await flush();
    const say = (ended: boolean) => { h.send({ type: "cf:resource", cf: 1, nonce: N, values: [{ id: h.sent("cf:watch").at(-1)?.id, result: failed, ...(ended && { ended }) }] }); };
    say(false);
    h.cf.watch("git.changes", {}, b);
    await flush();
    expect(b.mock.calls).toEqual([[failed]]);
    expect(h.sent("cf:watch")).toHaveLength(1);
    say(true);
    h.cf.watch("git.changes", {}, c);
    await flush();
    expect(h.sent("cf:watch")).toHaveLength(2);
    expect(c).not.toHaveBeenCalled();
  });

  it("takes a thousand different watches, and another once one stopped", async () => {
    const h = open();
    const stops = Array.from({ length: 1000 }, (_, number) => h.cf.watch("pr.detail", { number }, () => {}));
    const extra = vi.fn();
    h.cf.watch("pr.detail", { number: 1000 }, extra);
    await flush();
    expect(extra.mock.calls).toEqual([[{ ok: false, code: "too-many", error: expect.stringContaining("1000 watches") as unknown }]]);
    expect(h.sent("cf:watch")).toHaveLength(1000);
    stops[0]?.();
    h.cf.watch("pr.detail", { number: 1000 }, extra);
    await flush();
    expect(extra).toHaveBeenCalledOnce();
    expect(h.sent("cf:watch")).toHaveLength(1001);
  });

  it("lets the others hear when one listener throws, and needs a function", async () => {
    const h = open();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const heard = vi.fn();
    h.cf.watch("pr.viewer", {}, () => {
      throw new Error("mine");
    });
    h.cf.watch("pr.viewer", {}, heard);
    await flush();
    h.answer(h.sent("cf:watch")[0], ok({ login: "me" }));
    expect(heard).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
    expect(() => h.cf.watch("pr.viewer", {}, undefined)).toThrow(expect.objectContaining({ code: "invalid" }));
  });

  it("outside the app, and in an app from before them, says why there is nothing", async () => {
    const out = load({ embedded: false });
    await expect(out.cf.read("pr.viewer")).resolves.toMatchObject({ ok: false, code: "unavailable" });
    const h = open({ can: { storage: true, fetch: true } });
    const heard = vi.fn();
    h.cf.watch("pr.viewer", {}, heard);
    await flush();
    const old = { ok: false, code: "unavailable", error: expect.stringContaining("restart the app") as unknown };
    expect(heard.mock.calls).toEqual([[old]]);
    await expect(h.cf.read("pr.viewer")).resolves.toEqual(old);
    expect([...h.sent("cf:read"), ...h.sent("cf:watch")]).toEqual([]);
  });
});

describe("bridge.js: a page's own next document", () => {
  const PAGE = `http://127.0.0.1:9246/preview/g1/docs/page.html?cf-nonce=${N}`;

  /** A fake Navigation API: the script's navigate listener, and a navigate event it can cancel. */
  function navigation() {
    const fns: ((e: unknown) => void)[] = [];
    const navigate = (url: string, over: Record<string, unknown> = {}) => {
      const e = { cancelable: true, navigationType: "push", destination: { url, sameDocument: false }, formData: null, downloadRequest: null, prevented: false, preventDefault: () => (e.prevented = true), ...over };
      for (const fn of fns) fn(e);
      return e.prevented;
    };
    return { api: { addEventListener: (t: string, fn: (e: unknown) => void) => t === "navigate" && fns.push(fn) }, navigate, fns };
  }

  it("sends a navigation to another file under its grant on with the frame's nonce in its query, its fragment left alone", () => {
    const n = navigation();
    const h = load({ url: PAGE, navigation: n.api });
    expect(n.navigate("http://127.0.0.1:9246/preview/g1/docs/detail.html")).toBe(true);
    expect(n.navigate("http://127.0.0.1:9246/preview/g1/other/rows.html?x=1#top", { navigationType: "replace" })).toBe(true);
    expect(h.went).toEqual([`assign http://127.0.0.1:9246/preview/g1/docs/detail.html?cf-nonce=${N}`, `replace http://127.0.0.1:9246/preview/g1/other/rows.html?x=1&cf-nonce=${N}#top`]);
  });

  it.each([
    ["another grant", "http://127.0.0.1:9246/preview/g2/docs/page.html", {}],
    ["another site", "https://example.com/preview/g1/docs/page.html", {}],
    ["another port", "http://127.0.0.1:9999/preview/g1/docs/page.html", {}],
    ["outside the previews", "http://127.0.0.1:9246/cf/theme.json", {}],
    ["a URL with a nonce already", `http://127.0.0.1:9246/preview/g1/docs/detail.html?cf-nonce=${N}`, {}],
    ["the same document", "http://127.0.0.1:9246/preview/g1/docs/page.html#part", { destination: { url: "http://127.0.0.1:9246/preview/g1/docs/page.html#part", sameDocument: true } }],
    ["a form's POST", "http://127.0.0.1:9246/preview/g1/docs/detail.html", { formData: {} }],
    ["a download", "http://127.0.0.1:9246/preview/g1/docs/rows.csv", { downloadRequest: "rows.csv" }],
    ["a reload", "http://127.0.0.1:9246/preview/g1/docs/page.html", { navigationType: "reload" }],
    ["a step back", "http://127.0.0.1:9246/preview/g1/docs/detail.html", { navigationType: "traverse" }],
    ["one it may not cancel", "http://127.0.0.1:9246/preview/g1/docs/detail.html", { cancelable: false }],
  ])("lets a navigation go as it is: %s", (_name, url, over) => {
    const n = navigation();
    const h = load({ url: PAGE, navigation: n.api });
    expect(n.navigate(url, over)).toBe(false);
    expect(h.went).toEqual([]);
  });

  it("on its grant's own host, carries the nonce in the query to any file at that origin, and nowhere else", () => {
    const G = "0123456789abcdef0123456789abcdef";
    const own = `http://${G}.localhost:9246`;
    const n = navigation();
    const h = load({ url: `${own}/dist/index.html?cf-nonce=${N}#/about`, navigation: n.api });
    expect(h.posted[0]?.m).toEqual({ type: "cf:hello", cf: 1, nonce: N });
    expect(n.navigate(`${own}/about.html#team`)).toBe(true);
    expect(n.navigate(`${own}/assets/`)).toBe(true);
    expect(n.navigate(`http://fedcba9876543210fedcba9876543210.localhost:9246/about.html`)).toBe(false);
    expect(n.navigate("http://127.0.0.1:9246/preview/g1/about.html")).toBe(false);
    expect(n.navigate(`${own}/about.html?cf-nonce=${N}`)).toBe(false);
    expect(h.went).toEqual([`assign ${own}/about.html?cf-nonce=${N}#team`, `assign ${own}/assets/?cf-nonce=${N}`]);
  });

  it("on its grant's own host without the Navigation API, follows a plain click to another file of its own with the nonce", () => {
    const G = "0123456789abcdef0123456789abcdef";
    const own = `http://${G}.localhost:9246`;
    const h = load({ url: `${own}/index.html?cf-nonce=${N}` });
    const e = click(`${own}/sub/page.html?x=1#top`);
    h.fire("click", e);
    expect(e.prevented).toBe(true);
    expect(h.went).toEqual([`assign ${own}/sub/page.html?x=1&cf-nonce=${N}#top`]);
  });

  it("on its grant's own host, has no bridge from a nonce in the fragment, as the app once put it", async () => {
    const n = navigation();
    const h = load({ url: `http://0123456789abcdef0123456789abcdef.localhost:9246/index.html#cf=${N}`, navigation: n.api });
    expect(n.fns).toHaveLength(0);
    await expect(h.cf.ready).rejects.toMatchObject({ code: "unavailable" });
  });

  it.each([
    ["no nonce", "http://127.0.0.1:9246/preview/g1/docs/page.html"],
    ["no grant", `http://127.0.0.1:9246/page.html?cf-nonce=${N}`],
  ])("carries nothing from a page with %s", (_name, url) => {
    const n = navigation();
    load({ url, navigation: n.api });
    expect(n.fns).toHaveLength(0);
  });

  /** A click on a link to href, as WebKit without the Navigation API dispatches it. */
  function click(href: string, attrs: Record<string, string> = {}, over: Record<string, unknown> = {}) {
    const a = { href: new URL(href, PAGE).href, hasAttribute: (k: string) => k in attrs, getAttribute: (k: string) => attrs[k] ?? null };
    const target = { closest: (sel: string) => (sel.includes("a[href]") ? a : null) };
    const e = { target, button: 0, isTrusted: true, defaultPrevented: false, prevented: false, preventDefault: () => (e.prevented = true), ...over };
    return e;
  }

  it("in an opaque frame (a page no thread owns), whose navigate events never come, follows a click on a link with the nonce", () => {
    const n = navigation();
    const h = load({ url: PAGE, navigation: n.api, origin: "null" });
    expect(n.fns).toHaveLength(0);
    const e = click("detail.html");
    h.fire("click", e);
    expect(e.prevented).toBe(true);
    expect(h.went).toEqual([`assign http://127.0.0.1:9246/preview/g1/docs/detail.html?cf-nonce=${N}`]);
  });

  it("without the Navigation API, follows a plain click on a link to another file of its own with the nonce", () => {
    const h = load({ url: PAGE });
    const e = click("detail.html#rows");
    h.fire("click", e);
    expect(e.prevented).toBe(true);
    expect(h.went).toEqual([`assign http://127.0.0.1:9246/preview/g1/docs/detail.html?cf-nonce=${N}#rows`]);
  });

  it.each([
    ["another grant", click("/preview/g2/page.html")],
    ["another site", click("https://example.com/")],
    ["a new window", click("detail.html", { target: "_blank" })],
    ["a download", click("rows.csv", { download: "" })],
    ["a click the page took", click("detail.html", {}, { defaultPrevented: true })],
    ["a click with a modifier", click("detail.html", {}, { metaKey: true })],
    ["a middle click", click("detail.html", {}, { button: 1 })],
  ])("without the Navigation API, leaves a click alone: %s", (_name, e) => {
    const h = load({ url: PAGE });
    h.fire("click", e);
    expect(e.prevented).toBe(false);
    expect(h.went).toEqual([]);
  });
});
