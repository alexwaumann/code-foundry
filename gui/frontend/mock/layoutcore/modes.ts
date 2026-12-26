/**
 * modes.go: threads open as tabs, panes or single. Under Panes and Single a thread pane holds
 * one thread, an open replaces it, and every op ends with conform.
 */
import {
  canTake,
  detach,
  fail,
  findPane,
  findTab,
  fits,
  focusedTab,
  forget,
  holdsThread,
  insertBeside,
  occupant,
  paneById,
  paneOf,
  panes,
  panesMode,
  q,
  recentPanes,
  refocus,
  tabIndex,
  threadLike,
  threadPane,
  threadTabId,
  viewport,
  type Conformed,
  type Edge,
  type Node,
  type Op,
  type Result,
  type Space,
  type Tab,
} from "./model";
import { toOuter } from "./ops";
import { closeThread, freshQuick, previewIn, putAway, restore } from "./thread";
import type { Tx } from "./tx";

/** errSingleBeside's words. */
export const SINGLE_BESIDE =
  "threads open as single (setting layout.threads_open_as): a space shows one thread at a time, so a thread cannot open beside another; open it without beside to replace the thread shown, or set layout.threads_open_as to panes";

export function singleBeside(): never {
  fail("failed_precondition", SINGLE_BESIDE);
}

/** errSingleSize's words: under Single an edge replaces the thread shown, in no new pane of a size. */
export const SINGLE_SIZE =
  "threads open as single (setting layout.threads_open_as): a space shows one thread at a time, so a thread or a composer replaces the one shown, in no new pane of a size; open it without a size, or set layout.threads_open_as to panes";

/** admits: placement may add tb to p under the mode. */
export function admits(t: Tx, p: Node | null | undefined, tb: Tab): boolean {
  if (!panesMode(t.opts.mode) || !p) return true;
  return !threadLike(tb) && !holdsThread(p);
}

/** replaceIn: thread-like tb in the place of p's occupant. */
export function replaceIn(t: Tx, sp: Space, pIn: Node, tb: Tab, w: number, h: number, res: Result): void {
  let p = pIn;
  const old = occupant(sp, p);
  if (!old) {
    (p.tabs ??= []).splice(tabIndex(p, p.active) + 1, 0, tb);
    return;
  }
  if (old.kind === "thread") {
    const g = { closing: [old.thread ?? ""], opening: tb.kind === "thread" ? (tb.thread ?? "") : "" };
    res.kept = [...(res.kept ?? []), ...putAway(t, sp, old.thread ?? "", p.id, w, h, g)];
    p = findTab(t.st, old.id)?.pane ?? p;
  }
  const tabs = (p.tabs ??= []);
  tabs[tabIndex(p, old.id)] = tb;
  if (p.active === old.id) p.active = tb.id;
  forget(sp, old.id);
  res.closed = [...(res.closed ?? []), old];
}

/** newPane: tb in a new pane of sp, taking frac of the room (0: the kind's size); fold says it opened folded for want of room. */
export function newPane(t: Tx, sp: Space, anchor: Node | null, edge: Edge, frac: number, tb: Tab, first: string, w: number, h: number): { pane: Node; fold: boolean } {
  if (!sp.root) {
    let id = first;
    if (!id || findPane(t.st, id)) id = t.newID("p-");
    const np: Node = { t: "pane", id, tabs: [tb], active: tb.id };
    sp.root = np;
    return { pane: np, fold: false };
  }
  const np: Node = { t: "pane", id: t.newID("p-"), tabs: [tb], active: tb.id };
  if (anchor) insertBeside(sp, anchor.id, edge, np, frac, t.newID("s-"));
  else toOuter(t, sp, np, edge, frac, w, h);
  const fold = !fits(sp.root, w, h);
  if (fold) np.collapsed = true;
  else delete np.collapsed;
  return { pane: np, fold };
}

/** refold: collapses pane id again after showing a tab in it opened it. */
export function refold(t: Tx, id: string): void {
  const p = findPane(t.st, id)?.pane;
  if (!p) return;
  p.collapsed = true;
  t.revealed = t.revealed.filter((r) => r !== id);
}

/** seat: thread-like tb (prepared) into sp under Panes and Single; its pane (a new one takes frac of the room). */
export function seat(t: Tx, sp: Space, tb: Tab, intoIn: Node | null, anchor: Node | null, edgeIn: Edge | "", frac: number, w: number, h: number, res: Result): Node {
  let into = intoIn;
  let edge = edgeIn;
  if (!into && !anchor && !edge) into = threadPane(sp) ?? null;
  if (into) {
    replaceIn(t, sp, into, tb, w, h, res);
    res.rule = "replace";
    return into;
  }
  let rule = "edge";
  if (!anchor && !edge) {
    edge = "left";
    rule = "new";
  }
  let first = "";
  const ts = t.st.threads?.[tb.thread ?? ""];
  if (tb.kind === "thread" && ts?.remembered) first = ts.remembered.pane ?? "";
  const { pane, fold } = newPane(t, sp, anchor, edge as Edge, frac, tb, first, w, h);
  res.rule = rule;
  if (fold) res.collapsed = true;
  else delete res.collapsed;
  return pane;
}

/** paneFor: a pane of sp, or the pane of a thread whose tab is open in sp. */
export function paneFor(t: Tx, sp: Space, id: string): Node {
  const p = paneById(sp, id);
  if (p) return p;
  const tid = threadTabId(t.st, id);
  const tp = tid ? paneOf(sp, tid) : undefined;
  if (tp) return tp;
  return fail("not_found", `beside ${q(id)}: no pane of space ${sp.id}, nor a thread open in it`);
}

/** openPanes: open_thread under Panes and Single. */
export function openPanes(t: Tx, o: Op, preview: boolean, snoozed: boolean): Result {
  const single = t.opts.mode === "single";
  const thread = o.thread as string;
  const [w, h] = viewport(o.w as number | undefined, o.h as number | undefined);
  let sp: Space;
  let given: Node | null = null;
  const paneArg = (o.pane as string | undefined) ?? "";
  if (paneArg) {
    const p = t.pane(paneArg);
    if (o.archived === true) setThreadSpace(t, thread, p.sp.id);
    if (p.sp.id !== t.spaceOf(thread)) fail("failed_precondition", `thread ${thread} lives in space ${t.spaceOf(thread)}, pane ${p.pane.id} is in ${p.sp.id}`);
    sp = p.sp;
    given = p.pane;
  } else {
    if (o.archived === true) setThreadSpace(t, thread, t.st.current_space);
    sp = t.space(t.spaceOf(thread));
  }
  let into: Node | null = null;
  let anchor: Node | null = null;
  let edge: Edge | "" = "";
  const beside = (o.beside as string | undefined) ?? "";
  const edgeArg = (o.edge as Edge | undefined) ?? "";
  const parent = (o.parent as string | undefined) ?? "";
  const size = (o.size as number | undefined) ?? 0;
  if (single && size > 0) fail("failed_precondition", SINGLE_SIZE);
  if (beside) {
    if (single) singleBeside();
    anchor = paneFor(t, sp, beside);
    edge = "right";
  } else if (edgeArg && single) {
    // Single: a drop on an edge replaces the thread shown.
  } else if (edgeArg) {
    anchor = given;
    edge = edgeArg;
  } else if (given && holdsThread(given)) {
    into = given;
  } else if (given && !single) {
    anchor = given;
    edge = "left";
  } else if (given) {
    if (!threadPane(sp)) {
      anchor = given;
      edge = "left";
    }
  } else if (parent && !single) {
    const tid = threadTabId(t.st, parent);
    const p = tid ? paneOf(sp, tid) : undefined;
    if (p) {
      anchor = p;
      edge = "right";
    }
  }
  if (!into && !anchor && !edge) into = threadPane(sp) ?? null;
  const res: Result = { space: sp.id };
  const pv = previewIn(sp);
  if (preview && pv && pv.pane !== into) {
    const old = pv.tab;
    res.kept = [...(res.kept ?? []), ...putAway(t, sp, old.thread ?? "", pv.pane.id, w, h, { closing: [old.thread ?? ""], opening: thread })];
    const pp = findTab(t.st, old.id)?.pane;
    const wasFocused = focusedTab(sp) === old.id;
    if (pp) detach(sp, pp, old.id);
    forget(sp, old.id);
    if (wasFocused) refocus(sp);
    res.closed = [...(res.closed ?? []), old];
    if (anchor && !paneById(sp, anchor.id)) {
      anchor = null;
      edge = "";
      into = threadPane(sp) ?? null;
    }
  }
  const tb: Tab = { id: "", kind: "thread", thread };
  t.prepare(sp, tb);
  if (preview) tb.preview = true;
  res.tab = tb.id;
  seat(t, sp, tb, into, anchor, edge, size, w, h, res);
  if (!snoozed && !(preview && o.child === true)) {
    restore(t, sp, thread, w, h, res);
    freshQuick(t, thread, res);
  }
  const pane = findTab(t.st, tb.id)?.pane as Node;
  t.show(sp, pane, tb.id, o.focus === true);
  if (res.collapsed) refold(t, pane.id);
  res.pane = pane.id;
  return res;
}

/** setThreadSpace: thread lives in space. */
export function setThreadSpace(t: Tx, thread: string, space: string): void {
  if (t.spaceOf(thread) === space) return;
  t.st.threads ??= {};
  (t.st.threads[thread] ??= { space }).space = space;
}

/** placeComposer: composer tb (prepared, not open) under Panes and Single; an edge and frac as a thread's open takes them (Single: no edge, and frac refused). */
export function placeComposer(t: Tx, sp: Space, chosen: Node | null, tb: Tab, focus: boolean, edgeIn: Edge | "", frac: number, w: number, h: number): Result {
  if (frac > 0 && t.opts.mode === "single") fail("failed_precondition", SINGLE_SIZE);
  let into: Node | null = null;
  let anchor: Node | null = null;
  let edge: Edge | "" = edgeIn;
  if (edge && t.opts.mode === "single") edge = "";
  else if (edge) anchor = chosen;
  else if (chosen && holdsThread(chosen)) into = chosen;
  else if (chosen && (t.opts.mode !== "single" || !threadPane(sp))) {
    anchor = chosen;
    edge = "left";
  }
  const res: Result = { space: sp.id, tab: tb.id };
  const pane = seat(t, sp, tb, into, anchor, edge, frac, w, h, res);
  t.show(sp, pane, tb.id, focus);
  if (res.collapsed) refold(t, pane.id);
  res.pane = pane.id;
  return res;
}

/** surfacePane: where a tab other than a thread's goes under Panes and Single when the rules would put it in a thread pane. */
export function surfacePane(t: Tx, sp: Space, from: Node, tb: Tab, w: number, h: number): { pane: Node; fold: boolean } {
  for (const p of recentPanes(sp)) {
    if (!p.collapsed && !holdsThread(p) && canTake(sp, p, w, h, [tb])) {
      (p.tabs ??= []).splice(tabIndex(p, p.active) + 1, 0, tb);
      return { pane: p, fold: false };
    }
  }
  return newPane(t, sp, from, "right", 0, tb, "", w, h);
}

function anyConformed(c: Conformed): boolean {
  return c.thread_tabs + c.composers + c.panes + c.moved > 0;
}

/** conform: every space into the mode's form. */
export function conform(t: Tx, res: Result): void {
  const [w, h] = viewport(t.opts.w, t.opts.h);
  const all: Conformed = { thread_tabs: 0, composers: 0, panes: 0, moved: 0, spaces: 0 };
  for (const sp of t.st.spaces) {
    const c: Conformed = { thread_tabs: 0, composers: 0, panes: 0, moved: 0, spaces: 0 };
    conformSpace(t, sp, w, h, res, c);
    if (anyConformed(c)) c.spaces = 1;
    all.thread_tabs += c.thread_tabs;
    all.composers += c.composers;
    all.panes += c.panes;
    all.moved += c.moved;
    all.spaces += c.spaces;
  }
  if (anyConformed(all)) res.conformed = all;
}

function conformSpace(t: Tx, sp: Space, w: number, h: number, res: Result, c: Conformed): void {
  const shut = (tb: Tab): void => {
    const p = findTab(t.st, tb.id)?.pane;
    if (!p) return;
    if (tb.kind === "thread") {
      const r = closeThread(t, tb.thread ?? "", tb.id, w, h, false);
      res.closed = [...(res.closed ?? []), ...(r.closed ?? [])];
      res.kept = [...(res.kept ?? []), ...(r.kept ?? [])];
      c.thread_tabs++;
      return;
    }
    const wasFocused = focusedTab(sp) === tb.id;
    detach(sp, p, tb.id);
    forget(sp, tb.id);
    if (wasFocused) refocus(sp);
    res.closed = [...(res.closed ?? []), tb];
    c.composers++;
  };
  for (const p of panes(sp.root)) {
    const keep = occupant(sp, p);
    if (!keep) continue;
    for (const tb of [...(p.tabs ?? [])]) if (tb !== keep && threadLike(tb)) shut(tb);
  }
  if (t.opts.mode === "single") {
    const keep = threadPane(sp);
    for (const p of panes(sp.root)) {
      if (p === keep || !holdsThread(p)) continue;
      const only = (p.tabs ?? []).length === 1;
      for (const tb of [...(p.tabs ?? [])]) if (threadLike(tb)) shut(tb);
      if (only) c.panes++;
    }
  }
  const focused = focusedTab(sp);
  for (const p of panes(sp.root)) {
    if (!holdsThread(p) || (p.tabs ?? []).length < 2) continue;
    const keep = occupant(sp, p) as Tab;
    const others = (p.tabs ?? []).filter((tb) => tb !== keep);
    let active = others[0]?.id ?? "";
    if (p.active !== keep.id) active = p.active ?? "";
    else {
      for (const id of sp.mru ?? []) {
        if (others.some((tb) => tb.id === id)) {
          active = id;
          break;
        }
      }
    }
    p.tabs = [keep];
    p.active = keep.id;
    const np: Node = { t: "pane", id: t.newID("p-"), tabs: others, active };
    insertBeside(sp, p.id, "right", np, 0, t.newID("s-"));
    if (others.some((tb) => tb.id === focused)) {
      sp.focus = np.id;
      np.active = focused;
    }
    // The op's tab moved out with them: its result names the pane it is in now.
    if (res.pane === p.id && others.some((tb) => tb.id === res.tab)) res.pane = np.id;
    c.moved += others.length;
  }
}
