/**
 * The thread and composer verbs that run layout ops (internal/command commands_thread_open.go,
 * commands_thread_info.go, commands_composer_drafts.go) over the mock's layout (mock/layout.ts).
 * Each runs the op its Go command runs through `MockLayout.apply`, defaulting to the stored focus
 * as the user's call does, and answers Go's `LayoutResult` JSON ({rev, changed, ...result}). The
 * space, pane, tab, view and ui verbs are the layout area's (mock/areas/layout.ts).
 * See docs/notes/shell-11-pane-grid.md.
 */
import { CallOrigin, type UiContext } from "../src/gen/codefoundry/v1/command_pb";
import { verb, type CommandEntry } from "./command";
import { CommandError } from "./errors";
import { callerIsUser, callerUnnamed, fromWindow, givenArg } from "./invoke";
import { afterCount, eachThread, oneThread } from "./areas/lifecycleWords";
import { layoutChange, layoutRpcError, panes, type MockLayout, type Node, type Op, type Space, type State } from "./layout";

interface Out {
  message: string;
  resultJson: string;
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
  /** A thread's project and worktree ("" without one): its own diff's checkout (view.thread-diff). */
  threadCheckout?(id: string): { projectId: string; worktreePath: string };
  /** The setting layout.thread_info: the info card of a thread never toggled (thread.info's toggle). Absent: shown. */
  threadInfoDefault?(): boolean;
}

/** The op's next, when the call gave one. */
export const nextOf = (a: Record<string, string>): { next?: string } => (a.next ? { next: a.next } : {});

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
  // l.apply: the op through the store, keep running it without moving the user's focus
  // (ApplyOptions.KeepFocus), a window's own call marked as one; layoutResult's JSON.
  const run = (c: UiContext | undefined, op: Op, keep: boolean, msg: (r: ReturnType<MockLayout["apply"]>) => string): Out => {
    let out: ReturnType<MockLayout["apply"]>;
    try {
      out = L.apply(op, "", keep ? { keep_focus: true } : {}, fromWindow(c));
    } catch (err) {
      throw layoutRpcError(err) as Error;
    }
    // LayoutResult: rev and changed, then layout.Result's fields embedded, in the struct's order.
    return { message: msg(out), resultJson: goJson(layoutChange(out)) };
  };
  // The thread verbs' own words (internal/command commands_thread_open.go, commands_thread_info.go,
  // commands_composer_drafts.go): Context.FromUser, wantsFocus, implicit, and layoutResult's
  // message (the CLI's only, "(nothing changed)" when the op changed nothing).
  const fromUser = callerIsUser;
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
  // usersDraftOp: a thread does not end the user's draft.
  const usersDraft = (c: UiContext | undefined, name: string, id: string) => {
    const origin = c?.origin ?? CallOrigin.UNSPECIFIED;
    if ((origin === CallOrigin.UNSPECIFIED || origin === CallOrigin.CLI) && !callerUnnamed(c) && !fromUser(c)) refuse(`${name}: draft ${id} is the user's: a thread does not end it (the user can, from its row in the sidebar)`, "unavailable");
  };
  const entries: Entry[] = [
    {
      name: "thread.open",
      run: (c, a) => {
        const id = a.id ?? "";
        if (!id) refuse("name a thread");
        world.lookupThread(id);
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
        const focus = wantsFocus(c, a);
        const op: Op = { op: "open_thread", thread: id, focus };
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
        const out = run(c, op, !focus, (r) => {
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
        });
        // pageapi.ThreadOpenResult, which the page operation of the name gives too.
        const r = JSON.parse(out.resultJson) as { revision: number; changed: boolean; spaceId?: string; paneId?: string; tabId?: string; existing?: boolean; collapsed?: boolean };
        const opened = { existing: !!r.existing, focused: focus, revision: r.revision, changed: r.changed, spaceId: r.spaceId ?? "", paneId: r.paneId ?? "", tabId: r.tabId ?? "", ...(r.collapsed && { collapsed: true }) };
        return { ...said(c, out), resultJson: JSON.stringify(opened) };
      },
    },
    {
      name: "thread.close",
      run: (ctx, a) => {
        implicitThread(ctx, a);
        const id = a.id ?? "";
        if (!id) refuse("name a thread");
        world.lookupThread(id);
        // A close by the user is recorded for tab.reopen; a model's is not.
        const op: Op = { op: "close_thread", thread: id, ...(fromUser(ctx) ? { record: true } : {}), ...nextOf(a) };
        return said(
          ctx,
          run(ctx, op, !fromUser(ctx), (r) => {
            const kept = (r.result.kept ?? []).length;
            return `closed thread ${id}'s tab${kept > 0 ? `; ${plural(kept, "linked tab")} remembered` : ""}${r.result.next ? `; thread ${r.result.next} opened in its place` : ""}`;
          }),
        );
      },
    },
    {
      // internal/command commands_thread_info.go: a thread's info card, kept with the thread.
      name: "thread.info",
      run: (ctx, a) => {
        if (a.open === "true" && a.close === "true") refuse("--open and --close together");
        const st = L.state();
        let id = a.id ?? "";
        if (!id) {
          // focused: the current space's focused pane, its active tab's thread.
          if (!fromUser(ctx)) refuse(IMPLICIT);
          const sp = st.spaces.find((x) => x.id === st.current_space);
          if (!sp?.focus) refuse("the current space has no pane", "unavailable");
          const p = panes(sp.root).find((x) => x.id === sp.focus);
          id = p?.tabs?.find((t) => t.id === p.active)?.thread ?? "";
          if (!id) refuse("the focused tab belongs to no thread: name one");
        } else {
          implicitThread(ctx, a);
          world.lookupThread(id);
        }
        const now = st.threads?.[id]?.info ?? world.threadInfoDefault?.() ?? true;
        const open = a.open === "true" ? true : a.close === "true" ? false : !now;
        const out = run(ctx, { op: "set_info", thread: id, open }, true, () => `thread ${id}'s info card is ${open ? "shown" : "hidden"}`);
        const parsed = JSON.parse(out.resultJson) as { revision: number };
        return { ...said(ctx, out), resultJson: JSON.stringify({ revision: parsed.revision, threadId: id, open }) };
      },
    },
    {
      name: "thread.space.move",
      run: (c, a) => {
        if (a.ids !== undefined) {
          const ids = [...new Set(a.ids.split(",").map((x) => x.trim()).filter(Boolean))];
          if (ids.length === 0) refuse("name at least one thread");
          // Like the daemon given ids (moveThreadsToSpace): one move per thread, in order, past one
          // that fails (eachThread); a ThreadsResult with the last move's revision.
          const sp = resolveSpace(L.state(), a.space ?? "");
          let last = { revision: 0, changed: false };
          const { out, res } = eachThread(ids, "moved", (thread) => {
            try {
              const r = L.apply({ op: "move_thread", thread, space: sp.id }, "", fromUser(c) ? {} : { keep_focus: true }, fromWindow(c));
              last = { revision: r.rev, changed: r.changed };
            } catch (err) {
              throw layoutRpcError(err) as Error;
            }
          });
          return { ...afterCount(out, res, "moved", ` to space ${sp.id} "${sp.name}"`), resultJson: JSON.stringify({ ...res, ...last }) };
        }
        implicitThread(c, a);
        const thread = a.id ?? "";
        if (!thread) refuse("name a thread");
        world.lookupThread(thread);
        const sp = resolveSpace(L.state(), a.space ?? "");
        const moved = run(c, { op: "move_thread", thread, space: sp.id }, !fromUser(c), () => `thread ${thread} is in space ${sp.id} ${JSON.stringify(sp.name)}`);
        // SpaceMoveResult: one thread, which it moved, and the layout's revision.
        const { revision, changed } = JSON.parse(moved.resultJson) as { revision: number; changed: boolean };
        return { ...said(c, moved), resultJson: JSON.stringify({ ...oneThread(thread), revision, changed }) };
      },
    },
    {
      name: "composer.new",
      run: (c, a) => {
        const params: Record<string, string> = {};
        for (const k of ["project", "workspace", "like"]) if (a[k]) params[k] = a[k];
        if (a.beside && a.pane) refuse("--beside is a place of its own: no --pane");
        const focus = wantsFocus(c, a);
        const out = run(
          c,
          { op: "new_thread", ...(a.space ? { space: a.space } : {}), ...(a.pane ? { pane: resolvePane(L.state(), a.pane).pane.id } : {}), ...(a.beside ? { beside: a.beside } : {}), ...(Object.keys(params).length > 0 ? { params } : {}), focus },
          !focus,
          (r) => `composer ${placed(r)}${r.result.collapsed ? " (folded: no room for another open pane)" : ""}`,
        );
        return said(c, out);
      },
    },
    {
      name: "composer.draft.start",
      run: (c, a) => said(c, run(c, { op: "start_draft", tab: a.tab ?? "", ...(a.id ? { draft: a.id } : {}), ...(a.label ? { label: a.label } : {}) }, !fromUser(c), (r) => `draft ${r.result.draft ?? ""}`)),
    },
    {
      name: "composer.draft.label",
      run: (c, a) => said(c, run(c, { op: "label_draft", draft: a.draft ?? "", label: a.label ?? "" }, !fromUser(c), () => `labeled draft ${a.draft ?? ""}`)),
    },
    {
      name: "composer.draft.clear",
      run: (c, a) => {
        usersDraft(c, "composer.draft.clear", a.draft ?? "");
        return said(c, run(c, { op: "clear_draft", draft: a.draft ?? "" }, !fromUser(c), () => `cleared draft ${a.draft ?? ""}`));
      },
    },
    {
      name: "composer.draft.discard",
      run: (c, a) => {
        usersDraft(c, "composer.draft.discard", a.draft ?? "");
        return said(c, run(c, { op: "discard_draft", draft: a.draft ?? "" }, !fromUser(c), () => `discarded draft ${a.draft ?? ""}`));
      },
    },
    {
      name: "composer.draft.open",
      run: (c, a) => said(c, run(c, { op: "open_draft", draft: a.draft ?? "", focus: wantsFocus(c, a) }, !wantsFocus(c, a), (r) => `draft ${r.result.draft ?? ""} is tab ${r.result.tab ?? ""} in pane ${r.result.pane ?? ""}`)),
    },
  ];
  return entries;
}

