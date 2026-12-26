// The first script of a page's document in a plain browser (browserPageViews.ts): what pageHost.js
// does in the window's isolated world. Here it shares its world with the page, so it takes what it
// uses before the page's code runs, and the page cannot speak for it: its packets carry a secret
// that leaves this script only to the shell, and it reports only input that the browser made.
(() => {
  "use strict";
  const script = /** @type {HTMLScriptElement} */ (document.currentScript);
  const secret = String(script.dataset.secret);
  const shell = String(script.dataset.shell);
  script.remove();
  const apply = Reflect.apply;
  // Taken from their descriptors now, so that what the page later puts in their place is not called.
  /** @param {object} of @param {string} name */
  const own = (of, name) => /** @type {{ value?: unknown, get?: unknown }} */ (Object.getOwnPropertyDescriptor(of, name));
  /** @param {object} of @param {string} name */
  const method = (of, name) => /** @type {Function} */ (own(of, name).value);
  /** @param {object} of @param {string} name */
  const getter = (of, name) => /** @type {Function} */ (own(of, name).get);
  const listen = method(EventTarget.prototype, "addEventListener");
  const unlisten = method(EventTarget.prototype, "removeEventListener");
  const stop = method(Event.prototype, "stopImmediatePropagation");
  const prevent = method(Event.prototype, "preventDefault");
  const portPost = method(MessagePort.prototype, "postMessage");
  const portStart = method(MessagePort.prototype, "start");
  const focus = method(HTMLElement.prototype, "focus");
  const stringify = JSON.stringify;
  const parse = JSON.parse;
  const now = method(Performance.prototype, "now");
  const clock = () => /** @type {number} */ (apply(now, performance, []));
  const dataOf = getter(MessageEvent.prototype, "data");
  const sourceOf = getter(MessageEvent.prototype, "source");
  const portsOf = getter(MessageEvent.prototype, "ports");
  const keyOf = getter(KeyboardEvent.prototype, "key");
  const shiftOf = getter(KeyboardEvent.prototype, "shiftKey");
  const composingOf = getter(KeyboardEvent.prototype, "isComposing");
  const host = window.parent;
  // The shell's window is of another origin, whose methods a frame has as its own properties.
  const hostPost = method(host, "postMessage");
  /** @param {string} type @param {object} [fields] */
  const send = (type, fields) => { apply(hostPost, host, [{ ...fields, cfRelay: secret, type }, shell]); };
  /** @param {EventTarget} target @param {string} type @param {(e: any) => void} fn @param {boolean | AddEventListenerOptions} [options] */
  const on = (target, type, fn, options) => { apply(listen, target, [type, fn, options]); };
  /** @param {Function} get @param {Event} e @returns {unknown} */
  const read = (get, e) => apply(get, e, []);

  // The window hears input outside the page (pageview_darwin.m); `isTrusted` is the browser's word.
  /** When the last pointer press was, while a read ahead may still come with it (pageHost.js: PRESS_MS). */
  let pressed = -Infinity;
  on(window, "pointerdown", /** @param {Event} e */ e => {
    if (!e.isTrusted) return;
    pressed = clock();
    send("input", { pointer: true });
  }, true);
  on(window, "keydown", /** @param {Event} e */ e => { if (e.isTrusted) send("input", { pointer: false }); }, true);

  // The SDK is the page's first script and transfers its port once, as in pageHost.js.
  /** @type {MessagePort | undefined} */
  let client;
  /** @param {MessageEvent} e */
  function connect(e) {
    const ports = /** @type {readonly MessagePort[]} */ (read(portsOf, e));
    if (!e.isTrusted || read(sourceOf, e) !== window || read(dataOf, e) !== "cf:view:connect" || ports.length !== 1) return;
    apply(stop, e, []);
    apply(unlisten, window, ["message", connect, true]);
    const port = ports[0];
    client = port;
    on(port, "message", /** @param {MessageEvent} m */ m => {
      const data = read(dataOf, m);
      let json;
      try { json = stringify(data); } catch { return; }
      // The shell checks the type and the size, as the window and the daemon do.
      // A read ahead sent as the pointer presses comes with that press, as in pageHost.js: the first one only.
      const press = typeof json === "string" && /** @type {{ type?: unknown } | null} */ (parse(json))?.type === "cf:view:prefetch" && clock() - pressed <= 34;
      if (press) pressed = -Infinity;
      if (typeof json === "string") send("message", { json, ...(press && { pressed: true }) });
    });
    apply(portStart, port, []);
    send("ready");
  }
  on(window, "message", connect, true);
  // The shell's deliveries, which the page itself has from its port only.
  on(window, "message", /** @param {MessageEvent} e */ e => {
    if (read(sourceOf, e) !== host) return;
    apply(stop, e, []);
    const packet = /** @type {{ cfHost?: string, scheme?: string, backwards?: boolean, data?: unknown } | null} */ (read(dataOf, e));
    if (packet?.cfHost === "theme") document.documentElement.style.colorScheme = String(packet.scheme);
    else if (packet?.cfHost === "focus") {
      boundaries();
      entry = packet.backwards ? last : first;
      apply(focus, entry, [{ preventScroll: true }]);
    } else if (packet?.cfHost === "post" && client) apply(portPost, client, [packet.data]);
  }, true);

  // A file of the package that did not load, which the window's scheme handler tells of.
  on(window, "error", /** @param {Event} e */ e => {
    const el = e.target;
    const url = el instanceof HTMLScriptElement || el instanceof HTMLImageElement ? el.src : el instanceof HTMLLinkElement ? el.href : "";
    if (e.isTrusted && url) send("missing", { url });
  }, true);
  on(window, "load", () => { send("load"); }, { once: true });

  // The keyboard's way out of the page at either end, as pageHost.js brackets the body.
  /** @type {HTMLSpanElement | null} */
  let entry = null;
  function edge() {
    const el = document.createElement("span");
    el.tabIndex = 0;
    el.style.cssText = "position:fixed;width:1px;height:1px;opacity:0;pointer-events:none";
    on(el, "focus", () => {
      if (entry === el) return;
      requestAnimationFrame(() => { if (document.activeElement === el && document.hasFocus()) send("leave"); });
    });
    on(el, "blur", () => { if (entry === el) entry = null; });
    on(el, "keydown", /** @param {KeyboardEvent} e */ e => {
      if (e.isTrusted && !read(composingOf, e) && read(keyOf, e) === "Tab" && read(shiftOf, e) === (el === first)) {
        apply(prevent, e, []);
        send("leave");
      }
    });
    return el;
  }
  const first = edge(), last = edge();
  function boundaries() {
    const body = document.querySelector("body");
    if (!body) return;
    if (body.previousSibling !== first) body.before(first);
    if (body.nextSibling !== last) body.after(last);
  }
  on(window, "DOMContentLoaded", boundaries, { once: true });
  on(window, "keydown", /** @param {KeyboardEvent} e */ e => {
    if (e.isTrusted && !read(composingOf, e) && read(keyOf, e) === "Tab") boundaries();
  }, true);
})();
