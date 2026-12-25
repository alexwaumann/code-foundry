import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ThreadView } from "@/api/threads";
import type { SettingsSnapshotView } from "@/api/settings";
import {
  alertSettings,
  initialDockAlerts,
  startDockAlerts,
  stepDockAlerts,
  type AlertSettings,
  type DockAlertsDeps,
  type DockAlertsInput,
  type DockAlertsState,
  type DockEffect,
} from "./dockAlerts";
import { applyThreadListEvent, attentionIds, emptyThreads, replaceThreads, useThreadsStore } from "./threads";
import { useSettingsStore } from "./settings";
import { applyNotificationEvent, resetNotifications } from "./notifications";
import { note, noteEvent } from "@/test/notificationFakes";
import { withNeeds } from "@/test/needs";

const on: AlertSettings = { dockBadge: true, bounce: true, sound: false, soundVolume: 50, cooldownMs: 60_000 };
const noBell: DockAlertsInput["notifications"] = { timeSensitive: 0, seq: 0, timeSensitiveArrived: [] };

/** Runs evaluations in order from the initial state; returns each step's effects and the final state. */
function run(steps: (Partial<DockAlertsInput> & { attention: readonly string[] })[]): { effects: DockEffect[][]; state: DockAlertsState } {
  let state = initialDockAlerts;
  const effects: DockEffect[][] = [];
  for (const s of steps) {
    const r = stepDockAlerts(state, { epoch: 1, attended: false, nowMs: 0, settings: on, notifications: noBell, ...s });
    state = r.state;
    effects.push(r.effects);
  }
  return { effects, state };
}

const alerts = (effects: DockEffect[][]) => effects.map((e) => e.filter((x) => x.kind === "alert").length);
const badges = (effects: DockEffect[][]) => effects.map((e) => e.find((x) => x.kind === "badge")?.count ?? null);
const bounce: DockEffect = { kind: "alert", bounce: true, sound: false, volume: 0 };

describe("stepDockAlerts: the bell's time-sensitive notifications", () => {
  const bell = (seq: number, timeSensitive: number, arrived: string[] = []) => ({ notifications: { seq, timeSensitive, timeSensitiveArrived: arrived } });

  it("the badge adds the shown time-sensitive count to the attention threads", () => {
    const { effects } = run([{ attention: ["a"], ...bell(1, 2) }, { attention: ["a"], ...bell(2, 0) }]);
    expect(badges(effects)).toEqual([3, 1]);
  });

  it("the badge is 0 when it is off, notifications included", () => {
    const { effects } = run([{ attention: ["a"], ...bell(1, 2), settings: { ...on, dockBadge: false } }]);
    expect(badges(effects)).toEqual([0]);
  });

  it("a time-sensitive arrival bounces once while unattended; the same event looked at again does not", () => {
    const { effects } = run([{ attention: [], ...bell(1, 0) }, { attention: [], ...bell(2, 1, ["n-1"]), nowMs: 1000 }, { attention: [], ...bell(2, 1, ["n-1"]), nowMs: 2000 }]);
    expect(alerts(effects)).toEqual([0, 1, 0]);
    expect(effects[1]).toEqual([{ kind: "badge", count: 1 }, bounce]);
  });

  it("a normal arrival never bounces (the event names no time-sensitive arrival)", () => {
    const { effects } = run([{ attention: [], ...bell(1, 0) }, { attention: [], ...bell(2, 0, []), nowMs: 1000 }]);
    expect(alerts(effects)).toEqual([0, 0]);
  });

  it("an arrival while attended does not bounce; the badge still moves", () => {
    const { effects } = run([{ attention: [], ...bell(1, 0) }, { attention: [], ...bell(2, 1, ["n-1"]), attended: true }]);
    expect(effects[1]).toEqual([{ kind: "badge", count: 1 }]);
  });

  it("shares the cooldown with threads entering attention", () => {
    const { effects } = run([
      { attention: [], ...bell(1, 0) },
      { attention: ["a"], ...bell(1, 0), nowMs: 10_000 }, // a thread: fires
      { attention: ["a"], ...bell(2, 1, ["n-1"]), nowMs: 20_000 }, // inside the cooldown: dropped
      { attention: ["a"], ...bell(3, 2, ["n-2"]), nowMs: 70_000 }, // after it: fires
    ]);
    expect(alerts(effects)).toEqual([0, 1, 0, 1]);
  });

  it("a threads epoch change does not swallow a time-sensitive arrival in the same evaluation", () => {
    const { effects } = run([{ attention: [], ...bell(1, 0) }, { attention: [], epoch: 2, ...bell(2, 1, ["n-1"]), nowMs: 1000 }]);
    expect(alerts(effects)).toEqual([0, 1]);
  });
});

describe("stepDockAlerts", () => {
  it("the first evaluation takes the baseline: a badge, no alert", () => {
    const { effects } = run([{ attention: ["a", "b"] }]);
    expect(effects).toEqual([[{ kind: "badge", count: 2 }]]);
  });

  it("a thread entering while unattended alerts once", () => {
    const { effects } = run([{ attention: [] }, { attention: ["a"], nowMs: 1000 }, { attention: ["a"], nowMs: 2000 }]);
    expect(effects[1]).toEqual([{ kind: "badge", count: 1 }, bounce]);
    expect(alerts(effects)).toEqual([0, 1, 0]);
  });

  it("a thread entering while attended does not alert; the badge still moves", () => {
    const { effects } = run([{ attention: [] }, { attention: ["a"], attended: true }]);
    expect(effects[1]).toEqual([{ kind: "badge", count: 1 }]);
  });

  it("a new epoch (reconnect, snapshot reload) re-takes the baseline", () => {
    const { effects } = run([{ attention: [] }, { attention: ["a", "b"], epoch: 2 }, { attention: ["a", "b", "c"], epoch: 2, nowMs: 5000 }]);
    expect(alerts(effects)).toEqual([0, 0, 1]);
    expect(badges(effects)).toEqual([0, 2, 3]);
  });

  it("leaving and entering again alerts again", () => {
    const { effects } = run([
      { attention: ["a"] },
      { attention: [], nowMs: 100_000 },
      { attention: ["a"], nowMs: 200_000 },
    ]);
    expect(alerts(effects)).toEqual([0, 0, 1]);
  });

  it("the cooldown drops triggers inside it and allows one at its end", () => {
    const { effects } = run([
      { attention: [] },
      { attention: ["a"], nowMs: 10_000 }, // fires
      { attention: ["a", "b"], nowMs: 30_000 }, // 20 s later: dropped
      { attention: ["a", "b"], nowMs: 50_000 }, // nothing entered: b was not queued
      { attention: ["a", "b", "c"], nowMs: 70_000 }, // exactly 60 s after the alert: fires
      { attention: ["a", "b", "c", "d"], nowMs: 100_000 }, // 30 s after that: dropped
    ]);
    expect(alerts(effects)).toEqual([0, 1, 0, 0, 1, 0]);
    expect(badges(effects)).toEqual([0, 1, 2, null, 3, 4]);
  });

  it("a dropped trigger does not extend the cooldown", () => {
    const { effects } = run([
      { attention: [] },
      { attention: ["a"], nowMs: 0 },
      { attention: ["a", "b"], nowMs: 59_000 },
      { attention: ["a", "b", "c"], nowMs: 60_000 },
    ]);
    expect(alerts(effects)).toEqual([0, 1, 0, 1]);
  });

  it("cooldown 0 alerts on every trigger", () => {
    const settings = { ...on, cooldownMs: 0 };
    const { effects } = run([
      { attention: [], settings },
      { attention: ["a"], nowMs: 1, settings },
      { attention: ["a", "b"], nowMs: 1, settings },
      { attention: ["a", "b", "c"], nowMs: 2, settings },
    ]);
    expect(alerts(effects)).toEqual([0, 1, 1, 1]);
  });

  it("an alert carries both parts with the sound's volume", () => {
    const both = { ...on, sound: true, soundVolume: 15 };
    expect(run([{ attention: [], settings: both }, { attention: ["a"], settings: both }]).effects[1]).toContainEqual({ kind: "alert", bounce: true, sound: true, volume: 15 });
  });

  it("sound alone (bounce off) still alerts and consumes the cooldown", () => {
    const sound = { ...on, bounce: false, sound: true, soundVolume: 80 };
    const { effects, state } = run([
      { attention: [], settings: sound },
      { attention: ["a"], nowMs: 1000, settings: sound },
      { attention: ["a", "b"], nowMs: 2000, settings: sound }, // inside the cooldown: dropped
    ]);
    expect(effects[1]).toContainEqual({ kind: "alert", bounce: false, sound: true, volume: 80 });
    expect(alerts(effects)).toEqual([0, 1, 0]);
    expect(state.lastAlertAtMs).toBe(1000);
  });

  it("a sound at volume 0 counts as off", () => {
    const silent = { ...on, sound: true, soundVolume: 0 };
    expect(run([{ attention: [], settings: silent }, { attention: ["a"], settings: silent }]).effects[1]).toContainEqual({ kind: "alert", bounce: true, sound: false, volume: 0 });
    // Bounce off too: nothing fires and the cooldown is not consumed.
    const quiet = { ...silent, bounce: false };
    const { effects, state } = run([{ attention: [], settings: quiet }, { attention: ["a"], nowMs: 1000, settings: quiet }]);
    expect(alerts(effects)).toEqual([0, 0]);
    expect(state.lastAlertAtMs).toBeNull();
  });

  it("bounce and sound off: nothing fires and the cooldown is not consumed", () => {
    const quiet = { ...on, bounce: false, sound: false };
    const { effects, state } = run([
      { attention: [], settings: quiet },
      { attention: ["a"], nowMs: 1000, settings: quiet },
      { attention: ["a", "b"], nowMs: 2000 }, // turned back on: fires at once
    ]);
    expect(alerts(effects)).toEqual([0, 0, 1]);
    expect(state.lastAlertAtMs).toBe(2000);
  });

  it("the badge off sends 0 once and keeps the alerts", () => {
    const noBadge = { ...on, dockBadge: false };
    const { effects } = run([
      { attention: ["a"] },
      { attention: ["a"], settings: noBadge },
      { attention: ["a", "b"], settings: noBadge },
      { attention: ["a", "b"] },
    ]);
    expect(badges(effects)).toEqual([1, 0, null, 2]);
    expect(alerts(effects)).toEqual([0, 0, 1, 0]);
  });

  it("before settings arrive nothing is sent, but the baseline is kept", () => {
    const { effects } = run([
      { attention: ["a"], settings: null },
      { attention: ["a", "b"], settings: null },
      { attention: ["a", "b"] },
    ]);
    expect(effects).toEqual([[], [], [{ kind: "badge", count: 2 }]]);
  });

  it("the badge count passes through above 99 (the host shows 99+)", () => {
    const many = Array.from({ length: 120 }, (_, i) => `t${String(i)}`);
    expect(badges(run([{ attention: many }]).effects)).toEqual([120]);
  });
});

function thread(id: string, over: Partial<ThreadView> = {}): ThreadView {
  return withNeeds({
    id,
    createdAtMs: 1,
    state: "connected",
    status: "idle",
    statusReason: "",
    archivedAtMs: null,
    snoozedUntilMs: null,
    pinned: false,
    linkedPullRequests: [],
    usage: [],
    agentRuns: [],
    ...over,
  } as unknown as ThreadView);
}

describe("attentionIds (the badge count)", () => {
  it("counts prompts and finished turns, pinned or not, never errors, archived, snoozed or working ones", () => {
    const data = replaceThreads(emptyThreads, [
      thread("prompt", { status: "attention", statusReason: "permission: Bash" }),
      thread("done", { status: "attention", statusReason: "finished" }),
      thread("error", { state: "disconnected", status: "error", statusReason: "interrupted" }),
      thread("pinned", { status: "attention", statusReason: "question: Which?", pinned: true }),
      thread("offline-prompt", { state: "disconnected", status: "attention", statusReason: "finished" }),
      thread("archived", { status: "attention", statusReason: "finished", archivedAtMs: 5 }),
      thread("snoozed", { state: "disconnected", status: "attention", statusReason: "finished", snoozedUntilMs: 9 }),
      thread("woken", { state: "disconnected", status: "attention", statusReason: "snooze ended" }),
      thread("busy", { status: "busy" }),
      thread("idle"),
      thread("starting", { state: "starting", status: "unknown" }),
      thread("waiting", { status: "idle", statusReason: "waiting on 2 child threads" }),
      thread("waiting-wake", { state: "disconnected", status: "idle", statusReason: "waiting" }),
    ]);
    expect(attentionIds(data).sort()).toEqual(["done", "offline-prompt", "pinned", "prompt", "woken"]);
  });

  // Threads another thread created (lib/inSidebar.ts): only the ones the sidebar shows count,
  // that is those whose creator was removed.
  const kid = (id: string, over: Partial<ThreadView>) => thread(id, { createdAtMs: 2, createdBy: "lead", status: "attention", statusReason: "finished", ...over });
  it.each<[string, Partial<ThreadView>, boolean]>([
    ["of a present creator", {}, false],
    ["of a present creator, asking for a permission", { statusReason: "permission: Bash" }, false],
    ["whose creator was removed", { createdBy: "gone" }, true],
    ["whose creator was removed, but archived", { createdBy: "gone", archivedAtMs: 5 }, false],
  ])("a child thread %s: counts %s", (_name, over, counts) => {
    const data = replaceThreads(emptyThreads, [thread("lead", { status: "attention", statusReason: "finished" }), kid("kid", over)]);
    expect(attentionIds(data)).toEqual(counts ? ["lead", "kid"] : ["lead"]);
  });

  // A thread whose transcript Claude Code deleted cannot continue: whatever status it kept, it
  // never counts (the daemon says it needs nothing); a red error row in Active says so instead.
  it.each<[string, Partial<ThreadView>]>([
    ["a finished turn", { statusReason: "finished" }],
    ["a permission", { statusReason: "permission: Bash" }],
    ["a question", { statusReason: "question: Which?" }],
    ["a woken snooze", { statusReason: "snooze ended" }],
    ["a notification", { statusReason: "notification: look" }],
    ["a permission, snoozed (the snooze held)", { statusReason: "permission: Bash", snoozedUntilMs: 9 }],
  ])("a thread whose transcript is gone, with %s, never counts", (_name, over) => {
    const gone = thread("gone", { state: "disconnected", status: "attention", transcriptMissing: true, ...over });
    const data = replaceThreads(emptyThreads, [thread("other", { status: "attention", statusReason: "finished" }), gone]);
    expect(attentionIds(data)).toEqual(["other"]);
    expect(attentionIds(replaceThreads(emptyThreads, [thread("gone", { state: "disconnected", status: "attention", ...over })]))).toEqual(["gone"]);
  });
});

describe("alertSettings", () => {
  const snap = (values: Record<string, string>): SettingsSnapshotView => ({ values, path: "", revision: 1, loadError: "", issues: [], restartPending: [] });
  it.each<[Record<string, string>, AlertSettings]>([
    [
      { "notifications.dock_badge": "true", "notifications.bounce": "true", "notifications.sound": "false", "notifications.sound_volume": "50", "notifications.cooldown_seconds": "60" },
      { dockBadge: true, bounce: true, sound: false, soundVolume: 50, cooldownMs: 60_000 },
    ],
    [
      { "notifications.dock_badge": "false", "notifications.bounce": "false", "notifications.sound": "true", "notifications.sound_volume": "0", "notifications.cooldown_seconds": "0" },
      { dockBadge: false, bounce: false, sound: true, soundVolume: 0, cooldownMs: 0 },
    ],
    // Out of range or not a number (a hand-edited file): clamped, else the default.
    [{ "notifications.sound_volume": "250", "notifications.cooldown_seconds": "60" }, { dockBadge: true, bounce: true, sound: false, soundVolume: 100, cooldownMs: 60_000 }],
    [{ "notifications.sound_volume": "-3", "notifications.cooldown_seconds": "60" }, { dockBadge: true, bounce: true, sound: false, soundVolume: 0, cooldownMs: 60_000 }],
    [{ "notifications.sound_volume": "loud", "notifications.cooldown_seconds": "60" }, { dockBadge: true, bounce: true, sound: false, soundVolume: 50, cooldownMs: 60_000 }],
  ])("%j", (values, want) => {
    expect(alertSettings(snap(values))).toEqual(want);
  });
  it("is null before the first snapshot", () => {
    expect(alertSettings(null)).toBeNull();
  });
});

describe("startDockAlerts", () => {
  let stop: () => void;
  let calls: string[];
  let attended: boolean;
  let now: number;
  const settings = (values: Record<string, string>) => {
    useSettingsStore.setState({ snapshot: { values, path: "", revision: 1, loadError: "", issues: [], restartPending: [] } });
  };
  beforeEach(() => {
    calls = [];
    attended = false;
    now = 0;
    useThreadsStore.setState({ ...emptyThreads, epoch: 0 });
    useSettingsStore.setState({ snapshot: null });
    resetNotifications();
    const deps: DockAlertsDeps = {
      setBadge: (n) => calls.push(`badge ${String(n)}`),
      bounce: () => calls.push("bounce"),
      playSound: (v) => calls.push(`sound ${String(v)}`),
      attended: () => attended,
      now: () => now,
    };
    stop = startDockAlerts(deps);
  });
  afterEach(() => {
    stop();
  });

  const ember = (reason = "") => thread("ember", { resident: "ember", status: reason ? "attention" : "idle", statusReason: reason });
  const update = (t: ThreadView) => {
    useThreadsStore.setState((s) => applyThreadListEvent(s, { kind: "updated", thread: t }));
  };

  it.each([
    ["decisions", []],
    ["grouped", ["badge 1"]],
    ["frequent", ["badge 1", "bounce"]],
  ] as const)("Ember %s treats an unseen answer separately from a decision", (mode, reply) => {
    settings({ "ember.enabled": "true", "ember.interruptions": mode, "notifications.cooldown_seconds": "0" });
    update(ember());
    update(ember("finished"));
    expect(calls).toEqual(["badge 0", ...reply]);
    calls = [];
    update(ember("permission: Bash"));
    update(ember("question: Which branch?"));
    update(ember());
    expect(calls).toEqual([...(mode === "decisions" ? ["badge 1"] : []), "bounce", "badge 0"]);
  });

  it("uses one slot for a team and a passed-up ask, skipping other residents, hidden work and worker finishes", () => {
    settings({ "ember.enabled": "true", "notifications.cooldown_seconds": "0" });
    const member = (reason: string, o: Partial<ThreadView> = {}) => thread("member", { createdBy: "lead", status: "attention", statusReason: reason, ...o });
    update(ember());
    update(thread("scout", { resident: "scout", status: "attention", statusReason: "question: Pick one" }));
    update(thread("elsewhere", { createdBy: "scout", status: "attention", statusReason: "permission: Bash" }));
    update(thread("lead", { createdBy: "ember" }));
    update(member("finished"));
    update(member("permission: Bash", { state: "disconnected" }));
    update(member("question: Which?", { archivedAtMs: 12 }));
    expect(calls).toEqual(["badge 0"]);
    update(member("question: Which?"));
    update(ember("question: From worker"));
    update(member("finished"));
    expect(calls).toEqual(["badge 0", "badge 1", "bounce"]);
    update(ember());
    update(member("budget reached"));
    expect(calls.slice(3)).toEqual(["badge 0", "badge 1", "bounce"]);
  });

  it("edits the badge immediately without replaying old Ember alerts, and keeps ordinary threads independent", () => {
    settings({ "ember.enabled": "true", "ember.interruptions": "decisions" });
    update(ember("finished"));
    settings({ "ember.enabled": "true", "ember.interruptions": "frequent" });
    settings({ "ember.enabled": "false", "ember.interruptions": "frequent" });
    update(ember("permission: Bash"));
    update(thread("mine", { status: "attention", statusReason: "finished" }));
    settings({ "ember.enabled": "true" });
    expect(calls).toEqual(["badge 0", "badge 1", "badge 0", "badge 1", "bounce", "badge 2"]);
  });

  it("badges once settings arrive, re-baselines on the List, then bounces on a transition while unattended", () => {
    settings({ "notifications.cooldown_seconds": "60" });
    expect(calls).toEqual(["badge 0"]);
    // The (re)connect's List: two threads already waiting. A new epoch, so no alert.
    useThreadsStore.setState((s) => ({
      ...replaceThreads(s, [thread("a", { status: "attention", statusReason: "finished" }), thread("b", { status: "attention", statusReason: "finished" }), thread("c", { status: "busy" })]),
      epoch: s.epoch + 1,
    }));
    expect(calls).toEqual(["badge 0", "badge 2"]);
    now = 1000;
    useThreadsStore.setState((s) => applyThreadListEvent(s, { kind: "updated", thread: thread("c", { status: "attention", statusReason: "finished" }) }));
    expect(calls).toEqual(["badge 0", "badge 2", "badge 3", "bounce"]);
  });

  it("the bell's shown time-sensitive notifications join the badge; their arrival bounces, a normal one's does not", () => {
    settings({});
    useThreadsStore.setState((s) => ({ ...replaceThreads(s, [thread("a", { status: "attention", statusReason: "finished" })]), epoch: s.epoch + 1 }));
    // The connect's snapshot: one time-sensitive already there, no arrivals.
    applyNotificationEvent(noteEvent([note("u", { timeSensitive: true }), note("n")]));
    expect(calls).toEqual(["badge 0", "badge 1", "badge 2"]);
    now = 1000;
    applyNotificationEvent(noteEvent([note("u", { timeSensitive: true }), note("n"), note("m")], ["m"]));
    expect(calls).toEqual(["badge 0", "badge 1", "badge 2"]);
    applyNotificationEvent(noteEvent([note("v", { timeSensitive: true }), note("u", { timeSensitive: true }), note("n"), note("m")], ["v"]));
    expect(calls).toEqual(["badge 0", "badge 1", "badge 2", "badge 3", "bounce"]);
    // Snoozed: out of the badge.
    applyNotificationEvent(noteEvent([note("u", { timeSensitive: true }), note("n"), note("m"), note("v", { timeSensitive: true, status: "snoozed" })]));
    expect(calls.at(-1)).toBe("badge 2");
  });

  it("does not bounce while attended, and turning the badge off clears it", () => {
    settings({ "notifications.sound": "true" });
    useThreadsStore.setState((s) => ({ ...replaceThreads(s, [thread("a", { status: "busy" })]), epoch: s.epoch + 1 }));
    attended = true;
    useThreadsStore.setState((s) => applyThreadListEvent(s, { kind: "updated", thread: thread("a", { status: "attention", statusReason: "permission: Bash" }) }));
    expect(calls).toEqual(["badge 0", "badge 1"]);
    settings({ "notifications.sound": "true", "notifications.dock_badge": "false" });
    expect(calls).toEqual(["badge 0", "badge 1", "badge 0"]);
  });

  it("a thread whose transcript is gone neither badges nor bounces when its status turns to attention", () => {
    settings({ "notifications.sound": "true" });
    useThreadsStore.setState((s) => ({ ...replaceThreads(s, [thread("a", { status: "busy", transcriptMissing: true })]), epoch: s.epoch + 1 }));
    useThreadsStore.setState((s) =>
      applyThreadListEvent(s, { kind: "updated", thread: thread("a", { state: "disconnected", status: "attention", statusReason: "finished", transcriptMissing: true }) }),
    );
    expect(calls).toEqual(["badge 0"]);
  });

  it("an alert plays the sound with the bounce when both are on", () => {
    settings({ "notifications.sound": "true" });
    useThreadsStore.setState((s) => ({ ...replaceThreads(s, [thread("a", { status: "busy" })]), epoch: s.epoch + 1 }));
    useThreadsStore.setState((s) => applyThreadListEvent(s, { kind: "updated", thread: thread("a", { status: "attention", statusReason: "finished" }) }));
    expect(calls).toEqual(["badge 0", "badge 1", "bounce", "sound 50"]);
  });

  it("snoozing a waiting thread drops it from the badge; its wake badges and bounces", () => {
    settings({});
    useThreadsStore.setState((s) => ({ ...replaceThreads(s, [thread("a", { status: "attention", statusReason: "finished" })]), epoch: s.epoch + 1 }));
    expect(calls).toEqual(["badge 0", "badge 1"]);
    useThreadsStore.setState((s) => applyThreadListEvent(s, { kind: "updated", thread: thread("a", { state: "disconnected", status: "attention", statusReason: "finished", snoozedUntilMs: 5 }) }));
    expect(calls).toEqual(["badge 0", "badge 1", "badge 0"]);
    now = 120_000;
    useThreadsStore.setState((s) => applyThreadListEvent(s, { kind: "updated", thread: thread("a", { state: "disconnected", status: "attention", statusReason: "snooze ended", statusChangedAtMs: now }) }));
    expect(calls).toEqual(["badge 0", "badge 1", "badge 0", "badge 1", "bounce"]);
  });

  // A review loop's round: the lead's turn ends while its child works, the child settles,
  // the wake's turn runs; only the last turn's end, with nothing left to wait on, badges
  // and bounces.
  it("a turn waiting on its child threads neither badges nor bounces", () => {
    settings({});
    useThreadsStore.setState((s) => ({ ...replaceThreads(s, [thread("lead", { status: "busy" })]), epoch: s.epoch + 1 }));
    now = 1000;
    for (const over of [
      { status: "idle", statusReason: "waiting on 1 child thread" },
      { status: "idle", statusReason: "waiting" },
      { status: "busy", statusReason: "working" },
      { status: "idle", statusReason: "waiting on 1 child thread" },
      { status: "busy", statusReason: "working" },
    ] as const) {
      useThreadsStore.setState((s) => applyThreadListEvent(s, { kind: "updated", thread: thread("lead", over) }));
    }
    expect(calls).toEqual(["badge 0"]);
    useThreadsStore.setState((s) => applyThreadListEvent(s, { kind: "updated", thread: thread("lead", { status: "attention", statusReason: "finished" }) }));
    expect(calls).toEqual(["badge 0", "badge 1", "bounce"]);
  });

  it("plays the sound alone at the volume setting with the bounce off", () => {
    settings({ "notifications.sound": "true", "notifications.bounce": "false", "notifications.sound_volume": "15" });
    useThreadsStore.setState((s) => ({ ...replaceThreads(s, [thread("a", { status: "busy" })]), epoch: s.epoch + 1 }));
    useThreadsStore.setState((s) => applyThreadListEvent(s, { kind: "updated", thread: thread("a", { status: "attention", statusReason: "finished" }) }));
    expect(calls).toEqual(["badge 0", "badge 1", "sound 15"]);
  });

  it("a hidden child never badges or bounces; once its creator is removed it does", () => {
    settings({ "notifications.cooldown_seconds": "0" });
    const kid = (over: Partial<ThreadView>) => thread("kid", { createdBy: "lead", status: "busy", ...over });
    useThreadsStore.setState((s) => ({ ...replaceThreads(s, [thread("lead", { status: "busy" }), kid({})]), epoch: s.epoch + 1 }));
    // The hidden child finishes and asks: nothing.
    useThreadsStore.setState((s) => applyThreadListEvent(s, { kind: "updated", thread: kid({ status: "attention", statusReason: "permission: Bash" }) }));
    expect(calls).toEqual(["badge 0"]);
    // Its creator is removed: the child is the user's now, and it is new to the set.
    useThreadsStore.setState((s) => applyThreadListEvent(s, { kind: "removed", id: "lead" }));
    expect(calls).toEqual(["badge 0", "badge 1", "bounce"]);
  });
});
