/**
 * Wake subscriptions: thread.subscribe, .unsubscribe, .subscriptions and .stop-waiting,
 * and Subscribe, Unsubscribe, ListSubscriptions and StopWaiting
 * (internal/command/commands_thread_subscribe.go, commands_thread_unsubscribe_each.go,
 * commands_thread_stop_waiting.go; internal/store/thread/subscriptions.go). The rows are
 * MockThreadLogs' wakes (mock/wakes.ts), which the waiting strip shows. A subscription the
 * mock makes never fires later: "fired" is only the at-once wake of a target that already
 * meets the condition, and its wake message is not written.
 */
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError } from "@connectrpc/connect";
import { ThreadKind, ThreadWaitCondition, type BackgroundShellSchema } from "../../../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { StopThreadWaitingResponseSchema } from "../../../src/gen/codefoundry/v1/thread_pb";
import {
  ListThreadSubscriptionsResponseSchema,
  SubscribeThreadResponseSchema,
  ThreadSubscriptionCondition,
  ThreadSubscriptionSchema,
  ThreadSubscriptionTarget,
  UnsubscribeThreadResponseSchema,
  type SubscribeThreadRequest,
  type UnsubscribeThreadRequest,
} from "../../../src/gen/codefoundry/v1/thread_subscriptions_pb";
import { create, toJsonString, type MessageInitShape } from "@bufbuild/protobuf";
import { verb, type CommandEntry } from "../../command";
import { CommandError } from "../../errors";
import { goQuote } from "../../invoke";
import type { WakeInit } from "../../wakes";
import type { World } from "../../world";
import { byGo, goTable, plural, threadLabel, waitStatus } from "./format";
import { formatGoDuration, newSubscriptionId, parseGoDuration } from "./messages";
import { plainResult, result } from "./rpc";
import { meets } from "./wait";

type ShellInit = MessageInitShape<typeof BackgroundShellSchema>;

const C = ThreadSubscriptionCondition;

/** subscriptionConditions: thread.subscribe's until values. */
const CONDITIONS: Record<string, ThreadSubscriptionCondition> = {
  settled: C.SETTLED,
  idle: C.IDLE,
  attention: C.ATTENTION,
  error: C.ERROR,
  disconnected: C.DISCONNECTED,
  finished: C.FINISHED,
  checks_done: C.CHECKS_DONE,
  checks_failed: C.CHECKS_FAILED,
  checks_passed: C.CHECKS_PASSED,
  review: C.REVIEW,
  comment: C.COMMENT,
  review_requested: C.REVIEW_REQUESTED,
  head_pushed: C.HEAD_PUSHED,
  merged: C.MERGED,
  closed: C.CLOSED,
  changed: C.CHANGED,
  fired: C.FIRED,
};
const PR_CONDITIONS = ["checks_done", "checks_failed", "checks_passed", "review", "comment", "review_requested", "head_pushed", "merged", "closed", "changed"];

/** pullRequestVerbs. */
const PR_VERBS: Partial<Record<ThreadSubscriptionCondition, string>> = {
  [C.CHECKS_DONE]: "finishes its checks",
  [C.CHECKS_FAILED]: "fails its checks",
  [C.CHECKS_PASSED]: "passes its checks",
  [C.REVIEW]: "gets a review",
  [C.COMMENT]: "gets a comment",
  [C.REVIEW_REQUESTED]: "gets a review request",
  [C.HEAD_PUSHED]: "is pushed",
  [C.MERGED]: "is merged",
  [C.CLOSED]: "is closed",
  [C.CHANGED]: "changes",
};

/** conditionName. */
function conditionName(c: ThreadSubscriptionCondition | undefined): string {
  return Object.entries(CONDITIONS).find(([, v]) => v === c)?.[0] ?? "settled";
}

const untilFinished = (s: WakeInit) => s.args?.until === "finished";

/** subscriptionArgs: a plugin subscription's args, sorted. */
function subscriptionArgs(s: WakeInit): string {
  const args = s.args ?? {};
  return Object.keys(args)
    .filter((k) => !(k === "until" && untilFinished(s)))
    .sort(byGo)
    .map((k) => `${k}=${args[k] ?? ""}`)
    .join(" ");
}

/** subscriptionTarget: "thread s-1", "run r-1", "pr acme/web#7", "plugin hello/tick" or "timer every 30m". */
function subscriptionTarget(s: WakeInit): string {
  switch (s.target) {
    case ThreadSubscriptionTarget.TIMER:
      return `timer ${s.targetName || (s.targetId ?? "").replace(":", " ")}`;
    case ThreadSubscriptionTarget.ACTION_RUN:
      return `run ${s.targetId ?? ""}`;
    case ThreadSubscriptionTarget.PULL_REQUEST:
      return `pr ${s.targetId ?? ""}`;
    case ThreadSubscriptionTarget.PLUGIN:
      return `plugin ${s.targetId ?? ""}`;
  }
  return `thread ${s.targetId ?? ""}`;
}

/** timerWhen: "every 30m", or "at <time>". */
function timerWhen(s: WakeInit): string {
  const id = s.targetId ?? "";
  const i = id.indexOf(":");
  const kind = i < 0 ? id : id.slice(0, i);
  let v = i < 0 ? "" : id.slice(i + 1);
  if (kind === "at" && s.targetName?.startsWith("at ")) v = s.targetName.slice(3);
  return `${kind} ${v}`;
}

/** subscriptionWhat: subscriptionLine without the note. */
function subscriptionWhat(s: WakeInit): string {
  let how = "once";
  if (untilFinished(s)) how = "repeat until it finishes";
  else if (s.repeat) how = "repeat";
  let v = `is ${conditionName(s.condition)}`;
  switch (s.condition) {
    case C.FIRED: {
      v = "fires";
      const a = subscriptionArgs(s);
      if (a) v += ` (${a})`;
      break;
    }
    case C.ATTENTION:
      v = "needs attention";
      break;
    case C.ERROR:
      v = "has an error";
      break;
    case C.FINISHED:
      v = "finishes";
      break;
  }
  v = PR_VERBS[s.condition ?? C.UNSPECIFIED] ?? v;
  if (s.target === ThreadSubscriptionTarget.TIMER) return `${s.id ?? ""}: ${s.subscriberThreadId ?? ""} wakes ${timerWhen(s)} (${how})`;
  return `${s.id ?? ""}: ${s.subscriberThreadId ?? ""} wakes when ${subscriptionTarget(s)} ${v} (${how})`;
}

/** subscriptionLine: "sub-1: s-p wakes when thread s-c is settled (repeat)", then " · <note>". */
export function subscriptionLine(s: WakeInit): string {
  return subscriptionWhat(s) + (s.note ? ` · ${s.note}` : "");
}

/** lookHint. */
function lookHint(id: string): string {
  return `${id} is now waiting and may be out of the user's sight; if they need to look at something meanwhile, run code-foundry thread look "<what to look at>" (it does nothing when the thread is on their screen).`;
}

/** formatSubscriptions: thread.subscriptions' table. */
function formatSubscriptions(subs: readonly WakeInit[], subscriber: string): string {
  if (subs.length === 0) return subscriber ? `thread ${subscriber} has no wake subscriptions` : "no wake subscriptions";
  const named = (id: string, name: string | undefined) => (name ? `${id} (${name})` : id);
  const notes = subs.some((s) => s.note);
  const header = ["ID", "SUBSCRIBER", "TARGET", "UNTIL", "REPEAT", "FIRED", "LAST FIRED", "TARGET STATUS", ...(notes ? ["NOTE"] : [])];
  const rows = subs.map((s) => {
    const repeat = untilFinished(s) ? "until done" : s.repeat ? "yes" : "no";
    const last = s.lastFiredAt ? localDateTime(new Date(Number(s.lastFiredAt.seconds) * 1000)) : "-";
    let id = s.targetId ?? "";
    const args = subscriptionArgs(s);
    if (args) id += ` ${args}`;
    let target = `${subscriptionTarget(s).split(" ")[0] ?? ""} ${named(id, s.targetName)}`;
    if (s.target === ThreadSubscriptionTarget.PULL_REQUEST) target = `pr ${s.targetName || (s.targetId ?? "")}`;
    else if (s.target === ThreadSubscriptionTarget.TIMER) target = subscriptionTarget(s);
    return [s.id ?? "", named(s.subscriberThreadId ?? "", s.subscriberName), target, conditionName(s.condition), repeat, String(s.firedCount ?? 0n), last, s.targetStatus ?? "", ...(notes ? [s.note ?? ""] : [])];
  });
  return goTable([header, ...rows]);
}

/** time.DateTime in local time. */
function localDateTime(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${String(d.getFullYear())}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** Every thread's subscriptions, and the ids of the resident thread's timers. */
function allSubscriptions(world: World): WakeInit[] {
  return [...world.threads.keys()].flatMap((id) => world.logs.listWakes(id));
}

/** The subscription ids Invoke resolves a suffix against. */
export function subscriptionIds(world: World): string[] {
  return allSubscriptions(world).map((s) => s.id ?? "");
}

/** A subscription's target as rows show it: its name and status now. */
function targetFacts(world: World, kind: ThreadSubscriptionTarget, id: string): { name: string; status: string } {
  if (kind === ThreadSubscriptionTarget.THREAD) {
    const s = world.threads.get(id);
    return s ? { name: s.name, status: waitStatus(world.threadMsg(s)) } : { name: "", status: "gone" };
  }
  return { name: "", status: "" };
}

/** A pull request target as the store keeps it: "owner/name#123", from that or its URL. */
function prTarget(raw: string): string {
  const url = /^https?:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(raw);
  if (url) return `${url[1] ?? ""}#${url[2] ?? ""}`;
  if (/^[^/\s#]+\/[^/\s#]+#\d+$/.test(raw)) return raw;
  throw new CommandError("invalid", `invalid argument: pull request ${goQuote(raw)} (want owner/name#123 or a pull request URL)`);
}

/**
 * ThreadService.Subscribe (Manager.Subscribe): exactly one target; the subscriber must be a
 * thread that is not archived; a thread target not itself, there and not archived, and not
 * subscribed to the subscriber already (a loop). The same subscription again is the one
 * there (repeat and note updated). It fires at once when the target meets the condition
 * now; a one-shot that fired is not kept.
 */
export function subscribe(
  world: World,
  req: Pick<SubscribeThreadRequest, "subscriberThreadId" | "targetThreadId" | "targetRunId" | "targetPullRequest" | "targetPlugin" | "targetAt" | "targetEvery" | "args" | "condition" | "repeat" | "note">,
  own: { group?: string; endsOnFinish?: boolean; beforeSend?: boolean } = {},
) {
  const targets = [req.targetThreadId, req.targetRunId, req.targetPullRequest, req.targetPlugin].filter((t) => t.trim() !== "").length + (req.targetAt ? 1 : 0) + (req.targetEvery ? 1 : 0);
  if (targets !== 1) throw new CommandError("invalid", "invalid argument: give exactly one target: a thread, an action run, a pull request, a plugin's wake source or a timer");
  const subscriber = req.subscriberThreadId.trim();
  if (subscriber === "") throw new CommandError("invalid", "invalid argument: a subscriber thread is required");
  const note = req.note.split(/\s+/).filter(Boolean).join(" ");
  if (Array.from(note).length > 200) throw new CommandError("invalid", `invalid argument: a note is at most 200 characters, not ${String(Array.from(note).length)}`);
  let kind: ThreadSubscriptionTarget;
  let targetId: string;
  let cond = req.condition;
  let repeat = req.repeat;
  let targetName = "";
  if (req.targetThreadId.trim()) {
    kind = ThreadSubscriptionTarget.THREAD;
    targetId = req.targetThreadId.trim();
    cond ||= C.SETTLED;
  } else if (req.targetRunId.trim()) {
    kind = ThreadSubscriptionTarget.ACTION_RUN;
    targetId = req.targetRunId.trim();
    cond = C.FINISHED;
    repeat = false;
  } else if (req.targetPullRequest.trim()) {
    kind = ThreadSubscriptionTarget.PULL_REQUEST;
    targetId = prTarget(req.targetPullRequest.trim());
    cond ||= C.CHECKS_DONE;
  } else if (req.targetPlugin.trim()) {
    kind = ThreadSubscriptionTarget.PLUGIN;
    targetId = req.targetPlugin.trim();
    if (!/^[^/\s]+\/[^/\s]+$/.test(targetId)) throw new CommandError("invalid", `invalid argument: wake source ${goQuote(targetId)} (want <plugin>/<source>)`);
    cond = C.FIRED;
  } else {
    kind = ThreadSubscriptionTarget.TIMER;
    cond = C.FIRED;
    if (req.targetEvery) {
      const ms = Number(req.targetEvery.seconds) * 1000;
      targetId = `every:${formatGoDuration(ms)}`;
      targetName = `every ${formatGoDuration(ms)}`;
      repeat = true;
    } else {
      const at = new Date(Number(req.targetAt?.seconds ?? 0n) * 1000);
      if (at.getTime() <= Date.now()) throw new CommandError("invalid", `invalid argument: timer time ${at.toISOString().replace(/\.\d+Z$/, "Z")} is not in the future`);
      targetId = `at:${at.toISOString().replace(/\.\d+Z$/, "Z")}`;
      targetName = `at ${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
      repeat = false;
    }
  }
  const sub = world.threads.get(subscriber);
  if (!sub) throw new CommandError("notfound", `thread not found: subscriber ${subscriber}`);
  if (sub.archivedAt) throw new CommandError("unavailable", `failed precondition: thread ${subscriber} is archived; unarchive it to subscribe it`);
  const all = allSubscriptions(world);
  if (kind === ThreadSubscriptionTarget.THREAD) {
    const t = world.threads.get(targetId);
    if (targetId === subscriber) throw new CommandError("unavailable", `failed precondition: thread ${targetId} cannot subscribe to itself`);
    if (!t) throw new CommandError("notfound", `target thread: thread not found: ${targetId}`);
    // Before a send (BeforeSend) an archived target is fine: the send unarchives it.
    if (t.archivedAt && !own.beforeSend) throw new CommandError("unavailable", `failed precondition: thread ${targetId} is archived, so it will not change; unarchive it first`);
    const back = all.find((r) => r.subscriberThreadId === targetId && r.target === ThreadSubscriptionTarget.THREAD && r.targetId === subscriber && !(r.note ?? "").startsWith("waiting for its answer"));
    if (back) throw new CommandError("unavailable", `failed precondition: thread ${targetId} already subscribes to thread ${subscriber} (${back.id ?? ""}); subscribing back would wake them in a loop`);
  } else if (kind === ThreadSubscriptionTarget.ACTION_RUN) {
    try {
      world.actions.getRun(targetId);
    } catch {
      throw new CommandError("notfound", `thread not found: action run ${targetId} (runs are remembered until the daemon stops)`);
    }
  }
  const args: Record<string, string> = kind === ThreadSubscriptionTarget.PLUGIN ? { ...req.args } : {};
  // A wake group and a --notify subscription's end (SubscribeOptions.Group, endsOnFinish): thread targets, settled.
  const group = checkGroup(own.group ?? "");
  if (group !== "") {
    if (kind !== ThreadSubscriptionTarget.THREAD || cond !== C.SETTLED) throw new CommandError("invalid", "invalid argument: a wake group takes a thread and the settled condition");
    args.group = group;
  }
  if (own.endsOnFinish) {
    if (kind !== ThreadSubscriptionTarget.THREAD || cond !== C.SETTLED || !repeat) throw new CommandError("invalid", "invalid argument: a notify subscription takes a thread, the settled condition and repeat");
    args.until = "finished";
  }
  const wakes = world.logs.listWakes(subscriber);
  const same = wakes.find((r) => r.target === kind && r.targetId === targetId && r.condition === cond && JSON.stringify(Object.entries(r.args ?? {}).sort()) === JSON.stringify(Object.entries(args).sort()));
  if (same) {
    if (same.repeat !== repeat || (note && same.note !== note) || untilFinished(same)) {
      const rest = { ...(same.args ?? {}) };
      delete rest.until;
      const updated = { ...same, repeat, note: note || (same.note ?? ""), args: rest } as WakeInit;
      world.logs.setWakes(subscriber, wakes.map((r) => (r === same ? updated : r)));
      return { subscription: updated, existed: true, fired: false, warnings: [] as string[] };
    }
    return { subscription: same, existed: true, fired: false, warnings: [] as string[] };
  }
  const facts = targetFacts(world, kind, targetId);
  const row: WakeInit = {
    id: newSubscriptionId(),
    subscriberThreadId: subscriber,
    target: kind,
    targetId,
    condition: cond,
    repeat,
    createdAt: timestampFromDate(new Date()),
    subscriberName: sub.name,
    targetName: targetName || facts.name,
    targetStatus: facts.status,
    args,
    note,
  };
  let fired = false;
  // Unarmed before a send (subRec.meets): it waits for the turn the send starts.
  if (kind === ThreadSubscriptionTarget.THREAD && !own.beforeSend) {
    const t = world.threadMsg(world.thread(targetId));
    const wait = { [C.SETTLED]: ThreadWaitCondition.SETTLED, [C.IDLE]: ThreadWaitCondition.IDLE, [C.ATTENTION]: ThreadWaitCondition.ATTENTION, [C.ERROR]: ThreadWaitCondition.ERROR, [C.DISCONNECTED]: ThreadWaitCondition.DISCONNECTED }[cond as number];
    fired = wait !== undefined && meets(wait, t);
  }
  if (fired) {
    row.firedCount = 1n;
    row.lastFiredAt = timestampFromDate(new Date());
    if (!repeat) return { subscription: row, existed: false, fired: true, warnings: [] as string[] };
  }
  world.logs.setWakes(subscriber, [...wakes, row]);
  return { subscription: row, existed: false, fired, warnings: [] as string[] };
}

/** checkGroup (subscriptions_group.go): a wake group's name is a label; "" for none. */
function checkGroup(g: string): string {
  if (g === "") return "";
  const c = g.trim().toLowerCase();
  if (!c || Array.from(c).length > 40 || !/^[a-z0-9\-_./]+$/.test(c)) throw new CommandError("invalid", `invalid argument: group ${goQuote(g.trim())}: letters, digits, -, _, . and / only`);
  return c;
}

/** checkNotify (Manager.checkNotify): before a create with notify, the group's name and a creator that is not archived. */
export function checkNotify(world: World, notify: boolean, group: string, creator: string): void {
  if (!notify) return;
  checkGroup(group);
  if (creator === "") throw new CommandError("invalid", "invalid argument: notify needs created-by (the thread to wake)");
  if (world.threads.get(creator)?.archivedAt) throw new CommandError("unavailable", `failed precondition: thread ${creator} is archived; it cannot be notified`);
}

/**
 * notifyCreator (Manager.notifyCreator, CreateOptions.Notify): the creator subscribed to its
 * new thread, settled and repeating, ending with the wake that says it finished unless
 * repeat. The thread exists by now, so a refusal is only the daemon's log line.
 */
export function notifyCreator(world: World, creator: string, child: string, group: string, repeat: boolean): void {
  try {
    subscribe(world, { subscriberThreadId: creator, targetThreadId: child, targetRunId: "", targetPullRequest: "", targetPlugin: "", args: {}, condition: C.SETTLED, repeat: true, note: "" }, { group, endsOnFinish: !repeat });
  } catch {
    // Logged by the daemon (subscribe the creator to its new thread), not returned.
  }
}

/** ThreadService.Unsubscribe (Manager.Unsubscribe): by id, or every subscription of a subscriber to a target. */
export function unsubscribe(world: World, req: Pick<UnsubscribeThreadRequest, "subscriptionId" | "subscriberThreadId" | "targetThreadId" | "targetRunId" | "targetPullRequest" | "targetPlugin" | "targetTimer">): WakeInit[] {
  const id = req.subscriptionId.trim();
  if (id !== "") {
    const row = allSubscriptions(world).find((s) => s.id === id);
    if (row) {
      world.logs.removeWake(id);
      return [row];
    }
    // The resident thread's timers (mock/ember.ts) are subscriptions too.
    if (world.ember.removeTimer(id)) return [{ id, target: ThreadSubscriptionTarget.TIMER, condition: C.FIRED }];
    throw new CommandError("notfound", `thread not found: subscription ${id}`);
  }
  const given = [req.targetThreadId, req.targetRunId, req.targetPullRequest, req.targetPlugin].filter((t) => t.trim() !== "");
  let kind: ThreadSubscriptionTarget;
  let target = "";
  if (req.targetTimer && given.length > 0) throw new CommandError("invalid", "invalid argument: give one target: timers or another");
  if (req.targetTimer) kind = ThreadSubscriptionTarget.TIMER;
  else if (given.length !== 1) throw new CommandError("invalid", "invalid argument: give a subscription id, or a subscriber and a target");
  else if (req.targetThreadId.trim()) [kind, target] = [ThreadSubscriptionTarget.THREAD, req.targetThreadId.trim()];
  else if (req.targetRunId.trim()) [kind, target] = [ThreadSubscriptionTarget.ACTION_RUN, req.targetRunId.trim()];
  else if (req.targetPullRequest.trim()) [kind, target] = [ThreadSubscriptionTarget.PULL_REQUEST, prTarget(req.targetPullRequest.trim())];
  else [kind, target] = [ThreadSubscriptionTarget.PLUGIN, req.targetPlugin.trim()];
  const subscriber = req.subscriberThreadId.trim();
  if (subscriber === "") throw new CommandError("invalid", "invalid argument: a subscriber thread is required with a target");
  const wakes = world.logs.listWakes(subscriber);
  const out = wakes.filter((s) => s.target === kind && (s.targetId === target || (kind === ThreadSubscriptionTarget.TIMER && target === "")));
  if (out.length === 0) throw new CommandError("notfound", `thread not found: thread ${subscriber} has no subscription to ${target || "a timer"}`);
  world.logs.setWakes(subscriber, wakes.filter((s) => !out.includes(s)));
  return out;
}

/** ThreadService.ListSubscriptions: one thread's (NotFound for an unknown one), or every thread's. */
export function listSubscriptions(world: World, subscriber: string): WakeInit[] {
  const id = subscriber.trim();
  if (id !== "" && !world.threads.has(id)) throw new CommandError("notfound", `thread not found: ${id}`);
  const rows = id === "" ? allSubscriptions(world) : world.logs.listWakes(id);
  return rows.map((s) => {
    const facts = s.target === ThreadSubscriptionTarget.THREAD && world.threads.has(s.targetId ?? "") ? targetFacts(world, ThreadSubscriptionTarget.THREAD, s.targetId ?? "") : undefined;
    return facts ? ({ ...s, targetName: facts.name || (s.targetName ?? ""), targetStatus: facts.status }) : s;
  });
}

/** The thread's running background shells, as Thread.background_shells. */
function shellsOf(world: World, id: string): ShellInit[] {
  const s = world.threads.get(id);
  if (!s) return [];
  const t = world.threadMsg(s);
  if (t.kind === ThreadKind.RESIDENT) return [];
  return [...(t.backgroundShells ?? [])];
}

/** shellName: its command, else its description, cut at its first line. */
function shellName(sh: ShellInit): string {
  const what = sh.command || sh.description || "";
  const i = what.indexOf("\n");
  return i < 0 ? what : `${what.slice(0, i)} …`;
}

function stopWaitingConfirm(shells: readonly ShellInit[]): string {
  return `This stops ${plural(shells.length, "background shell")}: ${shells.map(shellName).join(", ")}. Its other waits end too; child threads keep working.`;
}

const shellIds = (shells: readonly ShellInit[]) =>
  shells
    .map((s) => s.taskId ?? "")
    .sort(byGo)
    .join(",");

/** ThreadService.StopWaiting (stop_waiting.go): its wakes go, its shells stop; the resident thread refuses. */
export function stopWaiting(world: World, id: string) {
  const s = world.thread(id);
  const t = world.threadMsg(s);
  if (t.kind === ThreadKind.RESIDENT) {
    throw new CommandError("unavailable", `failed precondition: thread ${id} is the resident ${s.resident} thread: its wakes and timers run its board and nothing would bring them back; remove one with thread unsubscribe <id>`);
  }
  const removed = world.logs.listWakes(id);
  const stopped = shellsOf(world, id);
  world.logs.stopWaiting(id);
  world.logs.calls.push(`stop waiting ${id}`);
  return { thread: world.threadMsg(world.thread(id)), removed, stoppedShells: stopped };
}

/** StopWaitingMessage. */
function stopWaitingMessage(res: ReturnType<typeof stopWaiting>): string {
  const did: string[] = [];
  if (res.removed.length > 0) did.push(`removed ${plural(res.removed.length, "wake")}`);
  if (res.stoppedShells.length > 0) did.push(`stopping ${plural(res.stoppedShells.length, "background shell")}`);
  let msg = did.length > 0 ? `thread ${threadLabel(res.thread)}: ${did.join(", ")}` : `thread ${threadLabel(res.thread)} had nothing to stop`;
  const n = res.thread.backgroundAgentsRunning ?? 0;
  if (n > 0) msg += `; ${plural(n, "subagent")} still running`;
  return msg;
}

/** The until arg's refusals (thread.subscribe's Run). */
function checkUntil(a: Record<string, string>): void {
  const until = a.until ?? "";
  const isPR = PR_CONDITIONS.includes(until);
  if (a.run && until && until !== "settled" && until !== "finished") throw new CommandError("invalid", `an action run's only condition is finished, not ${until}`);
  if (a.thread && (until === "finished" || isPR)) throw new CommandError("invalid", `${until} is not a thread's condition; a thread takes settled, idle, attention, error or disconnected`);
  if (a.pr && until && !isPR) throw new CommandError("invalid", `${until} is not a pull request's condition; a pull request takes ${PR_CONDITIONS.join(", ")}`);
  if (a.plugin && until && until !== "settled") throw new CommandError("invalid", `a plugin's wake source fires when the plugin fires it; leave until out (not ${until})`);
  if ((a.at || a.every) && until && until !== "settled") throw new CommandError("invalid", `a timer fires at its time; leave until out (not ${until})`);
}

/** parseWakeArgs: thread.subscribe's --arg lines. */
function parseWakeArgs(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const l of raw.split("\n")) {
    const line = l.trim();
    if (!line) continue;
    const i = line.indexOf("=");
    const k = (i < 0 ? line : line.slice(0, i)).trim();
    if (i < 0 || k === "") throw new CommandError("invalid", `${goQuote(line)} is not name=value`);
    if (k in out) throw new CommandError("invalid", `${k} given twice`);
    out[k] = line.slice(i + 1).trim();
  }
  return out;
}

export function subscriptionCommands(world: World): CommandEntry[] {
  return [
    verb("thread.subscribe", {
      when: (ctx) => Boolean(ctx?.activeThreadId),
      run: (_ctx, a) => {
        const targets = ["thread", "run", "pr", "plugin", "at", "every"].filter((k) => (a[k] ?? "").trim() !== "").length;
        if (targets !== 1) {
          throw new CommandError(
            "invalid",
            "give exactly one target: thread (a thread id), run (an action run id), pr (owner/name#123 or a pull request URL), plugin (<plugin>/<source>; code-foundry plugin wakes lists them), or a timer (at or every)",
          );
        }
        let targetAt: { seconds: bigint; nanos: number } | undefined;
        let targetEvery: { seconds: bigint; nanos: number } | undefined;
        if (a.at) {
          const raw = a.at.trim();
          let at = /^\d{4}-\d\d-\d\dT/.test(raw) ? new Date(raw) : undefined;
          if (!at || Number.isNaN(at.getTime())) {
            const ms = parseGoDuration(raw);
            if (ms === undefined || ms <= 0) throw new CommandError("invalid", `${goQuote(raw)} is neither an RFC 3339 time (2026-10-20T09:00:00-05:00) nor a duration from now (30m, 2h)`);
            at = new Date(Date.now() + ms);
          }
          targetAt = { seconds: BigInt(Math.floor(at.getTime() / 1000)), nanos: 0 };
        }
        if (a.every) {
          const ms = parseGoDuration(a.every.trim());
          if (ms === undefined || ms < 60_000) throw new CommandError("invalid", `${goQuote(a.every)} is not a duration of at least 1m (30m, 2h)`);
          targetEvery = { seconds: BigInt(Math.floor(ms / 1000)), nanos: 0 };
        }
        const args = parseWakeArgs(a.arg ?? "");
        const note = (a.note ?? "").split(/\s+/).filter(Boolean).join(" ");
        if (Array.from(note).length > 200) throw new CommandError("invalid", "is at most 200 characters");
        checkUntil(a);
        if (!a.plugin && Object.keys(args).length > 0) throw new CommandError("invalid", "args are for a plugin's wake source (--plugin)");
        let cond = CONDITIONS[a.until ?? ""] ?? C.UNSPECIFIED;
        if (a.plugin || a.at || a.every) cond = C.UNSPECIFIED;
        const res = subscribe(world, {
          subscriberThreadId: a.id ?? "",
          targetThreadId: a.thread ?? "",
          targetRunId: a.run ?? "",
          targetPullRequest: a.pr ?? "",
          targetPlugin: a.plugin ?? "",
          targetAt: targetAt as SubscribeThreadRequest["targetAt"],
          targetEvery: targetEvery as SubscribeThreadRequest["targetEvery"],
          args,
          condition: cond,
          repeat: a.repeat === "true",
          note: a.note ?? "",
        });
        const s = res.subscription;
        let msg = `subscribed ${subscriptionLine(s)}`;
        if (res.existed) msg = `already subscribed ${subscriptionLine(s)}`;
        else if (res.fired && !s.repeat) msg = `woke ${s.subscriberThreadId ?? ""} at once: ${subscriptionTarget(s)} already met the condition (${conditionName(s.condition)}); the one-shot subscription ${s.id ?? ""} is done`;
        else if (res.fired) msg += "; woke it at once: the target already met the condition";
        if (!res.existed && (!res.fired || s.repeat)) msg += `\n${lookHint(s.subscriberThreadId ?? "")}`;
        world.logs.calls.push(`subscribe ${a.id ?? ""} ${s.targetId ?? ""}`);
        return result(msg, SubscribeThreadResponseSchema, res, { warnings: res.warnings });
      },
    }),
    verb("thread.unsubscribe", {
      run: (_ctx, a) => {
        const ids = (a.subscription ?? "")
          .split(/[,\s]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        const target = Boolean(a.thread || a.run || a.pr || a.plugin || a.timers === "true");
        if (ids.length > 1) {
          if (target) throw new CommandError("invalid", "give subscription ids or a target, not both");
          const known = new Set(allSubscriptions(world).map((s) => s.id));
          const missing = ids.filter((id) => !known.has(id));
          if (missing.length > 0) throw new ConnectError(`no ${missing.length > 1 ? "subscriptions" : "subscription"} ${missing.join(", ")}; removed none`, Code.NotFound);
          const lines: string[] = [];
          const removed: unknown[] = [];
          for (const id of ids) {
            for (const s of unsubscribe(world, { subscriptionId: id, subscriberThreadId: "", targetThreadId: "", targetRunId: "", targetPullRequest: "", targetPlugin: "", targetTimer: false })) {
              lines.push(`removed ${subscriptionLine(s)}`);
              removed.push(JSON.parse(toJson(s)));
            }
            world.logs.calls.push(`unsubscribe ${id}`);
          }
          return plainResult(lines.join("\n"), { removed, failed: [] });
        }
        const req = { subscriptionId: ids[0] ?? "", subscriberThreadId: "", targetThreadId: "", targetRunId: "", targetPullRequest: "", targetPlugin: "", targetTimer: false };
        if (req.subscriptionId === "") {
          const count = ["thread", "run", "pr", "plugin"].filter((k) => (a[k] ?? "").trim() !== "").length + (a.timers === "true" ? 1 : 0);
          if (count !== 1) throw new CommandError("invalid", "give a subscription id, or a target (thread, run, pr, plugin or timers)");
          if (!a.id) throw new CommandError("invalid", "give the subscribed thread's id with a target");
          Object.assign(req, { subscriberThreadId: a.id, targetThreadId: a.thread ?? "", targetRunId: a.run ?? "", targetPullRequest: a.pr ?? "", targetPlugin: a.plugin ?? "", targetTimer: a.timers === "true" });
        } else if (target) {
          throw new CommandError("invalid", "give a subscription id or a target, not both");
        }
        const removed = unsubscribe(world, req);
        world.logs.calls.push(`unsubscribe ${req.subscriptionId || req.targetThreadId || req.targetRunId || req.targetPullRequest || req.targetPlugin || "timers"}`);
        return result(removed.map((s) => `removed ${subscriptionLine(s)}`).join("\n"), UnsubscribeThreadResponseSchema, { removed });
      },
    }),
    verb("thread.subscriptions", {
      run: (_ctx, a) => {
        let id = a.id ?? "";
        if (a.all === "true") id = "";
        else if (id === "") throw new CommandError("invalid", "give a thread id, or all");
        const subs = listSubscriptions(world, id);
        return result(formatSubscriptions(subs, id), ListThreadSubscriptionsResponseSchema, { subscriptions: subs });
      },
    }),
    verb("thread.stop-waiting", {
      when: (ctx) => Boolean(ctx?.activeThreadId),
      confirmIf: (_ctx, a) => shellsOf(world, a.id ?? "").length > 0,
      confirm: (_ctx, a) => stopWaitingConfirm(shellsOf(world, a.id ?? "")),
      confirmBind: (_ctx, a, asked) => {
        const now = shellsOf(world, a.id ?? "");
        return stopWaitingConfirm(now) !== asked ? "-" : shellIds(now);
      },
      run: (_ctx, a) => {
        const id = a.id ?? "";
        const shown = a["shown-digest"] ?? "";
        if (shown !== "") {
          const ids = shown.split(",");
          if (shellsOf(world, id).some((sh) => !ids.includes(sh.taskId ?? ""))) {
            throw new CommandError("unavailable", "the thread's background shells changed since you were asked; nothing was stopped, so ask again");
          }
        }
        const res = stopWaiting(world, id);
        return result(stopWaitingMessage(res), StopThreadWaitingResponseSchema, res);
      },
    }),
  ];
}

/** A subscription as protojson. */
function toJson(s: WakeInit): string {
  return toJsonString(ThreadSubscriptionSchema, create(ThreadSubscriptionSchema, s));
}

/** The ThreadService RPCs of subscriptions. */
export function subscriptionRpcs(world: World) {
  return {
    subscribe: (req: SubscribeThreadRequest) => subscribe(world, req),
    unsubscribe: (req: UnsubscribeThreadRequest) => ({ removed: unsubscribe(world, req) }),
    listSubscriptions: (req: { subscriberThreadId: string }) => ({ subscriptions: listSubscriptions(world, req.subscriberThreadId) }),
    stopWaiting: (req: { threadId: string }) => stopWaiting(world, req.threadId),
  };
}
