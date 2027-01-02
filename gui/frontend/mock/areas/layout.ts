/**
 * The layout area: the verbs that act on the window's spaces, panes and tabs (internal/command
 * commands_layout.go, commands_space.go, commands_pane*.go, commands_tab*.go,
 * commands_layout_threads_open_as.go), the view.* verbs that show a page or steer the window
 * (commands_view*.go), and the ui.* verbs (commands_ui*.go), over the mock's layout
 * (mock/layout.ts, a port of internal/layout).
 *
 * Two rules from commands_layout.go hold for every layout verb: from inside a thread (a page,
 * a plugin, a thread's CLI: not Context.FromUser) a verb acts only on the ids it is given (the
 * user's focus is no default there), and it never moves the user's focus without --focus (the
 * op runs with keep_focus; a verb that only moves the focus is refused). A message goes to the
 * CLI only: the app shows the change.
 *
 * thread.open, thread.info, thread.space.move and composer.* stay in
 * mock/layoutVerbs.ts with the thread verbs. The item verbs (file.open, diff, pr, page,
 * gallery; commands_view_items.go, commands_view_diff*.go, commands_view_panel_*.go) check
 * their item over the mock's disk (mock/files.ts) as the daemon checks it over its own.
 */
import { artifactsKeptFor } from "../artifactsKept";
import { create, toJsonString } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { CallOrigin, type UiContext } from "../../src/gen/codefoundry/v1/command_pb";
import { ThreadSchema } from "../../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { LayoutSchema } from "../../src/gen/codefoundry/v1/layout_pb";
import { CompareWorktreeResponseSchema, DiffSourceKind, DiffSourceSchema, type CompareWorktreeResponse, type DiffSource } from "../../src/gen/codefoundry/v1/project_pb";
import { EMPTY_TREE } from "../gitCompare";
import { verb, type CommandEntry } from "../command";
import { CommandError, wrapError } from "../errors";
import { SETTING_PAGES } from "../gen";
import type { InvokeOut } from "../gitops";
import { navigated } from "../navigated";
import { goReadValue } from "../goJson";
import { askingThread, blankArg, callerIsUser, callerThread, callerUnnamed, givenArg, goQuote, takesKeyboard } from "../invoke";
import { appDialog } from "../appDialogs";
import { cleanAbs } from "../fsRules";
import { PAGES_ROOT } from "../pages";
import { nextCheckLine, pageWarnings, WARN_NO_RESIZE } from "../pageChecks";
import { tildePath } from "../requests";
import { runningIn } from "../terminalCommands";
import { andList } from "../asksThread";
import { goG, identify, layoutChange, layoutRpcError, panes, type Node, type Op, type Result, type Space, type State, type Tab, type ThreadState } from "../layout";
import { Layout, lastOpen, spaceOf, threadTabId, type Edge } from "../layoutcore/model";
import { openedTab } from "../layoutcore/opened";
import type { World } from "../world";
import { NO_WINDOW, type Among, type Where } from "../sidebarOrders";
import type { AreaCommands } from "./area";
import { gitHubRefusal, gitOpResult, openBranchPullRequest, openUrlOp } from "./projectGitOps";
import * as B from "./lifecycleBackend";
import { archiveShot, withArchiveUndo } from "./threadArchiveUndo";
import { threadNamed, threadShot, withThreadUndo } from "./threadUndo";
import { trimSpace } from "../goStrings";
import { quoted } from "./lifecycleWords";
// The pickers of thread.goto, pr.goto and file.goto register themselves.
import "./pickers";

type Ctx = UiContext | undefined;
type Args = Record<string, string>;
type UiIntentInit = Parameters<World["emit"]>[0];

/** What FilesystemService.ReadFile answers that the item verbs read (World.readFile). */
export interface DiskRead {
  resolvedPath?: string;
  notFound?: boolean;
  isDir?: boolean;
  mimeType?: string;
  size?: bigint;
  modifiedAt?: bigint;
  outsideHome?: boolean;
}

const out = (message: string, resultJson = ""): Promise<InvokeOut> => Promise.resolve({ message, resultJson });

/** fmt's plural. */
function plural(n: number, word: string): string {
  return `${String(n)} ${word}${n === 1 ? "" : "s"}`;
}

function invalid(msg: string): never {
  throw new CommandError("invalid", msg);
}

function precondition(msg: string): never {
  throw new CommandError("refused", msg);
}

function notFound(msg: string): never {
  throw new CommandError("notfound", msg);
}

// --- ids (RegisterLayout's listers and resolveSpace) ---

/** Every split and pane of the layout. */
function nodesOf(st: State): Node[] {
  const under = (n: Node | null | undefined): Node[] => (n ? [n, ...(n.kids ?? []).flatMap(under)] : []);
  return st.spaces.flatMap((sp) => under(sp.root));
}

/** The tab, pane and draft ids in the layout now, those of a pane or split, and what --beside names: a tab, a pane, or a thread whose tab is open (World.ids listers). */
export function layoutIdListers(state: () => State): Record<"tab" | "pane" | "paneOrSplit" | "beside" | "draft", () => string[]> {
  const nodes = () => nodesOf(state());
  const panesNow = () => nodes().filter((n) => n.t === "pane");
  const tabs = () => nodes().flatMap((n) => (n.tabs ?? []).map((tb) => tb.id));
  const ids = (ns: Node[]) => ns.map((n) => n.id);
  return {
    tab: tabs,
    pane: () => ids(panesNow()),
    paneOrSplit: () => ids(nodes()),
    beside: () => [
      ...ids(panesNow()),
      ...tabs(),
      ...nodes().flatMap((n) => (n.tabs ?? []).flatMap((tb) => (tb.kind === "thread" && tb.thread ? [tb.thread] : []))),
    ],
    draft: () => state().spaces.flatMap((sp) => (sp.drafts ?? []).map((d) => d.id)),
  };
}

/** layout.resolveSpace: a space's id, a name (any case), or a unique suffix of 4+ characters. */
export function resolveSpaceRef(st: State, ref: string): string {
  const byName: string[] = [];
  const bySuffix: string[] = [];
  for (const sp of st.spaces) {
    if (sp.id === ref) return ref;
    if (sp.name.toLowerCase() === ref.toLowerCase()) byName.push(sp.id);
    else if (ref.length >= 4 && sp.id.endsWith(ref)) bySuffix.push(sp.id);
  }
  for (const ids of [byName, bySuffix]) {
    if (ids.length === 1) return ids[0] ?? "";
    if (ids.length > 1) invalid(`${goQuote(ref)} names ${String(ids.length)} spaces (${ids.join(", ")}); pass an id`);
  }
  return notFound(`no space ${goQuote(ref)} (\`code-foundry layout get\` lists them)`);
}

// --- the caller (commands_layout.go) ---

/** wantsFocus: --focus when given, else only the user in person. */
function wantsFocus(ctx: Ctx, a: Args): boolean {
  return a.focus !== undefined ? a.focus === "true" : callerIsUser(ctx);
}

/** onlyFocus: a verb that only moves the focus is refused from inside a thread, or a page, without --focus. */
function onlyFocus(ctx: Ctx, a: Args, name: string): void {
  if (wantsFocus(ctx, a)) return;
  if (fromPage(ctx)) precondition(`${name} only moves the user's focus: a page does that only just after a click in it, and not with focus false`);
  precondition(`${name} only moves the user's focus; from inside a thread pass --focus, and only when the user asked to be taken there`);
}

/** implicit: the user's focus is no default for a call from inside a thread. */
function implicit(ctx: Ctx, arg: string, noun: string): void {
  if (!callerIsUser(ctx)) invalid(`from inside a thread, name the ${noun} (--${arg}): the user's focused ${noun} is not yours to act on; \`code-foundry layout get\` lists the ids`);
}

/** ThreadNextDeps.anchor: a thread's row in the sidebar, its own or its nearest listed creator's; "" for none. */
function sidebarAnchor(world: World, id: string): string {
  const seen = new Set<string>();
  for (let cur = id; cur !== "" && !seen.has(cur); ) {
    seen.add(cur);
    const t = world.threads.get(cur);
    if (!t) return "";
    if (!t.createdBy || !world.threads.has(t.createdBy)) return cur;
    cur = t.createdBy;
  }
  return "";
}

function findSpace(st: State, id: string): Space | undefined {
  return st.spaces.find((s) => s.id === id);
}

function findPane(st: State, id: string): { sp: Space; pane: Node } | undefined {
  for (const sp of st.spaces) {
    const pane = panes(sp.root).find((p) => p.id === id);
    if (pane) return { sp, pane };
  }
  return undefined;
}

function findTab(st: State, id: string): { sp: Space; pane: Node; tab: Tab } | undefined {
  for (const sp of st.spaces) {
    for (const pane of panes(sp.root)) {
      const tab = (pane.tabs ?? []).find((t) => t.id === id);
      if (tab) return { sp, pane, tab };
    }
  }
  return undefined;
}

/** layout.space: arg's space, else the current one for the user. */
function spaceArg(st: State, ctx: Ctx, a: Args, arg: string): Space {
  let id = a[arg] ?? "";
  if (!id) {
    implicit(ctx, arg, "space");
    id = st.current_space;
  }
  return findSpace(st, id) ?? notFound(`no space ${id}`);
}

/** focused: the current space and its focused pane, the user's default. */
function focused(st: State, ctx: Ctx, arg: string, noun: string): { sp: Space; pane: Node } {
  implicit(ctx, arg, noun);
  const sp = findSpace(st, st.current_space);
  if (!sp?.focus) precondition("the current space has no pane");
  const pane = panes(sp.root).find((p) => p.id === sp.focus) ?? precondition("the current space has no pane");
  return { sp, pane };
}

/** layout.pane: arg's pane, else the focused one for the user. */
function paneArg(st: State, ctx: Ctx, a: Args, arg: string): { sp: Space; pane: Node } {
  const id = a[arg] ?? "";
  if (!id) return focused(st, ctx, arg, "pane");
  return findPane(st, id) ?? notFound(`no pane ${id}`);
}

/** layout.tab: arg's tab, else the focused tab for the user. */
function tabArg(st: State, ctx: Ctx, a: Args, arg: string): { sp: Space; pane: Node; tab: Tab } {
  const id = a[arg] ?? "";
  if (!id) {
    const { sp, pane } = focused(st, ctx, arg, "tab");
    const tab = (pane.tabs ?? []).find((t) => t.id === pane.active) ?? precondition("no tab has the focus");
    return { sp, pane, tab };
  }
  return tabById(st, id);
}

/** tabByID. */
function tabById(st: State, id: string): { sp: Space; pane: Node; tab: Tab } {
  const hit = findTab(st, id);
  if (hit) return hit;
  // Opened by a thread that is not on screen: its tab as any other, in no pane yet.
  const tab = openedTab(st, id);
  const sp = tab && st.spaces.find((s) => s.id === spaceOf(st, tab.thread));
  return tab && sp ? { sp, pane: { t: "pane", id: "" }, tab } : notFound(`no tab ${id}`);
}

/** strconv.ParseFloat's syntax (decimal, hex with a p exponent, inf, infinity, nan); null where it errs. */
function goParseFloat(s: string): number | null {
  const sign = s.startsWith("-") ? -1 : 1;
  const body = s.replace(/^[+-]/, "");
  if (/^(inf|infinity)$/i.test(body)) return sign * Infinity;
  if (/^nan$/i.test(body) && body.length === s.length) return NaN;
  // Underscores only go with a base prefix; past the largest float64 is ErrRange.
  if (/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(body)) {
    const n = Number(body);
    return Number.isFinite(n) ? sign * n : null;
  }
  const hex = /^0[xX]((?:_?[0-9a-fA-F])*)(?:\.([0-9a-fA-F]*))?[pP]([+-]?\d+)$/.exec(body);
  if (hex && ((hex[1] ?? "") + (hex[2] ?? "")).replace(/_/g, "") !== "") {
    const int = (hex[1] ?? "").replace(/_/g, "");
    const fr = hex[2] ?? "";
    let m = int ? parseInt(int, 16) : 0;
    for (let i = 0; i < fr.length; i++) m += parseInt(fr.charAt(i), 16) / 16 ** (i + 1);
    return sign * m * 2 ** Number(hex[3]);
  }
  return null;
}

// --- where a verb puts a tab (place.go) ---

/** size: --size between 0 and 1, 0 when not given. */
function sizeOf(a: Args): number {
  const v = a.size ?? "";
  if (!v) return 0;
  const f = goParseFloat(v);
  if (f === null || !(f > 0 && f < 1)) invalid(`--size ${goQuote(v)}: a number between 0 and 1`);
  return f;
}

/** layout.paneOf: the pane that a tab's, a pane's or a thread's id names: a thread's is that of its own tab, which must be open. */
export function paneOf(st: State, id: string): string {
  const tab = threadTabId(st, id);
  return (findPane(st, id) ?? findTab(st, id) ?? (tab ? findTab(st, tab) : undefined))?.pane.id ??
    notFound(`no tab or pane ${id}, nor a thread whose tab is open`);
}

/** layout.place: the place that --pane, --beside and --outer say, as an op takes it; own is the pane that --edge alone is of. */
function place(st: State, a: Args, own: string): { pane?: string; index?: number; edge?: string; frac?: number } {
  const size = sizeOf(a);
  const { pane, beside, outer, edge } = a;
  if ([pane, beside, outer].filter(Boolean).length > 1) invalid("give one of --pane, --beside (with --edge) or --outer");
  let at: { pane?: string; edge?: string } = {};
  if (pane) at = { pane };
  else if (beside) at = { pane: paneOf(st, beside), edge: edge ?? "right" };
  else if (outer) at = { edge: outer };
  else if (edge && own) at = { pane: own, edge };
  if (edge && (pane || outer || !at.pane)) invalid("--edge goes with --beside; an edge of the whole pane area is --outer");
  if (a.index !== undefined && !pane) invalid("--index goes with --pane");
  if (size && !at.edge) invalid("--size is that of a new pane: it goes with --beside or --outer");
  return { ...at, ...(a.index !== undefined ? { index: Number(a.index) } : {}), ...(size ? { frac: size } : {}) };
}

interface Commit {
  rev: number;
  changed: boolean;
  result: Result;
}

/** layout.apply: the op through the store; keep runs it without moving the user's focus. `keyboard`: ApplyOptions.Keyboard. */
function apply(world: World, op: Op, keep: boolean, keyboard = false): Commit {
  try {
    return world.layout.apply(op, "", keep ? { keep_focus: true } : {}, keyboard);
  } catch (err) {
    throw layoutRpcError(err) as Error;
  }
}

/** layout.take: op takes the user's focus when focus, and then the keyboard too (takesKeyboard); else it keeps it. */
function take(world: World, ctx: Ctx, op: Op, focus: boolean): Commit {
  return apply(world, op, !focus, takesKeyboard(ctx, focus));
}

/** layoutResult: the commit's JSON, with msg for the CLI only. */
function layoutResult(ctx: Ctx, c: Commit, msg: string): Promise<InvokeOut> {
  // LayoutResult: rev and changed, then layout.Result's fields embedded.
  const json = JSON.stringify(layoutChange(c));
  if (ctx?.activeView) return out("", json);
  return out(c.changed ? msg : `${msg} (nothing changed)`, json);
}

/** cliOnly: a message for the CLI, nothing for the app. */
function cliOnly(ctx: Ctx, msg: string): Promise<InvokeOut> {
  return out(ctx?.activeView ? "" : msg);
}

// --- intents (commands_ui.go EmitResult) ---

function showView(name: string, params?: Record<string, string>): UiIntentInit {
  return { intent: { case: "showView", value: { name, ...(params ? { params } : {}) } } };
}

/** Windows: the app windows connected now (GUI EventService streams, mock/clients.ts). */
function windowsOf(world: World): number {
  return world.clients.windows();
}

/** Origin page or plugin. */
function fromPage(ctx: Ctx): boolean {
  return ctx?.origin === CallOrigin.PAGE || ctx?.origin === CallOrigin.PLUGIN;
}

/** refusePage: a thread's CLI call while no window shows that thread needs --focus. */
function refusePage(world: World, ctx: Ctx, a: Args): void {
  const fromThread = !ctx?.activeView && callerThread(ctx) !== "";
  if (fromThread && a.focus !== "true" && windowsOf(world) > 0 && !viewed(world, callerThread(ctx))) {
    precondition("the user is looking at something else; pass --focus to take them there anyway");
  }
}

/** Manager.Viewed: a window has the thread's view open (a WatchThread stream). */
function viewed(world: World, id: string): boolean {
  return world.logs.viewed(id);
}

// --- layout.get ---

/** layoutFor: a page's or an unnamed caller's copy leaves out the command lines a terminal ran. */
function layoutFor(ctx: Ctx, st: State): State {
  if (!callerUnnamed(ctx)) return st;
  const c = structuredClone(st);
  const withoutRan = (tb: Tab | undefined) => {
    if (!tb?.params?.ran) return;
    delete tb.params.ran;
    if (Object.keys(tb.params).length === 0) delete tb.params;
  };
  for (const sp of c.spaces) for (const p of panes(sp.root)) for (const tb of p.tabs ?? []) withoutRan(tb);
  for (const ts of Object.values(c.threads ?? {})) {
    // Ran is omitempty: emptied, it leaves the JSON.
    if (ts.quick) delete ts.quick.ran;
    for (const rt of ts.remembered?.tabs ?? []) {
      withoutRan(rt.tab);
      if (rt.fresh) delete rt.fresh.ran;
    }
  }
  return c;
}

/** tabWords: a tab's kind, its thread, and its title or manual name. */
function tabWords(tb: Tab, names: Map<string, string> | null): string {
  let w = tb.kind;
  if (tb.thread) {
    w += (tb.kind === "thread" ? " " : " of ") + tb.thread;
    const n = names?.get(tb.thread);
    if (n) w += ` ${goQuote(n)}`;
  }
  const term = tb.params?.terminal;
  if (tb.kind === "terminal" && term) w += ` terminal ${term}`;
  if (tb.name) w += ` named ${goQuote(tb.name)}`;
  else if (tb.title) w += ` ${goQuote(tb.title)}`;
  if (tb.preview) w += " (preview)";
  return w;
}

function writeNode(lines: string[], sp: Space, n: Node | null | undefined, depth: number, names: Map<string, string>): void {
  if (!n) return;
  const pad = "  ".repeat(depth);
  if (n.t !== "pane") {
    lines.push(`${pad}${n.dir ?? ""} ${n.id} [${(n.sizes ?? []).map((s) => s.toFixed(2)).join(" ")}]`);
    for (const k of n.kids ?? []) writeNode(lines, sp, k, depth + 1, names);
    return;
  }
  lines.push(`${pad}pane ${n.id}${n.collapsed ? " (collapsed)" : ""}${n.id === sp.focus ? " (focused)" : ""}`);
  for (const tb of n.tabs ?? []) lines.push(`${pad}  ${tb.id === n.active ? "*" : " "} ${tb.id} ${tabWords(tb, names)}`);
}

function writeThreads(lines: string[], threads: Record<string, ThreadState>, defaultSpace: string, names: Map<string, string>): void {
  const ids = Object.keys(threads)
    .sort()
    .filter((id) => {
      const ts = threads[id];
      return !(ts && ts.space === defaultSpace && (!ts.quick || (!ts.quick.open && !ts.quick.fresh)) && !ts.remembered && ts.info === undefined);
    });
  if (ids.length === 0) return;
  lines.push("threads");
  for (const id of ids) {
    const ts = threads[id];
    if (!ts) continue;
    let line = `  thread ${id}`;
    const n = names.get(id);
    if (n) line += ` ${goQuote(n)}`;
    line += ` in space ${ts.space}`;
    if (ts.quick?.fresh) line += ", quick terminal comes back open as a fresh shell";
    else if (ts.quick?.open) line += ", quick terminal open";
    if (ts.quick?.ran) line += ` (ran ${goQuote(ts.quick.ran)})`;
    if (ts.info !== undefined) line += ts.info ? ", info card shown" : ", info card hidden";
    lines.push(line);
    for (const rt of ts.remembered?.tabs ?? []) {
      let r = `    remembered ${rt.tab.id} ${tabWords(rt.tab, null)}`;
      if (rt.pane) {
        r += ` in pane ${rt.pane}`;
        if (rt.space && rt.space !== ts.space) r += ` of space ${rt.space}`;
      } else {
        r += ", placed fresh beside the thread";
      }
      if (rt.fresh) r += ` (comes back as a fresh shell${rt.fresh.ran ? `; ran ${goQuote(rt.fresh.ran)}` : ""})`;
      lines.push(r);
    }
  }
}

function threadNames(world: World): Map<string, string> {
  return new Map([...world.threads.values()].map((t) => [t.id, t.name]));
}

/** tabSummary (commands_layout.go): a tab as layout.get has it. */
function tabSummary(space: string, p: Node, tb: Tab) {
  const terminal = tb.kind === "terminal" ? tb.params?.terminal : undefined, draft = tb.kind === "compose" ? tb.params?.draft : undefined;
  return {
    id: tb.id, spaceId: space, paneId: p.id, kind: tb.kind, ...(tb.thread ? { threadId: tb.thread } : {}), ...(terminal ? { terminalId: terminal } : {}),
    ...(draft ? { draftId: draft } : {}), ...(tb.title ? { title: tb.title } : {}), ...(tb.name ? { name: tb.name } : {}), active: p.active === tb.id, ...(tb.preview ? { preview: true } : {}),
  };
}

/** layoutNode: a pane with its tabs, or a split with its children. */
function layoutNode(space: string, n: Node): Record<string, unknown> {
  if (n.t !== "pane") {
    return { id: n.id, kind: n.t, direction: n.dir === "col" ? "column" : "row", sizes: [...(n.sizes ?? [])], children: (n.kids ?? []).map((k) => layoutNode(space, k)), tabs: [] };
  }
  return { id: n.id, kind: n.t, sizes: [], children: [], tabs: (n.tabs ?? []).map((tb) => tabSummary(space, n, tb)), ...(n.collapsed ? { collapsed: true } : {}) };
}

/** withTabsOf: the space with only the tabs of thread in its panes. */
function withTabsOf(sp: Space, thread: string): Space {
  const only = (n: Node): Node => ({ ...n, ...(n.kids ? { kids: n.kids.map(only) } : {}), ...(n.tabs ? { tabs: n.tabs.filter((tb) => tb.thread === thread) } : {}) });
  return { ...sp, root: sp.root ? only(sp.root) : sp.root };
}

/**
 * layout.get's outline and its JSON (pageapi.Layout), as the caller may read them; space is an
 * id, as the registry resolves it. A page's read gives the JSON (pageReads.ts).
 */
export function layoutView(world: World, ctx: Ctx, a: { space?: string; thread?: string }): { lines: string[]; view: Record<string, unknown> } {
  const L = world.layout;
  const st = layoutFor(ctx, L.state());
  const vp = L.viewport;
  const only = a.space ?? "";
  const thread = a.thread ?? "";
  const spaces = st.spaces
    .filter((sp) => !only || sp.id === only)
    .map((sp) => (thread ? withTabsOf(sp, thread) : sp))
    .filter((sp) => !thread || panes(sp.root).some((p) => (p.tabs ?? []).length > 0));
  const threads = Object.fromEntries(Object.entries(st.threads ?? {}).filter(([id, ts]) => (!only || ts.space === only) && (!thread || id === thread)));
  const names = threadNames(world);
  const lines = [`rev ${String(L.rev)}, laid out in ${goG(vp.width)}x${goG(vp.height)}`];
  if (L.newer.length > 0) lines.push(`a newer build wrote the stored layout (${L.newer.join("; ")}): this is what this build understands of it, and no change is saved`);
  for (const sp of spaces) {
    lines.push(`space ${sp.id} ${goQuote(sp.name)}${sp.id === st.current_space ? " (current)" : ""}${sp.id === st.default_space ? " (default: threads with no space live here)" : ""}`);
    if (!sp.root) lines.push("  (no panes)");
    writeNode(lines, sp, sp.root, 1, names);
  }
  if (thread && spaces.length === 0) lines.push(`thread ${thread} has no tab open`);
  writeThreads(lines, threads, st.default_space, names);
  const view = {
    revision: L.rev, width: vp.width, height: vp.height, currentSpaceId: st.current_space, defaultSpaceId: st.default_space,
    spaces: spaces.map((sp) => ({
      id: sp.id, name: sp.name, ...(sp.root ? { root: layoutNode(sp.id, sp.root) } : {}), ...(sp.focus ? { focusedPaneId: sp.focus } : {}),
      drafts: (sp.drafts ?? []).map((d) => ({ id: d.id, ...(d.label ? { label: d.label } : {}) })),
    })),
    threads: Object.keys(threads).sort().map((id) => {
      const ts = threads[id];
      return { id, spaceId: ts?.space ?? "", ...(ts?.quick?.open ? { quickOpen: true } : {}), ...(ts?.snoozed ? { snoozed: true } : {}) };
    }),
  };
  return { lines, view };
}

function readCommands(world: World): CommandEntry[] {
  return [
    verb("layout.get", {
      run: (ctx, a) => {
        const { lines, view } = layoutView(world, ctx, a);
        return out(lines.join("\n"), JSON.stringify(view));
      },
    }),
    // commands_layout_window.go: the whole layout as the window models it, as protojson.
    verb("layout.window", {
      run: () => out("", toJsonString(LayoutSchema, create(LayoutSchema, world.layout.get()))),
    }),
  ];
}

// --- space.* (commands_space.go) ---

interface Removal {
  space: Space;
  to: Space | null;
  tabs: number;
  threads: string[];
}

/** layout.removal: what space.remove would do, or its refusal. */
function removal(world: World, ctx: Ctx, a: Args): Removal {
  const st = world.layout.state();
  const sp = spaceArg(st, ctx, a, "space");
  if (st.spaces.length === 1) precondition(`${goQuote(sp.name)} is the last space: it cannot be removed`);
  const tabs = panes(sp.root).reduce((n, p) => n + (p.tabs?.length ?? 0), 0);
  const archive = a.archive === "true";
  if (archive && a.to) invalid("move its threads (--to) or archive them (--archive), not both");
  let to: Space | null = null;
  if (!archive) {
    let id = a.to ?? "";
    if (!id) {
      const i = st.spaces.findIndex((s) => s.id === sp.id);
      id = (i === 0 ? st.spaces[1] : st.spaces[Math.max(i - 1, 0)])?.id ?? "";
    }
    to = findSpace(st, id) ?? null;
    if (!to || id === sp.id) invalid("--to must name another space");
  }
  // The sidebar's threads (the user's, and children whose creator is gone) that are not archived.
  const threads = [...world.threads.values()]
    .filter((t) => t.archivedAt === null && (!t.createdBy || !world.threads.has(t.createdBy)) && (st.threads?.[t.id]?.space ?? st.default_space) === sp.id)
    .map((t) => t.id);
  return { space: sp, to, tabs, threads };
}

function removalQuestion(rm: Removal): [string, string] {
  const its = (n: number, noun: string, one: string, many: string) => (n === 1 ? `its ${noun} ${one}` : `its ${String(n)} ${noun}s ${many}`);
  const parts: string[] = [];
  if (rm.tabs > 0) parts.push(its(rm.tabs, "tab", "closes", "close"));
  const n = rm.threads.length;
  if (n > 0) parts.push(rm.to ? its(n, "thread", `moves to ${quoted(rm.to.name)}`, `move to ${quoted(rm.to.name)}`) : its(n, "thread", "is archived", "are archived"));
  const [first, second] = parts;
  if (!first) return [`Remove the space ${quoted(rm.space.name)}?`, ""];
  const detail = `${first.charAt(0).toUpperCase()}${first.slice(1)}${second ? `, and ${second}` : ""}.`;
  return [`Remove the space ${quoted(rm.space.name)}?`, detail];
}

function spaceCommands(world: World): CommandEntry[] {
  const L = world.layout;
  const nameOf = (id: string) => findSpace(L.state(), id)?.name ?? "";
  // space.remove with ask: the window's Remove Space dialog on what the call gives (commands_space.go).
  appDialog("space.remove", {
    view: "space.remove", name: "the Remove Space dialog", shows: "layout.get",
    params: (_w, c, a) => {
      const rm = removal(world, c, a);
      return { space: rm.space.id, ...(a.archive === "true" ? { archive: "true" } : givenArg(c, "to") && rm.to ? { to: rm.to.id } : {}) };
    },
  });
  return [
    verb("space.new", {
      run: (ctx, a) => {
        const switchTo = wantsFocus(ctx, a);
        const c = apply(world, { op: "new_space", ...(a.name ? { name: a.name } : {}), switch: switchTo }, false, takesKeyboard(ctx, switchTo));
        return layoutResult(ctx, c, `new space ${c.result.space ?? ""} ${goQuote(nameOf(c.result.space ?? ""))}`);
      },
    }),
    verb("space.rename", {
      run: (ctx, a) => {
        const sp = spaceArg(L.state(), ctx, a, "space");
        const c = apply(world, { op: "rename_space", space: sp.id, name: a.name ?? "" }, false);
        return layoutResult(ctx, c, `space ${sp.id} is ${goQuote(a.name ?? "")}`);
      },
    }),
    verb("space.remove", {
      confirm: (ctx, a) => {
        try {
          return removalQuestion(removal(world, ctx, a));
        } catch {
          return "";
        }
      },
      confirmIf: (ctx, a) => {
        try {
          const rm = removal(world, ctx, a);
          return rm.tabs > 0 || rm.threads.length > 0;
        } catch {
          return false;
        }
      },
      run: async (ctx, a) => {
        const rm = removal(world, ctx, a);
        // What it archives comes back with its undo, not the space (spaceRemoveUndo).
        const shot = !rm.to && rm.threads.length > 0 ? archiveShot(world, rm.threads) : null;
        // thread.archive with the asking thread (askingThread: the CLI's thread, "" for the window);
        // a refusal is the Archive's code and words after "archive thread <id>: ".
        if (!rm.to) {
          for (const id of rm.threads) {
            try {
              B.archive(world, id, true, ctx?.activeView ? "" : callerThread(ctx));
            } catch (err) {
              throw wrapError(`archive thread ${id}`, err);
            }
          }
        }
        const c = apply(world, { op: "remove_space", space: rm.space.id, ...(rm.to ? { to: rm.to.id } : {}) }, !callerIsUser(ctx));
        let msg = `removed space ${rm.space.id} ${goQuote(rm.space.name)}`;
        if (rm.threads.length > 0) msg += rm.to ? `; ${plural(rm.threads.length, "thread")} moved to ${goQuote(rm.to.name)}` : `; archived ${plural(rm.threads.length, "thread")}`;
        const res = await layoutResult(ctx, c, msg);
        if (!shot) return res;
        const stays = "The space and its tabs stay removed";
        return withArchiveUndo(world, ctx, "space.remove", shot, res, `Removed the space “${rm.space.name}” and archived ${plural(rm.threads.length, "thread")}`, shot.loses ? `${shot.loses}. ${stays}` : stays);
      },
    }),
    verb("space.focus", {
      run: (ctx, a) => {
        onlyFocus(ctx, a, "space.focus");
        const st = L.state();
        let id = a.space ?? "";
        if (a.index !== undefined && id) invalid("give a space or --index, not both");
        if (a.index !== undefined) {
          const i = Number(a.index);
          if (i < 1 || i > st.spaces.length) invalid(`index ${String(i)}: there are ${String(st.spaces.length)} spaces`);
          id = st.spaces[i - 1]?.id ?? "";
        } else if (!id) {
          invalid("name a space, or its place with --index");
        }
        const c = take(world, ctx, { op: "switch_space", space: id }, true);
        return layoutResult(ctx, c, `switched to space ${id} ${goQuote(nameOf(id))}`);
      },
    }),
    verb("space.move", {
      run: (ctx, a) => {
        const st = L.state();
        const id = a.space ?? "";
        const order = st.spaces.map((s) => s.id).filter((s) => s !== id);
        if (order.length === st.spaces.length) notFound(`no space ${id}`);
        const i = Number(a.index);
        if (i < 1 || i > st.spaces.length) invalid(`index ${String(i)}: there are ${String(st.spaces.length)} spaces`);
        order.splice(i - 1, 0, id);
        const c = apply(world, { op: "reorder_spaces", order }, false);
        return layoutResult(ctx, c, `space ${id} is now ${String(i)} of ${String(order.length)}`);
      },
    }),
  ];
}

// --- pane.* (commands_pane*.go) ---

const DIRS: Record<string, { side: Edge; words: string }> = {
  left: { side: "left", words: "left of" },
  down: { side: "bottom", words: "below" },
  up: { side: "top", words: "above" },
  right: { side: "right", words: "right of" },
};

/** paneShare: set_sizes that gives a pane one share of its split, the others keeping their proportions in the rest. */
function paneShare(st: State, id: string, share: number[]): Op {
  const at = findPane(st, id) ?? notFound(`no pane or split ${id}`);
  const [own = 0] = share;
  if (share.length !== 1 || !(own > 0 && own < 1)) invalid("a pane takes one share, between 0 and 1; its split takes one for each child");
  const split = nodesOf(st).find((n) => n.kids?.some((k) => k.id === id));
  if (!split) precondition(`pane ${at.pane.id} has its space to itself: there is nothing to share`);
  const kids = split.kids ?? [];
  const sizes = split.sizes ?? [];
  const rest = sizes.reduce((sum, s, i) => (kids[i]?.id === id ? sum : sum + s), 0);
  return { op: "set_sizes", split: split.id, sizes: sizes.map((s, i) => (kids[i]?.id === id ? own : (s * (1 - own)) / rest)) };
}

function paneCommands(world: World): CommandEntry[] {
  const L = world.layout;
  // layout.neighbour: --to when the caller resolved it, else the neighbour in the stored layout.
  const neighbour = (ctx: Ctx, a: Args): { pane: Node; to: string; why: string } => {
    const { sp, pane } = paneArg(L.state(), ctx, a, "pane");
    if (a.to) return { pane, to: a.to, why: "" };
    const { side, words } = DIRS[a.direction ?? ""] ?? invalid("no direction");
    const vp = L.viewport;
    return { pane, to: new Layout(sp.root, vp.width, vp.height).neighbour(sp.root, pane.id, side, sp.mru ?? []), why: `no pane ${words} pane ${pane.id}` };
  };
  return [
    verb("pane.focus", {
      run: (ctx, a) => {
        onlyFocus(ctx, a, "pane.focus");
        let to = a.pane ?? "";
        if (a.direction) {
          const n = neighbour(ctx, a);
          if (!n.to) return cliOnly(ctx, n.why);
          to = n.to;
        }
        if (!to) invalid("name a pane, or a direction to go from the focused one");
        const c = take(world, ctx, { op: "focus_pane", pane: to }, true);
        return layoutResult(ctx, c, `focused pane ${to}`);
      },
    }),
    verb("pane.move", {
      run: (ctx, a) => {
        const f = sizeOf(a);
        if (["direction", "beside", "into", "outer", "space"].filter((k) => a[k]).length !== 1) invalid("give one of a direction, --beside (with --edge), --into, --outer or --space");
        if (a.edge && !a.beside) invalid("--edge goes with --beside; an edge of the whole pane area is --outer");
        if (a.index !== undefined && !a.into) invalid("--index goes with --into");
        if (a.size && !a.beside && !a.outer) invalid("--size goes with --beside or --outer");
        const st = L.state();
        if (a.direction) {
          const { pane, to, why } = neighbour(ctx, a);
          if (!to) return cliOnly(ctx, why);
          const c = apply(world, { op: "swap_pane", pane: pane.id, target: to }, !callerIsUser(ctx));
          return layoutResult(ctx, c, `swapped pane ${pane.id} with ${to}`);
        }
        const pane = paneArg(st, ctx, a, "pane").pane.id;
        let op: Op;
        if (a.beside) op = { op: "move_pane", pane, target: paneOf(st, a.beside), edge: a.edge ?? "right", ...(f ? { frac: f } : {}) };
        else if (a.into) op = { op: "merge_pane", pane, target: a.into, ...(a.index !== undefined ? { index: Number(a.index) } : {}) };
        else if (a.outer) op = { op: "move_pane", pane, edge: a.outer, ...(f ? { frac: f } : {}) };
        else op = { op: "move_pane", pane, space: a.space };
        const c = take(world, ctx, op, wantsFocus(ctx, a));
        return layoutResult(ctx, c, `moved pane ${pane} (now pane ${c.result.pane ?? ""} in space ${c.result.space ?? ""})`);
      },
    }),
    verb("pane.close", {
      run: (ctx, a) => {
        const { pane } = paneArg(L.state(), ctx, a, "pane");
        const user = callerIsUser(ctx);
        const c = apply(world, { op: "close_pane", pane: pane.id, record: user, ...(a.next ? { next: a.next } : {}) }, !user);
        return layoutResult(ctx, c, `closed pane ${pane.id} (${plural(c.result.closed?.length ?? 0, "tab")})`);
      },
    }),
    verb("pane.resize", {
      run: (ctx, a) => {
        const sizes = (a.size ?? "").split(",").map((s) => {
          // strings.TrimSpace, then strconv.ParseFloat: inf and nan parse, and set_sizes refuses them.
          const n = goParseFloat(s.trim());
          if (n === null) invalid(`size ${goQuote(a.size ?? "")}: a number, or comma-separated numbers`);
          return n;
        });
        const id = a.pane ?? "";
        const st = L.state();
        const isSplit = nodesOf(st).some((n) => n.t !== "pane" && n.id === id);
        const c = apply(world, isSplit ? { op: "set_sizes", split: id, sizes } : paneShare(st, id, sizes), !callerIsUser(ctx));
        return layoutResult(ctx, c, `resized ${id}`);
      },
    }),
    verb("pane.collapse", {
      run: (ctx, a) => {
        const { sp, pane } = paneArg(L.state(), ctx, a, "pane");
        const collapse = a.on !== undefined ? a.on === "true" : !pane.collapsed;
        if (collapse && !pane.collapsed && lastOpen(sp, pane.id)) precondition(`pane ${pane.id} is the last open pane of its space: it cannot be collapsed`);
        const c = apply(world, { op: "set_collapsed", pane: pane.id, collapsed: collapse }, !callerIsUser(ctx));
        return layoutResult(ctx, c, `${collapse ? "collapsed" : "opened"} pane ${pane.id}`);
      },
    }),
    verb("pane.fullscreen", {
      run: (ctx, a) => {
        onlyFocus(ctx, a, "pane.fullscreen");
        const mode = a.on === undefined ? "toggle" : a.on === "true" ? "on" : "off";
        const params: Record<string, string> = { mode };
        if (a.pane) {
          if (mode === "off") invalid("--pane with --on=false: full screen ends for the whole window");
          params.pane = a.pane;
        }
        return world.emitTo(showView("pane.fullscreen", params)).cliResult(ctx);
      },
    }),
  ];
}

// --- tab.* (commands_tab*.go) ---

/** layout.namedTabs: the tabs --tab names (several, comma separated), or the focused one for the user. */
function namedTabs(st: State, ctx: Ctx, a: Args): { pane: Node; tab: Tab }[] {
  const ids = (a.tab ?? "").split(",").filter(Boolean);
  return ids.length === 0 ? [tabArg(st, ctx, {}, "tab")] : ids.map((id) => tabById(st, id));
}

/** layout.kept: the tab that --others keeps, and its pane. */
function keptTab(st: State, ctx: Ctx, a: Args): { pane: Node; tab: Tab } {
  const [tab, ...more] = namedTabs(st, ctx, a);
  if (!tab || more.length > 0) invalid(`--others keeps one tab, and ${String(more.length + 1)} are given`);
  return tab;
}

/** layout.closing: the tabs that tab.close closes when they are more than one the caller named, and the terminals among them that end. */
function closing(world: World, ctx: Ctx, a: Args): { tabs: Tab[]; running: string[] } {
  const st = world.layout.state();
  let tabs: Tab[] = [];
  if (a.others === "true") {
    const { pane, tab } = keptTab(st, ctx, a);
    tabs = (pane.tabs ?? []).filter((t) => t.id !== tab.id);
  } else if (!a.thread) {
    tabs = namedTabs(st, ctx, a).map((t) => t.tab);
    if (tabs.length < 2) tabs = [];
  }
  const threads = tabs.filter((t) => t.kind === "thread").map((t) => t.thread ?? "");
  const ending = tabs.filter((t) => t.kind === "terminal" && !(t.thread && !t.stays && threads.includes(t.thread)));
  // layout.running: what runs in them, each once, in order.
  const running = [...new Set(ending.map((t) => runningIn(world, t.params?.terminal ?? "")).filter(Boolean))];
  return { tabs, running };
}

/** remembered: how many linked tabs a close put away, "" for none. */
function remembered(r: Result, whose: string): string {
  const n = r.kept?.length ?? 0;
  return n === 0 ? "" : `; ${plural(n, "linked tab")}${whose} remembered`;
}

/** layout.goneTabs: the closed tabs that cannot come back (a thread archived or gone, a file gone). */
function goneTabs(world: World, sp: Space): string[] {
  const gone: string[] = [];
  for (const e of sp.closed ?? []) {
    for (const tb of e.tabs) {
      if (tb.thread) {
        const t = world.threads.get(tb.thread);
        if (!t || t.archivedAt !== null) {
          gone.push(tb.id);
          continue;
        }
      }
      if (tb.kind === "file" && !fileExists(world, tb.params?.path ?? "", tb.params?.base ?? "")) gone.push(tb.id);
    }
  }
  return gone;
}

function fileExists(world: World, path: string, base: string): boolean {
  if (!path) return false;
  const abs = !path.startsWith("/") && base ? `${base}/${path}` : path;
  try {
    return !(world.readFile?.("", abs).notFound ?? false);
  } catch {
    // Outside home: the daemon stats it; the mock's disk has nothing there.
    return false;
  }
}

/** layout.renameThread: a thread's tab renames the thread (thread.rename), or names it again (RegenerateName), with the rename's undo (tabRenameUndo). */
async function renameThread(world: World, ctx: Ctx, thread: string, name: string, auto: boolean): Promise<InvokeOut> {
  const before = threadShot(world, thread), of = threadNamed(world, thread);
  let t;
  if (auto) t = await B.regenerateName(world, thread);
  else {
    if (!name) invalid("a thread's tab is the thread: give a name, or --auto to generate one");
    t = B.rename(world, thread, name);
  }
  const label = t.name ? `${t.name} (${t.id})` : t.id;
  const out = { message: `renamed thread ${label}`, resultJson: toJsonString(ThreadSchema, create(ThreadSchema, world.threadMsg(t))) };
  return withThreadUndo(world, ctx, "tab.rename", thread, before, auto ? `Renamed ${of} by its task` : `Renamed ${of} to “${trimSpace(name)}”`, out);
}

function tabCommands(world: World): CommandEntry[] {
  const L = world.layout;
  const renameTab = (ctx: Ctx, a: Args, name: string, auto: boolean): Promise<InvokeOut> => {
    const { tab } = tabArg(L.state(), ctx, a, "tab");
    if (tab.kind === "thread") return renameThread(world, ctx, tab.thread ?? "", name, auto);
    const c = apply(world, { op: "rename_tab", tab: tab.id, name }, !callerIsUser(ctx));
    return layoutResult(ctx, c, name ? `renamed tab ${tab.id} to ${goQuote(name)}` : `tab ${tab.id} goes by its automatic name`);
  };
  return [
    verb("tab.focus", {
      run: (ctx, a) => {
        let tab = a.tab ?? "";
        if (Boolean(tab) === Boolean(a.step)) invalid("give one of a tab, next or previous");
        if (tab && a.pane) invalid("--pane goes with next and previous: a tab is in one pane");
        if (!tab) {
          const { pane } = paneArg(L.state(), ctx, a, "pane");
          const tabs = pane.tabs ?? [];
          const n = tabs.length;
          const i = tabs.findIndex((t) => t.id === pane.active);
          tab = tabs[(i + (a.step === "previous" ? -1 : 1) + n) % n]?.id ?? "";
        }
        const c = take(world, ctx, { op: "focus_tab", tab }, wantsFocus(ctx, a));
        return layoutResult(ctx, c, `focused tab ${tab}`);
      },
    }),
    verb("tab.move", {
      run: (ctx, a) => {
        const st = L.state();
        const { pane, tab } = tabArg(st, ctx, a, "tab");
        const to = place(st, a, pane.id);
        if (!to.pane && !to.edge && !a.space) invalid("give one of --pane, --beside (with --edge), --outer or --space");
        if (to.pane === pane.id && to.edge && (pane.tabs ?? []).length < 2) precondition(`pane ${pane.id} has one tab: nothing to split off`);
        const c = take(world, ctx, { op: "move_tab", tab: tab.id, ...(a.space ? { space: a.space } : {}), ...to }, wantsFocus(ctx, a));
        return layoutResult(ctx, c, `moved tab ${tab.id} to pane ${c.result.pane ?? ""} in space ${c.result.space ?? ""}`);
      },
    }),
    verb("tab.close", {
      rows: { "tab.close --thread active": { when: (ctx) => Boolean(ctx?.activeThreadId) } },
      // An idle shell just closes: only a program that runs in one of them asks.
      confirmIf: (ctx, a) => {
        try {
          return closing(world, ctx, a).running.length > 0;
        } catch {
          return false;
        }
      },
      confirm: (ctx, a) => {
        try {
          const { tabs, running } = closing(world, ctx, a);
          if (running.length === 0) return "";
          const question = `Close ${plural(tabs.length, "tab")}?`;
          if (running.length === 1) return [question, `${running[0] ?? ""} is still running in one of them and ends.`];
          return [question, `${andList(running)} are still running in them and end.`];
        } catch {
          return "";
        }
      },
      run: async (ctx, a) => {
        const user = callerIsUser(ctx);
        const next = a.next ? { next: a.next } : {};
        if (a.thread && (a.tab || a.others === "true")) invalid("give tabs or --thread, not both: --thread closes the thread's tab");
        if (a.thread) {
          if (!world.threads.has(a.thread)) notFound(`thread ${a.thread}`);
          const c = apply(world, { op: "close_thread", thread: a.thread, record: user, ...next }, !user);
          return layoutResult(ctx, c, `closed thread ${a.thread}'s tab${remembered(c.result, "")}`);
        }
        if (a.others === "true") {
          const { pane, tab } = keptTab(L.state(), ctx, a);
          const c = apply(world, { op: "close_other_tabs", tab: tab.id, record: user }, !user);
          const n = c.result.closed?.length ?? 0;
          return layoutResult(ctx, c, n === 0 ? `pane ${pane.id} has no other tabs` : `closed ${plural(n, "other tab")} in pane ${pane.id}${remembered(c.result, "")}`);
        }
        const said: InvokeOut[] = [];
        for (const { tab } of namedTabs(L.state(), ctx, a)) {
          // One that went with the thread before it is not closed twice.
          if (said.length > 0 && !findTab(L.state(), tab.id)) continue;
          const op: Op = tab.kind === "thread" ? { op: "close_thread", thread: tab.thread ?? "", record: user, ...next } : { op: "close_tab", tab: tab.id, record: user };
          const c = apply(world, op, !user);
          said.push(await layoutResult(ctx, c, `closed tab ${tab.id}${remembered(c.result, " of its thread")}`));
        }
        return { message: said.map((r) => r.message).join("\n"), resultJson: said.at(-1)?.resultJson ?? "" };
      },
    }),
    verb("tab.reopen", {
      run: (ctx, a) => {
        const sp = spaceArg(L.state(), ctx, a, "space");
        const c = take(world, ctx, { op: "reopen_closed", space: sp.id, gone: goneTabs(world, sp) }, wantsFocus(ctx, a));
        const r = c.result;
        if (!r.tab) return cliOnly(ctx, `nothing to reopen in space ${sp.id} ${goQuote(sp.name)}`);
        if (r.existing) return layoutResult(ctx, c, `tab ${r.tab} is open again already: focused it in pane ${r.pane ?? ""}`);
        if (r.collapsed) return layoutResult(ctx, c, `reopened tab ${r.tab} in pane ${r.pane ?? ""}, collapsed: there is no room to open it here`);
        return layoutResult(ctx, c, `reopened tab ${r.tab} in pane ${r.pane ?? ""}`);
      },
    }),
    verb("tab.rename", {
      run: (ctx, a) => {
        if (a.auto === "true" && a.name) invalid("give a name or --auto, not both");
        return renameTab(ctx, a, a.name ?? "", a.auto === "true");
      },
    }),
  ];
}

// --- view.* (commands_view*.go) ---

/** PanelResult: where the layout has an item verb's tab. */
interface PanelResult {
  windows: number;
  thread: string;
  tab?: string;
  pane?: string;
  space?: string;
  rule?: string;
  existing?: boolean;
  tab_thread?: string;
  thread_not_open?: boolean;
  behind?: boolean;
  other_space?: boolean;
  tab_focused?: boolean;
  /** The layout's revision with the tab where it is, for navigated: in no JSON. */
  rev?: number;
}

const RULE_PHRASES: Record<string, string> = {
  "2": "beside the thread's other tabs",
  "3": "in a pane next to the thread's",
  "4": "in a pane of linked tabs",
  "5": "in a new pane right of the thread",
  "6": "in the thread's own pane",
  pane: "in the pane asked for",
  focused: "in the focused pane",
  near: "in the pane of the nearest thread",
  kind: "beside the thread's other tabs of its kind",
  "kind-any": "with the open tabs of its kind",
};

/** PanelResult.tabMessage. */
function panelMessage(r: PanelResult): string {
  let msg = r.thread ? `opened tab ${r.tab ?? ""} in pane ${r.pane ?? ""} for thread ${r.thread}` : `opened tab ${r.tab ?? ""} (of no thread) in pane ${r.pane ?? ""} of space ${r.space ?? ""}`;
  const phrase = RULE_PHRASES[r.rule ?? ""];
  if (phrase) msg += ` (${phrase})`;
  if (!r.pane && r.existing) {
    msg = `thread ${r.tab_thread ?? ""}'s tab ${r.tab ?? ""} is already open (nothing new opened)`;
  } else if (!r.pane) {
    msg = `opened tab ${r.tab ?? ""} beside thread ${r.thread}`;
  } else if (r.existing && !r.tab_thread) {
    msg = `tab ${r.tab ?? ""} (of no thread) is already open in pane ${r.pane ?? ""} (nothing new opened)`;
  } else if (r.existing) {
    msg = `thread ${r.tab_thread ?? ""}'s tab ${r.tab ?? ""} is already open in pane ${r.pane ?? ""} (nothing new opened)`;
  } else if (r.thread_not_open) {
    const where = r.rule === "kind" || r.rule === "kind-any" ? "with the open tabs of its kind" : "the focused pane of its space";
    msg = `thread ${r.thread}'s tab is not open, so tab ${r.tab ?? ""} opened in pane ${r.pane ?? ""}, ${where}`;
    if (r.other_space) msg += ` (${r.space ?? ""}, not the space the user is in)`;
    if (r.behind) msg += ", behind the tab shown there";
  }
  if (r.tab_focused) msg += "; it has the user's focus";
  return r.windows === 0 ? `${msg}; no app window is open` : `${msg}; windows=${String(r.windows)}`;
}

/** The tab of an item (itemTab): its title is the file's name, "#n", or the gallery's title. */
function itemTab(kind: string, thread: string, params: Record<string, string>): Tab {
  let title = "";
  if (kind === "file") title = params.title || (params.path ?? "").split("/").pop() || "";
  else if (kind === "pullrequest") title = `#${params.number ?? ""}`;
  else if (kind === "gallery" || kind === "diff") title = params.title ?? "";
  return { id: "", kind, ...(thread ? { thread } : {}), params: { ...params }, ...(title ? { title } : {}) };
}

/** tabs.open: an open_surface op where the place args say, the user's when FromUser. */
function openTab(world: World, ctx: Ctx, tab: Tab, a: Args, focus: boolean): Commit {
  const at = place(world.layout.state(), a, "");
  try {
    return world.layout.apply({ op: "open_surface", tab, ...at, focus, user: callerIsUser(ctx), by: askingThread(ctx) }, "", focus ? {} : { keep_focus: true }, takesKeyboard(ctx, focus));
  } catch (err) {
    const e = layoutRpcError(err);
    if (e instanceof ConnectError) throw new ConnectError(`could not open its tab: ${e.rawMessage}`, e.code);
    throw e as Error;
  }
}

function threadTabOpen(st: State, thread: string): boolean {
  return st.spaces.some((sp) => panes(sp.root).some((p) => (p.tabs ?? []).some((t) => t.kind === "thread" && t.thread === thread)));
}

/** tabs.where: whether the thread's tab is open, and where the item's tab went when it is not. */
function where(world: World, r: PanelResult, thread: string): void {
  const st = world.layout.state();
  const hit = findTab(st, r.tab ?? "");
  if (!hit) {
    const thread = openedTab(st, r.tab ?? "")?.thread;
    if (thread) r.tab_thread = thread;
    return;
  }
  if (hit.tab.thread) r.tab_thread = hit.tab.thread;
  if (threadTabOpen(st, thread) || r.existing) return;
  r.thread_not_open = true;
  if (hit.pane.active !== hit.tab.id) r.behind = true;
  if (hit.sp.id !== st.current_space) r.other_space = true;
}

function placed(c: Commit, focus: boolean, r: PanelResult): void {
  const res = c.result;
  if (res.tab) r.tab = res.tab;
  if (res.pane) r.pane = res.pane;
  if (res.space) r.space = res.space;
  if (res.rule) r.rule = res.rule;
  if (res.existing) r.existing = true;
  if (focus) r.tab_focused = true;
  r.rev = c.rev;
}

/**
 * navigationJson is pageapi.NavigationResult, the JSON of every verb that opens an item's tab
 * (file.open, diff.open, page.open, mcp.open, pr.open), as a page's operation of the name gives it
 * too. Where the tab went is in the message, and for the window in layoutTab (navigated).
 */
function navigationJson(r: PanelResult): string {
  return JSON.stringify({ existing: !!r.existing, focused: !!r.tab_focused });
}

/** showTab: an item's tab beside its thread, after the item's check. */
export function showTab(world: World, ctx: Ctx, a: Args, id: string, kind: string, check: (id: string) => Record<string, string>): InvokeOut {
  world.thread(id);
  const { message, result } = openItem(world, ctx, a, id, kind, check(id));
  return navigatedPanel({ message, resultJson: navigationJson(result) }, result);
}

/** navigatedPanel: navigated for an item verb's tab. */
function navigatedPanel(res: InvokeOut, r: PanelResult): InvokeOut {
  return navigated(res, !!r.tab_focused, r.tab, r.rev);
}

/** openItem: the item's tab, beside the thread id or of no thread. */
function openItem(world: World, ctx: Ctx, a: Args, id: string, kind: string, params: Record<string, string>): { message: string; result: PanelResult } {
  const focus = wantsFocus(ctx, a);
  const c = openTab(world, ctx, itemTab(kind, id, params), a, focus);
  const r: PanelResult = { windows: windowsOf(world), thread: id };
  placed(c, focus, r);
  if (id) where(world, r, id);
  else {
    const thread = findTab(world.layout.state(), r.tab ?? "")?.tab.thread;
    if (thread) r.tab_thread = thread;
  }
  return { message: ctx?.activeView ? "" : panelMessage(r), result: r };
}

/** openItem for artifact.open, whose result is a page's of a navigation. */
export function openItemTab(world: World, ctx: Ctx, a: Args, id: string, kind: string, params: Record<string, string>): { message: string; existing: boolean; focused: boolean; tab?: string; rev?: number } {
  const { message, result } = openItem(world, ctx, a, id, kind, params);
  return { message, existing: !!result.existing, focused: !!result.tab_focused, ...(result.tab && { tab: result.tab }), ...(result.rev !== undefined && { rev: result.rev }) };
}

/** repoSlugArg: --repo as "owner/name", "" when not given. */
function repoSlugArg(a: Args, given: boolean): string {
  const slug = (a.repo ?? "").trim();
  if (!slug) {
    if (given) invalid('want a GitHub repository, "owner/name"');
    return "";
  }
  const i = slug.indexOf("/");
  const owner = i < 0 ? "" : slug.slice(0, i);
  const name = i < 0 ? "" : slug.slice(i + 1);
  if (!owner || !name || name.includes("/") || /\s/.test(slug)) invalid(`want a GitHub repository, "owner/name", got ${goQuote(slug)}`);
  return slug;
}

function prNumber(a: Args): number {
  const n = Number(a.number ?? "0");
  if (!(n > 0)) invalid(`want a pull request number from 1, got ${String(n)}`);
  return n;
}

/** pr.open --browser (runPROpen): the one named, or without a number the worktree's branch's, on GitHub. No tab opens. */
async function prInBrowser(world: World, ctx: Ctx, a: Args): Promise<InvokeOut> {
  if (a.pane !== undefined || a.focus === "true") invalid("--pane and --focus place a tab: --browser opens none");
  let done: InvokeOut;
  if (a.number === undefined) {
    const why = gitHubRefusal(world, { ...ctx, activeWorktreePath: a.worktree ?? "" } as NonNullable<Ctx>);
    if (why) throw why;
    done = await openBranchPullRequest(world, a.worktree ?? "");
  } else {
    const slugGiven = a.repo !== undefined;
    const params = a.repo === undefined ? prCheck(world, a.thread || invalid("needs the thread whose pull request it is (--thread, or run it inside a thread), or --repo"), a, slugGiven) : readPR(world, repoSlugArg(a, slugGiven), prNumber(a));
    done = gitOpResult(await openUrlOp(world, `https://github.com/${params.slug ?? ""}/pull/${params.number ?? ""}`));
  }
  // GitHub is not in the app: no tab was open, and none took the focus.
  return { message: done.message, resultJson: JSON.stringify({ existing: false, focused: false }) };
}

/** readPR: the tab's params once the gh store can read the pull request. */
function readPR(world: World, slug: string, n: number): Record<string, string> {
  if (world.gh.prDetails.shas(slug, n) === null) notFound(`no pull request #${String(n)} in ${slug}`);
  return { slug, number: String(n) };
}

const MAX_TITLE = 100;
const MAX_GALLERY_IMAGES = 200;
const MAX_GALLERY_PATH = 1024;
const MAX_GALLERY_CAPTION = 200;
const MAX_GALLERY_TITLE = 80;
const MAX_GALLERY_WARNINGS = 5;
/** fsx.MaxReadBytes and MaxBinaryReadBytes: what a tab reads of a text and of any other file. */
const TEXT_READ_LIMIT = 1n << 20n;
const BINARY_READ_LIMIT = 32n << 20n;
const GALLERY_SHAPE = 'want a JSON array like [{"path":"/tmp/a.png","caption":"Before"}]';

function runeCount(s: string): number {
  return Array.from(s).length;
}

/**
 * plainNote: model text as one plain paragraph, its white space collapsed, with no control,
 * format or bidi characters and no towers of combining marks (at most 3 per character).
 */
export function plainNote(s: string): string {
  let out = "";
  let space = false;
  let marks = 0;
  for (const r of s) {
    if (/\s/u.test(r) && r !== "\uFEFF") {
      space = out.length > 0;
      continue;
    }
    if (/[\p{Cc}\p{Cf}\p{Co}\p{Cs}\uFFFD]/u.test(r)) continue;
    if (/\p{M}/u.test(r)) {
      if (++marks > 3) continue;
    } else marks = 0;
    if (space) {
      out += " ";
      space = false;
    }
    out += r;
  }
  return out;
}

/** A JSON value's kind as encoding/json's UnmarshalTypeError names it. */
function goJsonKind(x: unknown): string {
  if (Array.isArray(x)) return "array";
  if (typeof x === "boolean") return "bool";
  return typeof x === "object" ? "object" : typeof x;
}

/**
 * parseGalleryImages: a json.Decoder with DisallowUnknownFields reading []galleryEntry: its
 * syntax error, else the first type error or unknown field (fields match case-insensitively,
 * null leaves a value as it is), then anything after the array.
 */
function parseGalleryImages(raw: string): { path: string; caption: string }[] {
  const data = new TextEncoder().encode(raw);
  const read = goReadValue(data);
  if (!read.ok) return invalid(`${GALLERY_SHAPE}: ${"syntax" in read ? read.syntax : read.eof === "eof" ? "EOF" : "unexpected EOF"}`);
  const v = JSON.parse(new TextDecoder().decode(data.subarray(0, read.end))) as unknown;
  if (v !== null && !Array.isArray(v)) invalid(`${GALLERY_SHAPE}: json: cannot unmarshal ${goJsonKind(v)} into Go value of type []command.galleryEntry`);
  let first = "";
  const entries = ((v ?? []) as unknown[]).map((e) => {
    const entry = { path: "", caption: "" };
    if (e === null) return entry;
    if (typeof e !== "object" || Array.isArray(e)) {
      first ||= `json: cannot unmarshal ${goJsonKind(e)} into Go value of type command.galleryEntry`;
      return entry;
    }
    for (const [k, x] of Object.entries(e as Record<string, unknown>)) {
      const field = (["path", "caption"] as const).find((f) => f === k.toLowerCase());
      if (!field) first ||= `json: unknown field ${goQuote(k)}`;
      else if (typeof x === "string") entry[field] = x;
      else if (x !== null) first ||= `json: cannot unmarshal ${goJsonKind(x)} into Go struct field galleryEntry.${field} of type string`;
    }
    return entry;
  });
  if (first) invalid(`${GALLERY_SHAPE}: ${first}`);
  // dec.Token after the array: anything but JSON's white space.
  if (/[^ \t\r\n]/.test(new TextDecoder().decode(data.subarray(read.end)))) invalid(`${GALLERY_SHAPE}: there is more after the array`);
  if (entries.length === 0) invalid(`${GALLERY_SHAPE}: it is empty`);
  if (entries.length > MAX_GALLERY_IMAGES) invalid(`${String(entries.length)} images, at most ${String(MAX_GALLERY_IMAGES)}: show the ones that matter, or split them over two titles`);
  entries.forEach((e, i) => {
    e.path = e.path.trim();
    if (!e.path) invalid(`image ${String(i + 1)} has no path: ${GALLERY_SHAPE}`);
    const bytes = Buffer.byteLength(e.path, "utf8");
    if (bytes > MAX_GALLERY_PATH) invalid(`image ${String(i + 1)}'s path has ${String(bytes)} bytes, at most ${String(MAX_GALLERY_PATH)}`);
    e.caption = plainNote(e.caption);
    const n = runeCount(e.caption);
    if (n > MAX_GALLERY_CAPTION) invalid(`image ${String(i + 1)}'s caption has ${String(n)} characters, at most ${String(MAX_GALLERY_CAPTION)}: a line under a tile`);
  });
  return entries;
}

function galleryWarnings(failed: string[]): string[] {
  if (failed.length <= MAX_GALLERY_WARNINGS) return failed;
  return [...failed.slice(0, MAX_GALLERY_WARNINGS), `and ${String(failed.length - MAX_GALLERY_WARNINGS)} more images that cannot be shown`];
}

function readDisk(world: World, base: string, path: string): DiskRead {
  const read = world.readFile ?? (() => ({ notFound: true, resolvedPath: path }));
  return read(base, path);
}

function connectMessage(err: unknown): string {
  return err instanceof ConnectError ? err.rawMessage : err instanceof Error ? err.message : String(err);
}

/** galleryCheck: the title, the images and what each can show, read through FilesystemService. */
function galleryCheck(world: World, thread: string, a: Args): { params: Record<string, string>; warnings: string[] } {
  const title = plainNote(a.title ?? "");
  if (!title) invalid("needs a title: the tab's name");
  const n = runeCount(title);
  if (n > MAX_GALLERY_TITLE) invalid(`${String(n)} characters, at most ${String(MAX_GALLERY_TITLE)}: it names a tab`);
  const entries = parseGalleryImages(a.images ?? "");
  const t = world.thread(thread);
  const base = t.worktreePath;
  const { images, failed } = galleryRead(world, base, entries);
  if (failed.length === images.length) invalid(`none of the ${String(images.length)} images can be shown: ${galleryWarnings(failed).join("; ")}`);
  return { params: { title, images: JSON.stringify(images), project: t.projectId, base }, warnings: galleryWarnings(failed) };
}

/** galleryRead: the images as the tab takes them, and why those that it cannot show fail. */
function galleryRead(world: World, base: string, entries: { path: string; caption?: string }[]) {
  const failed: string[] = [];
  const images = entries.map((e) => {
    const img: { path: string; caption?: string; stamp?: number } = { path: e.path, ...(e.caption ? { caption: e.caption } : {}) };
    let why = "";
    try {
      const f = readDisk(world, base, e.path);
      if (f.resolvedPath) img.path = f.resolvedPath;
      const mime = f.mimeType ?? "";
      const limit = mime.startsWith("text/") ? TEXT_READ_LIMIT : BINARY_READ_LIMIT;
      if (f.notFound) why = "no such file";
      else if (f.isDir) why = "a directory, not an image";
      else if (!mime.startsWith("image/")) why = `not an image (${mime})`;
      else if ((f.size ?? 0n) > limit) why = `larger than the ${String(limit >> 20n)} MiB the tab reads`;
      else if (f.modifiedAt) img.stamp = Number(f.modifiedAt);
    } catch (err) {
      why = connectMessage(err).replace(/^invalid argument: /, "");
    }
    if (why) failed.push(`${e.path}: ${why}`);
    return why ? { path: img.path, ...(img.caption ? { caption: img.caption } : {}) } : img;
  });
  return { images, failed };
}

/** artifactImages: an artifact's images as the Gallery tab takes them. */
export function artifactImages(world: World, base: string, a: { id: string; files: string[] }): string {
  const { images, failed } = galleryRead(world, base, a.files.map((path) => ({ path })));
  if (failed.length === images.length) notFound(`artifact ${a.id} has no image that can be shown: ${galleryWarnings(failed).join("; ")}`);
  return JSON.stringify(images);
}

/** pageCheck: an .html file the thread's checkout can read (readCheck), under home or in the pages root. */
function pageCheck(world: World, ctx: Ctx, thread: string, a: Args): Record<string, string> {
  const path = a.path ?? "";
  // filepath.Ext: from the last dot of the last element.
  const name = path.slice(path.lastIndexOf("/") + 1);
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".")).toLowerCase() : "";
  if (ext !== ".html" && ext !== ".htm") invalid(`${path} is not an .html or .htm file (file.open shows any file)`);
  const { params, outsideHome } = readCheck(world, ctx, thread, a);
  if (outsideHome && !inPagesRoot(world, params.path ?? "")) {
    invalid(`${path} is outside your home directory, and a page with the thread's bridge must be under it: move it to your artifacts folder ($CODE_FOUNDRY_PAGES) or elsewhere under home, or show it without the bridge with view.open.file`);
  }
  world.pages.refuseSelfContained(world.thread(thread).worktreePath, path);
  params.page = "1";
  const title = diffText(a, "title", MAX_TITLE);
  if (title) params.title = title;
  return params;
}

/** inPagesRoot: the file (links followed) is in the threads' pages directories' folder. */
function inPagesRoot(world: World, p: string): boolean {
  if (!p || !world.files) return false;
  const real = world.files.realOf(p);
  return real.startsWith(`${PAGES_ROOT}/`);
}

/** prCheck: the pull request a thread's tab shows: --repo's, else one the thread links, else its project's. */
function prCheck(world: World, thread: string, a: Args, slugGiven: boolean): Record<string, string> {
  const n = prNumber(a);
  const slug = repoSlugArg(a, slugGiven);
  if (slug) return readPR(world, slug, n);
  const t = world.thread(thread);
  const linked = [...new Set(t.linkedPullRequests.filter((l) => l.number === n).map((l) => l.slug.toLowerCase()))];
  if (linked.length > 1) invalid(`thread ${thread} links #${String(n)} in ${String(linked.length)} repositories (${linked.join(", ")}); name one with --repo`);
  const own = linked[0] ?? (world.projects.get(t.projectId)?.githubSlug ?? "").toLowerCase();
  if (!own) precondition(`thread ${thread} links no pull request #${String(n)} and its project has no GitHub repository`);
  return readPR(world, own, n);
}

const NEEDS_THREAD = "needs a thread whose tab to open (--thread, or run it inside a thread)";

/** maxEditNote: the longest --note, in characters. */
const MAX_EDIT_NOTE = 500;

/** fileLine: --line, 0 for none. */
function fileLine(ctx: Ctx, a: Args): number {
  const line = Number(a.line ?? "0");
  if (line < 0 || (givenArg(ctx, "line") && line === 0)) invalid(`want a line number from 1, got ${String(line)}`);
  return line;
}

/** readCheck: the file exists where the File tab would read it; its params, and whether it is outside home. */
function readCheck(world: World, ctx: Ctx, thread: string, a: Args): { params: Record<string, string>; outsideHome: boolean } {
  const line = fileLine(ctx, a);
  const t = world.thread(thread);
  const f = readDisk(world, t.worktreePath, a.path ?? "");
  const path = f.resolvedPath ?? "";
  if (f.notFound) notFound(`no file at ${path}`);
  if (f.isDir) invalid(`${path} is a directory, not a file`);
  const params: Record<string, string> = { path, project: t.projectId, base: t.worktreePath };
  atLine(params, line);
  return { params, outsideHome: Boolean(f.outsideHome) };
}

/** atLine: the line a File tab goes to, and the number of this opening. */
function atLine(params: Record<string, string>, line: number): void {
  if (line > 0) Object.assign(params, { line: String(line), seq: String(Date.now()) });
}

/** A fresh request id: 12 random hex digits (newAskID). */
function newAskId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** editCheck: file.open --edit's check, the tab could edit and save the file, or make it. */
function editCheck(world: World, ctx: Ctx, thread: string, a: Args, asker: string): Record<string, string> {
  const line = fileLine(ctx, a);
  const note = plainNote(a.note ?? "");
  const n = runeCount(note);
  if (n > MAX_EDIT_NOTE) invalid(`${String(n)} characters, at most ${String(MAX_EDIT_NOTE)}: say what to put where, in a line or two`);
  const t = world.thread(thread);
  const base = t.worktreePath;
  if (!world.files) throw new ConnectError("this daemon edits no files", Code.Unimplemented);
  let path: string;
  try {
    path = world.files.editable(base, a.path ?? "");
  } catch (err) {
    if (err instanceof ConnectError && err.code === Code.InvalidArgument) invalid(err.rawMessage.replace(/^invalid argument: /, ""));
    throw err;
  }
  // A link in a temp folder that leads into home is shown read-only.
  if (readDisk(world, base, a.path ?? "").outsideHome) invalid(`${path} is reached through a temp folder, so the tab cannot edit it: pass the path it leads to`);
  const params: Record<string, string> = { path, project: t.projectId, base };
  atLine(params, line);
  params.edit = "1";
  params.asker = asker;
  params.askId = newAskId();
  if (note) params.note = note;
  return params;
}

/** editNext: what the model does after --edit. */
const EDIT_NEXT = "; the user is asked to edit it: end your turn, a message says when it is saved; then continue without reading its values";

/** lookCheck: file.open --look's check, readCheck's for an HTML file, with the look in the tab's params (commands_view_file_look.go). */
function lookCheck(world: World, ctx: Ctx, thread: string, a: Args): Record<string, string> {
  if (a.edit === "true") invalid("not with --edit, which opens the file to edit");
  if (givenArg(ctx, "note")) invalid("only with --edit: it tells the user what to put in the file");
  const { params } = readCheck(world, ctx, thread, a);
  const path = params.path ?? "";
  if (!/\.html?$/i.test(path)) {
    invalid(`${tildePath(path)} is not an .html or .htm file: the app shows only an HTML page as it is itself, and how any other file looks, Markdown too, is the business of the viewer chosen for files`);
  }
  return { ...params, look: a.look ?? "" };
}

/** lookShown: what follows file.open --look's message. */
const lookShown = (look: string) => look === "source" ? "; it shows the file's source, in the viewer chosen for files" : "; it shows the page that the file makes";

/** The thread that asked: the CLI's caller when it runs in another thread (runPanelFile, runPanelDiff). */
function askerOf(ctx: Ctx, id: string): string {
  const caller = callerThread(ctx);
  return !ctx?.activeView && caller ? caller : id;
}

// --- diff.open (commands_view_diff.go, commands_view_diff_pick.go) ---

const DIFF_HIDES = ["compare", "files"];
const DIFF_NAMED = new Map<string, DiffSourceKind>([
  ["working", DiffSourceKind.WORKING_TREE],
  ["staged", DiffSourceKind.STAGED],
  ["merge-base", DiffSourceKind.MERGE_BASE],
]);

/** diffSource: a --base or --head value as a source, and as the tab's param ("" for def). */
function diffSource(v: string, def: DiffSourceKind): { src: DiffSource; param: string } {
  const k = DIFF_NAMED.get(v);
  if (v === "") return { src: create(DiffSourceSchema, { kind: def }), param: "" };
  if (k === undefined) return { src: create(DiffSourceSchema, { kind: DiffSourceKind.REF, ref: v }), param: `ref:${v}` };
  return { src: create(DiffSourceSchema, { kind: k }), param: k === def ? "" : v };
}

/** inCheckout: path relative to root ("" for root itself), undefined when it is not in it. */
function inCheckout(root: string, path: string): string | undefined {
  if (!root.startsWith("/") || !path.startsWith("/")) return undefined;
  const r = cleanAbs(root);
  const p = cleanAbs(path);
  if (p === r) return "";
  return p.startsWith(r === "/" ? "/" : `${r}/`) ? p.slice(r === "/" ? 1 : r.length + 1) : undefined;
}

/** resolveDiffPaths: the call's paths in one of the thread's checkouts, the deepest holding each. */
function resolveDiffPaths(world: World, thread: string, a: Args): { project: string; root: string; rels: string[] } {
  const t = world.thread(thread);
  const c = { project: t.projectId, root: t.worktreePath, rels: [] as string[] };
  if (!a.path) return c;
  const all = [{ projectId: t.projectId, path: t.worktreePath }, ...Object.entries(t.checkoutPaths).map(([projectId, path]) => ({ projectId, path }))];
  let whole = false;
  for (const [i, p] of a.path.split("\n").entries()) {
    let found: { projectId: string; path: string; rel: string } | undefined;
    for (const k of all) {
      const rel = inCheckout(k.path, p);
      if (rel !== undefined && k.path.length > (found?.path.length ?? 0)) found = { ...k, rel };
    }
    if (!found) invalid(`${p} is not a file in thread ${thread}'s worktree ${t.worktreePath}`);
    if (i > 0 && found.path !== c.root) invalid(`${p} is in ${found.path} and the paths before it in ${c.root}: one tab shows one checkout, so run this once for each`);
    c.project = found.projectId;
    c.root = found.path;
    if (found.rel === "") whole = true;
    else c.rels.push(found.rel);
  }
  if (whole) c.rels = [];
  return c;
}

/** diffText: a --title or --note as the tab may show it, within limit characters. */
function diffText(a: Args, name: string, limit: number): string {
  const s = plainNote(a[name] ?? "");
  const n = runeCount(s);
  if (n > limit) invalid(`${String(n)} characters, at most ${String(limit)}`);
  return s;
}

/** The comparison's sides' labels. */
const labels = (m: CompareWorktreeResponse) => [m.base?.label ?? "", m.head?.label ?? ""] as const;

/** noDiff: the refusal for a comparison with nothing to show. */
function noDiff(thread: string, rels: string[], m: CompareWorktreeResponse, branch: boolean): never {
  const [b, h] = labels(m);
  if (rels.length === 0) throw new ConnectError(`nothing differs between ${b} and ${h} in thread ${thread}'s checkout`, Code.FailedPrecondition);
  if (rels.length > 1) throw new ConnectError(`none of ${rels.join(", ")} has changes in thread ${thread}'s worktree (${b} against ${h})`, Code.FailedPrecondition);
  const what = branch ? "the last commit" : m.head?.kind === DiffSourceKind.WORKING_TREE ? "the file on disk" : h;
  throw new ConnectError(`${rels[0] ?? ""} has no changes in thread ${thread}'s worktree (${b} against ${what})`, Code.FailedPrecondition);
}

/** ProjectService.CompareWorktree as the item verbs ask it. */
function compareWorktree(world: World, project: string, root: string, base: DiffSource, head: DiffSource, paths: string[]): CompareWorktreeResponse {
  if (!world.files) throw new ConnectError("no comparisons here", Code.Unimplemented);
  return create(CompareWorktreeResponseSchema, world.files.compare(project, root, base, head, paths));
}

/** diffCheck: the thread runs in a project worktree, its paths are in one checkout, and the sides differ there. */
function diffCheck(world: World, ctx: Ctx, thread: string, a: Args, asker: string): { params: Record<string, string>; warnings: string[] } {
  const t = world.thread(thread);
  if (!t.projectId || !t.worktreePath) precondition(`thread ${thread} runs in no project worktree`);
  if (givenArg(ctx, "scope") && (a.base || a.head)) invalid("says the same as --base and --head: give one or the other");
  const commit = a.commit ?? "";
  if (commit) for (const arg of ["base", "head", "scope"]) if (givenArg(ctx, arg)) invalid(`is both sides, the commit and its parent: not with --${arg}`);
  // A commit's sides are refs, also for a commit called working or staged.
  const ref = (r: string) => ({ src: create(DiffSourceSchema, { kind: DiffSourceKind.REF, ref: r }), param: `ref:${r}` });
  let base = commit ? ref(`${commit}^`) : diffSource(a.base ?? "", DiffSourceKind.MERGE_BASE);
  let head = commit ? ref(commit) : diffSource(a.head ?? "", DiffSourceKind.WORKING_TREE);
  if (a.scope === "branch") head = diffSource("HEAD", DiffSourceKind.WORKING_TREE);
  const c = resolveDiffPaths(world, thread, a);
  const title = diffText(a, "title", MAX_TITLE);
  if (title === "" && (givenArg(ctx, "title") || blankArg(ctx, "title"))) invalid("--title has no plain text left: name the tab, or leave the flag out");
  const note = diffText(a, "note", MAX_EDIT_NOTE);
  const hides = a.hide ? a.hide.split("\n") : [];
  for (const h of hides) if (!DIFF_HIDES.includes(h)) invalid(`want ${DIFF_HIDES.join(" or ")}, got ${goQuote(h)}`);
  const hide = hides.join(",");
  const line = diffLine(ctx, a);
  let m = compareWorktree(world, c.project, c.root, base.src, head.src, c.rels);
  if (commit && m.error && !m.base?.sha && m.head?.sha) {
    // The commit is there and its parent is not: a root commit, whose changes are all of its files.
    m = compareWorktree(world, c.project, c.root, create(DiffSourceSchema, { kind: DiffSourceKind.REF, ref: EMPTY_TREE }), head.src, c.rels);
  }
  if (commit && m.error && !m.head?.sha) throw new ConnectError(`cannot compare: ${commit} does not name a commit in this checkout`, Code.FailedPrecondition);
  if (commit) {
    base = { src: base.src, param: `ref:${m.base?.sha ?? ""}` };
    head = { src: head.src, param: `ref:${m.head?.sha ?? ""}` };
  }
  const branch = a.scope === "branch";
  const what = c.rels.length === 0 ? "this checkout" : c.rels.join(", ");
  if (m.error) throw new ConnectError(`cannot compare: ${m.error}`, Code.FailedPrecondition);
  if (branch && !m.baseRef) throw new ConnectError(`cannot diff ${what} (branch): the worktree has no base branch to compare with`, Code.FailedPrecondition);
  if (branch && !m.mergeBase) throw new ConnectError(`cannot diff ${what} (branch): HEAD has no merge base with ${m.baseRef}`, Code.FailedPrecondition);
  if (m.files.length === 0) noDiff(thread, c.rels, m, branch);
  const [b, h] = labels(m);
  const listed: string[] = [];
  const warnings: string[] = [];
  for (const rel of c.rels) {
    if (m.unmatchedPaths.includes(rel)) warnings.push(`${rel} has no changes here (${b} against ${h}), so it is not listed`);
    else listed.push(rel);
  }
  const params: Record<string, string> = { project: c.project, worktree: c.root };
  if (c.root === t.worktreePath) params.own = "1";
  // The tab's commit mode: both sides as the commits they resolved to.
  if (commit) params.commit = m.head?.sha ?? "";
  for (const [k, v] of Object.entries({ base: base.param, head: head.param, title, note, hide })) if (v) params[k] = v;
  // One file stays in the whole list; anything else narrows the list.
  const one = c.rels.length === 1 ? m.files.find((f) => f.path === c.rels[0]) : undefined;
  if (one) {
    Object.assign(params, { path: one.path, seq: String(Date.now()) });
    if (one.oldPath) params.oldPath = one.oldPath;
    diffAtLine(params, a, line);
  } else if (c.rels.length > 0) params.paths = listed.join("\n");
  if (line > 0 && !params.path) invalid("is a line of one changed file: give that file alone with --path");
  // Anything but choosing a file is the thread's, in a tab of its own: the checkout's is the user's.
  if (givenArg(ctx, "base") || givenArg(ctx, "head") || givenArg(ctx, "scope") || commit || title || note || hide || params.paths) params.thread = asker;
  return { params, warnings };
}

/** diffLine: --line with --end-line, 0 for none; --side is nothing without a line. */
function diffLine(ctx: Ctx, a: Args): number {
  const line = fileLine(ctx, a);
  if (givenArg(ctx, "end-line") && (line === 0 || Number(a["end-line"]) < line)) invalid("the last line of a range that begins at --line, so from --line on");
  if (line === 0 && givenArg(ctx, "side")) invalid("says which version --line counts in: give --line too");
  return line;
}

/** The params of a Diff tab for the line it marks in its file (diffLineParams). */
const DIFF_LINE_PARAMS = ["line", "endLine", "side"];

/** diffAtLine: the line a diff tab marks at its file, with its side when that is the base. */
function diffAtLine(params: Record<string, string>, a: Args, line: number): void {
  if (line === 0) return;
  params.line = String(line);
  const end = Number(a["end-line"] ?? "0");
  if (end > line) params.endLine = String(end);
  if (a.side === "base") params.side = "base";
}

/** The params of a Diff tab while it shows one commit of its Commits list (diffCommitParams). */
const DIFF_COMMIT_PARAMS = ["commit", "backBase", "backHead", "backPath", "backOldPath"];

/** sideParam: a tab's side param as the window reads it, "" for the side's default. */
function sideParam(v: string, def: string): string {
  if (v === def) return "";
  if (v === "working" || v === "staged" || v === "merge-base") return v;
  return v.startsWith("ref:") && v.length > 4 ? v : "";
}

/** paramSource: a side param as a source; "" is def. */
function paramSource(v: string, def: string): DiffSource {
  const k = DIFF_NAMED.get(v || def);
  return k === undefined ? create(DiffSourceSchema, { kind: DiffSourceKind.REF, ref: (v || def).replace(/^ref:/, "") }) : create(DiffSourceSchema, { kind: k });
}

function setOrDrop(params: Record<string, string>, k: string, v: string): void {
  if (v) params[k] = v;
  else Reflect.deleteProperty(params, k);
}

/** openLinked: the open tab of want's identity in its thread's space. */
function openLinked(st: State, want: Tab): Tab | undefined {
  let key: string;
  try {
    key = identify(want).key;
  } catch {
    return undefined;
  }
  const sp = findSpace(st, st.threads?.[want.thread ?? ""]?.space ?? st.default_space);
  return sp ? panes(sp.root).flatMap((p) => p.tabs ?? []).find((x) => x.key === key) : undefined;
}

/**
 * intoUsersDiff: a call that frames nothing while the checkout's own Diff tab is open gets that
 * tab as the user has it, with the call's file picked in the sides it compares, or a tab of
 * the asker's own when those sides do not list it.
 */
function intoUsersDiff(world: World, thread: string, asker: string, asked: Record<string, string>): Record<string, string> {
  if (asked.thread) return asked;
  const open = openLinked(world.layout.state(), itemTab("diff", thread, asked));
  if (!open) return asked;
  const mine: Record<string, string> = { ...open.params };
  setOrDrop(mine, "own", asked.own ?? "");
  let file = asked.path ?? "";
  let oldPath = asked.oldPath ?? "";
  if (!file) return mine;
  let [base, head] = mine.commit ? [mine.backBase ?? "", mine.backHead ?? ""] : [mine.base ?? "", mine.head ?? ""];
  base = sideParam(base, "merge-base");
  head = sideParam(head, "working");
  if (base !== sideParam(asked.base ?? "", "merge-base") || head !== sideParam(asked.head ?? "", "working")) {
    let row: { path: string; oldPath: string } | undefined;
    // A line is counted in the file of the sides it was asked in, which the user's are not.
    if (!asked.line) {
      try {
        const m = compareWorktree(world, mine.project ?? "", mine.worktree ?? "", paramSource(base, "merge-base"), paramSource(head, "working"), [file]);
        row = m.error ? undefined : m.files.find((f) => f.path === file);
      } catch {
        row = undefined;
      }
    }
    if (!row) return { ...asked, thread: asker };
    file = row.path;
    oldPath = row.oldPath;
  }
  for (const k of DIFF_COMMIT_PARAMS) Reflect.deleteProperty(mine, k);
  setOrDrop(mine, "base", base);
  setOrDrop(mine, "head", head);
  mine.path = file;
  setOrDrop(mine, "seq", asked.seq ?? "");
  if (oldPath === file) oldPath = "";
  setOrDrop(mine, "oldPath", oldPath);
  for (const k of DIFF_LINE_PARAMS) setOrDrop(mine, k, asked[k] ?? "");
  return mine;
}

/** pageWarnings over the file as Files reads it: none when it cannot be read. */
function pageWarningsAt(world: World, base: string, path: string): string[] {
  try {
    const r = world.files?.readFile(base, path, 256n << 10n);
    if (!r || r.notFound || r.isDir) return [];
    return pageWarnings(new TextDecoder().decode(r.contents ?? new Uint8Array()));
  } catch {
    return [];
  }
}

function itemCommands(world: World): CommandEntry[] {
  const hasThread = (ctx: Ctx) => Boolean(ctx?.activeThreadId);
  // pr.open: a pull request's tab, or on GitHub with --browser (commands_pr_open.go).
  const pr = (name: string) =>
    verb(name, {
      rows: { "pr.open --browser": { when: (ctx) => gitHubRefusal(world, ctx) === null } },
      run: async (ctx, a) => {
        if (a.browser === "true") return prInBrowser(world, ctx, a);
        if (a.number === undefined) invalid("needs the pull request's number; on GitHub, --browser opens the branch's");
        // An empty --repo is refused as the daemon refuses one given blank.
        const slugGiven = a.repo !== undefined;
        // Its --json is a page's (pageapi.NavigationResult): the message says where the tab is.
        if (a.thread) {
          world.thread(a.thread);
          const { message, result } = openItem(world, ctx, a, a.thread, "pullrequest", prCheck(world, a.thread, a, slugGiven));
          return Promise.resolve(navigatedPanel({ message, resultJson: navigationJson(result) }, result));
        }
        const slug = repoSlugArg(a, slugGiven);
        if (!slug) invalid(`${NEEDS_THREAD}, or --repo for a pull request's tab of no thread`);
        const { message, result } = openItem(world, ctx, a, "", "pullrequest", readPR(world, slug, prNumber(a)));
        return Promise.resolve(navigatedPanel({ message, resultJson: navigationJson(result) }, result));
      },
    });
  const page = (name: string) =>
    verb(name, {
      // --browser needs no thread, so the CLI outside one may ask.
      when: (c) => hasThread(c) || !c?.activeView,
      run: (ctx, a) => {
        const id = a.thread ?? "";
        if (a.browser === "true") return pageInBrowser(world, ctx, a, id);
        if (!id) invalid(NEEDS_THREAD);
        let base = "";
        const res = showTab(world, ctx, a, id, "file", (t) => {
          base = world.thread(t).worktreePath;
          const params = pageCheck(world, ctx, t, a);
          artifactsKeptFor(world, ctx)?.checkFiles([a.path ?? ""]);
          world.artifacts.attach(t, callerIsUser(ctx) ? "user" : "open", { files: [a.path ?? ""] });
          return params;
        });
        // PageShown: the thread showed the page, so it owns it now.
        world.pages.shown(a.path ?? "", id);
        // The tab's frame fills it, so a page without the bridge is not cut short there.
        const warnings = pageWarningsAt(world, base, a.path ?? "").filter((w) => w !== WARN_NO_RESIZE);
        const message = res.message ? `${res.message}\n${nextCheckLine(a.path ?? "", warnings.length)}` : "";
        return Promise.resolve({ ...res, message, ...(warnings.length > 0 ? { warnings } : {}) });
      },
    });
  // file.open: a File tab, or with --images a Gallery tab (runFileOpen).
  const file = (name: string) =>
    verb(name, {
      when: hasThread,
      run: (ctx, a) => {
        if (givenArg(ctx, "images")) {
          for (const arg of ["path", "line", "end-line", "edit", "note", "look"]) if (givenArg(ctx, arg)) invalid("a file or --images, not both");
          return gallery(ctx, a);
        }
        if (givenArg(ctx, "title")) invalid("only with --images: it names the Gallery tab");
        if (!a.path) invalid("needs a file to open, or --images");
        const id = a.thread ?? "";
        if (!id) invalid(NEEDS_THREAD);
        const asker = askerOf(ctx, id);
        const edit = a.edit === "true";
        const look = givenArg(ctx, "look");
        const res = showTab(world, ctx, a, id, "file", (t) => {
          if (look) return lookCheck(world, ctx, t, a);
          if (edit) return editCheck(world, ctx, t, a, asker);
          if (givenArg(ctx, "note")) invalid("only with --edit: it tells the user what to put in the file");
          return readCheck(world, ctx, t, a).params;
        });
        // Opening the file of an artifact kept from the caller is no way into it (artifactsKept.ts).
        if (!world.artifacts.find(a.path).some((r) => artifactsKeptFor(world, ctx)?.kept(r))) world.artifacts.opened(id, a.path, callerIsUser(ctx) ? "user" : "open");
        if (edit && windowsOf(world) > 0 && res.message) res.message += EDIT_NEXT;
        if (look && res.message) res.message += lookShown(a.look ?? "");
        return Promise.resolve(res);
      },
    });
  // diff.open: a checkout's Diff tab, or with --repo and --number a pull request's (runDiffOpen).
  const diff = (name: string) =>
    verb(name, {
      // Any caller: a pull request's diff needs no thread, and run refuses a checkout's without one.
      run: (ctx, a) => {
        if (a.repo || givenArg(ctx, "number")) return Promise.resolve(pullRequestDiff(ctx, a));
        const id = a.thread ?? "";
        if (!id) invalid(NEEDS_THREAD);
        const asker = askerOf(ctx, id);
        let warnings: string[] = [];
        const res = showTab(world, ctx, a, id, "diff", (t) => {
          const d = diffCheck(world, ctx, t, a, asker);
          warnings = d.warnings;
          return intoUsersDiff(world, id, asker, d.params);
        });
        return Promise.resolve({ ...res, ...(warnings.length > 0 ? { warnings } : {}) });
      },
    });
  // runPRDiff: its diff tab, at the file of --path, beside the thread or in a tab of no thread.
  const pullRequestDiff = (ctx: Ctx, a: Args) => {
    for (const arg of ["worktree", "project", "base", "head", "scope", "commit", "title", "note", "hide"]) {
      if (givenArg(ctx, arg)) invalid(`a pull request's diff is all of it: --${arg} is for a checkout's`);
    }
    const slug = repoSlugArg(a, a.repo !== undefined);
    if (!slug || !(Number(a.number ?? "0") > 0)) invalid("a pull request is --repo owner/name and --number");
    const line = diffLine(ctx, a);
    const params: Record<string, string> = { slug, number: String(Number(a.number)) };
    const path = a.path ?? "";
    if (path) {
      Object.assign(params, { path: prDiffPath(ctx, a, slug, path), seq: String(Date.now()) });
      diffAtLine(params, a, line);
    } else if (line > 0) invalid("is a line of one file: give it with --path");
    const { message, result } = openItem(world, ctx, a, a.thread ?? "", "prdiff", params);
    return navigatedPanel({ message, resultJson: navigationJson(result) }, result);
  };
  // prDiffPath: --path of a pull request's diff, relative to the checkout that holds it: the thread's, --context-worktree, or one of the repository's projects.
  const prDiffPath = (ctx: Ctx, a: Args, slug: string, path: string): string => {
    if (path.includes("\n")) invalid("one file of the pull request");
    const t = a.thread ? world.thread(a.thread) : undefined;
    const ofRepo = [...world.projects.values()].filter((p) => p.githubSlug.toLowerCase() === slug.toLowerCase()).flatMap((p) => p.worktrees.map((w) => w.path));
    const roots = [t?.worktreePath ?? "", ...Object.values(t?.checkoutPaths ?? {}), ctx?.activeWorktreePath ?? "", ...ofRepo].filter(Boolean);
    let rel: string | undefined;
    let root = "";
    for (const r of roots) {
      const v = inCheckout(r, path);
      if (v !== undefined && r.length > root.length) [rel, root] = [v, r];
    }
    if (!rel) invalid(`${path} is not a file in a checkout of ${slug}, of the thread or of --context-worktree, so it has no place in the pull request`);
    return rel;
  };
  // file.open --images: a Gallery tab (runPanelGallery).
  const gallery = (ctx: Ctx, a: Args) => {
    const id = a.thread ?? "";
    if (!id) invalid(NEEDS_THREAD);
    let warnings: string[] = [];
    const res = showTab(world, ctx, a, id, "gallery", (t) => {
      const g = galleryCheck(world, t, a);
      warnings = g.warnings;
      return g.params;
    });
    return Promise.resolve({ ...res, ...(warnings.length > 0 ? { warnings } : {}) });
  };
  return [file("file.open"), diff("diff.open"), pr("pr.open"), page("page.open")];
}

/** page.open --browser: the page at its URL on the pages listener, which the mock opens in no browser. */
function pageInBrowser(world: World, ctx: UiContext | undefined, a: Record<string, string>, thread: string) {
  const path = a.path ?? "";
  if (!/\.html?$/i.test(path)) throw new CommandError("invalid", `${path} is not an .html or .htm file`);
  for (const other of ["title", "focus", "pane"]) {
    if (givenArg(ctx, other)) throw new CommandError("invalid", `--${other} is for a tab: it does not go with --browser`);
  }
  if (!world.files) throw new ConnectError("no browser here", Code.Unimplemented);
  artifactsKeptFor(world, ctx)?.checkFiles([path]);
  const url = world.files.previewFile("", path, true).url ?? "";
  if (thread) world.artifacts.attach(thread, callerIsUser(ctx) ? "user" : "open", { files: [path] });
  // No tab opened, and none took the focus (commands_page_open.go).
  return Promise.resolve({ message: `opened ${path} in the browser at ${url}`, resultJson: JSON.stringify({ existing: false, focused: false }) });
}

/** settingsPageIDs: the schema's pages, with the window's own pages put after the one before them. */
function settingsPageIDs(): string[] {
  const ids = SETTING_PAGES.map((p) => p.id);
  const gui = ["plugins", "skills", "memory"];
  gui.forEach((id, i) => {
    if (ids.includes(id)) return;
    let at = ids.length;
    const before = gui[i - 1];
    if (i > 0 && before !== undefined) {
      const j = ids.indexOf(before);
      if (j >= 0) at = j + 1;
    }
    ids.splice(at, 0, id);
  });
  return ids;
}

/** PageTabResult in Go's field order. */
function pageTabJson(windows: number, c: Commit): string {
  return JSON.stringify({ windows, tabId: c.result.tab ?? "", paneId: c.result.pane ?? "", spaceId: c.result.space ?? "", ...(c.result.existing ? { existing: true } : {}) });
}

function viewCommands(world: World): CommandEntry[] {
  const show = (name: string, view: string, extra: Partial<Parameters<typeof verb>[1]> = {}) => verb(name, { ...extra, run: (ctx) => world.emitTo(showView(view)).cliResult(ctx) });
  // showPage: a page every window moves to, refused from a thread no window shows, and from a
  // page that no click gave focus.
  const showPage = (ctx: Ctx, a: Args, view: string, params?: Record<string, string>) => {
    if (fromPage(ctx) && a.focus !== "true") precondition("it takes over every window: a page shows it only just after a click in it");
    refusePage(world, ctx, a);
    return world.emitTo(showView(view, params)).cliResult(ctx);
  };
  // showPageTab: the page's tab in the current space.
  // nav: the JSON is a page's NavigationResult (project.open), else PageTabResult.
  const showPageTab = (ctx: Ctx, a: Args, kind: string, params: Record<string, string>, nav = false) => {
    refusePage(world, ctx, a);
    const focus = wantsFocus(ctx, a);
    const c = openTab(world, ctx, { id: "", kind, params: { ...params } }, a, focus);
    const n = windowsOf(world);
    const json = nav ? JSON.stringify({ ...(c.result.existing ? { existing: true } : {}), ...(focus ? { focused: true } : {}) }) : pageTabJson(n, c);
    // Every caller is a page's navigation (asNavigation in commands_view.go).
    const said = (message: string) => Promise.resolve(navigated({ message, resultJson: json }, focus, c.result.tab, c.rev));
    if (ctx?.activeView) return said("");
    const r = c.result;
    const msg = r.existing ? `${kind} tab ${r.tab ?? ""} is already open in pane ${r.pane ?? ""} of space ${r.space ?? ""}` : `opened ${kind} tab ${r.tab ?? ""} in pane ${r.pane ?? ""} of space ${r.space ?? ""}`;
    return said(`${msg}; ${n === 0 ? "no app window is open" : `windows=${String(n)}`}`);
  };
  const findInThread = (ctx: Ctx) => !ctx?.activeView || (ctx.activeView === "thread" && Boolean(ctx.activeThreadId));
  return [
    verb("usage.open", { run: (ctx, a) => showPage(ctx, a, "usage") }),
    verb("help.open", { run: (ctx, a) => showPage(ctx, a, "help", a.page ? { page: a.page } : undefined) }),
    verb("settings.open", {
      run: (ctx, a) => {
        const page = a.page ?? "";
        const key = (a.setting ?? "").trim();
        if (key) {
          if (page) invalid("give --page or --setting, not both: --setting opens the setting's own page");
          const on = world.settings.fields().find((f) => f.key === key)?.page ?? "";
          if (!on) invalid(`no setting ${goQuote(key)} (run \`code-foundry settings get\` to list them)`);
          return showPage(ctx, a, `settings.${on}`, { setting: key });
        }
        if (!page) return showPage(ctx, a, "settings");
        const ids = settingsPageIDs();
        if (!ids.includes(page)) invalid(`no settings page ${goQuote(page)}; the pages are ${ids.join(", ")}`);
        return showPage(ctx, a, `settings.${page}`);
      },
    }),
    verb("pr.dashboard.open", { run: (ctx, a) => showPageTab(ctx, a, "prs", {}, true) }),
    verb("project.open", {
      run: async (ctx, a) => {
        const project = a.project ?? "";
        const worktree = a.worktree ?? "";
        if (worktree && !project) invalid("give --project with --worktree: the project whose page has its row");
        // The row to pick goes in the tab with its project, and whatever draws the tab clears it.
        if (project) return showPageTab(ctx, a, "projects", { project, ...(worktree && { worktree }) }, true);
        // The empty params replace the tab's, so a row that an earlier call asked for goes too.
        return showPageTab(ctx, a, "projects", {}, true);
      },
    }),
    verb("workspace.open", {
      run: async (ctx, a) => {
        const ws = (a.workspace ?? "").trim();
        const w = [...world.workspaces.values()].find((x) => x.id === ws || x.name.toLowerCase() === ws.toLowerCase());
        if (!w) throw new ConnectError(`workspace ${ws} not found (code-foundry workspace list)`, Code.NotFound);
        return showPageTab(ctx, a, "projects", { workspace: w.id }, true);
      },
    }),
    show("view.back", "back"),
    show("view.forward", "forward"),
    // thread.next (commands_view_thread_next.go): the daemon chooses by the order the window
    // reports (mock/sidebarOrders.ts), from where the layout has the user, and takes them there.
    verb("thread.next", {
      run: (ctx, a) => {
        const among = (a.among || "list") as Among;
        const back = a.back === "true";
        if (back && among !== "list") invalid(`back goes with the sidebar's list, not ${among}`);
        onlyFocus(ctx, a, "thread.next");
        let rev = 0;
        const where = (): Where => {
          const st = world.layout.state();
          const sp = findSpace(st, st.current_space);
          const pane = sp ? panes(sp.root).find((p) => p.id === sp.focus) : undefined;
          const thread = (pane?.tabs ?? []).find((t) => t.id === pane?.active)?.thread ?? "";
          return { thread, anchor: sidebarAnchor(world, thread) };
        };
        const g = world.sidebarOrders.next(a.window ?? "", among, back, where, (g) => {
          if (g.popup) {
            world.emitTo(showView("needs.popup", { thread: g.thread, seq: String(g.popupSeq), ...(a.dismissed !== undefined ? { dismissed: a.dismissed } : {}) }));
            return;
          }
          const t = world.threads.get(g.thread);
          const op: Op = { op: "open_thread", thread: g.thread, focus: true };
          if (t && t.archivedAt !== null) op.archived = true;
          if (t && (t.snoozedUntil !== null || t.savedAt !== null)) op.snoozed = true;
          rev = take(world, ctx, op, true).rev;
          if (g.popupSeq) world.emitTo(showView("needs.popup", { thread: "", seq: String(g.popupSeq) }));
        });
        if (!g) precondition(`${NO_WINDOW}${a.window ? ": this window has not drawn it yet" : ""}: open the app first (code-foundry app open)`);
        const json = JSON.stringify({ ...(g.thread ? { thread: g.thread } : {}), ...(g.popup ? { popup: true } : {}), ...(rev ? { revision: rev } : {}) });
        const msg = ctx?.activeView ? "" : !g.thread ? "no thread to go to" : g.popup ? `opened the Needs you popup of thread ${g.thread}` : `went to thread ${g.thread}`;
        return Promise.resolve({ message: msg, resultJson: json, ...(rev ? { layoutRevision: BigInt(rev) } : {}) });
      },
    }),
    // thread.goto (commands_view_thread_goto.go): the Go to Thread page, or with text the Find dialog.
    verb("thread.goto", {
      run: (ctx, a) => {
        const params: Record<string, string> = {};
        if (a.query) params.query = a.query;
        const text = a.text === "true";
        if (a.search && !text) invalid("search goes with text: the Find dialog on an agent search");
        if (text && a.search) params.id = a.search;
        return world.emitTo(showView(text ? "thread.goto.text" : "thread.goto", Object.keys(params).length ? params : undefined)).cliResult(ctx);
      },
    }),
    show("pr.goto", "pr.goto"),
    ...["thread.find", "thread.find.next", "thread.find.previous"].map((name) => show(name, name, { when: findInThread, whyUnavailable: () => "no thread is on screen" })),
    verb("thread.diff", {
      run: (ctx, a) => {
        onlyFocus(ctx, a, "thread.diff");
        const st = world.layout.state();
        const { tab } = tabArg(st, ctx, a, "tab");
        const thread = tab.thread ?? "";
        if (!thread) precondition(`tab ${tab.id} belongs to no thread`);
        if (tab.kind === "diff") {
          const c = take(world, ctx, { op: "open_thread", thread, focus: true }, true);
          return layoutResult(ctx, c, `back to thread ${thread} (tab ${c.result.tab ?? ""})`);
        }
        const t = world.thread(thread);
        if (!t.projectId || !t.worktreePath) precondition(`thread ${thread} runs in no project worktree, so it has no diff`);
        const want = itemTab("diff", thread, { project: t.projectId, worktree: t.worktreePath, own: "1" });
        // openLinked: the same diff open in the thread's space is focused as it is.
        const key = identify(want).key;
        const sp = findSpace(st, st.threads?.[thread]?.space ?? st.default_space);
        const open = sp ? panes(sp.root).flatMap((p) => p.tabs ?? []).find((x) => x.key === key)?.id ?? "" : "";
        const op: Op = open ? { op: "focus_tab", tab: open } : { op: "open_surface", tab: want, focus: true, user: callerIsUser(ctx) };
        const c = take(world, ctx, op, true);
        return layoutResult(ctx, c, `thread ${thread}'s diff is tab ${open || c.result.tab || ""}`);
      },
    }),
  ];
}

// --- ui.* (commands_ui*.go) ---


function uiCommands(world: World): CommandEntry[] {
  return [
    verb("palette.open", {
      // An unnamed caller's query is not put in front of the user.
      run: (ctx, a) => world.emitTo({ intent: { case: "openPalette", value: { query: callerUnnamed(ctx) ? "" : (a.query ?? "") } } }).result(),
    }),
  ];
}

export const commands: AreaCommands = (world) => [...readCommands(world), ...spaceCommands(world), ...paneCommands(world), ...tabCommands(world), ...itemCommands(world), ...viewCommands(world), ...uiCommands(world)];
