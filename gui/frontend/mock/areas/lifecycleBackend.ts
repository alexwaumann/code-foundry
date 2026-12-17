/**
 * The thread store as the daemon's lifecycle RPCs reach it (internal/store/thread through
 * internal/api/thread_*.go), over World's state: what refuses, in the store's words with
 * their sentinel prefixes ("failed precondition: …", "invalid argument: …", "thread not
 * found: <id>"), and what changes. The area's commands call these as the daemon's commands
 * call their ThreadBackend, and its ThreadService RPCs serve them, so both say the same.
 */
import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { CheckRollupState, PullRequestState, ReviewDecision } from "../../src/gen/codefoundry/v1/gh_pb";
import {
  PlacementOutcome,
  ThreadReportStatus,
  ThreadSchema,
  ThreadSetupPhase,
  ThreadState,
  ThreadStatus,
  type CheckPlacementResponseSchema,
  type RemovedThreadSchema,
  type SnoozeEventsResponseSchema,
  type Thread,
  type ThreadCheckoutsResponseSchema,
  type ThreadFilter,
  type ThreadPendingDetailSchema,
} from "../../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { CommandError } from "../errors";
import { goQuote } from "../invoke";
import type { MockThread, World } from "../world";
import { midTurn as midTurnOf } from "./lifecycleWords";
import { resolveProject, resolveWorkspace } from "./projectRules";
import { endArchive, unwatchForArchive } from "./conversation/subscriptions";
import { trimSpace } from "../goStrings";

type ThreadInit = MessageInitShape<typeof ThreadSchema>;
type RemovedInit = MessageInitShape<typeof RemovedThreadSchema>;
type MockSnoozeEvent = NonNullable<MockThread["snoozeEvent"]>;

// ---- The store's error words -------------------------------------------------------

/** ErrFailedPrecondition: Connect FailedPrecondition, the message prefixed as the store's sentinel. */
export function precondition(msg: string): CommandError {
  return new CommandError("unavailable", `failed precondition: ${msg}`);
}

/** ErrInvalidArgument. */
export function invalidArgument(msg: string): CommandError {
  return new CommandError("invalid", `invalid argument: ${msg}`);
}

/** A command's own InvalidArg: the bare message. */
export function argError(msg: string): CommandError {
  return new CommandError("invalid", msg);
}

/** A not-found the store classifies without the sentinel's words (classified{kind: ErrNotFound}). */
export function notFound(msg: string): CommandError {
  return new CommandError("notfound", msg);
}

// ---- Per-world state the area keeps ------------------------------------------------

interface AreaState {
  /** CreateOnce's keys: creator + "\0" + key → the thread and when. */
  requests: Map<string, { id: string; at: number }>;
}

const states = new WeakMap<World, { gen: number; st: AreaState }>();

/** The area's state for world, new after a reset. */
export function areaState(w: World): AreaState {
  const cur = states.get(w);
  if (cur?.gen === w.generation) return cur.st;
  const st: AreaState = { requests: new Map() };
  states.set(w, { gen: w.generation, st });
  return st;
}

// ---- Threads as messages ------------------------------------------------------------

/** The Thread message of s, as threadToProto makes it. */
export function msgOf(w: World, s: MockThread): Thread {
  return create(ThreadSchema, w.threadMsg(s));
}

/** Thread.Projects(): the set with the primary, sorted. */
function projectsOf(w: World, s: MockThread): string[] {
  return w.projectIdsOf(s);
}

/** Thread.SettingUp: its setup runs. */
export function settingUp(s: MockThread): boolean {
  return s.setup !== null && s.setup.phase === ThreadSetupPhase.RUNNING;
}

/** setupUnfinished: a setup that runs or ended without Claude. */
function setupUnfinished(s: MockThread): boolean {
  return s.setup !== null && s.setup.phase !== ThreadSetupPhase.DONE && s.setup.phase !== ThreadSetupPhase.UNSPECIFIED;
}

/** setupRefusal. */
export function setupRefusal(s: MockThread, doing: string): CommandError | undefined {
  if (settingUp(s)) return precondition(`thread ${s.id} is still being set up; it cannot be ${doing} yet`);
  if (setupUnfinished(s)) return precondition(`thread ${s.id} did not finish its setup, so it cannot be ${doing}: ${s.setup?.error || "it was canceled"}; try its setup again first`);
  return undefined;
}

/** refuseResident. */
export function refuseResident(s: MockThread, action: string): void {
  if (s.resident) throw precondition(`thread ${s.id} is the resident ${s.resident} thread; it cannot be ${action}`);
}

/** createdByLocked: whether thread `by` created id, up its creator chain (9 steps). */
export function createdBy(w: World, id: string, by: string): boolean {
  if (!by || by === id) return false;
  let cur = id;
  for (let i = 0; i < 9; i++) {
    const t = w.threads.get(cur);
    if (!t || !t.createdBy) return false;
    if (t.createdBy === by) return true;
    cur = t.createdBy;
  }
  return false;
}

/** refuseHeldLocked: from a thread (by), only a thread it created may be unarchived or unsnoozed. */
export function refuseHeld(w: World, s: MockThread, by: string, unarchives: boolean, unsnoozes: boolean, what: string): void {
  if (!by || createdBy(w, s.id, by)) return;
  if (unarchives && s.archivedAt !== null) {
    throw precondition(`thread ${s.id} is archived, and a thread cannot ${what} an archived thread it did not create: only the user can unarchive it. Read it instead (code-foundry thread read ${s.id}), or, if it is needed, tell the user`);
  }
  if (unsnoozes && (s.snoozedUntil !== null || s.savedAt !== null)) {
    throw precondition(`thread ${s.id} is snoozed, and a thread cannot ${what} a snoozed thread it did not create: only the user ends a snooze. A message still reaches it, and it stays snoozed`);
  }
}

/** unsnoozeLocked: the snooze, its event and auto-tidy's mark go; ReturnedAt restarts auto-tidy's clock. */
export function unsnooze(s: MockThread): boolean {
  if (s.snoozedUntil === null && s.savedAt === null) return false;
  s.snoozeEvent = null;
  s.snoozeEndedBy = "";
  s.snoozedUntil = null;
  s.savedAt = null;
  s.autoSaved = null;
  s.returnedAt = new Date();
  return true;
}

/** unarchiveLocked. */
export function unarchive(s: MockThread): boolean {
  if (s.archivedAt === null) return false;
  s.archivedAt = null;
  s.returnedAt = new Date();
  return true;
}

// ---- List ----------------------------------------------------------------------------

/** What List answers: the threads (with depth for a subtree), tombstones and totals. */
export interface Listed {
  threads: { s: MockThread; depth?: number }[];
  removed: RemovedInit[];
  subtree: boolean;
}

/** The tombstones of the last day, oldest dropped. */
export function tombstones(w: World): (RemovedInit & { removedAtMs: number; createdAt: Date; workspaceId: string; owner: string })[] {
  const cutoff = Date.now() - 24 * 3600_000;
  for (const [id, r] of w.removedThreads) if (r.removedAtMs <= cutoff) w.removedThreads.delete(id);
  return [...w.removedThreads.values()];
}

/** Subtree over live and removed threads: root at 0, then tree order, 8 levels. */
function subtree(w: World, root: string): Map<string, { pos: number; depth: number }> {
  const nodes = [...[...w.threads.values()].map((t) => ({ id: t.id, by: t.createdBy, at: t.createdAt })), ...tombstones(w).map((r) => ({ id: r.id ?? "", by: r.createdBy ?? "", at: r.createdAt }))];
  return treeOrder(nodes, root, true);
}

/** ArchiveCascade: the live threads below root, tree order, 8 levels (root left out). */
function cascade(w: World, root: string): Map<string, { pos: number; depth: number }> {
  return treeOrder(
    [...w.threads.values()].map((t) => ({ id: t.id, by: t.createdBy, at: t.createdAt })),
    root,
    false,
  );
}

function treeOrder(nodes: { id: string; by: string; at: Date }[], root: string, withRoot: boolean): Map<string, { pos: number; depth: number }> {
  const kids = new Map<string, typeof nodes>();
  for (const n of nodes) {
    if (!n.by || n.by === n.id) continue;
    kids.set(n.by, [...(kids.get(n.by) ?? []), n]);
  }
  for (const list of kids.values()) list.sort((a, b) => a.at.getTime() - b.at.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const out = new Map<string, { pos: number; depth: number }>();
  if (withRoot) out.set(root, { pos: 0, depth: 0 });
  const seen = new Set([root]);
  const walk = (id: string, depth: number) => {
    if (depth > 8) return;
    for (const k of kids.get(id) ?? []) {
      if (seen.has(k.id)) continue;
      seen.add(k.id);
      out.set(k.id, { pos: out.size, depth });
      walk(k.id, depth + 1);
    }
  };
  walk(root, 1);
  return out;
}

/** The project id a list filter names (ResolveProject): id, unique name, or a path inside one. */
function listProject(w: World, ref: string): string {
  try {
    return resolveProject(w.projects.values(), ref).id;
  } catch (err) {
    throw listRefError("project", ref, err);
  }
}

function listWorkspace(w: World, ref: string): string {
  try {
    return resolveWorkspace(w.workspaces.values(), ref).id;
  } catch (err) {
    throw listRefError("workspace", ref, err);
  }
}

/** listRefError: a filter ref that names nothing (or several), as InvalidArgument. */
function listRefError(what: string, ref: string, err: unknown): CommandError {
  if (err instanceof CommandError && err.kind === "invalid") return invalidArgument(`${what} ${goQuote(ref)}: ${err.message}`);
  return invalidArgument(`no ${what} ${goQuote(ref)}`);
}

/** Store.List (filter.go FilterLineage) and ListRemoved (tombstones.go FilterRemoved). */
export function list(w: World, f: Partial<ThreadFilter>): Listed {
  const o = { ...f };
  if (o.project) o.project = listProject(w, o.project);
  if (o.workspace) o.workspace = listWorkspace(w, o.workspace);
  if (o.archiveCascadeOf && o.descendantsOf) throw invalidArgument("descendants_of and archive_cascade_of are exclusive");
  const order = o.descendantsOf ? subtree(w, o.descendantsOf) : o.archiveCascadeOf ? cascade(w, o.archiveCascadeOf) : null;
  const labels = (o.labels ?? []).map((l) => trimSpace(l).toLowerCase()).filter(Boolean);
  const matches = (t: { archived: boolean; owner: string; resident: boolean; status?: ThreadStatus; state?: ThreadState; projectId: string; projectIds: string[]; workspaceId: string; createdBy: string; labels: string[] }) => {
    if (!o.all && !o.includeArchived && t.archived) return false;
    const owner = o.owner ?? "";
    if (owner === "" ? !(t.owner === "" || o.all) : owner.endsWith(":") ? !t.owner.startsWith(owner) : t.owner !== owner) return false;
    if (t.resident && !o.includeResident && !o.all) return false;
    if (o.status && t.status !== o.status) return false;
    if (o.state && t.state !== o.state) return false;
    if (o.project && t.projectId !== o.project && !t.projectIds.includes(o.project)) return false;
    if (o.workspace && t.workspaceId !== o.workspace) return false;
    if (o.createdBy === "user" && t.createdBy !== "") return false;
    if (o.createdBy && o.createdBy !== "user" && t.createdBy !== o.createdBy) return false;
    return labels.every((l) => t.labels.includes(l));
  };
  const lastActive = (t: MockThread) => t.lastActivityAt.getTime();
  let threads = [...w.threads.values()]
    .filter((t) => matches({ archived: t.archivedAt !== null, owner: t.owner, resident: t.resident !== "", status: t.status, state: t.state, projectId: t.projectId, projectIds: t.projectIds, workspaceId: t.workspaceId, createdBy: t.createdBy, labels: t.labels }))
    .filter((t) => !order || order.has(t.id))
    .sort((a, b) => lastActive(b) - lastActive(a) || b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const limit = o.limit ?? 0;
  if (limit > 0) threads = threads.slice(0, limit);
  if (order) threads.sort((a, b) => (order.get(a.id)?.pos ?? 0) - (order.get(b.id)?.pos ?? 0));
  let removed: RemovedInit[] = [];
  if (o.includeRemoved && !o.status && !o.state && !o.descendantsOf) {
    let gone = tombstones(w)
      .filter((r) => matches({ archived: false, owner: r.owner, resident: false, projectId: r.projectId ?? "", projectIds: [], workspaceId: r.workspaceId, createdBy: r.createdBy ?? "", labels: r.labels ?? [] }))
      .sort((a, b) => b.removedAtMs - a.removedAtMs || ((a.id ?? "") < (b.id ?? "") ? -1 : 1));
    if (limit > 0) gone = gone.slice(0, limit);
    removed = gone.map(({ removedAtMs: _ms, createdAt: _at, workspaceId: _ws, owner: _ow, ...r }) => r);
  }
  return { threads: threads.map((s) => ({ s, ...(order ? { depth: order.get(s.id)?.depth ?? 0 } : {}) })), removed, subtree: order !== null };
}

/** ArchiveCascade's threads below root that are mid-turn (hiddenWorking), each once, not among skip. */
export function hiddenWorking(w: World, ids: readonly string[]): MockThread[] {
  const skip = new Set(ids);
  const out: MockThread[] = [];
  for (const id of ids) {
    for (const c of w.archiveCascade(id)) {
      if (c.archivedAt !== null || skip.has(c.id) || midTurnOf(msgOf(w, c)) === "") continue;
      skip.add(c.id);
      out.push(c);
    }
  }
  return out;
}

// ---- Get with detail ------------------------------------------------------------------

/** Thread.pending (thread_detail.go): the open permission request or question. */
export function pendingDetail(w: World, s: MockThread): MessageInitShape<typeof ThreadPendingDetailSchema> | undefined {
  if (s.status !== ThreadStatus.NEEDS_ATTENTION || !/^(permission|question):/.test(s.statusReason)) return undefined;
  const snap = w.logs.snapshotValue(s.id);
  const p = snap.pending[0];
  if (!p) return undefined;
  const item = snap.items.find((it) => it.id === p.itemId);
  const req = item?.payload?.case === "permission" || item?.payload?.case === "question" ? item.payload.value : undefined;
  const inputJson = req?.inputJson ?? "";
  let input: unknown;
  try {
    input = inputJson ? JSON.parse(inputJson) : undefined;
  } catch {
    input = inputJson;
  }
  const out: MessageInitShape<typeof ThreadPendingDetailSchema> = { kind: p.question ? "question" : "permission", requestId: p.requestId ?? "", tool: p.toolName ?? req?.toolName ?? "" };
  if (input !== undefined) out.input = jsonValue(input);
  if (p.question && input && typeof input === "object") {
    const qs = ((input as { questions?: { question?: string; options?: { label?: string }[] }[] }).questions ?? []).map((q) => ({ question: q.question ?? "", options: (q.options ?? []).map((o) => o.label ?? "") }));
    if (qs[0]) {
      out.question = qs[0].question;
      out.options = qs[0].options;
    }
    if (qs.length > 1) out.questions = qs;
  }
  return out;
}

/** structpb.NewValue of plain JSON. */
function jsonValue(v: unknown): MessageInitShape<typeof import("@bufbuild/protobuf/wkt").ValueSchema> {
  if (v === null) return { kind: { case: "nullValue", value: 0 } };
  if (typeof v === "string") return { kind: { case: "stringValue", value: v } };
  if (typeof v === "number") return { kind: { case: "numberValue", value: v } };
  if (typeof v === "boolean") return { kind: { case: "boolValue", value: v } };
  if (Array.isArray(v)) return { kind: { case: "listValue", value: { values: v.map(jsonValue) } } };
  return { kind: { case: "structValue", value: { fields: Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, jsonValue(x)])) } } };
}

/** Get: the thread, with its pending request when asked. */
export function getThread(w: World, id: string, withDetail: boolean): ThreadInit {
  const s = w.thread(id);
  const m = w.threadMsg(s);
  if (withDetail) {
    const p = pendingDetail(w, s);
    if (p) m.pending = p;
  }
  return m;
}

// ---- Naming ----------------------------------------------------------------------------

/** cleanName: trimmed, one line, at most 200 characters. */
export function cleanName(name: string): string {
  const n = trimSpace(name);
  if (!n) throw invalidArgument("name is empty");
  if (runeCount(n) > 200 || /[\n\r]/.test(n)) throw invalidArgument("name must be one line of at most 200 characters");
  return n;
}

/** Rename: the user's name; naming stops being automatic. */
export function rename(w: World, id: string, name: string): MockThread {
  const n = cleanName(name);
  const s = w.thread(id);
  s.name = n;
  s.autoNamed = false;
  s.nameProvisional = false;
  s.nameIn = 0;
  w.publishThread(s);
  return s;
}

/** How long the mock's namer takes, and what it names a thread. */
const REGENERATE_MS = 400;
const REGENERATED = "Regenerated thread name";

/** RegenerateName (regenerate.go): naming on while the namer works, then its title. */
export async function regenerateName(w: World, id: string): Promise<MockThread> {
  const s = w.thread(id);
  if (s.resident) throw precondition(`thread ${s.id} is the resident ${s.resident} thread; it cannot be renamed`);
  if (s.naming) throw precondition("the thread's name is already being regenerated");
  // threadNamingContext: a user message of the thread's own (not a subagent's, not a wake) with text.
  const hasMessage = s.firstMessage !== null || w.logs.snapshotValue(s.id).items.some((it) => it.payload?.case === "userMessage" && !it.parentToolUseId && !it.payload.value.wakeTitle && trimSpace(it.payload.value.text ?? "") !== "");
  if (!hasMessage) throw precondition("nothing to name yet (the thread has no message)");
  const gen = w.generation;
  s.naming = true;
  w.publishThread(s);
  await new Promise((r) => setTimeout(r, REGENERATE_MS));
  if (gen !== w.generation || !w.threads.has(s.id)) throw notFound(`thread ${s.id} was removed while it was being named`);
  s.name = REGENERATED;
  s.autoNamed = true;
  s.nameProvisional = false;
  s.naming = false;
  w.publishThread(s);
  return s;
}

/** Fork (manager.go): a new thread on the parent's conversation, named at once, in its places. */
export function fork(w: World, id: string, name: string, at: string): MockThread {
  const given = trimSpace(name) ? cleanName(name) : "";
  const s = w.thread(id);
  refuseResident(s, "forked");
  const refused = setupRefusal(s, "forked");
  if (refused) throw refused;
  if (!s.claudeSessionId) throw precondition(`thread ${s.id} has no saved conversation to fork yet`);
  w.refuseTranscriptMissing(s.id);
  const turn = at ? w.logs.forkTurn(s.id, at, s.status === ThreadStatus.BUSY) : undefined;
  // forkName: "<parent> (fork)" at once, automatic as the parent's was; an unnamed parent's fork stays unnamed.
  const named = given ? { name: given, autoNamed: false } : s.name ? { name: `${s.name} (fork)`, autoNamed: s.autoNamed } : { name: "", autoNamed: false };
  const f = w.createThread(s.projectId, s.worktreePath, s.model, s.effort, {
    ...named,
    nameIn: 0,
    permissionMode: s.permissionMode,
    parentId: s.id,
    projectIds: [...s.projectIds],
    workspaceId: s.workspaceId,
    baseRef: s.baseRef,
    createdWorktree: s.createdWorktree,
    branch: s.branch,
    checkoutPaths: { ...s.checkoutPaths },
    // A fork has no setup: it resumes the parent's conversation where the parent runs.
    setup: null,
    // Nor a status until Claude answers: no status_changed_at either.
    statusUnset: true,
  });
  w.logs.fork(s.id, f.id, s.name || s.id, turn);
  return f;
}

// ---- Pin, archive, snooze, unread --------------------------------------------------------

/** Pin: pinning unarchives and unsnoozes (from a thread, only one it created). */
export function pin(w: World, id: string, pinned: boolean, by: string): MockThread {
  const s = w.thread(id);
  if (pinned) refuseHeld(w, s, by, true, true, "pin");
  const unarchived = pinned && unarchive(s);
  const unsnoozed = pinned && unsnooze(s);
  if (s.pinned === pinned && !unarchived && !unsnoozed) return s;
  s.pinned = pinned;
  w.publishThread(s);
  return s;
}

/** A put-away a thread asked of itself mid-turn: done when the turn ends (self-put-away.md). */
function atTurnEnd(w: World, id: string, act: () => void): void {
  const gen = w.generation;
  const poll = () => {
    const s = w.threads.get(id);
    if (gen !== w.generation || !s) return;
    if (midTurnOf(msgOf(w, s)) !== "") {
      setTimeout(poll, 250);
      return;
    }
    act();
  };
  setTimeout(poll, 250);
}

/** Archive: archiving takes the hidden threads below first; unarchiving is this thread alone. */
export function archive(w: World, id: string, archived: boolean, by: string): { s: MockThread; deferred: boolean } {
  const s = w.thread(id);
  if (!archived) {
    refuseHeld(w, s, by, true, false, "unarchive");
    if (unarchive(s)) w.publishThread(s);
    return { s, deferred: false };
  }
  refuseResident(s, "archived");
  if (by === s.id && midTurnOf(msgOf(w, s)) !== "") {
    atTurnEnd(w, s.id, () => w.archiveThread(s.id, true));
    return { s, deferred: true };
  }
  for (const c of w.archiveCascade(s.id)) if (c.archivedAt === null) archiveOne(w, c, by);
  archiveOne(w, s, by);
  return { s, deferred: false };
}

/**
 * archiveOne with unsnoozeLocked's bookkeeping; before the close, unwatchForArchive (by:
 * the asking thread, "" the user) forgets its wakes so its close wakes no one.
 */
function archiveOne(w: World, s: MockThread, by: string): void {
  unsnooze(s);
  unwatchForArchive(w, s.id, by);
  w.archiveOne(s);
  endArchive(w, s.id, false);
}

/** putAway's refusals (snooze.go). */
function refusePutAway(w: World, s: MockThread, by: string): void {
  refuseResident(s, "snoozed");
  refuseHeld(w, s, by, true, false, "snooze");
  if (settingUp(s)) {
    const r = setupRefusal(s, "snoozed");
    if (r) throw r;
  }
}

/** What Snooze asks: a time, a save, an event, or none of them (unsnooze). */
export interface SnoozeAsk {
  until?: Date;
  save?: boolean;
  event?: { pullRequest: string; condition: string; plugin: string; args: Record<string, string> };
}

/** Snooze (api thread_snooze.go): unsnooze, a time, a save for later, or an event. */
export function snooze(w: World, id: string, ask: SnoozeAsk, by: string): MockThread {
  const s = w.thread(id);
  if (ask.event) return snoozeUntilEvent(w, s, ask.event, by);
  if (!ask.until && !ask.save) {
    refuseHeld(w, s, by, false, true, "dismiss the snooze of");
    if (unsnooze(s)) w.publishThread(s);
    return s;
  }
  if (ask.until && ask.until.getTime() <= Date.now()) throw invalidArgument(`snooze time ${rfc3339(ask.until)} is not in the future`);
  refusePutAway(w, s, by);
  s.snoozeEvent = null;
  s.snoozeEndedBy = "";
  if (ask.until) {
    s.snoozedUntil = ask.until;
    s.savedAt = null;
  } else {
    s.snoozedUntil = null;
    s.savedAt ??= new Date();
  }
  s.autoSaved = null;
  w.clearWake(s);
  unarchive(s);
  w.publishThread(s);
  return s;
}

function rfc3339(d: Date): string {
  const off = -d.getTimezoneOffset();
  const pad = (n: number) => String(Math.abs(n)).padStart(2, "0");
  const zone = off === 0 ? "Z" : `${off > 0 ? "+" : "-"}${pad(Math.trunc(off / 60))}:${pad(off % 60)}`;
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${zone}`;
}

/** What GitHub says about a pull request, as the store's PullRequestInfo has it. */
interface PrInfo {
  number: number;
  title: string;
  state: "open" | "closed" | "merged";
  draft: boolean;
  reviewDecision: string;
  checks: { state: string; total: number; passed: number; failed: number; pending: number };
}

const CHECK_STATES: Record<number, string> = { [CheckRollupState.SUCCESS]: "SUCCESS", [CheckRollupState.FAILURE]: "FAILURE", [CheckRollupState.ERROR]: "ERROR", [CheckRollupState.PENDING]: "PENDING", [CheckRollupState.EXPECTED]: "EXPECTED" };

/** The GitHub mock's pull request at target (owner/name#n), or undefined: not found. */
function lookupPr(w: World, target: string): PrInfo | undefined {
  const i = target.lastIndexOf("#");
  const slug = target.slice(0, i);
  const n = Number(target.slice(i + 1));
  const pr = w.gh.findPr(slug, n) ?? w.gh.findPr([...w.projects.values()].find((p) => p.githubSlug.toLowerCase() === slug)?.githubSlug ?? slug, n);
  if (!pr) return undefined;
  const state = pr.state === PullRequestState.MERGED ? "merged" : pr.state === PullRequestState.CLOSED ? "closed" : "open";
  const c = pr.checks;
  return {
    number: n,
    title: pr.title,
    state,
    draft: pr.draft === true,
    reviewDecision: pr.reviewDecision === ReviewDecision.APPROVED ? "APPROVED" : "",
    checks: { state: CHECK_STATES[c.state] ?? "", total: c.total, passed: c.passed, failed: c.failed, pending: c.pending },
  };
}

/** checksMeet. */
function checksMeet(c: string, r: PrInfo["checks"]): boolean {
  if (c === "checks-done") return r.total > 0 && r.pending === 0 && r.state !== "PENDING" && r.state !== "EXPECTED";
  if (c === "checks-passed") return r.state === "SUCCESS";
  if (c === "checks-failed") return r.state === "FAILURE" || r.state === "ERROR";
  return false;
}

/** prAlreadyMet. */
function alreadyMet(c: string, p: PrInfo): boolean {
  if (c === "merged") return p.state === "merged";
  if (c === "closed") return p.state === "closed";
  if (c === "checks-done" || c === "checks-passed" || c === "checks-failed") return p.state === "open" && checksMeet(c, p.checks);
  return false;
}

/** prCannotFire. */
function cannotFire(c: string, p: PrInfo): boolean {
  if (p.state === "merged") return c !== "merged";
  if (p.state === "closed") return c !== "closed" && c !== "changed";
  return false;
}

/** alreadyWords. */
function alreadyWords(c: string, p: PrInfo): string {
  const n = `#${String(p.number)}`;
  const ch = p.checks;
  if (c === "checks-done") return `checks on ${n} already finished (${String(ch.passed)} passed, ${String(ch.failed)} failed)`;
  if (c === "checks-passed") return `checks on ${n} already passed (${String(ch.passed)} of ${String(ch.total)})`;
  if (c === "checks-failed") return `checks on ${n} already failed (${String(ch.failed)} of ${String(ch.total)})`;
  return `${n} is already ${p.state}`;
}

/** canNoLonger. */
function canNoLonger(c: string): string {
  return (
    { "checks-done": "finish its checks", "checks-passed": "pass its checks", "checks-failed": "fail its checks", review: "be reviewed", comment: "get a comment", "review-requested": "get a review request", "head-pushed": "get a push", merged: "be merged" }[c] ?? `be ${c}`
  );
}

/** SnoozeEvent.Label's words for a condition. */
const COND_LABEL: Record<string, string> = { "checks-done": "checks", "checks-passed": "checks pass", "checks-failed": "checks fail", review: "review", comment: "comment", "review-requested": "review request", "head-pushed": "push", merged: "merged", closed: "closed" };

/** SnoozeEvent.WaitingFor for a pull request. */
function waitingFor(c: string, n: string): string {
  return (
    { "checks-done": `checks finish on ${n}`, "checks-passed": `checks pass on ${n}`, "checks-failed": `checks fail on ${n}`, review: `${n} is reviewed`, comment: `${n} gets a comment`, "review-requested": `a review is requested on ${n}`, "head-pushed": `${n} gets a push`, merged: `${n} is merged`, closed: `${n} is closed` }[c] ?? `${n} ${c}`
  );
}

export const SNOOZE_CONDITIONS = ["checks-done", "review", "merged", "comment", "head-pushed", "closed", "review-requested", "checks-passed", "checks-failed"];

/** ThreadPullRequests: the thread's linked pull requests as targets, newest link first. */
function threadPullRequests(s: MockThread): string[] {
  return s.linkedPullRequests.map((l) => `${l.slug.toLowerCase()}#${String(l.number)}`);
}

/** ParsePullRequestTarget (subscriptions_pr.go over prlink_manual.go's ParsePullRequestLink): owner/name#123 or a GitHub URL, lower-cased. */
function parsePrTarget(pr: string): string {
  const t = trimSpace(pr);
  const owner = "([A-Za-z0-9][A-Za-z0-9_-]{0,38})";
  const name = "([A-Za-z0-9._-]{1,100})";
  const m = new RegExp(`^${owner}/${name}#([0-9]{1,9})$`).exec(t) ?? new RegExp(`^(?:https?://)?(?:www\\.)?github\\.com/${owner}/${name}/pull/([0-9]{1,9})(?:[/?#].*)?$`).exec(t);
  if (!m || m[2] === "." || m[2] === "..") throw invalidArgument(`${goQuote(t)} is not a GitHub pull request (want a https://github.com/owner/name/pull/123 URL or owner/name#123)`);
  const n = Number(m[3]);
  if (n <= 0) throw invalidArgument(`pull request number in ${goQuote(t)}`);
  return `${(m[1] ?? "").toLowerCase()}/${(m[2] ?? "").toLowerCase()}#${String(n)}`;
}

/** snoozeTarget: a ref to owner/name#n, #n through the thread's pull requests. */
function snoozeTarget(s: MockThread, pr: string): string {
  let num = pr.startsWith("#") ? pr.slice(1) : "";
  const short = pr.startsWith("#") || /^[+-]?\d+$/.test(pr);
  if (!short) return parsePrTarget(pr);
  if (!num) num = pr;
  const n = Number(num);
  if (!Number.isInteger(n) || n <= 0) throw invalidArgument(`"${pr}" is not a pull request (owner/name#123, a URL, or #123)`);
  const mine = threadPullRequests(s);
  const hit = mine.find((t) => t.endsWith(`#${String(n)}`));
  if (hit) return hit;
  const first = mine[0];
  if (first) return `${first.slice(0, first.lastIndexOf("#"))}#${String(n)}`;
  throw invalidArgument(`thread ${s.id} has no pull request to take the repository of #${String(n)} from; give owner/name#${String(n)}`);
}

/** SnoozeUntilEvent (snooze_event.go). */
function snoozeUntilEvent(w: World, s: MockThread, ev: NonNullable<SnoozeAsk["event"]>, by: string): MockThread {
  const pr = trimSpace(ev.pullRequest);
  const plugin = trimSpace(ev.plugin);
  if ((pr === "") === (plugin === "")) throw invalidArgument("give a pull request or a plugin's wake source to snooze until");
  if (plugin && ev.condition && ev.condition !== "fired") throw invalidArgument("a plugin's wake source ends a snooze when it fires; leave the condition out");
  if (pr && Object.keys(ev.args).length > 0) throw invalidArgument("args are for a plugin's wake source");
  let next: MockSnoozeEvent;
  if (pr) {
    const target = snoozeTarget(s, pr);
    const c = ev.condition || "checks-done";
    if (!SNOOZE_CONDITIONS.includes(c)) throw invalidArgument(`a snooze takes checks-done, review, merged, comment, head-pushed, closed, review-requested, checks-passed or checks-failed, not "${c}"`);
    const p = lookupPr(w, target);
    const n = target.slice(target.lastIndexOf("#"));
    if (!p) throw precondition(`pull request ${target} does not exist, or this GitHub login cannot see it`);
    if (alreadyMet(c, p)) throw precondition(`${alreadyWords(c, p)}; there is nothing to wait for`);
    if (cannotFire(c, p)) throw precondition(`${n} is ${p.state}, so it can no longer ${canNoLonger(c)}`);
    next = { kind: "pull-request", target, condition: c, args: {}, title: p.title, pluginName: "", label: `${n} ${COND_LABEL[c] ?? c}`, waitingFor: waitingFor(c, n), since: new Date() };
  } else {
    const [p = "", src = "", ...more] = plugin.split("/");
    if (!p || !src || more.length > 0) throw invalidArgument(`"${plugin}" is not <plugin>/<source> (code-foundry thread snooze events lists them)`);
    const known = w.plugins.list().find((x) => x.name === p);
    if (!known) throw notFound(`not found: no plugin "${p}" (code-foundry plugin list)`);
    if (!known.enabled) throw precondition(`plugin ${p} is disabled; enable it to subscribe to its wake sources`);
    const sources = w.plugins.wakeSources().filter((x) => x.target.startsWith(`${p}/`));
    const source = sources.find((x) => x.target === plugin);
    if (!source) throw notFound(`not found: plugin ${p} has no wake source "${src}" (${sources.length > 0 ? `it has ${sources.map((x) => x.target.slice(p.length + 1)).join(", ")}` : "it declares none"}; code-foundry plugin wakes ${p})`);
    const title = source.title || src;
    const pluginName = source.pluginName || p;
    next = { kind: "plugin", target: plugin, condition: "fired", args: { ...ev.args }, title, pluginName, label: src, waitingFor: `${title} (${pluginName})`, since: new Date() };
  }
  refusePutAway(w, s, by);
  s.snoozeEvent = next;
  s.snoozeEndedBy = "";
  s.snoozedUntil = null;
  s.autoSaved = null;
  s.savedAt ??= next.since;
  w.clearWake(s);
  unarchive(s);
  if (next.kind === "plugin" && !by) w.recentSnoozePlugins = [next.target, ...w.recentSnoozePlugins.filter((t) => t !== next.target)].slice(0, 10);
  w.publishThread(s);
  return s;
}

/** pendingConditions: what a snooze can still wait on for an open, non-draft pull request. */
function pendingConditions(p: PrInfo): string[] {
  if (p.state !== "open" || p.draft) return [];
  return SNOOZE_CONDITIONS.filter((c) => {
    if (c === "checks-passed" || c === "checks-failed") return false;
    if (c === "checks-done") return !((p.checks.total === 0 && p.checks.state === "") || checksMeet("checks-done", p.checks));
    if (c === "review") return p.reviewDecision !== "APPROVED";
    return true;
  });
}

/** SnoozeEvents: the thread's pull requests with pending events, newest first; the plugins' sources. */
export function snoozeEvents(w: World, id: string): MessageInitShape<typeof SnoozeEventsResponseSchema> {
  const s = w.thread(id);
  const pullRequests = threadPullRequests(s)
    .map((target) => ({ target, p: lookupPr(w, target) }))
    .flatMap(({ target, p }) => (p ? [{ target, number: p.number, title: p.title, conditions: pendingConditions(p) }] : []))
    .filter((p) => p.conditions.length > 0)
    .sort((a, b) => b.number - a.number);
  const plugins = w.plugins.wakeSources().map((p) => ({ target: p.target, title: p.title, pluginName: p.pluginName, args: {} }));
  return { pullRequests, plugins, recentPlugins: [...w.recentSnoozePlugins] };
}

/** ClearSnoozeEnded. */
export function clearSnoozeEnded(w: World, id: string): { s: MockThread; cleared: boolean } {
  const s = w.thread(id);
  const cleared = w.clearWake(s);
  if (cleared) w.publishThread(s);
  return { s, cleared };
}

/** unreadRefusal (unread.go). */
function unreadRefusal(s: MockThread): string {
  const st = s.status;
  const r = s.statusReason;
  if (s.archivedAt !== null) return "archived";
  if (s.savedAt !== null) return "saved for later";
  if (s.snoozedUntil !== null) return "snoozed";
  if (setupUnfinished(s)) return "setting up";
  if (s.transcriptMissing) return "unable to continue (Claude Code deleted its transcript)";
  if (s.state === ThreadState.STARTING) return "starting";
  if (st === ThreadStatus.BUSY) return "working";
  if (st === ThreadStatus.ERROR) return `in error (${r})`;
  if (st === ThreadStatus.NEEDS_ATTENTION && /^(permission|question):/.test(r)) return "waiting on an answer";
  if (st === ThreadStatus.NEEDS_ATTENTION && r === "finished") return "already unread";
  if (st === ThreadStatus.NEEDS_ATTENTION) return `needing attention (${r})`;
  if (st !== ThreadStatus.IDLE || r !== "at prompt") return `not at its prompt (${r})`;
  return "";
}

/** MarkUnread. */
export function markUnread(w: World, id: string): MockThread {
  const s = w.thread(id);
  const why = unreadRefusal(s);
  if (why) throw precondition(`thread ${s.id} is ${why}; only an idle thread at its prompt can be marked unread`);
  w.setStatus(s, ThreadStatus.NEEDS_ATTENTION, "finished");
  w.publishThread(s);
  return s;
}

/** Remove: the resident thread stays; the hidden threads below go first. */
export function remove(w: World, id: string): void {
  const s = w.thread(id);
  refuseResident(s, "removed");
  for (const c of w.archiveCascade(s.id)) {
    if (!w.threads.has(c.id)) continue;
    w.removeOne(c);
    w.cleanLeftCheckouts(c);
  }
  w.removeOne(s);
  // Options.Removed: its worktrees nobody else has go, as an archive's do.
  w.cleanLeftCheckouts(s);
}

// ---- Placement -----------------------------------------------------------------------------

/** One of a thread's places run-in may name: a checkout, or its workspace's folder. */
interface Place {
  projectId: string;
  projectName: string;
  path: string;
  missing: boolean;
}

/** RunIn (runin.go). */
export function runIn(w: World, id: string, projectRef: string, worktree: string): MockThread {
  if (!projectRef && !worktree) throw invalidArgument("a member project or worktree path is required");
  const s = w.thread(id);
  const r = setupRefusal(s, "moved to another checkout");
  if (r) throw r;
  if (projectsOf(w, s).length === 0) throw precondition(`thread ${s.id} has no project to run in`);
  const cos: Place[] = w.checkoutsOf(s).map((c) => ({ projectId: c.projectId, projectName: c.projectName, path: c.path, missing: c.missing }));
  const ws = s.workspaceId ? w.workspaces.get(s.workspaceId) : undefined;
  if (ws) cos.push({ projectId: "workspace", projectName: ws.name, path: w.workspaceDirOf(ws), missing: false });
  if (cos.length < 2) throw precondition(`thread ${s.id} has no other checkout to run in`);
  const listed = () => cos.map((c) => `${c.projectName || c.projectId} ${c.path || "?"}`).join(", ");
  if (worktree && !worktree.startsWith("/")) throw invalidArgument(`worktree path "${worktree}" must be absolute`);
  const byProject = (ref: string) => cos.findIndex((c) => c.projectId === ref || (c.projectName !== "" && c.projectName === ref));
  let c: Place | undefined;
  if (worktree) {
    const i = cos.findIndex((x) => x.path !== "" && x.path.replace(/\/+$/, "") === worktree.replace(/\/+$/, ""));
    if (i < 0) throw precondition(`${worktree} is not one of thread ${s.id}'s checkouts (${listed()})`);
    if (projectRef && byProject(projectRef) !== i) throw invalidArgument(`checkout ${worktree} belongs to project ${cos[i]?.projectId ?? ""}, not ${projectRef}`);
    c = cos[i];
  } else {
    c = cos[byProject(projectRef)];
    if (!c) throw precondition(`project ${projectRef} is not one of thread ${s.id}'s projects (${listed()})`);
  }
  if (!c) throw precondition(`thread ${s.id} has no other checkout to run in`);
  if (c.missing) throw precondition(`checkout ${c.path} of project ${c.projectName || c.projectId} does not exist`);
  const projectId = c.projectId === "workspace" ? "" : c.projectId;
  if (s.state === ThreadState.CLOSING) throw precondition(`thread ${s.id} is closing`);
  if (reserved(s)) throw precondition(`thread ${s.id} is starting; try again in a moment`);
  if (s.state === ThreadState.DISCONNECTED) {
    s.pendingWorktreePath = "";
    w.moveTo(s, projectId, c.path);
  } else if (c.path === s.worktreePath) {
    s.pendingWorktreePath = "";
  } else {
    if (s.pendingWorktreePath === c.path) return s;
    s.pendingWorktreePath = c.path;
    s.moveIn = 2;
  }
  w.publishThread(s);
  return s;
}

/**
 * A start reserved before its process exists (record.reserve): Create's, from its commit to
 * spawn's commit (the setup under way). A spawned process that has not answered the
 * handshake yet is not reserved.
 */
export function reserved(s: MockThread): boolean {
  return s.state === ThreadState.STARTING && settingUp(s);
}

/** changeMembers' refusals: closing, a start reserved. */
function refuseMembersNow(s: MockThread): void {
  if (s.state === ThreadState.CLOSING) throw precondition(`thread ${s.id} is closing`);
  if (reserved(s)) throw precondition(`thread ${s.id} is starting; try again in a moment`);
}

/** The store's checkMembersChange, with its words prefixed. */
function refuseSetChange(w: World, s: MockThread): void {
  try {
    w.refuseSetChange(s);
  } catch (err) {
    if (err instanceof CommandError && !err.message.startsWith("failed precondition: ") && !err.message.startsWith(`thread ${s.id}: `)) throw precondition(err.message);
    if (err instanceof CommandError && err.message.startsWith(`thread ${s.id}: `)) throw new CommandError(err.kind, `thread ${s.id}: failed precondition: ${err.message.slice(`thread ${s.id}: `.length)}`);
    throw err;
  }
}

/** A project by id or name (workspace.ResolveProject), not found in the store's words. */
function projectByRef(w: World, raw: string): string {
  const ref = trimSpace(raw);
  try {
    return resolveProject(w.projects.values(), ref).id;
  } catch (err) {
    if (err instanceof CommandError && err.kind === "invalid") throw invalidArgument(`project ${goQuote(ref)}: ${err.message}`);
    throw notFound(`project ${ref} is not registered`);
  }
}

/** AddProject. */
export function addProject(w: World, id: string, ref: string): MockThread {
  const s = w.thread(id);
  refuseSetChange(w, s);
  const pid = projectByRef(w, ref);
  const name = w.projects.get(pid)?.name ?? pid;
  if (projectsOf(w, s).includes(pid)) throw precondition(`project ${name} is already one of thread ${s.id}'s projects`);
  refuseMembersNow(s);
  try {
    return w.addThreadProject(s, pid);
  } catch (err) {
    if (err instanceof CommandError && err.kind === "unavailable" && !err.message.startsWith("failed precondition: ")) throw precondition(err.message);
    throw err;
  }
}

/** RemoveProject. */
export function removeProject(w: World, id: string, ref: string): MockThread {
  const s = w.thread(id);
  refuseSetChange(w, s);
  const p = w.projects.get(ref) ?? [...w.projects.values()].find((x) => x.name === ref);
  const pid = p?.id ?? ref;
  if (!projectsOf(w, s).includes(pid)) throw precondition(`"${ref}" is not one of thread ${s.id}'s projects (${projectsOf(w, s).join(", ")})`);
  refuseMembersNow(s);
  const name = p?.name ?? pid;
  if (pid === s.projectId) throw precondition(`${name} is where thread ${s.id} runs; run it in another project first (thread run-in)`);
  const pending = s.pendingWorktreePath;
  if (pending && w.checkoutsOf(s).some((c) => c.projectId === pid && c.path === pending)) throw precondition(`thread ${s.id} moves to ${name} once it is idle (thread run-in); move it elsewhere first`);
  return w.removeThreadProject(s, pid);
}

/** SetWorkspace (set_workspace.go). */
export function setWorkspace(w: World, id: string, ref: string): MockThread {
  ref = trimSpace(ref);
  let wsId = "";
  if (ref) {
    const ws = w.workspaces.get(ref) ?? [...w.workspaces.values()].find((x) => x.name.toLowerCase() === ref.toLowerCase());
    if (!ws) throw notFound(`workspace: not found: workspace "${ref}"`);
    wsId = ws.id;
  }
  const s = w.thread(id);
  const r = setupRefusal(s, "given another workspace");
  if (r) throw r;
  if (!s.projectId && s.workspaceId && wsId !== s.workspaceId) throw new CommandError("unavailable", `thread ${s.id}: failed precondition: it runs in workspace ${s.workspaceId}'s folder; move it to one of its projects first (thread run-in)`);
  if (s.workspaceId === wsId) return s;
  s.workspaceId = wsId;
  w.publishThread(s);
  return s;
}

/** Checkouts (checkouts.go): by id, or the thread a path is inside. */
export function checkouts(w: World, id: string, cwd: string): MessageInitShape<typeof ThreadCheckoutsResponseSchema> {
  let s: MockThread | undefined;
  if (trimSpace(id)) {
    s = w.thread(trimSpace(id));
  } else if (cwd) {
    if (!cwd.startsWith("/")) throw invalidArgument(`path "${cwd}" must be absolute`);
    const within = (path: string, root: string) => path === root || path.startsWith(`${root}/`);
    let best = -1;
    for (const t of w.threads.values()) {
      for (const p of [t.worktreePath, ...w.checkoutsOf(t).map((c) => c.path)]) {
        if (p && within(cwd, p) && p.length > best) {
          best = p.length;
          s = t;
        }
      }
    }
    if (!s) throw notFound(`no thread has a checkout holding ${cwd}`);
  } else {
    throw invalidArgument("a thread id or a path inside one of its checkouts is required");
  }
  const t = s;
  const cos = w.checkoutsOf(t);
  let current = -1;
  let depth = -1;
  cos.forEach((c, i) => {
    if (cwd && c.path && (cwd === c.path || cwd.startsWith(`${c.path}/`)) && c.path.length > depth) {
      current = i;
      depth = c.path.length;
    }
  });
  if (current < 0 && !cwd) current = cos.findIndex((c) => c.primary);
  const ws = t.workspaceId ? w.workspaces.get(t.workspaceId) : undefined;
  return {
    thread: w.threadMsg(t),
    workspaceId: t.workspaceId,
    workspaceName: ws?.name ?? "",
    workspaceDir: ws ? w.workspaceDirOf(ws) : "",
    checkouts: cos.map((c, i) => {
      const wt = w.projects.get(c.projectId)?.worktrees.find((x) => x.path === c.path);
      return {
        projectId: c.projectId,
        projectName: c.projectName,
        path: c.path,
        branch: c.branch,
        primary: c.primary,
        missing: c.missing,
        current: i === current,
        git: c.git,
        worktreeMode: c.worktreeMode,
        head: c.head,
        detached: c.detached,
        isMain: c.isMain,
        createdBranch: c.createdBranch,
        moved: c.moved,
        ...(wt && c.git ? { status: { ...wt.status, refreshedAt: timestampFromDate(new Date()) } } : {}),
      };
    }),
  };
}

/** workspace.Slug. */
function slug(name: string): string {
  let s = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (s.length > 60) s = s.slice(0, 60).replace(/-+$/, "");
  return s;
}

/** validateRef (newworktree.go): no leading "-", at most 250 bytes, no white space (unicode.IsSpace) or control character. */
export function validRef(ref: string): boolean {
  return ref === "" || !(ref.startsWith("-") || Buffer.byteLength(ref) > 250 || /[\p{White_Space}\p{Cc}]/u.test(ref));
}

/** The branch CheckPlacement names (newBranchChoice, existingBranchChoice, knownBranch). */
function placementBranch(w: World, flag: string, gitIds: readonly string[]): { branch: string; known: boolean } {
  flag = trimSpace(flag);
  if (!flag) return { branch: "", known: false };
  if (flag.includes("/")) {
    if (!validRef(flag)) throw invalidArgument(`branch ${goQuote(flag)}`);
    return { branch: flag, known: true };
  }
  const hint = slug(flag);
  if (!hint) throw invalidArgument(`branch ${goQuote(flag)} has no ASCII letters or digits to make a branch name from; type the whole branch with a slash (for example feat/${flag}) to use it as written`);
  const exists = validRef(flag) && gitIds.some((id) => {
    const p = w.projects.get(id);
    return p !== undefined && (p.worktrees.some((x) => x.branch === flag) || (p.branches ?? []).includes(flag));
  });
  if (exists) return { branch: flag, known: true };
  const mode = w.settings.value("projects.branch_naming") || "semantic";
  if (mode === "prefix") {
    const prefix = (w.settings.value("projects.branch_prefix") || "").replace(/^[/ ]+|[/ ]+$/g, "");
    return { branch: prefix ? `${prefix}/${hint}` : hint, known: true };
  }
  return { branch: "", known: false };
}

/**
 * The semantic branch types the naming prompt offers (branchname.go BranchTypes) and the
 * words the mock's namer stand-in reads each from: the prompt's first word found here picks
 * the type, as a model would from what the task does; none found is chore (defaultBranchType).
 */
const BRANCH_TYPE_WORDS: Record<string, string> = {
  ...Object.fromEntries(["fix", "fixes", "bug", "broken", "crash", "crashes", "repair", "resolve", "stop", "restore"].map((w) => [w, "fix"])),
  ...Object.fromEntries(["add", "implement", "support", "introduce", "allow", "enable", "create", "new", "feat", "feature"].map((w) => [w, "feat"])),
  ...Object.fromEntries(["doc", "docs", "document", "readme", "changelog"].map((w) => [w, "docs"])),
  ...Object.fromEntries(["test", "tests", "spec", "specs", "e2e", "coverage"].map((w) => [w, "test"])),
  ...Object.fromEntries(["refactor", "rename", "extract", "simplify", "restructure", "split", "move", "inline"].map((w) => [w, "refactor"])),
  ...Object.fromEntries(["perf", "speed", "faster", "optimize", "optimise", "slow"].map((w) => [w, "perf"])),
  ...Object.fromEntries(["ci", "workflow", "workflows", "pipeline"].map((w) => [w, "ci"])),
  ...Object.fromEntries(["build", "makefile", "bundle", "compile"].map((w) => [w, "build"])),
};

/** The type the namer stand-in gives a semantic branch for a prompt's slug. */
export function branchType(named: string): string {
  for (const word of named.split("-")) {
    const t = BRANCH_TYPE_WORDS[word];
    if (t) return t;
  }
  return "chore";
}

/**
 * The branch a new worktree gets (branchname.go: newBranchChoice, existingBranchChoice,
 * composeBranch, pickBranch). `flag` is --branch: with a slash, or naming a branch one of
 * the projects has (locally or on origin), it is the branch as typed; else its slug wins
 * over the namer's. The mock's namer stand-in answers `named` (the prompt's slug) with a
 * type read from it (branchType), so a semantic branch is <type>/<slug>, the type chosen
 * for a slug the user gave too; custom mode keeps its model-less shape (cf/<hint>). A
 * generated branch that is taken gets -2..-9; nothing usable is cf/<id>.
 */
export function newBranchName(w: World, flag: string, named: string, id: string, projects: readonly { git?: boolean; worktrees: { branch: string }[]; branches?: string[]; id: string }[]): string {
  flag = trimSpace(flag);
  const git = projects.filter((p) => p.git !== false);
  const has = (b: string) => git.some((p) => p.worktrees.some((x) => x.branch === b) || (p.branches ?? []).includes(b) || w.listRefs(p.id).refs.includes(`origin/${b}`));
  if (flag.includes("/")) {
    if (!validRef(flag)) throw invalidArgument(`branch ${goQuote(flag)}`);
    return flag;
  }
  let hint = "";
  if (flag) {
    hint = slug(flag);
    if (!hint) throw invalidArgument(`branch ${goQuote(flag)} has no ASCII letters or digits to make a branch name from; type the whole branch with a slash (for example feat/${flag}) to use it as written`);
    if (validRef(flag) && has(flag)) return flag;
  }
  const mode = w.settings.value("projects.branch_naming") || "semantic";
  const s = hint || named;
  let b = "";
  if (mode === "custom") b = hint ? `cf/${hint}` : "";
  else if (s && mode === "prefix") {
    const prefix = (w.settings.value("projects.branch_prefix") || "").replace(/^[/ ]+|[/ ]+$/g, "");
    b = prefix ? `${prefix}/${s}` : s;
  } else if (s) b = `${branchType(named)}/${s}`;
  if (!b) return `cf/${id}`;
  if (hint) return b;
  for (let i = 1; i <= 9; i++) {
    const c = i > 1 ? `${b}-${String(i)}` : b;
    if (!has(c)) return c;
  }
  return `cf/${id}`;
}

/** CheckPlacement (placement_check.go). */
export function checkPlacement(w: World, refs: readonly string[], branch: string, checkoutMode: boolean): MessageInitShape<typeof CheckPlacementResponseSchema> {
  const ids: string[] = [];
  for (const item of refs) {
    const ref = trimSpace(item.split(":")[0] ?? "");
    if (!ref) continue;
    const pid = projectByRef(w, ref);
    if (ids.includes(pid)) throw invalidArgument(`project ${ref} is listed twice`);
    ids.push(pid);
  }
  if (ids.length === 0) throw invalidArgument("a project is required");
  const sorted = [...ids].sort();
  const gitIds = sorted.filter((id) => w.projects.get(id)?.git !== false);
  if (checkoutMode || gitIds.length === 0) return w.checkPlacement(ids, branch, checkoutMode);
  const { branch: b, known } = placementBranch(w, branch, gitIds);
  const rep = w.checkPlacement(ids, known ? b : "", false);
  return { ...rep, branch: known ? b : "", branchNamedAtCreate: !known, members: rep.members.map((m) => (m.outcome === PlacementOutcome.NEW && !known ? { projectId: m.projectId, projectName: m.projectName, outcome: m.outcome } : m)) };
}

// ---- Setup ---------------------------------------------------------------------------------

/** RetrySetup's refusals, then World.retrySetup. */
export function retrySetup(w: World, id: string, by: string): MockThread {
  const s = w.thread(id);
  if (!s.setup || s.setup.phase === ThreadSetupPhase.DONE || s.setup.phase === ThreadSetupPhase.UNSPECIFIED) throw precondition(`thread ${s.id} has no setup to try again`);
  if (settingUp(s)) throw precondition(`thread ${s.id} is still being set up`);
  refuseHeld(w, s, by, true, false, "retry the setup of");
  w.retrySetup(s.id);
  return s;
}

/** CancelSetup: the thread and the worktrees kept for the work in them. */
export function cancelSetup(w: World, id: string): { s: MockThread; kept: string[] } {
  const s = w.thread(id);
  if (!s.setup || s.setup.phase === ThreadSetupPhase.UNSPECIFIED) throw precondition(`thread ${s.id} has no setup to cancel`);
  if (s.setup.phase === ThreadSetupPhase.DONE) throw precondition(`thread ${s.id} finished its setup: it was too late to cancel it, and Claude is starting; interrupt it instead`);
  if (!settingUp(s)) throw precondition(`thread ${s.id}'s setup is not running`);
  try {
    w.cancelSetup(s.id);
  } catch (err) {
    if (err instanceof CommandError && !err.message.startsWith("failed precondition: ")) throw precondition(err.message);
    throw err;
  }
  return { s, kept: [] };
}

/** DiscardSetup: what the composer gets back. */
export function discardSetup(w: World, id: string): { json: string; queued: number } {
  const s = w.thread(id);
  if (!s.setup || (s.setup.phase !== ThreadSetupPhase.FAILED && s.setup.phase !== ThreadSetupPhase.CANCELLED)) throw precondition(`only a failed or canceled setup can be discarded; thread ${s.id} has none`);
  const queued = s.setupHold?.queued.length ?? 0;
  return { json: w.discardSetup(s.id), queued };
}

// ---- Metadata, flags, reseed, restart --------------------------------------------------------

/** CleanLabel. */
function cleanLabel(l: string): string {
  l = trimSpace(l).toLowerCase();
  if (!l || runeCount(l) > 40) throw invalidArgument(`label "${l}" must have 1 to 40 characters`);
  if (!/^[a-z0-9\-_./]+$/.test(l)) throw invalidArgument(`label "${l}" may only have lowercase letters, digits, -, _, . and /`);
  return l;
}

/** CleanLabels: sorted, deduplicated, at most 32. */
export function cleanLabels(labels: readonly string[]): string[] {
  const out = [...new Set(labels.map(cleanLabel))].sort();
  if (out.length > 32) throw invalidArgument(`${String(out.length)} labels; at most 32`);
  return out;
}

/** CleanBrief. */
export function cleanBrief(b: string): string {
  b = trimSpace(b);
  if (b.includes("\0")) throw invalidArgument("brief contains a NUL byte");
  const n = runeCount(b);
  if (n > 500) throw invalidArgument(`brief is ${String(n)} characters; at most 500`);
  return b;
}

/** Label: clear, then remove, then add. */
export function label(w: World, id: string, add: readonly string[], removeLabels: readonly string[], clear: boolean): MockThread {
  const s = w.thread(id);
  const a = cleanLabels(add);
  const r = cleanLabels(removeLabels);
  const kept = clear ? [] : s.labels.filter((l) => !r.includes(l));
  s.labels = cleanLabels([...kept, ...a]);
  w.publishThread(s);
  return s;
}

/** A plugin's flag on a thread: an active notification keyed flag:<thread>[:until-seen]. */
export interface Flag {
  id: string;
  source: string;
  level: string;
  title: string;
  updatedAt: Date;
  untilSeen: boolean;
  status: string;
}

/** FlagsOn. */
export function flagsOn(w: World, threadId: string, source: string): Flag[] {
  return w.notifications
    .json()
    .notifications.filter((n) => n.state === "active" && n.source !== "command" && (source === "" || n.source === source))
    .flatMap((n) => {
      if (!n.key.startsWith("flag:")) return [];
      const rest = n.key.slice("flag:".length);
      const untilSeen = rest.endsWith(":until-seen");
      const tid = untilSeen ? rest.slice(0, -":until-seen".length) : rest;
      return tid === threadId && tid !== "" ? [{ id: n.id, source: n.source, level: n.level, title: n.title, updatedAt: n.arrivedAt ?? new Date(0), untilSeen, status: n.status }] : [];
    });
}

/** ClearFlags: dismisses them as the user would. */
export async function clearFlags(w: World, id: string, plugin: string): Promise<{ s: MockThread; cleared: number }> {
  const s = w.thread(id);
  const flags = flagsOn(w, s.id, plugin);
  if (flags.length === 0) throw notFound(`thread ${id} has ${plugin ? `no flag of plugin ${plugin}` : "no flags"}`);
  for (const f of flags) await Promise.resolve(w.invoke("notification.dismiss", undefined, { id: f.id }, true));
  return { s, cleared: flags.length };
}

/** Reseed (resident.go): a new session from the next message. */
/** cleanSeed (resident.go): the append and prefix within their bounds and without NUL, the add-dirs absolute. */
export function cleanSeed(prompt: string, dirs: readonly string[], prefix: string): void {
  const bytes = (x: string) => new TextEncoder().encode(x).length;
  if (bytes(prompt) > 64 << 10) throw invalidArgument(`the system prompt append has ${String(bytes(prompt))} bytes (at most ${String(64 << 10)})`);
  if (bytes(prefix) > 256 << 10) throw invalidArgument(`the prefix has ${String(bytes(prefix))} bytes (at most ${String(256 << 10)})`);
  if (prompt.includes("\0") || prefix.includes("\0")) throw invalidArgument("the seed contains a NUL byte");
  for (const d of dirs) if (trimSpace(d) !== "" && !trimSpace(d).startsWith("/")) throw invalidArgument(`add-dir ${goQuote(trimSpace(d))} is not an absolute path`);
}

export function reseed(w: World, id: string, prefix = ""): { s: MockThread; stopped: boolean; t: Thread } {
  const s = w.thread(id);
  // applySeed and resetContext (reseed.go): the prefix waits for the first message, the context size goes.
  s.epoch = Math.max(s.epoch, 1) + 1;
  s.seedPending = prefix !== "";
  s.seedPrefix = prefix || undefined;
  s.transcriptMissing = false;
  s.contextTokens = 0;
  s.contextModel = "";
  s.lastResultAt = null;
  let stopped = false;
  let t: Thread | null = null;
  if (s.state === ThreadState.CONNECTED || s.state === ThreadState.STARTING) {
    // onReseed: pending, and Claude stops now unless something holds it (reseedHoldOf: starting, a restart's
    // new process starting, a turn, an open request).
    if (s.state === ThreadState.STARTING || w.logs.isRestarting(s.id) || midTurnOf(msgOf(w, s)) !== "") {
      s.reseedPending = true;
    } else {
      // beginClose: the answer is the thread closing, its reseed pending until the process is gone (finish).
      s.reseedPending = true;
      w.publishThread(s);
      const state = s.state;
      s.state = ThreadState.CLOSING;
      t = msgOf(w, s);
      s.state = state;
      w.stopThread(s.id, "reseed", 0);
      s.reseedPending = false;
      stopped = true;
    }
  }
  w.publishThread(s);
  return { s, stopped, t: t ?? msgOf(w, s) };
}

/** Restart: only a running Claude restarts. */
export function restart(w: World, id: string): { s: MockThread; restarted: boolean } {
  const s = w.thread(id);
  const restarted = w.restartThread(s.id);
  return { s, restarted };
}

/** PullRequestOwner (prlink_owner.go LinkOwner): up the child links to the thread that linked it itself. */
export function pullRequestOwner(w: World, id: string, slugs: readonly string[], n: number): string {
  w.thread(id);
  const seen = new Set([id]);
  for (let cur = id, hops = 0; ; hops++) {
    const t = w.threads.get(cur);
    if (!t) return id;
    const l = t.linkedPullRequests.find((x) => x.number === n && slugs.some((sl) => trimSpace(sl) !== "" && trimSpace(sl).toLowerCase() === x.slug.toLowerCase()));
    if (!l) return id;
    if (!l.via) return cur;
    if (seen.has(l.via) || hops >= 8) return id;
    seen.add(l.via);
    cur = l.via;
  }
}

/** StopShell: a background shell the thread runs, stopped. */
export function stopShell(w: World, id: string, taskId: string): MockThread {
  const s = w.thread(id);
  try {
    w.logs.stopShell(id, taskId);
  } catch (err) {
    if (err instanceof CommandError && err.kind === "notfound") throw notFound(`thread not found: ${err.message}`);
    throw err;
  }
  return s;
}

const REPORT_STATUS: Record<string, ThreadReportStatus> = {
  done: ThreadReportStatus.DONE,
  blocked: ThreadReportStatus.BLOCKED,
  failed: ThreadReportStatus.FAILED,
  progress: ThreadReportStatus.PROGRESS,
  finished: ThreadReportStatus.FINISHED,
};

/**
 * POST /__mock/thread/facts: sets the facts only the daemon's other parts fill on a thread
 * (internal/api/thread_lifecycle.go's threadToProto): the last report (report=done|blocked|failed|
 * progress|finished, summary, data, ago seconds; report=none clears it), budget, pluginEnvStale with
 * pluginEnvChange, wakePending, reseedPending, seedPending. A parameter left out keeps its value.
 */
export function setThreadFacts(w: World, id: string, q: URLSearchParams): void {
  const s = w.thread(id);
  const report = q.get("report");
  if (report === "none") s.report = undefined;
  else if (report !== null) {
    const status = REPORT_STATUS[report];
    if (status === undefined) throw new CommandError("invalid", "report must be done, blocked, failed, progress, finished or none");
    s.report = { status, summary: q.get("summary") ?? "", data: q.get("data") ?? "", at: new Date(Date.now() - Number(q.get("ago") ?? 0) * 1000) };
  }
  const budget = q.get("budget");
  if (budget !== null) s.budgetUsd = Number(budget) || undefined;
  const flag = (name: string): boolean | undefined => (q.has(name) ? q.get(name) !== "false" : undefined);
  const stale = flag("pluginEnvStale");
  if (stale !== undefined) s.pluginEnvStale = stale;
  if (q.has("pluginEnvChange")) s.pluginEnvChange = q.get("pluginEnvChange") ?? "";
  s.wakePending = flag("wakePending") ?? s.wakePending;
  s.reseedPending = flag("reseedPending") ?? s.reseedPending;
  s.seedPending = flag("seedPending") ?? s.seedPending;
  w.publishThread(s);
}

/** utf8.RuneCountInString. */
export function runeCount(s: string): number {
  return Array.from(s).length;
}

/** Whether s has a control character (unicode.IsControl: C0, DEL and C1). */
export function hasControl(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || (c >= 0x7f && c < 0xa0)) return true;
  }
  return false;
}
