/**
 * A thread's report, budget and asks, and a lead passing a worker's request up
 * (internal/store/thread/metadata.go Report and SetBudget, ask.go, passup.go;
 * internal/command/commands_thread_metadata.go, commands_thread_passup.go).
 *
 * An ask is kept here (the daemon keeps it on the row, unpersisted): a creator's wait answers
 * with it (conversation/wait.ts setAskSource), and pass-up can pass it up. The ask's wake goes
 * into the creator's conversation (mock/wakeText.ts deliverAsk), within its wake limit.
 */
import { timestampDate, type Timestamp } from "@bufbuild/protobuf/wkt";
import { ThreadReportStatus, ThreadState, ThreadStatus, type AskThreadRequest, type ReportThreadRequest, type SetThreadBudgetRequest } from "../../../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { MessageOrigin, ThreadRequestState, type PassUpQuestionRequest } from "../../../src/gen/codefoundry/v1/thread_pb";
import { verb, type CommandEntry } from "../../command";
import { CommandError } from "../../errors";
import type { World } from "../../world";
import { askingThread, goTable, plural, questionsOf, threadLabel, type ItemInit, type ThreadInit } from "./format";
import { plainResult } from "./rpc";
import { setAskSource } from "./wait";
import { threadRecord, transcriptItem } from "../../publicRecords";
import { create } from "@bufbuild/protobuf";
import { RemovedThreadSchema } from "../../../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { callerThread, resolveId } from "../../invoke";
import { list } from "../lifecycleBackend";
import { removedReport, subtreeName } from "../lifecycleWords";
import { deliverAsk, WAKE_LIMIT } from "../../wakeText";
import { trimSpace } from "../../goStrings";

const hasThread = (ctx: { activeThreadId?: string } | undefined) => Boolean(ctx?.activeThreadId);
const hasThreadOrCLI = (ctx: { activeThreadId?: string; activeView?: string } | undefined) => Boolean(ctx?.activeThreadId) || !ctx?.activeView;

const MAX_SUMMARY = 1000;
const MAX_DATA = 16 << 10;
const MAX_ASK = 4000;
const ASK_REPEAT_MS = 60_000;

const REPORT_STATUSES: Record<string, ThreadReportStatus> = { done: ThreadReportStatus.DONE, blocked: ThreadReportStatus.BLOCKED, failed: ThreadReportStatus.FAILED, progress: ThreadReportStatus.PROGRESS };
const reportName = (s: ThreadReportStatus) => Object.entries(REPORT_STATUSES).find(([, v]) => v === s)?.[0] ?? "";

interface Asked {
  question: string;
  assuming: string;
  at: number;
}

/** What a world's threads asked and passed up, kept off the thread rows as the daemon keeps them in memory. */
interface State {
  asked: Map<string, Asked>;
  /** The worker's ask passed up last (its time), one pass-up per ask. */
  passedAsk: Map<string, number>;
  /** Open passed-up requests: worker → its request ids passed up ("" for an ask). */
  passed: Map<string, Set<string>>;
}

const states = new WeakMap<World, State>();
function state(world: World): State {
  let s = states.get(world);
  if (!s) {
    s = { asked: new Map(), passedAsk: new Map(), passed: new Map() };
    states.set(world, s);
  }
  return s;
}

const proto = (world: World, id: string): ThreadInit => world.threadMsg(world.thread(id));
const runes = (s: string) => Array.from(s).length;

/** FormatUSD / formatBudget: two decimals, or every digit below a cent. */
function formatBudget(usd: number): string {
  return usd >= 0.01 || usd === 0 ? `$${usd.toFixed(2)}` : `$${String(usd)}`;
}

/** command formatUSD: four decimals below a cent. */
function formatUSD(v: number): string {
  return v > 0 && v < 0.01 ? `$${v.toFixed(4)}` : `$${v.toFixed(2)}`;
}

/** CutReportSummary. */
function cutSummary(s: string): string {
  const r = Array.from(s);
  return r.length <= MAX_SUMMARY ? s : `${r.slice(0, MAX_SUMMARY - 1).join("")}…`;
}

/** Manager.Report. */
export function report(world: World, req: Pick<ReportThreadRequest, "id" | "status" | "summary" | "data">): { thread: ThreadInit; summaryCutFrom: number } {
  if (!reportName(req.status)) throw new CommandError("invalid", `invalid argument: report status ${String(req.status)}: give done, blocked, failed or progress`);
  const summary = trimSpace(req.summary);
  if (summary.includes("\u0000")) throw new CommandError("invalid", "invalid argument: report summary contains a NUL byte");
  let data = trimSpace(req.data);
  if (data) {
    let obj: unknown;
    try {
      obj = JSON.parse(data);
    } catch {
      obj = null;
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new CommandError("invalid", "invalid argument: report data must be a JSON object");
    data = JSON.stringify(obj);
    if (Buffer.byteLength(data) > MAX_DATA) throw new CommandError("invalid", `invalid argument: report data is ${String(Buffer.byteLength(data))} bytes; at most ${String(MAX_DATA)}`);
  }
  const s = world.thread(req.id);
  s.report = { status: req.status, summary: cutSummary(summary), data, at: new Date() };
  world.threadChanged(s.id);
  const n = runes(summary);
  return { thread: proto(world, s.id), summaryCutFrom: n > MAX_SUMMARY ? n : 0 };
}

/** Manager.SetBudget. */
export function setBudget(world: World, req: Pick<SetThreadBudgetRequest, "id" | "budgetUsd">): { thread: ThreadInit } {
  const usd = req.budgetUsd;
  if (!Number.isFinite(usd) || usd < 0) throw new CommandError("invalid", `invalid argument: budget ${String(usd)}: give 0 (none) or a positive amount in USD`);
  const s = world.thread(req.id);
  s.budgetUsd = usd;
  world.threadChanged(s.id);
  return { thread: proto(world, s.id) };
}

function cleanAsk(what: string, s: string): string {
  const t = trimSpace(s);
  if (t === "") throw new CommandError("invalid", `invalid argument: the ${what} is empty`);
  if (t.includes("\u0000")) throw new CommandError("invalid", `invalid argument: the ${what} contains a NUL byte`);
  if (runes(t) > MAX_ASK) throw new CommandError("invalid", `invalid argument: the ${what} is ${String(runes(t))} characters; at most ${String(MAX_ASK)}`);
  return t;
}

/** Manager.Ask: the creator, and whether this was the same question again within a minute (nothing sent). */
export function ask(world: World, req: Pick<AskThreadRequest, "id" | "question" | "assuming">): { creator: ThreadInit; repeated: boolean } {
  const question = cleanAsk("question", req.question);
  const assuming = cleanAsk("assumption", req.assuming);
  const s = world.thread(req.id);
  if (!s.createdBy) throw new CommandError("unavailable", "failed precondition: no thread created this one, so nothing is there to answer: use your question tool");
  const c = world.threads.get(s.createdBy);
  if (!c || c.archivedAt) throw new CommandError("unavailable", "failed precondition: the thread that created this one is gone: use your question tool");
  const st = state(world);
  const now = Date.now();
  const last = st.asked.get(s.id);
  if (last && last.question === question && now - last.at < ASK_REPEAT_MS) return { creator: proto(world, c.id), repeated: true };
  if (!deliverAsk(world, { id: s.id, name: s.name }, c.id, question, assuming, new Date(now))) {
    throw new CommandError("unavailable", `failed precondition: thread ${c.id} reached its wake limit (${String(WAKE_LIMIT)} an hour): nothing was sent; go on with your assumption`);
  }
  st.asked.set(s.id, { question, assuming, at: now });
  world.logs.calls.push(`ask ${s.id} ${question}`);
  return { creator: proto(world, c.id), repeated: false };
}

/** A message from a thread above the worker came after its ask: the ask is answered. */
function askAnswered(world: World, worker: string, at: number): boolean {
  return world.logs.itemsOf(worker).some((it) => {
    const p = it.payload;
    if (p?.case !== "userMessage" || !p.value.sentByThreadId || (p.value.origin ?? MessageOrigin.USER) !== MessageOrigin.USER) return false;
    const t = it.createdAt ? timestampDate(it.createdAt as Timestamp).getTime() : 0;
    return t > at && world.createdByChain(worker, p.value.sentByThreadId);
  });
}

/** Manager.PassUp. */
export function passUp(world: World, req: Pick<PassUpQuestionRequest, "leadThreadId" | "workerId" | "requestId">) {
  const lead = trimSpace(req.leadThreadId);
  const worker = trimSpace(req.workerId);
  const requestId = trimSpace(req.requestId);
  if (!lead) throw new CommandError("invalid", "invalid argument: only a lead passes up a question: run it from the thread that created the worker");
  if (!worker) throw new CommandError("invalid", "invalid argument: name the worker whose question to pass up");
  const w = world.thread(worker);
  const l = world.thread(lead);
  if (!world.createdByChain(worker, lead)) throw new CommandError("unavailable", `failed precondition: thread ${lead} did not create thread ${worker}: a lead passes up only its own workers' questions`);
  if (l.archivedAt) throw new CommandError("unavailable", `failed precondition: thread ${lead} is archived or being removed`);
  if (w.archivedAt) throw new CommandError("unavailable", `failed precondition: thread ${worker} is archived or being removed: it asks nothing`);
  const st = state(world);
  const passed = st.passed.get(worker) ?? new Set<string>();
  const already = () => new CommandError("unavailable", `failed precondition: thread ${worker}'s request is already passed up to the user: keep working; you will be told the answer`);
  // The worker's own requests only: a request passed up to it from below is not its to pass.
  const pending = world.logs.pendingOf(worker).filter((p) => !p.fromThreadId);
  let target = requestId ? pending.find((p) => p.requestId === requestId) : pending.find((p) => !passed.has(p.requestId ?? ""));
  if (requestId) {
    if (!target) throw new CommandError("unavailable", `failed precondition: thread ${worker} has no pending request ${requestId}`);
    if (passed.has(requestId)) throw already();
  }
  const reqId = `pu-${Math.random().toString(16).slice(2, 14)}`;
  const from = { fromThreadId: worker, fromName: w.name };
  let payload: ItemInit["payload"];
  let kind: "question" | "permission" | "ask";
  let question = "";
  let summary: string;
  if (target) {
    const it = world.logs.itemsOf(worker).find((x) => x.id === target.itemId);
    const r = it?.payload?.case === "question" || it?.payload?.case === "permission" ? it.payload : undefined;
    if (!r || r.value.state !== ThreadRequestState.PENDING) throw new CommandError("unavailable", `failed precondition: thread ${worker}'s request ${target.requestId ?? ""} is no longer open`);
    if (r.case === "permission") {
      kind = "permission";
      const v = r.value;
      payload = { case: "permission", value: { requestId: reqId, toolName: v.toolName, displayName: v.displayName, title: v.title, description: v.description, blockedPath: v.blockedPath, decisionReason: v.decisionReason, inputJson: v.inputJson, suggestionsJson: v.suggestionsJson, state: ThreadRequestState.PENDING, passedUp: from } };
      summary = `From ${w.name || worker}: ${target.summary ?? ""}`;
    } else {
      kind = "question";
      question = questionsOf(r.value.inputJson)[0]?.question ?? "";
      payload = { case: "question", value: { requestId: reqId, toolName: "AskUserQuestion", inputJson: r.value.inputJson, state: ThreadRequestState.PENDING, passedUp: from } };
      summary = `From ${w.name || worker}: ${question}`;
    }
  } else {
    const a = st.asked.get(worker);
    if (!a) {
      if (passed.size > 0) throw already();
      throw new CommandError("unavailable", `failed precondition: thread ${worker} has no open question or permission prompt to pass up`);
    }
    if ((st.passedAsk.get(worker) ?? -1) >= a.at) throw already();
    if (askAnswered(world, worker, a.at)) throw new CommandError("unavailable", `failed precondition: thread ${worker}'s ask was answered: a message from you came after it; nothing to pass up`);
    kind = "ask";
    question = a.question;
    st.passedAsk.set(worker, a.at);
    const input = JSON.stringify({ questions: [{ question: a.question, header: "", multiSelect: false, options: [] }] });
    payload = { case: "question", value: { requestId: reqId, toolName: "AskUserQuestion", inputJson: input, state: ThreadRequestState.PENDING, passedUp: { ...from, threadAsk: true, assuming: a.assuming } } };
    summary = `From ${w.name || worker}: ${a.question}`;
  }
  passed.add(target?.requestId ?? "");
  st.passed.set(worker, passed);
  const reason = `${kind === "permission" ? "permission" : "question"}: ${summary}`;
  const item = world.logs.passUpTo(lead, payload, { requestId: reqId, question: kind !== "permission", toolName: kind === "permission" ? (target?.toolName ?? "") : "AskUserQuestion", summary, fromThreadId: worker }, reason, target?.requestId ?? "", kind);
  world.logs.calls.push(`pass-up ${lead} ${worker} ${kind}`);
  return { worker: proto(world, worker), threadAsk: kind === "ask", question, item, permission: kind === "permission" };
}

function parseUSD(s: string): number {
  const t = trimSpace(s).replace(/^\$/, "");
  const v = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t) ? Number(t) : NaN;
  if (!Number.isFinite(v) || v < 0) throw new CommandError("invalid", `${JSON.stringify(s)} is not an amount in USD (5, 5.00, 0.25; 0 for none)`);
  return v;
}

const ASK_RULE = "The answer arrives as a message: at your next tool call, or as a new turn once yours has ended. Never wait for it with sleep, a timer or polling: with nothing left to do, end your turn";

const LIST_STATUS: Partial<Record<ThreadStatus, string>> = { [ThreadStatus.BUSY]: "busy", [ThreadStatus.IDLE]: "idle", [ThreadStatus.NEEDS_ATTENTION]: "attention", [ThreadStatus.ERROR]: "error" };

/** thread.reports' rows (commands_thread_reports.go threadReport, removedReport) over ThreadService.List with the command's filter. */
function threadReports(world: World, a: Record<string, string>): { rows: Record<string, unknown>[]; total: number } {
  let by = trimSpace(a["created-by"] ?? "");
  if (by && by !== "user") by = resolveId("thread", by, [...world.threads.keys()]);
  // all here only adds the archived and removed threads: ThreadFilter.all would also drop created-by and labels.
  const listed = list(world, {
    includeArchived: !!a.archived || a.all === "true",
    onlyArchived: a.archived === "only",
    includeRemoved: a.all === "true",
    createdBy: by,
    labels: (a.labels ?? "").split(/[,\n]/).map((l) => trimSpace(l)).filter(Boolean),
    descendantsOf: a["descendants-of"] ?? "",
  });
  const rows: Record<string, unknown>[] = listed.threads.map(({ s: t, depth }) => {
    const m = world.threadMsg(t);
    const r = t.report;
    let data: unknown;
    try {
      data = r?.data ? JSON.parse(r.data) : undefined;
    } catch {
      data = r?.data;
    }
    return {
      id: t.id,
      name: t.name,
      status: LIST_STATUS[m.status ?? ThreadStatus.UNSPECIFIED] ?? (m.state === ThreadState.DISCONNECTED ? "not started" : "starting"),
      reportStatus: r ? reportName(r.status) || "none" : "none",
      ...(r?.summary ? { reportSummary: r.summary } : {}),
      ...(data !== undefined ? { reportData: data } : {}),
      ...(r ? { reportAt: r.at.toISOString() } : {}),
      ...(m.reportStale ? { stale: true } : {}),
      createdBy: t.createdBy,
      labels: [...t.labels],
      ...(m.costUsd ? { costUsd: m.costUsd } : {}),
      ...(depth !== undefined ? { depth } : {}),
      json: reportedJson(m, depth),
    };
  });
  for (const r of listed.removed) {
    const gone = create(RemovedThreadSchema, r);
    let data: unknown;
    try {
      data = gone.reportData ? JSON.parse(gone.reportData) : undefined;
    } catch {
      data = gone.reportData;
    }
    rows.push({
      id: gone.id, name: gone.name, reportStatus: reportName(gone.reportStatus) || "none",
      ...(gone.reportSummary ? { reportSummary: gone.reportSummary } : {}),
      ...(data !== undefined ? { reportData: data } : {}),
      removed: true, ...(gone.costUsd ? { costUsd: gone.costUsd } : {}),
      json: removedReport(gone),
    });
  }
  const status = a.status ?? "";
  const limit = Number(a.limit || "0");
  const wanted = rows.filter((r) => !status || r.reportStatus === status);
  return { rows: limit > 0 ? wanted.slice(0, limit) : wanted, total: wanted.length };
}

/** A row as thread.reports' --json has it (ReportedThread): the report as thread.get has it. */
const reportedThread = (r: Record<string, unknown>) => r.json as Record<string, unknown>;

/** threadReport: a live thread's row of thread.reports' --json. */
function reportedJson(m: ThreadInit, depth: number | undefined): Record<string, unknown> {
  const rec = threadRecord(m);
  return {
    id: m.id ?? "", ...(m.name ? { name: m.name } : {}), status: rec.status, ...(rec.report ? { report: rec.report } : {}),
    ...(m.createdBy ? { createdByThreadId: m.createdBy } : {}), labels: [...(m.labels ?? [])], costUsd: m.costUsd ?? 0, ...(depth !== undefined ? { depth } : {}),
  };
}

const STALE_NOTE = "(report predates its last message)";

/** formatThreadReports: aligned rows, the data under each with full, a subtree with costs and a total line. */
function formatThreadReports(reports: Record<string, unknown>[], f: { archived: boolean; all: boolean; tree: boolean }, full: boolean): string {
  if (reports.length === 0) {
    if (!f.archived) return "no threads (archived threads are left out; --archived include adds them)";
    if (!f.all) return "no threads (removed threads are left out; --all includes them)";
    return "no threads";
  }
  let cost = 0;
  const rows = reports.map((r) => {
    let st = r.reportStatus === "none" ? "-" : String(r.reportStatus);
    const name = (typeof r.name === "string" ? r.name : "") || "(unnamed)";
    let summary = (typeof r.reportSummary === "string" ? r.reportSummary : "").split(/\p{White_Space}+/u).filter(Boolean).join(" ");
    if (r.removed) {
      if (st === "-") summary = "no report";
      else summary = summary === "" ? `last report ${st}` : `last report ${st}: ${summary}`;
      st = "removed";
    }
    if (r.reportData !== undefined && !full) summary = trimSpace(`${summary} (data)`);
    if (r.stale) {
      st += "*";
      summary = trimSpace(`${summary} ${STALE_NOTE}`);
    }
    const usd = typeof r.costUsd === "number" ? r.costUsd : 0;
    if (f.tree) {
      cost += usd;
      return [String(r.id), st, subtreeName(name, typeof r.depth === "number" ? r.depth : 0), formatUSD(usd), summary];
    }
    return [String(r.id), st, name, summary];
  });
  const lines = goTable(rows).split("\n");
  const out: string[] = [];
  lines.forEach((line, i) => {
    out.push(line);
    const data = reports[i]?.reportData;
    if (full && data !== undefined) out.push(`    ${JSON.stringify(data, null, 2).split("\n").join("\n    ")}`);
  });
  if (f.tree) out.push(`total: ${plural(reports.length, "thread")}, ${formatUSD(cost)}`);
  return out.join("\n");
}

export function metadataCommands(world: World): CommandEntry[] {
  setAskSource({
    askOf: (w, id) => state(w).asked.get(id),
  });
  return [
    verb("thread.report", {
      when: hasThread,
      run: (_ctx, a) => {
        const res = report(world, { id: a.id ?? "", status: REPORT_STATUSES[a.status ?? ""] ?? ThreadReportStatus.UNSPECIFIED, summary: a.summary ?? "", data: a.data ?? "" });
        const s = res.thread;
        let msg = `reported ${reportName(s.reportStatus ?? ThreadReportStatus.UNSPECIFIED)} on thread ${threadLabel(s)}`;
        if (res.summaryCutFrom > 0) msg += ` (the summary had ${String(res.summaryCutFrom)} characters and was cut to 1000; details belong in --data)`;
        if (s.reportSummary) msg += `: ${s.reportSummary}`;
        return plainResult(msg, threadRecord(s));
      },
    }),
    verb("thread.ask", {
      when: hasThread,
      run: (_ctx, a) => {
        const res = ask(world, { id: a.id ?? "", question: a.question ?? "", assuming: a.assuming ?? "" });
        const who = threadLabel(res.creator);
        const msg = res.repeated
          ? `you just asked thread ${who} that; nothing was sent`
          : `asked thread ${who}; keep working on your assumption. If it is right you will not hear back; if it is wrong you get an answer. ${ASK_RULE}`;
        return plainResult(msg, threadRecord(res.creator));
      },
    }),
    verb("thread.budget", {
      when: hasThread,
      run: (_ctx, a) => {
        const res = setBudget(world, { id: a.id ?? "", budgetUsd: parseUSD(a.usd ?? "") });
        const s = res.thread;
        const spent = `spent ${formatUSD(s.costUsd ?? 0)}`;
        const msg = s.budgetUsd ? `budget of thread ${threadLabel(s)}: ${formatBudget(s.budgetUsd)} (${spent})` : `removed the budget of thread ${threadLabel(s)} (${spent})`;
        return plainResult(msg, threadRecord(s));
      },
    }),
    verb("thread.reports", {
      run: (_ctx, a) => {
        const limit = Number(a.limit || "0");
        if (limit < 0) throw new CommandError("invalid", `limit must be 0 (no limit) or more, not ${String(limit)}`);
        const { rows, total } = threadReports(world, a), more = rows.length < total;
        const f = { archived: !!a.archived || a.all === "true", all: a.all === "true", tree: (a["descendants-of"] ?? "") !== "" };
        const text = formatThreadReports(rows, f, a.full === "true") + (more ? `\n(the ${String(rows.length)} most recently active of ${String(total)}; a larger --limit lists more)` : "");
        return plainResult(text, { items: rows.map(reportedThread), more, total });
      },
    }),
    verb("thread.pass-up", {
      when: hasThreadOrCLI,
      run: (ctx, a) => {
        const res = passUp(world, { leadThreadId: askingThread(ctx, callerThread(ctx)), workerId: a.id ?? "", requestId: a.request ?? "" });
        let msg = `passed thread ${threadLabel(res.worker)}'s ${res.permission ? "permission prompt" : "question"} up to the user; keep working. `;
        msg += res.threadAsk
          ? "It goes on with its assumption; the user's answer reaches it as your message, and you are woken with the answer"
          : "It waits on the answer, which reaches it as if the user had answered it there; you are woken with the answer";
        // PassedUp: the worker as thread.get reads it, and the item that asked.
        return plainResult(msg, { thread: threadRecord(res.worker), question: res.question, item: transcriptItem(res.item, true), permission: res.permission, threadAsk: res.threadAsk });
      },
    }),
  ];
}

export function metadataRpcs(world: World) {
  return {
    report: (req: ReportThreadRequest) => report(world, req),
    ask: (req: AskThreadRequest) => ask(world, req),
    setBudget: (req: SetThreadBudgetRequest) => setBudget(world, req),
    passUp: (req: PassUpQuestionRequest) => passUp(world, req),
  };
}
