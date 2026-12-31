/**
 * The app's side of a plugin page's dialogs (pagelib/dialog.tsx): what the page asks of them
 * (`cf:view:window`), what the window says of them (NativePage's DialogPacket), and their end when the
 * page leaves the screen. stores/pageDialogs.ts holds them, components/plugin/PageDialogs.tsx lays
 * them out.
 *
 * A page opens a dialog only while it is on screen in front, with nothing of the app's over it but its
 * own dialogs, and never in a picture: otherwise the call is refused, not kept for later. The window
 * checks the same of its view (pageview_darwin.m), and opens only the window that the app expects.
 * A page whose tab went behind another while its dialog was open is still on screen in that dialog
 * (PluginPageBody's dialogOpen), and may open the next one from it.
 *
 * A page must not be able to lock the app: its dialog blocks the whole window, and a document that
 * hangs would hold it there. So a dialog the page does not draw in time closes, and so does one whose
 * page does not answer when the app asks it to close (it may refuse, but it answers either way). The
 * window hears Escape in a page's dialog before its document does, and the app asks then too.
 */
import type { DialogPacket, PageHandle } from "@/components/page/NativePage";
import { callOf } from "@/api/command";
import { commandBindings, modalAllowsCommand } from "@/keys/bindings";
import { chordFromEvent } from "@/keys/chord";
import { topModal } from "@/lib/modalFocus";
import { closeTabAsked } from "@/shell/closeTab";
import { useCommandsStore } from "@/stores/commands";
import { addPageDialog, MAX_PAGE_DIALOGS, pageDialogsOf, removePageDialog, updatePageDialog } from "@/stores/pageDialogs";

export interface PageDialogPlace {
  /** A picture of the page (PageCaptureContext). */
  capture: boolean;
  /** Its tab is behind another, and it has no dialog open over the app. */
  hidden: boolean;
  /** The browser's stand-in for the window: the dialog lies over the page's pane. */
  inPane: boolean;
}

const KEY = /^[A-Za-z0-9_-]{1,64}$/;

/** How long a page has to draw a dialog it opened, from its first script to its first frame. */
export const DRAW_MS = 5000;
/** How long a page has to answer, closed or kept, when the app asks it to close its dialog. */
export const ANSWER_MS = 2000;

/** Per dialog: the timer of its drawing, and those of the questions it has not answered. */
const timers = new Map<string, { draw?: ReturnType<typeof setTimeout>; asked: Map<number, ReturnType<typeof setTimeout>> }>();
let asks = 0;

function timersOf(id: string) {
  let t = timers.get(id);
  if (!t) timers.set(id, t = { asked: new Map() });
  return t;
}

function forget(id: string): void {
  const t = timers.get(id);
  if (!t) return;
  clearTimeout(t.draw);
  for (const timer of t.asked.values()) clearTimeout(timer);
  timers.delete(id);
}

/** The dialog goes without its page's word: the window closes its view, and the page hears "gone". */
function end(port: PageHandle, key: string): void {
  const id = port.id + ":" + key;
  forget(id);
  port.native({ type: "dialog-close", key });
  if (!pageDialogsOf(port.id).some((d) => d.id === id)) return;
  removePageDialog(id);
  port.post({ type: "cf:view:window", key, op: "gone" }, "*");
}

/** Asks the page something of its dialog that it must answer in time (pageClient.js), or it hangs. */
function ask(port: PageHandle, key: string, data: Record<string, unknown>): void {
  const id = port.id + ":" + key;
  if (!pageDialogsOf(port.id).some((d) => d.id === id)) return;
  const n = ++asks;
  const { asked } = timersOf(id);
  asked.set(n, setTimeout(() => { end(port, key); }, ANSWER_MS));
  port.post({ type: "cf:view:window", key, ...data, n }, "*");
}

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
      native: port.native, request: (reason) => { ask(port, key, { op: "request", reason }); },
    });
    timersOf(id).draw = setTimeout(() => { end(port, key); }, DRAW_MS);
    // The window expects the page's window.open before the page hears that it may call it.
    port.native({ type: "dialog-expect", key });
    tell({ op: "ready", ok: true, ...(place.inPane && { inPane: true }) });
  } else if (msg.op === "drawn") {
    clearTimeout(timers.get(id)?.draw);
    updatePageDialog(id, { drawn: true });
  } else if (msg.op === "answer") {
    const asked = timers.get(id)?.asked;
    if (typeof msg.n !== "number" || !asked) return;
    clearTimeout(asked.get(msg.n));
    asked.delete(msg.n);
  } else if (msg.op === "close") {
    forget(id);
    port.native({ type: "dialog-close", key });
    removePageDialog(id);
  }
}

/** The page's tab, and the pane it is in. */
export interface PageDialogTab {
  tabId: string;
  paneId: string | null;
}

/**
 * What the window says of the page's dialog: it opened its view, Escape or a chord was pressed in it,
 * or the view went.
 */
export function pageDialogSaid(packet: DialogPacket, port: PageHandle, tab: PageDialogTab = { tabId: "", paneId: null }): void {
  const id = port.id + ":" + packet.key;
  // The window saw the user press it, in a document that hears no chord of the app's itself. What
  // runs over the dialog runs (keys/bindings.ts modalAllowsCommand), as a key pressed in the page;
  // ⌘W closes the dialog's own tab, with what it asks of unsaved text, also once it went behind another.
  if (packet.type === "dialog-chord") {
    const chord = chordFromEvent({ ...packet.press, code: "" });
    const c = chord ? commandBindings(useCommandsStore.getState().commands).get(chord) : undefined;
    const modal = topModal();
    if (!c || !modal || !modalAllowsCommand(callOf(c), modal)) return;
    if (callOf(c) === "tab.close" && tab.tabId) void closeTabAsked(tab.tabId);
    else port.runKey(packet.press, { paneId: tab.paneId, vouched: true });
    return;
  }
  if (packet.type === "dialog-opened") {
    updatePageDialog(id, { opened: true });
    return;
  }
  // Its document takes Escape itself (pagelib/dialog.tsx): this only asks that it is still there.
  if (packet.type === "dialog-escape") {
    ask(port, packet.key, { op: "probe" });
    return;
  }
  forget(id);
  if (!pageDialogsOf(port.id).some((d) => d.id === id)) return;
  removePageDialog(id);
  port.post({ type: "cf:view:window", key: packet.key, op: "gone" }, "*");
}

/** The page left the screen, or its document this tab: its dialogs close, and it hears that they went. */
export function closePageDialogs(port: PageHandle): void {
  for (const d of pageDialogsOf(port.id)) end(port, d.key);
}
