import { afterEach, describe, expect, it, vi } from "vitest";
import CALLS from "../../../../internal/bridge/calls.js?raw";
import BRIDGE from "../../../../internal/bridge/bridge.js?raw";
import { BRIDGE_LIMITS, parsePageMessage } from "./bridge";
import { pageOperations } from "@/api/pageOperations";

const SRC = CALLS + BRIDGE;

/*
 * The daemon's page bridge script (internal/bridge/bridge.js, served as /cf/v1/bridge.js),
 * run against a fake window whose parent records what the page posts: the page side of
 * the page↔host contract.
 */

interface Msg {
  type: string;
  cf?: number;
  id?: string;
  [k: string]: unknown;
}

type Result = { ok: true; data: unknown; message?: string } | { ok: false; code: string; error: string; data?: unknown };
type Fetched = { ok: true; data: { status: number; statusText: string; url: string; headers: Record<string, string>; text(): string; json(): unknown } } | { ok: false; code: string; error: string };

interface Cf {
  ready: Promise<unknown>;
  thread: { id: string; name: string } | null;
  theme: { id: string; scheme: string; vars: Record<string, string> } | null;
  run(verb: unknown, args?: unknown, opts?: unknown): Promise<Result>;
  invoke(name: unknown, args?: unknown, opts?: unknown): Promise<Result>;
  onTheme(fn: (t: unknown) => void): () => void;
  resize(height?: number): void;
  fetch(url: unknown, init?: unknown): Promise<Fetched>;
  read(name: unknown, args?: unknown, options?: unknown): Promise<Result>;
  watch(name: unknown, args: unknown, fn: unknown, options?: unknown): () => void;
  storage(prefix?: string): { get(k: string): unknown; set(k: string, v: unknown): Promise<Result>; remove(k: string): Promise<Result>; keys(): string[]; clear(): Promise<Result>; onChange(fn: (keys: string[]) => void): () => void };
}

/** The nonce the fake frame's URL carries (HtmlFrame's `?cf-nonce=<nonce>`). */
const N = "n0nce";

function load(opts: { userActivation?: { isActive: boolean } | null; embedded?: boolean; stylesheet?: boolean; search?: string; hash?: string; url?: string; navigation?: object; origin?: string; outdated?: boolean } = {}) {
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
  // What the daemon puts in front of the script at /cf/bridge.js.
  if (opts.outdated) win.__cfOutdated = true;
  win.__cfCarries = Object.fromEntries([...pageOperations].flatMap(([name, op]) => op.sentLimit ? [[name, op.sentLimit]] : []));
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
      // thread.list is no command of the ready message's, so it goes to the app without a click.
      verbs: ["thread.send", "thread.archive", "thread.pin", "pr.merge"], actions: ["pr.close"], storage: {}, refusal: "",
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
    expect(h.posted[0]).toEqual({ m: { type: "cf:hello", cf: 1, nonce: N, contract: 1 }, origin: "*" });
  });

  it("fills thread, theme and ready from cf:ready", async () => {
    const h = load({ stylesheet: true });
    h.ready();
    await expect(h.cf.ready).resolves.toBe(h.cf);
    expect(h.cf.thread).toEqual({ id: "t-1", name: "Thread one" });
    expect(h.cf.theme).toEqual({ id: "github-dark", scheme: "dark", vars: { "--cf-text": "#fff" } });
    expect(h.rootStyle).toEqual({ "--cf-text": "#fff", "color-scheme": "dark" });
  });

  it("runs a read-only verb without a gesture and gives its result", async () => {
    const h = load();
    h.ready();
    const p = h.cf.run("thread.list", { id: "t-2", json: true, last: 3, skip: undefined, keys: ["a", 1, true], none: [] });
    await flush();
    const [run] = h.sent("cf:run");
    expect(run).toEqual({ type: "cf:run", cf: 1, nonce: N, id: run?.id, verb: "thread.list", args: { id: "t-2", json: "true", last: "3", keys: "a\n1\ntrue", none: "" } });
    h.send({ type: "cf:result", id: run?.id, result: { ok: true, message: "ok", data: {"a":1} } });
    await expect(p).resolves.toEqual({ ok: true, message: "ok", data: { a: 1 } });
  });

  it("goes on after a run once what its listeners draw of the values before it is there", async () => {
    const h = load({ userActivation: { isActive: true } });
    h.ready({ reads: ["pr.list"] });
    const task = (run: () => void) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => { port1.close(); run(); };
      port2.postMessage(null);
    };
    const log: string[] = [];
    // As React does with a setState: one task to draw in, and from there one for the effects.
    h.cf.watch("pr.list", {}, () => { task(() => { log.push("drawn"); task(() => { log.push("effects"); }); }); });
    const done = h.cf.run("thread.pin").then((r) => { log.push(r.ok ? r.message ?? "" : r.error); });
    await flush();
    h.send({ type: "cf:resource", cf: 1, nonce: N, values: [{ id: h.sent("cf:watch")[0]?.id, result: { ok: true, data: {} } }] });
    h.send({ type: "cf:result", id: h.sent("cf:run")[0]?.id, result: { ok: true, message: "pinned", data: null } });
    await done;
    expect(log).toEqual(["drawn", "effects", "pinned"]);
  });

  it("sends yes beside the args only when the page says true, and it stands in for no click", async () => {
    const h = load();
    h.ready();
    await expect(h.cf.run("pr.merge", {}, { yes: true })).resolves.toMatchObject({ ok: false, code: "gesture" });
    h.nav.userActivation = { isActive: true };
    for (const opts of [{ yes: true }, { yes: "true" }, { timeout: 5 }, undefined]) void h.cf.run("pr.merge", { number: 7 }, opts);
    await flush();
    expect(h.sent("cf:run").map((m) => [m.args, "yes" in m, m.yes])).toEqual([[{ number: "7" }, true, true], ...Array.from({ length: 3 }, () => [{ number: "7" }, false, undefined])]);
  });

  it("refuses a mutating verb outside a gesture, and runs it inside one", async () => {
    const h = load();
    h.ready();
    await expect(h.cf.run("thread.send", { error: "hi" })).resolves.toMatchObject({ ok: false, code: "gesture" });
    expect(h.sent("cf:run")).toHaveLength(0);
    h.nav.userActivation = { isActive: true };
    const p = h.cf.run("thread.send", { message: "hi" });
    await flush();
    const [run] = h.sent("cf:run");
    expect(run?.verb).toBe("thread.send");
    h.send({ type: "cf:result", id: run?.id, result: { ok: false, code: "declined", error: "the user said no" } });
    await expect(p).resolves.toMatchObject({ ok: false, code: "declined", error: "the user said no" });
  });

  // A page check hears them; the page's own error is unchanged.
  it("tells the app the calls it refused itself: no click, args it cannot send", async () => {
    const h = load();
    h.ready();
    await expect(h.cf.run("thread.send", { error: "hi" })).resolves.toMatchObject({ ok: false, code: "gesture" });
    await expect(h.cf.run("thread.list", [])).resolves.toMatchObject({ ok: false, code: "invalid" });
    await expect(h.cf.fetch("/relative")).resolves.toMatchObject({ ok: false, code: "invalid" });
    expect(h.sent("cf:refused")).toEqual([
      expect.objectContaining({ cf: 1, nonce: N, call: "thread.send", code: "gesture", message: expect.stringContaining("within 5 s of a click") as unknown }),
      expect.objectContaining({ call: "thread.list", code: "invalid", message: "the arguments of thread.list are an object" }),
      expect.objectContaining({ call: "cf.fetch", code: "invalid" }),
    ]);
  });

  it("says how long a gesture lasts, and what to do, when a call comes too late", async () => {
    const h = load();
    h.ready({ verbs: ["thread.list", "thread.send"] });
    await expect(h.cf.run("thread.send")).resolves.toMatchObject({ ok: false,
      code: "gesture",
      error: "thread.send changes something, so it runs only within 5 s of a click or key press in the page: start it in the handler, before slow awaits",
    });
  });

  it("sends a name that is no command on to the app, which says so, instead of asking for a click", async () => {
    const h = load();
    h.ready({ verbs: ["thread.list", "thread.send"] });
    const p = h.cf.run("thread.lst");
    await flush();
    const [run] = h.sent("cf:run");
    expect(run?.verb).toBe("thread.lst");
    h.send({ type: "cf:result", id: run?.id, result: { ok: false, code: "unavailable", error: 'unknown command "thread.lst"' } });
    await expect(p).resolves.toMatchObject({ ok: false, code: "unavailable" });
    // An app that could not list them: every name not read-only needs the click.
    const none = load();
    none.ready({ verbs: [] });
    await expect(none.cf.run("thread.lst")).resolves.toMatchObject({ ok: false, code: "gesture" });
    expect(none.sent("cf:run")).toHaveLength(0);
  });

  it("decides the gesture when called, not after waiting for cf:ready", async () => {
    const h = load({ userActivation: { isActive: true } });
    const p = h.cf.run("thread.send");
    h.nav.userActivation = { isActive: false };
    h.ready();
    await flush();
    expect(h.sent("cf:run")).toHaveLength(1);
    h.send({ type: "cf:result", id: h.sent("cf:run")[0]?.id, result: { ok: true, message: "sent", data: null } });
    await expect(p).resolves.toEqual({ ok: true, message: "sent", data: null });
  });

  it("falls back to a 5 second window after a press without navigator.userActivation", async () => {
    vi.useFakeTimers();
    const h = load({ userActivation: null });
    h.ready();
    await expect(h.cf.run("thread.send")).resolves.toMatchObject({ ok: false, code: "gesture" });
    h.fire("pointerdown");
    void h.cf.run("thread.send");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.sent("cf:run")).toHaveLength(1);
    vi.advanceTimersByTime(5001);
    await expect(h.cf.run("thread.send")).resolves.toMatchObject({ ok: false, code: "gesture" });
  });

  it("takes a recent real press even when navigator.userActivation says inactive (the side panel's WebKit)", async () => {
    vi.useFakeTimers();
    const h = load({ userActivation: { isActive: false } });
    h.ready();
    await expect(h.cf.run("thread.send")).resolves.toMatchObject({ ok: false, code: "gesture" });
    h.fire("click", { isTrusted: true });
    void h.cf.run("thread.send");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.sent("cf:run")).toHaveLength(1);
    vi.advanceTimersByTime(5001);
    await expect(h.cf.run("thread.send")).resolves.toMatchObject({ ok: false, code: "gesture" });
  });

  it("does not take a page's own synthetic click as a gesture", async () => {
    const h = load({ userActivation: { isActive: false } });
    h.ready();
    h.fire("click", { isTrusted: false });
    await expect(h.cf.run("thread.send")).resolves.toMatchObject({ ok: false, code: "gesture" });
  });

  it("rejects bad calls as invalid", async () => {
    const h = load();
    h.ready();
    await expect(h.cf.run("")).resolves.toMatchObject({ ok: false, code: "invalid" });
    for (const x of [{ y: 1 }, [["a"]], [null], ["a\nb"]]) await expect(h.cf.run("thread.list", { x })).resolves.toMatchObject({ ok: false, code: "invalid" });
    await expect(h.cf.run("thread.list", ["a"])).resolves.toMatchObject({ ok: false, code: "invalid" });
  });

  it("times out a run nobody answers", async () => {
    vi.useFakeTimers();
    const h = load();
    h.ready();
    const p = h.cf.run("thread.list", {}, { timeout: 1000 });
    const check = expect(p).resolves.toMatchObject({ ok: false, code: "timeout", error: "thread.list did not answer in 1 s" });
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
    const check = expect(h.cf.run("thread.list", {}, { timeout: ms })).resolves.toMatchObject({ ok: false, error: `thread.list did not answer in ${said}` });
    await vi.advanceTimersByTimeAsync(ms + 1);
    await check;
  });

  it("is unavailable outside the app", async () => {
    const h = load({ embedded: false });
    expect(h.posted).toHaveLength(0);
    await expect(h.cf.ready).rejects.toMatchObject({ code: "unavailable" });
    await expect(h.cf.run("thread.list")).resolves.toMatchObject({ ok: false, code: "unavailable" });
  });

  it("ignores messages from anything but its parent", async () => {
    const h = load();
    h.send({ type: "cf:ready", thread: { id: "evil", name: "" }, verbs: ["thread.send"] }, {});
    expect(h.cf.thread).toBeNull();
    h.ready();
    await h.cf.ready;
    expect(h.cf.thread?.id).toBe("t-1");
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
    const check = expect(p).resolves.toMatchObject({ ok: false, code: "timeout", error: "thread.archive did not answer in 1 s" });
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
    h.send({ type: "cf:result", id, result: { ok: true, message: "archived", data: null } });
    await expect(p).resolves.toEqual({ ok: true, message: "archived", data: null });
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
    await expect(h.cf.run("thread.list")).resolves.toMatchObject({ ok: false, code: "unavailable" });
    h.cf.resize(200);
    h.send({ type: "cf:theme", id: "github-light", scheme: "light", vars: {} });
    expect(h.posted.map((p) => p.m)).toEqual([
      { type: "cf:resize", cf: 1, height: 200 },
      { type: "cf:theme:ack", cf: 1 },
    ]);
  });

  it("finds its nonce after the page's own parameters, and leaves the fragment to the page", () => {
    const h = load({ search: `?tab=2&cf-nonce=${N}`, hash: "#/about" });
    expect(h.posted[0]?.m).toEqual({ type: "cf:hello", cf: 1, nonce: N, contract: 1 });
  });

  it("keeps at most 32 runs at the app, the rest waiting here with their clocks running", async () => {
    vi.useFakeTimers();
    const h = load();
    h.ready();
    const runs = Array.from({ length: 34 }, (_, i) => h.cf.run("thread.list", { n: String(i) }, { timeout: i === 33 ? 500 : 0 }));
    const late = expect(runs[33]).resolves.toMatchObject({ ok: false, code: "timeout" });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.sent("cf:run")).toHaveLength(32);
    // The last one gives up while it waits: the app never heard of it, so no cancel.
    await vi.advanceTimersByTimeAsync(501);
    await late;
    expect(h.sent("cf:cancel")).toEqual([]);
    h.send({ type: "cf:result", id: h.sent("cf:run")[0]?.id, result: { ok: true, message: "0", data: null } });
    await expect(runs[0]).resolves.toMatchObject({ ok: true, message: "0" });
    expect(h.sent("cf:run")).toHaveLength(33);
    expect(h.sent("cf:run").at(-1)?.args).toEqual({ n: "32" });
  });

  it("gives a fetch the app's error, and gives up (cf:cancel) a while after its own timeout", async () => {
    vi.useFakeTimers();
    const h = load();
    h.ready();
    const failed = h.cf.fetch("https://a.example/1");
    const silent = h.cf.fetch("https://a.example/2", { timeout: 1000 });
    const check = expect(silent).resolves.toMatchObject({ ok: false, code: "timeout", error: "cf.fetch a.example did not answer in 1 s" });
    await vi.advanceTimersByTimeAsync(0);
    const [one, two] = h.sent("cf:fetch");
    h.send({ type: "cf:result", id: one?.id, result: { ok: false, code: "failed", error: "GET a.example failed: no such host" } });
    await expect(failed).resolves.toMatchObject({ ok: false, code: "failed", error: "GET a.example failed: no such host" });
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
    for (let i = 0; i < 32; i++) void h.cf.run("thread.list", { n: String(i) }, { timeout: 0 });
    const f = h.cf.fetch("https://a.example/");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.sent("cf:fetch")).toHaveLength(0);
    h.send({ type: "cf:result", id: h.sent("cf:run")[0]?.id, result: { ok: true, data: null } });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.sent("cf:fetch")).toHaveLength(1);
    h.send({ type: "cf:result", id: h.sent("cf:fetch")[0]?.id, result: { ok: true, data: { status: 200, body: "ok" } } });
    await expect(f).resolves.toMatchObject({ ok: true, data: { status: 200 } });
  });

  it("refuses a call or a stored value past 256 KiB without sending it", async () => {
    const h = load();
    h.ready();
    await h.cf.ready;
    const big = "x".repeat(256 * 1024);
    await expect(h.cf.run("thread.list", { body: big })).resolves.toMatchObject({ ok: false, code: "invalid", error: expect.stringMatching(/too large: 256 KiB of text at most, all together \(base64/) as unknown });
    await expect(h.cf.storage().set("k", big)).resolves.toMatchObject({ ok: false, code: "too-large", error: expect.stringMatching(/too large/) as unknown });
    expect(h.cf.storage().get("k")).toBeNull();
    expect(h.sent("cf:run")).toEqual([]);
    expect(h.sent("cf:store")).toEqual([]);
  });

  it("counts a call as the app does (type and id too), so what it sends the app hears", async () => {
    const h = load();
    h.ready();
    await h.cf.ready;
    const max = BRIDGE_LIMITS.messageChars;
    await expect(h.cf.run("thread.list", { body: "x".repeat(max - "thread.listbody".length) })).resolves.toMatchObject({ ok: false, code: "invalid", error: expect.stringMatching(/too large/) as unknown });
    await expect(h.cf.storage().set("k", "x".repeat(max - 10))).resolves.toMatchObject({ ok: false, code: "too-large" });
    expect(h.sent("cf:run")).toEqual([]);
    expect(h.sent("cf:store")).toEqual([]);
    void h.cf.run("thread.list", { body: "x".repeat(max - 64) });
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
    expect(() => h.cf.storage().get("visits")).toThrow(/await cf.ready/);
    expect(() => h.cf.storage().keys()).toThrow(/await cf.ready/);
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
    h.send({ type: "cf:result", id: w?.id, result: { ok: true, data: null } });
    await expect(done).resolves.toEqual({ ok: true, data: null });
    expect(s.keys()).toEqual(["items"]);
    const cleared = s.clear();
    expect(h.sent("cf:store").at(-1)).toMatchObject({ key: "todo:items", value: null });
    h.send({ type: "cf:result", id: h.sent("cf:store").at(-1)?.id, result: { ok: true, data: null } });
    await expect(cleared).resolves.toEqual({ ok: true, data: null });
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
    h.send({ type: "cf:result", id: w?.id, result: { ok: false, code: "too-large", error: "page storage is full (256 KiB per page)" } });
    await expect(refused).resolves.toEqual({ ok: false, code: "too-large", error: "page storage is full (256 KiB per page)" });
    expect(error).toHaveBeenCalledWith("cf.storage: page storage is full (256 KiB per page)");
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
    for (const m of [w, v]) h.send({ type: "cf:result", id: m?.id, result: { ok: false, code: "invalid", error: "keys are at most 1024 bytes" } });
    await expect(refused).resolves.toMatchObject({ ok: false, code: "invalid" });
    await expect(changed).resolves.toMatchObject({ ok: false, code: "invalid" });
    error.mockRestore();
    expect(s.keys()).toEqual([]);
    expect(h.cf.storage().get("a")).toBe(1);
  });

  it("writes in the order of the calls when it is asked before the app's hello, and never throws", async () => {
    const h = load();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const s = h.cf.storage("p");
    const seen = vi.fn();
    s.onChange(seen);
    const first = s.set("k", 1);
    const second = s.set("k", 2);
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    await expect(s.set("loop", loop)).resolves.toMatchObject({ ok: false, code: "invalid", error: expect.stringMatching(/not JSON/) as unknown });
    expect(h.sent("cf:store")).toEqual([]);
    h.ready({ storage: { "p:old": "1" } });
    await flush();
    expect(seen).toHaveBeenCalledTimes(1);
    const sent = h.sent("cf:store");
    expect(sent.map((m) => m.value)).toEqual(["1", "2"]);
    for (const m of sent) h.send({ type: "cf:result", id: m.id, result: { ok: true, data: null } });
    await expect(Promise.all([first, second])).resolves.toEqual([{ ok: true, data: null }, { ok: true, data: null }]);
    expect(s.get("k")).toBe(2);
    error.mockRestore();
  });

  it("answers clear() with what failed", async () => {
    const h = load();
    h.ready({ storage: { a: "1", b: "2" } });
    await h.cf.ready;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const done = h.cf.storage().clear();
    const [a, b] = h.sent("cf:store");
    h.send({ type: "cf:result", id: a?.id, result: { ok: true, data: null } });
    h.send({ type: "cf:result", id: b?.id, result: { ok: false, code: "unavailable", error: "gone" } });
    await expect(done).resolves.toEqual({ ok: false, code: "unavailable", error: "gone" });
    error.mockRestore();
  });

  it("rejects in a page written for the bridge without a version, as it did", async () => {
    const h = load({ outdated: true });
    h.ready({ storage: {} });
    await h.cf.ready;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const refused = h.cf.storage().set("k", 1);
    h.send({ type: "cf:result", id: h.sent("cf:store")[0]?.id, result: { ok: false, code: "invalid", error: "full" } });
    await expect(refused).rejects.toMatchObject({ code: "invalid" });
    error.mockRestore();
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
    h.send({ type: "cf:result", id: w?.id, result: { ok: false, code: "invalid", error: "full" } });
    await expect(first).resolves.toMatchObject({ ok: false, code: "invalid" });
    error.mockRestore();
    expect(s.get("k")).toBe(2);
  });
});

describe("bridge.js: cf.storage(prefix).onChange", () => {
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
    h.send({ type: "cf:result", id: m?.id, result: { ok: true, data: null } });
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
    h.send({ type: "cf:result", id: m?.id, result: { ok: false, code: "invalid", error: "page storage is full" } });
    await expect(refused).resolves.toMatchObject({ ok: false, code: "invalid" });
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
    h.send({ type: "cf:result", id: m?.id, result: { ok: true, data: null } });
    await w;
    await flush();
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe("bridge.js: a page no thread owns", () => {
  it("allowed: storage and fetch work with cf.thread null", async () => {
    const h = load();
    h.ready({ thread: null, storage: { visits: "2" }, refusal: "" });
    await h.cf.ready;
    expect(h.cf.thread).toBeNull();
    expect(h.cf.storage().get("visits")).toBe(2);
    void h.cf.storage().set("visits", 3);
    expect(h.sent("cf:store")).toHaveLength(1);
    void h.cf.fetch("https://a.example/x");
    await flush();
    expect(h.sent("cf:fetch")).toHaveLength(1);
  });

  it("refused: storage is empty and throws nothing, and a write is refused as untrusted and put back", async () => {
    const why = "this page is not trusted to use Code Foundry";
    const h = load();
    h.ready({ thread: null, storage: {}, refusal: why });
    await h.cf.ready;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const s = h.cf.storage("notes");
    expect(s.get("text")).toBeNull();
    expect(s.keys()).toEqual([]);
    const heard = vi.fn();
    s.onChange(heard);
    const w = s.set("text", "hi");
    h.send({ type: "cf:result", id: h.sent("cf:store")[0]?.id, result: { ok: false, code: "untrusted", error: why } });
    await expect(w).resolves.toEqual({ ok: false, code: "untrusted", error: why });
    error.mockRestore();
    expect(s.get("text")).toBeNull();
    expect(heard).toHaveBeenCalledWith(["text"]);
  });

  it("refused: fetch says why, and never that the page should await cf.ready", async () => {
    const why = "this page is not trusted to use Code Foundry";
    const h = load();
    h.ready({ thread: null, storage: {}, refusal: why });
    await h.cf.ready;
    const p = h.cf.fetch("https://a.example/");
    await flush();
    h.send({ type: "cf:result", id: h.sent("cf:fetch")[0]?.id, result: { ok: false, code: "untrusted", error: why } });
    await expect(p).resolves.toEqual({ ok: false, code: "untrusted", error: why });
  });

  it("refused: a run goes to the app, which says the page is not trusted, never that it needs a click", async () => {
    const why = "this page is not trusted to use Code Foundry";
    const h = load();
    h.ready({ thread: null, verbs: [], storage: {}, refusal: why });
    await h.cf.ready;
    const p = h.cf.run("thread.list");
    await flush();
    const [run] = h.sent("cf:run");
    expect(run?.verb).toBe("thread.list");
    h.send({ type: "cf:result", id: run?.id, result: { ok: false, code: "unavailable", error: why } });
    await expect(p).resolves.toMatchObject({ ok: false, code: "unavailable", error: why });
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
    h.ready({ refusal: "", ...ready });
    return { ...h, answer: (m: Msg | undefined, result: unknown) => {
      h.send({ type: "cf:resource", cf: 1, nonce: N, values: [{ id: m?.id, result }] });
    } };
  };
  const ok = (data: unknown) => ({ ok: true, data });

  it("reads through the app once it said hello, and gives its answer, a failure too", async () => {
    const h = load();
    const read = h.cf.read("pr.get", { repo: "o/r", number: 7, gone: undefined }, { select: ["number", "title"] });
    await flush();
    expect(h.sent("cf:read")).toEqual([]);
    h.ready({ });
    await flush();
    const [m] = h.sent("cf:read");
    expect(m).toMatchObject({ name: "pr.get", args: { repo: "o/r", number: 7 }, select: ["number", "title"], nonce: N });
    expect(m?.args).not.toHaveProperty("gone");
    h.send({ type: "cf:resource", cf: 1, nonce: N, values: [{ id: m?.id, result: ok({ number: 7, title: "Fix" }) }] });
    await expect(read).resolves.toEqual(ok({ number: 7, title: "Fix" }));

    const other = h.cf.read("pr.get");
    await flush();
    const last = h.sent("cf:read").at(-1);
    expect(last).toMatchObject({ args: {} });
    // No selection is no field at all, as a page from before it.
    expect(last).not.toHaveProperty("select");
    const gone = { ok: false, code: "not-found", error: "no such pull request" };
    h.send({ type: "cf:resource", cf: 1, nonce: N, values: [{ id: last?.id, result: gone }] });
    await expect(other).resolves.toEqual(gone);
  });

  it("keeps 6 reads at the app, the rest waiting for a place, which an action always finds", async () => {
    const h = open();
    const reads = Array.from({ length: 10 }, (_, number) => h.cf.read("pr.get", { number }));
    await flush();
    expect(h.sent("cf:read")).toHaveLength(6);
    h.nav.userActivation = { isActive: true };
    void h.cf.invoke("pr.close", { number: 1 });
    await flush();
    expect(h.sent("cf:invoke")).toHaveLength(1);
    h.answer(h.sent("cf:read")[0], ok(0));
    await reads[0];
    expect(h.sent("cf:read")).toHaveLength(7);
    expect(h.sent("cf:read").at(-1)).toMatchObject({ args: { number: 6 } });
  });

  it("shares one watch at the app between the parts of a page that ask for the same", async () => {
    const h = open();
    const [a, b, c] = [vi.fn(), vi.fn(), vi.fn()];
    const stopA = h.cf.watch("pr.get", { repo: "o/r", number: 7 }, a, { select: ["title", "number"] });
    const stopB = h.cf.watch("pr.get", { number: 7, repo: "o/r" }, b, { select: ["number", "title", "number"] });
    await flush();
    expect(h.sent("cf:watch")).toHaveLength(1);
    h.answer(h.sent("cf:watch")[0], ok({ title: "One" }));
    h.answer(h.sent("cf:watch")[0], ok({ title: "Two" }));
    expect(a.mock.calls).toEqual([[ok({ title: "One" })], [ok({ title: "Two" })]]);
    expect(b.mock.calls).toEqual(a.mock.calls);

    // One that comes later has the latest value, and not before watch returned.
    const stopC = h.cf.watch("pr.get", { repo: "o/r", number: 7 }, c, { select: ["number", "title"] });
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
    const stopD = h.cf.watch("pr.get", { repo: "o/r", number: 7 }, c, { select: ["number", "title"] });
    await flush();
    expect(h.sent("cf:unwatch")).toEqual([]);
    stopD();
    await flush();
    expect(h.sent("cf:unwatch").map((m) => m.id)).toEqual([h.sent("cf:watch")[0]?.id]);
  });

  it("asks apart for other fields, and once for none and an empty list, which are the whole value", async () => {
    const h = open();
    const none = () => {};
    h.cf.watch("pr.list", {}, none);
    h.cf.watch("pr.list", undefined, none, { select: [] });
    h.cf.watch("pr.list", {}, none, { select: ["polledAt"] });
    h.cf.watch("pr.list", { relation: "project" }, none);
    await flush();
    expect(h.sent("cf:watch").map((m) => [m.args, m.select])).toEqual([[{}, undefined], [{}, ["polledAt"]], [{ relation: "project" }, undefined]]);
  });

  it("starts a failed watch again for the next that asks, and the first hears it too", async () => {
    const h = open();
    const [a, b] = [vi.fn(), vi.fn()];
    h.cf.watch("diff.get", {}, a);
    await flush();
    const [first] = h.sent("cf:watch");
    const failed = { ok: false, code: "unavailable", error: "gone" };
    h.send({ type: "cf:resource", cf: 1, nonce: N, values: [{ id: first?.id, result: failed, ended: true }] });
    h.cf.watch("diff.get", {}, b);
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
    const follow = (name: string, select: string[]) => h.cf.watch("pr.get", {}, (r: Result) => {
      latest[name] = r;
      h.cf.watch("pr.get", {}, (now: unknown) => { seen.push([name, now]); }, { select: ["title"] });
    }, { select });
    follow("state", ["state"]);
    h.cf.watch("pr.get", {}, (r: Result) => { latest.title = r; }, { select: ["title"] });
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
    h.cf.watch("diff.get", {}, a);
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
    h.cf.watch("diff.get", {}, b);
    await flush();
    expect(b.mock.calls).toEqual([[{ ...offline, data: value }]]);
    expect(say({ ...offline }, { cleared: true })).toEqual(offline);
    expect(say({ ...offline })).toEqual(offline);
    expect(say(ok(value))).toEqual(ok(value));
    expect(say({ ok: false, code: "untrusted", error: "not trusted" }, { ended: true })).toEqual({ ok: false, code: "untrusted", error: "not trusted" });
  });

  it("gives each watch its own last value when one failure is told to all of them, as one object", async () => {
    const h = open();
    const [threads, projects] = [vi.fn(), vi.fn()];
    h.cf.watch("thread.list", {}, threads);
    h.cf.watch("project.list", {}, projects);
    await flush();
    const ids = h.sent("cf:watch").map((m) => m.id);
    const say = (results: object[]) => { h.send({ type: "cf:resource", cf: 1, nonce: N, values: ids.map((id, i) => ({ id, result: results[i] })) }); };
    say([ok({ items: [1] }), ok({ projects: [2] })]);
    const gone = { ok: false, code: "unavailable", error: "offline" };
    say([gone, gone]);
    expect(threads).toHaveBeenLastCalledWith({ ...gone, data: { items: [1] } });
    expect(projects).toHaveBeenLastCalledWith({ ...gone, data: { projects: [2] } });
    expect(gone).not.toHaveProperty("data");
  });

  it("asks again only for a watch that the app says is over", async () => {
    const h = open();
    const failed = { ok: false, code: "unavailable", error: "offline" };
    const [a, b, c] = [vi.fn(), vi.fn(), vi.fn()];
    h.cf.watch("diff.get", {}, a);
    await flush();
    const say = (ended: boolean) => { h.send({ type: "cf:resource", cf: 1, nonce: N, values: [{ id: h.sent("cf:watch").at(-1)?.id, result: failed, ...(ended && { ended }) }] }); };
    say(false);
    h.cf.watch("diff.get", {}, b);
    await flush();
    expect(b.mock.calls).toEqual([[failed]]);
    expect(h.sent("cf:watch")).toHaveLength(1);
    say(true);
    h.cf.watch("diff.get", {}, c);
    await flush();
    expect(h.sent("cf:watch")).toHaveLength(2);
    expect(c).not.toHaveBeenCalled();
  });

  it("takes a thousand different watches, and another once one stopped", async () => {
    const h = open();
    const stops = Array.from({ length: 1000 }, (_, number) => h.cf.watch("pr.get", { number }, () => {}));
    const extra = vi.fn();
    h.cf.watch("pr.get", { number: 1000 }, extra);
    await flush();
    expect(extra.mock.calls).toEqual([[{ ok: false, code: "too-many", error: expect.stringContaining("1000 watches") as unknown }]]);
    expect(h.sent("cf:watch")).toHaveLength(1000);
    stops[0]?.();
    h.cf.watch("pr.get", { number: 1000 }, extra);
    await flush();
    expect(extra).toHaveBeenCalledOnce();
    expect(h.sent("cf:watch")).toHaveLength(1001);
  });

  it("lets the others hear when one listener throws, and needs a function", async () => {
    const h = open();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const heard = vi.fn();
    h.cf.watch("pr.list", {}, () => {
      throw new Error("mine");
    });
    h.cf.watch("pr.list", {}, heard);
    await flush();
    h.answer(h.sent("cf:watch")[0], ok({ login: "me" }));
    expect(heard).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
    expect(() => h.cf.watch("pr.list", {}, undefined)).toThrow(TypeError);
  });

  it("outside the app, says why there is nothing", async () => {
    const h = load({ embedded: false });
    const heard = vi.fn();
    h.cf.watch("pr.list", {}, heard);
    const none = { ok: false, code: "unavailable", error: "this page is not shown in Code Foundry" };
    await expect(h.cf.read("pr.list")).resolves.toEqual(none);
    expect(heard.mock.calls).toEqual([[none]]);
  });
});

describe("bridge.js: cf.invoke", () => {
  // The user may take longer in the app's dialog or picker than a press lasts: their answer there
  // lets the page follow up on it. A no, or a dialog that ended any other way, does not.
  it.each([
    ["picked", { ok: true, data: { thread: { id: "s-1", name: "Worker" } } }, true],
    ["started work that runs on", { ok: false, code: "running", error: "still running" }, true],
    ["closed the picker", { ok: false, code: "declined", error: "the user closed it" }, false],
    ["saw it end", { ok: false, code: "unavailable", error: "the page went" }, false],
  ])("lets the page act on after the user %s in a long pick, and only then", async (_name, result, renews) => {
    vi.useFakeTimers();
    for (const how of [{ pick: true }, { ask: true }]) {
      const h = load({ userActivation: null });
      h.ready({ actions: ["thread.goto", "notification.post"] });
      h.fire("pointerdown");
      const p = h.cf.invoke("thread.goto", {}, how);
      await vi.advanceTimersByTimeAsync(0);
      const [m] = h.sent("cf:invoke");
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      h.send({ type: "cf:result", id: m?.id, result });
      await vi.advanceTimersByTimeAsync(0);
      await p;
      const next = h.cf.invoke("notification.post", { title: "Picked", toast: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(h.sent("cf:invoke")).toHaveLength(renews ? 2 : 1);
      if (!renews) await expect(next).resolves.toMatchObject({ ok: false, code: "gesture" });
    }
  });

  it("sends an action from a click with its arguments as JSON, and the page's yes", async () => {
    const h = load({ userActivation: { isActive: true } });
    h.ready();
    const p = h.cf.invoke("pr.close", { repo: "o/r", number: 7, comment: undefined }, { yes: true });
    await flush();
    const [m] = h.sent("cf:invoke");
    expect(m).toEqual({ type: "cf:invoke", cf: 1, nonce: N, id: m?.id, name: "pr.close", args: { repo: "o/r", number: 7 }, yes: true });
    h.send({ type: "cf:result", id: m?.id, result: { ok: false, code: "declined", error: "the user declined" } });
    await expect(p).resolves.toEqual({ ok: false, code: "declined", error: "the user declined" });
  });

  it("sends a page's Export of a CSV of 200 KiB whole, which the app takes, and refuses past what a call carries", async () => {
    const h = load({ userActivation: { isActive: true } });
    h.ready();
    let csv = "";
    for (let i = 0; csv.length < 200 * 1024; i++) csv += `${String(i)},"Café, Zürich","say ""hi"""\n`;
    void h.cf.invoke("file.write", { path: "rows.csv", base: "/wt", text: csv });
    await flush();
    const [m] = h.sent("cf:invoke");
    expect(m?.args).toEqual({ path: "rows.csv", base: "/wt", text: csv });
    expect(parsePageMessage(m)).toMatchObject({ kind: "invoke", name: "file.write", args: { text: csv } });
    // 1 MiB, the most it writes, however JSON escapes it; and no more.
    const bells = "\u0007".repeat(1024 * 1024);
    void h.cf.invoke("file.write", { path: "bell.txt", base: "/wt", text: bells });
    await flush();
    expect(parsePageMessage(h.sent("cf:invoke")[1])).toMatchObject({ kind: "invoke", name: "file.write", args: { text: bells } });
    await expect(h.cf.invoke("file.write", { path: "rows.csv", base: "/wt", text: "x".repeat(6 * 1024 * 1024 + 8 * 1024) })).resolves.toEqual({ ok: false, code: "invalid", error: "the arguments of file.write exceed 6152 KiB" });
    // Another action carries what any call does.
    await expect(h.cf.invoke("pr.comment", { body: "x".repeat(392 * 1024) })).resolves.toEqual({ ok: false, code: "invalid", error: "the arguments of pr.comment exceed 392 KiB" });
    expect(parsePageMessage({ cf: 1, type: "cf:invoke", id: 9, name: "pr.comment", args: { body: "x".repeat(BRIDGE_LIMITS.invokeArgsChars) } })).toMatchObject({ kind: "bad", message: "cf:invoke args are too large" });
  });

  it("needs a click, but lets the app say that a name is no action", async () => {
    const h = load();
    h.ready();
    await expect(h.cf.invoke("pr.close")).resolves.toMatchObject({ ok: false, code: "gesture" });
    expect(h.sent("cf:invoke")).toEqual([]);
    expect(h.sent("cf:refused")).toMatchObject([{ call: "pr.close", code: "gesture" }]);
    void h.cf.invoke("pr.shut");
    await flush();
    expect(h.sent("cf:invoke")).toMatchObject([{ name: "pr.shut" }]);
  });

  it("gives up when its signal aborts, and tells the app", async () => {
    const h = load({ userActivation: { isActive: true } });
    h.ready();
    const gone = new AbortController();
    const p = h.cf.invoke("pr.close", {}, { signal: gone.signal });
    await flush();
    gone.abort();
    await expect(p).resolves.toMatchObject({ ok: false, code: "cancelled" });
    expect(h.sent("cf:cancel").map((m) => m.id)).toEqual(h.sent("cf:invoke").map((m) => m.id));
  });

  it("is refused past the 8 reads and actions that a page may have", async () => {
    const h = load({ userActivation: { isActive: true } });
    h.ready();
    for (let i = 0; i < 8; i++) void h.cf.invoke("pr.close", { number: i });
    await flush();
    await expect(h.cf.invoke("pr.close", { number: 9 })).resolves.toMatchObject({ ok: false, code: "too-many" });
    expect(h.sent("cf:invoke")).toHaveLength(8);
  });
});

describe("bridge.js at the address without a number", () => {
  it("says hello without a contract, and tells the app when the page looks for what is gone", () => {
    const h = load({ outdated: true });
    expect(h.posted[0]?.m).toEqual({ type: "cf:hello", cf: 1, nonce: N });
    expect(h.sent("cf:gone")).toEqual([]);
    expect((h.cf as unknown as { on?: unknown }).on).toBeUndefined();
    expect(h.sent("cf:gone")).toEqual([{ type: "cf:gone", cf: 1, nonce: N, member: "cf.on" }]);
  });

  // A page from then goes on in then() and looks for a failure in catch(): reference/earlier-pages.md.
  it("rejects a run that was refused or failed, as it did then, and resolves one that worked", async () => {
    const h = load({ outdated: true, userActivation: { isActive: true } });
    h.ready();
    const refused = { ok: false, code: "unavailable", error: "this page was written for an earlier Code Foundry" };
    const [a, b] = [h.cf.run("thread.archive"), h.cf.run("thread.archive")];
    await flush();
    const [one, two] = h.sent("cf:run");
    h.send({ type: "cf:result", id: one?.id, result: refused });
    h.send({ type: "cf:result", id: two?.id, result: { ok: true, data: null, message: "archived" } });
    await expect(a).rejects.toMatchObject({ name: "CfError", code: "unavailable", message: refused.error });
    await expect(b).resolves.toMatchObject({ ok: true });
    // What the script refuses itself too.
    await expect(h.cf.run("")).rejects.toMatchObject({ code: "invalid" });
  });

  it("rejects a fetch with no answer, and one whose answer is an error, which had ok: false then", async () => {
    const h = load({ outdated: true });
    h.ready();
    const asked = [h.cf.fetch("https://a.example/x"), h.cf.fetch("https://a.example/x"), h.cf.fetch("https://a.example/x")];
    await flush();
    const answer = (status: number) => ({ ok: true, data: { status, statusText: "", url: "https://a.example/x", headers: {}, body: "{}" } });
    const results = [{ ok: false, code: "unavailable", error: "offline" }, answer(401), answer(201)];
    h.sent("cf:fetch").forEach((m, i) => { h.send({ type: "cf:result", id: m.id, result: results[i] }); });
    await expect(asked[0]).rejects.toMatchObject({ code: "unavailable", message: "offline" });
    await expect(asked[1]).rejects.toMatchObject({ code: "failed", message: "a.example answered 401" });
    await expect(asked[2]).resolves.toMatchObject({ ok: true, data: { status: 201 } });
  });

  it("gives a result for what came after then", async () => {
    const h = load({ outdated: true });
    h.ready();
    await expect(h.cf.invoke("pr.close", {})).resolves.toMatchObject({ ok: false, code: "gesture" });
    await expect(h.cf.read("")).resolves.toMatchObject({ ok: false, code: "invalid" });
  });

  it("leaves a page of now without them, unheard", () => {
    const h = load();
    expect("on" in h.cf || "off" in h.cf).toBe(false);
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
    ["outside the previews", "http://127.0.0.1:9246/cf/v1/theme.json", {}],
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
    expect(h.posted[0]?.m).toEqual({ type: "cf:hello", cf: 1, nonce: N, contract: 1 });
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
