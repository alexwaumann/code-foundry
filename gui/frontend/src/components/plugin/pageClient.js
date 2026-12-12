// Injected before the author's script in the isolated document. The host
// checks all input independently. No Wails or thread-page bridge lives here.
(() => {
  "use strict";
  /** @typedef {{instance: string, version: number, model: unknown, state: unknown, actions: string[], events: string[]}} Snapshot */
  /** @type {Snapshot | undefined} */
  let snapshot;
  /** @typedef {{source: string, snapshot: boolean, event: unknown}} SourceEvent */
  /** @type {Map<string, Set<(value: SourceEvent) => void>>} */
  const sources = new Map();
  let seq = 0;
  /** @type {Set<(snapshot: Snapshot) => void>} */
  const listeners = new Set();
  /** @type {Set<() => void>} */
  const observers = new Set();
  /** @type {Map<number, (ok: boolean) => void>} */
  const pending = new Map();
  /** @param {string} type @param {object} [fields] */
  const send = (type, fields) => {
    parent.postMessage({ type: "cf:view:" + type, ...fields }, "*");
  };

  window.cfView = Object.freeze({
    /** @param {() => void} listener */
    observe(listener) {
      observers.add(listener);
      return () => observers.delete(listener);
    },
    getSnapshot() { return snapshot ?? null; },
    /** @param {(snapshot: Snapshot) => void} listener */
    subscribe(listener) {
      listeners.add(listener);
      if (snapshot) listener(snapshot);
      return () => listeners.delete(listener);
    },
    /** @param {string} source @param {(value: SourceEvent) => void} listener */
    on(source, listener) {
      let group = sources.get(source);
      if (!group) {
        group = new Set();
        sources.set(source, group);
        if (snapshot?.events.includes(source)) send("watch", { source });
      }
      group.add(listener);
      return () => {
        if (!group.delete(listener) || group.size) return;
        sources.delete(source);
        if (snapshot?.events.includes(source)) send("unwatch", { source });
      };
    },
    /** @param {"terminal" | "thread"} kind */
    open(kind) {
      return this.act("open-" + kind);
    },
    /** @param {unknown} state */
    remember(state) {
      if (!snapshot) return;
      snapshot = { ...snapshot, state };
      send("remember", { state });
      for (const notify of observers) notify();
    },
    /** @param {string} key @returns {Promise<boolean>} */
    act(key) {
      if (!snapshot || !snapshot.actions.includes(key) || pending.size >= 8) return Promise.resolve(false);
      const { version } = snapshot;
      const id = ++seq;
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          resolve(false);
        }, 15000);
        pending.set(id, (ok) => {
          clearTimeout(timer);
          resolve(ok);
        });
        send("act", { id, key, version });
      });
    },
  });

  addEventListener("message", (e) => {
    if (e.source !== parent) return;
    /** @typedef {Snapshot & {type: "cf:view:snapshot", scheme: string, theme: Record<string, string>}} Update */
    const msg = /** @type {Update | {type: "cf:view:result", id: number, ok: boolean} | (SourceEvent & {type: "cf:view:event"}) | null} */ (e.data);
    if (msg?.type === "cf:view:result") {
      pending.get(msg.id)?.(msg.ok);
      pending.delete(msg.id);
    } else if (msg?.type === "cf:view:event") {
      const group = sources.get(msg.source);
      if (group) for (const listener of group) listener(msg);
    } else if (msg?.type === "cf:view:snapshot") {
      const root = document.documentElement;
      root.style.colorScheme = msg.scheme;
      for (const [key, value] of Object.entries(msg.theme)) root.style.setProperty(key, value);
      if (snapshot?.version === msg.version) return;
      if (!snapshot) {
        for (const source of sources.keys()) {
          if (msg.events.includes(source)) send("watch", { source });
        }
      }
      snapshot = { instance: msg.instance, version: msg.version, model: msg.model, actions: msg.actions, state: msg.state, events: msg.events };
      for (const listener of listeners) listener(snapshot);
      for (const notify of observers) notify();
    }
  });
  addEventListener("keydown", (e) => {
    if (!e.isTrusted || e.isComposing || e.repeat || e.defaultPrevented || !(e.metaKey || e.ctrlKey || e.key === "Escape")) return;
    parent.postMessage({ type: "cf:chord", key: e.key, code: e.code, meta: e.metaKey, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey }, "*");
  });
  addEventListener("error", () => { send("failed"); });
  addEventListener("unhandledrejection", () => { send("failed"); });
  addEventListener("DOMContentLoaded", () => { send("ready"); }, { once: true });
})();
