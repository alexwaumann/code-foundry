/**
 * The thread and composer verbs that run layout ops (internal/command commands_thread_open.go,
 * commands_thread_info.go, commands_composer_drafts.go) over the mock's layout (mock/layout.ts).
 * Each runs the op its Go command runs through `MockLayout.apply`, defaulting to the stored focus
 * as the user's call does, and answers Go's `LayoutResult` JSON ({rev, changed, ...result}). The
 * space, pane, tab, view and ui verbs are the layout area's (mock/areas/layout.ts).
 */
import { CallOrigin, type UiContext } from "../src/gen/codefoundry/v1/command_pb";
import { verb, type CommandEntry } from "./command";
import { CommandError } from "./errors";
import { byUser, callerIsUser, callerUnnamed, fromWindow, givenArg, takesKeyboard } from "./invoke";
import { findTab, spaceOf } from "./layoutcore/model";
import { paneOf } from "./areas/layout";
import type { UiIntentInit } from "./world";
import { afterCount, eachThread, oneThread } from "./areas/lifecycleWords";
import { layoutChange, layoutRpcError, panes, type MockLayout, type Node, type Op, type Space, type State } from "./layout";

interface Out {
  message: string;
  resultJson: string;
  layoutRevision?: bigint;
  layoutTab?: string;
}

interface Entry {
  name: string;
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
  /** The thread service's Get of a thread (namedThread): throws its error (not found, or removed with its tombstone) when there is none. */
  lookupThread(id: string): void;
  /** A thread's project and worktree ("" without one): its own diff's checkout (thread.diff). */
  threadCheckout?(id: string): { projectId: string; worktreePath: string };
  /** The setting layout.thread_info: the info card of a thread never toggled (thread.info's toggle). Absent: shown. */
  threadInfoDefault?(): boolean;
  /** The id of thread id's subagent run that ref names (thread.open --agent): throws as the daemon refuses one. */
  agentRun?(id: string, ref: string): string;
  /** The id of thread id's item that ref names, its id or ordinal (thread.open --item): throws as the daemon refuses one. */
  threadItem?(id: string, ref: string): string;
  /** Emits a UiIntent to every window: FocusThread (thread.open --focus from a thread or the CLI), ShowAgentRun and ShowThreadItem. */
  emit?(intent: UiIntentInit): void;
  /** Stages composer.open's --attachments (one a line), read as the caller (ctx) may read them: their staged paths. */
  stageAttachments?(files: string, ctx: UiContext | undefined): string[];
  /** Whether a window shows thread id now (PresenceDeps.Viewed): thread.open leaves it where the user reads it without focus. Absent: none is. */
  viewed?(id: string): boolean;
  /** The id of the project ref names, its id, its name or a path inside it (resolveProjectRef): throws as the daemon does for none. Absent: ref is the id. */
  projectId?(ref: string): string;
  /** Records an undo for the caller (mock/undos.ts record): the answer's undoJson, undefined for a caller that gets none. Absent: no undo. */
  recordUndo?(ctx: UiContext | undefined, command: string, label: string, back: () => Promise<{ done: string[]; refused: { part: string; code: string; error: string }[] }>): string | undefined;
  /** A thread's name, "" without one (the undo's label names it). */
  threadName?(id: string): string;
  /** The id of the workspace ref names, its id or its name (findWorkspace): throws as the daemon does for none. Absent: ref is the id. */
  workspaceId?(ref: string): string;
  /** The project whose registered checkout is at path, and its path (layout.checkoutOf): throws as the daemon does for none, or for another project's than project. */
  checkoutOf?(path: string, project: string): { project: string; path: string };
  /** composer.open --primary (layout.composerPrimary): a project of workspace (an id), by its id or name, or "workspace"; throws as the daemon does for another. Absent: ref as it is. */
  workspacePrimary?(workspace: string, ref: string): string;
}

/** How long composer.open's text may be, in characters (the daemon's composerStageMost). */
const COMPOSER_TEXT_MOST = 16384;
/** How many files composer.open takes (stageAttachmentsMost): as many as a message. */
const COMPOSER_FILES_MOST = 10;

/** notMoved (commands_thread_open.go): what thread.open did not show, the user having the thread on screen. */
function notMoved(what: string): string {
  return `; ${what} not shown: the user has the thread on screen and this call does not take them there, so their place in it stays (--focus takes them there: give it when they asked for that)`;
}

function refuse(message: string, kind: "invalid" | "refused" | "notfound" = "invalid"): never {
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
  if (!pane) refuse("failed precondition: the space has no pane", "refused");
  return { sp, pane };
}

/** A space by id, unique id suffix or name (any case), as internal/command's SpaceID. */
function resolveSpace(st: State, given: string): Space {
  const hit = st.spaces.filter((s) => s.id === given || s.id.endsWith(given) || s.name.toLowerCase() === given.toLowerCase());
  const one = hit.length === 1 ? hit[0] : hit.find((s) => s.id === given);
  if (!one) refuse(`invalid argument: no space "${given}"`);
  return one;
}

/** JSON as the daemon encodes a layout result: a tab's params are `omitempty`. */
function goJson(v: unknown): string {
  return JSON.stringify(v, (k, x: unknown) => (k === "params" && x !== null && typeof x === "object" && !Array.isArray(x) && Object.keys(x).length === 0 ? undefined : x));
}

/** plural: "1 linked tab", "2 linked tabs". */
function plural(n: number, word: string): string {
  return `${String(n)} ${word}${n === 1 ? "" : "s"}`;
}

/** The verbs as the world registers them (a result with JSON is a promise there). */
export function layoutCommands(world: LayoutVerbsWorld): CommandEntry[] {
  return verbs(world).map((e) =>
    verb(e.name, {
      run: (ctx, args) => {
        try {
          return Promise.resolve(e.run(ctx, args));
        } catch (err) {
          return Promise.reject(err instanceof Error ? err : new Error(String(err)));
        }
      },
    }),
  );
}

function verbs(world: LayoutVerbsWorld): Entry[] {
  const L = world.layout;
  /**
   * out with the undo of thread.space.move (spaceMoveUndo): each thread that it moved out of the
   * space in `from` goes back there, while it is still in `to` and that space still stands.
   */
  const withMoveUndo = <O extends object>(ctx: UiContext | undefined, label: string, from: ReadonlyMap<string, string>, to: string, out: O): O => {
    const moves = [...from].filter(([t, was]) => was !== to && spaceOf(L.state(), t) === to).sort(([a], [b]) => a.localeCompare(b));
    if (moves.length === 0 || !world.recordUndo) return out;
    const undoJson = world.recordUndo(ctx, "thread.space.move", label, () => {
      const done: string[] = [], refused: { part: string; code: string; error: string }[] = [];
      for (const [t, was] of moves) {
        const st = L.state();
        const now = spaceOf(st, t);
        if (now === was) done.push(t);
        else if (!st.spaces.some((x) => x.id === was)) refused.push({ part: t, code: "not-found", error: "the space it was in was removed since" });
        else if (now !== to) refused.push({ part: t, code: "changed", error: `it is in space ${st.spaces.find((x) => x.id === now)?.name ?? now} since` });
        else {
          L.apply({ op: "move_thread", thread: t, space: was }, "", {});
          done.push(t);
        }
      }
      return Promise.resolve({ done, refused });
    });
    return undoJson ? { ...out, undoJson } : out;
  };
  // l.apply: the op through the store, keep running it without moving the user's focus
  // (ApplyOptions.KeepFocus); layoutResult's JSON.
  // `keyboard`: ApplyOptions.Keyboard (l.take's takesKeyboard).
  const run = (op: Op, keep: boolean, msg: (r: ReturnType<MockLayout["apply"]>) => string, keyboard = false): Out => {
    let out: ReturnType<MockLayout["apply"]>;
    try {
      out = L.apply(op, "", keep ? { keep_focus: true } : {}, keyboard);
    } catch (err) {
      throw layoutRpcError(err) as Error;
    }
    // LayoutResult: rev and changed, then layout.Result's fields embedded, in the struct's order.
    return { message: msg(out), resultJson: goJson(layoutChange(out)), layoutRevision: BigInt(out.rev), ...(out.result.tab ? { layoutTab: out.result.tab } : {}) };
  };
  // The thread verbs' own words (internal/command commands_thread_open.go, commands_thread_info.go,
  // commands_composer_drafts.go): Context.FromUser, wantsFocus, implicit, and layoutResult's
  // message (the CLI's only, "(nothing changed)" when the op changed nothing).
  const fromUser = callerIsUser;
  const wantsFocus = (c: UiContext | undefined, a: Record<string, string>) => (givenArg(c, "focus") ? a.focus === "true" : fromUser(c));
  const IMPLICIT = "from inside a thread, name the thread (--thread): the user's focused thread is not yours to act on; `code-foundry layout get` lists the ids";
  const implicitThread = (c: UiContext | undefined, a: Record<string, string>) => {
    if ((!a.thread || !givenArg(c, "thread")) && !fromUser(c)) refuse(IMPLICIT);
  };
  const said = (c: UiContext | undefined, out: Out): Out => {
    if ((c?.activeView ?? "") !== "") return { ...out, message: "" };
    const { changed } = JSON.parse(out.resultJson) as { changed?: boolean };
    return changed === false ? { ...out, message: `${out.message} (nothing changed)` } : out;
  };
  const placed = (r: ReturnType<MockLayout["apply"]>) => `tab ${r.result.tab ?? ""} in pane ${r.result.pane ?? ""} of space ${r.result.space ?? ""}`;
  // usersDraftOp: a thread does not end the user's draft.
  const usersDraft = (c: UiContext | undefined, name: string, id: string) => {
    const origin = c?.origin ?? CallOrigin.UNSPECIFIED;
    if ((origin === CallOrigin.UNSPECIFIED || origin === CallOrigin.CLI) && !callerUnnamed(c) && !fromUser(c)) refuse(`${name}: draft ${id} is the user's: a thread does not end it (the user can, from its row in the sidebar)`, "refused");
  };
  const entries: Entry[] = [
    {
      name: "thread.open",
      run: (c, a) => {
        implicitThread(c, a);
        const id = a.thread ?? "";
        if (!id) refuse("name a thread");
        world.lookupThread(id);
        if (a.item && a.agent) refuse("--item is a message of the thread and --agent one of its subagent runs: give one");
        const item = a.item ? (world.threadItem?.(id, a.item) ?? "") : "";
        const agentRun = a.agent ? (world.agentRun?.(id, a.agent) ?? "") : "";
        const st = L.state();
        const preview = a.preview === "true";
        const hasIndex = a.index !== undefined && a.index !== "";
        const { beside = "", edge = "", outer = "" } = a;
        // The daemon's order of refusals (commands_thread_open.go): the place is place.go's.
        if (preview && !fromUser(c)) refuse("only the user opens a preview; a thread or a page opens a kept tab");
        if (preview && (a.pane || beside || outer)) refuse("a preview opens where a thread's tab opens: no --pane, --beside or --outer");
        if ((a.pane && (beside || outer)) || (beside && outer)) refuse("give one of --pane, --beside (with --edge) or --outer");
        if (edge && !beside) refuse("--edge goes with --beside; an edge of the whole area is --outer");
        if (hasIndex && !a.pane) refuse("--index goes with --pane");
        if (a.size && !beside && !outer) refuse("--size is that of a new pane: it goes with --beside or --outer");
        const focus = wantsFocus(c, a);
        // A thread the user has on screen keeps their place unless they are taken there (before the open).
        const reading = !focus && (world.viewed?.(id) ?? false);
        const op: Op = { op: "open_thread", thread: id, focus };
        if (a.pane) op.pane = resolvePane(st, a.pane).pane.id;
        if (hasIndex) op.index = Number(a.index);
        if (beside && !edge && !a.size) {
          // Beside a pane, a tab or a thread, on its right (internal/layout's OpenThread.Beside,
          // which takes a pane or a thread: a tab is given as its pane).
          op.beside = findTab(st, beside)?.pane.id ?? beside;
        } else if (beside) {
          op.pane = paneOf(st, beside);
          op.edge = edge || "right";
        } else if (outer) op.edge = outer;
        if (a.size) {
          const f = Number(a.size);
          if (!(f > 0 && f < 1)) refuse(`--size ${JSON.stringify(a.size)}: a number between 0 and 1`);
          op.size = f;
        }
        if (a.from && a.from !== id && world.createdUnder?.(id, a.from)) op.parent = a.from;
        if (world.isArchived?.(id)) op.archived = true;
        if (world.isSnoozed?.(id)) op.snoozed = true;
        if (preview) {
          op.preview = true;
          if (world.isChild?.(id)) op.child = true;
        }
        const out = run(op, !focus, (r) => {
          const tab = L.state()
            .spaces.flatMap((sp) => panes(sp.root))
            .flatMap((p) => p.tabs ?? [])
            .find((t) => t.id === r.result.tab);
          const what = `${tab?.preview ? "preview " : ""}${placed(r)}`;
          let msg = r.result.existing ? `thread ${id} is open as ${what}` : `opened thread ${id} as ${what}`;
          if (!r.result.existing) for (const t of r.result.closed ?? []) if (t.kind === "thread") msg += `; thread ${t.thread ?? ""}'s tab closed`;
          if (r.result.collapsed) msg += " (folded: no room for another open pane)";
          const n = (r.result.back ?? []).length + (r.result.placed ?? []).length;
          if (n > 0) msg += `; ${plural(n, "linked tab")} came back`;
          return msg;
        }, takesKeyboard(c, focus));
        // For a thread or the CLI that gives --focus: every window shows the thread (FocusThread, explicit).
        if (givenArg(c, "focus") && focus && !fromWindow(c)) world.emit?.({ intent: { case: "focusThread", value: { threadId: id, explicit: true } } });
        let message = out.message;
        if (item && world.emit) {
          if (reading) message += notMoved(`item ${item}`);
          else {
            world.emit({ intent: { case: "showThreadItem", value: { threadId: id, itemId: item } } });
            message += `; at item ${item}${focus ? "" : " once the thread shows"}`;
          }
        }
        if (agentRun && world.emit) {
          if (reading) message += notMoved(`subagent run ${agentRun}`);
          else {
            world.emit({ intent: { case: "showAgentRun", value: { threadId: id, runId: agentRun, whenSelected: !focus } } });
            message += focus ? `; showing subagent run ${agentRun}` : `; subagent run ${agentRun} shows when the user next selects the thread`;
          }
        }
        // pageapi.NavigationResult, which the page operation of the name gives too.
        const { existing = false } = JSON.parse(out.resultJson) as { existing?: boolean };
        return { ...said(c, { ...out, message }), resultJson: JSON.stringify({ existing, focused: focus }) };
      },
    },
    {
      // internal/command commands_thread_info.go: a thread's info card, kept with the thread.
      name: "thread.info",
      run: (ctx, a) => {
        const st = L.state();
        let id = a.thread ?? "";
        if (!id) {
          // focused: the current space's focused pane, its active tab's thread.
          if (!fromUser(ctx)) refuse(IMPLICIT);
          const sp = st.spaces.find((x) => x.id === st.current_space);
          if (!sp?.focus) refuse("the current space has no pane", "refused");
          const p = panes(sp.root).find((x) => x.id === sp.focus);
          id = p?.tabs?.find((t) => t.id === p.active)?.thread ?? "";
          if (!id) refuse("the focused tab belongs to no thread: name one");
        } else {
          implicitThread(ctx, a);
          world.lookupThread(id);
        }
        const now = st.threads?.[id]?.info ?? world.threadInfoDefault?.() ?? true;
        const open = a.open !== undefined ? a.open === "true" : !now;
        const out = run({ op: "set_info", thread: id, open }, true, () => `thread ${id}'s info card is ${open ? "shown" : "hidden"}`);
        const parsed = JSON.parse(out.resultJson) as { revision: number };
        return { ...said(ctx, out), resultJson: JSON.stringify({ revision: parsed.revision, threadId: id, open }) };
      },
    },
    {
      name: "thread.space.move",
      run: (c, a) => {
        const ids = [...new Set((a.thread ?? "").split(",").map((x) => x.trim()).filter(Boolean))];
        if (ids.length > 1) {
          const from = new Map(ids.map((t) => [t, spaceOf(L.state(), t)]));
          // Like the daemon given ids (moveThreadsToSpace): one move per thread, in order, past one
          // that fails (eachThread); a ThreadsResult with the last move's revision.
          const sp = resolveSpace(L.state(), a.space ?? "");
          const label = `Moved ${String(ids.length)} threads to “${sp.name}”`;
          let last = { revision: 0, changed: false };
          const { out, res } = eachThread(ids, "moved", (thread) => {
            try {
              const r = L.apply({ op: "move_thread", thread, space: sp.id }, "", fromUser(c) ? {} : { keep_focus: true });
              last = { revision: r.rev, changed: r.changed };
            } catch (err) {
              throw layoutRpcError(err) as Error;
            }
          });
          return withMoveUndo(c, label, from, sp.id, { ...afterCount(out, res, "moved", ` to space ${sp.id} "${sp.name}"`), resultJson: JSON.stringify({ ...res, ...last }) });
        }
        implicitThread(c, a);
        const thread = a.thread ?? "";
        if (!thread) refuse("name a thread");
        world.lookupThread(thread);
        const sp = resolveSpace(L.state(), a.space ?? "");
        const was = new Map([[thread, spaceOf(L.state(), thread)]]);
        const moved = run({ op: "move_thread", thread, space: sp.id }, !fromUser(c), () => `thread ${thread} is in space ${sp.id} ${JSON.stringify(sp.name)}`);
        // SpaceMoveResult: one thread, which it moved, and the layout's revision.
        const { revision, changed } = JSON.parse(moved.resultJson) as { revision: number; changed: boolean };
        const name = world.threadName?.(thread) || thread;
        return withMoveUndo(c, `Moved “${name}” to “${sp.name}”`, was, sp.id, { ...said(c, moved), resultJson: JSON.stringify({ ...oneThread(thread), revision, changed }) });
      },
    },
    {
      name: "composer.open",
      run: (c, a) => {
        const params: Record<string, string> = {};
        for (const k of ["project", "workspace", "like"]) if (a[k]) params[k] = a[k];
        const noProject = a["no-project"] === "true";
        if (noProject && Object.keys(params).length > 0) refuse("a thread in no project has no --project, --workspace or --like");
        // The composer's params hold ids, of what exists (like resolves as an id arg).
        if (params.project && world.projectId) params.project = world.projectId(params.project);
        if (params.workspace && world.workspaceId) params.workspace = world.workspaceId(params.workspace);
        let worktree = a.worktree ?? "";
        if (worktree) {
          for (const other of ["workspace", "like", "no-project"]) if (a[other] && a[other] !== "false") refuse(`a checkout is of one project: not with --${other}`);
          const at = world.checkoutOf?.(worktree, params.project ?? "") ?? { project: params.project ?? "", path: worktree };
          [params.project, worktree] = [at.project, at.path];
        }
        // composerPrimary: where the workspace's thread starts, a member or its folder.
        let primary = "";
        if (a.primary !== undefined) {
          const ref = a.primary.trim();
          if (!ref) refuse('argument "primary": give a project of the workspace, or workspace');
          if (!params.workspace) refuse('argument "primary": a primary needs --workspace: it is where a workspace\'s thread starts');
          primary = world.workspacePrimary?.(params.workspace, ref) ?? ref;
        }
        const text = a.text ?? "";
        const chars = Array.from(text).length; // runes, as the daemon counts them
        if (chars > COMPOSER_TEXT_MOST) refuse(`is ${String(chars)} characters, more than ${String(COMPOSER_TEXT_MOST)}`);
        const op: Op = { op: "new_thread", focus: wantsFocus(c, a) };
        if (a.space) op.space = a.space;
        // composerPlace: as thread.open's place.
        const { beside = "", edge = "", outer = "" } = a;
        const hasIndex = a.index !== undefined && a.index !== "";
        if ((a.pane && (beside || outer)) || (beside && outer)) refuse("give one of --pane, --beside (with --edge) or --outer");
        if (edge && !beside) refuse("--edge goes with --beside; an edge of the whole area is --outer");
        if (hasIndex && !a.pane) refuse("--index goes with --pane");
        if (a.size && !beside && !outer) refuse("--size is that of a new pane: it goes with --beside or --outer");
        if (beside && !edge && !a.size) op.beside = beside;
        else if (beside) {
          op.pane = paneOf(L.state(), beside);
          op.edge = edge || "right";
        } else if (outer) op.edge = outer;
        else if (a.pane) op.pane = resolvePane(L.state(), a.pane).pane.id;
        if (hasIndex) op.index = Number(a.index);
        if (a.size) {
          const f = Number(a.size);
          if (!(f > 0 && f < 1)) refuse(`--size ${JSON.stringify(a.size)}: a number between 0 and 1`);
          op.frac = f;
        }
        // composerFiles: staged as the caller may read them, as the tab's attachments param takes them.
        const files = a.attachments ? a.attachments.split("\n") : [];
        if (files.length > COMPOSER_FILES_MOST) refuse(`are ${String(files.length)} files, more than ${String(COMPOSER_FILES_MOST)}`);
        if (files.length > 0) {
          const staged = files.map((f) => ({ path: world.stageAttachments?.(f, c)[0] ?? f, name: f.slice(f.lastIndexOf("/") + 1) }));
          op.attachments = JSON.stringify(staged);
        }
        // --no-project: no params, which replace the composer's; no target at all: the composer keeps its own.
        if (noProject) op.params = {};
        else if (Object.keys(params).length > 0) op.params = params;
        if (text) op.text = text;
        if (primary) op.primary = primary;
        if (worktree) {
          op.worktree = worktree;
          // The user chose it: a click in a page, or their own window or CLI; never a thread's call.
          if (op.focus === true && (c?.origin === CallOrigin.PAGE || c?.origin === CallOrigin.PLUGIN || byUser(c))) op.worktreeChosen = true;
        }
        const filled = text !== "" || files.length > 0;
        const out = run(op, !op.focus, (r) => `composer ${placed(r)}${worktree ? `, in ${worktree}` : ""}${filled ? ", filled in" : ""}${r.result.collapsed ? " (folded: no room for another open pane)" : ""}`, takesKeyboard(c, op.focus === true));
        // A page's navigation result (pageapi.NavigationResult); the window has the tab from layoutTab.
        const { existing = false } = JSON.parse(out.resultJson) as { existing?: boolean };
        return { ...said(c, out), resultJson: JSON.stringify({ existing, focused: op.focus === true }) };
      },
    },
    {
      name: "composer.draft.start",
      run: (c, a) => said(c, run({ op: "start_draft", tab: a.tab ?? "", ...(a.id ? { draft: a.id } : {}), ...(a.label ? { label: a.label } : {}) }, !fromUser(c), (r) => `draft ${r.result.draft ?? ""}`)),
    },
    {
      name: "composer.draft.label",
      run: (c, a) => said(c, run({ op: "label_draft", draft: a.draft ?? "", label: a.label ?? "" }, !fromUser(c), () => `labeled draft ${a.draft ?? ""}`)),
    },
    {
      name: "composer.draft.clear",
      run: (c, a) => {
        usersDraft(c, "composer.draft.clear", a.draft ?? "");
        return said(c, run({ op: "clear_draft", draft: a.draft ?? "" }, !fromUser(c), () => `cleared draft ${a.draft ?? ""}`));
      },
    },
    {
      name: "composer.draft.discard",
      run: (c, a) => {
        usersDraft(c, "composer.draft.discard", a.draft ?? "");
        return said(c, run({ op: "discard_draft", draft: a.draft ?? "" }, !fromUser(c), () => `discarded draft ${a.draft ?? ""}`));
      },
    },
    {
      name: "composer.draft.open",
      run: (c, a) => said(c, run({ op: "open_draft", draft: a.draft ?? "", focus: wantsFocus(c, a) }, !wantsFocus(c, a), (r) => `draft ${r.result.draft ?? ""} is tab ${r.result.tab ?? ""} in pane ${r.result.pane ?? ""}`, takesKeyboard(c, wantsFocus(c, a)))),
    },
  ];
  return entries;
}

