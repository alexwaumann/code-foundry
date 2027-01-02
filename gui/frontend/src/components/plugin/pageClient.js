// Injected before the author's script in the isolated document. The host
// checks all input independently. No Wails or thread-page bridge lives here.
(() => {
  "use strict";
  // What this client and that of a page in a frame have in common (internal/bridge/calls.js).
  const before = /** @type {{__cfCalls?: import("./pageCalls").PageCalls}} */ (/** @type {unknown} */ (window));
  const common = /** @type {import("./pageCalls").PageCalls} */ (before.__cfCalls);
  delete before.__cfCalls;
  const { limits, failure } = common;
  // ⌘F and its like (internal/preview/find.js), which listens for the app's keys from here on, before the page.
  const parts = /** @type {{__cfFind?: import("./pageCalls").PageFind}} */ (/** @type {unknown} */ (window));
  const find = /** @type {import("./pageCalls").PageFind} */ (parts.__cfFind)({ send: (type, fields) => { send(type, fields); }, chord: e => { chord(e); }, nextTask: common.nextTask });
  delete parts.__cfFind;
  /** @typedef {{instance: string, inHostTab: boolean, version: number, model: unknown, location?: unknown, state: unknown, draft: unknown, shared?: Record<string, unknown>, reads: string[], commands: string[], actions: string[], requests: string[]}} Snapshot */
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
  // The isolated host world receives this one transfer before author code
  // runs. Keep replies off the document's public message event stream.
  const { port1: host, port2 } = new MessageChannel();
  window.postMessage("cf:view:connect", "*", [port2]);
  /** @type {readonly import("../../pagelib/view").TabMenuItem[]} */
  let menu = [];
  let menuRevision = 0;
  function publishMenu() {
    if (!snapshot || !menuRevision || capture) return;
    send("tabMenu", { revision: menuRevision, items: menu.map(({ id, label, disabled, copy }) => ({ id, label, disabled: !!disabled, ...(copy && { copy }) })) });
  }
  // The page's own Save (onSave), and the number of its handler, which the host names when it asks:
  // a save asked of one that has gone is not given to the next.
  /** @type {(() => void) | null} */
  let saver = null;
  let saveRevision = 0;
  function publishSave() {
    if (!snapshot || !saveRevision || capture) return;
    send("saves", { revision: saver ? saveRevision : 0 });
  }
  // Text typed in the page that Code Foundry does not hold (useUnsavedText from a keystroke until
  // its hand-in is answered, while another tab's is newer, or when a hand-in failed): the tab stays
  // loaded, has its dot and asks before it closes. Not in the public client: a page that edits the
  // file of its tab has it through the hook. A mark, never the text; the number of those that hold
  // some, and how each hands its text in when the host asks before a close (cf:view:handIn).
  let unheld = 0;
  let unheldSaid = false;
  /** @type {Set<() => Promise<boolean>>} */
  const handIns = new Set();
  /** @param {number} id */
  function handInAll(id) {
    const all = [...handIns].map(handIn => Promise.resolve().then(handIn).then(Boolean, () => false));
    // One that cannot hand in (a page built before this) leaves its text unheld.
    const every = handIns.size === unheld;
    void Promise.all(all).then(held => { send("handedIn", { id, held: every && held.every(Boolean) }); });
  }
  function publishUnheld() {
    if (!snapshot || capture || unheldSaid === unheld > 0) return;
    unheldSaid = unheld > 0;
    send("unheld", { on: unheldSaid });
  }
  /**
   * The watches asked for in this task, by id, which go to the app in one message: so a page's
   * first stream starts with every watch of its first render. Sent at the end of the task, or
   * before anything else that the page says.
   * @type {Map<number, object>}
   */
  const toWatch = new Map();
  // Every message names the target it is for. Versions start again with each, so the shell
  // could not tell a late call by its version.
  /** @param {string} type @param {object} [fields] */
  const send = (type, fields) => {
    // What comes next waits for the watches asked for before it: an action's result waits for the
    // watches that the app knows of, so the page reads its own write.
    sendWatches();
    host.postMessage({ type: "cf:view:" + type, ...(snapshot && { instance: snapshot.instance }), ...fields });
  };
  function sendWatches() {
    if (!toWatch.size) return;
    /** @type {object[]} */
    const list = [];
    for (const [id, watch] of toWatch) {
      // One that ended in the task that began it is not asked for at all (endLeft).
      const at = resources.get(id);
      if (at && left.has(at)) at.unasked = true;
      else list.push(watch);
    }
    toWatch.clear();
    if (list.length) host.postMessage({ type: "cf:view:watchResources", ...(snapshot && { instance: snapshot.instance }), watches: list });
  }

  /** @param {KeyboardEvent} e */
  function chord(e) {
    host.postMessage({ type: "cf:chord", key: e.key, code: e.code, meta: e.metaKey, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey });
  }

  /** @typedef {import("../../pagelib/result").PageResult<unknown>} Reply */
  /**
   * A call in the line or with the host. finish: own says that it ended by itself, so there is no
   * answer for those that wait with it. answer: what an action ended with, until the page hears it.
   * @typedef {{start: () => void, hold: () => void, finish: (result: Reply, own?: boolean) => void, answer?: Reply, done: boolean, read: boolean, acts: boolean, connected: () => boolean, asks: unknown, same: Waiting[]}} Waiting
   */
  /** @type {Map<number, Waiting>} */
  const calls = new Map();
  // The host runs limits.calls of a page at once and refuses the next, so the rest wait here.
  // An action never waits for one that is running: the host takes it only just after the
  // click it came from. So reads leave it two places. The daemon takes 32 calls a second from
  // a plugin, and reads start at a pace that leaves room in that too.
  const maxReadsPerSecond = 24;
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
    if (parked || reading >= limits.reads || calls.size >= limits.calls) return false;
    const wait = readTimes.length < maxReadsPerSecond ? 0 : 1000 - (performance.now() - readTimes[0]);
    if (wait > 0) pace ??= setTimeout(() => { pace = undefined; pumpCalls(); }, wait);
    return wait <= 0;
  }
  function pumpCalls() {
    if (later) return;
    for (const call of line) {
      if (!call.connected() || !(call.read ? readRoom() : calls.size < limits.calls)) continue;
      line.delete(call);
      call.start();
    }
  }
  /** @param {"read" | "watch"} method @param {string} name */
  const named = (method, name) => "cf." + method + "(" + JSON.stringify(name) + ")";
  // A call that is refused here is one the shell never hears of, and a check of the page lists it.
  // Before the snapshot the page does not know whether this is one.
  /** @template {Reply} T @param {string} call @param {T} result @returns {T} */
  function refused(call, result) {
    if (!snapshot || capture) send("refused", { call, code: result.ok ? "" : result.code, error: result.ok ? "" : result.error });
    return result;
  }
  /** @typedef {import("../../pagelib/view").CallOptions} CallOptions */
  // A call whose options are not { signal } is refused, as read and invoke refuse them.
  /** @param {unknown} options @param {() => Promise<Reply>} run @returns {Promise<Reply>} */
  function optioned(options, run) {
    const wrong = common.wrongOptions(options);
    return wrong ? Promise.resolve(wrong) : run();
  }
  /** @param {"read"|"invoke"|"act"|"request"|"credential"|"credentialStatus"|"credentialFetch"} type @param {string} command @param {object} args @param {AbortSignal} [signal] @param {{yes?: boolean, ask?: boolean, pick?: boolean, select?: unknown}} [more] @returns {Promise<Reply>} */
  function call(type, command, args, signal, { yes, ask, pick, select } = {}) {
    const read = type === "read" || type === "credentialStatus" || type === "credentialFetch";
    const credential = type === "credential" || type === "credentialStatus" || type === "credentialFetch";
    if (signal?.aborted) return Promise.resolve(common.cancelled());
    // An artifact may read inside its first script, before DOMContentLoaded.
    // The host still checks the operation.
    const connected = () => !!snapshot || (artifact && type === "read");
    const available = () => {
      const allowed = type === "read" ? snapshot?.reads : type === "request" ? snapshot?.requests : type === "act" ? snapshot?.actions : snapshot?.commands;
      return credential ? artifact || !capture
        : !snapshot || allowed?.includes(command);
    };
    // A name that is wrong stays wrong. What needs a page on screen works in another place.
    const unavailable = () => type === "read" ? failure("invalid", "there is no read " + JSON.stringify(command))
      : type === "invoke" ? failure("invalid", "there is no action " + JSON.stringify(command))
      : type === "request" ? failure("invalid", "the page's backend declares no request " + JSON.stringify(command))
      : type === "act" ? failure("invalid", "the page's backend offers no action " + JSON.stringify(command) + " now")
      : failure("unavailable", "this is not available here");
    if (credential && (typeof command !== "string" || !/^[A-Za-z0-9._-]{1,128}$/.test(command))) return Promise.resolve(failure("invalid", "the key of a credential is at most 128 letters, digits, dots, dashes and underscores"));
    if (connected() && !available()) return Promise.resolve(refused(type === "read" ? named("read", command) : command, unavailable()));
    const waits = read || !connected();
    const asks = { type, command, args, select };
    const like = read && parked ? [...line].find(call => common.same(call.asks, asks)) : undefined;
    if (!waits && calls.size >= limits.calls) return Promise.resolve(failure("too-many", "this page already has " + String(limits.calls) + " reads and actions running, the most it may have"));
    if (waits && !like && line.size >= limits.waiting) return Promise.resolve(common.tooManyWaiting());
    return new Promise((resolve) => {
      // Its number once the host has it.
      let id = 0;
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let timer;
      /** It waits for a read that the window makes for the page (priming). @type {(() => void) | undefined} */
      let unprime;
      const leave = () => {
        clearTimeout(timer);
        unprime?.();
        unprime = undefined;
        line.delete(waiting);
        if (calls.delete(id) && read) reading--;
      };
      /** @param {Reply} result */
      const finish = (result, own = false) => {
        if (waiting.done) return;
        waiting.done = true;
        signal?.removeEventListener("abort", abort);
        leave();
        resolve(result);
        const same = waiting.same.filter(call => !call.done);
        if (!own) for (const call of same) call.finish(structuredClone(result));
        else if (same.length) {
          const [next, ...rest] = same;
          next.same.push(...rest);
          line.add(next);
        }
        pumpCalls();
      };
      /** @param {Reply} result */
      const stop = (result) => {
        if (id) send(read ? "cancelRead" : "cancelInvoke", { id });
        finish(result, true);
        reportPaint();
      };
      const hold = () => {
        leave();
        id = 0;
        line.add(waiting);
      };
      const abort = () => { stop(common.cancelled()); };
      const start = () => {
        clearTimeout(timer);
        if (!available()) {
          finish(refused(type === "read" ? named("read", command) : command, unavailable()));
          return;
        }
        if (type === "read" && select === undefined && (priming.size || primedReads.size)) {
          const key = primeKey(command, args);
          const value = primedReads.get(key);
          if (value) {
            primedReads.delete(key);
            finish(value);
            return;
          }
          const waiters = priming.get(key);
          if (waiters) {
            // Not a call of its own while it waits: the window's read of the same is under way.
            /** @param {Reply | undefined} result */
            const hear = (result) => {
              unprime = undefined;
              if (waiting.done) return;
              if (result) finish(result);
              else {
                line.add(waiting);
                pumpCalls();
              }
            };
            waiters.add(hear);
            unprime = () => { waiters.delete(hear); };
            return;
          }
        }
        id = ++seq;
        if (read) {
          reading++;
          readTimes.push(performance.now());
          if (readTimes.length > maxReadsPerSecond) readTimes.shift();
        }
        // The host bounds each of its calls to the daemon by itself, and has the result of an act or a
        // request wait for the watches after that (PageWatches.settled). An action has no limit here:
        // it may wait for the user's answer, which takes as long as they take.
        const ms = type === "credential" ? limits.invokeMs : type === "request" || type === "act" ? 17500 : limits.readMs;
        timer = type === "invoke" ? undefined : setTimeout(() => { stop(common.timedOut(command, ms)); }, ms);
        calls.set(id, waiting);
        // What the page does may change what came with the mount: a read changes nothing.
        if (!read && (primed.size || priming.size || primedReads.size)) forgetPrimed();
        try {
          send(type, { id, version: snapshot?.version ?? 1, command, args, ...(yes && { yes }), ...(ask && { ask }), ...(pick && { pick }), ...(select !== undefined && { select }) });
        } catch {
          finish(failure("invalid", "these arguments cannot be sent"));
        }
      };
      /** @type {Waiting} */
      const waiting = { start, hold, finish, done: false, read, acts: type === "invoke" || type === "request" || type === "act", connected, asks, same: [] };
      signal?.addEventListener("abort", abort, { once: true });
      if (!connected()) timer = setTimeout(() => { if (!connected()) stop(failure("unavailable", "Code Foundry did not answer this page")); }, connectWait);
      if (like) like.same.push(waiting);
      else line.add(waiting);
      pumpCalls();
    });
  }

  // Requests made by the daemon, where no CORS check applies. They wait in
  // their own line, so a burst of them cannot use up the eight host calls.
  /** @type {Map<number, (result: Reply) => void>} */
  const fetches = new Map();
  /** @type {Map<number, object>} */
  const waiting = new Map();
  function pumpFetches() {
    if (!snapshot || later) return;
    for (const [id, args] of waiting) {
      if (fetches.size - waiting.size >= limits.fetches) return;
      waiting.delete(id);
      send("fetch", { id, args });
    }
  }
  /** @param {string | URL} url @param {import("../../pagelib/view").PageFetchInit} [init] @returns {Promise<import("../../pagelib/result").PageResult<import("../../pagelib/result").PageFetchResponse>>} */
  function fetchPage(url, init) {
    const request = common.request(url, init);
    if (request.failure) return Promise.resolve(request.failure);
    const { args, host } = request;
    const signal = init?.signal;
    if (signal?.aborted) return Promise.resolve(common.cancelled());
    const id = ++seq;
    return new Promise(resolve => {
      /** @param {Reply} result */
      const stop = result => {
        if (!waiting.delete(id)) send("cancelFetch", { id });
        fetches.get(id)?.(result);
      };
      const abort = () => { stop(common.cancelled()); };
      // The daemon's own timeout answers first. This also ends the wait
      // for a place and for the host.
      const timer = setTimeout(() => { stop(common.timedOut(host, args.timeout)); }, args.timeout + limits.fetchGraceMs);
      fetches.set(id, result => {
        fetches.delete(id);
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        resolve(common.answered(host, /** @type {import("../../pagelib/result").PageResult<import("./pageCalls").FetchAnswer>} */ (result)));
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
      if (!snapshot || generation !== paint || loading.size || calls.size || line.size || (fetches.size && !late)) return;
      const root = document.scrollingElement || document.documentElement;
      send("painted", {
        version: snapshot.version,
        overflow: Math.max(0, root.scrollHeight - innerHeight),
        overflowX: Math.max(0, root.scrollWidth - innerWidth),
      });
    })();
  }

  // Watches, by the same rules as those of bridge.js. Whatever asks for the same resource with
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
   * `later`: when the host said that its value for a change of which others have come is still
   * to come, until that value is there.
   * `unasked`: it ended before its list went, so the app never had it.
   * `primed`: what it said last came with the mount (primed), not from its own answer.
   * @typedef {{id: number, key: string, name: string, args: object, select: unknown, listeners: Set<{hear: Listener}>, last?: Reply, state?: WatchState, ended?: boolean, stale?: boolean, later?: number, unasked?: boolean, primed?: boolean}} Watch
   */
  /** As WatchTold (pageWatches.ts), where it says what becomes of the data of a watch that fails. @typedef {{id: number, result: Reply, ended?: boolean, cleared?: boolean}} Told */
  /** @type {Map<string, Watch>} */
  const watches = new Map();
  /** @type {Map<number, Watch>} */
  const resources = new Map();
  /** Those that lost their last listener in this task. @type {Set<Watch>} */
  const left = new Set();
  /**
   * Values that came with the mount, by name and arguments (PluginPageBody: primePage), for the
   * watches of the same that have no answer yet, until one of them has its own answer after it.
   * Each is the answer to a read of this page, which any of its watches could have had, so it goes
   * the way of a watch's first answer (told). It is keyed without a select: a watch with a select
   * gets the whole value first, and its own answer after it.
   * It is only for the watches that the page's first render makes, so it never outlives what the
   * page itself said or did: a value that a watch of the same already has its own answer for is not
   * taken, and all of them go when the page makes a call other than a read, when it is given
   * another target, and PRIMED_MS after they came.
   * @type {Map<string, Reply>}
   */
  const primed = new Map();
  const PRIMED_MS = 3000;
  /**
   * The reads that the window makes for this page as it mounts (the snapshot's `primes`), by
   * primeKey, until it says what came of each ("cf:view:primed", nothing for a failure): a read of
   * the same without a select waits for that rather than asking the app a second time, and asks
   * if nothing came. PRIMED_MS is a net only, for a window that said nothing.
   * @type {Map<string, Set<(value: Reply | undefined) => void>>}
   */
  const priming = new Map();
  /**
   * What came for a read that no read of the page waited for yet: the first read of the same
   * without a select takes it, once, as its answer. So the page holds at most the few values of
   * one mount (pagePreload.ts: MAX_PRIMES), each no larger than a read's answer, for PRIMED_MS.
   * @type {Map<string, Reply>}
   */
  const primedReads = new Map();
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let primedTimer;
  function forgetPrimed() {
    primed.clear();
    primedReads.clear();
    clearTimeout(primedTimer);
    const waiting = [...priming.values()];
    priming.clear();
    for (const waiters of waiting) for (const hear of [...waiters]) hear(undefined);
  }
  /** @param {string} name @param {unknown} args */
  function primeKey(name, args) {
    /** @param {unknown} v @returns {unknown} */
    const sorted = (v) => Array.isArray(v) ? v.map(sorted) : v && typeof v === "object"
      ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(/** @type {Record<string, unknown>} */ (v)[k])])) : v;
    return JSON.stringify([name, sorted(args)]);
  }
  let telling = false;
  /** @param {Watch} at */
  function primeOne(at) {
    const value = primed.get(primeKey(at.name, at.args));
    if (!value || at.last || at.ended) return;
    telling = true;
    try { told([{ id: at.id, result: value }]); } finally { telling = false; }
    at.primed = true;
  }
  /** @param {Watch} at */
  function startResource(at) {
    if (!snapshot || later) return;
    const { id } = at;
    const { failure: wrong } = common.checked(at.name, at.args, { select: at.select }, limits.readArgs);
    if (wrong || !snapshot.reads.includes(at.name)) {
      told([{ id, result: refused(named("watch", at.name), wrong ?? failure("invalid", "there is no resource " + JSON.stringify(at.name))), ended: true }]);
      return;
    }
    if (capture) loading.add("resource:" + String(id));
    at.unasked = false;
    if (!toWatch.size) queueMicrotask(sendWatches);
    toWatch.set(id, { id, command: at.name, args: at.args, version: snapshot.version, ...(at.select !== undefined && { select: at.select }) });
  }

  /**
   * What the host says of some watches, and which others have a value still to come for the same
   * change. All of it is in place before anybody hears of it.
   * @param {Told[]} values @param {number[]} [later]
   */
  function told(values, later = []) {
    const primedTelling = values.length === 1 && telling;
    /** @type {[{hear: Listener}, Reply][]} */
    const hearing = [];
    for (const { id, result, ended, cleared } of values) {
      const at = resources.get(id);
      if (at && !primedTelling) {
        at.primed = false;
        // Its own answer may be newer than what came with the mount: no watch or read takes that now.
        if (primed.size || primedReads.size) {
          const key = primeKey(at.name, at.args);
          primed.delete(key);
          primedReads.delete(key);
        }
      }
      loading.delete("resource:" + String(id));
      if (at) delete at.later;
      // A picture is of one value of each.
      if (!at || (capture && at.last)) continue;
      const { state } = at;
      let { data } = result;
      // What the last target had is none of this one's.
      if (!result.ok && data === undefined && !ended && !cleared && !at.stale) data = state?.data;
      // A watch that starts again, as after a time behind another tab, gives its value again. An
      // equal one is the same object, so that no component renders for it.
      if (state?.data !== undefined && common.same(state.data, data)) data = state.data;
      at.ended = !!ended;
      at.stale = false;
      at.last = data === undefined ? result : { ...result, data };
      const { error, code } = result.ok ? {} : result;
      if (!state || state.data !== data || state.error !== error || state.code !== code) {
        at.state = { loading: false, ...(data !== undefined && { data }), ...(!result.ok && { error, code }) };
      }
      for (const listener of at.listeners) hearing.push([listener, at.last]);
    }
    const now = Date.now();
    for (const id of later) {
      const at = resources.get(id);
      if (at) at.later = now;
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
    if (!at && watches.size >= limits.watches) endLeft();
    if (!at && watches.size >= limits.watches) {
      hear(common.tooManyWatches());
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
    // Back in the task that left it, after its list went without it.
    if (first || watch.unasked) {
      startResource(watch);
      if (first && primed.size) queueMicrotask(() => { if (watches.get(key) === watch) primeOne(watch); });
    }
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
      const unasked = toWatch.delete(watch.id) || watch.unasked;
      if (snapshot && !unasked) send("unwatchResource", { id: watch.id });
    }
    left.clear();
    if (waited) reportPaint();
  }
  /** @param {Watch} watch */
  function renumber(watch) {
    toWatch.delete(watch.id);
    resources.delete(watch.id);
    watch.id = ++seq;
    watch.ended = false;
    resources.set(watch.id, watch);
  }

  // What an action did is in the values that came just before its result (PageWatches.settled of
  // the shell). useResource has drawn them by then.
  /** @param {unknown} ok @param {() => void} goOn */
  function afterValues(ok, goOn) {
    if (ok && resources.size) common.afterValues(goOn);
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
    forgetPrimed();
    if (endCalls() && turns) {
      common.nextTask(() => { leaveTarget(enter, turns - 1); });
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
    line.clear();
    waiting.clear();
    for (const settle of open) settle(failure("cancelled", "this page was given another target"));
    return open.length > 0;
  }
  // Subscriptions belong to the page, so the ones it had start again, each under another number.
  // That is after the page has dropped those of the old target, and React commits first.
  // `kept`: what each said a moment ago in the same tab, of the same arguments, is what a component
  // of the new view draws first, rather than nothing until the answer under the new number comes:
  // the view is drawn at once, never blank between the two.
  /** @param {boolean} kept */
  function restartWatches(kept) {
    const subs = [...watches.values()];
    for (const sub of subs) {
      renumber(sub);
      if (!kept) sub.stale = true;
    }
    return () => {
      queueMicrotask(() => {
        for (const sub of subs) if (sub.listeners.size) startResource(sub);
      });
    };
  }
  // What a page keeps: for a target its state and its draft, and what all pages of the surface
  // share. Each is an object of which a write changes the members that it names, so that the page,
  // the hooks and the SDK's own components can each keep theirs in it.
  /** @typedef {"state" | "draft" | "shared"} Field */
  /** The call that changes each, and how much JSON it holds. The shell and the daemon have the same limits. */
  const holds = {
    state: { call: "remember", kib: 8 },
    draft: { call: "rememberDraft", kib: 800 },
    shared: { call: "rememberShared", kib: 8 },
  };
  /** The writes that the shell has yet to answer. A change of target does not end them. @type {Map<number, (result: Reply) => void>} */
  const writing = new Map();
  /** @param {unknown} value @returns {value is Record<string, unknown>} */
  const isRecord = value => typeof value === "object" && value !== null && !Array.isArray(value);
  /** @param {unknown} value */
  const jsonBytes = value => new TextEncoder().encode(JSON.stringify(value)).length;
  /** What a call gave as JSON has it, without the members set to undefined. @param {Field} field @param {unknown} change */
  function changeOf(field, change) {
    try {
      const patch = /** @type {unknown} */ (JSON.parse(JSON.stringify(change) || "0"));
      if (patch === null || isRecord(patch)) return { patch };
    } catch {
      // A cycle or a BigInt.
    }
    return { wrong: failure("invalid", holds[field].call + " takes an object of JSON values, those to change, or null to remove them all") };
  }
  /** Null takes a member away. @param {unknown} now @param {Record<string, unknown>} patch */
  function merged(now, patch) {
    return { ...(isRecord(now) ? Object.fromEntries(Object.entries(now).filter(([name]) => patch[name] !== null)) : {}),
      ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== null)) };
  }
  /** Nothing has changed. The user hears of it as well, since a page may not look. @param {Field} field */
  function tooLarge(field) {
    const { call, kib } = holds[field];
    const error = "what is kept takes at most " + String(kib) + " KiB of JSON together, so nothing was changed";
    if (reports++ < 100) send("oversize", { kib, call, error });
    return failure("too-large", call + ": " + error);
  }
  /** Sends a write and waits for how it went. @param {string} type @param {object} given @returns {Promise<Reply>} */
  function written(type, given) {
    if (artifact) return Promise.resolve(failure("unavailable", "a self-contained page keeps this only for as long as it is open"));
    const id = ++seq;
    return new Promise(resolve => {
      /** @param {Reply} result */
      const settle = result => {
        clearTimeout(timer);
        writing.delete(id);
        resolve(result);
      };
      const timer = setTimeout(() => { settle(common.timedOut("Code Foundry", limits.readMs)); }, limits.readMs);
      writing.set(id, settle);
      send(type, { ...given, id });
    });
  }
  // A view that goes away with its target saves after the change, and says for which it does.
  /**
   * @param {"state" | "draft"} field @param {(now: unknown) => unknown} change @param {string | undefined} of
   * @returns {{type: string, given: object} | {wrong: Reply}} what to send, once it is in place here
   */
  function keep(field, change, of) {
    if (!snapshot) return { wrong: failure("unavailable", "the page has no target yet: wait for its first snapshot") };
    const instance = of ?? snapshot.instance;
    const values = kept.get(instance);
    if (!values) return { wrong: failure("invalid", "this page has not shown the target " + JSON.stringify(instance)) };
    const value = change(values[field]);
    if (jsonBytes(value) > holds[field].kib * 1024) return { wrong: tooLarge(field) };
    values[field] = value;
    if (instance === snapshot.instance) snapshot = { ...snapshot, [field]: value };
    return { type: field === "state" ? "remember" : "draft", given: { state: value, instance, write: ++values.writes } };
  }
  /** @param {"state" | "draft"} field @param {unknown} change @param {unknown} of @returns {Promise<Reply>} */
  function remember(field, change, of) {
    const { patch, wrong } = changeOf(field, change);
    if (wrong) return Promise.resolve(wrong);
    if (of !== undefined && typeof of !== "string") return Promise.resolve(failure("invalid", holds[field].call + ": the target is a snapshot's instance"));
    const write = keep(field, now => patch && merged(now, patch), of);
    if ("wrong" in write) return Promise.resolve(write.wrong);
    const done = written(write.type, write.given);
    tellObservers();
    return done;
  }
  /** @param {unknown} change @returns {Promise<Reply>} */
  function rememberShared(change) {
    const { patch: given, wrong } = changeOf("shared", change);
    if (wrong) return Promise.resolve(wrong);
    if (!snapshot) return Promise.resolve(failure("unavailable", "the page has no target yet: wait for its first snapshot"));
    const patch = given ?? Object.fromEntries(Object.keys(shared).map(name => [name, null]));
    const values = merged(shared, patch);
    // The shell would not hear of a message that is too long.
    if (Math.max(jsonBytes(values), jsonBytes(patch)) > holds.shared.kib * 1024) return Promise.resolve(tooLarge("shared"));
    shared = values;
    snapshot = { ...snapshot, shared };
    const done = written("shared", { patch, seq: ++sharedWrites });
    tellObservers();
    return done;
  }

  // Available before DOMContentLoaded so a dashboard can ask for one batch
  // at startup. The host supplies the identity and checks every name again.
  const artifact = document.currentScript?.hasAttribute("data-artifact");
  // Written for an earlier version (lib/outdatedPage.ts). It gets this client all the same, and the
  // shell hears of it as soon as it looks for what is gone.
  const outdated = document.currentScript?.hasAttribute("data-outdated");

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
  // The control that the user's last press or key in the page was on. The app's dialog or picker
  // that a call with ask or pick opened gives it the keyboard back as it closes, as a dialog's trigger has it in the app: WebKit
  // does not focus a button that is clicked, so the press says which one it was.
  /** @type {HTMLElement | null} */
  let pressedOn = null;
  /** @param {Event} e */
  const pressed = (e) => {
    if (!e.isTrusted || !(e.target instanceof Element)) return;
    const at = e.target.closest("button, a[href], input, select, textarea, [role=button], [tabindex]");
    pressedOn = at instanceof HTMLElement ? at : null;
  };
  addEventListener("pointerdown", pressed, true);
  addEventListener("keydown", pressed, true);
  /** @param {HTMLElement | null} opener */
  function giveBack(opener) {
    if (!opener) return;
    const until = performance.now() + 1000;
    // Only into a page that has the keyboard, and only where nothing else in it has the focus. A
    // control that its page disables while the dialog is up (a call with ask that waits for it) is
    // enabled again only in the render after the answer, so it is given the keyboard then.
    const focus = () => {
      if (!opener.isConnected || (document.activeElement !== null && document.activeElement !== document.body)) return;
      if (!opener.matches(":disabled")) opener.focus({ preventScroll: true });
      else if (performance.now() < until) requestAnimationFrame(focus);
    };
    if (document.hasFocus()) {
      focus();
      return;
    }
    // The app gives the keyboard back as the dialog closes, which may come just after its answer.
    addEventListener("focus", focus, { once: true });
    setTimeout(() => {
      removeEventListener("focus", focus);
    }, 1000);
  }
  // The windows of the page's dialogs over the whole app (pagelib/dialog.tsx). The app says that the
  // page may open one, and tells the window to expect it (pageDialogHost.ts); the page then opens it
  // itself (pageview_darwin.m). In a browser there is none: WebKit keeps every sandboxed frame from
  // every other, its own children too, so the dialog is drawn in the page, over its pane.
  /** @typedef {{ready?: (result: {ok: true, key: string, window: Window | null} | {ok: false, code: "refused" | "no-window", error: string}) => void, request: (reason: string) => void, gone: () => void}} DialogWindow */
  /** @type {Map<string, DialogWindow>} */
  const dialogWindows = new Map();
  let dialogSeq = 0;
  /** @param {{request: (reason: string) => void, gone: () => void}} on */
  function openDialogWindow(on) {
    if (artifact || capture) return Promise.resolve({ ok: false, code: "refused", error: "this page opens no dialog over the app" });
    const key = "d" + String(++dialogSeq) + "-" + Math.random().toString(36).slice(2, 10);
    return new Promise(resolve => {
      dialogWindows.set(key, { ...on, ready: resolve });
      send("window", { op: "open", key });
    });
  }
  /** @param {{key: string, op: string, ok?: boolean, error?: string, reason?: string, inPane?: boolean, n?: number}} msg */
  function dialogWindowSaid(msg) {
    const at = dialogWindows.get(msg.key);
    if (!at) return;
    if (msg.op === "ready") {
      const ready = at.ready;
      at.ready = undefined;
      if (!msg.ok) {
        dialogWindows.delete(msg.key);
        ready?.({ ok: false, code: "refused", error: msg.error || "refused" });
        return;
      }
      if (msg.inPane) {
        ready?.({ ok: true, key: msg.key, window: null });
        return;
      }
      const opened = window.open("about:blank", "_blank");
      if (!opened) {
        dialogWindows.delete(msg.key);
        send("window", { op: "close", key: msg.key });
        ready?.({ ok: false, code: "no-window", error: "the dialog's window did not open" });
        return;
      }
      ready?.({ ok: true, key: msg.key, window: opened });
    } else if (msg.op === "request" || msg.op === "probe") {
      // The app waits for an answer, closed or kept, and closes the dialog of a page that gives
      // none (a page that hangs could hold the whole window): the page answers once it has heard.
      try {
        if (msg.op === "request") at.request(msg.reason || "escape");
      } finally {
        if (typeof msg.n === "number") send("window", { op: "answer", key: msg.key, n: msg.n });
      }
    } else if (msg.op === "gone") {
      dialogWindows.delete(msg.key);
      at.gone();
    }
  }
  const client = {
    onFind: find.onFind,
    // Asked for at any time, also before the first snapshot.
    ...(artifact && { workInBackground() { send("background", {}); } }),
    ...(!artifact && {
      dialogWindows: Object.freeze({
        open: openDialogWindow,
        /** The dialog is drawn at its size in its window: the window shows it. @param {string} key */
        drawn(key) {
          if (dialogWindows.has(key)) send("window", { op: "drawn", key });
        },
        /** @param {string} key */
        close(key) {
          const at = dialogWindows.get(key);
          if (!at) return;
          dialogWindows.delete(key);
          send("window", { op: "close", key });
        },
      }),
      /** @param {readonly import("../../pagelib/view").TabMenuItem[]} items */
      setTabMenu(items) {
        if (items.length > 12 || new Set(items.map(i => i.id)).size !== items.length ||
            items.some(i => !/^[a-zA-Z0-9._-]{1,64}$/.test(i.id) || !i.label.trim() || i.label.length > 80 ||
              /[\p{Cc}\p{Cf}]/u.test(i.label) || (i.copy !== undefined && (typeof i.copy !== "string" || i.copy.length > 1000)) || typeof i.onSelect !== "function")) throw new TypeError("Invalid tab menu");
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
      /** @param {() => void} handler */
      onSave(handler) {
        if (typeof handler !== "function") throw new TypeError("onSave takes a function");
        const revision = ++saveRevision;
        saver = handler;
        publishSave();
        return () => {
          if (saveRevision !== revision) return;
          saveRevision++;
          saver = null;
          publishSave();
        };
      },
      /** @param {() => Promise<boolean>} [handIn] */
      unheldText(handIn) {
        unheld++;
        // Its own entry, so that two holders of the same function each count.
        const entry = typeof handIn === "function" ? () => handIn() : null;
        if (entry) handIns.add(entry);
        publishUnheld();
        let held = true;
        return () => {
          if (!held) return;
          held = false;
          unheld--;
          if (entry) handIns.delete(entry);
          publishUnheld();
        };
      },
      rememberShared,
      // The location changes once the tab has it, in another snapshot.
      /** @param {import("../../pagelib/view").LocationChange} change @param {string} [instance] */
      setLocation(change, instance) {
        const json = /** @type {string | undefined} */ (JSON.stringify(change));
        const asked = /** @type {unknown} */ (JSON.parse(json ?? "null"));
        if (typeof asked !== "object" || !asked || Array.isArray(asked)) throw new TypeError("setLocation takes an object with the members to change");
        const of = typeof instance === "string" ? instance : snapshot?.instance;
        if (of !== undefined && kept.has(of)) send("location", { change: asked, instance: of });
      },
      // The tab's title changes once the tab has it. A target that the page has left names its own tab.
      /** @param {string} text @param {string} [instance] */
      setTitle(text, instance) {
        if (typeof text !== "string") throw new TypeError("setTitle takes a string");
        const of = typeof instance === "string" ? instance : snapshot?.instance;
        if (of !== undefined && kept.has(of)) send("title", { text: text.slice(0, 1000), instance: of });
      },
    }),
    fetch: fetchPage,
    credentials: Object.freeze({
      /** @param {string} key @param {CallOptions} [options] */
      status(key, options) { return optioned(options, () => call("credentialStatus", key, {}, options?.signal)); },
      /** @param {string} key @param {CallOptions & {origin?: string | undefined}} [options] */
      configure(key, options) {
        return optioned(options, () => {
          const origin = /** @type {unknown} */ (options?.origin);
          if (origin !== undefined && typeof origin !== "string") return Promise.resolve(failure("invalid", "the origin of a credential is a text, such as \"https://api.example.com\""));
          return call("credential", key, { ...(origin !== undefined && { origin }) }, options?.signal);
        });
      },
      /** @param {string} key @param {string | URL} url @param {CallOptions} [options] */
      async fetch(key, url, options) {
        const result = await optioned(options, () => {
          const request = common.request(url, undefined);
          return request.failure ? Promise.resolve(request.failure) : call("credentialFetch", key, { url: request.args.url }, options?.signal);
        });
        return result.ok ? common.answered(new URL(url).host, /** @type {import("../../pagelib/result").PageResult<import("./pageCalls").FetchAnswer>} */ (result)) : result;
      },
    }),
    /** @param {string} name @param {object | undefined} args @param {Listener} listener @param {import("../../pagelib/view").SelectOptions<string>} [options] */
    watch(name, args, listener, options) {
      if (typeof listener !== "function") throw new TypeError("watch(name, args, fn, options?): fn is a function");
      // It never calls back before it returned, as the caller has nothing yet to end it with.
      let returned = false;
      let on = true;
      const hear = (/** @type {Reply} */ value) => {
        if (returned) listener(value);
        else queueMicrotask(() => { if (on) listener(value); });
      };
      let stop = () => {};
      const checked = common.checked(name, args, options, limits.readArgs);
      if (checked.failure) hear(refused(named("watch", name), checked.failure));
      else stop = listen(common.watchKey(name, checked.args, options?.select), hear, true);
      returned = true;
      return () => {
        on = false;
        stop();
      };
    },
    /** @param {string} name @param {object} [given] @param {import("../../pagelib/view").ReadOptions<string>} [options] */
    read(name, given, options) {
      const { args, failure: wrong } = common.checked(name, given, options, limits.readArgs);
      return wrong ? Promise.resolve(refused(named("read", name), wrong)) : call("read", name, args, options?.signal, { select: options?.select });
    },
    /** @param {string} name @param {object} [given] @param {import("../../pagelib/view").InvokeOptions} [options] */
    invoke(name, given, options) {
      const { args, failure: wrong } = common.checked(name, given, options, common.invokeArgs(name));
      if (wrong) return Promise.resolve(refused(name, wrong));
      if (options?.ask !== true && options?.pick !== true) return call("invoke", name, args, options?.signal, { yes: options?.yes === true });
      // With ask or pick the app's dialog or picker has the keyboard while the call waits, and gives it back to what the press was on.
      const opener = pressedOn;
      return call("invoke", name, args, options.signal, { yes: options.yes === true, ask: options.ask === true, pick: options.pick === true }).then((result) => {
        giveBack(opener);
        return result;
      });
    },
    /** @param {string} name @param {object} input @param {CallOptions} [options] */
    request(name, input, options) {
      const wrong = common.wrongOptions(options);
      if (wrong) return Promise.resolve(wrong);
      // Check before postMessage so input exceeding the frame's message
      // budget gets a useful reply instead of a timeout.
      try {
        const json = JSON.stringify(input);
        if (json.startsWith("{") && new TextEncoder().encode(json).length <= 8192) {
          return call("request", name, input, options?.signal);
        }
      } catch {
        // Cyclic or otherwise non-JSON input.
      }
      return Promise.resolve(failure("invalid", "the input of a request is an object of at most 8 KiB of JSON"));
    },
    prefetch,
    getSnapshot() { return snapshot ?? null; },
    /** @param {(snapshot: Snapshot) => void} listener */
    subscribe(listener) {
      listeners.add(listener);
      if (snapshot) listener(snapshot);
      return () => listeners.delete(listener);
    },
    /** @param {unknown} change @param {string} [instance] */
    remember(change, instance) { return remember("state", change, instance); },
    /** @param {unknown} change @param {string} [instance] */
    rememberDraft(change, instance) { return remember("draft", change, instance); },
    /** @param {string} name */
    act(name) { return call("act", name, {}); },
  };
  // What only the SDK's own modules use (pagelib/bridge.ts). It is no part of what a page may count on.
  /** @type {import("../../pagelib/bridge").Internals} */
  const internals = {
    observe(listener) {
      observers.add(listener);
      return () => { observers.delete(listener); };
    },
    wrongOptions: common.wrongOptions,
    copyText: common.copyText,
    // For useResource, whose components share the state of a watch as well as the watch.
    watchKey: common.watchKey,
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
          if (!value.ok && !watches.has(key)) shown = { loading: false, error: value.error, code: value.code };
          notify();
        }),
        later: () => watches.get(key)?.later,
      };
    },
    valuesOf(instance = snapshot?.instance) { return instance === undefined ? undefined : kept.get(instance); },
    put(field, name, value, instance) {
      const write = keep(field, now => ({ ...(isRecord(now) ? now : {}), [name]: value }), instance);
      if ("wrong" in write) return;
      send(write.type, write.given);
      tellObservers();
    },
  };
  Object.defineProperty(client, Symbol.for("cf.sdk"), { value: Object.freeze(internals) });
  if (outdated) {
    for (const name of ["permissions", "on", "prefetchPullRequest"]) {
      Object.defineProperty(client, name, { get() { send("gone", { member: "cfView." + name }); return undefined; } });
    }
  }
  window.cfView = Object.freeze(client);

  // The same as bridge.js gives a page in a frame, so that they are written one way in every page.
  // A page may have a cf of its own.
  window.cf = {
    ...Object.fromEntries(Object.entries(client).filter(([name]) => ["read", "watch", "invoke", "fetch"].includes(name))),
    copyText: common.copyText,
  };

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
  /** Whether a scroll is not the reader's: the document was laid out anew since the place was found,
   * which is then put back, for the browser scrolls on with the text when something above it grows.
   * Or it is the event of putting it there. @type {(() => boolean) | undefined} */
  let heldPlace;
  /** Images and parts of the SDK that are still to come take their height later. */
  const unfinished = () => !!document.querySelector("[data-cf-loading]") || [...document.images].some(image => !image.complete);
  /** @param {{x: number, y: number} | undefined} position */
  function restoreScroll({ x, y } = { x: 0, y: 0 }) {
    if (!x && !y) return;
    const stop = () => {
      observer.disconnect();
      clearTimeout(timer);
      for (const type of ["wheel", "touchstart", "keydown"]) removeEventListener(type, stop);
      stopRestoring = heldPlace = undefined;
    };
    /** The document's height when the place was last found. */
    let height = -1;
    const place = () => {
      const root = document.scrollingElement || document.documentElement;
      if (root.scrollHeight === height) return window.scrollX === seen.x && window.scrollY === seen.y;
      if (root.scrollHeight - root.clientHeight >= y && root.scrollWidth - root.clientWidth >= x) {
        height = root.scrollHeight;
        scrollToPlace(x, y);
        // Until here a scroll is the page's own, such as to the line of a location.
        heldPlace = place;
      }
      return height >= 0;
    };
    const observer = new ResizeObserver(() => {
      place();
      if (height >= 0 && !unfinished()) stop();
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
    if (own || heldPlace?.()) return;
    stopRestoring?.();
    keepScroll();
  }, { passive: true });

  /**
   * `primes`: the reads that the window makes for the page as it mounts (priming). `kept`: the move
   * to this target is one to another view of the page's family in the same tab, where the document
   * stayed on screen with its watches live until now (FamilyCarry). `taken`: the first snapshot
   * of a body that took the document over, which has none of the watches and calls of the body
   * before it, also when the target is the one the document had.
   * @typedef {Snapshot & {type: "cf:view:snapshot", capture?: boolean, scheme: string, theme: Record<string, string>, scroll?: {x: number, y: number}, writes?: number, covered?: boolean, kept?: boolean, taken?: boolean, primes?: {name: string, args: unknown}[]}} Update
   */
  host.onmessage = (e) => { receive(e.data); };
  /** @param {unknown} data */
  function receive(data) {
    if (later) {
      later.push(data);
      return;
    }
    const msg = /** @type {Update | {type: "cf:view:tabSelected", id: string, revision: number} | {type: "cf:view:save", revision: number} | {type: "cf:view:handIn", id: number} | {type: "cf:view:ping", id: number} | {type: "cf:view:shared", values: Record<string, unknown>, seq: number} | {type: "cf:view:response", id: number, result: Reply} | {type: "cf:view:resource", id: number, result: Reply, values?: Told[], later?: number[]} | {type: "cf:view:held", id: number} | {type: "cf:view:primed", name: string, args: unknown, result: Reply} | {type: "cf:view:prefetchRefused", error: string} | {type: "cf:view:resume"} | {type: "cf:view:find" | "cf:view:findKeys" | "cf:view:findEnd"} | null} */ (data);
    if (msg?.type === "cf:view:tabSelected" && !artifact && !capture && msg.revision === menuRevision) {
      const item = menu.find(i => i.id === msg.id);
      if (item && !item.disabled) item.onSelect();
    } else if (msg?.type === "cf:view:save" && !artifact && !capture && msg.revision === saveRevision) {
      saver?.();
    } else if (msg?.type === "cf:view:handIn" && !artifact && !capture && typeof msg.id === "number") {
      handInAll(msg.id);
    } else if (msg?.type === "cf:view:ping") {
      send("pong", { id: msg.id, ...(capture && { height: (document.scrollingElement || document.documentElement).scrollHeight }) });
    } else if (msg?.type === "cf:view:primed") {
      if (!snapshot || capture || typeof msg.name !== "string") return;
      const key = primeKey(msg.name, msg.args);
      const rest = [...(priming.get(key) ?? [])];
      const first = rest.shift();
      priming.delete(key);
      const mine = [...resources.values()].filter((at) => at.name === msg.name && primeKey(at.name, at.args) === key);
      // One of them has an answer of its own, which may be newer: two watches of one value never
      // show different values of a field, nor does a read.
      const value = msg.result.ok && !mine.some((at) => at.last && !at.primed) ? msg.result : undefined;
      for (const hear of rest) hear(undefined);
      if (first) first(value);
      if (!value) return;
      if (!first) primedReads.set(key, value);
      primed.set(key, value);
      clearTimeout(primedTimer);
      primedTimer = setTimeout(forgetPrimed, PRIMED_MS);
      for (const at of mine) primeOne(at);
    } else if (/** @type {{type?: unknown} | null} */ (msg)?.type === "cf:view:window") {
      dialogWindowSaid(/** @type {Parameters<typeof dialogWindowSaid>[0]} */ (/** @type {unknown} */ (msg)));
    } else if (msg?.type === "cf:view:resource") {
      // Without values it is the answer to one that the host does not start.
      told(msg.values ?? [{ id: msg.id, result: msg.result, ended: !msg.result.ok }], msg.later);
    } else if (msg?.type === "cf:view:response") {
      fetches.get(msg.id)?.(msg.result);
      writing.get(msg.id)?.(msg.result);
      const call = calls.get(msg.id);
      if (call) {
        call.answer = msg.result;
        afterValues(msg.result.ok && call.acts, () => { call.finish(msg.result); });
      }
      reportPaint();
    } else if (msg?.type === "cf:view:find" || msg?.type === "cf:view:findKeys" || msg?.type === "cf:view:findEnd") {
      find.receive(msg);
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
      if (snapshot && (snapshot.instance !== msg.instance || msg.taken)) leaveTarget(() => { show(msg); });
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
    common.nextTask(() => {
      common.nextTask(() => {
        requestAnimationFrame(() => {
          common.nextTask(() => {
            send("drawn", { instance });
            draw();
          });
        });
      });
    });
  }
  /** @param {Update} msg */
  function show(msg) {
    if (msg.covered) tellDrawn(msg.instance);
    const root = document.documentElement;
    root.style.colorScheme = msg.scheme;
    for (const [key, value] of Object.entries(msg.theme)) root.style.setProperty(key, value);
    const same = common.same(snapshot?.location, msg.location);
    const moved = !!snapshot && snapshot.instance !== msg.instance;
    // Back at the target it had, in a body that has none of its watches: each is asked for again,
    // and what it said is still of this target.
    const retaken = !!snapshot && !moved && !!msg.taken;
    if (!moved && !retaken && same && snapshot?.version === msg.version) return;
    const initial = !snapshot;
    capture = !!msg.capture;
    // Before the calls that waited for the snapshot go.
    if ((initial || moved) && !capture && Array.isArray(msg.primes) && msg.primes.length) {
      for (const { name, args } of msg.primes) priming.set(primeKey(name, args), new Set());
      clearTimeout(primedTimer);
      primedTimer = setTimeout(forgetPrimed, PRIMED_MS);
    }
    if (initial && capture) limitRemote();
    // The page goes to a new location from where it was.
    if (!moved && !same) stopRestoring?.();
    if (moved) {
      // A scroll of the old target whose event is still to come. Without one, a place that the
      // document never got back to stays as it was saved.
      if ((window.scrollX !== seen.x || window.scrollY !== seen.y) && !heldPlace?.()) keepScroll();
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
    snapshot = { instance: msg.instance, inHostTab: msg.inHostTab, version: msg.version, model: msg.model, actions: msg.actions, requests: msg.requests, ...(location !== undefined && { location }), state: values.state, draft: values.draft, ...(!artifact && { shared }), reads: msg.reads, commands: msg.commands };
    if (initial) {
      publishMenu();
      publishSave();
      publishUnheld();
    }
    pumpFetches();
    pumpCalls();
    if (initial) for (const sub of [...watches.values()]) startResource(sub);
    const restart = moved || retaken ? restartWatches(retaken || !!msg.kept) : undefined;
    tellListeners();
    tellObservers();
    restart?.();
    if (initial) draws();
    reportPaint();
  }
  addEventListener("keydown", (e) => {
    if (!e.isTrusted || e.isComposing || e.repeat || e.defaultPrevented || !(e.metaKey || e.ctrlKey || e.key === "Escape")) return;
    chord(e);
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
    if (broken) {
      failed(broken);
      held = held.filter(problem => problem !== broken);
    }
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
