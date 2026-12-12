// Injected before the author's script in the isolated document. The host
// checks all input independently. No Wails or thread-page bridge lives here.
(() => {
  "use strict";
  /** @typedef {{instance: string, version: number, model: unknown, state: unknown, draft: unknown, reads: string[], commands: string[], actions: string[], events: string[]}} Snapshot */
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

  /** @typedef {{ok: boolean, error?: string, message?: string, data?: unknown, asked?: boolean, exitCode?: number}} Reply */
  /** @type {Map<number, (result: Reply) => void>} */
  const calls = new Map();
  /** @param {"read"|"invoke"} type @param {string} command @param {object} args @returns {Promise<Reply>} */
  function call(type, command, args) {
    const allowed = type === "read" ? snapshot?.reads : snapshot?.commands;
    if (!snapshot || !allowed?.includes(command) || calls.size >= 8) {
      return Promise.resolve({ ok: false, error: "Command unavailable or too many pending calls" });
    }
    const { version } = snapshot;
    const id = ++seq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        calls.delete(id);
        resolve({ ok: false, error: "Command timed out" });
      }, 16000);
      calls.set(id, (result) => {
        clearTimeout(timer);
        resolve(result);
      });
      try {
        send(type, { id, version, command, args });
      } catch {
        calls.get(id)?.({ ok: false, error: "Invalid arguments" });
        calls.delete(id);
      }
    });
  }

  window.cfView = Object.freeze({
    /** @param {string} command @param {object} [args] */
    read(command, args = {}) { return call("read", command, args); },
    /** @param {string} command @param {object} [args] */
    invoke(command, args = {}) { return call("invoke", command, args); },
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
    /** @param {unknown} draft */
    rememberDraft(draft) {
      if (!snapshot) return;
      snapshot = { ...snapshot, draft };
      send("draft", { state: draft });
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

  // React and the initial event snapshot may arrive after the document
  // loads. Wait for enough content, but never fight a user's own scroll.
  /** @param {{x: number, y: number}} position */
  function restoreScroll({ x, y }) {
    if (!x && !y) return;
    const stop = () => {
      observer.disconnect();
      clearTimeout(timer);
      for (const type of ["wheel", "touchstart", "keydown", "scroll"]) removeEventListener(type, stop);
    };
    const observer = new ResizeObserver(() => {
      const root = document.scrollingElement || document.documentElement;
      if (root.scrollHeight - root.clientHeight < y || root.scrollWidth - root.clientWidth < x) return;
      stop();
      window.scrollTo({ left: x, top: y, behavior: "instant" });
    });
    const timer = setTimeout(stop, 5000);
    for (const type of ["wheel", "touchstart", "keydown", "scroll"]) addEventListener(type, stop, { passive: true });
    observer.observe(document.documentElement);
    observer.observe(document.body);
  }
  addEventListener("scroll", () => {
    if (snapshot) send("scroll", { x: window.scrollX, y: window.scrollY });
  }, { passive: true });

  addEventListener("message", (e) => {
    if (e.source !== parent) return;
    /** @typedef {Snapshot & {type: "cf:view:snapshot", scheme: string, theme: Record<string, string>, scroll?: {x: number, y: number}}} Update */
    const msg = /** @type {Update | {type: "cf:view:response", id: number, result: Reply} | {type: "cf:view:result", id: number, ok: boolean} | (SourceEvent & {type: "cf:view:event"}) | null} */ (e.data);
    if (msg?.type === "cf:view:result") {
      pending.get(msg.id)?.(msg.ok);
      pending.delete(msg.id);
    } else if (msg?.type === "cf:view:response") {
      calls.get(msg.id)?.(msg.result);
      calls.delete(msg.id);
    } else if (msg?.type === "cf:view:event") {
      const group = sources.get(msg.source);
      if (group) for (const listener of group) listener(msg);
    } else if (msg?.type === "cf:view:snapshot") {
      const root = document.documentElement;
      root.style.colorScheme = msg.scheme;
      for (const [key, value] of Object.entries(msg.theme)) root.style.setProperty(key, value);
      if (snapshot?.version === msg.version) return;
      if (!snapshot) {
        if (msg.scroll) restoreScroll(msg.scroll);
        for (const source of sources.keys()) {
          if (msg.events.includes(source)) send("watch", { source });
        }
      }
      // A model update can be in flight when the user edits a local value.
      // Only a new document needs the shell's initial state.
      const { state, draft } = snapshot ?? msg;
      snapshot = { instance: msg.instance, version: msg.version, model: msg.model, actions: msg.actions, state, draft, events: msg.events, reads: msg.reads, commands: msg.commands };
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
