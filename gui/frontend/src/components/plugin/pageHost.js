// WKUserScript at document start, in the host's isolated WKContentWorld.
// The DOM is shared. Only this world can reach the native relay.
(() => {
  "use strict";
  // A page's dialog is the window that the page opened (pagelib/dialog.tsx): it shares the page's
  // configuration, and so this script, but has no host of its own.
  if (window.opener) return;
  // Capture the host's one-use document URL before author code. Neither a
  // queued response nor a late event may cross a WKWebView navigation.
  const documentURL = location.href;
  // The document's own origin: opaque ("null") for an artifact, cf-document://<its id> for a
  // plugin's page, whose sandbox gives it one so that it can reach its dialogs' windows
  // (pageview_darwin.m). Only a message of the page's own window at this origin connects.
  const own = window.origin;
  /** @typedef {{ type: "theme", scheme: string } | { type: "focus", backwards: boolean } | { type: "post", data: unknown } | { type: "left" }} Delivery */
  /** @typedef {{ type: string }} RequestEnvelope */
  const world = /** @type {{ webkit: { messageHandlers: { pagePort: { postMessage: (data: object) => void } } }, deliver: (packet: Delivery, url: string) => void, leave: () => Promise<void> }} */ (/** @type {unknown} */ (window));
  /** @param {string} type @param {object} [fields] */
  const send = (type, fields) => { world.webkit.messageHandlers.pagePort.postMessage({ type, ...fields, documentURL }); };
  // The messages that the window gives the input they came just after: what may act, and the
  // one-shot reads and fetches that keep that while they run (pageGesture.ts).
  const input = new Set(["cf:view:act", "cf:view:invoke", "cf:view:request", "cf:view:credential", "cf:view:dialog", "cf:chord",
    "cf:view:read", "cf:view:fetch", "cf:view:credentialStatus", "cf:view:credentialFetch"]);
  // A read ahead that the page sends as the pointer presses (a button's pointerdown handler) comes
  // with that press, so that the window loads what the press opens (pagePrefetches.ts). The SDK's
  // message arrives a task after the handler, so "as it presses" is within two frames of it; and
  // only the first one takes the press, so that a hover's or an effect's never does.
  const PRESS_MS = 34;
  let pressed = -Infinity;
  addEventListener("pointerdown", e => { if (e.isTrusted) pressed = performance.now(); }, true);
  /** @param {RequestEnvelope} data */
  function withPress(data) {
    if (data.type !== "cf:view:prefetch" || performance.now() - pressed > PRESS_MS) return false;
    pressed = -Infinity;
    return true;
  }
  // The app's chord that the page posts (cf:chord) runs in the app as a key pressed there when the
  // user pressed that very chord in the page just before: a key event the browser made, with the same
  // key, code and modifiers, within CHORD_MS, and each press for one chord only. The window checks
  // that a key went to the page then (pageview_darwin.m). Any other is taken as the page's own, which
  // runs only the few the app lets a page run (keys/frameKeys.ts). A key pressed in a frame inside
  // the page never comes here.
  const CHORD_MS = 1000;
  /** @typedef {{ key: unknown, code: unknown, meta: unknown, ctrl: unknown, alt: unknown, shift: unknown }} Chord */
  /** The last few keys the user pressed in the page, not yet taken by a chord. @type {(Chord & { at: number })[]} */
  let keys = [];
  /** @param {KeyboardEvent} e */
  function pressedKey(e) {
    keys = [...keys.slice(-3), { key: e.key, code: e.code, meta: e.metaKey, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, at: performance.now() }];
  }
  /** @param {RequestEnvelope} data */
  function vouched(data) {
    if (data.type !== "cf:chord") return false;
    const chord = /** @type {RequestEnvelope & Chord} */ (data);
    const now = performance.now();
    const i = keys.findIndex(k => now - k.at <= CHORD_MS && k.key === chord.key && k.code === chord.code &&
      k.meta === chord.meta && k.ctrl === chord.ctrl && k.alt === chord.alt && k.shift === chord.shift);
    if (i < 0) return false;
    keys.splice(i, 1);
    return true;
  }

  // Leave room for the envelope. The shell and daemon enforce the actual
  // UTF-8 limits and verify each operation against the current binding.
  /** @param {RequestEnvelope} data */
  function messageLimit(data) {
    // Room for the largest action: file.edit's and file.write's 1 MiB of text, however JSON
    // escapes it (pageapi.CarriedArgs). The page's client and the daemon know what each one may have.
    if (data.type === "cf:view:invoke") return 6 * 1024 * 1024 + 16 * 1024;
    if (data.type === "cf:view:dialog") return 400 * 1024;
    if (data.type === "cf:view:draft") return 808 * 1024;
    // A 1 MiB body grows when its control characters are escaped.
    if (data.type === "cf:view:fetch") return 8 * 1024 * 1024;
    return 16 * 1024;
  }

  // The SDK is the first script in the document. It transfers a fresh
  // port once. Page postMessages cannot deliver SDK replies or reconnect.
  /** @type {MessagePort | undefined} */
  let client;
  /** @param {MessageEvent<unknown>} event */
  function connect(event) {
    if (!event.isTrusted || event.source !== window || event.data !== "cf:view:connect" || event.ports.length !== 1) return;
    event.stopImmediatePropagation();
    removeEventListener("message", connect, true);
    if (event.origin !== own || location.protocol !== "cf-document:") {
      send("failed");
      return;
    }
    client = event.ports[0];
    client.onmessage = e => {
      const data = /** @type {RequestEnvelope | null} */ (e.data);
      if (typeof data?.type !== "string") return;
      let json;
      try { json = JSON.stringify(data); } catch { return; }
      if (json.length <= messageLimit(data)) send("message", { origin: own, json, input: input.has(data.type) || withPress(data), ...(vouched(data) && { chord: true }) });
    };
    send("ready");
  }
  // A verified HTTP entry uses the existing frame and bridge protocol.
  // Only relay the top window's own requests. Host replies, child frames
  // and page SDK ports must never be forwarded as requests.
  const preview = location.protocol === "http:";
  if (preview) {
    const requests = new Set([
      "cf:hello", "cf:bye", "cf:gone", "cf:run", "cf:invoke", "cf:read", "cf:watch", "cf:unwatch", "cf:fetch", "cf:cancel", "cf:store",
      "cf:key", "cf:chord", "cf:files", "cf:going", "cf:here", "cf:loader", "cf:open", "cf:refused", "cf:removed",
      "cf:resize", "cf:script-error", "cf:scroll", "cf:theme:ack", "cf:unsupported", "cf:view:found",
    ]);
    // A run or an invoke acts, and a read or a fetch holds the input that it came just after (bridgeHost.ts).
    const inputs = new Set(["cf:run", "cf:invoke", "cf:read", "cf:fetch"]);
    /** @type {(() => void) | undefined} */
    let left;
    // The view closes (leavePage in pageview_darwin.m), of which WebKit would tell the page nothing
    // that still got out. It hears pagehide, and this is done once what it posted then has gone
    // through the listener below: messages of one window keep their order.
    world.leave = () => new Promise(done => {
      left = done;
      window.dispatchEvent(new PageTransitionEvent("pagehide"));
      window.postMessage("cf:left", location.origin);
    });
    addEventListener("message", event => {
      if (!event.isTrusted || event.source !== window || event.origin !== location.origin) return;
      if (event.data === "cf:left" && left) {
        event.stopImmediatePropagation();
        left();
        return;
      }
      const data = /** @type {RequestEnvelope | null} */ (event.data);
      if (!data || !requests.has(data.type)) return;
      let json;
      try { json = JSON.stringify(data); } catch { return; }
      if (json && json.length <= 8 * 1024 * 1024) send("message", { origin: event.origin, json, input: inputs.has(data.type), ...(vouched(data) && { chord: true }) });
    }, true);
  } else {
    addEventListener("message", connect, true);
  }

  // Bracket the body so replacing all its children cannot remove the
  // keyboard boundaries. WebKit decides the order inside the document.
  /** @type {HTMLSpanElement | null} */
  let entry = null;
  function edge() {
    const el = document.createElement("span");
    el.tabIndex = 0;
    el.style.cssText = "position:fixed;width:1px;height:1px;opacity:0;pointer-events:none";
    el.addEventListener("focus", () => {
      if (entry === el) return;
      requestAnimationFrame(() => {
        if (document.activeElement === el && document.hasFocus()) send("leave");
      });
    });
    el.addEventListener("blur", () => {
      if (entry === el) entry = null;
    });
    el.addEventListener("keydown", event => {
      if (event.isTrusted && !event.isComposing && event.key === "Tab" && event.shiftKey === (el === first)) {
        event.preventDefault();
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
  addEventListener("DOMContentLoaded", boundaries, { once: true });
  addEventListener("keydown", event => {
    if (!event.isTrusted || event.isComposing) return;
    pressedKey(event);
    if (event.key === "Tab") boundaries();
  }, true);
  addEventListener("load", () => { send("load"); }, { once: true });
  world.deliver = (packet, url) => {
    if (url !== documentURL) return;
    switch (packet.type) {
      case "theme":
        document.documentElement.style.colorScheme = packet.scheme;
        break;
      case "focus":
        boundaries();
        entry = packet.backwards ? last : first;
        entry.focus({ preventScroll: true });
        break;
      case "post":
        if (preview) window.postMessage(packet.data, location.origin);
        else client?.postMessage(packet.data);
        break;
      case "left":
        // The keyboard went elsewhere in the app: the page's popovers close (components/ui/popover.tsx).
        dispatchEvent(new Event("cf-keyboard-left"));
        break;
    }
  };
  if (preview) send("ready");
})();
