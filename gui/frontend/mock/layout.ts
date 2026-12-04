/**
 * The mock daemon's layout (docs/notes/shell-10-layout-slice.md): LayoutService, the layout event
 * source, and seeds that give the GUI and e2e any tree they need.
 *
 * The state and its ops follow internal/layout's JSON (docs/notes/shell-1-layout-model.md). The
 * mechanical ops (tabs, panes, sizes, focus, spaces) are a port of internal/layout's, pinned to
 * the same cases (internal/layout/testdata/ops, mock/layout.test.ts). The rules are not ported:
 * placement, a thread's remembered set, smart swap. A linked surface opens "focused if open, else
 * in the first pane holding its thread's linked tabs, else in a new pane right of its thread";
 * opening a thread puts its tab in the focused pane; closing one closes the linked tabs in its
 * space that close with it by ownership (its own and its descendants' while no owner of them stays
 * open, Options.creators) and remembers nothing; moving a thread is not run. Daemon rules are tested in Go; a
 * browser test seeds the tree it needs (POST /__mock/layout).
 */
import { Code, ConnectError } from "@connectrpc/connect";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { LayoutDir, LayoutEdge, type LayoutEventSchema, type LayoutOp, type LayoutSchema, type LayoutSpaceSchema, type LayoutTab, type LayoutTabSchema, type LayoutNodeSchema, type ThreadLayoutSchema } from "../src/gen/codefoundry/v1/layout_pb";
import { outerFrac } from "../src/shell/drag/outerFrac";
import { plainRects, terminalsOnly, treeFits } from "../src/shell/geometry/rects";
import type { GeoNode } from "../src/shell/geometry/types";
import { identify as identifyTab, identityKindOf, isRefusal, type IdentityKind } from "../src/shell/identity";

// ---- The model (internal/layout/model.go's JSON) ----

export interface Tab {
  id: string;
  kind: string;
  thread?: string;
  key?: string;
  params?: Record<string, string>;
  title?: string;
  name?: string;
  /** A preview: the space's one tab of an archived, snoozed or child thread that the next preview replaces (internal/layout preview.go). */
  preview?: boolean;
  /** "Closes with thread" off: it stays when its owners close (internal/layout Tab.Stays; closes_with.go). */
  stays?: boolean;
}

export type Dir = "row" | "col";
export type Edge = "left" | "right" | "top" | "bottom";

export interface Node {
  t: "pane" | "split";
  id: string;
  tabs?: Tab[];
  active?: string;
  /** The user collapsed this pane to a rail (internal/layout collapse.go). Panes only. */
  collapsed?: boolean;
  dir?: Dir;
  kids?: Node[];
  sizes?: number[];
}

/** A composer with something typed in it (internal/layout/drafts.go): its id, label and its tab's other params. */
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
}

export interface RememberedTab {
  tab: Tab;
  pane: string;
  index: number;
  active?: boolean;
  adjacent?: boolean;
  beside?: { neighbours: string[]; edge: Edge; frac: number };
  fresh?: { name?: string; ran?: string };
}

export interface ThreadState {
  space: string;
  /** ran: the command its shell ran when a snooze ended it ("Run again"); fresh: back with the thread (Go only). */
  quick?: { open: boolean; height?: number; ran?: string; fresh?: boolean };
  remembered?: { pane?: string; tabs: RememberedTab[] };
  last?: Record<string, string>;
  /** The info card shown or hidden as the user last toggled it; absent: never toggled (Go's info.go). */
  info?: boolean;
  /** The thread is snoozed: its tab opens without its set (Go's preview.go; the daemon's glue keeps it). */
  snoozed?: boolean;
}

export interface State {
  v: number;
  spaces: Space[];
  current_space: string;
  default_space: string;
  threads?: Record<string, ThreadState>;
}

export interface Result {
  space?: string;
  pane?: string;
  tab?: string;
  existing?: boolean;
  closed?: Tab[];
  /** How placement chose: "1" (already open), "pane", "focused", "near", "kind", "kind-any" (smart placement), "compose"; the mock's linked placement says "mock". */
  rule?: string;
  /** The draft the op started, opened or ended. */
  draft?: string;
  /** A new pane opened folded for want of room. */
  collapsed?: boolean;
  /** What conforming to Options.mode changed (modes.go conform). */
  conformed?: Conformed;
  /** The thread whose tab took the closed one's place (next_thread.go). */
  next?: string;
}

/** The settings an op runs with (internal/layout Options); smart swap is not ported. */
export interface Options {
  keep_focus?: boolean;
  /** Smart placement off (the setting layout.smart_placement, on by default). */
  no_smart_placement?: boolean;
  /** The setting layout.threads_open_as (internal/layout modes.go); absent: tabs. */
  mode?: ThreadsOpenAs;
  /** Each thread's creator, while it exists (internal/layout Options.Creators; owners.go). */
  creators?: Record<string, string>;
}

/** A thread and its creators, nearest first, up Options.creators; a cycle stops (Go's owners). */
function owners(t: Tx, thread: string): string[] {
  const chain = [thread];
  for (let up = t.opts.creators?.[thread] ?? ""; up !== "" && !chain.includes(up); up = t.opts.creators?.[up] ?? "") chain.push(up);
  return chain;
}

/**
 * The thread among `closing` that linked tab tb closes with as their tabs close in sp: the nearest of its
 * owners that is closing, when none of its owners stays open in sp (its tab there and not closing, or
 * `opening`); "" when it stays (Go's closesWith; docs/notes/linked-tabs-ownership.md).
 */
function closesWith(t: Tx, sp: Space, tb: Tab, closing: readonly string[], opening = ""): string {
  if (!isLinked(tb) || tb.stays) return "";
  let wth = "";
  for (const o of owners(t, tb.thread ?? "")) {
    if (closing.includes(o)) wth ||= o;
    else if (o === opening || threadOpenIn(sp, o)) return "";
  }
  return wth;
}

/** Whether thread's own tab is open in sp. */
function threadOpenIn(sp: Space, thread: string): boolean {
  return panes(sp.root).some((p) => (p.tabs ?? []).some((x) => x.kind === "thread" && x.thread === thread));
}

/** layout.threads_open_as: a thread opens as a tab, in place of its pane's thread, or in place of the space's one thread pane. */
export type ThreadsOpenAs = "tabs" | "panes" | "single";

/** What conforming a layout to Panes or Single changed (internal/layout Conformed). */
export interface Conformed {
  thread_tabs: number;
  composers: number;
  panes: number;
  moved: number;
  spaces: number;
}

/** An op in internal/layout's JSON form: its name and its fields. */
export type Op = { op: string } & Record<string, unknown>;

export type ErrorCode = "not_found" | "invalid_argument" | "already_exists" | "failed_precondition" | "unimplemented";

/** A refused op, by internal/layout's error kinds (and unimplemented for an op not run here). */
export class LayoutError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

function fail(code: ErrorCode, message: string): never {
  throw new LayoutError(code, message);
}

const MAX_MRU = 64;

// ---- Identity (internal/layout/identity.go): the window's one port, src/shell/identity.ts ----

type Kind = IdentityKind;

/** A tab's kind and identity key; refuses a tab its kind does not allow. */
export function identify(t: Tab): { kind: Kind; key: string } {
  const r = identifyTab({ kind: t.kind, thread: t.thread ?? "", params: t.params ?? {} });
  return isRefusal(r) ? fail("invalid_argument", r.refused) : r;
}

function isLinked(t: Tab): boolean {
  return !!t.thread && t.kind !== "thread";
}

// ---- The tree (internal/layout/tree.go) ----

const MIN_FRAC = 0.05;
const MAX_FRAC = 0.95;
const DEFAULT_FRAC = 0.5;
const BAD_SIZE = 0.0001;

function walk(n: Node | null | undefined, f: (n: Node) => void): void {
  if (!n) return;
  f(n);
  for (const k of n.kids ?? []) walk(k, f);
}

function splits(n: Node | null | undefined): Node[] {
  const out: Node[] = [];
  walk(n, (m) => {
    if (m.t === "split") out.push(m);
  });
  return out;
}

export function panes(n: Node | null | undefined): Node[] {
  const out: Node[] = [];
  walk(n, (m) => {
    if (m.t === "pane") out.push(m);
  });
  return out;
}

function paneIds(n: Node | null | undefined): string[] {
  return panes(n).map((p) => p.id);
}

function tabIndex(p: Node, id: string | undefined): number {
  return (p.tabs ?? []).findIndex((t) => t.id === id);
}

function sum(xs: number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s;
}

function norm(n: Node | null | undefined): Node | null {
  if (!n) return null;
  if (n.t === "pane") {
    // In place, as Go's DeleteFunc: an op may hold this array across a removal.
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
    if (!(s > 0) || !Number.isFinite(s)) s = BAD_SIZE;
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
  if (kids.length < 2) return kids[0] ?? null;
  const tot = sum(sizes);
  n.kids = kids;
  n.sizes = Math.abs(tot - 1) > 1e-12 ? sizes.map((x) => x / tot) : sizes;
  return n;
}

function parentOf(root: Node | null | undefined, id: string): { par: Node | null; idx: number; node: Node | null } {
  if (!root) return { par: null, idx: -1, node: null };
  if (root.id === id) return { par: null, idx: -1, node: root };
  const kids = root.kids ?? [];
  for (const [i, k] of kids.entries()) {
    if (k.id === id) return { par: root, idx: i, node: k };
    const r = parentOf(k, id);
    if (r.node) return r;
  }
  return { par: null, idx: -1, node: null };
}

function removeNode(sp: Space, id: string): void {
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

function clampFrac(f: number | undefined): number {
  if (!f || Number.isNaN(f)) return DEFAULT_FRAC;
  return Math.max(MIN_FRAC, Math.min(MAX_FRAC, f));
}

function edgeDir(e: Edge): Dir {
  return e === "left" || e === "right" ? "row" : "col";
}

function insertBeside(sp: Space, id: string, edge: Edge, node: Node, fracIn: number | undefined, newID: string): void {
  const { par, idx: i, node: target } = parentOf(sp.root, id);
  if (!target) fail("not_found", `node "${id}"`);
  const frac = clampFrac(fracIn);
  const dir = edgeDir(edge);
  const before = edge === "left" || edge === "top";
  if (par && par.dir === dir) {
    const sizes = par.sizes ?? [];
    const s = sizes[i] ?? 0;
    sizes[i] = s * (1 - frac);
    const at = before ? i : i + 1;
    par.kids?.splice(at, 0, node);
    sizes.splice(at, 0, s * frac);
  } else {
    const ns: Node = before
      ? { t: "split", id: newID, dir, kids: [node, target], sizes: [frac, 1 - frac] }
      : { t: "split", id: newID, dir, kids: [target, node], sizes: [1 - frac, frac] };
    if (!par) sp.root = ns;
    else if (par.kids) par.kids[i] = ns;
  }
  sp.root = norm(sp.root);
}

function detach(sp: Space, pane: Node, tabID: string): Tab | null {
  const tabs = pane.tabs ?? [];
  const i = tabIndex(pane, tabID);
  if (i < 0) return null;
  const [t] = tabs.splice(i, 1);
  if (!t) return null;
  if (pane.active === tabID) pane.active = tabs[Math.min(i, tabs.length - 1)]?.id ?? "";
  if (tabs.length === 0) dropPane(sp, pane.id);
  return t;
}

function dropPane(sp: Space, paneID: string): void {
  const at = paneIds(sp.root).indexOf(paneID);
  removeNode(sp, paneID);
  if (sp.focus === paneID) {
    const rest = panes(sp.root);
    sp.focus = rest.length > 0 ? nearestOpen(rest, Math.min(Math.max(at, 0), rest.length - 1)).id : "";
  }
}

// ---- Collapsed panes (internal/layout/collapse.go) ----

/** The first pane of sp that is not collapsed. */
function firstOpen(sp: Space): Node | undefined {
  return panes(sp.root).find((p) => !p.collapsed);
}

/** The pane nearest index `at` that is not collapsed (the earlier of two as near), else the one at `at`. */
function nearestOpen(ps: Node[], at: number): Node {
  for (let d = 0; d < ps.length; d++) {
    for (const i of [at - d, at + d]) {
      const p = ps[i];
      if (p && !p.collapsed) return p;
    }
  }
  return ps[at] as Node;
}

/** Whether pane id is the only pane of sp that is not collapsed. */
function lastOpen(sp: Space, id: string): boolean {
  return !panes(sp.root).some((p) => p.id !== id && !p.collapsed);
}

/** Opens the focused pane of sp when every pane of it is collapsed. */
function keepOneOpen(sp: Space): void {
  if (!sp.root || firstOpen(sp)) return;
  const p = panes(sp.root).find((x) => x.id === sp.focus) ?? panes(sp.root)[0];
  if (p) delete p.collapsed;
}

// ---- Applying an op (internal/layout/op.go) ----

/** Makes new ids: random for the mock daemon, sequential for the shared cases. */
export type IdSource = (prefix: string) => string;

const B32 = "abcdefghijklmnopqrstuvwxyz234567";

export const randomIds: IdSource = (prefix) => prefix + Array.from({ length: 8 }, () => B32[Math.floor(Math.random() * 32)]).join("");

/** "<prefix>n1", "<prefix>n2", ... per prefix: internal/layout's SeqIDs, which the cases expect. */
export function seqIds(): IdSource {
  const next = new Map<string, number>();
  return (prefix) => {
    const n = (next.get(prefix) ?? 0) + 1;
    next.set(prefix, n);
    return `${prefix}n${String(n)}`;
  };
}

function usedIds(st: State): Set<string> {
  const used = new Set<string>();
  for (const sp of st.spaces) {
    used.add(sp.id);
    for (const d of sp.drafts ?? []) used.add(d.id);
    walk(sp.root, (n) => {
      used.add(n.id);
      for (const t of n.tabs ?? []) used.add(t.id);
    });
  }
  for (const ts of Object.values(st.threads ?? {})) {
    if (!ts.remembered) continue;
    if (ts.remembered.pane) used.add(ts.remembered.pane);
    for (const rt of ts.remembered.tabs) {
      used.add(rt.pane);
      used.add(rt.tab.id);
    }
  }
  return used;
}

class Tx {
  private used: Set<string> | null = null;
  /** The collapsed panes the op opened because it focused one of their tabs; keep_focus collapses them again. */
  readonly revealed: string[] = [];
  constructor(
    readonly st: State,
    private readonly ids: IdSource,
    readonly opts: Options = {},
  ) {}

  newID(prefix: string): string {
    this.used ??= usedIds(this.st);
    for (;;) {
      const id = this.ids(prefix);
      if (!this.used.has(id)) {
        this.used.add(id);
        return id;
      }
    }
  }

  space(id: string | undefined): Space {
    const want = id || this.st.current_space;
    return this.st.spaces.find((s) => s.id === want) ?? fail("not_found", `space "${want}"`);
  }

  spaceByID(id: string | undefined): Space {
    if (!id) fail("invalid_argument", "no space given");
    return this.space(id);
  }

  pane(id: string | undefined): { sp: Space; pane: Node } {
    if (!id) fail("invalid_argument", "no pane given");
    for (const sp of this.st.spaces) for (const p of panes(sp.root)) if (p.id === id) return { sp, pane: p };
    return fail("not_found", `pane "${id}"`);
  }

  tab(id: string | undefined): { sp: Space; pane: Node; tab: Tab } {
    if (!id) fail("invalid_argument", "no tab given");
    for (const sp of this.st.spaces) for (const p of panes(sp.root)) for (const t of p.tabs ?? []) if (t.id === id) return { sp, pane: p, tab: t };
    return fail("not_found", `tab "${id}"`);
  }

  spaceOf(thread: string | undefined): string {
    return this.st.threads?.[thread ?? ""]?.space ?? this.st.default_space;
  }

  /** Checks a tab about to enter sp and fills its key and id; the open tab of the same identity, if any. */
  prepare(sp: Space, tb: Tab): Tab | null {
    const { kind, key } = identify(tb);
    tb.key = key;
    // Only open_thread makes a preview (Go's prepare).
    delete tb.preview;
    const draft = draftOf(tb);
    if (draft) {
      const dsp = findDraft(this.st, draft)?.sp;
      if (!dsp) fail("not_found", `draft "${draft}"`);
      if (dsp !== sp) fail("failed_precondition", `draft ${draft} belongs to space ${dsp.id}, not ${sp.id}`);
    }
    if (tb.kind === "thread" && this.spaceOf(tb.thread) !== sp.id) fail("failed_precondition", `thread ${tb.thread ?? ""} lives in space ${this.spaceOf(tb.thread)}, not ${sp.id}`);
    if (!kind.renameable) delete tb.name;
    const same = this.sameTab(sp, kind, key, "");
    if (same) return same;
    if (!tb.id) tb.id = this.newID("t-");
    else if (usedIds(this.st).has(tb.id)) fail("already_exists", `tab id "${tb.id}"`);
    return null;
  }

  sameTab(sp: Space, kind: Kind, key: string, skip: string): Tab | null {
    const spaces = kind.scope === "global" ? this.st.spaces : [sp];
    for (const s of spaces) for (const p of panes(s.root)) for (const t of p.tabs ?? []) if (t.key === key && t.id !== skip) return t;
    return null;
  }

  /** focusTab for an op that gives the tab the user's focus: a collapsed pane opens. */
  focusTab(sp: Space, pane: Node, id: string): void {
    if (pane.collapsed) {
      delete pane.collapsed;
      this.revealed.push(pane.id);
    }
    focusTab(sp, pane, id);
  }

  show(sp: Space, pane: Node, id: string, focus: boolean | undefined): void {
    if (focus) {
      this.focusTab(sp, pane, id);
      this.st.current_space = sp.id;
    } else if (sp.focus !== pane.id) {
      pane.active = id;
    }
    if (!sp.focus) sp.focus = pane.id;
  }

  findTab(id: string): { sp: Space; pane: Node } {
    return this.findTabOrNull(id) ?? fail("not_found", `tab "${id}"`);
  }

  findTabOrNull(id: string): { sp: Space; pane: Node } | null {
    for (const sp of this.st.spaces) for (const p of panes(sp.root)) if (tabIndex(p, id) >= 0) return { sp, pane: p };
    return null;
  }

  finish(): void {
    for (const sp of this.st.spaces) {
      sp.root = norm(sp.root);
      const ids = paneIds(sp.root);
      if (!ids.includes(sp.focus ?? "")) sp.focus = firstOpen(sp)?.id ?? ids[0];
      if (!sp.focus) delete sp.focus;
      keepOneOpen(sp);
      const open = new Set(panes(sp.root).flatMap((p) => (p.tabs ?? []).map((t) => t.id)));
      const seen = new Set<string>();
      sp.mru = (sp.mru ?? []).filter((m) => {
        const keep = open.has(m) && !seen.has(m);
        seen.add(m);
        return keep;
      });
      if (sp.mru.length === 0) delete sp.mru;
    }
    followDrafts(this.st);
  }
}

// ---- Drafts (internal/layout/drafts.go) ----

const MAX_DRAFT_LABEL = 80;

function draftOf(tb: Tab | undefined): string {
  return tb?.kind === "compose" ? (tb.params?.draft ?? "") : "";
}

/** A draft tab's params without its id. */
function draftParams(p: Record<string, string> | undefined): Record<string, string> | undefined {
  const out = { ...p };
  delete out.draft;
  return Object.keys(out).length > 0 ? out : undefined;
}

function draftLabel(s: string): string {
  const one = s.split(/\s+/).filter(Boolean).join(" ");
  const runes = Array.from(one);
  return runes.length <= MAX_DRAFT_LABEL ? one : runes.slice(0, MAX_DRAFT_LABEL).join("").trim();
}

function findDraft(st: State, id: string): { sp: Space; draft: Draft } | null {
  if (!id) return null;
  for (const sp of st.spaces) for (const d of sp.drafts ?? []) if (d.id === id) return { sp, draft: d };
  return null;
}

function draftTab(st: State, id: string): { sp: Space; pane: Node; tab: Tab } | null {
  for (const sp of st.spaces) for (const p of panes(sp.root)) for (const tb of p.tabs ?? []) if (draftOf(tb) === id) return { sp, pane: p, tab: tb };
  return null;
}

function emptyComposer(sp: Space): { pane: Node; tab: Tab } | null {
  for (const p of panes(sp.root)) for (const tb of p.tabs ?? []) if (tb.kind === "compose" && !draftOf(tb)) return { pane: p, tab: tb };
  return null;
}

function unlistDraft(st: State, id: string): void {
  const f = findDraft(st, id);
  if (!f) return;
  f.sp.drafts = (f.sp.drafts ?? []).filter((d) => d.id !== id);
  if (f.sp.drafts.length === 0) delete f.sp.drafts;
}

/** A draft whose tab is open in another space moves to the top of that space's list; each takes its tab's params. */
function followDrafts(st: State): void {
  for (const sp of st.spaces)
    for (const p of panes(sp.root))
      for (const tb of p.tabs ?? []) {
        const id = draftOf(tb);
        const f = id ? findDraft(st, id) : null;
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

/** Puts before's focus back into after (internal/layout/keep_focus.go): a call from inside a thread. */
function keepFocus(before: State, after: State): void {
  if (after.spaces.some((s) => s.id === before.current_space)) after.current_space = before.current_space;
  for (const sp of after.spaces) {
    const old = before.spaces.find((s) => s.id === sp.id);
    if (!old) continue;
    const was = focusedTab(old);
    const p = was ? panes(sp.root).find((x) => tabIndex(x, was) >= 0) : undefined;
    if (p) {
      sp.focus = p.id;
      p.active = was;
    } else if (old.focus && paneIds(sp.root).includes(old.focus)) {
      sp.focus = old.focus;
    }
    const open = new Set(panes(sp.root).flatMap((x) => (x.tabs ?? []).map((t) => t.id)));
    sp.mru = (old.mru ?? []).filter((id) => open.has(id));
    if (sp.mru.length === 0) delete sp.mru;
  }
}

function touch(sp: Space, id: string): void {
  sp.mru = [id, ...(sp.mru ?? []).filter((m) => m !== id)].slice(0, MAX_MRU);
}

function focusTab(sp: Space, pane: Node, id: string): void {
  pane.active = id;
  sp.focus = pane.id;
  touch(sp, id);
}

function refocus(sp: Space): void {
  for (const id of sp.mru ?? []) {
    for (const p of panes(sp.root)) {
      if (tabIndex(p, id) >= 0 && !p.collapsed) {
        focusTab(sp, p, id);
        return;
      }
    }
  }
  const at = panes(sp.root).find((p) => p.id === sp.focus);
  const open = firstOpen(sp);
  if (at?.collapsed && open) focusTab(sp, open, open.active ?? "");
}

function focusedTab(sp: Space): string {
  return panes(sp.root).find((p) => p.id === sp.focus)?.active ?? "";
}

function forget(sp: Space, ...ids: string[]): void {
  sp.mru = (sp.mru ?? []).filter((m) => !ids.includes(m));
}

function clampIndex(i: number, n: number): number {
  return Math.max(0, Math.min(i, n));
}

function str(o: Op, k: string): string {
  const v = o[k];
  return typeof v === "string" ? v : "";
}

function num(o: Op, k: string): number | undefined {
  const v = o[k];
  return typeof v === "number" ? v : undefined;
}

function edgeOf(o: Op, required: boolean): Edge | "" {
  const e = str(o, "edge");
  if (e === "" && !required) return "";
  if (e !== "left" && e !== "right" && e !== "top" && e !== "bottom") fail("invalid_argument", `edge "${e}"`);
  return e;
}

function tabArg(o: Op): Tab {
  const t = o.tab;
  if (!t || typeof t !== "object") fail("invalid_argument", "no tab given");
  return structuredClone(t as Tab);
}

/** Puts node on an edge of the whole pane area (w x h) of sp, at frac of it or, for none, its active tab's kind's size (outerFrac). */
function toOuter(t: Tx, sp: Space, node: Node, edge: Edge, frac: number | undefined, w: number, h: number): void {
  if (!sp.root) {
    sp.root = node;
    return;
  }
  const kind = (node.tabs ?? []).find((tb) => tb.id === node.active)?.kind;
  insertBeside(sp, sp.root.id, edge, node, outerFrac(sp.root, kind, edge, frac, w, h), t.newID("s-"));
}

// ---- Room for panes (internal/layout fit.go; docs/notes/shell-25f-sizes.md) ----

/** The pane area an op lays out in when it names none (internal/layout place.go DefaultW, DefaultH). */
const DEFAULT_AREA = { w: 1180, h: 820 };

/** The refusal of an op whose result would not fit (internal/layout NoRoom). */
export const NO_ROOM = "no room for another pane here: collapse or close one first";

interface Area {
  w: number;
  h: number;
}

/** The op's pane area, else the default (internal/layout viewport). */
function areaOf(o: Op): Area {
  const w = num(o, "w") ?? 0;
  const h = num(o, "h") ?? 0;
  return w > 0 && h > 0 ? { w, h } : DEFAULT_AREA;
}

/** Whether sp's tree fits the area with no pane folded automatically (the window's own treeFits, Go's Fits). */
function fitsSpace(sp: Space, a: Area): boolean {
  return treeFits((sp.root ?? null) as GeoNode | null, a.w, a.h);
}

/** Refuses an op whose result does not fit (Go's needRoom). */
function needRoom(sp: Space, a: Area): void {
  if (!fitsSpace(sp, a)) fail("failed_precondition", NO_ROOM);
}

/** Whether tabs joining p raise its minimum: p holds only terminals and one of them is not one. */
function raises(p: Node, tabs: readonly Tab[]): boolean {
  return terminalsOnly(p.tabs) && !terminalsOnly(tabs);
}

/** Whether open pane p can take tabs and the tree still fit (Go's canTake); a collapsed one takes anything. */
function canTake(sp: Space, p: Node, a: Area, tabs: readonly Tab[]): boolean {
  if (p.collapsed || !raises(p, tabs)) return true;
  const saved = p.tabs;
  p.tabs = [...(saved ?? []), ...tabs];
  const ok = fitsSpace(sp, a);
  p.tabs = saved;
  return ok;
}

/** The focused pane when it can take tb, else the most recently focused open pane that can, else the focused one (Go's hostPane). */
function hostPane(sp: Space, a: Area, tb: Tab): Node | undefined {
  const all = panes(sp.root);
  const fp = all.find((p) => p.id === sp.focus);
  if (!fp || canTake(sp, fp, a, [tb])) return fp;
  const order: Node[] = [];
  for (const id of sp.mru ?? []) for (const p of all) if (tabIndex(p, id) >= 0 && !order.includes(p)) order.push(p);
  for (const p of all) if (!order.includes(p)) order.push(p);
  return order.find((p) => !p.collapsed && canTake(sp, p, a, [tb])) ?? fp;
}

/** Whether pane p holds a thread: a thread's own tab or a composer, active or not (Go's holdsThread). */
function holdsThread(p: Node): boolean {
  return (p.tabs ?? []).some((tb) => tb.kind === "thread" || tb.kind === "compose");
}

/**
 * Where a thread's own tab or a composer opens when nothing chose a pane (Go's threadHost): with
 * smart placement on, the focused pane when it holds a thread, else the open pane holding one
 * nearest the focused pane (distance between centres, then layout order), else hostPane. `near`:
 * it went elsewhere than the focused pane by that rule.
 */
function threadHost(t: Tx, sp: Space, a: Area, tb: Tab): { pane: Node | undefined; near: boolean } {
  const all = panes(sp.root);
  const fp = all.find((p) => p.id === sp.focus);
  if (t.opts.no_smart_placement || !fp) return { pane: hostPane(sp, a, tb), near: false };
  if (holdsThread(fp) && canTake(sp, fp, a, [tb])) return { pane: fp, near: false };
  const cands = all.filter((p) => p !== fp && !p.collapsed && holdsThread(p) && canTake(sp, p, a, [tb]));
  if (cands.length === 0) return { pane: hostPane(sp, a, tb), near: false };
  return { pane: nearest(sp, a, fp, "", cands), near: true };
}

/**
 * The first of cands by Go's rank without sides: a pane holding a linked tab of thread first,
 * then the nearest to `from` by the distance between centres, then layout order.
 */
function nearest(sp: Space, a: Area, from: Node, thread: string, cands: readonly Node[]): Node | undefined {
  const rects = plainRects((sp.root ?? null) as GeoNode | null, a.w, a.h).rects;
  const centre = (id: string): { x: number; y: number } => {
    const r = rects[id];
    return r ? { x: r.x + r.w / 2, y: r.y + r.h / 2 } : { x: 0, y: 0 };
  };
  const c = centre(from.id);
  const dist = (p: Node): number => {
    const o = centre(p.id);
    return Math.abs(o.x - c.x) + Math.abs(o.y - c.y);
  };
  const mine = (p: Node): number => (thread && (p.tabs ?? []).some((x) => isLinked(x) && x.thread === thread) ? 0 : 1);
  // The sort is stable, so equal ranks keep layout order.
  return [...cands].sort((x, y) => mine(x) - mine(y) || dist(x) - dist(y))[0];
}

/**
 * Where smart placement puts tb by its kind (Go's kindHost; docs/notes/placement-by-kind.md): a
 * pane holding a tab of its kind for its thread, after the last of them (rule "kind"); else, but
 * for a terminal, a pane holding a tab of its kind for any thread or none, at the end ("kind-any").
 * Open panes that can take tb, ranked from `own` (the thread's pane), else the focused pane.
 */
function kindHost(t: Tx, sp: Space, a: Area, own: Node | undefined, tb: Tab): { pane: Node; at: number; rule: string } | undefined {
  if (t.opts.no_smart_placement || tb.kind === "compose") return undefined;
  const all = panes(sp.root);
  const from = own ?? all.find((p) => p.id === sp.focus);
  if (!from) return undefined;
  const holding = (match: (x: Tab) => boolean): Node[] => all.filter((p) => !p.collapsed && (p.tabs ?? []).some(match) && canTake(sp, p, a, [tb]));
  const thread = isLinked(tb) ? (tb.thread ?? "") : "";
  if (thread) {
    const mine = (x: Tab): boolean => x.kind === tb.kind && isLinked(x) && x.thread === thread;
    const p = nearest(sp, a, from, thread, holding(mine));
    if (p) return { pane: p, at: (p.tabs ?? []).reduce((n, x, i) => (mine(x) ? i : n), -1) + 1, rule: "kind" };
  }
  if (tb.kind === "terminal") return undefined;
  const p = nearest(sp, a, from, thread, holding((x) => x.kind === tb.kind));
  return p ? { pane: p, at: (p.tabs ?? []).length, rule: "kind-any" } : undefined;
}

// ---- Threads open as (internal/layout modes.go, simplified: no remembered sets, no smart swap) ----

/** Single refuses --beside (Go's errSingleBeside). */
export const SINGLE_BESIDE =
  "threads open as single (setting layout.threads_open_as): a space shows one thread at a time, so a thread cannot open beside another; open it without beside to replace the thread shown, or set layout.threads_open_as to panes";

function threadLike(tb: Tab | undefined): boolean {
  return tb?.kind === "thread" || tb?.kind === "compose";
}

/** sp's panes, the most recently focused first, then the rest in layout order (Go's recentPanes). */
function recentPanes(sp: Space): Node[] {
  const all = panes(sp.root);
  const order: Node[] = [];
  for (const id of sp.mru ?? []) for (const p of all) if (tabIndex(p, id) >= 0 && !order.includes(p)) order.push(p);
  for (const p of all) if (!order.includes(p)) order.push(p);
  return order;
}

/** The target thread pane: the focused pane when it holds a thread, else the one focused most recently (Go's threadPane). */
function threadPane(sp: Space): Node | undefined {
  const fp = panes(sp.root).find((p) => p.id === sp.focus);
  if (fp && holdsThread(fp)) return fp;
  return recentPanes(sp).find(holdsThread);
}

/** The thread-like tab a pane shows: its active one, else the most recently focused, else the first (Go's occupant). */
function occupant(sp: Space, p: Node): Tab | undefined {
  const tabs = p.tabs ?? [];
  const act = tabs.find((tb) => tb.id === p.active);
  if (threadLike(act)) return act;
  for (const id of sp.mru ?? []) {
    const tb = tabs.find((x) => x.id === id);
    if (threadLike(tb)) return tb;
  }
  return tabs.find(threadLike);
}

/** Closes a thread-like tab as closing it closes it (the mock's close_thread for a thread). */
function shut(t: Tx, tb: Tab): Tab[] {
  if (tb.kind === "thread") return ops.close_thread(t, { op: "close_thread", thread: tb.thread ?? "" }).closed ?? [];
  return ops.close_tab(t, { op: "close_tab", tab: tb.id }).closed ?? [];
}

/** open_thread under Panes and Single (Go's openPanes): replace the target thread pane's thread, or a new pane where a place asks. */
function openPanes(t: Tx, o: Op, thread: string): Result {
  const single = t.opts.mode === "single";
  const a = areaOf(o);
  let sp: Space;
  let given: Node | undefined;
  if (str(o, "pane")) {
    const p = t.pane(str(o, "pane"));
    if (o.archived === true && t.spaceOf(thread) !== p.sp.id) ((t.st.threads ??= {})[thread] ??= { space: p.sp.id }).space = p.sp.id;
    if (t.spaceOf(thread) !== p.sp.id) fail("failed_precondition", `thread ${thread} lives in space ${t.spaceOf(thread)}, pane ${p.pane.id} is in ${p.sp.id}`);
    sp = p.sp;
    given = p.pane;
  } else {
    if (o.archived === true && t.spaceOf(thread) !== t.st.current_space) ((t.st.threads ??= {})[thread] ??= { space: t.st.current_space }).space = t.st.current_space;
    sp = t.space(t.spaceOf(thread));
  }
  const edgeAsked = edgeOf(o, false);
  let into: Node | undefined;
  let anchor: Node | undefined;
  let edge: Edge | "" = "";
  const beside = str(o, "beside");
  const parent = str(o, "parent");
  const paneOfThread = (th: string): Node | undefined => panes(sp.root).find((p) => (p.tabs ?? []).some((tb) => tb.kind === "thread" && tb.thread === th));
  if (beside) {
    if (single) fail("failed_precondition", SINGLE_BESIDE);
    anchor = panes(sp.root).find((p) => p.id === beside) ?? paneOfThread(beside) ?? fail("not_found", `beside "${beside}": no pane of space ${sp.id}, nor a thread open in it`);
    edge = "right";
  } else if (edgeAsked && !single) {
    anchor = given;
    edge = edgeAsked;
  } else if (!edgeAsked && given && holdsThread(given)) {
    into = given;
  } else if (!edgeAsked && given && (!single || !threadPane(sp))) {
    anchor = given;
    edge = "left";
  } else if (!given && parent && !single) {
    anchor = paneOfThread(parent);
    if (anchor) edge = "right";
  }
  if (!into && !anchor && !edge) into = threadPane(sp);
  const preview = o.preview === true && (o.archived === true || o.child === true || t.st.threads?.[thread]?.snoozed === true);
  const res: Result = { space: sp.id };
  const closed: Tab[] = [];
  const old = preview ? previewIn(sp) : null;
  if (old && old.pane !== into) {
    closed.push(...shut(t, old.tab));
    if (anchor && !panes(sp.root).includes(anchor)) {
      anchor = undefined;
      edge = "";
      into = threadPane(sp);
    }
  }
  const tb: Tab = { id: "", kind: "thread", thread };
  t.prepare(sp, tb);
  if (preview) tb.preview = true;
  let pane: Node;
  let fold = false;
  if (into) {
    const was = occupant(sp, into);
    if (was) {
      if (was.kind === "thread") {
        // Its linked tabs in the space close with it, by ownership (the mock remembers nothing).
        const going = [was.thread ?? ""];
        for (const p of panes(sp.root)) for (const x of [...(p.tabs ?? [])]) if (closesWith(t, sp, x, going, thread)) closed.push(...(ops.close_tab(t, { op: "close_tab", tab: x.id }).closed ?? []));
      }
      const tabs = into.tabs ?? [];
      tabs[tabIndex(into, was.id)] = tb;
      if (into.active === was.id) into.active = tb.id;
      forget(sp, was.id);
      closed.push(was);
    } else (into.tabs ??= []).push(tb);
    pane = into;
    res.rule = "replace";
  } else {
    pane = { t: "pane", id: t.newID("p-"), tabs: [tb], active: tb.id };
    if (!sp.root) sp.root = pane;
    else {
      if (anchor) insertBeside(sp, anchor.id, edge || "right", pane, undefined, t.newID("s-"));
      else toOuter(t, sp, pane, edge || "left", undefined, a.w, a.h);
      fold = !fitsSpace(sp, a);
    }
    res.rule = edge ? "edge" : "new";
  }
  t.show(sp, pane, tb.id, o.focus === true);
  if (fold) {
    pane.collapsed = true;
    res.collapsed = true;
  }
  return { ...res, pane: pane.id, tab: tb.id, ...(closed.length ? { closed } : {}) };
}

/**
 * new_thread with beside (Go's NewThread.beside): a composer in a new pane on the right of that
 * pane (or of that thread's pane), which keeps what it shows; the space's empty composer open
 * elsewhere moves there, one already in that pane is focused; folded without room; refused under
 * Single and with a pane.
 */
function newThreadBeside(t: Tx, o: Op, params: Record<string, string> | undefined): Result {
  const beside = str(o, "beside");
  if (str(o, "pane")) fail("invalid_argument", "beside is a place of its own: no pane");
  if (t.opts.mode === "single") fail("failed_precondition", SINGLE_BESIDE);
  let sp: Space;
  let anchor: Node;
  const found = t.st.spaces.flatMap((s) => panes(s.root).map((p) => ({ sp: s, pane: p }))).find((x) => x.pane.id === beside);
  if (found) {
    if (str(o, "space") && found.sp.id !== str(o, "space")) fail("invalid_argument", `pane ${found.pane.id} is not in space ${str(o, "space")}`);
    sp = found.sp;
    anchor = found.pane;
  } else {
    const s = t.space(str(o, "space"));
    sp = s;
    anchor = panes(s.root).find((p) => (p.tabs ?? []).some((tb) => tb.kind === "thread" && tb.thread === beside)) ?? fail("not_found", `beside "${beside}": no pane of space ${s.id}, nor a thread open in it`);
  }
  let tb: Tab = { id: "", kind: "compose", ...(params ? { params } : {}) };
  const same = t.prepare(sp, tb);
  if (same) {
    if (params) same.params = params;
    const from = t.findTab(same.id).pane;
    if (from === anchor) {
      t.show(sp, anchor, same.id, o.focus === true);
      return { space: sp.id, pane: anchor.id, tab: same.id, existing: true, rule: "1" };
    }
    detach(sp, from, same.id);
    tb = same;
  }
  const pane: Node = { t: "pane", id: t.newID("p-"), tabs: [tb], active: tb.id };
  insertBeside(sp, anchor.id, "right", pane, undefined, t.newID("s-"));
  const fold = !fitsSpace(sp, areaOf(o));
  t.show(sp, pane, tb.id, o.focus === true);
  if (fold) pane.collapsed = true;
  return { space: sp.id, pane: pane.id, tab: tb.id, rule: "edge", ...(fold ? { collapsed: true } : {}) };
}

/** Puts every space in the mode's form (Go's conform): one thread per pane, one thread pane per space under Single, other tabs out of a thread's pane into a new pane on its right. */
function conform(t: Tx, res: Result): void {
  const all: Conformed = { thread_tabs: 0, composers: 0, panes: 0, moved: 0, spaces: 0 };
  const closed: Tab[] = [];
  for (const sp of t.st.spaces) {
    const c: Conformed = { thread_tabs: 0, composers: 0, panes: 0, moved: 0, spaces: 0 };
    const close = (tb: Tab): void => {
      if (!panes(sp.root).some((p) => tabIndex(p, tb.id) >= 0)) return;
      closed.push(...shut(t, tb));
      if (tb.kind === "thread") c.thread_tabs++;
      else c.composers++;
    };
    for (const p of panes(sp.root)) {
      const keep = occupant(sp, p);
      if (keep) for (const tb of [...(p.tabs ?? [])]) if (tb !== keep && threadLike(tb)) close(tb);
    }
    if (t.opts.mode === "single") {
      const keep = threadPane(sp);
      for (const p of panes(sp.root)) {
        if (p === keep || !holdsThread(p)) continue;
        if ((p.tabs ?? []).length === 1) c.panes++;
        for (const tb of [...(p.tabs ?? [])]) if (threadLike(tb)) close(tb);
      }
    }
    const focused = focusedTab(sp);
    for (const p of panes(sp.root)) {
      if (!holdsThread(p) || (p.tabs ?? []).length < 2) continue;
      const keep = occupant(sp, p);
      if (!keep) continue;
      const others = (p.tabs ?? []).filter((tb) => tb !== keep);
      const active = p.active !== keep.id ? (p.active ?? "") : ((sp.mru ?? []).find((id) => others.some((tb) => tb.id === id)) ?? others[0]?.id ?? "");
      p.tabs = [keep];
      p.active = keep.id;
      const np: Node = { t: "pane", id: t.newID("p-"), tabs: others, active };
      insertBeside(sp, p.id, "right", np, undefined, t.newID("s-"));
      if (others.some((tb) => tb.id === focused)) {
        sp.focus = np.id;
        np.active = focused;
      }
      c.moved += others.length;
    }
    if (c.thread_tabs + c.composers + c.panes + c.moved > 0) c.spaces = 1;
    all.thread_tabs += c.thread_tabs;
    all.composers += c.composers;
    all.panes += c.panes;
    all.moved += c.moved;
    all.spaces += c.spaces;
  }
  if (all.thread_tabs + all.composers + all.panes + all.moved > 0) {
    res.conformed = all;
    res.closed = [...(res.closed ?? []), ...closed];
  }
}

/** What switching st to mode would change (Go's ConformPreview); nothing changes. */
export function conformPreview(st: State, mode: ThreadsOpenAs): Conformed {
  const none = { thread_tabs: 0, composers: 0, panes: 0, moved: 0, spaces: 0 };
  if (mode === "tabs") return none;
  return applyOp(st, { op: "conform" }, seqIds(), { mode }).result.conformed ?? none;
}

type OpFn = (t: Tx, o: Op) => Result;

/** The ops the mock runs, by internal/layout's names. */
/** Keeps tb when it is a preview (internal/layout preview.go). */
function keepTab(tb: Tab | undefined): void {
  if (tb) delete tb.preview;
}

/** Keeps the previews pane p carries: a pane moved keeps its tabs. */
function keepPane(p: Node): void {
  for (const tb of p.tabs ?? []) keepTab(tb);
}

/** Keeps thread's tab when it is a preview: one of its surfaces opened. */
function keepThread(st: State, thread: string | undefined): void {
  if (!thread) return;
  for (const sp of st.spaces) for (const p of panes(sp.root)) for (const tb of p.tabs ?? []) if (tb.kind === "thread" && tb.thread === thread) keepTab(tb);
}

/** The space's preview tab and its pane. */
function previewIn(sp: Space): { pane: Node; tab: Tab } | null {
  for (const p of panes(sp.root)) for (const tb of p.tabs ?? []) if (tb.preview) return { pane: p, tab: tb };
  return null;
}

const ops = {
  /** Nothing by itself: under Panes or Single applyOp conforms after it (Go's Conform). */
  conform(): Result {
    return {};
  },

  add_tab(t: Tx, o: Op): Result {
    let sp = t.space(str(o, "space"));
    let pane: Node | undefined;
    if (str(o, "pane")) {
      const p = t.pane(str(o, "pane"));
      if (str(o, "space") && p.sp !== sp) fail("invalid_argument", `pane ${p.pane.id} is not in space ${sp.id}`);
      sp = p.sp;
      pane = p.pane;
    }
    const tb = tabArg(o);
    const same = t.prepare(sp, tb);
    if (isLinked(tb)) keepThread(t.st, tb.thread);
    if (same) {
      const at = t.findTab(same.id);
      if (tb.params !== undefined) same.params = tb.params;
      if (tb.title) same.title = tb.title;
      t.show(at.sp, at.pane, same.id, o.focus === true);
      return { space: at.sp.id, pane: at.pane.id, tab: same.id, existing: true };
    }
    const a = areaOf(o);
    if (pane && !canTake(sp, pane, a, [tb])) fail("failed_precondition", NO_ROOM);
    pane ??= hostPane(sp, a, tb);
    if (!pane) {
      pane = { t: "pane", id: t.newID("p-"), tabs: [tb], active: tb.id };
      sp.root = pane;
    } else {
      const tabs = (pane.tabs ??= []);
      const index = num(o, "index");
      const at = index ?? tabIndex(pane, pane.active) + 1;
      tabs.splice(clampIndex(at, tabs.length), 0, tb);
    }
    t.show(sp, pane, tb.id, o.focus === true);
    return { space: sp.id, pane: pane.id, tab: tb.id };
  },

  split_pane(t: Tx, o: Op): Result {
    const edge = edgeOf(o, true) as Edge;
    const { sp, pane: target } = t.pane(str(o, "pane"));
    const tb = tabArg(o);
    const same = t.prepare(sp, tb);
    if (same) fail("already_exists", `${same.key ?? ""} is already open as ${same.id}`);
    if (isLinked(tb)) keepThread(t.st, tb.thread);
    const np: Node = { t: "pane", id: t.newID("p-"), tabs: [tb], active: tb.id };
    insertBeside(sp, target.id, edge, np, num(o, "frac"), t.newID("s-"));
    needRoom(sp, areaOf(o));
    t.show(sp, np, tb.id, o.focus === true);
    return { space: sp.id, pane: np.id, tab: tb.id };
  },

  move_tab(t: Tx, o: Op): Result {
    const { sp: from, pane: src, tab: tb } = t.tab(str(o, "tab"));
    const edge = edgeOf(o, false);
    let to = from;
    if (str(o, "space")) to = t.space(str(o, "space"));
    let target: Node | undefined;
    if (str(o, "pane")) {
      const p = t.pane(str(o, "pane"));
      if (str(o, "space") && p.sp !== to) fail("invalid_argument", `pane ${p.pane.id} is not in space ${to.id}`);
      to = p.sp;
      target = p.pane;
    }
    if (to !== from) {
      if (tb.kind === "thread") fail("failed_precondition", `thread tab ${tb.id}: a thread moves to another space with its linked tabs`);
      const k = identify(tb).kind;
      const same = t.sameTab(to, k, tb.key ?? "", tb.id);
      if (same) fail("already_exists", `${tb.key ?? ""} is already open in space ${to.id} as ${same.id}`);
    }
    const wasFocused = focusedTab(from) === tb.id;
    const index = num(o, "index");
    const a = areaOf(o);
    // The tab joins a pane whose minimum it raises: the result must then fit.
    let raised = false;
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
      const into = target;
      let at = index ?? (into.tabs ?? []).length;
      if (into === src) {
        const i = tabIndex(src, tb.id);
        if (i < at) at--;
        src.tabs?.splice(i, 1);
      } else {
        raised = !into.collapsed && raises(into, [tb]);
        detach(from, src, tb.id);
      }
      const tabs = (into.tabs ??= []);
      tabs.splice(clampIndex(at, tabs.length), 0, tb);
    } else if (edge) {
      detach(from, src, tb.id);
      target = { t: "pane", id: t.newID("p-"), tabs: [tb], active: tb.id };
      toOuter(t, to, target, edge, num(o, "frac"), num(o, "w") ?? 0, num(o, "h") ?? 0);
    } else {
      if (to === from) fail("invalid_argument", "move_tab needs a pane, an edge or another space");
      detach(from, src, tb.id);
      target = hostPane(to, a, tb);
      if (target) raised = !target.collapsed && raises(target, [tb]);
      if (!target) {
        target = { t: "pane", id: t.newID("p-"), tabs: [tb] };
        to.root = target;
      } else {
        const tabs = (target.tabs ??= []);
        tabs.splice(tabIndex(target, target.active) + 1, 0, tb);
      }
    }
    if (edge || raised) needRoom(to, a);
    if (to !== from) {
      forget(from, tb.id);
      if (wasFocused) refocus(from);
    }
    keepTab(tb); // a tab moved is kept
    t.focusTab(to, target, tb.id);
    return { space: to.id, pane: target.id, tab: tb.id };
  },

  move_pane(t: Tx, o: Op): Result {
    const { sp: from, pane } = t.pane(str(o, "pane"));
    if (str(o, "space")) {
      if (str(o, "target") || str(o, "edge")) fail("invalid_argument", "move_pane takes a space or a target and edge, not both");
      const to = t.space(str(o, "space"));
      if (to === from) fail("invalid_argument", `pane ${pane.id} is already in space ${to.id}`);
      // Whole, in one step: each thread whose tab it holds lives in the target now and takes its
      // other linked tabs in the old space along, placed by the rules (internal/layout ops_tree.go).
      const ids: string[] = [];
      const threads: string[] = [];
      for (const tb of pane.tabs ?? []) {
        if (tb.kind === "thread") threads.push(tb.thread ?? "");
        const same = t.sameTab(to, identify(tb).kind, tb.key ?? "", tb.id);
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
        for (const p of panes(from.root))
          for (const tb of [...(p.tabs ?? [])]) {
            if (!isLinked(tb) || tb.thread !== th) continue;
            wasFocused ||= focusedTab(from) === tb.id;
            detach(from, p, tb.id);
            forget(from, tb.id);
            follow.push(tb);
          }
        ((t.st.threads ??= {})[th] ??= { space: to.id }).space = to.id;
      }
      if (wasFocused) refocus(from);
      if (!to.root) to.root = pane;
      else insertBeside(to, to.focus ?? "", "right", pane, DEFAULT_FRAC, t.newID("s-"));
      needRoom(to, areaOf(o));
      focusTab(to, pane, pane.active ?? "");
      const res: Result = { space: to.id, pane: pane.id, tab: pane.active };
      const closed: Tab[] = [];
      for (const tb of follow) {
        if (t.sameTab(to, identify(tb).kind, tb.key ?? "", tb.id)) {
          closed.push(tb);
          continue;
        }
        place(t, to, null, tb, false, areaOf(o));
      }
      focusTab(to, pane, pane.active ?? "");
      if (closed.length) res.closed = closed;
      return res;
    }
    const edge = edgeOf(o, true) as Edge;
    if (!str(o, "target")) {
      removeNode(from, pane.id);
      toOuter(t, from, pane, edge, num(o, "frac"), num(o, "w") ?? 0, num(o, "h") ?? 0);
    } else {
      const { sp: tsp, pane: target } = t.pane(str(o, "target"));
      if (tsp !== from || target === pane) fail("invalid_argument", `pane ${pane.id} cannot move beside ${target.id}`);
      removeNode(from, pane.id);
      insertBeside(from, target.id, edge, pane, num(o, "frac"), t.newID("s-"));
    }
    needRoom(from, areaOf(o));
    keepPane(pane);
    focusTab(from, pane, pane.active ?? "");
    return { space: from.id, pane: pane.id, tab: pane.active };
  },

  merge_pane(t: Tx, o: Op): Result {
    const { sp, pane } = t.pane(str(o, "pane"));
    const { sp: tsp, pane: target } = t.pane(str(o, "target"));
    if (tsp !== sp || target === pane) fail("invalid_argument", `pane ${pane.id} cannot merge into ${target.id}`);
    const raised = !target.collapsed && raises(target, pane.tabs ?? []);
    keepPane(pane);
    removeNode(sp, pane.id);
    const tabs = (target.tabs ??= []);
    const index = num(o, "index");
    const at = index === undefined ? tabs.length : clampIndex(index, tabs.length);
    tabs.splice(at, 0, ...(pane.tabs ?? []));
    if (raised) needRoom(sp, areaOf(o));
    t.focusTab(sp, target, pane.active ?? "");
    return { space: sp.id, pane: target.id, tab: pane.active };
  },

  swap_pane(t: Tx, o: Op): Result {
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
  },

  close_tab(t: Tx, o: Op): Result {
    const { sp, pane, tab } = t.tab(str(o, "tab"));
    const wasFocused = focusedTab(sp) === tab.id;
    detach(sp, pane, tab.id);
    forget(sp, tab.id);
    if (wasFocused) refocus(sp);
    return { space: sp.id, closed: [tab] };
  },

  /**
   * Go's close_other_tabs (internal/layout close_others.go): every tab of the tab's pane but it
   * closes, threads among them first with their linked tabs (the mock remembers nothing, so they
   * close; the tab kept stays). The tab kept is its pane's active tab and takes the focus when the
   * focus was in its pane.
   */
  close_other_tabs(t: Tx, o: Op): Result {
    const { sp, pane, tab: keep } = t.tab(str(o, "tab"));
    const res: Result = { space: sp.id, pane: pane.id, tab: keep.id };
    if ((pane.tabs ?? []).length <= 1) return res;
    const here = sp.focus === pane.id;
    const closing = (pane.tabs ?? []).filter((tb) => tb.id !== keep.id && tb.kind === "thread").map((tb) => tb.thread ?? "");
    for (const p of panes(sp.root))
      for (const x of [...(p.tabs ?? [])]) if (x.id !== keep.id && x.kind !== "thread" && p !== pane && closesWith(t, sp, x, closing)) ops.close_tab(t, { op: "close_tab", tab: x.id });
    const gone = (pane.tabs ?? []).filter((tb) => tb.id !== keep.id);
    pane.tabs = [keep];
    pane.active = keep.id;
    forget(sp, ...gone.map((tb) => tb.id));
    if (here) focusTab(sp, pane, keep.id);
    return { ...res, closed: gone };
  },

  close_pane(t: Tx, o: Op): Result {
    const { sp, pane: target } = t.pane(str(o, "pane"));
    const own = (target.tabs ?? []).filter((tb) => tb.kind === "thread");
    const next = str(o, "next");
    if (own.length > 0 && nextFits(t, sp, own.map((tb) => tb.thread ?? ""), next)) {
      // Go's paneForNext (next_thread.go): the pane's tabs all close, next's is its one tab. Linked tabs
      // close by ownership, every thread of the pane closing in the one step and next counting as open.
      const closing = own.map((tb) => tb.thread ?? "");
      for (const p of panes(sp.root)) for (const x of [...(p.tabs ?? [])]) if (closesWith(t, sp, x, closing, next)) ops.close_tab(t, { op: "close_tab", tab: x.id });
      const gone = [...(target.tabs ?? [])];
      const tb: Tab = { id: "", kind: "thread", thread: next };
      target.tabs = [];
      t.prepare(sp, tb);
      target.tabs = [tb];
      target.active = tb.id;
      const mru = sp.mru ?? [];
      const k = mru.findIndex((m) => gone.some((g) => g.id === m));
      if (k >= 0) mru[k] = tb.id;
      forget(sp, ...gone.map((g) => g.id));
      return { space: sp.id, closed: [...own, ...gone.filter((g) => !own.includes(g))], next };
    }
    const closed: Tab[] = [];
    // Each thread tab closes as close_thread closes it, first (the mock's: nothing is remembered).
    for (const tb of [...(t.pane(str(o, "pane")).pane.tabs ?? [])]) if (tb.kind === "thread") closed.push(...(ops.close_thread(t, { op: "close_thread", thread: tb.thread ?? "" }).closed ?? []));
    const pane = panes(sp.root).find((p) => p.id === str(o, "pane"));
    if (!pane) return { space: sp.id, closed };
    const wasFocused = sp.focus === pane.id;
    const ids = (pane.tabs ?? []).map((tb) => tb.id);
    dropPane(sp, pane.id);
    forget(sp, ...ids);
    if (wasFocused) refocus(sp);
    return { space: sp.id, closed: [...closed, ...(pane.tabs ?? [])] };
  },

  set_sizes(t: Tx, o: Op): Result {
    const id = str(o, "split");
    const sp = t.st.spaces.find((x) => splits(x.root).some((n) => n.id === id));
    const split = sp && splits(sp.root).find((n) => n.id === id);
    if (!sp || !split) fail("not_found", `split "${id}"`);
    const sizes = Array.isArray(o.sizes) ? (o.sizes as number[]) : [];
    if (sizes.length !== (split.kids ?? []).length) fail("invalid_argument", `split ${split.id} has ${String((split.kids ?? []).length)} children, got ${String(sizes.length)} sizes`);
    let tot = 0;
    for (const s of sizes) {
      if (!(s > 0) || !Number.isFinite(s)) fail("invalid_argument", `size ${String(s)}`);
      tot += s;
    }
    if (!Number.isFinite(tot)) fail("invalid_argument", "sizes too large");
    split.sizes = sizes.map((s) => s / tot);
    return { space: sp.id };
  },

  focus_tab(t: Tx, o: Op): Result {
    const { sp, pane, tab } = t.tab(str(o, "tab"));
    t.focusTab(sp, pane, tab.id);
    t.st.current_space = sp.id;
    return { space: sp.id, pane: pane.id, tab: tab.id };
  },

  focus_pane(t: Tx, o: Op): Result {
    const { sp, pane } = t.pane(str(o, "pane"));
    focusTab(sp, pane, pane.active ?? "");
    t.st.current_space = sp.id;
    return { space: sp.id, pane: pane.id, tab: pane.active };
  },

  set_tab_params(t: Tx, o: Op): Result {
    const { sp, pane, tab } = t.tab(str(o, "tab"));
    const next: Tab = structuredClone(tab);
    const params = o.params;
    const given = params && typeof params === "object" ? { ...(params as Record<string, string>) } : undefined;
    if (given) next.params = given;
    else delete next.params;
    // A composer's draft param is the draft ops' own: kept when left out, refused when changed.
    const id = draftOf(tab);
    if (tab.kind === "compose" && (given?.draft ?? "") !== id) {
      if (given?.draft || !id) fail("invalid_argument", "a composer's draft changes only through the draft ops");
      next.params = { ...given, draft: id };
    }
    if (typeof o.title === "string") next.title = o.title;
    const { kind, key } = identify(next);
    const same = t.sameTab(sp, kind, key, tab.id);
    if (same) fail("already_exists", `${key} is already open as ${same.id}`);
    next.key = key;
    Object.assign(tab, next);
    if (!next.params) delete tab.params;
    return { space: sp.id, pane: pane.id, tab: tab.id };
  },

  rename_tab(t: Tx, o: Op): Result {
    const { sp, pane, tab } = t.tab(str(o, "tab"));
    if (!identityKindOf(tab.kind)?.renameable) fail("failed_precondition", `a ${tab.kind} tab takes no name`);
    tab.name = str(o, "name").trim();
    return { space: sp.id, pane: pane.id, tab: tab.id };
  },

  /** internal/layout closes_with.go: a linked tab's "Closes with thread" switch. */
  set_closes_with_thread(t: Tx, o: Op): Result {
    const at = t.tab(str(o, "tab"));
    if (!isLinked(at.tab)) fail("invalid_argument", `tab ${at.tab.id} is not linked to a thread`);
    if (o.on === true) delete at.tab.stays;
    else at.tab.stays = true;
    return { space: at.sp.id, pane: at.pane.id, tab: at.tab.id };
  },

  /** internal/layout preview.go: a preview tab, or a thread's tab, kept. */
  keep_tab(t: Tx, o: Op): Result {
    const tab = str(o, "tab");
    const thread = str(o, "thread");
    if (!tab === !thread) fail("invalid_argument", "keep_tab takes a tab or a thread");
    let id = tab;
    if (thread) {
      for (const sp of t.st.spaces) for (const p of panes(sp.root)) for (const tb of p.tabs ?? []) if (tb.kind === "thread" && tb.thread === thread) id = tb.id;
      if (!id) fail("not_found", `thread "${thread}" has no open tab`);
    }
    const at = t.tab(id);
    keepTab(at.tab);
    return { space: at.sp.id, pane: at.pane.id, tab: at.tab.id };
  },

  // ---- Terminals (internal/layout/terminals.go) ----

  set_quick(t: Tx, o: Op): Result {
    const thread = str(o, "thread");
    if (!thread) fail("invalid_argument", "no thread given");
    const height = num(o, "height") ?? 0;
    if (height < 0 || !Number.isFinite(height) || height > 1e6) fail("invalid_argument", `quick terminal height ${String(height)}`);
    const open = o.open === true;
    const threads = t.st.threads ?? {};
    let ts = threads[thread];
    if (!ts && !open && height === 0) return {};
    if (open) keepThread(t.st, thread);
    if (!ts) {
      ts = { space: t.spaceOf(thread) };
      t.st.threads = { ...threads, [thread]: ts };
    }
    const q: { open: boolean; height?: number; ran?: string } = { open };
    const kept = ts.quick?.height ?? 0;
    if (height > 0) q.height = height;
    else if (kept > 0) q.height = kept;
    // Its "Run again" line stays unless the op drops it (Go's SetQuick.ForgetRan).
    if (ts.quick?.ran && o.forget_ran !== true) q.ran = ts.quick.ran;
    if (q.open || q.height || q.ran) ts.quick = q;
    else delete ts.quick;
    // Go's prune: a record that stores nothing the default would not give goes.
    if (!ts.quick && !ts.remembered && Object.keys(ts.last ?? {}).length === 0 && ts.info === undefined && !ts.snoozed && ts.space === t.st.default_space) {
      const rest = Object.fromEntries(Object.entries(t.st.threads ?? {}).filter(([id]) => id !== thread));
      if (Object.keys(rest).length > 0) t.st.threads = rest;
      else delete t.st.threads;
    }
    return {};
  },

  // ---- A pane the user collapses (internal/layout/collapse.go) ----

  set_collapsed(t: Tx, o: Op): Result {
    const { sp, pane } = t.pane(str(o, "pane"));
    if (o.collapsed !== true) {
      delete pane.collapsed;
      focusTab(sp, pane, pane.active ?? "");
      t.st.current_space = sp.id;
      return { space: sp.id, pane: pane.id, tab: pane.active };
    }
    if (pane.collapsed) return { space: sp.id, pane: pane.id };
    if (lastOpen(sp, pane.id)) fail("failed_precondition", `pane ${pane.id} is the last open pane of its space`);
    pane.collapsed = true;
    if (sp.focus === pane.id) refocus(sp);
    return { space: sp.id, pane: pane.id };
  },

  // ---- A thread's info card (internal/layout/info.go) ----

  set_info(t: Tx, o: Op): Result {
    const thread = str(o, "thread");
    if (!thread) fail("invalid_argument", "no thread given");
    const threads = t.st.threads ?? {};
    const ts = threads[thread] ?? { space: t.spaceOf(thread) };
    ts.info = o.open === true;
    t.st.threads = { ...threads, [thread]: ts };
    return {};
  },

  new_space(t: Tx, o: Op): Result {
    let name = str(o, "name").trim();
    if (!name) {
      for (let n = t.st.spaces.length + 1; ; n++) {
        if (!t.st.spaces.some((s) => s.name === `Space ${String(n)}`)) {
          name = `Space ${String(n)}`;
          break;
        }
      }
    }
    const sp: Space = { id: t.newID("sp-"), name, root: null };
    t.st.spaces.push(sp);
    if (o.switch === true) t.st.current_space = sp.id;
    return { space: sp.id };
  },

  rename_space(t: Tx, o: Op): Result {
    const sp = t.spaceByID(str(o, "space"));
    const name = str(o, "name").trim();
    if (!name) fail("invalid_argument", "a space needs a name");
    sp.name = name;
    return { space: sp.id };
  },

  remove_space(t: Tx, o: Op): Result {
    const sp = t.spaceByID(str(o, "space"));
    if (t.st.spaces.length < 2) fail("failed_precondition", "the last space cannot be removed");
    const i = t.st.spaces.indexOf(sp);
    const to = str(o, "to") || (t.st.spaces[i > 0 ? i - 1 : 1]?.id ?? "");
    if (to === sp.id) fail("invalid_argument", `space ${sp.id} cannot move its threads to itself`);
    const closed = panes(sp.root).flatMap((p) => p.tabs ?? []);
    const target = t.spaceByID(to);
    if (sp.drafts?.length) target.drafts = [...sp.drafts, ...(target.drafts ?? [])];
    // Its threads move, closed, keeping what they remember (Go also puts their linked tabs
    // here into their sets, which the mock does not port).
    for (const ts of Object.values(t.st.threads ?? {})) {
      if (ts.space !== sp.id) continue;
      ts.space = to;
      delete ts.last;
    }
    if (t.st.default_space === sp.id) t.st.default_space = to;
    if (t.st.current_space === sp.id) t.st.current_space = to;
    t.st.spaces.splice(i, 1);
    return { space: to, closed };
  },

  reorder_spaces(t: Tx, o: Op): Result {
    const order = Array.isArray(o.order) ? (o.order as string[]) : [];
    if (order.length !== t.st.spaces.length) fail("invalid_argument", `order names ${String(order.length)} spaces of ${String(t.st.spaces.length)}`);
    const next: Space[] = [];
    for (const id of order) {
      const sp = t.st.spaces.find((s) => s.id === id);
      if (!sp || next.includes(sp)) fail("invalid_argument", `order names "${id}" twice or not at all`);
      next.push(sp);
    }
    t.st.spaces = next;
    return {};
  },

  switch_space(t: Tx, o: Op): Result {
    const sp = t.spaceByID(str(o, "space"));
    t.st.current_space = sp.id;
    return { space: sp.id };
  },

  // ---- Thread ops, simplified (not pinned to the cases; the rules are Go's) ----

  open_thread(t: Tx, o: Op): Result {
    const thread = str(o, "thread");
    if (!thread) fail("invalid_argument", "no thread given");
    const edge = edgeOf(o, false);
    const index = num(o, "index");
    if (index !== undefined && (!str(o, "pane") || edge)) fail("invalid_argument", "an index is a place in a pane's strip: give the pane and no edge");
    if (str(o, "compose") && (edge || index !== undefined)) fail("invalid_argument", "a thread sent from a composer takes its place");
    const asked = o.preview === true;
    if (asked && (str(o, "pane") || edge || index !== undefined || str(o, "compose"))) fail("invalid_argument", "a preview opens where a thread's tab opens: no pane, edge, index or composer");
    if (o.snoozed === true) ((t.st.threads ??= {})[thread] ??= { space: t.spaceOf(thread) }).snoozed = true;
    for (const sp of t.st.spaces)
      for (const p of panes(sp.root))
        for (const tb of p.tabs ?? [])
          if (tb.kind === "thread" && tb.thread === thread) {
            if (!asked) keepTab(tb);
            t.show(sp, p, tb.id, o.focus === true);
            return { space: sp.id, pane: p.id, tab: tb.id, existing: true };
          }
    if ((t.opts.mode === "panes" || t.opts.mode === "single") && !str(o, "compose")) return openPanes(t, o, thread);
    // A preview (Go's preview.go, simplified): the space's last preview goes; in the pane the new
    // one opens in, the new one takes its place.
    const preview = asked && (o.archived === true || o.child === true || t.st.threads?.[thread]?.snoozed === true);
    if (preview) {
      if (o.archived === true && t.spaceOf(thread) !== t.st.current_space) ((t.st.threads ??= {})[thread] ??= { space: t.st.current_space }).space = t.st.current_space;
      const sp = t.space(t.spaceOf(thread));
      const old = previewIn(sp);
      const host = threadHost(t, sp, areaOf(o), { id: "", kind: "thread", thread }).pane;
      if (old && host === old.pane) {
        const tb: Tab = { id: t.newID("t-"), kind: "thread", thread, key: `thread:${thread}`, preview: true };
        const tabs = old.pane.tabs ?? [];
        tabs[tabIndex(old.pane, old.tab.id)] = tb;
        if (old.pane.active === old.tab.id) old.pane.active = tb.id;
        forget(sp, old.tab.id);
        t.show(sp, old.pane, tb.id, o.focus === true);
        return { space: sp.id, pane: old.pane.id, tab: tb.id, closed: [old.tab], rule: "preview" };
      }
      const closed = old ? ops.close_tab(t, { op: "close_tab", tab: old.tab.id }).closed : undefined;
      const res = ops.open_thread(t, { ...o, preview: false, archived: false });
      t.tab(res.tab).tab.preview = true;
      return closed ? { ...res, closed: [...closed, ...(res.closed ?? [])] } : res;
    }
    // Sent from a composer (or opened in a space whose only tab is its empty composer): the
    // thread's tab takes the composer's place, and a draft ends.
    let compose: { sp: Space; pane: Node; tab: Tab } | null = null;
    if (str(o, "compose")) {
      compose = t.tab(str(o, "compose"));
      if (compose.tab.kind !== "compose") fail("invalid_argument", `tab ${compose.tab.id} is not a composer`);
      if (t.spaceOf(thread) !== compose.sp.id) ((t.st.threads ??= {})[thread] ??= { space: compose.sp.id }).space = compose.sp.id;
    } else if (!str(o, "pane")) {
      // An archived thread lives in no space: it opens in the current one (Go's Archived).
      if (o.archived === true && t.spaceOf(thread) !== t.st.current_space) ((t.st.threads ??= {})[thread] ??= { space: t.st.current_space }).space = t.st.current_space;
      const sp = t.space(t.spaceOf(thread));
      const ps = panes(sp.root);
      const only = ps.length === 1 && ps[0]?.tabs?.length === 1 ? ps[0].tabs[0] : undefined;
      if (ps[0] && only?.kind === "compose" && !draftOf(only)) compose = { sp, pane: ps[0], tab: only };
    }
    if (compose) {
      const tb: Tab = { id: t.newID("t-"), kind: "thread", thread, key: `thread:${thread}` };
      const tabs = compose.pane.tabs ?? [];
      tabs[tabIndex(compose.pane, compose.tab.id)] = tb;
      if (compose.pane.active === compose.tab.id) compose.pane.active = tb.id;
      forget(compose.sp, compose.tab.id);
      t.show(compose.sp, compose.pane, tb.id, o.focus === true);
      const draft = draftOf(compose.tab);
      if (draft) unlistDraft(t.st, draft);
      return { space: compose.sp.id, pane: compose.pane.id, tab: tb.id, closed: [compose.tab], rule: "compose", ...(draft ? { draft } : {}) };
    }
    if (str(o, "pane") && o.archived === true) {
      const psp = t.pane(str(o, "pane")).sp;
      if (t.spaceOf(thread) !== psp.id) ((t.st.threads ??= {})[thread] ??= { space: psp.id }).space = psp.id;
    }
    const sp = t.space(t.spaceOf(thread));
    let pane: Node | undefined;
    if (str(o, "pane")) {
      const p = t.pane(str(o, "pane"));
      if (p.sp !== sp) fail("failed_precondition", `pane ${p.pane.id} is not in thread ${thread}'s space ${sp.id}`);
      pane = p.pane;
    }
    if (edge && (pane ?? panes(sp.root).find((p) => p.id === sp.focus))) {
      // A new pane on a pane's edge, or on the edge of the whole pane area (Go's Edge).
      const tb: Tab = { id: "", kind: "thread", thread };
      t.prepare(sp, tb);
      const np: Node = { t: "pane", id: t.newID("p-"), tabs: [tb], active: tb.id };
      if (pane) insertBeside(sp, pane.id, edge, np, undefined, t.newID("s-"));
      else toOuter(t, sp, np, edge, undefined, num(o, "w") ?? 0, num(o, "h") ?? 0);
      needRoom(sp, areaOf(o));
      t.show(sp, np, tb.id, o.focus === true);
      return { space: sp.id, pane: np.id, tab: tb.id, rule: "edge" };
    }
    // Nothing chose a pane: where a thread's own tab opens (Go's threadHost).
    const host = pane ? null : threadHost(t, sp, areaOf(o), { id: "", kind: "thread", thread });
    const target = pane ?? (host?.near ? host.pane : undefined);
    const res = ops.add_tab(t, { op: "add_tab", space: sp.id, ...(target ? { pane: target.id } : {}), ...(index !== undefined ? { index } : {}), tab: { id: "", kind: "thread", thread }, focus: o.focus === true, ...areaOf(o) });
    return host ? { ...res, rule: host.near ? "near" : "focused" } : res;
  },

  close_thread(t: Tx, o: Op): Result {
    const thread = str(o, "thread");
    const sp = t.space(t.spaceOf(thread));
    let own: Tab | null = null;
    // Go's next (next_thread.go): the window's next thread takes its place, counting as open for the
    // linked tabs it owns; next_only closes only then.
    const next = str(o, "next");
    const fits = nextFits(t, sp, [thread], next);
    const linked: string[] = [];
    for (const p of panes(sp.root))
      for (const tb of p.tabs ?? []) {
        if (tb.kind === "thread" && tb.thread === thread) own = tb;
        else if (closesWith(t, sp, tb, [thread], fits ? next : "") === thread) linked.push(tb.id);
      }
    if (!own) return { space: sp.id };
    if (!fits && o.next_only === true) return {};
    for (const id of linked) ops.close_tab(t, { op: "close_tab", tab: id });
    if (fits) {
      const { pane } = t.tab(own.id);
      nextInPlace(t, sp, pane, own.id, next);
      return { space: sp.id, pane: pane.id, tab: own.id, closed: [own], next };
    }
    return ops.close_tab(t, { op: "close_tab", tab: own.id });
  },

  /**
   * Simplified (plan 2.14): the thread's tab and its linked tabs in its space go to the target
   * space; the thread's tab after the target's focused pane's active tab (a new pane when the space
   * has none), each linked tab by the mock's placement beside it. Linked tabs dragged to another
   * space stay there. The current space does not change.
   */
  move_thread(t: Tx, o: Op): Result {
    const thread = str(o, "thread");
    if (!thread) fail("invalid_argument", "no thread given");
    const to = t.spaceByID(str(o, "space"));
    const from = t.space(t.spaceOf(thread));
    if (from === to) fail("invalid_argument", `thread ${thread} already lives in space ${to.id}`);
    const linked: Tab[] = [];
    let own: Tab | null = null;
    let wasFocused = false;
    for (const p of panes(from.root))
      for (const tb of p.tabs ?? []) {
        if (tb.kind === "thread" && tb.thread === thread) own = tb;
        else if (isLinked(tb) && tb.thread === thread) linked.push(tb);
      }
    for (const tb of [...linked, ...(own ? [own] : [])]) {
      const at = t.findTab(tb.id);
      wasFocused ||= focusedTab(from) === tb.id;
      detach(from, at.pane, tb.id);
      forget(from, tb.id);
    }
    if (wasFocused) refocus(from);
    ((t.st.threads ??= {})[thread] ??= { space: to.id }).space = to.id;
    const res: Result = { space: to.id };
    if (own) {
      let pane = panes(to.root).find((p) => p.id === to.focus);
      if (!pane) {
        pane = { t: "pane", id: t.newID("p-"), tabs: [own] };
        to.root = pane;
      } else (pane.tabs ??= []).splice(tabIndex(pane, pane.active) + 1, 0, own);
      focusTab(to, pane, own.id);
      res.pane = pane.id;
      res.tab = own.id;
    }
    const closed: Tab[] = [];
    for (const tb of linked) {
      if (t.sameTab(to, identify(tb).kind, tb.key ?? "", tb.id)) {
        closed.push(tb);
        continue;
      }
      place(t, to, null, tb, false);
    }
    if (closed.length) res.closed = closed;
    return res;
  },

  open_surface(t: Tx, o: Op): Result {
    const tb = tabArg(o);
    if (tb.kind === "thread") fail("invalid_argument", "a thread's own tab opens with open_thread");
    let sp: Space;
    let chosen: Node | null = null;
    if (str(o, "pane")) {
      const p = t.pane(str(o, "pane"));
      if (str(o, "space") && p.sp.id !== str(o, "space")) fail("invalid_argument", `pane ${p.pane.id} is not in space ${str(o, "space")}`);
      sp = p.sp;
      chosen = p.pane;
    } else if (str(o, "space")) sp = t.space(str(o, "space"));
    else sp = t.space(isLinked(tb) ? t.spaceOf(tb.thread) : "");
    // behind: a tab the user is typing in keeps showing when the tab lands in its pane.
    const behind = str(o, "behind");
    const keep = behind && o.focus !== true ? t.findTabOrNull(behind) : null;
    const shown = keep?.pane.active === behind ? keep.pane : null;
    // "Closes with thread" starts off for the user's new linked tab while no owner of it is open in the
    // space (Go's OpenSurface.User); an open tab keeps its own.
    delete tb.stays;
    if (o.user === true && isLinked(tb) && !owners(t, tb.thread ?? "").some((own) => threadOpenIn(sp, own))) tb.stays = true;
    const res = place(t, sp, chosen, tb, o.focus === true, areaOf(o));
    if (shown && res.pane === shown.id && tabIndex(shown, behind) >= 0) shown.active = behind;
    return res;
  },

  // ---- Drafts (internal/layout/drafts.go) ----

  new_thread(t: Tx, o: Op): Result {
    const params = o.params && typeof o.params === "object" ? { ...(o.params as Record<string, string>) } : undefined;
    if (params?.draft) fail("invalid_argument", "new_thread opens the empty composer; a draft opens with open_draft");
    if (str(o, "beside")) return newThreadBeside(t, o, params);
    return ops.open_surface(t, { op: "open_surface", space: str(o, "space"), pane: str(o, "pane"), tab: { id: "", kind: "compose", ...(params ? { params } : {}) }, focus: o.focus === true, ...areaOf(o) });
  },

  start_draft(t: Tx, o: Op): Result {
    const { sp, pane, tab } = t.tab(str(o, "tab"));
    if (tab.kind !== "compose") fail("invalid_argument", `tab ${tab.id} is a ${tab.kind} tab, not a composer`);
    const was = draftOf(tab);
    if (was) fail("failed_precondition", `composer ${tab.id} is already draft ${was}`);
    const given = str(o, "draft");
    const id = given.trim();
    if (!given) {
      // A new id below.
    } else if (id !== given) fail("invalid_argument", `draft id "${given}" has spaces around it`);
    else if (usedIds(t.st).has(id)) fail("already_exists", `draft id "${id}"`);
    const draft = given ? id : t.newID("d-");
    tab.params = { ...tab.params, draft };
    tab.key = identify(tab).key;
    const params = draftParams(tab.params);
    sp.drafts = [{ id: draft, label: draftLabel(str(o, "label")), ...(params ? { params } : {}) }, ...(sp.drafts ?? [])];
    return { space: sp.id, pane: pane.id, tab: tab.id, draft };
  },

  label_draft(t: Tx, o: Op): Result {
    const { sp, draft } = needDraft(t, str(o, "draft"));
    draft.label = draftLabel(str(o, "label"));
    const open = draftTab(t.st, draft.id);
    return { space: sp.id, draft: draft.id, ...(open ? { pane: open.pane.id, tab: open.tab.id } : {}) };
  },

  clear_draft(t: Tx, o: Op): Result {
    const { sp, draft } = needDraft(t, str(o, "draft"));
    unlistDraft(t.st, draft.id);
    const res: Result = { space: sp.id, draft: draft.id };
    const open = draftTab(t.st, draft.id);
    if (!open) return res;
    let pane = open.pane;
    const empty = emptyComposer(sp);
    if (empty) {
      if (focusedTab(sp) !== open.tab.id) {
        detach(sp, open.pane, open.tab.id);
        forget(sp, open.tab.id);
        return { ...res, closed: [open.tab], pane: empty.pane.id, tab: empty.tab.id };
      }
      detach(sp, empty.pane, empty.tab.id);
      forget(sp, empty.tab.id);
      res.closed = [empty.tab];
      pane = t.findTab(open.tab.id).pane;
    }
    const params = draftParams(open.tab.params);
    if (params) open.tab.params = params;
    else delete open.tab.params;
    open.tab.key = "compose";
    return { ...res, pane: pane.id, tab: open.tab.id };
  },

  discard_draft(t: Tx, o: Op): Result {
    const { sp, draft } = needDraft(t, str(o, "draft"));
    unlistDraft(t.st, draft.id);
    const res: Result = { space: sp.id, draft: draft.id };
    const open = draftTab(t.st, draft.id);
    if (open) {
      const wasFocused = focusedTab(sp) === open.tab.id;
      detach(sp, open.pane, open.tab.id);
      forget(sp, open.tab.id);
      if (wasFocused) refocus(sp);
      res.closed = [open.tab];
    }
    return res;
  },

  open_draft(t: Tx, o: Op): Result {
    const { sp, draft } = needDraft(t, str(o, "draft"));
    const res = place(t, sp, null, { id: "", kind: "compose", params: { ...draft.params, draft: draft.id } }, o.focus === true, areaOf(o));
    return { ...res, draft: draft.id };
  },
};

function needDraft(t: Tx, id: string): { sp: Space; draft: Draft } {
  if (!id) fail("invalid_argument", "no draft given");
  return findDraft(t.st, id) ?? fail("not_found", `draft "${id}"`);
}

/**
 * Opens a surface in space sp (internal/layout/place.go): rule 1 (already open: focused where it
 * is, or moved into the caller's pane when unlinked), the caller's pane, else with smart placement
 * a pane holding tabs of its kind (kindHost), else the focused pane, else the first pane of an
 * empty space. A linked tab of a thread whose tab is open in the space
 * is placed the mock's way, not by rules 2 to 6: after the last of its thread's linked tabs, else
 * in a new pane right of the thread's at 0.45 while the result fits, else after the thread's tab
 * (rule "mock"). A pane of terminals that has no room for the tab is skipped, as in Go (canTake).
 */
function place(t: Tx, sp: Space, chosen: Node | null, tb: Tab, focus: boolean, a: Area = DEFAULT_AREA): Result {
  const same = t.prepare(sp, tb);
  if (isLinked(tb)) keepThread(t.st, tb.thread);
  if (same) {
    if (tb.params !== undefined) same.params = tb.params;
    if (tb.title) same.title = tb.title;
    const at = t.findTab(same.id);
    let pane = at.pane;
    if (chosen && !isLinked(same) && at.sp === sp && pane !== chosen) {
      detach(sp, pane, same.id);
      (chosen.tabs ??= []).splice(tabIndex(chosen, chosen.active) + 1, 0, same);
      pane = chosen;
    }
    t.show(at.sp, pane, same.id, focus);
    return { space: at.sp.id, pane: pane.id, tab: same.id, existing: true, rule: "1" };
  }
  const put = (p: Node, at: number, rule: string): Result => {
    const tabs = (p.tabs ??= []);
    tabs.splice(clampIndex(at, tabs.length), 0, tb);
    t.show(sp, p, tb.id, focus);
    return { space: sp.id, pane: p.id, tab: tb.id, rule };
  };
  if (chosen) {
    if (!canTake(sp, chosen, a, [tb])) fail("failed_precondition", NO_ROOM);
    return put(chosen, tabIndex(chosen, chosen.active) + 1, "pane");
  }
  const all = panes(sp.root);
  const own = isLinked(tb) ? all.find((p) => (p.tabs ?? []).some((x) => x.kind === "thread" && x.thread === tb.thread)) : undefined;
  const byKind = kindHost(t, sp, a, own, tb);
  if (byKind) return put(byKind.pane, byKind.at, byKind.rule);
  if (!own) {
    // A composer is a thread to be: it opens where a thread's own tab opens.
    const host = tb.kind === "compose" ? threadHost(t, sp, a, tb) : { pane: hostPane(sp, a, tb), near: false };
    const fp = host.pane;
    if (!fp) {
      const np: Node = { t: "pane", id: t.newID("p-"), tabs: [tb], active: tb.id };
      sp.root = np;
      t.show(sp, np, tb.id, focus);
      return { space: sp.id, pane: np.id, tab: tb.id, rule: "focused" };
    }
    return put(fp, tabIndex(fp, fp.active) + 1, host.near ? "near" : "focused");
  }
  const holding = all.find((p) => (p.tabs ?? []).some((x) => isLinked(x) && x.thread === tb.thread) && canTake(sp, p, a, [tb]));
  if (holding) {
    const last = (holding.tabs ?? []).reduce((n, x, i) => (isLinked(x) && x.thread === tb.thread ? i : n), -1);
    return put(holding, last + 1, "mock");
  }
  // A new pane right of the thread's while the result fits (Go's rule 5); else the thread's own pane (rule 6).
  const probe: Space = { ...sp, root: structuredClone(sp.root) };
  insertBeside(probe, own.id, "right", { t: "pane", id: "p-probe", tabs: [tb], active: tb.id }, 0.45, "s-probe");
  if (!fitsSpace(probe, a)) return put(own, tabIndex(own, own.tabs?.find((x) => x.kind === "thread" && x.thread === tb.thread)?.id) + 1, "mock");
  const real: Node = { t: "pane", id: t.newID("p-"), tabs: [tb], active: tb.id };
  insertBeside(sp, own.id, "right", real, 0.45, t.newID("s-"));
  t.show(sp, real, tb.id, focus);
  return { space: sp.id, pane: real.id, tab: tb.id, rule: "mock" };
}

const opTable: Readonly<Record<string, OpFn | undefined>> = ops;

/** The ops the mock runs that are a port of Go's and pinned to its cases. */
export const PORTED_OPS = Object.keys(ops).filter((n) => !["open_thread", "close_thread", "move_thread", "conform"].includes(n));

/** The ops the mock runs, Go's or simplified. */
export function mockRuns(op: string): boolean {
  return Object.hasOwn(ops, op);
}

/** Runs an op on a copy of st. Throws a LayoutError, leaving st untouched, when it is refused. */
export function applyOp(st: State, op: Op, ids: IdSource, opts: Options = {}): { state: State; result: Result } {
  const fn = (Object.hasOwn(opTable, op.op) ? opTable[op.op] : undefined) ?? fail("unimplemented", `layout op ${op.op} is not available in the mock`);
  const t = new Tx(structuredClone(st), ids, opts);
  const result = fn(t, op);
  t.finish();
  if (opts.mode === "panes" || opts.mode === "single") {
    conform(t, result);
    t.finish();
  }
  if (opts.keep_focus) {
    keepFocus(st, t.st);
    // A call that keeps the user's focus does not open a pane either (internal/layout keepCollapsed).
    for (const id of t.revealed) {
      for (const sp of t.st.spaces) {
        const p = panes(sp.root).find((x) => x.id === id);
        if (!p) continue;
        p.collapsed = true;
        keepOneOpen(sp);
      }
    }
  }
  return { state: t.st, result };
}

/**
 * Go's composerInPlace (internal/layout/keep_pane.go): the space's empty composer takes the place of
 * tab id, its pane's only tab, so the pane stays; one open in another pane moves here unless it is
 * that pane's only tab (then null: the caller closes the tab as before).
 */
function composerInPlace(t: Tx, sp: Space, pane: Node, id: string): Tab | null {
  const tabs = pane.tabs ?? [];
  const i = tabIndex(pane, id);
  if (i < 0 || tabs.length !== 1) return null;
  let c: Tab = { id: "", kind: "compose", key: "compose" };
  const open = emptyComposer(sp);
  if (open) {
    if ((open.pane.tabs ?? []).length === 1) return null;
    const focused = focusedTab(sp) === open.tab.id;
    detach(sp, open.pane, open.tab.id);
    if (focused) sp.focus = pane.id;
    c = open.tab;
  } else c.id = t.newID("t-");
  tabs[i] = c;
  if (pane.active === id || !pane.active) pane.active = c.id;
  const mru = (sp.mru ?? []).filter((m) => m !== c.id);
  const k = mru.indexOf(id);
  if (k >= 0) mru[k] = c.id;
  sp.mru = mru;
  return c;
}

/**
 * Go's nextFits (internal/layout/next_thread.go): thread `next` can take the place of the closing
 * threads' tab in sp: no other thread's own tab is open there, and next lives in sp, has no tab open
 * and is not snoozed.
 */
function nextFits(t: Tx, sp: Space, closing: readonly string[], next: string): boolean {
  if (!next || closing.includes(next) || t.spaceOf(next) !== sp.id || t.st.threads?.[next]?.snoozed === true) return false;
  if (t.st.spaces.some((x) => panes(x.root).some((p) => (p.tabs ?? []).some((tb) => tb.kind === "thread" && tb.thread === next)))) return false;
  return !panes(sp.root).some((p) => (p.tabs ?? []).some((tb) => tb.kind === "thread" && !closing.includes(tb.thread ?? "")));
}

/** Go's nextInPlace: next's tab in place of tab id in pane, in front when it was, in its MRU slot. The mock restores no set. */
function nextInPlace(t: Tx, sp: Space, pane: Node, id: string, next: string): Tab {
  const tb: Tab = { id: "", kind: "thread", thread: next };
  t.prepare(sp, tb);
  const tabs = pane.tabs ?? [];
  tabs[tabIndex(pane, id)] = tb;
  if (pane.active === id || !pane.active) pane.active = tb.id;
  const mru = sp.mru ?? [];
  const k = mru.indexOf(id);
  if (k >= 0) mru[k] = tb.id;
  return tb;
}

/**
 * The daemon's put-away of a thread's tabs (Go's snooze_thread for its space, archive_thread for every
 * space; docs/notes/put-away-undo.md): its linked tabs close, then its own tab, whose pane, when that
 * was its only tab, stays with New thread in its place. Returns where its tab was and that composer.
 */
export function putAwayThread(st: State, thread: string, ids: IdSource, everySpace: boolean, opts: Options = {}, next = ""): { state: State; place: { space: string; pane: string; index: number; composer?: string } | null } {
  const t = new Tx(structuredClone(st), ids, opts);
  let place: { space: string; pane: string; index: number; composer?: string } | null = null;
  const home = t.spaceOf(thread);
  for (const sp of t.st.spaces) {
    if (!everySpace && sp.id !== home) continue;
    // Its own tabs, and the linked tabs that close with it by ownership (a descendant's: Go keeps those in
    // their thread's set; the mock remembers nothing). The next thread taking its place counts as open.
    // A linked tab with "Closes with thread" off stays open, an archive too.
    const opening = !everySpace && nextFits(t, sp, [thread], next) ? next : "";
    const mine = panes(sp.root).flatMap((p) => (p.tabs ?? []).filter((tb) => (tb.thread === thread && !tb.stays && (everySpace || tb.kind === "thread")) || closesWith(t, sp, tb, [thread], opening) === thread));
    const own = mine.find((tb) => tb.kind === "thread");
    for (const tb of mine) if (tb !== own) ops.close_tab(t, { op: "close_tab", tab: tb.id });
    if (!own) continue;
    const at = t.findTabOrNull(own.id);
    if (!at) continue;
    place = { space: sp.id, pane: at.pane.id, index: tabIndex(at.pane, own.id) };
    // The next thread the window picked takes its place (Go's snooze_thread given next).
    if (nextFits(t, sp, [thread], next)) {
      nextInPlace(t, sp, at.pane, own.id, next);
      continue;
    }
    const c = composerInPlace(t, sp, at.pane, own.id);
    if (c) place.composer = c.id;
    else ops.close_tab(t, { op: "close_tab", tab: own.id });
  }
  t.finish();
  return { state: t.st, place };
}

/**
 * A value's JSON with what Go's encoding leaves out dropped (empty strings, arrays and maps,
 * false, undefined) and object keys sorted, so two states that encode alike compare equal.
 */
export function canon(v: unknown): string {
  return JSON.stringify(prune(v));
}

function prune(v: unknown): unknown {
  if (Array.isArray(v)) return v.map((x) => prune(x) ?? null);
  if (v === null || typeof v !== "object") return v === "" || v === false ? undefined : v;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(v).sort()) {
    const x = prune((v as Record<string, unknown>)[k]);
    if (x === undefined || (Array.isArray(x) && x.length === 0) || (x !== null && typeof x === "object" && !Array.isArray(x) && Object.keys(x).length === 0)) continue;
    out[k] = x;
  }
  return out;
}

/** A state from its JSON (a case or a seed): keys filled, empty roots null. */
export function decodeState(raw: unknown): State {
  const st = structuredClone(raw) as State;
  for (const sp of st.spaces) {
    sp.root ??= null;
    for (const p of panes(sp.root)) for (const t of p.tabs ?? []) t.key = identify(t).key;
  }
  return st;
}

/** A new database's layout: one empty space. */
export function emptyState(spaceId = "sp-main"): State {
  return { v: 1, spaces: [{ id: spaceId, name: "Main", root: null }], current_space: spaceId, default_space: spaceId };
}

// ---- The proto (internal/api/layout.go, layout_ops.go) ----

type LayoutInit = MessageInitShape<typeof LayoutSchema>;
type SpaceInit = MessageInitShape<typeof LayoutSpaceSchema>;
type NodeInit = MessageInitShape<typeof LayoutNodeSchema>;
type TabInit = MessageInitShape<typeof LayoutTabSchema>;
type ThreadInit = MessageInitShape<typeof ThreadLayoutSchema>;
export type LayoutEventInit = MessageInitShape<typeof LayoutEventSchema>;

const EDGES: Record<Edge, LayoutEdge> = { left: LayoutEdge.LEFT, right: LayoutEdge.RIGHT, top: LayoutEdge.TOP, bottom: LayoutEdge.BOTTOM };

function edgeName(e: LayoutEdge): Edge | undefined {
  return (Object.keys(EDGES) as Edge[]).find((k) => EDGES[k] === e);
}

export function tabMsg(t: Tab): TabInit {
  return { id: t.id, kind: t.kind, threadId: t.thread ?? "", key: t.key ?? "", params: t.params ?? {}, title: t.title ?? "", name: t.name ?? "", preview: t.preview === true, stays: t.stays === true };
}

function nodeMsg(n: Node): NodeInit {
  if (n.t === "pane") return { node: { case: "pane", value: { id: n.id, tabs: (n.tabs ?? []).map(tabMsg), activeTabId: n.active ?? "", collapsed: n.collapsed === true } } };
  return { node: { case: "split", value: { id: n.id, dir: n.dir === "col" ? LayoutDir.COL : LayoutDir.ROW, children: (n.kids ?? []).map(nodeMsg), sizes: n.sizes ?? [] } } };
}

function spaceMsg(sp: Space): SpaceInit {
  return {
    id: sp.id,
    name: sp.name,
    root: sp.root ? nodeMsg(sp.root) : undefined,
    focusPaneId: sp.focus ?? "",
    mruTabIds: sp.mru ?? [],
    drafts: (sp.drafts ?? []).map((d) => ({ id: d.id, label: d.label ?? "", params: d.params ?? {} })),
  };
}

function threadMsg(id: string, ts: ThreadState): ThreadInit {
  return {
    threadId: id,
    spaceId: ts.space,
    quick: ts.quick ? { open: ts.quick.open, height: ts.quick.height ?? 0, ran: ts.quick.ran ?? "" } : undefined,
    ...(ts.info === undefined ? {} : { info: ts.info }),
    remembered: (ts.remembered?.tabs ?? []).map((r) => ({
      tab: tabMsg(r.tab),
      paneId: r.pane,
      index: r.index,
      active: r.active ?? false,
      adjacent: r.adjacent ?? false,
      beside: r.beside ? { neighbourPaneIds: r.beside.neighbours, edge: EDGES[r.beside.edge], frac: r.beside.frac } : undefined,
      fresh: r.fresh ? { name: r.fresh.name ?? "", ran: r.fresh.ran ?? "" } : undefined,
    })),
    rememberedPaneId: ts.remembered?.pane ?? "",
  };
}

export function layoutMsg(st: State, rev: number, legacyImported = false, newer: string[] = []): LayoutInit {
  const threads = st.threads ?? {};
  return {
    rev: BigInt(rev),
    legacyImported,
    newer,
    spaces: st.spaces.map(spaceMsg),
    currentSpaceId: st.current_space,
    defaultSpaceId: st.default_space,
    threads: Object.keys(threads)
      .sort()
      .flatMap((id) => {
        const ts = threads[id];
        return ts ? [threadMsg(id, ts)] : [];
      }),
  };
}

/** The delta from one state to the next (internal/store/layout's Diff): whole changed spaces and thread records. */
export function deltaMsg(prev: State, next: State, legacyImported = false): NonNullable<Extract<LayoutEventInit["change"], { case: "delta" }>>["value"] {
  const before = new Map(prev.spaces.map((s) => [s.id, canon(s)]));
  const ids = new Set(next.spaces.map((s) => s.id));
  const pt = prev.threads ?? {};
  const nt = next.threads ?? {};
  return {
    legacyImported,
    spaces: next.spaces.filter((s) => before.get(s.id) !== canon(s)).map(spaceMsg),
    removedSpaceIds: prev.spaces.filter((s) => !ids.has(s.id)).map((s) => s.id),
    spaceOrder: next.spaces.map((s) => s.id),
    currentSpaceId: next.current_space,
    defaultSpaceId: next.default_space,
    threads: Object.keys(nt)
      .sort()
      .flatMap((id) => {
        const ts = nt[id];
        return ts && canon(pt[id]) !== canon(ts) ? [threadMsg(id, ts)] : [];
      }),
    removedThreadIds: Object.keys(pt)
      .sort()
      .filter((id) => !(id in nt)),
  };
}

function protoTab(t: LayoutTab | undefined): Tab | undefined {
  if (!t) return undefined;
  const params = Object.keys(t.params).length > 0 ? { ...t.params } : undefined;
  return { id: t.id, kind: t.kind, ...(t.threadId ? { thread: t.threadId } : {}), ...(params ? { params } : {}), ...(t.title ? { title: t.title } : {}), ...(t.name ? { name: t.name } : {}) };
}

function protoEdge(e: LayoutEdge): Edge | "" {
  if (e === LayoutEdge.UNSPECIFIED) return "";
  return edgeName(e) ?? fail("invalid_argument", `edge ${String(e)}`);
}

/** An ApplyLayoutRequest's op in internal/layout's JSON form (internal/api/layout_ops.go). */
export function opFromProto(m: LayoutOp | undefined): Op {
  const c = m?.op;
  if (!c?.case) fail("invalid_argument", "no layout op given");
  switch (c.case) {
    case "addTab":
      return { op: "add_tab", space: c.value.spaceId, pane: c.value.paneId, tab: protoTab(c.value.tab), index: c.value.index, focus: c.value.focus };
    case "splitPane":
      return { op: "split_pane", pane: c.value.paneId, edge: protoEdge(c.value.edge), tab: protoTab(c.value.tab), frac: c.value.frac, focus: c.value.focus };
    case "moveTab":
      return { op: "move_tab", tab: c.value.tabId, space: c.value.spaceId, pane: c.value.paneId, index: c.value.index, edge: protoEdge(c.value.edge), frac: c.value.frac };
    case "movePane":
      return { op: "move_pane", pane: c.value.paneId, target: c.value.targetPaneId, edge: protoEdge(c.value.edge), frac: c.value.frac, space: c.value.spaceId };
    case "mergePane":
      return { op: "merge_pane", pane: c.value.paneId, target: c.value.targetPaneId, index: c.value.index };
    case "swapPane":
      return { op: "swap_pane", pane: c.value.paneId, target: c.value.targetPaneId };
    case "closeTab":
      return { op: "close_tab", tab: c.value.tabId };
    case "closePane":
      return { op: "close_pane", pane: c.value.paneId };
    case "closeOtherTabs":
      return { op: "close_other_tabs", tab: c.value.tabId, record: c.value.record };
    case "setSizes":
      return { op: "set_sizes", split: c.value.splitId, sizes: [...c.value.sizes] };
    case "focusTab":
      return { op: "focus_tab", tab: c.value.tabId };
    case "focusPane":
      return { op: "focus_pane", pane: c.value.paneId };
    case "setTabParams":
      return { op: "set_tab_params", tab: c.value.tabId, params: Object.keys(c.value.params).length > 0 ? { ...c.value.params } : undefined, title: c.value.title };
    case "renameTab":
      return { op: "rename_tab", tab: c.value.tabId, name: c.value.name };
    case "newSpace":
      return { op: "new_space", name: c.value.name, switch: c.value.makeCurrent };
    case "renameSpace":
      return { op: "rename_space", space: c.value.spaceId, name: c.value.name };
    case "removeSpace":
      return { op: "remove_space", space: c.value.spaceId, to: c.value.toSpaceId };
    case "reorderSpaces":
      return { op: "reorder_spaces", order: [...c.value.spaceIds] };
    case "switchSpace":
      return { op: "switch_space", space: c.value.spaceId };
    case "openThread":
      return { op: "open_thread", thread: c.value.threadId, pane: c.value.paneId, index: c.value.index, edge: protoEdge(c.value.edge), focus: c.value.focus, compose: c.value.composeTabId };
    case "closeThread":
      return { op: "close_thread", thread: c.value.threadId };
    case "openSurface":
      return { op: "open_surface", tab: protoTab(c.value.tab), pane: c.value.paneId, focus: c.value.focus, space: c.value.spaceId, behind: c.value.behindTabId };
    case "newThread":
      return { op: "new_thread", space: c.value.spaceId, pane: c.value.paneId, params: Object.keys(c.value.params).length > 0 ? { ...c.value.params } : undefined, focus: c.value.focus };
    case "startDraft":
      return { op: "start_draft", tab: c.value.tabId, draft: c.value.draftId, label: c.value.label };
    case "labelDraft":
      return { op: "label_draft", draft: c.value.draftId, label: c.value.label };
    case "clearDraft":
      return { op: "clear_draft", draft: c.value.draftId };
    case "discardDraft":
      return { op: "discard_draft", draft: c.value.draftId };
    case "openDraft":
      return { op: "open_draft", draft: c.value.draftId, focus: c.value.focus };
    case "keepTab":
      return { op: "keep_tab", tab: c.value.tabId, thread: c.value.threadId };
    case "setQuick":
      return { op: "set_quick", thread: c.value.threadId, open: c.value.open, height: c.value.height, forget_ran: c.value.forgetRan };
    case "setInfo":
      return { op: "set_info", thread: c.value.threadId, open: c.value.open };
    case "setCollapsed":
      return { op: "set_collapsed", pane: c.value.paneId, collapsed: c.value.collapsed };
    case "conform":
      return { op: "conform" };
    default:
      return fail("unimplemented", `layout op ${c.case} is not available in the mock`);
  }
}

const CODES: Record<ErrorCode, Code> = {
  not_found: Code.NotFound,
  invalid_argument: Code.InvalidArgument,
  already_exists: Code.AlreadyExists,
  failed_precondition: Code.FailedPrecondition,
  unimplemented: Code.Unimplemented,
};

/** A layout refusal as the daemon answers it. */
export function layoutRpcError(err: unknown): unknown {
  return err instanceof LayoutError ? new ConnectError(`layout: ${err.message}`, CODES[err.code]) : err;
}

// ---- Seeds ----

/** The seed threads' checkouts (mock/world.ts), so a seeded Diff tab shows that thread's changes. */
const SEED_WORKTREES: Readonly<Record<string, string>> = { "s-1": "/Users/dev/src/code-foundry", "s-3": "/Users/dev/src/code-foundry.worktrees/fix-resize" };
const diffTab = (thread: string): Tab => ({ id: `t-diff-${thread}`, kind: "diff", thread, params: { project: "repo-cf", worktree: SEED_WORKTREES[thread] ?? "/Users/dev/src/code-foundry" }, title: "Diff" });

/**
 * Named layouts for e2e and `make drive`, over the mock world's threads (s-1 ... s-6). "empty"
 * is a new database's: one space and no pane. POST /__mock/layout?seed=<name>, or a whole state
 * as the body (internal/layout's JSON) for any other tree.
 */
export const SEEDS: Record<string, () => State> = {
  empty: () => emptyState(),
  "one-thread": () => ({
    v: 1,
    spaces: [{ id: "sp-main", name: "Main", root: { t: "pane", id: "p-1", tabs: [{ id: "t-s1", kind: "thread", thread: "s-1" }], active: "t-s1" }, focus: "p-1", mru: ["t-s1"] }],
    current_space: "sp-main",
    default_space: "sp-main",
  }),
  "thread-and-diff": () => ({
    v: 1,
    spaces: [
      {
        id: "sp-main",
        name: "Main",
        root: {
          t: "split",
          id: "s-1",
          dir: "row",
          kids: [
            { t: "pane", id: "p-1", tabs: [{ id: "t-s1", kind: "thread", thread: "s-1" }], active: "t-s1" },
            { t: "pane", id: "p-2", tabs: [diffTab("s-1")], active: "t-diff-s-1" },
          ],
          sizes: [0.55, 0.45],
        },
        focus: "p-1",
        mru: ["t-s1", "t-diff-s-1"],
      },
    ],
    current_space: "sp-main",
    default_space: "sp-main",
  }),
  grid: () => ({
    v: 1,
    spaces: [
      {
        id: "sp-main",
        name: "Main",
        root: {
          t: "split",
          id: "s-1",
          dir: "row",
          kids: [
            {
              t: "split",
              id: "s-2",
              dir: "col",
              kids: [
                { t: "pane", id: "p-1", tabs: [{ id: "t-s1", kind: "thread", thread: "s-1" }, { id: "t-s3", kind: "thread", thread: "s-3" }], active: "t-s1" },
                { t: "pane", id: "p-3", tabs: [{ id: "t-prs", kind: "prs", title: "Pull Requests" }], active: "t-prs" },
              ],
              sizes: [0.6, 0.4],
            },
            {
              t: "split",
              id: "s-3",
              dir: "col",
              kids: [
                { t: "pane", id: "p-2", tabs: [diffTab("s-1"), diffTab("s-3")], active: "t-diff-s-1" },
                { t: "pane", id: "p-4", tabs: [{ id: "t-projects", kind: "projects", title: "Projects" }], active: "t-projects" },
              ],
              sizes: [0.5, 0.5],
            },
          ],
          sizes: [0.5, 0.5],
        },
        focus: "p-1",
        mru: ["t-s1", "t-diff-s-1", "t-prs"],
      },
    ],
    current_space: "sp-main",
    default_space: "sp-main",
  }),
  spaces: () => ({
    v: 1,
    spaces: [
      { id: "sp-main", name: "Main", root: { t: "pane", id: "p-1", tabs: [{ id: "t-s1", kind: "thread", thread: "s-1" }], active: "t-s1" }, focus: "p-1", mru: ["t-s1"] },
      { id: "sp-review", name: "Review", root: { t: "pane", id: "p-2", tabs: [{ id: "t-s3", kind: "thread", thread: "s-3" }], active: "t-s3" }, focus: "p-2", mru: ["t-s3"] },
    ],
    current_space: "sp-main",
    default_space: "sp-main",
    threads: { "s-3": { space: "sp-review" } },
  }),
};

/** The ops that lay panes out with the pane area here (internal/layout's measured ops the mock runs). */
const MEASURED_OPS = ["move_tab", "move_pane", "merge_pane", "split_pane", "add_tab", "open_surface", "open_thread", "new_thread", "open_draft"];

/** op with the reported pane area when it measures one and names none (internal/layout area.go WithArea). */
function withArea(op: Op, vp: { width: number; height: number } | null): Op {
  if (!vp || !MEASURED_OPS.includes(op.op)) return op;
  const w = num(op, "w") ?? 0;
  const h = num(op, "h") ?? 0;
  return w > 0 && h > 0 ? op : { ...op, w: vp.width, h: vp.height };
}

// ---- The service ----

/** LayoutService and the layout source over one state, as internal/store/layout serves it. */
export class MockLayout {
  private st: State = emptyState();
  private revision = 0;
  /** The last SetViewport (layout px) and the client that sent it; null before any. */
  viewport: { clientId: string; width: number; height: number } | null = null;
  /** Every Apply, in order: the op as JSON and the client id. */
  applied: { op: Op; clientId: string }[] = [];
  /**
   * The reopen history the layout verbs keep (mock/layoutVerbs.ts), beside the state rather than
   * in it (Go keeps it in the layout, internal/layout reopen.go): per space, newest first. A seed
   * or a reset forgets it.
   */
  readonly closed = new Map<string, { pane: string; index: number; tabs: Tab[]; whole: boolean; at?: number[] }[]>();
  /** The first-load import ran (Layout.legacy_imported). A new database's layout has not. */
  legacyImported = false;
  /** Every ImportLegacy call, in order, with what the window sent. */
  imports: { panelJson: string; bottomJson: string; clientId: string }[] = [];
  /** The next ImportLegacy calls fail with this message, as many times as `failImports` says (a test's). */
  importError = "";
  failImports = 0;
  /** How long the mock's ImportLegacy takes to answer, in ms (a test's: a slow first draw). */
  importDelayMs = 0;
  /**
   * What a newer build wrote in the stored layout (Layout.newer): the daemon decides it when it
   * loads the layout, so the mock's control sends it in a snapshot, as a restarted daemon does.
   * The mock keeps applying ops either way (the daemon's are in memory only; tested in Go).
   */
  newer: string[] = [];
  /**
   * Off: the mock answers like a daemon from before the shell, which has no LayoutService: every
   * call to it is the mux's plain 404 and the event stream has no layout source (a test's).
   */
  serviceOff = false;

  constructor(
    private readonly deps: {
      publish: (ev: LayoutEventInit) => void;
      ids?: IdSource;
      /** After an op's commit, as the daemon's lifecycle glue hears it (mock/world.ts ends a closed terminal tab's shell). */
      applied?: (op: Op, result: Result) => void;
      /** The setting layout.smart_placement, read at every op as the daemon does; absent: on. */
      smartPlacement?: () => boolean;
      /** The setting layout.threads_open_as, read at every op as the daemon does; absent: tabs. */
      threadsOpenAs?: () => ThreadsOpenAs;
      /** Each thread's creator while it exists, read at every op as the daemon does (Options.creators). */
      creators?: () => Record<string, string>;
    },
  ) {}

  get rev(): number {
    return this.revision;
  }

  state(): State {
    return this.st;
  }

  /** The source's snapshot event. */
  snapshotEvent(): LayoutEventInit {
    return { rev: BigInt(this.revision), change: { case: "snapshot", value: layoutMsg(this.st, this.revision, this.legacyImported, this.newer) } };
  }

  get(): LayoutInit {
    return layoutMsg(this.st, this.revision, this.legacyImported, this.newer);
  }

  /** Says (or stops saying) that a newer build wrote the stored layout, as a daemon's restart would: one snapshot. */
  setNewer(newer: string[]): void {
    this.newer = newer;
    this.deps.publish(this.snapshotEvent());
  }

  /**
   * LayoutService.ImportLegacy: the first-load import of the classic window's panels. The import
   * itself is the daemon's (internal/layout/legacy.go, tested in Go); the mock only records what
   * the window sent and sets the mark in one commit, the layout unchanged, as a fresh install
   * does. A second call changes nothing and answers imported false.
   */
  importLegacy(panelJson: string, bottomJson: string, clientId = ""): { layout: LayoutInit; imported: boolean } {
    this.imports.push({ panelJson, bottomJson, clientId });
    if (this.failImports > 0) {
      this.failImports--;
      fail("failed_precondition", this.importError || "the import failed");
    }
    if (this.legacyImported) return { layout: this.get(), imported: false };
    this.legacyImported = true;
    this.revision++;
    this.deps.publish({ rev: BigInt(this.revision), change: { case: "delta", value: deltaMsg(this.st, this.st, true) }, clientId });
    return { layout: this.get(), imported: true };
  }

  /** Runs an op; a change is one commit (the next rev, one delta event). keep_focus is a call from inside a thread (the commands'). */
  apply(op: Op, clientId = "", opts: Options = {}): { rev: number; result: Result } {
    this.applied.push({ op, clientId });
    op = withArea(op, this.viewport);
    // The daemon's commands say who asked an open (Go's OpenSurface.User): the user's calls take the focus, a
    // thread's keep it; a window's LayoutService call is the user's.
    if (op.op === "open_surface" && op.user === undefined) op = { ...op, user: opts.keep_focus !== true };
    const smart = this.deps.smartPlacement?.() ?? true;
    const mode = this.deps.threadsOpenAs?.() ?? "tabs";
    const { state, result } = applyOp(this.st, op, this.deps.ids ?? randomIds, { no_smart_placement: !smart, mode, creators: this.deps.creators?.(), ...opts });
    this.commit(state, clientId);
    const rev = this.revision;
    this.deps.applied?.(op, result);
    return { rev, result };
  }

  setViewport(clientId: string, width: number, height: number): void {
    if (!(width > 0 && height > 0 && width < 1e6 && height < 1e6)) fail("invalid_argument", `viewport ${String(width)} x ${String(height)}`);
    this.viewport = { clientId, width, height };
  }

  /** Replaces the layout (a seed, or a test's tree) as one commit. */
  seed(raw: State | string): void {
    const make = typeof raw === "string" ? SEEDS[raw] : undefined;
    if (typeof raw === "string" && !make) fail("not_found", `layout seed "${raw}"`);
    this.closed.clear();
    this.commit(decodeState(make ? make() : raw), "");
  }

  /** Where a snooze closed each thread's tab (Go's ThreadState.SnoozedTab), to put it back when it wakes. */
  private snoozedTabs = new Map<string, { space: string; pane: string; index: number; composer?: string }>();

  /**
   * The daemon's glue for a thread just snoozed (Go's snooze_thread; docs/notes/snooze-without-teardown.md):
   * its tab and linked tabs close as close_thread closes them (their terminals run on), where its tab was
   * is kept for the wake, and the layout marks it snoozed. Not an op: no GUI sends it.
   */
  threadSnoozed(thread: string, nextThread = ""): void {
    // The window's snooze with a next thread did it first (Go's glue skips a thread the layout knows snoozed).
    if (this.st.threads?.[thread]?.snoozed === true) return;
    const { state: next, place } = putAwayThread(this.st, thread, this.deps.ids ?? randomIds, false, { creators: this.deps.creators?.() }, nextThread);
    if (place) this.snoozedTabs.set(thread, place);
    ((next.threads ??= {})[thread] ??= { space: next.default_space }).snoozed = true;
    this.commit(next, "");
  }

  /**
   * The daemon's glue for a thread archived (Go's archive_thread through ShellsGoing): its tabs close
   * in every space, a pane whose only tab was its own staying with New thread in its place. Not an op.
   */
  threadArchived(thread: string): void {
    this.snoozedTabs.delete(thread);
    const next = putAwayThread(this.st, thread, this.deps.ids ?? randomIds, true, { creators: this.deps.creators?.() }).state;
    if (next.threads) next.threads = Object.fromEntries(Object.entries(next.threads).filter(([id]) => id !== thread));
    this.commit(next, "");
  }

  /**
   * The daemon's glue for a thread that changed (internal/daemon/layout.go): a wake clears the
   * layout's snoozed mark (Go's set_snoozed, without bringing back a set: the mock's open never
   * holds one back) and puts back the tab a snooze closed, where it was when its pane is still in
   * the thread's space, without the focus; `keep` (unarchived, woken, renamed or pinned) keeps its
   * tab when that is a preview. Not an op: no GUI sends it.
   */
  threadChanged(thread: string, c: { woke: boolean; keep: boolean }): void {
    let next = structuredClone(this.st);
    const ts = next.threads?.[thread];
    if (c.woke && ts?.snoozed) delete ts.snoozed;
    const away = c.woke ? this.snoozedTabs.get(thread) : undefined;
    if (c.woke) this.snoozedTabs.delete(thread);
    const open = next.spaces.some((sp) => panes(sp.root).some((p) => (p.tabs ?? []).some((tb) => tb.kind === "thread" && tb.thread === thread)));
    if (away && !open) {
      const space = next.threads?.[thread]?.space ?? next.default_space;
      const sp = next.spaces.find((x) => x.id === space);
      const pane = away.space === space && sp ? panes(sp.root).find((p) => p.id === away.pane) : undefined;
      // In place of the composer the snooze left there while nothing was typed in it (Go's threadInPlace).
      const composer = pane && away.composer ? (pane.tabs ?? []).find((tb) => tb.id === away.composer && tb.kind === "compose" && !draftOf(tb)) : undefined;
      next = applyOp(next, composer ? { op: "open_thread", thread, compose: composer.id } : { op: "open_thread", thread, ...(pane ? { pane: pane.id, index: away.index } : {}) }, this.deps.ids ?? randomIds).state;
    }
    if (c.keep) keepThread(next, thread);
    this.commit(next, "");
  }

  /** Back to a new database's layout; the rev keeps counting, as a client may hold one. */
  reset(): void {
    this.applied = [];
    this.viewport = null;
    this.imports = [];
    this.failImports = 0;
    this.importError = "";
    this.importDelayMs = 0;
    this.legacyImported = false;
    this.newer = [];
    this.serviceOff = false;
    this.closed.clear();
    this.commit(emptyState(), "");
  }

  private commit(next: State, clientId: string): void {
    if (canon(next) === canon(this.st)) return;
    const prev = this.st;
    this.st = next;
    this.revision++;
    this.deps.publish({ rev: BigInt(this.revision), change: { case: "delta", value: deltaMsg(prev, next, this.legacyImported) }, clientId });
  }
}
