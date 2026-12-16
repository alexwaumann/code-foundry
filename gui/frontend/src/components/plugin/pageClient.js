// Injected before the author's script in the isolated document. The host
// checks all input independently. No Wails or thread-page bridge lives here.
(() => {
  "use strict";
  /** @typedef {{controls?: {dictation?: boolean}, instance: string, inHostTab: boolean, version: number, model: unknown, location?: unknown, state: unknown, draft: unknown, shared?: Record<string, unknown>, reads: string[], commands: string[], actions: string[], requests: string[]}} Snapshot */
  /** @type {Snapshot | undefined} */
  let snapshot;
  // What each target that this document has shown keeps of its own. The shell has all of it,
  // and what another document of that target wrote since, but for the writes still on their way.
  /** @typedef {{state: unknown, draft: unknown, scroll?: {x: number, y: number}, writes: number}} Values */
  /** @type {Map<string, Values>} */
  const kept = new Map();
  const maxKept = 64;
  // What all pages of this surface share. A write shows here at once. Until the
  // shell has taken it, what arrives is older and would undo it for a moment.
  /** @type {Record<string, unknown>} */
  let shared = {};
  let sharedWrites = 0;
  // Of them all together, in bytes of JSON. The shell and the daemon have the same limit.
  const maxShared = 8192;
  /** @param {unknown} value */
  const jsonBytes = value => new TextEncoder().encode(JSON.stringify(value)).length;
  // WebKit mutes an error that this document does not catch ("Script error.", with no place),
  // because its origin is opaque. React passes what a render threw to reportError, as does
  // tellListeners. This one hands on the error itself. A page may set its own.
  /** @param {unknown} error */
  window.reportError = error => {
    const event = new ErrorEvent("error", { error, message: clip(error), cancelable: true });
    if (window.dispatchEvent(event)) console.error(error);
  };
  let seq = 0;
  /** @type {Set<(snapshot: Snapshot) => void>} */
  const listeners = new Set();
  /** @type {Set<() => void>} */
  const observers = new Set();
  // Everyone hears of a change, also after one who throws. That error is the page's own.
  function tellListeners() {
    for (const listener of listeners) {
      try { listener(/** @type {Snapshot} */ (snapshot)); } catch (err) { window.reportError(err); }
    }
  }
  function tellObservers() {
    for (const notify of observers) {
      try { notify(); } catch (err) { window.reportError(err); }
    }
  }
  /** @type {Map<number, (ok: boolean) => void>} */
  const pending = new Map();
  // The isolated host world receives this one transfer before author code
  // runs. Keep replies off the document's public message event stream.
  const { port1: host, port2 } = new MessageChannel();
  window.postMessage("cf:view:connect", "*", [port2]);
  /** @type {readonly import("../../pagelib/view").TabMenuItem[]} */
  let menu = [];
  let menuRevision = 0;
  let selection = "";
  function publishMenu() {
    if (!snapshot || !menuRevision || capture) return;
    send("tabMenu", { revision: menuRevision, items: menu.map(({ id, label, disabled }) => ({ id, label, disabled: !!disabled })) });
  }
  // Every message names the target it is for. Versions start again with each, so the shell
  // could not tell a late call by its version.
  /** @param {string} type @param {object} [fields] */
  const send = (type, fields) => {
    const action = selection && (type === "invoke" || type === "request" || type === "act" || type === "dialog");
    host.postMessage({ type: "cf:view:" + type, ...(snapshot && { instance: snapshot.instance }), ...fields, ...(action && { selection }) });
    if (action) selection = "";
  };

  /** @typedef {{ok: boolean, error?: string, code?: import("../../pagelib/view").PageErrorCode, reason?: string, message?: string, data?: unknown, asked?: boolean, exitCode?: number}} Reply */
  /**
   * A call in the line or with the host. finish: own says that it ended by itself, so there is no
   * answer for those that wait with it. answer: what an action ended with, until the page hears it.
   * @typedef {{start: () => void, hold: () => void, finish: (result: Reply, own?: boolean) => void, answer?: Reply, done: boolean, read: boolean, acts: boolean, connected: () => boolean, asks: unknown, same: Waiting[]}} Waiting
   */
  /** @type {Map<number, Waiting>} */
  const calls = new Map();
  // The host runs eight calls of a page at once and refuses a ninth, so the rest wait here.
  // An action never waits for one that is running: the host takes it only just after the
  // click it came from. So reads leave it two places. The daemon takes 32 calls a second from
  // a plugin, and reads start at a pace that leaves room in that too.
  const maxCalls = 8;
  const maxReads = 6;
  const maxReadsPerSecond = 24;
  const maxWaiting = 64;
  // A page can call before it is connected, in its first script.
  const connectWait = 16000;
  /** @type {Set<Waiting>} */
  const line = new Set();
  // The host runs no reads for a page behind another tab. It gives one back, and from then on they
  // all wait in the line, for as long as it takes, until it says that the page is in view. A watch
  // that still runs can make a page ask the same over and over meanwhile, so the same read waits
  // once: it runs after all of them were asked, so its answer is theirs too.
  let parked = false;
  let reading = 0;
  /** When the last reads started, a second's worth. @type {number[]} */
  const readTimes = [];
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let pace;
  function readRoom() {
    if (parked || reading >= maxReads || calls.size >= maxCalls) return false;
    const wait = readTimes.length < maxReadsPerSecond ? 0 : 1000 - (performance.now() - readTimes[0]);
    if (wait > 0) pace ??= setTimeout(() => { pace = undefined; pumpCalls(); }, wait);
    return wait <= 0;
  }
  function pumpCalls() {
    if (later) return;
    for (const call of line) {
      if (!call.connected() || !(call.read ? readRoom() : calls.size < maxCalls)) continue;
      line.delete(call);
      call.start();
    }
  }
  /** @param {"read"|"invoke"|"dictate"|"request"|"credential"|"credentialStatus"|"credentialFetch"|"dialog"} type @param {string} command @param {object} args @param {AbortSignal} [signal] @param {{yes?: boolean, select?: unknown}} [more] @returns {Promise<Reply>} */
  function call(type, command, args, signal, { yes, select } = {}) {
    const read = type === "read" || type === "credentialStatus" || type === "credentialFetch";
    const credential = type === "credential" || type === "credentialStatus" || type === "credentialFetch";
    const cancelled = read ? "Read cancelled" : "Action cancelled";
    if (signal?.aborted) return Promise.resolve({ ok: false, error: cancelled, reason: "cancelled" });
    /** A read that fails has a code. @param {string} error @param {import("../../pagelib/view").PageErrorCode} code */
    const failure = (error, code) => ({ ok: false, error, reason: "failed", ...(type === "read" && { code }) });
    // An artifact may read inside its first script, before DOMContentLoaded.
    // The host still checks the operation.
    const connected = () => !!snapshot || (artifact && type === "read");
    const available = () => {
      const allowed = type === "read" ? snapshot?.reads : type === "request" ? snapshot?.requests : snapshot?.commands;
      return type === "dialog" ? !artifact && !capture
        : type === "dictate" ? !artifact && !capture && snapshot?.controls?.dictation
        : credential ? !capture && typeof command === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(command)
        : !snapshot || allowed?.includes(command);
    };
    const unavailable = "Command unavailable: " + command;
    if (connected() && !available()) return Promise.resolve(failure(unavailable, "failed"));
    const waits = read || !connected();
    const asks = { type, command, args, select };
    const like = read && parked ? [...line].find(call => sameJson(call.asks, asks)) : undefined;
    if (!waits && calls.size >= maxCalls) return Promise.resolve(failure("Too many actions are running", "unavailable"));
    if (waits && !like && line.size >= maxWaiting) return Promise.resolve(failure("Too many calls are waiting", "unavailable"));
    // Fail locally before an oversized request can be dropped by the
    // native relay. This has room for every action: the daemon holds each one to
    // what it declares (pageOperations) and says what is wrong with it.
    if (type === "dialog" || type === "invoke" || (artifact && type === "read")) {
      const limit = type === "read" ? 8 : 392;
      try {
        if (new TextEncoder().encode(JSON.stringify(args)).length > limit * 1024) {
          return Promise.resolve(failure((type === "read" ? "Read" : "Action") + " arguments exceed " + String(limit) + " KiB", "invalid"));
        }
      } catch {
        return Promise.resolve(failure("Invalid arguments", "invalid"));
      }
    }
    return new Promise((resolve) => {
      // Its number once the host has it.
      let id = 0;
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let timer;
      const leave = () => {
        clearTimeout(timer);
        line.delete(waiting);
        if (calls.delete(id) && read) reading--;
      };
      /** @param {Reply} result */
      const finish = (result, own = false) => {
        if (waiting.done) return;
        waiting.done = true;
        signal?.removeEventListener("abort", abort);
        leave();
        if (read) markMoved(command, result.data);
        resolve(type !== "read" && !result.ok && !result.reason ? { ...result, reason: "failed" } : result);
        const same = waiting.same.filter(call => !call.done);
        if (!own) for (const call of same) call.finish(structuredClone(result));
        else if (same.length) {
          const [next, ...rest] = same;
          next.same.push(...rest);
          line.add(next);
        }
        pumpCalls();
      };
      /** @param {string} error @param {string} reason */
      const stop = (error, reason) => {
        if (id) send(read ? "cancelRead" : "cancelInvoke", { id });
        finish(reason === "timeout" ? { ...failure(error, "unavailable"), reason } : { ok: false, error, reason }, true);
        reportPaint();
      };
      const hold = () => {
        leave();
        id = 0;
        line.add(waiting);
      };
      const abort = () => { stop(cancelled, "cancelled"); };
      const start = () => {
        clearTimeout(timer);
        if (!available()) {
          finish(failure(unavailable, "failed"));
          return;
        }
        id = ++seq;
        if (read) {
          reading++;
          readTimes.push(performance.now());
          if (readTimes.length > maxReadsPerSecond) readTimes.shift();
        }
        // The host bounds the prompt separately from each RPC. It gives up a call after 15 s, and
        // has the result of a request wait for the watches after that (PageWatches.settled).
        timer = type === "dialog" ? undefined : setTimeout(() => { stop("Command timed out", "timeout"); }, type === "invoke" || type === "credential" || type === "dictate" ? 125000 : type === "request" ? 17500 : 16000);
        calls.set(id, waiting);
        try {
          send(type, { id, version: snapshot?.version ?? 1, command, args, ...(yes && { yes }), ...(select !== undefined && { select }) });
        } catch {
          finish({ ok: false, error: "Invalid arguments", ...(type === "read" && { code: "invalid" }) });
        }
      };
      /** @type {Waiting} */
      const waiting = { start, hold, finish, done: false, read, acts: type === "invoke" || type === "request", connected, asks, same: [] };
      signal?.addEventListener("abort", abort, { once: true });
      if (!connected()) timer = setTimeout(() => { if (!connected()) stop("The page did not connect to Code Foundry", "timeout"); }, connectWait);
      if (like) like.same.push(waiting);
      else line.add(waiting);
      pumpCalls();
    });
  }

  // Requests made by the daemon, where no CORS check applies. They wait in
  // their own line, so a burst of them cannot use up the eight host calls.
  const maxFetches = 8;
  const maxBody = 1024 * 1024;
  /** @type {Map<number, (result: Reply) => void>} */
  const fetches = new Map();
  /** @type {Map<number, object>} */
  const waiting = new Map();
  function pumpFetches() {
    if (!snapshot || later) return;
    for (const [id, args] of waiting) {
      if (fetches.size - waiting.size >= maxFetches) return;
      waiting.delete(id);
      send("fetch", { id, args });
    }
  }
  /** @param {string | URL} url @param {import("../../pagelib/view").PageFetchInit} init */
  function fetchArgs(url, init) {
    const target = new URL(url);
    if (target.protocol !== "http:" && target.protocol !== "https:") throw new TypeError("Only http and https URLs can be fetched");
    const method = (init.method ?? "GET").toUpperCase();
    /** @type {Record<string, string>} */
    const headers = {};
    // Headers would drop the names a browser forbids. The daemon refuses
    // them with a reason instead.
    const pairs = init.headers instanceof Headers || Array.isArray(init.headers) ? [...init.headers] : Object.entries(init.headers ?? {});
    for (const [name, value] of pairs) headers[name] = String(value);
    let body = init.body ?? "";
    let mime = "";
    if (body instanceof URLSearchParams) {
      body = body.toString();
      mime = "application/x-www-form-urlencoded;charset=UTF-8";
    } else if (typeof body === "object") {
      if (!Array.isArray(body) && Object.prototype.toString.call(body) !== "[object Object]") throw new TypeError("A request body must be text, a form or JSON");
      body = JSON.stringify(body);
      mime = "application/json";
    }
    if (typeof body !== "string") throw new TypeError("A request body must be text, a form or JSON");
    if (mime && !Object.keys(headers).some(name => name.toLowerCase() === "content-type")) headers["Content-Type"] = mime;
    if (body && (method === "GET" || method === "HEAD")) throw new TypeError("A " + method + " request has no body");
    if (new TextEncoder().encode(body).length > maxBody) throw new TypeError("The request body exceeds 1 MiB");
    const timeout = init.timeout && init.timeout > 0 ? Math.min(init.timeout, 120000) : 30000;
    return { url: target.href, method, headers, body, timeout };
  }
  /** @param {string} host @param {{status: number, statusText: string, url: string, headers: Record<string, string>, body: string}} answer */
  function fetched(host, { status, statusText, url, headers, body }) {
    return {
      status, statusText, url, headers, ok: status >= 200 && status < 300,
      text: () => body,
      json: () => {
        try {
          return /** @type {unknown} */ (JSON.parse(body));
        } catch {
          throw new SyntaxError(host + " answered " + String(status) + " with no JSON: " + body.slice(0, 80));
        }
      },
    };
  }
  /** @param {string | URL} url @param {import("../../pagelib/view").PageFetchInit} [init] @returns {Promise<import("../../pagelib/view").BackendResult<import("../../pagelib/view").PageFetchResponse>>} */
  function fetchPage(url, init = {}) {
    let args;
    try {
      args = fetchArgs(url, init);
    } catch (err) {
      return Promise.resolve({ ok: false, reason: "failed", error: err instanceof Error ? err.message : "Invalid request" });
    }
    const { signal } = init;
    if (signal?.aborted) return Promise.resolve({ ok: false, reason: "cancelled", error: "Request cancelled" });
    const id = ++seq;
    const { host } = new URL(args.url);
    return new Promise(resolve => {
      /** @param {"cancelled" | "timeout"} reason @param {string} error */
      const stop = (reason, error) => {
        if (!waiting.delete(id)) send("cancelFetch", { id });
        fetches.get(id)?.({ ok: false, reason, error });
      };
      const abort = () => { stop("cancelled", "Request cancelled"); };
      // The daemon's own timeout answers first. This also ends the wait
      // for a place and for the host.
      const timer = setTimeout(() => { stop("timeout", host + " did not answer in time"); }, args.timeout + 5000);
      fetches.set(id, result => {
        fetches.delete(id);
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        resolve(result.ok
          ? { ok: true, data: fetched(host, /** @type {Parameters<typeof fetched>[1]} */ (result.data)) }
          : { ok: false, reason: result.reason === "cancelled" || result.reason === "timeout" ? result.reason : "failed", error: result.error ?? "Request failed" });
        pumpFetches();
        reportPaint();
      });
      waiting.set(id, args);
      signal?.addEventListener("abort", abort, { once: true });
      pumpFetches();
    });
  }

  // Only offscreen documents report a paint. Wait for the initial model,
  // the reads and watches it starts, fonts and React's
  // render. The shell owns the timeout and the actual WebKit snapshot.
  let capture = false;
  // A remote host may never answer. After this long, well inside the
  // shell's own limit, show what the page has without it.
  const remoteWait = 4000;
  let late = false;
  /** @type {Promise<void>} */
  let remote = Promise.resolve();
  function limitRemote() {
    remote = new Promise(resolve => {
      setTimeout(() => {
        late = true;
        resolve();
        reportPaint();
      }, remoteWait);
    });
  }
  const loading = new Set();
  let paint = 0;
  function reportPaint() {
    if (!capture) return;
    const generation = ++paint;
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    void (async () => {
      if (document.readyState !== "complete") await Promise.race([remote, new Promise((resolve) => { addEventListener("load", resolve, { once: true }); })]);
      await frame();
      await Promise.race([remote, document.fonts.ready]);
      await frame();
      await frame();
      // Lazy SDK components (e.g. Markdown) can still be showing their
      // Suspense fallback after data and fonts are ready.
      while (generation === paint && document.querySelector("[data-cf-loading]")) await frame();
      if (!snapshot || generation !== paint || loading.size || calls.size || line.size || pending.size || (fetches.size && !late)) return;
      const root = document.scrollingElement || document.documentElement;
      send("painted", {
        version: snapshot.version,
        overflow: Math.max(0, root.scrollHeight - innerHeight),
        overflowX: Math.max(0, root.scrollWidth - innerWidth),
      });
    })();
  }

  // Watches, by the same rules as those of /cf/bridge.js. Whatever asks for the same resource with
  // the same arguments and fields shares one watch of the host, its value and the object that the
  // value is. What the host says of all the watches that one change concerns comes in one message,
  // and every listener hears of it in this one task, after all of the values are in place. So React
  // draws them in one commit, and two components never show different values of a field that both
  // have.
  /** @typedef {{loading: boolean, data?: unknown, error?: string, code?: import("../../pagelib/view").PageErrorCode}} WatchState */
  /** @typedef {(value: Reply) => void} Listener */
  /**
   * One watch of the host. `last` is what it said last, and `state` the same for useResource.
   * `ended`: the host has given it up, and says nothing more under this id.
   * `stale`: said for the last target, so it is nothing to begin with for who comes now.
   * @typedef {{id: number, key: string, name: string, args: object, select: unknown, listeners: Set<{hear: Listener}>, last?: Reply, state?: WatchState, ended?: boolean, stale?: boolean}} Watch
   */
  /** As WatchTold (pageWatches.ts), where it says what becomes of the data of a watch that fails. @typedef {{id: number, result: Reply & {revoked?: boolean}, ended?: boolean, cleared?: boolean}} Told */
  /** @type {Map<string, Watch>} */
  const watches = new Map();
  /** @type {Map<number, Watch>} */
  const resources = new Map();
  /** Those that lost their last listener in this task. @type {Set<Watch>} */
  const left = new Set();
  // The host and the daemon have the same limit (pageWatches.ts, resources.go), as does bridge.js.
  // It is there for a page that starts watches and never ends them.
  const maxWatches = 1000;

  /** A text that is the same for arguments with the same members and for the same fields, in whichever order. Throws for what is no JSON. @param {string} name @param {unknown} args @param {unknown} select */
  const watchKey = (name, args, select) => JSON.stringify([name, args, fieldsOf(select)], (_, /** @type {unknown} */ value) =>
    value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) : value);
  /** What is no list of paths stays as it is, for the host to refuse. @param {unknown} select */
  const fieldsOf = select => !Array.isArray(select) || !select.every(path => typeof path === "string") ? select
    : select.length ? [...new Set(select)].sort() : undefined;

  /** @param {Watch} at */
  function startResource(at) {
    if (!snapshot || later) return;
    const { id } = at;
    if (!snapshot.reads.includes(at.name)) {
      told([{ id, result: { ok: false, code: "failed", error: "Resource unavailable" }, ended: true }]);
      return;
    }
    if (artifact && new TextEncoder().encode(JSON.stringify(at.args)).length > 8192) {
      told([{ id, result: { ok: false, code: "invalid", error: "Resource arguments exceed 8 KiB" }, ended: true }]);
      return;
    }
    if (capture) loading.add("resource:" + String(id));
    send("watchResource", { id, command: at.name, args: at.args, version: snapshot.version, ...(at.select !== undefined && { select: at.select }) });
  }

  // A page from before may look for a part of a result where it was. It finds nothing there, as
  // in any version without the part, and the shell says where it is now (lib/removedFeeds.ts).
  // It is no member of the value, so whatever goes through those does not come across it.
  /** By read, the old places. @type {Record<string, string[]>} */
  let oldPlaces = {};
  /** @param {string} name @param {unknown} data */
  function markMoved(name, data) {
    for (const path of oldPlaces[name] ?? []) {
      const names = path.split(".");
      const field = String(names.pop());
      const at = names.reduce((value, key) => /** @type {Record<string, unknown> | undefined} */ (value)?.[key], data);
      if (!at || typeof at !== "object" || Object.hasOwn(at, field)) continue;
      Object.defineProperty(at, field, { get() { tellMoved(name, path); return undefined; } });
    }
  }
  /** @param {string} source @param {string} field */
  function tellMoved(source, field) {
    const key = source + " " + field;
    if (removed.has(key)) return;
    const what = { source, field };
    removed.set(key, what);
    send("removed", what);
  }

  /** What the host says of some watches. @param {Told[]} values */
  function told(values) {
    /** @type {[{hear: Listener}, Reply][]} */
    const hearing = [];
    for (const { id, result, ended, cleared } of values) {
      const at = resources.get(id);
      loading.delete("resource:" + String(id));
      // A picture is of one value of each.
      if (!at || (capture && at.last)) continue;
      const { state } = at;
      const { ok, error, code, revoked } = result;
      let { data } = result;
      // What the last target had is none of this one's.
      if (!ok && data === undefined && !ended && !cleared && !revoked && !at.stale) data = state?.data;
      // A watch that starts again, as after a time behind another tab, gives its value again. An
      // equal one is the same object, so that no component renders for it.
      if (state?.data !== undefined && sameJson(state.data, data)) data = state.data;
      markMoved(at.name, data);
      at.ended = !!ended;
      at.stale = false;
      at.last = data === undefined ? result : { ...result, data };
      if (!state || state.data !== data || state.error !== error || state.code !== code) {
        at.state = { loading: false, ...(data !== undefined && { data }), ...(!ok && { error, code }) };
      }
      for (const listener of at.listeners) hearing.push([listener, at.last]);
    }
    for (const [listener, value] of hearing) {
      // One that another has just ended hears nothing more.
      try { listener.hear(value); } catch (err) { window.reportError(err); }
    }
    reportPaint();
  }

  /** @param {string} key @param {Listener} hear @param {boolean} [current] whether to say what is known already */
  function listen(key, hear, current) {
    const listener = { hear: (/** @type {Reply} */ value) => { if (on) hear(value); } };
    let on = true;
    let at = watches.get(key);
    if (!at && watches.size >= maxWatches) endLeft();
    if (!at && watches.size >= maxWatches) {
      hear({ ok: false, code: "too-many", error: "This page already has " + String(maxWatches) + " watches, the most it may have. End some, or watch only what is in view." });
      return () => {};
    }
    const first = !at;
    if (!at) {
      const [name, args, select] = /** @type {[string, object, unknown?]} */ (JSON.parse(key));
      at = { id: ++seq, key, name, args, select: select ?? undefined, listeners: new Set() };
      watches.set(key, at);
      resources.set(at.id, at);
    }
    const watch = at;
    watch.listeners.add(listener);
    left.delete(watch);
    if (first) startResource(watch);
    else if (watch.ended) {
      // As if the page asked for it alone, since it may work now.
      renumber(watch);
      startResource(watch);
    } else if (current && watch.last && !watch.stale) {
      // After the page has what stops it, as for a value that is still to come.
      const { last } = watch;
      queueMicrotask(() => { if (watch.last === last) listener.hear(last); });
    }
    return () => {
      if (!on) return;
      on = false;
      watch.listeners.delete(listener);
      if (watch.listeners.size || watches.get(key) !== watch) return;
      // A component that is mounted again in this task, as StrictMode and a list in another order
      // do, finds its watch still here.
      if (!left.size) queueMicrotask(endLeft);
      left.add(watch);
    };
  }
  function endLeft() {
    let waited = false;
    for (const watch of left) {
      watches.delete(watch.key);
      resources.delete(watch.id);
      waited = loading.delete("resource:" + String(watch.id)) || waited;
      if (snapshot) send("unwatchResource", { id: watch.id });
    }
    left.clear();
    if (waited) reportPaint();
  }
  /** @param {Watch} watch */
  function renumber(watch) {
    resources.delete(watch.id);
    watch.id = ++seq;
    watch.ended = false;
    resources.set(watch.id, watch);
  }

  /** Not a timer, which a hidden document gets late. @param {() => void} run */
  function nextTask(run) {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      run();
    };
    port2.postMessage(null);
  }

  // What an action did is in the values that came just before its result (PageWatches.settled of
  // the shell). useResource has drawn them by then. A component that keeps them with setState
  // draws in a task that React asks for when it hears them, and its effects run in another.
  /** @param {unknown} ok @param {() => void} goOn */
  function afterValues(ok, goOn) {
    if (ok && resources.size) nextTask(() => { nextTask(goOn); });
    else goOn();
  }

  // Another target for the same document. A call belongs to the target it was made for: it ends
  // as cancelled, and an answer still under way finds nobody. The page hears that while it
  // still has the old target, so what it shows for a failed call never lands on the new one.
  // Promises settle in this task and the new target comes in the next. A call made meanwhile is
  // not sent and ends the same way; a page that keeps making them does not hold the change up.
  /** What the shell says while the page leaves a target. @type {unknown[] | undefined} */
  let later;
  /** @param {() => void} enter */
  function leaveTarget(enter, turns = 8) {
    later ??= [];
    if (endCalls() && turns) {
      nextTask(() => { leaveTarget(enter, turns - 1); });
      return;
    }
    const rest = later;
    later = undefined;
    enter();
    for (const data of rest) {
      try { receive(data); } catch (err) { window.reportError(err); }
    }
  }
  /** Ends every call there is, and says whether there was one. */
  function endCalls() {
    const open = [...[...line, ...calls.values()].map(call => (/** @type {Reply} */ result) => { call.finish(call.answer ?? result); }), ...fetches.values()];
    const acts = [...pending.values()];
    line.clear();
    waiting.clear();
    pending.clear();
    selection = "";
    for (const settle of open) settle({ ok: false, reason: "cancelled", error: "This page was given another target" });
    for (const settle of acts) settle(false);
    return open.length + acts.length > 0;
  }
  // Subscriptions belong to the page, so the ones it had start again, each under another number.
  // That is after the page has dropped those of the old target, and React commits first.
  function restartWatches() {
    const subs = [...watches.values()];
    for (const sub of subs) {
      renumber(sub);
      sub.stale = true;
    }
    return () => {
      queueMicrotask(() => {
        for (const sub of subs) if (sub.listeners.size) startResource(sub);
      });
    };
  }
  // A view that goes away with its target saves after the change, and says for which it does.
  /** @param {"state" | "draft"} field @param {unknown} value @param {unknown} of */
  function keep(field, value, of) {
    if (!snapshot) return;
    const instance = typeof of === "string" ? of : snapshot.instance;
    const values = kept.get(instance);
    if (!values) return;
    values[field] = value;
    if (instance === snapshot.instance) snapshot = { ...snapshot, [field]: value };
    send(field === "state" ? "remember" : "draft", { state: value, instance, write: ++values.writes });
    if (instance === snapshot.instance) tellObservers();
  }

  // Available before DOMContentLoaded so a dashboard can ask for one batch
  // at startup. The host supplies the identity and checks every name again.
  const artifact = document.currentScript?.hasAttribute("data-artifact");
  // A trusted page has the whole API, so every group is allowed. Asking for
  // background.active is still what keeps a hidden tab working. The answer comes
  // with the first snapshot: a page that waits for it goes on to use the API.
  const permissions = Object.freeze({
    /** @param {readonly string[]} groups */
    request(groups) {
      if (groups.includes("background.active")) send("background", {});
      const answer = { ok: true, data: Object.fromEntries(groups.map(name => [name, "allow"])) };
      if (snapshot) return Promise.resolve(answer);
      return new Promise(resolve => {
        const ready = () => {
          listeners.delete(ready);
          resolve(answer);
        };
        listeners.add(ready);
      });
    },
    subscribe() { return () => {}; },
  });

  /** A signal alone is the older form of the options. @template {object} T @param {AbortSignal | (T & {signal?: AbortSignal | undefined}) | undefined} options @returns {Partial<T> & {signal?: AbortSignal | undefined}} */
  const withSignal = options => options && "aborted" in options ? /** @type {Partial<T> & {signal?: AbortSignal}} */ ({ signal: options }) : options ?? {};

  // A prefetch is no call: it waits in no line, counts for nothing and has no answer. So a page
  // that cannot make one now just does not.
  /** @param {string} command @param {object} [args] */
  function prefetch(command, args = {}) {
    if (!snapshot || later || parked || capture) return () => {};
    const id = ++seq;
    if (!snapshot.reads.includes(command)) {
      refusePrefetch(command + " is unavailable");
      return () => {};
    }
    try {
      JSON.stringify(args); // the host needs it as that
      send("prefetch", { id, command, args, version: snapshot.version });
    } catch {
      refusePrefetch("invalid arguments");
    }
    return () => { if (snapshot) send("endPrefetch", { id }); };
  }
  /** @param {string} error */
  function refusePrefetch(error) {
    if (reports++ < 100) send("error", { kind: "error", message: "prefetch: " + error, where: "" });
  }
  let endPullRequest = () => {};
  // The calls of what was removed, and the reads of what moved. They leave the page without data
  // for its next target too.
  /** @type {Map<string, object>} */
  const removed = new Map();

  /** @type {Map<string, import("../../pagelib/view").WindowDialog>} */
  const dialogs = new Map();
  const client = window.cfView = Object.freeze({
    ...(artifact && { permissions }),
    ...(!artifact && {
      dialogs: Object.freeze({
        /** @param {string} name @param {import("../../pagelib/view").WindowDialog} spec */
        register(name, spec) {
          if (!/^[a-zA-Z0-9._-]{1,64}$/.test(name) || (!dialogs.has(name) && dialogs.size >= 32)) throw new TypeError("Invalid dialog name");
          const copy = structuredClone(spec);
          dialogs.set(name, copy);
          return () => { if (dialogs.get(name) === copy) dialogs.delete(name); };
        },
        /** @param {string} name @param {Partial<import("../../pagelib/view").DialogValue>} [initial] @param {AbortSignal} [signal] */
        open(name, initial = {}, signal) {
          const spec = dialogs.get(name);
          if (!spec) return Promise.resolve({ ok: false, reason: "failed", error: "Unknown dialog" });
          return call("dialog", name, { spec, initial }, signal);
        },
      }),
      /** @param {readonly import("../../pagelib/view").TabMenuItem[]} items */
      setTabMenu(items) {
        if (items.length > 12 || new Set(items.map(i => i.id)).size !== items.length ||
            items.some(i => !/^[a-zA-Z0-9._-]{1,64}$/.test(i.id) || !i.label.trim() || i.label.length > 80 ||
              /[\p{Cc}\p{Cf}]/u.test(i.label) || typeof i.onSelect !== "function")) throw new TypeError("Invalid tab menu");
        const revision = ++menuRevision;
        menu = items.map(item => ({ ...item }));
        publishMenu();
        return () => {
          if (menuRevision !== revision) return;
          menuRevision++;
          menu = [];
          publishMenu();
        };
      },
      /** @param {Record<string, unknown>} change */
      rememberShared(change) {
        // As the shell keeps it: JSON, without the members set to undefined.
        const json = /** @type {string | undefined} */ (JSON.stringify(change));
        const patch = /** @type {Record<string, unknown> | null} */ (JSON.parse(json ?? "null"));
        if (typeof patch !== "object" || !patch || Array.isArray(patch)) throw new TypeError("rememberShared takes an object with the values to change");
        if (!snapshot) return false;
        const values = Object.fromEntries(Object.entries({ ...shared, ...patch }).filter(([, value]) => value !== null));
        // The shell would not hear of a message that is too long, and this page would wait for its answer.
        if (Math.max(jsonBytes(values), jsonBytes(patch)) > maxShared) {
          if (reports++ < 100) send("error", { kind: "error", message: "rememberShared: the values of a surface take at most 8 KiB together, so nothing was changed", where: "" });
          return false;
        }
        shared = values;
        snapshot = { ...snapshot, shared };
        send("shared", { patch, seq: ++sharedWrites });
        tellObservers();
        return true;
      },
      // The location changes once the tab has it, in another snapshot.
      /** @param {import("../../pagelib/view").LocationChange} change @param {string} [instance] */
      setLocation(change, instance) {
        const json = /** @type {string | undefined} */ (JSON.stringify(change));
        const asked = /** @type {unknown} */ (JSON.parse(json ?? "null"));
        if (typeof asked !== "object" || !asked || Array.isArray(asked)) throw new TypeError("setLocation takes an object with the members to change");
        const of = typeof instance === "string" ? instance : snapshot?.instance;
        if (of !== undefined && kept.has(of)) send("location", { change: asked, instance: of });
      },
      /** @param {AbortSignal} [signal] */
      dictate(signal) { return call("dictate", "dictate", {}, signal); },
      /** @param {string} method */
      selectMergeMethod(method) { send("reviewPreference", { action: "method", method, version: snapshot?.version }); },
      /** @param {string} login @param {string} kind */
      forgetReviewer(login, kind) { send("reviewPreference", { action: "forget", login, kind, version: snapshot?.version }); },
    }),
    fetch: fetchPage,
    credentials: Object.freeze({
      /** @param {string} key @param {AbortSignal} [signal] */
      status(key, signal) { return call("credentialStatus", key, {}, signal); },
      /** @param {string} key @param {AbortSignal} [signal] */
      configure(key, signal) { return call("credential", key, {}, signal); },
      /** @param {string} key @param {string} origin @param {AbortSignal} [signal] */
      connect(key, origin, signal) { return call("credential", key, { origin }, signal); },
      /** @param {string} key @param {string} url @param {AbortSignal} [signal] */
      fetch(key, url, signal) { return call("credentialFetch", key, { url }, signal); },
    }),
    /** @param {string} name @param {object | undefined} args @param {Listener} listener @param {import("../../pagelib/view").SelectOptions<string>} [options] */
    watch(name, args, listener, options) {
      // It never calls back before it returned, as the caller has nothing yet to end it with.
      let returned = false;
      let on = true;
      const hear = (/** @type {Reply} */ value) => {
        if (returned) listener(value);
        else queueMicrotask(() => { if (on) listener(value); });
      };
      let stop = () => {};
      try { stop = listen(watchKey(name, args ?? {}, options?.select), hear, true); } catch {
        hear({ ok: false, code: "invalid", error: "Invalid resource arguments" });
      }
      returned = true;
      return () => {
        on = false;
        stop();
      };
    },
    // For useResource, whose components share the state of a watch as well as the watch.
    watchKey,
    /** @param {string} key @returns {{get: () => WatchState, subscribe: (notify: () => void) => () => void}} */
    watched(key) {
      // What this component had stays while a watch that starts again has nothing yet.
      /** @type {WatchState} */
      let shown = { loading: true };
      return {
        get() {
          const at = watches.get(key);
          if (at?.state && !at.stale) shown = at.state;
          return shown;
        },
        subscribe: notify => listen(key, value => {
          // Refused before there was a watch, so nobody follows what it had before.
          if (!watches.has(key)) shown = { loading: false, error: value.error, code: value.code };
          notify();
        }),
      };
    },
    /** @param {string} command @param {object} [args] @param {AbortSignal | import("../../pagelib/view").ReadOptions<string>} [options] */
    read(command, args = {}, options) {
      const { signal, select } = withSignal(options);
      return call("read", command, args, signal, { select });
    },
    /** @param {string} command @param {object} [args] @param {AbortSignal | import("../../pagelib/view").InvokeOptions} [options] */
    invoke(command, args = {}, options) {
      const { signal, yes } = withSignal(options);
      return call("invoke", command, args, signal, { yes: yes === true });
    },
    /** @param {string} name @param {object} input @param {AbortSignal} [signal] */
    request(name, input, signal) {
      // Check before postMessage so input exceeding the frame's message
      // budget gets a useful reply instead of a timeout.
      try {
        const json = JSON.stringify(input);
        if (json.startsWith("{") && new TextEncoder().encode(json).length <= 8192) {
          return call("request", name, input, signal);
        }
      } catch {
        // Cyclic or otherwise non-JSON input.
      }
      return Promise.resolve({ ok: false, reason: "failed", error: "Expected a JSON object up to 8 KiB" });
    },
    /** @param {() => void} listener */
    observe(listener) {
      observers.add(listener);
      return () => observers.delete(listener);
    },
    prefetch,
    /** @param {import("../../pagelib/view").PullRequestTarget | null} target */
    prefetchPullRequest(target) {
      endPullRequest();
      endPullRequest = target ? prefetch("pr.detail", target) : () => {};
    },
    getSnapshot() { return snapshot ?? null; },
    // Internal snapshots for @cf/view. A detail never needs a list copy.
    /** @param {(snapshot: Snapshot) => void} listener */
    subscribe(listener) {
      listeners.add(listener);
      if (snapshot) listener(snapshot);
      return () => listeners.delete(listener);
    },
    // Removed. A page that still calls it, or useEvent of @cf/view, gets no data but goes on, and
    // the shell says what to use in its place (lib/removedFeeds.ts).
    /** @param {unknown} source @param {unknown} [_listener] @param {(failure: {error: string}) => void} [onError] @param {"cfView.on" | "useEvent"} [call] */
    on(source, _listener, onError, call = "cfView.on") {
      const at = { call, source: String(source).slice(0, 100) };
      removed.set(call + " " + at.source, at);
      send("removed", at);
      console.error(`${call}(${JSON.stringify(String(source))}): ${call} was removed; use ${call === "useEvent" ? "useResource" : "cfView.watch"}`);
      if (typeof onError === "function") queueMicrotask(() => { onError({ error: call + " was removed from Code Foundry" }); });
      return () => {};
    },
    /** @param {"terminal" | "thread"} kind */
    open(kind) {
      return this.act("open-" + kind);
    },
    /** @param {unknown} state @param {string} [instance] */
    remember(state, instance) { keep("state", state, instance); },
    /** @param {unknown} draft @param {string} [instance] */
    rememberDraft(draft, instance) { keep("draft", draft, instance); },
    // For @cf/view, which puts one value into those of the target it was rendered for.
    /** @param {string} [instance] */
    valuesOf(instance = snapshot?.instance) { return instance === undefined ? undefined : kept.get(instance); },
    /** @param {string} key @returns {Promise<boolean>} */
    act(key) {
      if (!snapshot || !snapshot.actions.includes(key) || pending.size >= 8) return Promise.resolve(false);
      const { version } = snapshot;
      const id = ++seq;
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          resolve(false);
        }, 16500); // the shell's 15 s, and then its wait for the watches
        pending.set(id, (ok) => {
          clearTimeout(timer);
          resolve(ok);
        });
        if (!later) send("act", { id, key, version });
      });
    },
  });

  // The same two as /cf/bridge.js gives a page in a frame, so that reading and watching is
  // written one way in every page. A page may have a cf of its own.
  window.cf = { read: client.read, watch: client.watch };

  // Our own jump to the top of another target is no place of the reader's. Events come once a
  // frame: one that finds the document elsewhere is of the page or the reader, who went on.
  let jumped = false;
  const here = () => ({ x: window.scrollX, y: window.scrollY });
  /** Where the document was when we last knew. */
  let seen = { x: 0, y: 0 };
  /** @param {number} left @param {number} top */
  function scrollToPlace(left, top) {
    window.scrollTo({ left, top, behavior: "instant" });
    seen = here();
  }
  function scrollToTop() {
    if (!window.scrollX && !window.scrollY) return;
    jumped = true;
    scrollToPlace(0, 0);
  }
  function keepScroll() {
    seen = here();
    const values = snapshot && kept.get(snapshot.instance);
    if (!values || ((values.scroll?.x ?? 0) === seen.x && (values.scroll?.y ?? 0) === seen.y)) return;
    values.scroll = seen;
    send("scroll", { ...seen, write: ++values.writes });
  }
  // React and the initial event snapshot may arrive after the document
  // loads. Wait for enough content, but never fight a user's own scroll.
  /** Ends the wait, if there is one. @type {(() => void) | undefined} */
  let stopRestoring;
  /** @param {{x: number, y: number} | undefined} position */
  function restoreScroll({ x, y } = { x: 0, y: 0 }) {
    if (!x && !y) return;
    const stop = () => {
      observer.disconnect();
      clearTimeout(timer);
      for (const type of ["wheel", "touchstart", "keydown"]) removeEventListener(type, stop);
      stopRestoring = undefined;
    };
    const observer = new ResizeObserver(() => {
      const root = document.scrollingElement || document.documentElement;
      if (root.scrollHeight - root.clientHeight < y || root.scrollWidth - root.clientWidth < x) return;
      stop();
      scrollToPlace(x, y);
    });
    const timer = setTimeout(stop, 5000);
    for (const type of ["wheel", "touchstart", "keydown"]) addEventListener(type, stop, { passive: true });
    stopRestoring = stop;
    observer.observe(document.documentElement);
    // A remote script in the head can hold up the body.
    const body = document.querySelector("body");
    if (body) observer.observe(body);
  }
  addEventListener("scroll", () => {
    const own = jumped && !window.scrollX && !window.scrollY;
    jumped = false;
    if (own) return;
    stopRestoring?.();
    keepScroll();
  }, { passive: true });

  /** @typedef {Snapshot & {type: "cf:view:snapshot", capture?: boolean, scheme: string, theme: Record<string, string>, scroll?: {x: number, y: number}, writes?: number, covered?: boolean, moved?: Record<string, string[]>}} Update */
  host.onmessage = (e) => { receive(e.data); };
  /** @param {unknown} data */
  function receive(data) {
    if (later) {
      later.push(data);
      return;
    }
    const msg = /** @type {Update | {type: "cf:view:tabSelected", id: string, revision: number, selection: string} | {type: "cf:view:ping", id: number} | {type: "cf:view:shared", values: Record<string, unknown>, seq: number} | {type: "cf:view:response", id: number, result: Reply, selection?: string} | {type: "cf:view:resource", id: number, result: Reply, values?: Told[]} | {type: "cf:view:result", id: number, ok: boolean} | {type: "cf:view:held", id: number} | {type: "cf:view:prefetchRefused", error: string} | {type: "cf:view:resume"} | null} */ (data);
    if (msg?.type === "cf:view:tabSelected" && !artifact && !capture && msg.revision === menuRevision) {
      const item = menu.find(i => i.id === msg.id);
      if (!item || item.disabled) return;
      selection = msg.selection;
      try { item.onSelect(); } finally { selection = ""; }
    } else if (msg?.type === "cf:view:ping") {
      send("pong", { id: msg.id });
    } else if (msg?.type === "cf:view:result") {
      const act = pending.get(msg.id);
      pending.delete(msg.id);
      if (act) afterValues(msg.ok, () => { act(msg.ok); });
      reportPaint();
    } else if (msg?.type === "cf:view:resource") {
      // Without values it is the answer to one that the host does not start.
      told(msg.values ?? [{ id: msg.id, result: msg.result, ended: !msg.result.ok }]);
    } else if (msg?.type === "cf:view:response") {
      fetches.get(msg.id)?.(msg.result);
      // Only the first continuation of a confirmed dialog inherits its gesture.
      if (msg.selection && calls.has(msg.id)) selection = msg.selection;
      const call = calls.get(msg.id);
      if (call) {
        call.answer = msg.result;
        afterValues(msg.result.ok && call.acts, () => { call.finish(msg.result); });
      }
      if (msg.selection) queueMicrotask(() => { selection = ""; });
      reportPaint();
    } else if (msg?.type === "cf:view:prefetchRefused") {
      refusePrefetch(msg.error);
    } else if (msg?.type === "cf:view:held") {
      parked = true;
      calls.get(msg.id)?.hold();
    } else if (msg?.type === "cf:view:resume") {
      parked = false;
      pumpCalls();
    } else if (msg?.type === "cf:view:shared") {
      if (msg.seq < sharedWrites || JSON.stringify(msg.values) === JSON.stringify(shared)) return;
      shared = msg.values;
      if (!snapshot || artifact) return;
      snapshot = { ...snapshot, shared };
      tellListeners();
      tellObservers();
    } else if (msg?.type === "cf:view:snapshot") {
      if (snapshot && snapshot.instance !== msg.instance) leaveTarget(() => { show(msg); });
      else show(msg);
    }
  }
  // The shell covers a document that another tab had until it hears that the new target is on
  // screen. Before that it hears that the page came to it at all, or it opens a new document.
  // A script that throws meanwhile did not set the page up for the target: what the page still
  // shows is of the old one, and the shell must not uncover that.
  /** @param {string} instance */
  function tellDrawn(instance) {
    send("entered", { instance });
    drawn = false;
    // React puts off what is not urgent by a task, which it asks for after the page has heard of
    // the target. So the frame is the one after the second task, and "after" it is a third.
    nextTask(() => {
      nextTask(() => {
        requestAnimationFrame(() => {
          nextTask(() => {
            send("drawn", { instance });
            draw();
          });
        });
      });
    });
  }
  // The native relay does not keep the order of an object's members.
  /** @param {unknown} a @param {unknown} b @returns {boolean} */
  function sameJson(a, b) {
    if (a === b || typeof a !== "object" || typeof b !== "object" || !a || !b) return a === b;
    const [left, right] = [/** @type {Record<string, unknown>} */ (a), /** @type {Record<string, unknown>} */ (b)];
    const names = Object.keys(left);
    return Array.isArray(a) === Array.isArray(b) && names.length === Object.keys(right).length &&
      names.every(name => Object.hasOwn(right, name) && sameJson(left[name], right[name]));
  }
  /** @param {Update} msg */
  function show(msg) {
    if (msg.covered) tellDrawn(msg.instance);
    const root = document.documentElement;
    root.style.colorScheme = msg.scheme;
    for (const [key, value] of Object.entries(msg.theme)) root.style.setProperty(key, value);
    const same = sameJson(snapshot?.location, msg.location);
    const moved = !!snapshot && snapshot.instance !== msg.instance;
    if (!moved && same && snapshot?.version === msg.version && JSON.stringify(snapshot.controls) === JSON.stringify(msg.controls)) return;
    const initial = !snapshot;
    capture = !!msg.capture;
    if (initial && capture) limitRemote();
    if (moved) {
      // A scroll of the old target whose event is still to come. Without one, a place that the
      // document never got back to stays as it was saved.
      if (window.scrollX !== seen.x || window.scrollY !== seen.y) keepScroll();
      stopRestoring?.();
      scrollToTop();
    }
    // A model update can be in flight when the user edits a local value.
    // Only a new document or target needs the shell's initial state.
    let values = kept.get(msg.instance);
    if (!values || ((initial || moved) && values.writes <= (msg.writes ?? 0))) {
      values = { state: msg.state, draft: msg.draft, ...(msg.scroll && { scroll: msg.scroll }), writes: values?.writes ?? msg.writes ?? 0 };
    }
    kept.delete(msg.instance);
    kept.set(msg.instance, values);
    if (kept.size > maxKept) kept.delete(/** @type {string} */ (kept.keys().next().value));
    if (initial || moved) restoreScroll(values.scroll);
    const location = same && !moved ? snapshot?.location : msg.location;
    oldPlaces = msg.moved ?? {};
    snapshot = { ...(msg.controls && { controls: msg.controls }), instance: msg.instance, inHostTab: msg.inHostTab, version: msg.version, model: msg.model, actions: msg.actions, requests: msg.requests, ...(location !== undefined && { location }), state: values.state, draft: values.draft, ...(!artifact && { shared }), reads: msg.reads, commands: msg.commands };
    if (initial) publishMenu();
    pumpFetches();
    pumpCalls();
    if (initial) for (const sub of [...watches.values()]) startResource(sub);
    const restart = moved ? restartWatches() : undefined;
    tellListeners();
    tellObservers();
    restart?.();
    if (moved) for (const at of removed.values()) send("removed", at);
    if (initial) draws();
    reportPaint();
  }
  addEventListener("keydown", (e) => {
    if (!e.isTrusted || e.isComposing || e.repeat || e.defaultPrevented || !(e.metaKey || e.ctrlKey || e.key === "Escape")) return;
    host.postMessage({ type: "cf:chord", key: e.key, code: e.code, meta: e.metaKey, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey });
  });
  // An uncaught failure ends a document only if it leaves nothing to show. A page that has
  // drawn its content stays up, and the shell lists the failure for whoever is debugging it.
  // A picture of a page that failed is never taken.
  let started = false;
  let drawn = false;
  let reports = 0;
  // A script that did not load is a "load", with its URL for a message. One from the network
  // can be missing for reasons of the network, so the page is judged by what it shows.
  /** @typedef {{ kind: "error" | "rejection" | "load", message: string, where: string, event: Event, remote?: boolean }} Problem */
  /** @type {Problem[]} */
  let held = [];
  /** @param {Problem} problem */
  function failed({ kind, message, where }) { send("failed", { kind, message, where }); }
  function content() {
    const body = document.querySelector("body");
    if (!body) return false;
    if (body.innerText.trim()) return true;
    return [...body.querySelectorAll("img,svg,canvas,video,input,textarea,select,button")].some(el => {
      const { width, height } = el.getBoundingClientRect();
      return width > 0 && height > 0;
    });
  }
  /** @param {boolean} last */
  function judge(last) {
    // The page's own handler may have taken it.
    held = held.filter(problem => !problem.event.defaultPrevented);
    if (!held.length) return;
    if (content()) {
      // A failure in a loop must not flood the shell.
      for (const { kind, message, where } of held) if (reports++ < 100) send("error", { kind, message, where });
      held = [];
    } else if (last) failed(held[0]);
  }
  function weigh() {
    // React empties a root that threw, so look after the current work. A page
    // can also still be loading what it shows.
    setTimeout(judge, 50, false);
    setTimeout(judge, 2000, true);
  }
  /** @param {Problem} problem */
  function fail(problem) {
    // A script that throws before anything is drawn did not finish setting the page up. A
    // rejection says less: offline, a fetch can fail before the page had a chance to draw.
    if ((capture && !problem.remote) || (!drawn && problem.kind === "error")) {
      failed(problem);
      return;
    }
    if (held.length < 20) held.push(problem);
    if (drawn) weigh();
  }
  function draws() {
    if (!started || !snapshot || drawn) return;
    const broken = capture && held.find(problem => !problem.remote);
    if (broken) failed(broken);
    requestAnimationFrame(() => { requestAnimationFrame(draw); });
    // A hidden document gets no frames.
    setTimeout(draw, 1000);
  }
  function draw() {
    if (drawn) return;
    drawn = true;
    if (held.length) weigh();
  }
  /** @param {unknown} text */
  function clip(text) {
    try { return String(text).slice(0, 1000); } catch { return "An error without a message"; }
  }
  // The first place of the page's own in an error's stack. The library that called it is not it.
  /** @param {unknown} error */
  function place(error) {
    const stack = error instanceof Error && typeof error.stack === "string" ? error.stack.slice(0, 20_000) : "";
    return clip(stack.match(/[a-z-]+:\/\/\S+?:\d+:\d+/g)?.find(at => !at.startsWith("cf-sdk:")) ?? "");
  }
  addEventListener("error", event => {
    if (!(event instanceof ErrorEvent)) return;
    const { message, filename, lineno, colno } = event;
    const at = filename ? clip(filename + ":" + String(lineno) + ":" + String(colno)) : "";
    fail({ kind: "error", message: clip(message || "Script error."), where: place(event.error) || at, event });
  });
  // A script that is not there, or imports one that is not, only says so on its own element,
  // where nothing bubbles. One with a handler of its own has a page that knows what to do.
  addEventListener("error", event => {
    const el = /** @type {Partial<HTMLScriptElement> | null} */ (event.target);
    if (el?.localName !== "script" || !el.src || el.onerror) return;
    fail({ kind: "load", message: clip(el.src), where: "", event, remote: /^https?:/.test(el.src) });
  }, true);
  addEventListener("unhandledrejection", event => {
    const reason = /** @type {unknown} */ (event.reason);
    fail({ kind: "rejection", message: clip(reason), where: place(reason), event });
  });
  // A slow remote script must not look like a document that never starts.
  function ready() {
    if (started) return;
    started = true;
    send("ready");
    draws();
  }
  addEventListener("DOMContentLoaded", ready, { once: true });
  setTimeout(() => {
    if (started) return;
    send("loading");
    // WebKit draws no frame while a script or style holds up the first
    // paint. The shell keeps its placeholder over the document until then.
    requestAnimationFrame(ready);
  }, 1500);
})();
