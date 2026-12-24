/**
 * The words thread lifecycle commands print, ported from internal/command (the daemon's
 * commands_thread_*.go, snooze_time.go, auto_saved.go, uncommitted.go): pure functions of
 * Thread messages and plain values, so a command's text is the daemon's.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import { timestampDate, type Timestamp } from "@bufbuild/protobuf/wkt";
import type { RemovedThread, SnoozeEventsResponse, Thread } from "../../src/gen/codefoundry/v1/thread_lifecycle_pb";
import type { Worktree, WorktreeListResult } from "../../src/pagelib/operations";
import { ThreadKind, ThreadReportStatus, ThreadSetupPhase, ThreadState, ThreadStatus } from "../../src/gen/codefoundry/v1/thread_lifecycle_pb";
import type { InvokeOut } from "../gitops";
import { kindOf } from "../artifacts";
import { CommandError } from "../errors";
import { goQuote } from "../invoke";
import { fields, trimSpace } from "../goStrings";
import { removedRecord } from "../publicRecords";

/** plural: "1 thread", "2 threads". */
export function plural(n: number, word: string): string {
  return n === 1 ? `1 ${word}` : `${String(n)} ${word}s`;
}

/** threadLabel: "name (id)" or just the id. */
export function threadLabel(s: Pick<Thread, "id" | "name">): string {
  return s.name ? `${s.name} (${s.id})` : s.id;
}

/** threadNameOrID. */
export function threadNameOrId(s: Pick<Thread, "id" | "name">): string {
  return s.name || s.id;
}

/** confirmListMax / listSome: the first 10, then "and N more". */
export function listSome(items: readonly string[]): string {
  if (items.length <= 10) return items.join(", ");
  return `${items.slice(0, 10).join(", ")} and ${String(items.length - 10)} more`;
}

/** ThreadsResult: thread.remove / archive / snooze / unread given ids. */
export interface ThreadsResult {
  done: string[];
  failed: { id: string; error: string }[];
  deferred?: string[];
}

/** An InvokeOut with the exit status the daemon's Result carries. */
export type InvokeResult = InvokeOut & { exitCode?: number };

/** A command's result: its message and its JSON (protojson for a message, JSON otherwise). */
export function result(message: string, json?: unknown, warnings?: string[]): InvokeResult {
  return { message, resultJson: json === undefined ? "" : typeof json === "string" ? json : JSON.stringify(json), ...(warnings && warnings.length > 0 ? { warnings } : {}) };
}

/**
 * err.Error() of a backend call: the daemon's commands call the API handlers, whose errors
 * are Connect errors, "<code>: <message>".
 */
export function connectErrorText(err: unknown): string {
  if (err instanceof CommandError) return `${{ unavailable: "failed_precondition", invalid: "invalid_argument", notfound: "not_found" }[err.kind]}: ${err.message}`;
  if (err instanceof ConnectError) return `${Code[err.code].replace(/[A-Z]/g, (c, i: number) => (i > 0 ? "_" : "") + c.toLowerCase())}: ${err.rawMessage}`;
  return err instanceof Error ? err.message : String(err);
}

/** oneThread: the --json of a command that takes ids, given one thread, which it did. */
export function oneThread(id: string): ThreadsResult {
  return { done: [id], failed: [], deferred: [] };
}

/** eachThread: every id, past failures; "<verb> 3 threads: a, b, c", then the failures, exit 1. */
export function eachThread(ids: readonly string[], verb: string, act: (id: string) => void): { out: InvokeResult; res: ThreadsResult } {
  const res: ThreadsResult = { done: [], failed: [], deferred: [] };
  for (const id of ids) {
    try {
      act(id);
      res.done.push(id);
    } catch (err) {
      res.failed.push({ id, error: connectErrorText(err) });
    }
  }
  const lines: string[] = [];
  if (res.done.length > 0) lines.push(`${verb} ${plural(res.done.length, "thread")}: ${res.done.join(", ")}`);
  if (res.failed.length === 0) return { out: result(lines.join("\n"), res), res };
  lines.push(`failed on ${plural(res.failed.length, "thread")}:`);
  for (const f of res.failed) lines.push(`  ${f.id}: ${f.error}`);
  return { out: { ...result(lines.join("\n"), res), exitCode: 1 }, res };
}

/** afterCount: tail after the first line's count ("snoozed 2 threads until …: a, b"). */
export function afterCount(out: InvokeResult, res: ThreadsResult, verb: string, tail: string): InvokeResult {
  const n = res.done.length;
  if (n === 0 || !tail) return out;
  const head = `${verb} ${plural(n, "thread")}`;
  return { ...out, message: head + tail + (out.message.startsWith(head) ? out.message.slice(head.length) : out.message) };
}

// ---- Mid-turn and background work (commands_thread_archive.go) --------------------

/** midTurn. */
export function midTurn(s: Thread): string {
  if (s.state === ThreadState.STARTING) return "Claude is still working";
  if (s.state !== ThreadState.CONNECTED) return "";
  if (s.status === ThreadStatus.NEEDS_ATTENTION && (s.statusReason.startsWith("permission:") || s.statusReason.startsWith("question:"))) return "Claude is waiting on your answer";
  if (s.status === ThreadStatus.BUSY) return "Claude is still working";
  return "";
}

/** backgroundWork: "1 background agent and 2 shells"; "" for none. */
export function backgroundWork(agents: number, shells: number): string {
  if (agents > 0 && shells > 0) return `${plural(agents, "background agent")} and ${plural(shells, "shell")}`;
  if (agents > 0) return plural(agents, "background agent");
  if (shells > 0) return plural(shells, "background shell");
  return "";
}

/** backgroundRunning. */
export function backgroundRunning(agents: number, shells: number): string {
  return `${backgroundWork(agents, shells)} ${agents + shells === 1 ? "is" : "are"} running`;
}

/** archiveInterrupts: what archiving (or snoozing, restarting) s cuts off, and what that ends. */
export function archiveInterrupts(s: Thread): { why: string; ends: string } {
  if (s.setup?.background && s.setup.phase === ThreadSetupPhase.RUNNING) return { why: "", ends: "" };
  const why = midTurn(s);
  if (why) return { why, ends: "ends the turn" };
  if (s.state !== ThreadState.CONNECTED) return { why: "", ends: "" };
  const agents = s.backgroundAgentsRunning;
  const shells = s.backgroundShellsRunning;
  if (agents + shells === 0) {
    if (s.backgroundWakePending) return { why: "Claude is about to report background work that just finished", ends: "loses that report" };
    return { why: "", ends: "" };
  }
  return { why: backgroundRunning(agents, shells), ends: agents + shells === 1 ? "stops it" : "stops them" };
}

/** forkToKeep. */
const FORK_TO_KEEP = "fork it first (Fork Thread).";

/** hiddenWorkingText. */
export function hiddenWorkingText(n: number): string {
  if (n === 1) return `1 hidden child thread is still working; archiving ends its turn and archives it too. To keep its work, ${FORK_TO_KEEP}`;
  return `${String(n)} hidden child threads are still working; archiving ends their turns and archives them too. To keep the work of one, ${FORK_TO_KEEP}`;
}

/** removeOneWhat / removeManyWhat. */
export const REMOVE_ONE_WHAT = "Claude stops if it runs; the thread is deleted with its conversation and terminals.";
export const REMOVE_MANY_WHAT = "Claude stops in each that runs; they are deleted with their conversations and terminals";

/** deletedFilesText: the files of artifacts that go with the threads removed, by name. */
export function deletedFilesText(files: readonly string[]): string {
  const kinds = files.map((f) => ({ page: "page", document: "document", images: "image" })[kindOf([f])]);
  const names = files.map((f) => f.slice(f.lastIndexOf("/") + 1)), pages = kinds.includes("page");
  if (names.length === 0) return "";
  if (names.length === 1) return `The ${kinds[0] ?? ""} ${names[0] ?? ""} is deleted too${pages ? ", with anything saved in it" : ""}.`;
  const what = new Set(kinds).size === 1 ? kinds[0] ?? "" : "file";
  return `${String(names.length)} ${what}s are deleted too${pages ? ", with anything saved in them" : ""}: ${listSome(names)}.`;
}

/** removedAlongText. */
export function removedAlongText(hidden: number, working: number): string {
  if (hidden === 0) return "";
  let what = hidden === 1 ? "1 hidden child thread below it is" : `${String(hidden)} hidden child threads below it are`;
  if (working === 0) {
    // nothing
  } else if (working === hidden && hidden === 1) what += " still working, and is";
  else if (working === hidden) what += " still working, and are";
  else what += ` (${String(working)} still working)`;
  const keep = hidden === 1 ? `To keep its work, ${FORK_TO_KEEP}` : `To keep the work of one, ${FORK_TO_KEEP}`;
  return `${what} removed too. ${keep}`;
}

/** subtreeName: "Lead" at 0, "↳ Lead" at 1, "  ↳ Worker" at 2. */
export function subtreeName(name: string, depth: number): string {
  if (depth <= 0) return name;
  return `${"  ".repeat(depth - 1)}↳ ${name}`;
}

/** subtreeConfirmText. */
export function subtreeConfirmText(targets: Thread[], rootName: string, includeRoot: boolean): string {
  const ids = targets.map((s) => s.id);
  const busy = targets.flatMap((s) => {
    const { why } = archiveInterrupts(s);
    return why ? [`${threadNameOrId(s)} (${why})`] : [];
  });
  let where = `under ${rootName}`;
  if (includeRoot) where += ` (${rootName} too)`;
  const msg =
    targets.length === 1 ? `Archive 1 thread ${where}? It is closed and listed apart: ${ids[0] ?? ""}.` : `Archive ${plural(targets.length, "thread")} ${where}? They are closed and listed apart: ${listSome(ids)}.`;
  if (busy.length === 0) return msg;
  if (busy.length === 1) return `${msg} 1 of them is busy: ${busy[0] ?? ""}; archiving ends its turn or stops its background work.`;
  return `${msg} ${String(busy.length)} of them are busy: ${listSome(busy)}; archiving ends their turns and stops their background work.`;
}

// ---- Numbers and times -------------------------------------------------------------

/** formatUSD. */
export function formatUsd(v: number): string {
  if (v > 0 && v < 0.01) return `$${v.toFixed(4)}`;
  return `$${v.toFixed(2)}`;
}

/** formatBudget. */
export function formatBudget(usd: number): string {
  if (usd >= 0.01 || usd === 0) return `$${usd.toFixed(2)}`;
  return `$${String(usd)}`;
}

const trimZero = (s: string) => (s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s);

/** formatTokens. */
export function formatTokens(n: number): string {
  if (n < 1_000) return String(n);
  if (n < 1_000_000) return `${trimZero((n / 1e3).toFixed(1))}K`;
  if (n < 1_000_000_000) return `${trimZero((n / 1e6).toFixed(1))}M`;
  return `${trimZero((n / 1e9).toFixed(2))}B`;
}

/** Go's time.Duration.String for whole minutes and more ("1h30m0s", "45m0s"). */
function goDuration(ms: number): string {
  const total = Math.round(ms / 60_000) * 60;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  if (total === 0) return "0s";
  return h > 0 ? `${String(h)}h${String(m)}m0s` : `${String(m)}m0s`;
}

/** spanWords. */
export function spanWords(ms: number): string {
  const hour = 3_600_000;
  const day = 24 * hour;
  for (const u of [
    { len: 30 * day, one: "month", many: "months" },
    { len: 7 * day, one: "week", many: "weeks" },
    { len: day, one: "day", many: "days" },
    { len: hour, one: "hour", many: "hours" },
  ]) {
    if (ms >= u.len && ms % u.len === 0) {
      const n = ms / u.len;
      return n === 1 ? `1 ${u.one}` : `${String(n)} ${u.many}`;
    }
  }
  return goDuration(ms);
}

/** autoSavedWords. */
export function autoSavedWords(afterMs: number): string {
  return afterMs > 0 ? ` automatically, after ${spanWords(afterMs)} without activity` : "";
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** time.DateTime in the local zone: "2006-01-02 15:04:05". */
export function localDateTime(d: Date): string {
  return `${String(d.getFullYear())}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

const ts = (t: Timestamp | undefined): Date | undefined => (t ? timestampDate(t) : undefined);

/** age: "now", "42s", "5m", "3h", "2d". */
export function age(t: Date | undefined, now: Date): string {
  if (!t || t.getTime() <= 999) return "-";
  const d = now.getTime() - t.getTime();
  if (d < 1000) return "now";
  if (d < 60_000) return `${String(Math.floor(d / 1000))}s`;
  if (d < 3_600_000) return `${String(Math.floor(d / 60_000))}m`;
  if (d < 48 * 3_600_000) return `${String(Math.floor(d / 3_600_000))}h`;
  return `${String(Math.floor(d / 86_400_000))}d`;
}

// ---- tabwriter ---------------------------------------------------------------------

/**
 * text/tabwriter with padchar ' ' and no flags: each line's tab-terminated cells are
 * aligned in column blocks (consecutive lines with that column), padded to the widest
 * cell plus padding; the text after a line's last tab is not aligned.
 */
export function tabwrite(lines: readonly string[], minwidth: number, padding: number): string {
  const cells = lines.map((l) => l.split("\t"));
  const width = (s: string) => Array.from(s).length;
  const out: string[] = [];
  const widths: number[] = [];
  const write = (from: number, to: number) => {
    for (let i = from; i < to; i++) {
      const line = cells[i] ?? [];
      let s = "";
      line.forEach((c, j) => {
        s += j < widths.length && j < line.length - 1 ? c + " ".repeat(Math.max(0, (widths[j] ?? 0) - width(c))) : c;
      });
      out.push(s);
    }
  };
  const format = (line0: number, line1: number) => {
    const column = widths.length;
    let start = line0;
    for (let i = line0; i < line1; i++) {
      if (column >= (cells[i]?.length ?? 0) - 1) continue;
      write(start, i);
      start = i;
      let w = minwidth;
      for (; i < line1; i++) {
        const line = cells[i] ?? [];
        if (column >= line.length - 1) break;
        w = Math.max(w, width(line[column] ?? "") + padding);
      }
      widths.push(w);
      format(start, i);
      widths.pop();
      start = i;
      i--;
    }
    write(start, line1);
  };
  format(0, cells.length);
  return out.join("\n");
}

// ---- thread.list (commands_thread_list.go) -----------------------------------------

/** waitingWord: "waiting (on 2 children)"; undefined for a reason that is not a waiting one. */
export function waitingWord(reason: string): string | undefined {
  if (reason !== "waiting" && !reason.startsWith("waiting on ")) return undefined;
  const counts = [0, 0, 0, 0];
  const nouns: [string, string][] = [
    ["child thread", "child threads"],
    ["thread", "threads"],
    ["subagent", "subagents"],
    ["shell", "shells"],
  ];
  const rest = reason.startsWith("waiting on ") ? reason.slice("waiting on ".length) : reason;
  for (const part of rest.split(" and ")) {
    const sp = part.indexOf(" ");
    const n = Number(sp < 0 ? part : part.slice(0, sp));
    if (!Number.isInteger(n) || sp < 0) continue;
    const noun = part.slice(sp + 1);
    nouns.forEach(([one, many], i) => {
      if (noun === one || noun === many) counts[i] = n;
    });
  }
  const words: [string, string][] = [
    ["child", "children"],
    ["thread", "threads"],
    ["subagent", "subagents"],
    ["shell", "shells"],
  ];
  const parts = counts.flatMap((n, i) => (n === 1 ? [`1 ${words[i]?.[0] ?? ""}`] : n > 1 ? [`${String(n)} ${words[i]?.[1] ?? ""}`] : []));
  return parts.length === 0 ? "waiting" : `waiting (on ${parts.join(" and ")})`;
}

/** noStatusWord. */
function noStatusWord(s: Thread): string {
  return s.state === ThreadState.DISCONNECTED ? "not started" : "starting";
}

/** threadStatusWord. */
export function threadStatusWord(s: Thread): string {
  let w: string;
  switch (s.status) {
    case ThreadStatus.BUSY:
      return "busy";
    case ThreadStatus.IDLE:
      return waitingWord(s.statusReason) ?? "idle";
    case ThreadStatus.NEEDS_ATTENTION:
      w = "attention";
      break;
    case ThreadStatus.ERROR:
      w = "error";
      break;
    default:
      return noStatusWord(s);
  }
  return s.statusReason ? `${w} (${s.statusReason})` : w;
}

/** waitStatus: thread.get's status line. */
export function waitStatus(s: Thread): string {
  let st = ThreadStatus[s.status].toLowerCase().replaceAll("_", " ");
  if (s.status === ThreadStatus.UNSPECIFIED) {
    st = noStatusWord(s);
    if (st === "not started") return st;
  }
  if (s.statusReason) st += ` (${s.statusReason})`;
  if (s.state === ThreadState.DISCONNECTED) st += ", disconnected";
  if (s.setup?.phase === ThreadSetupPhase.FAILED) st += `: ${s.setup.error}`;
  return st;
}

/** The project facts threadPlace reads. */
export interface PlaceProject {
  id: string;
  name: string;
  worktrees: { path: string; branch: string }[];
}

/** threadPlace. */
export function threadPlace(s: Thread, projects: readonly PlaceProject[], workspaces: Record<string, string>): string {
  if (!s.projectId && !s.workspaceId) return "no project";
  if (!s.projectId && workspaces[s.workspaceId]) return workspaces[s.workspaceId] ?? "";
  const r = projects.find((p) => p.id === s.projectId);
  if (r) {
    const w = r.worktrees.find((x) => x.path === s.worktreePath && x.branch);
    return w ? `${r.name}@${w.branch}` : r.name;
  }
  return s.projectId || (s.worktreePath.split("/").pop() ?? "");
}

/** reportStatusName. */
export function reportStatusName(s: ThreadReportStatus): string {
  switch (s) {
    case ThreadReportStatus.DONE:
      return "done";
    case ThreadReportStatus.BLOCKED:
      return "blocked";
    case ThreadReportStatus.FAILED:
      return "failed";
    case ThreadReportStatus.PROGRESS:
      return "progress";
    case ThreadReportStatus.FINISHED:
      return "finished";
    default:
      return "";
  }
}

/** residentMark. */
function residentMark(s: Thread): string {
  return s.kind === ThreadKind.RESIDENT ? `resident ${s.residentName}` : "";
}

/** creatorName: the creator's current name, else the recorded one, and whether it exists. */
export function creatorName(s: Thread, names: Map<string, string>): { name: string; exists: boolean } {
  const by = s.createdBy;
  if (names.has(by)) return { name: names.get(by) || by, exists: true };
  return { name: s.createdByName || by, exists: false };
}

/** removedListLine. */
function removedListLine(r: RemovedThread, names: Map<string, string>, now: Date): string {
  let line = `${r.id}\t-\t${r.name || "(unnamed)"}\t-\t${age(ts(r.removedAt), now)}  [removed]`;
  if (r.createdBy) line += `  ↳ ${names.get(r.createdBy) || r.createdBy}`;
  return line;
}

/** The ThreadFilter fields formatThreadList reads. */
export interface ListShape {
  owner: string;
  all: boolean;
  includeArchived: boolean;
  descendantsOf: string;
  limit: number;
}

/** formatThreadList. */
export function formatThreadList(threads: Thread[], removed: RemovedThread[], projects: readonly PlaceProject[], workspaces: Record<string, string>, names: Map<string, string>, f: ListShape, now: Date): string {
  if (threads.length === 0 && removed.length === 0) {
    if (f.owner) return "no threads";
    if (!f.all && !f.includeArchived) return "no threads (archived threads are left out; --archived include adds them)";
    return "no threads";
  }
  const tree = f.descendantsOf !== "";
  let cost = 0;
  const lines: string[] = [];
  for (const s of threads) {
    let name = s.name || "(unnamed)";
    if (s.isCaller) name += " (you)";
    if (tree) name = subtreeName(name, s.depth ?? 0);
    let line = `${s.id}\t${threadStatusWord(s)}\t${name}\t${threadPlace(s, projects, workspaces)}\t${age(ts(s.lastActivityAt) ?? ts(s.createdAt), now)}`;
    if (tree) {
      line += `\t${formatUsd(s.costUsd)}`;
      cost += s.costUsd;
    }
    const marks: string[] = [];
    if (s.transcriptMissing) marks.push("transcript deleted");
    if (s.archivedAt) marks.push("archived");
    if (s.snoozedUntil) marks.push("snoozed");
    if (s.savedAt && s.autoSavedAfter) marks.push("saved automatically");
    else if (s.savedAt) marks.push("saved");
    const rm = residentMark(s);
    if (rm) marks.push(rm);
    if (marks.length > 0) line += `  [${marks.join(", ")}]`;
    if (s.createdBy && !tree) line += `  ↳ ${creatorName(s, names).name}`;
    if (s.owner) line += `  (${s.owner})`;
    lines.push(line);
  }
  for (const r of removed) lines.push(removedListLine(r, names, now));
  let out = tabwrite(lines, 0, 2).replace(/\n+$/, "");
  if (tree) out += `\ntotal: ${plural(threads.length, "thread")}, ${formatUsd(cost)}`;
  if (f.limit > 0 && threads.length === f.limit) out += `\n(the ${String(f.limit)} most recently active; a larger --limit lists more)`;
  return out;
}

// ---- thread.get (commands_thread_metadata.go) --------------------------------------

/** pendingLine. */
function pendingLine(p: NonNullable<Thread["pending"]>): string {
  let line = p.kind;
  if (p.questions.length > 1) line += `: ${String(p.questions.length)} questions`;
  else if (p.question) {
    line += ` ${goQuote(p.question)}`;
    if (p.options.length > 0) line += ` [${p.options.join(" | ")}]`;
  } else if (p.tool) line += ` ${p.tool}`;
  return `${line} (request ${p.requestId})`;
}

/** pluginEnvLine. */
function pluginEnvLine(s: Thread): string {
  if (!s.pluginEnvStale) return "";
  let l = "plugin environment: changed since Claude started";
  if (s.pluginEnvChange) l += ` (${s.pluginEnvChange})`;
  return `${l}; thread restart ${s.id} applies it`;
}

/** sessionLine. */
function sessionLine(s: Thread): string {
  const parts: string[] = [];
  const m = residentMark(s);
  if (m) parts.push(m);
  if (s.kind === ThreadKind.RESIDENT || s.epoch > 1) parts.push(`epoch ${String(s.epoch)}`);
  if (s.contextTokens > 0n) parts.push(`context ${formatTokens(Number(s.contextTokens))} tokens`);
  if (s.reseedPending) parts.push("reseed pending (Claude stops when its turn ends)");
  if (s.seedPending) parts.push("seed prefix waiting for the next message");
  return parts.length === 0 ? "" : `session: ${parts.join(", ")}`;
}

/** shellLines. */
function shellLines(s: Thread): string[] {
  return s.backgroundShells.map((sh) => {
    let what = sh.command || sh.description;
    const nl = what.indexOf("\n");
    if (nl >= 0) what = `${what.slice(0, nl)} …`;
    let l = `background shell ${sh.taskId}: ${what}`;
    if (sh.ports.length > 0) l += ` (${sh.ports.map((p) => `localhost:${String(p)}`).join(", ")})`;
    return l;
  });
}

/** threadDetail: thread.get's text. */
export function threadDetail(s: Thread, names: Map<string, string>): string {
  const lines = [`thread ${threadLabel(s)}`, `status: ${waitStatus(s)}`];
  if (s.pending) lines.push(`pending: ${pendingLine(s.pending)}`);
  if (s.transcriptMissing) lines.push("transcript deleted: Claude Code removed this thread's transcript (cleanupPeriodDays), so it cannot continue; archive or remove it");
  const archived = ts(s.archivedAt);
  if (archived) lines.push(`archived: ${localDateTime(archived)}`);
  const snoozed = ts(s.snoozedUntil);
  if (snoozed) lines.push(`snoozed until: ${localDateTime(snoozed)}`);
  if (s.savedAt) lines.push(`saved for later${autoSavedWords(s.autoSavedAfter ? Number(s.autoSavedAfter.seconds) * 1000 + Math.floor(s.autoSavedAfter.nanos / 1e6) : 0)}`);
  if (s.pinned) lines.push("pinned");
  lines.push(`worktree: ${s.worktreePath}`);
  if (s.branch) lines.push(`created for branch: ${s.branch}`);
  if (s.createdBy) {
    const { name, exists } = creatorName(s, names);
    lines.push(`created by: ${name} (${s.createdBy}${exists ? "" : ", removed"})`);
  }
  if (s.parentId) lines.push(`forked from: ${s.parentId}`);
  if (s.brief) lines.push(`brief: ${s.brief}`);
  if (s.labels.length > 0) lines.push(`labels: ${s.labels.join(", ")}`);
  const st = reportStatusName(s.reportStatus);
  if (st) {
    let r = `report: ${st}`;
    if (s.reportStale) r += "*";
    if (s.reportSummary) r += `: ${s.reportSummary}`;
    const at = ts(s.reportAt);
    if (at) r += ` (${localDateTime(at)})`;
    if (s.reportStale) r += " (report predates its last message)";
    lines.push(r);
    if (s.reportData) lines.push(`report data: ${s.reportData}`);
  }
  const env = pluginEnvLine(s);
  if (env) lines.push(env);
  const session = sessionLine(s);
  if (session) lines.push(session);
  lines.push(...shellLines(s));
  let cost = `cost: ${formatUsd(s.costUsd)}`;
  if (s.unpriced) cost += " (some usage unpriced)";
  if (s.budgetUsd > 0) cost += ` of a ${formatBudget(s.budgetUsd)} budget`;
  lines.push(cost);
  return lines.join("\n");
}

/** removedLine. */
export function removedLine(r: RemovedThread): string {
  let line = r.name ? `thread ${r.name} (${r.id})` : `thread ${r.id}`;
  line += " was removed";
  const at = ts(r.removedAt);
  if (at) line += ` at ${localDateTime(at)}`;
  return line;
}

/** indentJSON. */
function indentJson(data: string): string {
  try {
    return `    ${JSON.stringify(JSON.parse(data), null, 2).replaceAll("\n", "\n    ")}`;
  } catch {
    return `    ${data}`;
  }
}

/** withLastReport and withCost under msg. */
function withReportAndCost(msg: string, r: RemovedThread): string {
  const st = reportStatusName(r.reportStatus);
  let out = msg;
  if (!st) out += "\nno report";
  else {
    out += `\nlast report: ${st}`;
    const summary = fields(r.reportSummary).join(" ");
    if (summary) out += ` — ${summary}`;
    if (r.reportData) out += `\n${indentJson(r.reportData)}`;
  }
  out += `\ncost: ${formatUsd(r.costUsd)}`;
  if (r.unpriced) out += " (some usage unpriced)";
  if (r.budgetUsd > 0) out += ` of a ${formatBudget(r.budgetUsd)} budget`;
  return out;
}

/** removedReport: a removed thread as thread.reports' --json has it (ReportedThread, publicrecord.Removed). */
export function removedReport(r: RemovedThread): Record<string, unknown> {
  const m = removedRecord(r);
  return {
    id: m.id,
    ...(m.name ? { name: m.name } : {}),
    ...(m.report ? { report: m.report } : {}),
    ...(m.createdByThreadId ? { createdByThreadId: m.createdByThreadId } : {}),
    labels: m.labels,
    ...(m.removedAt ? { removedAt: m.removedAt } : {}),
    costUsd: m.costUsd ?? 0,
  };
}

/** removedWaitResult: thread.send's (and pr.task's) answer for a removed thread, exit 1. */
export function removedWaitResult(r: RemovedThread, what: string): InvokeResult {
  return { ...result(withReportAndCost(what + removedLine(r), r), removedReport(r)), exitCode: 1 };
}

/**
 * removedError: thread.get's, thread.wait's, thread.send's and thread.read's answer
 * for a removed thread: not found (exit 1), with what is known of it.
 */
export function removedError(r: RemovedThread, what: string): CommandError {
  let line = what + removedLine(r);
  if (r.createdBy) line += `\ncreated by: ${r.createdBy}`;
  if (r.labels.length > 0) line += `\nlabels: ${r.labels.join(", ")}`;
  return new CommandError("notfound", withReportAndCost(line, r));
}

// ---- thread.new (commands_thread_lifecycle.go) -------------------------------------

/** What Create reported beside the thread (CreateThreadResult). */
export interface CreateFacts {
  madeWorktree: boolean;
  madeBranch: boolean;
  existingWorktree: boolean;
  sharedWith: string;
  worktreeModeDropped: boolean;
}

/** createdMessage. */
export function createdMessage(req: { backgroundSetup: boolean; noProject: boolean; likeThreadId: string }, s: Thread, res: CreateFacts, name: (id: string) => string): string {
  if (req.backgroundSetup) return `created thread ${threadLabel(s)}; it is being set up`;
  let msg = `created thread ${threadLabel(s)} in ${s.worktreePath}`;
  const n = s.projectIds.length;
  if (n > 1) msg += ` (${String(n)} projects: ${s.projectIds.map(name).join(", ")}; worktree list lists them)`;
  if (s.workspaceId) msg += ` (workspace ${s.workspaceId})`;
  if (req.noProject || (req.likeThreadId && s.projectIds.length === 0 && !s.projectId && !s.workspaceId)) msg += " (no project)";
  if (res.madeWorktree && res.madeBranch && s.baseRef) msg += ` (new worktree from ${s.baseRef})`;
  else if (res.madeWorktree) msg += ` (new worktree on existing branch ${s.branch})`;
  else if (res.existingWorktree && res.sharedWith) msg += ` (worktree ${s.worktreePath}, shared with ${res.sharedWith})`;
  else if (res.existingWorktree) msg += " (existing worktree)";
  else if (s.createdWorktree) msg += ` (worktrees on ${s.branch})`;
  if (res.worktreeModeDropped) msg += " (no worktrees: none of its projects has git, so it runs in their folders)";
  return msg;
}

/** notifyLine. */
export function notifyLine(by: string, repeat: boolean): string {
  if (repeat) return `${by} is woken each time it settles`;
  return `${by} is woken when it settles, until the wake that says it finished; ${by}'s next thread send --reply wanted to it subscribes again`;
}

/** movedMessage. */
export function movedMessage(s: Thread, res: CreateFacts, name: (id: string) => string): string {
  if (s.pendingMove) return `thread ${threadLabel(s)} moves to ${s.pendingMove.worktreePath} once its turn ends`;
  let msg = `moved thread ${threadLabel(s)} to `;
  if (s.workspaceId) msg += `workspace ${s.workspaceId}, `;
  else if (s.projectId) msg += `${name(s.projectId)}, `;
  msg += `in ${s.worktreePath}`;
  if (res.madeWorktree && res.madeBranch && s.baseRef) msg += ` (new worktree on ${s.branch} from ${s.baseRef})`;
  else if (res.madeWorktree) msg += ` (new worktree on existing branch ${s.branch})`;
  else if (res.existingWorktree && res.sharedWith) msg += ` (worktree on ${s.branch}, shared with ${res.sharedWith})`;
  else if (res.existingWorktree) msg += ` (existing worktree on ${s.branch})`;
  return msg;
}

// ---- Set changes, setup ------------------------------------------------------------

/** setChangeNote. */
export function setChangeNote(before: string, s: Thread): string {
  let msg = "";
  if (before && !s.workspaceId) msg = `; it no longer follows workspace ${before} (thread edit --workspace has it follow one again)`;
  if (s.state === ThreadState.CONNECTED) msg += "; Claude restarts for it once idle, resuming the conversation";
  return msg;
}

/** changeCounts. */
export function changeCounts(st: { staged: number; modified: number; untracked: number; conflicted?: number }): string {
  const parts = [
    [st.staged, "staged"],
    [st.modified, "modified"],
    [st.untracked, "untracked"],
    [st.conflicted ?? 0, "conflicted"],
  ].flatMap(([n, what]) => ((n as number) > 0 ? [`${String(n)} ${String(what)}`] : []));
  return parts.length === 0 ? "uncommitted changes" : parts.join(", ");
}

/** keptClause. */
export function keptClause(kept: readonly string[]): string {
  return kept.length === 0 ? "" : `; kept for the work in them: ${kept.join(", ")}`;
}

// ---- worktree.list (commands_worktree_list.go), thread.snooze.events -----------------

/** currentCheckout: the checkout that holds cwd, the deepest one, or without cwd a thread's primary one; -1 for none. */
function currentCheckout(list: readonly Worktree[], cwd: string): number {
  if (!cwd) return list.findIndex((w) => w.thread?.primary === true);
  let current = -1;
  list.forEach((c, i) => {
    const path = c.path;
    if (!path || (cwd !== path && !cwd.startsWith(`${path.replace(/\/$/, "")}/`))) return;
    if (current < 0 || path.length > (list[current]?.path ?? "").length) current = i;
  });
  return current;
}

/** branchOf: the branch checked out in w, or what stands for one. */
function branchOf(w: Worktree): string {
  if (w.branch) return w.branch;
  if (w.head) return `(detached ${w.head.slice(0, 7)})`;
  if (w.state === "not-git") return "(folder)";
  return "-";
}

/** checkoutState: what Git says of w in a few words. */
function checkoutState(w: Worktree): string {
  const parts: string[] = [];
  if (w.state !== "current") parts.push(w.state);
  const s = w.status;
  if (s) {
    const n = s.staged + s.modified + s.untracked + s.conflicted;
    if (n > 0) parts.push(`${String(n)} changed`);
    const u = s.upstream;
    if (u && (u.ahead > 0 || u.behind > 0)) parts.push(`${String(u.ahead)} ahead, ${String(u.behind)} behind ${u.name}`);
    if (s.base?.landed && s.base.ahead > 0) parts.push(`landed in ${s.base.name}`);
  }
  for (const op of w.operations) if (op.state === "queued" || op.state === "running") parts.push(`${op.title} ${op.state}`);
  return parts.length === 0 ? "clean" : parts.join(", ");
}

/** formatWorktrees: one aligned line per checkout, the current one marked. names: the registered projects' by id. */
export function formatWorktrees(l: WorktreeListResult, cwd: string, names: ReadonlyMap<string, string>): string {
  if (l.items.length === 0) return "no worktrees";
  const current = currentCheckout(l.items, cwd);
  const rows = ["PROJECT\tPATH\tBRANCH\tSTATUS"];
  l.items.forEach((w, i) => {
    rows.push(`${names.get(w.project) || w.project}\t${w.path || "-"}\t${branchOf(w) + (i === current ? " (current)" : "")}\t${checkoutState(w)}`);
  });
  return tabwrite(rows, 0, 2).replace(/\n+$/, "");
}

/** formatCheckouts: worktree.list --thread as the read has it. names: the registered projects' by id. */
export function formatCheckouts(id: string, l: WorktreeListResult, cwd: string, names: ReadonlyMap<string, string>): string {
  let out = "";
  let mode = "each project in its own checkout";
  const made = l.items.find((w) => w.thread?.createdWorktree === true && Boolean(w.thread.createdBranch));
  if (made) mode = `worktrees made for branch ${made.thread?.createdBranch ?? ""}`;
  if (!l.items.some((w) => w.thread?.primary === true) && l.workspace?.dir) mode += `; runs in its workspace's folder ${l.workspace.dir}`;
  out += `thread ${id}: ${mode}\n`;
  if (l.items.length === 0) out += "no projects\n";
  else {
    const current = currentCheckout(l.items, cwd);
    const rows = ["PROJECT\tPATH\tBRANCH\tINSTRUCTIONS"];
    l.items.forEach((w, i) => {
      const t = w.thread ?? {};
      const name = names.get(w.project) ?? `${w.project} (not registered)`;
      const missing = w.state === "missing";
      let branch = branchOf(w);
      // Made on it at the next start.
      if (branch === "-" && missing && t.createdBranch) branch = t.createdBranch;
      if (t.moved) branch += ` (moved from ${t.createdBranch ?? ""})`;
      if (i === current) branch += " (current)";
      if (missing) branch += " (missing)";
      rows.push(`${name}\t${w.path || "-"}\t${branch}\t${t.instructions || "-"}`);
    });
    out += `${tabwrite(rows, 0, 2)}\n`;
  }
  const ws = l.workspace;
  if (ws) {
    const name = ws.name || `${ws.id} (gone)`;
    let dir = ws.dir ?? "";
    if (!dir) dir = "-";
    else if (ws.dirMissing) dir += " (missing)";
    out += `WORKSPACE ${name}  ${dir}\n`;
    for (const p of ws.strays) out += `${p} is a real file; the workspace's root has the one Claude loads\n`;
  }
  return out.replace(/\n+$/, "");
}

/** snoozeEventsText. */
export function snoozeEventsText(m: SnoozeEventsResponse): string {
  const lines: string[] = [];
  for (const p of m.pullRequests) {
    lines.push(`#${String(p.number)} ${p.title}`);
    for (const c of p.conditions) lines.push(`  --until-pr ${p.target} --on ${c}`);
  }
  for (const p of m.plugins) {
    let line = `${p.title} (${p.pluginName}): --until-plugin ${p.target}`;
    for (const k of Object.keys(p.args).sort()) line += ` --arg ${k}=${p.args[k] ?? ""}`;
    lines.push(line);
  }
  if (lines.length === 0) return "nothing to snooze until: no open pull request with a pending event, and no running plugin's wake source";
  return lines.join("\n");
}

// ---- Snooze times (snooze_time.go) --------------------------------------------------

/** SnoozeUntilHelp. */
export const SNOOZE_UNTIL_HELP =
  "a duration (1h, 3h, 90m, 1h30m), tomorrow, next-week, a weekday (mon..sun), a date (2026-10-20, 9:00 AM), a local date and time (2026-10-20 14:00) or RFC 3339";

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** time.ParseDuration for what a snooze takes: a sequence of decimal numbers with units; undefined when it does not parse. */
function parseGoDuration(s: string): number | undefined {
  if (s === "0") return 0;
  const m = /^([+-]?)((?:\d+(?:\.\d*)?|\.\d+)(?:ns|us|µs|μs|ms|s|m|h))+$/.exec(s);
  if (!m) return undefined;
  const unit: Record<string, number> = { ns: 1e-6, us: 1e-3, µs: 1e-3, μs: 1e-3, ms: 1, s: 1000, m: 60_000, h: 3_600_000 };
  let total = 0;
  for (const part of s.replace(/^[+-]/, "").matchAll(/(\d+(?:\.\d*)?|\.\d+)(ns|us|µs|μs|ms|s|m|h)/g)) total += Number(part[1]) * (unit[part[2] ?? ""] ?? 0);
  return m[1] === "-" ? -total : total;
}

/** A local wall time on a day (Date's own handling moves a time in a spring-forward gap forward). */
function wallTime(y: number, mo: number, d: number, h: number, mi: number): Date {
  return new Date(y, mo, d, h, mi, 0, 0);
}

/** parseSnoozeDate: RFC 3339, a local date and time, or a local date (9:00 AM). */
function parseSnoozeDate(s: string): Date | undefined {
  const rfc = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.exec(s.toUpperCase());
  if (rfc) {
    const t = Date.parse(s.toUpperCase());
    return Number.isFinite(t) ? new Date(t) : undefined;
  }
  const dt = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/.exec(s);
  if (dt) return wallTime(Number(dt[1]), Number(dt[2]) - 1, Number(dt[3]), Number(dt[4]), Number(dt[5]));
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (d) return wallTime(Number(d[1]), Number(d[2]) - 1, Number(d[3]), 9, 0);
  return undefined;
}

/** parseSnoozeUntil: until as an absolute time, for now in the local zone; throws the daemon's words. */
export function parseSnoozeUntil(raw: string, now: Date): Date {
  const input = trimSpace(raw).toLowerCase();
  if (input === "") throw new Error(`invalid snooze time: empty; want ${SNOOZE_UNTIL_HELP}`);
  const day = (offset: number) => wallTime(now.getFullYear(), now.getMonth(), now.getDate() + offset, 9, 0);
  const daysUntil = (wd: number) => {
    const d = (wd - now.getDay() + 7) % 7;
    return d === 0 ? 7 : d;
  };
  let t: Date;
  const wd = WEEKDAYS.findIndex((w) => w === input || w.slice(0, 3) === input);
  if (input === "tomorrow") t = day(1);
  else if (input === "next-week" || input === "next week" || input === "nextweek") t = day(daysUntil(1));
  else if (wd >= 0) t = day(daysUntil(wd));
  else {
    const d = parseGoDuration(input);
    if (d !== undefined) {
      if (d <= 0) throw new Error(`invalid snooze time: duration ${goQuote(raw)} is not positive`);
      t = new Date(now.getTime() + d);
    } else {
      const parsed = parseSnoozeDate(trimSpace(raw));
      if (!parsed) throw new Error(`invalid snooze time: ${goQuote(raw)}; want ${SNOOZE_UNTIL_HELP}`);
      t = parsed;
    }
  }
  if (t.getTime() <= now.getTime()) throw new Error(`invalid snooze time: ${formatSnoozeTime(t, now)} is in the past`);
  return t;
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** formatSnoozeTime: "Thu Oct 15 9:00 AM" in the local zone, the year when it is not now's. */
export function formatSnoozeTime(t: Date, now: Date): string {
  const h = t.getHours() % 12 === 0 ? 12 : t.getHours() % 12;
  const clock = `${String(h)}:${pad2(t.getMinutes())} ${t.getHours() < 12 ? "AM" : "PM"}`;
  const head = `${DAYS[t.getDay()] ?? ""} ${MONTHS[t.getMonth()] ?? ""} ${String(t.getDate())}`;
  return t.getFullYear() !== now.getFullYear() ? `${head} ${String(t.getFullYear())} ${clock}` : `${head} ${clock}`;
}

/** parseWakeArgs: name=value lines. */
export function parseWakeArgs(raw: string): Record<string, string> | undefined {
  let out: Record<string, string> | undefined;
  for (const l of raw.split("\n")) {
    const line = trimSpace(l);
    if (!line) continue;
    const eq = line.indexOf("=");
    const k = eq < 0 ? "" : trimSpace(line.slice(0, eq));
    if (eq < 0 || !k) throw new CommandError("invalid", `${goQuote(line)} is not name=value`);
    if (out && k in out) throw new CommandError("invalid", `${k} given twice`);
    out ??= {};
    out[k] = trimSpace(line.slice(eq + 1));
  }
  return out;
}
