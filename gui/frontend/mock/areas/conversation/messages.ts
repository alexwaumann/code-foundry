/**
 * Messages, requests and a thread's settings: thread.send, .compact, .interrupt, .respond,
 * .message.cancel and .resend, .set-model, .set-mode and .set-effort, and their RPCs
 * (internal/command/commands_thread.go, commands_thread_compact.go,
 * commands_thread_message.go; internal/api/thread.go, thread_cancel.go).
 */
import { randomBytes } from "node:crypto";
import { Code, ConnectError } from "@connectrpc/connect";
import { create } from "@bufbuild/protobuf";
import { PermissionMode, RemovedThreadSchema, ThreadSetupPhase, ThreadState, ThreadStatus } from "../../../src/gen/codefoundry/v1/thread_lifecycle_pb";
import {
  ReplyMark,
  ThreadDecision,
  ThreadRelation,
  type SendThreadMessageRequest,
} from "../../../src/gen/codefoundry/v1/thread_pb";
import { ThreadSubscriptionCondition, ThreadSubscriptionTarget } from "../../../src/gen/codefoundry/v1/thread_subscriptions_pb";
import { verb, type CommandEntry } from "../../command";
import { CommandError } from "../../errors";
import { callerThread, givenArg, goQuote } from "../../invoke";
import { MODELS } from "../../models";
import { oneLine } from "../../thread";
import type { World } from "../../world";
import { answeredLine, describeRequest, parseAnswers, pendingIds, pendingLines, pendingRecords, questionTexts, requestItem, requestResolved, respondedBefore, stillPending, threadLabel, askingThread, type ItemInit } from "./format";
import { removedError } from "../lifecycleWords";
import { plainResult } from "./rpc";
import { threadRecord, transcriptItem } from "../../publicRecords";
import { answerAsks, answersAsk, awaitReply, renotify } from "./subscriptions";
import { waitThread } from "./wait";
import { trimSpace } from "../../goStrings";

const hasThread = (ctx: { activeThreadId?: string } | undefined) => Boolean(ctx?.activeThreadId);

/** A new subscription id: "sub-" and 12 hex digits. */
export function newSubscriptionId(): string {
  return `sub-${randomBytes(6).toString("hex")}`;
}

const REPLY_MARKS: Record<string, ReplyMark> = { wanted: ReplyMark.WANTED, none: ReplyMark.NONE };

/** The conditions a thread's answer to a message meets (answerConditions). */
const ANSWER_CONDITIONS = [ThreadSubscriptionCondition.SETTLED, ThreadSubscriptionCondition.IDLE, ThreadSubscriptionCondition.ATTENTION];

/** answerSubscription: a subscription of thread by to thread id its answer meets; "" for none. */
export function answerSubscription(world: World, by: string, id: string): string {
  if (by === "" || by === id || !world.threads.has(by)) return "";
  const sub = world.logs.listWakes(by).find((s) => s.target === ThreadSubscriptionTarget.THREAD && s.targetId === id && ANSWER_CONDITIONS.includes(s.condition ?? ThreadSubscriptionCondition.UNSPECIFIED));
  return sub?.id ?? "";
}

/** sendNext: what the sender does next about message n to thread id. */
export function sendNext(world: World, caller: string, id: string, n: bigint): string {
  const sub = answerSubscription(world, caller, id);
  if (sub) return `you are subscribed (${sub}): end your turn; it wakes you`;
  return `wait with: code-foundry thread wait ${id} --after ${String(n)}`;
}

/** sentReply: what thread by is told after sending thread id the message #n marked `marked`. */
function sentReply(world: World, by: string, id: string, marked: ReplyMark, n: bigint): string {
  const sub = answerSubscription(world, by, id);
  if (marked === ReplyMark.NONE) {
    let out = "Delivered, no reply expected. You will not hear back, not even a confirmation, unless that thread needs something from you.";
    if (sub) out += ` (Your subscription ${sub} to it still wakes you when its turn ends.)`;
    return out;
  }
  if (!sub) return `Delivered, but no wake could be set up for its answer: wait with code-foundry thread wait ${id} --after ${String(n)}`;
  return "Delivered. You will be woken when it answers; do not poll it.";
}

/** sentText (replies.go): a sent note's text: told, or asked and waiting, replied, or why no answer came (unanswered). */
export function sentText(to: string, toName: string, rel: ThreadRelation, wanted: boolean, replied = false, unanswered = ""): string {
  let who = toName ? `${goQuote(oneLine(toName, 80))} (${to})` : to;
  if (rel === ThreadRelation.LEAD) who = `your lead ${who}`;
  else if (rel === ThreadRelation.WORKER) who = `your worker ${who}`;
  if (!wanted) return `Told ${who} · no reply needed`;
  if (replied) return `Asked ${who} · replied`;
  if (unanswered === "turn ended") return `Asked ${who} · no answer yet: it ended its turn`;
  if (unanswered !== "") return `Asked ${who} · no answer: it was ${unanswered}`;
  return `Asked ${who} · waiting for a reply`;
}

/**
 * ThreadService.Send: the store's Send (MockThreadLogs.send), then afterSend for a message
 * from another thread: the sender's --notify renewed (renotify) unless it wants no reply
 * and answers nothing; the receiver's open questions to the sender answered (their
 * reply-waits go); the sender's note (not for a message to its own worker); and, for a
 * wanted reply it is not told to skip, a reply-wait on the receiver, armed with the message.
 */
export function sendMessage(world: World, req: Pick<SendThreadMessageRequest, "threadId" | "text" | "attachments" | "composerText" | "byThreadId" | "noNotify" | "reply">): ItemInit {
  const id = req.threadId;
  const reply = req.reply === ReplyMark.WANTED ? "wanted" : req.reply === ReplyMark.NONE ? "none" : "";
  const by = trimSpace(req.byThreadId);
  const answers = by !== "" && by !== id && answersAsk(world, id, by);
  const item = world.logs.send(id, req.text, req.attachments, req.composerText, { by: req.byThreadId, reply });
  const u = item.payload?.case === "userMessage" ? item.payload.value : undefined;
  if (!by || by === id || !u || !world.threads.has(by)) return item;
  const ordinal = Number(item.ordinal ?? 0n);
  const notified = !req.noNotify && (u.reply !== ReplyMark.NONE || answers) && renotify(world, by, id, ordinal);
  answerAsks(world, id, by, item.id ?? "");
  if (!u.reply) return item;
  // What the receiver is to the sender.
  const rel = world.logs.relation(by, id);
  const to = world.thread(id);
  if (rel !== ThreadRelation.WORKER) {
    world.logs.note(by, {
      text: sentText(id, to.name, rel, u.reply === ReplyMark.WANTED),
      sent: { toThreadId: id, toName: to.name, relation: rel, reply: u.reply, itemId: item.id ?? "", ordinal: item.ordinal ?? 0n },
    });
  }
  if (u.reply === ReplyMark.WANTED && !req.noNotify) {
    awaitReply(world, by, id, rel === ThreadRelation.WORKER ? "worker" : rel === ThreadRelation.LEAD ? "lead" : "other", ordinal, notified);
  }
  return item;
}

/** model.Label: a listed model's label, else the value. */
function modelLabel(value: string): string {
  return MODELS.find((m) => m.value === value)?.label ?? value;
}

/** notRunning: no Claude process up. */
function notRunning(world: World, id: string): boolean {
  const st = world.thread(id).state;
  return st === ThreadState.DISCONNECTED || st === ThreadState.CLOSING;
}

/** respondDecision: the RPC's decision as the store's words; the RPC refuses UNSPECIFIED. */
function decisionWord(d: ThreadDecision): "allow" | "allow-session" | "deny" {
  switch (d) {
    case ThreadDecision.ALLOW:
      return "allow";
    case ThreadDecision.ALLOW_FOR_SESSION:
      return "allow-session";
    case ThreadDecision.DENY:
      return "deny";
  }
  throw new ConnectError("a decision is required: allow, allow for session, or deny", Code.InvalidArgument);
}

/** The RPC's permission mode as thread.new's word; the store refuses any other. */
function permissionWord(mode: PermissionMode): string {
  switch (mode) {
    case PermissionMode.SUPERVISED:
      return "supervised";
    case PermissionMode.ACCEPT_EDITS:
      return "accept-edits";
    case PermissionMode.AUTO:
      return "auto";
  }
  throw new CommandError("invalid", `invalid argument: permission mode ${String(mode)} (want supervised, accept edits or auto)`);
}

/** messageItemID: ref's item id, or the item whose ordinal #N (or N) names. */
function messageItemId(world: World, threadId: string, ref: string): string {
  const r = trimSpace(ref);
  const m = /^#?([+-]?\d+)$/.exec(r);
  const n = m ? Number(m[1]) : NaN;
  if (!Number.isSafeInteger(n) || n <= 0) return r;
  world.thread(threadId);
  const it = world.logs.itemsOf(threadId).find((x) => x.ordinal === BigInt(n));
  if (!it) throw new ConnectError(`thread ${threadId} has no message #${String(n)}`, Code.NotFound);
  return it.id ?? "";
}

/** The thread as ThreadService answers it. */
function threadOf(world: World, id: string) {
  return world.threadMsg(world.thread(id));
}

export function messageCommands(world: World): CommandEntry[] {
  const logs = world.logs;
  return [
    verb("thread.send", {
      when: hasThread,
      run: async (ctx, a) => {
        const id = a.id ?? "";
        const caller = askingThread(ctx, callerThread(ctx));
        // notSelfSend: from inside a thread with no --id, the context default is the sender itself.
        if (!ctx?.activeView && !givenArg(ctx, "id") && caller !== "" && id === caller) {
          throw new CommandError("invalid", `not sending to the thread this runs in (${id}) without --id; name the thread the message is for with --id`);
        }
        const wait = a.wait === "true";
        let limit = 0;
        if (wait) limit = waitLimitOf(a.for ?? "");
        const by = a.by || caller;
        let reply = a.reply ?? "";
        if (wait) {
          if (reply === "none") throw new CommandError("invalid", "--wait waits for its answer, so it goes with --reply wanted (or none given), not none");
          reply = "wanted";
        }
        const atts = (a.attachments ?? "").split(",").map((s) => trimSpace(s)).filter(Boolean);
        logs.calls.push(`send ${id} ${a.text ?? ""}${atts.length > 0 ? ` [${atts.join(",")}]` : ""}`);
        // A removed thread: not found, with what is known of it (exit 1, not a usage error).
        const gone = world.threads.has(id) ? undefined : world.threadNotFound(id).detail?.removed;
        if (gone) throw removedError(create(RemovedThreadSchema, gone), "");
        const item = sendMessage(world, {
          threadId: id,
          text: a.text ?? "",
          attachments: atts,
          composerText: a["composer-text"] ?? "",
          byThreadId: by,
          noNotify: a.notify === "false" || wait,
          reply: REPLY_MARKS[reply] ?? ReplyMark.UNSPECIFIED,
        });
        let sent = `sent to thread ${id}`;
        const n = item.ordinal ?? 0n;
        if (n > 0n) sent += ` (#${String(n)})`;
        const marked = item.payload?.case === "userMessage" ? (item.payload.value.reply ?? ReplyMark.UNSPECIFIED) : ReplyMark.UNSPECIFIED;
        if (!wait && marked !== ReplyMark.UNSPECIFIED) sent += `. ${sentReply(world, by, id, marked, n)}`;
        else if (!wait && n > 0n) sent += `; ${sendNext(world, caller, id, n)}`;
        const out = { item: transcriptItem(item, true) };
        if (!wait) return plainResult(sent, out);
        // ThreadSent: the message, and with wait thread.wait's fields.
        const settled = await waitThread(world, { id, until: "settled", after: item.id ?? "", limitMs: limit, what: `${sent}; `, by }, undefined);
        return { ...settled, resultJson: JSON.stringify({ ...out, ...(JSON.parse(settled.resultJson) as object) }) };
      },
    }),
    verb("thread.compact", {
      when: hasThread,
      run: (ctx, a) => {
        const id = a.id ?? "";
        logs.calls.push(`compact ${id}`);
        const item = logs.compact(id);
        let msg = `compacting thread ${id}`;
        const n = item.ordinal ?? 0n;
        if (n > 0n) msg += ` (#${String(n)}); ${sendNext(world, askingThread(ctx, callerThread(ctx)), id, n)}`;
        return plainResult(msg, transcriptItem(item, true));
      },
    }),
    verb("thread.interrupt", {
      when: hasThread,
      run: async (_ctx, a) => {
        const id = a.id ?? "";
        logs.calls.push(`interrupt ${id}`);
        world.thread(id);
        await interruptStarted(world, id);
        logs.interrupt(id, a.by ?? "");
        return { message: `interrupted thread ${id}`, resultJson: "" };
      },
    }),
    verb("thread.message.cancel", {
      when: hasThread,
      run: (_ctx, a) => {
        const id = a.id ?? "";
        logs.calls.push(`cancel-message ${id} ${a.message ?? ""}`);
        const it = logs.cancelMessage(id, messageItemId(world, id, a.message ?? ""));
        const text = it.payload?.case === "userMessage" ? (it.payload.value.text ?? "") : "";
        return plainResult(`cancelled #${String(it.ordinal ?? 0n)} of thread ${id}; it said:\n${text}`, transcriptItem(it, true));
      },
    }),
    verb("thread.message.resend", {
      when: hasThread,
      run: (_ctx, a) => {
        const id = a.id ?? "";
        logs.calls.push(`resend-message ${id} ${a.message ?? ""}`);
        const r = logs.resendMessage(id, messageItemId(world, id, a.message ?? ""));
        let msg = `sent again to thread ${id} as #${String(r.item.ordinal ?? 0n)}`;
        if (r.gone.length > 0) msg += `; without ${r.gone.join(", ")}: no longer staged`;
        return plainResult(msg, { item: transcriptItem(r.item, true), goneAttachments: r.gone });
      },
    }),
    verb("thread.respond", {
      when: hasThread,
      run: (_ctx, a) => {
        const id = a.id ?? "";
        // An answer alone allows the question.
        const decision = (a.decision || "allow") as "allow" | "allow-session" | "deny";
        const req = a.request ?? "";
        const message = trimSpace(a.message ?? "");
        logs.calls.push(`respond ${id} ${decision}${req ? ` ${req}` : ""}${a.answer ? ` answer=${a.answer}` : ""}${message ? ` message=${message}` : ""}`);
        world.thread(id);
        const items = logs.itemsOf(id);
        const pendingList = logs.pendingOf(id);
        respondArgs(a, pendingLines(id, items, pendingList));
        const pending = pendingList.find((p) => req === "" || p.requestId === req);
        if (!pending) {
          // Nothing about the arguments is wrong: the command's own failure, exit 1.
          if (req === "") throw new CommandError("unavailable", `thread ${id} has no pending request`, true);
          const it = requestItem(items, req);
          if (it && requestResolved(it)) {
            if (a.answer !== undefined && it.payload?.case !== "question") throw noQuestion(req, pendingLines(id, items, pendingList));
            const r = respondedBefore(items, pendingList, it, decision, a.answer ?? "");
            return plainResult(r.message, { item: transcriptItem(r.item, true), pending: pendingRecords(world.thread(id), items, pendingList, req) });
          }
          throw new CommandError("invalid", `thread ${id} has no request ${req}${pendingIds(pendingList)}`);
        }
        if (a.answer !== undefined && !pending.question) throw noQuestion(pending.requestId ?? "", pendingLines(id, items, pendingList));
        let answers: Record<string, string> = {};
        if (pending.question && decision !== "deny") answers = parseAnswers(a.answer ?? "", questionTexts(items, pending.itemId ?? ""));
        const it = logs.respond(id, pending.requestId ?? "", decision, answers, message, a.interrupt === "true");
        let line = `${pending.summary ?? ""}: ${describeRequest(it)}`;
        if (it.payload?.case === "question" && Object.keys(it.payload.value.answers ?? {}).length > 0) line = answeredLine(it.payload.value.answers ?? {});
        line += `; ${stillPending(logs.pendingOf(id), pending.requestId ?? "")}`;
        return plainResult(line, { item: transcriptItem(it, true), pending: pendingRecords(world.thread(id), logs.itemsOf(id), logs.pendingOf(id), pending.requestId ?? "") });
      },
    }),
    verb("thread.set-model", {
      when: hasThread,
      run: async (_ctx, a) => {
        const id = a.id ?? "";
        logs.calls.push(`set-model ${id} ${a.model ?? ""}`);
        await liveSetting(world, id, () => {
          logs.setModel(id, a.model ?? "");
        });
        const s = threadOf(world, id);
        return plainResult(`thread ${threadLabel(s)} uses ${modelLabel(s.model ?? "")}`, threadRecord(s));
      },
    }),
    verb("thread.set-mode", {
      when: hasThread,
      run: async (_ctx, a) => {
        const id = a.id ?? "";
        logs.calls.push(`set-mode ${id} ${a.permission ?? ""}`);
        await liveSetting(world, id, () => {
          logs.setPermission(id, a.permission ?? "");
        });
        const s = threadOf(world, id);
        return plainResult(`thread ${threadLabel(s)} runs ${a.permission ?? ""}`, threadRecord(s));
      },
    }),
    verb("thread.set-effort", {
      when: hasThread,
      run: (_ctx, a) => {
        const id = a.id ?? "";
        logs.calls.push(`set-effort ${id} ${a.effort ?? ""}`);
        logs.setEffort(id, a.effort ?? "");
        const s = threadOf(world, id);
        const label = threadLabel(s);
        let msg = `thread ${label} restarts with reasoning ${s.effort ?? ""}`;
        if (s.effortPending && onTurn(world, id)) msg = `thread ${label} switches to reasoning ${s.effort ?? ""} after this turn`;
        else if (notRunning(world, id)) msg = `thread ${label} uses reasoning ${s.effort ?? ""} from its next message`;
        return plainResult(msg, threadRecord(s));
      },
    }),
  ];
}

/** respondArgs: refuses thread.respond's args that do not say what to answer, or how; lines are what is pending. */
function respondArgs(a: Record<string, string>, lines: string[]): void {
  const refuse = (why: string) => new CommandError("invalid", [why, ...lines].join("\n"));
  const deny = a.decision === "deny", answer = a.answer !== undefined;
  if (lines.length === 0 && !a.request) return;
  if (!deny && a.message !== undefined) throw refuse("--message is the reason of a deny and never allows a request: give deny with it, or leave it out");
  if (!deny && a.interrupt === "true") throw refuse("--interrupt goes only with deny");
  if (deny && answer) throw refuse("give deny or --answer, not both");
  if (!a.decision && !answer) throw refuse("say what to answer: allow, allow-session or deny, or --answer for a question");
  if (!a.request && lines.length > 1) throw refuse(`${String(lines.length)} requests are pending: name the one to answer with --request`);
}

/** noQuestion: an answer to a request that asks for a permission. */
function noQuestion(request: string, lines: string[]): CommandError {
  return new CommandError("invalid", [`request ${request} is a permission and takes no --answer: give allow, allow-session or deny`, ...lines].join("\n"));
}

/** onTurn: working, or asking within its turn. */
function onTurn(world: World, id: string): boolean {
  const s = world.thread(id);
  if (s.status === ThreadStatus.BUSY) return true;
  return s.status === ThreadStatus.NEEDS_ATTENTION && /^(permission|question)/.test(s.statusReason);
}

/** waitLimit: the for arg as milliseconds; refuses what is not a duration, or out of range. */
export function waitLimitOf(raw: string): number {
  const ms = parseGoDuration(trimSpace(raw));
  if (ms === undefined) throw new CommandError("invalid", `${goQuote(raw)} is not a duration (30s, 10m, 2h)`);
  if (ms <= 0 || ms > 24 * 3600_000) throw new CommandError("invalid", `${formatGoDuration(ms)} is out of range: give more than 0 and at most 24h`);
  return ms;
}

const UNITS: Record<string, number> = { ns: 1e-6, us: 1e-3, "µs": 1e-3, ms: 1, s: 1000, m: 60_000, h: 3600_000 };

/** time.ParseDuration, in milliseconds; undefined when it does not parse. */
export function parseGoDuration(s: string): number | undefined {
  if (s === "0") return 0;
  const m = /^([+-]?)((?:\d+(?:\.\d*)?|\.\d+)(?:ns|us|µs|ms|s|m|h))+$/.exec(s);
  if (!m) return undefined;
  let total = 0;
  for (const part of s.replace(/^[+-]/, "").matchAll(/(\d+(?:\.\d*)?|\.\d+)(ns|us|µs|ms|s|m|h)/g)) total += Number(part[1]) * (UNITS[part[2] ?? ""] ?? 0);
  return m[1] === "-" ? -total : total;
}

/** time.Duration.String for a whole number of milliseconds. */
export function formatGoDuration(ms: number): string {
  if (ms === 0) return "0s";
  const neg = ms < 0;
  let rest = Math.abs(ms);
  if (rest < 1000) return `${neg ? "-" : ""}${String(rest)}ms`;
  const h = Math.floor(rest / 3600_000);
  rest -= h * 3600_000;
  const m = Math.floor(rest / 60_000);
  rest -= m * 60_000;
  const sec = rest / 1000;
  let out = "";
  if (h > 0) out += `${String(h)}h`;
  if (h > 0 || m > 0) out += `${String(m)}m`;
  out += `${String(sec)}s`;
  return (neg ? "-" : "") + out;
}

/**
 * setLive (conversation.go): a starting process gets the setting once it answered the
 * handshake; a thread still being set up is refused at once (apply's refusal).
 */
async function liveSetting(world: World, id: string, apply: () => void, check?: () => void): Promise<void> {
  check?.(); // the store checks the value before it looks the thread up
  const s = world.thread(id);
  if (s.state === ThreadState.STARTING && s.setup?.phase !== ThreadSetupPhase.RUNNING) await world.untilStarted(id);
  apply();
}

/** Interrupt sends Claude its control request at once: a starting Claude answers it after the handshake. A setup under way is not waited for (nothing to interrupt). */
async function interruptStarted(world: World, id: string): Promise<void> {
  const s = world.thread(id);
  if (s.setup?.phase === ThreadSetupPhase.RUNNING) return;
  await world.untilStarted(id);
}

/** The ThreadService RPCs of messages, requests and settings. */
export function messageRpcs(world: World) {
  const logs = world.logs;
  return {
    send: (req: SendThreadMessageRequest) => ({ item: sendMessage(world, req) }),
    compact: (req: { threadId: string }) => ({ item: logs.compact(req.threadId) }),
    interrupt: async (req: { threadId: string; byThreadId: string }) => {
      await interruptStarted(world, req.threadId);
      logs.interrupt(req.threadId, req.byThreadId);
      return {};
    },
    respond: (req: { threadId: string; requestId: string; decision: ThreadDecision; answers: Record<string, string>; message: string; interrupt: boolean }) => {
      const decision = decisionWord(req.decision);
      return { item: logs.respond(req.threadId, req.requestId, decision, req.answers, req.message, req.interrupt) };
    },
    cancelMessage: (req: { threadId: string; itemId: string }) => ({ item: logs.cancelMessage(req.threadId, req.itemId) }),
    resendMessage: (req: { threadId: string; itemId: string }) => {
      const r = logs.resendMessage(req.threadId, req.itemId);
      return { item: r.item, goneAttachments: r.gone };
    },
    setModel: async (req: { threadId: string; model: string }) => {
      await liveSetting(
        world,
        req.threadId,
        () => {
          logs.setModel(req.threadId, req.model);
        },
        () => {
          logs.checkModel(req.model);
        },
      );
      return { thread: threadOf(world, req.threadId) };
    },
    setPermissionMode: async (req: { threadId: string; permissionMode: PermissionMode }) => {
      const word = permissionWord(req.permissionMode);
      await liveSetting(world, req.threadId, () => {
        logs.setPermission(req.threadId, word);
      });
      return { thread: threadOf(world, req.threadId) };
    },
    setEffort: (req: { threadId: string; effort: string }) => {
      logs.setEffort(req.threadId, req.effort);
      return { thread: threadOf(world, req.threadId) };
    },
  };
}

