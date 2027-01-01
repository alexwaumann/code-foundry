import relay from "./browserPageRelay.js?raw";
import type { Port } from "./pagePort";

/**
 * The window's page views (gui/pageview_darwin.m) for a plain browser, in development builds only
 * (main.tsx): `make drive` and a developer's browser, where a plugin's page and an artifact
 * would otherwise show their details. NativePage posts to it as to the window; each document is an
 * iframe placed over its slot, and the dev server serves its files (scripts/pageViewServer.ts).
 *
 * A page has what it has in the window and no more:
 * - Its frame is sandboxed to scripts alone, so its origin is opaque, as is a WKWebView's of its own.
 *   It may put an element in full screen only where the window's view may (NativePage's fullscreen).
 * - Its document is at an address of its own, and its frame sends no referrer: the shell's address
 *   carries the daemon's token in a browser.
 * - Its calls reach the daemon as in the window, through NativePage and the shell's own checks.
 * - Its relay (browserPageRelay.js) shares the page's world, so the shell takes from it only what
 *   carries the document's secret, and the relay counts as input only events that the browser made.
 * - It is acted for as by the window: after a press in it, while it has the keyboard and nothing
 *   blocks it, and an action, a read or a fetch within two seconds of input in it. Its slot gives
 *   it the keyboard only right after Tab in the shell; the shell gives it too (`return`: the user
 *   went to its tab, or a find bar over it closed).
 * - A chord it posts runs as the user's only when the relay saw the user press those keys in it
 *   just before, as pageHost.js and the window vouch for one (keys/frameKeys.ts). cmd held alone
 *   in it shows the thread numbers, as the window tells of it.
 * - Its full screen is told as the window tells of WebKit's: by the browser, in the shell's own
 *   document, whose full-screen element is then the page's frame. What hides the page or covers
 *   it ends it, as does the shell's `windowed`.
 * Only documents: a page at an address (an HTML file, a verified preview) stays in HtmlFrame's
 * frame, as in any browser, since its relay would be in another origin's document.
 *
 * - A page's own focus() takes the keyboard, in the window as in a browser, but not while something
 *   of the app's is over it: a menu in the page that closes gives its button the focus back a moment
 *   after its item opened one of the app's dialogs, and the dialog keeps the keyboard (the window's
 *   cfMayTakeKeyboard). Here the shell takes it back from the frame, to where it was.
 */

const PREFIX = "/__cf-pages/";
/** The input that a page's action may come within (pageview_darwin.m). */
const GESTURE_MS = 2000;
/** The key press that a chord the page posts may come within, to run as the user's (pageview_darwin.m). */
const CHORD_MS = 1000;
/** The message types that come with the input they followed, and how long a message may be (pageHost.js). */
const INPUT = new Set(["cf:view:act", "cf:view:invoke", "cf:view:request", "cf:view:credential", "cf:chord",
  "cf:view:read", "cf:view:fetch", "cf:view:credentialStatus", "cf:view:credentialFetch"]);
function messageLimit(type: string): number {
  if (type === "cf:view:invoke") return 6 * 1024 * 1024 + 16 * 1024;
  if (type === "cf:view:draft") return 808 * 1024;
  if (type === "cf:view:fetch") return 8 * 1024 * 1024;
  return 16 * 1024;
}

type Assets = Record<string, { mime: string; data: string }>;
type Rect = { x: number; y: number; w: number; h: number };

/**
 * The rectangles' union as rectangles that do not overlap, band by band from the top. The clip's
 * even-odd rule draws a part two of them cover as the page again: toasts stacked behind each other
 * lost their middle to the page, and a click there went to it, where the window's hit test (pageAt in
 * pageview_darwin.m, a union) gives it to the shell.
 */
export function apart(rects: Rect[]): Rect[] {
  const edges = [...new Set(rects.flatMap((r) => [r.y, r.y + r.h]))].sort((a, b) => a - b);
  const out: Rect[] = [];
  for (let i = 0; i + 1 < edges.length; i++) {
    const top = edges[i] ?? 0;
    const bottom = edges[i + 1] ?? 0;
    const spans = rects.filter((r) => r.w > 0 && r.y <= top && r.y + r.h >= bottom).map((r) => [r.x, r.x + r.w] as const).sort((a, b) => a[0] - b[0]);
    let run: [number, number] | undefined;
    for (const [left, right] of spans) {
      if (run && left <= run[1]) run[1] = Math.max(run[1], right);
      else {
        if (run) out.push({ x: run[0], y: top, w: run[1] - run[0], h: bottom - top });
        run = [left, right];
      }
    }
    if (run) out.push({ x: run[0], y: top, w: run[1] - run[0], h: bottom - top });
  }
  return out;
}

type Packet = { type: string; id: string; key?: string; top?: boolean; srcDoc?: string; assets?: Assets; fullscreen?: boolean; name?: string; scheme?: string; background?: string; data?: unknown; blocked?: boolean; held?: boolean; x?: number; y?: number; w?: number; h?: number; exclude?: Rect[] };
type Doc = {
  id: string;
  key: string;
  secret: string;
  frame: HTMLIFrameElement;
  /** When the browser last saw input in it, -Infinity while it may take none. */
  input: number;
  /** When the browser last saw a key press in it. Unlike `input` it stays while the page is hidden. */
  typed: number;
  /** A press last went to it (pageview_darwin.m's `entered`). */
  entered: boolean;
  /** Something in it is in full screen, as the shell was last told. */
  fullscreen: boolean;
  blocked: boolean;
  shown: boolean;
  loads: number;
  closed: boolean;
  /** The dev server's answer to storing the document: it is forgotten only after that. */
  stored?: Promise<unknown>;
  /**
   * The page's dialogs open (pagelib/dialog.tsx), each with whether it is the shell's top layer. The
   * page draws each in its own document, over its pane, as WebKit lets no other document reach a
   * sandboxed frame's: the page lies over the shell's dim, and takes input and the keyboard, while
   * one is on top. Under one of the app's questions it is blocked as any page, and the question lies
   * over it.
   */
  dialogs: Map<string, boolean>;
  /** Its last layout, laid out again as its dialogs open and close. */
  laid?: Packet;
};

const hex = (bytes: number) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");

export type BrowserPageViews = Port & {
  /** NativePage's documents only, not a page at an address. */
  documentsOnly: true;
  /** How many documents the shell has asked for. */
  documents: number;
  /** Ends the documents on screen as WebKit's process for them ending does, for a test of what a page has after a crash. */
  crash: () => void;
};

export function installBrowserPageViews(): void {
  const w = window as { webkit?: { messageHandlers?: Record<string, unknown> } };
  if (w.webkit?.messageHandlers?.pageViews) return;
  const origin = location.origin;
  const docs = new Map<string, Doc>();
  // `input`: the message is one that comes with the input it followed, as the window gives it
  // only those (pageview_darwin.m: tellShell); any other has none, also while the page is present.
  // `chord`: the relay saw the user press the chord the page posted, and a key went to the page
  // within CHORD_MS (pageview_darwin.m).
  const tell = (doc: Doc, packet: Record<string, unknown>, present = false, input = false, chord = false) => {
    const press = present && input && doc.input > 0 ? doc.input : 0;
    const typed = performance.now() - doc.typed;
    window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id: doc.id, packet, present, press, key: typed < GESTURE_MS, chord: present && chord && typed < CHORD_MS } }));
  };
  const fail = (doc: Doc, reason: string) => {
    close(doc);
    tell(doc, { type: "failed", reason });
  };
  const close = (doc: Doc) => {
    if (doc.closed) return;
    doc.closed = true;
    doc.frame.remove();
    docs.delete(doc.id);
    void doc.stored?.then(() => fetch(`${PREFIX}${doc.key}`, { method: "DELETE", referrerPolicy: "no-referrer" })).catch(() => undefined);
  };

  const mount = (p: Packet) => {
    const old = docs.get(p.id);
    if (old) close(old);
    const doc: Doc = { id: p.id, key: hex(16), secret: hex(16), frame: document.createElement("iframe"), input: -Infinity, typed: -Infinity, entered: false, fullscreen: false, blocked: true, shown: false, loads: 0, closed: false, dialogs: new Map() };
    docs.set(p.id, doc);
    port.documents++;
    if (p.srcDoc === undefined) {
      queueMicrotask(() => { fail(doc, "A browser draws a page's document only, not a page at an address"); });
      return;
    }
    const { frame } = doc;
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("referrerpolicy", "no-referrer");
    // Any origin: the sandbox makes the document's opaque, which is not the address's ('src').
    if (p.fullscreen) frame.setAttribute("allow", "fullscreen *");
    frame.dataset.testid = "native-page";
    frame.setAttribute("aria-label", p.name ?? "");
    frame.style.cssText = "position:fixed;border:0;left:0;top:0;width:0px;height:0px";
    theme(doc, p);
    frame.addEventListener("load", () => {
      // The window lets a page load only its own document (allowInitialLoad).
      if (++doc.loads > 1) fail(doc, "The page left its document");
    });
    const files = `${origin}${PREFIX}${doc.key}/files/`;
    const source = p.srcDoc
      .replaceAll("cf-sdk://v1/", `${origin}${PREFIX}sdk/v1/`)
      .replaceAll("cf-package://bundle/", files)
      .replaceAll("cf-package:", "http:");
    // The relay runs first, after the doctype: before it, the document would be drawn in quirks mode.
    const [doctype = ""] = /^\s*<!doctype[^>]*>/i.exec(source) ?? [];
    const document_ = `${doctype}<script data-secret="${doc.secret}" data-shell="${origin}">${relay}</script>${source.slice(doctype.length)}`;
    const stored = fetch(`${PREFIX}${doc.key}`, { method: "PUT", referrerPolicy: "no-referrer", body: JSON.stringify({ document: document_, files: p.assets ?? {} }) });
    doc.stored = stored.catch(() => undefined);
    void stored.then((res) => {
      if (doc.closed) return;
      if (!res.ok) throw new Error(`the dev server answered ${String(res.status)}`);
      frame.src = `${PREFIX}${doc.key}/document`;
      document.documentElement.append(frame);
    }).catch((err: unknown) => { if (!doc.closed) fail(doc, `The page could not be served: ${err instanceof Error ? err.message : String(err)}`); });
  };

  const theme = (doc: Doc, p: Packet) => {
    if (p.scheme) doc.frame.style.colorScheme = p.scheme;
    if (p.background) doc.frame.style.background = p.background;
  };

  const layout = (doc: Doc, p: Packet) => {
    const { x = 0, y = 0, w = 0, h = 0 } = p;
    doc.laid = p;
    // The shell's layer for the page's own dialog blocks it as any other, but here that dialog is in
    // the page's frame.
    doc.blocked = !!p.blocked && !Array.from(doc.dialogs.values()).some(Boolean);
    doc.shown = w > 0 && h > 0;
    if (doc.blocked || !doc.shown) {
      // As the window does (pageview_darwin.m layoutPage): a page behind a tab or under a layer is
      // left, and the shell has the keyboard. A hidden frame that kept it would take the keys meant
      // for the page now in front. It leaves full screen, so that the user sees what took its place.
      doc.input = -Infinity;
      doc.entered = false;
      leave(doc);
      windowed(doc);
    }
    // The window keeps the page under the shell, which draws its menus and dialogs over it. A frame
    // takes input only on top, so it goes under the shell (through the hole the shell leaves for
    // it, nativePage.css) while it may take none.
    Object.assign(doc.frame.style, {
      left: `${String(x)}px`, top: `${String(y)}px`, width: `${String(w)}px`, height: `${String(h)}px`,
      zIndex: doc.blocked ? "-1" : "2147483000",
      pointerEvents: doc.blocked ? "none" : "auto",
      // Behind the page that stands in for it, as the window's alpha 0 (standIn.ts).
      opacity: p.held ? "0" : "",
      // What floats over the page (a toast) keeps its pixels, as the window excludes them.
      clipPath: p.exclude?.length ? `path(evenodd, "M0 0H${String(w)}V${String(h)}H0Z ${apart(p.exclude).map((r) => `M${String(r.x - x)} ${String(r.y - y)}h${String(r.w)}v${String(r.h)}h${String(-r.w)}Z`).join(" ")}")` : "",
    });
  };

  const deliver = (doc: Doc, packet: Record<string, unknown>) => { doc.frame.contentWindow?.postMessage(packet, "*"); };

  /** Ends the page's full screen, as WebKit's exit does in the window. The shell hears of it from the browser (below). */
  const windowed = (doc: Doc) => {
    if (document.fullscreenElement === doc.frame) void document.exitFullscreen().catch(() => undefined);
  };
  // Each page in full screen or out of it, as the window's KVO of WebKit's state tells the shell.
  document.addEventListener("fullscreenchange", () => {
    for (const doc of docs.values()) {
      const on = document.fullscreenElement === doc.frame;
      if (on === doc.fullscreen) continue;
      doc.fullscreen = on;
      tell(doc, { type: "fullscreen", on });
    }
  });

  /**
   * The keyboard goes from the page back to the shell's document, as with the window's
   * makeFirstResponder:shell. In WebKit a frame's blur() leaves the focus in the frame. Focusing an
   * element of the shell would look like the user moving the keyboard (NativePage's watch, focusMoves).
   * The window's own focus() puts it on the document and fires no focusin.
   */
  const leave = (doc: Doc) => { if (document.activeElement === doc.frame) window.focus(); };

  const postMessage = (packet: Record<string, unknown>) => {
    const p = packet as Packet;
    if (p.type === "mount") {
      mount(p);
      return;
    }
    const doc = docs.get(p.id);
    if (!doc) return;
    switch (p.type) {
      case "layout":
        layout(doc, p);
        break;
      case "theme":
        theme(doc, p);
        deliver(doc, { cfHost: "theme", scheme: p.scheme });
        break;
      case "post":
        deliver(doc, { cfHost: "post", data: p.data });
        break;
      case "focus":
        // Its slot in the shell took the focus. Only Tab brings the keyboard into the page that way:
        // the shell also parks its focus there for the page (NativePage's keys.hold).
        if (doc.blocked || !doc.shown || performance.now() - tab.at > 250) break;
        tab.at = -Infinity;
        enter(doc);
        doc.frame.focus();
        deliver(doc, { cfHost: "focus", backwards: tab.backwards });
        break;
      case "return":
        // From the shell's own document, as the window does it: the page's focus is where it was, and
        // it is the page the keyboard went to (`entered`), so its chords are the user's. Not while a
        // layer is over it, or it is not shown, or another page has the keyboard. Its own frame may
        // have it already: a dialog that closed gave the focus back to it, but the page was left.
        if (doc.blocked || !doc.shown || [...docs.values()].some((d) => d !== doc && document.activeElement === d.frame)) break;
        for (const other of docs.values()) other.entered = other === doc;
        doc.frame.focus();
        break;
      case "shell":
        leave(doc);
        break;
      case "windowed":
        // Out already: the shell hears so at once, as from the window.
        if (document.fullscreenElement === doc.frame) windowed(doc);
        else tell(doc, { type: "fullscreen", on: false });
        break;
      case "label":
        doc.frame.setAttribute("aria-label", p.name ?? "");
        break;
      case "close":
        close(doc);
        break;
      // The page's dialog: the page draws it in its own document once the shell has answered it, so
      // it is open as soon as the shell expects it. Its layout is the page's own.
      case "dialog-expect":
        if (typeof p.key !== "string" || doc.dialogs.size >= 3) break;
        doc.dialogs.set(p.key, false);
        tell(doc, { type: "dialog-opened", key: p.key });
        break;
      case "dialog-layout":
        if (typeof p.key !== "string" || !doc.dialogs.has(p.key) || doc.dialogs.get(p.key) === !!p.top) break;
        doc.dialogs.set(p.key, !!p.top);
        if (doc.laid) layout(doc, doc.laid);
        break;
      case "dialog-close": {
        if (typeof p.key !== "string" || !doc.dialogs.has(p.key)) break;
        const top = doc.dialogs.get(p.key);
        doc.dialogs.delete(p.key);
        // One on top hands the keyboard back to its page, as the window's does: the page stays as it
        // is until the shell's next layout, which comes as the dialog's layer goes.
        if (!top && doc.laid) layout(doc, doc.laid);
        break;
      }
      // "evict" frees a hidden page's process in the window; a browser keeps the frame.
    }
  };

  /** Whether the page has the keyboard and may be acted for, as the window asks before any packet. */
  const present = (doc: Doc) => doc.entered && doc.shown && !doc.blocked && document.hasFocus() && document.activeElement === doc.frame;
  const enter = (doc: Doc) => {
    for (const other of docs.values()) other.entered = other === doc;
    tell(doc, { type: "enter" });
    // A press in a frame gives it the keyboard, also from another frame, which the shell hears nothing of.
    lostTo(doc);
  };
  /**
   * The page whose frame has the keyboard. It is told once the keyboard went elsewhere in the app,
   * as the window's resignFirstResponder tells it (pageview_darwin.m), and its popovers close. In
   * WebKit a frame's element hears no focus or blur of its own: the shell's window does, as the
   * keyboard goes into a frame and comes back. Another app taking the keyboard from a frame leaves the
   * frame the shell's focus, and the shell hears nothing then: nothing closes.
   */
  let keyboardIn: Doc | null = null;
  const lostTo = (next: Doc | null) => {
    if (keyboardIn && keyboardIn !== next && !keyboardIn.closed) deliver(keyboardIn, { cfHost: "left" });
    keyboardIn = next;
  };
  // Where the keyboard was in the shell's own document, for a page under a layer that takes it.
  let shellFocus: Element | null = null;
  document.addEventListener("focusin", (e) => {
    if (!(e.target instanceof HTMLIFrameElement)) shellFocus = e.target instanceof Element ? e.target : null;
  }, true);
  // An element's focus and blur do not bubble: these are the window's own.
  window.addEventListener("blur", () => {
    const doc = [...docs.values()].find((d) => d.frame === document.activeElement);
    if (!doc) return;
    if (!doc.blocked) {
      lostTo(doc);
      return;
    }
    // A page under a layer took it with a focus() of its own, which WebKit lets a frame's script do
    // even in an inert frame: back to the layer, which is still there, once the frame has it (the
    // keys still go to the frame when the shell's element takes the focus during this blur).
    setTimeout(() => {
      if (!doc.blocked || document.activeElement !== doc.frame) return;
      const back = shellFocus;
      window.focus();
      if (back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true });
    }, 0);
  });
  window.addEventListener("focus", () => {
    if (document.activeElement !== keyboardIn?.frame) lostTo(null);
  });
  // The shell's own presses and Tab, which the window sees as it routes them. No page can make an
  // event in the shell's document.
  const tab = { at: -Infinity, backwards: false };
  document.addEventListener("pointerdown", () => {
    tab.at = -Infinity;
    for (const doc of docs.values()) doc.entered = false;
  }, true);
  document.addEventListener("keydown", (e) => {
    tab.at = e.key === "Tab" ? performance.now() : -Infinity;
    tab.backwards = e.shiftKey;
  }, true);

  window.addEventListener("message", (e: MessageEvent<{ cfRelay?: unknown; type?: unknown; json?: unknown; url?: unknown; pointer?: unknown; pressed?: unknown; chord?: unknown; cmd?: unknown } | null>) => {
    const doc = [...docs.values()].find((d) => d.frame.contentWindow === e.source);
    // Whatever else a page posts to the shell is no word of the window's.
    if (!doc || e.data?.cfRelay !== doc.secret || typeof e.data.type !== "string") return;
    const now = performance.now();
    switch (e.data.type) {
      case "input":
        if (doc.blocked || !doc.shown) break;
        if (e.data.pointer === true) {
          doc.input = now;
          enter(doc);
        } else if (document.activeElement === doc.frame) {
          doc.input = now;
          doc.typed = now;
        }
        break;
      case "ready":
      case "load":
      case "leave":
        tell(doc, { type: e.data.type });
        break;
      // Escape in it while its dialog on top has the keyboard, as the window tells of it (pageview_darwin.m).
      case "escape": {
        const top = [...doc.dialogs].filter(([, onTop]) => onTop).at(-1)?.[0];
        if (top !== undefined && !doc.blocked && document.activeElement === doc.frame) tell(doc, { type: "dialog-escape", key: top });
        break;
      }
      // cmd held alone in it while it has the keyboard, or what ended that (pageview_darwin.m: hold:).
      case "hold":
        tell(doc, { type: "hold", cmd: e.data.cmd === true && doc.shown && !doc.blocked && document.activeElement === doc.frame });
        break;
      case "missing": {
        const files = `${origin}${PREFIX}${doc.key}/files/`;
        if (typeof e.data.url === "string" && e.data.url.startsWith(files)) tell(doc, { type: "missing", url: `cf-package://bundle/${e.data.url.slice(files.length)}` });
        break;
      }
      case "message": {
        const json = e.data.json;
        if (typeof json !== "string") break;
        let type: unknown;
        try { type = (JSON.parse(json) as { type?: unknown } | null)?.type; } catch { break; }
        if (typeof type !== "string" || json.length > messageLimit(type)) break;
        // A read ahead that the relay saw sent as the pointer pressed comes with that press (pageHost.js).
        const input = INPUT.has(type) || (type === "cf:view:prefetch" && e.data.pressed === true);
        tell(doc, { type: "message", json, origin: "null" }, present(doc) && (!input || now - doc.input < GESTURE_MS), input, type === "cf:chord" && e.data.chord === true);
        break;
      }
    }
  });

  const crash = () => {
    for (const doc of [...docs.values()]) if (doc.shown) fail(doc, "The page's process ended");
  };
  const port: BrowserPageViews = { postMessage, documentsOnly: true, documents: 0, crash };
  w.webkit = { ...w.webkit, messageHandlers: { ...w.webkit?.messageHandlers, pageViews: port } };
  window.dispatchEvent(new Event("cf-page-available"));
}
