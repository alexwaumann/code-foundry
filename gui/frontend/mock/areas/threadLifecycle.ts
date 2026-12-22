/**
 * Thread lifecycle and placement: creating, forking, naming, moving, setup, checkouts, pins, archive, snooze, unread, labels, restart and removal.
 *
 * This area's commands and RPCs, laid over what mock/world.ts and mock/server.ts serve
 * (mock/areas/index.ts). A command is an entry of `commands`; one named like an entry of
 * World.registry replaces it. A service's RPCs are an export named after the service, which
 * replace the server's own methods of that name. The commands are internal/command's
 * commands_thread_*.go; the RPCs internal/api's thread_*.go over the store's rules
 * (lifecycleBackend.ts), so a refusal reads the same from the CLI, a page or the GUI.
 */
import type { ThreadCheckoutList } from "../../src/pagelib/operations";
import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError } from "@connectrpc/connect";
import type { UiContext } from "../../src/gen/codefoundry/v1/command_pb";
import {
  CheckPlacementResponseSchema,
  ListThreadsResponseSchema,
  RemovedThreadSchema,
  SnoozeEventsResponseSchema,
  ThreadCheckoutsResponseSchema,
  ThreadSchema,
  ThreadState,
  ThreadStatus,
  type Thread,
} from "../../src/gen/codefoundry/v1/thread_lifecycle_pb";
import type { ThreadService } from "../../src/gen/codefoundry/v1/thread_pb";
import { verb, type CommandEntry } from "../command";
import { panes as layoutPanes } from "../layout";
import { CommandError, wrapError } from "../errors";
import type { InvokeOut } from "../gitops";
import { blankArg, givenArg, callerThread, goQuote, resolveId } from "../invoke";
import { EFFORTS } from "../thread";
import { retiredUsage } from "../usage";
import { TRANSCRIPT_MISSING_MESSAGE, type MockThread, type World } from "../world";
import type { AreaCommands, AreaService } from "./area";
import * as B from "./lifecycleBackend";
import { readFor } from "../readRegistry";
import { threadRecord } from "../publicRecords";
import { resolveProject } from "./projectRules";
import { checkNotify, notifyCreator } from "./conversation/subscriptions";
import {
  afterCount,
  archiveInterrupts,
  changeCounts,
  createdMessage,
  eachThread,
  oneThread,
  formatCheckouts,
  formatPlacement,
  formatSnoozeTime,
  formatThreadList,
  hiddenWorkingText,
  keptClause,
  listSome,
  midTurn,
  movedMessage,
  notifyLine,
  parseSnoozeUntil,
  parseWakeArgs,
  removedAlongText,
  removedPagesText,
  removedError,
  REMOVE_MANY_WHAT,
  REMOVE_ONE_WHAT,
  result,
  setChangeNote,
  snoozeEventsText,
  SNOOZE_UNTIL_HELP,
  subtreeConfirmText,
  threadDetail,
  threadLabel,
  threadNameOrId,
  type CreateFacts,
  type InvokeResult,
  type ThreadsResult,
} from "./lifecycleWords";
import { PAGES_ROOT } from "../pages";
import { trimSpace } from "../goStrings";

type Args = Record<string, string>;
type Ctx = UiContext | undefined;

// ---- Args and context (internal/command args.go, commands_thread_bulk.go, commands_thread_self.go) ----

const has = (a: Args, name: string) => a[name] !== undefined && a[name] !== "";
const bool = (a: Args, name: string) => a[name] === "true";
const splitList = (s: string | undefined) => (s ?? "").split(",").map((x) => trimSpace(x)).filter(Boolean);
const hasThread = (c: Ctx) => Boolean(c?.activeThreadId);
const view = (c: Ctx) => c?.activeView ?? "";
const hasThreadOrCLI = (c: Ctx) => hasThread(c) || view(c) === "";

/** askingThread: the thread a CLI call runs in; "" for the user. */
function askingThread(c: Ctx): string {
  return view(c) !== "" ? "" : callerThread(c);
}

/** targetThreads. */
function targetThreads(a: Args): string[] {
  const ids = splitList(a.ids);
  if (ids.length > 0) return ids;
  if (a.id) return [a.id];
  throw B.argError('missing required argument "id" (or ids, for several threads)');
}

/** notSelf: from a thread's CLI, an id the caller left to the context is refused. */
function notSelf(c: Ctx, a: Args, doing: string): CommandError | undefined {
  if (view(c) !== "" || givenArg(c, "id") || has(a, "ids") || has(a, "descendants-of") || !has(a, "id")) return undefined;
  const id = a.id ?? "";
  return B.argError(`not ${doing} the thread this runs in (${id}) without --id; pass --id ${id} to mean it`);
}

/** waitsForTurn. */
function waitsForTurn(c: Ctx, s: Thread): boolean {
  return askingThread(c) === s.id && midTurn(s) !== "";
}

/** The Thread as the command's JSON: the record thread.get reads (publicrecord.Thread). */
function json(t: Thread): string {
  return JSON.stringify(threadRecord(t));
}

/** The name of a project for a message (Registry.projectNamer). */
function projectNamer(w: World): (id: string) => string {
  return (id) => w.projects.get(id)?.name || id;
}

/** A store call's error, as the command would see it through the API handler: unchanged (CommandError). */
function msg(w: World, s: MockThread): Thread {
  return B.msgOf(w, s);
}

// ---- thread.new (commands_thread_lifecycle.go) ------------------------------------------

/** What Create was asked, as thread.new builds CreateThreadRequest. */
interface CreateAsk {
  project: string;
  worktree: string;
  workspace: string;
  projects: string[];
  like: string;
  noProject: boolean;
  newBranch: boolean;
  newWorktree?: { base: string; branch: string };
  checkoutMode: boolean;
  createdBy: string;
  brief: string;
  labels: string[];
  budgetUsd?: number;
  notify: boolean;
  notifyGroup: string;
  notifyRepeat: boolean;
  requestId: string;
  backgroundSetup: boolean;
  /** CreateThreadRequest.permission_mode as sent (the RPC only): checked like the store's. */
  permissionMode?: number;
  /** CreateThreadRequest.system_prompt_append (the RPC only): its size checked. */
  systemPromptAppend?: string;
  /** The rest of thread.new's args, as World.newThread reads them. */
  rest: Args;
}

/** noProjectAlone. */
function noProjectAlone(a: Args): CommandError | undefined {
  for (const name of ["project", "worktree", "workspace", "projects", "like", "new-branch", "new-worktree", "base", "base-from-origin", "branch"]) {
    if (has(a, name) && a[name] !== "false") return B.argError(`no-project starts a thread without a project; it does not take ${name}`);
  }
  return undefined;
}

/** parseUSD. */
function parseUsd(s: string): number {
  const raw = trimSpace(s).replace(/^\$/, "");
  const v = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isFinite(v) || v < 0) throw B.argError(`"${s}" is not an amount in USD (5, 5.00, 0.25; 0 for none)`);
  return v;
}

/** checkComposer: --compose names a composer tab of the layout (State.FindTab), before the thread is made. */
function checkComposer(w: World, compose: string): void {
  if (!compose) return;
  const tab = w.layout
    .state()
    .spaces.flatMap((sp) => layoutPanes(sp.root))
    .flatMap((p) => p.tabs ?? [])
    .find((t) => t.id === compose);
  if (tab?.kind !== "compose") throw B.argError(`tab ${compose} is not a composer tab`);
}

/** thread.new's Run up to b.Create: the request, or its refusal. */
function threadNewAsk(w: World, c: Ctx, a: Args): CreateAsk {
  const ask: CreateAsk = {
    project: a.project ?? "",
    worktree: a.worktree ?? "",
    workspace: a.workspace ?? "",
    projects: splitList(a.projects),
    like: a.like ?? "",
    noProject: bool(a, "no-project"),
    newBranch: bool(a, "new-branch"),
    checkoutMode: false,
    createdBy: a["created-by"] ?? "",
    brief: a.brief ?? "",
    labels: splitList(a.labels),
    notify: bool(a, "notify") || has(a, "notify-group"),
    notifyGroup: a["notify-group"] ?? "",
    notifyRepeat: bool(a, "notify-repeat"),
    requestId: a.key ?? "",
    backgroundSetup: bool(a, "background-setup"),
    rest: a,
  };
  let unplaced = false;
  if (ask.noProject) {
    const r = noProjectAlone(a);
    if (r) throw r;
  } else if (!ask.project && !ask.worktree && !ask.workspace && ask.projects.length === 0 && !ask.like) {
    unplaced = true;
  }
  if (unplaced) {
    let placed = false;
    if (!blankArg(c, "created-by")) placed = callerPlacement(w, c, ask);
    if (!placed && blankArg(c, "created-by") && callerThread(c)) throw B.argError("an empty created-by opts out of the thread this runs in, its placement too; name a project, worktree, workspace or like (or no-project)");
    if (!placed) throw B.argError("a worktree, project, or workspace is required (or no-project)");
    if (ask.noProject && noProjectAlone(a)) throw B.argError("the thread this runs in has no project, so the new thread has none either; name a project for a worktree or branch");
  }
  if (ask.notify && !trimSpace(ask.createdBy)) throw B.argError("needs created-by (the thread to wake; the CLI defaults it to $CODE_FOUNDRY_THREAD inside a thread)");
  if (ask.notifyRepeat && !ask.notify) throw B.argError("--notify-repeat only applies with --notify or --notify-group");
  if (a.budget !== undefined) ask.budgetUsd = parseUsd(a.budget);
  const fromOrigin = a["base-from-origin"] ?? "";
  if (fromOrigin && fromOrigin !== "yes" && fromOrigin !== "no") throw B.argError(`must be yes or no, not "${fromOrigin}"`);
  const newBranch = bool(a, "new-worktree") || ask.newBranch;
  if (ask.newBranch && givenArg(c, "new-worktree") && !bool(a, "new-worktree")) throw B.argError("a new branch is made in new worktrees; it does not go with new-worktree=false");
  if (newBranch) ask.newWorktree = { base: a.base ?? "", branch: a.branch ?? "" };
  else if (has(a, "base")) throw B.argError("--base only applies with --new-worktree or --new-branch");
  else if (fromOrigin) throw B.argError("--base-from-origin only applies with --new-worktree or --new-branch");
  else if (has(a, "branch")) throw B.argError("--branch only applies with --new-worktree or --new-branch");
  else if (givenArg(c, "new-worktree")) ask.checkoutMode = true;
  checkComposer(w, a.compose ?? "");
  return ask;
}

/** callerPlacement: from a thread's CLI, where that thread runs. */
function callerPlacement(w: World, c: Ctx, ask: CreateAsk): boolean {
  const caller = callerThread(c);
  if (view(c) !== "" || !caller) return false;
  let t: MockThread;
  try {
    t = w.thread(caller);
  } catch (err) {
    throw wrapError(`the thread this runs in (${caller})`, err);
  }
  if (t.projectIds.length === 0 && !t.projectId && !t.workspaceId) ask.noProject = true;
  else ask.like = caller;
  return true;
}

/** The worktree paths and branches there are now, for what a create made. */
function checkoutFacts(w: World): { paths: Set<string>; branches: Set<string> } {
  const paths = new Set<string>();
  const branches = new Set<string>();
  for (const p of w.projects.values()) {
    for (const wt of p.worktrees) {
      paths.add(wt.path);
      if (wt.branch) branches.add(`${p.id}\0${wt.branch}`);
    }
    for (const b of p.branches ?? []) branches.add(`${p.id}\0${b}`);
  }
  return { paths, branches };
}

/** The other live thread holding path (otherHolder): "name (id)". */
function otherHolder(w: World, id: string, path: string): string {
  for (const t of w.threads.values()) if (t.id !== id && t.archivedAt === null && t.worktreePath === path) return t.name ? `${t.name} (${t.id})` : t.id;
  return "";
}

/** What a create or move did with the primary, from the checkouts before it. */
function placedFacts(w: World, s: MockThread, before: { paths: Set<string>; branches: Set<string> }, dropped: boolean): CreateFacts {
  const inWorktree = s.createdWorktree && s.branch !== "" && s.projectId !== "";
  const made = inWorktree && !before.paths.has(s.worktreePath);
  return {
    madeWorktree: made,
    madeBranch: made && !before.branches.has(`${s.projectId}\0${s.branch}`),
    existingWorktree: inWorktree && !made,
    sharedWith: inWorktree && !made ? otherHolder(w, s.id, s.worktreePath) : "",
    worktreeModeDropped: dropped,
  };
}

/** CreateThreadResponse. */
interface Created {
  s: MockThread;
  reused: boolean;
  hints: string[];
  facts: CreateFacts;
  warnings: string[];
}

/**
 * Create (internal/api thread_lifecycle.go, the store's CreateOnce): checks the request id,
 * brief and labels, places the thread through World.newThread, and stamps what the request
 * carries beside its placement.
 */
async function createThread(w: World, ask: CreateAsk): Promise<Created> {
  const requestId = ask.requestId;
  if (requestId.length > 128) throw B.invalidArgument("a request id has at most 128 characters");
  if (B.hasControl(requestId)) throw B.invalidArgument("a request id has no control characters");
  // Manager.Create's checks before any placement, in its order.
  const model = ask.rest.model ?? "";
  if (model && !/^[A-Za-z0-9][A-Za-z0-9._\-[\]]{0,79}$/.test(model)) throw B.invalidArgument(`model ${goQuote(model)}`);
  const effort = ask.rest.effort ?? "";
  if (effort && !EFFORTS.includes(effort)) throw B.invalidArgument(`effort ${goQuote(effort)} (want one of ${EFFORTS.join(", ")})`);
  if (ask.permissionMode !== undefined && (ask.permissionMode < 0 || ask.permissionMode > 3)) throw B.invalidArgument(`permission mode ${String(ask.permissionMode)}`);
  const name = ask.rest.name ?? "";
  if (trimSpace(name)) B.cleanName(name);
  const brief = B.cleanBrief(ask.brief);
  const labels = B.cleanLabels(ask.labels);
  if (ask.budgetUsd !== undefined && !(Number.isFinite(ask.budgetUsd) && ask.budgetUsd >= 0)) throw B.invalidArgument(`budget ${Number.isNaN(ask.budgetUsd) ? "NaN" : ask.budgetUsd === Infinity ? "+Inf" : ask.budgetUsd === -Infinity ? "-Inf" : String(ask.budgetUsd)}: give 0 (none) or a positive amount in USD`);
  B.cleanSeed(ask.systemPromptAppend ?? "", [], "");
  const by = trimSpace(ask.createdBy);
  if (by && !w.threads.has(by)) throw B.invalidArgument(`created by ${by}: no such thread`);
  if (ask.notify) checkNotify(w, ask.notify, ask.notifyGroup, by);
  if (ask.noProject && (ask.project || ask.worktree || ask.newWorktree || ask.workspace || ask.projects.length > 0 || ask.like || ask.newBranch || ask.checkoutMode))
    throw B.invalidArgument("no_project excludes a project, projects, worktree, new worktree, like and workspace");
  if (ask.newWorktree && ask.checkoutMode) throw B.invalidArgument("checkout mode excludes a new worktree or branch");
  const placed = ask.noProject || trimSpace(ask.like) || ask.project || ask.worktree || trimSpace(ask.workspace) || ask.projects.some((x) => trimSpace(x.split(":")[0] ?? ""));
  if (!placed && ask.newBranch && !by) throw B.invalidArgument("new branch needs like (or a creating thread with a project) to branch from");
  if (!placed && !by) throw B.invalidArgument(ask.newWorktree ? "a project is required for a new worktree" : "a project, a worktree path, a workspace or no project is required");
  if (ask.worktree && !ask.worktree.startsWith("/")) throw B.invalidArgument(`worktree path "${ask.worktree}" must be absolute`);
  const st = B.areaState(w);
  const key = `${by}\0${requestId}`;
  if (requestId) {
    const prior = st.requests.get(key);
    const t = prior && Date.now() - prior.at < 24 * 3600_000 ? w.threads.get(prior.id) : undefined;
    if (t) return { s: t, reused: true, hints: [], facts: noFacts(), warnings: [] };
  }
  const placementArgs = new Set(["project", "worktree", "workspace", "projects", "like", "no-project", "new-worktree", "new-branch", "base", "branch", "created-by"]);
  const args: Args = Object.fromEntries(Object.entries(ask.rest).filter(([k]) => !placementArgs.has(k)));
  if (by) args["created-by"] = by;
  // cleanName(name, optional): the name as the thread keeps it.
  if (args.name !== undefined) args.name = trimSpace(args.name);
  const projectOfPath = (path: string) => [...w.projects.values()].find((p) => p.worktrees.some((x) => x.path === path) || p.path === path)?.id ?? "";
  if (ask.noProject) {
    args["no-project"] = "true";
  } else if (trimSpace(ask.like)) {
    const src = w.threads.get(trimSpace(ask.like));
    if (!src) throw B.invalidArgument(`like: thread ${ask.like} not found`);
    const set = w.projectIdsOf(src);
    if (ask.checkoutMode || ask.newWorktree) {
      // Like with a mode of its own: the source's set, primary and workspace, placed as asked.
      args.projects = set.join(",");
      args.project = ask.project || (src.projectId === "" && src.workspaceId ? "workspace" : src.projectId);
      if (src.workspaceId) args.workspace = src.workspaceId;
      if (ask.newWorktree) {
        args["new-worktree"] = "true";
        if (ask.newWorktree.branch) args.branch = ask.newWorktree.branch;
        if (ask.newWorktree.base) args.base = ask.newWorktree.base;
      }
    } else {
      args.like = ask.like;
      if (ask.project) args.project = ask.project;
    }
  } else {
    // projectByRef: ResolveProject's own refusal under the ref, else not registered.
    const projectId = (ref: string) => {
      try {
        return resolveProject(w.projects.values(), ref).id;
      } catch (err) {
        if (err instanceof CommandError && err.kind === "invalid") throw B.invalidArgument(`project ${goQuote(ref)}: ${err.message}`);
        throw B.notFound(`project ${ref} is not registered`);
      }
    };
    if (trimSpace(ask.workspace)) {
      const ws = w.workspaces.get(ask.workspace) ?? [...w.workspaces.values()].find((x) => x.name.toLowerCase() === ask.workspace.toLowerCase());
      if (!ws) throw B.notFound(`workspace: not found: no workspace "${ask.workspace}" (code-foundry workspace list)`);
      args.workspace = ws.id;
    }
    if (ask.projects.length > 0) {
      // placeRequest: each "<ref>[:<base>]", its base checked before the ref resolves; a project listed twice is refused.
      const seen: string[] = [];
      const items: string[] = [];
      for (const item of ask.projects) {
        const at = item.indexOf(":");
        const ref = trimSpace(at < 0 ? item : item.slice(0, at));
        const base = at < 0 ? "" : trimSpace(item.slice(at + 1));
        if (!ref) continue;
        if (base) w.checkBaseRef(base);
        const id = projectId(ref);
        if (seen.includes(id)) throw B.invalidArgument(`project ${ref} is listed twice`);
        seen.push(id);
        items.push(base ? `${id}:${base}` : id);
      }
      args.projects = items.join(",");
    }
    const project = ask.project === "workspace" ? "workspace" : ask.project ? projectId(ask.project) : ask.worktree ? projectOfPath(ask.worktree) : "";
    if (ask.worktree && !project) throw B.precondition(`${ask.worktree} is not a worktree of a registered project (register it first)`);
    if (project) args.project = project;
    if (ask.worktree) args.worktree = ask.worktree;
    if (ask.newWorktree) {
      const ids = ask.projects.length > 0 ? ask.projects : project ? [project] : [];
      const listed = ids.map((id) => w.projects.get(id) ?? [...w.projects.values()].find((x) => x.name === id));
      const git = listed.some((p) => p?.git !== false);
      // planWorktrees: new worktrees asked for in projects without git are refused (only a copied thread's worktree mode is dropped).
      if (!git && ids.length > 0) {
        const plain = listed.find((p) => p?.id === project) ?? listed[0];
        throw B.precondition(`${plain?.name ?? ""} is not a git repository; threads run in its current checkout`);
      }
      args["new-worktree"] = "true";
      if (ask.newWorktree.branch) args.branch = ask.newWorktree.branch;
      if (ask.newWorktree.base) args.base = ask.newWorktree.base;
    }
  }
  const before = checkoutFacts(w);
  // Create's own fields are on the record it commits, in its first event.
  const out = await w.newThread(undefined, args, { brief, labels, ...(ask.budgetUsd !== undefined ? { budgetUsd: ask.budgetUsd } : {}) });
  const id = (JSON.parse(out.resultJson) as { id: string }).id;
  const s = w.thread(id);
  // A worktree-mode thread records its branch, as the store's placement does.
  if (s.createdWorktree && !s.branch && s.projectId) {
    s.branch = w.projects.get(s.projectId)?.worktrees.find((x) => x.path === s.worktreePath)?.branch ?? "";
    if (s.branch) w.publishThread(s);
  }
  if (requestId) st.requests.set(key, { id: s.id, at: Date.now() });
  // The creator's wake (setup_run.go): a subscription to the new thread, kept with its other wakes.
  if (ask.notify) notifyCreator(w, by, s.id, ask.notifyGroup, ask.notifyRepeat);
  const facts = ask.backgroundSetup ? noFacts() : placedFacts(w, s, before, false);
  const hints = !ask.backgroundSetup || s.worktreePath !== "" ? w.hintsFor(s) : [];
  return { s, reused: false, hints, facts, warnings: [] };
}

function noFacts(): CreateFacts {
  return { madeWorktree: false, madeBranch: false, existingWorktree: false, sharedWith: "", worktreeModeDropped: false };
}

/** sentFrom: the new thread's tab takes the composer's place; a failure is a warning. */
function sentFrom(w: World, c: Ctx, compose: string, id: string): string {
  if (!compose) return "";
  const focus = view(c) !== "";
  try {
    w.layout.apply({ op: "open_thread", thread: id, compose, focus });
    return "";
  } catch (err) {
    try {
      w.layout.apply({ op: "open_thread", thread: id, focus });
      return "";
    } catch {
      return `its tab could not take the composer's place: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
}

/** focusCreated. */
function focusCreated(w: World, a: Args, s: MockThread): void {
  if (a.focus === "false" || s.createdBy) return;
  w.focusThread(s.id);
}

/** ThreadCreated: thread.new's --json. */
const createdJson = (t: Thread, reused: boolean) => JSON.stringify({ thread: threadRecord(t), reused });

/** thread.new's and thread.new-like's reply; its --json is the thread, as thread.new-like's. */
function createdReply(w: World, c: Ctx, a: Args, ask: Pick<CreateAsk, "backgroundSetup" | "noProject" | "like" | "notify" | "createdBy" | "notifyRepeat">, r: Created): InvokeResult {
  const t = msg(w, r.s);
  focusCreated(w, a, r.s);
  let message = createdMessage({ backgroundSetup: ask.backgroundSetup, noProject: ask.noProject, likeThreadId: ask.like }, t, r.facts, projectNamer(w));
  const warnings = [...r.hints];
  const failed = sentFrom(w, c, a.compose ?? "", t.id);
  if (failed) warnings.push(`thread ${t.id} was made, but ${failed}`);
  if (ask.notify) message += `; ${notifyLine(ask.createdBy, ask.notifyRepeat)}`;
  return result(message, json(t), warnings);
}

// ---- Confirmations --------------------------------------------------------------------------

/** archiveOneConfirm. */
function archiveOneConfirm(w: World, c: Ctx, s: Thread): string {
  const parts: string[] = [];
  const { why, ends } = archiveInterrupts(s);
  if (why && !waitsForTurn(c, s)) parts.push(`${why}; archiving ${ends}.`);
  const kids = B.hiddenWorking(w, [s.id]);
  if (kids.length > 0) parts.push(hiddenWorkingText(kids.length));
  return parts.length === 0 ? "" : `Archive thread ${threadNameOrId(s)}? ${parts.join(" ")}`;
}

/** archiveManyConfirm. */
function archiveManyConfirm(w: World, c: Ctx, ids: string[], a: Args): string {
  if (has(a, "archived") && !bool(a, "archived")) return "";
  const byId = (id: string) => {
    const t = w.threads.get(id);
    return t ? msg(w, t) : undefined;
  };
  if (ids.length === 1) {
    const s = byId(ids[0] ?? "");
    return s ? archiveOneConfirm(w, c, s) : "";
  }
  const busy: string[] = [];
  for (const id of ids) {
    const s = byId(id);
    if (!s) continue;
    const { why } = archiveInterrupts(s);
    if (why && !waitsForTurn(c, s)) busy.push(`${threadNameOrId(s)} (${why})`);
  }
  let out = "";
  if (busy.length === 1) out = `Archive ${String(ids.length)} threads? 1 of them is busy: ${busy[0] ?? ""}. Archiving ends its turn or stops its background work.`;
  else if (busy.length > 1) out = `Archive ${String(ids.length)} threads? ${String(busy.length)} of them are busy: ${listSome(busy)}. Archiving ends their turns and stops their background work.`;
  const kids = B.hiddenWorking(w, ids);
  if (kids.length > 0) out = `${out || `Archive ${String(ids.length)} threads?`} ${hiddenWorkingText(kids.length)}`;
  return out;
}

/** subtreeTargets. */
function subtreeTargets(w: World, root: string, archived: boolean, includeRoot: boolean): { targets: Thread[]; rootName: string } {
  const listed = B.list(w, { includeArchived: true, descendantsOf: root });
  let rootName = root;
  const targets: Thread[] = [];
  for (const { s, depth } of listed.threads) {
    const t = create(ThreadSchema, { ...w.threadMsg(s), ...(depth !== undefined ? { depth } : {}) });
    if (t.id === root) {
      rootName = threadNameOrId(t);
      if (!includeRoot) continue;
    }
    if ((t.archivedAt !== undefined) !== archived) targets.push(t);
  }
  return { targets, rootName };
}

const archiveTarget = (a: Args) => !has(a, "archived") || bool(a, "archived");

/** archiveConfirm. */
function archiveConfirm(w: World, c: Ctx, a: Args): string {
  if (has(a, "descendants-of")) {
    if (has(a, "ids") || !archiveTarget(a)) return "";
    const { targets, rootName } = subtreeTargets(w, a["descendants-of"] ?? "", true, bool(a, "include-root"));
    return targets.length === 0 ? "" : subtreeConfirmText(targets, rootName, bool(a, "include-root"));
  }
  let ids: string[];
  try {
    ids = targetThreads(a);
  } catch {
    return "";
  }
  if (has(a, "ids")) return archiveManyConfirm(w, c, ids, a);
  const t = w.threads.get(ids[0] ?? "");
  if (!t) return "";
  const s = msg(w, t);
  return archiveTarget(a) ? archiveOneConfirm(w, c, s) : "";
}

/** removeConfirm. */
function removeConfirm(w: World, a: Args): string {
  let ids: string[];
  try {
    ids = targetThreads(a);
  } catch {
    return "";
  }
  const made = ids.some((id) => {
    const t = w.threads.get(id);
    return t !== undefined && t.createdWorktree && t.branch !== "";
  });
  const names = ids.map((id) => {
    const t = w.threads.get(id);
    return t ? t.name || t.id : id;
  });
  let ask: string;
  if (ids.length === 1) {
    ask = `Remove thread ${names[0] ?? ""}? ${REMOVE_ONE_WHAT}`;
    if (made) ask += " Its clean worktrees are removed; branches stay.";
  } else {
    ask = `Remove ${String(ids.length)} threads? ${REMOVE_MANY_WHAT}: ${listSome(names)}.`;
    if (made) ask += " Their clean worktrees are removed; branches stay.";
  }
  const seen = new Set(ids);
  let hidden = 0;
  let working = 0;
  for (const id of ids) {
    for (const k of w.archiveCascade(id)) {
      if (seen.has(k.id)) continue;
      seen.add(k.id);
      hidden++;
      if (midTurn(msg(w, k)) !== "") working++;
    }
  }
  const pages = [...seen].flatMap((id) => w.files?.filesUnder(`${PAGES_ROOT}/${id}`) ?? []).filter((p) => /\.html?$/i.test(p));
  return [ask, removedPagesText(pages.map((p) => p.slice(p.lastIndexOf("/") + 1))), removedAlongText(hidden, working)].filter(Boolean).join(" ");
}

/** threadRestartConfirm. */
function restartConfirm(w: World, a: Args): string {
  const t = w.threads.get(a.id ?? "");
  if (!t) return "";
  const s = msg(w, t);
  const q = `Restart Claude for ${threadNameOrId(s)}? The conversation continues`;
  if (midTurn(s) !== "") return `${q}; the current turn is interrupted.`;
  const { why, ends } = archiveInterrupts(s);
  return why ? `${q}, but ${why}; restarting ${ends}.` : "";
}

/** thread.project.remove's: a member checkout with uncommitted work. */
function projectRemoveConfirm(w: World, a: Args): string {
  const t = w.threads.get(a.id ?? "");
  if (!t) return "";
  const c = w.dirtyMember(t, a.project ?? "");
  if (!c) return "";
  const st = w.projects.get(c.projectId)?.worktrees.find((x) => x.path === c.path)?.status;
  const counts = st ? changeCounts({ staged: st.staged, modified: st.modified, untracked: st.untracked, conflicted: st.conflicted }) : "uncommitted changes";
  return `${c.projectName}'s checkout at ${c.path} has uncommitted work: ${counts}.\n\nIt stays on disk with the work, but this thread no longer sees it. Remove ${c.projectName} from the thread?`;
}

// ---- Bulk put-aways ----------------------------------------------------------------------------

/** withNext: the window's put-away goes first, so the next thread takes the tab's place. */
function putAwayFirst(w: World, id: string, next: string, kind: "close" | "snooze"): void {
  if (next && w.threads.has(id)) w.putAwayFirst(id, next, kind);
}

/** archiveThreads. */
function archiveThreads(w: World, c: Ctx, ids: string[], a: Args): InvokeResult {
  const archived = archiveTarget(a);
  const later: string[] = [];
  const next = a.next ?? "";
  const { out, res } = eachThread(ids, archived ? "archived" : "unarchived", (id) => {
    if (archived) putAwayFirst(w, id, next, "close");
    if (B.archive(w, id, archived, askingThread(c)).deferred) later.push(id);
  });
  if (later.length === 0) return out;
  const r: ThreadsResult = { ...res, deferred: later };
  return { ...out, message: `${out.message}\n${later.join(", ")}: when this turn ends`, resultJson: JSON.stringify(r) };
}

/** What snooze asks, parsed as snoozeRequest does. */
interface SnoozeReq {
  ask: B.SnoozeAsk;
}

/** snoozeRequest and snoozeEvent. */
function snoozeRequest(a: Args, now: Date): SnoozeReq {
  const unsnooze = bool(a, "clear");
  const save = bool(a, "save");
  const hasUntil = a.until !== undefined;
  const pr = trimSpace(a["until-pr"] ?? "");
  const plugin = trimSpace(a["until-plugin"] ?? "");
  let wake: Record<string, string> | undefined;
  try {
    wake = parseWakeArgs(a.arg ?? "");
  } catch (err) {
    throw B.argError((err as Error).message);
  }
  const argCount = Object.keys(wake ?? {}).length;
  let event: B.SnoozeAsk["event"];
  if (pr && plugin) throw B.argError("give until-pr or until-plugin, not both");
  if (has(a, "on") && !pr) throw B.argError("on goes with until-pr");
  if (argCount > 0 && !plugin) throw B.argError("arg goes with until-plugin");
  if (pr) event = { pullRequest: pr, condition: a.on ?? "", plugin: "", args: {} };
  else if (plugin) event = { pullRequest: "", condition: "", plugin, args: wake ?? {} };
  if (event) {
    if (unsnooze || save || hasUntil) throw B.argError("give one of until, save, clear, until-pr or until-plugin");
    return { ask: { event } };
  }
  if (unsnooze && save) throw B.argError("give save or clear, not both");
  if (unsnooze && hasUntil) throw B.argError("give until or clear, not both");
  if (save && hasUntil) throw B.argError("give until or save, not both");
  if (unsnooze) return { ask: {} };
  if (save) return { ask: { save: true } };
  if (!hasUntil) throw B.argError(`give until (${SNOOZE_UNTIL_HELP}), save, until-pr, until-plugin or clear`);
  try {
    return { ask: { until: parseSnoozeUntil(a.until ?? "", now) } };
  } catch (err) {
    throw B.argError((err as Error).message);
  }
}

/** The single-thread snooze's reply. */
function snoozeReply(s: Thread, now: Date): InvokeResult {
  const one = oneThread(s.id);
  if (s.snoozeEvent) return result(`snoozed thread ${threadLabel(s)} until ${s.snoozeEvent.waitingFor}`, one);
  if (s.savedAt) return result(`saved thread ${threadLabel(s)} for later`, one);
  if (s.snoozedUntil) return result(`snoozed thread ${threadLabel(s)} until ${formatSnoozeTime(timestampDate(s.snoozedUntil), now)}`, one);
  return result(`unsnoozed thread ${threadLabel(s)}`, one);
}

/** thread.snooze's Run. */
function runSnooze(w: World, c: Ctx, a: Args): InvokeResult {
  const now = new Date();
  const ids = targetThreads(a);
  const { ask } = snoozeRequest(a, now);
  const next = a.next ?? "";
  const putting = ask.until !== undefined || ask.save === true || ask.event !== undefined;
  if (has(a, "ids")) {
    const order = next ? w.focusedLast(ids, next) : ids;
    const [vb, tail] = ask.save ? ["saved", " for later"] : ask.until ? ["snoozed", ` until ${formatSnoozeTime(ask.until, now)}`] : ask.event ? ["snoozed", " until the event"] : ["unsnoozed", ""];
    const { out, res } = eachThread(order, vb, (id) => {
      if (putting) putAwayFirst(w, id, next, "snooze");
      B.snooze(w, id, ask, askingThread(c));
    });
    return afterCount(out, res, vb, tail);
  }
  const id = ids[0] ?? "";
  if (putting) putAwayFirst(w, id, next, "snooze");
  return snoozeReply(msg(w, B.snooze(w, id, ask, askingThread(c))), now);
}

// ---- thread.list, thread.get ---------------------------------------------------------------------

export const LIST_STATUSES: Record<string, ThreadStatus> = { busy: ThreadStatus.BUSY, idle: ThreadStatus.IDLE, attention: ThreadStatus.NEEDS_ATTENTION, error: ThreadStatus.ERROR };
export const LIST_STATES: Record<string, ThreadState> = { starting: ThreadState.STARTING, connected: ThreadState.CONNECTED, closing: ThreadState.CLOSING, disconnected: ThreadState.DISCONNECTED };

/** pluginOwner. */
export function pluginOwner(name: string): string {
  name = trimSpace(name);
  return name === "" ? "" : name === "*" ? "plugin:" : `plugin:${name}`;
}

/** ListThreadsResponse for a filter: the threads (depth for a subtree), tombstones, totals, the retired ledger with all. */
function listResponse(w: World, f: Parameters<typeof B.list>[1], caller: string): MessageInitShape<typeof ListThreadsResponseSchema> {
  const listed = B.list(w, f);
  const threads = listed.threads.map(({ s, depth }) => ({ ...w.threadMsg(s), ...(depth !== undefined ? { depth } : {}), ...(caller && s.id === caller ? { isCaller: true } : {}) }));
  const out: MessageInitShape<typeof ListThreadsResponseSchema> = { threads, removed: listed.removed };
  if (f.all) out.retiredUsage = retiredUsage(w.retired);
  if (listed.subtree) {
    const cost = threads.reduce((n, t) => n + (t.costUsd ?? 0), 0);
    out.totals = { threads: threads.length, costUsd: cost };
  }
  return out;
}

/** thread.list. */
async function runList(w: World, c: Ctx, a: Args): Promise<InvokeResult> {
  const limit = Number(a.limit ?? "50");
  if (limit < 1) throw B.argError(`limit must be 1 or more, not ${String(limit)}`);
  let by = trimSpace(a["created-by"] ?? "");
  if (by && by !== "user") by = resolveId("thread", by, [...w.threads.keys()]);
  const f = {
    all: bool(a, "all"),
    includeArchived: bool(a, "archived"),
    includeRemoved: bool(a, "all"),
    status: LIST_STATUSES[a.status ?? ""] ?? ThreadStatus.UNSPECIFIED,
    state: LIST_STATES[a.state ?? ""] ?? ThreadState.UNSPECIFIED,
    project: trimSpace(a.project ?? ""),
    workspace: trimSpace(a.workspace ?? ""),
    labels: splitList(a.label),
    limit,
    owner: pluginOwner(a.plugin ?? ""),
    descendantsOf: a["descendants-of"] ?? "",
    includeResident: bool(a, "resident"),
    createdBy: by,
  };
  // The read chooses the threads (readArgs: a flag goes when given or true); the daemon's
  // list adds only the removed ones, which the read has no argument for.
  const given = (name: string) => has(a, name) || bool(a, name);
  const read = await readFor(w, "thread.list", {
    ...(has(a, "ids") ? { ids: splitList(a.ids) } : {}),
    ...Object.fromEntries((["all", "archived", "only-archived", "snoozed", "pinned", "sidebar", "resident"] as const)
      .filter(given).map((name) => [name.replace(/-(.)/g, (_m, ch: string) => ch.toUpperCase()), bool(a, name)])),
    ...Object.fromEntries((["status", "state", "project", "workspace", "label", "descendants-of", "plugin"] as const)
      .filter((name) => has(a, name)).map((name) => [name.replace(/-(.)/g, (_m, ch: string) => ch.toUpperCase()), a[name] ?? ""])),
    ...(by ? { createdBy: by } : {}),
    limit,
  }, callerThread(c)) as { items: { id: string }[] };
  const res = create(ListThreadsResponseSchema, listResponse(w, { ...f, all: true, includeArchived: false, status: ThreadStatus.UNSPECIFIED, state: ThreadState.UNSPECIFIED,
    project: "", workspace: "", labels: [], limit: 0, owner: "", includeResident: false, createdBy: "" }, callerThread(c)));
  const byId = new Map(res.threads.map((t) => [t.id, t]));
  const threads = read.items.flatMap(({ id }) => byId.get(id) ?? []);
  const names = new Map<string, string>([...w.threads.values()].map((t) => [t.id, t.name]));
  const projects = [...w.projects.values()].map((p) => ({ id: p.id, name: p.name, worktrees: p.worktrees.map((x) => ({ path: x.path, branch: x.branch })) }));
  const workspaces = Object.fromEntries([...w.workspaces.values()].map((x) => [x.id, x.name]));
  const text = formatThreadList(threads, res.removed, projects, workspaces, names, { owner: f.owner, all: f.all, includeArchived: f.includeArchived, descendantsOf: f.descendantsOf, limit }, new Date());
  return result(text, read);
}

/** The removed thread a lookup error carries, if any. */
function removedOf(err: unknown) {
  return err instanceof CommandError && err.detail?.removed ? create(RemovedThreadSchema, err.detail.removed) : undefined;
}

/** thread.get. */
function runGet(w: World, a: Args): InvokeResult {
  let t: Thread;
  try {
    t = create(ThreadSchema, B.getThread(w, a.id ?? "", true));
  } catch (err) {
    const r = removedOf(err);
    if (r) throw removedError(r, "");
    throw err;
  }
  const names = new Map<string, string>([[t.id, t.name]]);
  if (t.createdBy && t.createdBy !== t.id) {
    const by = w.threads.get(t.createdBy);
    if (by) names.set(by.id, by.name);
  }
  return result(threadDetail(t, names), json(t));
}

// ---- Commands -----------------------------------------------------------------------------------

/** A command's run that awaits nothing, as an InvokeOut. */
const out = (r: InvokeResult): Promise<InvokeOut> => Promise.resolve(r);

export const commands: AreaCommands = (w) => {
  const entries: CommandEntry[] = [
    verb("thread.new", {
      when: (c) => Boolean(c?.activeProjectId || c?.activeWorktreePath) || view(c) === "" || view(c) === "compose",
      run: async (c, a) => {
        const ask = threadNewAsk(w, c, a);
        const r = await createThread(w, ask);
        if (r.reused) return result(`thread ${threadLabel(msg(w, r.s))} in ${r.s.worktreePath} was created earlier for request id ${ask.requestId}; nothing new started`, createdJson(msg(w, r.s), true));
        const made = createdReply(w, c, a, ask, r);
        return { ...made, resultJson: createdJson(msg(w, r.s), false) };
      },
    }),
    verb("thread.new-like", {
      when: (c) => hasThread(c) && (view(c) === "" || Boolean(c?.activeProjectId || c?.activeWorkspaceId)),
      run: async (c, a) => {
        checkComposer(w, a.compose ?? "");
        const ask: CreateAsk = {
          project: a.project ?? "",
          worktree: "",
          workspace: "",
          projects: [],
          like: a.id ?? "",
          noProject: false,
          newBranch: false,
          checkoutMode: false,
          createdBy: "",
          brief: "",
          labels: [],
          notify: false,
          notifyGroup: "",
          notifyRepeat: false,
          requestId: "",
          backgroundSetup: bool(a, "background-setup"),
          rest: Object.fromEntries(Object.entries(a).filter(([k]) => k !== "id" && k !== "project")),
        };
        return createdReply(w, c, a, ask, await createThread(w, ask));
      },
    }),
    verb("thread.focus", {
      when: hasThread,
      run: (_c, a) => {
        const id = a.id ?? "";
        if (!w.threads.has(id)) throw B.notFound(`no thread ${id}`);
        const archived = w.threads.get(id)?.archivedAt !== null;
        const r = w.layout.apply({ op: "open_thread", thread: id, focus: true, ...(archived ? { archived: true } : {}) });
        const n = w.focusThread(id, true);
        const tab = `thread ${id} has the focus as tab ${r.result.tab ?? ""} in pane ${r.result.pane ?? ""} of space ${r.result.space ?? ""}; `;
        return out(result(tab + (n === 0 ? "no app window is open" : `windows=${String(n)}`), JSON.stringify({ windows: n, receivers: n })));
      },
    }),
    verb("thread.rename", {
      when: hasThread,
      run: (_c, a) => {
        const s = msg(w, B.rename(w, a.id ?? "", a.name ?? ""));
        return out(result(`renamed thread ${threadLabel(s)}`));
      },
    }),
    verb("thread.regenerate-name", {
      when: hasThread,
      run: async (_c, a) => {
        const s = msg(w, await B.regenerateName(w, a.id ?? ""));
        return result(`renamed thread ${threadLabel(s)}`, json(s));
      },
    }),
    verb("thread.fork", {
      when: hasThread,
      run: (_c, a) => {
        const f = B.fork(w, a.id ?? "", a.name ?? "", a.at ?? "");
        focusCreated(w, a, f);
        const t = msg(w, f);
        return out(result(`forked ${a.id ?? ""} into ${threadLabel(t)}`, json(t)));
      },
    }),
    verb("thread.remove", {
      when: hasThreadOrCLI,
      confirmIf: (c, a) => {
        try {
          targetThreads(a);
        } catch {
          return false;
        }
        return notSelf(c, a, "removing") === undefined;
      },
      confirm: (_c, a) => removeConfirm(w, a),
      run: (c, a) => {
        const refused = notSelf(c, a, "removing");
        if (refused) throw refused;
        const ids = targetThreads(a);
        const next = a.next ?? "";
        if (has(a, "ids")) {
          return out(eachThread(next ? w.focusedLast(ids, next) : ids, "removed", (id) => {
            putAwayFirst(w, id, next, "close");
            B.remove(w, id);
          }).out);
        }
        const id = ids[0] ?? "";
        putAwayFirst(w, id, next, "close");
        B.remove(w, id);
        return out(result(`removed thread ${id}`, oneThread(id)));
      },
    }),
    verb("thread.archive", {
      when: hasThreadOrCLI,
      confirmIf: (c, a) => notSelf(c, a, "archiving") === undefined && archiveConfirm(w, c, a) !== "",
      confirm: (c, a) => archiveConfirm(w, c, a),
      run: (c, a) => {
        const refused = notSelf(c, a, "archiving");
        if (refused) throw refused;
        if (has(a, "descendants-of")) {
          if (has(a, "ids")) throw B.argError("give ids or descendants-of, not both");
          const archived = archiveTarget(a);
          const { targets, rootName } = subtreeTargets(w, a["descendants-of"] ?? "", archived, bool(a, "include-root"));
          if (targets.length === 0) return out(result(`no threads under ${rootName} ${archived ? "to archive" : "to unarchive"}`, { done: [], failed: [], deferred: [] }));
          return out(archiveThreads(w, c, targets.map((t) => t.id), a));
        }
        if (bool(a, "include-root")) throw B.argError("include-root goes with descendants-of");
        let ids = targetThreads(a);
        const next = a.next ?? "";
        if (has(a, "ids")) {
          if (next) ids = w.focusedLast(ids, next);
          return out(archiveThreads(w, c, ids, a));
        }
        const id = ids[0] ?? "";
        const archived = archiveTarget(a);
        if (archived) putAwayFirst(w, id, next, "close");
        const r = B.archive(w, id, archived, askingThread(c));
        const s = msg(w, r.s);
        if (r.deferred) return out(result(`will archive thread ${threadLabel(s)} when this turn ends`, { done: [s.id], failed: [], deferred: [s.id] }));
        return out(result(`${s.archivedAt ? "archived" : "unarchived"} thread ${threadLabel(s)}`, oneThread(s.id)));
      },
    }),
    verb("thread.snooze", {
      when: hasThreadOrCLI,
      run: (c, a) => out(runSnooze(w, c, a)),
    }),
    verb("thread.snooze.default", {
      when: hasThread,
      run: (c, a) => {
        const to = a.to ?? "";
        const as: Args = { id: a.id ?? "", ...(to === "save" ? { save: "true" } : { until: to }) };
        return out(runSnooze(w, c, as));
      },
    }),
    verb("thread.snooze.clear", {
      when: (c) => {
        if (!hasThread(c)) return false;
        if (view(c) === "") return true;
        const t = w.threads.get(c?.activeThreadId ?? "");
        return t !== undefined && t.status === ThreadStatus.NEEDS_ATTENTION && t.statusReason === "snooze ended";
      },
      run: (_c, a) => {
        const { s, cleared } = B.clearSnoozeEnded(w, a.id ?? "");
        const t = msg(w, s);
        const body = JSON.stringify({ thread: threadRecord(t), cleared });
        return out(result(cleared ? `cleared snooze ended on thread ${threadLabel(t)}` : `thread ${threadLabel(t)} was not woken from a snooze; nothing to clear`, body));
      },
    }),
    verb("thread.snooze.events", {
      run: async (_c, a) => {
        const m = create(SnoozeEventsResponseSchema, B.snoozeEvents(w, a.id ?? ""));
        return result(snoozeEventsText(m), await readFor(w, "thread.snooze-events", { id: a.id ?? "" }));
      },
    }),
    verb("thread.unread", {
      when: hasThreadOrCLI,
      run: (_c, a) => {
        const ids = targetThreads(a);
        if (has(a, "ids")) {
          const { out: o, res } = eachThread(ids, "marked", (id) => B.markUnread(w, id));
          return out(afterCount(o, res, "marked", " unread"));
        }
        const s = msg(w, B.markUnread(w, ids[0] ?? ""));
        return out(result(`marked thread ${threadLabel(s)} unread`, oneThread(s.id)));
      },
    }),
    verb("thread.pin", {
      when: hasThread,
      run: (c, a) => {
        const s = msg(w, B.pin(w, a.id ?? "", !has(a, "pinned") || bool(a, "pinned"), askingThread(c)));
        return out(result(`${s.pinned ? "pinned" : "unpinned"} thread ${threadLabel(s)}`));
      },
    }),
    verb("thread.shell.stop", {
      when: hasThread,
      run: (_c, a) => {
        const s = msg(w, B.stopShell(w, a.id ?? "", a.task ?? ""));
        return out(result(`stopping background shell ${a.task ?? ""} of thread ${threadLabel(s)}`, json(s)));
      },
    }),
    verb("thread.setup.retry", {
      when: hasThread,
      callDetail: () => "It runs the actions set to run when a thread's worktree is made.",
      run: (c, a) => {
        const s = msg(w, B.retrySetup(w, a.id ?? "", askingThread(c)));
        return out(result(`trying the setup of thread ${threadLabel(s)} again; thread wait follows it`, json(s)));
      },
    }),
    verb("thread.setup.cancel", {
      when: hasThread,
      run: (_c, a) => {
        const { s, kept } = B.cancelSetup(w, a.id ?? "");
        const t = msg(w, s);
        return out(result(`canceled the setup of thread ${threadLabel(t)}${keptClause(kept)}`, JSON.stringify({ thread: threadRecord(t), keptWorktrees: kept })));
      },
    }),
    verb("thread.setup.discard", {
      when: hasThread,
      run: (_c, a) => {
        const id = a.id ?? "";
        const { json: body, queued } = B.discardSetup(w, id);
        type Sent = { text: string; composerText?: string; attachments?: string[] };
        const d = JSON.parse(body) as { draftJson?: string; error?: string; first?: Sent; queued?: Sent[]; keptWorktrees?: string[] };
        let m = `discarded thread ${id}`;
        if (queued > 0) m += `, with ${String(queued)} queued ${queued === 1 ? "message" : "messages"} behind its first`;
        // commands_thread_setup.go setupDiscarded: lists are never left out.
        const sent = (q: Sent) => ({ text: q.text, ...(q.composerText ? { composerText: q.composerText } : {}), attachments: q.attachments ?? [] });
        const json = { ...(d.draftJson ? { draftJson: d.draftJson } : {}), ...(d.error ? { error: d.error } : {}), ...(d.first ? { first: sent(d.first) } : {}),
          queued: (d.queued ?? []).map(sent), keptWorktrees: d.keptWorktrees ?? [] };
        return out(result(m + keptClause(d.keptWorktrees ?? []), json));
      },
    }),
    verb("thread.run-in", {
      when: (c) => {
        if (!hasThread(c)) return false;
        if (view(c) === "") return true;
        const t = w.threads.get(c?.activeThreadId ?? "");
        return t !== undefined && w.projectIdsOf(t).length + (t.workspaceId ? 1 : 0) > 1;
      },
      run: (_c, a) => {
        if (!a.project && !a.worktree) throw B.argError("name the checkout: a project or a checkout path");
        const s = msg(w, B.runIn(w, a.id ?? "", a.project ?? "", a.worktree ?? ""));
        return out(result(s.pendingWorktreePath ? `thread ${threadLabel(s)} moves to ${s.pendingWorktreePath} once it is idle` : `thread ${threadLabel(s)} runs in ${s.worktreePath}`, json(s)));
      },
    }),
    verb("thread.move", {
      when: hasThread,
      run: async (c, a) => {
        const r = await moveThread(w, c, a);
        return result(r.message, json(r.t), r.hints);
      },
    }),
    verb("thread.project.add", {
      when: hasThread,
      run: (_c, a) => {
        const before = w.thread(a.id ?? "");
        const ws = before.workspaceId ? `${w.workspaces.get(before.workspaceId)?.name ?? before.workspaceId} (${before.workspaceId})` : "";
        const s = msg(w, B.addProject(w, a.id ?? "", a.project ?? ""));
        return out(result(`added ${a.project ?? ""} to thread ${threadLabel(s)} (${s.projectIds.length === 1 ? "1 project" : `${String(s.projectIds.length)} projects`})${setChangeNote(ws, s)}`, json(s)));
      },
    }),
    verb("thread.project.remove", {
      when: hasThread,
      confirmIf: (_c, a) => projectRemoveConfirm(w, a) !== "",
      confirm: (_c, a) => projectRemoveConfirm(w, a),
      run: (_c, a) => {
        const before = w.thread(a.id ?? "");
        const ws = before.workspaceId ? `${w.workspaces.get(before.workspaceId)?.name ?? before.workspaceId} (${before.workspaceId})` : "";
        const s = msg(w, B.removeProject(w, a.id ?? "", a.project ?? ""));
        return out(result(`removed ${a.project ?? ""} from thread ${threadLabel(s)} (${s.projectIds.length === 1 ? "1 project" : `${String(s.projectIds.length)} projects`}); its checkout stays on disk${setChangeNote(ws, s)}`, json(s)));
      },
    }),
    verb("thread.workspace", {
      when: hasThread,
      run: (_c, a) => {
        const s = msg(w, B.setWorkspace(w, a.id ?? "", a.workspace ?? ""));
        const what = s.workspaceId ? `now references workspace ${s.workspaceId}` : "references no workspace";
        return out(result(`thread ${threadLabel(s)} ${what}; it applies from the thread's next start`, json(s)));
      },
    }),
    verb("thread.restart", {
      when: hasThread,
      confirmIf: (_c, a) => restartConfirm(w, a) !== "",
      confirm: (_c, a) => restartConfirm(w, a),
      run: (_c, a) => {
        const { s, restarted } = B.restart(w, a.id ?? "");
        const t = msg(w, s);
        const m = restarted ? `restarting Claude for thread ${threadLabel(t)}; the conversation continues` : `Claude is not running for thread ${threadLabel(t)}; its next message starts it with the current environment`;
        return out(result(m, JSON.stringify({ thread: threadRecord(t), restarted })));
      },
    }),
    verb("thread.get", { when: hasThread, run: (_c, a) => out(runGet(w, a)) }),
    verb("thread.label", {
      when: hasThread,
      run: (_c, a) => {
        const s = msg(w, B.label(w, a.id ?? "", splitList(a.add), splitList(a.remove), bool(a, "clear")));
        return out(result(`labels of thread ${threadLabel(s)}: ${s.labels.length === 0 ? "none" : s.labels.join(", ")}`, json(s)));
      },
    }),
    verb("thread.checkouts", {
      run: async (c, a) => {
        // No id and no cwd: the active thread (the palette's, or a thread's own CLI).
        let id = trimSpace(a.id ?? "") || (a.cwd ? "" : (c?.activeThreadId ?? ""));
        // Which thread holds cwd; what it has is shown from the one read below.
        if (!id) id = create(ThreadCheckoutsResponseSchema, B.checkouts(w, "", a.cwd ?? "")).thread?.id ?? "";
        const list = (await readFor(w, "thread.checkouts", { id })) as ThreadCheckoutList;
        return result(formatCheckouts(id, list, a.cwd ?? ""), list);
      },
    }),
    verb("thread.placement.check", {
      run: async (_c, a) => {
        const m = create(CheckPlacementResponseSchema, B.checkPlacement(w, splitList(a.projects), a.branch ?? "", a.mode === "checkout"));
        return result(formatPlacement(m), await readFor(w, "thread.placement", { projects: splitList(a.projects), branch: a.branch ?? "", checkout: a.mode === "checkout" }));
      },
    }),
    verb("thread.reseed", {
      when: hasThread,
      run: (_c, a) => {
        for (const line of (a["add-dir"] ?? "").split("\n")) {
          const d = trimSpace(line);
          if (d && !d.startsWith("/") && !d.startsWith("~")) throw B.argError(`path "${d}" must be absolute`);
        }
        B.cleanSeed(a["system-prompt"] ?? "", [], a.prefix ?? "");
        const { stopped, t } = B.reseed(w, a.id ?? "", a.prefix ?? "");
        let m = `reseeded thread ${threadLabel(t)} (epoch ${String(t.epoch)}); `;
        if (stopped) m += "stopped Claude; the next message starts the new session";
        else if (t.reseedPending) m += "Claude stops when its turn ends; the next message starts the new session";
        else m += "the next message starts the new session";
        return out(result(m, JSON.stringify({ thread: threadRecord(t), stopped })));
      },
    }),
    verb("thread.list", { run: (c, a) => runList(w, c, a) }),
  ];
  return entries;
};

// ---- thread.move (commands_thread_move.go over the store's Move) ----------------------------------

/** CheckMove (move.go), before Move resolves where to. */
function checkMove(w: World, s: MockThread): void {
  const r = B.setupRefusal(s, "moved");
  if (r) throw r;
  if (s.projectId || s.workspaceId || w.projectIdsOf(s).length > 0) throw B.precondition(`thread ${s.id} already has a project; only a thread without one can be moved`);
  if (s.archivedAt !== null) throw B.precondition(`thread ${s.id} is archived; unarchive it first`);
  if (s.resident) throw B.precondition(`thread ${s.id} is the resident ${s.resident} thread; it cannot be moved`);
  if (s.transcriptMissing) throw B.precondition(`thread ${s.id} cannot be moved: ${TRANSCRIPT_MISSING_MESSAGE}`);
  if (s.pendingMove) throw B.precondition(`thread ${s.id} is already moving`);
}

/** claimMove's refusals (move.go), once the target resolved. */
function refuseMove(s: MockThread): void {
  if (s.state === ThreadState.CLOSING) throw B.precondition(`thread ${s.id} is stopping; try again in a moment`);
  if (B.reserved(s)) throw B.precondition(`thread ${s.id} is starting; try again in a moment`);
}

/** World.moveThread's refusals with the store's prefix. */
function storeWords(err: unknown): unknown {
  if (err instanceof CommandError && err.kind === "unavailable" && !err.message.startsWith("failed precondition: ") && !/^Claude did not move/.test(err.message)) {
    return new CommandError("unavailable", `failed precondition: ${err.message}`);
  }
  return err;
}

/** The store's Move: World.moveThread with the store's refusals and the facts of the placement. */
async function storeMove(w: World, req: { id: string; project: string; workspace: string; worktree: string; newWorktree?: { base: string; branch: string }; checkoutMode: boolean }): Promise<{ s: MockThread; facts: CreateFacts; hints: string[]; message: string }> {
  if (!trimSpace(req.project) && !trimSpace(req.workspace) && !req.worktree) throw B.invalidArgument("a project or a workspace to move the thread to is required");
  if (req.newWorktree && req.checkoutMode) throw B.invalidArgument("a new worktree and the project's folder exclude each other");
  const s = w.thread(req.id);
  checkMove(w, s);
  if (req.project && !req.workspace && !w.projects.has(req.project) && ![...w.projects.values()].some((p) => p.name === req.project)) throw B.notFound(`project ${req.project} is not registered`);
  if (req.workspace && !w.workspaces.has(req.workspace) && ![...w.workspaces.values()].some((x) => x.name.toLowerCase() === req.workspace.toLowerCase())) throw B.notFound(`workspace: not found: no workspace "${req.workspace}" (code-foundry workspace list)`);
  refuseMove(s);
  const args: Args = {};
  if (req.project) args.project = req.project;
  if (req.workspace) args.workspace = req.workspace;
  if (req.worktree) args.worktree = req.worktree;
  if (req.newWorktree) {
    args["new-worktree"] = "true";
    if (req.newWorktree.base) args.base = req.newWorktree.base;
    if (req.newWorktree.branch) args.branch = req.newWorktree.branch;
  } else if (req.checkoutMode) {
    args["new-worktree"] = "false";
  }
  const before = checkoutFacts(w);
  let o: InvokeOut;
  try {
    o = await w.moveThread(s, args);
  } catch (err) {
    throw storeWords(err);
  }
  const moved = w.thread(req.id);
  if (moved.pendingMove) return { s: moved, facts: noFacts(), hints: [], message: o.message };
  return { s: moved, facts: placedFacts(w, moved, before, false), hints: w.hintsFor(moved), message: "" };
}

/** thread.move's Run: moveRequest, the project-then-workspace retry, movedMessage. */
async function moveThread(w: World, _c: Ctx, a: Args): Promise<{ t: Thread; message: string; hints: string[] }> {
  const req = { id: a.id ?? "", project: a.project ?? "", workspace: a.workspace ?? "", worktree: a.worktree ?? "", checkoutMode: false, newWorktree: undefined as { base: string; branch: string } | undefined };
  const to = trimSpace(a.to ?? "");
  if (to) {
    if (req.project) throw B.argError("give the project once: as the positional place or as project");
    req.project = to;
  }
  if (!req.project && !req.workspace && !req.worktree) throw B.argError("name the project or workspace to move the thread to");
  if (bool(a, "new-worktree")) req.newWorktree = { base: a.base ?? "", branch: a.branch ?? "" };
  else if (has(a, "base")) throw B.argError("--base only applies with --new-worktree");
  else if (has(a, "branch")) throw B.argError("--branch only applies with --new-worktree");
  else if (givenArg(_c, "new-worktree")) req.checkoutMode = true;
  let r: Awaited<ReturnType<typeof storeMove>>;
  try {
    r = await storeMove(w, req);
  } catch (err) {
    const nf = err instanceof CommandError && err.kind === "notfound" && !err.message.includes("thread");
    if (!nf || req.workspace || !to) throw err;
    try {
      r = await storeMove(w, { ...req, project: "", workspace: to });
    } catch (again) {
      if (again instanceof CommandError && again.kind === "notfound" && !again.message.includes("thread")) throw B.notFound(`no project or workspace "${to}" (code-foundry project list, workspace list)`);
      throw again;
    }
  }
  const t = msg(w, r.s);
  return { t, message: r.message || movedMessage(t, r.facts, projectNamer(w)), hints: r.hints };
}

// ---- ThreadService (internal/api thread_*.go) ---------------------------------------------------------

/** threadError: a store error as its Connect error, a removed thread with its detail. */
function rpcError(err: unknown): ConnectError {
  if (err instanceof ConnectError) return err;
  if (err instanceof CommandError) {
    const code = { unavailable: Code.FailedPrecondition, invalid: Code.InvalidArgument, notfound: Code.NotFound }[err.kind];
    if (err.detail?.removed) return new ConnectError(err.message, code, undefined, [{ desc: RemovedThreadSchema, value: err.detail.removed }]);
    return new ConnectError(err.message, code);
  }
  return ConnectError.from(err);
}

/** An RPC body under threadError. */
async function guard<T>(f: () => T | Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (err) {
    throw rpcError(err);
  }
}

export const threadService: AreaService<typeof ThreadService> = (w) => ({
  create: (req) =>
    guard(async () => {
      const ask: CreateAsk = {
        project: req.projectId,
        worktree: req.worktreePath,
        workspace: req.workspaceId,
        projects: [...req.projectIds],
        like: req.likeThreadId,
        noProject: req.noProject,
        newBranch: req.newBranch,
        checkoutMode: req.checkoutMode,
        createdBy: req.createdBy,
        brief: req.brief,
        labels: [...req.labels],
        ...(req.budgetUsd !== 0 ? { budgetUsd: req.budgetUsd } : {}),
        notify: req.notify || req.notifyGroup !== "",
        notifyGroup: req.notifyGroup,
        notifyRepeat: req.notifyRepeat,
        requestId: req.requestId,
        backgroundSetup: req.backgroundSetup,
        permissionMode: req.permissionMode,
        systemPromptAppend: req.systemPromptAppend,
        rest: {
          ...(["", "supervised", "accept-edits", "auto"][req.permissionMode] ? { permission: ["", "supervised", "accept-edits", "auto"][req.permissionMode] } : {}),
          ...(req.model ? { model: req.model } : {}),
          ...(req.effort ? { effort: req.effort } : {}),
          ...(req.name ? { name: req.name } : {}),
          ...(req.initialPrompt ? { prompt: req.initialPrompt } : {}),
          ...(req.composerPrompt ? { "composer-prompt": req.composerPrompt } : {}),
          ...(req.attachments.length > 0 ? { attachments: req.attachments.join(",") } : {}),
          ...(req.backgroundSetup ? { "background-setup": "true" } : {}),
          ...(req.draftJson ? { "draft-json": req.draftJson } : {}),
          ...(req.newWorktree?.baseFromOrigin !== undefined ? { "base-from-origin": req.newWorktree.baseFromOrigin ? "yes" : "no" } : {}),
          focus: "false",
        },
      };
      if (req.newWorktree || req.newBranch) ask.newWorktree = { base: req.newWorktree?.baseRef ?? "", branch: req.newWorktree?.branch ?? "" };
      const r = await createThread(w, ask);
      return {
        thread: w.threadMsg(r.s),
        reused: r.reused,
        hints: r.hints,
        madeWorktree: r.facts.madeWorktree,
        madeBranch: r.facts.madeBranch,
        existingWorktree: r.facts.existingWorktree,
        sharedWith: r.facts.sharedWith,
        worktreeModeDropped: r.facts.worktreeModeDropped,
      };
    }),
  fork: (req) => guard(() => ({ thread: w.threadMsg(B.fork(w, req.id, req.name, req.at)) })),
  list: (req) => guard(() => (req.filter ? listResponse(w, req.filter, "") : { threads: [...w.threads.values()].map((s) => w.threadMsg(s)), retiredUsage: retiredUsage(w.retired) })),
  get: (req) => guard(() => ({ thread: B.getThread(w, req.id, req.withDetail) })),
  rename: (req) => guard(() => ({ thread: w.threadMsg(B.rename(w, req.id, req.name)) })),
  regenerateName: (req) => guard(async () => ({ thread: w.threadMsg(await B.regenerateName(w, req.id)) })),
  pin: (req) => guard(() => ({ thread: w.threadMsg(B.pin(w, req.id, req.pinned, req.byThreadId)) })),
  archive: (req) =>
    guard(() => {
      const r = B.archive(w, req.id, req.archived, req.byThreadId);
      return { thread: w.threadMsg(r.s), deferred: r.deferred };
    }),
  snooze: (req) =>
    guard(() => {
      if (req.save && req.until) throw new ConnectError("give until or save, not both", Code.InvalidArgument);
      const ev = req.event;
      const ask: B.SnoozeAsk = ev ? { event: { pullRequest: ev.pullRequest, condition: ev.condition, plugin: ev.plugin, args: { ...ev.args } } } : req.save ? { save: true } : req.until ? { until: timestampDate(req.until) } : {};
      return { thread: w.threadMsg(B.snooze(w, req.id, ask, req.byThreadId)) };
    }),
  clearSnoozeEnded: (req) =>
    guard(() => {
      const r = B.clearSnoozeEnded(w, req.id);
      return { thread: w.threadMsg(r.s), cleared: r.cleared };
    }),
  snoozeEvents: (req) => guard(() => B.snoozeEvents(w, req.id)),
  markUnread: (req) => guard(() => ({ thread: w.threadMsg(B.markUnread(w, req.id)) })),
  remove: (req) =>
    guard(() => {
      B.remove(w, req.id);
      return {};
    }),
  runIn: (req) => guard(() => ({ thread: w.threadMsg(B.runIn(w, req.id, req.projectId, req.worktreePath)) })),
  retrySetup: (req) => guard(() => ({ thread: w.threadMsg(B.retrySetup(w, req.id, "")) })),
  cancelSetup: (req) =>
    guard(() => {
      const r = B.cancelSetup(w, req.id);
      return { thread: w.threadMsg(r.s), keptWorktrees: r.kept };
    }),
  discardSetup: (req) =>
    guard(() => {
      const d = JSON.parse(B.discardSetup(w, req.id).json) as { draftJson?: string; error?: string; first?: { text: string; composerText?: string; attachments?: string[] }; queued?: { text: string; composerText?: string; attachments?: string[] }[]; keptWorktrees?: string[] };
      return { draftJson: d.draftJson ?? "", error: d.error ?? "", ...(d.first ? { first: d.first } : {}), queued: d.queued ?? [], keptWorktrees: d.keptWorktrees ?? [] };
    }),
  addProject: (req) => guard(() => ({ thread: w.threadMsg(B.addProject(w, req.id, req.project)) })),
  removeProject: (req) => guard(() => ({ thread: w.threadMsg(B.removeProject(w, req.id, req.project)) })),
  setWorkspace: (req) => guard(() => ({ thread: w.threadMsg(B.setWorkspace(w, req.id, req.workspace)) })),
  checkouts: (req) => guard(() => B.checkouts(w, req.id, req.cwd)),
  checkPlacement: (req) => guard(() => B.checkPlacement(w, req.projectIds, req.branch, req.checkoutMode)),
  label: (req) => guard(() => ({ thread: w.threadMsg(B.label(w, req.id, req.add, req.remove, req.clear)) })),
  reseed: (req) =>
    guard(() => {
      B.cleanSeed(req.systemPromptAppend, req.addDirs, req.prefix);
      const r = B.reseed(w, req.id, req.prefix);
      return { thread: r.t, stopped: r.stopped };
    }),
  restart: (req) =>
    guard(() => {
      const r = B.restart(w, req.id);
      return { thread: w.threadMsg(r.s), restarted: r.restarted };
    }),
  pullRequestOwner: (req) => guard(() => ({ ownerThreadId: B.pullRequestOwner(w, req.id, req.repoSlugs, req.number) })),
  stopShell: (req) => guard(() => ({ thread: w.threadMsg(B.stopShell(w, req.threadId, req.taskId)) })),
  move: (req) =>
    guard(async () => {
      const r = await storeMove(w, {
        id: req.id,
        project: req.projectId,
        workspace: req.workspaceId,
        worktree: req.worktreePath,
        checkoutMode: req.checkoutMode,
        ...(req.newWorktree ? { newWorktree: { base: req.newWorktree.baseRef, branch: req.newWorktree.branch } } : {}),
      });
      return { thread: w.threadMsg(r.s), ...r.facts, hints: r.hints };
    }),
});
