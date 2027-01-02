/**
 * op.go's ApplyWith and the op registry, with the ops of ops_tree.go, ops_space.go,
 * terminals.go, drafts.go, collapse.go, info.go, swap.go, keep_focus.go and area.go. The
 * other ops live with their Go file's port (place.ts, thread.ts, reopen.ts, modes.ts).
 */
import {
  canTake,
  clampIndex,
  cloneTab,
  detach,
  draftLabel,
  draftOf,
  draftParams,
  draftTab,
  DRAFT_PARAM,
  TEXT_PARAM,
  ATTACHMENTS_PARAM,
  WORKTREE_PARAM,
  WORKTREE_CHOSEN_PARAM,
  PRIMARY_PARAM,
  FILL_PARAMS,
  dropPane,
  emptyComposer,
  fail,
  findDraft,
  findPane,
  findSplit,
  findTab,
  focusedTab,
  focusTab,
  forget,
  holdsThread,
  identify,
  insertBeside,
  isLinked,
  keepOneOpen,
  lastOpen,
  LayoutError,
  needRoom,
  noRoom,
  outerFrac,
  paneIds,
  paneOf,
  panes,
  panesMode,
  parentOf,
  prune,
  q,
  raises,
  refocus,
  removeNode,
  tabIndex,
  threadLike,
  threadState,
  threadTabId,
  tryIdentify,
  unlistDraft,
  validEdge,
  viewport,
  type Conformed,
  type Edge,
  type Node,
  type Op,
  type Options,
  type Quick,
  type Result,
  type Space,
  type State,
  type Tab,
  type ThreadsOpenAs,
} from "./model";
import { conform, newPane, paneFor, refold, singleBeside, surfacePane } from "./modes";
import { bringOut, openedTab, showOpened, tabAnywhere, takeRemembered } from "./opened";
import { hostPane, openSurface, place } from "./place";
import { closeOtherTabs, recordPane, recordTab, reopenClosed } from "./reopen";
import {
  alone,
  archiveThread,
  closeThread,
  closeThreadOp,
  keepPane,
  keepTab,
  keepTabOp,
  keepThread,
  moveThread,
  nextFits,
  openThread,
  paneForNext,
  putAway,
  setClosesWithThread,
  setSnoozed,
  snoozeThread,
  type Going,
} from "./thread";
import { Tx, usedIds, type IdSource } from "./tx";

// ---- reading an op's fields ----

export function str(o: Op, k: string): string {
  const v = o[k];
  return typeof v === "string" ? v : "";
}

export function num(o: Op, k: string): number {
  const v = o[k];
  return typeof v === "number" ? v : 0;
}

export function bool(o: Op, k: string): boolean {
  return o[k] === true;
}

export function strs(o: Op, k: string): string[] {
  const v = o[k];
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

function index(o: Op): number | undefined {
  return typeof o.index === "number" ? o.index : undefined;
}

/** The op's tab, a copy (Go decodes it into a fresh *Tab). */
export function tabArg(o: Op): Tab {
  const raw = o.tab as Partial<Tab> | null | undefined;
  if (!raw || typeof raw !== "object") fail("invalid_argument", "no tab given");
  const tb = cloneTab({ id: "", kind: "", ...raw });
  return tb;
}

/** toOuter: node on an edge of the whole pane area of sp, at frac or its kind's size. */
export function toOuter(t: Tx, sp: Space, node: Node, edge: Edge, frac: number, w: number, h: number): void {
  if (!sp.root) {
    sp.root = node;
    return;
  }
  insertBeside(sp, sp.root.id, edge, node, outerFrac(sp, node, edge, frac, w, h), t.newID("s-"));
}

// ---- ops_tree.go ----

function addTab(t: Tx, o: Op): Result {
  let sp = t.space(str(o, "space"));
  let pane: Node | null = null;
  if (str(o, "pane")) {
    const p = t.pane(str(o, "pane"));
    if (str(o, "space") && p.sp !== sp) fail("invalid_argument", `pane ${str(o, "pane")} is not in space ${sp.id}`);
    sp = p.sp;
    pane = p.pane;
  }
  if (!o.tab || typeof o.tab !== "object") fail("invalid_argument", "no tab given");
  const tb = tabArg(o);
  const same = t.prepare(sp, tb);
  if (isLinked(tb)) keepThread(t, tb.thread);
  const focus = bool(o, "focus");
  if (same) {
    const f = findTab(t.st, same.id) as { sp: Space; pane: Node };
    if (tb.params) same.params = tb.params;
    if (tb.title) same.title = tb.title;
    t.show(f.sp, f.pane, same.id, focus);
    return { space: f.sp.id, pane: f.pane.id, tab: same.id, existing: true };
  }
  const [w, h] = viewport(num(o, "w"), num(o, "h"));
  const pm = panesMode(t.opts.mode) && !threadLike(tb);
  if (pm && pane && holdsThread(pane)) pane = null;
  if (!pane) pane = hostPane(sp, w, h, tb) ?? null;
  else if (!canTake(sp, pane, w, h, [tb])) noRoom();
  if (pm && pane && holdsThread(pane)) {
    const { pane: np, fold } = surfacePane(t, sp, pane, tb, w, h);
    t.show(sp, np, tb.id, focus);
    if (fold) refold(t, np.id);
    const res: Result = { space: sp.id, pane: np.id, tab: tb.id };
    if (fold) res.collapsed = true;
    return res;
  }
  if (!pane) {
    pane = { t: "pane", id: t.newID("p-"), tabs: [tb], active: tb.id };
    sp.root = pane;
  } else {
    let at = tabIndex(pane, pane.active) + 1;
    const i = index(o);
    if (i !== undefined) at = i;
    (pane.tabs ??= []).splice(clampIndex(at, pane.tabs.length), 0, tb);
  }
  t.show(sp, pane, tb.id, focus);
  return { space: sp.id, pane: pane.id, tab: tb.id };
}

function splitPane(t: Tx, o: Op): Result {
  const edge = str(o, "edge");
  if (!validEdge(edge)) fail("invalid_argument", `edge ${q(edge)}`);
  const { sp, pane: target } = t.pane(str(o, "pane"));
  if (!o.tab || typeof o.tab !== "object") fail("invalid_argument", "no tab given");
  const tb = tabArg(o);
  const same = t.prepare(sp, tb);
  if (same) fail("already_exists", `${same.key ?? ""} is already open as ${same.id}`);
  if (isLinked(tb)) keepThread(t, tb.thread);
  const np: Node = { t: "pane", id: t.newID("p-"), tabs: [tb], active: tb.id };
  insertBeside(sp, target.id, edge, np, num(o, "frac"), t.newID("s-"));
  needRoom(sp, num(o, "w"), num(o, "h"));
  t.show(sp, np, tb.id, bool(o, "focus"));
  return { space: sp.id, pane: np.id, tab: tb.id };
}

export function moveTab(t: Tx, oIn: Op): Result {
  let o = oIn;
  bringOut(t, str(o, "tab"));
  const { sp: from, pane: src, tab: tb } = t.tab(str(o, "tab"));
  if (str(o, "edge") && !validEdge(str(o, "edge"))) fail("invalid_argument", `edge ${q(str(o, "edge"))}`);
  let to = from;
  if (str(o, "space")) to = t.space(str(o, "space"));
  let target: Node | null = null;
  if (str(o, "pane")) {
    const p = t.pane(str(o, "pane"));
    if (str(o, "space") && p.sp !== to) fail("invalid_argument", `pane ${str(o, "pane")} is not in space ${to.id}`);
    to = p.sp;
    target = p.pane;
  }
  if (to !== from) {
    if (tb.kind === "thread") fail("failed_precondition", `thread tab ${tb.id}: a thread moves to another space with its linked tabs`);
    const k = tryIdentify(tb);
    const same = k ? t.sameTab(to, k.kind, tb.key ?? "", tb.id) : null;
    if (same) fail("already_exists", `${tb.key ?? ""} is already open in space ${to.id} as ${same.id}`);
  }
  const wasFocused = focusedTab(from) === tb.id;
  const [w, h] = viewport(num(o, "w"), num(o, "h"));
  let raised = false;
  if (panesMode(t.opts.mode) && threadLike(tb) && target && !str(o, "edge") && target !== src && !holdsThread(target)) {
    o = { ...o, edge: "left" };
    delete o.index;
  }
  const edge = str(o, "edge") as Edge | "";
  const i = index(o);
  if (target && edge) {
    if (target === src && (src.tabs ?? []).length === 1) {
      keepTab(tb);
      focusTab(to, src, tb.id);
      return { space: to.id, pane: src.id, tab: tb.id };
    }
    detach(from, src, tb.id);
    const np: Node = { t: "pane", id: t.newID("p-"), tabs: [tb], active: tb.id };
    insertBeside(to, target.id, edge, np, num(o, "frac"), t.newID("s-"));
    target = np;
  } else if (target) {
    let at = (target.tabs ?? []).length;
    if (i !== undefined) at = i;
    if (target === src) {
      const k = tabIndex(src, tb.id);
      if (k < at) at--;
      const tabs = src.tabs ?? [];
      tabs.splice(k, 1);
      tabs.splice(clampIndex(at, tabs.length), 0, tb);
    } else {
      raised = !target.collapsed && raises(target, [tb]);
      detach(from, src, tb.id);
      (target.tabs ??= []).splice(clampIndex(at, target.tabs.length), 0, tb);
    }
  } else if (edge) {
    detach(from, src, tb.id);
    target = { t: "pane", id: t.newID("p-"), tabs: [tb], active: tb.id };
    toOuter(t, to, target, edge, num(o, "frac"), num(o, "w"), num(o, "h"));
  } else {
    if (to === from) fail("invalid_argument", "move_tab needs a pane, an edge or another space");
    detach(from, src, tb.id);
    target = hostPane(to, w, h, tb) ?? null;
    if (target) raised = !target.collapsed && raises(target, [tb]);
    if (!target) {
      target = { t: "pane", id: t.newID("p-"), tabs: [tb] };
      to.root = target;
    } else (target.tabs ??= []).splice(tabIndex(target, target.active) + 1, 0, tb);
  }
  if (edge || raised) needRoom(to, w, h);
  if (to !== from) {
    forget(from, tb.id);
    if (wasFocused) refocus(from);
  }
  keepTab(tb);
  t.focusTab(to, target, tb.id);
  return { space: to.id, pane: target.id, tab: tb.id };
}

function movePane(t: Tx, o: Op): Result {
  const { sp: from, pane } = t.pane(str(o, "pane"));
  if (str(o, "space")) {
    if (str(o, "target") || str(o, "edge")) fail("invalid_argument", "move_pane takes a space or a target and edge, not both");
    return movePaneToSpace(t, o, from, pane);
  }
  const edge = str(o, "edge");
  if (!validEdge(edge)) fail("invalid_argument", `edge ${q(edge)}`);
  if (!str(o, "target")) {
    removeNode(from, pane.id);
    toOuter(t, from, pane, edge, num(o, "frac"), num(o, "w"), num(o, "h"));
  } else {
    const { sp: tsp, pane: target } = t.pane(str(o, "target"));
    if (tsp !== from || target === pane) fail("invalid_argument", `pane ${pane.id} cannot move beside ${target.id}`);
    removeNode(from, pane.id);
    insertBeside(from, target.id, edge, pane, num(o, "frac"), t.newID("s-"));
  }
  needRoom(from, num(o, "w"), num(o, "h"));
  keepPane(pane);
  focusTab(from, pane, pane.active);
  return { space: from.id, pane: pane.id, tab: pane.active };
}

function movePaneToSpace(t: Tx, o: Op, from: Space, pane: Node): Result {
  const to = t.space(str(o, "space"));
  if (to === from) fail("invalid_argument", `pane ${pane.id} is already in space ${to.id}`);
  const ids: string[] = [];
  const threads: string[] = [];
  for (const tb of pane.tabs ?? []) {
    if (tb.kind === "thread") threads.push(tb.thread ?? "");
    const k = tryIdentify(tb);
    const same = k ? t.sameTab(to, k.kind, tb.key ?? "", tb.id) : null;
    if (same) fail("already_exists", `${tb.key ?? ""} is already open in space ${to.id} as ${same.id}`);
    ids.push(tb.id);
  }
  keepPane(pane);
  let wasFocused = from.focus === pane.id;
  dropPane(from, pane.id);
  forget(from, ...ids);
  const follow: Tab[] = [];
  for (const th of threads) {
    if (t.spaceOf(th) !== from.id) continue;
    for (const p of panes(from.root)) {
      for (const tb of [...(p.tabs ?? [])]) {
        if (isLinked(tb) && tb.thread === th) {
          wasFocused = wasFocused || focusedTab(from) === tb.id;
          detach(from, p, tb.id);
          forget(from, tb.id);
          follow.push(tb);
        }
      }
    }
    if (t.spaceOf(th) !== to.id) {
      t.st.threads ??= {};
      (t.st.threads[th] ??= { space: to.id }).space = to.id;
    }
  }
  if (wasFocused) refocus(from);
  const [w, h] = viewport(num(o, "w"), num(o, "h"));
  if (!to.root) to.root = pane;
  else insertBeside(to, to.focus ?? "", "right", pane, 0.5, t.newID("s-"));
  needRoom(to, w, h);
  focusTab(to, pane, pane.active);
  const res: Result = { space: to.id, pane: pane.id, tab: pane.active };
  for (const tb of follow) {
    const k = tryIdentify(tb);
    if (k && t.sameTab(to, k.kind, tb.key ?? "", tb.id)) {
      res.closed = [...(res.closed ?? []), tb];
      continue;
    }
    const r = place(t, to, null, tb, false, w, h);
    res.placed = [...(res.placed ?? []), r.tab ?? ""];
  }
  focusTab(to, pane, pane.active);
  return res;
}

function mergePane(t: Tx, o: Op): Result {
  const { sp, pane } = t.pane(str(o, "pane"));
  const { sp: tsp, pane: target } = t.pane(str(o, "target"));
  if (tsp !== sp || target === pane) fail("invalid_argument", `pane ${pane.id} cannot merge into ${target.id}`);
  const raised = !target.collapsed && raises(target, pane.tabs ?? []);
  keepPane(pane);
  removeNode(sp, pane.id);
  const tabs = (target.tabs ??= []);
  let at = tabs.length;
  const i = index(o);
  if (i !== undefined) at = clampIndex(i, tabs.length);
  tabs.splice(at, 0, ...(pane.tabs ?? []));
  if (raised) needRoom(sp, num(o, "w"), num(o, "h"));
  t.focusTab(sp, target, pane.active);
  return { space: sp.id, pane: target.id, tab: pane.active };
}

function swapPane(t: Tx, o: Op): Result {
  const { sp, pane: a } = t.pane(str(o, "pane"));
  const { sp: tsp, pane: b } = t.pane(str(o, "target"));
  if (tsp !== sp || a === b) fail("invalid_argument", `pane ${a.id} cannot swap with ${b.id}`);
  const pa = parentOf(sp.root, a.id);
  const pb = parentOf(sp.root, b.id);
  if (pa.par?.kids && pb.par?.kids) {
    pa.par.kids[pa.idx] = b;
    pb.par.kids[pb.idx] = a;
  }
  keepPane(a);
  keepPane(b);
  return { space: sp.id, pane: a.id };
}

function closeTab(t: Tx, o: Op): Result {
  const held = openedTab(t.st, str(o, "tab"));
  if (held) {
    takeRemembered(t.st, held.id);
    return { space: t.spaceOf(held.thread), closed: [held] };
  }
  const { sp, pane, tab: tb } = t.tab(str(o, "tab"));
  if (bool(o, "record")) recordTab(sp, pane, tb);
  const wasFocused = focusedTab(sp) === tb.id;
  detach(sp, pane, tb.id);
  forget(sp, tb.id);
  if (wasFocused) refocus(sp);
  return { space: sp.id, closed: [tb] };
}

function closePane(t: Tx, o: Op): Result {
  const paneArg = str(o, "pane");
  const { sp, pane: p0 } = t.pane(paneArg);
  const res: Result = { space: sp.id };
  const [w, h] = viewport(num(o, "w"), num(o, "h"));
  const active = p0.active;
  const threads: Tab[] = [];
  const g: Going = { closing: [] };
  for (const tb of p0.tabs ?? []) {
    if (tb.kind === "thread") {
      threads.push(tb);
      g.closing.push(tb.thread ?? "");
    }
  }
  const nextArg = str(o, "next");
  const next = threads.length > 0 && nextFits(t, sp, g.closing, nextArg);
  if (next) g.opening = nextArg;
  for (const tb of threads) {
    const k = putAway(t, sp, tb.thread ?? "", p0.id, w, h, g);
    if (k.length) res.kept = [...(res.kept ?? []), ...k];
  }
  if (bool(o, "record")) recordPane(sp, p0, active);
  if (next) {
    const closed = paneForNext(t, sp, p0, nextArg, w, h, res);
    res.closed = [...threads, ...closed.filter((c) => !threads.includes(c))];
    return res;
  }
  for (const tb of threads) {
    const p = findTab(t.st, tb.id)?.pane as Node;
    const wasFocused = focusedTab(sp) === tb.id;
    detach(sp, p, tb.id);
    forget(sp, tb.id);
    if (wasFocused) refocus(sp);
    res.closed = [...(res.closed ?? []), tb];
  }
  const pane = findPane(t.st, paneArg)?.pane;
  if (!pane) return res;
  const wasFocused = sp.focus === pane.id;
  const ids = (pane.tabs ?? []).map((tb) => tb.id);
  dropPane(sp, pane.id);
  forget(sp, ...ids);
  if (wasFocused) refocus(sp);
  if ((pane.tabs ?? []).length) res.closed = [...(res.closed ?? []), ...(pane.tabs ?? [])];
  return res;
}

function setSizes(t: Tx, o: Op): Result {
  const id = str(o, "split");
  const f = findSplit(t.st, id);
  if (!f) fail("not_found", `split ${q(id)}`);
  const sizes = Array.isArray(o.sizes) ? (o.sizes as number[]) : [];
  const kids = f.split.kids ?? [];
  if (sizes.length !== kids.length) fail("invalid_argument", `split ${f.split.id} has ${String(kids.length)} children, got ${String(sizes.length)} sizes`);
  let tot = 0;
  for (const s of sizes) {
    if (!(s > 0) || !Number.isFinite(s)) fail("invalid_argument", `size ${String(s)}`);
    tot += s;
  }
  if (!Number.isFinite(tot)) fail("invalid_argument", "sizes too large");
  f.split.sizes = sizes.map((s) => s / tot);
  return { space: f.sp.id };
}

function focusTabOp(t: Tx, o: Op): Result {
  const held = openedTab(t.st, str(o, "tab"));
  // In front once its thread is on screen.
  if (held && t.opts.keep_focus) return { space: t.spaceOf(held.thread), tab: held.id };
  bringOut(t, str(o, "tab"));
  const { sp, pane, tab } = t.tab(str(o, "tab"));
  t.focusTab(sp, pane, tab.id);
  t.st.current_space = sp.id;
  return { space: sp.id, pane: pane.id, tab: tab.id };
}

function focusPane(t: Tx, o: Op): Result {
  const { sp, pane } = t.pane(str(o, "pane"));
  focusTab(sp, pane, pane.active);
  t.st.current_space = sp.id;
  return { space: sp.id, pane: pane.id, tab: pane.active };
}

function setTabParams(t: Tx, o: Op): Result {
  const { sp, pane, tab: tb } = t.tab(str(o, "tab"));
  const next = cloneTab(tb);
  const params = (o.params ?? undefined) as Record<string, string> | undefined;
  next.params = params ? { ...params } : undefined;
  const id = draftOf(tb);
  const want = params?.[DRAFT_PARAM] ?? "";
  if (tb.kind === "compose" && want !== id) {
    if (want !== "" || id === "") fail("invalid_argument", "a composer's draft changes only through the draft ops");
    next.params = { ...(params ?? {}), [DRAFT_PARAM]: id };
  }
  if (typeof o.title === "string") next.title = o.title;
  if (!next.params || Object.keys(next.params).length === 0) delete next.params;
  if (!next.title) delete next.title;
  const { kind, key } = identify(next);
  const same = t.sameTab(sp, kind, key, tb.id);
  if (same) fail("already_exists", `${key} is already open as ${same.id}`);
  next.key = key;
  for (const k of Object.keys(tb)) Reflect.deleteProperty(tb, k);
  Object.assign(tb, next);
  return { space: sp.id, pane: pane.id, tab: tb.id };
}

function renameTab(t: Tx, o: Op): Result {
  const { res, tab: tb } = tabAnywhere(t, str(o, "tab"));
  const k = tryIdentify(tb);
  if (!k?.kind.renameable) fail("failed_precondition", `a ${tb.kind} tab takes no name`);
  const name = str(o, "name").trim();
  if (name) tb.name = name;
  else delete tb.name;
  return res;
}

// ---- ops_space.go ----

function newSpace(t: Tx, o: Op): Result {
  let name = str(o, "name").trim();
  if (!name) name = freeSpaceName(t.st);
  const sp: Space = { id: t.newID("sp-"), name, root: null };
  t.st.spaces.push(sp);
  if (bool(o, "switch")) t.st.current_space = sp.id;
  return { space: sp.id };
}

export function freeSpaceName(st: State): string {
  for (let n = st.spaces.length + 1; ; n++) {
    const name = `Space ${String(n)}`;
    if (!st.spaces.some((sp) => sp.name === name)) return name;
  }
}

function renameSpace(t: Tx, o: Op): Result {
  const sp = t.spaceByID(str(o, "space"));
  const name = str(o, "name").trim();
  if (!name) fail("invalid_argument", "a space needs a name");
  sp.name = name;
  return { space: sp.id };
}

function removeSpace(t: Tx, o: Op): Result {
  const sp = t.spaceByID(str(o, "space"));
  if (t.st.spaces.length < 2) fail("failed_precondition", "the last space cannot be removed");
  const i = t.st.spaces.indexOf(sp);
  let to = str(o, "to");
  if (!to) to = (i > 0 ? t.st.spaces[i - 1] : t.st.spaces[1])?.id ?? "";
  if (to === sp.id) fail("invalid_argument", `space ${sp.id} cannot move its threads to itself`);
  const target = t.spaceByID(to);
  const all: Tab[] = [];
  const threads: string[] = [];
  for (const p of panes(sp.root))
    for (const tb of p.tabs ?? []) {
      all.push(tb);
      if ((tb.kind === "thread" || isLinked(tb)) && !threads.includes(tb.thread ?? "")) threads.push(tb.thread ?? "");
    }
  const [w, h] = viewport(num(o, "w"), num(o, "h"));
  const kept = new Set<Tab>();
  for (const th of threads) {
    let k: Tab[] = [];
    const id = threadTabId(t.st, th);
    if (id && findTab(t.st, id)?.sp === sp) k = closeThread(t, th, id, w, h, false).kept ?? [];
    k = [...k, ...putAway(t, sp, th, "", w, h, alone(th))];
    for (const tb of k) kept.add(tb);
  }
  const res: Result = {};
  for (const tb of all) {
    if (kept.has(tb)) res.kept = [...(res.kept ?? []), tb];
    else res.closed = [...(res.closed ?? []), tb];
  }
  if ((sp.drafts ?? []).length > 0) target.drafts = [...(sp.drafts ?? []), ...(target.drafts ?? [])];
  for (const ts of Object.values(t.st.threads ?? {})) {
    if (ts.space === sp.id) {
      ts.space = to;
      delete ts.last;
    }
  }
  if (t.st.default_space === sp.id) t.st.default_space = to;
  if (t.st.current_space === sp.id) t.st.current_space = to;
  t.st.spaces.splice(i, 1);
  res.space = to;
  return res;
}

function reorderSpaces(t: Tx, o: Op): Result {
  const order = strs(o, "order");
  if (order.length !== t.st.spaces.length) fail("invalid_argument", `order names ${String(order.length)} spaces of ${String(t.st.spaces.length)}`);
  const next: Space[] = [];
  for (const id of order) {
    const sp = t.st.spaces.find((s) => s.id === id);
    if (!sp || next.includes(sp)) fail("invalid_argument", `order names ${q(id)} twice or not at all`);
    next.push(sp);
  }
  t.st.spaces = next;
  return {};
}

function switchSpace(t: Tx, o: Op): Result {
  const sp = t.spaceByID(str(o, "space"));
  t.st.current_space = sp.id;
  return { space: sp.id };
}

// ---- collapse.go, info.go ----

function setCollapsed(t: Tx, o: Op): Result {
  const { sp, pane: p } = t.pane(str(o, "pane"));
  if (o.collapsed !== true) {
    delete p.collapsed;
    focusTab(sp, p, p.active);
    t.st.current_space = sp.id;
    return { space: sp.id, pane: p.id, tab: p.active };
  }
  if (p.collapsed) return { space: sp.id, pane: p.id };
  if (lastOpen(sp, p.id)) fail("failed_precondition", `pane ${p.id} is the last open pane of its space`);
  p.collapsed = true;
  if (sp.focus === p.id) refocus(sp);
  return { space: sp.id, pane: p.id };
}

function setInfo(t: Tx, o: Op): Result {
  const thread = str(o, "thread");
  if (!thread) fail("invalid_argument", "no thread given");
  threadState(t.st, thread).info = o.open === true;
  return {};
}

// ---- terminals.go ----

export const TERMINAL_PARAM = "terminal";
export const RAN_PARAM = "ran";

function setQuick(t: Tx, o: Op): Result {
  const thread = str(o, "thread");
  if (!thread) fail("invalid_argument", "no thread given");
  const height = num(o, "height");
  if (height < 0 || Number.isNaN(height) || !Number.isFinite(height) || height > 1e6) fail("invalid_argument", `quick terminal height ${String(height)}`);
  const open = bool(o, "open");
  if (!t.st.threads?.[thread] && !open && height === 0) return {};
  const ts = threadState(t.st, thread);
  if (open) keepThread(t, thread);
  const qk: Quick = { open };
  if (ts.quick) {
    if (ts.quick.height) qk.height = ts.quick.height;
    if (!bool(o, "forget_ran") && ts.quick.ran) qk.ran = ts.quick.ran;
  }
  if (height > 0) qk.height = height;
  if (str(o, "ran")) qk.ran = str(o, "ran");
  if (!qk.open && !qk.height && !qk.ran) delete ts.quick;
  else ts.quick = qk;
  prune(t.st, thread);
  return {};
}

function isTerminalOf(tb: Tab | undefined, id: string): boolean {
  return !!tb && tb.kind === "terminal" && tb.params?.[TERMINAL_PARAM] === id;
}

function findTerminalTab(st: State, id: string): { sp: Space; pane: Node; tab: Tab } | null {
  for (const sp of st.spaces) for (const p of panes(sp.root)) for (const tb of p.tabs ?? []) if (isTerminalOf(tb, id)) return { sp, pane: p, tab: tb };
  return null;
}

function replaceTerminal(t: Tx, o: Op): Result {
  const old = str(o, "old");
  const nu = str(o, "new");
  if (!old || !nu) fail("invalid_argument", "replace_terminal needs old and new");
  if (old === nu) return {};
  const have = findTerminalTab(t.st, nu);
  if (have) fail("already_exists", `terminal ${nu} already has tab ${have.tab.id}`);
  const ran = str(o, "ran");
  const retarget = (tb: Tab): void => {
    tb.params = { ...(tb.params ?? {}), [TERMINAL_PARAM]: nu };
    if (ran) tb.params[RAN_PARAM] = ran;
    const k = tryIdentify(tb);
    if (k) tb.key = k.key;
    else delete tb.key;
  };
  let res: Result = {};
  const f = findTerminalTab(t.st, old);
  if (f) {
    retarget(f.tab);
    res = { space: f.sp.id, pane: f.pane.id, tab: f.tab.id };
  }
  for (const ts of Object.values(t.st.threads ?? {})) {
    for (const rt of ts.remembered?.tabs ?? []) {
      if (!rt.fresh && isTerminalOf(rt.tab, old)) {
        rt.tab = cloneTab(rt.tab);
        retarget(rt.tab);
      }
    }
  }
  return res;
}

function dropTerminal(t: Tx, o: Op): Result {
  const id = str(o, "terminal");
  if (!id) fail("invalid_argument", "no terminal given");
  let res: Result = {};
  const f = findTerminalTab(t.st, id);
  if (f) {
    const wasFocused = focusedTab(f.sp) === f.tab.id;
    detach(f.sp, f.pane, f.tab.id);
    forget(f.sp, f.tab.id);
    if (wasFocused) refocus(f.sp);
    res = { space: f.sp.id, closed: [f.tab] };
  }
  for (const [th, ts] of Object.entries(t.st.threads ?? {})) {
    if (!ts.remembered) continue;
    ts.remembered.tabs = ts.remembered.tabs.filter((rt) => !(!rt.fresh && isTerminalOf(rt.tab, id)));
    if (ts.remembered.tabs.length === 0) {
      delete ts.remembered;
      prune(t.st, th);
    }
  }
  if (t.st.threads && Object.keys(t.st.threads).length === 0) delete t.st.threads;
  return res;
}

/** Holds: the layout holds terminal id (an open tab, or a remembered one still running). */
export function holds(st: State, id: string): boolean {
  if (findTerminalTab(st, id)) return true;
  return Object.values(st.threads ?? {}).some((ts) => (ts.remembered?.tabs ?? []).some((rt) => !rt.fresh && isTerminalOf(rt.tab, id)));
}

// ---- drafts.go ----

function newThread(t: Tx, o: Op): Result {
  const params = (o.params ?? undefined) as Record<string, string> | undefined;
  if (params?.[DRAFT_PARAM]) fail("invalid_argument", "new_thread opens the empty composer; a draft opens with open_draft");
  if (FILL_PARAMS.some((k) => params?.[k])) fail("invalid_argument", "new_thread's text, attachments and worktree are fields of their own, not params");
  if (str(o, "beside") && (o.index !== undefined || str(o, "edge"))) fail("invalid_argument", "beside is a place of its own: no index or edge");
  let res: Result;
  if (str(o, "beside")) res = newThreadBeside(t, o, params);
  else {
    // Params given, empty too (the composer of no project), replace the composer's.
    const tab: Tab = { id: "", kind: "compose" };
    if (params) tab.params = { ...params };
    const op: Op = { op: "open_surface", space: str(o, "space"), pane: str(o, "pane"), tab, focus: bool(o, "focus"), edge: str(o, "edge"), frac: num(o, "frac"), w: num(o, "w"), h: num(o, "h") };
    if (o.index !== undefined) op.index = o.index;
    res = openSurface(t, op);
  }
  const worktree = str(o, "worktree");
  const fill = {
    [TEXT_PARAM]: str(o, "text"), [ATTACHMENTS_PARAM]: str(o, "attachments"),
    [WORKTREE_PARAM]: worktree, [WORKTREE_CHOSEN_PARAM]: worktree && bool(o, "worktreeChosen") ? "true" : "",
    [PRIMARY_PARAM]: str(o, "primary"),
  };
  if (!Object.values(fill).some(Boolean)) return res;
  const tb = findTab(t.st, res.tab ?? "")?.tab ?? fail("not_found", `the composer ${res.tab ?? ""} it opened is gone`);
  tb.params = { ...(tb.params ?? {}) };
  for (const [k, v] of Object.entries(fill)) if (v) tb.params[k] = v;
  return res;
}

function newThreadBeside(t: Tx, o: Op, params: Record<string, string> | undefined): Result {
  if (str(o, "pane")) fail("invalid_argument", "beside is a place of its own: no pane");
  if (t.opts.mode === "single") singleBeside();
  const beside = str(o, "beside");
  let sp: Space;
  let anchor: Node;
  const fp = findPane(t.st, beside);
  if (fp) {
    if (str(o, "space") && fp.sp.id !== str(o, "space")) fail("invalid_argument", `pane ${fp.pane.id} is not in space ${str(o, "space")}`);
    sp = fp.sp;
    anchor = fp.pane;
  } else {
    sp = t.space(str(o, "space"));
    anchor = paneFor(t, sp, beside);
  }
  let tb: Tab = { id: "", kind: "compose" };
  if (params) tb.params = { ...params };
  const same = t.prepare(sp, tb);
  const focus = bool(o, "focus");
  if (same) {
    if (tb.params) same.params = tb.params;
    const from = findTab(t.st, same.id)?.pane as Node;
    if (from === anchor) {
      t.show(sp, anchor, same.id, focus);
      return { space: sp.id, pane: anchor.id, tab: same.id, existing: true, rule: "1" };
    }
    detach(sp, from, same.id);
    tb = same;
  }
  const [w, h] = viewport(num(o, "w"), num(o, "h"));
  const { pane: np, fold } = newPane(t, sp, anchor, "right", 0, tb, "", w, h);
  t.show(sp, np, tb.id, focus);
  if (fold) refold(t, np.id);
  const res: Result = { space: sp.id, pane: np.id, tab: tb.id, rule: "edge" };
  if (fold) res.collapsed = true;
  return res;
}

function startDraft(t: Tx, o: Op): Result {
  const { sp, pane, tab: tb } = t.tab(str(o, "tab"));
  if (tb.kind !== "compose") fail("invalid_argument", `tab ${tb.id} is a ${tb.kind} tab, not a composer`);
  const have = draftOf(tb);
  if (have) fail("failed_precondition", `composer ${tb.id} is already draft ${have}`);
  const raw = str(o, "draft");
  let id = raw.trim();
  if (raw === "") id = t.newID("d-");
  else if (id !== raw) fail("invalid_argument", `draft id ${q(raw)} has spaces around it`);
  else if (usedIds(t.st).has(id)) fail("already_exists", `draft id ${q(id)}`);
  const params = { ...(tb.params ?? {}), [DRAFT_PARAM]: id };
  for (const k of FILL_PARAMS) Reflect.deleteProperty(params, k); // the draft has them now
  tb.params = params;
  tb.key = identify(tb).key;
  const d: { id: string; label?: string; params?: Record<string, string> } = { id };
  const label = draftLabel(str(o, "label"));
  if (label) d.label = label;
  const dp = draftParams(params);
  if (dp) d.params = dp;
  sp.drafts = [d, ...(sp.drafts ?? [])];
  return { space: sp.id, pane: pane.id, tab: tb.id, draft: id };
}

function draftArg(t: Tx, o: Op): { sp: Space; draft: { id: string; label?: string; params?: Record<string, string> } } {
  const id = str(o, "draft");
  if (!id) fail("invalid_argument", "no draft given");
  return findDraft(t.st, id) ?? fail("not_found", `draft ${q(id)}`);
}

function labelDraft(t: Tx, o: Op): Result {
  const { sp, draft: d } = draftArg(t, o);
  const label = draftLabel(str(o, "label"));
  if (label) d.label = label;
  else delete d.label;
  const res: Result = { space: sp.id, draft: d.id };
  const f = draftTab(t.st, d.id);
  if (f) {
    res.pane = f.pane.id;
    res.tab = f.tab.id;
  }
  return res;
}

function clearDraft(t: Tx, o: Op): Result {
  const { sp, draft: d } = draftArg(t, o);
  unlistDraft(t.st, d.id);
  const res: Result = { space: sp.id, draft: d.id };
  const f = draftTab(t.st, d.id);
  if (!f) return res;
  let p = f.pane;
  const tb = f.tab;
  const ec = emptyComposer(sp);
  if (ec) {
    if (focusedTab(sp) !== tb.id) {
      detach(sp, p, tb.id);
      forget(sp, tb.id);
      res.closed = [tb];
      res.pane = ec.pane.id;
      res.tab = ec.tab.id;
      return res;
    }
    detach(sp, ec.pane, ec.tab.id);
    forget(sp, ec.tab.id);
    res.closed = [ec.tab];
    p = findTab(t.st, tb.id)?.pane as Node;
  }
  const dp = draftParams(tb.params);
  if (dp) tb.params = dp;
  else delete tb.params;
  tb.key = "compose";
  res.pane = p.id;
  res.tab = tb.id;
  return res;
}

function discardDraft(t: Tx, o: Op): Result {
  const { sp, draft: d } = draftArg(t, o);
  unlistDraft(t.st, d.id);
  const res: Result = { space: sp.id, draft: d.id };
  const f = draftTab(t.st, d.id);
  if (f) {
    const wasFocused = focusedTab(sp) === f.tab.id;
    detach(sp, f.pane, f.tab.id);
    forget(sp, f.tab.id);
    if (wasFocused) refocus(sp);
    res.closed = [f.tab];
  }
  return res;
}

function openDraft(t: Tx, o: Op): Result {
  const { sp, draft: d } = draftArg(t, o);
  const params = { ...(d.params ?? {}), [DRAFT_PARAM]: d.id };
  const [w, h] = viewport(num(o, "w"), num(o, "h"));
  const res = place(t, sp, null, { id: "", kind: "compose", params }, bool(o, "focus"), w, h);
  res.draft = d.id;
  return res;
}

// ---- modes.go's conform op ----

function conformOp(t: Tx, o: Op): Result {
  const w = num(o, "w");
  const h = num(o, "h");
  if (w > 0 && h > 0 && !((t.opts.w ?? 0) > 0 && (t.opts.h ?? 0) > 0)) {
    t.opts.w = w;
    t.opts.h = h;
  }
  return {};
}

// ---- the registry ----

type Apply = (t: Tx, o: Op) => Result;

let registry: Record<string, Apply> | null = null;

/** Built on first use: the op files import each other, so nothing reads them at load. */
function ops(): Record<string, Apply> {
  registry ??= {
    add_tab: addTab,
    split_pane: splitPane,
    move_tab: moveTab,
    move_pane: movePane,
    merge_pane: mergePane,
    swap_pane: swapPane,
    close_tab: closeTab,
    close_pane: closePane,
    set_sizes: setSizes,
    focus_tab: focusTabOp,
    focus_pane: focusPane,
    set_tab_params: setTabParams,
    rename_tab: renameTab,
    new_space: newSpace,
    rename_space: renameSpace,
    remove_space: removeSpace,
    reorder_spaces: reorderSpaces,
    switch_space: switchSpace,
    set_collapsed: setCollapsed,
    set_info: setInfo,
    set_quick: setQuick,
    replace_terminal: replaceTerminal,
    drop_terminal: dropTerminal,
    new_thread: newThread,
    start_draft: startDraft,
    label_draft: labelDraft,
    clear_draft: clearDraft,
    discard_draft: discardDraft,
    open_draft: openDraft,
    conform: conformOp,
    open_surface: openSurface,
    open_thread: openThread,
    close_thread: closeThreadOp,
    move_thread: moveThread,
    archive_thread: archiveThread,
    snooze_thread: snoozeThread,
    keep_tab: keepTabOp,
    set_snoozed: setSnoozed,
    set_closes_with_thread: setClosesWithThread,
    reopen_closed: reopenClosed,
    close_other_tabs: closeOtherTabs,
  };
  return registry;
}

/** OpNames: every op the layout knows, sorted. */
export function opNames(): string[] {
  return Object.keys(ops()).sort();
}

/** area.go: the ops that lay panes out in a W x H pane area (WithArea gives them the store's). */
export const MEASURED_OPS = [
  "open_surface",
  "open_thread",
  "close_thread",
  "move_thread",
  "snooze_thread",
  "close_pane",
  "move_tab",
  "move_pane",
  "remove_space",
  "reopen_closed",
  "add_tab",
  "split_pane",
  "merge_pane",
  "open_draft",
  "new_thread",
  "close_other_tabs",
  "set_snoozed",
  "conform",
];

/** WithArea: op with the pane area w x h when it is measured and names none of its own. */
export function withArea(o: Op, w: number, h: number): Op {
  if (!MEASURED_OPS.includes(o.op)) return o;
  if (num(o, "w") > 0 && num(o, "h") > 0) return o;
  return { ...o, w, h };
}

// ---- swap.go ----

interface FocusPoint {
  space: string;
  tab: string;
  thread: string;
}

function focusedThreadTab(st: State): FocusPoint {
  const sp = st.spaces.find((s) => s.id === st.current_space);
  if (!sp) return { space: "", tab: "", thread: "" };
  const fp: FocusPoint = { space: sp.id, tab: "", thread: "" };
  for (const p of panes(sp.root)) {
    if (p.id !== sp.focus) continue;
    fp.tab = p.active ?? "";
    const tb = (p.tabs ?? []).find((x) => x.id === p.active);
    if (tb?.kind === "thread") fp.thread = tb.thread ?? "";
  }
  return fp;
}

function smartSwap(st: State, spaceID: string, thread: string): string[] {
  const sp = st.spaces.find((s) => s.id === spaceID);
  if (!sp) return [];
  const swapped: string[] = [];
  for (const p of panes(sp.root)) {
    const act = (p.tabs ?? []).find((x) => x.id === p.active);
    if (!act || !isLinked(act) || act.thread === thread) continue;
    const mine = (p.tabs ?? []).filter((tb) => isLinked(tb) && tb.thread === thread && tb.kind === act.kind);
    if (mine.length === 0) continue;
    const pick = pickLast(st, sp, thread, act.kind, mine);
    const ts = threadState(st, act.thread ?? "");
    ts.last = { ...(ts.last ?? {}), [act.kind]: act.id };
    p.active = pick.id;
    swapped.push(p.id);
  }
  return swapped;
}

function pickLast(st: State, sp: Space, thread: string, kind: string, tabs: Tab[]): Tab {
  const id = st.threads?.[thread]?.last?.[kind];
  const byLast = id ? tabs.find((tb) => tb.id === id) : undefined;
  if (byLast) return byLast;
  for (const m of sp.mru ?? []) {
    const tb = tabs.find((x) => x.id === m);
    if (tb) return tb;
  }
  return tabs[0] as Tab;
}

// ---- keep_focus.go ----

function keepFocus(before: State, after: State): void {
  if (after.spaces.some((s) => s.id === before.current_space)) after.current_space = before.current_space;
  for (const sp of after.spaces) {
    const old = before.spaces.find((s) => s.id === sp.id);
    if (!old) continue;
    const ft = focusedTab(old);
    const p = paneOf(sp, ft);
    if (p) {
      sp.focus = p.id;
      p.active = ft;
    } else if (paneIds(sp.root).includes(old.focus ?? "")) sp.focus = old.focus;
    const open = new Set(panes(sp.root).flatMap((x) => (x.tabs ?? []).map((tb) => tb.id)));
    sp.mru = (old.mru ?? []).filter((id) => open.has(id));
    if (sp.mru.length === 0) delete sp.mru;
  }
}

function keepCollapsed(st: State, revealed: string[]): void {
  for (const id of revealed) {
    const f = findPane(st, id);
    if (f) {
      f.pane.collapsed = true;
      keepOneOpen(f.sp);
    }
  }
}

// ---- op.go ApplyWith ----

/**
 * ApplyWith: op on a copy of st. On success the new state (in normal form) and the op's
 * result; on a refusal a LayoutError named for the op ("layout <op>: ..."), st untouched.
 */
export function applyWith(st: State, o: Op, ids: IdSource, opts: Options = {}): { state: State; result: Result } {
  const f = ops()[o.op];
  if (!f) throw new LayoutError("invalid_argument", `unknown op ${q(o.op)}`);
  const t = new Tx(structuredClone(st), ids, { ...opts });
  const before = focusedThreadTab(t.st);
  let res: Result;
  try {
    res = f(t, o);
    if (panesMode(t.opts.mode)) {
      t.finish();
      conform(t, res);
    }
    t.finish();
  } catch (err) {
    if (err instanceof LayoutError) {
      err.op = o.op;
      throw err;
    }
    throw err;
  }
  if (opts.keep_focus) {
    keepFocus(st, t.st);
    keepCollapsed(t.st, t.revealed);
  }
  const swap = !opts.no_smart_swap || panesMode(opts.mode);
  const after = focusedThreadTab(t.st);
  if (swap && after.thread && (after.space !== before.space || after.tab !== before.tab || after.thread !== before.thread)) {
    const s = smartSwap(t.st, after.space, after.thread);
    if (s.length) res.swapped = s;
  }
  showOpened(t, res);
  return { state: t.st, result: res };
}

/** ConformPreview: what switching st to mode would close and move, in a w x h pane area. */
export function conformPreview(st: State, mode: ThreadsOpenAs | "", w: number, h: number): Conformed {
  const zero: Conformed = { thread_tabs: 0, composers: 0, panes: 0, moved: 0, spaces: 0 };
  if (!panesMode(mode)) return zero;
  let n = 0;
  try {
    const { result } = applyWith(st, { op: "conform", w, h }, (p) => `${p}n${String(++n)}`, { mode, w, h });
    return result.conformed ?? zero;
  } catch {
    return zero;
  }
}

/** ParseMode: a setting value as a mode; "" is tabs. */
export function parseMode(s: string): ThreadsOpenAs {
  if (s === "" || s === "tabs") return "tabs";
  if (s === "panes" || s === "single") return s;
  throw new LayoutError("invalid_argument", `threads open as ${q(s)}: not tabs, panes or single`);
}

/** focusedThreadTab for callers (the store's smart-swap decision is the core's). */
export { focusedThreadTab };
/** For close_tab and friends the window's id sources read. */
export { usedIds };
/** The tab of a terminal, or null. */
export function terminalTabOf(st: State, id: string): Tab | null {
  return findTerminalTab(st, id)?.tab ?? null;
}
