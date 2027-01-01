/**
 * `Dialog` of @cf/ui: in a plugin's page, a dialog over the whole app window, drawn by the page's own
 * React tree, with the page's state, data and calls at hand. The page portals it into a window that
 * it opens for it (pageClient.js `dialogWindows`), a view over the whole app window (pageview_darwin.m).
 * That window draws all of it, the backdrop, the frame and the content, and shows it only once its
 * document says it is drawn at its size, so that it comes on screen whole. In a browser it is drawn in
 * the page, over its pane, and the app dims the rest (browserPageViews.ts).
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
import { DialogX } from "@/lib/DialogX";
import { ArmedContext, dialogDismiss, DialogRootContext, focusFirstField, FrameContext, frameKeys, frameTakes, newDialogFrame, useShownTitle, type DialogDismiss } from "@/lib/dialogFrame";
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

/** `window` null: drawn in the page itself, over its pane (a browser). */
type Opened = { ok: true; key: string; window: Window | null } | { ok: false; error: string };
interface DialogWindows {
  open(on: { request: (reason: string) => void; gone: () => void }): Promise<Opened>;
  drawn(key: string): void;
  close(key: string): void;
}
function dialogWindows(): DialogWindows | undefined {
  return (window as unknown as { cfView?: { dialogWindows?: DialogWindows } }).cfView?.dialogWindows;
}

interface Target { key: string; win: Window; root: HTMLElement; stop: () => void }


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
  useLayoutEffect(() => {
    request.current = state?.request;
  });
  const frameEl = useRef<HTMLDivElement>(null);
  const [frame] = useState(newDialogFrame);
  // Every close takes the one path (lib/dialogFrame.ts): a step's way back, the option, onBeforeClose.
  // Called from listeners and handlers only, never while rendering.
  const at = useRef(() => ({ frame, content: frameEl.current }));
  const closing = useRef((reason: "escape" | "outside") => { request.current?.(reason, at.current()); });
  // The dismiss handlers its listeners call (dialogDismiss), made at each call: they read the frame,
  // which is not there while rendering.
  const dismiss = useRef<DialogDismiss>({
    escape: (e) => { dialogDismiss((reason, where) => { request.current?.(reason, where); }, () => at.current()).escape(e); },
    outside: (e) => { dialogDismiss((reason, where) => { request.current?.(reason, where); }, () => at.current()).outside(e); },
  });
  // The window opens with `open`, and closes with it.
  useEffect(() => {
    if (!open) return;
    const api = dialogWindows();
    // Where the page's keyboard was, to give it back there as the dialog closes.
    const before = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    if (!api) {
      // A page with no windows of its own (an HTML page, an artifact) has it over the page.
      const own = inPage(dismiss.current);
      setTarget({ key: "", win: window, root: own.root, stop: own.stop });
      return () => {
        own.stop();
        own.root.remove();
        setTarget(null);
        if (before?.isConnected) before.focus({ preventScroll: true });
      };
    }
    let ended = false;
    let opened: Target | null = null;
    void api.open({
      request: (reason) => {
        // A press on the app's backdrop is outside an open select, menu or popover too: it closes
        // that, as a press elsewhere in the dialog does, and leaves the dialog.
        if (reason === "outside" && opened && pressOutsideLayers(opened.win)) return;
        closing.current(reason === "outside" ? "outside" : "escape");
      },
      gone: () => {
        opened?.stop();
        opened = null;
        setTarget(null);
        if (!ended) request.current?.("owner-gone");
      },
    }).then((result) => {
      if (!result.ok) {
        if (!ended) {
          console.warn("Dialog:", result.error);
          request.current?.("owner-gone");
        }
        return;
      }
      if (ended) {
        api.close(result.key);
        return;
      }
      if (!result.window) {
        const own = inPage(dismiss.current);
        opened = { key: result.key, win: window, root: own.root, stop: () => { own.stop(); own.root.remove(); } };
        setTarget(opened);
        return;
      }
      const prepared = prepare(result.window, dismiss.current);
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
      if (before?.isConnected) before.focus({ preventScroll: true });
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

  if (!target) return null;
  const outside = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    // A press outside an open select, menu or popover closes that, and leaves the dialog.
    dismiss.current.outside(e);
  };
  return createPortal(
    <PortalContainerContext.Provider value={target.root}>
      <FrameContext.Provider value={frame}>
        <ArmedContext.Provider value={armed}>
          <div data-dialog-backdrop="" className={DIALOG_BACKDROP} onPointerDown={outside} />
          <div
            ref={frameEl}
            role="dialog"
            aria-modal
            tabIndex={-1}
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
          </div>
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
 * Makes the window's document the page's: its stylesheets, the attributes of its root (theme, colour
 * scheme) as they change, and the dialog's keys. Returns where to portal to.
 */
function prepare(win: Window, dismiss: DialogDismiss): { root: HTMLElement; styled: Promise<void>; stop: () => void } {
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
  const stopKeys = keyboard(win, root, dismiss);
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
function inPage(dismiss: DialogDismiss): { root: HTMLElement; stop: () => void } {
  const root = document.createElement("div");
  root.dataset.dialogRoot = "";
  // Over whatever the page lays over its own content.
  root.style.cssText = "position:relative;z-index:2147483647";
  document.body.append(root);
  const stop = keyboard(window, root, dismiss);
  return { root, stop };
}

/**
 * The dialog's keys in its document: Escape, and Tab kept inside (⌘Enter is the frame's, frameKeys);
 * and the keyboard back where it was in it as its window comes back. Returns the way to stop.
 */
function keyboard(win: Window, root: HTMLElement, dismiss: DialogDismiss): () => void {
  const doc = root.ownerDocument;
  const onKey = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    // A menu or a select in the dialog takes its own Escape first (Radix prevents it).
    if (e.key === "Escape" && !e.defaultPrevented) {
      dismiss.escape(e);
    } else if (e.key === "Tab" && !e.defaultPrevented) {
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
  // Bubbling: a select or a menu open in the dialog takes its Escape first (Radix's, in the capture phase).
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
    const list = focusables(root);
    ((e as CustomEvent<string>).detail === "backward" ? list.at(-1) : list[0])?.focus();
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

/** A press outside the dialog's own select, menu or popover (on the app's backdrop), given to it as one
 * on the dialog's empty space. True when one took it: it closes, and the dialog stays. */
function pressOutsideLayers(win: Window): boolean {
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
