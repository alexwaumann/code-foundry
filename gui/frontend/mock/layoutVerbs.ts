/**
 * The layout verbs (internal/command commands_thread_open.go, commands_tab.go, commands_pane.go,
 * commands_space.go, commands_composer_drafts.go) over the mock's layout (mock/layout.ts). Each
 * runs the op its Go command runs through `MockLayout.apply`, defaulting to the stored focus as the
 * user's call does, and answers Go's `LayoutResult` JSON ({rev, changed, ...result}). The mock only
 * sees the app's calls, so focus is the user's (no keep_focus). Refusals that are rules (a call from
 * inside a thread with no ids, `--focus` checks) are tested in Go, not here.
 * See docs/notes/shell-11-pane-grid.md.
 */
import { ArgType, CallOrigin, type UiContext } from "../src/gen/codefoundry/v1/command_pb";
import { neighbour, type Direction } from "../src/shell/geometry/neighbours";
import { plainRects } from "../src/shell/geometry/rects";
import type { GeoNode } from "../src/shell/geometry/types";
import { CommandError } from "./errors";
import { givenArg, callerThread, untrusted } from "./invoke";
import { afterCount, eachThread } from "./areas/lifecycleWords";
import { conformPreview, identify, layoutRpcError, panes, type MockLayout, type Node, type Op, type Space, type State, type Tab } from "./layout";

interface Arg {
  name: string;
  type: ArgType;
  required: boolean;
  description: string;
  enumValues?: string[];
  defaultValue?: string;
  positional?: boolean;
}

interface Out {
  message: string;
  resultJson: string;
}

interface Entry {
  cmd: {
    name: string;
    title: string;
    category: string;
    description: string;
    keybindings: string[];
    args: Arg[];
    noPalette?: boolean;
    confirm?: (ctx: UiContext | undefined, args: Record<string, string>) => string;
    confirmIf?: (ctx: UiContext | undefined, args: Record<string, string>) => boolean;
    confirmLabel?: string;
  };
  when: (ctx: UiContext | undefined) => boolean;
  run: (ctx: UiContext | undefined, args: Record<string, string>) => Out;
}

/** What the verbs need of the world. */
export interface LayoutVerbsWorld {
  readonly layout: MockLayout;
  /** The threads the sidebar lists (the user's, and children whose creator is gone) that are not archived (space.remove moves or archives those in the space). */
  sidebarThreads?(): string[];
  /** Whether a thread is archived (it lives in no space: thread.open puts it in the current one). */
  isArchived?(id: string): boolean;
  /** Whether a thread is snoozed or saved for later: thread.open --preview opens it as a preview. */
  isSnoozed?(id: string): boolean;
  /** Whether another thread created it and that creator exists: thread.open --preview opens it as a preview. */
  isChild?(id: string): boolean;
  /** Whether `from` created thread id, directly or further up its creator chain: thread.open --from opens it beside its lead under panes. */
  createdUnder?(id: string, from: string): boolean;
  /** Archives a thread (space.remove --archive). */
  archiveThread?(id: string): void;
  /** Whether a thread exists. */
  hasThread(id: string): boolean;
  /** A thread's project and worktree ("" without one): its own diff's checkout (view.thread-diff). */
  threadCheckout?(id: string): { projectId: string; worktreePath: string };
  /** The setting layout.thread_info: the info card of a thread never toggled (thread.info's toggle). Absent: shown. */
  threadInfoDefault?(): boolean;
}

const CATEGORY = "Layout";
const DEFAULT_AREA = { width: 1180, height: 820 };

const str = (name: string, description: string, extra: Partial<Arg> = {}): Arg => ({ name, type: ArgType.STRING, required: false, description, ...extra });
const bool = (name: string, description: string): Arg => ({ name, type: ArgType.BOOL, required: false, description });
/** --next on the verbs that close a thread (internal/command commands_thread_next.go). */
export const nextArg: Arg = { name: "next", type: ArgType.STRING, required: false, description: "When this closes the last thread open in its space: the thread that opens in its place (the GUI sets it)" };
/** The op's next, when the call gave one. */
export const nextOf = (a: Record<string, string>): { next?: string } => (a.next ? { next: a.next } : {});
const focusArg: Arg = { name: "focus", type: ArgType.BOOL, required: false, description: "Take the user's focus there; from inside a thread only when the user asked to be taken there" };
const edges = ["left", "right", "top", "bottom"];
const edgeArg = (name: string, description: string, extra: Partial<Arg> = {}): Arg => ({ name, type: ArgType.ENUM, required: false, description, enumValues: edges, ...extra });

function refuse(message: string, kind: "invalid" | "unavailable" | "notfound" = "invalid"): never {
  throw new CommandError(kind, message);
}

function currentSpace(st: State): Space {
  const sp = st.spaces.find((s) => s.id === st.current_space) ?? st.spaces[0];
  if (!sp) refuse("invalid argument: no space");
  return sp;
}

/** The pane a verb names (an id or a unique suffix), else the current space's focused pane. */
function resolvePane(st: State, given: string | undefined): { sp: Space; pane: Node } {
  if (given) {
    const all = st.spaces.flatMap((sp) => panes(sp.root).map((pane) => ({ sp, pane })));
    const hit = all.filter((x) => x.pane.id === given || x.pane.id.endsWith(given));
    const one = hit.length === 1 ? hit[0] : hit.find((x) => x.pane.id === given);
    if (!one) refuse(`invalid argument: no pane "${given}"`);
    return one;
  }
  const sp = currentSpace(st);
  const pane = panes(sp.root).find((p) => p.id === sp.focus);
  if (!pane) refuse("failed precondition: the space has no pane", "unavailable");
  return { sp, pane };
}

function resolveTab(st: State, given: string | undefined): { sp: Space; pane: Node; tab: NonNullable<Node["tabs"]>[number] } {
  if (given) {
    for (const sp of st.spaces) {
      for (const pane of panes(sp.root)) {
        const tab = (pane.tabs ?? []).find((t) => t.id === given || t.id.endsWith(given));
        if (tab) return { sp, pane, tab };
      }
    }
    refuse(`invalid argument: no tab "${given}"`);
  }
  const { sp, pane } = resolvePane(st, undefined);
  const tab = (pane.tabs ?? []).find((t) => t.id === pane.active) ?? pane.tabs?.[0];
  if (!tab) refuse("failed precondition: the pane has no tab", "unavailable");
  return { sp, pane, tab };
}

function plural(n: number, word: string): string {
  return `${String(n)} ${word}${n === 1 ? "" : "s"}`;
}

/** A space by id, unique id suffix or name (any case), as internal/command's SpaceID. */
function resolveSpace(st: State, given: string): Space {
  const hit = st.spaces.filter((s) => s.id === given || s.id.endsWith(given) || s.name.toLowerCase() === given.toLowerCase());
  const one = hit.length === 1 ? hit[0] : hit.find((s) => s.id === given);
  if (!one) refuse(`invalid argument: no space "${given}"`);
  return one;
}

// key: ctrl+cmd+<letter> and ctrl+cmd+<arrow> focus that way; with shift they move the pane (internal/command commands_pane.go).
const DIRS: { name: Direction; title: string; words: string; letter: string; arrow: string }[] = [
  { name: "left", title: "Left", words: "left of", letter: "h", arrow: "arrowleft" },
  { name: "down", title: "Down", words: "below", letter: "j", arrow: "arrowdown" },
  { name: "up", title: "Up", words: "above", letter: "k", arrow: "arrowup" },
  { name: "right", title: "Right", words: "right of", letter: "l", arrow: "arrowright" },
];

/** The verbs as the world registers them (a result with JSON is a promise there). */
export function layoutCommands(world: LayoutVerbsWorld): (Omit<Entry, "run"> & { run: (ctx: UiContext | undefined, args: Record<string, string>) => Promise<Out> })[] {
  return verbs(world).map((e) => ({
    ...e,
    run: (ctx, args) => {
      try {
        return Promise.resolve(e.run(ctx, args));
      } catch (err) {
        return Promise.reject(err instanceof Error ? err : new Error(String(err)));
      }
    },
  }));
}

/**
 * One entry of the mock's reopen history (MockLayout.closed): a closed tab with its pane and place,
 * a pane's tabs, or a pane's other tabs (tab.close-others) with each one's old place in `at`.
 */
type ClosedEntry = { pane: string; index: number; tabs: Tab[]; whole: boolean; at?: number[] };

function verbs(world: LayoutVerbsWorld): Entry[] {
  const L = world.layout;
  const always = () => true;
  const run = (op: Op, msg: (r: ReturnType<MockLayout["apply"]>) => string): Out => {
    const before = L.rev;
    let out: ReturnType<MockLayout["apply"]>;
    try {
      out = L.apply(op);
    } catch (err) {
      throw layoutRpcError(err) as Error;
    }
    return { message: msg(out), resultJson: JSON.stringify({ rev: out.rev, changed: out.rev !== before, ...out.result }) };
  };
  const area = () => L.viewport ?? DEFAULT_AREA;
  // The thread verbs' own words (internal/command commands_thread_open.go, commands_thread_info.go,
  // commands_composer_drafts.go): Context.FromUser, wantsFocus, implicit, and layoutResult's
  // message (the CLI's only, "(nothing changed)" when the op changed nothing).
  // No context: a call outside Invoke (a test's), as the user's CLI.
  const fromUser = (c: UiContext | undefined) => !c || (!untrusted(c) && c.origin !== CallOrigin.PLUGIN && (Boolean(c.activeView) || callerThread(c) === ""));
  const wantsFocus = (c: UiContext | undefined, a: Record<string, string>) => (givenArg(c, "focus") ? a.focus === "true" : fromUser(c));
  const IMPLICIT = "from inside a thread, name the thread (--id): the user's focused thread is not yours to act on; `code-foundry layout show` lists the ids";
  const implicitThread = (c: UiContext | undefined, a: Record<string, string>) => {
    if ((!a.id || !givenArg(c, "id")) && !fromUser(c)) refuse(IMPLICIT);
  };
  const said = (c: UiContext | undefined, out: Out): Out => {
    if ((c?.activeView ?? "") !== "") return { ...out, message: "" };
    const { changed } = JSON.parse(out.resultJson) as { changed?: boolean };
    return changed === false ? { ...out, message: `${out.message} (nothing changed)` } : out;
  };
  const placed = (r: ReturnType<MockLayout["apply"]>) => `tab ${r.result.tab ?? ""} in pane ${r.result.pane ?? ""} of space ${r.result.space ?? ""}`;
  // usersDraftOp: a thread does not end the user's draft (a page's ask is Invoke's, by the declaration).
  const usersDraft = (c: UiContext | undefined, name: string, id: string) => {
    if (c && !untrusted(c) && !fromUser(c) && c.origin !== CallOrigin.PLUGIN) refuse(`${name}: draft ${id} is the user's: a thread does not end it (the user can, from its row in the sidebar)`, "unavailable");
  };
  // The other tabs of the pane tab.close-others would close, and the terminals among them whose
  // shells end (one linked to a thread closing with them is put away and keeps running).
  const closingOthers = (a: Record<string, string>) => {
    const { pane, tab } = resolveTab(L.state(), a.tab);
    const others = (pane.tabs ?? []).filter((t) => t.id !== tab.id);
    const threads = others.filter((t) => t.kind === "thread").map((t) => t.thread ?? "");
    const ending = others.filter((t) => t.kind === "terminal" && !(t.thread && !t.stays && threads.includes(t.thread))).length;
    return { others, ending };
  };
  // The reopen history (MockLayout.closed). Its rules are not ported: a tab goes back into its pane
  // while that is open, else into the focused pane; a pane's tabs come back as a new pane right of
  // the focused one. A terminal comes back over its old id (no fresh shell here).
  const history = L.closed;
  const remember = (space: string, entry: ClosedEntry) => {
    const kept = entry.tabs.map((t, i) => ({ t, at: entry.at?.[i] ?? 0 })).filter(({ t }) => (t.kind !== "compose" || Boolean(t.params?.draft)) && !t.preview);
    const tabs = kept.map(({ t }) => ({ ...t, key: undefined }));
    if (tabs.length === 0) return;
    history.set(space, [{ ...entry, tabs, ...(entry.at ? { at: kept.map(({ at }) => at) } : {}) }, ...(history.get(space) ?? [])].slice(0, 20));
  };
  const neighbourOf = (sp: Space, pane: string, dir: Direction): string | null => {
    const { width, height } = area();
    return neighbour(plainRects(sp.root as GeoNode | null, width, height), pane, dir);
  };
  const entries: Entry[] = [
    {
      cmd: {
        name: "thread.open",
        title: "Open Thread",
        category: CATEGORY,
        description: "Open a thread's tab, or focus it when it is open: in the thread's space, in the focused pane when it has a thread open, else in the nearest pane that has one, else in the focused pane (setting layout.smart_placement) (--pane: that pane, at --index; --split with --edge: a new pane on that edge of a pane; --outer: a new pane on that edge of the whole pane area), in place of the space's composer when that is all the space shows. An archived thread opens in the current space.",
        keybindings: [],
        noPalette: true,
        args: [
          str("id", "The thread", { required: true, positional: true }),
          str("pane", "The pane its tab opens in"),
          { name: "index", type: ArgType.INT, required: false, description: "With --pane: its place in the strip" },
          str("split", "In a new pane on --edge of this pane"),
          edgeArg("edge", "With --split: the edge"),
          edgeArg("outer", "In a new pane on this edge of the whole area"),
          focusArg,
          bool("preview", "As the space's preview tab when the thread is archived, snoozed or a child (otherwise a kept tab)"),
          str("beside", "In a new pane on the right of this pane, or of this thread's pane; refused when layout.threads_open_as is single"),
          str("from", "The thread the user opened it from: when that thread created it, under layout.threads_open_as panes it opens beside that thread's pane"),
        ],
      },
      when: always,
      run: (c, a) => {
        const id = a.id ?? "";
        if (!world.hasThread(id)) refuse(`thread not found: ${id}`, "notfound");
        const st = L.state();
        const preview = a.preview === "true";
        const hasIndex = a.index !== undefined && a.index !== "";
        // The daemon's order of refusals (commands_thread_open.go).
        if (preview && !fromUser(c)) refuse("only the user opens a preview; a thread or a page opens a kept tab");
        if (preview && (a.pane || a.split || a.outer || a.beside)) refuse("a preview opens where a thread's tab opens: no --pane, --split, --outer or --beside");
        if (a.beside && (a.pane || a.split || a.outer || hasIndex)) refuse("--beside is a place of its own: no --pane, --split, --outer or --index");
        if ((a.pane && (a.split || a.outer)) || (a.split && a.outer)) refuse("give one of --pane, --split (with --edge) or --outer");
        if (a.edge && !a.split) refuse("--edge goes with --split; an edge of the whole area is --outer");
        if (hasIndex && !a.pane) refuse("--index is a place in --pane's strip");
        if (a.split && !a.edge) refuse("--split needs --edge");
        const pane = a.pane || a.split ? resolvePane(st, a.pane || a.split || "").pane.id : "";
        const op: Op = { op: "open_thread", thread: id, focus: wantsFocus(c, a) };
        if (pane) op.pane = pane;
        if (hasIndex) op.index = Number(a.index);
        if (a.split) op.edge = a.edge;
        if (a.outer) op.edge = a.outer;
        if (a.beside) op.beside = a.beside;
        if (a.from && a.from !== id && world.createdUnder?.(id, a.from)) op.parent = a.from;
        if (world.isArchived?.(id)) op.archived = true;
        if (world.isSnoozed?.(id)) op.snoozed = true;
        if (preview) {
          op.preview = true;
          if (world.isChild?.(id)) op.child = true;
        }
        const out = run(op, (r) => {
          const tab = panes(L.state().spaces.find((sp) => sp.id === r.result.space)?.root ?? null)
            .flatMap((p) => p.tabs ?? [])
            .find((t) => t.id === r.result.tab);
          const what = `${tab?.preview ? "preview " : ""}${placed(r)}`;
          let msg = r.result.existing ? `thread ${id} is open as ${what}` : `opened thread ${id} as ${what}`;
          if (!r.result.existing) for (const t of r.result.closed ?? []) if (t.kind === "thread") msg += `; thread ${t.thread ?? ""}'s tab closed`;
          if (r.result.collapsed) msg += " (folded: no room for another open pane)";
          return msg;
        });
        return said(c, out);
      },
    },
    {
      cmd: {
        name: "layout.threads-open-as.preview",
        title: "Preview Threads Open As",
        category: CATEGORY,
        description: "Say what switching the setting layout.threads_open_as to --to would change, without changing anything.",
        keybindings: [],
        noPalette: true,
        args: [{ name: "to", type: ArgType.ENUM, required: true, positional: true, enumValues: ["tabs", "panes", "single"], description: "The value to switch to" }],
      },
      when: always,
      run: (_c, a) => {
        const to = a.to ?? "";
        if (to !== "tabs" && to !== "panes" && to !== "single") refuse(`invalid argument: --to ${to}: not tabs, panes or single`);
        const c = conformPreview(L.state(), to);
        const n = c.thread_tabs + c.composers + c.panes + c.moved;
        return { message: n === 0 ? `switching threads open as to ${to} changes nothing` : `switching threads open as to ${to} would close ${String(c.thread_tabs)} thread tabs`, resultJson: JSON.stringify({ to, ...c }) };
      },
    },
    {
      cmd: { name: "thread.close", title: "Close Thread Tab", category: CATEGORY, description: "Close a thread's tab from its space, with its linked tabs there.", keybindings: [], args: [str("id", "The thread (default: the active one)", { positional: true }), nextArg] },
      when: always,
      run: (ctx, a) => {
        implicitThread(ctx, a);
        const id = a.id || ctx?.activeThreadId || "";
        if (!id) refuse("name a thread");
        return said(ctx, run({ op: "close_thread", thread: id, ...nextOf(a) }, (r) => `closed thread ${id}'s tab${r.result.next ? `; thread ${r.result.next} opened in its place` : ""}`));
      },
    },
    {
      // internal/command commands_thread_info.go: a thread's info card, kept with the thread.
      cmd: {
        name: "thread.info",
        title: "Show or Hide Thread Info",
        category: CATEGORY,
        description: "Show or hide a thread's info card beside its conversation, kept with the thread. Default: toggle.",
        keybindings: [],
        noPalette: true,
        args: [
          str("id", "The thread (default: the focused tab's)", { positional: true }),
          { name: "open", type: ArgType.BOOL, required: false, description: "Show it (default: toggle)" },
          { name: "close", type: ArgType.BOOL, required: false, description: "Hide it (default: toggle)" },
        ],
      },
      when: always,
      run: (ctx, a) => {
        if (a.open === "true" && a.close === "true") refuse("--open and --close together");
        if (!a.id && !fromUser(ctx)) refuse(IMPLICIT);
        const st = L.state();
        const id = a.id || ctx?.activeThreadId || "";
        if (!id) refuse("the focused tab belongs to no thread: name one");
        const now = st.threads?.[id]?.info ?? world.threadInfoDefault?.() ?? true;
        const open = a.open === "true" ? true : a.close === "true" ? false : !now;
        const out = run({ op: "set_info", thread: id, open }, () => `thread ${id}'s info card is ${open ? "shown" : "hidden"}`);
        const parsed = JSON.parse(out.resultJson) as { rev: number };
        return { ...said(ctx, out), resultJson: JSON.stringify({ rev: parsed.rev, thread_id: id, open }) };
      },
    },
    {
      cmd: { name: "tab.focus", title: "Focus Tab", category: CATEGORY, description: "Make a tab active in its pane and give it the focus.", keybindings: [], noPalette: true, args: [str("tab", "The tab", { required: true, positional: true }), focusArg] },
      when: always,
      run: (_c, a) => {
        const { tab } = resolveTab(L.state(), a.tab);
        return run({ op: "focus_tab", tab: tab.id }, () => `focused tab ${tab.id}`);
      },
    },
    {
      // internal/command commands_view_open.go threadDiffCommand: the thread's diff, focused; from that diff, the thread.
      cmd: {
        name: "view.thread-diff",
        title: "Toggle Thread Diff",
        category: "View",
        description: "Go to the focused thread's diff, opening it beside the thread when it is not open; from that diff, go back to the thread.",
        keybindings: ["cmd+shift+d"],
        args: [str("tab", "The tab to start from (default: the focused tab)"), focusArg],
      },
      when: always,
      run: (_c, a) => {
        const st = L.state();
        const { sp, tab } = resolveTab(st, a.tab);
        const thread = tab.thread ?? "";
        if (!thread) refuse(`failed precondition: tab ${tab.id} belongs to no thread`, "unavailable");
        if (tab.kind === "diff") return run({ op: "open_thread", thread, focus: true }, (r) => `back to thread ${thread} (tab ${r.result.tab ?? ""})`);
        const c = world.threadCheckout?.(thread);
        if (!c?.projectId || !c.worktreePath) refuse(`failed precondition: thread ${thread} runs in no project worktree, so it has no diff`, "unavailable");
        const want = { kind: "diff", thread, params: { project: c.projectId, worktree: c.worktreePath, own: "1" } };
        const key = identify({ id: "", title: "", name: "", ...want }).key;
        const open = panes(sp.root)
          .flatMap((p) => p.tabs ?? [])
          .find((t) => t.key === key);
        // Focus an open one as it is (its chosen file and sides stay); else open it by the rules.
        if (open) return run({ op: "focus_tab", tab: open.id }, () => `thread ${thread}'s diff is tab ${open.id}`);
        return run({ op: "open_surface", tab: want, focus: true }, (r) => `thread ${thread}'s diff is tab ${r.result.tab ?? ""}`);
      },
    },
    {
      cmd: {
        name: "tab.move",
        title: "Move Tab",
        category: CATEGORY,
        description: "Move a tab: into another pane's strip (--pane, at --index), into a new pane on an edge of a pane (--split with --edge), onto an edge of the whole pane area (--outer), or to another space (--space). A pane moved to another space goes whole: each thread whose tab it holds moves there too, with its linked tabs (as thread.space.move).",
        keybindings: [],
        noPalette: true,
        args: [str("tab", "The tab to move", { required: true, positional: true }), str("pane", "Into this pane's strip"), { name: "index", type: ArgType.INT, required: false, description: "Its place in the strip" }, str("split", "Into a new pane on --edge of this pane"), edgeArg("edge", "With --split: the edge"), edgeArg("outer", "An edge of the whole area"), str("space", "To this space"), str("frac", "The share the new pane takes"), focusArg],
      },
      when: always,
      run: (_c, a) => {
        const st = L.state();
        const { tab } = resolveTab(st, a.tab);
        const op: Op = { op: "move_tab", tab: tab.id };
        if (a.pane) op.pane = resolvePane(st, a.pane).pane.id;
        if (a.index !== undefined && a.index !== "") op.index = Number(a.index);
        if (a.split) {
          op.pane = resolvePane(st, a.split).pane.id;
          op.edge = a.edge;
        }
        if (a.outer) op.edge = a.outer;
        if (a.space) op.space = a.space;
        if (a.frac) op.frac = Number(a.frac);
        return run(op, (r) => `moved tab ${tab.id} to pane ${r.result.pane ?? ""}`);
      },
    },
    {
      cmd: { name: "tab.close", title: "Close Tab", category: CATEGORY, description: "Close a tab (default: the focused tab); the focus returns to what had it before. A thread's tab closes the thread from its space.", keybindings: ["cmd+w"], args: [str("tab", "The tab (default: the focused one)", { positional: true }), nextArg] },
      when: always,
      run: (_c, a) => {
        const { sp, pane, tab } = resolveTab(L.state(), a.tab);
        const index = (pane.tabs ?? []).findIndex((t) => t.id === tab.id);
        const out = run(tab.kind === "thread" ? { op: "close_thread", thread: tab.thread ?? "", ...nextOf(a) } : { op: "close_tab", tab: tab.id }, () => `closed tab ${tab.id}`);
        // A preview leaves no trace (internal/layout reopen.go).
        if (!tab.preview) remember(sp.id, { pane: pane.id, index, tabs: [structuredClone(tab)], whole: false });
        return out;
      },
    },
    {
      cmd: {
        name: "tab.close-others",
        title: "Close Other Tabs",
        category: CATEGORY,
        description: "Close every other tab of a tab's pane (default: the focused tab's), keeping that tab. A terminal's tab among them ends its shell, so that asks first. They go in the reopen history as one entry.",
        keybindings: [],
        args: [str("tab", "The tab to keep (default: the focused one)", { positional: true })],
        // Go's ConfirmIf and DynamicConfirm (commands_tab_close_others.go): terminals that end ask.
        confirmIf: (_c, a) => closingOthers(a).ending > 0,
        confirm: (_c, a) => {
          const { others, ending } = closingOthers(a);
          return `Close ${plural(others.length, "other tab")}? ${plural(ending, "terminal")} ${ending === 1 ? "ends" : "end"}.`;
        },
        confirmLabel: "Close",
      },
      when: always,
      run: (_c, a) => {
        const { sp, pane, tab } = resolveTab(L.state(), a.tab);
        const all = pane.tabs ?? [];
        const others = all.filter((t) => t.id !== tab.id);
        const out = run({ op: "close_other_tabs", tab: tab.id }, () => (others.length === 0 ? `pane ${pane.id} has no other tabs` : `closed ${plural(others.length, "other tab")} in pane ${pane.id}`));
        if (others.length > 0) remember(sp.id, { pane: pane.id, index: 0, tabs: others.map((t) => structuredClone(t)), whole: false, at: others.map((t) => all.indexOf(t)) });
        return out;
      },
    },
    {
      cmd: { name: "tab.keep", title: "Keep Tab Open", category: CATEGORY, description: "Keep a preview tab (default: the focused tab): it stays open as a normal tab.", keybindings: [], noPalette: true, args: [str("tab", "The tab (default: the focused one)", { positional: true })] },
      when: always,
      run: (_c, a) => {
        const { tab } = resolveTab(L.state(), a.tab);
        return run({ op: "keep_tab", tab: tab.id }, () => (tab.preview ? `kept tab ${tab.id}` : `tab ${tab.id} is no preview: nothing to keep`));
      },
    },
    {
      cmd: {
        name: "tab.closes-with-thread",
        title: "Closes with Thread",
        category: CATEGORY,
        description: "Set whether a tab linked to a thread closes and comes back with that thread, or stays where it is when the thread closes. Without --on it toggles.",
        keybindings: [],
        noPalette: true,
        args: [str("tab", "The linked tab (default: the focused one)", { positional: true }), bool("on", "On (true) or off (false); default: the opposite of now")],
      },
      when: always,
      run: (_c, a) => {
        const { tab } = resolveTab(L.state(), a.tab);
        const on = a.on === undefined || a.on === "" ? tab.stays === true : a.on === "true";
        return run({ op: "set_closes_with_thread", tab: tab.id, on }, () => (on ? `tab ${tab.id} now closes with its thread` : `tab ${tab.id} now stays open when its thread closes`));
      },
    },
    {
      cmd: { name: "tab.reopen", title: "Reopen Closed Tab", category: CATEGORY, description: "Reopen the most recently closed tab or pane of a space (default: the current one).", keybindings: ["cmd+shift+t"], args: [str("space", "The space (default: the current one)"), focusArg] },
      when: always,
      run: (_c, a) => {
        const st = L.state();
        const sp = a.space ? resolveSpace(st, a.space) : currentSpace(st);
        const entry = history.get(sp.id)?.shift();
        if (!entry) return { message: "nothing to reopen", resultJson: "" };
        const open = (id: string) => panes(sp.root ?? null).some((p) => p.id === id);
        const [first, ...rest] = entry.tabs;
        if (!first) return { message: "nothing to reopen", resultJson: "" };
        if (entry.whole) {
          const focused = sp.focus ?? "";
          const out = run(focused ? { op: "split_pane", pane: focused, edge: "right", tab: first, focus: true } : { op: "add_tab", space: sp.id, tab: first, focus: true }, (r) => `reopened pane ${r.result.pane ?? ""}`);
          const pane = (JSON.parse(out.resultJson) as { pane?: string }).pane ?? "";
          for (const t of rest) L.apply({ op: "add_tab", pane, tab: t });
          return out;
        }
        if (entry.at && rest.length > 0) {
          // tab.close-others: each tab back at its old place in its pane, else in the focused pane.
          let out: Out | undefined;
          entry.tabs.forEach((t, i) => {
            const at = open(entry.pane) ? { pane: entry.pane, index: entry.at?.[i] ?? 0 } : {};
            const r = t.kind === "thread" ? run({ op: "open_thread", thread: t.thread ?? "", ...at }, () => "") : run({ op: "add_tab", space: sp.id, ...at, tab: t }, () => "");
            if (i === 0) out = r;
          });
          const firstOut = JSON.parse(out?.resultJson ?? "{}") as { tab?: string };
          return run({ op: "focus_tab", tab: firstOut.tab ?? "" }, () => `reopened ${plural(entry.tabs.length, "tab")}`);
        }
        const at = open(entry.pane) ? { pane: entry.pane, index: entry.index } : {};
        if (first.kind === "thread") return run({ op: "open_thread", thread: first.thread ?? "", ...at, focus: true }, (r) => `reopened tab ${r.result.tab ?? ""}`);
        return run({ op: "add_tab", space: sp.id, ...at, tab: first, focus: true }, (r) => `reopened tab ${r.result.tab ?? ""}`);
      },
    },
    ...([
      ["tab.next", "Next Tab", 1, "cmd+shift+]"],
      ["tab.previous", "Previous Tab", -1, "cmd+shift+["],
    ] as const).map(([name, title, step, chord]): Entry => ({
      cmd: { name, title, category: CATEGORY, description: `Focus the ${step > 0 ? "next" : "previous"} tab in the pane (default: the focused pane), going round the strip.`, keybindings: [chord], args: [str("pane", "The pane (default: the focused one)"), focusArg] },
      when: always,
      run: (_c, a) => {
        const { pane } = resolvePane(L.state(), a.pane);
        const tabs = pane.tabs ?? [];
        const i = tabs.findIndex((t) => t.id === pane.active);
        const n = tabs.length;
        const next = tabs[(((i + step) % n) + n) % n]?.id ?? "";
        return run({ op: "focus_tab", tab: next }, () => `focused tab ${next}`);
      },
    })),
    {
      cmd: { name: "pane.focus", title: "Focus Pane", category: CATEGORY, description: "Give a pane the focus (its active tab takes the keyboard).", keybindings: [], noPalette: true, args: [str("pane", "The pane", { required: true }), focusArg] },
      when: always,
      run: (_c, a) => {
        const { pane } = resolvePane(L.state(), a.pane);
        return run({ op: "focus_pane", pane: pane.id }, () => `focused pane ${pane.id}`);
      },
    },
    ...DIRS.flatMap(({ name, title, words, letter, arrow }): Entry[] => [
      {
        cmd: {
          name: `pane.focus.${name}`,
          title: `Focus Pane ${title}`,
          category: CATEGORY,
          description: `Give the focus to the pane ${words} the focused pane (of several, the one focused last).`,
          keybindings: [`cmd+ctrl+${letter}`, `cmd+ctrl+${arrow}`],
          args: [str("pane", "The pane to look from (default: the focused one)"), str("to", "The neighbour, when the caller has resolved it"), focusArg],
        },
        when: always,
        run: (_c, a) => {
          const { sp, pane } = resolvePane(L.state(), a.pane);
          const to = a.to ? resolvePane(L.state(), a.to).pane.id : neighbourOf(sp, pane.id, name);
          if (!to) return { message: "", resultJson: JSON.stringify({ rev: L.rev, changed: false }) };
          return run({ op: "focus_pane", pane: to }, () => `focused pane ${to}`);
        },
      },
      {
        cmd: { name: `pane.move.${name}`, title: `Move Pane ${title}`, category: CATEGORY, description: `Swap the focused pane with the pane ${words} it: each takes the other's place and size.`, keybindings: [`cmd+ctrl+shift+${letter}`, `cmd+ctrl+shift+${arrow}`], args: [str("pane", "The pane to move from (default: the focused one)"), str("to", "The neighbour, when the caller has resolved it")] },
        when: always,
        run: (_c, a) => {
          const { sp, pane } = resolvePane(L.state(), a.pane);
          const to = a.to ? resolvePane(L.state(), a.to).pane.id : neighbourOf(sp, pane.id, name);
          if (!to) return { message: "", resultJson: JSON.stringify({ rev: L.rev, changed: false }) };
          return run({ op: "swap_pane", pane: pane.id, target: to }, () => `swapped pane ${pane.id} with ${to}`);
        },
      },
    ]),
    {
      cmd: {
        name: "pane.move",
        title: "Move Pane",
        category: CATEGORY,
        description: "Move a whole pane: beside another pane (--beside with --edge), into another pane's strip (--into, its tabs join at --index), onto an edge of the whole pane area (--outer), or to another space (--space).",
        keybindings: [],
        noPalette: true,
        args: [
          str("pane", "The pane to move", { required: true, positional: true }),
          str("beside", "Put it beside this pane, on --edge"),
          edgeArg("edge", "The edge of --beside it goes on"),
          str("into", "Merge its tabs into this pane's strip"),
          { name: "index", type: ArgType.INT, required: false, description: "With --into: where its tabs join the strip" },
          edgeArg("outer", "Put it on this edge of the whole pane area"),
          str("space", "Move it to this space"),
          str("frac", "The share it takes"),
          focusArg,
        ],
      },
      when: always,
      run: (_c, a) => {
        const st = L.state();
        const { pane } = resolvePane(st, a.pane);
        const given = ["beside", "into", "outer", "space"].filter((k) => a[k]);
        if (given.length !== 1) refuse("invalid argument: give one of --beside (with --edge), --into, --outer or --space");
        const frac = a.frac ? { frac: Number(a.frac) } : {};
        let op: Op;
        if (a.beside) {
          if (!a.edge) refuse("invalid argument: --beside needs --edge");
          op = { op: "move_pane", pane: pane.id, target: resolvePane(st, a.beside).pane.id, edge: a.edge, ...frac };
        } else if (a.into) {
          op = { op: "merge_pane", pane: pane.id, target: resolvePane(st, a.into).pane.id, ...(a.index !== undefined && a.index !== "" ? { index: Number(a.index) } : {}) };
        } else if (a.outer) {
          op = { op: "move_pane", pane: pane.id, edge: a.outer, ...frac };
        } else {
          op = { op: "move_pane", pane: pane.id, space: a.space };
        }
        return run(op, (r) => `moved pane ${pane.id} (now pane ${r.result.pane ?? ""} in space ${r.result.space ?? ""})`);
      },
    },
    {
      cmd: {
        name: "pane.split",
        title: "Split Pane",
        category: CATEGORY,
        description: "Split a tab off a pane (default: the focused pane's active tab) into a new pane on an edge of it.",
        keybindings: [],
        args: [str("pane", "The pane (default: the focused one)"), str("tab", "The tab to split off (default: the pane's active tab)"), edgeArg("edge", "The edge the new pane goes on", { defaultValue: "right" }), str("frac", "The share the new pane takes"), focusArg],
      },
      when: always,
      run: (_c, a) => {
        const { pane } = resolvePane(L.state(), a.pane);
        const tabs = pane.tabs ?? [];
        if (tabs.length < 2) refuse(`failed precondition: pane ${pane.id} has one tab: nothing to split off`, "unavailable");
        const tab = a.tab ? resolveTab(L.state(), a.tab).tab.id : (pane.active ?? "");
        return run({ op: "move_tab", tab, pane: pane.id, edge: a.edge || "right", ...(a.frac ? { frac: Number(a.frac) } : {}) }, (r) => `split tab ${tab} off pane ${pane.id} into pane ${r.result.pane ?? ""}`);
      },
    },
    {
      cmd: { name: "pane.close", title: "Close Pane", category: CATEGORY, description: "Close a pane and its tabs (default: the focused pane). Each thread in it closes as thread.close closes it.", keybindings: ["cmd+shift+w"], args: [str("pane", "The pane (default: the focused one)", { positional: true }), nextArg] },
      when: always,
      run: (_c, a) => {
        const { sp, pane } = resolvePane(L.state(), a.pane);
        const tabs = structuredClone(pane.tabs ?? []).filter((t) => !t.preview);
        const out = run({ op: "close_pane", pane: pane.id, ...nextOf(a) }, () => `closed pane ${pane.id}`);
        if (tabs.length > 0) remember(sp.id, { pane: pane.id, index: 0, tabs, whole: true });
        return out;
      },
    },
    {
      // internal/command commands_pane_collapse.go: a pane folded to a rail until the user opens it.
      cmd: {
        name: "pane.collapse",
        title: "Toggle Collapse Pane",
        category: CATEGORY,
        description: "Collapse a pane to a rail, giving its room to the panes beside it, or open it again (default: the focused pane, toggled). The last open pane of a space cannot be collapsed.",
        keybindings: ["cmd+shift+m"],
        args: [str("pane", "The pane (default: the focused one)", { positional: true }), bool("on", "Collapse it (default: toggle)"), bool("off", "Open it again (default: toggle)")],
      },
      when: always,
      run: (_c, a) => {
        if (a.on === "true" && a.off === "true") refuse("invalid argument: --on and --off together");
        const { sp, pane } = resolvePane(L.state(), a.pane);
        const collapse = a.on === "true" ? true : a.off === "true" ? false : !pane.collapsed;
        if (collapse && !pane.collapsed && !panes(sp.root).some((p) => p.id !== pane.id && !p.collapsed)) {
          refuse(`failed precondition: pane ${pane.id} is the last open pane of its space: it cannot be collapsed`, "unavailable");
        }
        return run({ op: "set_collapsed", pane: pane.id, collapsed: collapse }, () => `${collapse ? "collapsed" : "opened"} pane ${pane.id}`);
      },
    },
    {
      cmd: { name: "pane.resize", title: "Resize Panes", category: CATEGORY, description: "Set the shares of a split's children, e.g. --split s-3k2j --sizes 0.6,0.4.", keybindings: [], noPalette: true, args: [str("split", "The split", { required: true }), str("sizes", "One share per child, comma separated", { required: true })] },
      when: always,
      run: (_c, a) => {
        const sizes = (a.sizes ?? "").split(",").map((s) => Number(s.trim()));
        if (sizes.some((n) => !Number.isFinite(n))) refuse(`invalid argument: --sizes ${a.sizes ?? ""}: comma-separated numbers`);
        return run({ op: "set_sizes", split: a.split ?? "", sizes }, () => `resized split ${a.split ?? ""}`);
      },
    },
    {
      cmd: { name: "space.new", title: "New Space", category: CATEGORY, description: "A new space after the others.", keybindings: [], args: [str("name", "Its name"), focusArg] },
      when: always,
      run: (_c, a) => run({ op: "new_space", ...(a.name ? { name: a.name } : {}), switch: a.focus !== "false" }, (r) => `new space ${r.result.space ?? ""}`),
    },
    {
      cmd: { name: "space.switch", title: "Switch Space", category: CATEGORY, description: "Show another space (by id, name or --index from 1).", keybindings: [], args: [str("space", "The space", { positional: true }), { name: "index", type: ArgType.INT, required: false, description: "The space's place in the top bar, from 1" }, focusArg] },
      when: always,
      run: (_c, a) => {
        const st = L.state();
        const sp = a.index ? st.spaces[Number(a.index) - 1] : st.spaces.find((s) => s.id === a.space || s.name.toLowerCase() === (a.space ?? "").toLowerCase());
        if (!sp) refuse(`invalid argument: no space "${a.space ?? a.index ?? ""}"`);
        return run({ op: "switch_space", space: sp.id }, () => `switched to space ${sp.id}`);
      },
    },
    {
      cmd: { name: "space.rename", title: "Rename Space", category: CATEGORY, description: "Rename a space (default: the current one).", keybindings: [], args: [str("name", "The new name", { required: true, positional: true }), str("space", "The space to rename")] },
      when: always,
      run: (_c, a) => {
        const sp = a.space ? resolveSpace(L.state(), a.space) : currentSpace(L.state());
        return run({ op: "rename_space", space: sp.id, name: a.name ?? "" }, () => `space ${sp.id} is "${a.name ?? ""}"`);
      },
    },
    {
      cmd: { name: "space.move", title: "Move Space", category: CATEGORY, description: "Move a space to another place in the top bar (--index, from 1).", keybindings: [], noPalette: true, args: [str("space", "The space", { required: true, positional: true }), { name: "index", type: ArgType.INT, required: true, description: "Its new place, from 1" }] },
      when: always,
      run: (_c, a) => {
        const st = L.state();
        const sp = resolveSpace(st, a.space ?? "");
        const i = Number(a.index);
        if (!(i >= 1 && i <= st.spaces.length)) refuse(`invalid argument: index ${a.index ?? ""}: there are ${String(st.spaces.length)} spaces`);
        const order = st.spaces.map((s) => s.id).filter((id) => id !== sp.id);
        order.splice(i - 1, 0, sp.id);
        return run({ op: "reorder_spaces", order }, () => `space ${sp.id} is now ${String(i)} of ${String(order.length)}`);
      },
    },
    {
      cmd: {
        name: "space.remove",
        title: "Remove Space",
        category: CATEGORY,
        description: "Remove a space: its tabs and panes close, and its threads move to another space (--to) or are archived (--archive). The last space cannot be removed.",
        keybindings: [],
        args: [str("space", "The space", { positional: true }), str("to", "The space its threads move to"), { name: "archive", type: ArgType.BOOL, required: false, description: "Archive its threads instead" }],
      },
      when: always,
      run: (_c, a) => {
        const st = L.state();
        const sp = a.space ? resolveSpace(st, a.space) : currentSpace(st);
        if (st.spaces.length < 2) refuse(`failed precondition: space ${sp.id} is the last space`, "unavailable");
        const archive = a.archive === "true";
        const to = archive ? "" : a.to ? resolveSpace(st, a.to).id : "";
        if (archive) {
          const ids = (world.sidebarThreads?.() ?? []).filter((id) => (st.threads?.[id]?.space ?? st.default_space) === sp.id);
          for (const id of ids) world.archiveThread?.(id);
        }
        return run({ op: "remove_space", space: sp.id, ...(to ? { to } : {}) }, () => `removed space ${sp.id} "${sp.name}"`);
      },
    },
    {
      cmd: { name: "thread.space.move", title: "Move Thread to Space", category: CATEGORY, description: "Move a thread to another space, with its linked tabs there.", keybindings: [], args: [str("id", "The thread (default: the active one)", { positional: true }), str("ids", "Comma-separated thread ids, to move several"), str("space", "The space", { required: true })] },
      when: always,
      run: (c, a) => {
        if (a.ids !== undefined) {
          const ids = [...new Set(a.ids.split(",").map((x) => x.trim()).filter(Boolean))];
          if (ids.length === 0) refuse("name at least one thread");
          // Like the daemon given ids (moveThreadsToSpace): one move per thread, in order, past one
          // that fails (eachThread); a ThreadsResult with the last move's rev.
          const sp = resolveSpace(L.state(), a.space ?? "");
          let last = { rev: 0, changed: false };
          const { out, res } = eachThread(ids, "moved", (thread) => {
            const before = L.rev;
            try {
              const rev = L.apply({ op: "move_thread", thread, space: sp.id }).rev;
              last = { rev, changed: rev !== before };
            } catch (err) {
              throw layoutRpcError(err) as Error;
            }
          });
          return { ...afterCount(out, res, "moved", ` to space ${sp.id} "${sp.name}"`), resultJson: JSON.stringify({ ...res, ...last }) };
        }
        implicitThread(c, a);
        const thread = a.id || c?.activeThreadId || "";
        if (!thread) refuse("name a thread");
        const sp = resolveSpace(L.state(), a.space ?? "");
        return said(c, run({ op: "move_thread", thread, space: sp.id }, () => `thread ${thread} is in space ${sp.id} "${sp.name}"`));
      },
    },
    {
      cmd: {
        name: "composer.new",
        title: "New Thread in a Tab",
        category: CATEGORY,
        description:
          "Focus the space's empty composer, or open one where a thread's tab opens (thread.open) (--beside: a new pane on the right of that pane, refused when layout.threads_open_as is single). --project, --workspace or --like say what the thread will start from.",
        keybindings: [],
        noPalette: true,
        args: [str("space", "The space"), str("pane", "The pane it opens in"), str("beside", "In a new pane on the right of this pane, or of this thread's pane; refused when layout.threads_open_as is single"), str("project", "The project the thread starts in"), str("workspace", "The workspace the thread starts in"), str("like", "A thread the new one starts like"), focusArg],
      },
      when: always,
      run: (c, a) => {
        const params: Record<string, string> = {};
        for (const k of ["project", "workspace", "like"]) if (a[k]) params[k] = a[k];
        if (a.beside && a.pane) refuse("--beside is a place of its own: no --pane");
        const out = run(
          { op: "new_thread", ...(a.space ? { space: a.space } : {}), ...(a.pane ? { pane: resolvePane(L.state(), a.pane).pane.id } : {}), ...(a.beside ? { beside: a.beside } : {}), ...(Object.keys(params).length > 0 ? { params } : {}), focus: wantsFocus(c, a) },
          (r) => `composer ${placed(r)}${r.result.collapsed ? " (folded: no room for another open pane)" : ""}`,
        );
        return said(c, out);
      },
    },
    {
      cmd: { name: "composer.draft.start", title: "Start Draft", category: CATEGORY, description: "Turn an empty composer tab into a draft (its first text was typed). Prints the draft's id.", keybindings: [], noPalette: true, args: [str("tab", "The empty composer's tab", { required: true }), str("id", "The draft's id, when the caller chose one"), str("label", "Its label: the text's first line")] },
      when: always,
      run: (c, a) => said(c, run({ op: "start_draft", tab: a.tab ?? "", ...(a.id ? { draft: a.id } : {}), ...(a.label ? { label: a.label } : {}) }, (r) => `draft ${r.result.draft ?? ""}`)),
    },
    {
      cmd: { name: "composer.draft.label", title: "Label Draft", category: CATEGORY, description: "Set a draft's label (one line, at most 80 characters).", keybindings: [], noPalette: true, args: [str("draft", "The draft", { required: true, positional: true }), str("label", "The label", { positional: true })] },
      when: always,
      run: (c, a) => said(c, run({ op: "label_draft", draft: a.draft ?? "", label: a.label ?? "" }, () => `labeled draft ${a.draft ?? ""}`)),
    },
    {
      cmd: { name: "composer.draft.clear", title: "Clear Draft", category: CATEGORY, description: "End a draft whose text was deleted: its tab is the space's empty composer again, or closes when the space has one already.", keybindings: [], noPalette: true, args: [str("draft", "The draft", { required: true, positional: true })] },
      when: always,
      run: (c, a) => {
        usersDraft(c, "composer.draft.clear", a.draft ?? "");
        return said(c, run({ op: "clear_draft", draft: a.draft ?? "" }, () => `cleared draft ${a.draft ?? ""}`));
      },
    },
    {
      cmd: { name: "composer.draft.discard", title: "Discard Draft", category: CATEGORY, description: "End a draft and close its tab when it is open.", keybindings: [], noPalette: true, args: [str("draft", "The draft", { required: true, positional: true })] },
      when: always,
      run: (c, a) => {
        usersDraft(c, "composer.draft.discard", a.draft ?? "");
        return said(c, run({ op: "discard_draft", draft: a.draft ?? "" }, () => `discarded draft ${a.draft ?? ""}`));
      },
    },
    {
      cmd: { name: "composer.draft.open", title: "Open Draft", category: CATEGORY, description: "Focus a draft's tab, or open it in its space where a thread's tab opens (thread.open).", keybindings: [], noPalette: true, args: [str("draft", "The draft", { required: true, positional: true }), focusArg] },
      when: always,
      run: (c, a) => said(c, run({ op: "open_draft", draft: a.draft ?? "", focus: wantsFocus(c, a) }, (r) => `draft ${r.result.draft ?? ""} is tab ${r.result.tab ?? ""} in pane ${r.result.pane ?? ""}`)),
    },
  ];
  return entries;
}

