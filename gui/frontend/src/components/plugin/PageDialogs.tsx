/**
 * The dialogs that plugins' pages have open over the whole window (stores/pageDialogs.ts). The page's
 * own window draws the dialog's frame and content (pagelib/dialog.tsx), and this document draws its
 * backdrop, the dim and blur of the app's own dialogs: under the app's toasts, which are drawn here
 * too. Drawn in the page's window, a toast over it needed a hole in the dim that followed it from
 * another process, a frame early or late, and the app showed undimmed around and through the toast
 * as it came and went. The window keeps the frame out of sight until its document says it is drawn
 * at its size (`drawn`) and this document has drawn the dim under it, so that the frame never shows
 * without it; and while one of the app's own dialogs is over it (`top`): its document keeps what was
 * typed in it, and where, for when it is on top again.
 *
 * Here each one is a modal layer of the app's, so that what is under it acts as it does under any
 * other: pages are blocked (NativePage's blockers), the app's chords wait (lib/modalFocus.ts
 * topModal). Not Radix's dialog: its focus trap would pull the keyboard out of the page's frame in a
 * browser. Each opens and closes at once, with no animation: one on its way out would still block the
 * page that has the keyboard back.
 */
import { hideOthers } from "aria-hidden";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { mainPress } from "@/lib/dialogFrame";
import { DIALOG_BACKDROP } from "@/lib/dialogPolicy";
import { floating, followFloating } from "@/components/page/floating";
import { topModal } from "@/lib/modalFocus";
import { cn } from "@/lib/utils";
import { usePageDialogsStore, type PageDialog } from "@/stores/pageDialogs";

// Where el floats over a page's dialog, with its corner radius: the window cuts the hole rounded, so
// that where a toast lies over the dialog's frame, the frame shows beside its corners. A toast's
// corners are alike, so the top left one stands for them.
function rect(el: Element) {
  const { x, y, width: w, height: h } = el.getBoundingClientRect();
  const corner = getComputedStyle(el).borderTopLeftRadius;
  const r = corner.endsWith("%") ? (parseFloat(corner) / 100) * Math.min(w, h) : parseFloat(corner) || 0;
  return { x, y, w, h, r };
}

export function PageDialogs() {
  const list = usePageDialogsStore((s) => s.list);
  return <>{list.filter((d) => d.opened).map((d) => <PageDialogLayer key={d.id} dialog={d} />)}</>;
}

/** Whether el is the app's top modal layer, as that changes: none of the app's dialogs is over it. */
function useOnTop(el: HTMLElement | null): boolean {
  const [top, setTop] = useState(false);
  useLayoutEffect(() => {
    if (!el) return;
    const check = () => { setTop(topModal() === el); };
    check();
    const changes = new MutationObserver(check);
    changes.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-state"] });
    return () => { changes.disconnect(); };
  }, [el]);
  return top;
}

function PageDialogLayer({ dialog }: { dialog: PageDialog }) {
  // The layer as state, not a ref: its layout runs once it is there.
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const top = useOnTop(layer);
  const { native, key, drawn, request, inPane } = dialog;
  // The dim of a dialog in a window of its own, from the moment the page has drawn it (in a browser the
  // page draws its own, over its pane, and this one dims the rest). It stays while one of the app's
  // dialogs or another page dialog is over it, which then draws none of its own (index.css): the dim
  // neither blinks out nor doubles as that comes and goes.
  const dims = drawn && !inPane;
  // The dim has been on screen: the window may show the frame over it.
  const painted = useRef(false);
  // The window lays its view over the whole app, wherever that is now (zoom, a resize of the window),
  // with a hole where a toast floats over it (floating.ts): there the app's view under it draws and
  // takes the press, the way out's "Close it" among them, and the page neither draws nor hears.
  useLayoutEffect(() => {
    const el = layer;
    if (!el) return;
    let last = "";
    let frame = 0;
    let paint = 0;
    let covers: Element[] = [];
    const send = () => {
      frame = 0;
      const next = Array.from(document.querySelectorAll(floating));
      for (const cover of covers) if (!next.includes(cover)) resize.unobserve(cover);
      for (const cover of next) if (!covers.includes(cover)) resize.observe(cover);
      covers = next;
      const { x, y, width: w, height: h } = el.getBoundingClientRect();
      // Shown once the dim is on screen under it: the frame after next has drawn it, and the window
      // hears this after it has that frame, over the one connection from this document.
      const shown = drawn && (inPane || painted.current);
      const packet = { type: "dialog-layout", key, x, y, w, h, top, shown, exclude: covers.map(rect) };
      const json = JSON.stringify(packet);
      if (json !== last) {
        last = json;
        native(packet);
      }
      if (moves.moving()) later();
    };
    const later = () => {
      if (!frame) frame = requestAnimationFrame(send);
    };
    const resize = new ResizeObserver(later);
    resize.observe(el);
    const changes = new MutationObserver(later);
    changes.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["style", "data-state", "data-page-input"] });
    const moves = followFloating(later);
    window.addEventListener("resize", later);
    if (drawn && !inPane && !painted.current) {
      paint = requestAnimationFrame(() => {
        paint = requestAnimationFrame(() => {
          paint = 0;
          painted.current = true;
          send();
        });
      });
    }
    send();
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(paint);
      resize.disconnect();
      changes.disconnect();
      moves.stop();
      window.removeEventListener("resize", later);
    };
  }, [layer, native, key, top, drawn, inPane]);
  // VoiceOver stays in the page's dialog, which is another view over this document: the rest of the app
  // is hidden from it, as the app's own dialogs hide it (Radix's modal). aria-hidden is the copy that
  // Radix resolves (one in bun.lock), so that the two count together: one of the app's dialogs that
  // opens over this one and closes, or this one closing under it, leaves the app hidden for the other.
  // Not in a browser, where the page's dialog is in its frame in this document.
  // The toasts stay within its reach: the way out is one.
  useLayoutEffect(() => {
    if (!layer || inPane) return;
    const toasts = document.querySelector("[data-slot=toaster]");
    return hideOthers(toasts ? [layer, toasts] : layer);
  }, [layer, inPane]);
  // Escape while the app has the keyboard (the page's dialog takes its own in its document).
  useLayoutEffect(() => {
    if (!top) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      request("escape");
    };
    window.addEventListener("keydown", onKey, true);
    return () => { window.removeEventListener("keydown", onKey, true); };
  }, [top, request]);
  return createPortal(
    <>
      <div
        data-slot="dialog-overlay"
        data-plugin-dialog={dialog.id}
        data-page-dim={dims || undefined}
        aria-hidden
        className={cn(dims ? DIALOG_BACKDROP : "fixed inset-0 z-50", inPane && "bg-cf-scrim")}
        // In the app the page's window lies over this; in a browser a press beside its pane lands here.
        onPointerDown={(e) => { if (mainPress(e) && top) request("outside"); }}
      />
      <div
        ref={setLayer}
        data-slot="dialog-content"
        data-state="open"
        data-plugin-dialog={dialog.id}
        data-drawn={drawn || undefined}
        aria-hidden
        className="pointer-events-none fixed inset-0 z-50"
      />
    </>,
    document.body,
  );
}
