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
import { wakePR } from "./wakePR";
import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import { CallOrigin, type UiContext } from "../../src/gen/codefoundry/v1/command_pb";
import { askerOf, dropChat, keepChat, recordFor } from "../emberChatKept";
import {
  ListThreadsResponseSchema,
  RemovedThreadSchema,
  SnoozeEventsResponseSchema,
  ThreadSchema,
  ThreadSetupPhase,
  ThreadState,
  ThreadStatus,
  type Thread,
} from "../../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { newThreadAsk } from "../asksThread";
import { verb, type CommandEntry } from "../command";
import { appDialog } from "../appDialogs";
import { panes as layoutPanes } from "../layout";
import { CommandError, wrapError } from "../errors";
import type { InvokeOut } from "../gitops";
import { blankArg, givenArg, callerThread, goQuote, resolveId } from "../invoke";
import { EFFORTS } from "../thread";
import { retiredUsage } from "../usage";
import { SNOOZE_DEFAULTS, TRANSCRIPT_MISSING_MESSAGE, type MockThread, type World } from "../world";
import type { AreaCommands } from "./area";
import * as B from "./lifecycleBackend";
import { threadNamed, threadShot, withThreadUndo } from "./threadUndo";
import { archiveShot, withArchiveUndo } from "./threadArchiveUndo";
import { pinLabel, remindedShot, snoozeLabel, withRemindedUndo } from "./threadSnoozeUndo";
import { showsToast } from "../undoCaller";
import { readFor } from "../readRegistry";
import { snoozeChoices, threadRecord } from "../publicRecords";
import { cutList, formatThreadReports } from "./conversation/metadata";
import { resolveProject } from "./projectRules";
import { checkNotify, notifyCreator } from "./conversation/subscriptions";
import {
  afterCount,
  archiveInterrupts,
  createdMessage,
  eachThread,
  oneThread,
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
  deletedFilesText,
  ofThemWorking,
  quoted,
  removedError,
  REMOVE_WHAT,
  result,
  setChangeNote,
  snoozeEventsText,
  subtreeConfirmText,
  threadDetail,
  threadLabel,
  threadsCount,
  threadNameOrId,
  type CreateFacts,
  type InvokeResult,
  type ThreadsResult,
} from "./lifecycleWords";
import { trimSpace } from "../goStrings";
import { othersAsked } from "../othersAsked";

type Args = Record<string, string>;
type Ctx = UiContext | undefined;

// ---- Args and context (internal/command args.go, commands_thread_bulk.go, commands_thread_self.go) ----

const has = (a: Args, name: string) => a[name] !== undefined && a[name] !== "";
const bool = (a: Args, name: string) => a[name] === "true";
// A repeated flag comes one a line (command.ArgSpec.Repeatable).
const splitList = (s: string | undefined) => (s ?? "").split(/[,\n]/).map((x) => trimSpace(x)).filter(Boolean);
const hasThread = (c: Ctx) => Boolean(c?.activeThreadId);
const view = (c: Ctx) => c?.activeView ?? "";
const hasThreadOrCLI = (c: Ctx) => hasThread(c) || view(c) === "";

/** askingThread: the thread a CLI call runs in; "" for the user. */
function askingThread(c: Ctx): string {
  return view(c) !== "" ? "" : callerThread(c);
}

/** snoozeDialogParams (commands_thread_snooze.go): what a call with ask gives the Snooze dialog, which asks for a date and a time. */
function snoozeDialogParams(c: Ctx, a: Args): Record<string, string> {
  const ids = targetThreads(c, a);
  for (const name of ["snoozed", "save", "repo", "number", "until", "plugin", "arg"]) {
    if (givenArg(c, name)) throw new CommandError("invalid", `argument "${name}": the Snooze dialog asks for a date and a time: give ${name} without ask`);
  }
  const params: Record<string, string> = { thread: ids.join(",") };
  if (givenArg(c, "at")) params.at = String(parseSnoozeUntil(a.at ?? "", new Date()).getTime());
  return params;
}

/** targetThreads: the threads a call names, at least one; a page names one. */
function targetThreads(c: Ctx, a: Args): string[] {
  const ids = splitList(a.thread);
  if (ids.length === 0) throw B.argError("name at least one thread");
  if (ids.length > 1 && (c?.origin === CallOrigin.PAGE || c?.origin === CallOrigin.PLUGIN)) throw B.argError("a page names one thread");
  return ids;
}

/** commands_thread_bulk.go maxLineage: no thread starts threads that deep, so rows in a circle end there. */
const MAX_LINEAGE = 64;

/** startedBy (commands_thread_bulk.go): thread above started thread id, or a thread above it did. */
function startedBy(w: World, above: string, id: string): boolean {
  for (let i = 0; i < MAX_LINEAGE; i++) {
    const by = w.threads.get(id)?.createdBy ?? "";
    if (by === "") return false;
    if (by === above) return true;
    id = by;
  }
  return false;
}

/** setupEnded: a setup that failed or was canceled, which thread.restart runs again. */
const setupEnded = (t: MockThread) => t.setup?.phase === ThreadSetupPhase.FAILED || t.setup?.phase === ThreadSetupPhase.CANCELLED;

/** notSelf: from a thread's CLI, a thread the caller left to the context is refused. */
function notSelf(c: Ctx, a: Args, doing: string): CommandError | undefined {
  if (view(c) !== "" || givenArg(c, "thread") || has(a, "descendants-of") || !has(a, "thread")) return undefined;
  const id = a.thread ?? "";
  return B.argError(`not ${doing} the thread this runs in (${id}) without --thread; pass --thread ${id} to mean it`);
}

/** waitsForTurn. */
function waitsForTurn(c: Ctx, s: Thread): boolean {
  return askingThread(c) === s.id && midTurn(s) !== "";
}

/** The Thread as the command's JSON: the record thread.list reads (publicrecord.Thread). */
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

/** What Create was asked, as thread.new builds CreateThreadParams. */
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
  /** CreateThreadParams.PermissionMode as sent: checked like the store's. */
  permissionMode?: number;
  /** CreateThreadParams.SystemPromptAppend: its size checked. */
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

/** CreateThreadResult. */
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

/** thread.new's reply, with --like too; its --json is the thread (ThreadCreated). */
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
    if (givenArg(c, "thread") || !archiveTarget(a)) return "";
    const { targets, rootName } = subtreeTargets(w, a["descendants-of"] ?? "", true, bool(a, "include-root"));
    return targets.length === 0 ? "" : subtreeConfirmText(targets, rootName, bool(a, "include-root"));
  }
  let ids: string[];
  try {
    ids = targetThreads(c, a);
  } catch {
    return "";
  }
  if (ids.length > 1) return archiveManyConfirm(w, c, ids, a);
  const t = w.threads.get(ids[0] ?? "");
  if (!t) return "";
  const s = msg(w, t);
  return archiveTarget(a) ? archiveOneConfirm(w, c, s) : "";
}

/** removeConfirm: the question and the text under it. whole names every thread and file, for a card, which lists only some of them otherwise. */
function removeConfirm(w: World, c: Ctx, a: Args, whole = false): [string, string] {
  let ids: string[];
  try {
    ids = targetThreads(c, a);
  } catch {
    return ["", ""];
  }
  const made = ids.some((id) => {
    const t = w.threads.get(id);
    return t !== undefined && t.createdWorktree && t.branch !== "";
  });
  // A name in quotes, an id as it is.
  const nameOf = (id: string) => {
    const t = w.threads.get(id);
    return t?.name ? quoted(t.name) : id;
  };
  const list = whole ? (items: readonly string[]) => items.join(", ") : listSome;
  const names = ids.map(nameOf);
  const { along, working } = removedAlong(w, ids);
  let question: string;
  let ask = "";
  if (ids.length === 1 && along.length === 0) [question, ask] = [`Remove ${names[0] ?? ""}?`, REMOVE_WHAT];
  else if (ids.length === 1) question = `Remove ${names[0] ?? ""} and ${threadsCount(along.length)} below it?`;
  else if (along.length > 0) [question, ask] = [`Remove ${String(ids.length)} threads and ${threadsCount(along.length)} below them?`, `${list(names)}. `];
  else [question, ask] = [`Remove ${String(ids.length)} threads?`, `${list(names)}. `];
  if (ids.length > 1 || along.length > 0) {
    ask += "Their conversations and terminals are deleted. This cannot be undone.";
    if (whole && along.length > 0) ask += ` Below: ${list(along.map(nameOf))}.`;
    if (working > 0) ask += ` ${ofThemWorking(working)}`;
  }
  if (made) ask += " Clean worktrees that Code Foundry made are removed; the branches stay.";
  const files = deletedFilesText(w.artifacts.deletedWith([...ids, ...along]), list);
  if (files) ask += ` ${files}`;
  if (along.length > 0) ask += "\n\nTo keep one, fork it first.";
  return [question, ask];
}

/** removedAlong: the hidden threads below ids that go with them, each once and not among ids, and how many of those work. */
function removedAlong(w: World, ids: readonly string[]): { along: string[]; working: number } {
  const seen = new Set(ids);
  const along: string[] = [];
  let working = 0;
  for (const id of ids) {
    for (const k of w.archiveCascade(id)) {
      if (seen.has(k.id)) continue;
      seen.add(k.id);
      along.push(k.id);
      if (midTurn(msg(w, k)) !== "") working++;
    }
  }
  return { along, working };
}

/** removeLabel: "Remove thread", or "Remove 9 threads" for all that go. */
function removeLabel(w: World, c: Ctx, a: Args): string {
  let ids: string[];
  try {
    ids = targetThreads(c, a);
  } catch {
    return "Remove thread";
  }
  const n = ids.length + removedAlong(w, ids).along.length;
  return n > 1 ? `Remove ${String(n)} threads` : "Remove thread";
}

/** threadRestartConfirm. */
function restartConfirm(w: World, a: Args): string {
  const t = w.threads.get(a.thread ?? "");
  if (!t || setupEnded(t)) return "";
  const s = msg(w, t);
  const q = `Restart Claude for ${threadNameOrId(s)}? The conversation continues`;
  if (midTurn(s) !== "") return `${q}; the current turn is interrupted.`;
  const { why, ends } = archiveInterrupts(s);
  return why ? `${q}, but ${why}; restarting ${ends}.` : "";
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

/** thread.snooze's until values: thread.SnoozeConditions in the contract's words. */
const SNOOZE_CONDITIONS = ["checks-done", "checks-passed", "checks-failed", "review", "comment", "review-requested", "head-pushed", "merged", "closed"];

/** snoozeUntilMiss: a time given as until, which was the time until 1.0.0 and is the event now. */
function snoozeUntilMiss(v: string): string {
  try {
    parseSnoozeUntil(v, new Date());
  } catch {
    return "";
  }
  return `until is the pull request's event (${SNOOZE_CONDITIONS.join(", ")}); give a time as --at ${v}`;
}

/** snoozeRequest and snoozeEvent: at, or save, or an event; none is at's default, the user's default snooze. */
function snoozeRequest(c: Ctx, a: Args, now: Date): SnoozeReq {
  const save = bool(a, "save");
  const hasAt = givenArg(c, "at");
  const pr = wakePR(a, true);
  const plugin = trimSpace(a.plugin ?? "");
  let wake: Record<string, string> | undefined;
  try {
    wake = parseWakeArgs(a.arg ?? "");
  } catch (err) {
    throw B.argError((err as Error).message);
  }
  const argCount = Object.keys(wake ?? {}).length;
  let event: B.SnoozeAsk["event"];
  if (pr && plugin) throw B.argError("give a pull request (repo and number) or plugin, not both");
  if (has(a, "until") && !pr) throw B.argError("until goes with a pull request (repo and number); give a time as at");
  if (argCount > 0 && !plugin) throw B.argError("arg goes with plugin");
  if (pr) event = { pullRequest: pr, condition: a.until ?? "", plugin: "", args: {} };
  else if (plugin) event = { pullRequest: "", condition: "", plugin, args: wake ?? {} };
  if (event) {
    if (save || hasAt) throw B.argError("give one of at, save, a pull request (repo and number) or plugin");
    return { ask: { event } };
  }
  let at = a.at ?? "";
  // A setting that is no preset: tomorrow.
  if (!hasAt && !(SNOOZE_DEFAULTS as readonly string[]).includes(at)) at = "tomorrow";
  if (save && hasAt) throw B.argError("give at or save, not both");
  if (save || (!hasAt && at === "save")) return { ask: { save: true } };
  try {
    return { ask: { until: parseSnoozeUntil(at, now) } };
  } catch (err) {
    throw B.argError((err as Error).message);
  }
}

/** The single-thread snooze's reply. */
function snoozeReply(s: Thread, now: Date): InvokeResult {
  const one = oneThread(s.id);
  if (s.snoozeEvent) return result(`snoozed thread ${threadLabel(s)} until ${s.snoozeEvent.waitingFor}`, one);
  if (s.savedAt) return result(`saved thread ${threadLabel(s)} for later`, one);
  return result(`snoozed thread ${threadLabel(s)} until ${formatSnoozeTime(s.snoozedUntil ? timestampDate(s.snoozedUntil) : now, now)}`, one);
}

/** thread.snooze's Run. */
function runSnooze(w: World, c: Ctx, a: Args): InvokeResult {
  const now = new Date();
  const ids = targetThreads(c, a);
  if (a.snoozed === "false") return unsnoozeThreads(w, c, ids);
  const { ask } = snoozeRequest(c, a, now);
  const next = a.next ?? "";
  if (ids.length > 1) {
    const order = next ? w.focusedLast(ids, next) : ids;
    const [vb, tail] = ask.save ? ["saved", " for later"] : ask.until ? ["snoozed", ` until ${formatSnoozeTime(ask.until, now)}`] : ["snoozed", " until the event"];
    const { out, res } = eachThread(order, vb, (id) => {
      putAwayFirst(w, id, next, "snooze");
      B.snooze(w, id, ask, askingThread(c));
    });
    return afterCount(out, res, vb, tail);
  }
  const id = ids[0] ?? "";
  putAwayFirst(w, id, next, "snooze");
  return snoozeReply(msg(w, B.snooze(w, id, ask, askingThread(c))), now);
}

/** thread.snooze --snoozed=false, which takes nothing of a snooze. */
function unsnoozeThreads(w: World, c: Ctx, ids: string[]): InvokeResult {
  for (const name of ["at", "save", "repo", "number", "until", "plugin", "arg"]) {
    if (givenArg(c, name)) throw B.argError(`snoozed=false ends a snooze; it takes no ${name}`);
  }
  if (ids.length > 1) return eachThread(ids, "unsnoozed", (id) => unsnooze(w, c, id)).out;
  return unsnooze(w, c, ids[0] ?? "");
}

/** unsnooze: ends what is left of the thread's snooze, and says what that was. */
function unsnooze(w: World, c: Ctx, id: string): InvokeResult {
  const { s, cleared } = B.clearSnoozeEnded(w, id);
  if (cleared) return result(`cleared snooze ended on thread ${threadLabel(msg(w, s))}`, oneThread(s.id));
  const t = msg(w, B.snooze(w, id, {}, askingThread(c)));
  return result(`unsnoozed thread ${threadLabel(t)}`, oneThread(t.id));
}

// ---- thread.list -------------------------------------------------------------------------------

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

/** thread.list's read, as the text needs it. */
interface ListRead {
  items: { id: string; removedAt?: string }[];
  more: boolean;
  total: number;
  depths: number[];
}

/** thread.list (commands_thread_list.go): one read, which the text shows and --json is. */
async function runList(w: World, c: Ctx, a: Args): Promise<InvokeResult> {
  const limit = Number(a.limit ?? "50");
  if (limit < 1) throw B.argError(`limit must be 1 or more, not ${String(limit)}`);
  let by = trimSpace(a["created-by"] ?? "");
  if (by && by !== "user") by = resolveId("thread", by, [...w.threads.keys()]);
  const named = splitList(a.thread), labels = splitList(a.labels);
  // readArgs: a flag goes when given or true.
  const given = (name: string) => has(a, name) || bool(a, name);
  const read = await readFor(w, "thread.list", {
    ...(named.length > 0 ? { thread: named } : {}),
    ...Object.fromEntries((["all", "snoozed", "pinned", "sidebar"] as const)
      .filter(given).map((name) => [name, bool(a, name)])),
    ...Object.fromEntries((["archived", "removed", "resident", "status", "state", "report", "project", "workspace", "descendants-of", "plugin"] as const)
      .filter((name) => has(a, name)).map((name) => [name.replace(/-(.)/g, (_m, ch: string) => ch.toUpperCase()), a[name] ?? ""])),
    ...(labels.length > 0 ? { labels } : {}),
    ...(by ? { createdBy: by } : {}),
    limit,
  }, callerThread(c)).then((v) => dropChat(w, askerOf(c), "thread.list", v)) as ListRead;
  const one = read.items[0];
  if (named.length === 1 && read.items.length === 1 && one && !a.report) return runGet(w, one.id, c, read);
  const tree = (a["descendants-of"] ?? "") !== "";
  if (a.report) return result(formatThreadReports(read, { plugin: !!a.plugin, all: bool(a, "all"), archived: has(a, "archived"), tree }), read);
  // The rest is what the text adds: the names of projects, workspaces and creators.
  const res = create(ListThreadsResponseSchema, listResponse(w, { all: true, includeRemoved: true, descendantsOf: a["descendants-of"] ?? "" }, callerThread(c)));
  const byId = new Map(res.threads.map((t) => [t.id, t]));
  const removedById = new Map(res.removed.map((r) => [r.id, r]));
  const threads = read.items.flatMap(({ id, removedAt }) => (removedAt ? [] : (byId.get(id) ?? [])));
  const removed = read.items.flatMap(({ id, removedAt }) => (removedAt ? (removedById.get(id) ?? []) : []));
  const names = new Map<string, string>([...w.threads.values()].map((t) => [t.id, t.name]));
  const projects = [...w.projects.values()].map((p) => ({ id: p.id, name: p.name, worktrees: p.worktrees.map((x) => ({ path: x.path, branch: x.branch })) }));
  const workspaces = Object.fromEntries([...w.workspaces.values()].map((x) => [x.id, x.name]));
  const shape = { owner: pluginOwner(a.plugin ?? ""), all: bool(a, "all"), includeArchived: has(a, "archived"), descendantsOf: a["descendants-of"] ?? "", cut: cutList(read) };
  return result(formatThreadList(threads, removed, projects, workspaces, names, shape, new Date()), read);
}

/** The removed thread a lookup error carries, if any. */
function removedOf(err: unknown) {
  return err instanceof CommandError && err.detail?.removed ? create(RemovedThreadSchema, err.detail.removed) : undefined;
}

/** thread.list's text of one thread: all that is known of it, and of a removed one what is kept, as not found (threadAlone). */
function runGet(w: World, id: string, c: UiContext | undefined, read: unknown): InvokeResult {
  let t: Thread;
  try {
    t = create(ThreadSchema, recordFor(w, c, B.getThread(w, id, true)));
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
  return result(threadDetail(t, names), read);
}

// ---- Commands -----------------------------------------------------------------------------------

/** A command's run that awaits nothing, as an InvokeOut. */
const out = (r: InvokeResult): Promise<InvokeOut> => Promise.resolve(r);

export const commands: AreaCommands = (w) => {
  appDialog("thread.snooze", { view: "thread.snooze", name: "the Snooze dialog", shows: "thread.list", params: (_w, c, a) => snoozeDialogParams(c, a) });
  appDialog("thread.move", {
    view: "thread.move", name: "the move picker", shows: "thread.list",
    params: (_w, c, a) => {
      const id = a.thread ?? "";
      if (!id) throw B.argError("name the thread whose picker opens");
      for (const name of ["workspace", "worktree", "new-worktree", "base", "branch"]) {
        if (givenArg(c, name)) throw new CommandError("invalid", `argument "${name}": the move picker does not ask for ${name}: give it without ask`);
      }
      const t = w.threads.get(id);
      if (!t) throw B.notFound(`no thread ${id}`);
      const why = noMovePicker(w, t);
      if (why) throw B.precondition(`thread ${threadLabel(msg(w, t))} ${why}, so the app shows no move picker for it`);
      return { thread: id, ...(givenArg(c, "project") && { project: a.project ?? "" }) };
    },
  });
  const entries: CommandEntry[] = [
    verb("thread.new", {
      when: (c) => Boolean(c?.activeProjectId || c?.activeWorktreePath) || view(c) === "" || view(c) === "compose",
      asks: (c, a) => newThreadAsk(w, c, a),
      run: async (c, a) => {
        const ask = threadNewAsk(w, c, a);
        const r = await createThread(w, ask);
        if (r.reused) return result(`thread ${threadLabel(msg(w, r.s))} in ${r.s.worktreePath} was created earlier for request id ${ask.requestId}; nothing new started`, createdJson(msg(w, r.s), true));
        const made = createdReply(w, c, a, ask, r);
        return { ...made, resultJson: createdJson(msg(w, r.s), false) };
      },
    }),
    // thread.rename, or with auto named again by the utility model (commands_thread_rename.go).
    verb("thread.rename", {
      when: hasThread,
      run: async (c, a) => {
        const id = a.thread ?? "";
        const before = threadShot(w, id), of = threadNamed(w, id);
        if (bool(a, "auto")) {
          if (has(a, "name")) throw B.argError("give a name or auto, not both");
          const s = msg(w, await B.regenerateName(w, id));
          return withThreadUndo(w, c, "thread.rename", id, before, `Renamed ${of} by its task`, result(`renamed thread ${threadLabel(s)}`, json(s)));
        }
        if (!has(a, "name")) throw B.argError("give the new name, or auto to have it named again");
        const s = msg(w, B.rename(w, id, a.name ?? ""));
        return withThreadUndo(w, c, "thread.rename", id, before, `Renamed ${of} to “${trimSpace(a.name ?? "")}”`, result(`renamed thread ${threadLabel(s)}`, json(s)));
      },
    }),
    verb("thread.fork", {
      when: hasThread,
      run: (c, a) => {
        keepChat(w, c, a.thread ?? ""); // a copy of the conversation
        const f = B.fork(w, a.thread ?? "", a.name ?? "", a.at ?? "");
        focusCreated(w, a, f);
        const t = msg(w, f);
        return out(result(`forked ${a.thread ?? ""} into ${threadLabel(t)}`, json(t)));
      },
    }),
    verb("thread.remove", {
      when: hasThreadOrCLI,
      confirmIf: (c, a) => {
        try {
          targetThreads(c, a);
        } catch {
          return false;
        }
        return notSelf(c, a, "removing") === undefined;
      },
      confirm: (c, a) => removeConfirm(w, c, a),
      confirmLabel: (c, a) => removeLabel(w, c, a),
      // The card names every thread that goes, which the user's question names some of.
      cardQuestion: (c, a) => removeConfirm(w, c, a, true),
      // A thread that started it, or started one above it, cleans up after its own work.
      callersOwn: (c, a) => {
        const caller = callerThread(c);
        try {
          return caller !== "" && targetThreads(c, a).every((id) => startedBy(w, caller, id));
        } catch {
          return false;
        }
      },
      run: (c, a) => {
        const refused = notSelf(c, a, "removing");
        if (refused) throw refused;
        const ids = targetThreads(c, a);
        const next = a.next ?? "";
        if (ids.length > 1) {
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
      // The window's archive is not asked about: its Undo toast says that Claude was stopped.
      confirmIf: (c, a) => !showsToast(c) && notSelf(c, a, "archiving") === undefined && archiveConfirm(w, c, a) !== "",
      confirm: (c, a) => archiveConfirm(w, c, a),
      run: (c, a) => {
        const refused = notSelf(c, a, "archiving");
        if (refused) throw refused;
        const archived = archiveTarget(a);
        if (has(a, "descendants-of")) {
          if (givenArg(c, "thread")) throw B.argError("give threads or descendants-of, not both");
          const { targets, rootName } = subtreeTargets(w, a["descendants-of"] ?? "", archived, bool(a, "include-root"));
          if (targets.length === 0) return out(result(`no threads under ${rootName} ${archived ? "to archive" : "to unarchive"}`, { done: [], failed: [], deferred: [] }));
          const ids = targets.map((t) => t.id);
          const shot = archived ? archiveShot(w, ids, rootName) : null;
          const o = archiveThreads(w, c, ids, a);
          return out(shot ? withArchiveUndo(w, c, "thread.archive", shot, o) : o);
        }
        if (bool(a, "include-root")) throw B.argError("include-root goes with descendants-of");
        let ids = targetThreads(c, a);
        const next = a.next ?? "";
        if (ids.length > 1) {
          if (next) ids = w.focusedLast(ids, next);
          const shot = archived ? archiveShot(w, ids) : null;
          const o = archiveThreads(w, c, ids, a);
          return out(shot ? withArchiveUndo(w, c, "thread.archive", shot, o) : o);
        }
        const id = ids[0] ?? "";
        const shot = archived ? archiveShot(w, [id]) : null;
        if (archived) putAwayFirst(w, id, next, "close");
        const r = B.archive(w, id, archived, askingThread(c));
        const s = msg(w, r.s);
        if (r.deferred) return out(result(`will archive thread ${threadLabel(s)} when this turn ends`, { done: [s.id], failed: [], deferred: [s.id] }));
        const o = result(`${s.archivedAt ? "archived" : "unarchived"} thread ${threadLabel(s)}`, oneThread(s.id));
        return out(shot ? withArchiveUndo(w, c, "thread.archive", shot, o) : o);
      },
    }),
    verb("thread.snooze", {
      when: hasThreadOrCLI,
      enums: { until: { miss: snoozeUntilMiss } },
      run: (c, a) => {
        const shot = remindedShot(w, targetThreads(c, a));
        const o = runSnooze(w, c, a);
        return out(withRemindedUndo(w, c, "thread.snooze", shot, o, snoozeLabel(w, shot, a.snoozed === "false")));
      },
    }),
    verb("thread.snooze-options", {
      run: (_c, a) => {
        const m = create(SnoozeEventsResponseSchema, B.snoozeEvents(w, a.thread ?? ""));
        return out(result(snoozeEventsText(m), snoozeChoices(m)));
      },
    }),
    verb("thread.unread", {
      when: hasThreadOrCLI,
      run: (c, a) => {
        const ids = targetThreads(c, a);
        if (ids.length > 1) {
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
        const pinned = !has(a, "pinned") || bool(a, "pinned");
        const shot = remindedShot(w, [a.thread ?? ""]);
        const s = msg(w, B.pin(w, a.thread ?? "", pinned, askingThread(c)));
        return out(withRemindedUndo(w, c, "thread.pin", shot, result(`${s.pinned ? "pinned" : "unpinned"} thread ${threadLabel(s)}`), pinLabel(w, shot, pinned)));
      },
    }),
    verb("thread.shell.stop", {
      when: hasThread,
      run: (_c, a) => {
        const s = msg(w, B.stopShell(w, a.thread ?? "", a.task ?? ""));
        return out(result(`stopping background shell ${a.task ?? ""} of thread ${threadLabel(s)}`, json(s)));
      },
    }),
    verb("thread.setup.discard", {
      when: hasThread,
      run: (_c, a) => {
        const id = a.thread ?? "";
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
    // thread.move (commands_thread_move.go): a thread without a project into a project or
    // workspace; one with a project to another of its checkouts; with ask, the window's picker.
    verb("thread.move", {
      when: hasThread,
      dynamicTitle: (c) => (c?.activeProjectId || c?.activeWorkspaceId ? "Run Thread In…" : ""),
      run: async (c, a) => {
        const id = a.thread ?? "";
        const t = w.threads.get(id);
        if (!t) throw B.notFound(`no thread ${id}`);
        if (t.projectId || t.workspaceId) {
          if (!a.project && !a.worktree) throw B.argError("name the checkout: a project or a checkout path");
          const s = msg(w, B.runIn(w, id, a.project ?? "", a.worktree ?? ""));
          return result(s.pendingWorktreePath ? `thread ${threadLabel(s)} moves to ${s.pendingWorktreePath} once it is idle` : `thread ${threadLabel(s)} runs in ${s.worktreePath}`, json(s));
        }
        const r = await moveThread(w, c, a);
        return result(r.message, json(r.t), r.hints);
      },
    }),
    verb("thread.project.add", {
      when: hasThread,
      run: (c, a) => {
        const id = a.thread ?? "";
        const before = w.thread(id);
        const ws = before.workspaceId ? `${w.workspaces.get(before.workspaceId)?.name ?? before.workspaceId} (${before.workspaceId})` : "";
        const shot = threadShot(w, id), label = `Added ${projectNamer(w)(a.project ?? "")} to ${threadNamed(w, id)}`;
        const s = msg(w, B.addProject(w, id, a.project ?? ""));
        return out(withThreadUndo(w, c, "thread.project.add", id, shot, label, result(`added ${projectNamer(w)(a.project ?? "")} to thread ${threadLabel(s)} (${s.projectIds.length === 1 ? "1 project" : `${String(s.projectIds.length)} projects`})${setChangeNote(ws, s)}`, json(s))));
      },
    }),
    verb("thread.project.remove", {
      when: hasThread,
      run: (c, a) => {
        const id = a.thread ?? "";
        const before = w.thread(id);
        const ws = before.workspaceId ? `${w.workspaces.get(before.workspaceId)?.name ?? before.workspaceId} (${before.workspaceId})` : "";
        const shot = threadShot(w, id), label = `Removed ${projectNamer(w)(a.project ?? "")} from ${threadNamed(w, id)}`;
        const s = msg(w, B.removeProject(w, id, a.project ?? ""));
        return out(withThreadUndo(w, c, "thread.project.remove", id, shot, label, result(`removed ${projectNamer(w)(a.project ?? "")} from thread ${threadLabel(s)} (${s.projectIds.length === 1 ? "1 project" : `${String(s.projectIds.length)} projects`}); its checkout stays on disk${setChangeNote(ws, s)}`, json(s))));
      },
    }),
    verb("thread.restart", {
      when: hasThread,
      confirmIf: othersAsked((_c, a) => restartConfirm(w, a) !== ""),
      confirm: (_c, a) => restartConfirm(w, a),
      // The setup's actions run again on a retry: an agent's call says so.
      callDetail: (_c, a) => {
        const t = w.threads.get(a.thread ?? "");
        return t && setupEnded(t) ? "It runs the actions set to run when a thread's worktree is made." : "";
      },
      run: (c, a) => {
        const id = a.thread ?? "";
        const was = w.threads.get(id);
        // After a setup failed or was canceled it runs the setup again instead, which asks nothing.
        if (was && setupEnded(was)) {
          const s = msg(w, B.retrySetup(w, id, askingThread(c)));
          return out(result(`trying the setup of thread ${threadNameOrId(s)} again; thread wait follows it`, JSON.stringify({ thread: threadRecord(s), restarted: false, setup: true })));
        }
        const { s, restarted } = B.restart(w, id);
        const t = msg(w, s);
        const m = restarted ? `restarting Claude for thread ${threadNameOrId(t)}; the conversation continues` : `Claude is not running for thread ${threadNameOrId(t)}; its next message starts it with the current environment`;
        return out(result(m, JSON.stringify({ thread: threadRecord(t), restarted, setup: false })));
      },
    }),
    verb("thread.list", { run: (c, a) => runList(w, c, a) }),
  ];
  return entries;
};

// ---- thread.move (commands_thread_move.go over the store's Move) ----------------------------------

/** noMovePicker (commands_thread_move.go): why the window offers the thread no picker, "" when it does. */
function noMovePicker(w: World, s: MockThread): string {
  const places = w.projectIdsOf(s).length + (s.workspaceId ? 1 : 0);
  if (s.setup && s.setup.phase !== ThreadSetupPhase.DONE) return "has not finished its setup";
  if (places === 1) return "has nowhere else to run";
  if (places > 1) return "";
  if (s.archivedAt !== null) return "is archived";
  if (s.resident) return "is a resident thread";
  if (s.transcriptMissing) return "has lost its conversation";
  if (s.pendingMove) return "is moving already";
  return "";
}

/** CheckMove (move.go), before Move resolves where to. */
function checkMove(w: World, s: MockThread): void {
  const r = B.setupRefusal(s, "moved");
  if (r) throw r;
  if (s.projectId || s.workspaceId || w.projectIdsOf(s).length > 0) throw B.precondition(`thread ${s.id} already has a project; only a thread without one can be moved`);
  if (s.archivedAt !== null) throw B.precondition(`thread ${s.id} is archived; unarchive it first`);
  if (s.resident) throw B.precondition(`thread ${s.id} is the resident ${s.resident} thread; it cannot be moved`);
  if (s.transcriptMissing) throw B.precondition(`thread ${s.id} cannot be moved: ${TRANSCRIPT_MISSING_MESSAGE}`);
  if (s.pendingMove) throw B.passingPrecondition(`thread ${s.id} is already moving`);
}

/** claimMove's refusals (move.go), once the target resolved. */
function refuseMove(s: MockThread): void {
  if (s.state === ThreadState.CLOSING) throw B.precondition(`thread ${s.id} is stopping; try again in a moment`);
  if (B.reserved(s)) throw B.passingPrecondition(`thread ${s.id} is starting; try again in a moment`);
}

/** World.moveThread's refusals with the store's prefix. */
function storeWords(err: unknown): unknown {
  if (err instanceof CommandError && err.kind === "refused" && !err.message.startsWith("failed precondition: ") && !/^Claude did not move/.test(err.message)) {
    return new CommandError("refused", `failed precondition: ${err.message}`);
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
  // project is the project, tried as a workspace when no project answers to it; with workspace, the primary.
  const to = trimSpace(a.project ?? "");
  const req = { id: a.thread ?? "", project: to, workspace: a.workspace ?? "", worktree: a.worktree ?? "", checkoutMode: false, newWorktree: undefined as { base: string; branch: string } | undefined };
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
