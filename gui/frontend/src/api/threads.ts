import { Code, ConnectError } from "@connectrpc/connect";
import {
  AgentRunStatus,
  LinkedPullRequestRole,
  PermissionMode,
  ThreadKind,
  ThreadReportStatus,
  ThreadSetupPhase,
  ThreadSetupStepKind,
  ThreadSetupStepStatus,
  ThreadState,
  ThreadStatus,
  type AgentRun,
  type Thread,
  type ThreadListEvent,
  type ThreadSetup,
  type ThreadSetupStep,
  type UsageBucket,
} from "@/gen/codefoundry/v1/thread_lifecycle_pb";
import { ThreadService } from "@/gen/codefoundry/v1/thread_pb";
import { daemon, type DaemonConnection } from "./endpoint";
import { toSnoozeEventView, type ThreadSnoozeEventView } from "./snoozeEvents";
import { ms } from "./timestamp";

/**
 * Where the thread's Claude process is. The daemon manages it (starts it on a message,
 * stops it at cache expiry) and it is internal to the GUI: nothing on screen says it.
 * Read it only where behaviour needs it, through lib/thread (threadBadge, threadGroup,
 * restartCutsOff).
 */
export type ThreadStateView = "starting" | "connected" | "closing" | "disconnected" | "unknown";
/**
 * What Claude is doing. Persisted by the daemon: a stopped thread keeps the status it
 * ended with ("attention" with its reason survives a restart). "error" is set on a
 * thread whose process ended mid-turn (statusReason "interrupted", or "crashed" when it died
 * on its own) or did not start.
 */
export type ThreadStatusView = "busy" | "idle" | "attention" | "error" | "unknown";
/** claude --permission-mode, as thread.new's `permission` arg spells it; "" = Claude's default. */
export type PermissionModeView = "supervised" | "accept-edits" | "auto" | "";

/** One of a thread's own background shells while it runs (Thread.background_shells). */
export interface BackgroundShellView {
  /** Claude's task id; thread.shell.stop takes it. */
  taskId: string;
  description: string;
  command: string;
  startedAtMs: number | null;
  /** The TCP ports it listens on, distinct; [] for none. */
  ports: number[];
}

/** Where a thread.move takes a thread (Thread.pending_move). */
export interface ThreadMoveView {
  /** The project it goes to (with a workspace, the primary member); "" for a workspace's folder. */
  projectId: string;
  /** The workspace it goes to; "" for a project. */
  workspaceId: string;
  /** The checkout it will run in, and a worktree's branch; "" until the placement is made. */
  worktreePath: string;
  branch: string;
}

/** Where a thread's setup stands (ThreadSetup.phase). */
export type ThreadSetupPhaseView = "running" | "done" | "failed" | "cancelled";
/** What a setup step does: name the branch, fetch one project's start point, make one project's worktree, start Claude. */
export type ThreadSetupStepKindView = "name" | "fetch" | "worktree" | "start";
/** How a setup step stands. "warning": it failed and the setup goes on without it (a fetch). */
export type ThreadSetupStepStatusView = "pending" | "running" | "done" | "warning" | "failed";

/** One step of a thread's setup (ThreadSetupStep). */
export interface ThreadSetupStepView {
  kind: ThreadSetupStepKindView;
  /** The project a fetch or worktree step is for; "" for name and start. */
  projectId: string;
  projectName: string;
  /** fetch: what is fetched ("origin/main"), a guess until it starts. worktree: its start point, once made. */
  ref: string;
  /** name and worktree: the branch, once named. */
  branch: string;
  status: ThreadSetupStepStatusView;
  startedAtMs: number | null;
  endedAtMs: number | null;
  /** With "failed", and with a fetch's "warning": git's own text. */
  error: string;
  /** With "warning": what went wrong in a line ("Could not reach origin"). */
  warning: string;
  /** With a fetch's "warning": the commit time of ref's tip on disk, which the branch starts from instead; null when there is no such ref. */
  refAtMs: number | null;
  /** name: the branch was there to check out, so nothing was named. */
  existing: boolean;
}

/**
 * What Create is doing or did to set the thread up (Thread.setup): every step is listed from the start,
 * and one with nothing to do leaves the list. A retry sets steps back to pending and restarts the times,
 * so read it fresh each time. The rules that read it are lib/threadSetup.
 */
export interface ThreadSetupView {
  phase: ThreadSetupPhaseView;
  startedAtMs: number | null;
  endedAtMs: number | null;
  steps: ThreadSetupStepView[];
  /** With "failed": why, in full. */
  error: string;
  /** Create's caller did not wait for it: only such a setup takes messages and can be cancelled. */
  background: boolean;
}

/**
 * What a thread needs the user for, as the daemon decides it once for every place that counts it
 * (internal/store/thread/needs.go): a permission, a question or a request of the app's own wait
 * for an answer (ThreadView.needsAnswer); a finished turn, an API error at the prompt, a woken
 * snooze, a budget stop and anything else are something to look at.
 */
export type ThreadNeedView = "permission" | "question" | "request" | "done" | "failed" | "woke" | "budget" | "other";

const NEEDS: ReadonlySet<string> = new Set<ThreadNeedView>(["permission", "question", "request", "done", "failed", "woke", "budget", "other"]);

/** A need's word from the daemon; one this window does not know (a newer daemon's) is something to look at. */
function needOf(word: string): ThreadNeedView | null {
  if (word === "") return null;
  return NEEDS.has(word) ? (word as ThreadNeedView) : "other";
}

/** View model for a thread (Claude Code session plus its worktree and status). Generated types stay inside src/api. */
export interface ThreadView {
  id: string;
  claudeSessionId: string;
  projectId: string;
  worktreePath: string;
  name: string;
  autoNamed: boolean;
  /** name is provisional: the daemon took it from the first prompt; the utility model's title replaces it. Shown muted and italic. */
  nameProvisional: boolean;
  /** A naming call the user asked for (thread.rename --auto) is in flight: the name shows muted and italic, as a provisional one, until it lands. Not persisted. */
  naming: boolean;
  model: string;
  effort: string;
  state: ThreadStateView;
  status: ThreadStatusView;
  /**
   * The reason for status, e.g. "finished", "at prompt", "permission: Bash git push",
   * "question: Which one?", or "interrupted" / "crashed" for "error". Classify it with statusKind / statusDetail (lib/thread), not by hand.
   */
  statusReason: string;
  /** When status or statusReason last changed, epoch ms; null if never known. */
  statusChangedAtMs: number | null;
  /**
   * What it needs the user for (ThreadNeedView); absent when nothing, also when its transcript is
   * gone, it is archived, or it is snoozed or saved and asks nothing. Every count of the threads
   * that need the user reads this, never the status: Needs you takes those with needsAnswer, the
   * Dock badge every one. A thread another thread made has its own: the sidebar's rule
   * (lib/inSidebar.ts) says whether the user is the one to see it.
   */
  needs?: ThreadNeedView;
  /** needs waits for the user's answer: a permission, a question or a request. Absent otherwise. */
  needsAnswer?: true;
  createdAtMs: number | null;
  lastActivityAtMs: number | null;
  parentId: string;
  permissionMode: PermissionModeView;
  /** Ref the thread's worktree branch was created from ("" unless createdWorktree). */
  baseRef: string;
  /**
   * Worktree mode: every git project of the set works in a worktree made for `branch`
   * (thread.new made them, or shares them with another thread). False: each project's own
   * checkout.
   */
  createdWorktree: boolean;
  /**
   * The branch a worktree-mode thread was created for, a record; "" in checkout mode. What
   * a checkout has checked out now is the projects store's worktree at its path.
   */
  branch: string;
  /**
   * Every member's checkout, the thread's own, in project id order (the primary's path is
   * worktreePath); path "" for a member with none recorded yet, which its next start records.
   */
  checkoutPaths: { projectId: string; path: string }[];
  /**
   * The project set, sorted by id, projectId (the primary) included; one entry for a
   * single-project thread, none without a project.
   */
  projectIds: string[];
  /**
   * The workspace the thread references (its instructions and skills); "" for none.
   * Independent of projectIds. A thread whose primary is the workspace's folder has an
   * empty projectId.
   */
  workspaceId: string;
  /**
   * The member worktree a queued "Run in…" moves the thread to once it is idle at its
   * prompt; "" when nothing is queued. worktreePath changes when the move happens.
   */
  pendingWorktreePath: string;
  /**
   * A thread.move under way (Thread.pending_move): a thread without a project going into
   * a project or a workspace, from the call until it lands or fails; null when none. Its
   * projectId and workspaceId change only once it moved.
   */
  pendingMove: ThreadMoveView | null;
  /** Thread.setup; null for a thread made without one (a fork, a resident thread, an older row). */
  setup: ThreadSetupView | null;
  /** The user pinned the thread (thread.pin): it sits in the sidebar's Pinned section. */
  pinned: boolean;
  /**
   * When the user archived the thread (thread.archive), epoch ms; null when it is not
   * archived. An archived thread is stopped, unpinned and has no shells; pinning or
   * sending unarchives it.
   */
  archivedAtMs: number | null;
  /**
   * When a snoozed thread wakes (thread.snooze), epoch ms; null when it is not snoozed. A
   * snoozed thread is not archived; its process, shells and pin are left as they were, and it lists
   * under Snoozed whatever its pin. The daemon wakes it: this becomes null and the thread needs
   * attention with status reason "snooze ended" (statusChangedAtMs = the wake). Pinning, archiving
   * or sending unsnoozes it.
   */
  snoozedUntilMs: number | null;
  /** When it was saved for later (epoch ms), null when not: a snooze with no wake time, so snoozedUntilMs stays null. lib/snooze isSnoozed covers both. */
  savedAtMs: number | null;
  /**
   * What a thread snoozed until an event waits on; null otherwise. Such a thread has
   * savedAtMs set too (no wake time): read this before "saved". Optional so test fixtures
   * may leave it out.
   */
  snoozeEvent?: ThreadSnoozeEventView | null;
  /** Why the last snooze until an event ended ("#812 was merged"); "" otherwise. Meaningful while the status reason is "snooze ended". */
  snoozeEndedBy?: string;
  /**
   * Set (ms) while the thread is saved for later because the daemon saved it on its own
   * (auto-tidy, Settings › General › Snooze): how long it had been without activity by that
   * setting then. Null (or absent) when the user saved it, or it is not saved.
   */
  autoSavedAfterMs?: number | null;
  /**
   * An effort change (thread.edit --effort) not applied yet: `effort` is the
   * new level; Claude restarts with it once the running turn ends.
   */
  effortPending: boolean;
  /**
   * Pull requests Claude linked to the conversation (its pr-link transcript records), one
   * per URL, in first-seen order; never shrinks.
   */
  linkedPullRequests: LinkedPullRequestView[];
  /**
   * Token usage of the thread, one bucket per (model, tier, speed, UTC day), sorted by day,
   * model, tier, speed: every transcript it used (a /clear starts a new one) plus every
   * subagent run in agentRuns.
   */
  usage: UsageBucketView[];
  /** Price of usage in USD at Claude API rates, excluding unpriced buckets. */
  costUsd: number;
  /** Some bucket has no known rate: costUsd is a lower bound; say "unpriced", never $0. */
  unpriced: boolean;
  /**
   * The thread's subagent runs by start time (unknown last); their usage is already in
   * usage. The run count is agentRuns.length (select that, not the array, for a count).
   */
  agentRuns: AgentRunUsageView[];
  /**
   * The thread's context size after its last turn (the last API response's input + cache
   * read + cache write + output tokens); 0 before the first result.
   */
  contextTokens: number;
  /** The context window of the thread's model in tokens (the daemon's model registry); 0 when unknown. */
  contextWindow: number;
  /**
   * When the conversation's prompt cache expires (its last result plus the
   * threads.cache_ttl_seconds setting), epoch ms; null before the first result. Past it, the next message re-reads contextTokens.
   */
  cacheExpiresAtMs: number | null;
  /** What re-reading contextTokens costs once the cache expired, USD; 0 when unpriced. */
  contextRereadUsd: number;
  /**
   * Subagent runs running now, nested ones included, and the thread's own background runs
   * among them (spawn depth 1), which keep running after its turn ends. The runs in
   * detail: the thread log's `agents`.
   */
  agentsRunning: number;
  backgroundAgentsRunning: number;
  /**
   * The thread's own background shells running now (Bash run_in_background, Monitor),
   * which keep running after its turn ends; 0 once its process ended.
   */
  backgroundShellsRunning: number;
  /**
   * The top-level tool Claude is running now, its name and a short argument ("Bash make
   * check", "Read src/lib/tree.ts"), the latest started when several run. "" when none
   * runs, while compacting, and whenever its own status is not "busy" (busy under a
   * passed-up question counts); a subagent's own calls do not count.
   */
  busyTool: string;
  /**
   * Claude is on a turn under a worker's question this thread passed up to the user: status
   * shows that question (needs attention), which does not block the thread, so it is
   * working too and can be interrupted. False under its own question or permission prompt
   * (then absent).
   */
  busyUnderPassUp?: true;
  /**
   * Those shells, oldest first, with the TCP ports each one's process group listens on
   * (the daemon probes them). [] once the process ended.
   */
  backgroundShells: BackgroundShellView[];
  /**
   * A background run or shell just ended at the prompt and Claude's turn reporting it has
   * not ended yet (a few seconds): a restart would lose that report (restartCutsOff).
   */
  backgroundWakePending: boolean;
  /**
   * Claude waits to retry a failed API request (a 429, a 529, a 5xx, a connection
   * error); null otherwise.
   */
  retry: ApiRetryView | null;
  /**
   * The thread whose agent created this one (`code-foundry thread new` run from that
   * thread's Claude); "" when the user made it. The creator may since be removed.
   */
  createdBy: string;
  /** The creator's name (its id when unnamed) when this thread was created, kept as it was. */
  createdByName: string;
  /** What the thread was started for, in its creator's words; "" when none. */
  brief: string;
  /** Sorted, distinct labels (lowercase letters, digits, - _ . /). */
  labels: string[];
  /** The thread's latest report (thread.report); null when it never reported. */
  report: ThreadReportView | null;
  /**
   * Spending limit in USD at the rates of costUsd; 0 for none. Reaching it while Claude
   * works interrupts the turn: status "attention", statusReason "budget reached".
   */
  budgetUsd: number;
  /**
   * Who owns the thread when the user does not: "plugin:<name>" for a plugin's own thread.
   * Owned threads are hidden: the threads store keeps them out of `order` (the sidebar,
   * attention, the dock, lineage), and a plugin opens them in tabs. Absent or "" for the
   * user's.
   */
  owner?: string;
  /**
   * The plugins' session environment for the thread's scope changed since its running
   * Claude process started: the header offers thread.restart. `pluginEnvChange` says
   * what, by plugin and variable names ("Hello removed CF_HELLO"). Both absent when
   * the process is current or not running.
   */
  pluginEnvStale?: true;
  pluginEnvChange?: string;
  /**
   * The thread is stopped and Claude Code deleted its conversation's transcript (its
   * cleanupPeriodDays setting), so it cannot continue: the daemon refuses a message, a
   * fork and the MCP and slash command queries. The composer is replaced by a note with
   * Archive and Remove, the header and line 2 say "Transcript deleted" (red, sorted with
   * errors). Absent for every other thread.
   */
  transcriptMissing?: true;
  /**
   * A resident thread's name ("ember"): the daemon's own long-lived agent thread
   * (Thread.kind RESIDENT). Kept out of the user's lists like an owned thread (isOwned),
   * whose Watch stream still carries it. Absent for every other thread. `epoch` (its
   * session count) comes with it.
   */
  resident?: string;
  epoch?: number;
}

/** How a thread's task went, as its agent reported it. */
export type ThreadReportStatusView = "done" | "blocked" | "failed" | "progress" | "finished";

/** A thread's latest report (thread.report). */
export interface ThreadReportView {
  status: ThreadReportStatusView;
  /** At most 1000 characters; "" when none. */
  summary: string;
  /** A compacted JSON object as the agent sent it; "" when none. */
  data: string;
  /** When it was reported, epoch ms; null if unknown. */
  atMs: number | null;
}

/** A thread's pending API retry (Claude's system/api_retry frame). */
export interface ApiRetryView {
  /** Counts from 1 to maxRetries. */
  attempt: number;
  maxRetries: number;
  /** When the retry is due, epoch ms. */
  retryAtMs: number;
  /** The HTTP status of the failed request; 0 for a connection error with no response. */
  errorStatus: number;
  /** Claude's category: "rate_limit", "overloaded", "server_error", ... */
  error: string;
}

/** One subagent run of a thread (a Claude Code Agent tool call). */
export interface AgentRunUsageView {
  /** Claude's agent id. */
  id: string;
  description: string;
  /** "general-purpose", "Explore", ... */
  agentType: string;
  /** As requested, e.g. "haiku"; "" when inherited from the thread. */
  model: string;
  effort: string;
  background: boolean;
  /** "open": still followed (running, or a background run that has not notified); "closed": its result is in. */
  status: "open" | "closed";
  /** 1: spawned by the thread; 2+: by another run. */
  spawnDepth: number;
  startedAtMs: number | null;
  /** The run's own usage, priced like the thread's. */
  usage: UsageBucketView[];
  costUsd: number;
  unpriced: boolean;
}

/** Token counters for one model on one UTC day, priced by the daemon. */
export interface UsageBucketView {
  /** Canonical model id, e.g. "claude-opus-5-5". */
  model: string;
  /** "" or "long" (Haiku 5.5 prompts over 100K tokens). */
  tier: string;
  /** "" (standard) or "fast". */
  speed: string;
  /** UTC "YYYY-MM-DD"; "unknown" for records without a timestamp. */
  day: string;
  requests: number;
  input: number;
  /** Includes thinking tokens. */
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  /** USD; 0 when unpriced. */
  costUsd: number;
  unpriced: boolean;
  /** costUsd split by token kind (flat, so sameUsage compares them by value); 0 when unpriced. */
  inputCostUsd: number;
  outputCostUsd: number;
  cacheReadCostUsd: number;
  cacheWrite5mCostUsd: number;
  cacheWrite1hCostUsd: number;
  /** USD the cache reads saved: cacheRead x (input rate - cache read rate); 0 when unpriced. */
  cacheSavingsUsd: number;
}

/** A pull request linked to a thread. */
export interface LinkedPullRequestView {
  /** "owner/name" */
  slug: string;
  number: number;
  url: string;
  /** When Claude first linked it, epoch ms; null if unknown. */
  linkedAt: number | null;
  /**
   * "review" when the thread was handed the pull request to review (pr.task
   * review); a parent's copy of a child's link never is.
   */
  role: LinkedPullRequestRoleView;
  /** For a review: the head commit at the latest hand-off ("" when not known); "" otherwise. */
  reviewHeadSha: string;
  /** For a review: when it was last handed off, epoch ms; null otherwise. */
  reviewedAt: number | null;
}

export type LinkedPullRequestRoleView = "none" | "review";

/**
 * Thread events. retiredUsage is the usage of removed threads summed per (model, tier,
 * speed, day): usage over every thread is the threads' usage plus it. A "retiredUsage"
 * event follows "removed" when the removed thread had usage and carries the whole ledger.
 */
export type ThreadListEventView =
  | { kind: "snapshot"; threads: ThreadView[]; retiredUsage: UsageBucketView[] }
  | { kind: "updated"; thread: ThreadView }
  | { kind: "removed"; id: string }
  | { kind: "retiredUsage"; buckets: UsageBucketView[] };

export const stateMap: Record<ThreadState, ThreadStateView> = {
  [ThreadState.UNSPECIFIED]: "unknown",
  [ThreadState.STARTING]: "starting",
  [ThreadState.CONNECTED]: "connected",
  [ThreadState.CLOSING]: "closing",
  [ThreadState.DISCONNECTED]: "disconnected",
};

export const statusMap: Record<ThreadStatus, ThreadStatusView> = {
  [ThreadStatus.UNSPECIFIED]: "unknown",
  [ThreadStatus.BUSY]: "busy",
  [ThreadStatus.IDLE]: "idle",
  [ThreadStatus.NEEDS_ATTENTION]: "attention",
  [ThreadStatus.ERROR]: "error",
};

const permissionMap: Record<PermissionMode, PermissionModeView> = {
  [PermissionMode.UNSPECIFIED]: "",
  [PermissionMode.SUPERVISED]: "supervised",
  [PermissionMode.ACCEPT_EDITS]: "accept-edits",
  [PermissionMode.AUTO]: "auto",
};

function setupStepKind(k: ThreadSetupStepKind): ThreadSetupStepKindView | null {
  switch (k) {
    case ThreadSetupStepKind.NAME:
      return "name";
    case ThreadSetupStepKind.FETCH:
      return "fetch";
    case ThreadSetupStepKind.WORKTREE:
      return "worktree";
    case ThreadSetupStepKind.START:
      return "start";
    default:
      return null;
  }
}

function setupStepStatus(st: ThreadSetupStepStatus): ThreadSetupStepStatusView {
  switch (st) {
    case ThreadSetupStepStatus.RUNNING:
      return "running";
    case ThreadSetupStepStatus.DONE:
      return "done";
    case ThreadSetupStepStatus.WARNING:
      return "warning";
    case ThreadSetupStepStatus.FAILED:
      return "failed";
    default:
      return "pending";
  }
}

function setupPhase(p: ThreadSetupPhase): ThreadSetupPhaseView | null {
  switch (p) {
    case ThreadSetupPhase.RUNNING:
      return "running";
    case ThreadSetupPhase.DONE:
      return "done";
    case ThreadSetupPhase.FAILED:
      return "failed";
    case ThreadSetupPhase.CANCELLED:
      return "cancelled";
    default:
      return null;
  }
}

function toThreadSetupStepView(st: ThreadSetupStep): ThreadSetupStepView[] {
  const kind = setupStepKind(st.kind);
  if (kind === null) return [];
  return [
    {
      kind,
      projectId: st.projectId,
      projectName: st.projectName,
      ref: st.ref,
      branch: st.branch,
      status: setupStepStatus(st.status),
      startedAtMs: ms(st.startedAt),
      endedAtMs: ms(st.endedAt),
      error: st.error,
      warning: st.warning,
      refAtMs: ms(st.refAt),
      existing: st.existing,
    },
  ];
}

/** Thread.setup; null without one. */
export function toThreadSetupView(s: ThreadSetup | undefined): ThreadSetupView | null {
  const phase = s ? setupPhase(s.phase) : null;
  if (!s || phase === null) return null;
  return {
    phase,
    startedAtMs: ms(s.startedAt),
    endedAtMs: ms(s.endedAt),
    steps: s.steps.flatMap(toThreadSetupStepView),
    error: s.error,
    background: s.background,
  };
}

/** A thread's needs and needsAnswer as the view has them: absent when it needs nothing. */
/** A record's needs and needs_answer as a view has them: both left out when it needs nothing. Ember's board reads its threads' the same way. */
export function needsOf(s: { needs: string; needsAnswer: boolean }): Pick<ThreadView, "needs" | "needsAnswer"> {
  const needs = needOf(s.needs);
  return needs === null ? {} : { needs, ...(s.needsAnswer ? { needsAnswer: true as const } : {}) };
}

export function toThreadView(s: Thread): ThreadView {
  return {
    id: s.id,
    claudeSessionId: s.claudeSessionId,
    projectId: s.projectId,
    worktreePath: s.worktreePath,
    name: s.name,
    autoNamed: s.autoNamed,
    nameProvisional: s.nameProvisional,
    naming: s.naming,
    model: s.model,
    effort: s.effort,
    state: stateMap[s.state],
    status: statusMap[s.status],
    statusReason: s.statusReason,
    statusChangedAtMs: ms(s.statusChangedAt),
    ...needsOf(s),
    createdAtMs: ms(s.createdAt),
    lastActivityAtMs: ms(s.lastActivityAt),
    parentId: s.parentId,
    permissionMode: permissionMap[s.permissionMode],
    baseRef: s.baseRef,
    createdWorktree: s.createdWorktree,
    branch: s.branch,
    checkoutPaths: s.checkoutPaths.map((c) => ({ projectId: c.projectId, path: c.path })),
    projectIds: [...s.projectIds],
    workspaceId: s.workspaceId,
    pendingWorktreePath: s.pendingWorktreePath,
    pendingMove: s.pendingMove ? { projectId: s.pendingMove.projectId, workspaceId: s.pendingMove.workspaceId, worktreePath: s.pendingMove.worktreePath, branch: s.pendingMove.branch } : null,
    setup: toThreadSetupView(s.setup),
    pinned: s.pinned,
    archivedAtMs: ms(s.archivedAt),
    snoozedUntilMs: ms(s.snoozedUntil),
    savedAtMs: ms(s.savedAt),
    snoozeEvent: toSnoozeEventView(s.snoozeEvent),
    snoozeEndedBy: s.snoozeEndedBy,
    autoSavedAfterMs: s.autoSavedAfter ? Number(s.autoSavedAfter.seconds) * 1000 + Math.round(s.autoSavedAfter.nanos / 1e6) : null,
    effortPending: s.effortPending,
    linkedPullRequests: s.linkedPullRequests.map((l) => ({
      slug: l.slug,
      number: l.number,
      url: l.url,
      linkedAt: ms(l.linkedAt),
      role: l.role === LinkedPullRequestRole.REVIEW ? "review" : "none",
      reviewHeadSha: l.reviewHeadSha,
      reviewedAt: ms(l.reviewedAt),
    })),
    usage: s.usage.map(toUsageBucketView),
    costUsd: s.costUsd,
    unpriced: s.unpriced,
    agentRuns: s.agentRuns.map(toAgentRunUsageView),
    contextTokens: Number(s.contextTokens),
    contextWindow: Number(s.contextWindow),
    cacheExpiresAtMs: ms(s.cacheExpiresAt),
    contextRereadUsd: s.contextRereadUsd,
    agentsRunning: s.agentsRunning,
    backgroundAgentsRunning: s.backgroundAgentsRunning,
    backgroundShellsRunning: s.backgroundShellsRunning,
    busyTool: s.busyTool,
    backgroundShells: s.backgroundShells.map((b) => ({
      taskId: b.taskId,
      description: b.description,
      command: b.command,
      startedAtMs: ms(b.startedAt),
      ports: [...b.ports],
    })),
    backgroundWakePending: s.backgroundWakePending,
    retry: s.retry
      ? { attempt: s.retry.attempt, maxRetries: s.retry.maxRetries, retryAtMs: ms(s.retry.retryAt) ?? 0, errorStatus: s.retry.errorStatus, error: s.retry.error }
      : null,
    createdBy: s.createdBy,
    createdByName: s.createdByName,
    brief: s.brief,
    labels: [...s.labels],
    report: toThreadReportView(s),
    budgetUsd: s.budgetUsd,
    ...(s.owner ? { owner: s.owner } : {}),
    ...(s.pluginEnvStale ? { pluginEnvStale: true as const, pluginEnvChange: s.pluginEnvChange } : {}),
    ...(s.transcriptMissing ? { transcriptMissing: true as const } : {}),
    ...(s.busyUnderPassUp ? { busyUnderPassUp: true as const } : {}),
    ...(s.kind === ThreadKind.RESIDENT ? { resident: s.residentName, epoch: s.epoch } : {}),
  };
}

export const reportStatusMap: Record<ThreadReportStatus, ThreadReportStatusView | null> = {
  [ThreadReportStatus.UNSPECIFIED]: null,
  [ThreadReportStatus.DONE]: "done",
  [ThreadReportStatus.BLOCKED]: "blocked",
  [ThreadReportStatus.FAILED]: "failed",
  [ThreadReportStatus.PROGRESS]: "progress",
  [ThreadReportStatus.FINISHED]: "finished",
};

/** The thread's report, or null when it has none (an unknown status from a newer daemon is none too). */
export function toThreadReportView(s: Thread): ThreadReportView | null {
  const status = reportStatusMap[s.reportStatus] ?? null;
  if (!status) return null;
  return { status, summary: s.reportSummary, data: s.reportData, atMs: ms(s.reportAt) };
}

export function toAgentRunUsageView(r: AgentRun): AgentRunUsageView {
  return {
    id: r.id,
    description: r.description,
    agentType: r.agentType,
    model: r.model,
    effort: r.effort,
    background: r.background,
    status: r.status === AgentRunStatus.OPEN ? "open" : "closed",
    spawnDepth: r.spawnDepth,
    startedAtMs: ms(r.startedAt),
    usage: r.usage.map(toUsageBucketView),
    costUsd: r.costUsd,
    unpriced: r.unpriced,
  };
}

export function toUsageBucketView(b: UsageBucket): UsageBucketView {
  return {
    model: b.model,
    tier: b.tier,
    speed: b.speed,
    day: b.day,
    requests: Number(b.requests),
    input: Number(b.input),
    output: Number(b.output),
    cacheRead: Number(b.cacheRead),
    cacheWrite5m: Number(b.cacheWrite5m),
    cacheWrite1h: Number(b.cacheWrite1h),
    costUsd: b.costUsd,
    unpriced: b.unpriced,
    inputCostUsd: b.inputCostUsd,
    outputCostUsd: b.outputCostUsd,
    cacheReadCostUsd: b.cacheReadCostUsd,
    cacheWrite5mCostUsd: b.cacheWrite5mCostUsd,
    cacheWrite1hCostUsd: b.cacheWrite1hCostUsd,
    cacheSavingsUsd: b.cacheSavingsUsd,
  };
}

export function toThreadListEventView(ev: ThreadListEvent): ThreadListEventView | null {
  const e = ev.event;
  switch (e.case) {
    case "snapshot":
      return { kind: "snapshot", threads: e.value.threads.map(toThreadView), retiredUsage: e.value.retiredUsage.map(toUsageBucketView) };
    case "updated":
      return { kind: "updated", thread: toThreadView(e.value) };
    case "removedId":
      return { kind: "removed", id: e.value };
    case "retiredUsage":
      return { kind: "retiredUsage", buckets: e.value.buckets.map(toUsageBucketView) };
    default:
      return null;
  }
}

export async function listThreads(conn: DaemonConnection = daemon, signal?: AbortSignal): Promise<ThreadView[]> {
  const c = await conn.client(ThreadService);
  const res = await c.list({}, { signal });
  return res.threads.map(toThreadView);
}

export const PDF_MIME_TYPE = "application/pdf";

/**
 * The types ThreadService.StageAttachment accepts and its limits: 10 MiB per image,
 * 20 MiB per PDF, and 24 MiB for what one message sends inline (its images and its PDFs
 * of at most MAX_INLINE_PDF_PAGES pages; a longer PDF goes as its path only and Claude
 * reads it page by page). The daemon enforces all of them; the composer checks first so
 * a bad file is rejected before upload.
 */
export const ATTACHMENT_MIME_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/gif", "image/webp", PDF_MIME_TYPE];
export const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const PDF_MAX_BYTES = 20 * 1024 * 1024;
export const MESSAGE_INLINE_MAX_BYTES = 24 * 1024 * 1024;
export const MAX_INLINE_PDF_PAGES = 10;

/** The per-file limit for an attachment type. */
export function attachmentMaxBytes(type: string): number {
  return type === PDF_MIME_TYPE ? PDF_MAX_BYTES : IMAGE_MAX_BYTES;
}

/**
 * A staged attachment's bytes (a user message shows its images and PDFs); null
 * once the daemon reaped it. Rejects when the daemon could not be asked.
 */
export async function readAttachment(path: string, conn: DaemonConnection = daemon, signal?: AbortSignal): Promise<{ data: Uint8Array; mimeType: string } | null> {
  const c = await conn.client(ThreadService);
  try {
    const res = await c.readAttachment({ path }, { signal });
    return { data: res.data, mimeType: res.mimeType };
  } catch (err) {
    // Gone for good (reaped, or not a staged image): null. Anything else (the daemon is
    // down or restarting) is worth another try later.
    if (err instanceof ConnectError && (err.code === Code.NotFound || err.code === Code.InvalidArgument)) return null;
    throw err;
  }
}

/**
 * Uploads an image or a PDF for a message; returns the daemon-side path. `pages` is a
 * PDF's page count from pdf.js (null when not counted): the daemon takes it when it has
 * no pdfinfo, so both agree on what goes inline.
 */
export async function stageAttachment(file: { name: string; type: string; arrayBuffer(): Promise<ArrayBuffer> }, pages: number | null = null, conn: DaemonConnection = daemon): Promise<string> {
  const c = await conn.client(ThreadService);
  const data = new Uint8Array(await file.arrayBuffer());
  const res = await c.stageAttachment({ name: file.name, mimeType: file.type, data, pages: pages ?? 0 });
  return res.path;
}

/**
 * Stages the file at an absolute path (one dropped on the composer or picked in the
 * native file dialog; the Wails host hands over paths, WebKit never does) without
 * uploading its bytes: the daemon reads it, sniffs the type, applies the same limits
 * and page count as stageAttachment, and returns the daemon-side path. Unsupported
 * content fails with InvalidArgument and the same message as an unsupported type
 * (shown as the composer notice); a missing file with NotFound. `pages` is a hint like
 * stageAttachment's.
 */
export async function stageAttachmentPath(path: string, pages: number | null = null, conn: DaemonConnection = daemon): Promise<string> {
  const c = await conn.client(ThreadService);
  const res = await c.stageAttachment({ path, pages: pages ?? 0 });
  return res.path;
}
