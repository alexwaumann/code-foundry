/**
 * The sidebar's order, reported to the daemon (EventService.SetClientState sidebar_order), which chooses
 * thread.next by it (internal/sidebar): the window computes the order it draws
 * (lib/shellSections.ts sidebarOrderOf) and the daemon takes it as given, so the two cannot
 * differ. Where the user is the daemon reads from its own layout.
 *
 * A report is sent when the window's events stream joins, then at most once a frame, and only
 * when an order changed: a change of the stores marks it, the frame computes it. A hidden window
 * draws no frames, so a short timer stands in. The window's own thread.next waits for a report
 * still to send or on its way (a guard), so a press right after a collapse or an arrival goes by
 * the order on screen; with none pending it goes at once.
 */
import { onStreamJoined, currentClientId } from "@/api/events";
import { publishSidebarOrder, type SidebarOrderView } from "@/api/ui";
import { sidebarOrderOf } from "@/lib/shellSections";
import { registerCommandGuard } from "./commandGuards";
import { amendCommands, watchCommands } from "./commands";
import { getEmberAttentionId, useEmberStore } from "@/ember/stores/ember";
import { useLayoutStore } from "./layout";
import { popupDismissals, useNeedsStore } from "./needs";
import { focusedTab } from "./selectionBridge";
import { getNeedsIds, getShellListOptions, getShellListThreads, getUnreadIds } from "./shellList";
import { useShellSidebarStore } from "./shellSidebar";
import { useSettingsStore } from "./settings";
import { requestPaneFocus } from "./shellView";
import { afterRev } from "@/shell/commands";
import { useThreadsStore } from "./threads";
import { useUiStore } from "./ui";

/** The longest a change waits for a frame (a hidden window draws none). */
const HIDDEN_MS = 100;

/** The last needs.popup this window carried out (its seq). */
let popupSeq = 0;

/** Records that this window carried out the daemon's needs.popup of seq. */
export function carriedOutPopup(seq: number): void {
  if (seq > popupSeq) popupSeq = seq;
  markSidebarChanged();
}

/** This window's sidebar now, in thread ids; null before its layout and threads are in. */
export function currentSidebarOrder(): SidebarOrderView | null {
  if (!useLayoutStore.getState().loaded) return null;
  const threads = getShellListThreads();
  const opts = getShellListOptions();
  const { list, folded } = sidebarOrderOf(threads, opts, !useUiStore.getState().sidebarExpanded);
  const ember = getEmberAttentionId();
  const needs = getNeedsIds();
  return {
    list,
    folded,
    waiting: ember ? [ember, ...needs.filter((id) => id !== ember)] : needs,
    ember,
    done: getUnreadIds(),
    popup: useNeedsStore.getState().popup ?? "",
    popupSeq,
  };
}

let scheduled: { frame: number; timer: ReturnType<typeof setTimeout> } | null = null;
/** What was last sent, and to which stream. */
let sent: { clientId: string; key: string } | null = null;
/** The report on its way, settled either way. */
let inFlight: Promise<void> | null = null;
let publish: (clientId: string, order: SidebarOrderView) => Promise<void> = publishSidebarOrder;
/** Whether startSidebarReport runs: nothing is sent before. */
let started = false;

/** A store changed: the next frame computes the report and sends it if an order changed. */
export function markSidebarChanged(): void {
  if (scheduled || !started) return;
  const run = () => {
    if (!scheduled) return;
    cancelAnimationFrame(scheduled.frame);
    clearTimeout(scheduled.timer);
    scheduled = null;
    send();
  };
  scheduled = { frame: requestAnimationFrame(run), timer: setTimeout(run, HIDDEN_MS) };
}

/** Sends the report now when it differs from the last one this stream got. */
function send(): void {
  const clientId = currentClientId();
  const order = currentSidebarOrder();
  if (!clientId || !order) return;
  const key = JSON.stringify(order);
  if (sent?.clientId === clientId && sent.key === key) return;
  sent = { clientId, key };
  const go = async () => {
    try {
      await publish(clientId, order);
    } catch {
      // A stream that has not joined yet, or is gone: the next join sends it again.
      if (sent?.key === key) sent = null;
    }
  };
  // In order, and at once when none is on its way.
  const p = inFlight ? inFlight.then(go) : go();
  inFlight = p;
  void p.finally(() => {
    if (inFlight === p) inFlight = null;
  });
}

/**
 * thread.next's guard: true when no report waits, so the press reaches the daemon in the same
 * tick; else the report goes now and the press after it.
 */
export function sidebarReportSettled(): true | Promise<boolean> {
  if (scheduled) {
    cancelAnimationFrame(scheduled.frame);
    clearTimeout(scheduled.timer);
    scheduled = null;
    send();
  }
  const p = inFlight;
  return p === null ? true : p.then(() => true);
}

/** Starts reporting; returns the stop. `pub` replaces the RPC in a test. */
export function startSidebarReport(pub: typeof publishSidebarOrder = publishSidebarOrder): () => void {
  publish = pub;
  started = true;
  const stores = [useThreadsStore, useLayoutStore, useUiStore, useShellSidebarStore, useSettingsStore, useEmberStore, useNeedsStore];
  const stops = [
    ...stores.map((s) => s.subscribe(markSidebarChanged)),
    onStreamJoined(() => {
      sent = null;
      markSidebarChanged();
    }),
    registerCommandGuard("thread.next", sidebarReportSettled),
    // The window's own press goes by this window's sidebar, not the one in front, and says how
    // many popups the user had closed (stores/needs.ts popupDismissals).
    amendCommands((name) => {
      const id = currentClientId();
      return name === "thread.next" && id ? { window: id, dismissed: String(popupDismissals()) } : null;
    }),
    // The thread it went to takes the keyboard in its prompt, as a click on its row does, once
    // the layout shows it, unless another press moved on meanwhile.
    watchCommands((name) =>
      name === "thread.next"
        ? (res) => {
            const out = parseNext(res.resultJson);
            if (out.thread && !out.popup) {
              void afterRev(out.revision).then(() => {
                const s = useLayoutStore.getState();
                const pane = s.spaces[s.currentSpaceId]?.focus ?? "";
                if (pane && focusedTab(s)?.thread === out.thread) requestPaneFocus(pane);
              });
            }
            return true;
          }
        : null,
    ),
  ];
  markSidebarChanged();
  return () => {
    for (const stop of stops) stop();
    if (scheduled) {
      cancelAnimationFrame(scheduled.frame);
      clearTimeout(scheduled.timer);
    }
    scheduled = null;
    sent = null;
    inFlight = null;
    popupSeq = 0;
    started = false;
  };
}

/** thread.next's answer (internal/command ThreadNextResult). */
function parseNext(json: string): { thread: string; popup: boolean; revision: number } {
  try {
    const v = JSON.parse(json) as { thread?: string; popup?: boolean; revision?: number };
    return { thread: v.thread ?? "", popup: v.popup === true, revision: v.revision ?? 0 };
  } catch {
    return { thread: "", popup: false, revision: 0 };
  }
}
