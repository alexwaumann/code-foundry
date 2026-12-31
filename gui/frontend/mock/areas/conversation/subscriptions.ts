/**
 * Wake subscriptions: thread.subscribe, .unsubscribe, .subscriptions and .stop-waiting,
 * and Subscribe, Unsubscribe, ListSubscriptions and StopWaiting
 * (internal/command/commands_thread_subscribe.go, commands_thread_unsubscribe_each.go,
 * commands_thread_stop_waiting.go; internal/store/thread/subscriptions.go,
 * subscriptions_until.go, replies.go). The rows are MockThreadLogs' wakes (mock/wakes.ts),
 * which the waiting strip shows. A subscription made here fires as the daemon's does, its
 * wake written into the subscriber's conversation (mock/wakeText.ts): a thread target when it
 * comes to meet the condition (at once when it already does, or again on a new pending
 * request), through the send gate of before_send and after_ordinal; a timer at its time; a
 * pull request when the GitHub world publishes a change that meets it; an action run when
 * it ends; a plugin's source when the plugin fires it. A --notify subscription ends with
 * its thread's finish and is renewed by the subscriber's next message to it; a message that
 * wants a reply waits for it with a reply-wait. The fixture rows (mock/wakes.ts) fire only
 * when POST /__mock/thread/wake-fire says.
 */
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError } from "@connectrpc/connect";
import { ThreadKind, ThreadState, ThreadWaitCondition, BackgroundShellSchema } from "../../../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { ReplyMark } from "../../../src/gen/codefoundry/v1/thread_pb";
import {
  ThreadSubscriptionCondition,
  ThreadSubscriptionTarget,
} from "../../../src/gen/codefoundry/v1/thread_subscriptions_pb";
import type { GhEvent_PullRequestChangedSchema } from "../../../src/gen/codefoundry/v1/gh_pb";
import { type MessageInitShape } from "@bufbuild/protobuf";
import { verb, type CommandEntry } from "../../command";
import { CommandError } from "../../errors";
import { givenArg, goQuote } from "../../invoke";
import { wakePR } from "../wakePR";
import type { UiContext } from "../../../src/gen/codefoundry/v1/command_pb";
import { oneLine } from "../../thread";
import type { WakeInit } from "../../wakes";
import type { World } from "../../world";
import { byGo, goTable, plural, threadLabel, waitStatus } from "./format";
import { formatGoDuration, newSubscriptionId, parseGoDuration, sentText } from "./messages";
import { checkPullRequest, checksMeet, lookupPullRequest, matchPullRequest, pluginWarning, prAlreadyMet, prCannotFire, prChanges, prInfo, prStatusWords, prTargetName, prTerminal, threadWarning } from "./prWakes";
import { plainResult } from "./rpc";
import { publicJson } from "../../publicValue";
import { readFor } from "../../readRegistry";
import { subscriptionRecord } from "../../publicRecords";
import { meets } from "./wait";
import {
  clockTime,
  deliveryClosed,
  deliverWake,
  dropHeld,
  dropThreadWakes,
  dropWakesAbout,
  endArchiving,
  finishedTurn,
  fireThreadWake,
  firesOnInterrupt,
  interruptedByStop,
  queueRestart,
  startDelivery,
  stopDelivery,
  heldExtra,
  wakeExtras,
  forgetHeld,
  handledThrough,
  heldOnly,
  markArchiving,
  pluginWake,
  prEndedWake,
  prWake,
  releaseHeld,
  removedWake,
  replyArchivedWake,
  requestKey,
  runWake,
  timerWake,
  type RestartNotice,
  type WakePR,
  type WakePRChange,
} from "../../wakeText";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import { ActionRunState } from "../../../src/gen/codefoundry/v1/action_pb";
import { fields, trimSpace } from "../../goStrings";
import { othersAsked } from "../../othersAsked";

type ShellInit = MessageInitShape<typeof BackgroundShellSchema>;
type PrChangedInit = MessageInitShape<typeof GhEvent_PullRequestChangedSchema>;

const C = ThreadSubscriptionCondition;


/** subscriptionConditions: thread.subscribe's until values. */
const CONDITIONS: Record<string, ThreadSubscriptionCondition> = {
  settled: C.SETTLED,
  idle: C.IDLE,
  attention: C.ATTENTION,
  error: C.ERROR,
  disconnected: C.DISCONNECTED,
  finished: C.FINISHED,
  "checks-done": C.CHECKS_DONE,
  "checks-failed": C.CHECKS_FAILED,
  "checks-passed": C.CHECKS_PASSED,
  review: C.REVIEW,
  comment: C.COMMENT,
  "review-requested": C.REVIEW_REQUESTED,
  "head-pushed": C.HEAD_PUSHED,
  merged: C.MERGED,
  closed: C.CLOSED,
  changed: C.CHANGED,
  fired: C.FIRED,
};
const PR_CONDITIONS = ["checks-done", "checks-failed", "checks-passed", "review", "comment", "review-requested", "head-pushed", "merged", "closed", "changed"];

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

/** The condition as the store names it; "" for none. */
function rawConditionName(c: ThreadSubscriptionCondition | undefined): string {
  return Object.entries(CONDITIONS).find(([, v]) => v === c)?.[0] ?? "";
}

/** Go's unicode.IsSpace runs (strings.Fields). */
const SPACES = /\p{White_Space}+/u;

/** FormatEvery: "30m", "2h", "1h30m"; "90s" stays "1m30s". */
function formatEvery(ms: number): string {
  let s = formatGoDuration(ms);
  if (s.endsWith("m0s")) s = s.slice(0, -2);
  if (s.endsWith("h0m")) s = s.slice(0, -2);
  return s;
}

/** A timer target's time or interval (parseTimerTarget). */
function timerOf(targetId: string): { at: number; every: number } | undefined {
  if (targetId.startsWith("every:")) {
    const every = parseGoDuration(targetId.slice(6));
    return every !== undefined && every > 0 ? { at: 0, every } : undefined;
  }
  if (targetId.startsWith("at:")) {
    const at = Date.parse(targetId.slice(3));
    return Number.isNaN(at) ? undefined : { at, every: 0 };
  }
  return undefined;
}

/** timerNext: its time, or the first slot of its interval after its last fire. */
function timerNext(targetId: string, created: number, lastFired: number | undefined): number {
  const t = timerOf(targetId);
  if (!t) return 0;
  if (t.every === 0) return t.at;
  if (lastFired === undefined || lastFired < created) return created + t.every;
  return created + (Math.floor((lastFired - created) / t.every) + 1) * t.every;
}

const tsMs = (ts: WakeInit["createdAt"]): number | undefined => (ts ? Number(ts.seconds ?? 0n) * 1000 + Math.floor((ts.nanos ?? 0) / 1e6) : undefined);

/** DescribeTimer: its name ("every 30m", "at 09:00 CDT") and status ("next 09:30 CDT", "due") at now. */
function describeTimer(targetId: string, now: number, created: number, lastFired: number | undefined): [string, string] {
  const t = timerOf(targetId);
  if (!t) return [targetId, "malformed"];
  const name = t.every > 0 ? `every ${formatEvery(t.every)}` : `at ${clockTime(new Date(t.at), new Date(now))}`;
  const next = timerNext(targetId, created, lastFired);
  return [name, next > now ? `next ${clockTime(new Date(next), new Date(now))}` : "due"];
}

/** Whether thread target id meets condition c now (thread.Meets). */
function targetMeets(world: World, c: ThreadSubscriptionCondition | undefined, id: string): boolean {
  const s = world.threads.get(id);
  if (!s) return false;
  const waits: Partial<Record<ThreadSubscriptionCondition, ThreadWaitCondition>> = {
    [C.SETTLED]: ThreadWaitCondition.SETTLED,
    [C.IDLE]: ThreadWaitCondition.IDLE,
    [C.ATTENTION]: ThreadWaitCondition.ATTENTION,
    [C.ERROR]: ThreadWaitCondition.ERROR,
    [C.DISCONNECTED]: ThreadWaitCondition.DISCONNECTED,
  };
  const wait = waits[c ?? C.UNSPECIFIED];
  return wait !== undefined && meets(wait, world.threadMsg(s));
}

/**
 * A subscription made here, as the store keeps it in memory (subRec): whether the target met
 * the condition when last seen and the request it waited on then; the send gate (unarmed
 * before a send; through: met once the target handled that ordinal, or on a request other
 * than armReq); keep: a notify subscription does not end before the target handled it.
 */
interface Rec {
  sat: boolean;
  req: string;
  unarmed: boolean;
  through: number;
  armReq: string;
  keep: number;
  /** Notes for one wake only (a forward onto an existing subscription), after the stored note: each on the first wake whose target handled through. */
  extra: { text: string; through: number }[];
  /** A pull request subscription's last wake, which the wake limit dropped: tried again every minute until one gets through, and the subscription goes with it. */
  final?: (at: Date) => ReturnType<typeof prWake>;
}

/** timerRetry: how long a dropped last wake waits before it is tried again. */
const TIMER_RETRY_MS = 60_000;

/** retryFinalWakesLocked for one subscription: its dropped last wake, tried again until it gets through. */
function retryFinal(world: World, id: string, final: NonNullable<Rec["final"]>): void {
  const r = live(world).recs.get(id);
  if (r) r.final = final;
  setTimeout(() => {
    const now = live(world).recs.get(id);
    const row = rowOf(world, id);
    if (now?.final !== final || !row) return;
    if (deliverWake(world, row.subscriberThreadId ?? "", final(new Date()))) removeRows(world, [id]);
    else retryFinal(world, id, final);
  }, TIMER_RETRY_MS);
}

/** addExtraLocked: note on r's first wake about a target that handled through (0: the next wake), unless the stored note says it. */
function addExtra(r: Rec, row: WakeInit, note: string, through: number): void {
  if (note === "" || note === (row.note ?? "")) return;
  const x = r.extra.find((e) => e.text === note);
  if (x) x.through = Math.max(x.through, through);
  else r.extra.push({ text: note, through });
}

/**
 * fireThreadLocked and fireLaterLocked's notes: a held wake's extra notes go on this one first;
 * the wake carries the ones its target handled (a one-shot: all), its Note the stored one
 * joined with them; the rest wait for a later wake once it is queued.
 */
function fireRec(world: World, row: WakeInit, r: Rec, id: string): boolean {
  if (deliveryClosed(world)) {
    // fireLaterLocked while the daemon stops: not a fire (a one-shot is kept); recorded for the next start.
    suppress(world, row);
    return false;
  }
  const held = heldExtra(world, id, row.id ?? "");
  if (held.length > 0) {
    const later = r.extra;
    r.extra = [];
    for (const n of held) addExtra(r, row, n, 0);
    for (const x of later) addExtra(r, row, x.text, x.through);
  }
  const handled = handledThrough(world.logs.itemsOf(id));
  let due = r.extra.filter((x) => handled >= x.through).map((x) => x.text);
  let rest = r.extra.filter((x) => handled < x.through);
  if (!row.repeat) [due, rest] = [[...due, ...rest.map((x) => x.text)], []];
  let sub = row;
  if (due.length > 0) {
    sub = { ...row, note: [row.note ?? "", ...due].filter((n) => n !== "").join("; ") };
    wakeExtras.set(sub, due);
  }
  if (!fireThreadWake(world, sub, id)) return false;
  r.extra = rest;
  return true;
}

/** Per world: the subscriptions made here, and the ended notify records (never listed, never fired). */
interface SubState {
  recs: Map<string, Rec>;
  ended: Map<string, WakeInit>;
  /** Subscription.SuppressedAt: a thread wake the stopping daemon did not send, for the next start (subscriptions_restart.go). */
  suppressed: Map<string, number>;
}

const states = new WeakMap<World, SubState>();

function live(world: World): SubState {
  let st = states.get(world);
  if (!st) {
    st = { recs: new Map(), ended: new Map(), suppressed: new Map() };
    states.set(world, st);
    world.logs.heldWakes = (id) => heldOnly(world, id);
    world.threadWatchers.add((v) => {
      if (v.event?.case === "updated") observe(world, v.event.value.id ?? "");
      else if (v.event?.case === "removedId") removed(world, v.event.value);
    });
  }
  return st;
}

/** The subscription row of id, with its subscriber's list. */
function rowOf(world: World, id: string): WakeInit | undefined {
  return allSubscriptions(world).find((r) => r.id === id);
}

/** A reply-wait (replies.go): made by a send that wants a reply; "reply" holds the relation. */
const isReplyWait = (s: WakeInit) => (s.args?.reply ?? "") !== "";

/** removeLocked: rows go from their subscribers' lists, with their held wakes; a plugin is told. */
function removeRows(world: World, ids: readonly string[]): void {
  if (ids.length === 0) return;
  const st = live(world);
  const byWho = new Map<string, WakeInit[]>();
  for (const r of allSubscriptions(world)) if (ids.includes(r.id ?? "")) byWho.set(r.subscriberThreadId ?? "", [...(byWho.get(r.subscriberThreadId ?? "") ?? []), r]);
  for (const [who, rows] of byWho) {
    world.logs.setWakes(
      who,
      world.logs.listWakes(who).filter((r) => !rows.includes(r)),
    );
    for (const r of rows) if (r.target === ThreadSubscriptionTarget.PLUGIN && st.recs.has(r.id ?? "")) world.plugins.wakeChanged(r.id ?? "", r.targetId ?? "", r.args ?? {}, false);
  }
  for (const id of ids) st.recs.delete(id);
  forgetHeld(world, "", ids);
  for (const who of byWho.keys()) world.logs.refreshWakes(who);
}

/** fireLaterLocked's count on a repeating subscription that fired. */
function countFire(world: World, row: WakeInit, at = new Date()): WakeInit {
  const subscriber = row.subscriberThreadId ?? "";
  const n = { ...row, firedCount: (row.firedCount ?? 0n) + 1n, lastFiredAt: timestampFromDate(at) } as WakeInit;
  world.logs.setWakes(
    subscriber,
    world.logs.listWakes(subscriber).map((r) => (r.id === row.id ? n : r)),
  );
  return n;
}

/** firedLocked: a one-shot goes; a repeating one counts the fire. */
function fired(world: World, row: WakeInit, at = new Date()): void {
  if (!row.repeat) removeRows(world, [row.id ?? ""]);
  else countFire(world, row, at);
}

/** subRec.meets: Meets for its condition, through its send gate. */
function recMeets(world: World, row: WakeInit, r: Rec, id: string): boolean {
  if (!targetMeets(world, row.condition, id) || r.unarmed) return false;
  if (r.through === 0) return true;
  const req = requestKey(world.threadMsg(world.thread(id)));
  return handledThrough(world.logs.itemsOf(id)) >= r.through || (req !== "" && req !== r.armReq);
}

/** endsLocked: a notify subscription whose thread finished, with no message of its subscriber's still waiting for a turn. */
function ends(world: World, row: WakeInit, r: Rec, id: string): boolean {
  return untilFinished(row) && r.extra.length === 0 && handledThrough(world.logs.itemsOf(id)) >= r.keep && finishedTurn(world, id);
}

/** endLocked: it goes as a fired one-shot goes, and an ended record takes its place. */
function endSub(world: World, row: WakeInit): void {
  const st = live(world);
  removeRows(world, [row.id ?? ""]);
  dropEnded(world, row.subscriberThreadId ?? "", row.targetId ?? "");
  const id = newSubscriptionId();
  st.ended.set(id, { ...row, id, repeat: true, args: { ...(row.args ?? {}), ended: String(Date.now()) } });
}

/** dropEndedLocked: the ended records of subscriber about target ("" for any; not both). */
function dropEnded(world: World, subscriber: string, target: string): void {
  const st = live(world);
  for (const [id, e] of st.ended) if ((subscriber === "" || e.subscriberThreadId === subscriber) && (target === "" || e.targetId === target)) st.ended.delete(id);
}

/** firedThreadLocked and replyWaitFiredLocked: a notify subscription whose thread finished ends; any other as firedLocked. */
function firedThread(world: World, row: WakeInit, r: Rec, id: string): void {
  if (ends(world, row, r, id)) endSub(world, countFire(world, row));
  else fired(world, row);
}

/** firesOnRequest: settled and attention fire again for a new pending request. */
const firesOnRequest = (c: ThreadSubscriptionCondition | undefined) => c === C.SETTLED || c === C.ATTENTION;

/**
 * observeLocked: thread id changed. An archived thread's subscriptions go; otherwise each
 * subscription to it fires when it went into its condition, and a settled or attention one
 * also when it now waits on another pending request than when last seen. Then the held
 * wakes about it and its creators may go.
 */
function observe(world: World, id: string): void {
  const s = world.threads.get(id);
  if (!s) return;
  if (s.archivedAt) {
    forget(world, id);
    return;
  }
  const st = live(world);
  const t = world.threadMsg(s);
  const req = requestKey(t);
  const rows = allSubscriptions(world)
    .filter((r) => r.target === ThreadSubscriptionTarget.THREAD && r.targetId === id)
    .sort((a, b) => (tsMs(a.createdAt) ?? 0) - (tsMs(b.createdAt) ?? 0) || byGo(a.id ?? "", b.id ?? ""));
  for (const row of rows) {
    const r = st.recs.get(row.id ?? "");
    if (!r) continue;
    const now = recMeets(world, row, r, id);
    const [was, wasReq] = [r.sat, r.req];
    [r.sat, r.req] = [now, req];
    const newRequest = was && firesOnRequest(row.condition) && req !== "" && req !== wasReq;
    // answeredIntoFinishLocked: a prompt answered and the turn's end published as one change.
    const answeredIntoFinish = untilFinished(row) && wasReq !== "" && req === "" && finishedTurn(world, id);
    if (!now || (was && !newRequest && !answeredIntoFinish)) continue;
    if (fireRec(world, row, r, id)) {
      firedThread(world, row, r, id);
      replyWaitFired(world, row);
    }
  }
  releaseHeld(world, id);
}

/**
 * fireRemovedLocked: each thread subscribed to thread id, just removed, gets the removed wake
 * once, under its oldest subscription (whatever it subscribed to); one waiting on its
 * reply records that none came.
 */
function fireRemoved(world: World, id: string): void {
  const r = world.removedThreads.get(id);
  if (!r) return;
  const st = live(world);
  const hit = allSubscriptions(world)
    .filter((x) => x.target === ThreadSubscriptionTarget.THREAD && x.targetId === id)
    .sort((a, b) => (tsMs(a.createdAt) ?? 0) - (tsMs(b.createdAt) ?? 0) || byGo(a.id ?? "", b.id ?? ""));
  const told = new Set<string>();
  for (const row of hit) {
    const who = row.subscriberThreadId ?? "";
    if (told.has(who)) continue;
    told.add(who);
    if (isReplyWait(row)) closeAsks(world, who, id, "removed");
    // fireLocked: every extra note rides on it.
    const extra = st.recs.get(row.id ?? "")?.extra.map((x) => x.text) ?? [];
    const note = [row.note ?? "", ...extra].filter((n) => n !== "").join("; ");
    deliverWake(world, who, removedWake({ ...row, note }, r, new Date()));
  }
}

/** forgetLocked: thread id's subscriptions and those to it go, with its held wakes, queued wakes and ended records. */
function forget(world: World, id: string): void {
  const ids = allSubscriptions(world)
    .filter((r) => r.subscriberThreadId === id || (r.target === ThreadSubscriptionTarget.THREAD && r.targetId === id))
    .map((r) => r.id ?? "");
  dropThreadWakes(world, id);
  forgetHeld(world, id, []);
  dropEnded(world, id, "");
  dropEnded(world, "", id);
  removeRows(world, ids);
}

/** suppressLocked: a thread wake the stopping daemon does not send is recorded (the first time) for the next start; any other is only not fired. */
function suppress(world: World, row: WakeInit): void {
  const st = live(world);
  const id = row.id ?? "";
  if (row.target === ThreadSubscriptionTarget.THREAD && !st.suppressed.has(id)) st.suppressed.set(id, Date.now());
}

/**
 * Shutdown's start (Manager.Shutdown: closed, then suppressHeldLocked): nothing fires from
 * here until the next start, and the wakes held for a group or a lead are recorded as the
 * stop suppressed them; a held one-shot, whose subscription went when it fired, is listed
 * again, and the restart's fire takes it.
 */
export function stopWakes(world: World): void {
  const st = live(world);
  for (const sub of stopDelivery(world)) {
    const id = sub.id ?? "";
    const who = sub.subscriberThreadId ?? "";
    if (!rowOf(world, id) && world.threads.has(who)) {
      world.logs.setWakes(who, [...world.logs.listWakes(who), sub]);
      const target = sub.targetId ?? "";
      st.recs.set(id, { sat: targetMeets(world, sub.condition, target), req: requestKey(world.threadMsg(world.thread(target))), unarmed: false, through: 0, armReq: "", keep: 0, extra: [] });
      world.logs.refreshWakes(who);
    }
    suppress(world, sub);
  }
}

/** One fire planRestartWakes decided. */
interface PlannedFire {
  row: WakeInit;
  t: ReturnType<World["threadMsg"]>;
  at: number;
  stopped: boolean;
}

/**
 * DeliverRestartWakes (planRestartWakes), once the new daemon is up: a subscription fires
 * when the stop suppressed its wake and its target still meets the condition or was
 * interrupted, or (none suppressed) when the stop interrupted its target, the condition is
 * about a turn ending, and it has not fired since; one fire per subscriber and target, the
 * oldest subscription's. A subscriber with a fire, or whose own turn the stop cut, gets the
 * notice with its fires as one message; a thread whose cut turn no one else hears about
 * gets the notice alone (sent only when that turn was the user's message). Every
 * suppressed record clears, fired or not.
 */
export function deliverRestartWakes(world: World): void {
  const st = live(world);
  startDelivery(world);
  const now = new Date();
  const alive = (id: string) => {
    const s = world.threads.get(id);
    return !s || s.archivedAt || s.state === ThreadState.CLOSING ? undefined : world.threadMsg(s);
  };
  const subs = allSubscriptions(world).sort((a, b) => (tsMs(a.createdAt) ?? 0) - (tsMs(b.createdAt) ?? 0) || byGo(a.id ?? "", b.id ?? ""));
  const held = new Map<string, number>();
  const peers = new Set<string>();
  const told = new Set<string>();
  const fires = new Map<string, PlannedFire[]>();
  const clear: string[] = [];
  for (const sub of subs) {
    const id = sub.id ?? "";
    const who = sub.subscriberThreadId ?? "";
    const supAt = st.suppressed.get(id);
    if (supAt !== undefined) clear.push(id);
    if (!alive(who)) continue;
    held.set(who, (held.get(who) ?? 0) + 1);
    if (sub.target !== ThreadSubscriptionTarget.THREAD) continue;
    const t = alive(sub.targetId ?? "");
    if (!t) continue;
    const tid = t.id ?? "";
    if (t.createdBy !== who) peers.add(who);
    const stopped = interruptedByStop(t);
    const changedAt = tsMs(t.statusChangedAt) ?? 0;
    let at: number;
    if (supAt !== undefined && (stopped || targetMeets(world, sub.condition, tid))) at = supAt;
    else if (supAt === undefined && stopped && firesOnInterrupt(sub.condition) && changedAt > (tsMs(sub.lastFiredAt) ?? 0)) at = changedAt;
    else continue;
    if (fires.get(who)?.some((f) => f.t.id === tid)) continue;
    told.add(tid);
    fires.set(who, [...(fires.get(who) ?? []), { row: sub, t, at, stopped }]);
  }
  const notice = (id: string, self: boolean): RestartNotice => ({ subscriber: id, at: now, interrupted: [], subscriptions: held.get(id) ?? 0, peers: peers.has(id), self, message: "", from: "", fromId: "", undelivered: 0 });
  const plans: { notice: RestartNotice; fires: PlannedFire[]; selfOnly: boolean }[] = [];
  for (const id of [...held.keys()].sort(byGo)) {
    const t = alive(id);
    const f = fires.get(id) ?? [];
    const n = notice(id, t !== undefined && interruptedByStop(t));
    n.interrupted = f.filter((x) => x.stopped).map((x) => x.t);
    if (f.length > 0 || n.self) plans.push({ notice: n, fires: f, selfOnly: false });
  }
  const cut = [...world.threads.keys()].filter((id) => {
    const t = alive(id);
    return t !== undefined && interruptedByStop(t);
  });
  for (const id of cut.sort(byGo)) {
    if (told.has(id) || world.threads.get(id)?.firstMessage || plans.some((p) => p.notice.subscriber === id)) continue;
    plans.push({ notice: notice(id, true), fires: [], selfOnly: true });
  }
  for (const p of plans) {
    // "restart wake dropped: the subscriber reached the wake limit"
    if (!queueRestart(world, p.notice, p.fires.map((f) => ({ sub: f.row, target: f.t.id ?? "", at: new Date(f.at), stopped: f.stopped })), p.selfOnly)) continue;
    for (const f of p.fires) {
      st.suppressed.delete(f.row.id ?? "");
      const r = st.recs.get(f.row.id ?? "");
      if (r) firedThread(world, f.row, r, f.t.id ?? "");
      else fired(world, f.row);
    }
  }
  for (const id of clear) st.suppressed.delete(id);
}

/** A thread removed: its subscriptions go, and its creator's held wakes may go. */
function removed(world: World, id: string): void {
  fireRemoved(world, id);
  forget(world, id);
  const by = world.removedThreads.get(id)?.createdBy ?? "";
  if (by) releaseHeld(world, by);
}

/**
 * unwatchForArchive (archive_wakes.go): before an archive by thread by ("" the user) closes
 * thread id, its group members are noted, the threads waiting on its reply are told none
 * will come (but by), the wakes about it not sent yet go, and its subscriptions are
 * forgotten, so its close wakes no one. endArchive clears the mark once the archive is over.
 */
export function unwatchForArchive(world: World, id: string, by: string): void {
  if (!states.has(world)) return;
  markArchiving(world, id, by);
  replyArchived(world, id, by);
  dropWakesAbout(
    world,
    new Set(
      allSubscriptions(world)
        .filter((r) => r.target === ThreadSubscriptionTarget.THREAD && r.targetId === id)
        .map((r) => r.id ?? ""),
    ),
  );
  forget(world, id);
}

/** endArchiving: the archive of thread id is over (failed: it stays, and no wake may say it was archived). */
export function endArchive(world: World, id: string, failed: boolean): void {
  if (states.has(world)) endArchiving(world, id, failed);
}

/** replyArchivedLocked: each thread waiting on a reply from thread id gets a wake saying none will come, except by. */
function replyArchived(world: World, id: string, by: string): void {
  const s = world.threads.get(id);
  if (!s) return;
  const told = new Set<string>();
  for (const r of allSubscriptions(world)) {
    const who = r.subscriberThreadId ?? "";
    if (!isReplyWait(r) || r.target !== ThreadSubscriptionTarget.THREAD || r.targetId !== id || told.has(who)) continue;
    told.add(who);
    closeAsks(world, who, id, "archived");
    if (who === by) continue;
    deliverWake(world, who, replyArchivedWake(r, world.threadMsg(s), new Date()));
  }
}

/** fireTimers for one timer subscription: at its next time, then (an interval) the next slot. */
function scheduleTimer(world: World, row: WakeInit): void {
  const id = row.id ?? "";
  const tick = () => {
    const now = rowOf(world, id);
    if (!now) return;
    const due = timerNext(now.targetId ?? "", tsMs(now.createdAt) ?? 0, tsMs(now.lastFiredAt));
    const left = due - Date.now();
    if (left > 0) {
      setTimeout(tick, Math.min(left, 2 ** 31 - 1));
      return;
    }
    if (deliverWake(world, now.subscriberThreadId ?? "", timerWake(now, new Date(due), new Date()))) {
      fired(world, now);
      if (now.repeat) tick();
    } else setTimeout(tick, 60_000); // timerRetry: dropped by the wake limit
  };
  tick();
}

/** The mock's action run as a wake has it; undefined when the run is not known. */
function wakeRunOf(world: World, id: string) {
  let r;
  try {
    r = world.actions.getRun(id);
  } catch {
    return undefined;
  }
  const at = (t: typeof r.startedAt) => (t ? timestampDate(t as Parameters<typeof timestampDate>[0]) : undefined);
  return {
    finished: r.state !== ActionRunState.RUNNING,
    run: { id: r.id ?? id, actionId: r.actionId ?? "", actionName: r.actionName ?? "", projectId: r.projectId ?? "", exitCode: r.exitCode ?? 0, startedAt: at(r.startedAt), finishedAt: at(r.finishedAt), output: r.output ?? "" },
  };
}

/** ActionRunFinished: the subscriptions to run id fire, each once, and go (whether delivered or dropped by the wake limit). */
export function runFinished(world: World, id: string): void {
  if (!states.has(world)) return;
  const r = wakeRunOf(world, id);
  const run = r?.run ?? { id, actionId: "", actionName: "", projectId: "", exitCode: 0, startedAt: undefined, finishedAt: undefined, output: "" };
  const hit = allSubscriptions(world)
    .filter((s) => s.target === ThreadSubscriptionTarget.ACTION_RUN && s.targetId === id)
    .sort((a, b) => (tsMs(a.createdAt) ?? 0) - (tsMs(b.createdAt) ?? 0));
  for (const s of hit) deliverWake(world, s.subscriberThreadId ?? "", runWake(s, run, new Date()));
  removeRows(
    world,
    hit.map((s) => s.id ?? ""),
  );
}

/**
 * PullRequestChanged: each subscription to the pull request that the change meets fires; a
 * one-shot goes once it fired, and so do merged and closed; one the change leaves unable to
 * fire gets a last wake saying so and goes too.
 */
export function pullRequestChanged(world: World, e: PrChangedInit): void {
  if (!e.pullRequest) return;
  const p: WakePR = { ...prInfo(e.pullRequest), slug: (e.repoSlug ?? "").toLowerCase(), number: e.number ?? 0 };
  if (!p.url) p.url = e.url ?? "";
  if (!p.headRef) p.headRef = e.headRef ?? "";
  const changes = prChanges(e.changes ?? []);
  const target = `${p.slug}#${String(p.number)}`;
  const hit = allSubscriptions(world)
    .filter((s) => s.target === ThreadSubscriptionTarget.PULL_REQUEST && s.targetId === target && live(world).recs.has(s.id ?? ""))
    .sort((a, b) => (tsMs(a.createdAt) ?? 0) - (tsMs(b.createdAt) ?? 0) || byGo(a.id ?? "", b.id ?? ""));
  const gone: string[] = [];
  for (const s of hit) {
    const rec = live(world).recs.get(s.id ?? "");
    if (rec) rec.final = undefined; // this event says what is true now: a reopening calls it off
    const matched = matchPullRequest(s.condition, p, changes);
    const met = prTerminal(s.condition) && prAlreadyMet(s.condition, p);
    const cannot = prCannotFire(s.condition, p);
    const now = new Date();
    let build: (at: Date) => ReturnType<typeof prWake>;
    if (matched.length > 0 || met) build = (at) => prWake(s, p, at, matched);
    else if (cannot) build = (at) => prEndedWake(s, p, changes, at);
    else continue;
    const last = met || cannot;
    if (!deliverWake(world, s.subscriberThreadId ?? "", build(now))) {
      if (last) retryFinal(world, s.id ?? "", build); // a last wake the limit dropped is tried again
      continue;
    }
    if (s.condition === C.HEAD_PUSHED) takeReviewPush(world, s.subscriberThreadId ?? "", p, matched);
    if (last || !s.repeat) gone.push(s.id ?? "");
    else countFire(world, s, now);
  }
  removeRows(world, gone);
  // A snooze's subscription ends its thread's snooze instead of waking it (snooze_event.go).
  for (const t of [...world.threads.values()]) {
    const ev = t.snoozeEvent;
    if (ev?.kind !== "pr" || ev.target !== target || !t.savedAt) continue;
    const c = CONDITIONS[ev.condition];
    const matched = matchPullRequest(c, p, changes);
    if (matched.length > 0 || (prTerminal(c) && prAlreadyMet(c, p)) || prCannotFire(c, p)) world.endEventSnooze(t.id, upperFirst(prEndedBy(c, p, matched.length)));
  }
}

/**
 * prlink_review_push.go: a delivered head-pushed wake records the pushed head on the
 * subscriber's review link to the pull request, so the bell sees the push as taken.
 */
function takeReviewPush(world: World, id: string, p: WakePR, matched: readonly WakePRChange[]): void {
  const head = matched.findLast((c) => c.kind === "head-pushed" && c.newHeadSha !== "")?.newHeadSha ?? p.headSha;
  const t = world.threads.get(id);
  const url = `https://github.com/${p.slug}/pull/${String(p.number)}`.toLowerCase();
  const l = t?.linkedPullRequests.find((x) => x.review && x.url.toLowerCase() === url);
  if (!l?.review || head === "" || l.review.headSha.toLowerCase() === head.toLowerCase()) return;
  world.linkPullRequestByHand(id, `${l.slug}#${String(l.number)}`, { headSha: head });
}

/** canNoLonger: what a snooze's pull request condition can no longer do. */
function canNoLonger(c: ThreadSubscriptionCondition | undefined): string {
  const words: Partial<Record<ThreadSubscriptionCondition, string>> = {
    [C.CHECKS_DONE]: "finish its checks",
    [C.CHECKS_PASSED]: "pass its checks",
    [C.CHECKS_FAILED]: "fail its checks",
    [C.REVIEW]: "be reviewed",
    [C.COMMENT]: "get a comment",
    [C.REVIEW_REQUESTED]: "get a review request",
    [C.HEAD_PUSHED]: "get a push",
    [C.MERGED]: "be merged",
  };
  return words[c ?? C.UNSPECIFIED] ?? `be ${rawConditionName(c)}`;
}

/** prEndedBy (snooze_event.go): what ended a snooze on condition c of p (matched: how many changes met it). */
function prEndedBy(c: ThreadSubscriptionCondition | undefined, p: WakePR, matched: number): string {
  const n = `#${String(p.number)}`;
  if (matched === 0 && prCannotFire(c, p)) return `${n} was ${p.state === "merged" ? "merged" : "closed"}, so it can no longer ${canNoLonger(c)}`;
  const ch = p.checks;
  switch (c) {
    case C.CHECKS_DONE:
    case C.CHECKS_PASSED:
    case C.CHECKS_FAILED:
      if (checksMeet(C.CHECKS_FAILED, ch)) return `Checks failed on ${n} (${String(ch.failed)} of ${String(ch.total)})`;
      return `Checks passed on ${n} (${String(ch.passed)} of ${String(ch.total)})`;
    case C.REVIEW: {
      const r = p.latestReviews.at(-1);
      return r ? `${n} was reviewed (${r.state.replaceAll("_", " ").toLowerCase()} by ${r.author})` : `${n} was reviewed`;
    }
    case C.COMMENT:
      return `${n} got a new comment`;
    case C.REVIEW_REQUESTED:
      return `A review was requested on ${n}`;
    case C.HEAD_PUSHED:
      return `New commits were pushed to ${n}`;
    case C.MERGED:
      return `${n} was merged`;
    case C.CLOSED:
      return `${n} was closed`;
  }
  return `${n} changed`;
}

/** upperFirst: a sentence's first letter capitalised. */
function upperFirst(s: string): string {
  const [first = ""] = s;
  return first.toUpperCase() + s.slice(first.length);
}

/**
 * PluginWakesGone: plugin's subscriptions to sources (every source for null) end, each
 * subscriber getting one last "source gone (reason)" wake; a snooze waiting on one ends,
 * saying the event can no longer happen. How many went.
 */
export function pluginWakesGone(world: World, plugin: string, display: string, sources: readonly string[] | null, reason: string): number {
  const ofPlugin = (target: string) => {
    const i = target.indexOf("/");
    const [p, src] = i < 0 ? [target, ""] : [target.slice(0, i), target.slice(i + 1)];
    return p === plugin && (sources === null || sources.includes(src));
  };
  const hit = states.has(world)
    ? allSubscriptions(world)
        .filter((s) => s.target === ThreadSubscriptionTarget.PLUGIN && ofPlugin(s.targetId ?? "") && live(world).recs.has(s.id ?? ""))
        .sort((a, b) => (tsMs(a.createdAt) ?? 0) - (tsMs(b.createdAt) ?? 0) || byGo(a.id ?? "", b.id ?? ""))
    : [];
  for (const s of hit) deliverWake(world, s.subscriberThreadId ?? "", pluginWake(s, display, `source gone (${reason})`, null, new Date()));
  removeRows(world, hit.map((s) => s.id ?? ""));
  let n = hit.length;
  for (const t of [...world.threads.values()]) {
    const ev = t.snoozeEvent;
    if (ev?.kind !== "plugin" || !t.savedAt || !ofPlugin(ev.target)) continue;
    world.endEventSnooze(t.id, `${display || plugin}: ${ev.title || ev.target.slice(plugin.length + 1)} can no longer fire (${reason})`);
    n++;
  }
  return n;
}

/**
 * FirePlugin: every subscription to plugin's source whose args all have the same value in
 * match is woken; a one-shot that was woken goes. How many subscribers were woken.
 */
export function firePlugin(world: World, plugin: string, display: string, source: string, match: Record<string, string>, title: string, payload: unknown): number {
  if (!states.has(world)) return 0;
  const target = `${plugin}/${source}`;
  const hit = allSubscriptions(world)
    .filter((s) => s.target === ThreadSubscriptionTarget.PLUGIN && s.targetId === target && live(world).recs.has(s.id ?? ""))
    .filter((s) => Object.entries(s.args ?? {}).every(([k, v]) => match[k] === v))
    .sort((a, b) => (tsMs(a.createdAt) ?? 0) - (tsMs(b.createdAt) ?? 0) || byGo(a.id ?? "", b.id ?? ""));
  let n = 0;
  for (const s of hit) {
    if (!deliverWake(world, s.subscriberThreadId ?? "", pluginWake(s, display, title, payload, new Date()))) continue;
    n++;
    fired(world, s);
  }
  // A snooze's subscription ends its thread's snooze instead, and counts.
  for (const t of [...world.threads.values()]) {
    const ev = t.snoozeEvent;
    if (ev?.kind !== "plugin" || ev.target !== target || !t.savedAt || !Object.entries(ev.args).every(([k, v]) => match[k] === v)) continue;
    world.endEventSnooze(t.id, upperFirst(`${display || plugin}: ${oneLine(title, 120)}`));
    n++;
  }
  return n;
}

/**
 * POST /__mock/thread/wake-fire?sub=…: subscription sub fires now, as the daemon would when
 * its target met its condition: its wake goes to the subscriber, a one-shot goes. false
 * when no thread has it.
 */
export function fireScripted(world: World, id: string): boolean {
  const row = rowOf(world, id);
  if (!row) return false;
  const subscriber = row.subscriberThreadId ?? "";
  const target = row.targetId ?? "";
  const now = new Date();
  let ok = true;
  switch (row.target) {
    case ThreadSubscriptionTarget.THREAD:
      ok = world.threads.has(target) && fireThreadWake(world, row, target);
      break;
    case ThreadSubscriptionTarget.TIMER:
      ok = deliverWake(world, subscriber, timerWake(row, new Date(timerNext(target, tsMs(row.createdAt) ?? 0, tsMs(row.lastFiredAt)) || now.getTime()), now));
      break;
    case ThreadSubscriptionTarget.ACTION_RUN: {
      const r = wakeRunOf(world, target);
      if (r) ok = deliverWake(world, subscriber, runWake(row, r.run, now));
      break;
    }
    case ThreadSubscriptionTarget.PULL_REQUEST: {
      const i = target.lastIndexOf("#");
      const slug = target.slice(0, i);
      const n = Number(target.slice(i + 1));
      const name = row.targetName ?? "";
      const title = name.startsWith(`${target} `) ? name.slice(target.length + 1) : "";
      const p: WakePR = {
        slug,
        number: n,
        url: `https://github.com/${slug}/pull/${String(n)}`,
        title,
        state: "open",
        headSha: "",
        headRef: "",
        draft: false,
        reviewDecision: "",
        checks: { state: "SUCCESS", total: 4, passed: 4, failed: 0, pending: 0, skipped: 0 },
        reviews: 0,
        comments: 0,
        reviewRequests: [],
        latestReviews: [],
      };
      ok = deliverWake(world, subscriber, prWake(row, p, now));
      break;
    }
  }
  if (ok) fired(world, row, now);
  return true;
}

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
  return `${id} is now waiting and may be out of the user's sight; if they need to look at something meanwhile, run code-foundry notification post "<what to look at>" --thread ${id} (it does nothing when the thread is on their screen).`;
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

/** ParsePullRequestTarget: "owner/name#123" or a GitHub pull request URL, as the store keeps it ("owner/name#123", the slug lower case). */
function prTarget(raw: string): string {
  const t = trimSpace(raw);
  const owner = "([A-Za-z0-9][A-Za-z0-9_-]{0,38})";
  const name = "([A-Za-z0-9._-]{1,100})";
  const m = new RegExp(`^${owner}/${name}#([0-9]{1,9})$`).exec(t) ?? new RegExp(`^(?:https?://)?(?:www\\.)?github\\.com/${owner}/${name}/pull/([0-9]{1,9})(?:[/?#].*)?$`).exec(t);
  if (!m || m[2] === "." || m[2] === "..") {
    throw new CommandError("invalid", `invalid argument: ${goQuote(t)} is not a GitHub pull request (want a https://github.com/owner/name/pull/123 URL or owner/name#123)`);
  }
  const n = Number(m[3] ?? "0");
  if (n <= 0) throw new CommandError("invalid", `invalid argument: pull request number in ${goQuote(t)}`);
  return `${`${m[1] ?? ""}/${m[2] ?? ""}`.toLowerCase()}#${String(n)}`;
}

/** sameArgs: two subscriptions' args alike, leaving out until (a notify subscription and an explicit one to the same thread are one). */
function sameArgs(a: Record<string, string> | undefined, b: Record<string, string>): boolean {
  const norm = (x: Record<string, string> | undefined) =>
    JSON.stringify(
      Object.entries(x ?? {})
        .filter(([k]) => k !== "until")
        .sort(([p], [q]) => byGo(p, q)),
    );
  return norm(a) === norm(b);
}

type Result = { subscription: WakeInit; existed: boolean; fired: boolean; warnings: string[] };

/**
 * armLocked: a Subscribe with after_ordinal finding the same subscription: an unarmed one is
 * armed with it, an armed one waits for the later of the two messages; a notify one is kept
 * until the turn that handles the message. It fires at once when its target now meets the
 * condition and did not before.
 */
function arm(world: World, row: WakeInit, ordinal: number, note: string): Result {
  const r = live(world).recs.get(row.id ?? "");
  const out = { subscription: row, existed: true, fired: false, warnings: [] as string[] };
  if (!r) return out;
  const id = row.targetId ?? "";
  if (r.unarmed) [r.unarmed, r.through, r.armReq] = [false, ordinal, requestKey(world.threadMsg(world.thread(id)))];
  else if (r.through > 0) r.through = Math.max(r.through, ordinal);
  addExtra(r, row, note, ordinal);
  if (untilFinished(row)) r.keep = Math.max(r.keep, ordinal);
  const was = r.sat;
  [r.sat, r.req] = [recMeets(world, row, r, id), requestKey(world.threadMsg(world.thread(id)))];
  if (!r.sat || was || !fireRec(world, row, r, id)) return out;
  firedThread(world, row, r, id);
  replyWaitFired(world, row);
  return { ...out, fired: true };
}

/**
 * Manager.Subscribe: exactly one target; the subscriber must be a
 * thread that is not archived; a thread target not itself, there and not archived, and not
 * subscribed to the subscriber already (a loop); a pull request one GitHub knows that can
 * still meet the condition; a plugin source the plugin declares, its args checked and
 * defaulted. The same subscription again is the one there (before a send: as it is; with
 * after_ordinal: armed; else repeat and note updated, a pull request condition met now
 * firing). It fires at once when the target meets the condition now; a one-shot that fired
 * is not kept, nor is a notify subscription whose thread already finished.
 */
export function subscribe(
  world: World,
  req: {
    subscriberThreadId: string;
    targetThreadId: string;
    targetRunId: string;
    targetPullRequest: string;
    targetPlugin: string;
    /** When a one-shot timer fires, and how often a repeating one does, in milliseconds. */
    targetAt?: number;
    targetEvery?: number;
    args: Record<string, string>;
    condition: ThreadSubscriptionCondition;
    repeat: boolean;
    note: string;
    beforeSend?: boolean;
    afterOrdinal?: bigint;
  },
  own: { group?: string; endsOnFinish?: boolean; beforeSend?: boolean; replyWait?: string } = {},
): Result {
  const st = live(world);
  // subscribeTarget: the target's kind and id and the condition with its default.
  const [thread, run, pr, plugin] = [trimSpace(req.targetThreadId), trimSpace(req.targetRunId), trimSpace(req.targetPullRequest), trimSpace(req.targetPlugin)];
  const atMs = req.targetAt ?? 0;
  const everyMs = req.targetEvery ?? 0;
  const timer = req.targetAt !== undefined || everyMs !== 0;
  const beforeSend = own.beforeSend || (req.beforeSend ?? false);
  const afterOrdinal = Number(req.afterOrdinal ?? 0n);
  const condName = rawConditionName(req.condition);
  const targets = [thread, run, pr, plugin].filter((t) => t !== "").length + (timer ? 1 : 0);
  if (targets !== 1) throw new CommandError("invalid", "invalid argument: give exactly one target: a thread, an action run, a pull request, a plugin's wake source or a timer");
  if ((beforeSend || afterOrdinal !== 0) && thread === "") throw new CommandError("invalid", "invalid argument: before_send and after_ordinal are for a thread target");
  if (beforeSend && afterOrdinal !== 0) throw new CommandError("invalid", "invalid argument: give before_send or after_ordinal, not both");
  if (afterOrdinal < 0) throw new CommandError("invalid", `invalid argument: after_ordinal ${String(afterOrdinal)} is not an ordinal`);
  if (plugin === "" && Object.keys(req.args).length > 0) throw new CommandError("invalid", "invalid argument: args are for a plugin's wake source");
  let kind: ThreadSubscriptionTarget;
  let targetId: string;
  let cond: ThreadSubscriptionCondition;
  if (timer) {
    // TimerTarget.
    if (req.targetAt !== undefined && everyMs !== 0) throw new CommandError("invalid", "invalid argument: a timer is at a time or every interval, not both");
    if (everyMs < 0 || (everyMs > 0 && everyMs < 60_000)) throw new CommandError("invalid", `invalid argument: a timer's interval is at least 1m, not ${formatGoDuration(everyMs)}`);
    if (condName !== "" && condName !== "fired" && condName !== "settled") throw new CommandError("invalid", `invalid argument: a timer's only condition is fired, not ${condName}`);
    kind = ThreadSubscriptionTarget.TIMER;
    targetId = everyMs > 0 ? `every:${formatEvery(everyMs)}` : `at:${new Date(atMs).toISOString()}`;
    cond = C.FIRED;
  } else if (pr !== "") {
    kind = ThreadSubscriptionTarget.PULL_REQUEST;
    targetId = prTarget(pr);
    cond = req.condition || C.CHECKS_DONE;
    if (!PR_CONDITIONS.includes(rawConditionName(cond))) {
      throw new CommandError("invalid", `invalid argument: condition ${goQuote(condName)} is not a pull request's (want checks-done, checks-failed, checks-passed, review, comment, review-requested, head-pushed, merged, closed or changed)`);
    }
  } else if (plugin !== "") {
    const i = plugin.indexOf("/");
    const [p, src] = i < 0 ? ["", ""] : [plugin.slice(0, i), plugin.slice(i + 1)];
    if (p === "" || src === "" || src.includes("/")) throw new CommandError("invalid", `invalid argument: ${goQuote(plugin)} is not <plugin>/<source> (code-foundry plugin list <plugin> lists them)`);
    if (condName !== "" && condName !== "fired" && condName !== "settled") throw new CommandError("invalid", `invalid argument: a plugin's wake source's only condition is fired, not ${condName}`);
    [kind, targetId, cond] = [ThreadSubscriptionTarget.PLUGIN, plugin, C.FIRED];
  } else if (run !== "") {
    if (condName !== "" && condName !== "finished" && condName !== "settled") throw new CommandError("invalid", `invalid argument: an action run's only condition is finished, not ${condName}`);
    [kind, targetId, cond] = [ThreadSubscriptionTarget.ACTION_RUN, run, C.FINISHED];
  } else {
    [kind, targetId, cond] = [ThreadSubscriptionTarget.THREAD, thread, req.condition || C.SETTLED];
    if (!["settled", "idle", "attention", "error", "disconnected"].includes(rawConditionName(cond))) {
      throw new CommandError("invalid", `invalid argument: condition ${goQuote(condName)} (want settled, idle, attention, error or disconnected)`);
    }
  }
  const subscriber = trimSpace(req.subscriberThreadId);
  if (subscriber === "") throw new CommandError("invalid", "invalid argument: a subscriber thread is required");
  const note = req.note.split(SPACES).filter(Boolean).join(" ");
  if (Array.from(note).length > 200) throw new CommandError("invalid", `invalid argument: a note is at most 200 characters, not ${String(Array.from(note).length)}`);
  let warning = "";
  let prNow: WakePR | undefined;
  if (kind === ThreadSubscriptionTarget.ACTION_RUN) {
    try {
      world.actions.getRun(targetId);
    } catch {
      throw new CommandError("notfound", `thread not found: action run ${targetId} (runs are remembered until the daemon stops)`);
    }
  } else if (kind === ThreadSubscriptionTarget.PULL_REQUEST) {
    // checkPullRequest: GitHub's answer now, before the store's own checks.
    ({ pr: prNow, warning } = checkPullRequest(world, targetId, cond, rawConditionName(cond)));
  }
  let args: Record<string, string> = {};
  if (kind === ThreadSubscriptionTarget.PLUGIN) {
    // resolvePluginTarget: the subscriber is a thread, then the plugin's ResolveWake.
    if (!world.threads.has(subscriber)) throw new CommandError("notfound", `thread not found: subscriber ${subscriber}`);
    args = world.plugins.resolveWake(subscriber, targetId, req.args);
    warning = pluginWarning(targetId, world.plugins.describeWake(targetId)[1]);
  }
  // A wake group, a --notify subscription's end and a reply-wait (SubscribeOptions.Group, endsOnFinish, replyWait).
  const group = checkGroup(own.group ?? "");
  if (group !== "") {
    if (kind !== ThreadSubscriptionTarget.THREAD || cond !== C.SETTLED) throw new CommandError("invalid", "invalid argument: a wake group takes a thread and the settled condition");
    args = { group };
  }
  if (own.endsOnFinish) {
    if (kind !== ThreadSubscriptionTarget.THREAD || cond !== C.SETTLED || !req.repeat) throw new CommandError("invalid", "invalid argument: a notify subscription takes a thread, the settled condition and repeat");
    args = { ...args, until: "finished" };
  }
  if (own.replyWait) {
    if (kind !== ThreadSubscriptionTarget.THREAD || cond !== C.IDLE || req.repeat || Object.keys(args).length > 0) throw new CommandError("invalid", "invalid argument: a reply-wait takes a thread, the idle condition and no repeat");
    args = { reply: own.replyWait };
  }
  let repeat = req.repeat && kind !== ThreadSubscriptionTarget.ACTION_RUN;
  let targetName = "";
  let targetStatus = "";
  if (kind === ThreadSubscriptionTarget.TIMER) {
    if (req.targetAt !== undefined && atMs <= Date.now()) throw new CommandError("invalid", `invalid argument: timer time ${new Date(atMs).toISOString().replace(/\.\d+Z$/, "Z")} is not in the future`);
    repeat = everyMs > 0;
    [targetName, targetStatus] = describeTimer(targetId, Date.now(), Date.now(), undefined);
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
    if (t.archivedAt && !beforeSend) throw new CommandError("unavailable", `failed precondition: thread ${targetId} is archived, so it will not change; unarchive it first`);
    // A reply-wait fires once and goes with the answer, so two threads may wait on each other's answers.
    const back = all.find((r) => r.subscriberThreadId === targetId && r.target === ThreadSubscriptionTarget.THREAD && r.targetId === subscriber && !isReplyWait(r) && !own.replyWait);
    if (back) throw new CommandError("unavailable", `failed precondition: thread ${targetId} already subscribes to thread ${subscriber} (${back.id ?? ""}); subscribing back would wake them in a loop`);
  }
  const wakes = world.logs.listWakes(subscriber);
  const same = wakes.find((r) => r.target === kind && r.targetId === targetId && r.condition === cond && sameArgs(r.args, args));
  if (same) {
    if (beforeSend) return { subscription: same, existed: true, fired: false, warnings: [] };
    if (afterOrdinal > 0) return arm(world, same, afterOrdinal, note);
    // A notify subscription made again (renotify) leaves the one there as it is.
    if (own.endsOnFinish) return { subscription: same, existed: true, fired: false, warnings: [] };
    // Subscribing again: this answer is fresh, so a pull request condition it meets fires now.
    if (prNow && prAlreadyMet(cond, prNow) && (!same.repeat || prTerminal(cond)) && deliverWake(world, subscriber, prWake(same, prNow, new Date()))) {
      removeRows(world, [same.id ?? ""]);
      return { subscription: same, existed: false, fired: true, warnings: [] };
    }
    if (same.repeat !== repeat || (note && same.note !== note) || untilFinished(same)) {
      const rest = { ...(same.args ?? {}) };
      delete rest.until;
      const updated = { ...same, repeat, note: note || (same.note ?? ""), args: rest } as WakeInit;
      world.logs.setWakes(
        subscriber,
        wakes.map((r) => (r === same ? updated : r)),
      );
      return { subscription: updated, existed: true, fired: false, warnings: [] };
    }
    return { subscription: same, existed: true, fired: false, warnings: [] };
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
    targetStatus: targetStatus || facts.status,
    args,
    note,
  };
  const r: Rec = { sat: false, req: "", unarmed: beforeSend, through: afterOrdinal, armReq: "", keep: 0, extra: [] };
  let fired = false;
  if (kind === ThreadSubscriptionTarget.THREAD) {
    const target = world.threadMsg(world.thread(targetId));
    if (afterOrdinal > 0) r.armReq = requestKey(target);
    [r.sat, r.req] = [recMeets(world, row, r, targetId), requestKey(target)];
    if (r.sat) fired = fireRec(world, row, r, targetId);
  } else if (kind === ThreadSubscriptionTarget.ACTION_RUN) {
    // A run that already finished fires at once (fireLocked with runWake).
    const ended = wakeRunOf(world, targetId);
    if (ended?.finished) fired = deliverWake(world, subscriber, runWake(row, ended.run, new Date()));
  } else if (prNow && prAlreadyMet(cond, prNow)) {
    const p = prNow;
    fired = deliverWake(world, subscriber, prWake(row, p, new Date()));
    // A terminal one the limit dropped is tried again until it gets through.
    if (!fired && prTerminal(cond)) r.final = (at) => prWake(row, p, at);
  }
  if (fired) {
    row.firedCount = 1n;
    row.lastFiredAt = timestampFromDate(new Date());
  }
  if (fired && kind === ThreadSubscriptionTarget.THREAD && ends(world, row, r, targetId)) {
    // A notify subscription whose thread already finished: the wake was its last.
    dropEnded(world, subscriber, targetId);
    const id = newSubscriptionId();
    st.ended.set(id, { ...row, id, args: { ...args, ended: String(Date.now()) } });
    return { subscription: row, existed: false, fired: true, warnings: [] };
  }
  if (fired && (!repeat || prTerminal(cond))) {
    replyWaitFired(world, row);
    return { subscription: row, existed: false, fired: true, warnings: [] };
  }
  world.logs.setWakes(subscriber, [...wakes, row]);
  st.recs.set(row.id ?? "", r);
  if (kind === ThreadSubscriptionTarget.TIMER) scheduleTimer(world, row);
  if (r.final) retryFinal(world, row.id ?? "", r.final);
  if (kind === ThreadSubscriptionTarget.PLUGIN) world.plugins.wakeChanged(row.id ?? "", targetId, args, true);
  const warnings: string[] = [];
  if (kind === ThreadSubscriptionTarget.THREAD && !fired && !beforeSend && afterOrdinal === 0) {
    const w = threadWarning(rawConditionName(cond), targetId, world.thread(targetId).state === ThreadState.DISCONNECTED);
    if (w) warnings.push(w);
  }
  if (warning && !fired) warnings.push(warning);
  return { subscription: row, existed: false, fired, warnings };
}

/** checkGroup (subscriptions_group.go): a wake group's name is a label; "" for none. */
function checkGroup(g: string): string {
  if (g === "") return "";
  const c = trimSpace(g).toLowerCase();
  if (!c || Array.from(c).length > 40 || !/^[a-z0-9\-_./]+$/.test(c)) throw new CommandError("invalid", `invalid argument: group ${goQuote(trimSpace(g))}: letters, digits, -, _, . and / only`);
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

/** The conditions a turn's end fires (waitConditions). */
const WAIT_CONDITIONS = [C.SETTLED, C.IDLE, C.ATTENTION];

/**
 * renotify (subscriptions_until.go): thread by just sent thread id the message of ordinal.
 * When by holds an ended notify record about id and no live subscription to it, it is
 * subscribed again the same way, armed with the ordinal; a live notify one is kept until the
 * turn that handles the message. Whether by holds a subscription, other than a reply-wait,
 * that a turn's end fires.
 */
export function renotify(world: World, by: string, id: string, ordinal: number): boolean {
  if (by === "" || by === id || !states.has(world)) return false;
  const st = live(world);
  const ended = [...st.ended.values()].find((e) => e.subscriberThreadId === by && e.targetId === id);
  let notified = false;
  let liveSub = false;
  for (const row of world.logs.listWakes(by)) {
    if (row.target !== ThreadSubscriptionTarget.THREAD || row.targetId !== id || !WAIT_CONDITIONS.includes(row.condition ?? C.UNSPECIFIED)) continue;
    liveSub = true;
    notified ||= !isReplyWait(row);
    const r = st.recs.get(row.id ?? "");
    if (r && untilFinished(row) && ordinal > 0) r.keep = Math.max(r.keep, ordinal);
  }
  if (!ended || liveSub) return notified;
  if (ordinal <= 0) return false; // "notify not renewed: the send has no message ordinal"
  try {
    subscribe(
      world,
      { subscriberThreadId: by, targetThreadId: id, targetRunId: "", targetPullRequest: "", targetPlugin: "", args: {}, condition: ended.condition ?? C.SETTLED, repeat: true, note: "", afterOrdinal: BigInt(ordinal) },
      { group: ended.args?.group ?? "", endsOnFinish: true },
    );
  } catch {
    return false; // "notify not renewed"
  }
  st.ended.delete(ended.id ?? "");
  return true;
}

/**
 * awaitReply (replies.go): thread by waits for thread to's answer to its message of ordinal:
 * a reply-wait, idle and armed with the ordinal, unless to is by's own worker and by holds a
 * subscription its turn's end fires (notified).
 */
export function awaitReply(world: World, by: string, to: string, relation: "lead" | "worker" | "other", ordinal: number, notified: boolean): void {
  if ((relation === "worker" && notified) || ordinal <= 0) return;
  try {
    subscribe(
      world,
      { subscriberThreadId: by, targetThreadId: to, targetRunId: "", targetPullRequest: "", targetPlugin: "", args: {}, condition: C.IDLE, repeat: false, note: `waiting for its answer to your message #${String(ordinal)}`, afterOrdinal: BigInt(ordinal) },
      { replyWait: relation },
    );
  } catch {
    // "no wake for a wanted reply": logged by the daemon.
  }
}

/** answersAsk: thread id holds an open question to thread by (a reply-wait on it), which a message from by answers. */
export function answersAsk(world: World, id: string, by: string): boolean {
  return world.logs.listWakes(id).some((r) => isReplyWait(r) && r.target === ThreadSubscriptionTarget.THREAD && r.targetId === by);
}

/** answerAsks: thread by's message itemId, delivered into asker, answers asker's open questions to it: their reply-waits go, and their notes say replied. */
export function answerAsks(world: World, asker: string, by: string, itemId: string): void {
  removeRows(
    world,
    world.logs
      .listWakes(asker)
      .filter((r) => isReplyWait(r) && r.target === ThreadSubscriptionTarget.THREAD && r.targetId === by)
      .map((r) => r.id ?? ""),
  );
  const now = timestampFromDate(new Date());
  editAsks(world, asker, by, (x) => ({ ...x, repliedAt: now, replyItemId: itemId, unanswered: "" }));
}

type SentInit = NonNullable<Extract<NonNullable<ItemInitOf["payload"]>, { case: "note" }>["value"]["sent"]>;
type ItemInitOf = ReturnType<World["logs"]["itemsOf"]>[number];

/**
 * editAsks: each note in thread asker's timeline recording a wanted reply from thread to that
 * has not come (openAsks: not replied, and not given up on for good) changed by fn, its text
 * rewritten (sentText).
 */
function editAsks(world: World, asker: string, to: string, fn: (s: SentInit) => SentInit): void {
  if (!world.threads.has(asker)) return;
  for (const it of world.logs.itemsOf(asker)) {
    const s = it.payload?.case === "note" ? it.payload.value.sent : undefined;
    if (!s || s.toThreadId !== to || s.reply !== ReplyMark.WANTED || s.repliedAt || (s.unanswered && s.unanswered !== "turn ended")) continue;
    const next = fn({ ...s });
    world.logs.patch(asker, it.id ?? "", (x) => {
      const value = x.payload?.case === "note" ? x.payload.value : { text: "" };
      const text = sentText(next.toThreadId ?? "", next.toName ?? "", next.relation ?? 0, true, next.repliedAt !== undefined, next.unanswered ?? "");
      return { ...x, updatedAt: timestampFromDate(new Date()), payload: { case: "note", value: { ...value, text, sent: next } } } as ItemInitOf;
    });
  }
}

/** closeAsks: thread asker's open questions to thread to record why no answer came. */
function closeAsks(world: World, asker: string, to: string, why: string): void {
  editAsks(world, asker, to, (x) => ({ ...x, unanswered: why }));
}

/** replyWaitFiredLocked: a reply-wait fired, so the turn that read the message ended without an answer (a worker's last message is its answer). */
function replyWaitFired(world: World, row: WakeInit): void {
  if (!isReplyWait(row) || row.args?.reply === "worker") return;
  closeAsks(world, row.subscriberThreadId ?? "", row.targetId ?? "", "turn ended");
}

/** thread.unsubscribe (Manager.Unsubscribe): by id (a held wake's too), or every subscription of a subscriber to a target. */
export function unsubscribe(world: World, req: { subscriptionId: string; subscriberThreadId: string; targetThreadId: string; targetRunId: string; targetPullRequest: string; targetPlugin: string; targetTimer: boolean }): WakeInit[] {
  const id = trimSpace(req.subscriptionId);
  if (id !== "") {
    const row = allSubscriptions(world).find((s) => s.id === id);
    if (row) {
      dropThreadWakes(world, row.subscriberThreadId ?? "", new Set([id]));
      removeRows(world, [id]);
      return [row];
    }
    const held = dropHeld(world, id);
    if (held) return [held];
    // The resident thread's timers (mock/ember.ts) are subscriptions too.
    if (world.ember.removeTimer(id)) return [{ id, target: ThreadSubscriptionTarget.TIMER, condition: C.FIRED }];
    throw new CommandError("notfound", `thread not found: subscription ${id}`);
  }
  const given = [req.targetThreadId, req.targetRunId, req.targetPullRequest, req.targetPlugin].filter((t) => trimSpace(t) !== "");
  let kind: ThreadSubscriptionTarget;
  let target = "";
  if (req.targetTimer && given.length > 0) throw new CommandError("invalid", "invalid argument: give one target: timers or another");
  if (req.targetTimer) kind = ThreadSubscriptionTarget.TIMER;
  else {
    // subscribeTarget's refusal of any kind is this one word to an unsubscribe.
    const noTarget = () => new CommandError("invalid", "invalid argument: give a subscription id, or a subscriber and a target");
    const plugin = trimSpace(req.targetPlugin).split("/");
    if (given.length !== 1) throw noTarget();
    else if (trimSpace(req.targetThreadId)) [kind, target] = [ThreadSubscriptionTarget.THREAD, trimSpace(req.targetThreadId)];
    else if (trimSpace(req.targetRunId)) [kind, target] = [ThreadSubscriptionTarget.ACTION_RUN, trimSpace(req.targetRunId)];
    else if (trimSpace(req.targetPullRequest)) {
      try {
        [kind, target] = [ThreadSubscriptionTarget.PULL_REQUEST, prTarget(trimSpace(req.targetPullRequest))];
      } catch {
        throw noTarget();
      }
    } else if (plugin.length !== 2 || !plugin[0] || !plugin[1]) throw noTarget();
    else [kind, target] = [ThreadSubscriptionTarget.PLUGIN, trimSpace(req.targetPlugin)];
  }
  const subscriber = trimSpace(req.subscriberThreadId);
  if (subscriber === "") throw new CommandError("invalid", "invalid argument: a subscriber thread is required with a target");
  const wakes = world.logs.listWakes(subscriber);
  const out = wakes.filter((s) => s.target === kind && (s.targetId === target || (kind === ThreadSubscriptionTarget.TIMER && target === "")));
  // No send renews a notify that ended.
  if (kind === ThreadSubscriptionTarget.THREAD && states.has(world)) dropEnded(world, subscriber, target);
  if (out.length === 0) throw new CommandError("notfound", `thread not found: thread ${subscriber} has no subscription to ${target || "a timer"}`);
  dropThreadWakes(world, subscriber, new Set(out.map((r) => r.id ?? "")));
  removeRows(
    world,
    out.map((r) => r.id ?? ""),
  );
  return out;
}

/**
 * thread.subscriptions: one thread's (NotFound for an unknown one), or every
 * thread's, with the held wakes whose subscription is gone; each target described as it is now.
 */
export function listSubscriptions(world: World, subscriber: string): WakeInit[] {
  const id = trimSpace(subscriber);
  if (id !== "" && !world.threads.has(id)) throw new CommandError("notfound", `thread not found: ${id}`);
  const rows = [...(id === "" ? allSubscriptions(world) : world.logs.listWakes(id)), ...(states.has(world) ? heldOnly(world, id) : [])];
  const now = Date.now();
  const made = (s: WakeInit) => states.get(world)?.recs.has(s.id ?? "") === true;
  return rows.map((s) => {
    // A fixture row (mock/wakes.ts) keeps its words; one made here reads as the daemon describes it now.
    if (s.target === ThreadSubscriptionTarget.TIMER && made(s) && timerOf(s.targetId ?? "")) {
      const [targetName, targetStatus] = describeTimer(s.targetId ?? "", now, tsMs(s.createdAt) ?? now, tsMs(s.lastFiredAt));
      return { ...s, targetName, targetStatus };
    }
    if (s.target === ThreadSubscriptionTarget.PULL_REQUEST && made(s)) {
      const p = lookupPullRequest(world, s.targetId ?? "");
      return { ...s, targetName: p ? prTargetName(p) : (s.targetId ?? ""), targetStatus: p ? prStatusWords(p) : "not polled yet" };
    }
    if (s.target === ThreadSubscriptionTarget.ACTION_RUN && made(s)) {
      const r = wakeRunOf(world, s.targetId ?? "");
      return r ? { ...s, targetName: r.run.actionName, targetStatus: r.finished ? `exited ${String(r.run.exitCode)}` : "running" } : { ...s, targetStatus: "gone" };
    }
    if (s.target === ThreadSubscriptionTarget.PLUGIN && made(s)) {
      const [targetName, targetStatus] = world.plugins.describeWake(s.targetId ?? "");
      return { ...s, targetName, targetStatus };
    }
    const facts = s.target === ThreadSubscriptionTarget.THREAD && world.threads.has(s.targetId ?? "") ? targetFacts(world, ThreadSubscriptionTarget.THREAD, s.targetId ?? "") : undefined;
    return facts ? { ...s, targetName: facts.name || (s.targetName ?? ""), targetStatus: facts.status } : s;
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

/** Manager.StopWaiting (stop_waiting.go): its wakes go, its shells stop; the resident thread refuses. */
export function stopWaiting(world: World, id: string, shells: boolean) {
  const s = world.thread(id);
  const t = world.threadMsg(s);
  if (t.kind === ThreadKind.RESIDENT) {
    throw new CommandError("unavailable", `failed precondition: thread ${id} is the resident ${s.resident} thread: its wakes and timers run its board and nothing would bring them back; remove one with thread unsubscribe <id>`);
  }
  // dropWakes: its subscriptions, and the held wakes to it whose subscription is gone.
  const held = states.has(world) ? heldOnly(world, id) : [];
  const removed = [...world.logs.listWakes(id), ...held];
  const stopped = shells ? shellsOf(world, id) : [];
  dropThreadWakes(world, id);
  removeRows(
    world,
    removed.map((r) => r.id ?? ""),
  );
  world.logs.stopWaiting(id, shells);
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
    const line = trimSpace(l);
    if (!line) continue;
    const i = line.indexOf("=");
    const k = trimSpace(i < 0 ? line : line.slice(0, i));
    if (i < 0 || k === "") throw new CommandError("invalid", `${goQuote(line)} is not name=value`);
    if (k in out) throw new CommandError("invalid", `${k} given twice`);
    out[k] = trimSpace(line.slice(i + 1));
  }
  return out;
}

export function subscriptionCommands(world: World): CommandEntry[] {
  return [
    verb("thread.subscribe", {
      when: (ctx) => Boolean(ctx?.activeThreadId),
      run: (ctx, a) => {
        const { target, run, pr, plugin } = subscribeTargetArgs(ctx, a, ["at", "every"].filter((k) => trimSpace(a[k] ?? "") !== "").length);
        let targetAt: number | undefined;
        let targetEvery: number | undefined;
        if (a.at) {
          const raw = trimSpace(a.at);
          let at = /^\d{4}-\d\d-\d\dT/.test(raw) ? new Date(raw) : undefined;
          if (!at || Number.isNaN(at.getTime())) {
            const ms = parseGoDuration(raw);
            if (ms === undefined || ms <= 0) throw new CommandError("invalid", `${goQuote(raw)} is neither an RFC 3339 time (2026-10-20T09:00:00-05:00) nor a duration from now (30m, 2h)`);
            at = new Date(Date.now() + ms);
          }
          targetAt = Math.floor(at.getTime() / 1000) * 1000;
        }
        if (a.every) {
          const ms = parseGoDuration(trimSpace(a.every));
          if (ms === undefined || ms < 60_000) throw new CommandError("invalid", `${goQuote(a.every)} is not a duration of at least 1m (30m, 2h)`);
          targetEvery = Math.floor(ms / 1000) * 1000;
        }
        const args = parseWakeArgs(a.arg ?? "");
        const note = fields(a.note ?? "").join(" ");
        if (Array.from(note).length > 200) throw new CommandError("invalid", "is at most 200 characters");
        checkUntil({ ...a, thread: target, pr });
        if (!plugin && Object.keys(args).length > 0) throw new CommandError("invalid", "args are for a plugin's wake source (--plugin)");
        let cond = CONDITIONS[a.until ?? ""] ?? C.UNSPECIFIED;
        if (plugin || a.at || a.every) cond = C.UNSPECIFIED;
        const res = subscribe(world, {
          subscriberThreadId: a.thread ?? "",
          targetThreadId: target,
          targetRunId: run,
          targetPullRequest: pr,
          targetPlugin: plugin,
          targetAt,
          targetEvery,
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
        world.logs.calls.push(`subscribe ${a.thread ?? ""} ${s.targetId ?? ""}`);
        // Subscribed: lists are never left out.
        return plainResult(msg, { subscription: subscriptionRecord(bare(res.subscription)), fired: res.fired, existed: res.existed, warnings: res.warnings }, { warnings: res.warnings });
      },
    }),
    verb("thread.unsubscribe", {
      // The waiting strip's Stop waiting (canStopWaiting): in a window, not for the resident thread.
      rows: {
        "thread.unsubscribe --all --shells": {
          when: (ctx) => {
            if (!ctx?.activeThreadId) return false;
            if (!ctx.activeView) return true;
            const t = world.threads.get(ctx.activeThreadId);
            return t !== undefined && !t.resident;
          },
        },
      },
      confirmIf: othersAsked((_ctx, a) => stopping(world, a).length > 0),
      confirm: (_ctx, a) => stopWaitingConfirm(stopping(world, a)),
      confirmBind: (_ctx, a, asked) => {
        const now = stopping(world, a);
        return stopWaitingConfirm(now) !== asked ? "-" : shellIds(now);
      },
      run: (ctx, a) => {
        // splitList: comma separated.
        const ids = (a.subscription ?? "")
          .split(",")
          .map((s) => trimSpace(s))
          .filter(Boolean);
        const target = Boolean(a.target || a.run || a.repo || a.number || a.plugin || a.timers === "true");
        if (a.shells === "true" && a.all !== "true") throw new CommandError("invalid", "shells goes with all");
        if (a.all === "true" && (ids.length > 0 || target)) throw new CommandError("invalid", "give all alone, without subscription ids or a target");
        if (a.all === "true") return stopWaitingRun(world, a);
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
              removed.push(subscriptionRecord(bare(s)));
            }
            world.logs.calls.push(`unsubscribe ${id}`);
          }
          return plainResult(lines.join("\n"), { removed, failed: [], stoppedShells: [] });
        }
        const req = { subscriptionId: ids[0] ?? "", subscriberThreadId: "", targetThreadId: "", targetRunId: "", targetPullRequest: "", targetPlugin: "", targetTimer: false };
        if (req.subscriptionId === "") {
          let t: ReturnType<typeof subscribeTargetArgs>;
          try {
            t = subscribeTargetArgs(ctx, a, a.timers === "true" ? 1 : 0);
          } catch (err) {
            if (target) throw err;
            throw new CommandError("invalid", "give a subscription id, a target (target, run, repo and number, plugin or timers), or all");
          }
          if (!a.thread) throw new CommandError("invalid", "give the subscribed thread's id with a target");
          Object.assign(req, { subscriberThreadId: a.thread, targetThreadId: t.target, targetRunId: t.run, targetPullRequest: t.pr, targetPlugin: t.plugin, targetTimer: a.timers === "true" });
        } else if (target) {
          throw new CommandError("invalid", "give a subscription id or a target, not both");
        }
        const removed = unsubscribe(world, req);
        world.logs.calls.push(`unsubscribe ${req.subscriptionId || req.targetThreadId || req.targetRunId || req.targetPullRequest || req.targetPlugin || "timers"}`);
        return plainResult(removed.map((s) => `removed ${subscriptionLine(s)}`).join("\n"), { removed: removed.map((s) => subscriptionRecord(bare(s))), failed: [], stoppedShells: [] });
      },
    }),
    verb("thread.subscriptions", {
      run: async (_ctx, a) => {
        let id = a.thread ?? "";
        if (a.all === "true") id = "";
        else if (id === "") throw new CommandError("invalid", "give a thread, or --all for every thread");
        const subs = listSubscriptions(world, id);
        return plainResult(formatSubscriptions(subs, id), await readFor(world, "thread.subscriptions", { ...(id ? { thread: id } : {}) }));
      },
    }),
  ];
}

/** stopWaitingShells: the shells thread.unsubscribe --all --shells stops, which it asks about; none for any other call. */
function stopping(world: World, a: Record<string, string>): ShellInit[] {
  return a.all === "true" && a.shells === "true" ? shellsOf(world, a.thread ?? "") : [];
}

/** stopWaiting's Run (commands_thread_stop_waiting.go): everything that would wake the thread goes, and with shells its shells stop. */
function stopWaitingRun(world: World, a: Record<string, string>) {
  const id = a.thread ?? "";
  if (!id) throw new CommandError("invalid", "give the thread whose wakes to remove");
  // A yes covers the shells it named. One that ended is fine; none is killed unnamed.
  const shown = a["shown-digest"] ?? "";
  if (shown !== "") {
    const ids = shown.split(",");
    if (stopping(world, a).some((sh) => !ids.includes(sh.taskId ?? ""))) {
      throw new CommandError("unavailable", "the thread's background shells changed since you were asked; nothing was stopped, so ask again");
    }
  }
  const res = stopWaiting(world, id, a.shells === "true");
  const shells = res.stoppedShells.map((sh) => publicJson(BackgroundShellSchema, sh)).map((sh) => ({ ...sh, ports: Array.isArray(sh.ports) ? sh.ports : [] }));
  // UnsubscribeResult: lists never left out.
  return plainResult(stopWaitingMessage(res), { removed: res.removed.map(subscriptionRecord), failed: [], stoppedShells: shells });
}

/** subscribeTargetArgs (commands_thread_subscribe.go): the one target of a subscribe or an unsubscribe; timers counts at, every or timers. */
function subscribeTargetArgs(ctx: UiContext | undefined, a: Record<string, string>, timers: number) {
  const target = trimSpace(a.target ?? "");
  const run = trimSpace(a.run ?? "");
  const pr = wakePR(a, false);
  const plugin = trimSpace(a.plugin ?? "");
  const n = timers + [target, run, pr, plugin].filter((t) => t !== "").length;
  if (n !== 1) {
    let why = "give exactly one target: target (a thread id), run (an action run id), repo and number (a pull request), plugin (<plugin>/<source>; code-foundry plugin list <plugin> lists them), or a timer (at or every)";
    // Until 1.0.0 --thread was the thread to wake on; it is the subscribed one now.
    if (n === 0 && givenArg(ctx, "thread")) why += "; --thread is the subscribed thread (default: yours), the thread to wake on is --target";
    throw new CommandError("invalid", why);
  }
  return { target, run, pr, plugin };
}

/** A subscription as the store returns it from Subscribe and Unsubscribe: only a listing names its subscriber and target (subscriptions.go). */
function bare(s: WakeInit): WakeInit {
  return { ...s, subscriberName: "", targetName: "", targetStatus: "" };
}
