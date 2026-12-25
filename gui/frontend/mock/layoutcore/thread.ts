/**
 * thread.go, owners.go, closes_with.go, preview.go, keep_pane.go, next_thread.go: a thread's
 * own tab and its linked set: opening, closing with the set remembered, restoring, moving to
 * another space, archiving, snoozing, previews, and the next thread after a close.
 */
import {
  besideInfo,
  canTake,
  clampIndex,
  cloneNode,
  cloneTab,
  detach,
  draftOf,
  emptyComposer,
  fail,
  findPane,
  findTab,
  fits,
  focusedPane,
  focusedTab,
  forget,
  insertBeside,
  isLinked,
  Layout,
  lca,
  needRoom,
  noRoom,
  paneById,
  paneIds,
  panes,
  panesMode,
  prune,
  q,
  refocus,
  tabIndex,
  threadState,
  threadTabId,
  tryIdentify,
  unlistDraft,
  validEdge,
  viewport,
  type Edge,
  type Node,
  type Op,
  type Remembered,
  type RememberedTab,
  type Result,
  type SnoozedTab,
  type Space,
  type Tab,
} from "./model";
import { openPanes, paneFor, seat, setThreadSpace } from "./modes";
import { bool, num, str, toOuter } from "./ops";
import { place, placeBy, threadHost } from "./place";
import { staysOpened, tabAnywhere } from "./opened";
import { paneID, rebuild, recordTab } from "./reopen";
import { usedIds, type Tx } from "./tx";

// ---- owners.go ----

/** owners: thread followed by its creators, nearest first, up Options.creators. */
export function owners(t: Tx, thread: string): string[] {
  const chain = [thread];
  const creators = t.opts.creators ?? {};
  for (let up = creators[thread] ?? ""; up !== "" && !chain.includes(up); up = creators[up] ?? "") chain.push(up);
  return chain;
}

/** going: who leaves a space in one step of an op. */
export interface Going {
  closing: string[];
  opening?: string;
  keep?: string;
}

/** closesWith: the thread among g.closing whose remembered set linked tab tb joins; "" when it stays. */
export function closesWith(t: Tx, sp: Space, tb: Tab, g: Going): string {
  if (!isLinked(tb) || tb.stays || tb.id === g.keep) return "";
  let w = "";
  for (const o of owners(t, tb.thread ?? "")) {
    if (g.closing.includes(o)) {
      if (w === "") w = o;
    } else if (o === (g.opening ?? "")) {
      return "";
    } else {
      const id = threadTabId(t.st, o);
      if (id && findTab(t.st, id)?.sp === sp) return "";
    }
  }
  return w;
}

/** ownerOpen: an owner of a linked tab of thread has its own tab open in sp. */
export function ownerOpen(t: Tx, sp: Space, thread: string): boolean {
  for (const o of owners(t, thread)) {
    const f = findTab(t.st, threadTabId(t.st, o));
    if (f && f.sp === sp) return true;
  }
  return false;
}

/** alone: a step in which only thread's tab closes. */
export function alone(thread: string): Going {
  return { closing: [thread] };
}

// ---- closes_with.go ----

export function setClosesWithThread(t: Tx, o: Op): Result {
  const { res, tab } = tabAnywhere(t, str(o, "tab"));
  if (!isLinked(tab)) fail("invalid_argument", `tab ${tab.id} is not linked to a thread`);
  if (o.on === true) delete tab.stays;
  else tab.stays = true;
  return res;
}

// ---- keep_pane.go ----

/** composerInPlace: the space's empty composer in place of tab id, its pane p's only tab. */
export function composerInPlace(t: Tx, sp: Space, p: Node, id: string): Tab | null {
  const i = tabIndex(p, id);
  if (i < 0 || (p.tabs ?? []).length !== 1) return null;
  let c: Tab = { id: "", kind: "compose" };
  const open = emptyComposer(sp);
  if (open) {
    if ((open.pane.tabs ?? []).length === 1) return null;
    const focused = focusedTab(sp) === open.tab.id;
    detach(sp, open.pane, open.tab.id);
    if (focused) sp.focus = p.id;
    c = open.tab;
  } else {
    try {
      t.prepare(sp, c);
    } catch {
      return null;
    }
  }
  (p.tabs as Tab[])[i] = c;
  if (p.active === id || !p.active) p.active = c.id;
  sp.mru = (sp.mru ?? []).filter((m) => m !== c.id);
  const k = sp.mru.indexOf(id);
  if (k >= 0) sp.mru[k] = c.id;
  return c;
}

/** threadInPlace: thread tab tb back in place of composer tab id while it is still the empty composer. */
export function threadInPlace(sp: Space, p: Node, id: string | undefined, tb: Tab): boolean {
  const i = tabIndex(p, id);
  const at = (p.tabs ?? [])[i];
  if (!id || i < 0 || !at || at.kind !== "compose" || draftOf(at) !== "") return false;
  (p.tabs as Tab[])[i] = tb;
  if (p.active === id) p.active = tb.id;
  const k = (sp.mru ?? []).indexOf(id);
  if (k >= 0 && sp.mru) sp.mru[k] = tb.id;
  return true;
}

// ---- next_thread.go ----

export function nextFits(t: Tx, sp: Space, closing: string[], next: string | undefined): boolean {
  if (!next || closing.includes(next) || t.spaceOf(next) !== sp.id || threadTabId(t.st, next) !== "" || snoozed(t, next)) return false;
  for (const p of panes(sp.root)) for (const tb of p.tabs ?? []) if (tb.kind === "thread" && !closing.includes(tb.thread ?? "")) return false;
  return true;
}

export function nextInPlace(t: Tx, sp: Space, p: Node, id: string, next: string, w: number, h: number, res: Result): void {
  const tb: Tab = { id: "", kind: "thread", thread: next };
  t.prepare(sp, tb);
  const i = tabIndex(p, id);
  (p.tabs as Tab[])[i] = tb;
  if (p.active === id || !p.active) p.active = tb.id;
  const k = (sp.mru ?? []).indexOf(id);
  if (k >= 0 && sp.mru) sp.mru[k] = tb.id;
  nextOpened(t, sp, tb, w, h, res);
}

function nextOpened(t: Tx, sp: Space, tb: Tab, w: number, h: number, res: Result): void {
  const ts = t.st.threads?.[tb.thread ?? ""];
  if (ts) delete ts.snoozed_tab;
  res.next = tb.thread;
  restore(t, sp, tb.thread ?? "", w, h, res);
  freshQuick(t, tb.thread ?? "", res);
}

function closeForNext(t: Tx, thread: string, id: string, next: string, w: number, h: number, record: boolean): Result | null {
  const f = findTab(t.st, id) as { sp: Space; pane: Node; tab: Tab };
  const { sp, tab: tb } = f;
  if (!nextFits(t, sp, [thread], next)) return null;
  const kept = putAway(t, sp, thread, f.pane.id, w, h, { closing: [thread], opening: next });
  const p = findTab(t.st, id)?.pane as Node;
  if (record) recordTab(sp, p, tb);
  const res: Result = { space: sp.id, pane: p.id, tab: id, closed: [tb] };
  if (kept.length > 0) res.kept = kept;
  nextInPlace(t, sp, p, id, next, w, h, res);
  return res;
}

/** paneForNext: close_pane's end given Next; the tabs closed. */
export function paneForNext(t: Tx, sp: Space, p: Node, next: string, w: number, h: number, res: Result): Tab[] {
  const closed = p.tabs ?? [];
  const tb: Tab = { id: "", kind: "thread", thread: next };
  p.tabs = [];
  p.active = "";
  t.prepare(sp, tb);
  p.tabs = [tb];
  p.active = tb.id;
  const mru = sp.mru ?? [];
  const k = mru.findIndex((m) => closed.some((c) => c.id === m));
  if (k >= 0) mru[k] = tb.id;
  forget(sp, ...closed.map((c) => c.id));
  nextOpened(t, sp, tb, w, h, res);
  return closed;
}

// ---- preview.go ----

export function previewIn(sp: Space): { pane: Node; tab: Tab } | null {
  for (const p of panes(sp.root)) for (const tb of p.tabs ?? []) if (tb.preview) return { pane: p, tab: tb };
  return null;
}

export function keepTab(tb: Tab | null | undefined): boolean {
  if (!tb?.preview) return false;
  delete tb.preview;
  return true;
}

export function keepPane(p: Node | null | undefined): void {
  for (const tb of p?.tabs ?? []) keepTab(tb);
}

export function keepThread(t: Tx, thread: string | undefined): boolean {
  if (!thread) return false;
  return keepTab(findTab(t.st, threadTabId(t.st, thread))?.tab);
}

export function snoozed(t: Tx, thread: string): boolean {
  return t.st.threads?.[thread]?.snoozed === true;
}

export function keepTabOp(t: Tx, o: Op): Result {
  const tabID = str(o, "tab");
  const thread = str(o, "thread");
  let id = tabID;
  if ((tabID === "") === (thread === "")) fail("invalid_argument", "keep_tab takes a tab or a thread");
  if (thread) {
    id = threadTabId(t.st, thread);
    if (!id) fail("not_found", `thread ${q(thread)} has no open tab`);
  }
  const { res, tab } = tabAnywhere(t, id);
  keepTab(tab);
  return res;
}

export function setSnoozed(t: Tx, o: Op): Result {
  const thread = str(o, "thread");
  if (!thread) fail("invalid_argument", "no thread given");
  if (o.snoozed === true) {
    threadState(t.st, thread).snoozed = true;
    return {};
  }
  let away: SnoozedTab | undefined;
  const ts = t.st.threads?.[thread];
  if (ts) {
    delete ts.snoozed;
    away = ts.snoozed_tab;
    delete ts.snoozed_tab;
    prune(t.st, thread);
  }
  const [w, h] = viewport(num(o, "w"), num(o, "h"));
  const id = threadTabId(t.st, thread);
  if (!id) {
    if (!away) return {};
    return snoozedBack(t, thread, away, w, h);
  }
  const { sp, pane, tab } = findTab(t.st, id) as { sp: Space; pane: Node; tab: Tab };
  keepTab(tab);
  const res: Result = { space: sp.id, pane: pane.id, tab: id };
  restore(t, sp, thread, w, h, res);
  freshQuick(t, thread, res);
  return res;
}

function snoozedBack(t: Tx, thread: string, aIn: SnoozedTab, w: number, h: number): Result {
  const sp = t.st.spaces.find((s) => s.id === t.spaceOf(thread));
  if (!sp) return {};
  const tb: Tab = { id: "", kind: "thread", thread };
  let res: Result;
  const a = aIn.space !== sp.id ? null : aIn;
  const p = snoozedPane(sp, a, w, h);
  let done = false;
  if (p && a) {
    t.prepare(sp, tb);
    if (!threadInPlace(sp, p, a.composer, tb)) (p.tabs ??= []).splice(clampIndex(a.index, (p.tabs ?? []).length), 0, tb);
    res = { space: sp.id, tab: tb.id };
    done = true;
  } else if (a?.beside) {
    t.prepare(sp, tb);
    const np: Node = { t: "pane", id: paneID(t, a.pane), tabs: [tb], active: tb.id };
    if (rebuild(t, sp, a.beside, np)) {
      if (!fits(sp.root, w, h)) np.collapsed = true;
      res = { space: sp.id, tab: tb.id };
      if (np.collapsed) res.collapsed = true;
      done = true;
    } else res = {};
  } else res = {};
  if (!done) return openThread(t, { op: "open_thread", thread, w, h });
  restore(t, sp, thread, w, h, res);
  freshQuick(t, thread, res);
  const tp = findTab(t.st, tb.id)?.pane as Node;
  if (a?.active) t.show(sp, tp, tb.id, false);
  else if (!sp.focus) sp.focus = tp.id;
  prune(t.st, thread);
  res.pane = tp.id;
  return res;
}

function snoozedPane(sp: Space, a: SnoozedTab | null, w: number, h: number): Node | null {
  if (!a) return null;
  const p = paneById(sp, a.pane);
  if (!p || !canTake(sp, p, w, h, [{ id: "", kind: "thread" }])) return null;
  return p;
}

/** freshQuick: thread's quick terminal opens again when a snooze ended it. */
export function freshQuick(t: Tx, thread: string, res: Result): void {
  const ts = t.st.threads?.[thread];
  if (ts?.quick?.fresh) {
    delete ts.quick.fresh;
    ts.quick.open = true;
    res.fresh_quick = thread;
  }
}

// ---- thread.go ----

export function openThread(t: Tx, o: Op): Result {
  const thread = str(o, "thread");
  if (!thread) fail("invalid_argument", "no thread given");
  const paneArg = str(o, "pane");
  const edge = str(o, "edge") as Edge | "";
  const index = typeof o.index === "number" ? o.index : undefined;
  const compose = str(o, "compose");
  const beside = str(o, "beside");
  const hasIndex = index !== undefined;
  if (o.preview === true && (paneArg || edge || hasIndex || compose || beside)) fail("invalid_argument", "a preview opens where a thread's tab opens: no pane, edge, index, beside or composer");
  if (beside && (paneArg || edge || hasIndex || compose)) fail("invalid_argument", "beside is a place of its own: no pane, edge, index or composer");
  if (o.snoozed === true && !compose) threadState(t.st, thread).snoozed = true;
  const isSnoozed = snoozed(t, thread);
  const preview = o.preview === true && (o.archived === true || isSnoozed || o.child === true);
  const open = threadTabId(t.st, thread);
  if (open) {
    if (compose) fail("failed_precondition", `thread ${thread} is already open as ${open}`);
    const f = findTab(t.st, open) as { sp: Space; pane: Node; tab: Tab };
    if (o.preview !== true) keepTab(f.tab);
    t.show(f.sp, f.pane, open, bool(o, "focus"));
    return { space: f.sp.id, pane: f.pane.id, tab: open, existing: true, rule: "1" };
  }
  if (edge && !validEdge(edge)) fail("invalid_argument", `edge ${q(edge)}`);
  if (hasIndex && (!paneArg || edge)) fail("invalid_argument", "an index is a place in a pane's strip: give the pane and no edge");
  if (compose && (edge || hasIndex)) fail("invalid_argument", "a thread sent from a composer takes its place");
  if (panesMode(t.opts.mode) && !compose) return openPanes(t, o, preview, isSnoozed);
  if (beside) {
    const sp = o.archived === true ? t.space("") : t.space(t.spaceOf(thread));
    const p = paneFor(t, sp, beside);
    const next: Op = { ...o, pane: p.id, edge: "right" };
    delete next.beside;
    return openThread(t, next);
  }
  const [w, h] = viewport(num(o, "w"), num(o, "h"));
  let sp: Space;
  let pane: Node | null;
  let composeTab: Tab | null = null;
  let kept: Tab[] = [];
  let closed: Tab | null = null;
  let rule = "focused";
  if (compose) {
    const c = t.tab(compose);
    if (c.tab.kind !== "compose") fail("invalid_argument", `tab ${c.tab.id} is a ${c.tab.kind} tab, not a composer`);
    if (paneArg && paneArg !== c.pane.id) fail("invalid_argument", `the thread replaces composer ${c.tab.id} in pane ${c.pane.id}, not pane ${paneArg}`);
    setThreadSpace(t, thread, c.sp.id);
    sp = c.sp;
    pane = c.pane;
    composeTab = c.tab;
    rule = "compose";
  } else if (paneArg) {
    const p = t.pane(paneArg);
    if (o.archived === true) setThreadSpace(t, thread, p.sp.id);
    if (p.sp.id !== t.spaceOf(thread)) fail("failed_precondition", `thread ${thread} lives in space ${t.spaceOf(thread)}, pane ${p.pane.id} is in ${p.sp.id}`);
    if (!edge && !canTake(p.sp, p.pane, w, h, [{ id: "", kind: "thread" }])) noRoom();
    sp = p.sp;
    pane = p.pane;
    rule = "pane";
  } else {
    if (o.archived === true) setThreadSpace(t, thread, t.st.current_space);
    sp = t.space(t.spaceOf(thread));
    let old: Tab | null = null;
    if (preview) {
      const pv = previewIn(sp);
      if (pv) {
        old = pv.tab;
        kept = putAway(t, sp, old.thread ?? "", pv.pane.id, w, h, { closing: [old.thread ?? ""], opening: thread });
      }
    }
    const ps = panes(sp.root);
    const only = ps[0]?.tabs?.[0];
    if (ps.length === 1 && ps[0]?.tabs?.length === 1 && only?.kind === "compose" && draftOf(only) === "") {
      pane = ps[0];
      composeTab = only;
      rule = "compose";
    } else {
      const hst = threadHost(t, sp, w, h, { id: "", kind: "thread" });
      pane = hst.pane ?? null;
      if (hst.near) rule = "near";
    }
    if (old) {
      if (pane && tabIndex(pane, old.id) >= 0) {
        composeTab = old;
        rule = "preview";
      } else {
        const op = findTab(t.st, old.id)?.pane as Node;
        const wasFocused = focusedTab(sp) === old.id;
        detach(sp, op, old.id);
        forget(sp, old.id);
        if (wasFocused) refocus(sp);
        closed = old;
      }
    }
  }
  const tb: Tab = { id: "", kind: "thread", thread };
  t.prepare(sp, tb);
  if (preview) tb.preview = true;
  const ts0 = t.st.threads?.[thread];
  if (ts0) delete ts0.snoozed_tab;
  const res: Result = { space: sp.id, tab: tb.id, rule };
  if (kept.length > 0) res.kept = kept;
  if (closed) res.closed = [closed];
  if (composeTab && pane) {
    const i = tabIndex(pane, composeTab.id);
    (pane.tabs as Tab[])[i] = tb;
    if (pane.active === composeTab.id) pane.active = tb.id;
    forget(sp, composeTab.id);
    res.closed = [composeTab];
    const d = draftOf(composeTab);
    if (d) {
      unlistDraft(t.st, d);
      res.draft = d;
    }
  } else if (pane && edge) {
    const np: Node = { t: "pane", id: t.newID("p-"), tabs: [tb], active: tb.id };
    if (paneArg) insertBeside(sp, pane.id, edge, np, num(o, "size"), t.newID("s-"));
    else toOuter(t, sp, np, edge, num(o, "size"), w, h);
    needRoom(sp, w, h);
    res.rule = "edge";
  } else if (pane) {
    let at = tabIndex(pane, pane.active) + 1;
    if (index !== undefined) at = clampIndex(index, (pane.tabs ?? []).length);
    (pane.tabs ??= []).splice(at, 0, tb);
  } else {
    let id = "";
    const rp = t.st.threads?.[thread]?.remembered?.pane;
    if (rp && !findPane(t.st, rp)) id = rp;
    if (!id) id = t.newID("p-");
    pane = { t: "pane", id, tabs: [tb], active: tb.id };
    sp.root = pane;
  }
  if (!isSnoozed && !(preview && o.child === true)) {
    restore(t, sp, thread, w, h, res);
    freshQuick(t, thread, res);
  }
  const tp = findTab(t.st, tb.id)?.pane as Node;
  t.show(sp, tp, tb.id, bool(o, "focus"));
  res.pane = tp.id;
  return res;
}

/** restore: thread's remembered set back into sp, where its tab is open. */
export function restore(t: Tx, sp: Space, thread: string, w: number, h: number, res: Result): void {
  const ts = t.st.threads?.[thread];
  if (!ts?.remembered) return;
  const rem = ts.remembered;
  delete ts.remembered;
  // What the thread opened while it was not on screen is placed once it is (opened.ts).
  const later = rem.tabs.filter((rt) => staysOpened(t.st, rt));
  if (later.length > 0) {
    rem.tabs = rem.tabs.filter((rt) => !later.includes(rt));
    ts.remembered = { tabs: later };
  }
  const tid = threadTabId(t.st, thread);
  const tp = findTab(t.st, tid)?.pane;
  const same = !!tp && tp.id === rem.pane;
  const rest: { rec: RememberedTab; tab: Tab }[] = [];
  const back = (id: string, rec: RememberedTab): void => {
    res.back = [id, ...(res.back ?? [])];
    if (rec.fresh) res.fresh = [...(res.fresh ?? []), id];
  };
  for (let i = rem.tabs.length - 1; i >= 0; i--) {
    const rec = rem.tabs[i] as RememberedTab;
    const tb = cloneTab(rec.tab);
    if (rec.fresh) {
      if (rec.fresh.name) tb.name = rec.fresh.name;
      else delete tb.name;
      if (rec.fresh.ran) tb.params = { ...(tb.params ?? {}), ran: rec.fresh.ran };
    }
    let home = sp;
    if (rec.space && rec.space !== sp.id) {
      const other = t.st.spaces.find((s) => s.id === rec.space);
      if (other) home = other;
    }
    const idf = tryIdentify(tb);
    if (!idf || t.sameTab(home, idf.kind, idf.key, "") || (home !== sp && t.sameTab(sp, idf.kind, idf.key, ""))) continue;
    tb.key = idf.key;
    if (!idf.kind.renameable) delete tb.name;
    if (!tb.id || usedIds(t.st).has(tb.id)) tb.id = t.newID("t-");
    if (home !== sp && putBack(t, home, rec, tb, "", w, h)) {
      back(tb.id, rec);
      continue;
    }
    if (same && home === sp && putBack(t, sp, rec, tb, tid, w, h)) {
      back(tb.id, rec);
      continue;
    }
    rest.unshift({ rec, tab: tb });
  }
  const userPane = sp.focus ?? "";
  const shows = new Map<string, string>();
  const wasActive = new Map<string, boolean>();
  const order: string[] = [];
  for (const it of rest) {
    let anchor = it.tab.thread ?? "";
    if (findTab(t.st, threadTabId(t.st, anchor))?.sp !== sp) anchor = thread;
    const r = placeBy(t, sp, null, it.tab, false, w, h, anchor, "", 0);
    res.placed = [...(res.placed ?? []), r.tab ?? ""];
    if (it.rec.fresh) res.fresh = [...(res.fresh ?? []), r.tab ?? ""];
    const rp = r.pane ?? "";
    if (!shows.has(rp)) order.push(rp);
    if (!shows.has(rp) || (it.rec.active && !wasActive.get(rp))) {
      shows.set(rp, r.tab ?? "");
      wasActive.set(rp, it.rec.active === true);
    }
  }
  for (const id of order) {
    const p = findPane(t.st, id)?.pane;
    if (p && id !== userPane && tabIndex(p, shows.get(id)) >= 0) p.active = shows.get(id);
  }
}

/** putBack: a remembered tab back where it was; whether it did. */
export function putBack(t: Tx, sp: Space, rec: RememberedTab, tb: Tab, threadTab: string, w: number, h: number): boolean {
  const besideThread = (): boolean => {
    if (!rec.adjacent) return true;
    const tp = findTab(t.st, threadTab)?.pane;
    return !!tp && new Layout(sp.root, w, h).adjacent(rec.pane, tp.id);
  };
  const f = findPane(t.st, rec.pane);
  if (f) {
    const p = f.pane;
    if (f.sp !== sp || !besideThread() || !admitsTab(t, p, tb)) return false;
    if (!canTake(sp, p, w, h, [tb])) return false;
    (p.tabs ??= []).splice(clampIndex(rec.index, p.tabs.length), 0, tb);
    if (rec.active && p.id !== sp.focus) p.active = tb.id;
    return true;
  }
  if (!rec.beside || !validEdge(rec.beside.edge)) return false;
  const have = paneIds(sp.root);
  const ids = rec.beside.neighbours.filter((id) => have.includes(id));
  if (ids.length === 0) return false;
  const saved = cloneNode(sp.root);
  const target = groupRun(lca(sp.root, ids), ids, rec.beside.edge, () => t.newID("s-")) as Node;
  const np: Node = { t: "pane", id: rec.pane, tabs: [tb], active: tb.id };
  if (rec.collapsed) np.collapsed = true;
  let ok = true;
  try {
    insertBeside(sp, target.id, rec.beside.edge, np, rec.beside.frac, t.newID("s-"));
  } catch {
    ok = false;
  }
  if (!ok || !besideThread() || !fits(sp.root, w, h)) {
    sp.root = saved;
    return false;
  }
  return true;
}

function admitsTab(t: Tx, p: Node, tb: Tab): boolean {
  if (!panesMode(t.opts.mode)) return true;
  return !(tb.kind === "thread" || tb.kind === "compose") && !(p.tabs ?? []).some((x) => x.kind === "thread" || x.kind === "compose");
}

/** groupRun: the node a pane goes back beside when its old neighbours are no longer one node. */
export function groupRun(at: Node | null, ids: string[], edge: Edge, newID: () => string): Node | null {
  const dir = edge === "left" || edge === "right" ? "row" : "col";
  if (!at || at.t === "pane" || dir === at.dir) return at;
  const kids = at.kids ?? [];
  let first = -1;
  let last = -1;
  let n = 0;
  for (let i = 0; i < kids.length; i++) {
    const have = paneIds(kids[i]);
    const inn = have.filter((p) => ids.includes(p)).length;
    if (inn === 0) continue;
    if (inn < have.length || (last >= 0 && last !== i - 1)) return at;
    if (first < 0) first = i;
    last = i;
    n += inn;
  }
  if (first < 0 || n !== ids.length || last - first < 1 || last - first + 1 === kids.length) return at;
  const sizes = at.sizes ?? [];
  const run = kids.slice(first, last + 1);
  let share = 0;
  for (const s of sizes.slice(first, last + 1)) share += s;
  const g: Node = { t: "split", id: newID(), dir: at.dir, kids: run, sizes: run.map((_, i) => (sizes[first + i] ?? 0) / share) };
  kids.splice(first, last - first + 1, g);
  sizes.splice(first, last - first + 1, share);
  return g;
}

/** dropRemembered: forgets thread's remembered tab with that key. */
export function dropRemembered(t: Tx, thread: string, key: string): void {
  for (const id of Object.keys(t.st.threads ?? {}).sort()) {
    const ts = t.st.threads?.[id];
    if (!ts?.remembered) continue;
    ts.remembered.tabs = ts.remembered.tabs.filter((rt) => {
      if (id !== thread && rt.tab.thread !== thread) return true;
      const k = tryIdentify(rt.tab);
      return !(k && k.key === key);
    });
    if (ts.remembered.tabs.length === 0) delete ts.remembered;
  }
}

/** putAway: the linked tabs in sp that close with thread into its remembered set. */
export function putAway(t: Tx, sp: Space, thread: string, threadPaneID: string, w: number, h: number, gIn: Going): Tab[] {
  const g: Going = { ...gIn, closing: gIn.closing.includes(thread) ? gIn.closing : [thread, ...gIn.closing] };
  const linked: Tab[] = [];
  for (const p of panes(sp.root)) for (const tb of p.tabs ?? []) if (closesWith(t, sp, tb, g) === thread) linked.push(tb);
  return remember(t, sp, thread, threadPaneID, linked, w, h);
}

/** remember: linked tabs out of the layout into thread's remembered set. */
export function remember(t: Tx, sp: Space, thread: string, threadPaneID: string, linked: Tab[], w: number, h: number): Tab[] {
  if (linked.length === 0) return [];
  const L = new Layout(sp.root, w, h);
  const ts = threadState(t.st, thread);
  ts.remembered ??= { tabs: [] } as Remembered;
  if (threadPaneID) ts.remembered.pane = threadPaneID;
  let wasFocused = false;
  for (const tb of linked) {
    const p = findTab(t.st, tb.id)?.pane as Node;
    const rec: RememberedTab = { tab: tb, pane: p.id, index: tabIndex(p, tb.id) };
    if (p.active === tb.id) rec.active = true;
    if (threadPaneID && L.adjacent(p.id, threadPaneID)) rec.adjacent = true;
    if ((p.tabs ?? []).length === 1) {
      const b = besideInfo(sp.root, p.id);
      if (b) rec.beside = b;
      if (p.collapsed) rec.collapsed = true;
    }
    ts.remembered.tabs.push(rec);
    wasFocused = wasFocused || focusedTab(sp) === tb.id;
    detach(sp, p, tb.id);
    forget(sp, tb.id);
  }
  if (wasFocused) refocus(sp);
  return linked;
}

export function closeThreadOp(t: Tx, o: Op): Result {
  const thread = str(o, "thread");
  const id = threadTabId(t.st, thread);
  if (!id) fail("not_found", `thread ${q(thread)} has no open tab`);
  const [w, h] = viewport(num(o, "w"), num(o, "h"));
  const next = str(o, "next");
  if (next || o.next_only === true) {
    const r = closeForNext(t, thread, id, next, w, h, bool(o, "record"));
    if (r) return r;
    if (o.next_only === true) return {};
  }
  return closeThread(t, thread, id, w, h, bool(o, "record"));
}

/** closeThread: thread's open tab id with its linked tabs; record puts it in the reopen history. */
export function closeThread(t: Tx, thread: string, id: string, w: number, h: number, record: boolean): Result {
  const f = findTab(t.st, id) as { sp: Space; pane: Node; tab: Tab };
  const { sp, tab: tb } = f;
  const kept = putAway(t, sp, thread, f.pane.id, w, h, alone(thread));
  const p = findTab(t.st, id)?.pane as Node;
  if (record) recordTab(sp, p, tb);
  const wasFocused = focusedTab(sp) === id;
  detach(sp, p, id);
  forget(sp, id);
  if (wasFocused) refocus(sp);
  const res: Result = { space: sp.id, pane: p.id, tab: id, closed: [tb] };
  if (kept.length > 0) res.kept = kept;
  return res;
}

export function moveThread(t: Tx, o: Op): Result {
  const thread = str(o, "thread");
  if (!thread) fail("invalid_argument", "no thread given");
  const to = t.spaceByID(str(o, "space"));
  const from = t.st.spaces.find((s) => s.id === t.spaceOf(thread));
  if (from === to) fail("invalid_argument", `thread ${thread} already lives in space ${to.id}`);
  const [w, h] = viewport(num(o, "w"), num(o, "h"));
  const res: Result = { space: to.id };
  const linked: Tab[] = [];
  if (from) {
    let wasFocused = false;
    for (const p of panes(from.root)) for (const tb of p.tabs ?? []) if (closesWith(t, from, tb, alone(thread)) === thread) linked.push(tb);
    const id = threadTabId(t.st, thread);
    for (const tb of linked) {
      const p = findTab(t.st, tb.id)?.pane as Node;
      wasFocused = wasFocused || focusedTab(from) === tb.id;
      detach(from, p, tb.id);
      forget(from, tb.id);
    }
    if (id) {
      const f = findTab(t.st, id) as { pane: Node; tab: Tab };
      wasFocused = wasFocused || focusedTab(from) === id;
      detach(from, f.pane, id);
      forget(from, id);
      res.tab = f.tab.id;
    }
    if (wasFocused) refocus(from);
  }
  setThreadSpace(t, thread, to.id);
  if (res.tab) {
    const tb: Tab = { id: res.tab, kind: "thread", thread };
    t.prepare(to, tb);
    let pane: Node;
    if (panesMode(t.opts.mode)) {
      const r: Result = {};
      pane = seat(t, to, tb, null, null, "", 0, w, h, r);
      if (r.closed?.length) res.closed = [...(res.closed ?? []), ...r.closed];
      if (r.kept?.length) res.kept = [...(res.kept ?? []), ...r.kept];
      if (r.collapsed) res.collapsed = true;
    } else {
      const fp = focusedPane(to);
      if (!fp) {
        pane = { t: "pane", id: t.newID("p-"), tabs: [tb] };
        to.root = pane;
      } else {
        pane = fp;
        (pane.tabs ??= []).splice(tabIndex(pane, pane.active) + 1, 0, tb);
      }
    }
    pane.active = tb.id;
    to.focus = pane.id;
    res.pane = pane.id;
  }
  for (const tb of linked) {
    const k = tryIdentify(tb);
    if (k && t.sameTab(to, k.kind, tb.key ?? "", tb.id)) {
      res.closed = [...(res.closed ?? []), tb];
      continue;
    }
    const r = place(t, to, null, tb, false, w, h);
    res.placed = [...(res.placed ?? []), r.tab ?? ""];
  }
  return res;
}

export function archiveThread(t: Tx, o: Op): Result {
  const thread = str(o, "thread");
  if (!thread) fail("invalid_argument", "no thread given");
  const res: Result = {};
  for (const sp of t.st.spaces) {
    const kin: string[] = [];
    const byThread = new Map<string, Tab[]>();
    for (const p of panes(sp.root))
      for (const tb of p.tabs ?? []) {
        if (tb.thread !== thread && closesWith(t, sp, tb, alone(thread)) === thread) {
          const th = tb.thread ?? "";
          if (!byThread.has(th)) kin.push(th);
          byThread.set(th, [...(byThread.get(th) ?? []), tb]);
        }
      }
    const [w, h] = viewport(0, 0);
    for (const th of kin) {
      const k = remember(t, sp, th, "", byThread.get(th) ?? [], w, h);
      if (k.length) res.kept = [...(res.kept ?? []), ...k];
    }
    const gone: Tab[] = [];
    const linked: Tab[] = [];
    const own: Tab[] = [];
    for (const p of panes(sp.root))
      for (const tb of p.tabs ?? []) {
        if (tb.thread !== thread || tb.stays) continue;
        if (tb.kind === "thread") own.push(tb);
        else linked.push(tb);
        gone.push(tb);
      }
    let wasFocused = false;
    for (const tb of [...linked, ...own]) {
      const p = findTab(t.st, tb.id)?.pane as Node;
      if (tb.kind === "thread" && composerInPlace(t, sp, p, tb.id)) continue;
      wasFocused = wasFocused || focusedTab(sp) === tb.id;
      detach(sp, p, tb.id);
      forget(sp, tb.id);
    }
    if (wasFocused) refocus(sp);
    if (gone.length) res.closed = [...(res.closed ?? []), ...gone];
  }
  const ts = t.st.threads?.[thread];
  if (ts) {
    const r = ts.remembered;
    if (r) {
      r.tabs = r.tabs.filter((rt) => {
        if (rt.tab.thread === thread || !rt.tab.thread) return true;
        const to = threadState(t.st, rt.tab.thread);
        to.remembered ??= { tabs: [] };
        to.remembered.tabs.push(rt);
        return false;
      });
    }
    const ended = runningTerminals(ts.remembered);
    if (ended.length) res.ended = ended;
    delete t.st.threads?.[thread];
    if (t.st.threads && Object.keys(t.st.threads).length === 0) delete t.st.threads;
  }
  return res;
}

export function runningTerminals(r: Remembered | undefined): Tab[] {
  return (r?.tabs ?? []).filter((rt) => rt.tab.kind === "terminal" && !rt.fresh).map((rt) => rt.tab);
}

export function snoozeThread(t: Tx, o: Op): Result {
  const thread = str(o, "thread");
  if (!thread) fail("invalid_argument", "no thread given");
  const [w, h] = viewport(num(o, "w"), num(o, "h"));
  const nextArg = str(o, "next");
  let res: Result = {};
  let away: SnoozedTab | undefined;
  const id = threadTabId(t.st, thread);
  if (id) {
    const f = findTab(t.st, id) as { sp: Space; pane: Node; tab: Tab };
    const { sp, tab: tb } = f;
    const active = f.pane.active === id;
    const next = nextFits(t, sp, [thread], nextArg);
    const g = alone(thread);
    if (next) g.opening = nextArg;
    const kept = putAway(t, sp, thread, f.pane.id, w, h, g);
    const p = findTab(t.st, id)?.pane as Node;
    away = { space: sp.id, pane: p.id, index: tabIndex(p, id) };
    if (active) away.active = true;
    if ((p.tabs ?? []).length === 1) {
      const b = besideInfo(sp.root, p.id);
      if (b) away.beside = b;
    }
    res = { space: sp.id, pane: p.id, tab: id, closed: [tb] };
    if (kept.length) res.kept = kept;
    if (next) nextInPlace(t, sp, p, id, nextArg, w, h, res);
    else {
      const c = composerInPlace(t, sp, p, id);
      if (c) away.composer = c.id;
      else {
        const wasFocused = focusedTab(sp) === id;
        detach(sp, p, id);
        forget(sp, id);
        if (wasFocused) refocus(sp);
      }
    }
  } else {
    const sp = t.st.spaces.find((s) => s.id === t.spaceOf(thread));
    if (sp) {
      res = { space: sp.id };
      const kept = putAway(t, sp, thread, "", w, h, alone(thread));
      if (kept.length) res.kept = kept;
    }
  }
  const ts = threadState(t.st, thread);
  ts.snoozed = true;
  if (away) ts.snoozed_tab = away;
  return res;
}
