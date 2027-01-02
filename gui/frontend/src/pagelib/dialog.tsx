/**
 * `Dialog` of @cf/ui: in a plugin's page, a dialog over the whole app window, drawn by the page's own
 * React tree, with the page's state, data and calls at hand. The page portals it into a window that
 * it opens for it (pageClient.js `dialogWindows`), a view over the whole app window (pageview_darwin.m).
 * That window draws the frame and the content, and the app draws the dim under it, as under its own
 * dialogs and its toasts (components/plugin/PageDialogs.tsx); the window shows it only once its
 * document says it is drawn at its size, so that it comes on screen whole. In a browser it is drawn in
 * the page, over its pane, with its own dim there, and the app dims the rest (browserPageViews.ts).
 *
 *   <Dialog open={open} onOpenChange={setOpen}>
 *     <DialogContent width={448}>
 *       <DialogHeader><DialogTitle>Edit v0.30.0</DialogTitle></DialogHeader>
 *       <DialogBody>…fields…</DialogBody>
 *       <DialogButtons start={<DialogButton onClick={…}>Delete release…</DialogButton>}>
 *         <DialogClose asChild><DialogButton>Cancel</DialogButton></DialogClose>
 *         <DialogButton main onClick={save}>Save</DialogButton>
 *       </DialogButtons>
 *     </DialogContent>
 *   </Dialog>
 *
 * Inside, the parts and keys of the app's own dialog frame (components/ui/dialog.tsx), its place, sizes
 * and backdrop (lib/dialogPolicy.ts) and its one close path (lib/dialogFrame.ts): an author writes the
 * same dialog as the app's. Escape, a press outside and the row's Cancel close it, and the × where the
 * Dialog asks for one. Its main and destructive buttons take no press in its first moment, which was
 * meant for what was under it, until the user types in it. Every close goes through
 * onOpenChange(false, reason): a page that keeps `open` refuses it (unsaved text), as onBeforeClose
 * does. Its colours are the theme's, as the page's are.
 *
 * A plugin's page opens one only while it is on screen in front: in a picture, behind another tab, or
 * over one of the app's own dialogs it does not open, and onOpenChange(false, "owner-gone") says so. A
 * page with no windows of its own (an HTML page, an artifact) has it over the page itself.
 */
import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { DismissableDialogLayer } from "@/components/ui/dialog-layer";
import { DialogX } from "@/lib/DialogX";
import { ArmedContext, DialogRootContext, focusFirstField, FrameContext, frameKeys, frameTakes, newDialogFrame, OpenedDialogContext, useContentDismiss, useShownTitle } from "@/lib/dialogFrame";
import { DialogError } from "@/lib/dialogResult";
import { lastInputWasKeyboard } from "@/lib/inputModality";
import { hand, menuWayBack } from "@/shell/menuReturn";
import { DIALOG_BACKDROP, DIALOG_BOUNDS, DIALOG_BOX, DIALOG_FRAME, DIALOG_POSITIONS, dialogBox, dialogWidthPx, type DialogHeight, type DialogWidth } from "@/lib/dialogPolicy";
import { PortalContainerContext } from "@/lib/portalContainer";
import { useArmed } from "@/lib/useArmed";
import { cn } from "@/lib/utils";

export { Dialog } from "@/components/ui/page-dialog";
export type { DialogOptions } from "@/lib/dialogFrame";
export type { DialogHeight, DialogPosition, DialogWidth } from "@/lib/dialogPolicy";
export type { DialogCancelReason, DialogResult } from "@/lib/dialogResult";
export type { DialogNoticeTone } from "@/components/ui/dialog-frame";
export {
  DialogTrigger,
  DialogClose,
  DialogHeader,
  DialogTitle,
  DialogSubtitle,
  DialogBody,
  DialogDescription,
  DialogNotice,
  DialogButtons,
  DialogButton,
  DialogStep,
} from "@/components/ui/dialog-frame";

/** `window` null: drawn in the page itself, over its pane (a browser). `code`: the app refused it, or no window opened. */
type Opened = { ok: true; key: string; window: Window | null } | { ok: false; code: "refused" | "no-window"; error: string };
interface DialogWindows {
  open(on: { request: (reason: string) => void; gone: () => void }): Promise<Opened>;
  drawn(key: string): void;
  close(key: string): void;
}
function dialogWindows(): DialogWindows | undefined {
  return (window as unknown as { cfView?: { dialogWindows?: DialogWindows } }).cfView?.dialogWindows;
}
/** A page's toasts, where its own Toaster is in the dialog's document (the Toaster of components/ui/sonner.tsx). */
const PAGE_TOASTER = "[data-slot=toaster]";

/** A page with no windows of its own (an HTML page, an artifact) has its dialog over the page itself. */
const NO_WINDOWS: DialogWindows = {
  open: () => Promise.resolve({ ok: true, key: "", window: null }),
  drawn: () => {},
  close: () => {},
};

interface Target { key: string; win: Window; root: HTMLElement; stop: () => void }

/** The backdrop in a window of its own: where DIALOG_BACKDROP is, drawing nothing. */
const OWN_WINDOW_BACKDROP = "fixed inset-0 z-50";


export function DialogContent({ width = "sm", height = "auto", className, children }: {
  /** "sm" 448 (a question, a short form; the default), "md" 560 (a form with more in it), "lg" 720, or the plugin's own in CSS pixels: never wider than the window. */
  width?: DialogWidth;
  /** "auto" follows the content, or the plugin's own in CSS pixels: never taller than the window, past which it scrolls. */
  height?: DialogHeight;
  className?: string;
  children: ReactNode;
}) {
  const state = useContext(DialogRootContext);
  const open = !!state?.open;
  const position = state?.settings.position ?? "upper";
  const [target, setTarget] = useState<Target | null>(null);
  /** The target it was last drawn whole in, and the one the user typed in: its buttons take presses then. */
  const [drawnIn, setDrawnIn] = useState<Target | null>(null);
  const [typedIn, setTypedIn] = useState<Target | null>(null);
  const armed = useArmed(open, drawnIn) || (target !== null && typedIn === target);
  const request = useRef(state?.request);
  // Opened by a call (lib/openDialog.ts): it hears that the dialog shows, or why no window opened.
  const caller = useContext(OpenedDialogContext);
  const heard = useRef(caller);
  useLayoutEffect(() => {
    request.current = state?.request;
    heard.current = caller;
  });
  const frameEl = useRef<HTMLDivElement>(null);
  const [frame] = useState(newDialogFrame);
  // Every close takes the one path (lib/dialogFrame.ts): a step's way back, the option, onBeforeClose.
  // Called from listeners and handlers only, never while rendering.
  const at = useRef(() => ({ frame, content: frameEl.current }));
  const closing = useRef((reason: "escape" | "outside") => { request.current?.(reason, at.current()); });
  // The window opens with `open`, and closes with it.
  useEffect(() => {
    if (!open) return;
    const api = dialogWindows() ?? NO_WINDOWS;
    // Where the page's keyboard was, to give it back there as the dialog closes, else what stands for
    // it once gone (a menu's item: its trigger): shown as focused only for one who came by keyboard, as
    // the app gives its own back (shell/keyboardReturn.ts).
    const before = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? menuWayBack(document.activeElement) : [];
    const shown = lastInputWasKeyboard();
    let ended = false;
    let opened: Target | null = null;
    void api.open({
      request: (reason) => {
        // A press on the app's backdrop is one outside the dialog's top layer, as a press on its own
        // backdrop is: an open select, menu or popover closes, else the dialog asks (its Content).
        if (reason === "outside" && opened && pressOutside(opened.win)) return;
        closing.current(reason === "outside" ? "outside" : "escape");
      },
      gone: () => {
        opened?.stop();
        opened = null;
        setTarget(null);
        heard.current?.element(null);
        if (!ended) request.current?.("owner-gone");
      },
    }).then((result) => {
      if (!result.ok) {
        if (!ended) {
          if (heard.current) heard.current.failed(new DialogError(result.code, result.error));
          else console.warn("Dialog:", result.error);
          request.current?.("owner-gone");
        }
        return;
      }
      if (ended) {
        api.close(result.key);
        return;
      }
      if (!result.window) {
        const own = inPage();
        opened = { key: result.key, win: window, root: own.root, stop: () => { own.stop(); own.root.remove(); } };
        setTarget(opened);
        return;
      }
      const prepared = prepare(result.window);
      opened = { key: result.key, win: result.window, root: prepared.root, stop: prepared.stop };
      const own = opened;
      // Drawn only once the page's stylesheets apply in it: a frame laid out without them has another size.
      void prepared.styled.then(() => { if (!ended && opened === own) setTarget(own); });
    });
    return () => {
      ended = true;
      if (opened) {
        opened.stop();
        api.close(opened.key);
      }
      opened = null;
      setTarget(null);
      // Its window has no exit to wait for: the caller hears at once that it has gone.
      heard.current?.element(null);
      for (const to of before) if (hand(to, shown)) break;
    };
  }, [open]);

  // Shown once drawn at its size: the window has it out of sight until then (dialog-layout's shown),
  // so that the backdrop, the frame and the content come on screen together.
  useLayoutEffect(() => {
    const el = frameEl.current;
    if (!target || !el) return;
    const { win } = target;
    let raf = 0;
    let done = false;
    // The view starts empty: its first size is the app's window, from the app's layout.
    const sized = () => win.innerWidth >= 120 && win.innerHeight >= 120;
    const drawn = () => {
      if (done || !sized()) return;
      done = true;
      win.removeEventListener("resize", drawn);
      // The frame after next has been drawn at this size.
      raf = win.requestAnimationFrame(() => {
        raf = win.requestAnimationFrame(() => {
          el.setAttribute("data-drawn", "");
          setDrawnIn(target);
          heard.current?.element(el);
          if (target.key) dialogWindows()?.drawn(target.key);
        });
      });
    };
    win.addEventListener("resize", drawn);
    drawn();
    // A field has the keyboard as it opens, else the dialog itself: never a button.
    focusFirstField(el);
    return () => {
      win.removeEventListener("resize", drawn);
      win.cancelAnimationFrame(raf);
    };
  }, [target]);

  // Its name is the title of the step that shows.
  useShownTitle(frameEl);

  // Escape and a press outside, as the app's dialog has them: Radix's layer, in the dialog's document.
  // A press on a toast of the page's own Toaster (@cf/ui's, components/ui/sonner.tsx) is none, where
  // the dialog is drawn over the page. In a window of its own, the app's toasts are in the app's
  // document, and the window leaves a hole for them (PageDialogs.tsx): a press there never comes here.
  const dismiss = useContentDismiss(state?.request, () => at.current(), target ? target.root.ownerDocument : null, PAGE_TOASTER);

  if (!target) return null;
  return createPortal(
    <PortalContainerContext.Provider value={target.root}>
      <FrameContext.Provider value={frame}>
        <ArmedContext.Provider value={armed}>
          {/* In a window of its own the app draws the dim under it (PageDialogs.tsx), with its toasts over
              that: this one only takes a press beside the frame. Over the page, in a browser, it dims. */}
          <div data-dialog-backdrop="" aria-hidden className={target.win === window ? DIALOG_BACKDROP : OWN_WINDOW_BACKDROP} />
          {/* Radix's Content as the dismissable layer only (the root is not modal, page-dialog.tsx): ordered
              with the selects, menus and dialogs in it. */}
          <DismissableDialogLayer
            ref={frameEl}
            aria-modal
            // Named by the title of the step that shows (useShownTitle), not Radix's one id for every title.
            aria-labelledby={undefined}
            // Its first field has the keyboard (below), and the page's is given back where it was (above).
            onOpenAutoFocus={(e) => { e.preventDefault(); }}
            onCloseAutoFocus={(e) => { e.preventDefault(); }}
            {...dismiss}
            // The frame's own mark: its steps keep their scroll in it and give the keyboard to it.
            data-slot="dialog-content"
            data-framed=""
            data-position={position}
            data-width={dialogWidthPx(width)}
            // Typing in it shows that the user sees it: its main button takes a press from then on.
            onInput={() => { setTypedIn(target); }}
            onKeyDown={(e) => { if (frameTakes(e)) frameKeys(e); }}
            className={cn(
              DIALOG_BOX,
              DIALOG_POSITIONS[position],
              DIALOG_FRAME,
              DIALOG_BOUNDS[position],
              state?.settings.closeButton && "[&_[data-slot=dialog-header]]:pr-8",
              className,
            )}
            style={dialogBox(width, height)}
          >
            {children}
            {state?.settings.closeButton && <DialogX />}
          </DismissableDialogLayer>
        </ArmedContext.Provider>
      </FrameContext.Provider>
    </PortalContainerContext.Provider>,
    target.root,
  );
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

function usable(el: HTMLElement): boolean {
  return !el.closest("[inert]") && (el.offsetParent !== null || el.getClientRects().length > 0);
}

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(usable);
}

/**
 * What Tab reaches with the Mac's Keyboard navigation off, as WebKit has it: text fields, lists, and
 * what takes Tab without being a control (tabindex); no button, link, checkbox or radio.
 */
const FIELDS =
  'input:not([type=button]):not([type=submit]):not([type=reset]):not([type=image]):not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]):not([type=file]), textarea, select, [contenteditable="true"], [tabindex]:not([tabindex="-1"]):not(a, button, input, select, textarea)';

/** What the window asks for as Tab would leave the dialog's document (pageview_darwin.m, takeFocus). */
interface DialogWrap {
  backward: boolean;
  /** The Mac's Keyboard navigation: on, Tab reaches every control; off, only FIELDS. */
  keyboardNavigation: boolean;
}

/** Where the keyboard goes as Tab comes round: the control at the other end that Tab reaches. */
function wrapTarget(root: HTMLElement, wrap: DialogWrap): HTMLElement | undefined {
  const list = focusables(root).filter((el) => wrap.keyboardNavigation || el.matches(FIELDS));
  return wrap.backward ? list.at(-1) : list[0];
}

/**
 * Makes the window's document the page's: its stylesheets, the attributes of its root (theme, colour
 * scheme) as they change, and the dialog's keys. Returns where to portal to.
 */
function prepare(win: Window): { root: HTMLElement; styled: Promise<void>; stop: () => void } {
  const doc = win.document;
  const unshare = shareRealm(win);
  // Written, so that it is in standards mode (an about:blank document is in quirks mode).
  doc.open();
  // oxlint-disable-next-line typescript/no-deprecated -- the one way to give about:blank a doctype.
  doc.write('<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>');
  doc.close();
  const html = doc.documentElement;
  const sync = () => {
    for (const name of html.getAttributeNames()) if (!document.documentElement.hasAttribute(name)) html.removeAttribute(name);
    for (const name of document.documentElement.getAttributeNames()) html.setAttribute(name, document.documentElement.getAttribute(name) ?? "");
    html.style.height = "100%";
    html.style.background = "transparent";
  };
  // The page's stylesheets, by their absolute address (the window's base is about:blank). Only what
  // changed is copied again: a copy put back is a sheet WebKit loads and applies again, and the whole
  // dialog is restyled and drawn again (a select or a menu opening changes the head).
  const copies = new Map<Element, { copy: HTMLElement; text: string }>();
  const loads: Promise<void>[] = [];
  const sheets = () => {
    const want = Array.from(document.head.querySelectorAll("link[rel=stylesheet], style")).filter((el) => !pageOnly(el));
    for (const [el, { copy }] of copies) {
      if (!want.includes(el)) {
        copy.remove();
        copies.delete(el);
      }
    }
    let before: Element | null = null;
    for (const el of want) {
      const text = el instanceof HTMLLinkElement ? el.href : el.textContent;
      let held = copies.get(el);
      if (held && held.text !== text) {
        if (el instanceof HTMLLinkElement) (held.copy as HTMLLinkElement).href = el.href;
        else held.copy.textContent = text;
        held.text = text;
      }
      if (!held) {
        const copy = doc.importNode(el, true) as HTMLElement;
        if (el instanceof HTMLLinkElement) {
          // A sheet by its address loads after it is put in: the dialog is drawn once it has.
          loads.push(new Promise((done) => {
            copy.addEventListener("load", () => { done(); }, { once: true });
            copy.addEventListener("error", () => { done(); }, { once: true });
          }));
          (copy as HTMLLinkElement).href = el.href;
        }
        held = { copy, text };
        copies.set(el, held);
      }
      // In the page's order, which is the cascade's; a copy already in place is not touched.
      const place: ChildNode | null = before ? before.nextSibling : doc.head.firstChild;
      if (held.copy !== place) doc.head.insertBefore(held.copy, place);
      before = held.copy;
    }
  };
  sync();
  sheets();
  // The page's own fonts too, for a frame that fits its text at once.
  const styled = Promise.all(loads).then(() => doc.fonts.ready).then(() => undefined, () => undefined);
  const body = doc.body;
  // Transparent: the window lies over the whole app, which shows through the backdrop.
  body.className = "text-cf-text antialiased";
  body.style.cssText = "margin:0;height:100%;overflow:hidden;background:transparent";
  const root = doc.createElement("div");
  body.append(root);
  const rootChanges = new MutationObserver(sync);
  rootChanges.observe(document.documentElement, { attributes: true });
  const headChanges = new MutationObserver(sheets);
  headChanges.observe(document.head, { childList: true, subtree: true, characterData: true });
  const stopKeys = keyboard(win, root);
  return {
    root,
    styled,
    stop: () => {
      unshare();
      rootChanges.disconnect();
      headChanges.disconnect();
      stopKeys();
    },
  };
}

/** The dialog in the page's own document, over the page: in a browser, or a page with no windows of its own. */
function inPage(): { root: HTMLElement; stop: () => void } {
  const root = document.createElement("div");
  root.dataset.dialogRoot = "";
  // Over whatever the page lays over its own content.
  root.style.cssText = "position:relative;z-index:2147483647";
  document.body.append(root);
  const stop = keyboard(window, root);
  return { root, stop };
}

/**
 * The dialog's keys in its document: Tab kept inside (Escape is Radix's layer's, ⌘Enter the frame's);
 * and the keyboard back where it was in it as its window comes back. Returns the way to stop.
 */
function keyboard(win: Window, root: HTMLElement): () => void {
  const doc = root.ownerDocument;
  const onKey = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    if (e.key === "Tab" && !e.defaultPrevented) {
      // The platform moves the focus, as anywhere: which controls Tab reaches is the Mac's setting
      // (text fields only, unless Keyboard navigation is on). When it would leave the controls, for
      // the document's body, it comes round to the other end instead.
      const shift = e.shiftKey;
      const wrap = () => {
        const active = doc.activeElement;
        if (active && active !== doc.body && root.contains(active)) return;
        const list = focusables(root);
        (shift ? list.at(-1) : list[0])?.focus();
      };
      if (!root.contains(doc.activeElement)) {
        e.preventDefault();
        wrap();
      } else {
        win.setTimeout(wrap, 0);
      }
    }
  };
  // Bubbling: what is in the dialog takes its own Tab first.
  doc.addEventListener("keydown", onKey);
  // A dialog that one of the app's covered has its keyboard back where it was as it comes on top
  // (WebKit leaves it on the body of a view that it hid).
  let last: HTMLElement | null = null;
  const onFocusIn = (e: FocusEvent) => {
    const el = e.target as HTMLElement | null;
    if (el && el !== doc.body && root.contains(el)) last = el;
  };
  const onWindowFocus = () => {
    const active = doc.activeElement;
    if ((!active || active === doc.body) && last?.isConnected) last.focus({ preventScroll: true });
  };
  // The window keeps the keyboard in the dialog when Tab would take it out of the document, and asks
  // for this (pageview_darwin.m, takeFocus).
  const onWrap = (e: Event) => {
    const { detail } = e as CustomEvent<Partial<DialogWrap> | null>;
    wrapTarget(root, { backward: !!detail?.backward, keyboardNavigation: detail?.keyboardNavigation !== false })?.focus();
  };
  doc.addEventListener("focusin", onFocusIn);
  doc.addEventListener("cf:dialog-wrap", onWrap);
  win.addEventListener("focus", onWindowFocus);
  const stop = () => {
    doc.removeEventListener("keydown", onKey);
    doc.removeEventListener("focusin", onFocusIn);
    doc.removeEventListener("cf:dialog-wrap", onWrap);
    win.removeEventListener("focus", onWindowFocus);
  };
  return stop;
}

/** A style that is only for the page's own document: the scroll lock a select or a menu puts on the
 * page's body as it opens (react-remove-scroll). The dialog's body is not locked, and copying it would
 * only restyle the dialog as the menu opens and again as it closes. */
function pageOnly(el: Element): boolean {
  if (!(el instanceof HTMLStyleElement)) return false;
  const text = el.textContent;
  return text.includes("data-scroll-locked") || text.includes("with-scroll-bars-hidden") || /\.(block|allow)-interactivity-/.test(text);
}

// The dialog's document is another window's, with its own Node, Element, HTMLElement, ...: to the
// page's code (React, Radix) its nodes are not `instanceof Node`. Radix asks exactly that of a press
// outside a select, menu or popover, and so never closed one on a press elsewhere. While a dialog is
// open, a node of its window counts as the page's own kind of node. Every DOM interface inherits the
// static Symbol.hasInstance from Node, so this one definition covers them all.
const realms = new Set<Window>();
function shareRealm(win: Window): () => void {
  if (!Object.prototype.hasOwnProperty.call(Node, Symbol.hasInstance)) {
    const own = Function.prototype[Symbol.hasInstance];
    Object.defineProperty(Node, Symbol.hasInstance, {
      configurable: true,
      value: function (this: { name: string }, value: unknown): boolean {
        if (own.call(this, value)) return true;
        if (typeof value !== "object" || value === null) return false;
        for (const realm of realms) {
          const kind = (realm as unknown as Record<string, unknown>)[this.name];
          if (typeof kind === "function" && own.call(kind, value)) return true;
        }
        return false;
      },
    });
  }
  realms.add(win);
  return () => { realms.delete(win); };
}

/**
 * A press on the app's backdrop, given to the dialog's document as one on its empty space: Radix's top
 * layer takes it, a select, menu or popover that closes, or the dialog itself, which asks to close. True
 * when a layer took it; not yet in the moment after the dialog opened, before its layer listens.
 */
function pressOutside(win: Window): boolean {
  const html = win.document.documentElement;
  let taken = false;
  // Radix tells its layer of a press outside with this event, on the pressed node.
  const took = () => { taken = true; };
  html.addEventListener("dismissableLayer.pointerDownOutside", took);
  const at = { bubbles: true, cancelable: true, composed: true, button: 0, pointerId: 1, pointerType: "mouse", isPrimary: true, view: win };
  const Pointer = (win as unknown as { PointerEvent: typeof PointerEvent }).PointerEvent;
  html.dispatchEvent(new Pointer("pointerdown", at));
  html.dispatchEvent(new Pointer("pointerup", at));
  // A popover waits for the click before it closes (Radix's deferPointerDownOutside).
  html.dispatchEvent(new (win as unknown as { MouseEvent: typeof MouseEvent }).MouseEvent("click", at));
  html.removeEventListener("dismissableLayer.pointerDownOutside", took);
  return taken;
}
