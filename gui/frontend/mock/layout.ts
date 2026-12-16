/**
 * The mock daemon's layout (docs/notes/shell-10-layout-slice.md): LayoutService, the layout event
 * source, and seeds that give the GUI and e2e any tree they need.
 *
 * The state and its ops are internal/layout, ported file by file in mock/layoutcore and pinned
 * to the same cases (internal/layout/testdata, mock/layout.test.ts): placement, a thread's
 * remembered set, smart swap, previews, the reopen history and the modes included. MockLayout is
 * internal/store/layout's Manager over it: the viewports the windows report, the settings every
 * op runs with, a commit per change, and the first-load import. A browser test seeds the tree it
 * needs (POST /__mock/layout).
 */
import { Code, ConnectError } from "@connectrpc/connect";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { LayoutDir, LayoutEdge, type LayoutEventSchema, type LayoutOp, type LayoutSchema, type LayoutSpaceSchema, type LayoutTab, type LayoutTabSchema, type LayoutNodeSchema, type ThreadLayoutSchema } from "../src/gen/codefoundry/v1/layout_pb";
import { importLegacy as importLegacyCore, trackWindowTabs, type LegacyInput, type LegacyResult } from "./layoutcore/legacy";
import { fail, identify, LayoutError, panes, type Edge, type ErrorCode, type Node, type Op, type Options, type Result, type Space, type State, type Tab, type ThreadState, type ThreadsOpenAs } from "./layoutcore/model";
import { applyWith, holds, opNames, parseMode, withArea } from "./layoutcore/ops";
import { randomIds, type IdSource } from "./layoutcore/tx";

export type { Closed, Conformed, Dir, Draft, Edge, ErrorCode, Node, Op, Options, RememberedTab, Result, Space, State, Tab, ThreadState, ThreadsOpenAs } from "./layoutcore/model";
export { identify, LayoutError, NO_ROOM, panes } from "./layoutcore/model";
export { SINGLE_BESIDE } from "./layoutcore/modes";
export { conformPreview, holds, parseMode } from "./layoutcore/ops";
export { randomIds, seqIds, type IdSource } from "./layoutcore/tx";
export type { LegacyInput, LegacyResult } from "./layoutcore/legacy";

/** Every op the layout runs (internal/layout's registry): the mock runs them all. */
export const PORTED_OPS = opNames();

/** Runs an op on a copy of st (internal/layout ApplyWith). Throws a LayoutError, leaving st untouched, when it is refused. */
export function applyOp(st: State, op: Op, ids: IdSource, opts: Options = {}): { state: State; result: Result } {
  return applyWith(st, op, ids, opts);
}

/** A state or a value in a canonical JSON form: keys sorted, Go's zero values left out. */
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

// ---- encoding/json of internal/layout's types ----

/**
 * A field of a Go struct as encoding/json writes it: in declaration order, `omit` for
 * omitempty (zero values left out), `of` the struct its value is (a pointer, a slice of them,
 * or a map of them), `map` for a map (keys sorted), `nil` for a slice or map written as null
 * when empty (no omitempty).
 */
interface GoField {
  name: string;
  omit?: boolean;
  of?: () => GoField[];
  map?: boolean;
  nil?: boolean;
}

const gf = (name: string, x: Omit<GoField, "name"> = {}): GoField => ({ name, ...x });
const gom = (name: string, x: Omit<GoField, "name" | "omit"> = {}): GoField => ({ name, omit: true, ...x });

const GO_TAB: GoField[] = [gf("id"), gf("kind"), gom("thread"), gom("key"), gom("params", { map: true }), gom("title"), gom("name"), gom("preview"), gom("stays")];
const GO_NODE: GoField[] = [gf("t"), gf("id"), gom("tabs", { of: () => GO_TAB }), gom("active"), gom("collapsed"), gom("dir"), gom("kids", { of: () => GO_NODE }), gom("sizes")];
const GO_BESIDE: GoField[] = [gf("neighbours", { nil: true }), gf("edge"), gf("frac")];
const GO_CLOSED: GoField[] = [gf("pane"), gom("whole"), gf("tabs", { of: () => GO_TAB, nil: true }), gom("index"), gom("active"), gom("beside", { of: () => GO_BESIDE })];
const GO_DRAFT: GoField[] = [gf("id"), gom("label"), gom("params", { map: true })];
const GO_SPACE: GoField[] = [gf("id"), gf("name"), gf("root", { of: () => GO_NODE }), gom("focus"), gom("mru"), gom("drafts", { of: () => GO_DRAFT }), gom("closed", { of: () => GO_CLOSED })];
const GO_FRESH: GoField[] = [gom("name"), gom("ran")];
const GO_REMEMBERED_TAB: GoField[] = [gf("tab", { of: () => GO_TAB }), gom("space"), gf("pane"), gf("index"), gom("active"), gom("adjacent"), gom("beside", { of: () => GO_BESIDE }), gom("fresh", { of: () => GO_FRESH }), gom("collapsed")];
const GO_SNOOZED_TAB: GoField[] = [gf("space"), gf("pane"), gf("index"), gom("active"), gom("beside", { of: () => GO_BESIDE }), gom("composer")];
const GO_THREAD_STATE: GoField[] = [
  gf("space"),
  gom("quick", { of: () => [gf("open"), gom("height"), gom("fresh"), gom("ran")] }),
  gom("remembered", { of: () => [gom("pane"), gf("tabs", { of: () => GO_REMEMBERED_TAB, nil: true })] }),
  gom("opened", { of: () => [gf("tab"), gom("pane")] }),
  gom("last", { map: true }),
  // *bool: only nil is empty (goEmpty).
  gom("info"),
  gom("snoozed"),
  gom("snoozed_tab", { of: () => GO_SNOOZED_TAB }),
];
export const GO_CONFORMED: GoField[] = [gf("thread_tabs"), gf("composers"), gf("panes"), gf("moved"), gf("spaces")];
/** layout.Result's fields (op.go), which command results embed. */
export const GO_RESULT: GoField[] = [
  gom("space"),
  gom("pane"),
  gom("tab"),
  gom("existing"),
  gom("closed", { of: () => GO_TAB }),
  gom("rule"),
  gom("kept", { of: () => GO_TAB }),
  gom("ended", { of: () => GO_TAB }),
  gom("back"),
  gom("placed"),
  gom("fresh"),
  gom("fresh_quick"),
  gom("swapped"),
  gom("draft"),
  gom("collapsed"),
  gom("next"),
  gom("conformed", { of: () => GO_CONFORMED }),
];

/** encoding/json's "empty value" for omitempty: a pointer only when nil, a map when it has no key. */
function goEmpty(v: unknown, fl: GoField): boolean {
  if (v === undefined || v === null) return true;
  // info is a *bool: false is set.
  if (fl.name === "info") return false;
  if (v === false || v === 0 || v === "") return true;
  if (Array.isArray(v)) return v.length === 0;
  if (fl.map && typeof v === "object") return Object.keys(v).length === 0;
  return false;
}

function goValue(v: unknown, fl: GoField): unknown {
  if (v === undefined || v === null) return fl.nil || fl.of || fl.map ? null : v;
  if (fl.map && typeof v === "object" && !Array.isArray(v)) {
    const keys = Object.keys(v).sort();
    if (keys.length === 0 && fl.nil) return null;
    const of = fl.of;
    return Object.fromEntries(keys.map((k) => [k, of ? goStruct((v as Record<string, unknown>)[k], of()) : (v as Record<string, unknown>)[k]]));
  }
  if (Array.isArray(v)) {
    if (v.length === 0 && fl.nil) return null;
    const of = fl.of;
    return of ? v.map((x) => goStruct(x, of())) : v;
  }
  if (fl.of && typeof v === "object") return goStruct(v, fl.of());
  return v;
}

/** v as encoding/json writes a struct with these fields. */
export function goStruct(v: unknown, fields: GoField[]): unknown {
  if (v === undefined || v === null) return null;
  const src = v as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const fl of fields) {
    const x = src[fl.name];
    if (fl.omit && goEmpty(x, fl)) continue;
    out[fl.name] = goValue(x, fl);
  }
  return out;
}

/** encoding/json of a map[string]*ThreadState (keys sorted). */
export function goThreads(threads: Record<string, ThreadState>): Record<string, unknown> {
  return Object.fromEntries(
    Object.keys(threads)
      .sort()
      .map((k) => [k, goStruct(threads[k], GO_THREAD_STATE)]),
  );
}

/** encoding/json of []*Space (an empty one: null, as a nil slice). */
export function goSpaces(spaces: Space[]): unknown {
  return spaces.length === 0 ? null : spaces.map((sp) => goStruct(sp, GO_SPACE));
}

/** encoding/json of a *Tab. */
export function goTab(tb: Tab): unknown {
  return goStruct(tb, GO_TAB);
}

/**
 * layoutstore.Unchanged: the same current and default space, spaces and threads, compared as
 * encoding/json writes them (reflect.DeepEqual in the daemon): a thread's info card set to
 * hidden (a *bool) is a change from never toggled, which canon's pruning would not see.
 */
function unchanged(prev: State, next: State): boolean {
  const enc = (st: State) => JSON.stringify([st.current_space, st.default_space, goSpaces(st.spaces), goThreads(st.threads ?? {})]);
  return enc(prev) === enc(next);
}

/** A state from its JSON (a case or a seed): keys filled, empty roots null. */
export function decodeState(raw: unknown): State {
  const st = structuredClone(raw) as State;
  for (const sp of st.spaces) {
    sp.root ??= null;
    for (const p of panes(sp.root)) for (const t of p.tabs ?? []) t.key = identify(t).key;
    // Closed.index is omitempty: Go reads 0 and none alike.
    for (const e of sp.closed ?? []) if (!e.index) delete e.index;
  }
  for (const ts of Object.values(st.threads ?? {})) for (const rt of ts.remembered?.tabs ?? []) rt.tab.key = identify(rt.tab).key;
  return st;
}

/** A new database's layout: one empty space. */
export function emptyState(spaceId = "sp-main"): State {
  return { v: 1, spaces: [{ id: spaceId, name: "Main", root: null }], current_space: spaceId, default_space: spaceId };
}

/** %g of a Go float64, as fmt prints a viewport. */
export function goG(x: number): string {
  if (Number.isNaN(x)) return "NaN";
  if (!Number.isFinite(x)) return x > 0 ? "+Inf" : "-Inf";
  if (x === 0) return "0";
  const exp = Math.floor(Math.log10(Math.abs(x)));
  if (exp < -4 || exp >= 6) {
    const [m, e] = x.toExponential().split("e");
    const n = Number(e);
    return `${m ?? ""}e${n < 0 ? "-" : "+"}${String(Math.abs(n)).padStart(2, "0")}`;
  }
  return String(x);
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

/** A map's entries in key order, as protojson and encoding/json write a Go map. */
function sortedMap(m: Record<string, string> | undefined): Record<string, string> {
  return Object.fromEntries(Object.entries(m ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export function tabMsg(t: Tab): TabInit {
  return { id: t.id, kind: t.kind, threadId: t.thread ?? "", key: t.key ?? "", params: sortedMap(t.params), title: t.title ?? "", name: t.name ?? "", preview: t.preview === true, stays: t.stays === true };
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
    drafts: (sp.drafts ?? []).map((d) => ({ id: d.id, label: d.label ?? "", params: sortedMap(d.params) })),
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
      spaceId: r.space ?? "",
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
  // A plain InvalidArgument, not a layout error: no code text after it (internal/api layout_ops.go).
  if (!c?.case) throw new ConnectError("no layout op given", CODES.invalid_argument);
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
      return { op: "close_tab", tab: c.value.tabId, record: c.value.record };
    case "closePane":
      return { op: "close_pane", pane: c.value.paneId, record: c.value.record };
    case "reopenClosed":
      return { op: "reopen_closed", space: c.value.spaceId, gone: [...c.value.goneTabIds] };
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
      return { op: "close_thread", thread: c.value.threadId, record: c.value.record };
    case "openSurface":
      // LayoutService is the windows' service: an open from one is the user's (core.OpenSurface.User).
      return { op: "open_surface", tab: protoTab(c.value.tab), pane: c.value.paneId, focus: c.value.focus, space: c.value.spaceId, behind: c.value.behindTabId, user: true };
    case "setClosesWithThread":
      return { op: "set_closes_with_thread", tab: c.value.tabId, on: c.value.on };
    case "moveThread":
      return { op: "move_thread", thread: c.value.threadId, space: c.value.spaceId };
    case "archiveThread":
      return { op: "archive_thread", thread: c.value.threadId };
    case "setSnoozed":
      return { op: "set_snoozed", thread: c.value.threadId, snoozed: c.value.snoozed };
    case "snoozeThread":
      return { op: "snooze_thread", thread: c.value.threadId };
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
    case "replaceTerminal":
      return { op: "replace_terminal", old: c.value.oldId, new: c.value.newId };
    case "dropTerminal":
      return { op: "drop_terminal", terminal: c.value.terminalId };
    case "setQuick":
      return { op: "set_quick", thread: c.value.threadId, open: c.value.open, height: c.value.height, forget_ran: c.value.forgetRan };
    case "setInfo":
      return { op: "set_info", thread: c.value.threadId, open: c.value.open };
    case "setCollapsed":
      return { op: "set_collapsed", pane: c.value.paneId, collapsed: c.value.collapsed };
    case "conform":
      return { op: "conform" };
  }
}

const CODES: Record<ErrorCode, Code> = {
  not_found: Code.NotFound,
  invalid_argument: Code.InvalidArgument,
  already_exists: Code.AlreadyExists,
  failed_precondition: Code.FailedPrecondition,
  unimplemented: Code.Unimplemented,
  broken: Code.Internal,
};

/**
 * A layout refusal as the daemon answers it (internal/api layoutError): Go's text ("layout
 * <op>: <detail>: <sentinel>"), and NoRoom's reason alone.
 */
export function layoutRpcError(err: unknown): unknown {
  if (!(err instanceof LayoutError)) return err;
  return new ConnectError(err.noRoom ? err.detail : err.text, CODES[err.code]);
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

// ---- The service (internal/store/layout) ----

/** The pane area the daemon lays out in before any window reported one (layoutstore.DefaultViewport). */
export const DEFAULT_VIEWPORT = { width: 1180, height: 820 };

/** How many windows' reports the viewports keep (viewport.go maxViewports). */
const MAX_VIEWPORTS = 16;

/** Where an import leaves a thread: the shell that becomes its quick terminal is the caller's to label. */
export interface LegacyImported {
  imported: boolean;
  result: LegacyResult;
}

/** LayoutService and the layout source over one state, as internal/store/layout's Manager serves it. */
export class MockLayout {
  private st: State = emptyState();
  private revision = 0;
  /** Each window's last SetViewport (layout px) and its order (viewport.go Viewports). */
  private reports = new Map<string, { width: number; height: number; seq: number }>();
  private seq = 0;
  /** Every Apply, in order: the op as JSON and the client id. */
  applied: { op: Op; clientId: string }[] = [];
  /** The first-load import ran (Layout.legacy_imported). A new database's layout has not. */
  legacyImported = false;
  /** Until the import, the thread tabs a window's command opened (layout_meta legacy_window_tabs). */
  private windowTabs: string[] = [];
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
      /** The setting layout.smart_swap, read at every op as the daemon does; absent: on. */
      smartSwap?: () => boolean;
      /** The setting layout.smart_placement, read at every op as the daemon does; absent: on. */
      smartPlacement?: () => boolean;
      /** The setting layout.threads_open_as, read at every op as the daemon does; absent: tabs. */
      threadsOpenAs?: () => ThreadsOpenAs;
      /** Each thread's creator while it exists, read at every op as the daemon does (Options.creators). */
      creators?: () => Record<string, string>;
      /** Whether a window (by client id) is visible now: the daemon's presence (Viewports.SetVisible). Absent: none is. */
      visible?: (clientId: string) => boolean;
      /** What the first-load import reads of the daemon (internal/daemon legacyImport): threads, terminals, projects, plugin surfaces. */
      legacyInput?: () => Omit<LegacyInput, "panel" | "bottom" | "windowTabs">;
      /** After an import: label each shell it made a thread's quick terminal (termlabel.QuickShell). */
      quickShells?: (quick: Record<string, string>) => void;
    },
  ) {}

  get rev(): number {
    return this.revision;
  }

  state(): State {
    return this.st;
  }

  /** The pane area the daemon lays out in (Viewports.Current): the newest report of a visible window, else the newest of any, else the default. */
  get viewport(): { width: number; height: number } {
    let best: { width: number; height: number; seq: number } | null = null;
    let seen: { width: number; height: number; seq: number } | null = null;
    for (const [id, r] of this.reports) {
      if (!seen || r.seq > seen.seq) seen = r;
      if (id && this.deps.visible && (!best || r.seq > best.seq) && this.deps.visible(id)) best = r;
    }
    const r = best ?? seen;
    return r ? { width: r.width, height: r.height } : { ...DEFAULT_VIEWPORT };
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

  /** The settings an op runs with, read now (Manager.coreOptions). */
  private options(opts: Options = {}): Options {
    const vp = this.viewport;
    return {
      no_smart_swap: this.deps.smartSwap ? !this.deps.smartSwap() : false,
      no_smart_placement: this.deps.smartPlacement ? !this.deps.smartPlacement() : false,
      mode: this.deps.threadsOpenAs?.() ?? "tabs",
      w: vp.width,
      h: vp.height,
      creators: this.deps.creators?.(),
      ...opts,
    };
  }

  /**
   * LayoutService.ImportLegacy: the first-load import of the classic window's panels
   * (internal/layout legacy.go, with what internal/daemon's legacyImport reads of threads and
   * terminals), once in the database's life: a second call changes nothing and answers
   * imported false.
   */
  importLegacy(panelJson: string, bottomJson: string, clientId = ""): { layout: LayoutInit; imported: boolean; result: LegacyResult } {
    this.imports.push({ panelJson, bottomJson, clientId });
    if (this.failImports > 0) {
      this.failImports--;
      fail("failed_precondition", this.importError || "the import failed");
    }
    const none: LegacyResult = { threads: [], quick: {}, folded: [], removed: [], dropped: [] };
    if (this.legacyImported) return { layout: this.get(), imported: false, result: none };
    const inp: LegacyInput = { threads: [], terminals: [], ...this.deps.legacyInput?.(), panel: panelJson, bottom: bottomJson, windowTabs: [...this.windowTabs] };
    const { state, result } = importLegacyCore(this.st, inp, this.deps.ids ?? randomIds);
    const prev = this.st;
    this.st = state;
    this.legacyImported = true;
    this.windowTabs = [];
    this.revision++;
    this.deps.publish({ rev: BigInt(this.revision), change: { case: "delta", value: deltaMsg(prev, this.st, true) }, clientId });
    if (Object.keys(result.quick).length > 0) this.deps.quickShells?.(result.quick);
    return { layout: this.get(), imported: true, result };
  }

  /**
   * Runs an op (Manager.Apply): the pane area the windows reported when it names none
   * (WithArea), the settings read now; a change is one commit (the next rev, one delta event),
   * no change no commit. keep_focus is a call from inside a thread (the commands'); fromWindow
   * marks a window's own command (layoutstore.FromWindow), which the first-load import reads.
   */
  apply(op: Op, clientId = "", opts: Options = {}, fromWindow = false): { rev: number; result: Result; changed: boolean } {
    this.applied.push({ op, clientId });
    const vp = this.viewport;
    const measured = withArea(op, vp.width, vp.height);
    const prev = this.st;
    const { state, result } = applyWith(prev, measured, this.deps.ids ?? randomIds, this.options(opts));
    if (!this.legacyImported) this.windowTabs = trackWindowTabs(this.windowTabs, prev, state, result.tab, fromWindow);
    const changed = this.commit(state, clientId);
    const rev = this.revision;
    if (changed) this.deps.applied?.(measured, result);
    return { rev, result, changed };
  }

  /** SetViewport: a window's pane area (CheckViewport refuses one out of range). */
  setViewport(clientId: string, width: number, height: number): void {
    const ok = (x: number): boolean => x > 0 && x < 1e6;
    if (!ok(width) || !ok(height)) fail("invalid_argument", `viewport ${goG(width)}x${goG(height)}`);
    this.reports.set(clientId, { width, height, seq: ++this.seq });
    if (this.reports.size > MAX_VIEWPORTS) {
      let oldest = "";
      let at = Infinity;
      for (const [id, r] of this.reports) {
        if (r.seq < at) {
          oldest = id;
          at = r.seq;
        }
      }
      this.reports.delete(oldest);
    }
  }

  /** Replaces the layout (a seed, or a test's tree) as one commit. */
  seed(raw: State | string): void {
    const make = typeof raw === "string" ? SEEDS[raw] : undefined;
    if (typeof raw === "string" && !make) fail("not_found", `layout seed "${raw}"`);
    this.commit(decodeState(make ? make() : raw), "");
  }

  /** The daemon's glue (internal/daemon/layout.go) runs an op as the layout store applies one; a refusal is logged there, dropped here. */
  private glue(op: Op): void {
    try {
      this.apply(op);
    } catch (err) {
      if (!(err instanceof LayoutError)) throw err;
    }
  }

  /**
   * The daemon's glue for a thread just snoozed (threadEvent: snooze_thread, unless the layout
   * already marks it snoozed, as a window's snooze with a next thread does first). nextThread
   * is that window's next thread (commands_thread_next.go).
   */
  threadSnoozed(thread: string, nextThread = ""): void {
    if (this.st.threads?.[thread]?.snoozed === true) return;
    this.glue({ op: "snooze_thread", thread, ...(nextThread ? { next: nextThread } : {}) });
  }

  /** The daemon's glue for a thread archived (ShellsGoing: archive_thread). */
  threadArchived(thread: string): void {
    this.glue({ op: "archive_thread", thread });
  }

  /**
   * The daemon's glue for a thread that changed (threadEvent): `keep` (unarchived, woken,
   * renamed or pinned) keeps its tab when that is a preview (keep_tab), and a wake tells the
   * layout (set_snoozed off: its tab goes back where a snooze closed it, its set comes back).
   */
  threadChanged(thread: string, c: { woke: boolean; keep: boolean }): void {
    if (c.keep && this.previewOpen(thread)) this.glue({ op: "keep_tab", thread });
    if (c.woke && this.st.threads?.[thread]?.snoozed === true) this.glue({ op: "set_snoozed", thread, snoozed: false });
  }

  private previewOpen(thread: string): boolean {
    for (const sp of this.st.spaces) for (const p of panes(sp.root)) for (const tb of p.tabs ?? []) if (tb.kind === "thread" && tb.thread === thread) return tb.preview === true;
    return false;
  }

  /** Holds: whether the layout holds terminal id (an open tab, or a remembered one still running). */
  holds(id: string): boolean {
    return holds(this.st, id);
  }

  /** Back to a new database's layout; the rev keeps counting, as a client may hold one. */
  reset(): void {
    this.applied = [];
    this.reports.clear();
    this.imports = [];
    this.failImports = 0;
    this.importError = "";
    this.importDelayMs = 0;
    this.legacyImported = false;
    this.windowTabs = [];
    this.newer = [];
    this.serviceOff = false;
    this.commit(emptyState(), "");
  }

  /** Publishes next as a commit; false when it changes nothing (layoutstore.Unchanged). */
  private commit(next: State, clientId: string): boolean {
    if (unchanged(this.st, next)) return false;
    const prev = this.st;
    this.st = next;
    this.revision++;
    this.deps.publish({ rev: BigInt(this.revision), change: { case: "delta", value: deltaMsg(prev, next, this.legacyImported) }, clientId });
    return true;
  }
}

/** parseMode for a setting value the daemon reads: an unknown one is tabs (Manager.mode). */
export function modeOf(v: string | undefined): ThreadsOpenAs {
  try {
    return parseMode(v ?? "");
  } catch {
    return "tabs";
  }
}
