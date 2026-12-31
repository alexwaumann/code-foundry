/**
 * The app's side of a plugin page's dialogs (pagelib/dialog.tsx): what the page asks of them
 * (`cf:view:window`), what the window says of them (NativePage's DialogPacket), and their end when the
 * page leaves the screen. stores/pageDialogs.ts holds them, components/plugin/PageDialogs.tsx lays
 * them out.
 *
 * A page opens a dialog only while it is on screen in front, with nothing of the app's over it but its
 * own dialogs, and never in a picture: otherwise the call is refused, not kept for later. The window
 * checks the same of its view (pageview_darwin.m), and opens only the window that the app expects.
 */
import type { DialogPacket, PageHandle } from "@/components/page/NativePage";
import { topModal } from "@/lib/modalFocus";
import { addPageDialog, MAX_PAGE_DIALOGS, pageDialogsOf, removePageDialog, updatePageDialog } from "@/stores/pageDialogs";

export interface PageDialogPlace {
  /** A picture of the page (PageCaptureContext). */
  capture: boolean;
  /** Its tab is behind another. */
  hidden: boolean;
  /** The browser's stand-in for the window: the dialog lies over the page's pane. */
  inPane: boolean;
}

const KEY = /^[A-Za-z0-9_-]{1,64}$/;

/** Why the page may not open a dialog now, or null. */
function refusal(port: PageHandle, place: PageDialogPlace): string | null {
  if (place.capture) return "a picture of a page opens no dialog";
  if (place.hidden) return "the page is not on screen";
  if (port.origin === "null" && !place.inPane) return "this page opens no dialog over the app";
  // Over one of the app's own dialogs, or another page's, it would come between the user and that.
  const top = topModal();
  const own = pageDialogsOf(port.id);
  if (top && !own.some((d) => top.dataset.pluginDialog === d.id)) return "the app is showing a dialog";
  if (own.length >= MAX_PAGE_DIALOGS) return `a page has at most ${String(MAX_PAGE_DIALOGS)} dialogs open`;
  return null;
}

/** A page's `cf:view:window` message: open one of its dialogs, say it is drawn, or close it. */
export function pageDialogMessage(msg: Record<string, unknown>, port: PageHandle, place: PageDialogPlace): void {
  const { key } = msg;
  if (typeof key !== "string" || !KEY.test(key)) return;
  const id = port.id + ":" + key;
  const tell = (data: Record<string, unknown>) => { port.post({ type: "cf:view:window", key, ...data }, "*"); };
  if (msg.op === "open") {
    const refused = pageDialogsOf(port.id).some((d) => d.id === id) ? "that dialog is open already" : refusal(port, place);
    if (refused) {
      tell({ op: "ready", ok: false, error: refused });
      return;
    }
    addPageDialog({
      id, docId: port.id, key, opened: false, drawn: false, inPane: place.inPane,
      native: port.native, request: (reason) => { tell({ op: "request", reason }); },
    });
    // The window expects the page's window.open before the page hears that it may call it.
    port.native({ type: "dialog-expect", key });
    tell({ op: "ready", ok: true, ...(place.inPane && { inPane: true }) });
  } else if (msg.op === "drawn") {
    updatePageDialog(id, { drawn: true });
  } else if (msg.op === "close") {
    port.native({ type: "dialog-close", key });
    removePageDialog(id);
  }
}

/** What the window says of the page's dialog: it opened its view, or the view went. */
export function pageDialogSaid(packet: DialogPacket, port: PageHandle): void {
  const id = port.id + ":" + packet.key;
  if (packet.type === "dialog-opened") {
    updatePageDialog(id, { opened: true });
    return;
  }
  if (!pageDialogsOf(port.id).some((d) => d.id === id)) return;
  removePageDialog(id);
  port.post({ type: "cf:view:window", key: packet.key, op: "gone" }, "*");
}

/** The page left the screen, or its document this tab: its dialogs close, and it hears that they went. */
export function closePageDialogs(port: PageHandle): void {
  for (const d of pageDialogsOf(port.id)) {
    port.native({ type: "dialog-close", key: d.key });
    removePageDialog(d.id);
    port.post({ type: "cf:view:window", key: d.key, op: "gone" }, "*");
  }
}
