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
import { type BoardTask, type BoardThread, type MockRequest, type RequestMessage, EMBER_DIR, EmberError, newTaskId, open, type TaskUpdate, unclosed } from "../ember";
import { publicFollowUp } from "../emberFollowUps";
import { resetCommands } from "../emberReset";
import { recalledChat, type Evidence } from "../emberRecall";
import { CommandError, wrapError } from "../errors";
import { goJSON } from "../goJson";
import { readFor, readSync } from "../readRegistry";
import { callerIsUser, answerIn, callerThread, givenArg, goQuote } from "../invoke";
import { table } from "../tabwriter";
import type { World } from "../world";
import type { AreaCommands } from "./area";

export { emberService } from "../emberVersions";

const STATE_NAMES: Record<number, string> = {
  [EmberTaskState.TODO]: "todo",
  [EmberTaskState.DOING]: "doing",
  [EmberTaskState.BLOCKED]: "blocked",
  [EmberTaskState.DONE]: "done",
  [EmberTaskState.CANCELLED]: "cancelled",
};
const stateName = (s: EmberTaskState) => STATE_NAMES[s] ?? "unspecified";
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

/** publicrecord.EmberTask: a task as the read ember.task gives it. */
const taskRecord = (world: World, id: string) => readSync(world, "ember.task", { id });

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

/** formatEmberTask: ember.task.show's text. */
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

/** ember.RenderBoard: BOARD.md. */
function renderBoard(tasks: BoardTask[], timers: { id: string; nextAt: Date; every: string; note: string }[], now: Date): string {
  const sameDay = (a: Date) => a.getFullYear() === now.getFullYear() && a.getMonth() === now.getMonth() && a.getDate() === now.getDate();
  const clock = (d: Date) => `${sameDay(d) ? `${p2(d.getHours())}:${p2(d.getMinutes())}` : short(d)} ${zoneAbbr(d)}`;
  const abbr = zoneAbbr(now);
  const name = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const zone = name && name !== abbr ? `${name} (${abbr})` : abbr;
  let b = "# Task board\n\n";
  b += `As of ${String(now.getFullYear())}-${p2(now.getMonth() + 1)}-${p2(now.getDate())} ${p2(now.getHours())}:${p2(now.getMinutes())} ${abbr}. \`code-foundry ember board\` prints it live; \`ember task show <id>\` one task.\n`;
  b += `Time zone: ${zone}, local times. Every time in this seed is local; give the user local times, never UTC.\n`;
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const closedToday = (t: BoardTask) =>
    (t.state === EmberTaskState.DONE && t.doneAt !== null && t.doneAt >= midnight) || (t.state === EmberTaskState.CANCELLED && t.updatedAt >= midnight);
  const doneToday = (t: BoardTask) => {
    if (closedToday(t)) return true;
    if (open(t.state) || !t.parentId) return false;
    const p = tasks.find((x) => x.id === t.parentId);
    return p !== undefined && closedToday(p);
  };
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
    ["Done today", doneToday],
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
  if (tasks.length === 0) b += "\nNo tasks yet.\n";
  let done = 0;
  let cancelled = 0;
  for (const t of tasks) {
    if (open(t.state) || doneToday(t)) continue;
    if (t.state === EmberTaskState.DONE) done++;
    else if (t.state === EmberTaskState.CANCELLED) cancelled++;
  }
  if (done + cancelled > 0) b += `\nEarlier: ${String(done)} done, ${String(cancelled)} cancelled (\`code-foundry ember task list --all\`).\n`;
  else if (shown === 0 && tasks.length > 0) b += "\nNothing open.\n";
  return b;
}

/** emberErr: a bad argument is InvalidArgument, a missing task NotFound, a refusal FailedPrecondition. */
function emberErr(err: unknown): never {
  if (!(err instanceof EmberError)) throw err;
  if (err.kind === "invalid") throw new CommandError("invalid", err.message);
  throw new ConnectError(err.message, err.kind === "notfound" ? Code.NotFound : Code.FailedPrecondition);
}

function call<T>(f: () => T): T {
  try {
    return f();
  } catch (err) {
    emberErr(err);
  }
}

interface StatusView {
  enabled: boolean;
  threadId?: string;
  dir: string;
  epoch?: number;
  epochStartedAt?: string;
  epochAgeSeconds?: number;
  contextTokens: number;
  epochContextTokens: number;
  consolidating?: boolean;
  lastConsolidatedAt?: string;
  lastConsolidationError?: string;
  counts: { todo: number; doing: number; blocked: number; done: number; cancelled: number };
  openTasks: number;
}

const requestLine = (r: MockRequest) =>
  `${goTime(r.createdAt).slice(0, 10)} ${r.id} ${r.title} · updated ${goTime(r.updatedAt).slice(0, 16).replace("T", " ")} · tasks ${r.taskIds.join(", ") || "none"}`;

function messageLine(m: RequestMessage, brief: boolean): string {
  const text = [m.text, ...(m.attachments ?? [])].join("\n");
  const label = [m.kind, m.requestId, m.taskId].filter(Boolean).join(" ");
  return `${goTime(m.at).slice(0, 16).replace("T", " ")} ${m.itemId}${label ? ` [${label}]` : ""} ${brief ? oneLine(text, 200) : text}`;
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
export const publicMessage = (m: RequestMessage) => JSON.parse(JSON.stringify({ ...m, attachments: m.attachments ?? [] })) as Record<string, unknown>;

function requestCommands(world: World): CommandEntry[] {
  const ember = world.ember;
  /** withRead: the text, and the read of the command's name as its JSON. */
  const read = async (message: string, name: string, args: Record<string, unknown>) =>
    ({ message, resultJson: goJSON(await readFor(world, name, Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined && v !== "")))) });
  const change = (ctx: UiContext | undefined, a: Record<string, string>) => {
    requestAccess(world, ctx);
    const r = call(() => ember.recordRequest(a));
    return Promise.resolve({ message: requestLine(r), resultJson: goJSON(publicRequest(r, ember.requestHistory().messages)) });
  };
  const search = (kind: "messages" | "list" | "recall") => (ctx: UiContext | undefined, a: Record<string, string>) => {
    requestAccess(world, ctx);
    const { from, to } = a;
    const query = (a.query ?? "").trim().toLowerCase();
    const limit = Number(a.limit ?? 20);
    if (givenArg(ctx, "limit") && (limit < 1 || limit > 200)) throw new CommandError("invalid", `limit is 1 to 200, not ${String(limit)}`);
    const bad = recordSearchError({ query, from, to, limit });
    if (bad) throw new CommandError("invalid", bad.text);
    if (kind === "recall") {
      if (a.around && (query || from || to || givenArg(ctx, "limit") || a.after)) throw new CommandError("invalid", "use --around alone with an exact chat item id");
      const { lines } = afterArg(() => searchRecords(world, { query, from, to, limit, around: a.around, after: a.after ?? "" }));
      const args = a.around ? { around: a.around } : { query, from, to, limit, after: a.after };
      return read(lines.join("\n") || "no matching Ember history", "ember.recall", args);
    }
    if (kind === "messages") {
      const { rows, more } = afterArg(() => searchMessages(world, { query, from, to, limit, after: a.after ?? "" }));
      const lines = rows.map((m) => messageLine(m, true));
      if (more) lines.push(`More matches: narrow the search, or go on with --after ${rows.at(-1)?.itemId ?? ""}`);
      return read(lines.join("\n") || "no matching user messages", "ember.request.messages", { query, from, to, limit, after: a.after });
    }
    const { rows, more } = searchRequests(world, { query, from, to, limit });
    const lines = rows.map(requestLine);
    if (more) lines.push("More matches: narrow the search");
    return read(lines.join("\n") || "no matching requests", "ember.request.list", { query, from, to, limit });
  };
  return [
    verb("ember.request.add", { run: change }),
    verb("ember.request.link", { run: change }),
    verb("ember.recall", { run: search("recall") }),
    verb("ember.request.messages", { run: search("messages") }),
    verb("ember.request.list", { run: search("list") }),
    verb("ember.request.show", {
      run: (c, a) => {
        requestAccess(world, c);
        const h = ember.requestHistory();
        const r = h.requests.find((x) => x.id === a.id);
        if (!r) throw new ConnectError(`not found: no request ${a.id ?? ""}`, Code.NotFound);
        const all = ember.derived();
        const messages = h.messages.filter((m) => m.requestId === r.id);
        const tasks = all.filter((t) => r.taskIds.includes(t.parentId || t.id));
        const now = new Date();
        const message = [requestLine(r), ...messages.map((m) => messageLine(m, false)), ...tasks.map((t) => formatTask(t, all, now))].join("\n\n");
        return Promise.resolve({ message, resultJson: goJSON({ request: publicRequest(r, h.messages), messages: messages.map(publicMessage), tasks: tasks.map((t) => taskRecord(world, t.id)) }) });
      },
    }),
  ];
}

/** emberErr of --after: a message that is gone, or a next that no recall gave, is an invalid argument. */
function afterArg<T>(read: () => T): T {
  try {
    return read();
  } catch (err) {
    if (err instanceof GoneAfter || err instanceof BadAfter) throw new CommandError("invalid", err.message);
    throw err;
  }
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
  /** EmberStatusView: ember.status's JSON, in the daemon's field order. */
  const statusView = (): StatusView => {
    const s = ember.status();
    const c = { todo: 0, doing: 0, blocked: 0, done: 0, cancelled: 0, ...s.counts };
    const ageS = Math.floor((Date.now() - ember.epochStartedAt.getTime()) / 1000);
    return {
      enabled: s.enabled ?? false,
      ...(s.threadId ? { threadId: s.threadId } : {}),
      dir: EMBER_DIR,
      ...(ember.epoch ? { epoch: ember.epoch } : {}),
      epochStartedAt: goTime(ember.epochStartedAt),
      ...(ageS ? { epochAgeSeconds: ageS } : {}),
      contextTokens: ember.contextTokens,
      epochContextTokens: Number(s.epochContextTokens ?? 0),
      ...(ember.consolidating ? { consolidating: true } : {}),
      ...(ember.lastConsolidatedAt ? { lastConsolidatedAt: goTime(ember.lastConsolidatedAt) } : {}),
      ...(ember.lastConsolidationError ? { lastConsolidationError: ember.lastConsolidationError } : {}),
      counts: { todo: c.todo, doing: c.doing, blocked: c.blocked, done: c.done, cancelled: c.cancelled },
      openTasks: c.todo + c.doing + c.blocked,
    };
  };
  const formatStatus = (v: StatusView) => {
    const c = v.counts;
    let b = `Ember: ${v.enabled ? "on" : "off"} (${v.dir})\n`;
    if (!v.threadId) b += "thread: none yet (code-foundry ember enable)\n";
    else {
      let epoch = `epoch ${String(v.epoch ?? 0)}`;
      if (v.epochStartedAt) epoch += ` since ${short(ember.epochStartedAt)} (${age((v.epochAgeSeconds ?? 0) * 1000)})`;
      b += `thread: ${v.threadId}, ${epoch}, context ${compactTokens(v.contextTokens)} of ${compactTokens(v.epochContextTokens)} tokens\n`;
    }
    b += `tasks: ${String(c.doing)} doing, ${String(c.todo)} todo, ${String(c.blocked)} blocked, ${String(c.done)} done, ${String(c.cancelled)} cancelled\n`;
    if (ember.consolidating) b += "a new epoch is being prepared (consolidating its memory)\n";
    else if (ember.lastConsolidatedAt && ember.lastConsolidationError) b += `last consolidation ${short(ember.lastConsolidatedAt)} failed: ${ember.lastConsolidationError}\n`;
    else if (ember.lastConsolidatedAt) b += `last consolidation ${short(ember.lastConsolidatedAt)}\n`;
    return b.trimEnd();
  };
  /** EmberState: what the read ember.status gives. */
  const stateJSON = () => goJSON(readSync(world, "ember.status", {}));
  const setEnabled = (on: boolean) => {
    world.settings.update({ "ember.enabled": String(on) });
    const tid = statusView().threadId ?? "";
    if (!on) return { message: `Ember is off; its thread stays (${tid})`, resultJson: stateJSON() };
    if (!tid) return { message: "Ember is on; its thread is being made (code-foundry ember status)", resultJson: stateJSON() };
    return { message: `Ember is on: thread ${tid} in ${EMBER_DIR}`, resultJson: stateJSON() };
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
    ...(["list", "act", "propose", "decide"] as const).map((name) => verb("ember.followup." + name, {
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
        } else if (name === "decide") {
          if (!user) throw new ConnectError("Only you can approve a schedule", Code.PermissionDenied);
          agenda.decide(args.id ?? "", args.approve ?? "");
          result = { id: args.id, approved: args.approve === "true" };
        } else {
          if (user === (args.action === "deliver" || args.action === "ask")) throw new ConnectError("Not allowed to change this follow-up", Code.PermissionDenied);
          result = publicFollowUp(agenda.act(args));
        }
        if (name !== "list") ember.changed();
        return Promise.resolve({ message: "Follow-ups", resultJson: goJSON(result ?? {}) });
      },
    })),
    verb("ember.status", {
      run: () => Promise.resolve({ message: formatStatus(statusView()), resultJson: stateJSON() }),
    }),
    verb("ember.board", {
      run: () => {
        const all = ember.derived();
        return Promise.resolve({ message: renderBoard(all, ember.timerList(), new Date()).trimEnd(), resultJson: goJSON(readSync(world, "ember.board", {})) });
      },
    }),
    verb("ember.memory.list", {
      run: (c) => {
        memoryAccess(c);
        const entries = ember.memory;
        const lines = entries.map((e) => `${e.id} [${[e.kind, e.project, e.date, e.source].filter(Boolean).join(" · ")}] ${e.text}`);
        return Promise.resolve({ message: lines.join("\n") || "No private memories yet.", resultJson: goJSON(readSync(world, "ember.memory.list", {})) });
      },
    }),
    verb("ember.memory.add", { run: saveMemory }),
    verb("ember.memory.edit", { run: saveMemory }),
    verb("ember.memory.forget", {
      run: (c, a) => {
        memoryAccess(c);
        const entry = call(() => ember.forgetMemory(a.id ?? ""));
        return Promise.resolve({ message: `Forgot Ember memory ${entry.id}`, resultJson: goJSON(entry) });
      },
    }),
    verb("ember.remember", {
      run: (c, a) => {
        memoryAccess(c);
        const line = call(() => ember.remember(a.fact ?? ""));
        return Promise.resolve({ message: `remembered: ${line}`, resultJson: goJSON({ line }) });
      },
    }),
    verb("ember.reseed", {
      run: () => {
        call(() => {
          ember.reseed();
        });
        const msg = `Ember is in epoch ${String(ember.epoch)}; its next message starts a fresh session`;
        return Promise.resolve({ message: ember.lastConsolidationError ? `${msg} (its memory was kept as it was: ${ember.lastConsolidationError})` : msg, resultJson: stateJSON() });
      },
    }),
    verb("ember.enable", { run: () => Promise.resolve(setEnabled(true)) }),
    verb("ember.disable", { run: () => Promise.resolve(setEnabled(false)) }),
    verb("ember.task.add", {
      run: (c, a) => {
        if (has(a, "request")) requestAccess(world, c);
        const id = call(() => ember.addTask({ requestId: a.request, title: a.title ?? "", detail: a.detail ?? "", parentId: a.parent ?? "", threadId: a.thread ?? "", state: has(a, "state") ? stateOf(a.state ?? "") : undefined }));
        return Promise.resolve(one(id, "added"));
      },
    }),
    verb("ember.task.update", {
      run: (_c, a) => {
        const u: TaskUpdate = { title: opt(a, "title"), detail: opt(a, "detail"), threadId: opt(a, "thread"), outcome: opt(a, "outcome") };
        if (has(a, "state")) u.state = stateOf(a.state ?? "");
        if (Object.values(u).every((v) => v === undefined)) throw new CommandError("invalid", "nothing to change: give title, detail, state, thread or outcome");
        return Promise.resolve(update(a.id ?? "", "updated", u));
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
        const versions = world.emberVersions.list(a.id ?? "");
        const lines = versions.map((v) => [`v${String(v.version)} ${v.taskId}@${String(v.updatedAtMs)} ${v.title}`, v.branch, v.outcome, v.warning].filter(Boolean).join(" · "));
        return Promise.resolve({ message: lines.join("\n") || "No saved versions.", resultJson: goJSON(readSync(world, "ember.task.versions", { id: a.id })) });
      },
    }),
    verb("ember.task.revise", {
      run: (c, a) => {
        requestAccess(world, c, "versions");
        const receipt = a.receipt ?? "";
        const id = /^([^@]+)@\d+$/.exec(receipt)?.[1];
        if (!id) throw new CommandError("invalid", "use taskId@updatedAtMs from the review");
        return Promise.resolve(update(id, "reopened", { state: EmberTaskState.DOING, outcome: "", receipt }));
      },
    }),
    taskStart(world),
    verb("ember.task.cancel", {
      run: (_c, a) => Promise.resolve(update(a.id ?? "", "canceled:", { state: EmberTaskState.CANCELLED, outcome: opt(a, "why") })),
    }),
    verb("ember.task.list", {
      run: (_c, a) => {
        const allFlag = a.all === "true";
        const all = ember.derived();
        const list = all.filter((t) => allFlag || open(t.state));
        const resultJson = goJSON({ tasks: list.map((t) => taskRecord(world, t.id)) });
        if (list.length === 0) return Promise.resolve({ message: allFlag ? "no tasks" : "no open tasks (--all includes done and cancelled ones)", resultJson });
        return Promise.resolve({ message: formatTasks(list, all, new Date()), resultJson });
      },
    }),
    verb("ember.task.show", {
      run: (_c, a) => {
        const all = ember.derived();
        const t = all.find((x) => x.id === a.id);
        if (!t) throw new ConnectError(`not found: no task ${a.id ?? ""}`, Code.NotFound);
        return Promise.resolve({ message: formatTask(t, all, new Date()), resultJson: goJSON(taskRecord(world, t.id)) });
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
      if (!creator) throw new CommandError("invalid", "Ember has no thread yet (code-foundry ember enable), and none was given");
      if (has(a, "budget")) {
        const raw = a.budget ?? "";
        const v = Number(raw.trim().replace(/^\$/, ""));
        if (raw.trim() === "" || !Number.isFinite(v) || v < 0) throw new CommandError("invalid", `${goQuote(raw)} is not an amount in USD (5, 5.00, 0.25; 0 for none)`);
      }
      const newWorktree = a["new-worktree"] !== "false";
      if ((a.base ?? "") !== "" && !newWorktree) throw new CommandError("invalid", "only applies with new-worktree");
      const p = startPiece(world, a);
      const labels = ["ember", p.id];
      for (const l of (a.labels ?? "").split(",").map((x) => x.trim()).filter(Boolean)) if (!labels.includes(l)) labels.push(l);
      const raw: Record<string, string> = {
        project: a.project ?? "",
        name: p.title,
        prompt: a.prompt ?? "",
        "created-by": creator,
        labels: labels.join(","),
        notify: "true",
        "notify-repeat": "true",
        "request-id": p.id,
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
      const w = (out.resultJson ? JSON.parse(out.resultJson) : {}) as { id?: string; worktreePath?: string; baseRef?: string };
      const tid = w.id ?? "";
      if (!tid) throw new CommandError("unavailable", `thread.new answered no thread for task ${p.id}`, true);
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
    if (has(a, name)) throw new CommandError("invalid", `--task starts the task as it is on the board; change its ${name} with ember task update first`);
  }
  const t = world.ember.task(id);
  if (!t) throw new ConnectError(`not found: no task ${id}`, Code.NotFound);
  if (t.state !== EmberTaskState.TODO && t.state !== EmberTaskState.BLOCKED) {
    throw new CommandError("invalid", `task ${t.id} is ${stateName(t.state)}; only a todo or blocked task starts a worker`);
  }
  if (world.ember.taskIds().some((cid) => world.ember.task(cid)?.parentId === t.id)) throw new CommandError("invalid", `task ${t.id} has subtasks: start each of them`);
  return { id: t.id, title: t.title, existing: true, state: stateName(t.state) };
}
