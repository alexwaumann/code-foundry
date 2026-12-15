// WKUserScript at document start, in the host's isolated WKContentWorld.
// The DOM is shared. Only this world can reach the native relay.
(() => {
  "use strict";
  // Capture the host's one-use document URL before author code. Neither a
  // queued response nor a late event may cross a WKWebView navigation.
  const documentURL = location.href;
  /** @typedef {{ type: "theme", scheme: string } | { type: "focus", backwards: boolean } | { type: "post", data: unknown }} Delivery */
  /** @typedef {{ type: string, command?: unknown }} RequestEnvelope */
  const world = /** @type {{ webkit: { messageHandlers: { pagePort: { postMessage: (data: object) => void } } }, deliver: (packet: Delivery, url: string) => void }} */ (/** @type {unknown} */ (window));
  /** @param {string} type @param {object} [fields] */
  const send = (type, fields) => { world.webkit.messageHandlers.pagePort.postMessage({ type, ...fields, documentURL }); };
  const input = new Set(["cf:view:act", "cf:view:invoke", "cf:view:request", "cf:view:credential", "cf:view:dictate", "cf:view:dialog", "cf:view:reviewPreference", "cf:chord"]);

  // Leave room for the envelope. The shell and daemon enforce the actual
  // UTF-8 limits and verify each operation against the current binding.
  /** @param {RequestEnvelope} data */
  function messageLimit(data) {
    if (data.type === "cf:view:dialog") return 400 * 1024;
    if (data.type === "cf:view:draft") return 808 * 1024;
    // A 1 MiB body grows when its control characters are escaped.
    if (data.type === "cf:view:fetch") return 8 * 1024 * 1024;
    if (data.type === "cf:view:invoke" && (data.command === "pr.review" || data.command === "pr.comment")) return 400 * 1024;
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
    if (event.origin !== "null" || location.protocol !== "cf-document:") {
      send("failed");
      return;
    }
    client = event.ports[0];
    client.onmessage = e => {
      const data = /** @type {RequestEnvelope | null} */ (e.data);
      if (typeof data?.type !== "string") return;
      let json;
      try { json = JSON.stringify(data); } catch { return; }
      if (json.length <= messageLimit(data)) send("message", { origin: "null", json, input: input.has(data.type) });
    };
    send("ready");
  }
  // A verified HTTP entry uses the existing frame and bridge protocol.
  // Only relay the top window's own requests. Host replies, child frames
  // and page SDK ports must never be forwarded as requests.
  const preview = location.protocol === "http:";
  if (preview) {
    const requests = new Set([
      "cf:hello", "cf:bye", "cf:run", "cf:fetch", "cf:cancel", "cf:on", "cf:off", "cf:store",
      "cf:key", "cf:chord", "cf:files", "cf:going", "cf:here", "cf:loader", "cf:open", "cf:refused",
      "cf:resize", "cf:script-error", "cf:scroll", "cf:theme:ack", "cf:unsupported",
    ]);
    addEventListener("message", event => {
      if (!event.isTrusted || event.source !== window || event.origin !== location.origin) return;
      const data = /** @type {RequestEnvelope | null} */ (event.data);
      if (!data || !requests.has(data.type)) return;
      let json;
      try { json = JSON.stringify(data); } catch { return; }
      if (json && json.length <= 8 * 1024 * 1024) send("message", { origin: event.origin, json });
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
    if (event.isTrusted && !event.isComposing && event.key === "Tab") boundaries();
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
    }
  };
  if (preview) send("ready");
})();
