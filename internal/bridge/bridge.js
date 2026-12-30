/*
 * Code Foundry's page bridge.
 *
 *   <script src="/cf/v1/bridge.js"></script>
 *
 * gives the page window.cf:
 *   cf.read(name, args?, opts?)      a read of the app; opts {signal, select}
 *   cf.watch(name, args, fn, opts?)  live data: fn(result) now, then on change; returns what stops
 *                                    it; opts {select}
 *   cf.invoke(name, args?, opts?)    an action or a navigation; opts {signal, yes, ask, pick}
 *   cf.fetch(url, init?)             an HTTP request that the app makes: no CORS; init {method,
 *                                    headers, body, timeout, signal}
 *   cf.run(verb, flags?, opts?)      a plugin's own command (plugin.<name>.<command>), from a click;
 *                                    opts {signal, yes, timeout}
 *   cf.copyText(text)                copies text on a click or key press; resolves to whether it did
 *   cf.ready                         a Promise, resolved once the app said hello (cf:ready)
 *   cf.thread {id, name} | null      the thread the page acts for; null: none (errors-and-limits.md)
 *   cf.theme {id, scheme, vars}      the app's theme; cf.onTheme(fn) on every change
 *   cf.resize(height?)               the card follows the page's height by itself
 *   cf.storage(prefix?)              kept for the page file: get, keys; set, remove, clear give a
 *                                    result; .onChange(fn)
 *
 * The first four are what window.cfView gives a plugin's page and a self-contained one, where
 * window.cf has them and cf.copyText as well: one way to write them works in every page (calls.js
 * has what both share). They and cf.run give {ok: true, data, message?} or {ok: false, code, error, data?}. None
 * of them throws or rejects for what can happen while the page runs, and none has to wait for
 * cf.ready in the page. An answer to a fetch is {status, statusText, url, headers, text(), json()},
 * whatever the status: a 404 is an answer, and only a fetch without one has failed.
 *
 * What changes something runs only within 5 s of a click or key press in the page, or of the
 * user's answer in the app's dialog or picker that an ask or pick opened: every action, and every
 * verb that is not read-only. One that asks first is asked in the app's dialog, unless
 * opts.yes is true. Every call is a postMessage to the app, which runs it as the page's thread
 * would. At most 32 runs and fetches are at the app at once (more wait here, their timeouts
 * running), and eight reads and actions. The same resource, arguments and selection are one watch,
 * however many parts of the page ask, and all of them get the same data object. What one change
 * concerns, whichever fields each watch selects, they hear of in one task, so a page never draws
 * two versions of it side by side.
 *
 * A page the user trusts, or a thread's agent made, has all of this. One no thread owns has no
 * cf.thread, and may run what needs no thread. In a page that is not trusted every call is refused
 * and says so.
 *
 * The address names the contract that the page was written for, since a page's calls cannot show
 * it. A page that loads /cf/bridge.js is from before there was a number in it. It gets this same
 * script, which tells the app, and the app says that the page needs an update once it asks for
 * anything (HtmlFrame's onOutdated). There cf.run and cf.fetch reject when they fail, as they did.
 *
 * The app opens the page with a nonce in its URL's query (?cf-nonce=<nonce>; the fragment
 * stays the page's own), sent back on every message, and carried on to the page's own other files
 * when it goes to one in its frame (the last block below). A page reached any other way (another
 * site's or another grant's link, another tab) has no bridge, and cf.ready rejects at once.
 */
(function () {
  "use strict";
  var calls = window.__cfCalls;
  delete window.__cfCalls;
  // The daemon puts this in front of the script at the address without a number.
  var outdated = window.__cfOutdated === true;
  delete window.__cfOutdated;
  if (window.cf && window.cf.ready) return;

  var VERSION = 1; // of the messages
  var CONTRACT = 1; // what the page is written for, as in /cf/v1/
  var limits = calls.limits;
  var failure = calls.failure;
  var GESTURE_MS = 5000; // how long after a press, click or key a call counts as the user's
  var READY_MS = 10000; // how long a call waits for the app to say hello
  var RUN_MS = 60000; // cf.run's default timeout; opts.timeout overrides it, 0 waits forever
  var MAX_RUNS = 32; // runs and fetches at the app at once; the app refuses more
  var MAX_CHARS = 256 * 1024; // the largest run or stored value the app hears

  var host = window.parent;
  // A direct preview talks to its own window. The isolated host script
  // relays legacy messages. This flag alone grants no access.
  var embedded = !!host && (host !== window || window.__cfDirect === true);
  // The frame's nonce, from the query the app opened the page with; "" for none.
  var nonceMatch = /[?&]cf-nonce=([A-Za-z0-9_-]+)/.exec(location.search || "");
  var NONCE = nonceMatch ? nonceMatch[1] : "";
  // Whether the app hears this page's calls: a frame the app opened for it, nonce and all.
  var bridged = embedded && NONCE !== "";
  var seq = 0;
  var idBase = "cf" + Math.random().toString(36).slice(2, 10) + "-";
  var pending = {}; // id -> a run, a fetch or an action at the app, or waiting for a place (atApp)
  var queue = []; // ids of runs and fetches waiting for one of the MAX_RUNS places, oldest first
  var sending = 0; // runs and fetches posted and not answered
  var acting = 0; // actions posted and not answered
  var stores = {}; // storage write id -> {key, before, resolve}
  var stored = {}; // the thread's page storage: key -> the value's JSON text
  var writing = {}; // key -> writes not answered yet; cf:storage leaves those keys alone
  var reads = {}; // read id -> {msg, finish}, those at the app
  var readLine = []; // reads waiting for the app to say hello or for a place, oldest first
  var feeds = {}; // feedKey -> a watch at the app: {id, key, msg, listeners, result, data, ended}
  var feedIds = {}; // the id of a watch at the app -> its feed
  var left = []; // the feeds that lost their last listener in this task
  var watchers = []; // cf.storage(prefix).onChange: {base, fn}, in the order added
  var themeFns = [];
  var readyMsg = null;
  var readyWaiters = [];
  var readyTimer = 0;
  var lastGesture = 0;
  var lastHeight = 0;

  function nextId() {
    seq += 1;
    return idBase + seq;
  }

  // Bridge messages go only from a page the app opened (bridged); cf:resize and
  // cf:theme:ack from any embedded page, which the app hears without a nonce.
  function post(msg) {
    if (!embedded) return;
    msg.cf = VERSION;
    if (NONCE) msg.nonce = NONCE;
    else if (msg.type !== "cf:resize" && msg.type !== "cf:theme:ack") return;
    try {
      host.postMessage(msg, "*");
    } catch (e) {
      // A message that does not clone (a function in args) never leaves; cf.run checks first.
    }
  }

  function cfError(code, message) {
    var e = new Error(message);
    e.name = "CfError";
    e.code = code;
    return e;
  }

  // A call refused here, before it reached the app (no click for what changes something, arguments
  // it cannot send): the page gets the result, and the app is told, for a page check (cf:refused).
  function refused(call, result) {
    post({ type: "cf:refused", call: String(call).slice(0, 200), code: result.code, message: String(result.error).slice(0, 500) });
    return result;
  }

  // Gestures: transient user activation, or a real press, click or key in the page in the
  // last 5 s. Either is enough: in the app's old side panel WebKit reported isActive false
  // inside a genuine click's handler, so the API alone refused it. Only trusted events
  // count: a page's own el.click() is not the user.
  function noteGesture(e) {
    if (e && e.isTrusted === false) return;
    lastGesture = Date.now();
  }
  ["pointerdown", "mousedown", "pointerup", "click", "keydown"].forEach(function (t) {
    window.addEventListener(t, noteGesture, true);
  });
  function inGesture() {
    var ua = navigator.userActivation;
    if (ua && ua.isActive === true) return true;
    return lastGesture > 0 && Date.now() - lastGesture < GESTURE_MS;
  }

  function whenReady(ms) {
    if (readyMsg) return Promise.resolve(readyMsg);
    if (!bridged) return Promise.reject(notShown());
    return new Promise(function (resolve, reject) {
      var w = { resolve: resolve, reject: reject, timer: 0 };
      if (ms > 0) {
        w.timer = setTimeout(function () {
          readyWaiters = readyWaiters.filter(function (x) { return x !== w; });
          reject(cfError("unavailable", "Code Foundry did not answer this page"));
        }, ms);
      }
      readyWaiters.push(w);
    });
  }

  function notShown() {
    return embedded
      ? cfError("unavailable", "this page was not opened by Code Foundry in this frame (a link followed here has no bridge)")
      : cfError("unavailable", "this page is not shown in Code Foundry");
  }

  // Whether the app would ignore a run or a stored value: it counts the type, id, verb, key,
  // value and each flag's name and value against MAX_CHARS. The id is not made yet, so its longest.
  function tooLarge(msg) {
    var n = msg.type.length + idBase.length + 16;
    ["verb", "key", "value"].forEach(function (k) {
      if (typeof msg[k] === "string") n += msg[k].length;
    });
    var args = msg.args || {};
    Object.keys(args).forEach(function (k) { n += k.length + args[k].length; });
    return n > MAX_CHARS;
  }

  // The text of a flag's value: a list goes as one line for each item, as a flag given several
  // times does. undefined for what no flag takes.
  function flagText(v) {
    if (Array.isArray(v)) {
      var items = v.map(function (x) { return Array.isArray(x) ? undefined : flagText(x); });
      return items.every(function (x) { return x !== undefined && !/\n/.test(x); }) ? items.join("\n") : undefined;
    }
    return typeof v === "object" ? undefined : String(v);
  }

  // The flags of a command, which are texts, as {flags} or what is wrong with them.
  function flagsOf(verb, args) {
    var flags = {};
    var names = Object.keys(args);
    for (var i = 0; i < names.length; i++) {
      if (args[names[i]] === null) continue;
      var text = flagText(args[names[i]]);
      if (text === undefined) return { failure: failure("invalid", verb + ": " + names[i] + " is a text, a number, a boolean or a list of these, an item without a line break") };
      flags[names[i]] = text;
    }
    return { flags: flags };
  }

  // A run, a fetch or an action at the app. `o` has the name a timeout gives it, the timeout, the
  // page's signal, why it cannot go (asked once the app said hello), and what its result becomes.
  function atApp(msg, o) {
    if (o.signal && o.signal.aborted) return Promise.resolve(calls.cancelled());
    return new Promise(function (resolve) {
      var p = { id: "", msg: msg, label: o.label, total: o.total || o.timeout, left: o.timeout, until: 0, timer: 0, sent: false, over: false, acts: !!o.acts, finish: finish, stop: stop };
      function finish(result) {
        if (p.over) return;
        p.over = true;
        clearTimeout(p.timer);
        if (o.signal) o.signal.removeEventListener("abort", abort);
        if (p.id) leave(p);
        if (o.answer) result = o.answer(result);
        // What the page watches shows what an action did before the action ends.
        if (result.ok && !o.still && Object.keys(feeds).length > 0) calls.afterValues(function () { resolve(result); });
        else resolve(result);
      }
      // Gives up on it, also at the app, which then never runs one still waiting to ask.
      function stop(result) {
        if (p.sent) post({ type: "cf:cancel", id: p.id });
        finish(result);
      }
      function abort() {
        stop(calls.cancelled());
      }
      if (o.signal) o.signal.addEventListener("abort", abort, { once: true });
      whenReady(READY_MS).then(function () {
        if (p.over) return;
        var no = readyMsg.refusal ? null : o.refusal && o.refusal();
        if (!no && p.acts && acting + Object.keys(reads).length >= limits.calls) no = failure("too-many", "this page already has " + limits.calls + " reads and actions running, the most it may have");
        if (no) {
          finish(refused(o.label, no));
          return;
        }
        p.id = msg.id = nextId();
        pending[p.id] = p;
        arm(p);
        if (p.acts) {
          p.sent = true;
          acting += 1;
          post(msg);
        } else {
          queue.push(p.id);
          pump();
        }
      }, function (e) {
        finish(failure(e.code, e.message));
      });
    });
  }

  // Posts waiting runs and fetches while fewer than MAX_RUNS are at the app.
  function pump() {
    while (sending < MAX_RUNS && queue.length > 0) {
      var p = pending[queue.shift()];
      p.sent = true;
      sending += 1;
      post(p.msg);
    }
  }

  // A call is over: its place at the app goes to the next one.
  function leave(p) {
    delete pending[p.id];
    if (p.acts) {
      acting -= 1;
      pumpReads();
    } else if (p.sent) {
      sending -= 1;
      pump();
    } else {
      queue = queue.filter(function (x) { return x !== p.id; });
    }
  }

  function needsGesture(name) {
    return failure("gesture", name + " changes something, so it runs only within 5 s of a click or key press in the page: start it in the handler, before slow awaits");
  }

  // cf.run: a command that is no operation.
  function run(verb, args, options) {
    // Decided now: an await before the check would let the gesture expire.
    var gesture = inGesture();
    var call = calls.checked(verb, args, options, Infinity);
    if (!call.failure) {
      var given = flagsOf(verb, call.args);
      call = given.failure ? given : { args: given.flags };
    }
    if (!call.failure && tooLarge({ type: "cf:run", verb: verb, args: call.args })) call = { failure: failure("invalid", verb + ": the flags are too large: 256 KiB of text at most, all together (base64 makes bytes a third larger)") };
    if (call.failure) return Promise.resolve(refused(typeof verb === "string" && verb ? verb : "cf.run", call.failure));
    options = options || {};
    var msg = { type: "cf:run", id: "", verb: verb, args: call.args };
    if (options.yes === true) msg.yes = true;
    return atApp(msg, {
      label: verb,
      timeout: typeof options.timeout === "number" ? options.timeout : RUN_MS,
      signal: options.signal,
      // A name that is no command goes to the app all the same, which says so, instead of sending
      // the page after a click it does not need.
      refusal: function () { return !gesture && known(readyMsg.verbs, verb) ? needsGesture(verb) : null; },
    });
  }

  // Whether the app has that verb or action. None are named by an app that could not list them.
  function known(names, name) {
    return names.length === 0 || names.indexOf(name) >= 0;
  }

  // cf.invoke: an action or a navigation that pluginsdk/pageapi declares.
  function invoke(name, args, options) {
    var gesture = inGesture();
    var label = callName("cf.invoke", name);
    var call = calls.checked(name, args, options, calls.invokeArgs(name));
    if (call.failure) return Promise.resolve(refused(label, call.failure));
    options = options || {};
    var msg = { type: "cf:invoke", id: "", name: name, args: call.args };
    if (options.yes === true) msg.yes = true;
    if (options.ask === true) msg.ask = true;
    if (options.pick === true) msg.pick = true;
    return atApp(msg, {
      // No timeout: the user's answer to what it asks takes as long as they take, and the app
      // bounds each of its own calls.
      label: name, timeout: 0, signal: options.signal, acts: true,
      refusal: function () { return !gesture && known(readyMsg.actions, name) ? needsGesture(name) : null; },
      // The user's answer in the app's dialog or picker (what they made or picked, or work they
      // started there that runs on) is as good as a press: the page may follow up on it, however
      // long they took. A no, or a dialog that ended any other way, is not.
      answer: msg.ask || msg.pick ? function (result) {
        if (result.ok || result.code === "running") lastGesture = Date.now();
        return result;
      } : undefined,
    });
  }

  // cf.fetch: the app makes the request, so the API's CORS rules do not apply. No gesture needed:
  // it changes nothing in the app.
  function fetchVia(url, init) {
    var request = calls.request(url, init);
    if (request.failure) return Promise.resolve(refused("cf.fetch", request.failure));
    var msg = { type: "cf:fetch", id: "" };
    Object.keys(request.args).forEach(function (k) { msg[k] = request.args[k]; });
    return atApp(msg, {
      label: "cf.fetch " + request.host, timeout: msg.timeout + limits.fetchGraceMs, total: msg.timeout, signal: init && init.signal, still: true,
      answer: function (result) { return calls.answered(request.host, result); },
    });
  }

  // Starts (or, after the app's confirm dialog, resumes) a call's timeout with what is left of it.
  function arm(p) {
    if (!(p.left > 0)) return;
    p.until = Date.now() + p.left;
    p.timer = setTimeout(function () { p.stop(calls.timedOut(p.label, p.total)); }, p.left);
  }

  // cf:pending: the call waits on the user, so its clock stops until cf:resume.
  function pause(id) {
    var p = pending[id];
    if (!p || !p.timer) return;
    clearTimeout(p.timer);
    p.timer = 0;
    p.left = Math.max(1, p.until - Date.now());
  }

  // What a call is named in a page check and in the page's error badge.
  function callName(call, name) {
    return call + "(" + JSON.stringify(typeof name === "string" ? name : "") + ")";
  }

  function read(name, args, options) {
    var checked = calls.checked(name, args, options, limits.readArgs);
    if (checked.failure) return Promise.resolve(refused(callName("cf.read", name), checked.failure));
    var signal = options && options.signal;
    if (signal && signal.aborted) return Promise.resolve(calls.cancelled());
    if (readLine.length >= limits.waiting) return Promise.resolve(calls.tooManyWaiting());
    var msg = resourceMessage("cf:read", name, checked.args, options);
    return new Promise(function (resolve) {
      var over = false;
      var timer = 0;
      // Its place in the line is held from now on, also while the app has not said hello, so that
      // a burst of reads in one task finds the line as full as it is.
      var call = { start: start, finish: finish, ready: false };
      readLine.push(call);
      function finish(result) {
        if (over) return;
        over = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener("abort", abort);
        readLine = readLine.filter(function (x) { return x !== call; });
        delete reads[msg.id];
        resolve(result);
        pumpReads();
      }
      // Gives up on it, also at the app if it is there.
      function stop(result) {
        if (reads[msg.id]) post({ type: "cf:cancel", id: msg.id });
        finish(result);
      }
      function abort() {
        stop(calls.cancelled());
      }
      function start() {
        msg.id = nextId();
        reads[msg.id] = call;
        timer = setTimeout(function () { stop(calls.timedOut(name, limits.readMs)); }, limits.readMs);
        post(msg);
      }
      if (signal) signal.addEventListener("abort", abort, { once: true });
      // Once the app said hello a read goes now, as in a plugin's page: a burst then fills the
      // places at the app before the line.
      if (readyMsg) {
        call.ready = true;
        pumpReads();
        return;
      }
      whenReady(READY_MS).then(function () {
        if (over) return;
        call.ready = true;
        pumpReads();
      }, function (e) {
        finish(failure(e.code, e.message));
      });
    });
  }

  // Starts the reads that wait for a place, the oldest first, while there is one.
  function pumpReads() {
    for (var i = 0; i < readLine.length && Object.keys(reads).length < limits.reads && Object.keys(reads).length + acting < limits.calls;) {
      if (readLine[i].ready) readLine.splice(i, 1)[0].start();
      else i += 1;
    }
  }

  function resourceMessage(type, name, args, options) {
    var msg = { type: type, id: "", name: name, args: args };
    if (options && options.select !== undefined) msg.select = options.select.slice();
    return msg;
  }

  // cf.watch: the watches of one thing share one at the app. The last result is kept, so one
  // that joins has it at once, as if it were the first. It never calls back before it returned.
  function watchResource(name, args, fn, options) {
    var label = callName("cf.watch", name);
    if (typeof fn !== "function") throw new TypeError("watch(name, args, fn, options?): fn is a function");
    var l = { fn: fn, on: true };
    function refuse(result) {
      Promise.resolve().then(function () { hear(l, refused(label, result)); });
      return function () { l.on = false; };
    }
    var checked = calls.checked(name, args, options, limits.readArgs);
    if (checked.failure) return refuse(checked.failure);
    var msg = resourceMessage("cf:watch", name, checked.args, options);
    var key = calls.watchKey(name, msg.args, msg.select);
    var feed = feeds[key];
    if (!feed && Object.keys(feeds).length >= limits.watches) endLeft();
    if (!feed && Object.keys(feeds).length >= limits.watches) return refuse(calls.tooManyWatches());
    if (!feed) {
      feed = feeds[key] = { id: "", key: key, msg: msg, listeners: [l], result: null, data: undefined, ended: false };
      startFeed(feed);
    } else {
      feed.listeners.push(l);
      // One that the app gave up (the page lost its trust, say) starts again for whoever comes
      // now, and the others hear of it with them.
      if (feed.ended) startFeed(feed);
      else if (feed.result) {
        var known = feed.result;
        // Unless a later one came first, which it has heard.
        Promise.resolve().then(function () { if (feed.result === known) hear(l, known); });
      }
    }
    return function () {
      if (!l.on) return;
      l.on = false;
      feed.listeners = feed.listeners.filter(function (x) { return x !== l; });
      if (feed.listeners.length > 0 || feeds[key] !== feed) return;
      // A component that is mounted again in this task, as React's StrictMode and a list in
      // another order do, finds its watch still here.
      if (left.length === 0) Promise.resolve().then(endLeft);
      left.push(feed);
    };
  }

  function endLeft() {
    left.forEach(function (feed) {
      if (feed.listeners.length > 0 || feeds[feed.key] !== feed) return;
      delete feeds[feed.key];
      unwatchFeed(feed);
    });
    left = [];
  }

  function unwatchFeed(feed) {
    if (!feed.id) return;
    post({ type: "cf:unwatch", id: feed.id });
    delete feedIds[feed.id];
    feed.id = "";
  }

  function startFeed(feed) {
    unwatchFeed(feed);
    feed.result = null;
    feed.ended = false;
    var id = nextId();
    feed.starting = id;
    whenReady(READY_MS).then(function () {
      if (feeds[feed.key] !== feed || feed.starting !== id) return;
      feed.id = feed.msg.id = id;
      feedIds[id] = feed;
      post(feed.msg);
    }, function (e) {
      if (feed.starting === id) tellFeeds([{ feed: feed, result: failure(e.code, e.message), ended: true }]);
    });
  }

  // Every value is in place before anybody hears of one, so a listener that looks at what
  // another one has finds the same. A failure comes with the last value if that still stands. One
  // without it says nothing of the value that is here, unless the watch is over or the value was
  // cleared (WatchTold of the app's pageWatches.ts): the daemon was away, say, so it stays.
  function tellFeeds(told) {
    var hearing = [];
    told.forEach(function (t) {
      var result = t.result;
      // One failure of the app's can be the same object for every watch: it is never written to.
      var data = result.data;
      if (!result.ok && data === undefined && !t.ended && !t.cleared) data = t.feed.data;
      // The app gives a value again after its daemon was away. An equal one is the same object.
      if (calls.same(t.feed.data, data)) data = t.feed.data;
      if (data !== undefined) result = Object.assign({}, result, { data: data });
      t.feed.data = data;
      t.feed.result = result;
      t.feed.ended = t.ended;
      t.feed.listeners.forEach(function (l) { hearing.push([l, result]); });
    });
    hearing.forEach(function (h) { hear(h[0], h[1]); });
  }

  // A listener's own error is the page's, and does not keep the others from hearing.
  function hear(l, result) {
    if (!l.on) return;
    try {
      l.fn(result);
    } catch (err) {
      if (typeof window.reportError === "function") window.reportError(err);
      else if (window.console) console.error(err);
    }
  }

  // cf:resource: the answers of reads, and the values that watches have now.
  function resource(m) {
    var told = [];
    m.values.forEach(function (v) {
      if (reads[v.id]) reads[v.id].finish(v.result);
      else if (feedIds[v.id]) told.push({ feed: feedIds[v.id], result: v.result, ended: !!v.ended, cleared: !!v.cleared });
    });
    tellFeeds(told);
  }

  // The page's link to the theme's stylesheet, at its address or the one from before there was a
  // version in it.
  function themeLink() {
    return document.querySelector('link[href*="/cf/v1/theme.css"], link[href*="/cf/theme.css"]');
  }

  // The scheme a page pinned with /cf/v1/theme.css?scheme=light (or dark), or "".
  function pinnedScheme() {
    var link = themeLink();
    var m = /[?&]scheme=(dark|light)\b/.exec(String((link && link.href) || ""));
    return m ? m[1] : "";
  }

  // The new slots on :root, over the stylesheet's, so a page that only links /cf/v1/theme.css
  // repaints without the reload a missing ack would cost it. A page pinned to a scheme keeps
  // its stylesheet's slots while the app shows the other (cf.theme still says what it shows).
  function applyTheme(t) {
    if (!t || typeof t !== "object") return;
    cf.theme = { id: t.id, scheme: t.scheme, vars: t.vars || {} };
    var root = document.documentElement;
    var pinned = pinnedScheme();
    if (pinned && pinned !== t.scheme) {
      if (root) {
        Object.keys(t.vars || {}).forEach(function (k) {
          if (k.indexOf("--") === 0) root.style.removeProperty(k);
        });
        root.style.colorScheme = "";
      }
      return;
    }
    if (root && t.vars && typeof t.vars === "object") {
      Object.keys(t.vars).forEach(function (k) {
        if (k.indexOf("--") === 0) root.style.setProperty(k, String(t.vars[k]));
      });
    }
    // The stylesheet sets color-scheme with the slots; a page without it keeps its own.
    if (root && (t.scheme === "dark" || t.scheme === "light") && themeLink()) {
      root.style.colorScheme = t.scheme;
    }
  }

  function onTheme(fn) {
    if (typeof fn !== "function") throw cfError("invalid", "cf.onTheme(fn): a function");
    themeFns.push(fn);
    return function () {
      themeFns = themeFns.filter(function (x) { return x !== fn; });
    };
  }

  function px(v) {
    return parseFloat(v) || 0;
  }

  // The page's height: the body's, with its margins, or further down the margin box of
  // its last in-flow child. A first or last child's vertical margin collapses out of a body
  // with no padding or border (ui.css's body has no margin either), and scrollHeight misses
  // it: `<Card className="m-3">` alone would be cut by 24px. Fixed and absolute children
  // are left out: an overlay is the frame's height, and scrollHeight counts the rest.
  function measure() {
    var b = document.body;
    if (!b) return 0;
    var cs = window.getComputedStyle(b);
    var h = b.scrollHeight + px(cs.marginTop) + px(cs.marginBottom);
    var y = window.scrollY || 0;
    var kids = b.children || [];
    for (var i = 0; i < kids.length; i++) {
      var ks = window.getComputedStyle(kids[i]);
      if (ks.position === "fixed" || ks.position === "absolute" || ks.display === "none") continue;
      var edge = kids[i].getBoundingClientRect().bottom + y;
      var below = px(cs.paddingBottom) + px(cs.borderBottomWidth);
      // With nothing between them, the child's and the body's bottom margins collapse to the larger.
      var gap = below > 0 ? px(ks.marginBottom) + below + px(cs.marginBottom) : Math.max(px(ks.marginBottom), px(cs.marginBottom));
      h = Math.max(h, edge + gap);
    }
    return Math.ceil(h);
  }

  function resize(height) {
    var h = typeof height === "number" && isFinite(height) && height > 0 ? Math.ceil(height) : measure();
    if (h <= 0) return;
    lastHeight = h;
    post({ type: "cf:resize", height: h });
  }

  var resizeQueued = false;
  function queueResize() {
    if (resizeQueued) return;
    resizeQueued = true;
    window.requestAnimationFrame(function () {
      resizeQueued = false;
      var h = measure();
      if (h > 0 && h !== lastHeight) resize(h);
    });
  }

  // One write through to the app (cf:store; text null removes), applied here at once. A
  // refusal (the storage is full, the key too long) puts back what was there before the page
  // hears of it, so keys() and clear() right after it do not see the refused key; the app's
  // cf:storage after it puts back what is stored.
  function write(key, text) {
    var before = stored[key];
    if (text === null) delete stored[key];
    else stored[key] = text;
    writing[key] = (writing[key] || 0) + 1;
    var id = nextId();
    return new Promise(function (resolve) {
      stores[id] = { key: key, before: before, resolve: resolve };
      post({ type: "cf:store", id: id, key: key, value: text });
    });
  }

  // A write that failed is in the console too, for a page that does not look at its result.
  function told(result) {
    if (!result.ok && window.console) console.error("cf.storage: " + result.error);
    return result;
  }

  // A write once the app said hello, in the order of the calls.
  function afterHello(run) {
    return (readyMsg ? run() : whenReady(READY_MS).then(run, function (e) { return failure(e.code, e.message); })).then(told);
  }

  function put(key, value) {
    var text;
    try {
      text = JSON.stringify(value);
    } catch (e) {
      return Promise.resolve(told(failure("invalid", "the value of " + key + " is not JSON")));
    }
    if (text !== undefined && tooLarge({ type: "cf:store", key: key, value: text })) return Promise.resolve(told(failure("too-large", key + " is too large (256 KiB at most)")));
    return afterHello(function () { return write(key, text === undefined ? null : text); });
  }

  // In a page that is not trusted it is empty, and the app refuses each write (settle).
  function storage(prefix) {
    var base = prefix ? String(prefix) + ":" : "";
    // What the page would take for an empty storage before the app gave it what is there, and
    // then write over it.
    function own() {
      if (!readyMsg) throw cfError("unavailable", "cf.storage: Code Foundry has not answered this page yet; await cf.ready before get and keys");
      return Object.keys(stored).filter(function (k) { return k.indexOf(base) === 0; });
    }
    return {
      get: function (key) {
        var raw = own().indexOf(base + key) < 0 ? undefined : stored[base + key];
        if (raw === undefined) return null;
        try {
          return JSON.parse(raw);
        } catch (e) {
          return raw;
        }
      },
      set: function (key, value) {
        return put(base + key, value);
      },
      remove: function (key) {
        return put(base + key, undefined);
      },
      keys: function () {
        return own().map(function (k) { return k.slice(base.length); });
      },
      clear: function () {
        return afterHello(function () {
          return Promise.all(own().map(function (k) { return write(k, null); })).then(function (results) {
            return results.filter(function (r) { return !r.ok; })[0] || { ok: true, data: null };
          });
        });
      },
      onChange: function (fn) {
        return watch(base, function () {
          return own().map(function (k) { return k.slice(base.length); });
        }, fn);
      },
    };
  }

  // cf:storage: the whole storage, after another copy of the page wrote (in this window or
  // another), or a write was refused. The keys whose value it changed here are announced.
  function restore(values) {
    if (!values || typeof values !== "object") return;
    var changed = [];
    Object.keys(stored).forEach(function (k) {
      if (!writing[k] && typeof values[k] !== "string") {
        delete stored[k];
        changed.push(k);
      }
    });
    Object.keys(values).forEach(function (k) {
      if (!writing[k] && typeof values[k] === "string" && stored[k] !== values[k]) {
        stored[k] = values[k];
        changed.push(k);
      }
    });
    announce(changed);
  }

  // Tells each onChange watcher the keys of its prefix among `keys` (whole keys), without
  // the prefix. Never for the page's own write: write() changes `stored` without announcing,
  // and the app's map after it holds what the page wrote, which changes nothing here.
  function announce(keys) {
    if (keys.length === 0) return;
    watchers.slice().forEach(function (w) {
      if (watchers.indexOf(w) < 0) return;
      var mine = keys.filter(function (k) { return k.indexOf(w.base) === 0; }).map(function (k) { return k.slice(w.base.length); });
      if (mine.length > 0) tell(w, mine);
    });
  }

  function tell(w, keys) {
    try {
      w.fn(keys);
    } catch (err) {
      if (window.console) console.error(err);
    }
  }

  // cf.storage(prefix).onChange(fn): fn(keys) once now (a microtask later, or once the app said
  // hello) with every key the prefix holds, as cf.watch calls with the value now, then with the
  // keys another copy of the page or the app changed (set or removed); the storage holds the new
  // values when fn runs. Returns an unsubscribe.
  function watch(base, keysNow, fn) {
    if (typeof fn !== "function") throw cfError("invalid", "cf.storage().onChange(fn): a function");
    var w = { base: base, fn: fn };
    var on = true;
    // Before the hello it would hear of that as of a change, and then once more.
    if (readyMsg) watchers.push(w);
    (readyMsg ? Promise.resolve() : whenReady(0)).then(function () {
      if (!on) return;
      if (watchers.indexOf(w) < 0) watchers.push(w);
      tell(w, keysNow());
    }, function () {}); // outside the app nothing is ever stored
    return function () {
      on = false;
      watchers = watchers.filter(function (x) { return x !== w; });
    };
  }

  // cf:result: how a run, a fetch, an action or a write of the storage ended.
  function settle(id, result) {
    var w = stores[id];
    if (w) {
      delete stores[id];
      if (--writing[w.key] <= 0) delete writing[w.key];
      if (result.ok) {
        w.resolve({ ok: true, data: null });
        return;
      }
      // Refused, and no later write of the key in flight (its value stays): the key as it
      // was, announced, since the page may have drawn the value it set.
      if (!writing[w.key]) {
        var refusedText = stored[w.key];
        if (w.before === undefined) delete stored[w.key];
        else stored[w.key] = w.before;
        if (stored[w.key] !== refusedText) announce([w.key]);
      }
      w.resolve(failure(result.code, result.error));
      return;
    }
    if (pending[id]) pending[id].finish(result);
  }

  function receive(e) {
    if (e.source !== host || !embedded) return;
    var m = e.data;
    if (!m || typeof m !== "object" || typeof m.type !== "string") return;
    switch (m.type) {
      case "cf:ready":
        readyMsg = m;
        clearTimeout(readyTimer);
        cf.thread = m.thread && typeof m.thread === "object" ? { id: String(m.thread.id || ""), name: String(m.thread.name || "") } : null;
        restore(m.storage);
        if (m.theme) applyTheme(m.theme);
        readyWaiters.splice(0).forEach(function (w) {
          clearTimeout(w.timer);
          w.resolve(m);
        });
        resolveReady(window.cf);
        queueResize();
        break;
      case "cf:result":
        settle(m.id, m.result);
        break;
      case "cf:resource":
        resource(m);
        break;
      case "cf:pending":
        pause(m.id);
        break;
      case "cf:resume":
        var r = pending[m.id];
        if (r && !r.timer) arm(r);
        break;
      case "cf:storage":
        restore(m.values);
        break;
      case "cf:theme":
        applyTheme(m);
        themeFns.slice().forEach(function (fn) {
          try {
            fn(cf.theme);
          } catch (err) {
            if (window.console) console.error(err);
          }
        });
        post({ type: "cf:theme:ack" });
        break;
    }
  }

  var resolveReady;
  var rejectReady;
  var ready = new Promise(function (resolve, reject) {
    resolveReady = resolve;
    rejectReady = reject;
  });
  ready.catch(function () {}); // a page that never awaits it outside the app logs nothing
  if (!bridged) rejectReady(notShown());
  else {
    readyTimer = setTimeout(function () {
      if (!readyMsg) rejectReady(cfError("unavailable", "Code Foundry did not answer this page"));
    }, READY_MS);
  }

  var cf = {
    ready: ready,
    thread: null,
    theme: null,
    read: read,
    watch: watchResource,
    invoke: invoke,
    run: run,
    onTheme: onTheme,
    resize: resize,
    storage: storage,
    fetch: fetchVia,
    copyText: calls.copyText,
  };
  // In a page from before, then() goes on when a run, a fetch or a write worked, and catch() has what
  // went wrong. These fail to it as they did, so that no refusal passes for a success. What came
  // later (read, watch, invoke) never rejected in any page.
  function rejecting(call, wrong) {
    return function () {
      return call.apply(null, arguments).then(function (result) {
        var no = result.ok ? wrong && wrong(result.data) : result;
        if (no) throw cfError(no.code, no.error);
        return result;
      });
    };
  }
  if (outdated) {
    cf.run = rejecting(run);
    // An error status had ok: false. Now ok says that there is an answer.
    cf.fetch = rejecting(fetchVia, function (answer) {
      return answer.status >= 200 && answer.status < 300 ? null : failure("failed", new URL(answer.url).host + " answered " + answer.status);
    });
    cf.storage = function (prefix) {
      var s = storage(prefix);
      ["set", "remove", "clear"].forEach(function (name) { s[name] = rejecting(s[name]); });
      return s;
    };
  }
  // A page from before may look for what is gone before it asks the app for anything, which then
  // hears of it here, so that it can say that the page needs an update.
  if (outdated) {
    ["on", "off"].forEach(function (name) {
      Object.defineProperty(cf, name, { get: function () { post({ type: "cf:gone", member: "cf." + name }); } });
    });
  }
  window.cf = cf;

  window.addEventListener("message", receive);
  // A reload keeps the frame's window, so the app could keep feeding the new document what
  // this one asked for: tell it this one goes, so its calls and watches end.
  window.addEventListener("pagehide", function () {
    feeds = {};
    feedIds = {};
    watchers = [];
    post({ type: "cf:bye" });
  });

  function observe() {
    if (typeof ResizeObserver === "function") {
      var ro = new ResizeObserver(queueResize);
      ro.observe(document.documentElement);
      if (document.body) ro.observe(document.body);
    }
    queueResize();
  }
  if (document.body) observe();
  else document.addEventListener("DOMContentLoaded", observe);
  window.addEventListener("load", queueResize);

  post(outdated ? { type: "cf:hello" } : { type: "cf:hello", contract: CONTRACT });
})();

// Escape the page left alone goes to the app: keys in the frame never reach the app's
// document, so the lightbox could not close on Escape once the page had focus. A keydown
// Escape that nothing in the page consumed (default not prevented: an open dialog or menu
// prevents it) posts {type: "cf:key", key: "Escape"} with the frame's nonce; the app
// closes the lightbox showing this frame and ignores it anywhere else. Its own block,
// apart from the bridge above.
(function () {
  "use strict";
  var host = window.parent;
  var nonceMatch = /[?&]cf-nonce=([A-Za-z0-9_-]+)/.exec(location.search || "");
  if (!host || (host === window && !window.__cfDirect) || !nonceMatch || window.__cfKeys) return;
  window.__cfKeys = true;
  // Bubble phase on the window: every handler in the page has had the event by then.
  window.addEventListener("keydown", function (e) {
    if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || e.repeat) return;
    try {
      host.postMessage({ type: "cf:key", key: "Escape", cf: 1, nonce: nonceMatch[1] }, "*");
    } catch (err) {
      // The app is gone.
    }
  });
})();

// A page's own next document keeps the bridge. A navigation the page makes to another file
// of its own (at this origin, which is its grant's own host, or under its own grant's
// /preview/<grant>/ on the preview route) is sent on with the frame's nonce in its query,
// so that document's bridge works too. A navigation to another site or another grant goes
// as it is, without the nonce, so it has no bridge there. With the Navigation API every
// such navigation (a link, location = …, location.assign or replace) is seen with where it
// goes; without it, a followed link is. Its own block, apart from the bridge above.
(function () {
  "use strict";
  var nonceMatch = /[?&]cf-nonce=([A-Za-z0-9_-]+)/.exec(location.search || "");
  var grant = /^[0-9a-f]{32}\.localhost$/.test(location.hostname) ? ["/"] : /^\/preview\/[^/]+\//.exec(location.pathname || "");
  if (window.parent === window || !nonceMatch || !grant || window.__cfFollow) return;
  window.__cfFollow = true;
  var nonce = nonceMatch[1];

  // The URL to load in place of href: the same with the nonce, or "" to let it go as it is.
  function carried(href) {
    var u;
    try {
      u = new URL(String(href), location.href);
    } catch (_) {
      return "";
    }
    if (u.origin !== location.origin || u.pathname.indexOf(grant[0]) !== 0) return "";
    if (/[?&]cf-nonce=/.test(u.search)) return "";
    u.search = (u.search ? u.search + "&" : "?") + "cf-nonce=" + nonce;
    return u.href;
  }

  // A document of an opaque origin (the sandbox of an untrusted page) has the Navigation
  // API's events turned off (HTML: "has entries and events disabled"): no navigate event comes,
  // so it carries the nonce on a followed link, as a browser without the API does.
  var nav = window.origin === "null" ? null : window.navigation;
  if (nav && typeof nav.addEventListener === "function") {
    nav.addEventListener("navigate", function (e) {
      // A form's POST would turn into a GET; a reload or a step back keeps its own URL.
      if (!e.cancelable || e.destination.sameDocument || e.formData || e.downloadRequest) return;
      if (e.navigationType !== "push" && e.navigationType !== "replace") return;
      var next = carried(e.destination.url);
      if (!next) return;
      e.preventDefault();
      if (e.navigationType === "replace") location.replace(next);
      else location.assign(next);
    });
    return;
  }
  // In the bubble phase, after the page's own handlers: a click the page took is the page's.
  window.addEventListener("click", function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target && typeof e.target.closest === "function" ? e.target.closest("a[href], area[href]") : null;
    if (!a || a.hasAttribute("download")) return;
    var target = (a.getAttribute("target") || "").toLowerCase();
    if (target && target !== "_self") return;
    var next = carried(a.href);
    if (!next) return;
    e.preventDefault();
    location.assign(next);
  });
})();
