/** reopen.go and close_others.go: the reopen history and close_other_tabs. */
import {
  besideInfo,
  canTake,
  clampIndex,
  cloneNode,
  cloneTab,
  draftOf,
  findDraft,
  findPane,
  findTab,
  fits,
  focusTab,
  forget,
  holdsThread,
  insertBeside,
  isLinked,
  lca,
  LayoutError,
  MAX_CLOSED,
  paneIds,
  panesMode,
  tabIndex,
  threadLike,
  threadTabId,
  tryIdentify,
  validEdge,
  viewport,
  walk,
  type Beside,
  type Closed,
  type Node,
  type Op,
  type Result,
  type Space,
  type Tab,
} from "./model";
import { num, str, strs, toOuter } from "./ops";
import { place } from "./place";
import { dropRemembered, groupRun, openThread, putAway, restore, type Going } from "./thread";
import { usedIds, type Tx } from "./tx";

const RAN_PARAM = "ran";

/** record: e first in sp's reopen history, without empty composers and previews. */
export function record(sp: Space, e: Closed): void {
  const tabs: Tab[] = [];
  for (const tb of e.tabs) {
    if (!recordable(tb)) continue;
    const c = cloneTab(tb);
    delete c.key;
    tabs.push(c);
  }
  if (tabs.length === 0) return;
  e.tabs = tabs;
  sp.closed = [e, ...(sp.closed ?? [])].slice(0, MAX_CLOSED);
}

export function recordable(tb: Tab): boolean {
  return !(tb.kind === "compose" && draftOf(tb) === "") && !tb.preview;
}

export function recordTab(sp: Space, p: Node, tb: Tab): void {
  const e: Closed = { pane: p.id, tabs: [tb] };
  const i = tabIndex(p, tb.id);
  if (i) e.index = i;
  if ((p.tabs ?? []).length === 1) {
    const b = besideInfo(sp.root, p.id);
    if (b) e.beside = b;
  }
  record(sp, e);
}

export function recordPane(sp: Space, p: Node, active: string | undefined): void {
  const e: Closed = { pane: p.id, whole: true, tabs: [...(p.tabs ?? [])] };
  if (active) e.active = active;
  const b = besideInfo(sp.root, p.id);
  if (b) e.beside = b;
  record(sp, e);
}

export function reopenClosed(t: Tx, o: Op): Result {
  const sp = t.space(str(o, "space"));
  const [w, h] = viewport(num(o, "w"), num(o, "h"));
  const gone = strs(o, "gone");
  while ((sp.closed ?? []).length > 0) {
    const e = (sp.closed as Closed[])[0] as Closed;
    sp.closed = (sp.closed as Closed[]).slice(1);
    if (sp.closed.length === 0) delete sp.closed;
    const tabs = reopenable(t, sp, e, gone);
    if (tabs.length === 0) continue;
    return reopen(t, sp, e, tabs, w, h);
  }
  return { space: sp.id };
}

function reopenable(t: Tx, sp: Space, e: Closed, gone: string[]): Tab[] {
  const out: Tab[] = [];
  for (const tb of e.tabs) {
    if (gone.includes(tb.id)) continue;
    const c = cloneTab(tb);
    if (c.kind === "terminal" && c.params) {
      Reflect.deleteProperty(c.params, RAN_PARAM);
      if (Object.keys(c.params).length === 0) delete c.params;
    }
    const k = tryIdentify(c);
    if (!k) continue;
    c.key = k.key;
    if (c.kind === "thread" && t.spaceOf(c.thread) !== sp.id) continue;
    if (c.kind === "compose" && findDraft(t.st, draftOf(c))?.sp !== sp) continue;
    out.push(c);
  }
  return out;
}

function openCopy(t: Tx, sp: Space, tb: Tab): Tab | null {
  if (tb.kind === "thread") return findTab(t.st, threadTabId(t.st, tb.thread))?.tab ?? null;
  const k = tryIdentify(tb);
  return k ? t.sameTab(sp, k.kind, tb.key ?? "", "") : null;
}

function reopen(t: Tx, sp: Space, e: Closed, tabs: Tab[], w: number, h: number): Result {
  const fresh: Tab[] = [];
  let first: Tab | null = null;
  for (const tb of tabs) {
    const open = openCopy(t, sp, tb);
    if (!open) fresh.push(tb);
    else if (!first || tb.id === e.active) first = open;
  }
  if (fresh.length === 0 && first) {
    const f = findTab(t.st, first.id) as { sp: Space; pane: Node };
    t.show(f.sp, f.pane, first.id, true);
    return { space: f.sp.id, pane: f.pane.id, tab: first.id, existing: true, rule: "1" };
  }
  let at: number[] = [];
  let show = 0;
  if (!e.whole && fresh.length > 1) ({ at, show } = places(e, fresh));
  for (const tb of fresh) if (tb.id && usedIds(t.st).has(tb.id)) tb.id = "";
  if (e.whole && panesMode(t.opts.mode) && !fresh.some((tb) => !threadLike(tb))) {
    let pick = fresh[0] as Tab;
    for (const tb of fresh) if (tb.id && tb.id === e.active) pick = tb;
    return reopenTab(t, sp, { pane: e.pane, tabs: e.tabs }, pick, w, h);
  }
  if (e.whole) return reopenPane(t, sp, e, fresh, w, h);
  if (fresh.length > 1) return reopenTabs(t, sp, e, fresh, at, show, w, h);
  return reopenTab(t, sp, e, fresh[0] as Tab, w, h);
}

function reopenTab(t: Tx, sp: Space, eIn: Closed, tb: Tab, w: number, h: number): Result {
  let e = eIn;
  let p: Node | null = findPane(t.st, e.pane)?.pane ?? null;
  if (p && !paneIds(sp.root).includes(p.id)) p = null;
  if (p && !canTake(sp, p, w, h, [tb])) {
    p = null;
    e = { pane: e.pane, tabs: e.tabs, index: e.index };
  }
  if (panesMode(t.opts.mode) && threadLike(tb)) {
    if (p && !holdsThread(p)) p = null;
    let res: Result;
    if (tb.kind === "thread") {
      const op: Op = { op: "open_thread", thread: tb.thread, focus: true, w, h };
      if (p) op.pane = p.id;
      res = openThread(t, op);
    } else res = place(t, sp, p, tb, true, w, h);
    delete res.rule;
    return res;
  }
  if (tb.kind === "thread" && (p || !e.beside)) {
    const op: Op = { op: "open_thread", thread: tb.thread, focus: true, w, h };
    if (p) {
      op.pane = p.id;
      op.index = e.index ?? 0;
    }
    const res = openThread(t, op);
    delete res.rule;
    return res;
  }
  if (!p && e.beside) {
    t.prepare(sp, tb);
    const np: Node = { t: "pane", id: paneID(t, e.pane), tabs: [tb], active: tb.id };
    if (rebuild(t, sp, e.beside, np)) return reopenedFolded(t, sp, np, [tb], tb.id, "", w, h);
    if (tb.kind === "thread") {
      tb.id = "";
      return reopenTab(t, sp, { pane: e.pane, tabs: e.tabs, index: e.index }, tb, w, h);
    }
    delete tb.key;
  }
  if (p) {
    t.prepare(sp, tb);
    if (isLinked(tb)) dropRemembered(t, tb.thread ?? "", tb.key ?? "");
    (p.tabs ??= []).splice(clampIndex(e.index ?? 0, p.tabs.length), 0, tb);
    return reopened(t, sp, [tb], tb.id, "", w, h);
  }
  const res = place(t, sp, null, tb, true, w, h);
  if (tb.kind === "terminal") res.fresh = [res.tab ?? ""];
  delete res.rule;
  return res;
}

function reopenPane(t: Tx, sp: Space, e: Closed, tabs: Tab[], w: number, h: number): Result {
  const ids = new Map<string, string>();
  for (const tb of tabs) {
    const old = tb.id;
    t.prepare(sp, tb);
    if (isLinked(tb)) dropRemembered(t, tb.thread ?? "", tb.key ?? "");
    if (old) ids.set(old, tb.id);
  }
  const np: Node = { t: "pane", id: paneID(t, e.pane), tabs, active: tabs[0]?.id };
  if (!rebuild(t, sp, e.beside, np)) toOuter(t, sp, np, "right", 0, w, h);
  let show = tabs[0]?.id ?? "";
  let prefer = e.active ?? "";
  const mapped = ids.get(e.active ?? "");
  if (mapped !== undefined) {
    show = mapped;
    prefer = "";
  }
  return reopenedFolded(t, sp, np, tabs, show, prefer, w, h);
}

function reopenedFolded(t: Tx, sp: Space, np: Node, tabs: Tab[], show: string, prefer: string, w: number, h: number): Result {
  const fold = !fits(sp.root, w, h);
  if (fold) np.collapsed = true;
  else delete np.collapsed;
  const res = reopened(t, sp, tabs, show, prefer, w, h);
  if (!fold) return res;
  np.collapsed = true;
  t.revealed = t.revealed.filter((id) => id !== np.id);
  res.collapsed = true;
  return res;
}

function reopened(t: Tx, sp: Space, tabs: Tab[], showIn: string, prefer: string, w: number, h: number): Result {
  const res: Result = { space: sp.id };
  for (const tb of tabs) {
    if (tb.kind === "thread") {
      restore(t, sp, tb.thread ?? "", w, h, res);
      const ts = t.st.threads?.[tb.thread ?? ""];
      if (ts?.quick?.fresh) {
        delete ts.quick.fresh;
        ts.quick.open = true;
        res.fresh_quick = tb.thread;
      }
    } else if (tb.kind === "terminal") res.fresh = [...(res.fresh ?? []), tb.id];
  }
  let show = showIn;
  const now = findTab(t.st, show)?.pane;
  if (!now) throw new LayoutError("broken", `reopened tab ${show} went missing`);
  if (prefer && tabIndex(now, prefer) >= 0) show = prefer;
  t.show(sp, now, show, true);
  res.pane = now.id;
  res.tab = show;
  return res;
}

/** paneID: id when nothing open uses it, else a new pane id. */
export function paneID(t: Tx, id: string): string {
  if (!id) return t.newID("p-");
  for (const sp of t.st.spaces) {
    let taken = sp.id === id || (sp.drafts ?? []).some((d) => d.id === id);
    walk(sp.root, (n) => {
      taken = taken || n.id === id || tabIndex(n, id) >= 0;
    });
    if (taken) return t.newID("p-");
  }
  return id;
}

/** rebuild: pane np where b says a pane sat; false when none of its neighbours is left. */
export function rebuild(t: Tx, sp: Space, b: Beside | undefined, np: Node): boolean {
  if (!b || !validEdge(b.edge) || !sp.root) return false;
  const have = paneIds(sp.root);
  const ids = b.neighbours.filter((id) => have.includes(id));
  if (ids.length === 0) return false;
  const saved = cloneNode(sp.root);
  const target = groupRun(lca(sp.root, ids), ids, b.edge, () => t.newID("s-")) as Node;
  try {
    insertBeside(sp, target.id, b.edge, np, b.frac, t.newID("s-"));
  } catch {
    sp.root = saved;
    return false;
  }
  return true;
}

// ---- close_others.go ----

export function closeOtherTabs(t: Tx, o: Op): Result {
  const { sp, pane, tab: keep } = t.tab(str(o, "tab"));
  const res: Result = { space: sp.id, pane: pane.id, tab: keep.id };
  if ((pane.tabs ?? []).length <= 1) return res;
  const [w, h] = viewport(num(o, "w"), num(o, "h"));
  const here = sp.focus === pane.id;
  const active = pane.active;
  const g: Going = { closing: [], keep: keep.id };
  const threads: Tab[] = [];
  for (const tb of pane.tabs ?? []) {
    if (tb.id !== keep.id && tb.kind === "thread") {
      threads.push(tb);
      g.closing.push(tb.thread ?? "");
    }
  }
  for (const tb of threads) {
    const k = putAway(t, sp, tb.thread ?? "", pane.id, w, h, g);
    if (k.length) res.kept = [...(res.kept ?? []), ...k];
  }
  const closing = (pane.tabs ?? []).filter((tb) => tb.id !== keep.id);
  if (o.record === true) recordOthers(sp, pane, keep, closing, active);
  pane.tabs = [keep];
  pane.active = keep.id;
  forget(sp, ...closing.map((tb) => tb.id));
  if (here) focusTab(sp, pane, keep.id);
  res.closed = closing;
  return res;
}

function recordOthers(sp: Space, p: Node, keep: Tab, tabs: Tab[], activeIn: string | undefined): void {
  if (tabs.length === 1) {
    recordTab(sp, p, tabs[0] as Tab);
    return;
  }
  let at = 0;
  for (const tb of p.tabs ?? []) {
    if (tb.id === keep.id) break;
    if (recordable(tb)) at++;
  }
  const active = tabs.some((tb) => tb.id === activeIn) ? activeIn : "";
  const e: Closed = { pane: p.id, tabs: [...tabs] };
  if (at) e.index = at;
  if (active) e.active = active;
  record(sp, e);
}

function places(e: Closed, tabs: Tab[]): { at: number[]; show: number } {
  const at: number[] = [];
  let show = 0;
  tabs.forEach((tb, i) => {
    let o = e.tabs.findIndex((et) => et.id === tb.id);
    if (o < 0) o = i;
    if (o >= (e.index ?? 0)) o++;
    at[i] = o;
    if (tb.id && tb.id === e.active) show = i;
  });
  return { at, show };
}

function reopenTabs(t: Tx, sp: Space, e: Closed, tabs: Tab[], at: number[], show: number, w: number, h: number): Result {
  const out: Result = {};
  let focus = "";
  tabs.forEach((tb, i) => {
    const res = reopenTab(t, sp, { pane: e.pane, tabs: e.tabs, index: at[i] }, tb, w, h);
    if (res.back?.length) out.back = [...(out.back ?? []), ...res.back];
    if (res.placed?.length) out.placed = [...(out.placed ?? []), ...res.placed];
    if (res.fresh?.length) out.fresh = [...(out.fresh ?? []), ...res.fresh];
    if (res.collapsed) out.collapsed = true;
    if (!out.fresh_quick && res.fresh_quick) out.fresh_quick = res.fresh_quick;
    if (i === show) focus = res.tab ?? "";
  });
  const f = findTab(t.st, focus);
  if (!f) throw new LayoutError("broken", `reopened tab ${focus} went missing`);
  t.show(f.sp, f.pane, focus, true);
  out.space = f.sp.id;
  out.pane = f.pane.id;
  out.tab = focus;
  return out;
}
