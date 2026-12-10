/**
 * In-memory fake daemon state: projects, worktrees, threads (mock/thread.ts), shells with
 * scripted output, the command registry, and intent fan-out. Deterministic initial state; reset() restores it.
 */
import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError } from "@connectrpc/connect";
import { ArgType, UiContextSchema, type UiContext } from "../src/gen/codefoundry/v1/command_pb";
import { daemonCommand, declaredCommand } from "./gen";
import { asksPage, checkRequired, confirmDigest, expandPath, goQuote, missingContextArg, pageConfirm, pageQuestion, parseArgs, renderConfirm, resolveIds, shortIdHint, untrusted, type CallContext, type IdKind } from "./invoke";
import { areaCommands } from "./areas";
import { asDaemonDeclares, listOrder, type CmdDef, type CommandEntry } from "./command";
import { ActionIcon, ActionRunMode } from "../src/gen/codefoundry/v1/action_pb";
import { EventSource, type EventSchema } from "../src/gen/codefoundry/v1/events_pb";
import type { ProjectEventSchema, ProjectSchema, WorktreeSchema } from "../src/gen/codefoundry/v1/project_pb";
import { PermissionMode, PlacementOutcome, ThreadKind, ThreadSetupPhase, ThreadState, ThreadStatus, type ThreadListEventSchema, type ThreadSchema } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { PullRequestState, ReviewDecision } from "../src/gen/codefoundry/v1/gh_pb";
import { TerminalState, type AttachEventSchema, type TerminalEventSchema, type TerminalSchema } from "../src/gen/codefoundry/v1/terminal_pb";
import { UiIntent_Notify_Level, UiIntentSchema } from "../src/gen/codefoundry/v1/ui_pb";
import type { WorkspaceEventSchema, WorkspaceSchema } from "../src/gen/codefoundry/v1/workspace_pb";
import { EDITOR_APPS, MockGitOps, type GitOpsEventInit, type InvokeOut, type ThreadLinkOut } from "./gitops";
import { prDetailCall } from "./prDetail";
import { prTaskCommand } from "./prTask";
import { GhWorld, ghEvent, viewCommands } from "./github";
import { bridgeCommands } from "./bridgeCommands";
import { fileExportCommands, type ExportDisk } from "./fileExport";
import { cloneExists } from "./clone";
import { folderInfo, HOME, projectFolder } from "./filesystem";
import { projectCommands } from "./create";
import { renameCommands } from "./projectRename";
import { includeCommands } from "./includeIgnored";
import { Hub } from "./hub";
import { contextWindow, MockSettings, MODEL_VALUES } from "./settings";
import { MockBackdrops } from "./backdrops";
import { themesFor } from "../src/themes";
import { MockUpdater, type RestartCost } from "./update";
import { pageUsage, retiredUsage, sampleUsage, usageFields, type MockUsage } from "./usage";
import { ENTER_ALT, prompt, RESET, topFrame } from "./screens";
import { tidyAfterMs, tidyCard, tidyPlan } from "./autoTidy";
import { CommandError } from "./errors";
import { snoozePresets } from "../src/lib/snooze";

/** threads.default_snooze's values (internal/command SnoozeDefaults). */
export const SNOOZE_DEFAULTS = ["1h", "3h", "tomorrow", "next-week", "save"] as const;
import { agentCounts, agentsCommands, finishedRuns, listRuns, type AgentRunInit } from "./agents";
import { backgroundRun, waitingReason } from "./liveCount";
import { isSetupStopped, SETUP_BRANCH, SETUP_PROMPT, setupMessage, setupRowState, setupScript, type SetupHold, type SetupMessage } from "./setup";
import { shellCommands } from "./shells";
import { mcpCommands } from "./mcp";
import { HELLO_TERMINAL, HELLO_THREAD, MockPlugins } from "./plugins";
import { MockActions } from "./actions";
import { MockLayout, panes as layoutPanes, type ThreadsOpenAs } from "./layout";
import { layoutCommands, nextArg } from "./layoutVerbs";
import { terminalShellCommands } from "./terminalVerbs";
import { MockMemory } from "./memory";
import { APP_SOURCE, MockNotifications } from "./notifications";
import { MockThemes } from "./userThemes";
import { MockSkills } from "./skills";
import { EMBER_THREAD, emberWorkers, MockEmber } from "./ember";
import { MockDictation } from "./dictation";
import { MockSearches } from "./agentSearch";
import { LEAD as WORKER_LEAD, WORKERS, leadWorks, passedUp, scriptLead, scriptRound, scriptRunningStep, scriptStep, workerPlans, type WorkerCardState } from "./workerCard";
import { A as PEER_A, B as PEER_B, C as PEER_C, W as PEER_W, scriptReceiver, scriptSender, stepReceiver, stepSender, type PeerLinesState } from "./peerLines";
import { CRASH_STDERR, MockThreadLogs, type SeedHistory, type ThreadState as ScriptedThreadState } from "./thread";
import { contextFields, recordCompaction, recordResult, type MockContext } from "./context";
import { intoUsersDiff, panelItemCommands, type PlaceTab } from "./panelItemVerbs";
import { MockPages } from "./pages";
import { createHints, type SetThread } from "./projectSets";

type TerminalInit = MessageInitShape<typeof TerminalSchema>;
type AttachEventInit = MessageInitShape<typeof AttachEventSchema>;
type TerminalEventInit = MessageInitShape<typeof TerminalEventSchema>;
type ProjectInit = MessageInitShape<typeof ProjectSchema>;
type WorktreeInit = MessageInitShape<typeof WorktreeSchema>;
type ProjectEventInit = MessageInitShape<typeof ProjectEventSchema>;
type ThreadInit = MessageInitShape<typeof ThreadSchema>;
type ThreadListEventInit = MessageInitShape<typeof ThreadListEventSchema>;
export type EventInit = MessageInitShape<typeof EventSchema>;
type WorkspaceInit = MessageInitShape<typeof WorkspaceSchema>;
type WorkspaceEventInit = MessageInitShape<typeof WorkspaceEventSchema>;

/**
 * A workspace (the daemon's workspace store since workspaces v2,
 * docs/notes/workspaces-v2-2-workspaces.md): a saved set of projects, an optional root and
 * where new threads start. What its managed dir holds (the instructions file's name and
 * the skills) is set by the test controls, as a thread writing them would.
 */
interface MockWorkspace {
  id: string;
  name: string;
  /** Project ids, sorted. */
  members: string[];
  /** A rooted workspace's folder; "" for a synthetic one. */
  rootPath: string;
  /** A member project id, or "workspace". */
  defaultPrimary: string;
  /** "CLAUDE.md", "AGENTS.md" or "" (none yet). */
  instructions: string;
  /** Skill folder names in .claude/skills, sorted. */
  skills: string[];
  createdAt: Date;
}

/** One checkout of a thread (ThreadService.Checkouts): the path it records and what is checked out there now. */
interface MockCheckout {
  projectId: string;
  projectName: string;
  path: string;
  branch: string;
  head: string;
  detached: boolean;
  isMain: boolean;
  primary: boolean;
  missing: boolean;
  git: boolean;
  worktreeMode: boolean;
  createdBranch: string;
  moved: boolean;
}

/** A snooze's event (Thread.snooze_event). */
interface MockSnoozeEvent {
  kind: "pull_request" | "plugin";
  target: string;
  condition: string;
  args: Record<string, string>;
  title: string;
  pluginName: string;
  label: string;
  waitingFor: string;
  since: Date;
}

/** The pull request events in the daemon's menu order, with their few words for a row and the end of "Snoozed until …" ("#812" is the number). */
const SNOOZE_PR_EVENTS: readonly { condition: string; label: string; waiting: (n: string) => string; ended: (n: string) => string }[] = [
  { condition: "checks_done", label: "checks", waiting: (n) => `checks finish on ${n}`, ended: (n) => `Checks passed on ${n} (12 of 12)` },
  { condition: "review", label: "review", waiting: (n) => `${n} is reviewed`, ended: (n) => `${n} was reviewed (approved by teammate-kim)` },
  { condition: "merged", label: "merged", waiting: (n) => `${n} is merged`, ended: (n) => `${n} was merged` },
  { condition: "comment", label: "comment", waiting: (n) => `${n} gets a comment`, ended: (n) => `${n} got a new comment` },
  { condition: "head_pushed", label: "push", waiting: (n) => `${n} gets a push`, ended: (n) => `New commits were pushed to ${n}` },
  { condition: "closed", label: "closed", waiting: (n) => `${n} is closed`, ended: (n) => `${n} was closed` },
  { condition: "review_requested", label: "review request", waiting: (n) => `a review is requested on ${n}`, ended: (n) => `A review was requested on ${n}` },
];

interface MockThread {
  id: string;
  claudeSessionId: string;
  projectId: string;
  worktreePath: string;
  name: string;
  autoNamed: boolean;
  model: string;
  effort: string;
  state: ThreadState;
  /** Persisted like the daemon's: a stopped thread keeps it (busy becomes ERROR "interrupted"). */
  status: ThreadStatus;
  /** The detector's reason ("permission: Do you want to proceed?", "finished", "interrupted", …). */
  statusReason: string;
  /** When status or statusReason last changed. */
  statusChangedAt: Date;
  /**
   * Thread.busy_tool: the top-level tool Claude is running now ("Bash make check"); ""
   * unless busy and not compacting (setStatus drops it), and never sent for a stopped
   * thread. POST /__mock/thread/status?…&busyTool=… sets it.
   */
  busyTool: string;
  /**
   * Thread.busy_under_pass_up: the status shows a worker's question it passed up
   * (passUpOverlay) and its own status under it is busy.
   */
  busyUnderPassUp?: boolean;
  createdAt: Date;
  lastActivityAt: Date;
  exitCode: number;
  disconnectReason: string;
  /** Why the last start or run failed (stderr's last line); "" when nothing did. */
  lastError: string;
  /** thread.fork: the thread this one was forked from. */
  parentId: string;
  /**
   * The thread whose agent created this one (thread.new's created-by), and its name then;
   * "" when the user made it (docs/notes/agents-2-metadata.md). POST /__mock/lineage.
   */
  createdBy: string;
  createdByName: string;
  /** What the thread was started for, in its creator's words; "" when none. */
  brief: string;
  labels: string[];
  permissionMode: PermissionMode;
  baseRef: string;
  createdWorktree: boolean;
  /**
   * Thread.project_ids: the project set besides projectId (the primary), as the daemon's
   * thread new --projects makes it; threadMsg sorts it with projectId and a workspace
   * thread's members (docs/notes/workspaces-v2-1-threads.md).
   */
  projectIds: string[];
  /** Thread.branch: the branch a worktree-mode thread was created for (createdWorktree), a record; "" in checkout mode. */
  branch: string;
  /**
   * Thread.checkout_paths: the checkouts the thread records by project id (the primary's is
   * its cwd), whatever they have checked out now; a member not here is resolved like the
   * daemon's (checkoutsOf) and recorded once it exists (docs/notes/thread-checkouts.md).
   */
  checkoutPaths: Record<string, string>;
  /** The workspace the thread references; "" when none. */
  workspaceId: string;
  /** A queued thread.run-in target; "" when none (published, not "persisted"). */
  pendingWorktreePath: string;
  /** Thread.pending_move: a thread.move under way (World.moveThread); null when none. */
  pendingMove: { projectId: string; workspaceId: string; worktreePath: string; branch: string } | null;
  /** Mock-only: a move queued mid-turn lands (moveIn ticks after the turn ends); null when none. */
  landMove: (() => void) | null;
  /** thread.pin. */
  pinned: boolean;
  /** thread.archive: when it was archived; null when not. A message and pin(true) clear it, like the daemon. */
  archivedAt: Date | null;
  /**
   * thread.snooze: when it wakes; null when not snoozed. A message, pin(true) and archive
   * clear it, like the daemon; the tick (or POST /__mock/thread/wake) wakes it.
   */
  snoozedUntil: Date | null;
  /** Saved for later: a snooze with no wake time (snoozedUntil stays null). */
  savedAt: Date | null;
  /** What a thread snoozed until an event waits on (docs/notes/snooze-until-event.md); savedAt is set too. Listed only while saved. */
  snoozeEvent: MockSnoozeEvent | null;
  /** Why the last event snooze ended ("#812 was merged"). */
  snoozeEndedBy: string;
  /**
   * Auto-tidy saved it (World.autoTidy, mock/autoTidy.ts): the save it made and the setting's
   * time. It holds only while savedAt is that very save, so whatever clears or replaces savedAt
   * ends it; the user's own save (saveThread) drops it.
   */
  autoSaved: { savedAt: Date; afterMs: number } | null;
  /** When it last came back from Snoozed or Archived (unsnooze, wake, unarchive): auto-tidy's idle clock starts no earlier. */
  returnedAt: Date | null;
  /** An effort change waiting for the turn to end (thread.set-effort). */
  effortPending: boolean;
  /** Mock-only: a new thread's first message, sent once it connects (the daemon sends it after the handshake). */
  firstMessage: { text: string; attachments: string[]; composerText: string } | null;
  /** Mock-only: what runs once a started thread is up (a message that started it: its reply). */
  onReady: (() => void)[];
  /** Claude's pr-link records: one per URL, first-seen order (POST /__mock/link-pr). */
  /** via: the direct child a copy came through (the daemon's LinkChild); absent for the thread's own link. */
  linkedPullRequests: { slug: string; number: number; url: string; linkedAt: Date; via?: string }[];
  /** Token usage buckets (mock/usage.ts). */
  usage: MockUsage[];
  /** The thread's context totals (mock/context.ts). */
  contextTokens: MockContext["contextTokens"];
  contextModel: MockContext["contextModel"];
  lastResultAt: MockContext["lastResultAt"];
  /** A pending API retry (Thread.retry; POST /__mock/thread/retry); null for none. */
  retry: { attempt: number; maxRetries: number; retryAt: Date; errorStatus: number; error: string } | null;
  /** Mock-only: seconds a queued run-in waits once the thread is not busy (the daemon waits for its prompt). */
  moveIn: number;
  /** Mock-only: seconds left before a STARTING/CLOSING thread settles. */
  settleIn: number;
  /** Thread.setup: POST /__mock/thread/setup (mock/setup.ts); null for none. */
  setup: ReturnType<typeof setupMessage> | null;
  /** Mock-only: where a scripted setup's thread runs once placed, kept while it has no cwd. */
  setupPlace: { worktreePath: string; checkoutPaths: Record<string, string> } | null;
  /** What undoing the send gives back; null for a thread that kept nothing (a blocking or scripted one). */
  setupHold: SetupHold | null;
  /** Thread.name_provisional: the name is the first prompt's cut until the naming model's title lands. */
  nameProvisional: boolean;
  /** Mock-only: seconds until an unnamed thread gets `pendingName` (background naming). */
  nameIn: number;
  pendingName: string;
  /**
   * Mock-only: the clock leaves it alone (no settling, no busy/idle flip, no naming, no
   * queued move); POST /__mock/thread/hold. Specs that pin the sidebar order use it, since
   * starting and busy threads sit in the Working section.
   */
  held: boolean;
  /** "plugin:<name>" for a plugin's own thread (hidden from the user's lists); "" for the user's. */
  owner: string;
  /**
   * A resident thread's name (Thread.kind RESIDENT, resident_name):
   * the daemon's own agent thread, hidden from the user's lists; "" for any other.
   */
  resident: string;
  /** Thread.epoch: its session count, 1 until a reseed. */
  epoch: number;
  /** Thread.naming: thread.regenerate-name's call is in flight. Unset otherwise. */
  naming?: boolean;
  /**
   * Thread.transcript_missing (POST /__mock/thread/transcript):
   * stopped, and Claude Code deleted its transcript, so it cannot continue: a message and a
   * fork are refused with the daemon's words (docs/notes/transcript-deleted.md).
   */
  transcriptMissing: boolean;
}

/** The daemon's refusal of a thread whose transcript is gone (internal/store/thread/transcriptmissing.go). */
const TRANSCRIPT_MISSING_MESSAGE =
  "Claude Code deleted this thread's transcript (its cleanupPeriodDays setting, 30 days by default), so the conversation cannot continue. This is a Claude Code setting, not a Code Foundry one.";

export type UiIntentInit = MessageInitShape<typeof UiIntentSchema>;

/** clock: a plugin's terminal printing the date every two seconds (the hello demo's Shell tab). */
type Kind = "top" | "shell" | "action" | "clock";

// The terminal label contract (internal/termlabel, proto Terminal.labels).
const LABEL_KIND = "kind";
const LABEL_THREAD = "thread";
const LABEL_PROJECT = "project";
const LABEL_WORKTREE = "worktree";
const KIND_SHELL = "shell";
const KIND_ACTION = "action";
const KIND_SETUP = "setup";

/** termlabel.IsPanel: a shell, an action run or a skill's setup (the terminals tabs show; what close and thread removal take). */
const isPanel = (labels: Record<string, string>) => labels[LABEL_KIND] === KIND_SHELL || labels[LABEL_KIND] === KIND_ACTION || labels[LABEL_KIND] === KIND_SETUP;

/** Labels of a shell terminal.new starts: owned by a worktree, and by a thread when threadId is set. */
function shellLabels(threadId: string, projectId: string, worktree: string): Record<string, string> {
  const l: Record<string, string> = { [LABEL_KIND]: KIND_SHELL, [LABEL_PROJECT]: projectId, [LABEL_WORKTREE]: worktree };
  if (threadId) l[LABEL_THREAD] = threadId;
  return l;
}

/** What the layout glue remembers of a thread between its changes. */
interface LayoutSeen {
  archived: boolean;
  snoozed: boolean;
  pinned: boolean;
  name: string;
}

/** thread.archive archives (rather than unarchives): its `archived` arg, else the opposite of now. */
/** A command's ids arg (thread.archive, .remove, .snooze given several threads): its entries, blanks and repeats dropped; [] when not given. */
function idsArg(args: Record<string, string>): string[] {
  return [...new Set((args.ids ?? "").split(",").map((x) => x.trim()).filter(Boolean))];
}

/** The daemon's eachThread message: "<verb> 2 threads<tail>: a, b". */
function eachMessage(verb: string, ids: readonly string[], tail = ""): string {
  return `${verb} ${String(ids.length)} thread${ids.length === 1 ? "" : "s"}${tail}: ${ids.join(", ")}`;
}

/** The daemon's snoozeManyConfirm / archiveManyConfirm question for several threads, of which `busy` ("name (why)") are mid-turn. */
function manyConfirm(verb: string, what: string, doing: string, busy: readonly string[]): string {
  if (busy.length === 1) return `${verb} ${what}? 1 of them is busy: ${busy[0] ?? ""}. ${doing} ends its turn or stops its background work.`;
  return `${verb} ${what}? ${String(busy.length)} of them are busy: ${busy.join(", ")}. ${doing} ends their turns and stops their background work.`;
}

function archiving(s: { archivedAt: Date | null }, args: Record<string, string>): boolean {
  return args.archived === undefined || args.archived === "" ? s.archivedAt === null : args.archived === "true";
}

/**
 * thread.snooze's time: `clear` unsnoozes (null); `until` is RFC 3339 (what the GUI sends)
 * or a duration from now ("90s", "2m", "1h"; the CLI forms the tests need). It must be in
 * the future, like the daemon's.
 */
export function snoozeUntil(args: Record<string, string>, now = Date.now()): Date | null {
  const clear = args.clear === "true";
  const until = args.until ?? "";
  if (clear && until) throw new CommandError("invalid", "invalid until: give until or clear, not both");
  if (clear) return null;
  if (!until) throw new CommandError("invalid", "invalid until: give until (1h, tomorrow, …) or clear");
  const d = /^(\d+)([smh])$/.exec(until.trim());
  const ms = d ? now + Number(d[1]) * { s: 1_000, m: 60_000, h: 3_600_000 }[d[2] as "s" | "m" | "h"] : Date.parse(until);
  if (!Number.isFinite(ms)) throw new CommandError("invalid", `invalid snooze time: ${until}`);
  if (ms <= now) throw new CommandError("invalid", `invalid snooze time: ${new Date(ms).toISOString()} is in the past`);
  return new Date(ms);
}

/** s-1's running tool while it is busy (Thread.busy_tool). */
const S1_BUSY_TOOL = "Bash go test ./internal/...";

/** Thread.busy_tool's rule (internal/store/thread/busytool.go busyToolFor): only while busy and not compacting. */
function busyToolFor(status: ThreadStatus, reason: string, tool: string): string {
  return status === ThreadStatus.BUSY && reason !== "compacting" ? tool : "";
}

/**
 * Why stopping Claude now cuts something off (the daemon's midTurn): starting, or
 * connected and busy, or waiting on a permission request or question; "" otherwise.
 * Restarts count the threads this is set for (command.ActiveThread).
 */
function midTurn(s: { state: ThreadState; status: ThreadStatus; statusReason: string }): string {
  if (s.state === ThreadState.STARTING) return "Claude is still working";
  if (s.state !== ThreadState.CONNECTED) return "";
  if (s.status === ThreadStatus.BUSY) return "Claude is still working";
  if (s.status === ThreadStatus.NEEDS_ATTENTION && /^(permission|question):/.test(s.statusReason)) return "Claude is waiting on your answer";
  return "";
}

/** The daemon's backgroundRunning: "1 background agent and 2 shells are running". */
function backgroundRunning(agents: number, shells: number): string {
  const count = (n: number, word: string) => `${String(n)} ${word}${n === 1 ? "" : "s"}`;
  const what = agents > 0 && shells > 0 ? `${count(agents, "background agent")} and ${count(shells, "shell")}` : agents > 0 ? count(agents, "background agent") : count(shells, "background shell");
  return `${what} ${agents + shells === 1 ? "is" : "are"} running`;
}

/**
 * What archiving (or snoozing) cuts off and what that ends (the daemon's
 * archiveInterrupts): mid-turn ("ends the turn"), else the background agents and shells
 * still running ("stops them"); empty strings when nothing.
 */
function archiveInterrupts(s: { state: ThreadState; status: ThreadStatus; statusReason: string }, agents: number, shells: number): { why: string; ends: string } {
  const why = midTurn(s);
  if (why) return { why, ends: "ends the turn" };
  if (s.state !== ThreadState.CONNECTED || agents + shells === 0) return { why: "", ends: "" };
  return { why: backgroundRunning(agents, shells), ends: agents + shells === 1 ? "stops it" : "stops them" };
}

/**
 * The daemon's hiddenWorkingText: thread.archive's clause for n child threads still
 * working below the thread being archived.
 */
function hiddenWorkingText(n: number): string {
  if (n === 1) return "1 child thread is still working; archiving ends its turn and archives it too.";
  return `${String(n)} child threads are still working; archiving ends their turns and archives them too.`;
}

/** "end" closes attached streams (after the process exits). */
type AttachItem = AttachEventInit | "end";

interface MockTerm {
  id: string;
  argv: string[];
  cwd: string;
  cols: number;
  rows: number;
  title: string;
  state: TerminalState;
  exitCode: number;
  startedAt: Date;
  exitedAt: Date | null;
  altScreen: boolean;
  labels: Record<string, string>;
  kind: Kind;
  /** Raw primary-screen output, replayed as the snapshot (the ring-buffer fallback). */
  history: string;
  line: string;
  tick: number;
  attach: Hub<AttachItem>;
  /** A flood printing until ^C (flood()), else null. */
  flood: ReturnType<typeof setInterval> | null;
  /** The process table's facts (Terminal.live_cwd, foreground, last_command): a `cd` moves liveCwd, a line typed becomes lastCommand. */
  liveCwd: string;
  foreground: string;
  lastCommand: string;
}

interface MockWorktree {
  path: string;
  branch: string;
  head: string;
  /** HEAD is detached (branch is ""). */
  detached?: boolean;
  isMain: boolean;
  status: {
    upstream: string;
    ahead: number;
    behind: number;
    staged: number;
    modified: number;
    untracked: number;
    dirty: boolean;
    baseRef?: string;
    baseAhead?: number;
    baseBehind?: number;
    conflicted?: number;
    /** A git operation in progress ("rebase", "merge", ...). */
    operation?: string;
    operationStep?: number;
    operationTotal?: number;
    /** The branch a rebase in progress is rebasing (HEAD is detached meanwhile). */
    operationBranch?: string;
    /** The last status read failed. */
    error?: string;
  };
  /** Made by the app (the daemon records it); absent: by path, under ~/.code-foundry/worktrees. */
  managed?: boolean;
  /** Its commits landed in baseRef as a rebased or squash-merged copy (the daemon's BaseMerged). */
  baseMerged?: boolean;
}

interface MockProject {
  id: string;
  path: string;
  name: string;
  defaultBranch: string;
  githubSlug: string;
  /** git remotes; empty for a local-only repository (no fetch, pull, push or PRs). */
  remotes: string[];
  /** Local branches with no worktree (ListRefs lists them too). */
  branches?: string[];
  /**
   * false: a project without git (a plain folder). One synthetic main worktree with no
   * branch, head or status; no worktrees, refs, workspaces or git commands until
   * project.git.init. Absent means git.
   */
  git?: boolean;
  /** The project's own include patterns (ProjectService.SetIncludeIgnored; mock/includeIgnored.ts). */
  includeIgnored?: string[];
  worktrees: MockWorktree[];
}

/** A project without git refuses what needs git, like the daemon (FailedPrecondition). */
function requireGit(project: MockProject, what = "this"): void {
  if (project.git === false) throw new CommandError("unavailable", `${project.name} is not a git repository; ${what} needs git`);
}

export interface Invocation {
  name: string;
  context: Omit<UiContext, "$typeName" | "$unknown" | "origin" | "pagePath"> | null;
  args: Record<string, string>;
  confirmed: boolean;
  at: string;
}

/** --pane of terminal.new and terminal.new-free: the pane's "+" menu (internal/command terminalPaneArg). */
const TERMINAL_PANE_ARG = { name: "pane", type: ArgType.STRING, required: false, description: "Open the terminal's tab in this pane (the pane's + menu) instead of placing it" };

/** A destructive command invoked without confirmed=true (FailedPrecondition + detail). */
export class ConfirmNeeded extends Error {
  constructor(
    readonly command: string,
    readonly title: string,
    message: string,
    readonly confirmLabel = "",
    /** A second stage's args (ConfirmationRequired.args: force), merged into the re-invoke. */
    readonly args: Record<string, string> = {},
    /** ConfirmationRequired.tone: "success" for a step forward (a merge). */
    readonly tone = "",
    /** ConfirmationRequired.bind: args the confirmed re-invoke carries, binding the yes to what was shown (Command.BindConfirm). */
    readonly bind: Record<string, string> = {},
    /** ConfirmationRequired.declined: what the command already did and answers when the user declines a second stage. */
    readonly declined?: { message: string; resultJson: string; exitCode?: number; warnings?: string[] },
  ) {
    super(message);
  }
}

// In its own module so mock/thread.ts can throw it without importing the world.
export { CommandError };

// Project paths under the fake home (mock/filesystem.ts lists the same tree).
const CF = `${HOME}/src/code-foundry`;
const CFW = `${HOME}/src/code-foundry.worktrees`;
const GP = `${HOME}/src/ghostty-playground`;
const SK = `${HOME}/src/sketches`;
const WR = `${HOME}/Documents/writing`;
const enc = new TextEncoder();

/** How long a new shell takes to print its prompt before terminal.new --run types into it. */
const RUN_PROMPT_MS = 150;
/** thread.regenerate-name: how long "the utility model" takes, and the title it gives. */
const REGENERATE_NAME_MS = 400;
/** thread.move: how long the move takes (placing, naming, set_cwd), and the title "the utility model" gives it. */
const MOVE_MS = 600;
const MOVED_NAME = "Fix the login redirect";
const REGENERATED_NAME = "Regenerated thread name";

/**
 * terminal.new --run's value as typed keys, like the daemon for a shell without bracketed
 * paste (commands_terminal.go runInput, runKeys; the mock's shells never turn mode 2004
 * on): line ends become Return, one Return ends it, trailing blank lines go, control
 * characters other than tab and newline are refused. "" when blank.
 */
function runKeys(run: string): string {
  const s = run.replace(/\r\n/g, "\n").replace(/[\n\t ]+$/, "");
  if (s.trim() === "") return "";
  // oxlint-disable-next-line no-control-regex
  if (/[\x00-\x08\x0b-\x1f\x7f]/.test(s)) throw new CommandError("invalid", "run: the command has a control character");
  return `${s.replace(/\n/g, "\r")}\r`;
}

/** thread.new's `permission` arg values. */
const permissionModes: Record<string, PermissionMode> = {
  supervised: PermissionMode.SUPERVISED,
  "accept-edits": PermissionMode.ACCEPT_EDITS,
  auto: PermissionMode.AUTO,
};

/** "Add a dark mode toggle!" -> "Add a dark mode" (what the daemon's title naming stands in for). */
function promptTitle(prompt: string): string {
  const words = prompt.replace(/[^A-Za-z0-9']+/g, " ").trim().split(" ").filter(Boolean).slice(0, 4);
  const title = words.join(" ");
  return title.charAt(0).toUpperCase() + title.slice(1);
}

/** "Add a dark mode" -> "add-a-dark-mode": the daemon's slugify, for cf/<slug> branches. */
function promptSlug(prompt: string): string {
  return prompt.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean).slice(0, 4).join("-");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A typical detector reason for a status (captured strings; see src/lib/thread.test.ts). */
function defaultReason(status: ThreadStatus): string {
  switch (status) {
    case ThreadStatus.BUSY:
      return "working";
    case ThreadStatus.IDLE:
      return "at prompt";
    case ThreadStatus.NEEDS_ATTENTION:
      return "permission: Do you want to proceed?";
    case ThreadStatus.ERROR:
      return "interrupted";
    default:
      return "";
  }
}
const HISTORY_CAP = 256 * 1024;

function clean(over: Partial<MockWorktree["status"]> = {}): MockWorktree["status"] {
  return { upstream: "origin/main", ahead: 0, behind: 0, staged: 0, modified: 0, untracked: 0, dirty: false, baseRef: "origin/main", baseAhead: 0, baseBehind: 0, ...over };
}

/** Where the mock daemon makes worktrees (the daemon's project store WorktreeRoot). */
const WORKTREE_ROOT = `${HOME}/.code-foundry/worktrees`;

/** Made by the app: strictly inside its worktrees directory (the daemon's Worktree.Managed). */
function managed(w: MockWorktree): boolean {
  return w.managed ?? w.path.startsWith(`${WORKTREE_ROOT}/`);
}

/** The daemon's Worktree.Landed: HEAD's work is in baseRef (no commits ahead, or a landed copy); false without a baseRef or after a failed read. */
function landed(w: MockWorktree): boolean {
  const st = w.status;
  return Boolean(st.baseRef) && !st.error && ((st.baseAhead ?? 0) === 0 || w.baseMerged === true);
}

/** The daemon's CleanupVerdict reason (simplified like mergedClean): why it is kept, or why it may go. */
function verdictReason(w: MockWorktree): string {
  const st = w.status;
  if (w.isMain) return "main worktree";
  if (!managed(w)) return "not a Code Foundry worktree";
  if (w.detached || !w.branch) return "detached HEAD";
  if (st.error) return `git status failed: ${st.error}`;
  if (st.operation) return `${st.operation} in progress`;
  if (st.dirty || st.staged + st.modified + st.untracked + (st.conflicted ?? 0) > 0) return "uncommitted changes";
  if (!st.baseRef) return "no remote default branch to compare with";
  const ahead = st.baseAhead ?? 0;
  if (ahead > 0 && w.baseMerged) return `a rebased or squash-merged copy is in ${st.baseRef}`;
  if (ahead > 0) return `${String(ahead)} ${ahead === 1 ? "commit" : "commits"} not in ${st.baseRef}`;
  return removedReason(w);
}

/** Why the daemon's cleanup may remove w (merged or squash-merged; the mock does not model "no commits"). */
function removedReason(w: MockWorktree): string {
  const base = w.status.baseRef ?? "origin/main";
  return (w.status.baseAhead ?? 0) > 0 && w.baseMerged ? `a rebased or squash-merged copy is in ${base}` : `branch is in ${base}`;
}

/** removedReason's kind (CleanupKind: 1 merged, 2 squash-merged). */
function removedKind(w: MockWorktree): number {
  return (w.status.baseAhead ?? 0) > 0 && w.baseMerged ? 2 : 1;
}

/**
 * The daemon's project.CleanupVerdict removable: not main, made by the app, on a branch, nothing uncommitted, every
 * commit in baseRef. The mock tells "made by the app" by path and does not model the 10-minute grace or rebased copies.
 */
function mergedClean(w: MockWorktree): boolean {
  const st = w.status;
  return !w.isMain && managed(w) && !w.detached && w.branch !== "" && !st.dirty && !st.error && !st.operation && st.staged + st.modified + st.untracked === 0 && Boolean(st.baseRef) && ((st.baseAhead ?? 0) === 0 || w.baseMerged === true);
}

function initialProjects(): MockProject[] {
  return [
    {
      id: "repo-cf",
      path: CF,
      name: "code-foundry",
      defaultBranch: "main",
      githubSlug: "alexwaumann/code-foundry",
      remotes: ["origin"],
      worktrees: [
        { path: CF, branch: "main", head: "3c3c4651", isMain: true, status: clean() },
        { path: `${CFW}/feat-sidebar`, branch: "feat/sidebar", head: "9a8b7c6d", isMain: false, status: clean({ upstream: "origin/feat/sidebar", ahead: 2, modified: 3, untracked: 1, dirty: true, baseAhead: 3, baseBehind: 1 }) },
        { path: `${CFW}/fix-resize`, branch: "fix/resize", head: "1f2e3d4c", isMain: false, status: clean({ upstream: "origin/fix/resize", behind: 1, baseAhead: 12 }) },
      ],
    },
    {
      id: "repo-gp",
      path: GP,
      name: "ghostty-playground",
      defaultBranch: "main",
      githubSlug: "alexwaumann/ghostty-playground",
      remotes: ["origin"],
      worktrees: [{ path: GP, branch: "main", head: "77aa55cc", isMain: true, status: clean({ staged: 1, dirty: true }) }],
    },
    {
      id: "repo-dot",
      path: `${HOME}/dotfiles`,
      name: "dotfiles",
      defaultBranch: "main",
      githubSlug: "",
      // A remote that is not GitHub: fetch/pull/push work, PRs do not.
      remotes: ["origin"],
      worktrees: [{ path: `${HOME}/dotfiles`, branch: "main", head: "0badc0de", isMain: true, status: clean({ upstream: "", baseRef: "" }) }],
    },
    {
      // Local only: no remote at all. Refs are local branches; the default base is "main".
      id: "repo-sk",
      path: SK,
      name: "sketches",
      defaultBranch: "main",
      githubSlug: "",
      remotes: [],
      branches: ["experiment/shaders"],
      worktrees: [{ path: SK, branch: "main", head: "5ca1ab1e", isMain: true, status: clean({ upstream: "", baseRef: "" }) }],
    },
    {
      // Not a git repository: a plain folder. Its one checkout is the folder itself;
      // project.git.init makes it a git repository on main with an empty first commit.
      id: "repo-wr",
      path: WR,
      name: "writing",
      defaultBranch: "",
      githubSlug: "",
      remotes: [],
      git: false,
      worktrees: [{ path: WR, branch: "", head: "", isMain: true, status: { upstream: "", ahead: 0, behind: 0, staged: 0, modified: 0, untracked: 0, dirty: false } }],
    },
  ];
}

/**
 * thread.new's first message: its prompt (and attachments), sent once the thread has
 * connected, with the composer's text for display. null without either.
 */
function firstMessageOf(args: Record<string, string>): MockThread["firstMessage"] {
  const text = (args.prompt ?? "").trim();
  const attachments = (args.attachments ?? "").split(",").filter(Boolean);
  return text || attachments.length > 0 ? { text, attachments, composerText: args["composer-prompt"] ?? "" } : null;
}

/** A `date` line like the clock terminal's. */
function clockLine(d: Date): string {
  return d.toString().replace(/ GMT.*$/, "");
}

/**
 * The default world's thread histories (MockThreadLogs.seed), so every thread's timeline has
 * something to show: s-1 is mid-reply, s-2 waits on a Bash permission (its status reason
 * names it), s-3 finished before it exited, s-4 crashed mid-turn, s-6 finished before its
 * close. s-5 is still starting: nothing yet.
 */
const SEEDS: Readonly<Record<string, SeedHistory | undefined>> = {
  [HELLO_THREAD]: {
    prompt: "say hello in one line",
    intro: "Checking the environment the plugin gave me.",
    command: "printenv CF_HELLO_THREAD",
    output: "1",
    reply: "Hello from the hello plugin, running in its data directory.",
    minutesAgo: 2,
    end: "done",
  },
  "s-1": {
    prompt: "Refactor the sidebar tree into a virtualized list.",
    intro: "I'll start by reading the current sidebar and the tree builder.",
    command: "rg -n useVirtualizer gui/frontend/src",
    output: "gui/frontend/src/components/sidebar/Sidebar.tsx:12:import { useVirtualizer } from \"@tanstack/react-virtual\";",
    reply: "The tree now flattens into rows; only the visible rows render. Moving the row builder into `lib/tree.ts`",
    minutesAgo: 6,
    end: "working",
  },
  "s-2": {
    prompt: "Port the grid renderer to libghostty-vt.",
    intro: "The bindings are in place; building the playground to check the renderer links.",
    command: "zig version",
    output: "0.15.1",
    reply: "zig build -Doptimize=ReleaseFast",
    minutesAgo: 4,
    end: "permission",
  },
  "s-3": {
    prompt: "Fix the resize race in the terminal actor.",
    intro: "Reproducing it with the race detector first.",
    command: "go test -race ./internal/store/terminal/",
    output: "ok  \tgithub.com/alexwaumann/code-foundry/internal/store/terminal\t1.412s",
    reply: "Fixed: the actor applies a resize only after the pending writes drain. The race test passes.",
    minutesAgo: 100,
    end: "done",
  },
  "s-4": {
    prompt: "Investigate the flaky e2e run on CI.",
    intro: "Looking at the last failed run's logs.",
    command: "gh run view --log-failed",
    output: "e2e/app.spec.ts:120 › connection budget: timed out",
    reply: "",
    minutesAgo: 18,
    end: "cut",
    exitCode: 139,
  },
  "s-6": {
    prompt: "Tidy my zshrc: drop the unused plugins.",
    intro: "Checking which plugins are loaded.",
    command: "grep -n plugins ~/.zshrc",
    output: "12:plugins=(git z fzf docker kubectl)",
    reply: "Removed docker and kubectl from the plugin list; nothing else references them.",
    minutesAgo: 61,
    end: "done",
  },
};

export class World {
  readonly startedAt = Date.now();
  terms = new Map<string, MockTerm>();
  projects = new Map<string, MockProject>();
  threads = new Map<string, MockThread>();
  workspaces = new Map<string, MockWorkspace>();
  /** EventService: every hub below tees into this one, so its order is publish order. */
  readonly events = new Hub<{ source: EventSource; event: EventInit }>();
  readonly termEvents = new Hub<TerminalEventInit>((v) => this.events.publish({ source: EventSource.TERMINAL, event: { event: { case: "terminal", value: v } } }));
  readonly projectEvents = new Hub<ProjectEventInit>((v) => this.events.publish({ source: EventSource.PROJECT, event: { event: { case: "project", value: v } } }));
  readonly workspaceEvents = new Hub<WorkspaceEventInit>((v) => this.events.publish({ source: EventSource.WORKSPACE, event: { event: { case: "workspace", value: v } } }));
  readonly threadListEvents = new Hub<ThreadListEventInit>((v) => {
    this.events.publish({ source: EventSource.THREAD_LIST, event: { event: { case: "threadList", value: v } } });
    // The pages it owned have no owner now: the page source says so, as the daemon's (api/page_events.go).
    if (v.event?.case === "removedId") this.pages.publish({ removedThread: v.event.value });
  });
  readonly intents = new Hub<UiIntentInit>((v) => this.events.publish({ source: EventSource.UI, event: { event: { case: "ui", value: v } } }));
  readonly gitopsEvents = new Hub<GitOpsEventInit>((v) => this.events.publish({ source: EventSource.GITOPS, event: { event: { case: "gitops", value: v } } }));
  /** Who owns each page file and the user's answers (mock/pages.ts); server.ts gives it the files. */
  readonly pages = new MockPages();
  /** Threads' conversations (mock/thread.ts); the EventService thread source carries their pending requests. */
  readonly logs: MockThreadLogs = new MockThreadLogs(
    {
      worktreeOf: (id) => this.thread(id).worktreePath,
      modelOf: (id) => this.thread(id).model,
      isConnected: (id) => this.thread(id).state === ThreadState.CONNECTED,
      heldBySetup: (id, m) => this.heldBySetup(id, m),
      start: (id, ready) => {
        this.startThread(id, ready);
      },
      setStatus: (id, status, reason) => {
        const s = this.thread(id);
        const pu = this.passUpOverlay.get(id);
        if (pu) {
          pu.raw = { status, reason };
          this.showPassUp(s, pu);
        } else this.setStatus(s, status, reason);
        s.lastActivityAt = new Date();
        this.publishThread(s);
      },
      passUp: (id, question) => {
        const s = this.thread(id);
        const pu = this.passUpOverlay.get(id);
        if (question === null) {
          if (!pu) return;
          this.passUpOverlay.delete(id);
          s.busyUnderPassUp = false;
          this.setStatus(s, pu.raw.status, pu.raw.reason);
        } else {
          const next = { question, raw: pu?.raw ?? { status: s.status, reason: s.statusReason } };
          this.passUpOverlay.set(id, next);
          this.showPassUp(s, next);
        }
        this.publishThread(s);
      },
      setModel: (id, model) => {
        const s = this.thread(id);
        s.model = model;
        this.publishThread(s);
      },
      setPermission: (id, permission) => {
        const s = this.thread(id);
        s.permissionMode = permissionModes[permission] ?? s.permissionMode;
        this.publishThread(s);
      },
      setEffort: (id, effort, pending) => {
        const s = this.thread(id);
        s.effort = effort;
        s.effortPending = pending;
        this.publishThread(s);
      },
      statusOf: (id) => this.passUpOverlay.get(id)?.raw.status ?? this.thread(id).status,
      reasonOf: (id) => this.passUpOverlay.get(id)?.raw.reason ?? this.thread(id).statusReason,
      refuseTranscriptMissing: (id) => {
        this.refuseTranscriptMissing(id);
      },
      recordResult: (id, model) => {
        const s = this.thread(id);
        recordResult(s, model);
        this.publishThread(s);
      },
      contextTokensOf: (id) => this.thread(id).contextTokens,
      isStarting: (id) => this.thread(id).state === ThreadState.STARTING,
      recordCompaction: (id, tokens) => {
        const s = this.thread(id);
        recordCompaction(s, tokens);
        this.publishThread(s);
      },
      themeCard: (id) => this.themes.cardOf(id),
      setThemeSlot: (scheme, id) => {
        this.settings.update({ [`appearance.theme_${scheme}`]: id });
      },
      agentsChanged: (id) => {
        const s = this.threads.get(id);
        if (s) this.publishThread(s);
      },
    },
    (ev) => this.events.publish({ source: EventSource.THREAD, event: { event: { case: "thread", value: ev } } }),
  );
  /** git.*, pr.*, worktree.open.editor, worktree.reveal, view.open.url (mock/gitops.ts). */
  readonly gitops = new MockGitOps((e) => this.gitopsEvents.publish(e));
  readonly settings = new MockSettings(
    () => this.declaredRegistry().map((e) => e.cmd),
    (snap) => {
      this.convertLayoutOnModeChange();
      this.events.publish({ source: EventSource.SETTINGS, event: { event: { case: "settings", value: { event: { case: "snapshot", value: snap } } } } });
      // Like the daemon: a new cache TTL moves every expiry, so those threads are republished.
      for (const s of this.threads.values()) if (s.lastResultAt) this.publishThread(s);
      // And a new plugins.registries re-reads Browse (internal/daemon/plugin_registry.go).
      this.plugins.registry.settingsChanged();
      this.emberSettingsChanged();
      this.dictation.settingsChanged();
    },
  );
  /** Agent search and the search history (mock/agentSearch.ts; SearchService). */
  readonly searches = new MockSearches({
    publishActivity: (v) => this.events.publish({ source: EventSource.SEARCH, event: { event: { case: "search", value: v } } }),
    thread: (id) => {
      const t = this.threads.get(id);
      return t ? { name: t.name, archived: t.archivedAt !== null } : undefined;
    },
    items: (id) => (this.threads.has(id) ? this.logs.snapshotValue(id).items : []),
    promote: (question, firstMessage) => this.createThread("", HOME, this.threadDefaults().model, this.threadDefaults().effort, { name: "", autoNamed: true, nameIn: 2, pendingName: question.slice(0, 40), firstMessage: { text: firstMessage, attachments: [], composerText: "" } }).id,
  });
  /** Dictation (mock/dictation.ts; DictationService): enabled is dictation.enabled, the rest scripted. */
  readonly dictation = new MockDictation({
    enabled: () => this.settings.value("dictation.enabled") === "true",
    setEnabled: (on) => {
      this.settings.update({ "dictation.enabled": on ? "true" : "false" });
    },
    emit: (name) => this.emit({ intent: { case: "showView", value: { name } } }),
  });
  /**
   * Ember's status and task board (mock/ember.ts; EmberService). Enabled is ember.enabled;
   * turning it on adds the resident thread and the board's worker threads.
   */
  readonly ember = new MockEmber({
    enabled: () => this.settings.value("ember.enabled") === "true",
    epochContextTokens: () => Number(this.settings.value("ember.epoch_context_tokens")),
    residentId: () => (this.threads.has(EMBER_THREAD) ? EMBER_THREAD : ""),
    thread: (id) => {
      const s = this.threads.get(id);
      return s && { name: s.name, state: s.state, status: s.status, statusReason: s.statusReason, createdAt: s.createdAt, lastActivityAt: s.lastActivityAt, archived: s.archivedAt !== null };
    },
    children: (id) =>
      [...this.threads.values()]
        .filter((t) => t.createdBy === id)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
        .map((t) => t.id),
    createdBy: (id) => this.threads.get(id)?.createdBy ?? "",
  });
  /** The ember.* settings the board shows, as last published (emberSettingsChanged). */
  private emberSettings = "";
  /** The worker card scenario last set up and how many steps it took (addWorkerCard, stepWorkerCard). */
  private workerCard: { state: WorkerCardState; step: number } = { state: "live", step: 0 };
  /** The backdrops folder (mock/backdrops.ts); imports select through settings. */
  readonly backdrops = new MockBackdrops(this.settings);
  /** Actions and their runs (mock/actions.ts); terminal runs are kind=action terminals here. */
  readonly actions = new MockActions({
    publish: (v) => this.events.publish({ source: EventSource.ACTION, event: { event: { case: "action", value: v } } }),
    projects: () => [...this.projects.values()].map((r) => ({ id: r.id, name: r.name, worktrees: r.worktrees.map((w) => w.path) })),
    thread: (id) => {
      const s = this.threads.get(id);
      if (!s) return undefined;
      const checkouts: Record<string, string> = {};
      for (const c of this.checkoutsOf(s)) if (c.path && !c.missing) checkouts[c.projectId] = c.path;
      return { projectId: s.projectId, worktreePath: s.worktreePath, checkouts };
    },
    startTerminal: (argv, cwd, labels) => this.create(argv, cwd, labels, "action").id,
    openTerminalTab: (id, thread) => {
      this.openTerminalTab(id, thread);
    },
    write: (id, text) => {
      const t = this.terms.get(id);
      if (t?.state === TerminalState.RUNNING) this.output(t, text);
    },
    exit: (id, code) => {
      if (this.terms.has(id)) this.kill(id, code);
    },
  });
  /** Plugins and the hello demo surface (mock/plugins.ts); the EventService plugin source. */
  readonly plugins = new MockPlugins({
    publish: (v) => this.events.publish({ source: EventSource.PLUGIN, event: { event: { case: "plugin", value: v } } }),
    emit: (i) => this.emit(i),
    threadExists: (id) => this.threads.has(id),
    sendToThread: (id, text) => {
      if (!this.threads.has(id)) throw new CommandError("notfound", `no thread ${id}`);
      this.logs.send(id, text, []);
    },
    registries: () => this.settings.value("plugins.registries"),
    hostVersion: () => this.update.status.currentVersion,
    openTab: (tab, focus, pane) => this.layout.apply({ op: "open_surface", tab, focus, ...(pane ? { pane } : {}) }, "", { keep_focus: !focus }).result,
  });
  /** The Skills marketplace (mock/skills.ts); the EventService skill source. */
  readonly skills = new MockSkills({
    publish: (v) => this.events.publish({ source: EventSource.SKILL, event: { event: { case: "skill", value: v } } }),
    startSetup: (ctx, name, dir, script) => this.startSkillSetup(ctx, name, dir, script),
  });
  /** The app memory (mock/memory.ts); the EventService memory source. */
  readonly memory = new MockMemory({
    publish: (v) => this.events.publish({ source: EventSource.MEMORY, event: { event: { case: "memory", value: v } } }),
    emit: (i) => this.emit(i),
  });
  /** The bell's notifications (mock/notifications.ts); the EventService notification source. */
  readonly notifications = new MockNotifications({
    publish: (v) => this.events.publish({ source: EventSource.NOTIFICATION, event: { event: { case: "notification", value: v } } }),
    hasThread: (id) => this.threads.has(id),
    send: (id, text) => {
      this.logs.send(id, text, []);
    },
    invoke: (name, args, ctx) => this.invoke(name, ctx, args, true),
    onScreen: (id) => {
      // As the daemon's command.ThreadOnScreen: unknown (no window loaded the layout) is not on screen.
      if (!this.layout.legacyImported) return false;
      const st = this.layout.state();
      const sp = st.spaces.find((x) => x.id === st.current_space);
      return !!sp && layoutPanes(sp.root).some((p) => (p.tabs ?? []).some((t) => t.kind === "thread" && t.thread === id));
    },
  });
  /** The window shell's layout (mock/layout.ts); LayoutService and the EventService layout source. */
  readonly layout = new MockLayout({
    publish: (v) => this.events.publish({ source: EventSource.LAYOUT, event: { event: { case: "layout", value: v } } }),
    applied: (op, result) => {
      this.endClosedTerminals(op, result);
    },
    smartPlacement: () => this.settings.value("layout.smart_placement") !== "false",
    threadsOpenAs: () => this.threadsOpenAs(),
    creators: () => {
      const out: Record<string, string> = {};
      for (const t of this.threads.values()) if (t.createdBy && this.threads.has(t.createdBy)) out[t.id] = t.createdBy;
      return out;
    },
  });
  /** The setting layout.threads_open_as as the daemon reads it (unknown: tabs). */
  private threadsOpenAs(): ThreadsOpenAs {
    const v = this.settings.value("layout.threads_open_as");
    return v === "panes" || v === "single" ? v : "tabs";
  }
  /** Whether this reset's home had the daemon's one-time step for the Panes default (simulateInstall). */
  private installStepDone = false;
  /**
   * POST /__mock/install?state=existing|fresh: the daemon's first start after Panes became the
   * default (internal/daemon/default_change.go, docs/notes/threads-open-as-3-default.md). A
   * reset is a new home, already on Panes. existing: a home from before whose settings do not
   * set layout.threads_open_as: tabs is written (no conversion: the layout is not touched) and
   * the one notice is posted. fresh: nothing. Once per reset, as the daemon's marker; a setting
   * already set is left alone and gets no notice.
   */
  simulateInstall(state: string): { wrote: boolean; noticeId: string } {
    if (state !== "existing" && state !== "fresh") throw new CommandError("invalid", "state is existing or fresh");
    if (this.installStepDone) return { wrote: false, noticeId: "" };
    this.installStepDone = true;
    if (state === "fresh" || "layout.threads_open_as" in this.settings.raw) return { wrote: false, noticeId: "" };
    this.settings.update({ "layout.threads_open_as": "tabs" });
    const n = this.notifications.post({
      source: APP_SOURCE,
      key: "threads-open-as-panes",
      title: "Threads can now open as panes",
      body: "A thread pane shows one thread with its diff, files and terminals beside it. Clicking another thread swaps them, so there are no thread tabs to manage. You are still on tabs: switch in Settings › Layout › Threads open as.",
      actions: [{ label: "Open settings", kind: "command", arg: "view.settings", args: { setting: "layout.threads_open_as" }, resolves: false }],
    });
    return { wrote: true, noticeId: n.id };
  }
  /** The mode the layout was last converted to (internal/daemon layout_mode.go). */
  private threadsOpenAsSeen: ThreadsOpenAs | null = null;
  /** Converts the layout when layout.threads_open_as changes to panes or single, before the change is published, as the daemon does. */
  private convertLayoutOnModeChange(): void {
    const mode = this.threadsOpenAs();
    const was = this.threadsOpenAsSeen ?? "panes";
    this.threadsOpenAsSeen = mode;
    if (mode !== was && mode !== "tabs") this.layout.apply({ op: "conform" });
  }
  /** The user's themes (mock/userThemes.ts); the EventService theme source. */
  readonly themes: MockThemes = new MockThemes({
    publish: (v) => this.events.publish({ source: EventSource.THEME, event: { event: { case: "theme", value: v } } }),
    slot: (scheme) => this.settings.values()[`appearance.theme_${scheme}`] ?? "",
    setSlot: (scheme, id) => this.settings.update({ [`appearance.theme_${scheme}`]: id }),
    setScheme: (scheme) => this.settings.update({ "appearance.theme": scheme }),
    card: (threadId, card) => {
      this.logs.showTheme(threadId, card);
    },
    emit: (intent) => {
      this.emit(intent);
    },
  });
  /** UpdateService (Phase 3d): publishes into the events hub as the update source. */
  readonly update = new MockUpdater(
    (v) => this.events.publish({ source: EventSource.UPDATE, event: { event: { case: "update", value: v } } }),
    () => this.restartCost(),
  );

  /** The daemon's command.RestartCostOf over the threads (ActiveThread: archiveInterrupts). */
  private restartCost(): RestartCost {
    const c: RestartCost = { threads: 0, midTurn: 0, agents: 0, shells: 0 };
    for (const s of this.threads.values()) {
      if (this.interrupts(s).why === "") continue;
      c.threads++;
      if (midTurn(s) !== "") c.midTurn++;
      if (s.state !== ThreadState.CONNECTED) continue;
      c.agents += agentCounts(this.logs.agentRunsOf(s.id)).backgroundAgentsRunning;
      c.shells += this.logs.shellsOf(s.id);
    }
    return c;
  }
  /** Phase 3a GitHub dashboards/activity and worktree details (mock/github.ts). */
  readonly gh = new GhWorld(
    (e) => this.events.publish(ghEvent(e)),
    (e) => this.projectEvents.publish(e),
  );
  /** EventService watchers that include UI intents (they count toward Emit's `delivered`). */
  uiEventWatchers = 0;
  /** ThreadService.StageAttachment uploads, by returned path. */
  attachments = new Map<string, { name: string; mimeType: string; size: number; pages: number }>();
  /** The bytes of staged PDFs, which ReadAttachment serves back (staged images read as the scripted PNG). */
  attachmentBytes = new Map<string, Uint8Array>();
  /** The setup state the next thread.new with background-setup stops in; "": it finishes at once (POST /__mock/thread-setup). */
  nextSetup = "";
  /** How long thread.new takes to create a worktree (ms). */
  worktreeDelayMs = 700;
  /** thread.move: how long placing and naming take (POST /__mock/thread/move-delay). */
  moveDelayMs = MOVE_MS;
  /** thread.move fails with this once it has placed and named, as a refused set_cwd (POST /__mock/thread/move-fail); null: it lands. */
  moveFail: string | null = null;
  /** terminal.new: how long it takes (ms), and whether its next run fails (the reason). POST /__mock/terminal/new. */
  terminalNewDelayMs = 0;
  terminalNewFail: string | null = null;
  /** Bumped by reset(), so a thread.new still sleeping from before a reset does nothing. */
  private generation = 0;
  invocations: Invocation[] = [];
  /** The files file.export writes (server.ts sets mock/files.ts's MockFiles). */
  exportDisk: ExportDisk | null = null;
  writes: { id: string; data: string }[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private seconds = 0;
  private nextId = 1;
  /** The next workspace's number: never reused, so a removal frees no id. */
  private nextWorkspace = 1;

  constructor() {
    // Like the daemon: the theme slots list the user's themes first (store/usertheme).
    this.settings.userThemes = (scheme) => this.themes.choices(scheme);
    this.reset();
  }

  reset(): void {
    this.emberLive = false;
    this.pages.reset();
    for (const t of this.terms.values()) t.attach.publish("end");
    this.terms.clear();
    this.projects.clear();
    this.workspaces.clear();
    this.nextWorkspace = 1;
    this.invocations = [];
    this.attachments.clear();
    this.attachmentBytes.clear();
    this.logs.reset();
    this.passUpOverlay.clear();
    this.worktreeDelayMs = 700;
    this.nextSetup = "";
    this.terminalNewDelayMs = 0;
    this.terminalNewFail = null;
    this.moveFail = null;
    this.moveDelayMs = MOVE_MS;
    this.generation++;
    this.gitops.reset();
    this.settings.reset();
    this.backdrops.reset();
    this.writes = [];
    this.nextId = 1;
    for (const r of initialProjects()) this.projects.set(r.id, r);
    this.gh.reset();
    this.plugins.reset();
    this.skills.reset();
    this.memory.reset();
    this.notifications.reset();
    this.themes.reset();
    this.layout.reset();
    // The setting is back to its default (Panes, a new home's), which the empty layout already
    // conforms to: the next switch away from it is seen as one.
    this.threadsOpenAsSeen = this.threadsOpenAs();
    this.installStepDone = false;
    const started = new Date(Date.now() - 42 * 60_000);
    // A shell terminal.new started on the Projects page for feat/sidebar (worktree-owned).
    this.addTerm({ id: "t-top", argv: ["top"], cwd: `${CFW}/feat-sidebar`, title: "", kind: "top", labels: shellLabels("", "repo-cf", `${CFW}/feat-sidebar`), startedAt: started });
    // A shell terminal.new started in thread s-1 (thread-owned: a tab linked to s-1).
    this.addTerm({ id: "t-s1-shell", argv: ["/bin/zsh", "-l"], cwd: CF, title: "", kind: "shell", labels: shellLabels("s-1", "repo-cf", CF), startedAt: started });
    // Threads in every state, each with a short history (SEEDS).
    this.threads.clear();
    const ago = (min: number) => new Date(Date.now() - min * 60_000);
    this.addThread({ id: "s-1", projectId: "repo-cf", worktreePath: CF, name: "Refactor sidebar tree", model: "claude-opus-5-5[1m]", effort: "high", status: ThreadStatus.BUSY, statusReason: "working: Refactor sidebar tree", busyTool: S1_BUSY_TOOL, createdAt: ago(42), usage: sampleUsage() });
    this.addThread({ id: "s-2", projectId: "repo-gp", worktreePath: GP, name: "Port renderer", model: "claude-sonnet-5-5[1m]", effort: "", status: ThreadStatus.NEEDS_ATTENTION, statusReason: `permission: Bash ${SEEDS["s-2"]?.reply ?? ""}`, statusChangedAt: ago(3), createdAt: ago(40) });
    this.addThread({ id: "s-3", projectId: "repo-cf", worktreePath: `${CFW}/fix-resize`, name: "Fix resize race", model: "claude-opus-5-5[1m]", effort: "medium", state: ThreadState.DISCONNECTED, disconnectReason: "idle", createdAt: ago(300), lastActivityAt: ago(95), usage: pageUsage("s-3") });
    this.addThread({ id: "s-4", projectId: "repo-cf", worktreePath: `${CFW}/feat-sidebar`, name: "Investigate flaky e2e", model: "claude-4.5-haiku[1m]", effort: "", state: ThreadState.DISCONNECTED, disconnectReason: "crashed", exitCode: 139, createdAt: ago(200), lastActivityAt: ago(17), usage: pageUsage("s-4") });
    this.addThread({ id: "s-5", projectId: "repo-cf", worktreePath: `${CFW}/feat-sidebar`, name: "Write thread docs", model: "claude-opus-5-5[1m]", effort: "low", state: ThreadState.STARTING, settleIn: 8, createdAt: ago(0) });
    this.addThread({ id: "s-6", projectId: "repo-dot", worktreePath: `${HOME}/dotfiles`, name: "Tidy zshrc", model: "claude-sonnet-5-5[1m]", effort: "", state: ThreadState.CLOSING, settleIn: 8, createdAt: ago(60) });
    // Archived 90 min ago (the sidebar's Archived section, collapsed by default).
    this.addThread({ id: "s-7", projectId: "repo-cf", worktreePath: CF, name: "Spike a canvas sidebar", model: "claude-sonnet-5-5[1m]", effort: "", state: ThreadState.DISCONNECTED, disconnectReason: "closed", status: ThreadStatus.NEEDS_ATTENTION, statusReason: "finished", statusChangedAt: ago(95), createdAt: ago(600), lastActivityAt: ago(95), archivedAt: ago(90) });
    // Snoozed (the sidebar's Snoozed section, collapsed by default): s-8 wakes in 2.5 h (a
    // finished turn, so it does not count as attention while snoozed), s-9 in 4 days.
    const later = (min: number) => new Date(Date.now() + min * 60_000);
    this.addThread({ id: "s-8", projectId: "repo-cf", worktreePath: CF, name: "Refactor the gh poller", model: "claude-sonnet-5-5[1m]", effort: "", state: ThreadState.DISCONNECTED, disconnectReason: "closed", status: ThreadStatus.NEEDS_ATTENTION, statusReason: "finished", statusChangedAt: ago(30), createdAt: ago(500), lastActivityAt: ago(30), snoozedUntil: later(150) });
    this.addThread({ id: "s-9", projectId: "repo-gp", worktreePath: GP, name: "Bump wails to v3.1", model: "claude-opus-5-5[1m]", effort: "medium", state: ThreadState.DISCONNECTED, disconnectReason: "closed", createdAt: ago(450), lastActivityAt: ago(20), snoozedUntil: later(4 * 24 * 60 + 60) });
    // The hello plugin's own assistant thread and clock terminal (its demo's Assistant and
    // Shell tabs; docs/notes/plugins-6-thread-terminal.md): hidden from the user's lists.
    this.addThread({ id: HELLO_THREAD, projectId: "", worktreePath: `${HOME}/.code-foundry/plugin-data/hello`, name: "Hello assistant", model: "claude-haiku-5-5[1m]", effort: "low", state: ThreadState.DISCONNECTED, disconnectReason: "idle", status: ThreadStatus.NEEDS_ATTENTION, statusReason: "finished", statusChangedAt: ago(2), createdAt: ago(3), lastActivityAt: ago(2), owner: "plugin:hello", usage: sampleUsage() });
    this.addTerm({ id: HELLO_TERMINAL, argv: ["sh", "-c", "while true; do date; sleep 2; done"], cwd: `${HOME}/.code-foundry/plugin-data/hello`, title: "", kind: "clock", labels: { kind: "plugin", plugin: "hello", title: "Clock" }, startedAt: ago(3) });
    for (const [id, h] of Object.entries(SEEDS)) if (h) this.logs.seed(id, h);
    // Republish so connected watchers converge on the reset state.
    for (const t of this.terms.values()) this.termEvents.publish({ event: { case: "updated", value: this.terminalMsg(t) } });
    for (const r of this.projects.values()) this.projectEvents.publish({ event: { case: "projectUpdated", value: this.projectMsg(r) } });
    this.workspaceEvents.publish(this.workspaceSnapshot());
    this.threadListEvents.publish(this.threadListSnapshot());
    this.actions.reset();
    this.update.reset();
    this.dictation.reset();
    this.searches.reset();
    this.emberSettings = this.emberSettingsKey();
    this.ember.reset();
  }

  private emberSettingsKey(): string {
    return `${this.settings.value("ember.enabled")}|${this.settings.value("ember.epoch_context_tokens")}`;
  }

  /** Ember's resident thread is added on a turn (POST /__mock/ember?enabled=true&live=true): mock/emberChat.ts scriptEmberLive. */
  emberLive = false;

  /** ember.enabled on adds the resident thread and its workers; a change to what the board shows republishes it. */
  private emberSettingsChanged(): void {
    const key = this.emberSettingsKey();
    if (key === this.emberSettings) return;
    this.emberSettings = key;
    if (this.settings.value("ember.enabled") === "true") this.addEmberWorkers();
    this.ember.changed();
  }

  // ---- Workspaces ---------------------------------------------------------------

  /** <config home>/workspaces/<id>. */
  managedDirOf(w: MockWorkspace): string {
    return `${HOME}/.code-foundry/workspaces/${w.id}`;
  }

  /** Where a thread whose primary is the workspace runs: its root, else its managed dir. */
  workspaceDirOf(w: MockWorkspace): string {
    return w.rootPath || this.managedDirOf(w);
  }

  /**
   * WorkspaceService's Workspace (docs/notes/workspaces-v2-2-workspaces.md): member project
   * ids sorted, root, default primary, managed dir, and what the managed dir holds (the
   * instructions file, a rooted workspace's under its root; the skills).
   */
  workspaceMsg(w: MockWorkspace): WorkspaceInit {
    return {
      id: w.id,
      name: w.name,
      members: [...w.members].sort(),
      rootPath: w.rootPath,
      defaultPrimary: w.defaultPrimary,
      managedDir: this.managedDirOf(w),
      instructions: w.instructions ? `${this.workspaceDirOf(w)}/${w.instructions}` : "",
      skills: [...w.skills].sort(),
      createdAt: timestampFromDate(w.createdAt),
    };
  }

  private publishWorkspace(w: MockWorkspace): void {
    this.workspaceEvents.publish({ event: { case: "updated", value: this.workspaceMsg(w) } });
  }

  workspaceSnapshot(): WorkspaceEventInit {
    const list = [...this.workspaces.values()].sort((a, b) => a.name.localeCompare(b.name));
    return { event: { case: "snapshot", value: { workspaces: list.map((w) => this.workspaceMsg(w)) } } };
  }

  /** A project by id or (unique) name, like the daemon's project refs. */
  private projectRef(ref: string): MockProject {
    const r = this.projects.get(ref) ?? [...this.projects.values()].find((x) => x.name === ref);
    if (!r) throw new CommandError("notfound", `project ${ref} not found`);
    return r;
  }

  /**
   * Scenario: "Worktrees without threads" on a project's page. Three leftovers, as the
   * daemon leaves them: cf/perf-spike (made by the app, 3 commits not in origin/main, its
   * thread archived 12 days ago), cf/old-copy (made by the app, 4 uncommitted files, its
   * commits landed, its thread archived 3 weeks ago) and exp/shaders (made outside the app,
   * clean, merged). `withClean`: also cf/usage-polish, made by the app, clean and merged with no
   * thread (what project.worktree.cleanup removes). POST /__mock/leftovers. Idempotent.
   */
  addLeftovers(projectRef: string, withClean: boolean): string[] {
    const project = this.projectRef(projectRef);
    requireGit(project, "leftover worktrees");
    const root = `${WORKTREE_ROOT}/${project.githubSlug || `_local/${project.name}`}`;
    const base = `origin/${project.defaultBranch || "main"}`;
    const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000);
    const add = (w: MockWorktree) => {
      if (project.worktrees.some((x) => x.path === w.path)) return;
      project.worktrees.push(w);
      this.projectEvents.publish({ event: { case: "worktreeUpdated", value: this.worktreeMsg(project.id, w) } });
    };
    const spike = `${root}/cf-perf-spike`;
    const copy = `${root}/cf-old-copy`;
    const shaders = `${project.path}-shaders`;
    add({ path: spike, branch: "cf/perf-spike", head: "5p1ke000", isMain: false, managed: true, status: clean({ upstream: "origin/cf/perf-spike", baseRef: base, baseAhead: 3, baseBehind: 9 }) });
    add({ path: copy, branch: "cf/old-copy", head: "01dc0b1e", isMain: false, managed: true, status: clean({ upstream: "", modified: 2, untracked: 2, dirty: true, baseRef: base, baseAhead: 0, baseBehind: 30 }) });
    add({ path: shaders, branch: "exp/shaders", head: "5had3r50", isMain: false, managed: false, status: clean({ upstream: "", baseRef: base, baseAhead: 0, baseBehind: 4 }) });
    const out = [spike, copy, shaders];
    if (withClean) {
      const polish = `${root}/cf-usage-polish`;
      add({ path: polish, branch: "cf/usage-polish", head: "9011sh00", isMain: false, managed: true, status: clean({ upstream: "", baseRef: base }) });
      out.push(polish);
    }
    const archived: [string, string, string, number][] = [
      ["s-lo-spike", "Profile the renderer", spike, 12],
      ["s-lo-copy", "Copy the old settings page", copy, 21],
    ];
    for (const [id, name, worktreePath, days] of archived) {
      if (this.threads.has(id)) continue;
      const t = this.addThread({ id, projectId: project.id, worktreePath, name, model: "claude-sonnet-5-5[1m]", effort: "", state: ThreadState.DISCONNECTED, disconnectReason: "closed", status: ThreadStatus.IDLE, statusReason: "finished", statusChangedAt: daysAgo(days), createdAt: daysAgo(days + 2), lastActivityAt: daysAgo(days), archivedAt: daysAgo(days) });
      this.publishThread(t);
    }
    this.gh.setCardDetail(project.id, copy, [
      { path: "gui/frontend/src/lib/tree.ts", added: 12, deleted: 4, uncommitted: true },
      { path: "docs/notes/sidebar.md", added: 3, deleted: 1, uncommitted: true },
      { path: "scratch.txt", added: 3, deleted: 0, uncommitted: true },
      { path: "notes/todo.md", added: 4, deleted: 0, uncommitted: true },
    ]);
    return out;
  }

  /** Why the daemon's cleanupHold keeps a worktree: a thread on it, a running terminal, a workspace; "" for nothing. */
  private cleanupHold(path: string): string {
    const thread = this.threadsIn([path])[0];
    if (thread) return thread.name ? `thread ${thread.name} is on it` : "a thread is on it";
    for (const t of this.terms.values()) {
      if (t.state === TerminalState.RUNNING && (t.labels[LABEL_WORKTREE] === path || t.cwd === path || t.cwd.startsWith(`${path}/`))) return "a terminal is open in it";
    }
    // Like the daemon's checkoutThreads: another thread's checkout holds it too.
    for (const t of this.threads.values()) {
      if (t.archivedAt !== null) continue;
      if (this.checkoutsOf(t).some((c) => !c.missing && c.path === path)) return t.name ? `thread ${t.name} is on it` : "a thread is on it";
    }
    return "";
  }

  /** ProjectService.CleanupWorktrees: what project.worktree.cleanup removes (dry: only says so) and what it keeps, with why. */
  cleanupWorktrees(projectRef: string, path: string, dry: boolean): { removed: MockWorktree[]; skipped: { w: MockWorktree; reason: string }[] } {
    const project = this.projectRef(projectRef);
    requireGit(project, "a cleanup");
    const candidates = path ? project.worktrees.filter((w) => w.path === path) : project.worktrees.filter((w) => !w.isMain);
    if (path && candidates.length === 0) throw new CommandError("notfound", `worktree ${path} in project ${project.name}`);
    const out: { removed: MockWorktree[]; skipped: { w: MockWorktree; reason: string }[] } = { removed: [], skipped: [] };
    for (const w of candidates) {
      const reason = !mergedClean(w) ? verdictReason(w) : this.cleanupHold(w.path);
      if (reason) {
        out.skipped.push({ w, reason });
        continue;
      }
      if (!dry) this.dropWorktree(w.path);
      out.removed.push(w);
    }
    return out;
  }

  /**
   * ProjectService.CleanupWorktrees as internal/api/project_cleanup.go: only what goes (or
   * would), each with its kind; with a path, a real run that keeps it fails with why.
   */
  cleanupWorktreesMsg(projectRef: string, path: string, dry: boolean) {
    const project = this.projectRef(projectRef);
    const res = this.cleanupWorktrees(projectRef, path, dry);
    const kept = res.skipped[0];
    if (path && !dry && res.removed.length === 0 && kept) throw new ConnectError(`${kept.w.branch} was not removed: ${kept.reason}`, Code.FailedPrecondition);
    return { projectId: project.id, removed: res.removed.map((w) => ({ worktree: this.worktreeMsg(project.id, w), reason: removedReason(w), kind: removedKind(w) })) };
  }

  /**
   * ThreadService.CheckPlacement like the daemon's (thread/placement_check.go), simplified:
   * a branch with a slash is used as is, any other non-empty one too (no naming settings
   * here), "" is named at create; per project an existing worktree on the branch is
   * shared, a main checkout on it or a default path holding another branch refuses, else
   * a new worktree at the default path. Checkout mode shares each project's own checkout.
   */
  checkPlacement(refs: readonly string[], branch: string, checkoutMode: boolean) {
    const projects = refs.map((r) => this.projects.get(r) ?? [...this.projects.values()].find((p) => p.name === r));
    if (projects.length === 0) throw new ConnectError("invalid argument: a project is required", Code.InvalidArgument);
    const list = projects.map((p, i) => {
      if (!p) throw new ConnectError(`invalid argument: no project "${refs[i] ?? ""}"`, Code.InvalidArgument);
      return p;
    });
    list.sort((a, b) => (a.id < b.id ? -1 : 1));
    const main = (p: MockProject) => p.worktrees.find((w) => w.isMain) ?? p.worktrees[0];
    const base = (p: MockProject) => ({ projectId: p.id, projectName: p.name });
    if (checkoutMode) {
      return {
        members: list.map((p) => ({ ...base(p), outcome: p.git === false ? PlacementOutcome.FOLDER : PlacementOutcome.SHARE, path: main(p)?.path ?? p.path, branch: main(p)?.branch ?? "" })),
      };
    }
    const git = list.filter((p) => p.git !== false);
    if (git.length === 0) {
      const first = list.find((p) => p.id === projects[0]?.id) ?? list[0];
      const message = `failed precondition: ${first?.name ?? ""} is not a git repository; threads run in its current checkout`;
      return { members: list.map((p) => ({ ...base(p), outcome: PlacementOutcome.REFUSED, message })) };
    }
    const b = branch.trim();
    return {
      branch: b,
      branchNamedAtCreate: b === "",
      members: list.map((p) => {
        if (p.git === false) return { ...base(p), outcome: PlacementOutcome.FOLDER, path: main(p)?.path ?? p.path };
        if (!b) return { ...base(p), outcome: PlacementOutcome.NEW };
        const want = this.worktreePathFor(p, b);
        const onBranch = p.worktrees.find((w) => !w.isMain && !w.detached && w.branch === b);
        if (onBranch) return { ...base(p), outcome: PlacementOutcome.SHARE, path: onBranch.path, branch: b };
        const m = main(p);
        if (m && m.branch === b) {
          return { ...base(p), outcome: PlacementOutcome.REFUSED, message: `failed precondition: ${p.name}'s main checkout at ${m.path} is on ${b}; switch it to another branch, or start the thread in place (--new-worktree=false)` };
        }
        const taken = p.worktrees.find((w) => w.path === want);
        if (taken) {
          const head = taken.detached || !taken.branch ? `a detached HEAD at ${taken.head.slice(0, 7)}` : taken.branch;
          return { ...base(p), outcome: PlacementOutcome.REFUSED, message: `failed precondition: ${p.name}'s worktree for ${b} at ${want} has ${head} checked out now; switch it back to ${b}, or pick another branch` };
        }
        return { ...base(p), outcome: PlacementOutcome.NEW, path: want, branch: b };
      }),
    };
  }

  /** Where the daemon makes `project`'s worktree for `branch` (DefaultWorktreePath). */
  private worktreePathFor(project: MockProject, branch: string): string {
    return `${HOME}/.code-foundry/worktrees/${project.githubSlug || `_local/${project.name}`}/${branch.replace(/\//g, "-")}`;
  }

  /** A new worktree on `branch` in `project` (published), where the daemon would put it. */
  private addWorktree(project: MockProject, branch: string, baseRef: string): MockWorktree {
    requireGit(project, "a new worktree");
    const w: MockWorktree = {
      path: this.worktreePathFor(project, branch),
      branch,
      head: "c0ffee00",
      isMain: false,
      status: clean({ upstream: "", baseRef }),
    };
    project.worktrees.push(w);
    this.projectEvents.publish({ event: { case: "worktreeUpdated", value: this.worktreeMsg(project.id, w) } });
    return w;
  }

  /**
   * workspace.new like the daemon: names unique whatever their case ("workspace" is the
   * primary keyword), members by id or name, sorted; the default primary is `primary`, else
   * "workspace" for a rooted one (or one without projects), else the first project given.
   * Nothing on disk changes. Test control: POST /__mock/workspace (with instructions and
   * skills, as a thread would have written them).
   */
  addWorkspace(name: string, refs: readonly string[], o: { root?: string; primary?: string; instructions?: string; skills?: readonly string[] } = {}): MockWorkspace {
    const n = name.trim();
    if (!n) throw new CommandError("invalid", "argument \"name\": a workspace needs a name");
    if (n.toLowerCase() === "workspace") throw new CommandError("invalid", "\"workspace\" is reserved: it names a workspace's own folder as a primary");
    this.nameFree(n, "");
    const root = (o.root ?? "").trim();
    const given = refs.map((r) => this.projectRef(r.split(":")[0]?.trim() ?? "").id);
    if (given.length === 0 && !root) throw new CommandError("invalid", "a workspace needs at least one project or a root folder");
    const w: MockWorkspace = {
      id: `w-${String(this.nextWorkspace++).padStart(12, "0")}`,
      name: n,
      members: [...new Set(given)].sort(),
      rootPath: root,
      defaultPrimary: "workspace",
      instructions: o.instructions ?? "",
      skills: [...(o.skills ?? [])].sort(),
      createdAt: new Date(),
    };
    if (o.primary) w.defaultPrimary = this.primaryOf(w, o.primary);
    else if (!root && given[0]) w.defaultPrimary = given[0];
    this.workspaces.set(w.id, w);
    this.publishWorkspace(w);
    return w;
  }

  /** The daemon's nameFree: no other workspace has the name, whatever its case. */
  private nameFree(name: string, except: string): void {
    const other = [...this.workspaces.values()].find((w) => w.id !== except && w.name.toLowerCase() === name.toLowerCase());
    if (other) throw new CommandError("unavailable", `a workspace named "${other.name}" exists`);
  }

  /** A default primary ref: "workspace", or a member by id or name. */
  private primaryOf(w: MockWorkspace, ref: string): string {
    if (ref.trim().toLowerCase() === "workspace") return "workspace";
    const id = this.projectRef(ref.trim()).id;
    if (!w.members.includes(id)) throw new CommandError("unavailable", `${ref} is not in workspace ${w.name}`);
    return id;
  }

  private workspaceRef(ref: string): MockWorkspace {
    const w = this.workspaces.get(ref) ?? [...this.workspaces.values()].find((x) => x.name.toLowerCase() === ref.trim().toLowerCase());
    if (!w) throw new CommandError("notfound", `workspace ${ref} not found`);
    return w;
  }

  /** workspace.rename. */
  renameWorkspace(ref: string, name: string): MockWorkspace {
    const w = this.workspaceRef(ref);
    const n = name.trim();
    if (!n) throw new CommandError("invalid", "argument \"name\": a workspace needs a name");
    if (n.toLowerCase() === "workspace") throw new CommandError("invalid", "\"workspace\" is reserved: it names a workspace's own folder as a primary");
    this.nameFree(n, w.id);
    w.name = n;
    this.publishWorkspace(w);
    return w;
  }

  /** workspace.set-primary. */
  setWorkspacePrimary(ref: string, primary: string): MockWorkspace {
    const w = this.workspaceRef(ref);
    w.defaultPrimary = this.primaryOf(w, primary);
    this.publishWorkspace(w);
    return w;
  }

  /** Test control: a fresh install, with no projects, workspaces, threads or terminals. POST /__mock/empty. */
  empty(): void {
    for (const [id, t] of this.terms) {
      t.attach.publish("end");
      this.termEvents.publish({ event: { case: "removedId", value: id } });
    }
    this.terms.clear();
    this.threads.clear();
    this.workspaces.clear();
    this.nextWorkspace = 1;
    for (const id of [...this.projects.keys()]) {
      this.actions.removeProject(id);
      this.projectEvents.publish({ event: { case: "projectRemovedId", value: id } });
    }
    this.projects.clear();
    this.workspaceEvents.publish(this.workspaceSnapshot());
    this.threadListEvents.publish(this.threadListSnapshot());
  }

  /** Test control: `count` connected project threads with `status` in `project`'s main worktree. POST /__mock/threads. */
  addThreads(project: string, count: number, status: ThreadStatus, prefix: string): MockThread[] {
    const r = this.projectRef(project);
    const path = r.worktrees.find((w) => w.isMain)?.path ?? r.path;
    const out: MockThread[] = [];
    for (let i = 1; i <= count; i++) {
      const s = this.addThread({ id: `s-t-${String(this.nextId++)}`, projectId: r.id, worktreePath: path, name: `${prefix} ${String(i)}`, model: "claude-4.5-haiku[1m]", effort: "", status, createdAt: new Date() });
      this.publishThread(s);
      out.push(s);
    }
    return out;
  }

  /**
   * Scenario: one thread per status kind the sidebar distinguishes (lib/thread statusKind),
   * with captured reasons and staggered statusChangedAt. POST /__mock/status-kinds.
   * Idempotent. Not in the default world, whose rows e2e pins.
   */
  addStatusKinds(): string[] {
    const ago = (min: number) => new Date(Date.now() - min * 60_000);
    const A = ThreadStatus.NEEDS_ATTENTION;
    const D = ThreadState.DISCONNECTED;
    type Kind = Partial<MockThread> & Pick<MockThread, "id" | "name" | "status" | "statusReason"> & { min: number };
    const kinds: Kind[] = [
      { id: "s-k-approval", name: "Run the migration script", status: A, statusReason: "waiting for approval: Bash", min: 2 },
      { id: "s-k-question", name: "Pick a color palette", status: A, statusReason: "question: Which color do you prefer?", min: 6 },
      { id: "s-k-plan", name: "Plan the settings page", status: A, statusReason: "plan: Claude has written up a plan and is ready to execute. Would you like to proceed?", min: 1 },
      { id: "s-k-finished", name: "Summarize the changelog", status: A, statusReason: "finished", min: 12 },
      { id: "s-k-error", name: "Try the new model", status: A, statusReason: "error: model_not_found", min: 20 },
      { id: "s-k-busy", name: "Index the docs", status: ThreadStatus.BUSY, statusReason: "running Bash", busyTool: "Bash make check", min: 0.5 },
      { id: "s-k-idle", name: "Review lint rules", status: ThreadStatus.IDLE, statusReason: "at prompt", min: 50 },
      { id: "s-k-interrupted", name: "Migrate the config loader", status: ThreadStatus.ERROR, statusReason: "interrupted", min: 35, state: D, disconnectReason: "daemon stopped" },
      { id: "s-k-asked-before-restart", name: "Choose sidebar density", status: A, statusReason: "question: Which density should the sidebar use?", min: 90, state: D, disconnectReason: "daemon restarted" },
    ];
    const out: string[] = [];
    for (const { min, ...k } of kinds) {
      out.push(k.id);
      if (this.threads.has(k.id)) continue;
      const s = this.addThread({ projectId: "repo-cf", worktreePath: CF, model: "claude-4.5-haiku[1m]", effort: "medium", createdAt: ago(min + 5), lastActivityAt: ago(min), statusChangedAt: ago(min), ...k });
      this.publishThread(s);
    }
    return out;
  }

  /**
   * Scenario: the snooze holds (docs/notes/snooze-holds-archive-refuses.md): another thread's
   * message started snoozed s-8, which works and stays snoozed; and a snoozed thread asking for
   * a permission, which is under Needs you. POST /__mock/snooze-holds. Idempotent; returns the
   * two ids. Not in the default world, whose rows e2e pins.
   */
  /**
   * Scenario: a lead with three workers (mock/workerCard.ts, docs/notes/worker-card.md):
   * s-wl-lead and its workers s-wl-1..3, created by it (so out of the sidebar), in `state`.
   * POST /__mock/workers?state=live|needs|frozen. Replaces them when they exist; returns the
   * lead's id. Held, so the clock leaves their statuses alone.
   */
  addWorkerCard(state: WorkerCardState): string {
    const ago = (min: number) => new Date(Date.now() - min * 60_000);
    this.workerCard = { state, step: 0 };
    // A scenario that starts with fewer workers than the last one set up: the others go.
    for (const w of WORKERS) {
      if (workerPlans(state).some((p) => p.id === w.id)) continue;
      if (this.threads.delete(w.id)) this.threadListEvents.publish({ event: { case: "removedId", value: w.id } });
    }
    for (const p of workerPlans(state)) {
      const status = p.state === "working" ? ThreadStatus.BUSY : ThreadStatus.NEEDS_ATTENTION;
      const statusReason = p.state === "working" ? "working" : p.state === "needs" ? "permission: Bash rm -rf dist" : "finished";
      this.threads.delete(p.id);
      const s = this.addThread({ id: p.id, projectId: "repo-cf", worktreePath: CF, name: p.name, model: "claude-sonnet-5-5[1m]", effort: "medium", status, statusReason,
        statusChangedAt: ago(p.atMin), createdAt: ago(p.createdMin), lastActivityAt: ago(p.atMin), createdBy: WORKER_LEAD, createdByName: "Ship the three fixes", held: true });
      this.publishThread(s);
    }
    this.threads.delete(WORKER_LEAD);
    this.passUpOverlay.delete(WORKER_LEAD);
    const lead = this.addThread({ id: WORKER_LEAD, projectId: "repo-cf", worktreePath: CF, name: "Ship the three fixes", model: "claude-sonnet-5-5[1m]", effort: "medium",
      status: ThreadStatus.IDLE, statusReason: "at prompt", statusChangedAt: ago(1), createdAt: ago(27), lastActivityAt: ago(1), held: true });
    this.logs.script(WORKER_LEAD, (sc) => {
      scriptLead(sc, state);
    });
    if (leadWorks(state)) {
      // Its turn is still running: the user's (running, next-turn), or on after passing a question up (passup-working).
      this.setStatus(lead, ThreadStatus.BUSY, "working");
    }
    if (passedUp(state)) {
      // The worker's question, passed up: the lead's ask in Needs you (mock/passUp.ts).
      this.logs.seedPassUp(WORKER_LEAD);
      lead.statusChangedAt = ago(3);
    }
    if (state === "passup-permission") {
      // W3's permission prompt, passed up by the app: the lead's in Needs you (mock/passUp.ts).
      this.logs.seedPassUpPermission(WORKER_LEAD);
      lead.statusChangedAt = ago(1);
    }
    this.publishThread(lead);
    return WORKER_LEAD;
  }

  /**
   * The step after the "live" worker card: its working worker finishes now and the lead's
   * turn for it lands in the open timeline (POST /__mock/workers/step), so the card updates
   * in place and one more reply stacks under it.
   */
  stepWorkerCard(): void {
    const { state, step } = this.workerCard;
    this.workerCard = { state, step: step + 1 };
    if (state === "running") {
      const plan = WORKERS[step];
      if (plan) {
        // The lead starts the next worker in the user's turn: the `thread new` row, then the thread.
        this.logs.script(WORKER_LEAD, (sc) => {
          scriptRunningStep(sc, step);
        }, true);
        const t = this.addThread({ id: plan.id, projectId: "repo-cf", worktreePath: CF, name: plan.name, model: "claude-sonnet-5-5[1m]", effort: "medium", status: ThreadStatus.BUSY,
          statusReason: "working", statusChangedAt: new Date(), createdAt: new Date(), lastActivityAt: new Date(), createdBy: WORKER_LEAD, createdByName: "Ship the three fixes", held: true });
        this.publishThread(t);
        return;
      }
      if (step === WORKERS.length) {
        this.logs.script(WORKER_LEAD, (sc) => {
          scriptRunningStep(sc, step);
        }, true);
        const lead = this.threads.get(WORKER_LEAD);
        if (lead) {
          this.setStatus(lead, ThreadStatus.IDLE, "at prompt");
          this.publishThread(lead);
        }
      }
      return;
    }
    if (state === "long") {
      // One more of W3's questions answered: a reply lands at the bottom, W3 works on.
      this.logs.script(WORKER_LEAD, (sc) => {
        scriptRound(sc, 100 + step, new Date());
      }, true);
      return;
    }
    const w = this.threads.get(WORKERS[2].id);
    if (w) {
      this.setStatus(w, ThreadStatus.NEEDS_ATTENTION, "finished");
      this.publishThread(w);
    }
    this.logs.script(WORKER_LEAD, scriptStep, true);
  }

  /**
   * Scenario: two lead threads talking (mock/peerLines.ts, docs/notes/other-thread-lines.md):
   * the sender s-pl-a, the receiver s-pl-b, a third lead s-pl-c and (state "workers") A's
   * worker s-pl-w, in `state`. POST /__mock/peers?state=waiting|replied|asked-back|workers|frozen.
   * Replaces them when they exist; returns both ids. Held, so the clock leaves them alone.
   */
  addPeerLines(state: PeerLinesState): { sender: string; receiver: string } {
    const ago = (min: number) => new Date(Date.now() - min * 60_000);
    const make = (t: { id: string; name: string }, o: { busy?: boolean; createdMin: number; createdBy?: string; createdByName?: string }) => {
      this.threads.delete(t.id);
      const th = this.addThread({ id: t.id, projectId: "repo-cf", worktreePath: CF, name: t.name, model: "claude-sonnet-5-5[1m]", effort: "medium",
        status: o.busy ? ThreadStatus.BUSY : ThreadStatus.IDLE, statusReason: o.busy ? "working" : "at prompt", statusChangedAt: ago(o.busy ? 25 : 1), createdAt: ago(o.createdMin), lastActivityAt: ago(1),
        ...(o.createdBy ? { createdBy: o.createdBy, createdByName: o.createdByName ?? "" } : {}), held: true });
      this.publishThread(th);
      return th;
    };
    make(PEER_C, { createdMin: 90 });
    if (this.threads.delete(PEER_W.id)) this.threadListEvents.publish({ event: { case: "removedId", value: PEER_W.id } });
    if (state === "workers") make(PEER_W, { busy: true, createdMin: 25.9, createdBy: PEER_A.id, createdByName: PEER_A.name });
    const b = make(PEER_B, { busy: state === "waiting" || state === "workers", createdMin: 61 });
    this.logs.script(PEER_B.id, (sc) => {
      scriptReceiver(sc, state);
    });
    this.publishThread(b);
    const a = make(PEER_A, { createdMin: 27 });
    this.logs.script(PEER_A.id, (sc) => {
      scriptSender(sc, state);
    });
    this.publishThread(a);
    return { sender: PEER_A.id, receiver: PEER_B.id };
  }

  /** The step after "waiting": B answers now (POST /__mock/peers/step), so A's line changes in place and a reply stacks under it. */
  stepPeerLines(): void {
    this.logs.script(PEER_A.id, (sc) => {
      stepSender(sc, (itemId, f) => {
        this.logs.patch(PEER_A.id, itemId, f);
      });
    }, true);
    this.logs.script(PEER_B.id, stepReceiver, true);
    const b = this.threads.get(PEER_B.id);
    if (b) {
      this.setStatus(b, ThreadStatus.IDLE, "at prompt");
      this.publishThread(b);
    }
  }

  addSnoozeHolds(): string[] {
    const ago = (min: number) => new Date(Date.now() - min * 60_000);
    const s8 = this.threads.get("s-8");
    if (s8 && s8.status !== ThreadStatus.BUSY) {
      Object.assign(s8, { state: ThreadState.CONNECTED, disconnectReason: "", status: ThreadStatus.BUSY, statusReason: "working", statusChangedAt: ago(2), lastActivityAt: ago(0) });
      this.publishThread(s8);
    }
    const id = "s-sh-ask";
    if (!this.threads.has(id)) {
      const s = this.addThread({ id, projectId: "repo-cf", worktreePath: CF, name: "Check the release script", model: "claude-sonnet-5-5[1m]", effort: "medium",
        status: ThreadStatus.NEEDS_ATTENTION, statusReason: "permission: Bash ./scripts/release.sh --dry-run", statusChangedAt: ago(1), createdAt: ago(300), lastActivityAt: ago(1),
        snoozedUntil: new Date(Date.now() + 3 * 3_600_000) });
      this.publishThread(s);
    }
    return ["s-8", id];
  }

  /**
   * Scenario: the resident thread "ember" (docs/notes/ember-1-primitives.md): the daemon's
   * own agent, stopped, in its own directory, in its second epoch, with no project. Kept
   * out of the sidebar and the counts like a plugin's thread.
   * Idempotent; returns its id.
   */
  addResident(): string {
    const id = "s-resident-ember";
    if (!this.threads.has(id)) {
      const ago = (min: number) => new Date(Date.now() - min * 60_000);
      // On a turn (emberLive): connected and busy, its chat ending in the running turn.
      const live = this.emberLive
        ? { state: ThreadState.CONNECTED, disconnectReason: "", status: ThreadStatus.BUSY, statusReason: "working", statusChangedAt: ago(1), lastActivityAt: ago(0) }
        : { state: ThreadState.DISCONNECTED, disconnectReason: "idle", status: ThreadStatus.IDLE, statusReason: "at prompt", statusChangedAt: ago(4), lastActivityAt: ago(4) };
      const s = this.addThread({ id, projectId: "", worktreePath: `${HOME}/.code-foundry/residents/ember`, name: "Ember", model: "claude-opus-5-5[1m]", effort: "high",
        ...live, createdAt: ago(600), resident: "ember", epoch: 2, held: true });
      this.logs.seedEmber(id, this.emberLive);
      this.publishThread(s);
      this.ember.changed();
    }
    return id;
  }

  /**
   * Ember turned on (ember.enabled, POST /__mock/ember?enabled=true): the resident thread and
   * the seeded tasks' worker threads (mock/ember.ts), created by it, so out of the
   * sidebar. Held. Idempotent.
   */
  addEmberWorkers(): void {
    const resident = this.addResident();
    for (const w of emberWorkers()) {
      if (this.threads.has(w.id)) continue;
      const s = this.addThread({ id: w.id, projectId: "repo-cf", worktreePath: CF, name: w.name, model: w.model, effort: "high", state: w.state, status: w.status, statusReason: w.statusReason,
        statusChangedAt: w.lastActivityAt, createdAt: w.createdAt, lastActivityAt: w.lastActivityAt, createdBy: w.createdBy ?? resident,
        createdByName: w.createdBy ? (emberWorkers().find((x) => x.id === w.createdBy)?.name ?? "") : "Ember", brief: w.brief, held: true });
      this.publishThread(s);
    }
  }

  /**
   * Scenario: the sidebar row's live count (docs/notes/sidebar-live-count.md). "Port the
   * settings page" works with two background subagents (badge 2). "Split the inbox
   * rewrite" is a lead waiting on two child threads and its own background subagent
   * ("waiting on 2 child threads and 1 subagent"): one child works, one ("Rewrite the row
   * tests") is a nested lead waiting on its own worker, one finished (badge 1 + 2 = 3).
   * Every child is out of the sidebar (its creator exists); the nested lead's count shows
   * in its thread info card.
   * "Watch the e2e run" waits on a shell alone ("waiting on 1 shell", no badge). All
   * held. POST /__mock/live-count. Idempotent; returns the ids.
   */
  /**
   * Scenario: the shell sidebar's rows (docs/notes/shell-16-sidebar.md): asks of each kind, one
   * without a project; a long title; threads without a project with and without counts.
   * Idempotent; returns the ids.
   */
  addShellSidebar(): string[] {
    const ago = (min: number) => new Date(Date.now() - min * 60_000);
    const A = ThreadStatus.NEEDS_ATTENTION;
    type Spec = Partial<MockThread> & Pick<MockThread, "id" | "name"> & { min: number };
    const specs: Spec[] = [
      { id: "s-sb-badge", name: "Fix stale PR badge after a force-push to the branch", status: A, statusReason: "permission: Bash git push --force-with-lease", min: 2 },
      { id: "s-sb-notes", name: "Draft the 0.22 release notes", projectId: "", worktreePath: HOME, status: A, statusReason: "permission: Bash gh release list", min: 4 },
      { id: "s-sb-flaky", name: "Investigate the flaky e2e run that only fails on the 4-worker WebKit job", worktreePath: `${CFW}/feat-sidebar`, status: ThreadStatus.IDLE, statusReason: "at prompt", min: 23 },
      { id: "s-sb-trip", name: "Plan the spring trip", projectId: "", worktreePath: HOME, status: ThreadStatus.IDLE, statusReason: "at prompt", min: 41 },
      { id: "s-sb-charts", name: "Compare three charting libraries", projectId: "", worktreePath: HOME, status: ThreadStatus.IDLE, statusReason: "at prompt", min: 62 },
    ];
    const runs: Record<string, AgentRunInit[]> = {
      "s-sb-flaky": [backgroundRun("sb-a1", "Rerun the WebKit job", "Running make gui-e2e", 6), backgroundRun("sb-a2", "Bisect the flake", "Reading shell-drag.spec.ts", 5)],
      "s-sb-charts": [backgroundRun("sb-a3", "Benchmark the libraries", "Running bun run bench", 4)],
    };
    const out: string[] = [];
    for (const { min, ...o } of specs) {
      out.push(o.id);
      if (this.threads.has(o.id)) continue;
      const s = this.addThread({ projectId: "repo-cf", worktreePath: CF, model: "claude-sonnet-5-5[1m]", effort: "medium", createdAt: ago(min + 20), lastActivityAt: ago(min), statusChangedAt: ago(min), held: true, ...o });
      const r = runs[s.id];
      if (r) this.logs.setAgents(s.id, r);
      this.publishThread(s);
    }
    return out;
  }

  /**
   * POST /__mock/needs-you (docs/notes/shell-17-needs-you.md): four of the user's threads that
   * wait on real asks, as the hover card and popup read them: a permission for a long command
   * (code-foundry), a question (ghostty-playground), a short permission without a project, and
   * one with three open requests at once (two commands and a question).
   */
  addNeedsYou(): string[] {
    const ago = (min: number) => new Date(Date.now() - min * 60_000);
    const specs: { id: string; name: string; projectId: string; worktreePath: string; min: number; ask: Parameters<MockThreadLogs["seedAsk"]>[1] }[] = [
      {
        id: "s-ny-notes",
        name: "Draft the 0.22 release notes",
        projectId: "",
        worktreePath: HOME,
        min: 6,
        ask: { prompt: "Draft the 0.22 release notes from the merged PRs.", intro: "I'll list the last releases first to match their format.", minutesAgo: 6, ask: { command: "gh release list --limit 5", description: "List the last five releases" } },
      },
      {
        id: "s-ny-port",
        name: "Port the renderer to libghostty-vt",
        projectId: "repo-gp",
        worktreePath: GP,
        min: 4,
        ask: {
          prompt: "Port the grid renderer to libghostty-vt.",
          intro: "The cell grid maps one to one. Before I start, one choice about the order.",
          minutesAgo: 4,
          ask: {
            questions: [
              {
                question: "Which part of the renderer should I port first?",
                header: "Order",
                multiSelect: false,
                options: [
                  { label: "The cell grid (Recommended)", description: "Everything else draws on it" },
                  { label: "The cursor", description: "Small, and shows the input path end to end" },
                  { label: "Selection", description: "Needs the grid's coordinates first" },
                ],
              },
            ],
          },
        },
      },
      {
        id: "s-ny-badge",
        name: "Fix stale PR badge after a force-push to the branch",
        projectId: "repo-cf",
        worktreePath: CF,
        min: 2,
        ask: {
          prompt: "The PR badge stays stale after a force-push. Find out why and fix it.",
          intro: "The poller skipped PRs whose checks did not change.\n\nThe fingerprint now includes the head SHA; I'll check which open PRs moved since the last poll.",
          minutesAgo: 2,
          ask: {
            command: [
              "gh api graphql -f query='",
              "  query($owner: String!, $name: String!) {",
              "    repository(owner: $owner, name: $name) {",
              "      pullRequests(states: OPEN, first: 50) {",
              "        nodes { number headRefOid commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } }",
              "      }",
              "    }",
              "  }' -F owner=alexwaumann -F name=code-foundry \\",
              "  | jq '.data.repository.pullRequests.nodes[] | {number, headRefOid}' > /tmp/pr-heads.json",
            ].join("\n"),
            description: "List the open PRs' head commits",
          },
        },
      },
      {
        // Three open requests at once: the row lists them, the popup steps through them (docs/notes/needs-you-line-items.md).
        id: "s-ny-multi",
        name: "Push the badge fix and label the PR",
        projectId: "repo-cf",
        worktreePath: CF,
        min: 8,
        ask: {
          prompt: "Push the badge fix, label the PR so the badge query sees it, and open it against the right base.",
          intro: "The fix is committed. The label needs to be on the PR before the badge query sees it, so I'll push and add it first.",
          minutesAgo: 8,
          ask: { command: "git push --force-with-lease origin cf/pr-badge-stale", description: "Push the rebased branch" },
          more: [
            { command: "gh pr edit 482 --add-label needs-badge-refresh", description: "Label the PR for the badge query" },
            {
              questions: [
                {
                  question: "Which base branch should the PR target?",
                  header: "Base",
                  multiSelect: false,
                  options: [
                    { label: "main (Recommended)", description: "Where the badge poller ships from" },
                    { label: "release/0.22", description: "Backport to the current release" },
                  ],
                },
              ],
            },
          ],
        },
      },
    ];
    const out: string[] = [];
    for (const { min, ask, ...o } of specs) {
      out.push(o.id);
      if (this.threads.has(o.id)) continue;
      const s = this.addThread({ model: "claude-sonnet-5-5[1m]", effort: "medium", createdAt: ago(min + 20), lastActivityAt: ago(min), statusChangedAt: ago(min), ...o });
      this.logs.seedAsk(s.id, ask);
      s.statusChangedAt = ago(min);
      this.publishThread(s);
    }
    return out;
  }

  addLiveCount(): string[] {
    const ago = (min: number) => new Date(Date.now() - min * 60_000);
    const A = ThreadStatus.NEEDS_ATTENTION;
    const B = ThreadStatus.BUSY;
    const I = ThreadStatus.IDLE;
    const L = "s-lc-lead";
    const LN = "Split the inbox rewrite";
    const N = "s-lc-nested";
    const NN = "Rewrite the row tests";
    type Spec = Partial<MockThread> & Pick<MockThread, "id" | "name"> & { min: number };
    const specs: Spec[] = [
      { id: "s-lc-work", name: "Port the settings page", status: B, statusReason: "working", busyTool: "Edit SettingsPage.tsx", min: 7, worktreePath: `${CFW}/feat-sidebar` },
      { id: L, name: LN, model: "claude-opus-5-5[1m]", effort: "high", status: I, statusReason: waitingReason({ children: 2, subagents: 1 }), min: 4, worktreePath: `${CFW}/fix-resize` },
      { id: "s-lc-row", name: "Inbox row layout", createdBy: L, createdByName: LN, brief: "Lay the inbox row out on three lines", status: B, statusReason: "working", min: 12 },
      { id: N, name: NN, createdBy: L, createdByName: LN, brief: "Rewrite the row tests for the three-line row", status: I, statusReason: waitingReason({ children: 1 }), min: 3, worktreePath: `${CFW}/feat-sidebar` },
      { id: "s-lc-snap", name: "Row snapshot tests", createdBy: N, createdByName: NN, brief: "Snapshot every status kind", status: B, statusReason: "working", min: 9 },
      { id: "s-lc-done", name: "Inbox row tooltips", createdBy: L, createdByName: LN, brief: "Hover card for the row", status: A, statusReason: "finished", state: ThreadState.DISCONNECTED, min: 10 },
      { id: "s-lc-shell", name: "Watch the e2e run", status: I, statusReason: waitingReason({ shells: 1 }), min: 2 },
    ];
    const runs: Record<string, AgentRunInit[]> = {
      "s-lc-work": [backgroundRun("lc-a1", "Port the theme tab", "Reading ThemeTab.tsx", 6), backgroundRun("lc-a2", "Port the keybindings tab", "Editing KeysTab.tsx", 5)],
      [L]: [backgroundRun("lc-a3", "Survey the row tests", "Running rg -n statusDetail", 4)],
    };
    const out: string[] = [];
    for (const { min, ...o } of specs) {
      out.push(o.id);
      if (this.threads.has(o.id)) continue;
      const s = this.addThread({ projectId: "repo-cf", worktreePath: CF, model: "claude-sonnet-5-5[1m]", effort: "medium", createdAt: ago(min + 20), lastActivityAt: ago(min), statusChangedAt: ago(min), held: true, ...o });
      const r = runs[s.id];
      if (r) this.logs.setAgents(s.id, r);
      this.publishThread(s);
    }
    return out;
  }

  /**
   * Scenario: thread lineage (docs/notes/agents-3-lineage-gui.md). "Fix login redirect"
   * (working) created "Add retry to login redirect" (finished; its log starts with the
   * daemon's "Created by" note) and six siblings of it, one archived; "Add retry…" created "Write retry backoff tests". All held (the
   * clock leaves them alone). Every created thread is out of the sidebar while its creator
   * exists (lib/inSidebar.ts). POST /__mock/lineage. Idempotent.
   * Returns the ids, creator first, then the child, its siblings and its child in spawn
   * order.
   */
  addLineage(): string[] {
    const ago = (min: number) => new Date(Date.now() - min * 60_000);
    const A = ThreadStatus.NEEDS_ATTENTION;
    const D = ThreadState.DISCONNECTED;
    const P = "s-l-parent";
    const PN = "Fix login redirect";
    const C = "s-l-child";
    const CN = "Add retry to login redirect";
    // Models and efforts vary, for the thread info card's lineage rows (their hover cards); Haiku 4.5 at medium otherwise.
    type Spec = Partial<MockThread> & Pick<MockThread, "id" | "name"> & { min: number };
    const specs: Spec[] = [
      { id: P, name: PN, model: "claude-opus-5-5[1m]", effort: "high", status: ThreadStatus.BUSY, statusReason: "working", min: 41, worktreePath: `${CFW}/feat-sidebar` },
      { id: C, name: CN, model: "claude-sonnet-5-5[1m]", effort: "high", createdBy: P, createdByName: PN, brief: "Add retry to the login redirect, keep the PR small", status: A, statusReason: "finished", state: D, min: 18, worktreePath: `${CFW}/fix-resize`, labels: ["auth"] },
      { id: "s-l-e2e", name: "Update redirect e2e tests", model: "claude-haiku-5-5[1m]", createdBy: P, createdByName: PN, brief: "Cover the new retry path in the redirect e2e suite", status: ThreadStatus.BUSY, statusReason: "working", min: 17 },
      { id: "s-l-cookie", name: "Audit session cookie flags", model: "claude-sonnet-5-5[1m]", effort: "low", createdBy: P, createdByName: PN, brief: "Check SameSite and Secure on the session cookie in every env; report, don't fix", status: A, statusReason: "permission: Bash", min: 15, projectId: "repo-gp", worktreePath: GP },
      { id: "s-l-allow", name: "Bump redirect allowlist", model: "claude-opus-5-5[1m]", effort: "xhigh", createdBy: P, createdByName: PN, brief: "Add staging.acme.dev to the redirect allowlist and its test", status: A, statusReason: "error: overloaded", state: D, min: 14 },
      { id: "s-l-spike", name: "Old redirect spike", createdBy: P, createdByName: PN, status: A, statusReason: "finished", state: D, min: 13, archivedAt: ago(5) },
      { id: "s-l-logs", name: "Tidy redirect logging", model: "claude-sonnet-5-5[1m]", effort: "low", createdBy: P, createdByName: PN, brief: "Drop the debug logs around the redirect", state: D, min: 12 },
      { id: "s-l-metrics", name: "Check redirect metrics", model: "claude-haiku-5-5[1m]", createdBy: P, createdByName: PN, state: D, min: 11 },
      // Its creator was renamed since (the recorded name differs): the GUI shows the current one.
      { id: "s-l-grand", name: "Write retry backoff tests", model: "claude-haiku-5-5[1m]", effort: "low", createdBy: C, createdByName: `${CN} (old)`, brief: "Write table tests for the retry backoff schedule (3 attempts, 200 ms base)", state: D, min: 9, worktreePath: `${CFW}/fix-resize` },
    ];
    const out: string[] = [];
    for (const { min, ...o } of specs) {
      out.push(o.id);
      if (this.threads.has(o.id)) continue;
      const s = this.addThread({ projectId: "repo-cf", worktreePath: CF, model: "claude-4.5-haiku[1m]", effort: "medium", createdAt: ago(min), lastActivityAt: ago(min - 1), statusChangedAt: ago(min - 1), held: true, ...o });
      if (s.id === P) {
        // The creator was woken when its child settled (thread.new --notify): a wake message.
        const payload = {
          kind: "thread",
          subscription_id: "sub-l-1",
          condition: "settled",
          fired_at: ago(min - 20).toISOString(),
          thread: { id: C, name: CN, state: "disconnected", status: "needs_attention", status_reason: "finished", project_id: "repo-cf", worktree_path: `${CFW}/fix-resize`, created_by: P, labels: ["auth"], report: { status: "done", summary: "Retry added around exchangeToken, 3 attempts; PR opened", data: { pr: 412 }, at: ago(min - 20).toISOString() } },
        };
        this.logs.seed(s.id, {
          prompt: "Split the login redirect fix into threads with code-foundry thread new, and wake me when they settle.",
          intro: "Starting the threads.",
          command: `code-foundry thread new --repo code-foundry --brief "Add retry to the login redirect" "Add a bounded retry"`,
          output: `created thread ${CN} (${C})`,
          reply: "Started seven threads; I'll pick up their reports as they finish.",
          minutesAgo: min,
          end: "done",
          wakes: [
            { title: `Thread "${CN}" (${C}) is idle: finished. Report: done — Retry added around exchangeToken, 3 attempts; PR opened.`, json: JSON.stringify(payload, null, 2) },
            // A child's question (thread ask): it keeps working on its assumption meanwhile.
            {
              title: `Thread "Update redirect e2e tests" (s-l-e2e) asks you something and keeps working: Should the e2e suite cover the third retry attempt, or stop at two?`,
              json: JSON.stringify(
                { kind: "ask", thread: "s-l-e2e", name: "Update redirect e2e tests", question: "Should the e2e suite cover the third retry attempt, or stop at two?", assuming: "three attempts, as the fix does", asked_at: ago(min - 22).toISOString() },
                null,
                2,
              ),
            },
            // A child that finished with no report of its own: its last message says it.
            {
              title: `Thread "Tidy redirect logging" (s-l-logs) is idle: finished.`,
              json: JSON.stringify(
                {
                  kind: "thread",
                  subscription_id: "sub-l-2",
                  condition: "settled",
                  fired_at: ago(min - 24).toISOString(),
                  thread: { id: "s-l-logs", name: "Tidy redirect logging", state: "connected", status: "needs_attention", status_reason: "finished", project_id: "repo-cf", worktree_path: CF, created_by: P, labels: [], report: null, last_message: "Dropped the four debug logs around the redirect.\n\nCommitted on cf/tidy-redirect-logging; no remote, so nothing to push." },
                },
                null,
                2,
              ),
            },
          ],
        });
      }
      if (s.createdBy) {
        this.logs.seed(s.id, {
          note: { id: "note-created-by", text: `Created by ${s.createdByName}${s.brief ? ` · brief: ${s.brief}` : ""}`, createdBy: s.createdBy },
          prompt: s.brief || s.name,
          intro: "Reading the redirect handler first.",
          command: "rg -n exchangeToken internal/auth",
          output: "internal/auth/redirect.go:42:\ttok, err := exchangeToken(ctx, code)",
          reply: "Done: the retry wraps exchangeToken with three attempts.",
          minutesAgo: min,
          end: "done",
        });
      }
      this.publishThread(s);
    }
    return out;
  }

  /**
   * Scenario: a first run (docs/notes/welcome-page.md). The world is emptied (no projects),
   * then the welcome thread s-welcome (no project) and one demo thread it created,
   * s-welcome-demo, busy and out of the sidebar. POST /__mock/welcome.
   */
  addWelcome(): string[] {
    this.empty();
    const now = new Date();
    const parent = this.addThread({ id: "s-welcome", projectId: "", worktreePath: HOME, name: "Welcome to Code Foundry", model: "claude-sonnet-5-5[1m]", effort: "medium", status: ThreadStatus.IDLE, statusReason: "at prompt", createdAt: now, held: true });
    const child = this.addThread({ id: "s-welcome-demo", projectId: "", worktreePath: HOME, name: "What this project is", model: "claude-sonnet-5-5[1m]", effort: "medium", status: ThreadStatus.BUSY, statusReason: "working", createdAt: now, createdBy: parent.id, createdByName: parent.name });
    this.publishThread(parent);
    this.publishThread(child);
    return [parent.id, child.id];
  }

  /**
   * Test control: a connected worktree-mode thread that references the workspace, its
   * members as its set, on branch cf/<workspace name> (each git member's worktree made, as
   * a spawn would), in `project`'s (else the default primary's; "workspace": its folder).
   * POST /__mock/workspace-thread.
   */
  addWorkspaceThread(workspace: string, project: string, name: string, status: ThreadStatus = ThreadStatus.IDLE): MockThread {
    const ws = this.workspaceRef(workspace);
    const primary = project ? (project === "workspace" ? "workspace" : this.projectRef(project).id) : ws.defaultPrimary;
    if (primary !== "workspace" && !ws.members.includes(primary)) throw new CommandError("unavailable", `project ${project} is not in workspace ${ws.name}`);
    const branch = `cf/${ws.name}`;
    let cwd = primary === "workspace" ? this.workspaceDirOf(ws) : "";
    for (const id of ws.members) {
      const r = this.projectRef(id);
      const path = r.git === false ? r.path : (r.worktrees.find((w) => w.branch === branch)?.path ?? this.addWorktree(r, branch, r.remotes.length > 0 ? `origin/${r.defaultBranch}` : r.defaultBranch).path);
      if (id === primary) cwd = path;
    }
    const s = this.addThread({ id: `s-ws-${String(this.nextId++)}`, projectId: primary === "workspace" ? "" : primary, worktreePath: cwd, projectIds: [...ws.members], branch, createdWorktree: true, name, model: "claude-4.5-haiku[1m]", effort: "", workspaceId: ws.id, status, createdAt: new Date() });
    this.publishThread(s);
    return s;
  }

  /**
   * Test control: a connected worktree-mode thread over `projects` on `branch`, its
   * worktrees made in every git project now (the daemon makes them at spawn), running in
   * `project`'s (else the first's). POST /__mock/multi-thread.
   */
  addMultiThread(refs: readonly string[], project: string, branch: string, name: string, workspace = "", id = "", createdBy = ""): MockThread {
    const ids = refs.map((r) => this.projectRef(r).id);
    if (ids.length === 0) throw new CommandError("invalid", "name the projects");
    const primary = project ? this.projectRef(project).id : (ids[0] ?? "");
    if (!ids.includes(primary)) throw new CommandError("invalid", `${project} is not one of the projects`);
    let cwd = "";
    for (const id of ids) {
      const r = this.projectRef(id);
      const path = r.git === false ? r.path : (r.worktrees.find((w) => w.branch === branch)?.path ?? this.addWorktree(r, branch, r.remotes.length > 0 ? `origin/${r.defaultBranch}` : r.defaultBranch).path);
      if (id === primary) cwd = path;
    }
    const ws = workspace ? this.workspaceRef(workspace) : undefined;
    const s = this.addThread({ id: id || `s-mp-${String(this.nextId++)}`, projectId: primary, worktreePath: cwd, projectIds: ids, branch, createdWorktree: true, name, model: "claude-4.5-haiku[1m]", effort: "", workspaceId: ws?.id ?? "", createdBy, createdAt: new Date() });
    this.publishThread(s);
    return s;
  }

  /**
   * Test control: the thread info card's scenarios (POST /__mock/thread-info?scenario=…;
   * docs/notes/thread-info-card.md). Each adds its threads (held: the clock leaves them
   * alone) and returns the id to open:
   *   single  s-ti-1 "Fix the stale PR badge": repo-cf, a fresh copy on cf/sidebar-tree 3
   *           ahead, two linked PRs (#78 open, #63 merged), 4 changed files, the agents
   *           script (subagents, one background shell, MCP servers), three child threads
   *           (working, needs you, finished), context 221K with the cache warm for 41 min;
   *   ws9     s-ti-ws "Roll out refresh tokens": workspace "platform" over nine projects
   *           (api … cli), cwd api diverged 3/1, auth-lib moved to cf/auth-tokens-2,
   *           mobile mid-rebase, seven PRs over four projects (#58 stacked on #57), a
   *           Typecheck run in web (the action row names web);
   *   archived single as an archive leaves it: stopped, its worktree cleaned up, its links kept;
   *   busy    single, working (Push waits for the model);
   *   child   single, then s-ti-child made by s-ti-1 (its parent row);
   *   nogit   s-ti-nogit in "writing" (no git: no git group);
   *   unnamed s-ti-un "Sweep the config readers": three projects in no workspace, cwd
   *           ghostty-playground (the header crumb "ghostty-playground +2");
   *   home    s-ti-home "Plan the week": no project (the header crumb "No project");
   *   servers s-ti-srv "Serve the docs preview": two servers listening (pnpm on 5173 and
   *           24678, python3 on 9399) and two shells that do not (mock/shells.ts);
   *   child-server single running Debug daemon, and its child s-ti-kid-srv running Dev
   *           with the servers state's shells (their servers roll up to the parent);
   *   lists   single after a long day: nine linked PRs (two drafts, three open, three
   *           merged, one closed) and ten finished agents, so the Merged and closed fold
   *           and Previous agents both hold several rows (docs/notes/thread-info-pr-fold.md).
   */
  addThreadInfo(scenario: string): string {
    const ago = (min: number) => new Date(Date.now() - min * 60_000);
    const base = { model: "claude-opus-5-5[1m]", effort: "high", held: true, createdAt: ago(45), lastActivityAt: ago(19), usage: sampleUsage(), contextModel: "claude-opus-4-8" } as const;
    const status = (path: string, over: Partial<MockWorktree["status"]>) => {
      for (const project of this.projects.values()) {
        const w = project.worktrees.find((x) => x.path === path);
        if (!w) continue;
        w.status = { ...w.status, ...over };
        this.projectEvents.publish({ event: { case: "worktreeUpdated", value: this.worktreeMsg(project.id, w) } });
      }
    };
    const single = (): MockThread => {
      if (this.threads.has("s-ti-1")) return this.thread("s-ti-1");
      const cf = this.projectRef("repo-cf");
      const wt = cf.worktrees.find((w) => w.branch === "cf/sidebar-tree") ?? this.addWorktree(cf, "cf/sidebar-tree", "origin/main");
      status(wt.path, { upstream: "origin/cf/sidebar-tree", ahead: 3, baseAhead: 3 });
      const s = this.addThread({ ...base, id: "s-ti-1", projectId: "repo-cf", worktreePath: wt.path, name: "Fix the stale PR badge", createdWorktree: true, branch: "cf/sidebar-tree", contextTokens: 221_000, lastResultAt: ago(19) });
      this.logs.load(s.id, "agents");
      const slug = cf.githubSlug;
      this.gh.addCardPullRequest(slug, 78, "Include the head SHA in the fingerprint", { head: "cf/sidebar-tree", state: "open", checks: "ok", requested: ["teammate-kim"] });
      this.gh.addCardPullRequest(slug, 63, "Sidebar tree rows", { head: "cf/sidebar-tree-1", state: "merged", ageMs: 30 * 3_600_000 });
      s.linkedPullRequests = [63, 78].map((n) => ({ slug, number: n, url: `https://github.com/${slug}/pull/${String(n)}`, linkedAt: ago(30) }));
      this.gh.setCardDetail("repo-cf", wt.path, [
        { path: "gui/frontend/src/lib/tree.ts", added: 30, deleted: 6 },
        { path: "gui/frontend/src/components/sidebar/Sidebar.tsx", added: 8, deleted: 3 },
        { path: "gui/frontend/src/lib/tree.test.ts", added: 3, deleted: 0 },
        { path: "docs/notes/sidebar-tree.md", added: 1, deleted: 0, uncommitted: true },
      ]);
      const kids: [string, string, ThreadStatus, string, number][] = [
        ["s-ti-k1", "Mobile token storage", ThreadStatus.BUSY, "working: Mobile token storage", 14],
        ["s-ti-k2", "Billing webhook retry", ThreadStatus.NEEDS_ATTENTION, "question: Retry on 409?", 62],
        ["s-ti-k3", "Docs for refresh tokens", ThreadStatus.IDLE, "finished", 40],
      ];
      for (const [id, name, st, reason, min] of kids) {
        const k = this.addThread({ ...base, id, projectId: "repo-cf", worktreePath: CF, name, model: "claude-sonnet-5-5[1m]", effort: "medium", status: st, statusReason: reason, createdAt: ago(min), statusChangedAt: ago(min - 22), createdBy: s.id, createdByName: s.name, branch: `cf/${id}` });
        this.publishThread(k);
      }
      this.publishThread(s);
      return s;
    };
    switch (scenario) {
      case "single":
        return single().id;
      case "archived": {
        // As an archive leaves it: the thread stopped, its worktree cleaned up, its links kept.
        const s = single();
        this.archiveThread(s.id, true);
        this.dropWorktree(s.worktreePath);
        return s.id;
      }
      case "lists": {
        const s = single();
        const slug = this.projectRef("repo-cf").githubSlug;
        const more: [number, string, Parameters<GhWorld["addCardPullRequest"]>[3]][] = [
          [96, "Poll linked PRs from the summary cache", { head: "cf/summary-poll", state: "draft" }],
          [94, "Unlink a pull request from its thread", { head: "cf/unlink-pr", state: "draft" }],
          [91, "Cap the thread info lists", { head: "cf/ti-caps", state: "open", checks: "running" }],
          [84, "Sort linked pull requests by state", { head: "cf/pr-sort", state: "open", checks: "ok", review: "approved" }],
          [59, "Fingerprint the PR badge", { head: "cf/pr-badge", state: "merged", ageMs: 50 * 3_600_000 }],
          [41, "Thread info card", { head: "cf/thread-info", state: "merged", ageMs: 90 * 3_600_000 }],
          [37, "Spike a canvas card", { head: "cf/canvas-card", state: "closed", ageMs: 120 * 3_600_000 }],
        ];
        for (const [n, title, o] of more) this.gh.addCardPullRequest(slug, n, title, o);
        const linked = new Set(s.linkedPullRequests.map((l) => l.number));
        s.linkedPullRequests = [...s.linkedPullRequests, ...more.filter(([n]) => !linked.has(n)).map(([n]) => ({ slug, number: n, url: `https://github.com/${slug}/pull/${String(n)}`, linkedAt: ago(10) }))];
        if (!this.logs.agentsOf(s.id).some((r) => r.id === "a-done-1")) {
          const done = finishedRuns(
            [
              ["Survey panel surfaces", 129, false],
              ["Read the agents proto", 38, false],
              ["Find the bus subscribers", 52, false],
              ["Check the usage_runs schema", 64, true],
              ["Trace the task frames", 47, false],
              ["List the header toggles", 29, false],
              ["Map the card's groups", 71, false],
            ],
            3_000,
          );
          this.logs.setAgents(s.id, [...this.logs.agentsOf(s.id), ...done]);
        }
        this.publishThread(s);
        return s.id;
      }
      case "child-server": {
        // Servers roll up to the parent (docs/notes/action-run-ports.md): the parent s-ti-1 runs
        // Debug daemon on 7788; its child s-ti-kid-srv runs Dev (a terminal, 5173 and 24678) and
        // has the "servers" state's shells. Returns the parent; a second call starts nothing.
        const p = single();
        if (this.threads.has("s-ti-kid-srv")) return p.id;
        const c = this.addThread({ ...base, id: "s-ti-kid-srv", projectId: "repo-cf", worktreePath: CF, name: "Serve the web preview", createdBy: p.id, createdByName: p.name, status: ThreadStatus.BUSY, statusReason: "working: Serve the web preview", branch: "cf/s-ti-kid-srv" });
        this.logs.load(c.id, "servers");
        this.publishThread(c);
        const dev = this.actions.run({ action: "a-dev000000000", threadId: c.id });
        this.actions.setPorts({ run: dev.id ?? "" }, [5173, 24678]);
        const debug = this.actions.run({ action: "a-debug0000000", threadId: p.id, mode: ActionRunMode.BACKGROUND });
        this.actions.setPorts({ run: debug.id ?? "" }, [7788]);
        return p.id;
      }
      case "ws9": {
        const names = ["api", "web", "auth-lib", "docs", "mobile", "infra", "billing", "notify", "cli"];
        for (const n of names) {
          if (this.projects.has(`repo-${n}`)) continue;
          const path = `${HOME}/src/${n}`;
          const r: MockProject = { id: `repo-${n}`, path, name: n, defaultBranch: "main", githubSlug: `acme/${n}`, remotes: ["origin"], worktrees: [{ path, branch: "main", head: "a1b2c3d4", isMain: true, status: clean() }] };
          this.projects.set(r.id, r);
          this.projectEvents.publish({ event: { case: "projectUpdated", value: this.projectMsg(r) } });
        }
        if (![...this.workspaces.values()].some((w) => w.name === "platform")) this.addWorkspace("platform", names);
        const branch = "cf/auth-tokens";
        const s = this.threads.get("s-ti-ws") ?? this.addMultiThread(names, "web", branch, "Roll out refresh tokens", "platform", "s-ti-ws");
        s.held = true;
        s.model = "claude-opus-5-5[1m]";
        s.effort = "high";
        s.contextModel = "claude-opus-4-8";
        s.contextTokens = 410_000;
        s.lastResultAt = ago(5);
        s.usage = sampleUsage();
        const path = (n: string) => this.projectRef(`repo-${n}`).worktrees.find((w) => w.branch === branch)?.path ?? "";
        // Typecheck ran in this thread while it worked in web; then it moved to api (Run in).
        const typecheck = this.actions.create({ projectId: "repo-web", name: "Typecheck", command: "pnpm check", icon: ActionIcon.LINT, inTerminal: false, onWorktreeCreate: false });
        this.actions.create({ projectId: "repo-web", name: "e2e", command: "pnpm e2e", icon: ActionIcon.TEST, inTerminal: false, onWorktreeCreate: false });
        this.actions.create({ projectId: "repo-api", name: "Test", command: "go test ./...", icon: ActionIcon.TEST, inTerminal: false, onWorktreeCreate: false });
        this.actions.create({ projectId: "repo-api", name: "Migrate", command: "make migrate", icon: ActionIcon.CONFIGURE, inTerminal: false, onWorktreeCreate: false });
        this.actions.run({ action: typecheck.id ?? "", threadId: s.id, mode: ActionRunMode.BACKGROUND });
        const authLib = path("auth-lib");
        this.moveTo(s, "repo-api", path("api"));
        status(path("api"), { upstream: `origin/${branch}`, ahead: 3, behind: 1, baseAhead: 4 });
        status(path("web"), { upstream: `origin/${branch}`, ahead: 1, baseAhead: 1 });
        status(path("mobile"), { operation: "rebase", operationStep: 3, operationTotal: 7, operationBranch: branch });
        this.checkout(authLib, "cf/auth-tokens-2");
        this.gh.setCardDetail("repo-api", path("api"), [
          { path: "auth/refresh.go", added: 30, deleted: 6 },
          { path: "auth/refresh_test.go", added: 8, deleted: 0 },
          { path: "auth/store.go", added: 3, deleted: 3 },
          { path: "README.md", added: 1, deleted: 0 },
        ]);
        this.gh.setCardDetail("repo-web", path("web"), [
          { path: "src/auth.ts", added: 12, deleted: 3 },
          { path: "src/auth.test.ts", added: 6, deleted: 0 },
        ]);
        this.gh.setCardDetail("repo-auth-lib", authLib, Array.from({ length: 7 }, (_, i) => ({ path: `rotate/${String(i)}.go`, added: [40, 30, 20, 10, 10, 5, 5][i] ?? 0, deleted: [20, 15, 10, 6, 5, 3, 2][i] ?? 0 })));
        this.gh.setCardDetail("repo-docs", path("docs"), [{ path: "refresh-tokens.md", added: 6, deleted: 0 }]);
        const prs: [string, number, string, Parameters<GhWorld["addCardPullRequest"]>[3]][] = [
          ["acme/api", 412, "Token refresh endpoint", { head: branch, state: "open", checks: "ok", review: "approved" }],
          ["acme/api", 398, "Token table", { head: "cf/token-table", state: "merged", ageMs: 50 * 3_600_000 }],
          ["acme/web", 1088, "Use refresh tokens", { head: branch, state: "open", checks: "running" }],
          ["acme/auth-lib", 58, "Rotate on refresh", { head: "cf/auth-tokens-2", base: branch, state: "open", checks: "running" }],
          ["acme/auth-lib", 57, "Rotate refresh tokens", { head: branch, state: "open", checks: "failed" }],
          ["acme/auth-lib", 51, "Token helpers", { head: "cf/token-helpers", state: "merged", ageMs: 70 * 3_600_000 }],
          ["acme/docs", 19, "Refresh token docs", { head: branch, state: "draft" }],
        ];
        for (const [slug, n, title, o] of prs) this.gh.addCardPullRequest(slug, n, title, o);
        s.linkedPullRequests = prs.map(([slug, n]) => ({ slug, number: n, url: `https://github.com/${slug}/pull/${String(n)}`, linkedAt: ago(20) }));
        this.publishThread(s);
        return s.id;
      }
      case "home": {
        const s = this.threads.get("s-ti-home") ?? this.addThread({ ...base, id: "s-ti-home", projectId: "", worktreePath: HOME, name: "Plan the week" });
        this.publishThread(s);
        return s.id;
      }
      default:
        throw new CommandError("invalid", "scenario must be single, archived, ws9, home, child-server or lists");
    }
  }

  /**
   * thread.project.add like the daemon (thread/members.go): in worktree mode a git
   * project gets its worktree for the thread's branch (shared, else made; the placement
   * check's refusals), otherwise its own checkout; the thread leaves its workspace. The
   * mock restarts nothing.
   */
  addThreadProject(s: MockThread, ref: string): MockThread {
    this.refuseSetChange(s);
    const p = this.projectRef(ref);
    if (this.projectIdsOf(s).includes(p.id)) throw new CommandError("unavailable", `project ${p.name} is already one of thread ${s.id}'s projects`);
    let path = this.mainPathOf(p.id);
    let made = false;
    if (s.createdWorktree && s.branch && p.git !== false) {
      const m: { outcome: PlacementOutcome; path?: string; message?: string } | undefined = this.checkPlacement([p.id], s.branch, false).members[0];
      if (m?.outcome === PlacementOutcome.REFUSED) throw new CommandError("unavailable", (m.message ?? "").replace(/^failed precondition: /, ""));
      made = m?.outcome === PlacementOutcome.NEW;
      path = made ? this.addWorktree(p, s.branch, "").path : (m?.path ?? path);
    }
    const left = this.leaveWorkspace(s);
    s.projectIds = [...this.projectIdsOf(s), p.id].sort();
    s.checkoutPaths = { ...s.checkoutPaths, [p.id]: path };
    this.logs.addNote(s.id, `Added project ${p.name} to this thread (${made ? "new worktree" : "checkout"} ${path}).${left}`);
    this.publishThread(s);
    return s;
  }

  /** thread.project.remove like the daemon: never the cwd's project; the checkout stays; the thread leaves its workspace. */
  removeThreadProject(s: MockThread, ref: string): MockThread {
    this.refuseSetChange(s);
    const p = this.projects.get(ref) ?? [...this.projects.values()].find((x) => x.name === ref);
    const id = p?.id ?? ref;
    if (!this.projectIdsOf(s).includes(id)) throw new CommandError("unavailable", `"${ref}" is not one of thread ${s.id}'s projects`);
    const name = p?.name ?? id;
    if (id === s.projectId) throw new CommandError("unavailable", `${name} is where thread ${s.id} runs; run it in another project first (thread run-in)`);
    const path = s.checkoutPaths[id] ?? "";
    const left = this.leaveWorkspace(s);
    s.projectIds = this.projectIdsOf(s).filter((x) => x !== id);
    const { [id]: _gone, ...rest } = s.checkoutPaths;
    s.checkoutPaths = rest;
    this.logs.addNote(s.id, `Removed project ${name} from this thread.${path ? ` Its checkout (${path}) stays on disk.` : ""}${left}`);
    this.publishThread(s);
    return s;
  }

  /** The member `ref` of `s` when its checkout has uncommitted changes (thread.project.remove's confirmation). */
  dirtyMember(s: MockThread, ref: string): MockCheckout | undefined {
    const c = this.checkoutsOf(s).find((x) => !x.primary && (x.projectId === ref || x.projectName === ref));
    const wt = c ? this.projects.get(c.projectId)?.worktrees.find((w) => w.path === c.path) : undefined;
    return wt?.status.dirty ? c : undefined;
  }

  private refuseSetChange(s: MockThread): void {
    if (s.archivedAt !== null) throw new CommandError("unavailable", `thread ${s.id} is archived; unarchive it first`);
    if (this.projectIdsOf(s).length === 0 && !s.workspaceId) throw new CommandError("unavailable", `thread ${s.id} has no project; start a thread in the project instead`);
    if (!s.projectId && s.workspaceId) throw new CommandError("unavailable", `thread ${s.id}: it runs in workspace ${s.workspaceId}'s folder; move it to one of its projects first (thread run-in)`);
  }

  /** Clears the thread's workspace reference; the note's sentence about it ("" when it had none). */
  private leaveWorkspace(s: MockThread): string {
    if (!s.workspaceId) return "";
    const name = this.workspaces.get(s.workspaceId)?.name ?? s.workspaceId;
    s.workspaceId = "";
    return ` The thread no longer follows workspace ${name}: its projects are its own set now.`;
  }

  /** A project's main worktree (its folder without git). */
  private mainPathOf(projectId: string): string {
    const r = this.projectRef(projectId);
    return r.worktrees.find((w) => w.isMain)?.path ?? r.path;
  }

  /**
   * thread.move like the daemon (internal/store/thread/move.go): a thread without a project
   * or workspace goes into a project (`project`) or a workspace (`workspace`, `project` its
   * primary: a member or "workspace"), placed as thread.new places one: `new-worktree`
   * true a new branch (`branch` an existing one, else cf/<slug of the new name>) with a
   * worktree in every git project, false each project's own checkout, absent the
   * threads.default_worktree setting; `worktree` an existing checkout. CheckMove's
   * refusals and checkPlacement's. pending_move and naming are on for moveDelayMs; then the
   * thread is renamed (MOVED_NAME) and runs there, with the daemon's timeline note. Busy:
   * it returns at once with pending_move set and lands ~2 ticks after the turn ends.
   * moveFail fails it after the wait, as a refused set_cwd: nothing moves, last_error and
   * the note say why.
   */
  async moveThread(s: MockThread, args: Record<string, string>): Promise<InvokeOut> {
    const label = s.name ? `${s.name} (${s.id})` : s.id;
    if (s.projectId || s.workspaceId || this.projectIdsOf(s).length > 0) throw new CommandError("unavailable", `thread ${s.id} already has a project; only a thread without one can be moved`);
    if (s.archivedAt !== null) throw new CommandError("unavailable", `thread ${s.id} is archived; unarchive it first`);
    if (s.resident) throw new CommandError("unavailable", `thread ${s.id} is the resident ${s.resident} thread; it cannot be moved`);
    if (s.transcriptMissing) throw new CommandError("unavailable", `thread ${s.id} cannot be moved: ${TRANSCRIPT_MISSING_MESSAGE}`);
    if (s.pendingMove) throw new CommandError("unavailable", `thread ${s.id} is already moving`);
    if (!args.project && !args.workspace && !args.worktree) throw new CommandError("invalid", "name the project or workspace to move the thread to");
    const ws = args.workspace ? this.workspaceRef(args.workspace) : undefined;
    const ids = ws ? [...ws.members] : [this.projectRef(args.project || this.projectOfPath(args.worktree ?? "")).id];
    let primary = ws ? (args.project === "workspace" ? "workspace" : args.project ? this.projectRef(args.project).id : ws.defaultPrimary || ids[0] || "workspace") : (ids[0] ?? "");
    if (ws && primary !== "workspace" && !ids.includes(primary)) throw new CommandError("unavailable", `${args.project ?? ""} is not in workspace ${ws.name}`);
    if (!primary) primary = "workspace";
    const flag = args["new-worktree"];
    const newWorktree = args.worktree ? false : flag === "true" ? true : flag === "false" ? false : this.settings.values()["threads.default_worktree"] === "new";
    const git = ids.filter((id) => this.projectRef(id).git !== false);
    if (newWorktree && git.length === 0) {
      const p = this.projectRef(ids[0] ?? "");
      throw new CommandError("unavailable", `${p.name} is not a git repository; threads run in its current checkout`);
    }
    const branch = newWorktree ? args.branch || `cf/${promptSlug(MOVED_NAME)}` : "";
    if (newWorktree) {
      const members: { outcome: PlacementOutcome; message?: string }[] = this.checkPlacement(git, branch, false).members;
      const refused = members.find((m) => m.outcome === PlacementOutcome.REFUSED);
      if (refused) throw new CommandError("unavailable", (refused.message ?? "").replace(/^failed precondition: /, ""));
    }
    const place = ws ? `workspace ${ws.name}` : this.projectRef(ids[0] ?? "").name;
    s.pendingMove = { projectId: primary === "workspace" ? "" : primary, workspaceId: ws?.id ?? "", worktreePath: "", branch };
    s.naming = true;
    this.publishThread(s);
    const gen = this.generation;
    const land = (): string => {
      s.landMove = null;
      s.naming = false;
      if (this.moveFail !== null) {
        const why = this.moveFail;
        s.pendingMove = null;
        s.lastError = why;
        this.logs.addNote(s.id, `Could not move this thread to ${place}: ${why}. It stays where it was, without a project.`);
        this.publishThread(s);
        throw new CommandError("unavailable", `Claude did not move to ${place}: ${why}`);
      }
      const paths: Record<string, string> = {};
      const made: string[] = [];
      for (const id of ids) {
        const p = this.projectRef(id);
        if (!newWorktree || p.git === false) paths[id] = args.worktree && id === ids[0] ? args.worktree : this.mainPathOf(id);
        else {
          const have = p.worktrees.find((w) => !w.isMain && w.branch === branch);
          const w = have ?? this.addWorktree(p, branch, args.branch ? "" : args.base || (p.remotes.length > 0 ? `origin/${p.defaultBranch}` : p.defaultBranch));
          if (!have) made.push(id);
          paths[id] = w.path;
        }
      }
      const cwd = primary === "workspace" && ws ? this.workspaceDirOf(ws) : (paths[primary] ?? "");
      s.pendingMove = null;
      s.projectId = primary === "workspace" ? "" : primary;
      s.workspaceId = ws?.id ?? "";
      s.projectIds = ws ? [...ids].sort() : [];
      s.checkoutPaths = paths;
      s.worktreePath = cwd;
      s.createdWorktree = newWorktree;
      s.branch = branch;
      s.baseRef = newWorktree && made.length > 0 && !args.branch ? args.base || "origin/main" : "";
      s.name = MOVED_NAME;
      s.autoNamed = true;
      s.lastError = "";
      const how = newWorktree ? (made.length > 0 && !args.branch ? ` (new worktree on ${branch})` : ` (new worktree on existing branch ${branch})`) : ` (${cwd})`;
      this.logs.addNote(s.id, `Moved this thread to ${place}${how}.`);
      for (const id of made) this.actions.worktreeCreated(s.id, id, paths[id] ?? "");
      this.publishThread(s);
      return `moved thread ${MOVED_NAME} (${s.id}) to ${ws ? `workspace ${ws.id}, ` : `${place}, `}in ${cwd}${how}`;
    };
    if (s.status === ThreadStatus.BUSY) {
      // Mid-turn: the daemon returns at once and moves the thread once its turn ends.
      s.landMove = () => {
        try {
          land();
        } catch {
          // The failure shows as the note, last_error and pending_move clearing.
        }
      };
      s.moveIn = 2;
      return { message: `thread ${label} moves to ${place} once its turn ends`, resultJson: JSON.stringify({ id: s.id }) };
    }
    await sleep(this.moveDelayMs);
    if (gen !== this.generation) throw new CommandError("unavailable", "mock reset while thread.move ran");
    return { message: land(), resultJson: JSON.stringify({ id: s.id, worktreePath: s.worktreePath }) };
  }

  /** The project whose worktree holds `path` (thread.move --worktree without a project). */
  private projectOfPath(path: string): string {
    for (const p of this.projects.values()) if (p.worktrees.some((w) => w.path === path)) return p.id;
    throw new CommandError("notfound", `no project has a checkout at ${path}`);
  }

  /**
   * thread.run-in like the daemon: the target is one of the thread's checkouts (by project
   * or path) or "workspace" (its workspace's folder). A stopped thread moves at once; a
   * running one gets the target as pendingWorktreePath and moves ~2s after it stops being
   * busy (MockThread.moveIn). Asking for the current checkout cancels a queued move.
   */
  runIn(s: MockThread, projectRef: string, worktree: string): MockThread {
    const target = this.runInTarget(s, projectRef, worktree);
    if (s.state === ThreadState.CLOSING) throw new CommandError("unavailable", `thread ${s.id} is closing`);
    if (s.state === ThreadState.DISCONNECTED || target.path === s.worktreePath) {
      s.pendingWorktreePath = "";
      this.moveTo(s, target.projectId, target.path);
    } else {
      s.pendingWorktreePath = target.path;
      s.moveIn = 2;
    }
    this.publishThread(s);
    return s;
  }

  private runInTarget(s: MockThread, projectRef: string, worktree: string): { projectId: string; path: string } {
    const ws = s.workspaceId ? this.workspaces.get(s.workspaceId) : undefined;
    if (projectRef === "workspace" || (ws && worktree && worktree === this.workspaceDirOf(ws))) {
      if (!ws) throw new CommandError("unavailable", `thread ${s.id} has no workspace`);
      return { projectId: "", path: this.workspaceDirOf(ws) };
    }
    const cos = this.checkoutsOf(s).filter((c) => c.path);
    if (cos.length < 2 && !ws) throw new CommandError("unavailable", `thread ${s.id} has one checkout`);
    const c = worktree ? cos.find((x) => x.path === worktree) : cos.find((x) => x.projectId === this.projectRef(projectRef).id);
    if (!c) throw new CommandError("unavailable", `${projectRef || worktree} is not one of thread ${s.id}'s checkouts`);
    return { projectId: c.projectId, path: c.path };
  }

  private applyMove(s: MockThread): void {
    const path = s.pendingWorktreePath;
    s.pendingWorktreePath = "";
    const ws = s.workspaceId ? this.workspaces.get(s.workspaceId) : undefined;
    const c = this.checkoutsOf(s).find((x) => x.path === path);
    if (c) {
      this.moveTo(s, c.projectId, c.path);
    } else if (ws && path === this.workspaceDirOf(ws)) {
      this.moveTo(s, "", path);
    }
    this.publishThread(s);
  }

  /** The daemon's movedTo: the cwd moves, the checkout it leaves stays recorded and the one it moves to is. */
  private moveTo(s: MockThread, projectId: string, path: string): void {
    if (s.projectId) s.checkoutPaths = { ...s.checkoutPaths, [s.projectId]: s.worktreePath };
    s.worktreePath = path;
    s.projectId = projectId;
    if (projectId) s.checkoutPaths = { ...s.checkoutPaths, [projectId]: path };
  }

  /** workspace.add-project: nothing on disk changes. */
  addWorkspaceProject(workspace: string, projectRef: string): MockWorkspace {
    const ws = this.workspaceRef(workspace);
    const project = this.projectRef(projectRef);
    if (ws.members.includes(project.id)) throw new CommandError("unavailable", `${project.name} is already in workspace ${ws.name}`);
    ws.members = [...ws.members, project.id].sort();
    this.publishWorkspace(ws);
    return ws;
  }

  /** Live threads whose cwd is in one of these worktrees (the daemon's removal guard). */
  private threadsIn(paths: readonly string[]): MockThread[] {
    // The daemon's worktreeThreads: every thread but an archived one, whatever its state.
    return [...this.threads.values()].filter((s) => s.archivedAt === null && paths.some((p) => s.worktreePath === p || s.worktreePath.startsWith(`${p}/`)));
  }

  private dropWorktree(path: string): void {
    for (const project of this.projects.values()) {
      if (!project.worktrees.some((w) => w.path === path)) continue;
      project.worktrees = project.worktrees.filter((w) => w.path !== path);
      this.projectEvents.publish({ event: { case: "worktreeRemoved", value: { projectId: project.id, path } } });
    }
    this.closeShells((l) => l[LABEL_WORKTREE] === path);
    this.actions.stopBackground((r) => r.worktreePath === path);
  }

  /** workspace.remove-project: nothing on disk changes; a default primary that was the project becomes "workspace". */
  removeWorkspaceProject(workspace: string, projectRef: string): MockWorkspace {
    const ws = this.workspaceRef(workspace);
    // Like the daemon's memberRef: a member's id first (an unregistered one too), else a project ref.
    const id = ws.members.includes(projectRef) ? projectRef : this.projectRef(projectRef).id;
    if (!ws.members.includes(id)) throw new CommandError("unavailable", `${projectRef} is not in workspace ${ws.name}`);
    ws.members = ws.members.filter((m) => m !== id);
    if (ws.defaultPrimary === id) ws.defaultPrimary = "workspace";
    this.publishWorkspace(ws);
    return ws;
  }

  /** workspace.remove: the workspace (a synthetic one's managed dir with it); threads keep their projects. */
  removeWorkspace(workspace: string): void {
    const ws = this.workspaceRef(workspace);
    this.workspaces.delete(ws.id);
    this.workspaceEvents.publish({ event: { case: "removedId", value: ws.id } });
  }

  // ---- Threads -----------------------------------------------------------------

  private addThread(o: Partial<MockThread> & Pick<MockThread, "id" | "projectId" | "worktreePath" | "name" | "model" | "effort">): MockThread {
    const state = o.state ?? ThreadState.CONNECTED;
    const status = o.status ?? ThreadStatus.IDLE;
    const s: MockThread = {
      claudeSessionId: `cl-${o.id}`,
      autoNamed: true,
      status,
      statusReason: o.statusReason ?? defaultReason(status),
      statusChangedAt: o.statusChangedAt ?? o.lastActivityAt ?? new Date(),
      busyTool: o.busyTool ?? "",
      createdAt: new Date(),
      lastActivityAt: new Date(),
      exitCode: 0,
      disconnectReason: "",
      lastError: "",
      parentId: "",
      createdBy: "",
      createdByName: "",
      brief: "",
      labels: [],
      permissionMode: PermissionMode.AUTO,
      baseRef: "",
      createdWorktree: false,
      projectIds: [],
      branch: "",
      checkoutPaths: {},
      setup: null,
      setupPlace: null,
      setupHold: null,
      nameProvisional: false,
      workspaceId: "",
      pendingWorktreePath: "",
      pendingMove: null,
      landMove: null,
      pinned: false,
      archivedAt: null,
      snoozedUntil: null,
      savedAt: null,
      snoozeEvent: null,
      snoozeEndedBy: "",
      autoSaved: null,
      returnedAt: null,
      effortPending: false,
      firstMessage: null,
      onReady: [],
      linkedPullRequests: [],
      usage: [],
      contextTokens: 0,
      contextModel: "",
      lastResultAt: null,
      retry: null,
      moveIn: 0,
      settleIn: 0,
      nameIn: 0,
      pendingName: "",
      held: false,
      owner: "",
      resident: "",
      epoch: 1,
      transcriptMissing: false,
      ...o,
      state,
    };
    // Create records every checkout that exists (the daemon's placement); the rest at a later start.
    s.checkoutPaths = { ...this.recordedPaths(s), ...o.checkoutPaths };
    this.threads.set(s.id, s);
    this.layoutSeen.set(s.id, { archived: s.archivedAt !== null, snoozed: s.snoozedUntil !== null || s.savedAt !== null, pinned: s.pinned, name: s.name });
    return s;
  }

  /** The checkouts of s that exist, by project id: what the daemon records (Thread.checkout_paths). */
  private recordedPaths(s: MockThread): Record<string, string> {
    return Object.fromEntries(
      this.checkoutsOf(s)
        .filter((c) => c.path && !c.missing)
        .map((c) => [c.projectId, c.path]),
    );
  }

  /** Thread.project_ids: the set and the primary, sorted (a workspace's members are copied into the set when the thread is made). */
  projectIdsOf(s: MockThread): string[] {
    const ids = new Set(s.projectIds);
    if (s.projectId) ids.add(s.projectId);
    return [...ids].sort();
  }

  /**
   * ThreadService.Checkouts (the daemon's CheckoutsOf): per project of the set, by id, the
   * path the thread records (the primary at its cwd) and what that worktree has checked out
   * now; a member with none recorded is resolved: a plain folder the folder; in worktree
   * mode a git member's worktree on the thread's branch (missing when not made yet, at the
   * path the daemon would make it); otherwise its main worktree.
   */
  checkoutsOf(s: MockThread): MockCheckout[] {
    const worktreeMode = s.createdWorktree && s.branch !== "";
    return this.projectIdsOf(s).map((id) => {
      const project = this.projects.get(id);
      const recorded = id === s.projectId ? "" : (s.checkoutPaths[id] ?? "");
      const none = { branch: "", head: "", detached: false, isMain: false, createdBranch: "", moved: false };
      if (!project) return { projectId: id, projectName: "", path: recorded, ...none, primary: false, missing: true, git: false, worktreeMode: false };
      const git = project.git !== false;
      const at = (path: string, primary: boolean, missing = false): MockCheckout => {
        const wt = project.worktrees.find((w) => path === w.path || (primary && path.startsWith(`${w.path}/`)));
        const mode = git && worktreeMode && wt?.isMain !== true;
        const branch = wt?.branch ?? (mode && !wt ? s.branch : "");
        return {
          projectId: id,
          projectName: project.name,
          path: primary ? (wt?.path ?? path) : path,
          branch,
          head: wt?.head ?? "",
          detached: wt?.detached === true,
          isMain: wt?.isMain === true,
          primary,
          missing: missing || (git && !wt),
          git,
          worktreeMode: mode,
          createdBranch: mode ? s.branch : "",
          moved: mode && wt !== undefined && (wt.detached === true || wt.branch !== s.branch),
        };
      };
      if (id === s.projectId && project.worktrees.some((w) => s.worktreePath === w.path || s.worktreePath.startsWith(`${w.path}/`))) return at(s.worktreePath, true);
      if (recorded) return at(recorded, false);
      if (!git) return at(project.path, false);
      if (worktreeMode) {
        const wt = project.worktrees.find((w) => !w.isMain && w.branch === s.branch);
        return at(wt?.path ?? this.worktreePathFor(project, s.branch), false, !wt);
      }
      return at(project.worktrees.find((w) => w.isMain)?.path ?? project.path, false);
    });
  }

  threadMsg(s: MockThread): ThreadInit {
    return {
      id: s.id,
      claudeSessionId: s.claudeSessionId,
      projectId: s.projectId,
      projectIds: this.projectIdsOf(s),
      worktreePath: s.worktreePath,
      name: s.name,
      autoNamed: s.autoNamed,
      naming: s.naming ?? false,
      model: s.model,
      effort: s.effort,
      state: s.state,
      status: s.status,
      statusReason: s.statusReason,
      // The daemon's process tracks it: a stopped thread has none.
      busyTool: s.state === ThreadState.CONNECTED ? s.busyTool : "",
      busyUnderPassUp: s.busyUnderPassUp ?? false,
      statusChangedAt: timestampFromDate(s.statusChangedAt),
      createdAt: timestampFromDate(s.createdAt),
      lastActivityAt: timestampFromDate(s.lastActivityAt),
      exitCode: s.exitCode,
      disconnectReason: s.disconnectReason,
      lastError: s.lastError,
      parentId: s.parentId,
      createdBy: s.createdBy,
      createdByName: s.createdByName,
      brief: s.brief,
      labels: s.labels,
      permissionMode: s.permissionMode,
      baseRef: s.baseRef,
      createdWorktree: s.createdWorktree,
      branch: s.branch,
      checkoutPaths: this.projectIdsOf(s).map((id) => ({ projectId: id, path: id === s.projectId ? s.worktreePath : (s.checkoutPaths[id] ?? "") })),
      workspaceId: s.workspaceId,
      pendingWorktreePath: s.pendingWorktreePath,
      ...(s.pendingMove ? { pendingMove: s.pendingMove } : {}),
      ...(s.setup ? { setup: s.setup } : {}),
      nameProvisional: s.nameProvisional,
      pinned: s.pinned,
      ...(s.owner ? { owner: s.owner } : {}),
      ...(s.resident ? { kind: ThreadKind.RESIDENT, residentName: s.resident } : {}),
      epoch: s.epoch,
      ...(s.transcriptMissing ? { transcriptMissing: true } : {}),
      ...(s.archivedAt ? { archivedAt: timestampFromDate(s.archivedAt) } : {}),
      ...(s.snoozedUntil ? { snoozedUntil: timestampFromDate(s.snoozedUntil) } : {}),
      ...(s.savedAt ? { savedAt: timestampFromDate(s.savedAt) } : {}),
      ...(s.savedAt && s.snoozeEvent ? { snoozeEvent: { ...s.snoozeEvent, since: timestampFromDate(s.snoozeEvent.since) } } : {}),
      snoozeEndedBy: s.snoozeEndedBy,
      ...(s.savedAt !== null && s.autoSaved?.savedAt === s.savedAt
        ? { autoSavedAfter: { seconds: BigInt(Math.floor(s.autoSaved.afterMs / 1000)), nanos: (s.autoSaved.afterMs % 1000) * 1_000_000 } }
        : {}),
      effortPending: s.effortPending,
      linkedPullRequests: s.linkedPullRequests.map((l) => ({ slug: l.slug, number: l.number, url: l.url, linkedAt: timestampFromDate(l.linkedAt) })),
      ...usageFields(s.usage),
      ...contextFields(s, this.cacheTTLSeconds()),
      contextWindow: contextWindow(s.model),
      ...agentCounts(this.logs.agentRunsOf(s.id)),
      agentRuns: listRuns(this.logs.agentRunsOf(s.id)),
      // Shells die with the thread's process (mock/shells.ts).
      backgroundShellsRunning: s.state === ThreadState.CONNECTED ? this.logs.shellsOf(s.id) : 0,
      backgroundShells:
        s.state === ThreadState.CONNECTED
          ? this.logs.backgroundShellsOf(s.id).map((c) => ({ taskId: c.taskId, description: c.description, command: c.command, startedAt: timestampFromDate(c.startedAt), ports: c.ports }))
          : [],
      ...(s.retry ? { retry: { attempt: s.retry.attempt, maxRetries: s.retry.maxRetries, retryAt: timestampFromDate(s.retry.retryAt), errorStatus: s.retry.errorStatus, error: s.retry.error } } : {}),
    };
  }

  threadListSnapshot(): ThreadListEventInit {
    return { event: { case: "snapshot", value: { threads: [...this.threads.values()].map((s) => this.threadMsg(s)), retiredUsage: retiredUsage() } } };
  }

  thread(id: string): MockThread {
    const s = this.threads.get(id);
    if (!s) throw new CommandError("notfound", `thread ${id} not found`);
    return s;
  }

  private publishThread(s: MockThread): void {
    this.threadListEvents.publish({ event: { case: "updated", value: this.threadMsg(s) } });
    if (this.ember.watches(s.id)) this.ember.changed();
    this.layoutGlue(s);
  }

  /** What the layout glue last saw of each thread (the daemon's glue remembers the same). */
  private layoutSeen = new Map<string, LayoutSeen>();

  /**
   * The daemon's layout glue for a thread's change (internal/daemon/layout.go): an archive closes its
   * tabs everywhere and a snooze its tabs in its space, a pane whose only tab was its own staying with
   * New thread in its place (docs/notes/put-away-undo.md); unarchived, woken, renamed or pinned keeps its tab when that is a
   * preview; a wake clears the layout's snoozed mark and puts back the tab the snooze closed.
   */
  private layoutGlue(s: MockThread): void {
    const now: LayoutSeen = { archived: s.archivedAt !== null, snoozed: s.snoozedUntil !== null || s.savedAt !== null, pinned: s.pinned, name: s.name };
    const was = this.layoutSeen.get(s.id);
    this.layoutSeen.set(s.id, now);
    if (!was) return;
    if (!was.archived && now.archived) this.layout.threadArchived(s.id);
    if (!was.snoozed && now.snoozed) this.layout.threadSnoozed(s.id);
    const woke = was.snoozed && !now.snoozed;
    const keep = woke || (was.archived && !now.archived) || (!was.pinned && now.pinned) || was.name !== now.name;
    if (woke || keep) this.layout.threadChanged(s.id, { woke, keep });
  }

  /**
   * Thread → stopped (its claude process is gone: the idle stop, a crash). Like the daemon, the status it had
   * is kept, except busy, which becomes ERROR "interrupted".
   * `status`, when given, is the status it had at that moment (tests use it: s-1 flips
   * busy/idle on a timer).
   */
  stopThread(id: string, reason: string, code: number, status?: ThreadStatus): void {
    const s = this.thread(id);
    if (status !== undefined) this.setStatus(s, status);
    if (s.status === ThreadStatus.BUSY) this.setStatus(s, ThreadStatus.ERROR, "interrupted");
    s.state = ThreadState.DISCONNECTED;
    s.disconnectReason = reason;
    s.exitCode = code;
    s.settleIn = 0;
    // A stop while starting: the queued reply never comes (the daemon drops it with the process).
    s.onReady = [];
    // A steer Claude had not read yet never will be (closeUnfinished: Unsent).
    this.logs.dropQueued(id);
    s.lastActivityAt = new Date();
    this.publishThread(s);
  }

  /**
   * Claude linked a pull request to the thread (a pr-link transcript record): appended
   * unless its URL is already linked, like the daemon. agoMs backdates linkedAt (the
   * record's timestamp). Returns whether it was new.
   */
  linkPullRequest(id: string, slug: string, number: number, agoMs = 0, up = false): boolean {
    const s = this.thread(id);
    if (!/^[^/\s]+\/[^/\s]+$/.test(slug) || !Number.isInteger(number) || number <= 0) throw new CommandError("invalid", "slug must be owner/name and number a positive integer");
    if (!Number.isFinite(agoMs) || agoMs < 0) throw new CommandError("invalid", "ago must be a non-negative number of milliseconds");
    const url = `https://github.com/${slug}/pull/${String(number)}`;
    if (s.linkedPullRequests.some((l) => l.url.toLowerCase() === url.toLowerCase())) return false;
    const linkedAt = new Date(Date.now() - agoMs);
    s.linkedPullRequests = [...s.linkedPullRequests, { slug, number, url, linkedAt }];
    this.publishThread(s);
    // up: copied up the creator chain as the daemon does (prlink_children.go), via the
    // direct child at each hop; a creator that has the URL keeps its row.
    const seen = new Set([id]);
    let child = s;
    while (up) {
      const p = this.threads.get(child.createdBy);
      if (!p || seen.has(p.id)) break;
      seen.add(p.id);
      if (!p.linkedPullRequests.some((l) => l.url.toLowerCase() === url.toLowerCase())) {
        p.linkedPullRequests = [...p.linkedPullRequests, { slug, number, url, linkedAt, via: child.id }];
        this.publishThread(p);
      }
      child = p;
    }
    return true;
  }

  /**
   * A pull request linked to the thread by hand (thread.pr.link, ThreadService.LinkPullRequest):
   * a GitHub pull request URL or owner/name#N, appended unless its URL (case aside) is
   * linked already, like the daemon (which also copies it up the creator chain; the mock
   * does not). Anything else is refused as not a pull request.
   */
  linkPullRequestByHand(id: string, ref: string): { linked: boolean; link: MockThread["linkedPullRequests"][number] } {
    const s = this.thread(id);
    const t = ref.trim();
    const owner = "([A-Za-z0-9][A-Za-z0-9_-]{0,38})";
    const name = "([A-Za-z0-9._-]{1,100})";
    const m = new RegExp(`^${owner}/${name}#([0-9]{1,9})$`).exec(t) ?? new RegExp(`^(?:https?://)?(?:www\\.)?github\\.com/${owner}/${name}/pull/([0-9]{1,9})(?:[/?#].*)?$`).exec(t);
    const number = Number(m?.[3] ?? "0");
    if (!m || m[2] === "." || m[2] === ".." || number <= 0) {
      throw new CommandError("invalid", `invalid argument: "${t}" is not a GitHub pull request (want a https://github.com/owner/name/pull/123 URL or owner/name#123)`);
    }
    const slug = `${m[1] ?? ""}/${m[2] ?? ""}`;
    const url = `https://github.com/${slug}/pull/${String(number)}`;
    const had = s.linkedPullRequests.find((l) => l.url.toLowerCase() === url.toLowerCase());
    if (had) return { linked: false, link: had };
    const link = { slug, number, url, linkedAt: new Date() };
    s.linkedPullRequests = [...s.linkedPullRequests, link];
    this.publishThread(s);
    return { linked: true, link };
  }

  /**
   * pr.create's link of its pull request to the thread that ran it (the daemon's
   * linkCallerPR): as thread.pr.link, with the line its message gets. A failed link is
   * reported, never thrown: the pull request is open either way.
   */
  linkCallerPR(id: string, url: string): ThreadLinkOut {
    try {
      const r = this.linkPullRequestByHand(id, url);
      const s = this.thread(id);
      const label = s.name ? `${s.name} (${s.id})` : s.id;
      const pr = `${r.link.slug}#${String(r.link.number)}`;
      const link = { threadId: id, linked: r.linked, slug: r.link.slug, number: r.link.number, url: r.link.url };
      return { line: r.linked ? `linked ${pr} to thread ${label}` : `thread ${label} already has ${pr} linked`, link };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return { line: `could not link ${url} to thread ${id}: ${msg}`, link: { threadId: id, linked: false, url, error: msg } };
    }
  }

  /** Test control: the clock stops (or, held false, resumes) changing this thread (MockThread.held); controls and input always do. */
  holdThread(id: string, held = true): void {
    this.thread(id).held = held;
  }

  /**
   * Claude Code deleted the thread's transcript (or, with false, it is back): the thread is
   * stopped (held, so the clock leaves it alone) and flagged, like the daemon's check at a
   * stop or a refused start (docs/notes/transcript-deleted.md).
   */
  setTranscriptMissing(id: string, missing: boolean): void {
    const s = this.thread(id);
    if (missing && s.state !== ThreadState.DISCONNECTED) this.stopThread(id, "idle", 0, s.status === ThreadStatus.BUSY ? ThreadStatus.IDLE : undefined);
    s.held = s.held || missing;
    s.transcriptMissing = missing;
    this.publishThread(s);
  }

  /**
   * Holds a thread's name in regeneration (Thread.naming) until turned off, for a test or a
   * screenshot of the muted, italic name; thread.regenerate-name turns it on only for its wait.
   */
  setNaming(id: string, on: boolean): void {
    const s = this.thread(id);
    s.naming = on;
    this.publishThread(s);
  }

  /** The daemon's refusal of a message or fork to a thread whose transcript is gone. */
  refuseTranscriptMissing(id: string): void {
    const s = this.thread(id);
    if (s.transcriptMissing && s.state === ThreadState.DISCONNECTED) throw new CommandError("unavailable", TRANSCRIPT_MISSING_MESSAGE);
  }

  /** ThreadService.Restart: a running thread restarts with the current environment; any other is left as it is. */
  restartThread(id: string): boolean {
    const s = this.thread(id);
    if (s.state !== ThreadState.CONNECTED && s.state !== ThreadState.STARTING) return false;
    this.logs.restart(id);
    this.publishThread(s);
    return true;
  }

  /**
   * Puts a thread where a setup in `state` (mock/setup.ts SETUP_SCRIPTS) has it: its setup,
   * state, status and timeline, its cwd gone until a placement landed. Held, so the clock
   * leaves it there. Scripting the next state moves it on, as a step or a retry would.
   * `queued`: a message sent during the setup waits in its timeline.
   */
  scriptSetup(id: string, state: string, queued: boolean): void {
    const s = this.thread(id);
    const script = setupScript(state);
    const row = setupRowState(script.phase);
    s.setupPlace ??= { worktreePath: s.worktreePath, checkoutPaths: s.checkoutPaths };
    const placed = script.placed === true;
    s.held = true;
    s.setup = setupMessage(script, new Date());
    s.state = row.state;
    this.setStatus(s, row.status, row.reason);
    s.disconnectReason = row.state === ThreadState.DISCONNECTED ? row.reason : "";
    s.lastError = script.error ?? "";
    s.worktreePath = placed ? s.setupPlace.worktreePath : "";
    s.checkoutPaths = placed ? s.setupPlace.checkoutPaths : {};
    s.createdWorktree = placed;
    s.branch = placed ? SETUP_BRANCH : "";
    s.nameProvisional = !placed && s.setup.phase === ThreadSetupPhase.RUNNING;
    this.logs.loadSetup(id, row.state === ThreadState.DISCONNECTED, queued, s.setupHold?.first ?? null);
    this.publishThread(s);
  }

  /** Whether a setup that has not finished keeps a message, as the daemon's Send does: it queues, and after a failure or a cancel tries again. */
  heldBySetup(id: string, m: SetupMessage): boolean {
    const s = this.thread(id);
    const phase = s.setup?.phase;
    if (phase === undefined || phase === ThreadSetupPhase.DONE) return false;
    if (phase === ThreadSetupPhase.RUNNING && s.setup?.background !== true) throw new CommandError("unavailable", `thread ${id} is still being set up; it cannot be sent to yet`);
    s.setupHold ??= { draftJson: "", first: null, queued: [] };
    s.setupHold.queued.push(m);
    if (phase !== ThreadSetupPhase.RUNNING) this.scriptSetup(id, "running", false);
    return true;
  }

  /** thread.setup.retry: back to running, or refused as scripted. */
  retrySetup(id: string): void {
    const s = this.thread(id);
    if (!isSetupStopped(s.setup?.phase)) throw new CommandError("unavailable", `thread ${id} has no setup to try again`);
    this.scriptSetup(id, "running", false);
  }

  /** thread.setup.cancel: what a running background setup made goes; too late once it is done. */
  cancelSetup(id: string): void {
    const s = this.thread(id);
    if (s.setup?.phase === ThreadSetupPhase.DONE) {
      throw new CommandError("unavailable", `thread ${id} finished its setup: it was too late to cancel it, and Claude is starting; interrupt it instead`);
    }
    if (s.setup?.phase !== ThreadSetupPhase.RUNNING) throw new CommandError("unavailable", `thread ${id}'s setup is not running`);
    if (s.setup.background !== true) throw new CommandError("unavailable", `thread ${id}'s creator is waiting for its setup; stop that call instead`);
    this.scriptSetup(id, "cancelled", false);
  }

  /** thread.setup.discard: the thread goes, and what it kept comes back. No tombstone, as the daemon leaves none. */
  discardSetup(id: string): string {
    const s = this.thread(id);
    if (!isSetupStopped(s.setup?.phase)) throw new CommandError("unavailable", `only a failed or canceled setup can be discarded; thread ${id} has none`);
    const hold = s.setupHold;
    const out = { draftJson: hold?.draftJson ?? "", error: s.setup?.error ?? "", first: hold?.first ?? { text: SETUP_PROMPT, composerText: "", attachments: [] }, queued: hold?.queued ?? [], keptWorktrees: [] };
    this.removeOne(s);
    return JSON.stringify(out);
  }

  /**
   * The detector's reading changed (reason defaults to a typical one for the status).
   * busyTool: the running tool to show (Thread.busy_tool); kept only while busy and not
   * compacting. Omitted: unchanged (dropped when the status no longer allows one).
   */
  setThreadStatus(id: string, status: ThreadStatus, reason?: string, busyTool?: string): void {
    const s = this.thread(id);
    if (s.state === ThreadState.DISCONNECTED) throw new CommandError("unavailable", "thread is disconnected");
    if (status === ThreadStatus.ERROR) throw new CommandError("invalid", "error is set only by a disconnect while busy");
    this.setStatus(s, status, reason);
    if (busyTool !== undefined) s.busyTool = busyToolFor(s.status, s.statusReason, busyTool);
    s.lastActivityAt = new Date();
    this.publishThread(s);
  }

  /**
   * The open passed-up questions' overlay by lead (internal/store/thread/waiting.go shownLocked):
   * the question shown over the lead's own status (raw), unless that is a request of its own.
   */
  private readonly passUpOverlay = new Map<string, { question: string; raw: { status: ThreadStatus; reason: string } }>();

  /** Shows a lead's status under its passed-up question's overlay (applyWaitingLocked). */
  private showPassUp(s: MockThread, pu: { question: string; raw: { status: ThreadStatus; reason: string } }): void {
    const own = pu.raw.status === ThreadStatus.NEEDS_ATTENTION && /^(permission|question):/.test(pu.raw.reason);
    if (own) this.setStatus(s, pu.raw.status, pu.raw.reason);
    else {
      this.setStatus(s, ThreadStatus.NEEDS_ATTENTION, pu.question);
      // The raw tool stays while it is busy (runner.go publishStatus reads the raw status).
      if (pu.raw.status === ThreadStatus.BUSY) s.busyTool = busyToolFor(pu.raw.status, pu.raw.reason, s.busyTool);
    }
    s.busyUnderPassUp = !own && pu.raw.status === ThreadStatus.BUSY;
  }

  /** Sets status and reason, stamping statusChangedAt when either changes (Thread.setStatus). */
  private setStatus(s: MockThread, status: ThreadStatus, reason: string = defaultReason(status)): void {
    s.busyTool = busyToolFor(status, reason, s.busyTool);
    if (s.status === status && s.statusReason === reason) return;
    s.status = status;
    s.statusReason = reason;
    s.statusChangedAt = new Date();
  }

  /**
   * The sketch's scripted thread (mock/thread.ts) in a state: "Fix stale PR badge" in
   * code-foundry, connected, accept-edits. Replaces it when it exists.
   */
  addScriptedThread(state: ScriptedThreadState, id = "s-r1"): MockThread {
    if (this.threads.has(id)) {
      this.threads.delete(id);
      this.threadListEvents.publish({ event: { case: "removedId", value: id } });
    }
    const s = this.addThread({
      id,
      projectId: "repo-cf",
      worktreePath: CF,
      name: "Fix stale PR badge",
      model: "claude-opus-5-5[1m]",
      effort: "high",
      permissionMode: PermissionMode.ACCEPT_EDITS,
      createdAt: new Date(Date.now() - 10 * 60_000),
      // The earlier turn's result, two minutes ago: the cache is warm.
      contextTokens: 25_700,
      contextModel: "claude-opus-4-8",
      lastResultAt: new Date(Date.now() - 2 * 60_000),
      retry: null,
    });
    this.logs.load(id, state);
    // The agents panel sketch's thread (mock/agents.ts).
    if (state === "agents") s.name = "Agents panel";
    if (state === "crashed") {
      // Before the handshake (the daemon's failStart): no turn ran; status error "did not start".
      s.lastError = `Claude did not start: exit code 1: ${CRASH_STDERR}`;
      s.contextTokens = 0;
      s.lastResultAt = null;
      this.stopThread(id, "spawn failed", 1, ThreadStatus.UNSPECIFIED);
      this.setStatus(s, ThreadStatus.ERROR, "did not start");
    }
    this.publishThread(s);
    return s;
  }

  /** threads.cache_ttl_seconds (the daemon's default when unset). */
  private cacheTTLSeconds(): number {
    return Number(this.settings.values()["threads.cache_ttl_seconds"] || 3600);
  }

  /** POST /__mock/thread/cache: the thread's last result `agoSeconds` ago (undefined: when it was, else now), optionally with `tokens`, answered by `model`. */
  ageThreadCache(id: string, agoSeconds: number | undefined, tokens?: number, model?: string): void {
    const s = this.thread(id);
    s.lastResultAt = agoSeconds === undefined ? (s.lastResultAt ?? new Date()) : new Date(Date.now() - agoSeconds * 1000);
    if (tokens !== undefined) s.contextTokens = tokens;
    if (model !== undefined) s.contextModel = model;
    this.publishThread(s);
  }

  /**
   * POST /__mock/thread/retry: Claude retries a failed API request in `inSeconds`
   * (attempt/max, the HTTP status and Claude's error category), or with `clear` the
   * retry went through. The thread says busy meanwhile, as the daemon's would.
   */
  setThreadRetry(id: string, r: { inSeconds: number; attempt: number; maxRetries: number; errorStatus: number; error: string } | null): void {
    const s = this.thread(id);
    if (r) {
      s.retry = { attempt: r.attempt, maxRetries: r.maxRetries, retryAt: new Date(Date.now() + r.inSeconds * 1000), errorStatus: r.errorStatus, error: r.error };
      this.setStatus(s, ThreadStatus.BUSY);
    } else {
      s.retry = null;
    }
    this.publishThread(s);
  }

  /** Emits FocusThread for an existing thread; `explicit` as thread.focus sends it. */
  focusThread(id: string, explicit = false): number {
    this.thread(id);
    return this.emit({ intent: { case: "focusThread", value: explicit ? { threadId: id, explicit } : { threadId: id } } });
  }

  /**
   * Like the daemon's focusCreated: a new thread is focused unless focus=false or another
   * thread created it (docs/notes/child-never-takes-view.md).
   */
  private focusCreated(s: MockThread, args: Record<string, string>): void {
    if (args.focus !== "false" && !s.createdBy) this.focusThread(s.id);
  }

  /**
   * Opens an item verb's tab (view.open.*, panelItemVerbs.ts and mcp.ts) in the layout, as the
   * daemon's tabs.open: a diff that frames nothing lands in the user's own tab, the file picked
   * there when its sides list it (intoUsersDiff; a changed file of the checkout counts as listed).
   */
  private readonly placeItemTab: PlaceTab = (op, keepFocus) => {
    const thread = (op.tab as { thread?: string } | undefined)?.thread ?? "";
    const listed = (root: string, file: string) => (this.gh.details.get(root)?.files ?? []).some((f) => f.path === file);
    this.layout.apply(intoUsersDiff(this.layout.state(), op, thread, listed), "", { keep_focus: keepFocus });
  };

  /** An intent as a command emits it: delivered to WatchIntents watchers and EventService watchers with UI. */
  emit(intent: UiIntentInit): number {
    return this.intents.publish(intent) + this.uiEventWatchers;
  }

  /**
   * A new thread in STARTING. Unnamed for ~1s, then named `pendingName` (the daemon
   * names it in the background), connected after ~2s.
   */
  private createThread(projectId: string, path: string, model: string, effort: string, extra: Partial<MockThread> = {}): MockThread {
    const id = `s-new-${String(this.nextId++)}`;
    // With a first prompt the thread is on that turn already (the daemon says busy at spawn).
    const busy = extra.firstMessage ? { status: ThreadStatus.BUSY, statusReason: "working" } : {};
    const s = this.addThread({ id, projectId, worktreePath: path, name: "", model, effort, state: ThreadState.STARTING, settleIn: 2, nameIn: 1, pendingName: `thread-${id}`, createdAt: new Date(), ...busy, ...extra });
    this.publishThread(s);
    return s;
  }

  /**
   * thread.archive without its confirmation (POST /__mock/thread/archive does what the CLI
   * with --yes does). Archiving closes Claude (busy becomes ERROR "interrupted"), removes the
   * thread's shells, unpins it and stamps archivedAt (the first stamp is kept); unarchiving
   * only clears the stamp. Returns the command's message.
   */
  archiveThread(id: string, archived: boolean): string {
    const s = this.thread(id);
    const label = s.name ? `${s.name} (${s.id})` : s.id;
    if (!archived) {
      // Like the daemon: unarchiving does not cascade.
      if (s.archivedAt !== null) s.returnedAt = new Date();
      s.archivedAt = null;
      this.publishThread(s);
      return `unarchived thread ${label}`;
    }
    // Like the daemon: the hidden threads below it go first, in tree order, then the thread.
    for (const c of this.archiveCascade(s.id)) if (c.archivedAt === null) this.archiveOne(c);
    this.archiveOne(s);
    return `archived thread ${label}`;
  }

  /**
   * A put-away the window sent with --next (internal/command commands_thread_next.go): the layout part
   * first, so the next thread takes the tab's place (a snooze as the glue's snooze would, an archive or
   * a removal only when it fits); the glue then finds it done.
   */
  private putAwayFirst(id: string, next: string | undefined, kind: "close" | "snooze"): void {
    if (!next) return;
    const st = this.layout.state();
    const open = st.spaces.some((sp) => layoutPanes(sp.root).some((p) => (p.tabs ?? []).some((tb) => tb.kind === "thread" && tb.thread === id)));
    if (!open || st.threads?.[id]?.snoozed === true) return;
    if (kind === "snooze") this.layout.threadSnoozed(id, next);
    else this.layout.apply({ op: "close_thread", thread: id, next, next_only: true });
  }

  /** ids with the thread whose tab has the focus last (Go's focusedLast), when the window sent a next thread. */
  private focusedLast(ids: string[], next: string | undefined): string[] {
    if (!next) return ids;
    const st = this.layout.state();
    const sp = st.spaces.find((x) => x.id === st.current_space);
    const pane = sp ? layoutPanes(sp.root).find((p) => p.id === sp.focus) : undefined;
    const front = pane?.tabs?.find((tb) => tb.id === pane.active);
    const f = front?.kind === "thread" ? (front.thread ?? "") : "";
    return ids.includes(f) ? [...ids.filter((x) => x !== f), f] : ids;
  }

  /** Removes one thread: closes Claude, removes its shells, stops its background runs, forgets it. */
  private removeOne(s: MockThread): void {
    if (s.state !== ThreadState.DISCONNECTED) this.stopThread(s.id, "closed", 0);
    this.closeShells((l) => l[LABEL_THREAD] === s.id);
    this.actions.stopBackground((r) => r.threadId === s.id);
    this.threads.delete(s.id);
    this.threadListEvents.publish({ event: { case: "removedId", value: s.id } });
  }

  /**
   * The sidebar rule (lib/inSidebar.ts): a thread no thread created, or one whose creator
   * no longer exists (archived creators still do).
   */
  inSidebar(s: MockThread): boolean {
    return !s.createdBy || !this.threads.has(s.createdBy);
  }

  /**
   * Forgets one thread alone, no cascade (POST /__mock/thread/forget): its children are
   * left with a creator that no longer exists, as after a removal whose cascade skipped
   * them or with older data. They are then in the sidebar (lib/inSidebar.ts).
   */
  forgetThread(id: string): void {
    this.removeOne(this.thread(id));
  }

  /**
   * The threads archiving (or removing) `root` takes with it (the daemon's ArchiveCascade):
   * its descendants in tree order (spawn order, 8 levels, cycle safe), archived ones
   * included (archiving skips them). Every one is hidden: its creator exists.
   */
  archiveCascade(root: string): MockThread[] {
    const out: MockThread[] = [];
    const seen = new Set([root]);
    const walk = (id: string, depth: number) => {
      if (depth > 8) return;
      const kids = [...this.threads.values()].filter((t) => t.createdBy === id).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
      for (const c of kids) {
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        out.push(c);
        walk(c.id, depth + 1);
      }
    };
    walk(root, 1);
    return out;
  }

  /** The unarchived threads archiving `root` takes with it that are mid-turn (thread.archive's confirmation; the daemon's hiddenWorking). */
  private hiddenWorking(root: string): MockThread[] {
    return this.archiveCascade(root).filter((t) => t.archivedAt === null && midTurn(t) !== "");
  }

  /** Archives one thread (no cascade): closes Claude, removes its shells, stops its background runs, unpins, unsnoozes, stamps it. */
  private archiveOne(s: MockThread): void {
    if (s.state !== ThreadState.DISCONNECTED) this.stopThread(s.id, "closed", 0);
    this.closeShells((l) => l[LABEL_THREAD] === s.id);
    this.actions.stopBackground((r) => r.threadId === s.id);
    s.pinned = false;
    s.archivedAt ??= new Date();
    s.snoozedUntil = null;
    s.savedAt = null;
    this.clearWake(s);
    this.publishThread(s);
  }

  /** The daemon's clearSnoozeEnded: a woken thread's "snooze ended" becomes idle "at prompt"; whether it did. */
  private clearWake(s: MockThread): boolean {
    if (s.status !== ThreadStatus.NEEDS_ATTENTION || s.statusReason !== "snooze ended") return false;
    this.setStatus(s, ThreadStatus.IDLE, "at prompt");
    return true;
  }

  /** thread.snooze.clear: a woken thread is idle at its prompt, where it is; another thread is left as it is. Returns the message. */
  clearSnoozeEnded(id: string): string {
    const s = this.thread(id);
    const label = s.name ? `${s.name} (${s.id})` : s.id;
    if (!this.clearWake(s)) return `thread ${label} was not woken from a snooze; nothing to clear`;
    this.publishThread(s);
    return `cleared snooze ended on thread ${label}`;
  }

  /**
   * The daemon's rule for thread.unread (internal/store/thread/unread.go): an idle thread at
   * its prompt, not starting, archived, snoozed, saved or setting up.
   */
  canMarkUnread(s: MockThread): boolean {
    const setupOk = s.setup === null || s.setup.phase === ThreadSetupPhase.DONE || s.setup.phase === ThreadSetupPhase.UNSPECIFIED;
    return s.status === ThreadStatus.IDLE && s.statusReason === "at prompt" && s.state !== ThreadState.STARTING && s.archivedAt === null && s.snoozedUntil === null && s.savedAt === null && setupOk && !s.transcriptMissing;
  }

  /**
   * thread.unread: an idle thread goes back to "finished" (Done), as after a turn not seen; the
   * view already open keeps it (the mock sees a thread only when a view opens, mock/thread.ts).
   * Anything else is refused like the daemon. Returns the message.
   */
  markUnread(id: string): string {
    const s = this.thread(id);
    const label = s.name ? `${s.name} (${s.id})` : s.id;
    if (!this.canMarkUnread(s)) throw new CommandError("unavailable", `thread ${s.id} is not idle at its prompt; only an idle thread at its prompt can be marked unread`);
    this.setStatus(s, ThreadStatus.NEEDS_ATTENTION, "finished");
    this.publishThread(s);
    return `marked thread ${label} unread`;
  }

  /**
   * thread.snooze (POST /__mock/thread/snooze does what the CLI does). A snooze only hides the
   * thread (docs/notes/snooze-without-teardown.md): Claude, its shells, its background runs and its
   * pin stay as they are; it is unarchived and the wake time set (a re-snooze replaces it); null
   * unsnoozes (no attention). Returns the message.
   */
  snoozeThread(id: string, until: Date | null): string {
    const s = this.thread(id);
    const label = s.name ? `${s.name} (${s.id})` : s.id;
    s.snoozeEvent = null;
    if (until === null) {
      if (s.snoozedUntil !== null || s.savedAt !== null) s.returnedAt = new Date();
      s.snoozedUntil = null;
      s.savedAt = null;
      this.publishThread(s);
      return `unsnoozed thread ${label}`;
    }
    s.archivedAt = null;
    s.snoozedUntil = until;
    s.savedAt = null;
    s.snoozeEndedBy = "";
    this.clearWake(s);
    this.publishThread(s);
    return `snoozed thread ${label} until ${until.toISOString()}`;
  }

  /**
   * POST /__mock/thread/snooze?…&live=1: the snooze set and nothing else, the thread left running
   * (now what any snooze does). A message from another thread leaves a snooze in place while the
   * thread works on it; the composer row's pill shows Working and the snooze together then.
   */
  markSnoozed(id: string, until: Date | null, saved: boolean): void {
    const s = this.thread(id);
    s.snoozedUntil = saved ? null : until;
    s.savedAt = saved ? new Date() : null;
    this.publishThread(s);
  }

  /** thread.snooze with save: a snooze with no wake time, so the tick never wakes it; nothing else changes, as for a snooze. Returns the message. */
  saveThread(id: string): string {
    const s = this.thread(id);
    s.archivedAt = null;
    s.snoozedUntil = null;
    if (s.snoozeEvent) s.savedAt = null;
    s.snoozeEvent = null;
    s.snoozeEndedBy = "";
    s.savedAt ??= new Date();
    s.autoSaved = null; // the user's save: theirs now
    this.clearWake(s);
    this.publishThread(s);
    return `saved thread ${s.name ? `${s.name} (${s.id})` : s.id} for later`;
  }

  /** The plugin sources the user snoozed on, newest first (the daemon's snooze_recent_events). */
  private recentSnoozePlugins: string[] = [];

  /**
   * thread.snooze.events (docs/notes/snooze-until-event.md): the thread's linked pull requests
   * that are open and not drafts, newest first, each with the events still pending (no checks
   * finish once its checks are done, no reviewed once approved); the running plugins' wake
   * sources; the recent plugin sources. A linked pull request the GitHub mock does not hold is
   * taken as open with checks running.
   */
  snoozeEventsOf(id: string): { pullRequests: { target: string; number: number; title: string; conditions: string[] }[]; plugins: { target: string; title: string; pluginName: string; args: Record<string, string> }[]; recentPlugins: string[] } {
    const s = this.thread(id);
    const pullRequests = s.linkedPullRequests
      .map((l) => {
        const pr = this.gh.findPr(l.slug, l.number);
        const open = pr === undefined || (pr.state === PullRequestState.OPEN && !pr.draft);
        const checks = pr?.checks;
        const checksDone = checks !== undefined && checks.pending === 0 && checks.total > 0;
        const approved = pr?.reviewDecision === ReviewDecision.APPROVED;
        const conditions = open ? SNOOZE_PR_EVENTS.map((e) => e.condition).filter((c) => !(c === "checks_done" && checksDone) && !(c === "review" && approved)) : [];
        return { target: `${l.slug.toLowerCase()}#${String(l.number)}`, number: l.number, title: pr?.title ?? `Pull request ${String(l.number)}`, conditions };
      })
      .filter((p) => p.conditions.length > 0)
      .sort((a, b) => b.number - a.number);
    const plugins = this.plugins.wakeSources().map((p) => ({ ...p, args: {} }));
    return { pullRequests, plugins, recentPlugins: [...this.recentSnoozePlugins] };
  }

  /**
   * thread.snooze with until-pr/on or until-plugin (docs/notes/snooze-until-event.md): a save for
   * later that the event ends. What the thread cannot wait on now is refused as the daemon
   * refuses it (an event already true, a closed pull request, an unknown source). Returns the
   * message.
   */
  snoozeUntilEvent(id: string, args: Record<string, string>): string {
    const s = this.thread(id);
    const label = s.name ? `${s.name} (${s.id})` : s.id;
    const pr = args["until-pr"] ?? "";
    const plugin = args["until-plugin"] ?? "";
    if ((pr === "") === (plugin === "")) throw new CommandError("invalid", "invalid until-pr: give until-pr or until-plugin, not both");
    const evs = this.snoozeEventsOf(id);
    let ev: MockSnoozeEvent;
    if (pr !== "") {
      const condition = args.on || "checks_done";
      const want = pr.startsWith("#") ? pr : `#${pr.split("#").pop() ?? ""}`;
      const p = evs.pullRequests.find((x) => x.target === pr.toLowerCase() || `#${String(x.number)}` === want);
      const words = SNOOZE_PR_EVENTS.find((e) => e.condition === condition);
      if (!p || !words) throw new CommandError("unavailable", `failed precondition: ${pr} is not an open pull request of this thread`);
      if (!p.conditions.includes(condition)) throw new CommandError("unavailable", `failed precondition: checks on #${String(p.number)} already finished; there is nothing to wait for`);
      const n = `#${String(p.number)}`;
      ev = { kind: "pull_request", target: p.target, condition, args: {}, title: p.title, pluginName: "", label: `${n} ${words.label}`, waitingFor: words.waiting(n), since: new Date() };
    } else {
      const p = evs.plugins.find((x) => x.target === plugin);
      if (!p) throw new CommandError("notfound", `not found: no running plugin's wake source ${plugin}`);
      const argPairs = Object.fromEntries((args.arg ?? "").split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
      ev = { kind: "plugin", target: p.target, condition: "fired", args: argPairs, title: p.title, pluginName: p.pluginName, label: p.target.split("/")[1] ?? p.target, waitingFor: `${p.title} (${p.pluginName})`, since: new Date() };
      this.recentSnoozePlugins = [p.target, ...this.recentSnoozePlugins.filter((t) => t !== p.target)].slice(0, 10);
    }
    s.archivedAt = null;
    s.snoozedUntil = null;
    s.savedAt ??= new Date();
    s.snoozeEvent = ev;
    s.snoozeEndedBy = "";
    s.autoSaved = null; // the user's snooze now, not auto-tidy's save
    this.clearWake(s);
    this.publishThread(s);
    return `snoozed thread ${label} until ${ev.waitingFor}`;
  }

  /**
   * The event of an event snooze happening (POST /__mock/thread/snooze-event-fire?id=…[&by=…]):
   * the snooze ends as a time ends one, with what happened in plain words.
   */
  endEventSnooze(id: string, by?: string): void {
    const s = this.thread(id);
    const ev = s.snoozeEvent;
    if (!ev || !s.savedAt) return;
    const n = ev.label.split(" ")[0] ?? "";
    s.snoozeEndedBy = by ?? (ev.kind === "plugin" ? `${ev.pluginName}: ${ev.title.toLowerCase()}` : (SNOOZE_PR_EVENTS.find((e) => e.condition === ev.condition)?.ended(n) ?? `${n} changed`));
    s.snoozeEvent = null;
    s.savedAt = null;
    this.wakeThread(id);
  }

  /**
   * One auto-tidy pass (POST /__mock/auto-tidy; the daemon's tick, internal/daemon/auto_tidy.go),
   * as if `days` more days had passed: with the settings on, idle threads at rest are saved for
   * later (marked automatic) and old saves archived, and one card per kind replaces the last.
   */
  autoTidy(days = 0): { saved: string[]; archived: string[] } {
    const saveMs = tidyAfterMs(this.settings.value("threads.auto_save_after"));
    const archiveMs = tidyAfterMs(this.settings.value("threads.auto_archive_after"));
    const now = Date.now() + days * 86_400_000;
    const facts = [...this.threads.values()].map((t) => ({
      ...t,
      inSidebar: this.inSidebar(t),
      settingUp: t.setup !== null && t.setup.phase !== ThreadSetupPhase.DONE && t.setup.phase !== ThreadSetupPhase.UNSPECIFIED,
    }));
    const plan = tidyPlan(facts, this.notifications.namedThreads(), now, saveMs, archiveMs);
    const label = (id: string) => this.thread(id).name || id;
    for (const id of plan.save) {
      const s = this.thread(id);
      s.savedAt = new Date();
      s.autoSaved = { savedAt: s.savedAt, afterMs: saveMs };
      this.publishThread(s);
    }
    const archivedNames = plan.archive.map(label);
    for (const id of plan.archive) this.archiveThread(id, true);
    if (plan.save.length > 0) this.notifications.replace(tidyCard("saved", plan.save.map(label)));
    if (plan.archive.length > 0) this.notifications.replace(tidyCard("archived", archivedNames));
    return { saved: plan.save, archived: plan.archive };
  }

  /**
   * The daemon's wake (POST /__mock/thread/wake, or the tick once the time passed): the
   * snooze is cleared and a thread that is stopped, or running at its prompt, needs attention,
   * "snooze ended", stamped now (re-stamped when it already read so); one that works or asks
   * keeps its status.
   */
  wakeThread(id: string): void {
    const s = this.thread(id);
    s.snoozedUntil = null;
    s.returnedAt = new Date();
    const atPrompt = s.state === ThreadState.CONNECTED && (s.status === ThreadStatus.IDLE || (s.status === ThreadStatus.NEEDS_ATTENTION && !/^(permission|question):/.test(s.statusReason)));
    if (s.state === ThreadState.DISCONNECTED || atPrompt) {
      s.status = ThreadStatus.NEEDS_ATTENTION;
      s.statusReason = "snooze ended";
      s.statusChangedAt = new Date();
    }
    this.publishThread(s);
  }

  /**
   * A message to a stopped thread (the daemon's startStopped): claude --resume in a new
   * process, STARTING until the handshake (~2 s), back in the thread list; the status it
   * persisted is replaced by busy "working" at once. `ready` runs once Claude is up; a
   * thread already starting (or stopping: the mock just starts it again) queues it.
   */
  startThread(id: string, ready: () => void): void {
    const s = this.thread(id);
    s.onReady.push(ready);
    if (s.state === ThreadState.STARTING) return;
    s.state = ThreadState.STARTING;
    s.archivedAt = null;
    s.snoozedUntil = null;
    s.savedAt = null;
    // A message starts a turn: the saved status is replaced at once, like the daemon.
    this.setStatus(s, ThreadStatus.BUSY, "working");
    s.settleIn = 2;
    s.disconnectReason = "";
    s.exitCode = 0;
    s.lastError = "";
    s.lastActivityAt = new Date();
    this.publishThread(s);
  }

  /** archiveInterrupts over the thread's own background agents and shells. */
  /** Of ids, the threads archiving or snoozing would cut off, as "name (why)" (the daemon's busy list for several threads). */
  private busyNames(ids: readonly string[]): string[] {
    return ids.flatMap((id) => {
      const s = this.threads.get(id);
      const why = s ? this.interrupts(s).why : "";
      return s && why ? [`${s.name || s.id} (${why})`] : [];
    });
  }

  private interrupts(s: MockThread): { why: string; ends: string } {
    const { backgroundAgentsRunning } = agentCounts(this.logs.agentRunsOf(s.id));
    return archiveInterrupts(s, backgroundAgentsRunning, this.logs.shellsOf(s.id));
  }

  private tickThreads(): void {
    for (const s of this.threads.values()) {
      if (s.held) continue;
      if (s.snoozedUntil !== null && s.snoozedUntil.getTime() <= Date.now()) this.wakeThread(s.id);
      // A queued run-in: the daemon sends set_cwd once the thread is idle.
      if (s.pendingWorktreePath && s.status !== ThreadStatus.BUSY && --s.moveIn <= 0) this.applyMove(s);
      // A thread.move queued mid-turn: it lands once the turn ended (World.moveThread).
      if (s.landMove && s.status !== ThreadStatus.BUSY && --s.moveIn <= 0) s.landMove();
      if (s.nameIn > 0 && --s.nameIn === 0 && !s.name) {
        s.name = s.pendingName;
        this.publishThread(s);
      }
      if (s.settleIn > 0 && --s.settleIn === 0) {
        if (s.state === ThreadState.STARTING) {
          s.state = ThreadState.CONNECTED;
          // A message waiting for the handshake keeps it busy (the reply follows below).
          if (s.onReady.length === 0 && !s.firstMessage) this.setStatus(s, ThreadStatus.IDLE);
          this.publishThread(s);
          // A new thread: its first message goes out once Claude answered the handshake.
          const first = s.firstMessage;
          s.firstMessage = null;
          if (first) this.logs.send(s.id, first.text, first.attachments, first.composerText);
          // A stopped thread started by a message: the reply follows now.
          const ready = s.onReady;
          s.onReady = [];
          for (const f of ready) f();
        } else if (s.state === ThreadState.CLOSING) {
          this.stopThread(s.id, "closed", 0);
        }
        continue;
      }
      // s-1 alternates busy/idle every 4s; attention sticks until input arrives.
      if (s.id === "s-1" && s.state === ThreadState.CONNECTED && s.status !== ThreadStatus.NEEDS_ATTENTION && this.seconds % 4 === 0) {
        this.setStatus(s, s.status === ThreadStatus.BUSY ? ThreadStatus.IDLE : ThreadStatus.BUSY);
        if (s.status === ThreadStatus.BUSY) s.busyTool = S1_BUSY_TOOL; // back at the same call
        s.lastActivityAt = new Date();
        this.publishThread(s);
      }
    }
  }

  /** The hello plugin's extra terminals t-wall-0.. for a view of many terminal nodes (POST /__mock/plugin/terminals?count=N). */
  addWallTerminals(count: number): void {
    for (let i = 0; i < count; i++) {
      const t = this.addTerm({ id: `t-wall-${String(i)}`, argv: ["sh"], cwd: `${HOME}/.code-foundry/plugin-data/hello`, title: "", kind: "clock", labels: { kind: "plugin", plugin: "hello", title: `Wall ${String(i)}` } });
      this.termEvents.publish({ event: { case: "updated", value: this.terminalMsg(t) } });
    }
  }

  private addTerm(o: { id: string; argv: string[]; cwd: string; title: string; kind: Kind; labels: Record<string, string>; startedAt?: Date }): MockTerm {
    const t: MockTerm = {
      id: o.id,
      argv: o.argv,
      cwd: o.cwd,
      cols: 120,
      rows: 36,
      title: o.title,
      state: TerminalState.RUNNING,
      exitCode: 0,
      startedAt: o.startedAt ?? new Date(),
      exitedAt: null,
      altScreen: false,
      labels: o.labels,
      kind: o.kind,
      history: "",
      line: "",
      tick: 0,
      attach: new Hub<AttachItem>(),
      flood: null,
      liveCwd: o.cwd,
      foreground: "",
      lastCommand: "",
    };
    switch (o.kind) {
      case "top":
        t.history = `${prompt(o.cwd)}top\r\n`;
        t.altScreen = true;
        break;
      case "shell":
        t.history = `${RESET}Last login: Thu Oct  8 09:12:44 on ttys004\r\n${prompt(o.cwd)}`;
        break;
      case "action":
        // `$SHELL -lc <command>` prints only the command's output (the GUI draws the command).
        break;
      case "clock":
        t.history = Array.from({ length: 6 }, (_, i) => `${clockLine(new Date(Date.now() - (6 - i) * 2000))}\r\n`).join("");
        break;
    }
    this.terms.set(t.id, t);
    return t;
  }

  start(): void {
    this.timer ??= setInterval(() => {
      this.tick();
    }, 1000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private tick(): void {
    this.seconds++;
    this.tickThreads();
    for (const t of this.terms.values()) {
      if (t.state !== TerminalState.RUNNING) continue;
      t.tick++;
      if (t.kind === "top" && t.altScreen) {
        this.output(t, topFrame(t.tick, t.cols, t.rows));
      }
      if (t.kind === "clock" && t.tick % 2 === 0) this.output(t, `${clockLine(new Date())}\r\n`);
    }
    if (this.seconds % 8 === 0) {
      const project = this.projects.get("repo-cf");
      const w = project?.worktrees.find((x) => x.branch === "feat/sidebar");
      if (project && w) {
        w.status.modified = w.status.modified === 3 ? 4 : 3;
        this.projectEvents.publish({ event: { case: "worktreeUpdated", value: this.worktreeMsg(project.id, w) } });
      }
    }
  }

  private output(t: MockTerm, s: string): void {
    if (!t.altScreen) {
      t.history += s;
      if (t.history.length > HISTORY_CAP) {
        const cut = t.history.indexOf("\n", t.history.length - HISTORY_CAP);
        t.history = t.history.slice(cut + 1);
      }
    }
    t.attach.publish({ event: { case: "output", value: { data: enc.encode(s) } } });
  }

  /** Program output on a terminal, as if its process printed it (mock-only). */
  print(id: string, text: string): void {
    this.output(this.term(id), text);
  }

  /**
   * A program printing `line` as fast as it can (`yes`), until the shell reads ^C (mock-only):
   * 256 KiB a millisecond, more than xterm parses, so the GUI falls behind as it does on a real
   * flood (docs/notes/terminal-find-flood.md).
   */
  flood(id: string, line: string): void {
    const t = this.term(id);
    if (t.flood || !line) return;
    const chunk = line.repeat(Math.ceil((256 << 10) / line.length));
    const gen = this.generation;
    t.flood = setInterval(() => {
      if (gen !== this.generation || this.terms.get(t.id) !== t || t.state !== TerminalState.RUNNING) this.stopFlood(t);
      else this.output(t, chunk);
    }, 1);
  }

  private stopFlood(t: MockTerm): void {
    if (t.flood) clearInterval(t.flood);
    t.flood = null;
  }

  private publishTerm(t: MockTerm): void {
    this.termEvents.publish({ event: { case: "updated", value: this.terminalMsg(t) } });
  }

  // ---- Terminal API -------------------------------------------------------------

  terminalMsg(t: MockTerm): TerminalInit {
    return {
      id: t.id,
      argv: t.argv,
      cwd: t.cwd,
      cols: t.cols,
      rows: t.rows,
      title: t.title,
      state: t.state,
      exitCode: t.exitCode,
      startedAt: timestampFromDate(t.startedAt),
      exitedAt: t.exitedAt ? timestampFromDate(t.exitedAt) : undefined,
      altScreen: t.altScreen,
      labels: t.labels,
      // The daemon reads these from the process table; the mock keeps them by hand (a `cd`, a line typed, /__mock/terminal/facts).
      liveCwd: t.liveCwd,
      foreground: t.foreground,
      lastCommand: t.lastCommand,
    };
  }

  term(id: string): MockTerm {
    const t = this.terms.get(id);
    if (!t) throw new CommandError("notfound", `terminal ${id} not found`);
    return t;
  }

  snapshot(t: MockTerm): AttachEventInit {
    let data = `\x1b[0m${t.history}`;
    if (t.altScreen) data += ENTER_ALT + topFrame(t.tick, t.cols, t.rows);
    return { event: { case: "snapshot", value: { data: enc.encode(data), cols: t.cols, rows: t.rows, altScreen: t.altScreen } } };
  }

  create(argv: string[], cwd: string, labels: Record<string, string>, kind: Kind): MockTerm {
    const id = `t-new-${String(this.nextId++)}`;
    const t = this.addTerm({ id, argv, cwd, title: "", kind, labels });
    this.publishTerm(t);
    return t;
  }

  write(id: string, data: Uint8Array): void {
    const t = this.term(id);
    const text = new TextDecoder().decode(data);
    this.writes.push({ id, data: text });
    if (t.state !== TerminalState.RUNNING) return;
    if (t.kind === "action") {
      // No shell reads the keys; ^C interrupts the command (SIGINT: 130).
      if (text.includes("\x03")) this.kill(id, 130);
      return;
    }
    if (t.kind === "top") {
      if (text.includes("q")) {
        t.altScreen = false;
        t.kind = "shell";
        t.attach.publish({ event: { case: "output", value: { data: enc.encode("\x1b[?1049l\x1b[?25h") } } });
        this.output(t, prompt(t.cwd));
        this.publishTerm(t);
      }
      return;
    }
    // Shell-ish line discipline: echo, backspace, enter, ^C. Escape sequences ignored.
    // oxlint-disable-next-line no-control-regex
    const plain = text.replace(/\x1b\[20[01]~/g, "").replace(/\x1b(\[[0-9;?]*[ -/]*[@-~]|O.)/g, "");
    let out = "";
    for (const ch of plain) {
      if (ch === "\r") {
        const cmd = t.line.trim();
        t.line = "";
        out += "\r\n";
        const cd = /^cd(?:\s+(\S+))?$/.exec(cmd);
        if (cd) {
          // A `cd` moves the shell (an absolute path or home), as the process table would show.
          t.liveCwd = cd[1]?.startsWith("/") ? cd[1] : HOME;
          out += prompt(t.liveCwd);
          this.publishTerm(t);
        } else {
          if (cmd) {
            t.lastCommand = cmd;
            this.publishTerm(t);
          }
          out += cmd ? `zsh: command not found: ${cmd.split(" ")[0] ?? ""}\r\n${prompt(t.liveCwd)}` : prompt(t.liveCwd);
        }
      } else if (ch === "\x7f") {
        if (t.line.length > 0) {
          t.line = t.line.slice(0, -1);
          out += "\b \b";
        }
      } else if (ch === "\x03") {
        this.stopFlood(t);
        t.line = "";
        out += `^C\r\n${prompt(t.cwd)}`;
      } else if (ch >= " ") {
        t.line += ch;
        out += ch;
      }
    }
    if (out) this.output(t, out);
  }

  resize(id: string, cols: number, rows: number): void {
    const t = this.term(id);
    if (cols < 1 || rows < 1) throw new CommandError("invalid", "cols and rows must be positive");
    if (t.cols === cols && t.rows === rows) return;
    t.cols = cols;
    t.rows = rows;
    t.attach.publish({ event: { case: "resized", value: { cols, rows } } });
    if (t.altScreen && t.state === TerminalState.RUNNING) this.output(t, "\x1b[2J" + topFrame(t.tick, cols, rows));
    this.publishTerm(t);
  }

  /**
   * Ends a terminal. `keep` leaves an exited shell in place (the reaper has not got to it
   * yet; tests use it to see the exit overlay).
   */
  kill(id: string, code = 129, keep = false): void {
    const t = this.term(id);
    if (t.state !== TerminalState.RUNNING) return;
    if (t.altScreen) {
      t.altScreen = false;
      t.attach.publish({ event: { case: "output", value: { data: enc.encode("\x1b[?1049l\x1b[?25h") } } });
    }
    t.state = TerminalState.EXITED;
    t.exitCode = code;
    t.exitedAt = new Date();
    t.attach.publish({ event: { case: "exited", value: { exitCode: code } } });
    t.attach.publish("end");
    this.publishTerm(t);
    // An action run's terminal: its run finishes with this code (the terminal stays, EXITED).
    this.actions.terminalExited(id, code);
    // A skill's setup script: exit 0 is setup done (the daemon's skill_setup_exits.go).
    if (t.labels[LABEL_KIND] === KIND_SETUP) this.skills.setupExited(t.labels.skill ?? "", code);
    // Like the daemon's shell reaper: a shell terminal.new started is removed once it exits.
    if (t.labels[LABEL_KIND] === KIND_SHELL && !keep) this.remove(id);
  }

  /** terminal.close / TerminalService.Close: kill, then remove once exited. Only shells and action runs, like the daemon. */
  close(id: string): void {
    const t = this.term(id);
    if (!isPanel(t.labels)) throw new CommandError("unavailable", `terminal ${id} is not a shell`);
    this.kill(id);
    if (this.terms.get(id)?.state === TerminalState.EXITED) this.remove(id);
  }

  /** Closes every running or exited shell or action terminal whose labels match (thread or worktree removal). */
  private closeShells(match: (labels: Record<string, string>) => boolean): void {
    for (const t of [...this.terms.values()]) {
      if (isPanel(t.labels) && match(t.labels) && this.terms.has(t.id)) this.close(t.id);
    }
  }

  /**
   * skill.setup's terminal, like the daemon's: owned by the context's thread, else its
   * worktree, else its project's main worktree (null with none); kind=setup with the
   * skill and its tab's title. The script prints a few lines and exits 0 about a second
   * later, which marks the skill set up (kill → MockSkills.setupExited).
   */
  private startSkillSetup(ctx: UiContext | undefined, name: string, dir: string, script: string): { id: string; cwd: string; labels: Record<string, string> } | null {
    let labels: Record<string, string>;
    if (ctx?.activeThreadId || ctx?.activeWorktreePath) labels = this.shellOwner(ctx, "").labels;
    else {
      const p = ctx?.activeProjectId ? this.projects.get(ctx.activeProjectId) : undefined;
      if (!p) return null;
      labels = shellLabels("", p.id, p.path);
    }
    const t = this.create(["/bin/sh", script], dir, { ...labels, [LABEL_KIND]: KIND_SETUP, skill: name, title: `Setup ${name}` }, "action");
    const gen = this.generation;
    const live = () => gen === this.generation && this.terms.get(t.id) === t;
    [`$ /bin/sh ${script}\r\n`, `Setting up ${name}...\r\n`, "Done.\r\n"].forEach((line, i) => {
      setTimeout(() => {
        if (live()) this.output(t, line);
      }, 300 * (i + 1));
    });
    setTimeout(() => {
      if (live()) this.kill(t.id, 0);
    }, 1200);
    return { id: t.id, cwd: t.cwd, labels: t.labels };
  }

  /**
   * Who owns a shell terminal.new starts, like the daemon (internal/command/commands_terminal.go):
   * the active thread, else the active registered worktree, else the deepest registered worktree
   * containing cwd. Refuses a cwd outside every project.
   */
  private shellOwner(ctx: UiContext | undefined, cwd: string): { labels: Record<string, string>; cwd: string } {
    const s = ctx?.activeThreadId ? this.threads.get(ctx.activeThreadId) : undefined;
    if (ctx?.activeThreadId) {
      if (!s) throw new CommandError("notfound", `thread ${ctx.activeThreadId} not found`);
      // Its worktree is still being made, or its setup failed before it was.
      if (!cwd && !s.worktreePath) throw new CommandError("unavailable", `thread ${s.id} has no checkout yet`);
      return { labels: shellLabels(s.id, s.projectId, s.worktreePath), cwd: cwd || s.worktreePath };
    }
    const exact = ctx?.activeProjectId ? this.projects.get(ctx.activeProjectId)?.worktrees.find((w) => w.path === ctx.activeWorktreePath) : undefined;
    if (exact && ctx) return { labels: shellLabels("", ctx.activeProjectId, exact.path), cwd: cwd || exact.path };
    const path = cwd || ctx?.activeWorktreePath || "";
    let best: { projectId: string; path: string } | null = null;
    for (const project of this.projects.values()) {
      for (const w of project.worktrees) {
        if ((path === w.path || path.startsWith(`${w.path}/`)) && w.path.length > (best?.path.length ?? 0)) best = { projectId: project.id, path: w.path };
      }
    }
    if (!best) throw new CommandError("invalid", `${path} is not inside a registered project`);
    return { labels: shellLabels("", best.projectId, best.path), cwd: cwd || best.path };
  }

  /**
   * A daemon restart as the GUI sees it: every shell is gone (the daemon prunes them) with
   * no `removed` events, and the event streams end, so the GUI reconnects and learns it
   * from TerminalService.List. Threads and other terminals stay.
   */
  restartDaemon(): void {
    for (const t of [...this.terms.values()]) {
      if (!isPanel(t.labels)) continue;
      this.terms.delete(t.id);
      t.attach.publish("end");
    }
    this.actions.restart();
    this.searches.restarted();
    this.ember.endAll();
    this.events.endAll();
    this.termEvents.endAll();
  }

  remove(id: string): void {
    const t = this.term(id);
    if (t.state === TerminalState.RUNNING) throw new CommandError("unavailable", "terminal is still running");
    this.terms.delete(id);
    t.attach.publish("end");
    this.termEvents.publish({ event: { case: "removedId", value: id } });
    this.actions.terminalRemoved(id);
    this.dropTerminalTab(id);
  }

  // ---- Terminals in the window shell's layout (the daemon's glue, internal/daemon/layout.go) ----

  /** A new shell's tab (internal/command openTerminalTab): linked to its thread and placed beside it, else in the focused pane, or in `pane` (the "+" menu's); the user's call takes the focus. */
  openTerminalTab(id: string, thread: string, pane = ""): void {
    try {
      this.layout.apply({ op: "open_surface", ...(pane ? { pane } : {}), tab: { id: "", kind: "terminal", ...(thread ? { thread } : {}), params: { terminal: id } }, focus: true });
    } catch {
      // No layout to open it in: the shell still runs, as the daemon's does.
    }
  }

  /** A terminal gone closes its tab (drop_terminal, simplified: an open tab only). */
  private dropTerminalTab(id: string): void {
    for (const sp of this.layout.state().spaces) {
      for (const p of layoutPanes(sp.root)) {
        const tab = (p.tabs ?? []).find((t) => t.kind === "terminal" && t.params?.terminal === id);
        if (tab) {
          this.layout.apply({ op: "close_tab", tab: tab.id });
          return;
        }
      }
    }
  }

  /** A terminal tab closed by itself (close_tab, close_pane, close_other_tabs, remove_space) ends its shell; one closed with its thread keeps running. */
  private endClosedTerminals(op: { op: string }, result: { closed?: { kind: string; params?: Record<string, string> }[] }): void {
    if (!["close_tab", "close_pane", "close_other_tabs", "remove_space"].includes(op.op)) return;
    for (const tab of result.closed ?? []) {
      const id = tab.kind === "terminal" ? (tab.params?.terminal ?? "") : "";
      const t = id ? this.terms.get(id) : undefined;
      if (t && isPanel(t.labels)) this.close(id);
    }
  }

  /** The thread's running quick shell, else a new one in its checkout (terminal.quick). */
  ensureQuick(threadId: string): MockTerm {
    for (const t of this.terms.values()) if (t.state === TerminalState.RUNNING && t.labels[LABEL_THREAD] === threadId && t.labels.slot === "quick") return t;
    const s = this.threads.get(threadId);
    if (!s) throw new CommandError("notfound", `thread ${threadId} not found`);
    return this.create(["/bin/zsh"], s.worktreePath || HOME, { ...shellLabels(s.id, s.projectId, s.worktreePath), slot: "quick" }, "shell");
  }

  /** terminal.reset: a fresh shell in the owner's directory under the same tab, then the old one closes. */
  resetShell(id: string): MockTerm {
    const old = this.term(id);
    if (old.labels[LABEL_KIND] !== KIND_SHELL) throw new CommandError("unavailable", `terminal ${id} is not a shell`);
    const thread = this.threads.get(old.labels[LABEL_THREAD] ?? "");
    const cwd = thread ? thread.worktreePath || HOME : old.labels[LABEL_WORKTREE] || HOME;
    const fresh = this.create(old.argv, cwd, { ...old.labels, replaces: id }, "shell");
    for (const sp of this.layout.state().spaces)
      for (const p of layoutPanes(sp.root))
        for (const tab of p.tabs ?? []) if (tab.kind === "terminal" && tab.params?.terminal === id) this.layout.apply({ op: "set_tab_params", tab: tab.id, params: { ...tab.params, terminal: fresh.id } });
    this.close(id);
    return fresh;
  }

  /** terminal.rerun: types a command line into a shell at its prompt. */
  rerun(id: string, command: string): string {
    const t = this.term(id);
    if (t.state !== TerminalState.RUNNING) throw new CommandError("unavailable", `terminal ${id} has exited`);
    if (t.foreground) throw new CommandError("unavailable", `terminal ${id} is running ${t.foreground}; run it again once that has ended`);
    const line = command || t.lastCommand;
    if (!line.trim()) throw new CommandError("unavailable", `terminal ${id} has no last command`);
    this.write(id, enc.encode(`${line}\r`));
    return line;
  }

  /** POST /__mock/terminal/facts: what the process table would say (any of liveCwd, foreground, lastCommand). */
  setTerminalFacts(id: string, facts: { liveCwd?: string; foreground?: string; lastCommand?: string }): void {
    const t = this.term(id);
    if (facts.liveCwd !== undefined) t.liveCwd = facts.liveCwd;
    if (facts.foreground !== undefined) t.foreground = facts.foreground;
    if (facts.lastCommand !== undefined) t.lastCommand = facts.lastCommand;
    this.publishTerm(t);
  }

  /**
   * thread.new like the daemon: an explicit worktree, or (new-worktree) a cf/<slug>
   * worktree made from `base` first, which takes a moment. A prompt containing FAIL
   * fails the way a git error would, before any thread exists.
   */
  private async newThread(ctx: UiContext | undefined, args: Record<string, string>): Promise<InvokeOut> {
    if (args["no-project"] === "true") return this.newHomeThread(ctx, args);
    if (args.like) return this.newLikeThread(args.like, args);
    if (args.workspace || args.projects) return this.newWorkspaceThread(args);
    // Like the daemon: from a thread (its CLI, or a page it shows) with no placement, where that thread runs.
    const caller = !args.project && !args.worktree && ctx?.activeView === "" && ctx.activeThreadId ? this.threads.get(ctx.activeThreadId) : undefined;
    if (caller && !caller.projectId) return this.newHomeThread(undefined, args);
    const project = this.projects.get(args.project || ctx?.activeProjectId || caller?.projectId || "") ?? this.worktreeOf(ctx)?.project;
    if (!project) throw new CommandError("invalid", "a worktree or project is required");
    const first = firstMessageOf(args);
    const prompt = args.prompt ?? "";
    const permission = args.permission ?? "";
    if (permission && !(permission in permissionModes)) throw new CommandError("invalid", `permission must be supervised, accept-edits or auto`);
    for (const p of (args.attachments ?? "").split(",").filter(Boolean)) {
      if (!this.attachments.has(p)) throw new CommandError("invalid", `attachment ${p} was not staged`);
    }
    const lineage = this.createdByArgs(args);
    const slug = promptSlug(prompt);
    const gen = this.generation;
    const settle = async (ms: number) => {
      await sleep(ms);
      if (gen !== this.generation) throw new CommandError("unavailable", "mock reset while thread.new ran");
    };
    let path = args.worktree ?? caller?.worktreePath ?? "";
    let baseRef = "";
    const created = args["new-worktree"] === "true";
    if (created) requireGit(project, "a new worktree");
    const scripted = this.scriptedSetup(args);
    if (created) {
      baseRef = args.base || (project.remotes.length > 0 ? `origin/${project.defaultBranch}` : project.defaultBranch);
      if (!scripted) await settle(this.worktreeDelayMs);
      if (prompt.includes("FAIL")) {
        throw new CommandError("unavailable", project.remotes.length > 0 ? `create worktree: git fetch origin ${baseRef.replace(/^origin\//, "")}: exit status 128` : `create worktree: git worktree add: invalid reference: ${baseRef}`);
      }
      // An existing branch (thread new --branch) reuses its worktree, like the daemon.
      const branch = args.branch || `cf/${slug || `s-new-${String(this.nextId)}`}`;
      path = (args.branch ? project.worktrees.find((w) => !w.isMain && w.branch === args.branch)?.path : undefined) ?? this.addWorktree(project, branch, baseRef).path;
    } else {
      path ||= project.worktrees.find((w) => w.isMain)?.path ?? project.path;
      if (!project.worktrees.some((w) => w.path === path)) throw new CommandError("invalid", `worktree ${path} is not in ${project.name}`);
      await settle(150);
      if (prompt.includes("FAIL")) throw new CommandError("unavailable", "start claude: exec: \"claude\": executable file not found in $PATH");
    }
    const d = this.threadDefaults();
    const s = this.createThread(project.id, path, args.model || d.model, args.effort ?? d.effort, {
      name: args.name ?? "",
      autoNamed: !args.name,
      // Named in the background a moment after it starts (1–2 ticks), like the daemon.
      nameIn: args.name ? 0 : 2,
      pendingName: promptTitle(prompt) || `thread-${String(this.nextId)}`,
      permissionMode: permissionModes[permission] ?? PermissionMode.UNSPECIFIED,
      baseRef,
      createdWorktree: created,
      firstMessage: scripted ? null : first,
      ...lineage,
    });
    this.holdForSetup(s, scripted, args, first);
    // Like the daemon's WorktreeCreated: the project's on-worktree-create actions, in the background.
    if (created) this.actions.worktreeCreated(s.id, project.id, path);
    this.focusCreated(s, args);
    return { message: `created thread ${s.id} in ${path}`, resultJson: JSON.stringify({ id: s.id, worktreePath: path }) };
  }

  /** A scripted background setup (POST /__mock/thread-setup): Create answers at once, and the script is where it stands. */
  private scriptedSetup(args: Record<string, string>): string {
    return args["background-setup"] === "true" ? this.nextSetup : "";
  }

  /** Puts a new thread where its scripted setup stands, holding its first message ("" scripted: nothing). */
  private holdForSetup(s: MockThread, scripted: string, args: Record<string, string>, first: MockThread["firstMessage"]): void {
    if (!scripted) return;
    this.nextSetup = "";
    s.setupHold = { draftJson: args["draft-json"] ?? "", first, queued: [] };
    this.scriptSetup(s.id, scripted, false);
  }

  /**
   * thread.new's created-by, like the daemon: a creator that exists (its name recorded).
   * Empty without it.
   */
  private createdByArgs(args: Record<string, string>): Partial<Pick<MockThread, "createdBy" | "createdByName">> {
    const by = (args["created-by"] ?? "").trim();
    if (!by) return {};
    const creator = this.threads.get(by);
    if (!creator) throw new CommandError("invalid", `created-by: no thread ${by}`);
    return { createdBy: creator.id, createdByName: creator.name || creator.id };
  }

  /**
   * thread.new --no-project like the daemon: a thread with no project or workspace in the
   * home directory. Refuses any arg that places it, a project or worktree from the caller's
   * context included.
   */
  private async newHomeThread(ctx: UiContext | undefined, args: Record<string, string>): Promise<InvokeOut> {
    for (const name of ["project", "worktree", "workspace", "projects", "new-worktree", "base"]) {
      if (args[name]) throw new CommandError("invalid", `no-project starts a thread without a project; it does not take ${name}`);
    }
    if (ctx?.activeProjectId) throw new CommandError("invalid", "no-project starts a thread without a project; it does not take project");
    if (ctx?.activeWorktreePath) throw new CommandError("invalid", "no-project starts a thread without a project; it does not take worktree");
    const prompt = args.prompt ?? "";
    const permission = args.permission ?? "";
    const lineage = this.createdByArgs(args);
    const gen = this.generation;
    await sleep(150);
    if (gen !== this.generation) throw new CommandError("unavailable", "mock reset while thread.new ran");
    const d = this.threadDefaults();
    const s = this.createThread("", HOME, args.model || d.model, args.effort ?? d.effort, {
      name: args.name ?? "",
      autoNamed: !args.name,
      nameIn: args.name ? 0 : 2,
      pendingName: promptTitle(prompt) || `thread-${String(this.nextId)}`,
      permissionMode: permissionModes[permission] ?? PermissionMode.UNSPECIFIED,
      firstMessage: firstMessageOf(args),
      ...lineage,
    });
    this.focusCreated(s, args);
    return { message: `created thread ${s.id} in ${HOME} (no project)`, resultJson: JSON.stringify({ id: s.id, worktreePath: HOME }) };
  }

  /**
   * thread.new with `workspace` or `projects` like the daemon (workspaces v2): the set is
   * `projects` (refs, ":base" ignored), else the workspace's members; the primary is
   * `project` ("workspace": the workspace's folder), else the workspace's default primary,
   * else the first project. With new-worktree every git project gets a worktree on the new
   * branch (`branch`, else cf/<slug>); otherwise each runs in its own checkout.
   */
  private async newWorkspaceThread(args: Record<string, string>): Promise<InvokeOut> {
    const created = args["new-worktree"] === "true";
    const prompt = args.prompt ?? "";
    const permission = args.permission ?? "";
    const first = firstMessageOf(args);
    for (const p of (args.attachments ?? "").split(",").filter(Boolean)) {
      if (!this.attachments.has(p)) throw new CommandError("invalid", `attachment ${p} was not staged`);
    }
    const lineage = this.createdByArgs(args);
    const scripted = this.scriptedSetup(args);
    const gen = this.generation;
    const settle = async (ms: number) => {
      await sleep(ms);
      if (gen !== this.generation) throw new CommandError("unavailable", "mock reset while thread.new ran");
    };
    const ws = args.workspace ? this.workspaceRef(args.workspace) : undefined;
    const refs = (args.projects ?? "").split(",").map((r) => r.trim().split(":")[0] ?? "").filter(Boolean);
    const ids = refs.length > 0 ? [...new Set(refs.map((r) => this.projectRef(r).id))] : [...(ws?.members ?? [])];
    let primary = args.project ? (args.project === "workspace" ? "workspace" : this.projectRef(args.project).id) : ws && (ws.defaultPrimary === "workspace" || ids.includes(ws.defaultPrimary)) ? ws.defaultPrimary : (ids[0] ?? "");
    if (!primary && ws) primary = "workspace";
    if (primary === "workspace" && !ws) throw new CommandError("invalid", "project workspace needs a workspace");
    if (primary !== "workspace" && !ids.includes(primary)) ids.push(primary);
    await settle(created ? this.worktreeDelayMs : 150);
    if (prompt.includes("FAIL")) throw new CommandError("unavailable", "start claude: exec: \"claude\": executable file not found in $PATH");
    const slug = promptSlug(prompt);
    const branch = created ? args.branch || `cf/${slug || `s-new-${String(this.nextId)}`}` : "";
    let cwd = ws && primary === "workspace" ? this.workspaceDirOf(ws) : "";
    for (const id of ids) {
      const r = this.projectRef(id);
      const path = !created || r.git === false ? this.mainPathOf(id) : (r.worktrees.find((w) => w.branch === branch)?.path ?? this.addWorktree(r, branch, r.remotes.length > 0 ? `origin/${r.defaultBranch}` : r.defaultBranch).path);
      if (id === primary) cwd = path;
    }
    const d = this.threadDefaults();
    const s = this.createThread(primary === "workspace" ? "" : primary, cwd, args.model || d.model, args.effort ?? d.effort, {
      name: args.name ?? "",
      autoNamed: !args.name,
      nameIn: args.name ? 0 : 2,
      pendingName: promptTitle(prompt) || `thread-${String(this.nextId)}`,
      permissionMode: permissionModes[permission] ?? PermissionMode.UNSPECIFIED,
      createdWorktree: created,
      branch,
      projectIds: [...ids].sort(),
      workspaceId: ws?.id ?? "",
      firstMessage: scripted ? null : first,
      ...lineage,
    });
    this.holdForSetup(s, scripted, args, first);
    this.focusCreated(s, args);
    const warnings = this.hintsFor(s);
    return {
      message: `created thread ${s.id} in ${cwd}${ws ? ` (workspace ${ws.name})` : ""}`,
      resultJson: JSON.stringify({ id: s.id, worktreePath: cwd, workspaceId: ws?.id ?? "" }),
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  }

  /** A thread's set as the hints read it (mock/projectSets.ts). */
  private setThread(s: MockThread): SetThread {
    return { id: s.id, name: s.name, projectId: s.projectId, projectIds: this.projectIdsOf(s), worktreePath: s.worktreePath, createdWorktree: s.createdWorktree, branch: s.branch, archivedAt: s.archivedAt };
  }

  /** The daemon's collision hints for a thread just made (CreateThreadResponse.hints). */
  private hintsFor(s: MockThread): string[] {
    return createHints(this.setThread(s), [...this.threads.values()].map((t) => this.setThread(t)), this.projects.values());
  }

  /**
   * Test control: a connected, idle thread over a project set, made at once: `projects`
   * (refs), `project` the primary (default the first; `workspace`: the workspace's folder),
   * `workspace` a reference, `branch` (worktree mode: a worktree on it in every git project,
   * reused when there is one; "": each project's own checkout). POST /__mock/set-thread.
   */
  addSetThread(o: { projects: string[]; project: string; workspace: string; branch: string; name: string }): MockThread {
    const ws = o.workspace ? this.workspaceRef(o.workspace) : undefined;
    const set = o.projects.map((r) => this.projectRef(r).id);
    const inFolder = o.project === "workspace";
    const primary = inFolder ? "" : o.project ? this.projectRef(o.project).id : (set[0] ?? "");
    const pathOf = (id: string): string => {
      const p = this.projectRef(id);
      if (!o.branch || p.git === false) return this.mainPathOf(id);
      return p.worktrees.find((w) => w.branch === o.branch)?.path ?? this.addWorktree(p, o.branch, p.remotes.length > 0 ? `origin/${p.defaultBranch}` : p.defaultBranch).path;
    };
    const paths = set.map(pathOf);
    const path = inFolder && ws ? this.workspaceDirOf(ws) : (paths[set.indexOf(primary)] ?? "");
    const s = this.addThread({
      id: `s-set-${String(this.nextId++)}`,
      projectId: primary,
      worktreePath: path,
      name: o.name,
      model: "claude-4.5-haiku[1m]",
      effort: "",
      workspaceId: ws?.id ?? "",
      projectIds: set,
      createdWorktree: o.branch !== "",
      branch: o.branch,
      createdAt: new Date(),
    });
    this.publishThread(s);
    return s;
  }

  /** thread.workspace: the reference set or cleared (""); a thread in its workspace's folder keeps it. */
  setThreadWorkspace(s: MockThread, ref: string): string {
    const label = s.name ? `${s.name} (${s.id})` : s.id;
    const id = ref.trim() ? this.workspaceRef(ref.trim()).id : "";
    if (id === s.workspaceId) return `thread ${label} ${id ? `references workspace ${id}` : "references no workspace"}`;
    if (!s.projectId && s.workspaceId) throw new CommandError("unavailable", `thread ${label} runs in its workspace's folder; its workspace cannot change`);
    s.workspaceId = id;
    this.publishThread(s);
    return `thread ${label} ${id ? `now references workspace ${id}` : "references no workspace"}; it applies from the thread's next start`;
  }

  /**
   * thread.new-like (and thread.new --like): the source thread's set, branch, primary,
   * workspace reference and mode; `project` picks another primary of the set (or
   * `workspace`). A worktree-mode member whose worktree is gone gets it again.
   */
  private async newLikeThread(srcId: string, args: Record<string, string>): Promise<InvokeOut> {
    const src = this.threads.get(srcId);
    if (!src) throw new CommandError("notfound", `thread ${srcId} not found`);
    const set = this.projectIdsOf(src);
    const ws = src.workspaceId ? this.workspaces.get(src.workspaceId) : undefined;
    const inFolder = args.project === "workspace" || (!args.project && !src.projectId && ws !== undefined);
    if (inFolder && !ws) throw new CommandError("invalid", `thread ${src.id} has no workspace to run in`);
    const primary = inFolder ? "" : args.project ? this.projectRef(args.project).id : src.projectId;
    if (!inFolder && !set.includes(primary)) throw new CommandError("invalid", `project ${primary} is not one of thread ${src.id}'s projects (${set.join(", ")})`);
    const prompt = args.prompt ?? "";
    const permission = args.permission ?? "";
    const first = firstMessageOf(args);
    const lineage = this.createdByArgs(args);
    const scripted = this.scriptedSetup(args);
    const gen = this.generation;
    await sleep(150);
    if (gen !== this.generation) throw new CommandError("unavailable", "mock reset while thread.new ran");
    if (prompt.includes("FAIL")) throw new CommandError("unavailable", 'start claude: exec: "claude": executable file not found in $PATH');
    const worktreeMode = src.createdWorktree && src.branch !== "";
    // The daemon's sharedCheckouts: the same mode and branch, so the same checkouts, whatever they have checked out.
    const shared = this.recordedPaths(src);
    const placeOf = (): string => {
      if (inFolder && ws) return this.workspaceDirOf(ws);
      if (primary === src.projectId) return src.worktreePath;
      if (shared[primary]) return shared[primary];
      const p = this.projectRef(primary);
      return worktreeMode && p.git !== false ? (p.worktrees.find((w) => w.branch === src.branch)?.path ?? this.addWorktree(p, src.branch, src.baseRef || p.defaultBranch).path) : this.mainPathOf(primary);
    };
    const path = placeOf();
    const d = this.threadDefaults();
    const s = this.createThread(primary, path, args.model || d.model, args.effort ?? d.effort, {
      name: args.name ?? "",
      autoNamed: !args.name,
      nameIn: args.name ? 0 : 2,
      pendingName: promptTitle(prompt) || `thread-${String(this.nextId)}`,
      permissionMode: permissionModes[permission] ?? PermissionMode.UNSPECIFIED,
      baseRef: src.baseRef,
      createdWorktree: worktreeMode,
      branch: worktreeMode ? src.branch : "",
      projectIds: set,
      checkoutPaths: shared,
      workspaceId: src.workspaceId,
      firstMessage: scripted ? null : first,
      ...lineage,
    });
    this.holdForSetup(s, scripted, args, first);
    this.focusCreated(s, args);
    const warnings = this.hintsFor(s);
    return { message: `created thread ${s.id} in ${path}`, resultJson: JSON.stringify({ id: s.id, worktreePath: path, projectIds: this.projectIdsOf(s) }), ...(warnings.length > 0 ? { warnings } : {}) };
  }


  /**
   * ThreadService.StageAttachment: keeps the bytes' size, the page hint and a PDF's bytes,
   * returns a fake path; a PDF's carries the count like the daemon's (the hint, else "~1").
   */
  stageAttachment(name: string, mimeType: string, data: Uint8Array, pages = 0): string {
    const size = data.length;
    if (!["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf"].includes(mimeType)) throw new CommandError("invalid", `unsupported attachment type ${mimeType}`);
    const max = mimeType === "application/pdf" ? 20 : 10;
    if (size > max * 1024 * 1024) throw new CommandError("invalid", `attachment larger than ${String(max)} MiB`);
    const ext = (/\.[a-z0-9]+$/i.exec(name)?.[0] ?? "").toLowerCase();
    const count = mimeType === "application/pdf" ? `-${pages > 0 ? String(pages) : "~1"}p` : "";
    const path = `${HOME}/.code-foundry/attachments/att-${String(this.attachments.size + 1)}${count}${ext}`;
    this.attachments.set(path, { name, mimeType, size, pages });
    if (mimeType === "application/pdf") this.attachmentBytes.set(path, data.slice());
    return path;
  }

  /**
   * ThreadService.StageAttachment with a path: the mock has no files, so the type comes
   * from the extension (the daemon sniffs the content) and the bytes are empty. Errors
   * like the daemon: relative is invalid, anything but the five types is invalid with
   * the daemon's unsupported-type message.
   */
  stageAttachmentPath(path: string, pages = 0): string {
    if (!path.startsWith("/")) throw new CommandError("invalid", `attachment path "${path}" is not absolute`);
    const ext = (/\.[a-z0-9]+$/i.exec(path)?.[0] ?? "").toLowerCase();
    const types: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".pdf": "application/pdf" };
    const mimeType = types[ext];
    if (!mimeType) throw new CommandError("invalid", `attachment type "text/plain; charset=utf-8" (want image/png, image/jpeg, image/gif, image/webp or application/pdf)`);
    return this.stageAttachment(path.slice(path.lastIndexOf("/") + 1), mimeType, new Uint8Array(), pages);
  }

  /**
   * ProjectService.ListRefs: local branches, then remote-tracking refs; the branch names
   * (local and origin's merged; the mock has no commit dates, so the default branch first,
   * then by name); the default branch, and the default ref naming it ("origin/<default>"
   * only when there is no local one).
   */
  listRefs(projectId: string): { refs: string[]; defaultRef: string; branches: string[]; defaultBranch: string } {
    const project = this.projects.get(projectId);
    if (!project) throw new CommandError("notfound", `project ${projectId} not found`);
    requireGit(project, "listing refs");
    const local = [...new Set([...project.worktrees.map((w) => w.branch), ...(project.branches ?? [])].filter(Boolean))].sort();
    const remote = !project.remotes.includes("origin") ? [] : project.githubSlug ? ["origin/main", "origin/release/v0.3", "origin/feat/sidebar"].sort() : [`origin/${project.defaultBranch}`];
    const def = project.defaultBranch;
    const names = [...new Set([...local, ...remote.map((r) => r.slice("origin/".length))])].sort();
    const branches = names.includes(def) ? [def, ...names.filter((n) => n !== def)] : names;
    const defaultRef = !local.includes(def) && remote.includes(`origin/${def}`) ? `origin/${def}` : def;
    return { refs: [...local, ...remote], defaultRef, branches, defaultBranch: def };
  }

  /** Test control: the worktree at `path` checks out `branch` ("" detaches HEAD). False when there is no such worktree. */
  checkout(path: string, branch: string): boolean {
    for (const project of this.projects.values()) {
      const w = project.worktrees.find((x) => x.path === path);
      if (!w) continue;
      w.branch = branch;
      w.detached = branch === "";
      this.projectEvents.publish({ event: { case: "worktreeUpdated", value: this.worktreeMsg(project.id, w) } });
      return true;
    }
    return false;
  }

  /** Test control: the worktree at `path` has `modified` modified files (0: clean). POST /__mock/worktree/dirty. */
  setDirty(path: string, modified: number): boolean {
    for (const project of this.projects.values()) {
      const w = project.worktrees.find((x) => x.path === path);
      if (!w) continue;
      w.status = { ...w.status, modified, dirty: modified > 0 || w.status.staged > 0 || w.status.untracked > 0 };
      this.projectEvents.publish({ event: { case: "worktreeUpdated", value: this.worktreeMsg(project.id, w) } });
      return true;
    }
    return false;
  }

  // ---- Project API -----------------------------------------------------------------

  worktreeMsg(projectId: string, w: MockWorktree): WorktreeInit {
    return { projectId, path: w.path, branch: w.branch, head: w.head, detached: w.detached ?? false, isMain: w.isMain, mergedClean: mergedClean(w), managed: managed(w), landed: landed(w), cleanupReason: verdictReason(w), status: { ...w.status, refreshedAt: timestampFromDate(new Date()) } };
  }

  projectMsg(r: MockProject): ProjectInit {
    return {
      id: r.id,
      path: r.path,
      name: r.name,
      defaultBranch: r.defaultBranch,
      githubSlug: r.githubSlug,
      remotes: r.remotes,
      git: r.git !== false,
      includeIgnored: r.includeIgnored ?? [],
      worktrees: r.worktrees.map((w) => this.worktreeMsg(r.id, w)),
    };
  }

  /** A typed path as the daemon's handlers take it: "~" expanded, absolute, cleaned, under home. */
  private homePath(raw: string): string {
    if (raw === "") throw new CommandError("invalid", "invalid argument: path is required");
    if (raw.startsWith("~") && raw !== "~" && !raw.startsWith("~/")) throw new CommandError("invalid", `~user paths are not supported: "${raw}"`);
    const expanded = raw.replace(/^~(?=\/|$)/, HOME);
    if (!expanded.startsWith("/")) throw new CommandError("invalid", `want an absolute path, got "${raw}"`);
    const segs: string[] = [];
    for (const seg of expanded.split("/")) {
      if (seg === "" || seg === ".") continue;
      if (seg === "..") segs.pop();
      else segs.push(seg);
    }
    const path = `/${segs.join("/")}`;
    if (path !== HOME && !path.startsWith(`${HOME}/`)) throw new CommandError("invalid", `invalid argument: ${path} is outside your home directory`);
    return path;
  }

  /** ProjectService.InspectFolder: is the folder (inside) a repository, else its child repositories. */
  inspectFolder(raw: string): { path: string; isRepo: boolean; childRepos: { path: string; name: string }[] } {
    const path = this.homePath(raw);
    const info = folderInfo(path);
    if (!info) throw new CommandError("invalid", `invalid argument: ${path}: no such file or directory`);
    return info;
  }

  /**
   * project.add-workspace: every child repository becomes a project (registered ones are
   * reused), then a rooted workspace named after the folder ("<name> 2" when taken) with
   * "workspace" as its default primary. Test control: a child named "broken" fails.
   */
  addFolderWorkspace(raw: string): MockWorkspace {
    const info = this.inspectFolder(raw);
    const hint = `add it as a project (code-foundry project add ${info.path})`;
    if (info.isRepo) throw new CommandError("unavailable", `${info.path} is a git repository: ${hint}`);
    if (info.childRepos.length === 0) throw new CommandError("unavailable", `no git repositories directly inside ${info.path}: ${hint}`);
    const ids: string[] = [];
    for (const c of info.childRepos) {
      if (c.name === "broken") throw new CommandError("invalid", `could not add 1 of ${String(info.childRepos.length)} repositories in ${info.path} (broken: permission denied); no workspace was made`);
      const id = this.registerFolder(c.path).id;
      if (!ids.includes(id)) ids.push(id);
    }
    const base = info.path.split("/").pop() || "Workspace";
    const taken = (n: string) => n.toLowerCase() === "workspace" || [...this.workspaces.values()].some((w) => w.name.toLowerCase() === n.toLowerCase());
    let name = base;
    for (let i = 2; taken(name); i++) name = `${base} ${String(i)}`;
    const w: MockWorkspace = {
      id: `w-${String(this.nextWorkspace++).padStart(12, "0")}`,
      name,
      members: [...ids].sort(),
      rootPath: info.path,
      defaultPrimary: "workspace",
      // The mock's folders hold no files: a real root's CLAUDE.md and skills show once linked.
      instructions: "",
      skills: [],
      createdAt: new Date(),
    };
    this.workspaces.set(w.id, w);
    this.workspaceEvents.publish({ event: { case: "updated", value: this.workspaceMsg(w) } });
    return w;
  }

  /**
   * ProjectService.Register (the Add Project dialog's Local folder tab and an existing clone
   * destination), with the daemon's rules: "~" expands, the path must be absolute and
   * under home, a folder inside a git repository adds that repository, any other folder
   * a project without git, and an already registered project is returned unchanged.
   */
  registerFolder(raw: string): MockProject {
    const path = this.homePath(raw);
    const registered = (p: string) =>
      [...this.projects.values()].find((r) => r.path === p || p.startsWith(`${r.path}/`) || r.worktrees.some((w) => w.path === p || p.startsWith(`${w.path}/`)));
    const known = registered(path);
    if (known) return known;
    const folder = projectFolder(path) ?? (cloneExists(path) ? { path, git: true } : undefined);
    if (!folder) throw new CommandError("invalid", `invalid argument: ${path}: no such file or directory`);
    const again = registered(folder.path);
    if (again) return again;
    const name = folder.path.split("/").pop() || folder.path;
    let id = `repo-${name.toLowerCase()}`;
    for (let n = 2; this.projects.has(id); n++) id = `repo-${name.toLowerCase()}-${String(n)}`;
    const project: MockProject = folder.git
      ? { id, path: folder.path, name, defaultBranch: "main", githubSlug: "", remotes: [], worktrees: [{ path: folder.path, branch: "main", head: "deadbeef", isMain: true, status: clean() }] }
      : {
          id,
          path: folder.path,
          name,
          defaultBranch: "",
          githubSlug: "",
          remotes: [],
          git: false,
          worktrees: [{ path: folder.path, branch: "", head: "", isMain: true, status: clean() }],
        };
    this.projects.set(id, project);
    this.projectEvents.publish({ event: { case: "projectUpdated", value: this.projectMsg(project) } });
    return project;
  }

  /** ProjectService.Clone's last step: a cloned GitHub repository registered at path. */
  addClone(owner: string, name: string, path: string): MockProject {
    let id = `repo-${name.toLowerCase()}`;
    for (let n = 2; this.projects.has(id); n++) id = `repo-${name.toLowerCase()}-${String(n)}`;
    const project: MockProject = {
      id,
      path,
      name,
      defaultBranch: "main",
      githubSlug: `${owner}/${name}`,
      remotes: ["origin"],
      worktrees: [{ path, branch: "main", head: "c1013ed0", isMain: true, status: clean() }],
    };
    this.projects.set(id, project);
    this.projectEvents.publish({ event: { case: "projectUpdated", value: this.projectMsg(project) } });
    return project;
  }

  /**
   * ProjectService.InitGit and project.git.init: a project without git becomes a git repository
   * on main (the empty "Initial commit"), its folder the main worktree on that branch.
   */
  initGit(id: string): MockProject {
    const project = this.projects.get(id);
    if (!project) throw new CommandError("notfound", `project ${id} not found`);
    if (project.git !== false) throw new CommandError("unavailable", `${project.name} is already a git repository`);
    project.git = true;
    project.defaultBranch = "main";
    project.worktrees = project.worktrees.map((w) => (w.isMain ? { ...w, branch: "main", head: "1a1t1a10", status: clean({ upstream: "", baseRef: "", untracked: 3, dirty: true }) } : w));
    this.projectEvents.publish({ event: { case: "projectUpdated", value: this.projectMsg(project) } });
    return project;
  }

  // ---- New projects and publishing (mock/create.ts) --------------------------------

  /** Every project's folder (project.create refuses a taken one). */
  projectPaths(): string[] {
    return [...this.projects.values()].map((r) => r.path);
  }

  projectInfo(id: string): { name: string; path: string; git: boolean; remotes: string[] } | undefined {
    const r = this.projects.get(id);
    return r && { name: r.name, path: r.path, git: r.git !== false, remotes: r.remotes };
  }

  /** ProjectService.Delete (and project.unregister): the project is gone. */
  removeProject(id: string): void {
    this.actions.removeProject(id);
    this.projects.delete(id);
    this.projectEvents.publish({ event: { case: "projectRemovedId", value: id } });
  }

  /** ProjectService.Create: a git project on main with its empty first commit, no remote. */
  addCreated(name: string, path: string): { id: string; name: string; path: string } {
    let id = `repo-${name.toLowerCase()}`;
    for (let n = 2; this.projects.has(id); n++) id = `repo-${name.toLowerCase()}-${String(n)}`;
    const project: MockProject = {
      id,
      path,
      name,
      defaultBranch: "main",
      githubSlug: "",
      remotes: [],
      worktrees: [{ path, branch: "main", head: "1n1t1a10", isMain: true, status: clean({ upstream: "", baseRef: "" }) }],
    };
    this.projects.set(id, project);
    this.projectEvents.publish({ event: { case: "projectUpdated", value: this.projectMsg(project) } });
    return { id, name, path };
  }

  /** Every project's id, name and folder (mock/projectRename.ts). */
  projectList(): { id: string; name: string; path: string }[] {
    return [...this.projects.values()].map((r) => ({ id: r.id, name: r.name, path: r.path }));
  }

  /** project.rename (mock/projectRename.ts): only the name changes. */
  setProjectName(id: string, name: string): void {
    const project = this.projects.get(id);
    if (!project) return;
    project.name = name;
    this.projectEvents.publish({ event: { case: "projectUpdated", value: this.projectMsg(project) } });
  }

  /** ProjectService.SetIncludeIgnored and project.files.include (mock/includeIgnored.ts). */
  setProjectIncludes(id: string, patterns: string[]): void {
    const project = this.projects.get(id);
    if (!project) return;
    const same = (project.includeIgnored ?? []).join("\0") === patterns.join("\0");
    project.includeIgnored = patterns;
    if (!same) this.projectEvents.publish({ event: { case: "projectUpdated", value: this.projectMsg(project) } });
  }

  projectIncludes(id: string): string[] {
    return this.projects.get(id)?.includeIgnored ?? [];
  }

  /** ProjectService.Publish succeeded: origin on GitHub, main tracking origin/main. */
  setOrigin(id: string, slug: string): void {
    const project = this.projects.get(id);
    if (!project) return;
    project.remotes = ["origin"];
    project.githubSlug = slug;
    project.worktrees = project.worktrees.map((w) => (w.isMain ? { ...w, status: { ...w.status, upstream: "origin/main", baseRef: "origin/main" } } : w));
    this.projectEvents.publish({ event: { case: "projectUpdated", value: this.projectMsg(project) } });
  }

  // ---- Commands -----------------------------------------------------------------

  private worktreeOf(ctx: UiContext | undefined): { project: MockProject; wt: MockWorktree } | null {
    if (!ctx?.activeWorktreePath) return null;
    for (const project of this.projects.values()) {
      const wt = project.worktrees.find((w) => w.path === ctx.activeWorktreePath);
      if (wt) return { project, wt };
    }
    return null;
  }

  /**
   * pr.ask, pr.explain and pr.fix.findings (internal/command/commands_prthread.go): start a
   * thread about a pull request and focus it. The worktree rules follow the daemon's
   * pickPRWorktree; the prompt is not built here (the mock's threads never read it).
   */
  private prThreadCommands(): ReturnType<World["registry"]> {
    const slugArg = { name: "repo-slug", type: ArgType.STRING, required: true, description: 'GitHub repository, "owner/name"' };
    const numberArg = { name: "number", type: ArgType.INT, required: true, description: "Pull request number" };
    const worktreeArg = { name: "worktree", type: ArgType.PATH, required: false, description: "Worktree to start the thread in (default: picked from the registered clones of repo-slug and the pull request's branch)" };
    const modelArg = { name: "model", type: ArgType.ENUM, required: false, description: "Model (default: settings threads.default_model, else Claude's default)", enumValues: MODEL_VALUES };
    const effortArg = { name: "effort", type: ArgType.ENUM, required: false, description: "Effort level (default: settings threads.default_effort, else Claude's default)", enumValues: ["low", "medium", "high", "xhigh", "max"] };
    const start =
      (fix: boolean) =>
      async (ctx: UiContext | undefined, args: Record<string, string>): Promise<InvokeOut> => {
        // POST /__mock/gh/pr-delay?ms=800: these commands take that long (fetch, worktree, start).
        if (this.gh.prDetails.threadDelayMs > 0) await new Promise((r) => setTimeout(r, this.gh.prDetails.threadDelayMs));
        const slug = args["repo-slug"] ?? "";
        const n = Number(args.number);
        if (!slug.trim()) throw new CommandError("invalid", "repo-slug is required");
        if (!Number.isInteger(n) || n <= 0) throw new CommandError("invalid", "number must be a positive pull request number");
        // POST /__mock/gh/pr-fail?command=pr.fix.findings (or pr.ask, pr.explain): the next run fails.
        // Codes as the daemon's (internal/command/commands_prthread.go): the fork is a
        // FailedPrecondition, a GitHub 502 while reading the pull request is Unavailable.
        if (this.gh.prDetails.failNext.delete(fix ? "pr.fix.findings" : (args.question ?? "") !== "" ? "pr.ask" : "pr.explain")) {
          throw fix
            ? new ConnectError(
                `#${String(n)} comes from a fork and no worktree of ${slug} has its head checked out: check it out (for example \`gh pr checkout ${String(n)}\` in a worktree) and pass --worktree`,
                Code.FailedPrecondition,
              )
            : new ConnectError(`read #${String(n)}: github graphql: 502 Bad Gateway`, Code.Unavailable);
        }
        const pr = prDetailCall(() => this.gh.prDetails.get(slug, n, fix)).pullRequest;
        const head = pr?.headRef ?? "";
        const headSha = pr?.headSha ?? "";
        const cross = pr?.isCrossRepository ?? false;
        // checkedOutIn: a same-repository head by branch name; a fork's head by commit, or
        // by an upstream <remote>/<head> on a remote other than origin.
        const onHead = (w: MockWorktree): boolean => {
          if (!cross) return head !== "" && w.branch === head;
          if (headSha && w.head.toLowerCase() === headSha.toLowerCase()) return true;
          if (!head || !w.status.upstream.endsWith(`/${head}`)) return false;
          const remote = w.status.upstream.slice(0, -head.length - 1);
          return remote !== "" && remote !== "origin";
        };
        const clones = [...this.projects.values()].filter((r) => r.githubSlug !== "" && r.githubSlug.toLowerCase() === slug.toLowerCase());
        const find = (pred: (w: MockWorktree) => boolean): { projectId: string; path: string } | null => {
          for (const r of clones) {
            const w = r.worktrees.find(pred);
            if (w) return { projectId: r.id, path: w.path };
          }
          return null;
        };
        let target: { projectId: string; path: string } | null = null;
        if (args.worktree) {
          const owner = [...this.projects.values()].find((r) => r.worktrees.some((w) => w.path === args.worktree));
          target = { projectId: owner?.id ?? "", path: args.worktree };
        } else {
          const first = clones[0];
          if (!first) throw new CommandError("unavailable", `no registered project is a clone of ${slug}: add one with \`code-foundry project add <folder>\`, or pass --worktree`);
          const active = ctx?.activeWorktreePath;
          if (!fix && active) target = find((w) => w.path === active);
          if (!target) target = find(onHead);
          if (!target && !fix) target = { projectId: first.id, path: first.worktrees.find((w) => w.isMain)?.path ?? first.path };
          if (!target) {
            if (!head) throw new CommandError("unavailable", `#${String(n)} has no head branch to check out: pass --worktree`);
            if (cross) throw new CommandError("unavailable", `#${String(n)} comes from a fork and no worktree of ${slug} has its head checked out: check it out (for example \`gh pr checkout ${String(n)}\` in a worktree) and pass --worktree`);
            // The daemon fetches origin/<head> and creates the branch tracking it.
            const w: MockWorktree = { path: `${HOME}/.code-foundry/worktrees/${first.githubSlug}/${head.replace(/\//g, "-")}`, branch: head, head: pr?.headSha ?? "c0ffee00", isMain: false, status: clean({ upstream: `origin/${head}`, baseRef: "" }) };
            first.worktrees.push(w);
            this.projectEvents.publish({ event: { case: "worktreeUpdated", value: this.worktreeMsg(first.id, w) } });
            target = { projectId: first.id, path: w.path };
          }
        }
        const defaults = this.threadDefaults();
        const s = this.createThread(target.projectId, target.path, args.model ?? defaults.model, args.effort ?? defaults.effort);
        this.focusThread(s.id);
        // Like the daemon: the result JSON is the created Thread (protojson).
        return {
          message: `Started thread ${s.id} for PR #${String(n)}`,
          resultJson: JSON.stringify({ id: s.id, projectId: s.projectId, worktreePath: s.worktreePath, model: s.model, effort: s.effort }),
        };
      };
    const always = () => true;
    return [
      {
        cmd: {
          name: "pr.ask", noPalette: true,
          title: "Ask About Pull Request",
          category: "Pull Request",
          description: "Start a thread that answers a question about a pull request without changing code.",
          keybindings: [],
          args: [slugArg, numberArg, { name: "question", type: ArgType.STRING, required: true, description: "What to ask" }, worktreeArg, modelArg, effortArg],
        },
        when: always,
        run: (ctx, args) => {
          if (!(args.question ?? "").trim()) throw new CommandError("invalid", "question is required");
          return start(false)(ctx, args);
        },
      },
      {
        cmd: {
          name: "pr.explain", noPalette: true,
          title: "Explain Pull Request",
          category: "Pull Request",
          description: "Start a thread that walks through a pull request for a first-time reviewer.",
          keybindings: [],
          args: [slugArg, numberArg, worktreeArg, modelArg, effortArg],
        },
        when: always,
        run: start(false),
      },
      {
        cmd: {
          name: "pr.fix.findings", noPalette: true,
          title: "Fix Pull Request Findings",
          category: "Pull Request",
          description: "Start a thread on the pull request's branch that fixes its unresolved review comments and failing checks.",
          keybindings: [],
          args: [slugArg, numberArg, worktreeArg, modelArg, effortArg],
        },
        when: always,
        run: start(true),
      },
    ];
  }

  /** The registry: definitions plus a `when` predicate over the caller's context. */
  private registry(): CommandEntry[] {
    const activeTerm = (ctx: UiContext | undefined) => (ctx?.activeTerminalId ? this.terms.get(ctx.activeTerminalId) : undefined);
    const activeThread = (ctx: UiContext | undefined) => (ctx?.activeThreadId ? this.threads.get(ctx.activeThreadId) : undefined);
    const always = () => true;
    return [
      ...viewCommands((kind, pane, params, focus) => {
        this.layout.apply({ op: "open_surface", ...(pane ? { pane } : {}), tab: { id: "", kind, ...(params ? { params } : {}) }, focus }, "", { keep_focus: !focus });
      }),
      ...bridgeCommands(() => [...this.threads.values()]),
      ...fileExportCommands((id) => this.threads.get(id)?.worktreePath, () => this.exportDisk),
      ...this.logs.commands(),
      ...mcpCommands(this.logs, this.placeItemTab),
      ...panelItemCommands((id) => {
        const t = this.threads.get(id);
        if (!t) return undefined;
        return {
          projectId: t.projectId,
          worktreePath: t.worktreePath,
          githubSlug: this.projects.get(t.projectId)?.githubSlug ?? "",
          checkouts: Object.entries(t.checkoutPaths).filter(([, path]) => path).map(([projectId, path]) => ({ projectId, path })),
          changed: (root) => this.gh.details.get(root)?.files?.map((f) => f.path ?? ""),
        };
      }, this.placeItemTab, (path, thread) => {
        this.pages.shown(path, thread);
      }),
      ...this.pages.commands(),
      ...agentsCommands(this.logs, (i) => this.emit(i)),
      ...shellCommands(this.logs),
      ...this.actions.commands(),
      ...this.plugins.commands(),
      ...this.skills.commands(),
      ...this.memory.commands(),
      ...this.notifications.commands(),
      ...this.themes.commands(),
      {
        cmd: {
          name: "terminal.new",
          title: "New Terminal",
          category: "Terminal",
          description: "Start a shell that belongs to the active thread, else to the active worktree",
          keybindings: ["cmd+t"],
          args: [
            { name: "cwd", type: ArgType.PATH, required: false, description: "Working directory" },
            { name: "run", type: ArgType.STRING, required: false, description: "A command line typed into the new shell once it has printed its prompt, then Return" },
            { name: "quick", type: ArgType.BOOL, required: false, description: "The thread's quick terminal: when it is running it is returned, and --run types into it when it is at its prompt" },
            TERMINAL_PANE_ARG,
          ],
        },
        // Like the daemon: a thread, or a worktree to own the shell (never the dashboard or a page).
        when: (ctx) => Boolean(ctx?.activeThreadId || ctx?.activeWorktreePath),
        // Like the daemon: no focus intent; the result's JSON is the new terminal (the GUI
        // focuses its tab by its id).
        run: async (ctx, args) => {
          const owner = this.shellOwner(ctx, args.cwd ?? "");
          const fail = this.terminalNewFail;
          this.terminalNewFail = null;
          if (this.terminalNewDelayMs > 0) await new Promise((r) => setTimeout(r, this.terminalNewDelayMs));
          if (fail !== null) throw new CommandError("unavailable", fail);
          const keys = runKeys(args.run ?? "");
          const thread = ctx?.activeThreadId ?? "";
          let busy = "";
          if (args.quick === "true") {
            if (!thread) throw new CommandError("invalid", "the quick terminal belongs to a thread: run it with a thread (--context-thread)");
            const running = [...this.terms.values()].find((x) => x.state === TerminalState.RUNNING && x.labels[LABEL_THREAD] === thread && x.labels.slot === "quick");
            // Like the daemon (TerminalDeps.AtPrompt): typed into only at its prompt (no foreground job, which /__mock/terminal/facts sets);
            // busy, a new shell of the thread runs the command instead.
            if (running && keys !== "" && running.foreground) busy = `thread ${thread}'s quick terminal ${running.id} is busy; `;
            else if (running) {
              if (keys !== "") this.write(running.id, enc.encode(keys));
              const json = JSON.stringify({ id: running.id, cwd: running.cwd, labels: running.labels });
              return { message: `thread ${thread}'s quick terminal is ${running.id}${keys ? "; ran the command in it" : ""}`, resultJson: json };
            } else {
              const q = this.ensureQuick(thread);
              const json = JSON.stringify({ id: q.id, cwd: q.cwd, labels: q.labels });
              if (keys === "") return { message: `created thread ${thread}'s quick terminal ${q.id}`, resultJson: json };
              await new Promise((r) => setTimeout(r, RUN_PROMPT_MS));
              this.write(q.id, enc.encode(keys));
              return { message: `created thread ${thread}'s quick terminal ${q.id} and ran the command in it`, resultJson: json };
            }
          }
          const t = this.create(["/bin/zsh"], owner.cwd, owner.labels, "shell");
          this.openTerminalTab(t.id, owner.labels[LABEL_THREAD] ?? "", args.pane ?? "");
          const resultJson = JSON.stringify({ id: t.id, cwd: t.cwd, labels: t.labels });
          if (keys === "") return { message: `${busy}created terminal ${t.id}`, resultJson };
          // Like the daemon: the shell is listed at once, and the command is typed once it
          // has printed its prompt (RUN_PROMPT_MS here), before the command returns.
          await new Promise((r) => setTimeout(r, RUN_PROMPT_MS));
          this.write(t.id, enc.encode(keys));
          return { message: `${busy}created terminal ${t.id} and ran the command in it`, resultJson };
        },
      },
      {
        cmd: {
          name: "terminal.new-free",
          title: "New Terminal in Home Folder",
          category: "Terminal",
          description: "Start a shell in the home folder, owned by nothing.",
          // No key of its own: cmd+t opens one where no thread is in context, cmd+shift+t reopens a closed tab.
          keybindings: [],
          args: [TERMINAL_PANE_ARG],
        },
        when: always,
        // Like the daemon: a free shell (kind shell, no owner labels), in the home directory.
        run: (_ctx, args) => {
          const t = this.create(["/bin/zsh"], HOME, { [LABEL_KIND]: KIND_SHELL }, "shell");
          this.openTerminalTab(t.id, "", args.pane ?? "");
          return Promise.resolve({ message: `created terminal ${t.id} in ${HOME}`, resultJson: JSON.stringify({ id: t.id, cwd: t.cwd, labels: t.labels }) });
        },
      },
      {
        cmd: {
          name: "thread.new",
          title: "New Thread",
          category: "Thread",
          description: "Start Claude Code in a worktree (or a new one), with a first prompt",
          keybindings: ["cmd+n"],
          args: [
            { name: "project", type: ArgType.STRING, required: false, description: "Project id" },
            { name: "worktree", type: ArgType.PATH, required: false, description: "Worktree path" },
            { name: "workspace", type: ArgType.STRING, required: false, description: "Workspace id or name the thread belongs to" },
            { name: "projects", type: ArgType.STRING, required: false, description: "Comma-separated projects it works in (project:base with new-worktree); it runs in the first unless project" },
            { name: "like", type: ArgType.STRING, required: false, description: "Thread to copy projects, branch and mode from" },
            { name: "model", type: ArgType.ENUM, required: false, description: "Model (default: settings threads.default_model)", enumValues: MODEL_VALUES },
            { name: "effort", type: ArgType.ENUM, required: false, description: "Effort (default: settings threads.default_effort)", enumValues: ["low", "medium", "high", "xhigh", "max"] },
            { name: "permission", type: ArgType.ENUM, required: false, description: "Permission mode", enumValues: ["supervised", "accept-edits", "auto"], defaultValue: "auto" },
            { name: "new-worktree", type: ArgType.BOOL, required: false, description: "Create a worktree for the thread" },
            { name: "no-project", type: ArgType.BOOL, required: false, description: "Start the thread without a project, in the home directory" },
            { name: "base", type: ArgType.STRING, required: false, description: "Base ref for the new worktree" },
            { name: "branch", type: ArgType.STRING, required: false, description: "The new worktree's branch; an existing one is checked out" },
            { name: "name", type: ArgType.STRING, required: false, description: "Thread name" },
            { name: "prompt", type: ArgType.STRING, required: false, description: "First prompt" },
            { name: "attachments", type: ArgType.STRING, required: false, description: "Staged attachment paths, comma-separated" },
            { name: "composer-prompt", type: ArgType.STRING, required: false, description: "The composer's text of prompt with its tag tokens" },
            { name: "background-setup", type: ArgType.BOOL, required: false, description: "Return at once and set the thread up in the background (the GUI sets it)" },
            { name: "draft-json", type: ArgType.STRING, required: false, description: "The composer's draft, kept until setup ends (the GUI sets it)" },
            { name: "created-by", type: ArgType.STRING, required: false, description: "The thread whose agent creates this one (default: $CODE_FOUNDRY_THREAD)", defaultToThreadEnv: true },
            { name: "focus", type: ArgType.BOOL, required: false, description: "Select the new thread in every window (--focus=false: no window moves). Never for a thread another thread created (created-by): thread focus shows one on request", defaultValue: "true" },
            { name: "compose", type: ArgType.STRING, required: false, description: "The composer tab it is sent from (the shell window sets it): the thread's tab takes its place, in its space" },
          ],
        },
        // Like the daemon: also in the composer, whose no-project target has no project, and from a thread's CLI or page.
        when: (ctx) =>
          this.worktreeOf(ctx) !== null || Boolean(ctx?.activeProjectId && this.projects.has(ctx.activeProjectId)) || ctx?.activeView === "compose" || (ctx?.activeView === "" && activeThread(ctx) !== undefined),
        run: async (ctx, args) => {
          const out = await this.newThread(ctx, args);
          // --compose (the shell's composer, internal/command commands_thread_compose.go): the thread's tab takes that composer's place.
          if (args.compose) this.layout.apply({ op: "open_thread", thread: (JSON.parse(out.resultJson) as { id: string }).id, compose: args.compose, focus: true });
          return out;
        },
      },
      ...(
        [
          ["thread.setup.retry", "Try Setup Again", (id: string) => { this.retrySetup(id); return { message: `trying the setup of thread ${id} again`, resultJson: "{}" }; }],
          ["thread.setup.cancel", "Cancel Setup", (id: string) => { this.cancelSetup(id); return { message: `canceled the setup of thread ${id}`, resultJson: "{}" }; }],
          ["thread.setup.discard", "Discard Thread", (id: string) => ({ message: `discarded thread ${id}`, resultJson: this.discardSetup(id) })],
        ] as const
      ).map(([name, title, act]) => ({
        cmd: { name, title, category: "Thread", description: title, keybindings: [], noPalette: true, args: [{ name: "id", type: ArgType.STRING, required: false, description: "Thread id (default: the active thread)" }] },
        when: (ctx: UiContext | undefined) => activeThread(ctx) !== undefined,
        run: async (ctx: UiContext | undefined, args: Record<string, string>) => {
          await Promise.resolve();
          return act(args.id ?? ctx?.activeThreadId ?? "");
        },
      })),
      {
        cmd: {
          name: "thread.fork",
          title: "Fork Thread",
          category: "Thread",
          description: "Start a new thread that continues this thread's conversation, all of it or, with at, up to and including one finished turn. The fork works in this thread's checkouts as they are now: files are never rewound to that turn.",
          keybindings: [],
          args: [
            { name: "id", type: ArgType.STRING, required: false, description: "Thread id (default: the active thread)" },
            { name: "name", type: ArgType.STRING, required: false, description: "Name for the fork" },
            { name: "at", type: ArgType.STRING, required: false, description: "A finished turn to fork from: its turn end's item id, or its #ordinal" },
            { name: "focus", type: ArgType.BOOL, required: false, description: "Select the new thread in every window (--focus=false: no window moves). Never for a thread another thread created (created-by): thread focus shows one on request", defaultValue: "true" },
          ],
        },
        when: (ctx) => activeThread(ctx) !== undefined,
        run: (ctx, args) => {
          const s = args.id ? this.thread(args.id) : activeThread(ctx);
          if (!s) throw new CommandError("unavailable", "no active thread");
          this.refuseTranscriptMissing(s.id);
          // Refused before anything is made, as the daemon's.
          const turn = args.at ? this.logs.forkTurn(s.id, args.at, s.status === ThreadStatus.BUSY) : undefined;
          const named = args.name ? { name: args.name, autoNamed: false, nameIn: 0 } : { pendingName: `${s.name || s.id} (fork)` };
          const f = this.createThread(s.projectId, s.worktreePath, s.model, s.effort, { ...named, permissionMode: s.permissionMode, parentId: s.id, checkoutPaths: { ...s.checkoutPaths } });
          this.logs.fork(s.id, f.id, s.name || s.id, turn);
          if (args.focus !== "false") this.focusThread(f.id);
          return `Forked ${s.name || s.id}`;
        },
      },
      {
        cmd: { name: "thread.rename", title: "Rename Thread", category: "Thread", description: "Set the thread's name", keybindings: [], args: [{ name: "name", type: ArgType.STRING, required: true, description: "New name" }] },
        when: (ctx) => activeThread(ctx) !== undefined,
        run: (ctx, args) => {
          const s = activeThread(ctx);
          if (!s) throw new CommandError("unavailable", "no active thread");
          s.name = args.name ?? s.name;
          s.autoNamed = false;
          this.publishThread(s);
          return "";
        },
      },
      {
        cmd: { name: "thread.regenerate-name", title: "Regenerate Thread Name", category: "Thread", description: "Name the thread again by its overall task, from its first message and latest turns.", keybindings: [], args: [] },
        when: (ctx) => activeThread(ctx) !== undefined,
        // The daemon's shape: naming on while "the model" works, then the title, AutoNamed and naming off.
        run: async (ctx) => {
          const s = activeThread(ctx);
          if (!s) throw new CommandError("unavailable", "no active thread");
          if (s.resident) throw new CommandError("unavailable", "a resident thread keeps its name");
          if (s.naming) throw new CommandError("unavailable", "the thread's name is already being regenerated");
          s.naming = true;
          this.publishThread(s);
          await new Promise((r) => setTimeout(r, REGENERATE_NAME_MS));
          s.name = REGENERATED_NAME;
          s.autoNamed = true;
          s.naming = false;
          this.publishThread(s);
          return { message: `renamed thread ${s.name} (${s.id})`, resultJson: "" };
        },
      },
      {
        cmd: {
          name: "thread.run-in",
          title: "Run Thread In…",
          category: "Thread",
          description: "Move a thread to another of its checkouts (or its workspace's folder).",
          keybindings: [],
          args: [
            { name: "project", type: ArgType.STRING, required: false, description: "A project of the thread's set (id or name), or workspace" },
            { name: "worktree", type: ArgType.PATH, required: false, description: "A checkout's path" },
          ],
        },
        // Like the daemon (runElsewhere): in the GUI only for a thread with somewhere else to run; from the CLI any, Run refuses one with a single checkout.
        when: (ctx) => {
          const s = activeThread(ctx);
          // Two or more places among its projects and its workspace's folder (src/lib/threadRow canRunElsewhere).
          return s !== undefined && (!ctx?.activeView || this.projectIdsOf(s).length + (s.workspaceId ? 1 : 0) > 1);
        },
        run: (ctx, args) => {
          const s = activeThread(ctx);
          if (!s) throw new CommandError("unavailable", "no active thread");
          if (!args.project && !args.worktree) throw new CommandError("invalid", "name the member: a project or a worktree path");
          const out = this.runIn(s, args.project ?? "", args.worktree ?? "");
          const label = out.name ? `${out.name} (${out.id})` : out.id;
          return out.pendingWorktreePath ? `thread ${label} moves to ${out.pendingWorktreePath} once it is idle` : `thread ${label} runs in ${out.worktreePath}`;
        },
      },
      {
        cmd: {
          name: "thread.move", noPalette: true,
          title: "Move Thread to Project…",
          category: "Thread",
          description: "Move a thread without a project into a project or workspace, placed as thread new places one; it is renamed from its conversation.",
          keybindings: [],
          args: [
            { name: "id", type: ArgType.STRING, required: false, description: "Thread id (default: the active thread)" },
            { name: "to", type: ArgType.STRING, required: false, description: "Project or workspace" },
            { name: "project", type: ArgType.STRING, required: false, description: "With workspace: where it runs (workspace: its folder)" },
            { name: "workspace", type: ArgType.STRING, required: false, description: "Workspace id or name" },
            { name: "worktree", type: ArgType.PATH, required: false, description: "An existing checkout to run in" },
            { name: "new-worktree", type: ArgType.BOOL, required: false, description: "New worktree, branch named from the conversation; =false: the project's folder" },
            { name: "base", type: ArgType.STRING, required: false, description: "As thread new's" },
            { name: "branch", type: ArgType.STRING, required: false, description: "As thread new's" },
          ],
        },
        when: (ctx) => activeThread(ctx) !== undefined,
        run: (ctx, args) => {
          const to = args.to ?? "";
          const placed = to && !args.project && !args.workspace ? (this.projects.has(to) || [...this.projects.values()].some((p) => p.name === to) ? { ...args, project: to } : { ...args, workspace: to }) : to ? { ...args, project: to } : args;
          return this.moveThread(this.thread(args.id || (ctx?.activeThreadId ?? "")), placed);
        },
      },
      {
        cmd: {
          name: "thread.move.open",
          title: "Move Thread to a Project or Workspace…",
          category: "Thread",
          description: "Open the move picker for a thread without a project: pick a project or workspace, where it works there, then Move (thread.move).",
          keybindings: [],
          args: [{ name: "id", type: ArgType.STRING, required: false, description: "Thread id (default: the active thread)" }],
        },
        // Like the daemon (canOpenMove): a thread without a project or workspace.
        when: (ctx) => Boolean(ctx?.activeThreadId) && !ctx?.activeProjectId && !ctx?.activeWorkspaceId,
        run: (ctx, args) => {
          this.intents.publish({ intent: { case: "showView", value: { name: "thread.move", params: { id: args.id || (ctx?.activeThreadId ?? "") } } } });
          return "";
        },
      },
      {
        cmd: {
          name: "thread.project.add", noPalette: true,
          title: "Add Project to Thread",
          category: "Thread",
          description: "Add a project to a thread (in worktree mode a worktree on its branch). It leaves its workspace; Claude restarts when idle.",
          keybindings: [],
          args: [
            { name: "id", type: ArgType.STRING, required: false, description: "Thread id (default: the active thread)" },
            { name: "project", type: ArgType.STRING, required: true, description: "Project id or name" },
          ],
        },
        when: (ctx) => activeThread(ctx) !== undefined,
        run: (ctx, args) => {
          const s = this.addThreadProject(this.thread(args.id || (ctx?.activeThreadId ?? "")), args.project ?? "");
          return `added ${args.project ?? ""} to thread ${s.name ? `${s.name} (${s.id})` : s.id} (${String(this.projectIdsOf(s).length)} projects)`;
        },
      },
      {
        cmd: {
          name: "thread.pr.link", noPalette: true,
          title: "Link Pull Request to Thread",
          category: "Thread",
          description: "Link a GitHub pull request to a thread by hand, like Claude's links (never removed).",
          keybindings: [],
          args: [
            { name: "id", type: ArgType.STRING, required: false, description: "Thread id (default: the active thread)" },
            { name: "pr", type: ArgType.STRING, required: true, description: "The pull request: its GitHub URL or owner/name#123" },
          ],
        },
        when: (ctx) => activeThread(ctx) !== undefined,
        run: (ctx, args) => {
          const id = args.id || (ctx?.activeThreadId ?? "");
          const r = this.linkPullRequestByHand(id, args.pr ?? "");
          const s = this.thread(id);
          const label = s.name ? `${s.name} (${s.id})` : s.id;
          const pr = `${r.link.slug}#${String(r.link.number)}`;
          return r.linked ? `linked ${pr} to thread ${label}` : `thread ${label} already has ${pr} linked`;
        },
      },
      {
        cmd: {
          name: "thread.project.remove", noPalette: true,
          title: "Remove Project from Thread",
          category: "Thread",
          description: "Remove a project (not the cwd's) from a thread; its checkout stays. As add, it leaves its workspace.",
          keybindings: [],
          args: [
            { name: "id", type: ArgType.STRING, required: false, description: "Thread id (default: the active thread)" },
            { name: "project", type: ArgType.STRING, required: true, description: "Project id or name" },
          ],
          // Like the daemon: only a member whose checkout has uncommitted changes asks.
          confirmIf: (ctx, args) => {
            const s = this.threads.get(args.id || (ctx?.activeThreadId ?? ""));
            return s !== undefined && this.dirtyMember(s, args.project ?? "") !== undefined;
          },
          confirm: (ctx, args) => {
            const s = this.threads.get(args.id || (ctx?.activeThreadId ?? ""));
            const c = s ? this.dirtyMember(s, args.project ?? "") : undefined;
            const name = c?.projectName ?? args.project ?? "";
            return `${name}'s checkout at ${c?.path ?? ""} has uncommitted work.\n\nIt stays on disk with the work, but this thread no longer sees it. Remove ${name} from the thread?`;
          },
        },
        when: (ctx) => activeThread(ctx) !== undefined,
        run: (ctx, args) => {
          const s = this.removeThreadProject(this.thread(args.id || (ctx?.activeThreadId ?? "")), args.project ?? "");
          return `removed ${args.project ?? ""} from thread ${s.name ? `${s.name} (${s.id})` : s.id}; its checkout stays on disk`;
        },
      },
      {
        cmd: {
          name: "thread.pin",
          title: "Pin or Unpin Thread",
          category: "Thread",
          description: "Pin a thread to the top of the thread list, or unpin it. Without pinned, toggles the current pin.",
          keybindings: [],
          args: [{ name: "pinned", type: ArgType.BOOL, required: false, description: "Pin (true) or unpin (false)" }],
        },
        when: (ctx) => activeThread(ctx) !== undefined,
        run: (ctx, args) => {
          const s = activeThread(ctx);
          if (!s) throw new CommandError("unavailable", "no active thread");
          s.pinned = args.pinned === undefined || args.pinned === "" ? !s.pinned : args.pinned === "true";
          if (s.pinned) {
            s.archivedAt = null;
            s.snoozedUntil = null;
            s.savedAt = null;
          }
          this.publishThread(s);
          return `${s.pinned ? "pinned" : "unpinned"} thread ${s.name ? `${s.name} (${s.id})` : s.id}`;
        },
      },
      {
        cmd: {
          name: "thread.unsubscribe", noPalette: true,
          title: "Unsubscribe Thread from Wakes",
          category: "Thread",
          description: "Remove a wake subscription by id, or every subscription of a thread (default: the thread this runs in) to a target.",
          keybindings: [],
          args: [{ name: "subscription", type: ArgType.STRING, required: false, description: "Subscription id (sub-…)" }],
        },
        when: always,
        // By id only: Ember's timers (mock/ember.ts, the Board's ×) and a thread's wakes (mock/wakes.ts, the waiting strip's ×).
        run: (_ctx, args) => {
          const id = args.subscription ?? "";
          if (!id) throw new CommandError("invalid", "give a subscription id");
          if (!this.ember.removeTimer(id) && !this.logs.removeWake(id)) throw new CommandError("notfound", `subscription ${id} not found`);
          this.logs.calls.push(`unsubscribe ${id}`);
          return `removed ${id}`;
        },
      },
      {
        cmd: {
          name: "thread.stop-waiting",
          title: "Stop Waiting",
          category: "Thread",
          description: "Remove everything that would wake a thread and stop its background shells. Child threads keep working and subagents run to their end.",
          keybindings: [],
          args: [
            { name: "id", type: ArgType.STRING, required: false, description: "Thread id (default: the active thread)" },
            { name: "shown-digest", type: ArgType.STRING, required: false, description: "Set by the confirmation" },
          ],
          // Like the daemon: only shells ask, named.
          confirmIf: (ctx, args) => this.logs.shellNames(args.id || (ctx?.activeThreadId ?? "")).length > 0,
          confirm: (ctx, args) => {
            const names = this.logs.shellNames(args.id || (ctx?.activeThreadId ?? ""));
            return `This stops ${String(names.length)} background shell${names.length === 1 ? "" : "s"}: ${names.join(", ")}. Its other wakes go too; child threads keep working.`;
          },
          confirmLabel: "Stop waiting",
        },
        when: (ctx) => activeThread(ctx) !== undefined,
        run: (ctx, args) => {
          const id = args.id || (ctx?.activeThreadId ?? "");
          // Like the daemon: what wakes Ember runs its board.
          if (id === EMBER_THREAD) throw new CommandError("unavailable", `thread ${id} is the resident ember thread: its wakes and timers run its board`);
          const { wakes, shells } = this.logs.stopWaiting(id);
          this.logs.calls.push(`stop waiting ${id}`);
          return `thread ${id}: removed ${String(wakes)} wakes, stopping ${String(shells)} shells`;
        },
      },
      {
        cmd: {
          name: "workspace.new",
          title: "New Workspace",
          category: "Workspace",
          description: "Save a set of projects as a workspace, with a folder of its own for the instructions and skills that span them. Nothing else is created.",
          keybindings: [],
          args: [
            { name: "name", type: ArgType.STRING, required: true, description: "Workspace name" },
            { name: "projects", type: ArgType.STRING, required: false, description: "Comma-separated projects (id, name, or absolute path)" },
            { name: "root", type: ArgType.PATH, required: false, description: "A folder the workspace comes from" },
            { name: "primary", type: ArgType.STRING, required: false, description: "Where new threads start: a project, or workspace" },
          ],
        },
        when: always,
        run: (_ctx, args) => {
          const ws = this.addWorkspace(args.name ?? "", (args.projects ?? "").split(",").map((r) => r.trim()).filter(Boolean), { root: args.root ?? "", primary: args.primary ?? "" });
          return Promise.resolve({ message: `created workspace ${ws.name} (${ws.id})`, resultJson: JSON.stringify({ id: ws.id, name: ws.name, members: ws.members, defaultPrimary: ws.defaultPrimary }) });
        },
      },
      {
        cmd: {
          name: "thread.workspace", noPalette: true,
          title: "Set Thread Workspace",
          category: "Thread",
          description: "Set the workspace a thread references (its instructions and skills), or clear it; it applies from the thread's next start.",
          keybindings: [],
          args: [
            { name: "id", type: ArgType.STRING, required: false, description: "Thread id (default: the active thread)" },
            { name: "workspace", type: ArgType.STRING, required: false, description: "Workspace id or name; empty clears the reference" },
          ],
        },
        when: (ctx) => activeThread(ctx) !== undefined,
        run: (ctx, args) => {
          const s = this.thread(args.id || (ctx?.activeThreadId ?? ""));
          return this.setThreadWorkspace(s, args.workspace ?? "");
        },
      },
      {
        cmd: {
          name: "thread.new-like",
          title: "New thread on this branch",
          category: "Thread",
          description: "Start a new thread with this thread's projects, branch, primary, workspace and mode (thread new --like); only the prompt is new.",
          keybindings: [],
          args: [
            { name: "id", type: ArgType.STRING, required: false, description: "The thread to copy (default: the active thread)" },
            { name: "project", type: ArgType.STRING, required: false, description: "Where it runs: one of the thread's projects, or workspace" },
            { name: "model", type: ArgType.ENUM, required: false, description: "Model", enumValues: MODEL_VALUES },
            { name: "effort", type: ArgType.ENUM, required: false, description: "Effort", enumValues: ["low", "medium", "high", "xhigh", "max"] },
            { name: "permission", type: ArgType.ENUM, required: false, description: "Permission mode", enumValues: ["supervised", "accept-edits", "auto"], defaultValue: "auto" },
            { name: "prompt", type: ArgType.STRING, required: false, description: "First prompt" },
            { name: "attachments", type: ArgType.STRING, required: false, description: "Staged attachment paths, comma-separated" },
            { name: "composer-prompt", type: ArgType.STRING, required: false, description: "The composer's text of prompt with its tag tokens" },
            { name: "background-setup", type: ArgType.BOOL, required: false, description: "Return at once and set the thread up in the background (the GUI sets it)" },
            { name: "draft-json", type: ArgType.STRING, required: false, description: "The composer's draft, kept until setup ends (the GUI sets it)" },
            { name: "name", type: ArgType.STRING, required: false, description: "Thread name" },
            { name: "focus", type: ArgType.BOOL, required: false, description: "Select the new thread in every window", defaultValue: "true" },
            { name: "compose", type: ArgType.STRING, required: false, description: "The composer tab it is sent from (the shell window sets it): the thread's tab takes its place, in its space" },
          ],
        },
        // Like the daemon (canNewLike): in the GUI only for a thread with a project or a workspace.
        when: (ctx) => activeThread(ctx) !== undefined && (!ctx?.activeView || Boolean(ctx.activeProjectId || ctx.activeWorkspaceId)),
        run: async (ctx, args) => {
          const out = await this.newLikeThread(args.id || (ctx?.activeThreadId ?? ""), args);
          // --compose, as thread.new's.
          if (args.compose) this.layout.apply({ op: "open_thread", thread: (JSON.parse(out.resultJson) as { id: string }).id, compose: args.compose, focus: true });
          return out;
        },
      },
      {
        cmd: {
          name: "workspace.rename",
          title: "Rename Workspace",
          category: "Workspace",
          description: "Rename a workspace (names are unique, whatever their case).",
          keybindings: [],
          args: [
            { name: "name", type: ArgType.STRING, required: true, description: "New name" },
            { name: "workspace", type: ArgType.STRING, required: false, description: "Workspace id or name (default: the active workspace)" },
          ],
        },
        when: always,
        run: (ctx, args) => `renamed workspace ${this.renameWorkspace(args.workspace || ctx?.activeWorkspaceId || "", args.name ?? "").name}`,
      },
      {
        cmd: {
          name: "workspace.set-primary", noPalette: true,
          title: "Set Workspace Default Primary",
          category: "Workspace",
          description: "Set where new threads in a workspace start: one of its projects, or workspace (its folder).",
          keybindings: [],
          args: [
            { name: "primary", type: ArgType.STRING, required: true, description: "A project of the workspace (id or name), or workspace" },
            { name: "workspace", type: ArgType.STRING, required: false, description: "Workspace id or name (default: the active workspace)" },
          ],
        },
        when: always,
        run: (ctx, args) => {
          const ws = this.setWorkspacePrimary(args.workspace || ctx?.activeWorkspaceId || "", args.primary ?? "");
          return `workspace ${ws.name} starts in ${ws.defaultPrimary}`;
        },
      },
      {
        cmd: {
          name: "workspace.add-project", noPalette: true,
          title: "Add Project to Workspace",
          category: "Workspace",
          description: "Add a project to a workspace. Nothing on disk changes.",
          keybindings: [],
          args: [
            { name: "project", type: ArgType.STRING, required: true, description: "Project id, name, or absolute path" },
            { name: "workspace", type: ArgType.STRING, required: false, description: "Workspace id or name (default: the active workspace)" },
          ],
        },
        when: always,
        run: (ctx, args) => {
          const ws = this.addWorkspaceProject(args.workspace || ctx?.activeWorkspaceId || "", args.project ?? "");
          return `added ${args.project ?? ""} to workspace ${ws.name} (${String(ws.members.length)} projects)`;
        },
      },
      {
        cmd: {
          name: "workspace.remove-project", noPalette: true,
          title: "Remove Project from Workspace",
          category: "Workspace",
          description: "Drop a project from a workspace. Nothing on disk changes; threads keep their projects.",
          keybindings: [],
          args: [
            { name: "project", type: ArgType.STRING, required: true, description: "Project id or name" },
            { name: "workspace", type: ArgType.STRING, required: false, description: "Workspace id or name (default: the active workspace)" },
          ],
          // Like the daemon's DynamicConfirm: the project and the workspace by name.
          confirm: (ctx, args) => {
            const project = this.projects.get(args.project ?? "")?.name ?? args.project ?? "";
            const ref = args.workspace || ctx?.activeWorkspaceId || "";
            const ws = [...this.workspaces.values()].find((w) => w.id === ref || w.name.toLowerCase() === ref.toLowerCase());
            const tail = "? Nothing on disk is deleted, and its threads keep their checkouts; new threads in the workspace no longer check it out.";
            return ws ? `Remove ${project} from workspace ${ws.name}${tail}` : `Remove ${project} from the workspace${tail}`;
          },
          confirmLabel: "Remove",
        },
        when: always,
        run: (ctx, args) => {
          const ws = this.removeWorkspaceProject(args.workspace || ctx?.activeWorkspaceId || "", args.project ?? "");
          return `removed ${args.project ?? ""} from workspace ${ws.name} (${String(ws.members.length)} left)`;
        },
      },
      {
        cmd: {
          name: "workspace.remove", noPalette: true,
          title: "Remove Workspace",
          category: "Workspace",
          description: "Forget a workspace. Its folder goes with its instructions and skills; for a workspace with a root, only the links. Projects, worktrees and threads stay.",
          keybindings: [],
          args: [{ name: "workspace", type: ArgType.STRING, required: true, description: "Workspace id or name" }],
          // Like the daemon's DynamicConfirm: what goes depends on the kind.
          confirm: (_ctx, args) => {
            const ws = [...this.workspaces.values()].find((w) => w.id === args.workspace || w.name.toLowerCase() === (args.workspace ?? "").toLowerCase());
            if (ws?.rootPath) return `Remove workspace ${ws.name}? Its root folder ${ws.rootPath} and everything in it stay; only the workspace and its links go.`;
            return `Remove workspace ${ws?.name ?? args.workspace ?? ""}? Its instructions and skills are deleted too.`;
          },
        },
        when: always,
        run: (_ctx, args) => {
          this.removeWorkspace(args.workspace ?? "");
          return `removed workspace ${args.workspace ?? ""}`;
        },
      },
      {
        cmd: {
          name: "workspace.reveal",
          title: "Open Workspace in Finder",
          category: "Workspace",
          description: "Show a workspace's folder in Finder: its root when it has one, else its own folder.",
          keybindings: [],
          args: [{ name: "workspace", type: ArgType.STRING, required: false, description: "Workspace id or name (default: the active workspace)" }],
        },
        when: (ctx) => Boolean(ctx?.activeWorkspaceId || !ctx?.activeView || ctx.activeView === "projects"),
        run: (ctx, args) => `revealed ${this.workspaceDirOf(this.workspaceRef(args.workspace || ctx?.activeWorkspaceId || ""))}`,
      },
      {
        cmd: {
          name: "workspace.open.editor", noPalette: true,
          title: "Open Workspace in Editor",
          category: "Workspace",
          description: "Open a workspace's folder (its root when it has one, else its own folder) in an installed editor app.",
          keybindings: [],
          args: [
            { name: "workspace", type: ArgType.STRING, required: false, description: "Workspace id or name (default: the active workspace)" },
            { name: "app", type: ArgType.STRING, required: true, description: "The editor app's bundle id (`worktree editors` lists them)" },
          ],
        },
        when: (ctx) => Boolean(ctx?.activeWorkspaceId || !ctx?.activeView || ctx.activeView === "projects"),
        run: (ctx, args) => {
          const app = EDITOR_APPS.find((a) => a.bundleId === args.app);
          if (!app) throw new CommandError("invalid", `no installed editor has bundle id "${args.app ?? ""}"`);
          return `opened ${this.workspaceDirOf(this.workspaceRef(args.workspace || ctx?.activeWorkspaceId || ""))} in ${app.name}`;
        },
      },
      {
        cmd: {
          name: "thread.restart",
          title: "Restart Claude",
          category: "Thread",
          description:
            "Restart a thread's Claude process with the same conversation, so it picks up what changed outside it, such as a plugin's environment. A running turn is interrupted; background agents and shells stop. A thread whose Claude is not running is left as it is: its next message starts Claude afresh.",
          keybindings: [],
          args: [{ name: "id", type: ArgType.STRING, required: false, description: "Thread id (default: the active thread)" }],
          // Like the daemon: only a restart that cuts something off asks.
          confirmIf: (ctx, args) => {
            const s = args.id ? this.thread(args.id) : activeThread(ctx);
            return s !== undefined && this.interrupts(s).why !== "";
          },
          confirm: (ctx, args) => {
            const s = args.id ? this.thread(args.id) : activeThread(ctx);
            const { why, ends } = s ? this.interrupts(s) : { why: "", ends: "" };
            const q = `Restart Claude for ${s?.name || (s?.id ?? "")}? The conversation continues`;
            return ends === "ends the turn" ? `${q}; the current turn is interrupted.` : `${q}, but ${why}; restarting ${ends}.`;
          },
        },
        when: (ctx) => activeThread(ctx) !== undefined,
        run: (ctx, args) => {
          const id = args.id || (ctx?.activeThreadId ?? "");
          const s = this.thread(id);
          if (!this.restartThread(id)) return `Claude is not running for thread ${s.name || id} (${id}); its next message starts it with the current environment`;
          return `restarting Claude for thread ${s.name || id} (${id}); the conversation continues`;
        },
      },
      {
        cmd: {
          name: "thread.archive",
          title: "Archive or Unarchive Thread",
          category: "Thread",
          description:
            "Archive a thread: Claude is closed, its terminals are removed and it is unpinned and listed apart. Unarchive puts it back in the thread list. Without archived, toggles. Pinning or sending a message unarchives a thread too (from a thread: only a thread it created).",
          keybindings: ["cmd+shift+a"],
          args: [
            { name: "ids", type: ArgType.STRING, required: false, description: "Comma-separated thread ids, to act on several" },
            { name: "archived", type: ArgType.BOOL, required: false, description: "Archive (true) or unarchive (false); default: the opposite of now" },
            nextArg,
          ],
          // Like the daemon: only archiving a thread that is mid-turn or running background
          // work asks, or one that takes a working hidden child along (archiveOneConfirm);
          // given several ids, one question naming the busy ones (archiveManyConfirm).
          confirmIf: (ctx, args) => {
            const ids = idsArg(args);
            if (ids.length > 1) return args.archived !== "false" && ids.some((id) => this.threads.has(id) && this.interrupts(this.thread(id)).why !== "");
            const s = ids.length === 1 ? this.threads.get(ids[0] ?? "") : activeThread(ctx);
            return s !== undefined && archiving(s, args) && (this.interrupts(s).why !== "" || this.hiddenWorking(s.id).length > 0);
          },
          confirm: (ctx, args) => {
            const ids = idsArg(args);
            if (ids.length > 1) return manyConfirm("Archive", `${String(ids.length)} threads`, "Archiving", this.busyNames(ids));
            const s = ids.length === 1 ? this.threads.get(ids[0] ?? "") : activeThread(ctx);
            const name = s?.name || (s?.id ?? "");
            const { why, ends } = s ? this.interrupts(s) : { why: "", ends: "" };
            const kids = s ? this.hiddenWorking(s.id).length : 0;
            const parts = [why ? `${why}; archiving ${ends}.` : "", kids > 0 ? hiddenWorkingText(kids) : ""].filter(Boolean);
            return `Archive thread ${name}? ${parts.join(" ")}`;
          },
        },
        when: (ctx) => activeThread(ctx) !== undefined,
        run: (ctx, args) => {
          const ids = idsArg(args);
          if (ids.length > 0) {
            // Like the daemon given ids: archive each (archived=false unarchives each); no toggle.
            const archived = args.archived !== "false";
            for (const id of this.focusedLast(ids, args.next)) {
              if (archived) this.putAwayFirst(this.thread(id).id, args.next, "close");
              this.archiveThread(this.thread(id).id, archived);
            }
            return eachMessage(archived ? "archived" : "unarchived", ids);
          }
          const s = activeThread(ctx);
          if (!s) throw new CommandError("unavailable", "no active thread");
          if (archiving(s, args)) this.putAwayFirst(s.id, args.next, "close");
          return this.archiveThread(s.id, archiving(s, args));
        },
      },
      {
        cmd: {
          name: "thread.snooze",
          title: "Snooze or Unsnooze Thread",
          category: "Thread",
          description:
            "Snooze a thread until a time: it is listed apart and its tabs close, while Claude, its terminals and its pin are left as they are; when the time comes it returns needing attention (\"snooze ended\"). clear unsnoozes. Pinning, archiving or the user's message unsnoozes a thread too; another thread's message is delivered and leaves it snoozed.",
          keybindings: [],
          args: [
            { name: "until", type: ArgType.STRING, required: false, description: "When the thread wakes: 1h, 90m, tomorrow, next-week, mon..sun, 2026-10-20, 2026-10-20 14:00 or RFC 3339" },
            { name: "save", type: ArgType.BOOL, required: false, description: "Save it for later: it never wakes" },
            { name: "until-pr", type: ArgType.STRING, required: false, description: "Snooze until an event on this pull request: owner/name#123, its URL, or #123 (one of the thread's)" },
            { name: "on", type: ArgType.ENUM, required: false, description: "With until-pr, the event (default checks_done)", enumValues: ["checks_done", "checks_passed", "checks_failed", "review", "comment", "review_requested", "head_pushed", "merged", "closed"] },
            { name: "until-plugin", type: ArgType.STRING, required: false, description: "Snooze until a plugin's wake source fires: <plugin>/<source>" },
            { name: "arg", type: ArgType.STRING, required: false, description: "With until-plugin, a source arg as name=value" },
            { name: "clear", type: ArgType.BOOL, required: false, description: "Unsnooze instead" },
            { name: "ids", type: ArgType.STRING, required: false, description: "Comma-separated thread ids, to act on several" },
            nextArg,
          ],
          // Like the daemon: a snooze never asks (it cuts nothing off).
        },
        when: (ctx) => activeThread(ctx) !== undefined,
        run: (ctx, args) => {
          const ids = idsArg(args);
          if (ids.length > 0) {
            if ([args.save === "true", args.until !== undefined, args.clear === "true"].filter(Boolean).length !== 1) throw new CommandError("invalid", "invalid until: give until, save or clear");
            const until = args.save === "true" ? null : snoozeUntil(args);
            for (const id of this.focusedLast(ids, args.next)) {
              const t = this.thread(id);
              if (args.save === "true" || until) this.putAwayFirst(t.id, args.next, "snooze");
              if (args.save === "true") this.saveThread(t.id);
              else this.snoozeThread(t.id, until);
            }
            return eachMessage(args.save === "true" ? "saved" : until ? "snoozed" : "unsnoozed", ids, args.save === "true" ? " for later" : "");
          }
          const s = activeThread(ctx);
          if (!s) throw new CommandError("unavailable", "no active thread");
          if (args["until-pr"] !== undefined || args["until-plugin"] !== undefined) {
            if (args.until !== undefined || args.save === "true" || args.clear === "true") throw new CommandError("invalid", "invalid until-pr: give one of until, save, clear, until-pr or until-plugin");
            return this.snoozeUntilEvent(s.id, args);
          }
          if (args.save === "true") {
            if (args.until !== undefined || args.clear === "true") throw new CommandError("invalid", "invalid save: give until, save or clear, not two");
            this.putAwayFirst(s.id, args.next, "snooze");
            return this.saveThread(s.id);
          }
          const until = snoozeUntil(args);
          if (until) this.putAwayFirst(s.id, args.next, "snooze");
          return this.snoozeThread(s.id, until);
        },
      },
      {
        cmd: {
          name: "thread.snooze.events",
          title: "List Snooze Events",
          category: "Thread",
          noPalette: true,
          readOnly: true,
          description: "List the events a thread can be snoozed until now: its open pull requests' pending events and plugins' wake sources.",
          keybindings: [],
          args: [{ name: "id", type: ArgType.STRING, required: false, description: "The thread" }],
        },
        when: () => true,
        run: (ctx, args) => {
          const id = args.id || activeThread(ctx)?.id;
          if (!id) throw new CommandError("invalid", "invalid id: give a thread");
          const evs = this.snoozeEventsOf(id);
          return Promise.resolve({ message: `${String(evs.pullRequests.length)} pull requests, ${String(evs.plugins.length)} plugin events`, resultJson: JSON.stringify(evs) });
        },
      },
      {
        cmd: {
          name: "thread.snooze.clear",
          title: "Clear Snooze Ended",
          category: "Thread",
          description: "Clear a woken thread's \"snooze ended\": it stays where it is, idle at its prompt. A message, another snooze or archiving clear it too. (thread snooze --clear unsnoozes a thread still snoozed.)",
          keybindings: [],
          args: [],
        },
        // Like the daemon: in a window only while the thread reads "snooze ended".
        when: (ctx) => {
          const s = activeThread(ctx);
          return s !== undefined && s.status === ThreadStatus.NEEDS_ATTENTION && s.statusReason === "snooze ended";
        },
        run: (ctx) => {
          const s = activeThread(ctx);
          if (!s) throw new CommandError("unavailable", "no active thread");
          return this.clearSnoozeEnded(s.id);
        },
      },
      {
        cmd: {
          name: "thread.unread",
          title: "Mark as Unread",
          category: "Thread",
          description: "Mark an idle thread unread: it shows Done again, as after a turn you have not seen, until you open or focus it, or a message or a new turn clears it. Only for a thread idle at its prompt (not working, asking, in error, archived, snoozed or saved).",
          keybindings: ["cmd+shift+u"],
          args: [{ name: "ids", type: ArgType.STRING, required: false, description: "Comma-separated thread ids, to act on several" }],
        },
        // Like the daemon: wherever a thread is; markUnread refuses any but an idle one.
        when: (ctx) => activeThread(ctx) !== undefined,
        run: (ctx, args) => {
          const ids = idsArg(args);
          if (ids.length > 0) {
            // Like the daemon given ids: each in turn, past one it refuses, which is named.
            const done: string[] = [];
            const failed: string[] = [];
            for (const id of ids) {
              try {
                this.markUnread(this.thread(id).id);
                done.push(id);
              } catch (e) {
                failed.push(`  ${id}: ${e instanceof Error ? e.message : String(e)}`);
              }
            }
            const head = done.length > 0 ? [eachMessage("marked", done, " unread")] : [];
            return [...head, ...(failed.length > 0 ? [`failed on ${String(failed.length)} thread${failed.length === 1 ? "" : "s"}:`, ...failed] : [])].join("\n");
          }
          const s = activeThread(ctx);
          if (!s) throw new CommandError("unavailable", "no active thread");
          return this.markUnread(s.id);
        },
      },
      {
        cmd: {
          name: "thread.snooze.default",
          title: "Snooze to Default",
          category: "Thread",
          description: "Snooze a thread to your default snooze (Settings: Default snooze; tomorrow at 9:00 AM unless you change it), or save it for later when that is the default. As thread snooze with that time.",
          keybindings: ["cmd+shift+s"],
          args: [{ name: "to", type: ArgType.ENUM, required: false, description: "The preset; default: the setting threads.default_snooze", enumValues: [...SNOOZE_DEFAULTS] }],
        },
        // Like the daemon: thread.snooze to the setting's preset (the GUI's presenter runs thread.snooze itself).
        when: (ctx) => activeThread(ctx) !== undefined,
        run: (ctx, args) => {
          const s = activeThread(ctx);
          if (!s) throw new CommandError("unavailable", "no active thread");
          const to = args.to || this.settings.value("threads.default_snooze") || "tomorrow";
          if (to === "save") return this.saveThread(s.id);
          const preset = snoozePresets(Date.now()).find((p) => p.id === to);
          if (!preset) throw new CommandError("invalid", `invalid to: ${to}`);
          return this.snoozeThread(s.id, new Date(preset.untilMs));
        },
      },
      {
        cmd: {
          name: "thread.remove", title: "Remove Thread", category: "Thread", description: "Forget the thread (closes it first if connected)", keybindings: [],
          args: [{ name: "ids", type: ArgType.STRING, required: false, description: "Comma-separated thread ids, to act on several" }, nextArg],
          // Like the daemon's DynamicConfirm: a thread in a worktree Code Foundry made says its clean worktrees go.
          confirm: (ctx, args) => {
            const ids = idsArg(args);
            if (ids.length > 1) {
              const made = ids.some((id) => this.threads.get(id)?.createdWorktree === true && this.threads.get(id)?.branch !== "") ? " Their clean worktrees are removed; branches stay." : "";
              return `Remove ${String(ids.length)} threads? Claude stops in each that runs, and they are forgotten: ${ids.join(", ")}.${made}`;
            }
            const s = ids.length === 1 ? this.threads.get(ids[0] ?? "") : activeThread(ctx);
            const made = s?.createdWorktree === true && s.branch !== "" ? " Its clean worktrees are removed; branches stay." : "";
            return `Remove thread ${s?.id ?? ""}? Claude stops if it runs, and the thread is forgotten.${made}`;
          },
        },
        when: (ctx) => activeThread(ctx) !== undefined,
        run: (ctx, args) => {
          const ids = idsArg(args);
          if (ids.length > 0) {
            for (const id of this.focusedLast(ids, args.next)) {
              const t = this.thread(id);
              this.putAwayFirst(t.id, args.next, "close");
              for (const c of this.archiveCascade(t.id)) this.removeOne(c);
              this.removeOne(t);
            }
            return eachMessage("removed", ids);
          }
          const s = activeThread(ctx);
          if (!s) throw new CommandError("unavailable", "no active thread");
          // Like the daemon: the threads below it go first, in tree order, then the thread.
          this.putAwayFirst(s.id, args.next, "close");
          for (const c of this.archiveCascade(s.id)) this.removeOne(c);
          this.removeOne(s);
          return `Removed ${s.name || s.id}`;
        },
      },
      {
        cmd: {
          name: "terminal.kill", title: "Kill Terminal", category: "Terminal", description: "Send SIGHUP to the active terminal", keybindings: ["cmd+alt+w"],
          // --id defaults to the active terminal, like the daemon (context-bound; invoke puts it in the context).
          args: [{ name: "id", type: ArgType.STRING, required: false, description: "Terminal id (default: the active terminal)" }],
          confirm: (ctx, args) => `Kill terminal ${args.id || (ctx?.activeTerminalId ?? "")}? Its process is terminated.`,
        },
        when: (ctx) => activeTerm(ctx)?.state === TerminalState.RUNNING,
        run: (ctx, args) => {
          const t = args.id ? this.term(args.id) : activeTerm(ctx);
          if (!t) throw new CommandError("unavailable", "no active terminal");
          // An action run that ignores SIGHUP ends with SIGKILL after the grace period, like the daemon's.
          const grace = this.actions.hangupGraceMs(t.id);
          if (grace > 0) {
            setTimeout(() => {
              if (this.terms.has(t.id)) this.kill(t.id, 137);
            }, grace);
            return `Killed ${t.id}`;
          }
          this.kill(t.id);
          return `Killed ${t.id}`;
        },
      },
      {
        // --id defaults to the active terminal, like the daemon (a context-bound arg, so not required in List).
        cmd: { name: "terminal.close", title: "Close Terminal", category: "Terminal", description: "Terminate the terminal's process and remove it once it has exited", keybindings: [], args: [{ name: "id", type: ArgType.STRING, required: false, description: "Terminal id (default: the active terminal)" }] },
        // Only shells and action runs, like the daemon.
        when: (ctx) => {
          const t = activeTerm(ctx);
          return t !== undefined && isPanel(t.labels);
        },
        run: (ctx, args) => {
          const id = args.id || activeTerm(ctx)?.id;
          if (!id) throw new CommandError("unavailable", "no active terminal");
          this.close(id);
          return `closed terminal ${id}`;
        },
      },
      {
        cmd: { name: "terminal.remove", title: "Remove Exited Terminal", category: "Terminal", description: "Forget the active terminal", keybindings: [], args: [] },
        when: (ctx) => activeTerm(ctx)?.state === TerminalState.EXITED,
        run: (ctx) => {
          const t = activeTerm(ctx);
          if (!t) throw new CommandError("unavailable", "no active terminal");
          this.remove(t.id);
          return `Removed ${t.id}`;
        },
      },
      {
        // internal/command commands_ui.go: the terminal's tab takes the focus, opened (in --pane, else
        // by the rules) when it has none; the classic window gets FocusTerminal. The quick slot is not ported.
        cmd: {
          name: "ui.focus.terminal",
          title: "Focus Terminal",
          category: "View",
          description: "Show a terminal in every connected window: the shell window focuses its tab, opening it by the placement rules when it is closed (--pane: in that pane).",
          noPalette: true,
          keybindings: [],
          args: [
            { name: "id", type: ArgType.STRING, required: true, description: "Terminal id" },
            { name: "pane", type: ArgType.STRING, required: false, description: "A terminal with no tab opens it in this pane" },
          ],
        },
        when: always,
        run: (_ctx, args) => {
          const t = this.term(args.id ?? "");
          this.openTerminalTab(t.id, t.labels[LABEL_THREAD] ?? "", args.pane ?? "");
          this.intents.publish({ intent: { case: "focusTerminal", value: { terminalId: t.id } } });
          return `terminal ${t.id} has the focus`;
        },
      },
      {
        cmd: { name: "terminal.focus", title: "Focus Terminal…", category: "Terminal", description: "Show a terminal by id", keybindings: [], args: [{ name: "terminal_id", type: ArgType.ENUM, required: true, description: "Terminal", enumValues: [...this.terms.keys()] }] },
        when: () => this.terms.size > 0,
        run: (_ctx, args) => {
          const t = this.term(args.terminal_id ?? "");
          this.intents.publish({ intent: { case: "focusTerminal", value: { terminalId: t.id } } });
          return "";
        },
      },
      {
        cmd: {
          name: "project.add",
          title: "Add Project",
          category: "Project",
          description: "Add a project: start a new one, add a folder on this Mac, or clone a repository from GitHub. Opens the Add Project dialog in the app.",
          keybindings: [],
          args: [{ name: "path", type: ArgType.PATH, required: false, description: "Project folder to add without the dialog (a git repository or any folder under home)" }],
        },
        when: always,
        // The GUI presents it (the dialog); this is the CLI's answer, like the daemon. From a
        // thread (a page's bridge) the daemon opens the dialog in the windows instead
        // (docs/notes/page-verbs.md); the mock takes every thread as shown.
        run: (ctx, args) => {
          if (!args.path && ctx?.activeThreadId && this.emit({ intent: { case: "showView", value: { name: "project.add" } } }) > 0) return "";
          if (!args.path) return "Add a project from the CLI with `code-foundry project add <folder>` or `code-foundry project clone <owner/repo>`; in the app, project.add opens the Add Project dialog.";
          const project = this.registerFolder(args.path);
          return Promise.resolve({ message: `registered ${project.name} (${project.id})`, resultJson: JSON.stringify(this.projectMsg(project)) });
        },
      },
      {
        cmd: {
          name: "project.add-workspace",
          title: "Add Folder as Workspace",
          category: "Project",
          description: "Add a folder of git repositories: every repository directly inside it becomes a project, and a workspace named after the folder holds them, with the folder as its root.",
          keybindings: [],
          args: [{ name: "folder", type: ArgType.PATH, required: true, description: "A folder under home whose immediate subfolders are git repositories" }],
        },
        when: always,
        run: (_ctx, args) => {
          const w = this.addFolderWorkspace(args.folder ?? "");
          const json = { id: w.id, name: w.name, rootPath: w.rootPath, members: [...w.members].sort(), defaultPrimary: w.defaultPrimary };
          return Promise.resolve({ message: `created workspace ${w.name} (${w.id})`, resultJson: JSON.stringify(json) });
        },
      },
      {
        cmd: {
          name: "project.clone",
          title: "Clone from GitHub",
          category: "Project",
          description: "Clone a github.com repository with `gh repo clone` into ~/.code-foundry/projects/<owner>/<repo> and add it as a project.",
          keybindings: [],
          args: [{ name: "repo", type: ArgType.STRING, required: true, description: "owner/repo or https://github.com/owner/repo" }],
        },
        when: always,
        run: () => {
          throw new CommandError("unavailable", "the mock clones through ProjectService.Clone (the Add Project dialog)");
        },
      },
      {
        cmd: {
          name: "project.unregister", title: "Remove Project", category: "Project", description: "Stop tracking a project", keybindings: [],
          args: [{ name: "project", type: ArgType.STRING, required: false, description: "Project id (default: the active project)" }],
          confirm: (ctx, args) => `Remove project ${args.project || (ctx?.activeProjectId ?? "")} from Code Foundry? Its actions, display name, include patterns and workspace memberships are deleted, and adding it again does not bring them back. On disk, only clean worktrees Code Foundry made that no thread uses are deleted (branches stay). Its threads lose their worktree.`,
        },
        when: (ctx) => Boolean(ctx?.activeProjectId && this.projects.has(ctx.activeProjectId)),
        run: (ctx, args) => {
          const id = args.project || (ctx?.activeProjectId ?? "");
          if (!this.projects.has(id)) throw new CommandError("notfound", `project ${id} not found`);
          this.removeProject(id);
          return `unregistered ${id}`;
        },
      },
      {
        cmd: {
          name: "project.git.init",
          title: "Initialize Git",
          category: "Project",
          description: "Make a project without git a git repository: git init on the default branch (init.defaultBranch, else main) and an empty initial commit, so worktrees can branch from it.",
          keybindings: [],
          args: [{ name: "project", type: ArgType.STRING, required: false, description: "Project id (default: the active project)" }],
        },
        // Like the daemon: a project is active and it is not a git repository.
        when: (ctx) => this.projects.get(ctx?.activeProjectId ?? "")?.git === false,
        run: (ctx, args) => {
          const project = this.initGit(args.project || ctx?.activeProjectId || "");
          return `initialized git in ${project.name} on ${project.defaultBranch}`;
        },
      },
      {
        cmd: {
          name: "project.refresh", title: "Refresh Git Status", category: "Project", description: "Reconcile git status now", keybindings: [],
          args: [{ name: "project", type: ArgType.STRING, required: false, description: "Project id (default: all)" }],
        },
        when: always,
        run: (_ctx, args) => {
          for (const r of this.projects.values()) if (!args.project || args.project === r.id) this.projectEvents.publish({ event: { case: "projectUpdated", value: this.projectMsg(r) } });
          return args.project ? `refreshed ${args.project}` : "Git status refreshed";
        },
      },
      {
        // As internal/command/commands_project.go: project (context), branch (prompted), base, fetch.
        cmd: {
          name: "project.worktree.new",
          title: "New Worktree",
          category: "Project",
          description: "Create a worktree for a branch, creating the branch from base when it does not exist.",
          keybindings: [],
          args: [
            { name: "project", type: ArgType.STRING, required: false, description: "Project id (default: the active project)" },
            { name: "branch", type: ArgType.STRING, required: true, description: "Branch to check out" },
            { name: "base", type: ArgType.STRING, required: false, description: "Ref to branch from (default: the default branch)" },
            { name: "fetch", type: ArgType.BOOL, required: false, description: "Fetch the remote base branch first", defaultValue: "true" },
          ],
        },
        when: (ctx) => this.projects.get(ctx?.activeProjectId ?? "")?.git !== false && Boolean(ctx?.activeProjectId && this.projects.has(ctx.activeProjectId)),
        run: (ctx, args) => {
          const project = this.projects.get(args.project || ctx?.activeProjectId || "");
          if (!project) throw new CommandError("unavailable", "no active project");
          requireGit(project, "a new worktree");
          const branch = args.branch ?? "";
          const w: MockWorktree = { path: `${HOME}/.code-foundry/worktrees/${project.githubSlug || `_local/${project.name}`}/${branch.replace(/\//g, "-")}`, branch, head: "c0ffee00", isMain: false, status: clean({ upstream: "", baseRef: "" }) };
          // Like git worktree add: an existing path is refused.
          if (project.worktrees.some((x) => x.path === w.path)) throw new CommandError("unavailable", `create worktree: '${w.path}' already exists`);
          project.worktrees.push(w);
          this.projectEvents.publish({ event: { case: "worktreeUpdated", value: this.worktreeMsg(project.id, w) } });
          return `created worktree ${w.path} on ${branch}`;
        },
      },
      {
        cmd: {
          name: "worktree.create",
          title: "Create Worktree",
          category: "Worktree",
          description: "New worktree for a branch in the active project",
          keybindings: [],
          args: [
            { name: "branch", type: ArgType.STRING, required: true, description: "Branch name" },
            { name: "base_ref", type: ArgType.STRING, required: false, description: "Base ref" },
          ],
        },
        when: (ctx) => this.projects.get(ctx?.activeProjectId ?? "")?.git !== false && Boolean(ctx?.activeProjectId && this.projects.has(ctx.activeProjectId)),
        run: (ctx, args) => {
          const project = this.projects.get(ctx?.activeProjectId ?? "");
          if (!project) throw new CommandError("unavailable", "no active project");
          requireGit(project, "a new worktree");
          const branch = args.branch ?? "";
          const w: MockWorktree = { path: `${HOME}/.code-foundry/worktrees/${project.githubSlug || `_local/${project.name}`}/${branch.replace(/\//g, "-")}`, branch, head: "c0ffee00", isMain: false, status: clean({ upstream: "", baseRef: "" }) };
          project.worktrees.push(w);
          this.projectEvents.publish({ event: { case: "worktreeUpdated", value: this.worktreeMsg(project.id, w) } });
          this.intents.publish({ intent: { case: "focusProject", value: { projectId: project.id, worktreePath: w.path } } });
          return `Created worktree ${branch}`;
        },
      },
      {
        cmd: {
          name: "project.worktree.remove", title: "Remove Worktree", category: "Worktree", description: "Remove the active worktree", keybindings: [],
          args: [{ name: "force", type: ArgType.BOOL, required: false, description: "Remove even with uncommitted changes" }],
          confirm: (ctx) => `Remove worktree ${ctx?.activeWorktreePath ?? ""}? This deletes files on disk.`,
        },
        when: (ctx) => {
          const w = this.worktreeOf(ctx);
          return w !== null && !w.wt.isMain;
        },
        run: (ctx, args) => {
          const w = this.worktreeOf(ctx);
          if (!w) throw new CommandError("unavailable", "no active worktree");
          // Like the daemon: git refusing for uncommitted work becomes a second-stage
          // confirmation carrying force. (Holds are not modelled here.)
          const st = w.wt.status;
          if ((st.dirty || st.staged + st.modified + st.untracked > 0) && args.force !== "true") {
            const n = st.staged + st.modified + st.untracked + (st.conflicted ?? 0);
            throw new ConfirmNeeded(
              "project.worktree.remove",
              "Delete uncommitted work?",
              `The worktree of ${w.wt.branch || w.wt.path} at ${w.wt.path} has uncommitted work: ${String(n)} ${n === 1 ? "file" : "files"}.\n\nRemoving the worktree deletes that work for good. Delete it?`,
              "",
              { force: "true" },
            );
          }
          this.dropWorktree(w.wt.path);
          return `Removed worktree ${w.wt.branch}`;
        },
      },
      {
        // As internal/command/commands_project_cleanup.go (the fetch is not modelled).
        cmd: {
          name: "project.worktree.cleanup",
          title: "Clean Up Merged Worktrees",
          category: "Project",
          description: "Fetch, then remove the project's worktrees (or one) whose work is already in origin/<default>. Reports only what it removed. Branches are kept.",
          keybindings: [],
          args: [
            { name: "project", type: ArgType.STRING, required: true, description: "Project id, name, or a path inside it" },
            { name: "path", type: ArgType.PATH, required: false, description: "One worktree (default: every merged one)" },
          ],
          confirm: (ctx, args) => {
            const ref = args.project || ctx?.activeProjectId || "";
            const rm = this.cleanupWorktrees(ref, args.path ?? "", true).removed;
            const base = rm[0]?.status.baseRef ?? "origin/main";
            const r0 = rm[0];
            if (!r0) return `Fetch ${ref} and remove the worktrees Code Foundry made whose work is already in the default branch? Branches are kept.`;
            if (args.path || rm.length === 1) return `Remove the merged worktree ${r0.branch}? Its work is already in ${base}. The branch is kept.`;
            const label = (w: MockWorktree) => (removedKind(w) === 2 ? "squash-merged" : "merged");
            return `Remove ${String(rm.length)} merged worktrees? Their work is already in ${base}. Branches are kept.` + rm.map((w) => `\n- ${w.branch} (${label(w)})`).join("");
          },
        },
        when: (ctx) => Boolean(ctx?.activeProjectId && this.projects.get(ctx.activeProjectId)?.git !== false),
        run: (ctx, args) => {
          const res = this.cleanupWorktreesMsg(args.project || ctx?.activeProjectId || "", args.path ?? "", false);
          const names = res.removed.map((r) => r.worktree.branch);
          const message = names.length === 0 ? "No merged worktrees to remove" : `Removed ${String(names.length)} ${names.length === 1 ? "worktree" : "worktrees"}: ${names.join(", ")}`;
          return Promise.resolve({ message, resultJson: JSON.stringify({ projectId: res.projectId, removed: res.removed.map((r) => ({ worktree: { branch: r.worktree.branch, path: r.worktree.path }, reason: r.reason, kind: r.kind === 2 ? "CLEANUP_KIND_SQUASH_MERGED" : "CLEANUP_KIND_MERGED" })) }) });
        },
      },
      {
        cmd: { name: "ui.palette.open", noPalette: true, title: "Open Command Palette", category: "View", description: "Open the command palette in every connected window", keybindings: [], args: [{ name: "query", type: ArgType.STRING, required: false, description: "Text to pre-fill" }] },
        when: always,
        run: (_ctx, args) => `delivered=${String(this.emit({ intent: { case: "openPalette", value: { query: args.query ?? "" } } }))}`,
      },
      {
        cmd: {
          name: "ui.notify",
          noPalette: true,
          title: "Show Notification",
          category: "View",
          description: "Show a notification in every connected window.",
          keybindings: [],
          args: [
            { name: "title", type: ArgType.STRING, required: true, description: "Notification title" },
            { name: "body", type: ArgType.STRING, required: false, description: "Notification body" },
            { name: "level", type: ArgType.ENUM, required: false, description: "Severity", enumValues: ["success", "info", "warning", "error"], defaultValue: "info" },
          ],
        },
        when: always,
        run: (_ctx, args) => {
          const levels: Record<string, UiIntent_Notify_Level> = { success: UiIntent_Notify_Level.SUCCESS, info: UiIntent_Notify_Level.INFO, warning: UiIntent_Notify_Level.WARNING, error: UiIntent_Notify_Level.ERROR };
          const level = levels[args.level ?? "info"] ?? UiIntent_Notify_Level.INFO;
          this.intents.publish({ intent: { case: "notify", value: { level, title: args.title ?? "", body: args.body ?? "" } } });
          return "";
        },
      },
      {
        cmd: { name: "daemon.status", noPalette: true, title: "Daemon Status", category: "Daemon", description: "Show pid and uptime", keybindings: [], args: [] },
        when: always,
        run: () => `mock daemon pid ${String(process.pid)}, up ${String(Math.round((Date.now() - this.startedAt) / 1000))}s`,
      },
      ...this.gitops.entries((path) => {
        for (const project of this.projects.values()) {
          const wt = project.worktrees.find((w) => w.path === path);
          if (wt) return { projectId: project.id, path: wt.path, branch: wt.branch, githubSlug: project.githubSlug, hasRemote: project.remotes.length > 0 };
        }
        return null;
      }, (id, url) => this.linkCallerPR(id, url)),
      ...this.gh.prDetails.commands(),
      ...this.prThreadCommands(),
      prTaskCommand({
        pullRequest: (slug, n, refresh) => prDetailCall(() => this.gh.prDetails.get(slug, n, refresh)).pullRequest,
        projects: () => [...this.projects.values()],
        addClone: (owner, name, path) => this.addClone(owner, name, path),
        addWorktree: (project, branch, head) => {
          const p = this.projects.get(project.id);
          if (!p) throw new CommandError("notfound", `project ${project.id} not found`);
          const w: MockWorktree = { path: `${HOME}/.code-foundry/worktrees/${p.githubSlug}/${branch.replace(/\//g, "-")}`, branch, head, isMain: false, status: clean({ upstream: `origin/${branch}`, baseRef: "" }) };
          p.worktrees.push(w);
          this.projectEvents.publish({ event: { case: "worktreeUpdated", value: this.worktreeMsg(p.id, w) } });
          return w;
        },
        thread: (id) => this.threads.get(id),
        addNote: (id, text) => {
          this.logs.addNote(id, text);
        },
        threadIds: () => [...this.threads.keys()],
        startThread: (projectId, path, model, effort, text) => this.createThread(projectId, path, model, effort, { firstMessage: { text, attachments: [], composerText: "" } }),
        send: (id, text) => Number(this.logs.send(id, text, []).ordinal ?? 0n),
        focusThread: (id) => this.focusThread(id),
        defaults: () => this.threadDefaults(),
        failNext: this.gh.prDetails.failNext,
        delayMs: () => this.gh.prDetails.threadDelayMs,
      }),
      ...projectCommands(this),
      ...renameCommands(this),
      ...includeCommands(this),
      ...layoutCommands({
        layout: this.layout,
        hasThread: (id) => this.threads.has(id),
        sidebarThreads: () => [...this.threads.values()].filter((t) => (!t.createdBy || !this.threads.has(t.createdBy)) && t.archivedAt === null).map((t) => t.id),
        isArchived: (id) => (this.threads.get(id)?.archivedAt ?? null) !== null,
        isSnoozed: (id) => {
          const t = this.threads.get(id);
          return !!t && (t.snoozedUntil !== null || t.savedAt !== null);
        },
        isChild: (id) => {
          const by = this.threads.get(id)?.createdBy ?? "";
          return by !== "" && this.threads.has(by);
        },
        createdUnder: (id, from) => {
          const seen = new Set<string>();
          for (let by = this.threads.get(id)?.createdBy ?? ""; by !== "" && !seen.has(by); by = this.threads.get(by)?.createdBy ?? "") {
            if (by === from) return true;
            seen.add(by);
          }
          return false;
        },
        archiveThread: (id) => {
          this.archiveThread(id, true);
        },
        threadCheckout: (id) => {
          const t = this.threads.get(id);
          return { projectId: t?.projectId ?? "", worktreePath: t?.worktreePath ?? "" };
        },
        threadInfoDefault: () => this.settings.value("layout.thread_info") !== "false",
      }),
      ...terminalShellCommands({
        layout: this.layout,
        ensureQuick: (thread) => this.ensureQuick(thread).id,
        reset: (id) => this.resetShell(id).id,
        rerun: (id, command) => this.rerun(id, command),
      }),
      {
        // internal/command view.settings: --page (unchecked here), --setting at its row on its page.
        cmd: {
          name: "view.settings",
          title: "Settings",
          category: "View",
          description: "Show the settings page in every app window; --page opens it on one page, --setting at one setting's row.",
          keybindings: ["cmd+,"],
          args: [
            { name: "page", type: ArgType.STRING, required: false, description: "The page to open it on" },
            { name: "setting", type: ArgType.STRING, required: false, description: "A setting's key: open its page with its row in view and focused" },
          ],
        },
        when: always,
        run: (_c, a) => {
          if (a.setting) {
            const field = this.settings.fields().find((f) => f.key === a.setting);
            if (!field) throw new ConnectError(`view.settings: invalid argument: no setting "${a.setting}"`, Code.InvalidArgument);
            return `delivered=${String(this.emit({ intent: { case: "showView", value: { name: `settings.${field.page}`, params: { setting: a.setting } } } }))}`;
          }
          return `delivered=${String(this.emit({ intent: { case: "showView", value: { name: a.page ? `settings.${a.page}` : "settings" } } }))}`;
        },
      },
      {
        cmd: { name: "view.usage", title: "Usage", category: "View", description: "Show the Usage page: token usage and its cost per day and per model over every thread.", keybindings: [], args: [] },
        when: always,
        run: () => `delivered=${String(this.emit({ intent: { case: "showView", value: { name: "usage" } } }))}`,
      },
      {
        cmd: { name: "view.help", title: "Keyboard Shortcuts and Help", category: "View", description: "Show keybindings and how the app works", keybindings: ["cmd+/"], args: [] },
        when: always,
        run: () => `delivered=${String(this.emit({ intent: { case: "showView", value: { name: "help" } } }))}`,
      },
      {
        cmd: { name: "view.thread-info", title: "Toggle Thread Info", category: "View", description: "Show or hide the thread info card beside a thread's conversation: its checkout, branch and pull requests, git state, shells, related threads and agents, MCP servers, context and usage.", keybindings: ["cmd+shift+i"], args: [] },
        when: always,
        run: () => `delivered=${String(this.emit({ intent: { case: "showView", value: { name: "thread-info" } } }))}`,
      },
      {
        // internal/command pane.fullscreen: window state, a ShowView the shell window presents.
        cmd: { name: "pane.fullscreen", title: "Toggle Full Screen Pane", category: "View", description: "Show one pane over the whole pane area of the window, the top bar and the sidebar staying, or every pane again. Window state: the stored layout does not change. Default: the focused pane, toggled.", keybindings: ["cmd+shift+enter"], args: [] },
        when: always,
        run: (_ctx, args) => {
          const mode = args.off === "true" ? "off" : args.on === "true" ? "on" : "toggle";
          const params: Record<string, string> = args.pane ? { mode, pane: args.pane } : { mode };
          return `delivered=${String(this.emit({ intent: { case: "showView", value: { name: "pane.fullscreen", params } } }))}`;
        },
      },
      {
        // internal/command canFindFiles: a thread view with a project or workspace; the CLI always.
        cmd: { name: "file.find", title: "Go to File…", category: "View", description: "Find a file in the thread's checkouts by name and open it as a tab beside the thread (⌘⏎ puts it in the prompt as an @ file instead).", keybindings: ["cmd+p"], args: [] },
        when: (ctx) => !ctx?.activeView || (ctx.activeView === "thread" && Boolean(ctx.activeThreadId) && Boolean(ctx.activeProjectId || ctx.activeWorkspaceId)),
        run: () => `delivered=${String(this.emit({ intent: { case: "showView", value: { name: "file.find" } } }))}`,
      },
      {
        // internal/command file.find.text: file.find's availability (canFindFiles).
        cmd: { name: "file.find.text", title: "Search in Files…", category: "View", description: "Search the text of the thread's checkouts' files and open a match as a tab beside the thread at its line (⌘⏎ puts the file and line in the prompt as an @ file instead).", keybindings: ["cmd+shift+p"], args: [] },
        when: (ctx) => !ctx?.activeView || (ctx.activeView === "thread" && Boolean(ctx.activeThreadId) && Boolean(ctx.activeProjectId || ctx.activeWorkspaceId)),
        run: () => `delivered=${String(this.emit({ intent: { case: "showView", value: { name: "file.find.text" } } }))}`,
      },
      {
        // internal/command file.save: listed for the chord; the window presents it, and anything that invokes it is refused.
        cmd: { name: "file.save", title: "Save File", category: "View", description: "Save the file being edited in the focused File tab. Only from the window: refused from the CLI.", keybindings: ["cmd+s"], args: [] },
        when: always,
        run: () => {
          throw new ConnectError("file.save: unavailable: only the user can save a draft, from the window", Code.FailedPrecondition);
        },
      },
      {
        // internal/command search.open: from anywhere.
        cmd: { name: "search.open", title: "Search Threads", category: "View", description: "Find threads by name and messages across every thread (archived ones too), with a preview; Enter opens the message in its thread with the find bar on the match.", keybindings: ["cmd+shift+f"], args: [{ name: "id", type: ArgType.STRING, required: false, description: "An agent search to open on (q-…; search.recent lists them)" }] },
        when: always,
        run: (_c, a) => `delivered=${String(this.emit({ intent: { case: "showView", value: { name: "search.open", params: a.id ? { id: a.id } : {} } } }))}`,
      },
      {
        // internal/command thread.goto: from anywhere, no chord.
        cmd: {
          name: "thread.goto",
          title: "Go to Thread",
          category: "View",
          description: "Jump to a thread by name, project or linked pull request number: every thread that is not archived, the current space's first, snoozed ones last.",
          keybindings: [],
          args: [],
        },
        when: always,
        run: () => `delivered=${String(this.emit({ intent: { case: "showView", value: { name: "thread.goto" } } }))}`,
      },
      {
        // internal/command pr.goto: from anywhere, no chord.
        cmd: {
          name: "pr.goto",
          title: "Go to Pull Request",
          category: "View",
          description: "Jump to a pull request by number or title: every pull request the app knows, in every repository, open ones first.",
          keybindings: [],
          args: [],
        },
        when: always,
        run: () => `delivered=${String(this.emit({ intent: { case: "showView", value: { name: "pr.goto" } } }))}`,
      },
      // internal/command canFindInThread: a thread view; the CLI always.
      ...(
        [
          ["thread.find", "Find in Thread", "Find text in the thread's conversation: your messages, Claude's text and answered questions (case-sensitive once the query has a capital letter).", "cmd+f"],
          ["thread.find.next", "Find Next", "Go to the next match of the thread's find bar (opens the bar when it is closed).", "cmd+g"],
          ["thread.find.previous", "Find Previous", "Go to the previous match of the thread's find bar (opens the bar when it is closed).", "cmd+shift+g"],
        ] as const
      ).map(([name, title, description, chord]) => ({
        cmd: { name, title, category: "View", description, keybindings: [chord], args: [] },
        when: (ctx: UiContext | undefined) => !ctx?.activeView || (ctx.activeView === "thread" && Boolean(ctx.activeThreadId)),
        run: () => `delivered=${String(this.emit({ intent: { case: "showView", value: { name } } }))}`,
      })),
      // internal/command canFindInTerminal: a terminal with the keyboard; the CLI always.
      ...(
        [
          ["terminal.find", "Find in Terminal", "Find text in the terminal's scrollback, or only its screen under a full-screen program like vim (case-sensitive once the query has a capital letter).", "cmd+f"],
          ["terminal.find.next", "Find Next in Terminal", "Go to the next match of the terminal's find bar (opens the bar when it is closed).", "cmd+g"],
          ["terminal.find.previous", "Find Previous in Terminal", "Go to the previous match of the terminal's find bar (opens the bar when it is closed).", "cmd+shift+g"],
        ] as const
      ).map(([name, title, description, chord]) => ({
        cmd: { name, title, category: "View", description, keybindings: [chord], args: [] },
        when: (ctx: UiContext | undefined) => !ctx?.activeView || Boolean(ctx.activeTerminalId),
        run: () => `delivered=${String(this.emit({ intent: { case: "showView", value: { name } } }))}`,
      })),
      // internal/command canSearchFile: a thread view (the GUI's palette further asks for a File tab that can search); the CLI always.
      ...(
        [
          ["file.search", "Find in File", "Find in the File tab. Searches the file a File tab shows, viewed or edited, or a markdown file as rendered; case-sensitive once the query has a capital letter.", "cmd+f"],
          ["file.search.next", "Find Next in File", "Next match in the File tab. Opens the File tab's find bar when it is closed.", "cmd+g"],
          ["file.search.previous", "Find Previous in File", "Previous match in the File tab. Opens the File tab's find bar when it is closed.", "cmd+shift+g"],
        ] as const
      ).map(([name, title, description, chord]) => ({
        cmd: { name, title, category: "View", description, keybindings: [chord], args: [] },
        when: (ctx: UiContext | undefined) => !ctx?.activeView || (ctx.activeView === "thread" && Boolean(ctx.activeThreadId)),
        run: () => `delivered=${String(this.emit({ intent: { case: "showView", value: { name } } }))}`,
      })),
      {
        cmd: { name: "view.back", title: "Back", category: "View", description: "Go back to what was focused before: a tab, a pane, a space.", keybindings: ["cmd+["], args: [] },
        when: always,
        run: () => `delivered=${String(this.emit({ intent: { case: "showView", value: { name: "back" } } }))}`,
      },
      {
        cmd: { name: "view.forward", title: "Forward", category: "View", description: "Go forward again to what was focused before going back.", keybindings: ["cmd+]"], args: [] },
        when: always,
        run: () => `delivered=${String(this.emit({ intent: { case: "showView", value: { name: "forward" } } }))}`,
      },
      {
        cmd: { name: "thread.previous", title: "Previous Thread", category: "View", description: "Select the thread above the current one in the sidebar.", keybindings: [], args: [] },
        when: always,
        run: () => `delivered=${String(this.emit({ intent: { case: "showView", value: { name: "thread.previous" } } }))}`,
      },
      {
        cmd: { name: "thread.needs.next", title: "Next Thread Needing You", category: "View", description: "Open the Needs you popup of the next thread waiting on you: a question, a permission or a plan to approve.", keybindings: ["cmd+shift+n"], args: [] },
        when: always,
        run: () => `delivered=${String(this.emit({ intent: { case: "showView", value: { name: "needs.next" } } }))}`,
      },
      {
        cmd: {
          name: "thread.finished.next",
          title: "Next Finished Thread",
          category: "View",
          description: "Open the thread that finished most recently and you have not seen, in any space: its space is shown and its tab focused.",
          keybindings: ["cmd+shift+b"],
          args: [],
        },
        when: always,
        run: () => `delivered=${String(this.emit({ intent: { case: "showView", value: { name: "finished.next" } } }))}`,
      },
      {
        cmd: { name: "thread.next", title: "Next Thread", category: "View", description: "Select the thread below the current one in the sidebar.", keybindings: [], args: [] },
        when: always,
        run: () => `delivered=${String(this.emit({ intent: { case: "showView", value: { name: "thread.next" } } }))}`,
      },
      {
        cmd: {
          name: "composer.history",
          title: "Previous Prompts",
          category: "View",
          description: "Show the prompts you sent, to put one back in the composer: above the focused composer, else in the command palette.",
          keybindings: [],
          args: [],
        },
        when: always,
        run: () => `delivered=${String(this.emit({ intent: { case: "showView", value: { name: "composer.history" } } }))}`,
      },
      {
        cmd: { name: "settings.reveal", title: "Open Settings File in Finder", category: "Settings", description: "Show the settings file in Finder", keybindings: [], args: [] },
        when: always,
        run: () => "revealed settings.toml",
      },
      {
        cmd: { name: "settings.path", noPalette: true, title: "Settings File Path", category: "Settings", description: "Print the settings file's path", keybindings: [], args: [] },
        when: always,
        run: () => this.settings.snapshot().path ?? "",
      },
      {
        cmd: {
          name: "settings.set",
          noPalette: true,
          title: "Change Setting",
          category: "Settings",
          description: "Set one setting. The value is validated against the setting's type and written to the settings file.",
          keybindings: [],
          args: [
            { name: "key", type: ArgType.STRING, required: true, positional: true, description: 'Setting key, e.g. "appearance.font_size"' },
            { name: "value", type: ArgType.STRING, required: true, positional: true, description: "New value" },
          ],
        },
        when: always,
        run: (_ctx, args) => {
          const key = args.key ?? "";
          const snap = this.settings.update({ [key]: args.value ?? "" });
          return `${key} = ${JSON.stringify(snap.values?.[key] ?? "")}`;
        },
      },
      {
        cmd: {
          name: "notifications.test",
          title: "Notifications: Play Alert Sound",
          category: "Settings",
          description: "Play the alert sound at the current volume.",
          keybindings: [],
          args: [{ name: "volume", type: ArgType.INT, required: false, description: "Volume in percent of the Mac's output volume, 0–100 (default: the notifications.sound_volume setting)" }],
        },
        when: always,
        // Like the daemon: the explicit volume, else the setting. The browser has no host to play it.
        run: (_ctx, args) => {
          const volume = Number(args.volume ?? this.settings.values()["notifications.sound_volume"] ?? 50);
          const n = this.emit({ intent: { case: "playAlertSound", value: { volume } } });
          return `alert sound at ${String(volume)}%: delivered=${String(n)}`;
        },
      },
      // Like internal/command/commands_theme.go.
      {
        cmd: { name: "theme.list", noPalette: true, title: "List Themes", category: "Settings", description: "Print every color theme by scheme, marking the dark and light themes in use.", keybindings: [], args: [] },
        when: always,
        run: () => {
          const v = this.settings.values();
          return (["dark", "light"] as const)
            .map(
              (s) =>
                `${s} themes:\n` +
                [...this.themes.choices(s).map((t) => ({ ...t, yours: true })), ...themesFor(s).map((t) => ({ id: t.id, name: t.name, yours: false }))]
                  .map((t) => `${t.id === v[`appearance.theme_${s}`] ? "*" : " "} ${t.id}  ${t.name}${t.yours ? "  [yours]" : ""}`)
                  .join("\n"),
            )
            .join("\n\n");
        },
      },
      ...(["dark", "light"] as const).map((scheme) => ({
        cmd: {
          name: `theme.set-${scheme}`,
          title: `Set ${scheme === "dark" ? "Dark" : "Light"} Theme`,
          category: "Settings",
          description: `Choose the theme used when the scheme is ${scheme}.`,
          keybindings: [],
          args: [{ name: "theme", type: ArgType.ENUM, required: true, description: `A ${scheme} theme id`, enumValues: [...this.themes.choices(scheme).map((t) => t.id), ...themesFor(scheme).map((t) => t.id)] }],
        },
        when: always,
        run: (_ctx: UiContext | undefined, args: Record<string, string>) => {
          this.settings.update({ [`appearance.theme_${scheme}`]: args.theme ?? "" });
          return `${scheme} theme = ${args.theme ?? ""}`;
        },
      })),
      // Like internal/command/commands_theme_pick.go: the Themes page, optionally on a slot.
      {
        cmd: {
          name: "theme.pick",
          title: "Choose Theme…",
          category: "Settings",
          description: "Open the Themes page: preview each theme in a gallery of the app's controls, then apply it to the dark or light slot.",
          keybindings: [],
          args: [{ name: "slot", type: ArgType.ENUM, required: false, description: "The slot to edit first (default: the one in use)", enumValues: ["dark", "light"] }],
        },
        when: always,
        run: (_ctx: UiContext | undefined, args: Record<string, string>) => {
          const name = args.slot ? `themes.${args.slot}` : "themes";
          return `delivered=${String(this.emit({ intent: { case: "showView", value: { name } } }))}`;
        },
      },
      // Like internal/command/commands_theme_ask.go: a no-project thread that makes the theme described.
      {
        cmd: {
          name: "theme.ask",
          title: "Ask the Model for a Theme…",
          category: "Settings",
          description: "Start a thread that makes the color theme you describe: the model saves and applies it, and the thread shows it as a card with Undo and Edit.",
          keybindings: [],
          args: [
            { name: "description", type: ArgType.STRING, required: false, positional: true, description: "The theme, in your words" },
            { name: "pair", type: ArgType.ENUM, required: false, description: "One of your themes: ask for its pair of the other scheme", enumValues: [...this.themes.choices("dark"), ...this.themes.choices("light")].map((t) => t.id) },
          ],
        },
        when: always,
        run: (_ctx: UiContext | undefined, args: Record<string, string>) => {
          // The first message is the user's words; the daemon puts the context (where they
          // asked, the slots, what to do) in the thread's system prompt, which the mock has not.
          let ask = (args.description ?? "").trim();
          if (args.pair) {
            const t = this.themes.userTheme(args.pair);
            if (!t) throw new CommandError("invalid", `argument "pair": ${JSON.stringify(args.pair)} is not one of your themes`);
            ask = `Make a ${t.scheme === "dark" ? "light" : "dark"} pair for my theme ${t.name}.\n\n${ask}`.trim();
          }
          if (!ask) throw new CommandError("invalid", 'argument "description": describe the theme (or give --pair)');
          return this.newHomeThread(undefined, { prompt: ask, permission: "auto" });
        },
      },
      // Like internal/command/commands_theme_edit.go: the Themes page editing one of the user's themes.
      {
        cmd: {
          name: "theme.edit",
          title: "Edit Theme…",
          category: "Settings",
          description: "Open one of your themes in the Themes page's editor. A curated theme is copied first (theme duplicate <id>).",
          keybindings: [],
          args: [{ name: "theme", type: ArgType.ENUM, required: true, description: "One of your themes' ids (theme list marks them)", enumValues: [...this.themes.choices("dark"), ...this.themes.choices("light")].map((t) => t.id) }],
        },
        when: always,
        run: (_ctx: UiContext | undefined, args: Record<string, string>) => {
          const id = args.theme ?? "";
          if (!this.themes.isUser(id)) throw new CommandError("invalid", `argument "theme": ${JSON.stringify(id)} is not one of your themes`);
          return `delivered=${String(this.emit({ intent: { case: "showView", value: { name: `themes.edit.${id}` } } }))}`;
        },
      },
      ...this.update.commands(),
      ...this.dictation.commands(),
      ...this.searches.commands(),
    ];
  }

  /** threads.default_model and threads.default_effort ("" when unset). */
  private threadDefaults(): { model: string; effort: string } {
    const v = this.settings.values();
    return { model: v["threads.default_model"] ?? "", effort: v["threads.default_effort"] ?? "" };
  }

  /**
   * The registry with settings applied: keybinding overrides, and the thread defaults on
   * every command that starts a thread (internal/daemon/settings.go registryOverrides).
   */
  /**
   * The registry as the daemon declares each command (asDaemonDeclares), before settings
   * apply. A name registered twice is the later entry's, so an area's file (mock/areas)
   * replaces what this file still has for it.
   */
  private declaredRegistry(): CommandEntry[] {
    const byName = new Map<string, CommandEntry>();
    for (const e of [...this.registry(), ...areaCommands(this)]) byName.set(e.cmd.name, { ...e, cmd: asDaemonDeclares(e.cmd) });
    return [...byName.values()];
  }

  private effectiveRegistry(): CommandEntry[] {
    const entries = this.declaredRegistry();
    const kb = this.settings.keybindings();
    const defaults: Record<string, string> = this.threadDefaults();
    const startsThread = new Set(["thread.new", "thread.new-like", "pr.ask", "pr.explain", "pr.fix.findings", "pr.task", "theme.ask"]);
    // threads.default_snooze: where cmd+shift+s (thread.snooze.default) puts a thread.
    const snooze = this.settings.values()["threads.default_snooze"] ?? "";
    return entries.map((e) => ({
      ...e,
      cmd: {
        ...e.cmd,
        keybindings: kb[e.cmd.name] ?? e.cmd.keybindings,
        args: e.cmd.args.map((a) => {
          let d = startsThread.has(e.cmd.name) && (a.name === "model" || a.name === "effort") ? defaults[a.name] : "";
          if (e.cmd.name === "thread.snooze.default" && a.name === "to") d = snooze;
          // Registry.effective: a default that does not parse for the arg is ignored, and a required arg has none.
          return d && !a.required && (a.type !== ArgType.ENUM || a.enumValues?.includes(d)) ? { ...a, defaultValue: d } : a;
        }),
      },
    }));
  }

  listCommands(ctx: UiContext | undefined, includeUnavailable: boolean): (Omit<CmdDef, "confirm" | "confirmIf"> & { available: boolean; requiresConfirmation: boolean })[] {
    return this.effectiveRegistry()
      .map(({ cmd: { confirm, confirmIf: _if, confirmLabel: _label, ...cmd }, when }) => ({ ...cmd, available: when(ctx), requiresConfirmation: daemonCommand(cmd.name)?.requiresConfirmation ?? confirm !== undefined }))
      .filter((c) => includeUnavailable || c.available)
      .sort(listOrder);
  }

  /**
   * What resolves an id arg (internal/command resolve.go): every id of a kind now, the ids a
   * suffix falls back to, and the kinds given by reference. A kind with no entry passes its
   * values through, as a registry without its lister does. Areas add theirs.
   */
  readonly ids: {
    listers: Partial<Record<IdKind, () => string[]>>;
    fallbacks: Partial<Record<IdKind, () => string[]>>;
    refs: Partial<Record<IdKind, (ref: string) => string>>;
  } = {
    listers: {
      thread: () => [...this.threads.keys()],
      terminal: () => [...this.terms.keys()],
    },
    fallbacks: {},
    refs: { project: (ref) => this.projectIdOfRef(ref) },
  };

  /**
   * projectRef, not strict (a ProjectID arg's RefResolver): a registered project by id, else
   * by name when unique, else the one whose deepest worktree holds an absolute path. Anything
   * else is returned as it is, for the command to report.
   */
  private projectIdOfRef(ref: string): string {
    if (this.projects.has(ref)) return ref;
    const named = [...this.projects.values()].filter((r) => r.name === ref);
    if (named.length === 1) return named[0]?.id ?? ref;
    if (named.length > 1) throw new CommandError("invalid", `${String(named.length)} projects are named ${ref}; pass an id (code-foundry project list)`);
    let path: string;
    try {
      path = expandPath(ref);
    } catch {
      return ref;
    }
    let best: { id: string; root: string } | undefined;
    for (const r of this.projects.values()) {
      for (const root of [r.path, ...r.worktrees.map((w) => w.path)]) {
        if ((path === root || path.startsWith(`${root}/`)) && root.length > (best?.root.length ?? -1)) best = { id: r.id, root };
      }
    }
    if (best) return best.id;
    throw new CommandError("invalid", `${ref} is not inside a registered project (code-foundry project list)`);
  }

  /**
   * Registry.Invoke (internal/command/registry.go), in its order: the name, the args'
   * syntax, id suffixes, availability (with the explicit context-bound args laid over the
   * caller's context), required args, the confirmation, and a page's question; then the
   * entry's run, which sees the effective context and the parsed args. `fromRpc` is a call
   * over CommandService.Invoke: only such a caller can be an untrusted one (a page, or one
   * that named neither an origin nor a view); the mock's own calls are the app's.
   */
  invoke(name: string, ctx: UiContext | undefined, raw: Record<string, string>, confirmed = false, fromRpc = false): string | Promise<InvokeOut> {
    const entry = this.effectiveRegistry().find((e) => e.cmd.name === name);
    this.invocations.push({
      name,
      context: ctx
        ? {
            activeTerminalId: ctx.activeTerminalId,
            activeThreadId: ctx.activeThreadId,
            activeProjectId: ctx.activeProjectId,
            activeWorktreePath: ctx.activeWorktreePath,
            activeView: ctx.activeView,
            activeWorkspaceId: ctx.activeWorkspaceId,
          }
        : null,
      args: raw,
      confirmed,
      at: new Date().toISOString(),
    });
    if (!entry) throw new CommandError("notfound", `unknown command ${goQuote(name)}`);
    const { cmd } = entry;
    const decl = declaredCommand(name);
    const parsed = parseArgs(name, cmd.args, decl, raw, ctx);
    const args = parsed.args;
    const eff = resolveIds(name, cmd.args, decl, args, parsed.eff, {
      list: (kind) => this.ids.listers[kind]?.(),
      fallback: (kind) => this.ids.fallbacks[kind]?.(),
      ref: (kind) => this.ids.refs[kind],
    });
    if (!entry.when(eff)) {
      // From a CLI the usual reason is no --id and no active thread: say so, not "unavailable".
      const missing = missingContextArg(name, cmd.args, decl, args);
      if (missing && !ctx?.activeView) throw missing;
      const why = cmd.whyUnavailable?.(eff) ?? "";
      throw new CommandError("unavailable", `${name}: not available in this context${why ? `: ${why}` : ""}`);
    }
    checkRequired(name, cmd.args, decl, args);
    const call: CallContext = { ...(eff ?? create(UiContextSchema)), callerThreadId: ctx?.activeThreadId ?? "" };
    const values = args.values;
    const isUntrusted = fromRpc && untrusted(ctx);
    const computed = new Set<string>(decl?.computed ?? []);
    if (decl?.confirm) {
      // Command.Confirm: the daemon's template, with what it computes when asked from the entry.
      if (!confirmed && (computed.has("confirmIf") && cmd.confirmIf ? cmd.confirmIf(call, values) : true)) {
        let message = renderConfirm(decl.confirm, cmd.args, args);
        if (computed.has("confirm")) message = cmd.confirm?.(call, values) || message;
        let label = decl.confirmLabel ?? "";
        if (computed.has("confirmLabel") && typeof cmd.confirmLabel === "function") label = cmd.confirmLabel(call, values) || label;
        const bind: Record<string, string> = {};
        if (decl.bindConfirm) bind[decl.bindConfirm] = computed.has("confirmBind") && cmd.confirmBind ? cmd.confirmBind(call, values, message) : confirmDigest(message);
        throw new ConfirmNeeded(name, cmd.title, isUntrusted ? pageConfirm(name, cmd.args, decl, args, message) : message, label, {}, decl.confirmTone ?? "", bind);
      }
    } else if (cmd.confirm && !confirmed && (cmd.confirmIf?.(call, values) ?? true)) {
      // No template: a plugin's command, or a question the daemon's own Run raises.
      const label = typeof cmd.confirmLabel === "function" ? cmd.confirmLabel(call, values) : cmd.confirmLabel;
      const message = cmd.confirm(call, values);
      throw new ConfirmNeeded(name, cmd.title, isUntrusted ? pageConfirm(name, cmd.args, decl, args, message) : message, label, {}, cmd.confirmTone ?? "");
    }
    if (!confirmed && isUntrusted && asksPage(cmd.readOnly ?? false, cmd.args, decl, args)) {
      throw new ConfirmNeeded(name, cmd.title, pageQuestion(name, cmd.args, decl, args, cmd.pageDetail?.(call, values) ?? ""), "Allow");
    }
    // shortIDHint: a NotFound after an id too short to be a suffix says so.
    const hinted = (err: unknown): unknown => {
      const hint = err instanceof CommandError && err.kind === "notfound" ? shortIdHint(cmd.args, decl, args) : "";
      return hint && err instanceof CommandError ? new CommandError("notfound", err.message + hint) : err;
    };
    try {
      const out = entry.run(call, values);
      return typeof out === "string"
        ? out
        : out.catch((err: unknown) => {
            throw hinted(err);
          });
    } catch (err) {
      throw hinted(err);
    }
  }
}
