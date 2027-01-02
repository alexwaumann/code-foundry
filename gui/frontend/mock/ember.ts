/**
 * Mock Ember, the resident agent: its status and task board, served by EmberService
 * (GetStatus, ListTasks, WatchBoard). Enabled follows the ember.enabled setting (world.ts
 * wires it: turning it on adds the resident thread s-resident-ember and the worker threads
 * below). A task's worker thread is derived from the world's thread when it exists, else from
 * its fixture here; an unknown id reads as removed. Ember's timers (EmberBoard.timers) are
 * none after a reset; thread.unsubscribe <id> cancels one. Controls: POST
 * /__mock/ember?enabled=, GET /__mock/ember (server.ts).
 */
import { createHash } from "node:crypto";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { timestampDate, timestampFromDate } from "@bufbuild/protobuf/wkt";
import {
  EmberTaskState,
  type EmberBoardSchema,
  type EmberStatusSchema,
  type EmberTaskDescendantSchema,
  type EmberTaskSchema,
  type EmberTaskThreadSchema,
  type EmberTimerSchema,
} from "../src/gen/codefoundry/v1/ember_pb";
import { ThreadReportStatus, ThreadState, ThreadStatus, type ThreadSetupSchema } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { MessageDelivery, MessageOrigin, type ThreadItemSchema } from "../src/gen/codefoundry/v1/thread_pb";
import { RELEASE_ITEM, RELEASE_DECISION, seededAgo } from "./emberChat";
import { MockFollowUps } from "./emberFollowUps";
import type { MockEmberVersions } from "./emberVersions";
import { HOME } from "./filesystem";
import { Hub } from "./hub";
import { goQuote } from "./invoke";
import { threadNeeds } from "./needs";

export type EmberBoardInit = MessageInitShape<typeof EmberBoardSchema>;
type EmberStatusInit = MessageInitShape<typeof EmberStatusSchema>;
type EmberTaskInit = MessageInitShape<typeof EmberTaskSchema>;
type EmberTaskThreadInit = MessageInitShape<typeof EmberTaskThreadSchema>;
type EmberTaskDescendantInit = MessageInitShape<typeof EmberTaskDescendantSchema>;
type EmberTimerInit = MessageInitShape<typeof EmberTimerSchema>;
type ThreadSetupInit = MessageInitShape<typeof ThreadSetupSchema>;

/** One of Ember's timers: a timer wake subscription of its thread. */
interface MockTimer {
  id: string;
  nextAt: Date;
  /** "2m" for a repeating timer; "" for a one-shot. */
  every: string;
  note: string;
  createdAt: Date;
}

export const EMBER_THREAD = "s-resident-ember";

/** Ember's directory (ember.Store.Dir): residents/ember under the app's home. */
export const EMBER_DIR = `${HOME}/.code-foundry/residents/ember`;

/** A worker thread as the world has it, for the board (World.emberThread). */
export interface EmberThreadView {
  name: string;
  state: ThreadState;
  status: ThreadStatus;
  statusReason: string;
  createdAt: Date;
  lastActivityAt: Date;
  archived: boolean;
  /** Saved for later (Thread.saved_at set). */
  saved?: boolean;
  /** Its worktree setup (Thread.setup); undefined for none. */
  setup?: ThreadSetupInit;
  /** Thread.needs and needs_answer, as the world has them; a fixture without a thread works them out from its status (needsOfView). */
  needs?: string;
  needsAnswer?: boolean;
}

/** A seeded worker thread: what World.addEmberWorkers creates, and the board's fallback while it does not exist. */
export interface EmberWorkerFixture extends EmberThreadView {
  id: string;
  /** Its creator: Ember's thread when "", else a lead (a team member). */
  createdBy?: string;
  model: string;
  brief: string;
  report: { status: ThreadReportStatus; summary: string; at: Date } | null;
}

export interface MockTask {
  id: string;
  title: string;
  detail: string;
  state: EmberTaskState;
  parentId: string;
  threadId: string;
  outcome: string;
  /** The branch its worker pushed (ember task done --branch); "" for none. */
  branch: string;
  position: number;
  createdAt: Date;
  updatedAt: Date;
  doneAt: Date | null;
}

const ago = (min: number) => new Date(Date.now() - min * 60_000);

/** The seeded worker threads (World.addEmberWorkers adds them when Ember is enabled). */
export function emberWorkers(): EmberWorkerFixture[] {
  // On the day of the chat (mock/emberChat.ts), which closes the flaky one's task two hours ago.
  const ago = seededAgo();
  const today = ago(120);
  return [
    {
      id: "s-ember-notes", name: "Release notes for 0.20", model: "claude-opus-5-5[1m]", brief: "Write docs/release-notes/0.20.md from the PRs merged since v0.19.1",
      state: ThreadState.CONNECTED, status: ThreadStatus.BUSY, statusReason: "working", createdAt: ago(25), lastActivityAt: ago(1), archived: false,
      report: { status: ThreadReportStatus.PROGRESS, summary: "Drafting the notes", at: ago(6) },
    },
    {
      id: "s-ember-wails", name: "Bump wails to v3.1", model: "claude-opus-5-5[1m]", brief: "Bump wails to v3.1 and fix what breaks",
      state: ThreadState.DISCONNECTED, status: ThreadStatus.NEEDS_ATTENTION, statusReason: "finished", createdAt: ago(80), lastActivityAt: ago(40), archived: false,
      report: { status: ThreadReportStatus.BLOCKED, summary: "wails v3.1 needs Go 1.27; the toolchain here is 1.26", at: ago(40) },
    },
    {
      id: "s-ember-flaky", name: "Fix flaky TestSendSpawnFailure", model: "claude-opus-5-5[1m]", brief: "Make TestSendSpawnFailure pass reliably under -race",
      state: ThreadState.DISCONNECTED, status: ThreadStatus.NEEDS_ATTENTION, statusReason: "finished", createdAt: new Date(today.getTime() - 50 * 60_000), lastActivityAt: today, archived: false,
      report: { status: ThreadReportStatus.DONE, summary: "Raised the spawn timeout to 5s under -race; PR #251 merged", at: today },
    },
    // A lead and its team: the lead waits on three workers it created.
    {
      id: "s-ember-lead", name: "Lead: notes API input validation", model: "claude-opus-5-5[1m]", brief: "Validate the notes API's input; split the work across a few threads",
      state: ThreadState.CONNECTED, status: ThreadStatus.IDLE, statusReason: "waiting on 2 child threads", createdAt: ago(20), lastActivityAt: ago(3), archived: false,
      // A lead's report names its workers by id: the board shows their names.
      report: { status: ThreadReportStatus.PROGRESS, summary: "Schema done; handlers in s-ember-team-post and s-ember-team-put", at: ago(3) },
    },
    {
      id: "s-ember-team-schema", createdBy: "s-ember-lead", name: "Notes API: request schema", model: "claude-opus-5-5[1m]", brief: "Define the request schema for POST and PUT /notes",
      state: ThreadState.DISCONNECTED, status: ThreadStatus.NEEDS_ATTENTION, statusReason: "finished", createdAt: ago(18), lastActivityAt: ago(6), archived: false,
      report: { status: ThreadReportStatus.DONE, summary: "Schema in internal/api/notes_schema.go", at: ago(6) },
    },
    {
      id: "s-ember-team-post", createdBy: "s-ember-lead", name: "Notes API: validate POST /notes", model: "claude-opus-5-5[1m]", brief: "Validate POST /notes against the schema",
      state: ThreadState.CONNECTED, status: ThreadStatus.BUSY, statusReason: "working", createdAt: ago(17), lastActivityAt: ago(1), archived: false,
      report: null,
    },
    {
      id: "s-ember-team-put", createdBy: "s-ember-lead", name: "Notes API: validate PUT /notes/:id", model: "claude-opus-5-5[1m]", brief: "Validate PUT /notes/:id against the schema",
      state: ThreadState.CONNECTED, status: ThreadStatus.BUSY, statusReason: "working", createdAt: ago(16), lastActivityAt: ago(2), archived: false,
      report: { status: ThreadReportStatus.PROGRESS, summary: "Rejecting unknown fields", at: ago(2) },
    },
  ];
}

function seedTasks(): MockTask[] {
  const ago = seededAgo();
  const today = ago(120);
  // When the chat closes it (mock/emberChat.ts, ago(121, 12)): the reply right after delivers its card.
  const flakyDone = ago(121, 12);
  const t = (o: Partial<MockTask> & Pick<MockTask, "id" | "title" | "state" | "position">, min: number): MockTask => ({
    detail: "", parentId: "", threadId: "", outcome: "", branch: "", createdAt: ago(min), updatedAt: ago(min), doneAt: null, ...o,
  });
  return [
    t({ id: "t-1a2b3c4d", title: "Add release notes for 0.20", detail: "Write docs/release-notes/0.20.md from the PRs merged since v0.19.1.", state: EmberTaskState.DOING, threadId: "s-ember-notes", position: 1, updatedAt: ago(25) }, 30),
    // A done piece: its outcome and branch show on the card's row for it.
    t({ id: "t-2b3c4d5e", title: "List the PRs merged since v0.19.1", state: EmberTaskState.DONE, parentId: "t-1a2b3c4d", outcome: "42 PRs in docs/release-notes/prs.txt", branch: "cf/release-notes-prs", position: 2, updatedAt: ago(20), doneAt: ago(20) }, 29),
    t({ id: "t-5e6f7a8b", title: "Link each note to its PR", state: EmberTaskState.TODO, parentId: "t-1a2b3c4d", position: 2 }, 28),
    t({ id: "t-9c0d1e2f", title: "Bump wails to v3.1", state: EmberTaskState.BLOCKED, threadId: "s-ember-wails", outcome: "wails v3.1 needs Go 1.27; the toolchain here is 1.26", position: 3, updatedAt: ago(40) }, 90),
    t({ id: "t-3a4b5c6d", title: "Fix the flaky TestSendSpawnFailure", state: EmberTaskState.DONE, threadId: "s-ember-flaky", outcome: "Raised the spawn timeout to 5s under -race; PR #251 merged", branch: "cf/spawn-timeout-race", position: 4, updatedAt: flakyDone, doneAt: flakyDone }, 200),
    t({ id: "t-7e8f9a0b", title: "Rename the agents panel to Runs", state: EmberTaskState.CANCELLED, outcome: "Alex kept the name", position: 5, updatedAt: today }, 240),
    t({ id: "t-4c5d6e7f", title: "Validate notes API input", state: EmberTaskState.DOING, threadId: "s-ember-lead", position: 6, updatedAt: ago(20) }, 20),
  ];
}

export interface MockRequest {
  id: string;
  title: string;
  itemId: string;
  taskIds: string[];
  createdAt: Date;
  updatedAt: Date;
}

export interface RequestMessage {
  itemId: string;
  at: Date;
  text: string;
  attachments?: string[];
  requestId?: string;
  taskId?: string;
  kind?: string;
}

const requestMarker = (text: string) => /^(Continue request|Review request|Review task) \[([^\]\r\n]+)\]\r?\n(?=\s*\S)/.exec(text);

export interface EmberDeps {
  versions: MockEmberVersions;
  items: () => readonly MessageInitShape<typeof ThreadItemSchema>[];
  /** ember.enabled. */
  enabled: () => boolean;
  /** ember.epoch_context_tokens. */
  epochContextTokens: () => number;
  /** The resident thread's id when it exists, else "". */
  residentId: () => string;
  /** A worker thread as the world has it; undefined when it has none. */
  thread: (id: string) => EmberThreadView | undefined;
  /** The threads a thread created, oldest first (thread.new's created-by). */
  children: (id: string) => string[];
  /** The thread that created a thread; "" for none. */
  createdBy: (id: string) => string;
}

/** How many of a team the board lists (the daemon's MaxTeamList). */
const TEAM_LIST = 10;

/**
 * A team member is working (internal/store/ember/team.go working): on a turn while its
 * process runs, starting, or waiting on other threads ("waiting on 2 child threads",
 * "waiting on 1 thread", with " and 1 subagent" and so on; a bare "waiting", or one on its
 * own subagents or shells alone, names none).
 */
function teamWorking(t: EmberThreadView): boolean {
  if (t.state === ThreadState.STARTING) return true;
  if (t.status === ThreadStatus.IDLE) return /^waiting on [1-9]\d* (child )?thread/.test(t.statusReason);
  return t.status === ThreadStatus.BUSY && t.state !== ThreadState.DISCONNECTED && t.state !== ThreadState.CLOSING;
}

/** What a board thread needs the user for (Thread.Needs): the world's, else a fixture's from its status. */
function needsOfView(t: EmberThreadView): { needs: string; needsAnswer: boolean } {
  if (t.needs !== undefined) return { needs: t.needs, needsAnswer: t.needsAnswer ?? false };
  const at = new Date(0);
  return threadNeeds({ status: t.status, statusReason: t.statusReason, transcriptMissing: false, archivedAt: t.archived ? at : null, snoozedUntil: null, savedAt: t.saved === true ? at : null });
}

/** A team member waits on the user (team.go waitsOnUser): what it needs waits for an answer (Thread.Needs) while its process runs. */
function teamAsks(t: EmberThreadView): boolean {
  return needsOfView(t).needsAnswer && t.state !== ThreadState.DISCONNECTED && t.state !== ThreadState.CLOSING;
}

export interface EmberMemoryEntry {
  id: string;
  kind: string;
  text: string;
  project?: string;
  source: string;
  date: string;
}

function factWords(text: string): string[] {
  const words = text.toLowerCase().split(/[\s\p{P}\x60~]+/u).filter(Boolean);
  return words.length ? words : text.trim().split(/\s+/);
}

function memoryDate(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function seedMemory(): EmberMemoryEntry[] {
  return [
    { id: "m-personal", kind: "personal", text: "Keep updates short and lead with the result.", source: "You asked for shorter updates", date: memoryDate(ago(180)) },
    { id: "m-project", kind: "project", text: "Group release notes by feature.", project: "Code Foundry", source: "Release notes discussion", date: memoryDate(ago(1440)) },
    { id: "m-working", kind: "working", text: "Check the notes API on a test workspace before release.", project: "Notes", source: "Saved by Ember", date: memoryDate() },
    { id: "md-history", kind: "historical", text: "We deferred the Wails upgrade until the toolchain update.", source: "MEMORY.md · Notes", date: memoryDate(ago(2880)) },
  ];
}

/** A forget's part (forget.go forgotten): the entry, the id of the one before it, the hash it added. */
export interface Forgotten {
  entry: EmberMemoryEntry;
  after: string;
  added: string;
}

export class MockEmber {
  /** First-run fixture: no chat history, tasks or worker threads. */
  agenda = new MockFollowUps();
  emptyStart = false;
  resetId = "";
  review?: { token: string; snapshot: string; expires: number };
  private tasks: MockTask[] = [];
  private timers: MockTimer[] = [];
  private workers = new Map<string, EmberWorkerFixture>();
  epoch = 2;
  epochStartedAt = ago(180);
  contextTokens = 182_000;
  consolidating = false;
  lastConsolidatedAt: Date | null = null;
  lastConsolidationError = "";
  private readonly hub = new Hub<EmberBoardInit>();

  constructor(private readonly deps: EmberDeps) {}

  /** The seeded state; republished so connected WatchBoard streams converge on it. */
  reset(empty = false, resetId = ""): void {
    this.resetId = resetId;
    delete this.review;
    this.agenda = new MockFollowUps();
    this.emptyStart = empty;
    this.tasks = empty ? [] : seedTasks();
    this.deps.versions.reset();
    this.requests.clear();
    if (!empty) this.requests.set(RELEASE_ITEM, {
      title: "Release notes for 0.20 and Wails upgrade", taskIds: ["t-1a2b3c4d", "t-9c0d1e2f"],
      items: new Map([[RELEASE_DECISION, "decision"]]), updatedAt: ago(30),
    });
    this.timers = [];
    this.workers = new Map(emberWorkers().map((w) => [w.id, w]));
    this.epoch = resetId ? this.epoch + 1 : 2;
    this.epochStartedAt = resetId ? new Date() : ago(180);
    this.contextTokens = resetId ? 0 : 182_000;
    this.consolidating = false;
    this.lastConsolidatedAt = resetId ? null : ago(185);
    this.lastConsolidationError = "";
    this.memory = empty ? [] : seedMemory();
    this.corrections.clear();
    this.changed();
  }

  /** Every WatchBoard stream gets the board again. */
  changed(): void {
    if (this.hub.size > 0) this.hub.publish(this.board());
  }

  /** Ends every WatchBoard stream (a daemon restart). */
  endAll(): void {
    this.hub.endAll();
  }

  /** Whether a thread is a task's worker or below one (its changes change the board). */
  watches(threadId: string): boolean {
    let id = threadId;
    for (let i = 0; id !== "" && i < 9; i++) {
      if (this.tasks.some((t) => t.threadId === id)) return true;
      id = this.deps.createdBy(id);
    }
    return false;
  }

  /** WatchBoard: the board now, then again on every change. The heartbeat is the router's (mock/heartbeat.ts). */
  watch(signal: AbortSignal): AsyncGenerator<EmberBoardInit> {
    return this.hub.subscribe(signal, [this.board()]);
  }

  status(): EmberStatusInit {
    const counts = { todo: 0, doing: 0, blocked: 0, done: 0, cancelled: 0 };
    for (const t of this.tasks) {
      const name = EmberTaskState[t.state].toLowerCase() as keyof typeof counts;
      counts[name]++;
    }
    return {
      enabled: this.deps.enabled(),
      threadId: this.deps.residentId(),
      epoch: this.epoch,
      epochStartedAt: timestampFromDate(this.epochStartedAt),
      contextTokens: BigInt(this.contextTokens),
      epochContextTokens: BigInt(this.deps.epochContextTokens()),
      consolidating: this.consolidating,
      ...(this.lastConsolidatedAt ? { lastConsolidatedAt: timestampFromDate(this.lastConsolidatedAt) } : {}),
      lastConsolidationError: this.lastConsolidationError,
      counts,
    };
  }

  /** Tasks in board order. */
  list(): EmberTaskInit[] {
    return [...this.tasks].sort((a, b) => a.position - b.position).map((t) => this.taskMsg(t));
  }

  board(): EmberBoardInit {
    const history = this.requestHistory();
    const requests = history.requests.map((r) => ({
      ...r, createdAt: timestampFromDate(r.createdAt), updatedAt: timestampFromDate(r.updatedAt),
      followupIds: history.messages.filter((m) => m.requestId === r.id && m.kind === "follow-up").map((m) => m.itemId),
      decisionIds: history.messages.filter((m) => m.requestId === r.id && m.kind === "decision").map((m) => m.itemId),
    }));
    return { resetId: this.resetId, status: this.status(), tasks: this.list(), timers: this.timerMsgs(), requests, ...this.agenda.board() };
  }

  /** Ember's timers, soonest first. */
  private timerMsgs(): EmberTimerInit[] {
    return [...this.timers]
      .sort((a, b) => a.nextAt.getTime() - b.nextAt.getTime())
      .map((t) => ({ id: t.id, nextAt: timestampFromDate(t.nextAt), every: t.every, note: t.note, createdAt: timestampFromDate(t.createdAt) }));
  }

  /** Ember's timers, soonest first (BOARD.md's Scheduled). */
  timerList(): { id: string; nextAt: Date; every: string; note: string }[] {
    return [...this.timers].sort((a, b) => a.nextAt.getTime() - b.nextAt.getTime()).map((t) => ({ id: t.id, nextAt: t.nextAt, every: t.every, note: t.note }));
  }

  /** thread.unsubscribe <id> for one of Ember's timers: false when it is not one. */
  removeTimer(id: string): boolean {
    const before = this.timers.length;
    this.timers = this.timers.filter((t) => t.id !== id);
    if (this.timers.length === before) return false;
    this.changed();
    return true;
  }

  private taskMsg(t: MockTask): EmberTaskInit {
    const picture = this.deps.versions.picture(t.id, t.updatedAt);
    return {
      id: t.id,
      title: t.title,
      detail: t.detail,
      state: t.state,
      parentId: t.parentId,
      threadId: t.threadId,
      outcome: t.outcome,
      branch: t.branch,
      position: t.position,
      createdAt: timestampFromDate(t.createdAt),
      updatedAt: timestampFromDate(t.updatedAt),
      ...(t.doneAt ? { doneAt: timestampFromDate(t.doneAt) } : {}),
      ...(t.threadId ? { thread: this.threadMsg(t) } : {}),
      ...(picture && { picture }),
    };
  }

  /**
   * A task's worker thread as the daemon derives it (store.go derivedTasksLocked): removed when
   * no thread has its id; its team (the threads below it, not archived) for an open task; its
   * report left out while the task is doing and the report, a final one, predates the task's
   * last change (staleReport).
   */
  private threadMsg(t: MockTask): EmberTaskThreadInit {
    const id = t.threadId;
    const live = this.deps.thread(id) ?? this.workers.get(id);
    if (!live) return { id, name: "", removed: true };
    const report = this.taskReport(t);
    return {
      id,
      name: live.name,
      state: live.state,
      status: live.status,
      statusReason: live.statusReason,
      ...(report ? { reportStatus: report.status, reportSummary: report.summary, reportAt: timestampFromDate(report.at) } : {}),
      createdAt: timestampFromDate(live.createdAt),
      lastActivityAt: timestampFromDate(live.lastActivityAt),
      archived: live.archived,
      saved: live.saved ?? false,
      ...(live.setup ? { setup: live.setup } : {}),
      ...(open(t.state) ? this.team(id) : {}),
      ...needsOfView(live),
    };
  }

  /** A task's worker report as the board shows it: none while doing when a final report predates the task's last change. */
  private taskReport(t: MockTask): EmberWorkerFixture["report"] {
    const r = this.reportOf(t.threadId);
    if (!r) return null;
    const final = [ThreadReportStatus.DONE, ThreadReportStatus.FINISHED, ThreadReportStatus.FAILED, ThreadReportStatus.BLOCKED].includes(r.status);
    if (t.state === EmberTaskState.DOING && final && r.at < t.updatedAt) return null;
    return r;
  }

  /** The team below thread root: depth first, siblings oldest first, archived ones left out. */
  private team(root: string): Pick<EmberTaskThreadInit, "descendantsWorking" | "descendantsWaiting" | "descendantsTotal" | "descendants"> {
    const out = { descendantsWorking: 0, descendantsWaiting: 0, descendantsTotal: 0, descendants: [] as EmberTaskDescendantInit[] };
    const seen = new Set([root]);
    const walk = (id: string, depth: number) => {
      if (depth > 8) return;
      for (const kid of this.deps.children(id)) {
        if (seen.has(kid)) continue;
        seen.add(kid);
        const t = this.deps.thread(kid);
        if (t && !t.archived) {
          out.descendantsTotal++;
          if (teamAsks(t)) out.descendantsWaiting++;
          else if (teamWorking(t)) out.descendantsWorking++;
          if (out.descendants.length < TEAM_LIST) {
            const report = this.reportOf(kid);
            out.descendants.push({
              id: kid, name: t.name, state: t.state, status: t.status, statusReason: t.statusReason, lastActivityAt: timestampFromDate(t.lastActivityAt), depth,
              ...(report ? { reportStatus: report.status, reportSummary: report.summary } : {}),
              ...needsOfView(t),
            });
          }
        }
        walk(kid, depth + 1);
      }
    };
    walk(root, 1);
    return out;
  }

  /** A thread's report: its fixture's. */
  private reportOf(id: string): EmberWorkerFixture["report"] {
    return this.workers.get(id)?.report ?? null;
  }

  /** Every task's id (the emberTask id lister). */
  taskIds(): string[] {
    return this.tasks.map((t) => t.id);
  }

  /** The tasks in board order with their workers as the board derives them. */
  derived(): BoardTask[] {
    return this.sorted().map((t) => {
      if (!t.threadId) return { ...t, thread: null };
      const msg = this.threadMsg(t);
      const live = msg.removed ? undefined : (this.deps.thread(t.threadId) ?? this.workers.get(t.threadId));
      const idle = !live || live.archived;
      return {
        ...t,
        thread: {
          id: t.threadId,
          name: live?.name ?? "",
          state: live?.state ?? ThreadState.UNSPECIFIED,
          status: live?.status ?? ThreadStatus.UNSPECIFIED,
          statusReason: live?.statusReason ?? "",
          report: live ? this.taskReport(t) : null,
          lastActivityAt: live?.lastActivityAt ?? null,
          archived: live?.archived ?? false,
          saved: live?.saved ?? false,
          removed: !live,
          working: !idle && (teamWorking(live) || (msg.descendantsWorking ?? 0) > 0),
          waitsOnUser: !idle && (teamAsks(live) || (msg.descendantsWaiting ?? 0) > 0),
        },
      };
    });
  }

  /** The task id now, with its worker; undefined when the board has none. */
  task(id: string): BoardTask | undefined {
    return this.derived().find((t) => t.id === id);
  }

  private sorted(): MockTask[] {
    return [...this.tasks].sort((a, b) => a.position - b.position || a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  private requests = new Map<string, { title: string; taskIds: string[]; items: Map<string, string>; updatedAt: Date }>();

  /** Only delivered user items from the one resident chat can anchor work. */
  requestHistory(): { messages: RequestMessage[]; requests: MockRequest[] } {
    const messages: RequestMessage[] = [];
    const requests = new Map<string, MockRequest>();
    const tasks = this.derived();
    for (const it of this.deps.items()) {
      if (!it.id || !it.createdAt || it.streaming || it.parentToolUseId || it.payload?.case !== "userMessage") continue;
      const u = it.payload.value;
      if (u.origin === MessageOrigin.WAKE || u.sentByThreadId || u.queued || (u.delivery && u.delivery !== MessageDelivery.READ)) continue;
      if (!u.text?.trim() && !u.attachments?.length) continue;
      const at = timestampDate(it.createdAt as Parameters<typeof timestampDate>[0]);
      const m: RequestMessage = { itemId: it.id, at, text: u.text ?? "", ...(u.attachments?.length ? { attachments: u.attachments } : {}) };
      messages.push(m);
      const record = this.requests.get(it.id);
      if (record) {
        m.requestId = it.id;
        m.kind = "origin";
        requests.set(it.id, { id: it.id, title: record.title, itemId: it.id, taskIds: [...record.taskIds], createdAt: at, updatedAt: new Date(Math.max(+at, +record.updatedAt)) });
        continue;
      }
      const marker = requestMarker(m.text);
      if (marker?.[1] === "Review task" && tasks.some((t) => t.id === marker[2])) {
        m.taskId = marker[2];
        m.kind = "decision";
      }
      for (const r of requests.values()) {
        const task = m.taskId ? tasks.find((t) => t.id === m.taskId) : undefined;
        const kind = !marker ? this.requests.get(r.id)?.items.get(it.id)
          : task ? (r.taskIds.includes(task.parentId || task.id) ? "decision" : undefined)
          : marker[2] === r.id && marker[1] !== "Review task" ? (marker[1] === "Review request" ? "decision" : "follow-up") : undefined;
        if (kind) {
          m.requestId = r.id;
          m.kind = kind;
          if (m.at > r.updatedAt) r.updatedAt = m.at;
          break;
        }
      }
    }
    for (const r of requests.values()) {
      for (const task of tasks) {
        if (!r.taskIds.includes(task.parentId || task.id)) continue;
        for (const at of [task.updatedAt, task.thread?.lastActivityAt, task.thread?.report?.at]) if (at && at > r.updatedAt) r.updatedAt = at;
      }
    }
    return { messages, requests: [...requests.values()].sort((a, b) => +b.updatedAt - +a.updatedAt || +b.createdAt - +a.createdAt || a.id.localeCompare(b.id)) };
  }

  recordRequest(a: Record<string, string>): MockRequest {
    const { messages, requests } = this.requestHistory();
    const id = a.id ?? "";
    const origin = messages.find((m) => m.itemId === id);
    if (!origin) throw new EmberError("notfound", `no delivered user message ${id}`);
    const r = this.requests.get(id);
    if (a.title !== undefined) {
      const title = cleanTitle(a.title);
      if (requestMarker(origin.text) || (!r && origin.requestId)) throw new EmberError("precondition", "a follow-up cannot start another request");
      if (r && r.title !== title) throw new EmberError("precondition", `message ${id} already starts ${goQuote(r.title)}`);
      if (!r) this.requests.set(id, { title, taskIds: [], items: new Map(), updatedAt: new Date() });
    } else if (!r) throw new EmberError("notfound", `no request ${id}`);
    else if (!!a.task === !!a.item || (a.decision === "true" && !a.item)) throw new EmberError("invalid", "give one --task or --item (only --item takes --decision)");
    else if (a.task) {
      const task = this.task(a.task);
      if (!task) throw new EmberError("notfound", `no task ${a.task}`);
      const root = task.parentId || task.id;
      const owner = requests.find((x) => x.taskIds.includes(root));
      if (owner && owner.id !== id) throw new EmberError("precondition", `task ${root} belongs to request ${owner.id}`);
      if (!owner) {
        r.taskIds.push(root);
        r.updatedAt = new Date();
      }
    } else {
      const m = messages.find((v) => v.itemId === a.item);
      if (!m) throw new EmberError("notfound", `no delivered user message ${a.item ?? ""}`);
      if (messages.indexOf(m) <= messages.indexOf(origin) || (m.requestId && m.requestId !== id)) throw new EmberError("precondition", "use a later message that belongs to no other request");
      if (requestMarker(m.text)) {
        if (m.requestId !== id) throw new EmberError("precondition", "the message addresses another or unknown request");
      } else {
        const kind = a.decision === "true" || m.kind === "decision" ? "decision" : "follow-up";
        if (m.kind !== kind) {
          r.items.set(m.itemId, kind);
          r.updatedAt = new Date();
        }
      }
    }
    this.changed();
    const result = this.requestHistory().requests.find((x) => x.id === id);
    if (!result) throw new EmberError("notfound", `no request ${id}`);
    return result;
  }

  private checkRequest(n: NewTask): void {
    if (!n.requestId) return;
    const r = this.requestHistory().requests.find((x) => x.id === n.requestId);
    if (!r) throw new EmberError("notfound", `no request ${n.requestId}`);
    if (n.parentId && !r.taskIds.includes(n.parentId)) throw new EmberError("precondition", `link the parent to this request first with ember request link ${r.id} --task ${n.parentId}`);
  }

  /** CheckTask: whether AddTask would take n, but for its thread and id. */
  checkTask(n: NewTask): void {
    cleanNewTask(n);
    if (n.parentId) this.parent(n.parentId);
    this.checkRequest(n);
  }

  /** AddTask: a task at the end of the board. */
  addTask(n: NewTask): string {
    const c = cleanNewTask(n);
    this.checkThread(c.threadId);
    const id = c.id || newTaskId();
    const now = new Date();
    if (this.tasks.some((t) => t.id === id)) throw new EmberError("invalid", `task ${id} exists`);
    const parentId = c.parentId ? this.parent(c.parentId).id : "";
    this.checkRequest(c);
    if (c.requestId && !parentId) this.requests.get(c.requestId)?.taskIds.push(id);
    const position = this.tasks.reduce((p, x) => Math.max(p, x.position + 1), 0);
    this.tasks.push({ id, title: c.title, detail: c.detail, state: c.state, parentId, threadId: c.threadId, outcome: "", branch: "", position, createdAt: now, updatedAt: now, doneAt: c.state === EmberTaskState.DONE ? now : null });
    if (c.state === EmberTaskState.DONE) this.deps.versions.capture(id, true);
    this.rollup(parentId, now);
    this.changed();
    return id;
  }

  /** UpdateTask: each given field replaces the task's. */
  updateTask(id: string, u: TaskUpdate): string {
    if (u.threadId !== undefined) this.checkThread(u.threadId);
    const t = this.tasks.find((x) => x.id === id);
    if (!t) throw new EmberError("notfound", `no task ${id}`);
    if (u.receipt && (t.state !== EmberTaskState.DONE || u.receipt !== `${id}@${String(t.updatedAt.getTime())}`)) {
      throw new EmberError("changed", "the reviewed result is no longer current");
    }
    const next = { ...t };
    if (u.title !== undefined) next.title = cleanTitle(u.title);
    if (u.detail !== undefined) next.detail = cleanText("detail", u.detail, MAX_DETAIL);
    if (u.outcome !== undefined) next.outcome = cleanText("outcome", u.outcome, MAX_OUTCOME);
    if (u.branch !== undefined) next.branch = cleanBranch(u.branch);
    if (u.threadId !== undefined) {
      if (u.threadId !== t.threadId && u.branch === undefined) next.branch = "";
      next.threadId = u.threadId;
    }
    const now = new Date(Math.max(Date.now(), t.updatedAt.getTime() + 1));
    if (u.state !== undefined) {
      if (u.state === EmberTaskState.DONE && t.state !== EmberTaskState.DONE) next.doneAt = now;
      else if (u.state !== EmberTaskState.DONE) next.doneAt = null;
      next.state = u.state;
    }
    next.updatedAt = now;
    Object.assign(t, next);
    if (t.state === EmberTaskState.DONE) this.deps.versions.capture(id, u.state !== undefined);
    this.rollup(t.parentId, now);
    this.changed();
    return t.id;
  }

  /** Remember: "- <date>: <fact>" under MEMORY.md's Notes; returns the line. */
  remember(fact: string): string {
    const f = fact.split(/\s+/).filter(Boolean).join(" ").replace(/^(?:- )?\d{4}-\d{2}-\d{2}\s*[:·]\s*/, "");
    if (f === "") throw new EmberError("invalid", "an empty fact");
    const n = new TextEncoder().encode(f).length;
    if (n > MAX_FACT) throw new EmberError("invalid", `the fact has ${String(n)} bytes (at most ${String(MAX_FACT)})`);
    const date = memoryDate();
    if (this.reTaught(f)) this.saveMemory({ kind: "historical", text: f }, "MEMORY.md · Notes");
    else this.memory.push({ id: `md-${crypto.randomUUID()}`, kind: "historical", text: f, source: "MEMORY.md · Notes", date });
    this.wroteMemory.publish(null);
    return `- ${date}: ${f}`;
  }

  memory: EmberMemoryEntry[] = [];
  /** Each write of it but a reset's, which the board tells of (ember.MemoryChanged). */
  readonly wroteMemory = new Hub<null>();
  // No model in the mock. Keep only the fingerprints needed to recognize
  // a deliberate re-teaching through the legacy remember command.
  private readonly salt = crypto.randomUUID();
  private readonly corrections = new Map<number, Set<string>>();

  private digest(words: string[]): string {
    return createHash("sha256").update(this.salt + "\n" + words.join(" ")).digest("hex");
  }

  /** Screens text from the summaries to come; returns the hash it added, "" for one there already. */
  private exclude(text: string): string {
    const words = factWords(text);
    const hashes = this.corrections.get(words.length) ?? new Set<string>();
    const h = this.digest(words);
    if (hashes.has(h)) return "";
    hashes.add(h);
    this.corrections.set(words.length, hashes);
    return h;
  }

  private reTaught(text: string): boolean {
    const words = factWords(text);
    for (const [n, hashes] of this.corrections) {
      for (let i = 0; i <= words.length - n; i++) {
        if (hashes.has(this.digest(words.slice(i, i + n)))) return true;
      }
    }
    return false;
  }

  /** An edited legacy note becomes a saved entry, with its original provenance. */
  saveMemory(args: Record<string, string>, by: string): EmberMemoryEntry {
    const old = args.id ? this.entry(args.id) : undefined;
    const clean = (key: string, value: string, limit: number) => cleanText(key, value, limit).replace(/\s+/g, " ");
    const text = clean("text", args.text ?? "", 4000);
    const project = clean("project", args.project ?? "", 250);
    let source = old?.source ?? (clean("source", args.source ?? "", 1000) || by);
    if (!text) throw new EmberError("invalid", "a memory needs text");
    if (old && old.text !== text && !source.startsWith("Ember chat · ") &&
        (" " + factWords(source).join(" ") + " ").includes(" " + factWords(old.text).join(" ") + " ")) source = "Edited in Ember";
    const e = {
      id: old?.id.startsWith("m-") ? old.id : `m-${crypto.randomUUID()}`,
      kind: args.kind ?? "", text, ...(project ? { project } : {}), source, date: old?.date ?? memoryDate(),
    };
    const next = old ? this.memory.map((v) => (v === old ? e : v)) : [...this.memory, e];
    const prompt = next.filter((v) => v.id.startsWith("m-")).map((v) => `- [${[v.kind, v.project, v.date].filter(Boolean).join(" · ")}] ${v.text}\n`).join("");
    if (bytes(prompt) > 32 * 1024) throw new EmberError("precondition", "saved Ember memory is full (32 KiB)");
    if (old && old.text !== text) this.exclude(old.text);
    this.memory = next;
    this.wroteMemory.publish(null);
    return e;
  }

  private entry(id: string): EmberMemoryEntry {
    const entry = this.memory.find((v) => v.id === id);
    if (!entry) throw new EmberError("notfound", `no Ember memory ${id}`);
    return entry;
  }

  /** ForgetMemory: the entry that went, and what its undo needs (RestoreMemory). */
  forgetMemory(id: string): Forgotten {
    const entry = this.entry(id);
    const at = this.memory.indexOf(entry);
    const added = this.exclude(entry.text);
    this.memory = this.memory.filter((v) => v !== entry);
    this.wroteMemory.publish(null);
    return { entry, after: at > 0 ? this.memory[at - 1]?.id ?? "" : "", added };
  }

  /**
   * RestoreMemory (forget.go): the line back where it was and the screening without what its
   * forget added, only while it stands as the forget left it. "done" where it is back already.
   */
  restoreMemory(f: Forgotten): "done" | { changed: string } {
    const there = this.memory.find((v) => v.id === f.entry.id);
    if (there) return JSON.stringify(there) === JSON.stringify(f.entry) ? "done" : { changed: "a memory with its id is there again, changed" };
    const words = factWords(f.entry.text);
    if (f.added && !this.corrections.get(words.length)?.has(f.added)) return { changed: "what Ember screens from its summaries changed since, or its memory was reset" };
    const i = f.after ? this.memory.findIndex((v) => v.id === f.after) + 1 : 0;
    this.memory = i > 0 || !f.after ? [...this.memory.slice(0, i), f.entry, ...this.memory.slice(i)] : [...this.memory, f.entry];
    if (f.added) this.corrections.get(words.length)?.delete(f.added);
    this.wroteMemory.publish(null);
    return "done";
  }

  /**
   * Reseed: a new epoch now. Ember must be on, not consolidating, with a thread; the mock's
   * consolidation always succeeds and the new session starts with no context.
   */
  reseed(): void {
    if (!this.deps.enabled()) throw new EmberError("precondition", "Ember is off (code-foundry settings set ember.enabled true turns it on)");
    if (this.consolidating) throw new EmberError("passing", "a new epoch is being prepared already");
    if (!this.deps.residentId()) throw new EmberError("passing", "Ember has no thread yet");
    const now = new Date();
    this.epoch++;
    this.epochStartedAt = now;
    this.lastConsolidatedAt = now;
    this.lastConsolidationError = "";
    this.contextTokens = 0;
    this.changed();
  }

  /** parentLocked: task id as a new subtask's parent, top-level. */
  private parent(id: string): MockTask {
    const p = this.tasks.find((t) => t.id === id);
    if (!p) throw new EmberError("notfound", `no task ${id}`);
    if (p.parentId) throw new EmberError("invalid", `task ${p.id} is part of ${p.parentId}; a subtask's parent must be a top-level task`);
    return p;
  }

  /** checkThread: a worker id that names no thread is refused ("" is none). */
  private checkThread(id: string): void {
    if (id && !this.deps.thread(id)) throw new EmberError("invalid", `no thread ${id}`);
  }

  /** rollupLocked: an open parent's state follows its subtasks' (Rolled). */
  private rollup(id: string, now: Date): void {
    if (!id) return;
    const p = this.tasks.find((t) => t.id === id);
    if (!p) return;
    const st = rolled(p.state, this.tasks.filter((c) => c.parentId === id).map((c) => c.state));
    if (st === null || st === p.state) return;
    p.state = st;
    p.updatedAt = now;
  }

  /** GET /__mock/ember: the board as JSON (dates as RFC 3339, enums by name). */
  json(): Record<string, unknown> {
    const s = this.status();
    return {
      status: {
        enabled: s.enabled, threadId: s.threadId, epoch: this.epoch, epochStartedAt: this.epochStartedAt.toISOString(), contextTokens: this.contextTokens,
        epochContextTokens: this.deps.epochContextTokens(), consolidating: this.consolidating, lastConsolidatedAt: this.lastConsolidatedAt?.toISOString() ?? null,
        lastConsolidationError: this.lastConsolidationError, counts: s.counts,
      },
      timers: [...this.timers].sort((a, b) => a.nextAt.getTime() - b.nextAt.getTime()).map((t) => ({ id: t.id, nextAt: t.nextAt.toISOString(), every: t.every, note: t.note })),
      tasks: [...this.tasks].sort((a, b) => a.position - b.position).map((t) => {
        const th = t.threadId ? this.threadMsg(t) : undefined;
        return {
          id: t.id, title: t.title, detail: t.detail, state: EmberTaskState[t.state].toLowerCase(), parentId: t.parentId, threadId: t.threadId, outcome: t.outcome, branch: t.branch, position: t.position,
          createdAt: t.createdAt.toISOString(), updatedAt: t.updatedAt.toISOString(), doneAt: t.doneAt?.toISOString() ?? null,
          thread: th && {
            id: th.id, name: th.name, state: ThreadState[th.state ?? 0], status: ThreadStatus[th.status ?? 0], statusReason: th.statusReason ?? "",
            reportStatus: ThreadReportStatus[th.reportStatus ?? 0], reportSummary: th.reportSummary ?? "", archived: th.archived ?? false, removed: th.removed ?? false,
          },
        };
      }),
    };
  }
}

/** A task's worker as the ember.* commands read it (ember.TaskThread). */
export interface BoardThread {
  id: string;
  name: string;
  state: ThreadState;
  status: ThreadStatus;
  statusReason: string;
  report: EmberWorkerFixture["report"];
  lastActivityAt: Date | null;
  archived: boolean;
  saved: boolean;
  removed: boolean;
  /** TaskThread.Working: it or its team works. */
  working: boolean;
  /** TaskThread.WaitsOnUser: it or its team waits on the user. */
  waitsOnUser: boolean;
}

/** A task with its worker, as a snapshot's task. */
export type BoardTask = MockTask & { thread: BoardThread | null };

/** ember.Unclosed: "report" or "pieces" when t waits on Ember alone, else "". */
export function unclosed(t: BoardTask, all: BoardTask[]): "" | "report" | "pieces" {
  if (!open(t.state)) return "";
  const pieces = all.filter((c) => c.parentId === t.id);
  if (pieces.length > 0) return pieces.some((c) => open(c.state)) ? "" : "pieces";
  const w = t.thread;
  if (t.state !== EmberTaskState.DOING || !w || w.removed || !w.report) return "";
  if (![ThreadReportStatus.DONE, ThreadReportStatus.FINISHED, ThreadReportStatus.FAILED, ThreadReportStatus.BLOCKED].includes(w.report.status)) return "";
  return w.working || w.waitsOnUser ? "" : "report";
}

/** NewTask. */
export interface NewTask {
  requestId?: string;
  id?: string;
  title: string;
  detail?: string;
  parentId?: string;
  threadId?: string;
  state?: EmberTaskState;
}

/** TaskUpdate: each defined field replaces the task's. */
export interface TaskUpdate {
  receipt?: string;
  title?: string;
  detail?: string;
  threadId?: string;
  outcome?: string;
  branch?: string;
  state?: EmberTaskState;
}

/** An Ember store error: its message is the daemon's, with the sentinel's words in front. */
export class EmberError extends Error {
  constructor(
    /** passing: a refusal that may pass once what it waits on is over (refuse.Passing); changed: made over what moved on since (refuse.Changed). */
    readonly kind: "invalid" | "notfound" | "precondition" | "passing" | "changed",
    readonly words: string,
  ) {
    super(`${kind === "invalid" ? "invalid argument" : kind === "notfound" ? "not found" : "failed precondition"}: ${words}`);
  }
}

const MAX_TITLE = 200;
const MAX_DETAIL = 4000;
const MAX_OUTCOME = 2000;
const MAX_BRANCH = 250;
const MAX_FACT = 1000;

const bytes = (s: string) => new TextEncoder().encode(s).length;

/** Whether a task in state s still needs something. */
export function open(s: EmberTaskState): boolean {
  return s === EmberTaskState.TODO || s === EmberTaskState.DOING || s === EmberTaskState.BLOCKED;
}

function cleanTitle(v: string): string {
  const s = v.trim();
  if (s === "") throw new EmberError("invalid", "a task needs a title");
  if (/[\r\n]/.test(s)) throw new EmberError("invalid", "a task title is one line");
  if (bytes(s) > MAX_TITLE) throw new EmberError("invalid", `the title has ${String(bytes(s))} bytes (at most ${String(MAX_TITLE)})`);
  return s;
}

function cleanText(what: string, v: string, n: number): string {
  const s = v.trim();
  if (s.includes("\0")) throw new EmberError("invalid", `the ${what} is not valid text`);
  if (bytes(s) > n) throw new EmberError("invalid", `the ${what} has ${String(bytes(s))} bytes (at most ${String(n)})`);
  return s;
}

function cleanBranch(v: string): string {
  const s = v.trim().replace(/^origin\//, "");
  if (/\s/.test(s) || s.includes("\0")) throw new EmberError("invalid", `${goQuote(s)} is not a branch name`);
  if (bytes(s) > MAX_BRANCH) throw new EmberError("invalid", `the branch has ${String(bytes(s))} bytes (at most ${String(MAX_BRANCH)})`);
  return s;
}

function cleanNewTask(n: NewTask): Required<NewTask> {
  return {
    id: n.id ?? "",
    requestId: n.requestId ?? "",
    title: cleanTitle(n.title),
    detail: cleanText("detail", n.detail ?? "", MAX_DETAIL),
    parentId: n.parentId ?? "",
    threadId: n.threadId ?? "",
    state: n.state || EmberTaskState.TODO,
  };
}

/** NewTaskID: "t-" and 8 random hex digits. */
export function newTaskId(): string {
  const b = new Uint8Array(4);
  crypto.getRandomValues(b);
  return `t-${Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")}`;
}

/** Rolled: an open parent's state from its subtasks'; null leaves it as it is. */
function rolled(parent: EmberTaskState, subs: EmberTaskState[]): EmberTaskState | null {
  if (!open(parent) || subs.length === 0) return null;
  let openN = 0;
  let blocked = 0;
  let active = 0;
  let done = 0;
  for (const c of subs) {
    if (c === EmberTaskState.TODO) openN++;
    else if (c === EmberTaskState.DOING) {
      openN++;
      active++;
    } else if (c === EmberTaskState.BLOCKED) {
      openN++;
      active++;
      blocked++;
    } else if (c === EmberTaskState.DONE) done++;
  }
  if (openN === 0) return null;
  if (blocked === openN) return EmberTaskState.BLOCKED;
  if (active > 0 || done > 0) return EmberTaskState.DOING;
  return EmberTaskState.TODO;
}
