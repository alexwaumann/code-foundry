// What read, watch, invoke, fetch and copyText have in common in both clients of a page: bridge.js, which
// an HTML page in a frame loads, and pageClient.js (gui/frontend/src/components/plugin), which
// the app puts into a plugin's page and a self-contained one. It is a plain script, since neither
// has a build step: the daemon serves it in front of the one, and the app puts it in front of the
// other. It leaves itself on the window for the client right behind it, which takes it from there
// before any script of the page runs. Its types are in the app's pageCalls.ts.
//
// A call's result is {ok: true, data, message?} or {ok: false, code, error, data?}, with a code of
// pluginsdk/pageapi. None of those four throws or rejects for what can happen while a page runs.
(function () {
  "use strict";

  var KB = 1024;
  var limits = {
    readArgs: 8 * KB, // the arguments of a read or a watch, in UTF-8 bytes of JSON
    // Those of an action: room for every one, as the daemon holds each to what it declares; one
    // that carries a file's contents has its own (carries).
    invokeArgs: 392 * KB,
    readMs: 16000, // how long a read may take at the app, which gives up by itself after 15 s
    invokeMs: 125000, // the app bounds its questions and each call by itself before that
    callMs: 15000, // how long the app gives an action, but one that takes longer (takes)
    answerMs: 10000, // how long past an action's own limit the app's answer may take to come
    calls: 8, // reads and actions at the app at once: it refuses more
    reads: 6, // reads of them, so that an action, which cannot wait, finds a place
    waiting: 64, // calls that wait for a place
    watches: 1000, // different ones, as in the app and the daemon
    fetches: 8,
    fetchMs: 30000,
    fetchMaxMs: 120000,
    fetchGraceMs: 5000, // how long past its timeout a fetch waits for the daemon's own
    fetchBody: KB * KB, // in UTF-8 bytes
  };

  // The actions that take longer than callMs: how long each may take, in ms by name (pageapi's
  // Operation.Takes). The daemon puts them in front of this script for a page in a frame
  // (internal/bridge), the app for its own pages (pageCalls.ts).
  var takes = window.__cfTakes || {};
  delete window.__cfTakes;

  // The actions that carry a file's contents, file.edit and file.write: how many bytes of JSON
  // each call of one carries, in place of invokeArgs (pageapi's Operation.SentLimit). They come
  // the same way.
  var carries = window.__cfCarries || {};
  delete window.__cfCarries;

  // How many bytes of JSON the arguments of an action of that name may take.
  function invokeArgs(name) {
    var c = Object.prototype.hasOwnProperty.call(carries, name) ? carries[name] : 0;
    return typeof c === "number" && c > limits.invokeArgs ? c : limits.invokeArgs;
  }

  // How long a page waits for the app's answer to an action: invokeMs, and as much longer as the
  // action takes longer than callMs.
  function invokeMs(name) {
    var t = Object.prototype.hasOwnProperty.call(takes, name) ? takes[name] : 0;
    return typeof t === "number" && t > limits.callMs ? limits.invokeMs + t - limits.callMs + limits.answerMs : limits.invokeMs;
  }

  function failure(code, error) {
    return { ok: false, code: code, error: error };
  }
  function cancelled() {
    return failure("cancelled", "the page cancelled this call");
  }
  function timedOut(what, ms) {
    // Whole seconds, and tenths under 10 s ("1.5 s", not "2 s").
    return failure("timeout", what + " did not answer in " + String(ms >= 10000 ? Math.round(ms / 1000) : Math.round(ms / 100) / 10) + " s");
  }
  function tooManyWaiting() {
    return failure("too-many", "this page already has " + limits.waiting + " calls waiting, the most it may have: wait for some to end");
  }
  function tooManyWatches() {
    return failure("too-many", "this page already has " + limits.watches + " watches, the most it may have: end some, or watch only what is in view");
  }

  function bytes(text) {
    return new TextEncoder().encode(text).length;
  }

  // Whether a signal is none or one that a call can follow. An AbortSignal of another frame is
  // one too, so it is told by what it has, not by instanceof.
  function signalOrNone(signal) {
    return signal === undefined || signal === null ||
      (typeof signal === "object" && typeof signal.aborted === "boolean" &&
        typeof signal.addEventListener === "function" && typeof signal.removeEventListener === "function");
  }
  var notASignal = "signal is an AbortSignal, such as an AbortController's signal";

  // The options of a call are an object. A signal alone is none: it would be taken for options
  // without one, and the call could not be cancelled.
  function wrongOptions(options) {
    if (options === undefined || options === null) return null;
    if (Array.isArray(options)) return failure("invalid", "give the fields to select in the options, as { select: [...] }");
    if (typeof options !== "object") return failure("invalid", "the options of a call are an object, such as { signal }");
    if ("aborted" in options) return failure("invalid", "give the signal in the options, as { signal }");
    if (!signalOrNone(options.signal)) return failure("invalid", notASignal);
    if (options.select !== undefined && !(Array.isArray(options.select) && options.select.every(function (p) { return typeof p === "string"; }))) {
      return failure("invalid", "select is a list of paths to fields");
    }
    return null;
  }

  // What is wrong with a call, as {failure}, or its arguments as JSON has them.
  function checked(name, args, options, limit) {
    if (typeof name !== "string" || name === "") return { failure: failure("invalid", "the first argument is the name of an operation, such as \"pr.list\"") };
    if (args === undefined || args === null) args = {};
    if (typeof args !== "object" || Array.isArray(args)) return { failure: failure("invalid", "the arguments of " + name + " are an object") };
    var wrong = wrongOptions(options);
    if (wrong) return { failure: wrong };
    // As JSON has them, which a toJSON of the page's may make into anything, or nothing.
    var json, sent;
    try {
      json = JSON.stringify(args);
      sent = typeof json === "string" ? JSON.parse(json) : undefined;
    } catch (e) {
      return { failure: failure("invalid", "the arguments of " + name + " are not JSON") };
    }
    if (!sent || typeof sent !== "object" || Array.isArray(sent)) return { failure: failure("invalid", "the arguments of " + name + " are an object as JSON has it") };
    if (bytes(json) > limit) return { failure: failure("invalid", "the arguments of " + name + " exceed " + limit / KB + " KiB") };
    return { args: sent };
  }

  // A text that is the same for what is one watch at the app: equal arguments, whichever order
  // their members have, and the same fields. An empty selection is all of the value, as is none. One
  // that is no list stays as it is, to be refused.
  function watchKey(name, args, select) {
    var fields = !Array.isArray(select) ? select : select.length === 0 ? undefined : select.slice().sort().filter(function (p, i, all) { return p !== all[i - 1]; });
    return JSON.stringify([name, args, fields], function (_, v) {
      if (!v || typeof v !== "object" || Array.isArray(v)) return v;
      var out = {};
      Object.keys(v).sort().forEach(function (k) { out[k] = v[k]; });
      return out;
    });
  }

  // Whether two values of JSON are equal. The way from the app does not keep the order of members.
  function same(a, b) {
    if (a === b || !a || !b || typeof a !== "object" || typeof b !== "object") return a === b;
    var names = Object.keys(a);
    return Array.isArray(a) === Array.isArray(b) && names.length === Object.keys(b).length &&
      names.every(function (k) { return Object.prototype.hasOwnProperty.call(b, k) && same(a[k], b[k]); });
  }

  // Not a timer, which a hidden page gets late.
  function nextTask(fn) {
    var channel = new MessageChannel();
    channel.port1.onmessage = function () {
      channel.port1.close();
      fn();
    };
    channel.port2.postMessage(null);
  }
  // What an action did is in the values that came just before its result. A component that keeps
  // them with React's setState draws in a task that React asks for when it hears them, and its
  // effects run in another, so the page's code goes on after both.
  function afterValues(goOn) {
    nextTask(function () { nextTask(goOn); });
  }

  function headersOf(given) {
    var headers = {};
    if (given === undefined || given === null) return headers;
    if (typeof given !== "object") throw new Error("the headers of a fetch are an object of strings");
    // A Headers would drop the names a browser forbids. The daemon refuses them with a reason.
    if (Array.isArray(given)) given.forEach(function (pair) { headers[String(pair[0])] = String(pair[1]); });
    else if (typeof given.forEach === "function") given.forEach(function (v, k) { headers[k] = String(v); });
    else Object.keys(given).forEach(function (k) { if (given[k] !== undefined && given[k] !== null) headers[k] = String(given[k]); });
    return headers;
  }

  function requestOf(url, init) {
    var target;
    try {
      target = new URL(url);
    } catch (e) {
      throw new Error(String(url).slice(0, 80) + " is not an absolute URL");
    }
    if (target.protocol !== "http:" && target.protocol !== "https:") throw new Error("fetch takes http and https URLs, not " + target.protocol);
    if (init === undefined || init === null) init = {};
    if (typeof init !== "object") throw new Error("the second argument of fetch is an object, such as { method, headers, body }");
    if (!signalOrNone(init.signal)) throw new Error(notASignal);
    var method = init.method === undefined ? "GET" : String(init.method).toUpperCase();
    var headers = headersOf(init.headers);
    var body = init.body === undefined || init.body === null ? "" : init.body;
    var type = "";
    if (body instanceof URLSearchParams) {
      body = body.toString();
      type = "application/x-www-form-urlencoded;charset=UTF-8";
    } else if (typeof body === "object") {
      var kind = Object.prototype.toString.call(body).slice(8, -1);
      if (kind !== "Object" && kind !== "Array") throw new Error("the body of a fetch is text, a form or JSON, not " + kind);
      body = JSON.stringify(body);
      type = "application/json";
    }
    if (typeof body !== "string") throw new Error("the body of a fetch is text, a form or JSON");
    if (type && !Object.keys(headers).some(function (k) { return k.toLowerCase() === "content-type"; })) headers["Content-Type"] = type;
    if (body !== "" && (method === "GET" || method === "HEAD")) throw new Error("a " + method + " request has no body");
    if (bytes(body) > limits.fetchBody) throw new Error("the body of a fetch is at most 1 MiB");
    var timeout = typeof init.timeout === "number" && init.timeout > 0 ? Math.min(init.timeout, limits.fetchMaxMs) : limits.fetchMs;
    return { url: target.href, method: method, headers: headers, body: body, timeout: timeout };
  }

  // The request of fetch(url, init), as {args, host}, or what is wrong with it, as {failure}.
  function request(url, init) {
    try {
      var args = requestOf(url, init);
      return { args: args, host: new URL(args.url).host };
    } catch (e) {
      return { failure: failure("invalid", e instanceof Error ? e.message : "this request cannot be sent") };
    }
  }

  // The result of a fetch with its answer, whatever the status, whose body came whole. The answer
  // has no `ok` of its own: the result's says that there is an answer, and `status` which.
  function answered(host, result) {
    if (!result.ok) return result;
    var answer = result.data;
    var body = answer.body;
    return {
      ok: true,
      data: {
        status: answer.status,
        statusText: answer.statusText,
        url: answer.url,
        headers: answer.headers,
        text: function () { return body; },
        json: function () {
          try {
            return JSON.parse(body);
          } catch (e) {
            throw new SyntaxError(host + " answered " + answer.status + " with no JSON: " + body.slice(0, 80));
          }
        },
      },
    };
  }

  // Copies text and resolves to whether it did, in the page itself: the app is not asked. A
  // browser allows it only for a few seconds after a click or a key press in the page. It leaves
  // the focus and what is selected alone.
  function copyText(text) {
    text = String(text);
    // A document that is no secure context has no clipboard.
    if (!navigator.clipboard) return Promise.resolve(copyByCommand(text));
    return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return false; });
  }

  // The copy command, with its event filled in.
  function copyByCommand(text) {
    var copied = false;
    // Cancelled, WebKit runs the command with nothing selected too.
    function allow(e) { e.preventDefault(); }
    function fill(e) {
      if (e.clipboardData) e.clipboardData.setData("text/plain", text);
      e.preventDefault();
      e.stopImmediatePropagation();
      copied = !!e.clipboardData;
    }
    document.addEventListener("beforecopy", allow, true);
    document.addEventListener("copy", fill, true);
    try {
      // Deprecated, and the only copy without the clipboard. In a frame without a secure context
      // WebKit's answers false for a copy that it did: the event, which comes only with a click
      // or a key press, says it.
      document.execCommand("copy");
      return copied;
    } finally {
      document.removeEventListener("beforecopy", allow, true);
      document.removeEventListener("copy", fill, true);
    }
  }

  window.__cfCalls = {
    limits: limits,
    invokeMs: invokeMs,
    invokeArgs: invokeArgs,
    failure: failure,
    cancelled: cancelled,
    timedOut: timedOut,
    tooManyWaiting: tooManyWaiting,
    tooManyWatches: tooManyWatches,
    wrongOptions: wrongOptions,
    checked: checked,
    watchKey: watchKey,
    same: same,
    nextTask: nextTask,
    afterValues: afterValues,
    request: request,
    answered: answered,
    copyText: copyText,
  };
})();
