/**
 * Ember's commands (internal/command/commands_ember.go, commands_ember_task.go,
 * commands_ember_start.go) over the mock's board (mock/ember.ts): status, board, remember,
 * reseed, enable, disable and the ember.task.* verbs, with the daemon's messages, codes and
 * JSON views. ember.task.start starts its worker through thread.new, as the daemon's does.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import { CallOrigin, type UiContext } from "../../src/gen/codefoundry/v1/command_pb";
import { EmberTaskState } from "../../src/gen/codefoundry/v1/ember_pb";
import { ThreadReportStatus, ThreadState, ThreadStatus } from "../../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { type CommandEntry, verb } from "../command";
import { type BoardTask, type BoardThread, type MockRequest, type RequestMessage, EmberError, newTaskId, open, type TaskUpdate, unclosed } from "../ember";
import { publicFollowUp } from "../emberFollowUps";
import { resetCommands } from "../emberReset";
import { recalledChat, type Evidence } from "../emberRecall";
import { CommandError, wrapError } from "../errors";
import { pageReadFailed } from "../pageReadFailed";
import { goJSON } from "../goJson";
import { readFor, readSync } from "../readRegistry";
import { askingThread, callerIsUser, answerIn, callerThread, givenArg, goQuote, takesKeyboard } from "../invoke";
import { table } from "../tabwriter";
import type { World } from "../world";
import type { EmberMemoryListResult, EmberMessage, EmberMessagePage, EmberRecallResult, EmberRecord, EmberRequest, EmberRequestListResult, EmberState, EmberVersionListResult } from "../../src/pagelib/operations";
import type { AreaCommands } from "./area";
import { navigated } from "../navigated";
import { undoPrincipal } from "../undoCaller";

export { emberService } from "../emberVersions";

const STATE_NAMES: Record<number, string> = {
  [EmberTaskState.TODO]: "todo",
  [EmberTaskState.DOING]: "doing",
  [EmberTaskState.BLOCKED]: "blocked",
  [EmberTaskState.DONE]: "done",
  [EmberTaskState.CANCELLED]: "cancelled",
};
export const stateName = (s: EmberTaskState) => STATE_NAMES[s] ?? "unspecified";
const stateOf = (name: string) => Number(Object.keys(STATE_NAMES).find((k) => STATE_NAMES[Number(k)] === name) ?? 0) as EmberTaskState;

const REPORT_NAMES: Record<number, string> = {
  [ThreadReportStatus.DONE]: "done",
  [ThreadReportStatus.BLOCKED]: "blocked",
  [ThreadReportStatus.FAILED]: "failed",
  [ThreadReportStatus.PROGRESS]: "progress",
  [ThreadReportStatus.FINISHED]: "finished",
};
const reportName = (s: ThreadReportStatus | undefined) => (s === undefined ? "none" : (REPORT_NAMES[s] ?? "none"));

const STATUS_NAMES: Record<number, string> = {
  [ThreadStatus.BUSY]: "busy",
  [ThreadStatus.IDLE]: "idle",
  [ThreadStatus.NEEDS_ATTENTION]: "needs attention",
  [ThreadStatus.ERROR]: "error",
};

const p2 = (n: number) => String(n).padStart(2, "0");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** encoding/json's time.Time: RFC 3339 in local time, the fraction without trailing zeros. */
function goTime(d: Date): string {
  const off = -d.getTimezoneOffset();
  const zone = off === 0 ? "Z" : `${off > 0 ? "+" : "-"}${p2(Math.floor(Math.abs(off) / 60))}:${p2(Math.abs(off) % 60)}`;
  const ms = d.getMilliseconds();
  const frac = ms ? `.${String(ms).padStart(3, "0").replace(/0+$/, "")}` : "";
  return `${String(d.getFullYear())}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}${frac}${zone}`;
}

/** "Jan 2 15:04" in local time. */
const short = (d: Date) => `${MONTHS[d.getMonth()] ?? ""} ${String(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;

/** The local zone's abbreviation at d ("CST"), as Go's MST layout prints it. */
function zoneAbbr(d: Date): string {
  return new Intl.DateTimeFormat("en-US", { timeZoneName: "short" }).formatToParts(d).find((p) => p.type === "timeZoneName")?.value ?? "";
}

/** ember.Age: one unit. */
function age(ms: number): string {
  if (ms < 60_000) return "now";
  if (ms < 3_600_000) return `${String(Math.floor(ms / 60_000))}m`;
  if (ms < 48 * 3_600_000) return `${String(Math.floor(ms / 3_600_000))}h`;
  return `${String(Math.floor(ms / 86_400_000))}d`;
}

/** truncate: at most n bytes, ending with mark when cut. */
function truncate(s: string, n: number, mark: string): string {
  const enc = new TextEncoder();
  if (enc.encode(s).length <= n) return s;
  const budget = Math.max(0, n - enc.encode(mark).length);
  let out = "";
  let used = 0;
  for (const ch of s) {
    const b = enc.encode(ch).length;
    if (used + b > budget) break;
    out += ch;
    used += b;
  }
  return out + mark;
}

const oneLine = (s: string, n: number) => truncate(s.split(/\s+/).filter(Boolean).join(" "), n, "…");

/** compactTokens: "45.2K", "1.2M". */
function compactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1e3).toFixed(1)}K`;
  return String(n);
}

/** ember.ThreadState: a worker's state in a word or two. */
function threadState(t: BoardThread): string {
  if (t.removed) return "removed";
  if (t.archived) return "archived";
  if (t.saved) return "saved for later";
  let s = STATUS_NAMES[t.status] ?? "unknown";
  if (t.status === ThreadStatus.UNSPECIFIED) s = t.state === ThreadState.DISCONNECTED ? "stopped" : "starting";
  if (t.statusReason) s += ` (${oneLine(t.statusReason, 80)})`;
  return s;
}

/** ember.ThreadProgress. */
function threadProgress(t: BoardThread, now: Date): string {
  if (t.removed) return `worker ${t.id} removed`;
  let out = `worker ${t.id} ${threadState(t)}`;
  if (t.report) {
    out += `, report ${reportName(t.report.status)}`;
    if (t.report.summary) out += `: ${oneLine(t.report.summary, 200)}`;
  }
  if (t.lastActivityAt) out += `, ${age(now.getTime() - t.lastActivityAt.getTime())}`;
  return out;
}

/** ember.UnclosedWords. */
function unclosedWords(t: BoardTask, all: BoardTask[]): string {
  const k = unclosed(t, all);
  if (k === "report") return `unclosed: worker reported ${reportName(t.thread?.report?.status)}, waiting for Ember to check`;
  if (k === "pieces") return "unclosed: all its pieces are closed, waiting for Ember to close it";
  return "";
}

/** publicrecord.EmberTask: a task as the read ember.task.list gives it. */
const taskRecord = (world: World, id: string) => (readSync(world, "ember.task.list", { task: [id] }) as { items: unknown[] }).items[0];

/** emberTaskLine: one task in a sentence. */
function taskLine(t: BoardTask, all: BoardTask[], now: Date): string {
  let line = `${t.id} [${stateName(t.state)}] ${t.title}`;
  const u = unclosedWords(t, all);
  if (u) line += ` · ${u}`;
  if (t.thread) line += ` · ${threadProgress(t.thread, now)}`;
  if (t.branch) line += ` · branch ${t.branch}`;
  if (t.outcome) line += ` — ${t.outcome}`;
  return line;
}

/** formatEmberTasks: a table, one task a row. */
function formatTasks(ts: BoardTask[], all: BoardTask[], now: Date): string {
  return table(
    ts.map((t) => {
      let worker = t.thread ? threadProgress(t.thread, now) : "-";
      const u = unclosedWords(t, all);
      if (u) worker = `${u} · ${worker}`;
      if (t.branch) worker += ` · branch ${t.branch}`;
      return [t.id, stateName(t.state), t.parentId ? `  ↳ ${t.title}` : t.title, worker];
    }),
  );
}

/** formatEmberTask: one task in full, as ember.task.list prints those asked for. */
function formatTask(t: BoardTask, all: BoardTask[], now: Date): string {
  let b = `${t.id} [${stateName(t.state)}] ${t.title}\n`;
  if (t.parentId) {
    let parent = t.parentId;
    for (const p of all) if (p.id === t.parentId) parent += ` ${p.title}`;
    b += `part of: ${parent}\n`;
  }
  for (const c of all) if (c.parentId === t.id) b += `subtask: ${c.id} [${stateName(c.state)}] ${c.title}\n`;
  b += `created ${short(t.createdAt)}, updated ${short(t.updatedAt)}`;
  if (t.doneAt) b += `, done ${short(t.doneAt)}`;
  b += "\n";
  const u = unclosedWords(t, all);
  if (u) b += `${u}\n`;
  if (t.thread) {
    b += `worker: ${threadProgress(t.thread, now)}\n`;
    if (t.thread.name) b += `worker name: ${t.thread.name}\n`;
  }
  if (t.outcome) b += `outcome: ${t.outcome}\n`;
  if (t.branch) b += `branch: ${t.branch}\n`;
  if (t.detail) b += `\n${t.detail}\n`;
  return b.trimEnd();
}

/** The part of the board that ember.task.list shows (internal/store/ember board.go). */
export interface ShownBoard { tasks: BoardTask[]; total: number; today: boolean; done: Set<string>; more: boolean; next: string }

/** ember.TaskQuery: which closed tasks, besides the open ones. */
export type TaskQuery = Omit<RecordSearch, "query"> & { all?: boolean; after?: string };

/**
 * ember.SelectTasks: the tasks with something open, and the closed ones of the days from and to,
 * today without either, every day with all; after the one that after names.
 */
export function selectBoard(tasks: BoardTask[], { from, to, limit, all = false, after = "" }: TaskQuery, now: Date): ShownBoard {
  const today = !all && !from && !to;
  const shown = all ? () => true : onDays({ from: today ? goTime(now).slice(0, 10) : from, to });
  const root = (t: BoardTask) => t.parentId || t.id;
  const opened = new Set(tasks.filter((t) => open(t.state)).map(root));
  const done = new Set<string>();
  const closed = new Map<string, number>();
  for (const t of tasks) {
    const at = t.state === EmberTaskState.DONE ? t.doneAt : t.updatedAt;
    if (open(t.state) || !at || !shown(at)) continue;
    done.add(t.id);
    closed.set(root(t), Math.max(closed.get(root(t)) ?? 0, at.getTime()));
  }
  let last = [...closed].filter(([id]) => !opened.has(id)).sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1));
  const from_ = after ? last.findIndex(([id]) => id === after) : -1;
  if (from_ >= 0) last = last.slice(from_ + 1);
  let more = false;
  let next = "";
  if (limit > 0 && last.length > limit) {
    last = last.slice(0, limit);
    more = true;
    next = last[last.length - 1]?.[0] ?? "";
  }
  const whole = new Set(last.map(([id]) => id));
  for (const t of tasks) if (whole.has(root(t))) done.add(t.id);
  return { tasks: tasks.filter((t) => opened.has(root(t)) || whole.has(root(t))), total: tasks.length, today, done, more, next };
}

/** ember.Board.Text: BOARD.md. */
function renderBoard({ tasks, total, today, done }: ShownBoard, timers: { id: string; nextAt: Date; every: string; note: string }[], now: Date): string {
  const sameDay = (a: Date) => a.getFullYear() === now.getFullYear() && a.getMonth() === now.getMonth() && a.getDate() === now.getDate();
  const clock = (d: Date) => `${sameDay(d) ? `${p2(d.getHours())}:${p2(d.getMinutes())}` : short(d)} ${zoneAbbr(d)}`;
  const abbr = zoneAbbr(now);
  const name = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const zone = name && name !== abbr ? `${name} (${abbr})` : abbr;
  let b = "# Task board\n\n";
  b += `As of ${String(now.getFullYear())}-${p2(now.getMonth() + 1)}-${p2(now.getDate())} ${p2(now.getHours())}:${p2(now.getMinutes())} ${abbr}. \`code-foundry ember task list\` prints it live; \`ember task list <id>\` one task in full.\n`;
  b += `Time zone: ${zone}, local times. Every time in this seed is local; give the user local times, never UTC.\n`;
  const line = (t: BoardTask) => {
    let l = `${t.id} ${t.title}`;
    const u = unclosedWords(t, tasks);
    if (u) l += ` · ${u}`;
    if (t.thread) l += ` · ${threadProgress(t.thread, now)}`;
    else if (t.threadId) l += ` · worker ${t.threadId}`;
    if (t.branch) l += ` · branch ${t.branch}`;
    if (t.outcome) l += ` — ${oneLine(t.outcome, 300)}`;
    return l;
  };
  const sections: [string, (t: BoardTask) => boolean][] = [
    ["In progress", (t) => t.state === EmberTaskState.DOING],
    ["Up next", (t) => t.state === EmberTaskState.TODO],
    ["Blocked", (t) => t.state === EmberTaskState.BLOCKED],
    [today ? "Done today" : "Done", (t) => done.has(t.id)],
  ];
  let shown = 0;
  sections.forEach(([title, inSec], i) => {
    if (i === sections.length - 1 && timers.length > 0) {
      b += "\n## Scheduled\n\nYour timers; `code-foundry thread unsubscribe <id>` cancels one.\n\n";
      for (const t of timers) b += `- ${[clock(t.nextAt), t.every ? `every ${t.every}` : "once", ...(t.note ? [t.note] : []), t.id].join(" · ")}\n`;
    }
    const list = tasks.filter(inSec);
    if (list.length === 0) return;
    b += `\n## ${title}\n\n`;
    const inSection = (id: string) => id !== "" && list.some((t) => t.id === id);
    for (const t of list) {
      if (inSection(t.parentId)) continue;
      b += `- ${line(t)}\n`;
      shown++;
      for (const c of list) {
        if (c.parentId === t.id) {
          b += `  - ${line(c)}\n`;
          shown++;
        }
      }
    }
  });
  if (total === 0) b += "\nNo tasks yet.\n";
  // The open ones are all shown, so the others are closed.
  if (total > shown) b += `\nNot shown: ${String(total - shown)} closed (\`code-foundry ember task list --from <YYYY-MM-DD>\`, or \`--all\`).\n`;
  return b;
}

/** emberErr: a bad argument is InvalidArgument, a missing task NotFound, a refusal FailedPrecondition. */
function emberErr(err: unknown): never {
  if (!(err instanceof EmberError)) throw err;
  if (err.kind === "invalid") throw new CommandError("invalid", err.message);
  if (err.kind === "passing") throw pageReadFailed(err.message, "unavailable");
  if (err.kind === "changed") throw pageReadFailed(err.message, "changed");
  throw new ConnectError(err.message, err.kind === "notfound" ? Code.NotFound : Code.FailedPrecondition);
}

function call<T>(f: () => T): T {
  try {
    return f();
  } catch (err) {
    emberErr(err);
  }
}

/** requestLine, of a request as the reads give it. */
const requestLine = (r: EmberRequest) =>
  `${goTime(new Date(r.createdAt ?? 0)).slice(0, 10)} ${r.id} ${r.title} · updated ${goTime(new Date(r.updatedAt ?? 0)).slice(0, 16).replace("T", " ")} · tasks ${r.taskIds.join(", ") || "none"}`;

/** messageLine, of a message as the reads give it. */
function messageLine(m: EmberMessage, brief: boolean): string {
  const text = [m.text, ...m.attachments].join("\n");
  const label = [m.kind, m.requestId, m.taskId].filter(Boolean).join(" ");
  return `${goTime(new Date(m.createdAt ?? 0)).slice(0, 16).replace("T", " ")} ${m.itemId}${label ? ` [${label}]` : ""} ${brief ? oneLine(text, 200) : text}`;
}

/** recordLabel and recordText: what a record of ember.recall is, and its text after a task's detail. */
function recordLine(e: EmberRecord): string {
  let label = e.kind + (e.itemId ? " " + e.itemId : "");
  if (e.requestId) label += ` · request ${e.requestId} ${goQuote(e.requestTitle ?? "")}`;
  if (e.taskId) {
    label += " · cf-task://" + e.taskId;
    if (e.version) label += " v" + String(e.version);
    if (e.taskTitle) label += " " + goQuote(e.taskTitle);
    if (e.state) label += ` [${e.state}]`;
    if (e.branch) label += " · " + e.branch;
  }
  const runes = Array.from(((e.detail ? e.detail + " · " : "") + e.text).trim().replace(/\s+/g, " "));
  return `${goTime(new Date(e.createdAt ?? 0)).slice(0, 16).replace("T", " ")} ${label} · ${runes.length > 300 ? runes.slice(0, 299).join("").trim() + "…" : runes.join("")}`;
}

/** A search of Ember's records (internal/store/ember search.go): by local day and by text in any case, at most limit, 0 for all. */
export interface RecordSearch { query: string; from?: string | undefined; to?: string | undefined; limit: number }

/** Search.Check: which field is wrong, and how. */
export function recordSearchError({ from, to, limit }: RecordSearch): { field: string; text: string } | undefined {
  for (const [field, day] of [["from", from], ["to", to]] as const) {
    if (day && (Number.isNaN(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day)) return { field, text: "use a local date (YYYY-MM-DD)" };
  }
  if (from && to && from > to) return { field: "to", text: "end date precedes start date" };
  return limit < 0 ? { field: "limit", text: "limit must be nonnegative" } : undefined;
}

/** requestFilter: the flags of a search, checked. */
function recordSearchArgs(ctx: UiContext | undefined, a: Record<string, string>, usual: number): RecordSearch {
  const search = { query: (a.query ?? "").trim().toLowerCase(), from: a.from, to: a.to, limit: Number(a.limit ?? usual) };
  if (givenArg(ctx, "limit") && (search.limit < 1 || search.limit > 200)) throw new CommandError("invalid", `limit is 1 to 200, not ${String(search.limit)}`);
  const bad = recordSearchError(search);
  if (bad) throw new CommandError("invalid", bad.text);
  return search;
}

const onDays = ({ from, to }: Pick<RecordSearch, "from" | "to">) => (at: Date) => {
  const day = goTime(at).slice(0, 10);
  return (!from || from <= day) && (!to || day <= to);
};
const hasText = (query: string) => (...fields: (string | undefined)[]) => fields.some((s) => s?.toLowerCase().includes(query));

/** ember.ErrGoneAfter: after names a message that the chat no longer has, as after a reset. */
export class GoneAfter extends Error {
  constructor() {
    super("that message is not in the chat now: start again without after");
  }
}

/** ember.ErrInvalidArgument of EvidenceAfter: after is no next of a recall. */
export class BadAfter extends Error {
  constructor() {
    super("after is not a next that a recall gave");
  }
}

/** Search.Messages: what the user said to Ember, newest first; with after, those older than that message (MessagesAfter). */
export function searchMessages(world: World, { query, limit, after = "", ...days }: RecordSearch & { after?: string }) {
  const inRange = onDays(days), matches = hasText(query.trim().toLowerCase());
  let chat = world.ember.requestHistory().messages;
  if (after) {
    const at = chat.findIndex((m) => m.itemId === after);
    if (at < 0) throw new GoneAfter();
    chat = chat.slice(0, at);
  }
  const all = chat.reverse().filter((m) => inRange(m.at) && matches(m.text, m.itemId, m.taskId, m.requestId, m.attachments?.join(" ")));
  return { rows: all.slice(0, limit || undefined), more: limit > 0 && all.length > limit };
}

const evidenceKey = (e: Evidence) => `${e.kind}/${e.itemId ?? ""}/${e.taskId ?? ""}/${String(e.version ?? 0)}`;

/** Evidence.Next: where a page of records that ends with e goes on, not to be read. */
export const evidenceNext = (e: Evidence) => Buffer.from(`${String(BigInt(+e.at) * 1_000_000n)} ${evidenceKey(e)}`).toString("base64url");

/** EvidenceAfter: the records after the one that after is the next of, or those older than it was if it moved. */
function evidenceAfter(records: Evidence[], after: string): Evidence[] {
  if (!after) return records;
  const [nanos = "", ...rest] = Buffer.from(after, "base64url").toString().split(" ");
  if (!/^-?\d+$/.test(nanos) || !rest.length) throw new BadAfter();
  const at = Number(BigInt(nanos) / 1_000_000n), key = rest.join(" ");
  const i = records.findIndex((e) => +e.at === at && evidenceKey(e) === key);
  return i >= 0 ? records.slice(i + 1) : records.filter((e) => +e.at < at);
}

/** Store.Recall and Search.Evidence: everything on record, newest first, or with around a record of the chat with its neighbours. */
export function searchRecords(world: World, { query, limit, around, after = "", ...days }: RecordSearch & { around?: string | undefined; after?: string }) {
  const inRange = onDays(days);
  const { messages, requests } = world.ember.requestHistory();
  const titles = new Map(requests.map((r) => [r.id, r.title]));
  const records = recalledChat(world, messages, titles, around);
  if (!around) {
    records.reverse();
    const owners = new Map(requests.flatMap((r) => r.taskIds.map((id) => [id, r] as const)));
    for (const t of world.ember.derived()) {
      const r = owners.get(t.parentId || t.id);
      const ref = { taskId: t.id, taskTitle: t.title, ...(r ? { requestId: r.id, requestTitle: r.title } : {}) };
      records.push({ ...ref, at: t.updatedAt, kind: "task", text: t.outcome, state: stateName(t.state),
        ...(t.detail ? { detail: t.detail } : {}), ...(t.branch ? { branch: t.branch } : {}) });
      const w = t.thread;
      if (w?.report) records.push({ ...ref, at: w.report.at, kind: "report", text: `${w.id} ${w.name} [${reportName(w.report.status)}] ${w.report.summary}` });
      for (const v of world.emberVersions.list(t.id)) {
        if (t.state === EmberTaskState.DONE && v.updatedAtMs === +t.updatedAt && t.outcome === v.outcome && t.branch === v.branch) continue;
        records.push({ ...ref, at: new Date(v.updatedAtMs), kind: "version", taskTitle: v.title, version: v.version, text: v.outcome, ...(v.branch ? { branch: v.branch } : {}) });
      }
    }
    records.sort((x, y) => +y.at - +x.at);
  }
  const shown = evidenceAfter(records, after);
  const terms = query.trim().toLowerCase().split(/\s+/);
  const entries: Evidence[] = [];
  const lines: string[] = [];
  let more = false;
  for (const e of shown) {
    if (!inRange(e.at)) continue;
    let label = e.kind + (e.itemId ? " " + e.itemId : "");
    if (e.requestId) label += ` · request ${e.requestId} ${goQuote(e.requestTitle ?? "")}`;
    if (e.taskId) label += " · cf-task://" + e.taskId;
    if (e.version) label += " v" + String(e.version);
    if (e.taskTitle) label += " " + goQuote(e.taskTitle);
    if (e.state) label += ` [${e.state}]`;
    if (e.branch) label += " · " + e.branch;
    const text = (e.detail ? e.detail + " · " : "") + e.text;
    const fields = (label + "\n" + text).toLowerCase();
    if (!terms.every((term) => fields.includes(term))) continue;
    if (limit && entries.length === limit) {
      more = true;
      lines.push(`More matches: narrow the search, or go on with --after ${evidenceNext(entries[limit - 1] as Evidence)}`);
      break;
    }
    entries.push(e);
    const runes = Array.from(text.trim().replace(/\s+/g, " "));
    lines.push(`${goTime(e.at).slice(0, 16).replace("T", " ")} ${label} · ${runes.length > 300 ? runes.slice(0, 299).join("").trim() + "…" : runes.join("")}`);
  }
  return { entries, lines, more };
}

/** Search.Requests: the requests begun on the days, with the text in them, their messages or their tasks; at most limit. */
export function searchRequests(world: World, { query, from, to, limit }: RecordSearch) {
  const { messages, requests } = world.ember.requestHistory();
  const inRange = onDays({ from, to }), matches = hasText(query.trim().toLowerCase());
  const all = world.ember.derived();
  const found = requests.filter((r) => inRange(r.createdAt) && (
    matches(r.id, r.title) || messages.some((m) => m.requestId === r.id && matches(m.itemId, m.text, m.attachments?.join(" "))) ||
    all.some((t) => r.taskIds.includes(t.parentId || t.id) && matches(t.id, t.title, t.detail, t.branch, t.outcome, t.threadId, t.thread?.name, t.thread?.report?.summary))
  ));
  return { rows: found.slice(0, limit), more: found.length > limit };
}

/** publicrecord.EmberRequest: its times in UTC. */
export function publicRequest(r: MockRequest, messages: readonly RequestMessage[]) {
  const linked = (kind: string) => messages.filter((m) => m.requestId === r.id && m.kind === kind).map((m) => m.itemId);
  return {
    id: r.id, title: r.title, itemId: r.itemId, taskIds: r.taskIds, followupIds: linked("follow-up"), decisionIds: linked("decision"),
    createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
  };
}

/** publicrecord.EmberMessage. */
export const publicMessage = (m: RequestMessage) => JSON.parse(JSON.stringify({ ...m, createdAt: m.at, attachments: m.attachments ?? [] })) as Record<string, unknown>;

function requestCommands(world: World): CommandEntry[] {
  const ember = world.ember;
  const change = (ctx: UiContext | undefined, a: Record<string, string>) => {
    requestAccess(world, ctx);
    const r = publicRequest(call(() => ember.recordRequest(a)), ember.requestHistory().messages);
    return Promise.resolve({ message: requestLine(r), resultJson: goJSON(r) });
  };
  const search = (kind: "messages" | "list" | "recall") => async (ctx: UiContext | undefined, a: Record<string, string>) => {
    requestAccess(world, ctx);
    const { query, from, to, limit } = recordSearchArgs(ctx, a, 20);
    // One read, which the text shows and --json is.
    const readArgs = (args: Record<string, unknown>) => Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined && v !== ""));
    if (kind === "recall") {
      if (a.around && (query || from || to || givenArg(ctx, "limit") || a.after)) throw new CommandError("invalid", "use --around alone with an exact chat item id");
      const got = (await readFor(world, "ember.recall", readArgs(a.around ? { around: a.around } : { query, from, to, limit, after: a.after }))) as EmberRecallResult;
      const lines = got.items.map(recordLine);
      if (got.more) lines.push(got.next ? `More matches: narrow the search, or go on with --after ${got.next}` : "More matches: narrow the search");
      if (got.warning) lines.push(got.warning);
      return { message: lines.join("\n") || "no matching Ember history", resultJson: goJSON(got) };
    }
    if (kind === "messages") {
      const page = (await readFor(world, "ember.request.messages", readArgs({ query, from, to, limit, after: a.after }))) as EmberMessagePage;
      const lines = page.items.map((m) => messageLine(m, true));
      if (page.more) lines.push(page.next ? `More matches: narrow the search, or go on with --after ${page.next}` : "More matches: narrow the search");
      return { message: lines.join("\n") || "no matching user messages", resultJson: goJSON(page) };
    }
    const list = (await readFor(world, "ember.request.list", readArgs({ query, from, to, limit }))) as EmberRequestListResult;
    const lines = list.items.map(requestLine);
    if (list.more) lines.push("More matches: narrow the search");
    return { message: lines.join("\n") || "no matching requests", resultJson: goJSON(list) };
  };
  return [
    verb("ember.request.add", { run: change }),
    verb("ember.request.link", { run: change }),
    verb("ember.recall", { run: search("recall") }),
    verb("ember.request.messages", { run: search("messages") }),
    verb("ember.request.list", { run: search("list") }),
    verb("ember.request.get", {
      run: (c, a) => {
        requestAccess(world, c);
        const h = ember.requestHistory();
        const r = h.requests.find((x) => x.id === a.id);
        if (!r) throw new ConnectError(`not found: no request ${a.id ?? ""}`, Code.NotFound);
        const all = ember.derived();
        const messages = h.messages.filter((m) => m.requestId === r.id);
        const tasks = all.filter((t) => r.taskIds.includes(t.parentId || t.id));
        const now = new Date();
        const request = publicRequest(r, h.messages);
        const shown = messages.map((m) => publicMessage(m) as unknown as EmberMessage);
        const message = [requestLine(request), ...shown.map((m) => messageLine(m, false)), ...tasks.map((t) => formatTask(t, all, now))].join("\n\n");
        return Promise.resolve({ message, resultJson: goJSON({ request, messages: shown, tasks: tasks.map((t) => taskRecord(world, t.id)) }) });
      },
    }),
  ];
}

function requestAccess(world: World, ctx: UiContext | undefined, what = "requests"): void {
  const caller = callerThread(ctx);
  if (callerIsUser(ctx) || (ctx?.origin === CallOrigin.CLI && caller && caller === world.ember.status().threadId)) return;
  throw new ConnectError("only you and Ember can access Ember's private " + what, Code.PermissionDenied);
}

export const commands: AreaCommands = (world) => {
  world.ids.listers.emberTask ??= () => world.ember.taskIds();
  const ember = world.ember;
  const memoryAccess = (ctx: UiContext | undefined) => {
    if (callerIsUser(ctx)) return "Added by you";
    const caller = callerThread(ctx);
    if (ctx?.origin === CallOrigin.CLI && caller && caller === ember.status().threadId) return "Saved by Ember";
    throw new ConnectError("only you and Ember can access Ember's private memory", Code.PermissionDenied);
  };
  const saveMemory = (ctx: UiContext | undefined, args: Record<string, string>) => {
    const source = memoryAccess(ctx);
    const entry = call(() => ember.saveMemory(args, source));
    return Promise.resolve({ message: `${args.id ? "Updated" : "Added"} Ember memory ${entry.id}`, resultJson: goJSON(entry) });
  };
  /** formatEmberStatus: ember.status's text, of its read. */
  const formatStatus = (v: EmberState) => {
    const c = v.counts;
    let b = `Ember: ${v.enabled ? "on" : "off"} (${v.dir})\n`;
    if (!v.threadId) b += "thread: none yet (code-foundry settings set ember.enabled true)\n";
    else {
      let epoch = `epoch ${String(v.epoch)}`;
      if (v.epochStartedAt) {
        const at = new Date(v.epochStartedAt);
        epoch += ` since ${short(at)} (${age(Math.floor((Date.now() - at.getTime()) / 1000) * 1000)})`;
      }
      b += `thread: ${v.threadId}, ${epoch}, context ${compactTokens(v.contextTokens)} of ${compactTokens(v.epochContextTokens)} tokens\n`;
    }
    b += `tasks: ${String(c.doing)} doing, ${String(c.todo)} todo, ${String(c.blocked)} blocked, ${String(c.done)} done, ${String(c.cancelled)} cancelled\n`;
    if (v.consolidating) b += "a new epoch is being prepared (consolidating its memory)\n";
    else if (v.lastConsolidatedAt && v.lastConsolidationError) b += `last consolidation ${short(new Date(v.lastConsolidatedAt))} failed: ${v.lastConsolidationError}\n`;
    else if (v.lastConsolidatedAt) b += `last consolidation ${short(new Date(v.lastConsolidatedAt))}\n`;
    return b.trimEnd();
  };
  const one = (id: string, verbWord: string) => {
    const all = ember.derived();
    const now = new Date();
    const t = all.find((x) => x.id === id);
    if (!t) throw new Error(`ember: no task ${id}`);
    let msg = `${verbWord} ${taskLine(t, all, now)}`;
    const p = t.parentId ? all.find((x) => x.id === t.parentId) : undefined;
    if (p && !open(t.state) && unclosed(p, all) === "pieces") {
      msg += `\nevery piece of ${p.id} ${goQuote(p.title)} is closed now: check them together, then close it (code-foundry ember task done ${p.id} "<outcome>")`;
    }
    return { message: msg, resultJson: goJSON(taskRecord(world, t.id)) };
  };
  const update = (id: string, verbWord: string, u: TaskUpdate) => one(call(() => ember.updateTask(id, u)), verbWord);
  const has = (a: Record<string, string>, name: string) => a[name] !== undefined;
  const opt = (a: Record<string, string>, name: string) => (has(a, name) ? a[name] : undefined);

  return [
    ...requestCommands(world),
    ...resetCommands(world),
    ...(["list", "act", "propose", "answer"] as const).map((name) => verb("ember.followup." + name, {
      run: (ctx, args) => {
        const thread = ctx?.origin === CallOrigin.CLI ? callerThread(ctx) : "";
        const user = !thread && callerIsUser(ctx);
        if (!user && (!thread || thread !== ember.status().threadId)) {
          throw new ConnectError("Only you and Ember can access follow-ups", Code.PermissionDenied);
        }
        const agenda = ember.agenda;
        let result: unknown;
        if (name === "list") {
          const { "move-to": moveTo, exclude, ...rest } = args;
          result = readSync(world, "ember.followup.list", { ...rest, ...(moveTo && { moveTo }), ...(exclude && { exclude: exclude.split("\n") }) });
        } else if (name === "propose") {
          const history = ember.requestHistory();
          if (!history.messages.some((m) => m.itemId === args.item)) throw new ConnectError("Missing scheduling instruction", Code.NotFound);
          result = agenda.propose(args.item ?? "", JSON.parse(args.changes ?? "[]") as Parameters<typeof agenda.propose>[1], history.requests.map((r) => r.id));
        } else if (name === "answer") {
          const approve = args.decision === "allow";
          agenda.decide(args.id ?? "", String(approve));
          result = { id: args.id, approved: approve };
        } else {
          if (user === (args.action === "deliver" || args.action === "ask")) throw new ConnectError("Not allowed to change this follow-up", Code.PermissionDenied);
          result = publicFollowUp(agenda.act(args));
        }
        if (name !== "list") ember.changed();
        return Promise.resolve({ message: "Follow-ups", resultJson: goJSON(result ?? {}) });
      },
    })),
    verb("ember.status", {
      run: () => {
        // One read, which the text shows and --json is.
        const st = readSync(world, "ember.status", {}) as EmberState;
        return Promise.resolve({ message: formatStatus(st), resultJson: goJSON(st) });
      },
    }),
    verb("ember.memory.list", {
      run: (c) => {
        memoryAccess(c);
        const list = readSync(world, "ember.memory.list", {}) as EmberMemoryListResult;
        const lines = list.items.map((e) => `${e.id} [${[e.kind, e.project, e.date, e.source].filter(Boolean).join(" · ")}] ${e.text}`);
        return Promise.resolve({ message: lines.join("\n") || "No private memories yet.", resultJson: goJSON(list) });
      },
    }),
    verb("ember.memory.add", { run: saveMemory }),
    verb("ember.memory.edit", { run: saveMemory }),
    verb("ember.memory.remove", {
      run: (c, a) => {
        memoryAccess(c);
        const f = call(() => ember.forgetMemory(a.id ?? ""));
        // commands_ember_memory_undo.go: no word of the line in the label or a reason.
        const undoJson = world.undos.record(undoPrincipal(c), "ember.memory.remove", "Forgot a memory", () => {
          const r = ember.restoreMemory(f);
          return Promise.resolve(r === "done" ? { done: [f.entry.id], refused: [] } : { done: [], refused: [{ part: f.entry.id, code: "changed", error: r.changed }] });
        });
        return Promise.resolve({ message: `Forgot Ember memory ${f.entry.id}`, resultJson: goJSON(f.entry), ...(undoJson && { undoJson }) });
      },
    }),
    verb("ember.open", {
      // commands_ember_open.go: Ember's chat in a tab of its own; with --task its Board too.
      run: (c, a) => {
        const thread = ember.status().threadId;
        if (!ember.status().enabled || !thread) throw new CommandError("refused", "it is off: turn Ember on in Settings › Ember first");
        const task = a.task ?? "";
        if (task && !ember.task(task)) throw new CommandError("notfound", `Ember has no task with the id ${goQuote(task)}`);
        if (has(a, "size")) throw new CommandError("invalid", "Ember's chat opens at the size a thread's tab has");
        const focus = givenArg(c, "focus") ? a.focus === "true" : callerIsUser(c);
        const place = { ...(a.pane ? { pane: a.pane } : {}), ...(a.index ? { index: Number(a.index) } : {}), ...(a.beside ? { beside: a.beside } : {}), ...(a.outer || a.edge ? { edge: a.outer || a.edge } : {}) };
        // The chat takes the focus, or with a task the Board beside it: the result is about that one.
        let { result, rev } = world.layout.apply({ op: "open_thread", thread, focus: focus && !task, ...place }, "", focus ? {} : { keep_focus: true }, takesKeyboard(c, focus));
        if (task) {
          ({ result, rev } = world.layout.apply({ op: "open_surface", tab: { id: "", kind: "ember.board", thread, params: { task } }, focus, user: callerIsUser(c), by: askingThread(c) }, "", focus ? {} : { keep_focus: true }, takesKeyboard(c, focus)));
        }
        const message = task ? `Ember's Board is open at task ${task}` : "Ember's chat is open";
        return Promise.resolve(navigated({ message, resultJson: JSON.stringify({ existing: result.existing ?? false, focused: focus }) }, focus, result.tab, rev));
      },
    }),
    verb("ember.task.add", {
      run: (c, a) => {
        if (has(a, "request")) requestAccess(world, c);
        const id = call(() => ember.addTask({ requestId: a.request, title: a.title ?? "", detail: a.detail ?? "", parentId: a.parent ?? "", threadId: a.thread ?? "", state: has(a, "state") ? stateOf(a.state ?? "") : undefined }));
        return Promise.resolve(one(id, "added"));
      },
    }),
    verb("ember.task.edit", {
      run: (_c, a) => {
        if (has(a, "receipt")) {
          const receipt = a.receipt ?? "";
          const id = /^([^@]+)@\d+$/.exec(receipt)?.[1];
          if (!id) throw new CommandError("invalid", "use taskId@updatedAtMs from the review");
          for (const other of ["title", "detail", "state", "thread", "outcome"]) {
            if (has(a, other)) throw new CommandError("invalid", "--receipt reopens the result as it is: change the task after");
          }
          if (a.id && a.id !== id) throw new CommandError("invalid", `the receipt is of task ${id}`);
          return Promise.resolve(update(id, "reopened", { state: EmberTaskState.DOING, outcome: "", receipt }));
        }
        if (!a.id) throw new CommandError("invalid", "name the task, or give --receipt");
        const u: TaskUpdate = { title: opt(a, "title"), detail: opt(a, "detail"), threadId: opt(a, "thread"), outcome: opt(a, "outcome") };
        let verbWord = "updated";
        if (has(a, "state")) {
          u.state = stateOf(a.state ?? "");
          if (u.state === EmberTaskState.CANCELLED) verbWord = "canceled:";
        }
        if (Object.values(u).every((v) => v === undefined)) throw new CommandError("invalid", "nothing to change: give title, detail, state, thread, outcome or receipt");
        return Promise.resolve(update(a.id, verbWord, u));
      },
    }),
    verb("ember.task.done", {
      run: (_c, a) => {
        const u: TaskUpdate = { state: EmberTaskState.DONE, outcome: opt(a, "outcome") };
        if (has(a, "branch")) {
          const branch = (a.branch ?? "").trim().replace(/^origin\//, "");
          checkTaskBranch(world, a.id ?? "", branch);
          u.branch = branch;
        }
        return Promise.resolve(update(a.id ?? "", "done:", u));
      },
    }),
    verb("ember.task.versions", {
      run: (c, a) => {
        requestAccess(world, c, "versions");
        const list = readSync(world, "ember.task.versions", { id: a.id }) as EmberVersionListResult;
        const lines = list.items.map((v) => [`v${String(v.version)} ${v.taskId}@${String(Date.parse(v.updatedAt ?? ""))} ${v.title}`, v.branch, v.outcome, v.warning].filter(Boolean).join(" · "));
        return Promise.resolve({ message: lines.join("\n") || "No saved versions.", resultJson: goJSON(list) });
      },
    }),
    taskStart(world),
    verb("ember.task.list", {
      run: (c, a) => {
        const ids = (a.task ?? "").split("\n").filter(Boolean);
        const all = ember.derived();
        for (const id of ids) if (!all.some((t) => t.id === id)) throw new ConnectError(`Ember has no task with the id ${goQuote(id)}`, Code.NotFound);
        const search = recordSearchArgs(c, { ...a, limit: a.limit ?? "50" }, 50);
        // One read, which the text shows and --json is.
        const list = readSync(world, "ember.task.list", {
          ...(ids.length > 0 && { task: ids }), ...(a.state && { state: a.state }), ...(a.all === "true" && { all: true }),
          ...(a.from && { from: a.from }), ...(a.to && { to: a.to }), ...(a.after && { after: a.after }), limit: search.limit,
        }) as { items: { id: string }[] };
        const shown = list.items.map((item) => all.find((t) => t.id === item.id)).filter((t): t is BoardTask => !!t);
        const now = new Date();
        if (ids.length > 0) return Promise.resolve({ message: shown.map((t) => formatTask(t, all, now)).join("\n\n"), resultJson: goJSON(list) });
        if (a.state) return Promise.resolve({ message: shown.length === 0 ? `no ${a.state} tasks` : formatTasks(shown, all, now), resultJson: goJSON(list) });
        const board = selectBoard(all, { from: search.from, to: search.to, limit: search.limit, all: a.all === "true", after: a.after ?? "" }, now);
        return Promise.resolve({ message: renderBoard(board, ember.timerList(), now).trimEnd(), resultJson: goJSON(list) });
      },
    }),
  ];
};

/** checkTaskBranch: origin/<branch> exists in the worktree of task id's worker. */
function checkTaskBranch(world: World, id: string, branch: string): void {
  if (branch === "") throw new CommandError("invalid", "an empty branch");
  const t = world.ember.task(id);
  if (!t) throw new ConnectError(`not found: no task ${id}`, Code.NotFound);
  if (!t.threadId) throw new CommandError("invalid", `task ${t.id} has no worker thread whose worktree to check`);
  const w = world.threads.get(t.threadId);
  if (!w) throw new ConnectError(`thread not found: ${t.threadId}`, Code.NotFound);
  const wt = w.worktreePath;
  if (!wt) throw new CommandError("invalid", `the worker ${t.threadId} of task ${t.id} has no worktree`);
  // The fixture's git: origin has the default branch of a project with a remote, and every branch a worktree tracks.
  const project = [...world.projects.values()].find((p) => p.worktrees.some((x) => x.path === wt));
  const found = !!project && project.remotes.length > 0 && (branch === project.defaultBranch || project.worktrees.some((x) => x.status.upstream === `origin/${branch}`));
  if (!found) throw new ConnectError(`origin/${branch} does not exist in ${wt}: the worker has not pushed it (git -C ${wt} fetch, then check again)`, Code.FailedPrecondition);
}

/**
 * ember.task.start: the worker through thread.new (its defaults, checks and message its own),
 * then the task, doing and linked to it. Nothing is written when the worker does not start.
 */
function taskStart(world: World): CommandEntry {
  const ember = world.ember;
  return verb("ember.task.start", {
    run: async (c: UiContext | undefined, a) => {
      if (has(a, "request")) {
        requestAccess(world, c);
        if (has(a, "task")) throw new CommandError("invalid", "use ember request link <id> --task <task> before starting an existing task");
      }
      const creator = (a["created-by"] ?? "").trim() || ember.status().threadId || "";
      if (!creator) throw new CommandError("invalid", "Ember has no thread yet (code-foundry settings set ember.enabled true), and none was given");
      if (has(a, "budget")) {
        const raw = a.budget ?? "";
        const v = Number(raw.trim().replace(/^\$/, ""));
        if (raw.trim() === "" || !Number.isFinite(v) || v < 0) throw new CommandError("invalid", `${goQuote(raw)} is not an amount in USD (5, 5.00, 0.25; 0 for none)`);
      }
      const newWorktree = a["new-worktree"] !== "false";
      if ((a.base ?? "") !== "" && !newWorktree) throw new CommandError("invalid", "--base only applies with --new-worktree");
      const p = startPiece(world, a);
      const labels = ["ember", p.id];
      for (const l of (a.labels ?? "").split(/[,\n]/).map((x) => x.trim()).filter(Boolean)) if (!labels.includes(l)) labels.push(l);
      const raw: Record<string, string> = {
        project: a.project ?? "",
        name: p.title,
        prompt: a.prompt ?? "",
        "created-by": creator,
        labels: labels.join(","),
        notify: "true",
        "notify-repeat": "true",
        key: p.id,
      };
      for (const name of ["brief", "budget", "base"]) if (a[name]) raw[name] = a[name] ?? "";
      if (newWorktree) raw["new-worktree"] = "true";
      // thread.new's refusal, in its code and words after the worker's.
      const worker = p.existing ? `the worker did not start; task ${p.id} stays ${p.state}` : "the worker did not start, so no task was added";
      let out: { message: string; resultJson: string };
      try {
        const r = world.invoke("thread.new", c, raw, answerIn(c));
        out = typeof r === "string" ? { message: r, resultJson: "" } : await r;
      } catch (err) {
        throw wrapError(worker, err);
      }
      const made = (out.resultJson ? JSON.parse(out.resultJson) : {}) as { thread?: { id?: string; worktreePath?: string; baseRef?: string } };
      const w = made.thread ?? {};
      const tid = w.id ?? "";
      if (!tid) throw new CommandError("refused", `thread.new answered no thread for task ${p.id}`, true);
      let id: string;
      try {
        id = call(() =>
          p.existing
            ? ember.updateTask(p.id, { state: EmberTaskState.DOING, threadId: tid, outcome: "" })
            : ember.addTask({ id: p.id, requestId: a.request, title: p.title, detail: a.detail ?? "", parentId: a.parent ?? "", threadId: tid, state: EmberTaskState.DOING }),
        );
      } catch (err) {
        throw wrapError(`thread ${tid} started, but task ${p.id} is not written`, err);
      }
      const worktreePath = w.worktreePath ?? "";
      const view: Record<string, unknown> = { task: taskRecord(world, id), threadId: tid, worktreePath };
      if (w.baseRef) view.baseRef = w.baseRef;
      return { message: `started task ${id} with thread ${tid} in ${worktreePath}`, resultJson: goJSON(view) };
    },
  });
}

const has = (a: Record<string, string>, name: string) => a[name] !== undefined;

/** startPiece: ember.task.start's task, checked before the worker starts. */
function startPiece(world: World, a: Record<string, string>): { id: string; title: string; existing: boolean; state: string } {
  const id = a.task ?? "";
  if (!id) {
    const title = a.title ?? "";
    if (title.trim() === "") throw new CommandError("invalid", "give the new task's title, or --task <id> to start a task on the board");
    call(() => {
      world.ember.checkTask({ requestId: a.request, title, detail: a.detail ?? "", parentId: a.parent ?? "", state: EmberTaskState.DOING });
    });
    return { id: newTaskId(), title: title.trim(), existing: false, state: "" };
  }
  for (const name of ["title", "detail", "parent"]) {
    if (has(a, name)) throw new CommandError("invalid", `--task starts the task as it is on the board; change its ${name} with ember task edit first`);
  }
  const t = world.ember.task(id);
  if (!t) throw new ConnectError(`not found: no task ${id}`, Code.NotFound);
  if (t.state !== EmberTaskState.TODO && t.state !== EmberTaskState.BLOCKED) {
    throw new CommandError("invalid", `task ${t.id} is ${stateName(t.state)}; only a todo or blocked task starts a worker`);
  }
  if (world.ember.taskIds().some((cid) => world.ember.task(cid)?.parentId === t.id)) throw new CommandError("invalid", `task ${t.id} has subtasks: start each of them`);
  return { id: t.id, title: t.title, existing: true, state: stateName(t.state) };
}
