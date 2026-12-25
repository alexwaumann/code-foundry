/**
 * Each window's sidebar order and what thread.next chooses by it: internal/sidebar. The window
 * reports the order (EventService.SetClientState sidebar_order); where the user is comes from the layout, so
 * quick presses go on from each other; a window that goes takes its report with it.
 */

/** sidebar.Report. */
export interface SidebarReport {
  list: readonly string[];
  folded: readonly string[];
  waiting: readonly string[];
  ember: string;
  done: readonly string[];
  popup: string;
  popupSeq: number;
}

/** sidebar.Where: the focused tab's thread, and its row in the sidebar. */
export interface Where {
  thread: string;
  anchor: string;
}

/** sidebar.Go. */
export interface Go {
  thread: string;
  popup: boolean;
  popupSeq: number;
}

export type Among = "list" | "waiting" | "done";

interface Window {
  report: SidebarReport;
  popup: string;
  popupSeq: number;
  went: string[];
}

/** sidebar.ErrNoWindow's words. */
export const NO_WINDOW = "no window shows a sidebar";

export class SidebarOrders {
  private readonly byId = new Map<string, Window>();
  /** Orders.seq: one popup count for every window, above any report. */
  private seq = 0;

  /** `front` is the open windows, the one in front first (Clients.Front). */
  constructor(private readonly front: () => string[]) {}

  /** Orders.Publish: false when id has no stream. */
  publish(id: string, r: SidebarReport): boolean {
    if (!id || !this.front().includes(id)) return false;
    const w = this.byId.get(id) ?? { report: r, popup: "", popupSeq: 0, went: [] };
    w.report = r;
    this.seq = Math.max(this.seq, r.popupSeq);
    w.went = w.went.filter((t) => r.done.includes(t));
    this.byId.set(id, w);
    this.prune();
    return true;
  }

  /** Orders.Prune. */
  prune(): void {
    const open = this.front();
    for (const id of [...this.byId.keys()]) if (!open.includes(id)) this.byId.delete(id);
  }

  reset(): void {
    this.byId.clear();
    this.seq = 0;
  }

  /** Orders.Next: null when that window has no report; move takes the user there. */
  next(id: string, among: Among, back: boolean, where: () => Where, move: (g: Go) => void): Go | null {
    this.prune();
    const w = id ? this.byId.get(id) : this.front().map((f) => this.byId.get(f)).find((x) => x !== undefined);
    if (!w) return null;
    const g = choose(w, among, back, where(), this.seq + 1);
    if (!g.thread) return g;
    move(g);
    if (among === "waiting") {
      w.popupSeq = g.popupSeq;
      w.popup = g.popup ? g.thread : "";
      this.seq = Math.max(this.seq, g.popupSeq);
    } else if (among === "done") {
      if (w.report.done.every((t) => w.went.includes(t))) w.went = [];
      w.went.push(g.thread);
    }
    return g;
  }
}

function choose(w: Window, among: Among, back: boolean, at: Where, seq: number): Go {
  const r = w.report;
  if (among === "waiting") {
    let from = at.thread;
    if (w.popupSeq > r.popupSeq) {
      if (w.popup) from = w.popup;
    } else if (r.popup) from = r.popup;
    const next = after(r.waiting, from);
    return next ? { thread: next, popup: next !== r.ember, popupSeq: seq } : none();
  }
  if (among === "done") {
    let unread = r.done.filter((t) => !w.went.includes(t));
    if (unread.length === 0) unread = [...r.done];
    const first = unread[0];
    if (first === undefined) return none();
    return { thread: first === at.thread && unread.length > 1 ? (unread[1] ?? first) : first, popup: false, popupSeq: 0 };
  }
  const shown = r.list.filter((t) => t === at.thread || !r.folded.includes(t));
  return { thread: neighbour(shown, at.anchor, back ? -1 : 1), popup: false, popupSeq: 0 };
}

function none(): Go {
  return { thread: "", popup: false, popupSeq: 0 };
}

function neighbour(order: readonly string[], current: string, by: 1 | -1): string {
  if (order.length === 0) return "";
  const at = current ? order.indexOf(current) : -1;
  if (at < 0) return (by > 0 ? order[0] : order[order.length - 1]) ?? "";
  return order[(at + by + order.length) % order.length] ?? "";
}

function after(round: readonly string[], from: string): string {
  if (round.length === 0) return "";
  const at = from ? round.indexOf(from) : -1;
  return (at < 0 ? round[0] : round[(at + 1) % round.length]) ?? "";
}
