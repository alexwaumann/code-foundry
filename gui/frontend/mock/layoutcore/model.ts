/**
 * internal/layout ported for the mock daemon: the model (model.go), its errors, and the pure
 * helpers every op shares (tree.go, collapse.go, fit.go, rects.go, op.go's focus helpers,
 * drafts.go's lookups). The port follows the Go file by file so a change there finds its place
 * here; mock/layout.test.ts runs it against internal/layout/testdata/ops.
 */
import { outerFrac as outerShare, kindSize } from "../../src/shell/drag/outerFrac";
import { GUTTER, plainRects, terminalsOnly as geoTerminalsOnly, treeFits } from "../../src/shell/geometry/rects";
import type { GeoNode } from "../../src/shell/geometry/types";
import { identify as identifyTab, isRefusal, type IdentityKind } from "../../src/shell/identity";

// ---- model.go ----

export interface Tab {
  id: string;
  kind: string;
  thread?: string;
  key?: string;
  params?: Record<string, string>;
  title?: string;
  name?: string;
  /** A preview: the space's one tab of an archived, snoozed or child thread that the next preview replaces (preview.go). */
  preview?: boolean;
  /** "Closes with thread" off: it stays when its owners close (owners.go). */
  stays?: boolean;
}

export type Dir = "row" | "col";
export type Edge = "left" | "right" | "top" | "bottom";

export interface Node {
  t: "pane" | "split";
  id: string;
  tabs?: Tab[];
  active?: string;
  /** The user collapsed this pane to a rail (collapse.go). Panes only. */
  collapsed?: boolean;
  dir?: Dir;
  kids?: Node[];
  sizes?: number[];
}

/** One entry of a space's reopen history (reopen.go). */
export interface Closed {
  pane: string;
  whole?: boolean;
  tabs: Tab[];
  index?: number;
  active?: string;
  beside?: Beside;
}

/** A composer with something typed in it (drafts.go). */
export interface Draft {
  id: string;
  label?: string;
  params?: Record<string, string>;
}

export interface Space {
  id: string;
  name: string;
  root?: Node | null;
  focus?: string;
  mru?: string[];
  drafts?: Draft[];
  closed?: Closed[];
}

/** Where a pane sat: next to which panes, on which of their edges, at what share (BesideInfo). */
export interface Beside {
  neighbours: string[];
  edge: Edge;
  frac: number;
}

export interface Fresh {
  name?: string;
  ran?: string;
}

export interface RememberedTab {
  tab: Tab;
  space?: string;
  pane: string;
  index: number;
  active?: boolean;
  adjacent?: boolean;
  beside?: Beside;
  fresh?: Fresh;
  collapsed?: boolean;
}

export interface Remembered {
  pane?: string;
  tabs: RememberedTab[];
}

export interface Quick {
  open: boolean;
  height?: number;
  fresh?: boolean;
  ran?: string;
}

export interface SnoozedTab {
  space: string;
  pane: string;
  index: number;
  active?: boolean;
  beside?: Beside;
  composer?: string;
}

/** A tab a thread opened while it was not on screen (opened.ts), and the pane the call named. */
export interface OpenedTab {
  tab: string;
  pane?: string;
}

export interface ThreadState {
  space: string;
  quick?: Quick;
  remembered?: Remembered;
  /** The tabs the thread opened while it was not on screen, oldest first (opened.ts). */
  opened?: OpenedTab[];
  last?: Record<string, string>;
  info?: boolean;
  snoozed?: boolean;
  snoozed_tab?: SnoozedTab;
}

export interface State {
  v: number;
  spaces: Space[];
  current_space: string;
  default_space: string;
  threads?: Record<string, ThreadState>;
}

/** What conforming a layout to Panes or Single changed (modes.go Conformed). */
export interface Conformed {
  thread_tabs: number;
  composers: number;
  panes: number;
  moved: number;
  spaces: number;
}

/** What an op reports besides the new state (op.go Result). */
export interface Result {
  space?: string;
  pane?: string;
  tab?: string;
  existing?: boolean;
  closed?: Tab[];
  rule?: string;
  kept?: Tab[];
  ended?: Tab[];
  back?: string[];
  placed?: string[];
  fresh?: string[];
  fresh_quick?: string;
  swapped?: string[];
  draft?: string;
  collapsed?: boolean;
  next?: string;
  conformed?: Conformed;
}

/** layout.threads_open_as (modes.go Mode); "" is tabs. */
export type ThreadsOpenAs = "tabs" | "panes" | "single";

/** The settings an op runs with (op.go Options). */
export interface Options {
  no_smart_swap?: boolean;
  no_smart_placement?: boolean;
  keep_focus?: boolean;
  mode?: ThreadsOpenAs | "";
  w?: number;
  h?: number;
  creators?: Record<string, string>;
}

/** An op in internal/layout's JSON form: its name and its fields. */
export type Op = { op: string } & Record<string, unknown>;

export const VERSION = 1;
export const MAX_MRU = 64;
export const MAX_CLOSED = 20;

export type ErrorCode = "not_found" | "invalid_argument" | "already_exists" | "failed_precondition" | "unimplemented" | "broken";

/** The sentinel each code wraps in Go (model.go's errors), as fmt's %w prints it. */
export const SENTINEL: Record<ErrorCode, string> = {
  not_found: "not found",
  invalid_argument: "invalid argument",
  already_exists: "already exists",
  failed_precondition: "failed precondition",
  unimplemented: "unimplemented",
  broken: "layout broken",
};

/**
 * A refused op: its kind and its detail, without the sentinel. `message` is Go's error text
 * ("<detail>: <sentinel>"); the op's name goes in front once applyOp wraps it.
 */
export class LayoutError extends Error {
  /** The op that refused, once applyOp named it ("layout <op>: ..."). */
  op = "";
  constructor(
    readonly code: ErrorCode,
    readonly detail: string,
    /** The refusal is NoRoom (fit.go ErrNoRoom): its words go to the user alone. */
    readonly noRoom = false,
  ) {
    super(detail ? `${detail}: ${SENTINEL[code]}` : SENTINEL[code]);
  }

  /** Go's err.Error(): "layout <op>: <detail>: <sentinel>". */
  get text(): string {
    return this.op ? `layout ${this.op}: ${this.message}` : this.message;
  }
}

export function fail(code: ErrorCode, detail: string): never {
  throw new LayoutError(code, detail);
}

/** %q of a Go string. */
export function q(s: string): string {
  return JSON.stringify(s);
}

// ---- identity.go (the window's port, src/shell/identity.ts) ----

export type Kind = IdentityKind;

/** Identify: a tab's kind and identity key; refuses a tab its kind does not allow. */
export function identify(t: Tab): { kind: Kind; key: string } {
  const r = identifyTab({ kind: t.kind, thread: t.thread ?? "", params: t.params ?? {} });
  return isRefusal(r) ? fail("invalid_argument", r.refused) : r;
}

/** Identify that reports a refusal as null. */
export function tryIdentify(t: Tab): { kind: Kind; key: string } | null {
  const r = identifyTab({ kind: t.kind, thread: t.thread ?? "", params: t.params ?? {} });
  return isRefusal(r) ? null : r;
}

export function isLinked(t: Tab): boolean {
  return !!t.thread && t.kind !== "thread";
}

export function cloneTab(t: Tab): Tab {
  return structuredClone(t);
}

// ---- Walking the model (model.go) ----

export function walk(n: Node | null | undefined, f: (n: Node) => void): void {
  if (!n) return;
  f(n);
  for (const k of n.kids ?? []) walk(k, f);
}

export function panes(n: Node | null | undefined): Node[] {
  const out: Node[] = [];
  walk(n, (m) => {
    if (m.t === "pane") out.push(m);
  });
  return out;
}

export function paneIds(n: Node | null | undefined): string[] {
  return panes(n).map((p) => p.id);
}

export function tabIndex(p: Node, id: string | undefined): number {
  return (p.tabs ?? []).findIndex((t) => t.id === id);
}

export function activeTab(p: Node): Tab | undefined {
  return (p.tabs ?? []).find((t) => t.id === p.active);
}

export function spaceOf(st: State, thread: string | undefined): string {
  return st.threads?.[thread ?? ""]?.space ?? st.default_space;
}

export function findSpace(st: State, id: string): Space | undefined {
  return st.spaces.find((s) => s.id === id);
}

export function findPane(st: State, id: string): { sp: Space; pane: Node } | null {
  for (const sp of st.spaces) for (const p of panes(sp.root)) if (p.id === id) return { sp, pane: p };
  return null;
}

export function findTab(st: State, id: string): { sp: Space; pane: Node; tab: Tab } | null {
  if (!id) return null;
  for (const sp of st.spaces) for (const p of panes(sp.root)) for (const t of p.tabs ?? []) if (t.id === id) return { sp, pane: p, tab: t };
  return null;
}

export function findSplit(st: State, id: string): { sp: Space; split: Node } | null {
  for (const sp of st.spaces) {
    const found: Node[] = [];
    walk(sp.root, (n) => {
      if (n.t === "split" && n.id === id) found.push(n);
    });
    const split = found.at(-1);
    if (split) return { sp, split };
  }
  return null;
}

/** threadTabID: the id of thread's own tab, or "". */
export function threadTabId(st: State, thread: string | undefined): string {
  if (!thread) return "";
  const key = `thread:${thread}`;
  for (const sp of st.spaces) for (const p of panes(sp.root)) for (const tb of p.tabs ?? []) if (tb.key === key) return tb.id;
  return "";
}

/** threadState: thread's stored state, made (in the space it lives in) when it has none. */
export function threadState(st: State, thread: string): ThreadState {
  const have = st.threads?.[thread];
  if (have) return have;
  st.threads ??= {};
  const ts: ThreadState = { space: spaceOf(st, thread) };
  st.threads[thread] = ts;
  return ts;
}

/** prune (terminals.go): drops thread's record when it stores nothing the default would not give. */
export function prune(st: State, thread: string): void {
  const ts = st.threads?.[thread];
  if (ts && !ts.quick && !ts.remembered && !ts.opened && Object.keys(ts.last ?? {}).length === 0 && ts.info === undefined && !ts.snoozed && !ts.snoozed_tab && ts.space === st.default_space) {
    delete st.threads?.[thread];
    if (st.threads && Object.keys(st.threads).length === 0) delete st.threads;
  }
}

// ---- tree.go ----

const MIN_FRAC = 0.05;
const MAX_FRAC = 0.95;
export const DEFAULT_FRAC = 0.5;
const BAD_SIZE = 0.0001;

function sum(xs: readonly number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s;
}

export function norm(n: Node | null | undefined): Node | null {
  if (!n) return null;
  if (n.t === "pane") {
    n.tabs ??= [];
    if (n.tabs.length === 0) return null;
    if (tabIndex(n, n.active) < 0) n.active = n.tabs[0]?.id;
    return n;
  }
  const kidsIn = n.kids ?? [];
  if ((n.sizes ?? []).length !== kidsIn.length) n.sizes = kidsIn.map(() => 1);
  const kids: Node[] = [];
  const sizes: number[] = [];
  kidsIn.forEach((k, i) => {
    const c = norm(k);
    if (!c) return;
    let s = n.sizes?.[i] ?? 0;
    if (!(s > 0) || s === Infinity) s = BAD_SIZE;
    if (c.t === "split" && c.dir === n.dir) {
      const cs = c.sizes ?? [];
      const tot = sum(cs);
      (c.kids ?? []).forEach((g, j) => {
        kids.push(g);
        sizes.push((s * (cs[j] ?? 0)) / tot);
      });
      return;
    }
    kids.push(c);
    sizes.push(s);
  });
  if (kids.length === 0) return null;
  if (kids.length === 1) return kids[0] ?? null;
  const tot = sum(sizes);
  n.kids = kids;
  n.sizes = Math.abs(tot - 1) > 1e-12 ? sizes.map((x) => x / tot) : sizes;
  return n;
}

export function parentOf(root: Node | null | undefined, id: string): { par: Node | null; idx: number; node: Node | null } {
  if (!root) return { par: null, idx: -1, node: null };
  if (root.id === id) return { par: null, idx: -1, node: root };
  for (const [i, k] of (root.kids ?? []).entries()) {
    if (k.id === id) return { par: root, idx: i, node: k };
    const r = parentOf(k, id);
    if (r.node) return r;
  }
  return { par: null, idx: -1, node: null };
}

export function removeNode(sp: Space, id: string): void {
  const { par, idx: i, node } = parentOf(sp.root, id);
  if (!node) return;
  if (!par) {
    sp.root = null;
    return;
  }
  const sizes = par.sizes ?? [];
  const n = i > 0 ? i - 1 : i + 1;
  sizes[n] = (sizes[n] ?? 0) + (sizes[i] ?? 0);
  par.kids?.splice(i, 1);
  sizes.splice(i, 1);
  sp.root = norm(sp.root);
}

export function clampFrac(f: number | undefined): number {
  if (!f || Number.isNaN(f)) return DEFAULT_FRAC;
  return Math.max(MIN_FRAC, Math.min(MAX_FRAC, f));
}

export function edgeDir(e: Edge): Dir {
  return e === "left" || e === "right" ? "row" : "col";
}

export function validEdge(e: unknown): e is Edge {
  return e === "left" || e === "right" || e === "top" || e === "bottom";
}

export function insertBeside(sp: Space, id: string, edge: Edge, node: Node, fracIn: number | undefined, newID: string): void {
  const { par, idx: i, node: target } = parentOf(sp.root, id);
  if (!target) fail("not_found", `node ${q(id)}`);
  const frac = clampFrac(fracIn);
  const dir = edgeDir(edge);
  const before = edge === "left" || edge === "top";
  if (par && par.dir === dir) {
    const sizes = (par.sizes ??= []);
    const s = sizes[i] ?? 0;
    sizes[i] = s * (1 - frac);
    const at = before ? i : i + 1;
    (par.kids ??= []).splice(at, 0, node);
    sizes.splice(at, 0, s * frac);
  } else {
    const ns: Node = before ? { t: "split", id: newID, dir, kids: [node, target], sizes: [frac, 1 - frac] } : { t: "split", id: newID, dir, kids: [target, node], sizes: [1 - frac, frac] };
    if (!par) sp.root = ns;
    else if (par.kids) par.kids[i] = ns;
  }
  sp.root = norm(sp.root);
}

export function detach(sp: Space, pane: Node, tabID: string): Tab | null {
  const tabs = (pane.tabs ??= []);
  const i = tabIndex(pane, tabID);
  if (i < 0) return null;
  const [t] = tabs.splice(i, 1);
  if (pane.active === tabID) pane.active = tabs.length > 0 ? tabs[Math.min(i, tabs.length - 1)]?.id : "";
  if (tabs.length === 0) dropPane(sp, pane.id);
  return t ?? null;
}

export function dropPane(sp: Space, paneID: string): void {
  const at = paneIds(sp.root).indexOf(paneID);
  removeNode(sp, paneID);
  if (sp.focus === paneID) {
    const rest = panes(sp.root);
    sp.focus = rest.length > 0 ? nearestOpen(rest, Math.min(Math.max(at, 0), rest.length - 1)).id : "";
  }
}

/** Lca: the lowest node under root that contains every pane in ids. */
export function lca(root: Node | null | undefined, ids: readonly string[]): Node | null {
  let n = root ?? null;
  while (n && n.t !== "pane") {
    let next: Node | null = null;
    for (const k of n.kids ?? []) {
      const have = paneIds(k);
      if (!ids.some((id) => !have.includes(id))) {
        next = k;
        break;
      }
    }
    if (!next) return n;
    n = next;
  }
  return n;
}

/** BesideInfo: where pane sits relative to the sibling that would take its room. */
export function besideInfo(root: Node | null | undefined, paneID: string): Beside | undefined {
  const { par, idx: i, node } = parentOf(root, paneID);
  if (!node || !par) return undefined;
  const n = i > 0 ? i - 1 : i + 1;
  let edge: Edge;
  if (par.dir === "row" && n < i) edge = "right";
  else if (par.dir === "row") edge = "left";
  else if (n < i) edge = "bottom";
  else edge = "top";
  const sizes = par.sizes ?? [];
  const kid = par.kids?.[n];
  return { neighbours: paneIds(kid), edge, frac: (sizes[i] ?? 0) / ((sizes[i] ?? 0) + (sizes[n] ?? 0)) };
}

export function cloneNode(n: Node | null | undefined): Node | null {
  return n ? structuredClone(n) : null;
}

// ---- collapse.go ----

export function lastOpen(sp: Space, id: string): boolean {
  return !panes(sp.root).some((p) => p.id !== id && !p.collapsed);
}

export function paneById(sp: Space, id: string | undefined): Node | undefined {
  return panes(sp.root).find((p) => p.id === id);
}

export function firstOpen(sp: Space): Node | undefined {
  return panes(sp.root).find((p) => !p.collapsed);
}

export function nearestOpen(ps: Node[], at: number): Node {
  for (let d = 0; d < ps.length; d++) {
    for (const i of [at - d, at + d]) {
      const p = ps[i];
      if (p && !p.collapsed) return p;
    }
  }
  return ps[at] as Node;
}

export function keepOneOpen(sp: Space): void {
  if (!sp.root || firstOpen(sp)) return;
  const p = paneById(sp, sp.focus);
  if (p) {
    delete p.collapsed;
    return;
  }
  const first = panes(sp.root)[0];
  if (first) delete first.collapsed;
}

// ---- fit.go ----

/** NoRoom: the reason an op that would add an open pane where none fits gives. */
export const NO_ROOM = "no room for another pane here: collapse or close one first";

/** ErrNoRoom: a failed precondition whose words go to the user alone. */
export function noRoom(): never {
  throw new LayoutError("failed_precondition", NO_ROOM, true);
}

export function terminalsOnly(tabs: readonly Tab[] | undefined): boolean {
  return geoTerminalsOnly(tabs);
}

export function fits(root: Node | null | undefined, w: number, h: number): boolean {
  return treeFits((root ?? null) as GeoNode | null, w, h);
}

export function needRoom(sp: Space, w: number, h: number): void {
  const [vw, vh] = viewport(w, h);
  if (!fits(sp.root, vw, vh)) noRoom();
}

export function raises(p: Node, tabs: readonly Tab[]): boolean {
  return terminalsOnly(p.tabs) && !terminalsOnly(tabs);
}

export function canTake(sp: Space, p: Node, w: number, h: number, tabs: readonly Tab[]): boolean {
  if (p.collapsed || !raises(p, tabs)) return true;
  const saved = p.tabs;
  p.tabs = [...(saved ?? []), ...tabs];
  const ok = fits(sp.root, w, h);
  p.tabs = saved;
  return ok;
}

export function fitsBeside(sp: Space, target: string, edge: Edge, w: number, h: number, tabs: Tab[]): boolean {
  if (!sp.root) return true;
  const c: Space = { id: "", name: "", root: cloneNode(sp.root) };
  const np: Node = { t: "pane", id: "p-probe", tabs };
  try {
    insertBeside(c, target || (c.root?.id ?? ""), edge, np, DEFAULT_FRAC, "s-probe");
  } catch {
    return false;
  }
  return fits(c.root, w, h);
}

// ---- place.go's area ----

export const DEFAULT_W = 1180;
export const DEFAULT_H = 820;

export function viewport(w: number | undefined, h: number | undefined): [number, number] {
  if (!((w ?? 0) > 0) || !((h ?? 0) > 0) || w === Infinity || h === Infinity) return [DEFAULT_W, DEFAULT_H];
  return [w as number, h as number];
}

/** Kind.sizeIn: the px a new pane of kind takes of room px (place.go). */
export function sizeIn(kind: string, room: number): number | undefined {
  const k = kindSize(kind);
  if (!k) return undefined;
  let px = k.frac * room;
  if (k.floor && px < k.floor && room - k.floor >= 480) px = k.floor;
  return px;
}

/** outerFrac (ops_tree.go): the share node takes on an edge of the whole pane area of sp. */
export function outerFrac(sp: Space, node: Node, edge: Edge, frac: number | undefined, w: number | undefined, h: number | undefined): number {
  const kind = (node.tabs ?? []).find((tb) => tb.id === node.active)?.kind;
  return outerShare(sp.root ?? null, kind, edge, frac, w ?? 0, h ?? 0);
}

// ---- rects.go ----

const EDGE_TOLERANCE = 2;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A tree laid out by its proportions (Rects): each pane's rectangle. */
export class Layout {
  readonly rects: Record<string, Rect>;
  constructor(root: Node | null | undefined, w: number, h: number) {
    this.rects = plainRects((root ?? null) as GeoNode | null, w, h).rects;
  }

  rect(id: string): Rect {
    return this.rects[id] ?? { x: 0, y: 0, w: 0, h: 0 };
  }

  /** SideNeighbours: the panes that touch pane on that side, the longest shared edge first (ties by id). */
  sideNeighbours(pane: string, side: Edge): string[] {
    const r = this.rects[pane];
    if (!r) return [];
    const hits: { id: string; ov: number }[] = [];
    for (const [id, o] of Object.entries(this.rects)) {
      if (id === pane) continue;
      let gap: number;
      let ov: number;
      switch (side) {
        case "right":
          gap = o.x - (r.x + r.w + GUTTER);
          ov = overlap(o.y, o.h, r.y, r.h);
          break;
        case "left":
          gap = o.x + o.w + GUTTER - r.x;
          ov = overlap(o.y, o.h, r.y, r.h);
          break;
        case "top":
          gap = o.y + o.h + GUTTER - r.y;
          ov = overlap(o.x, o.w, r.x, r.w);
          break;
        case "bottom":
          gap = o.y - (r.y + r.h + GUTTER);
          ov = overlap(o.x, o.w, r.x, r.w);
          break;
      }
      if (Math.abs(gap) <= EDGE_TOLERANCE && ov > 0) hits.push({ id, ov });
    }
    hits.sort((a, b) => (a.ov !== b.ov ? b.ov - a.ov : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return hits.map((h) => h.id);
  }

  /** Adjacent: two panes share an edge across one gutter (a pane is adjacent to itself). */
  adjacent(a: string, b: string): boolean {
    if (a === b) return true;
    const r = this.rects[a];
    const o = this.rects[b];
    if (!r || !o) return false;
    const ox = overlap(r.x, r.w, o.x, o.w);
    const oy = overlap(r.y, r.h, o.y, o.h);
    const gx = Math.max(o.x - (r.x + r.w), r.x - (o.x + o.w));
    const gy = Math.max(o.y - (r.y + r.h), r.y - (o.y + o.h));
    return (oy > 0 && Math.abs(gx - GUTTER) <= EDGE_TOLERANCE) || (ox > 0 && Math.abs(gy - GUTTER) <= EDGE_TOLERANCE);
  }

  /** Neighbour (neighbour.go): the pane a direction key goes to from pane. */
  neighbour(root: Node | null | undefined, pane: string, side: Edge, mru: readonly string[]): string {
    const ids = this.sideNeighbours(pane, side);
    if (ids.length === 0) return "";
    const r = this.rect(pane);
    const recent = new Map<string, number>();
    for (const p of panes(root)) {
      if (!ids.includes(p.id)) continue;
      for (const tb of p.tabs ?? []) {
        const at = mru.indexOf(tb.id);
        if (at < 0) continue;
        const cur = recent.get(p.id);
        if (cur === undefined || at < cur) recent.set(p.id, at);
      }
    }
    const rank = (id: string): [number, number, number] => {
      const o = this.rect(id);
      const rec = recent.get(id) ?? mru.length;
      if (side === "left" || side === "right") return [rec, overlap(o.y, o.h, r.y, r.h), o.y];
      return [rec, overlap(o.x, o.w, r.x, r.w), o.x];
    };
    let best = ids[0] ?? "";
    for (const id of ids.slice(1)) {
      const [ra, oa, pa] = rank(id);
      const [rb, ob, pb] = rank(best);
      const better = ra !== rb ? ra < rb : oa !== ob ? oa > ob : pa !== pb ? pa < pb : id < best;
      if (better) best = id;
    }
    return best;
  }
}

function overlap(a: number, al: number, b: number, bl: number): number {
  return Math.min(a + al, b + bl) - Math.max(a, b);
}

// ---- op.go's focus helpers ----

export function touch(sp: Space, id: string): void {
  sp.mru = [id, ...(sp.mru ?? []).filter((m) => m !== id)].slice(0, MAX_MRU);
}

export function focusTab(sp: Space, pane: Node, id: string | undefined): void {
  pane.active = id;
  sp.focus = pane.id;
  touch(sp, id ?? "");
}

export function refocus(sp: Space): void {
  for (const id of sp.mru ?? []) {
    for (const p of panes(sp.root)) {
      if (tabIndex(p, id) >= 0 && !p.collapsed) {
        focusTab(sp, p, id);
        return;
      }
    }
  }
  const p = paneById(sp, sp.focus);
  if (p?.collapsed) {
    const o = firstOpen(sp);
    if (o) focusTab(sp, o, o.active);
  }
}

export function focusedTab(sp: Space): string {
  return paneById(sp, sp.focus)?.active ?? "";
}

export function focusedPane(sp: Space): Node | undefined {
  return paneById(sp, sp.focus);
}

export function paneOf(sp: Space, id: string): Node | undefined {
  if (!id) return undefined;
  return panes(sp.root).find((p) => tabIndex(p, id) >= 0);
}

export function forget(sp: Space, ...ids: string[]): void {
  sp.mru = (sp.mru ?? []).filter((m) => !ids.includes(m));
}

export function clampIndex(i: number, n: number): number {
  return Math.max(0, Math.min(i, n));
}

/** focused.go FocusedTab's id: the focused tab of the current space, "" for none. */
export function focusedTabOf(st: State): string {
  const sp = findSpace(st, st.current_space);
  return sp ? focusedTab(sp) : "";
}

/** focused.go FocusedThread: the thread whose own tab is the focused tab of the current space. */
export function focusedThread(st: State): string {
  const sp = findSpace(st, st.current_space);
  if (!sp) return "";
  const p = focusedPane(sp);
  const tb = p ? activeTab(p) : undefined;
  return tb?.kind === "thread" ? (tb.thread ?? "") : "";
}

// ---- drafts.go's lookups ----

export const DRAFT_PARAM = "draft";
/** The empty composer's text to fill it in with (drafts.go TextParam). */
export const TEXT_PARAM = "text";
/** The empty composer's files to fill it in with (drafts.go AttachmentsParam). */
export const ATTACHMENTS_PARAM = "attachments";
/** The checkout the empty composer's thread starts in, and that the user chose it (drafts.go WorktreeParam, WorktreeChosenParam). */
export const WORKTREE_PARAM = "worktree";
export const WORKTREE_CHOSEN_PARAM = "worktreeChosen";
/** Where the empty composer's workspace thread starts (drafts.go PrimaryParam). */
export const PRIMARY_PARAM = "primary";
/** drafts.go fillParams: what fills the empty composer in once. */
export const FILL_PARAMS = [TEXT_PARAM, ATTACHMENTS_PARAM, WORKTREE_PARAM, WORKTREE_CHOSEN_PARAM, PRIMARY_PARAM];
export const MAX_DRAFT_LABEL = 80;

export function draftOf(tb: Tab | null | undefined): string {
  return tb?.kind === "compose" ? (tb.params?.[DRAFT_PARAM] ?? "") : "";
}

export function draftParams(p: Record<string, string> | undefined): Record<string, string> | undefined {
  const out = { ...p };
  Reflect.deleteProperty(out, DRAFT_PARAM);
  for (const k of FILL_PARAMS) Reflect.deleteProperty(out, k);
  return Object.keys(out).length > 0 ? out : undefined;
}

export function draftLabel(s: string): string {
  const one = s.split(/\s+/).filter(Boolean).join(" ");
  const runes = Array.from(one);
  return runes.length <= MAX_DRAFT_LABEL ? one : runes.slice(0, MAX_DRAFT_LABEL).join("").trim();
}

export function findDraft(st: State, id: string): { sp: Space; draft: Draft } | null {
  if (!id) return null;
  for (const sp of st.spaces) for (const d of sp.drafts ?? []) if (d.id === id) return { sp, draft: d };
  return null;
}

export function draftTab(st: State, id: string): { sp: Space; pane: Node; tab: Tab } | null {
  for (const sp of st.spaces) for (const p of panes(sp.root)) for (const tb of p.tabs ?? []) if (draftOf(tb) === id) return { sp, pane: p, tab: tb };
  return null;
}

export function emptyComposer(sp: Space): { pane: Node; tab: Tab } | null {
  for (const p of panes(sp.root)) for (const tb of p.tabs ?? []) if (tb.kind === "compose" && !draftOf(tb)) return { pane: p, tab: tb };
  return null;
}

export function unlistDraft(st: State, id: string): void {
  const f = findDraft(st, id);
  if (!f) return;
  f.sp.drafts = (f.sp.drafts ?? []).filter((d) => d.id !== id);
  if (f.sp.drafts.length === 0) delete f.sp.drafts;
}

export function checkDraftTab(st: State, sp: Space, tb: Tab): void {
  const id = draftOf(tb);
  if (!id) return;
  const f = findDraft(st, id);
  if (!f) fail("not_found", `draft ${q(id)}`);
  if (f.sp !== sp) fail("failed_precondition", `draft ${id} belongs to space ${f.sp.id}, not ${sp.id}`);
}

export function followDrafts(st: State): void {
  for (const sp of st.spaces)
    for (const p of panes(sp.root))
      for (const tb of p.tabs ?? []) {
        const id = draftOf(tb);
        if (!id) continue;
        const f = findDraft(st, id);
        if (!f) continue;
        if (f.sp !== sp) {
          unlistDraft(st, id);
          sp.drafts = [f.draft, ...(sp.drafts ?? [])];
        }
        const params = draftParams(tb.params);
        if (params) f.draft.params = params;
        else delete f.draft.params;
      }
}

// ---- modes.go's shapes ----

export function threadLike(tb: Tab | null | undefined): boolean {
  return tb?.kind === "thread" || tb?.kind === "compose";
}

export function holdsThread(p: Node): boolean {
  return (p.tabs ?? []).some((tb) => tb.kind === "thread" || tb.kind === "compose");
}

export function holdsLinked(p: Node): boolean {
  return (p.tabs ?? []).some(isLinked);
}

export function recentPanes(sp: Space): Node[] {
  const all = panes(sp.root);
  const order: Node[] = [];
  for (const id of sp.mru ?? []) for (const p of all) if (tabIndex(p, id) >= 0 && !order.includes(p)) order.push(p);
  for (const p of all) if (!order.includes(p)) order.push(p);
  return order;
}

export function threadPane(sp: Space): Node | undefined {
  const fp = focusedPane(sp);
  if (fp && holdsThread(fp)) return fp;
  return recentPanes(sp).find(holdsThread);
}

export function occupant(sp: Space, p: Node): Tab | undefined {
  const act = activeTab(p);
  if (threadLike(act)) return act;
  for (const id of sp.mru ?? []) {
    const tb = (p.tabs ?? []).find((x) => x.id === id);
    if (threadLike(tb)) return tb;
  }
  return (p.tabs ?? []).find(threadLike);
}

/** Whether mode keeps each thread in a pane of its own (Mode.Panes). */
export function panesMode(mode: Options["mode"]): boolean {
  return mode === "panes" || mode === "single";
}
