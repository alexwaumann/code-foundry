import { useLayoutEffect, useRef } from "react";
import { closeDocument, drewIn, drewLastIn, hideDocument, keepOne, leaveDocument, leavesFor, newDocument, takeDocument, waits, type PageDocument } from "./pageDocuments";
import { pagePort, type Port } from "./pagePort";
import { takePreloaded } from "./pagePreload";
import { spareBusy, takeSpare } from "./spareDocument";
import { drawnIn, failedIn, heldBehind, letGo, onStandInEnded, standIn, stands, standsIn, stillShown, type Box } from "./standIn";
import { pageCachePolicy } from "@/shell/pageCache";
import { useShellPane } from "@/shell/paneContext";
import { pageKeyEnded, pageKeyRuns, pageTellsKeyboard } from "@/shell/keyboardAt";
import { onPageKeyboardAsk, takePageKeyboard } from "@/shell/pageKeyboard";
import { cmdInPage } from "@/keys/jumpHold";
import { pageKeyEvent, type PageKeyOrigin } from "@/keys/pageKeys";
import type { PageSight } from "@/components/plugin/pageGesture";
import { floating, followFloating } from "./floating";
import { clearStaleFocus } from "./staleFocus";
import "./nativePage.css";

export type PageMessage = { origin: string; data: unknown };
export type PageHandle = {
  id: string;
  post: (data: unknown, target: string) => void;
  present: () => boolean;
  /** The real input that this message came just after, another number for each, 0 for none (PageGesture.allows). */
  press: () => number;
  /** A key press went to the page within two seconds before this message, also if it is behind another tab now. */
  keyed: () => boolean;
  /**
   * This message is a chord (cf:chord) that the window saw the user press in the page just
   * before (pageHost.js, pageview_darwin.m): it runs in the app as a key pressed there.
   */
  vouched: () => boolean;
  /** Whether the user can see the page now: "away" behind another tab, "covered" under something the app draws over it (blocked). */
  sight: () => PageSight;
  element: HTMLElement;
  /** The app takes the keyboard from the page. For a message of the page that came with it, what takes it next gives it back. */
  focusShell: () => void;
  /**
   * A key pressed in the page runs in the app, as a key-down on the page's place (keys/bindings.ts
   * takes it as pressed there). The page keeps the keyboard unless what the key runs moves it: WebKit
   * gives the window's keyboard to whatever the shell focuses. The shell's focus left from before the
   * page took the keyboard is cleared first (staleFocus.ts), so that a focus the key makes is always
   * a move, also onto that element. For a key that came with the page's message being handled. The
   * key-down carries where it came from (`origin`, keys/pageKeys.ts).
   */
  runKey: (init: KeyboardEventInit, origin: PageKeyOrigin) => void;
  /** Gives the page the keyboard that the shell has, where it was in the page. */
  focusPage: () => void;
  /**
   * Runs `run` once the page has left full screen, as the message being handled now: what it shows
   * in the app is then in sight, and the keyboard goes to it as it would without full screen. At
   * once when the page is not in full screen. A page that has not left it within WINDOWED_MS runs
   * it all the same.
   */
  windowed: (run: () => void) => void;
  evict: () => void;
  document: PageDocument;
  /** The document had another tab before this one. It has drawn what that one showed. */
  taken: boolean;
  /**
   * Taken in the tab that it last drew in: the tab's page moved to a target of another view of its
   * family (the Projects tab's overview and pages), in the same commit, while it stood in, or after.
   * It goes on drawing there, as a page does that moves within one target.
   */
  stayed: boolean;
  /** It stayed in the same commit that its last page let it go, and was never blocked in between. */
  unblocked: boolean;
  /**
   * The origin its messages come from: its own, cf-document://<its id>, for a plugin's page in the
   * window, which may open its dialogs' windows; opaque ("null") otherwise, as in the browser's stand-in.
   */
  origin: string;
  /** A packet to the window about this document (its dialogs: PageDialogs.tsx). */
  native: (packet: Record<string, unknown>) => void;
};

/** What the window says of a page's dialogs (pageview_darwin.m, browserPageViews.ts). */
export type DialogPacket = { type: "dialog-opened" | "dialog-closed" | "dialog-escape"; key: string }
  | { type: "dialog-chord"; key: string; press: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean } };

type Packet = DialogPacket | { type: "navigate" | "missing"; url: string } | { type: "failed"; reason?: string } | { type: "ready" | "load" | "enter" | "leave" } | { type: "message"; json: string; origin: string } | { type: "hold"; cmd: boolean } | { type: "fullscreen"; on: boolean };

/**
 * How long a chord waits for its page to leave full screen: WebKit's exit takes AppKit's animation
 * out of the full-screen space. Past it, the chord runs behind the page, as it did before.
 */
export const WINDOWED_MS = 2000;
type Delivery = { id: string; packet: Packet; present: boolean; press?: number; key?: boolean; chord?: boolean };

function bounds(el: Element) {
  const { x, y, width: w, height: h } = el.getBoundingClientRect();
  return { x, y, w, h };
}

// A click outside an open menu belongs to its dismiss layer, too. Floating
// controls take only the pixels they cover. A thread's page dialog is
// pane-local. It leaves its own document and adjacent panes interactive.
const layers = '[role="dialog"]:not([data-page-dialog]), [role="alertdialog"], [role="menu"], [data-radix-popper-content-wrapper]:not(:has([role="tooltip"]))';
const blockers = '[data-page-input="block"], [data-slot="dialog-overlay"], ' + layers;
/** How long a page that took a document on screen (`stayed`) is laid out unblocked before its body is ready. */
const STAY_MS = 1000;
/** How long a hidden document waits before it lays its pages out, in place of an animation frame. */
export const HIDDEN_LAYOUT_MS = 100;

/**
 * The keyboard of a page is in another web view, which the shell's `activeElement` does not show: it
 * stays at what had it before. The palette, a dialog or a menu that opens meanwhile takes the keyboard.
 * Once that has closed, and gave the focus back or to nothing, the page has the keyboard again. If it
 * went anywhere else in the app, the page has to be entered again.
 *
 * The user going to the page's tab (`want`, shell/pageKeyboard.ts) gives it the keyboard once nothing
 * blocks it: at once when it is drawn, else once it is (a page still loading, a layer over it). The
 * page's place in the shell holds the keyboard meanwhile, and the user taking it anywhere else
 * cancels that.
 */
function watchKeyboard(el: HTMLElement, give: (wanted: boolean) => void, schedule: () => void) {
  /** Where the shell's focus is while the page has the keyboard; null when it does not. */
  let resting: Element | null = null;
  let layered = false;
  /** The page is to have the keyboard as soon as nothing blocks it. */
  let waiting = false;
  const inLayer = (target: EventTarget | null) => target instanceof Element && !!target.closest(layers);
  const onFocus = (e: FocusEvent) => {
    if (inLayer(e.target)) layered = true;
    else if (e.target !== resting) {
      resting = null;
      waiting = false;
    }
  };
  const onPointer = (e: Event) => {
    if (inLayer(e.target)) return;
    resting = null;
    waiting = false;
  };
  document.addEventListener("focusin", onFocus, true);
  document.addEventListener("pointerdown", onPointer, true);
  /** The page has it. No focus may move in the shell for that: it would take the keyboard with it. */
  /** `at`: what stands for the page in the shell meanwhile, by default the shell's focus. */
  const entered = (at: Element | null = document.activeElement) => {
    resting = at;
    layered = false;
    waiting = false;
  };
  const hold = () => {
    el.focus({ preventScroll: true });
    entered();
  };
  return {
    entered,
    /** The shell has it from the page, or is about to give it: the page's place stands for the page. */
    hold,
    want: () => {
      hold();
      waiting = true;
      // The next layout that finds nothing blocking the page gives it (settle).
      schedule();
    },
    /** A want not given yet, nor called off by the user moving the keyboard. */
    pending: () => waiting,
    /** The page has the keyboard, or is to have it. */
    has: () => resting !== null,
    drop: () => {
      resting = null;
      waiting = false;
    },
    /** A page under a layer takes no keyboard, so this comes once that is gone. */
    settle: () => {
      if (waiting) {
        waiting = false;
        if (document.activeElement === el && resting === el) give(true);
        return;
      }
      if (!resting || !layered) return;
      // Some give the focus back a task after they have gone.
      setTimeout(() => {
        if (!resting || !layered || (document.activeElement !== resting && document.activeElement !== document.body)) return;
        layered = false;
        give(false);
      });
    },
    stop: () => {
      document.removeEventListener("focusin", onFocus, true);
      document.removeEventListener("pointerdown", onPointer, true);
    },
  };
}

/**
 * `stand`: the document and its pane, for a page that another stands in for until it has drawn
 * (standIn.ts); `shown` hears where it is on screen once it has drawn, and null when it is not.
 */
function watchLayout(el: HTMLElement, send: Port["postMessage"], blocked: () => boolean, settle: () => void, stand: { id: string; paneId: string; shown: (box: Box | null) => void }) {
  const pane = el.closest<HTMLElement>("section[data-pane-id]");
  const expanded = !!el.closest("[data-page-dialog]");
  const paneId = !expanded && pane && stand.paneId ? stand.paneId : "";
  let last = "";
  let frame = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let covers: Element[] = [];
  const layout = () => {
    measure();
    if (moves.moving()) schedule();
  };
  const measure = () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    frame = 0;
    timer = undefined;
    const next = Array.from(document.querySelectorAll(floating));
    for (const cover of covers) if (!next.includes(cover)) resize.unobserve(cover);
    for (const cover of next) if (!covers.includes(cover)) resize.observe(cover);
    covers = next;
    const box = bounds(el);
    const exclude = covers.map(bounds);
    const drawn = !blocked() && box.w > 0 && box.h > 0;
    const held = !!paneId && !drawn && heldBehind(paneId, stand.id, box);
    const packet = { type: "layout", ...box, blocked: blocked() || document.body.style.pointerEvents === "none" || !!document.querySelector(blockers), ...(held && { held: true }), exclude };
    const key = JSON.stringify(packet);
    if (key === last) {
      if (!packet.blocked) settle();
      return;
    }
    last = key;
    if (pane) {
      const panel = bounds(pane);
      if (expanded) {
        // clip-path uses border-box coordinates, including the pane border.
        const x = box.x - panel.x;
        const y = box.y - panel.y;
        const right = x + box.w;
        const bottom = y + box.h;
        const point = (a: number, b: number) => String(a) + "px " + String(b) + "px";
        pane.style.setProperty("--page-cutout", [point(x, y), point(right, y), point(right, bottom), point(x, bottom), point(x, y)].join(", "));
      } else {
        const top = box.y - panel.y - pane.clientTop;
        pane.style.setProperty("--page-top", String(top) + "px");
        pane.style.setProperty("--page-bottom", String(top + box.h) + "px");
      }
    }
    send(packet);
    stand.shown(drawn && !expanded ? box : null);
    if (paneId && drawn) drawnIn(paneId, stand.id);
    if (!packet.blocked) settle();
  };
  // A hidden document gets no animation frames, and a page in full screen hides the app's window
  // (pageview_darwin.m). What covers the page meanwhile without a chord of the user's, a dialog a
  // thread opens or a menu of the menu bar, still reaches the window, which then ends full screen.
  const schedule = () => {
    if (frame || timer !== undefined) return;
    if (document.hidden) timer = setTimeout(layout, HIDDEN_LAYOUT_MS);
    else frame = requestAnimationFrame(layout);
  };
  // A frame asked for before the document was hidden would wait until it is shown again.
  const onVisibility = () => {
    if (!frame && timer === undefined) return;
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    frame = 0;
    timer = undefined;
    schedule();
  };
  document.addEventListener("visibilitychange", onVisibility);
  const resize = new ResizeObserver(schedule);
  resize.observe(el);
  // Coalesce streams of mutations (including text being written to a
  // neighbouring thread) before reading any geometry or querying the DOM.
  const changes = new MutationObserver(schedule);
  changes.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["style", "data-state", "data-page-input", "data-native-page"] });
  window.addEventListener("scroll", schedule, true);
  window.addEventListener("resize", schedule);
  // A toast is measured at each frame of its move (floating.ts).
  const moves = followFloating(schedule);
  // A layer that has gone gives the focus back after that.
  document.addEventListener("focusin", schedule, true);
  // A page held behind one that stood in shows once that has gone.
  const unstand = onStandInEnded((ended) => { if (ended === paneId) schedule(); });
  layout();
  return {
    schedule,
    stop: () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      unstand();
      changes.disconnect();
      resize.disconnect();
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      moves.stop();
      document.removeEventListener("focusin", schedule, true);
      pane?.style.removeProperty("--page-top");
      pane?.style.removeProperty("--page-bottom");
      if (expanded) pane?.style.removeProperty("--page-cutout");
    },
  };
}

/** The shell paints a transparent rectangle. AppKit positions an independent
 * WKWebView below it. SDK documents and verified previews load directly. */
export function NativePage(props: ({
  src: string;
  sandbox: string;
  previewID?: string | undefined;
  onNavigate?: ((url: string) => void) | undefined;
  srcDoc?: never;
  packageSession?: never;
  group?: never;
  family?: never;
  fresh?: never;
  assets?: never;
  fullscreen?: never;
  dialogs?: never;
} | {
  srcDoc: string;
  packageSession?: string | undefined;
  /** Tabs whose documents are the same but for what they show, and can have each other's. */
  group?: string | undefined;
  /**
   * The family of views that the page's is one of (ViewRole.family): left for another plugin's view
   * of it in the same tab, it stands in longer and waits longer for a move back (standIn.ts, Keep).
   */
  family?: string | undefined;
  /** Not with a document that another tab left. */
  fresh?: boolean | undefined;
  assets?: Record<string, { mime: string; data: string }> | undefined;
  /**
   * The document may put an element in full screen, as the File Viewer's media player does. Only a
   * plugin's page: another document could cover the screen with what looks like the app. The
   * spare and the press's documents, which only a plugin's page takes, may too.
   */
  fullscreen?: boolean | undefined;
  /** A plugin's page, which may open its dialogs' windows over the whole app (an artifact may not). */
  dialogs?: boolean | undefined;
  src?: never;
  previewID?: never;
  onNavigate?: never;
  sandbox?: never;
}) & {
  attach: (handle: PageHandle | null) => void;
  scheme: string;
  background: string;
  name: string;
  testId: string;
  blocked: boolean;
  backgrounded?: boolean | undefined;
  /**
   * One of the page's dialogs is on screen over the app (stores/pageDialogs.ts): what the window says
   * was pressed in it is the page's, also while its tab is behind another (backgrounded).
   */
  dialogShown?: boolean | undefined;
  /**
   * The user going to the page's tab gives it the keyboard (shell/pageKeyboard.ts): a plugin's page,
   * which stands for a view of the app's that takes it. An HTML page's tab never did.
   */
  takesKeyboard?: boolean | undefined;
  onEnter: () => void;
  onMessage: (message: PageMessage) => void;
  onLoad: () => void;
  onFailed: (reason: string) => void;
  /** The document asked for a file that its package does not have. */
  onMissing?: ((url: string) => void) | undefined;
  /** What the window says of the page's dialogs. */
  onDialog?: ((packet: DialogPacket) => void) | undefined;
}) {
  const { attach, src, srcDoc, assets, packageSession, group, sandbox, previewID, fullscreen, dialogs, scheme, background } = props;
  const slot = useRef<HTMLDivElement>(null);
  const current = useRef(props);
  useLayoutEffect(() => {
    current.current = props;
  });
  const send = useRef<Port["postMessage"] | null>(null);
  const keyboard = useRef<ReturnType<typeof watchKeyboard> | null>(null);
  /**
   * The tab's page was to take the keyboard when its document's effect ran again (its props change
   * as the tab settles): the new watch takes the want over, for the ask was served once already.
   */
  const carried = useRef(false);
  /** It took a document that stayed on screen in its tab (`stayed`), and its body is not ready yet. */
  const staying = useRef(false);
  const relayout = useRef<() => void>(() => {});
  /** Where the page was on screen when it last drew there: what it stands in at when it goes. */
  const onScreen = useRef<Box | null>(null);
  const docId = useRef("");
  const shellPane = useShellPane();
  const place = useRef({ paneId: "", tabId: "" });
  useLayoutEffect(() => {
    place.current = { paneId: shellPane?.paneId ?? "", tabId: shellPane?.tabId ?? "" };
  });
  useLayoutEffect(() => {
    const channel = pagePort();
    const el = slot.current;
    if (!el || !channel) {
      current.current.onFailed("WebKit is unavailable in this window");
      return;
    }
    const left = group && !current.current.fresh ? takeDocument(group) : undefined;
    // A package's page starts in the window's spare view, if one is up. It loads its own document
    // there as in a new view.
    // Or in the document that a press loaded for this tab (pagePreload.ts).
    const preloaded = !left && !current.current.fresh && srcDoc !== undefined && packageSession ? takePreloaded(srcDoc, packageSession) : undefined;
    const spare = !left && !preloaded && srcDoc !== undefined && packageSession ? takeSpare() : undefined;
    spareBusy();
    const doc = left ?? preloaded ?? spare ?? newDocument();
    const { id } = doc;
    if (current.current.family && place.current.tabId) keepOne(place.current.tabId, current.current.family);
    docId.current = id;
    // The document can go on with another tab, where this one has nothing to say to it.
    let gone = false;
    const write = (packet: Record<string, unknown>) => { if (!gone) channel.postMessage({ ...packet, id }); };
    send.current = write;
    let present = false, press = 0, keyed = false, vouched = false;
    /** The window said that cmd is held alone in this page, and nothing ended that yet. */
    let holding = false;
    /** What waits for the page to leave full screen (windowed), and past when it runs all the same. */
    let waiting: (() => void)[] = [];
    let waited: ReturnType<typeof setTimeout> | undefined;
    const release = () => {
      clearTimeout(waited);
      const runs = waiting;
      waiting = [];
      for (const run of runs) run();
    };
    const keys = watchKeyboard(el, (wanted) => {
      write({ type: "return" });
      // As a click in it would: ⌘F from the palette goes to this page now.
      if (wanted) current.current.onEnter();
    }, () => { relayout.current(); });
    keyboard.current = keys;
    const untell = pageTellsKeyboard(el, keys.has);
    // On screen in its tab until now: the page that was there let it go in this same commit, or it
    // stood in since. It goes on drawing there, and keeps the keyboard it had: in the same commit
    // it was never blocked, so the window never took it from the page.
    const { paneId, tabId } = place.current;
    const unblocked = !!left && left.leaving?.paneId === paneId && left.leaving.tabId === tabId;
    // Or no other drew in the tab since it did, though the tab's body took it again: its props
    // changed as a slow watch answered, say, after the stand-in ended.
    const stayed = !!left && (unblocked || standsIn(left.id, paneId, tabId) || drewLastIn(tabId, left.id));
    if (left) left.leaving = undefined;
    let staid: ReturnType<typeof setTimeout> | undefined;
    if (unblocked) {
      // Laid out unblocked from the first, until its body is ready to be (or it never is).
      staying.current = true;
      staid = setTimeout(() => {
        staying.current = false;
        relayout.current();
      }, STAY_MS);
    }
    if (unblocked && left.keyboard) keys.entered(el);
    else if (carried.current || (stayed && left.keyboard)) keys.want();
    carried.current = false;
    attach({
      id,
      element: el,
      post: (data, target) => { write({ type: "post", data, target }); },
      present: () => present,
      press: () => press,
      keyed: () => keyed,
      vouched: () => vouched,
      sight: () => current.current.backgrounded && !current.current.dialogShown ? "away" : current.current.blocked ? "covered" : "shown",
      focusShell: () => {
        write({ type: "shell" });
        if (present) keys.hold();
      },
      runKey: (init, origin) => {
        // With the page's keyboard (the key came with this message), the shell's focus is what had
        // it before, the composer, say: cleared, which takes nothing from the page (a focus would).
        // The browser's stand-in has the page's frame focused then, and keeps it.
        if (present) {
          const left = document.activeElement;
          if (left instanceof HTMLElement && left !== el && left !== document.body && !(left instanceof HTMLIFrameElement) && !document.hasFocus()) clearStaleFocus(left);
          // A layer the key opens (the palette, a dialog) hands the keyboard back to the page's
          // place once it closes, and so to the page: with nothing focused in the shell, the place
          // stands for the page (shell/keyboardAt.ts).
          if (document.activeElement === document.body) {
            keys.entered(el);
            pageKeyRuns(el);
          } else keys.entered();
        }
        el.dispatchEvent(pageKeyEvent(init, origin));
      },
      focusPage: () => {
        keys.hold();
        write({ type: "return" });
      },
      windowed: (run) => {
        if (doc.fullscreen !== true) {
          run();
          return;
        }
        // It runs as part of this message: with the input the window sampled for it.
        const at = { present, press, keyed, vouched };
        waiting.push(() => {
          const was = { present, press, keyed, vouched };
          ({ present, press, keyed, vouched } = at);
          try {
            run();
          } finally {
            ({ present, press, keyed, vouched } = was);
          }
        });
        if (waiting.length > 1) return;
        write({ type: "windowed" });
        waited = setTimeout(release, WINDOWED_MS);
      },
      // A document of a group is left for the next tab as it is, and not its process alone.
      evict: () => { if (packageSession && !group) write({ type: "evict" }); },
      document: doc,
      taken: !!left,
      stayed,
      unblocked,
      origin: dialogs && !channel.documentsOnly ? `cf-document://${id}` : "null",
      native: write,
    });
    // Time out the native bridge only. The file can take as long as it needs.
    const timer = left ? undefined : setTimeout(() => { current.current.onFailed("WebKit did not open the page within 4 seconds"); }, 4000);
    const receive = (event: Event) => {
      const delivery = (event as CustomEvent<Delivery | undefined>).detail;
      if (delivery?.id !== id) return;
      const { packet } = delivery;
      switch (packet.type) {
        case "ready":
          clearTimeout(timer);
          break;
        case "navigate":
          if (current.current.previewID) current.current.onNavigate?.(packet.url);
          break;
        case "load":
          current.current.onLoad();
          break;
        case "enter":
          if (current.current.backgrounded) break;
          pageKeyEnded();
          keys.entered();
          current.current.onEnter();
          break;
        case "leave":
          keys.drop();
          pageKeyEnded(el);
          if (!current.current.backgrounded) el.focus({ preventScroll: true });
          break;
        // cmd held alone in the page, or what ended that: the window's word, not the page's.
        case "hold":
          holding = packet.cmd && !current.current.backgrounded;
          cmdInPage(holding);
          break;
        // In WebKit's full-screen window, or back from it: what waited for that runs now.
        case "fullscreen":
          doc.fullscreen = packet.on;
          if (!packet.on) release();
          break;
        case "dialog-opened":
        case "dialog-closed":
        case "dialog-escape":
        case "dialog-chord":
          current.current.onDialog?.(packet);
          break;
        case "failed":
          failedIn(place.current.paneId, id);
          current.current.onFailed(packet.reason ?? "WebKit could not open the page");
          break;
        case "missing":
          failedIn(place.current.paneId, id);
          current.current.onMissing?.(packet.url);
          break;
        case "message":
          // Native focus is sampled for this delivery only, never cached for
          // the next request. Origin, nonce and command checks live in HtmlFrame.
          present = delivery.present && !current.current.blocked && (!current.current.backgrounded || !!current.current.dialogShown);
          press = present && delivery.press || 0;
          keyed = delivery.key === true;
          vouched = present && delivery.chord === true;
          try {
            current.current.onMessage({ origin: packet.origin, data: JSON.parse(packet.json) as unknown });
          } finally {
            present = false;
            press = 0;
            keyed = false;
            vouched = false;
          }
      }
    };
    const close = () => { closeDocument(doc); };
    window.addEventListener("cf-page-view", receive);
    window.addEventListener("pagehide", close);
    const source = srcDoc === undefined ? (previewID ? { src, previewID, name: current.current.name } : { src, sandbox }) : {
      srcDoc, name: current.current.name, ...(assets && { assets }), ...(packageSession && { packageSession }), ...(fullscreen && { fullscreen }), ...(dialogs && { dialogs }),
    };
    const given = left ?? preloaded;
    if (!given) write({ type: "mount", ...source, scheme: current.current.scheme, background: current.current.background, ...(spare && { take: true }) });
    // Once the tab has rendered with it.
    else queueMicrotask(() => { if (!gone) given.missed.splice(0).forEach(receive); });
    return () => {
      clearTimeout(timer);
      clearTimeout(staid);
      staying.current = false;
      // A chord that waited for the page runs with it or not at all.
      clearTimeout(waited);
      waiting = [];
      window.removeEventListener("cf-page-view", receive);
      window.removeEventListener("pagehide", close);
      attach(null);
      carried.current = keys.pending();
      doc.keyboard = keys.has();
      keys.stop();
      untell();
      pageKeyEnded(el);
      // Closed while cmd is held alone in it: the window's word on its end finds no page to tell.
      if (holding) cmdInPage(false);
      keyboard.current = null;
      send.current = null;
      gone = true;
      // Left for another target in the pane, it stands in for the page that comes there.
      const box = onScreen.current;
      onScreen.current = null;
      const { family } = current.current;
      if (stands(id)) letGo(id);
      else if (box && !current.current.backgrounded && leavesFor(group, doc)) {
        // A page that comes to the same tab in this commit takes it as it is; else it stands in, or goes.
        const at = { ...place.current };
        doc.leaving = at;
        queueMicrotask(() => {
          if (!doc.leaving) return;
          doc.leaving = undefined;
          if (waits(doc) && !standIn(at.paneId, at.tabId, id, box, !!family)) hideDocument(doc);
        });
      }
      const { paneId, tabId: leftTab } = place.current;
      leaveDocument(group, doc, family && stillShown(paneId, leftTab) ? { tabId: leftTab, family, ms: pageCachePolicy.keepMs } : undefined);
    };
  }, [attach, src, srcDoc, assets, packageSession, group, sandbox, previewID, fullscreen, dialogs]);
  useLayoutEffect(() => {
    const el = slot.current;
    const write = send.current;
    if (!el || !write) return;
    if (props.backgrounded) {
      keyboard.current?.drop();
      const box = onScreen.current;
      onScreen.current = null;
      // A plugin's page that another tab's takes the place of stands in for that until it has drawn.
      if (box && group && standIn(place.current.paneId, place.current.tabId, docId.current, box)) return;
      // Hide synchronously with the tab commit, even if animation frames
      // are throttled. AppKit drops focus and clears the last gesture.
      write({ type: "layout", x: 0, y: 0, w: 0, h: 0, blocked: true, exclude: [] });
      return;
    }
    const watch = watchLayout(el, write, () => current.current.blocked && !staying.current, () => { keyboard.current?.settle(); },
      { id: docId.current, paneId: place.current.paneId, shown: (box) => {
        onScreen.current = box;
        if (box && place.current.tabId) drewIn(place.current.tabId, docId.current);
      } });
    relayout.current = watch.schedule;
    return () => {
      relayout.current = () => {};
      watch.stop();
    };
  }, [attach, src, srcDoc, assets, packageSession, group, sandbox, previewID, props.backgrounded]);
  // The user went to the page's tab: it takes the keyboard (shell/pageKeyboard.ts), as the view it
  // stands for does when it comes to the front. On screen only, and in a pane.
  const tabId = useShellPane()?.tabId ?? "";
  const { takesKeyboard, backgrounded, blocked } = props;
  useLayoutEffect(() => {
    if (!blocked) staying.current = false;
  }, [blocked]);
  useLayoutEffect(() => {
    if (!takesKeyboard || backgrounded || tabId === "") return;
    const serve = () => {
      if (keyboard.current && takePageKeyboard(tabId)) keyboard.current.want();
    };
    serve();
    return onPageKeyboardAsk(serve);
  }, [takesKeyboard, backgrounded, tabId]);
  useLayoutEffect(() => {
    send.current?.({ type: "theme", scheme, background });
  }, [scheme, background]);
  // A document that was loaded before its tab, or kept from another, has another name or none.
  useLayoutEffect(() => {
    send.current?.({ type: "label", name: props.name });
  }, [props.name]);
  return (
    <div
      ref={slot}
      role="group"
      tabIndex={0}
      aria-label={props.name}
      data-testid={props.testId}
      data-native-page={props.backgrounded ? undefined : props.blocked ? "blocked" : "ready"}
      className="absolute inset-0"
      onFocus={() => send.current?.({ type: "focus" })}
    />
  );
}
