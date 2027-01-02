/**
 * In-memory fake daemon state: projects, worktrees, threads (mock/thread.ts), shells with
 * scripted output, the command registry, and intent fan-out. Deterministic initial state; reset() restores it.
 */
import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError } from "@connectrpc/connect";
import { randomBytes } from "node:crypto";
import { heldCall, legible, MockRequests } from "./requests";
import { MockUndos } from "./undos";
import { followUndoLines, seedChanges } from "./undoLines";
import { undoPrincipal } from "./undoCaller";
import { recordThemeUndo, showThemeCard } from "./themeUndo";
import { threadNeeds } from "./needs";
import { operationResult } from "./pageResources";
import { workOf } from "./prGet";
import { detectContentType } from "./sniff";
import { ArgType, CallOrigin, UiContextSchema, type UiContext } from "../src/gen/codefoundry/v1/command_pb";
import { titleFor } from "./call";
import { DATA, daemonCommand, declaredCommand, RENAMED, type DeclaredCommand } from "./gen";
import { afterClick, dialogCaller, checkRequired, confirmDigest, expandPath, fromUser, goQuote, missingContextArg, unnamedConfirm, unnamedQuestion, parseArgs, renderConfirm, resolveIds, shortIdHint, unnamed, fromWindow, viewFile, internalRefusal, mayRunInternal, ownArgs, sealed, type Answer, type CallContext, type IdKind } from "./invoke";
import { areaCommands } from "./areas";
import { readCommands } from "./areas/data";
import { declaredSelection } from "./pageResults";
import { findTab, focusedThread } from "./layoutcore/model";
import { threadTotal } from "./threadReads";
import { listItems } from "./search";
// The user's own reads, for the commands that print them.
import "./pageOwnReads";
import { asDaemonDeclares, listOrder, verb, type CmdDef, type CommandEntry, type RowDef } from "./command";
import { ActionIcon, ActionRunMode } from "../src/gen/codefoundry/v1/action_pb";
import { EventSource, type EventSchema } from "../src/gen/codefoundry/v1/events_pb";
import type { ProjectEventSchema, ProjectSchema, WorktreeSchema } from "../src/gen/codefoundry/v1/project_pb";
import { LinkedPullRequestRole, type LinkedPullRequestSchema, PermissionMode, PlacementOutcome, ThreadKind, ThreadReportStatus, ThreadSetupPhase, ThreadSetupStepKind, ThreadSetupStepStatus, ThreadState, ThreadStatus, RemovedThreadSchema, type ThreadListEventSchema, ThreadSchema } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { PullRequestState, ReviewDecision } from "../src/gen/codefoundry/v1/gh_pb";
import { TerminalState, type AttachEventSchema, type TerminalEventSchema, type TerminalSchema } from "../src/gen/codefoundry/v1/terminal_pb";
import { UiIntent_Notify_Level, UiIntentSchema } from "../src/gen/codefoundry/v1/ui_pb";
import type { WorkspaceEventSchema, WorkspaceSchema } from "../src/gen/codefoundry/v1/workspace_pb";
import { MockGitOps, type GitOpsEventInit, type InvokeOut, type ThreadLinkOut } from "./gitops";
import { prDetailCall } from "./prDetail";
import { prTaskCommand, type PrTaskDeps } from "./prTask";
import { findAgentRun } from "./areas/conversation/agents";
import { sendMessage, sendNext } from "./areas/conversation/messages";
import { findWorkspace } from "./areas/projectWorkspaces";
import { deliverRestartWakes, firePlugin, pluginWakesGone, pullRequestChanged, runFinished, stopWakes, subscribe } from "./areas/conversation/subscriptions";
import { ListThreadItemsRequestSchema, ReplyMark } from "../src/gen/codefoundry/v1/thread_pb";
import { ThreadSubscriptionCondition, ThreadSubscriptionTarget } from "../src/gen/codefoundry/v1/thread_subscriptions_pb";
import { GhWorld, ghEvent } from "./github";
import { GITHUB_SOURCE, githubCardsFixture, planGitHubNotifications, type GhNotifyInput, type ReviewThread } from "./ghNotifications";
import type { MockFiles } from "./files";
import type { PageLinks } from "./pageLinks";
import { FileGrants } from "./fileGrants";
import { cloneExists } from "./clone";
import { folderExists, folderInfo, HOME, projectFolder } from "./filesystem";
import { Hub } from "./hub";
import { MockClients } from "./clients";
import { MissedCloses } from "./missedCloses";
import { SidebarOrders } from "./sidebarOrders";
import { MockWindowDialogs, type SaveDialogAnswer } from "./windowDialogs";
import { mayAsk, mayPick, openDialog, runFromDialog, type DialogAnswer } from "./appDialogs";
import { MockQuestions } from "./questions";
import { EventHub } from "./eventHub";
import { EmitResult } from "./emit";
import { contextWindow, MockSettings } from "./settings";
import { MockBackdrops } from "./backdrops";
import { themeSchemeNote, themeShowing } from "./themeSlots";
import { MockUpdater, type RestartCost } from "./update";
import { unsavedRow } from "./unsaved";
import { pageUsage, retire, retiredFixture, retiredUsage, sampleUsage, usageFields, type MockUsage } from "./usage";
import { provisionalName } from "./areas/provisionalName";
import { trimSpace } from "./goStrings";
import { pageRefused, readable, systemReal } from "./fsRules";
import { askerOf, type ChatAsker } from "./emberChatKept";
import { newBranchName, validRef } from "./areas/lifecycleBackend";
import { ENTER_ALT, prompt, RESET, topFrame } from "./screens";
import { tidyAfterMs, tidyCard, tidyPlan } from "./autoTidy";
import { AskedAgain, askedAgain, CommandError, passing } from "./errors";
import { cleanName, cleanRoot, dropMember, fallbackPrimary, isKeyword, memberRef, nameFree, noProject, noWorktree, notGitRepository, originPathOf, parseGitHubSlug, resolveProject, resolveWorkspace, systemFolder } from "./areas/projectRules";

/** threads.default_snooze's values (internal/command SnoozeDefaults). */
export const SNOOZE_DEFAULTS = ["1h", "3h", "tomorrow", "next-week", "save"] as const;
import { agentCounts, finishedRuns, listRuns, type AgentRunInit } from "./agents";
import { backgroundRun } from "./liveCount";
import type { ShellCall } from "./shells";
import { shownWaiting, wakeLimitShows, waitingOf, type StatusVal, type WaitWorld } from "./waiting";
import { deliverAnswer, passUpAnswerWake, wakeQueued } from "./wakeText";
import { isSetupStopped, SETUP_BRANCH, SETUP_PROMPT, setupDone, setupEnded, setupFailed, setupMessage, setupOnBranch, setupCancelled, setupPlanned, setupRetried, setupRowState, setupScript, setupStep, type PlannedStep, type RanStep, type SetupHold, type SetupMessage, type StepEdit } from "./setup";
import { HELLO_TERMINAL, HELLO_THREAD, MockPlugins } from "./pluginStore";
import { MockActions, type MockAction } from "./actions";
import { shellLine, type ShellStep } from "./shellLine";
import { MockLayout, panes as layoutPanes, type ThreadsOpenAs } from "./layout";
import { layoutCommands } from "./layoutVerbs";
import { DEFAULT_SHELL, folderOnDisk, openTerminalTab, shellLabels, shellOwner } from "./terminalCommands";
import { MockMemory } from "./memory";
import { MockNotifications } from "./notifications";
import { MockThemes } from "./userThemes";
import { MockSkills } from "./skills";
import { EMBER_THREAD, emberWorkers, MockEmber } from "./ember";
import { scriptDelivered } from "./emberChat";
import { EmberTaskState } from "../src/gen/codefoundry/v1/ember_pb";
import { MockEmberVersions } from "./emberVersions";
import { MockDictation } from "./dictation";
import { MockVocabulary } from "./dictationVocabulary";
import { MockSearches } from "./agentSearch";
import { LEAD as WORKER_LEAD, WORKERS, leadWorks, passedUp, scriptLead, scriptRound, scriptRunningStep, scriptStep, workerPlans, type WorkerCardState } from "./workerCard";
import { A as PEER_A, B as PEER_B, C as PEER_C, W as PEER_W, scriptReceiver, scriptSender, stepReceiver, stepSender, type PeerLinesState } from "./peerLines";
import { CRASH_STDERR, MOCK_ATTACHMENT, MOCK_ATTACHMENT_PNG, MockThreadLogs, oneLine, type SeedHistory, type ThreadState as ScriptedThreadState } from "./thread";
import { contextFields, recordCompaction, recordResult, type MockContext } from "./context";
import { layoutIdListers, resolveSpaceRef, type DiskRead } from "./areas/layout";
import { MockShots } from "./shots";
import { MockArtifacts } from "./artifacts";
import { linkArtifactTags } from "./artifactTags";
import { MockPages } from "./pages";
import { fetchOp, gitOpResult } from "./areas/projectGitOps";
import { branchLinksFor } from "./branchLinks";
import { createHints, type SetThread } from "./projectSets";
import type { ConsentParts } from "./pluginManifests";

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
 * A workspace (the daemon's workspace store): a saved set of projects, an optional root and
 * where new threads start. What its managed dir holds (the instructions file's name and the
 * skills) is set by the test controls, as a thread writing them would.
 */
/** What World.editWorkspace changes (workspace.edit's arguments); what is left out stays. */
export interface WorkspaceEdit {
  name?: string;
  remove: readonly string[];
  add: readonly string[];
  primary?: string;
  root?: string;
}

export interface MockWorkspace {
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
  /** Workspace.root_missing: the root folder is gone (POST /__mock/workspace/root-missing); workspace.edit --root clears it. */
  rootMissing?: boolean;
}

/** A project's error while its folder is not there (internal/store/project/nogit.go, errFolderGone). */
export const FOLDER_GONE = "its folder is not there: moved or deleted";

/** One checkout of a thread (worktree.list --thread): the path it records and what is checked out there now. */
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
  kind: "pr" | "plugin";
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
  { condition: "checks-done", label: "checks", waiting: (n) => `checks finish on ${n}`, ended: (n) => `Checks passed on ${n} (12 of 12)` },
  { condition: "review", label: "review", waiting: (n) => `${n} is reviewed`, ended: (n) => `${n} was reviewed (approved by teammate-kim)` },
  { condition: "merged", label: "merged", waiting: (n) => `${n} is merged`, ended: (n) => `${n} was merged` },
  { condition: "comment", label: "comment", waiting: (n) => `${n} gets a comment`, ended: (n) => `${n} got a new comment` },
  { condition: "head-pushed", label: "push", waiting: (n) => `${n} gets a push`, ended: (n) => `New commits were pushed to ${n}` },
  { condition: "closed", label: "closed", waiting: (n) => `${n} is closed`, ended: (n) => `${n} was closed` },
  { condition: "review-requested", label: "review request", waiting: (n) => `a review is requested on ${n}`, ended: (n) => `A review was requested on ${n}` },
];

/** A link's review mark (the daemon's LinkReview): the pull request's head at the latest hand-off ("" when unknown) and its time. */
export interface MockReview {
  headSha: string;
  at: Date;
}

/** A thread's link as LinkedPullRequest: a review link carries its role, head and time. */
export function linkedPullRequestMsg(l: { slug: string; number: number; url: string; linkedAt: Date; review?: MockReview }): MessageInitShape<typeof LinkedPullRequestSchema> {
  const base = { slug: l.slug, number: l.number, url: l.url, linkedAt: timestampFromDate(l.linkedAt) };
  return l.review ? { ...base, role: LinkedPullRequestRole.REVIEW, reviewHeadSha: l.review.headSha, reviewedAt: timestampFromDate(l.review.at) } : base;
}

export interface MockThread {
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
  /** A fork before its first status: the daemon sends no status_changed_at yet (Fork's record has none). */
  statusUnset?: boolean;
  /**
   * Thread.busy_tool: the top-level tool Claude is running now ("Bash make check"); ""
   * unless busy and not compacting (setStatus drops it), and never sent for a stopped
   * thread. POST /__mock/thread/status?…&busyTool=… sets it.
   */
  busyTool: string;
  /**
   * The projector's running tool (busytool.go busyCalls.line): the line of the latest started
   * top-level call in flight, "" for none; set once a tool call came and went in the thread's
   * own turns (MockThreadLogs.busyLine). A status change publishes busy_tool from it, as the
   * runner's readStatus does; a fixture that never ran a tool keeps its scripted busyTool.
   */
  runningTool?: string;
  /**
   * Thread.busy_under_pass_up: the status shows a worker's question it passed up
   * (passUpOverlay) and its own status under it is busy.
   */
  busyUnderPassUp?: boolean;
  /** Thread.AppAskShown: the status shows a request of the app's own over the thread's own (passUpOverlay). */
  appAskShown?: boolean;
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
   * "" when the user made it. POST /__mock/lineage.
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
   * thread's members.
   */
  projectIds: string[];
  /** Thread.branch: the branch a worktree-mode thread was created for (createdWorktree), a record; "" in checkout mode. */
  branch: string;
  /**
   * Thread.checkout_paths: the checkouts the thread records by project id (the primary's is
   * its cwd), whatever they have checked out now; a member not here is resolved like the
   * daemon's (checkoutsOf) and recorded once it exists.
   */
  checkoutPaths: Record<string, string>;
  /** The workspace the thread references; "" when none. */
  workspaceId: string;
  /** A queued thread.move target; "" when none (published, not "persisted"). */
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
  /** What a thread snoozed until an event waits on; savedAt is set too. Listed only while saved. */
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
  /** An effort change waiting for the turn to end (thread.edit --effort). */
  effortPending: boolean;
  /** Mock-only: a new thread's first message, sent once it connects (the daemon sends it after the handshake). */
  firstMessage: { text: string; attachments: string[]; composerText: string } | null;
  /** Mock-only: what runs once a started thread is up (a message that started it: its reply). */
  onReady: (() => void)[];
  /** Claude's pr-link records: one per URL, first-seen order (POST /__mock/link-pr). */
  /** via: the direct child a copy came through (the daemon's LinkChild); absent for the thread's own link. */
  /** branch: found on a branch the thread works on (the daemon's LinkBranch; mock/branchLinks.ts). */
  /** review: handed to the thread to review (pr.task review), the head and time of the latest hand-off; never on a copy. */
  linkedPullRequests: { slug: string; number: number; url: string; linkedAt: Date; via?: string; branch?: true; review?: MockReview }[];
  /** The URLs of pull requests taken off by hand (thread.pr.link --linked=false; Thread.PullRequestsOff): nothing but a link by hand or a review links them again. */
  pullRequestsOff?: string[];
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
  /** Mock-only: which start of the thread a handshake timer belongs to (World.handshakeLater). */
  startSeq?: number;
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
  /** Thread.naming: thread.rename --auto's call is in flight. Unset otherwise. */
  naming?: boolean;
  /**
   * Thread.transcript_missing (POST /__mock/thread/transcript):
   * stopped, and Claude Code deleted its transcript, so it cannot continue: a message and a
   * fork are refused with the daemon's words.
   */
  transcriptMissing: boolean;
  /** Thread.report_*: what thread.report filed last (POST /__mock/thread/facts sets one); none when unset. */
  report?: { status: ThreadReportStatus; summary: string; data: string; at: Date };
  /** Thread.budget_usd; 0 or unset for none. */
  budgetUsd?: number;
  /** Thread.plugin_env_stale and plugin_env_change (POST /__mock/thread/facts). */
  pluginEnvStale?: boolean;
  pluginEnvChange?: string;
  /** Thread.background_wake_pending (POST /__mock/thread/facts). */
  wakePending?: boolean;
  /** An unscripted background setup's run, which thread.restart runs again (World.runInBackground). */
  setupAgain?: () => Promise<void>;
  /** Bumped by a cancel: a background run that sees it changed stops where it waits. */
  setupRunId?: number;
  /** Thread.reseed_pending and seed_pending (a resident thread's fresh session). */
  reseedPending?: boolean;
  seedPending?: boolean;
  /** The prefix a reseed put before the new session's first message (Item.seed_prefix). */
  seedPrefix?: string;
  /** Thread.turn_started_at: when its latest turn started (setStatus stamps it on busy). */
  turnStartedAt?: Date;
}

/** The daemon's refusal of a thread whose transcript is gone (internal/store/thread/transcriptmissing.go). */
export const TRANSCRIPT_MISSING_MESSAGE =
  "Claude Code deleted this thread's transcript (its cleanupPeriodDays setting, 30 days by default), so the conversation cannot continue. This is a Claude Code setting, not a Code Foundry one.";

export type UiIntentInit = MessageInitShape<typeof UiIntentSchema>;

/** clock: a plugin's terminal printing the date every two seconds (the hello demo's Shell tab). */
type Kind = "top" | "shell" | "action" | "clock";

// The terminal label contract (internal/termlabel, proto Terminal.labels).
const LABEL_KIND = "kind";
const LABEL_THREAD = "thread";
const LABEL_WORKTREE = "worktree";
const KIND_SHELL = "shell";
const KIND_ACTION = "action";
const KIND_SETUP = "setup";

/** termlabel.IsPanel: a shell, an action run or a skill's setup (the terminals tabs show; what close and thread removal take). */
const KIND_COMMAND = "command";
const isPanel = (labels: Record<string, string>) => labels[LABEL_KIND] === KIND_SHELL || labels[LABEL_KIND] === KIND_ACTION || labels[LABEL_KIND] === KIND_SETUP || labels[LABEL_KIND] === KIND_COMMAND;

/** termsave.Shell: what a shell leaves for its fresh one after a restart. */
interface SavedShell {
  labels: Record<string, string>;
  cwd: string;
  foreground: string;
}

/** What the layout glue remembers of a thread between its changes. */
interface LayoutSeen {
  archived: boolean;
  snoozed: boolean;
  pinned: boolean;
  name: string;
}

/**
 * thread.snooze's time: `until` is RFC 3339 (what the GUI sends) or a duration from now
 * ("90s", "2m", "1h"; the CLI forms the tests need). It must be in the future, like the daemon's.
 */
export function snoozeUntil(until: string, now = Date.now()): Date {
  if (!until) throw new CommandError("invalid", "invalid until: give until (1h, tomorrow, …)");
  const d = /^(\d+)([smh])$/.exec(trimSpace(until));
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

/** "end" closes attached streams (after the process exits). */
type AttachItem = AttachEventInit | "end";

/** What project.remove's undo records of a project (its parts): the project, its actions and its places in the workspaces. */
export interface RemovedProject {
  project: MockProject;
  actions: MockAction[];
  places: { id: string; primary: boolean }[];
}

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

export interface MockWorktree {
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
  /** When the app made it and its HEAD right after (the daemon's made records; managed worktrees only). */
  createdAt?: Date;
  createdHead?: string;
}

export interface MockProject {
  id: string;
  path: string;
  name: string;
  defaultBranch: string;
  /** The owner/name of origin's GitHub repository (parseGitHubSlug of origin); "" when origin is not on github.com. */
  githubSlug: string;
  /** origin's URL ("" or absent: no origin); githubSlug and Project.origin_path are read from it. */
  origin?: string;
  /** git remotes; empty for a local-only repository (no fetch, pull, push or PRs). */
  remotes: string[];
  /** Local branches with no worktree (ListRefs lists them too). */
  branches?: string[];
  /** origin's branches deleted (git.branch.delete --remote): ListRefs leaves them out. */
  goneRemote?: string[];
  /**
   * false: a project without git (a plain folder). One synthetic main worktree with no
   * branch, head or status; no worktrees, refs, workspaces or git commands until
   * git.init. Absent means git.
   */
  git?: boolean;
  /** The project's own include patterns (project.edit --include-ignored; mock/includeIgnored.ts). */
  includeIgnored?: string[];
  worktrees: MockWorktree[];
  /** Project.registered_at: when it was added (the seeded ones a month before the mock started). */
  registeredAt?: Date;
  /** Its path came from project.locate, not from where it was added: that folder may still be there (a wrong pick is located again). */
  located?: boolean;
  /** Project.error: the last reconcile's failure ("" when it worked). */
  error?: string;
}

/** How long ago each seeded branch's newest commit was, in minutes (ListRefs orders branches by it); a branch not listed is newer than all. */
const BRANCH_AGE_MIN: Readonly<Record<string, number>> = { "feat/sidebar": 90, main: 180, "fix/resize": 1_440, "experiment/shaders": 14_400, "release/v0.3": 43_200 };

/** When the seeded projects were registered. */
const SEEDED_AT = new Date(Date.now() - 30 * 86_400_000);

/** Project.origin_path: origin's URL path without its host or credentials (the daemon's originPath). */
function originPath(r: MockProject): string {
  return originPathOf(r.origin ?? "");
}

/** A project's origin and what the daemon reads from it: the GitHub slug (parseGitHubSlug) and the origin remote. */
function withOrigin(url: string): Pick<MockProject, "origin" | "githubSlug"> {
  return { origin: url, githubSlug: parseGitHubSlug(url) };
}

/** A project without git refuses what needs git, like the daemon (FailedPrecondition). */
function requireGit(project: MockProject): void {
  if (project.git === false) throw notGitRepository(project.name);
}

export interface Invocation {
  name: string;
  context: Omit<UiContext, "$typeName" | "$unknown" | "origin"> | null;
  args: Record<string, string>;
  confirmed: boolean;
  yes?: boolean;
  at: string;
}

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
    /** ConfirmationRequired.detail: the text under the question (the message), "" for none. */
    readonly detail = "",
    /** ConfirmationRequired.consent: a plugin's consent in parts, when they word the message. */
    readonly consent?: ConsentParts,
  ) {
    super(message);
  }

  /** ConfirmError.Text: the question and the text under it, a line apart. */
  text(): string {
    return this.detail ? `${this.message}\n${this.detail}` : this.message;
  }
}

/** A verb's confirm: the question alone, or the question and the text under it (Command.DynamicConfirm). */
function questionOf(q: string | readonly [question: string, detail: string]): [string, string] {
  return typeof q === "string" ? [q, ""] : [q[0], q[1]];
}

/** Registry.sealQuestion: the question with what its answer carries back sealed. */
function sealQuestion(q: ConfirmNeeded, declared: DeclaredCommand | undefined): ConfirmNeeded {
  const bind = Object.fromEntries(Object.entries(q.bind).map(([arg, v]) => [arg, declared?.args?.[arg]?.internal === "question" ? sealed(q.command, arg, v) : v]));
  return new ConfirmNeeded(q.command, q.title, q.message, q.confirmLabel, q.args, q.tone, bind, q.declined, q.detail, q.consent);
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

/** The terminal store's largest size in either dimension (maxDimension). */
const MAX_DIMENSION = 4096;
/** thread.move: how long the move takes (placing, naming, set_cwd), and the title "the utility model" gives it. */
const MOVE_MS = 600;
/** What a cancelled background setup run throws where it waits (World.cancelSetup). */
const SETUP_HALTED = new Error("setup cancelled");
/**
 * A new Claude's handshake (ms): the daemon is CONNECTED a few ms after spawn's commit
 * (POST /__mock/thread-new?start= asks for a slower one).
 */
const START_MS = 3;
/** A thread.new's setup without a worktree to make, before Claude starts (ms; POST /__mock/thread-new?setup=). */
const SETUP_MS = 5;
/** A thread.new's worktrees: a fetch and an add take tens of ms each on the daemon (ms; POST /__mock/thread-new?delay=). */
const WORKTREE_MS = 100;
/** The runner's StatusDebounce: a status change is published this long after it (ms). */
const STATUS_DEBOUNCE_MS = 100;
/** The runner's first tick (Options.Tick) plus the debounce: a start not answered by then reads Unknown "starting" (ms). */
const FIRST_TICK_MS = 1000 + STATUS_DEBOUNCE_MS;
const MOVED_NAME = "Fix the login redirect";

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

/** project.FreshFor: how long cleanup keeps a worktree the app made while its HEAD is still the commit it was made at. */
const FRESH_FOR_MS = 10 * 60_000;

/** The daemon's justMade: made less than FreshFor before now and HEAD has not moved since (or the head it was made at is unknown). */
function justMade(w: MockWorktree, now: number): boolean {
  return w.createdAt !== undefined && now - w.createdAt.getTime() < FRESH_FOR_MS && (!w.createdHead || w.head === w.createdHead);
}

/** project.CleanupKind: 0 other, 1 merged, 2 squash-merged, 3 no commits. */
type CleanupKind = 0 | 1 | 2 | 3;

/**
 * The daemon's cleanupJudge (store/project/cleanup.go): whether cleanup may remove w at now
 * without losing work, why (or why not), and the kind of a removable verdict. `abandoned`
 * lifts the FreshFor rule (every thread that worked in w is archived or removed).
 */
export function cleanupJudge(w: MockWorktree, now = Date.now(), abandoned = false): { removable: boolean; reason: string; kind: CleanupKind } {
  const st = w.status;
  const keep = (reason: string) => ({ removable: false, reason, kind: 0 as const });
  if (w.isMain) return keep("main worktree");
  if (!managed(w)) return keep("not a Code Foundry worktree");
  if (w.detached || !w.branch) return keep("detached HEAD");
  if (st.error) return keep(`git status failed: ${st.error}`);
  if (st.operation) return keep(`${st.operation} in progress`);
  if (st.dirty || st.staged + st.modified + st.untracked + (st.conflicted ?? 0) > 0) return keep("uncommitted changes");
  if (!st.baseRef) return keep("no remote default branch to compare with");
  const ahead = st.baseAhead ?? 0;
  const fresh = justMade(w, now);
  if (fresh && !abandoned) return keep(`no commits yet, made less than ${String(FRESH_FOR_MS / 60_000)} minutes ago`);
  if (fresh && ahead === 0) return { removable: true, reason: "no commits since it was made; its threads are archived or removed", kind: 3 };
  if (ahead > 0 && w.baseMerged) return { removable: true, reason: `a rebased or squash-merged copy is in ${st.baseRef}`, kind: 2 };
  if (ahead > 0) return keep(`${String(ahead)} ${ahead === 1 ? "commit" : "commits"} not in ${st.baseRef}`);
  if (w.createdHead && w.head === w.createdHead) return { removable: true, reason: "no commits since it was made", kind: 3 };
  return { removable: true, reason: `branch is in ${st.baseRef}`, kind: 1 };
}

/** The daemon's project.CleanupVerdict removable (Worktree.merged_clean): cleanupJudge at now, not abandoned. */
export function mergedClean(w: MockWorktree): boolean {
  return cleanupJudge(w).removable;
}

function initialProjects(): MockProject[] {
  return [
    {
      id: "repo-cf",
      path: CF,
      name: "code-foundry",
      defaultBranch: "main",
      ...withOrigin("git@github.com:alexwaumann/code-foundry.git"),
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
      ...withOrigin("https://github.com/alexwaumann/ghostty-playground.git"),
      remotes: ["origin"],
      worktrees: [{ path: GP, branch: "main", head: "77aa55cc", isMain: true, status: clean({ staged: 1, dirty: true }) }],
    },
    {
      id: "repo-dot",
      path: `${HOME}/dotfiles`,
      name: "dotfiles",
      defaultBranch: "main",
      // A remote that is not GitHub: fetch/pull/push work, PRs do not; its origin names
      // alexwaumann/dotfiles on another host, so pr.task refuses to clone that one again.
      ...withOrigin("git@git.example.com:alexwaumann/dotfiles.git"),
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
      // git.init makes it a git repository on main with an empty first commit.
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
  const text = trimSpace(args.prompt ?? "");
  const attachments = (args.attachments ?? "").split("\n").filter(Boolean);
  return text || attachments.length > 0 ? { text, attachments, composerText: trimSpace(args["composer-prompt"] ?? "") } : null;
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

/** thread.AttachmentTypes: the accepted types and the extension each is stored with. */
const ATTACHMENT_TYPES: Record<string, string> = { "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp", "application/pdf": ".pdf" };

/** notification.post --toast's levels (commands_notification.go toastLevels). */
const TOAST_LEVELS: Record<string, UiIntent_Notify_Level> = {
  success: UiIntent_Notify_Level.SUCCESS, info: UiIntent_Notify_Level.INFO, warning: UiIntent_Notify_Level.WARNING, error: UiIntent_Notify_Level.ERROR,
};

export class World {
  /** When this daemon instance started, and its pid (a restart is a new instance: restartDaemon). */
  startedAt = Date.now();
  pid = process.pid;
  terms = new Map<string, MockTerm>();
  projects = new Map<string, MockProject>();
  threads = new Map<string, MockThread>();
  /**
   * The threads removed in the last day (the daemon's tombstones, internal/store/thread
   * tombstones.go): a lookup of one is NotFound with its RemovedThread.
   */
  removedThreads = new Map<string, MessageInitShape<typeof RemovedThreadSchema> & { removedAtMs: number; createdAt: Date; workspaceId: string; owner: string; worktreePath: string }>();
  /** The retired usage ledger: removed threads' buckets (the daemon's RetiredUsage). */
  retired: MockUsage[] = retiredFixture();
  workspaces = new Map<string, MockWorkspace>();
  /** EventService: every hub below tees into this one, so its order is publish order (mock/eventHub.ts). */
  readonly events = new EventHub();
  readonly termEvents = new Hub<TerminalEventInit>((v) => this.events.publish({ source: EventSource.TERMINAL, event: { event: { case: "terminal", value: v } } }));
  /** A checkout's files were read again (project.CheckoutChanged): its path. No client hears of it. */
  readonly checkoutReads = new Hub<string>();
  /** A terminal or a background run printed, at most ten times a second: the daemon's TextChanged and RunOutput. */
  readonly printed = new Hub<null>();
  private printing = false;
  readonly projectEvents = new Hub<ProjectEventInit>((v) => {
    this.events.publish({ source: EventSource.PROJECT, event: { event: { case: "project", value: v } } });
    // A repository that became tracked or untracked is announced (mock/github.ts).
    this.gh.projectsChanged();
    this.plugins.projectsChanged();
    this.scheduleBranchLinks();
    this.pokeGitHubCards();
  });
  readonly workspaceEvents = new Hub<WorkspaceEventInit>((v) => this.events.publish({ source: EventSource.WORKSPACE, event: { event: { case: "workspace", value: v } } }));
  /** Whom a thread list event concerns inside the mock (a wake subscription's target: areas/conversation/subscriptions.ts). */
  readonly threadWatchers = new Set<(v: ThreadListEventInit) => void>();
  readonly threadListEvents = new Hub<ThreadListEventInit>((v) => {
    this.events.publish({ source: EventSource.THREAD_LIST, event: { event: { case: "threadList", value: v } } });
    for (const f of this.threadWatchers) f(v);
    if (v.event?.case === "updated") this.scheduleBranchLinks();
    this.pokeGitHubCards();
    // The pages it owned have no owner now: the page source says so, as the daemon's (api/page_events.go).
    if (v.event?.case === "removedId") this.pages.publish({ removedThread: v.event.value });
    // A surface whose thread was archived or removed closes (internal/store/plugin surface_close.go).
    this.plugins.threadsChanged();
    // Its open WatchThread streams end with NotFound, as the daemon's (api/thread.go).
    if (v.event?.case === "removedId") this.logs.removed(v.event.value);
    if (v.event?.case === "removedId") this.artifacts.threadRemoved(v.event.value);
  });
  readonly intents = new Hub<UiIntentInit>((v) => this.events.publish({ source: EventSource.UI, event: { event: { case: "ui", value: v } } }));
  readonly gitopsEvents = new Hub<GitOpsEventInit>((v) => this.events.publish({ source: EventSource.GITOPS, event: { event: { case: "gitops", value: v } } }));
  /** Who owns each page file and which are trusted (mock/pages.ts); server.ts gives it the files. */
  readonly pages = new MockPages();
  /** The artifacts and who links them (mock/artifacts.ts). */
  readonly artifacts = new MockArtifacts({
    thread: (id) => {
      const t = this.threads.get(id);
      return t && { createdBy: t.createdBy, projectIds: this.projectIdsOf(t) };
    },
    resolve: (path) => this.files?.realOf(path) ?? path,
    kindAt: (path) => this.files?.kindAt(path),
    textOf: (path) => this.files?.textOf(path) ?? null,
    filesUnder: (dir) => this.files?.filesUnder(dir) ?? [],
    write: (path, text) => this.files?.write(path, text),
    remove: (path) => this.files?.removeTree(path),
    inTurn: (id) => this.threads.get(id)?.status === ThreadStatus.BUSY,
  });
  /** The shot broker (internal/shot): UiService.WatchShots' capturer draws plugin surface shots and page checks. */
  readonly shots = new MockShots();
  /** Threads' conversations (mock/thread.ts); the EventService thread source carries their pending requests. */
  readonly logs: MockThreadLogs = new MockThreadLogs(
    {
      worktreeOf: (id) => this.thread(id).worktreePath,
      // Late: the queue is made after the logs.
      requests: { shownOn: (thread, id) => this.requests.shownOn(thread, id), answer: (id, d) => this.requests.answer(id, d) },
      modelOf: (id) => this.thread(id).model,
      isConnected: (id) => this.thread(id).state === ThreadState.CONNECTED,
      heldBySetup: (id, m) => this.heldBySetup(id, m),
      start: (id, ready) => {
        this.startThread(id, ready);
      },
      setStatus: (id, status, reason, looked = false) => {
        const s = this.thread(id);
        // stream_status.go Status: the wake limit shows over a turn's end until the user's message or a look.
        if (this.wakeLimited.has(id) && wakeLimitShows(status, reason)) [status, reason] = [ThreadStatus.NEEDS_ATTENTION, "wake limit"];
        // A turn under way: Claude has written its transcript, which the daemon's runner
        // discovers as the thread's saved conversation (discoverTranscript).
        if (status === ThreadStatus.BUSY && !s.claudeSessionId && s.state === ThreadState.CONNECTED) s.claudeSessionId = `cl-${s.id}`;
        const pu = this.passUpOverlay.get(id);
        if (pu) {
          pu.raw = { status, reason };
          this.showPassUp(s, pu);
        } else this.setStatus(s, status, reason);
        if (!looked) s.lastActivityAt = new Date();
        this.publishThread(s);
      },
      passUp: (id, question, app) => {
        this.overlay(id, question, app);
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
      statusOf: (id) => this.passUpOverlay.get(id)?.raw.status ?? this.rawOf(this.thread(id)).status,
      attended: () => this.clients.presence().attended,
      unreadHeld: (id) => this.unreadHeld(id),
      viewOpened: (id) => {
        this.viewOpened(id);
      },
      reasonOf: (id) => this.passUpOverlay.get(id)?.raw.reason ?? this.rawOf(this.thread(id)).reason,
      refuseTranscriptMissing: (id) => {
        this.refuseTranscriptMissing(id);
      },
      takeSeedPrefix: (id) => {
        const s = this.thread(id);
        const prefix = s.seedPending ? (s.seedPrefix ?? "") : "";
        if (s.seedPending) {
          s.seedPending = false;
          s.seedPrefix = undefined;
          this.publishThread(s);
        }
        return prefix;
      },
      recordResult: (id, model) => {
        const s = this.thread(id);
        recordResult(s, model);
        this.publishThread(s);
      },
      turnReport: (id, startedMs, text) => {
        const s = this.thread(id);
        if (!s.createdBy) return;
        const r = s.report;
        if (r && r.status !== ThreadReportStatus.UNSPECIFIED && r.status !== ThreadReportStatus.FINISHED && r.at.getTime() >= startedMs) return;
        s.report = { status: ThreadReportStatus.FINISHED, summary: oneLine(text, 1000), data: "", at: new Date() };
        this.publishThread(s);
      },
      contextTokensOf: (id) => this.thread(id).contextTokens,
      isStarting: (id) => this.thread(id).state === ThreadState.STARTING,
      untilStarted: (id) => this.untilStarted(id),
      recordCompaction: (id, tokens) => {
        const s = this.thread(id);
        recordCompaction(s, tokens);
        this.publishThread(s);
      },
      themeCard: (id) => this.themes.cardOf(id),
      seedChanges: (id, many, at) => seedChanges(this, id, many, at),
      themeUndo: (id, theme, previous) => {
        const c = this.themes.changeOf(theme, previous);
        return c ? recordThemeUndo(this, id, c) : "";
      },
      setThemeSlot: (scheme, id) => {
        this.settings.update({ [`appearance.theme_${scheme}`]: id });
      },
      agentsChanged: (id) => {
        const s = this.threads.get(id);
        // A background launch's call is no tool running now once it launched (busyCalls).
        if (s?.runningTool !== undefined) this.noteTools(s);
        if (s) this.publishThread(s);
      },
      userMessageChanged: (id) => {
        if (id === EMBER_THREAD) this.ember.changed();
      },
      toolsChanged: (id) => {
        const s = this.threads.get(id);
        if (s && this.noteTools(s)) this.publishThread(s);
      },
      wakesChanged: (id) => {
        this.rewait(id);
      },
      clearWakeLimit: (id) => this.wakeLimited.delete(id),
      tellLead: (lead, worker, kind, r, decision, answers, message) => {
        const l = this.thread(lead);
        if (l.archivedAt) return;
        const who = { id: worker, name: this.threads.get(worker)?.name ?? r.passedUp?.fromName ?? "" };
        deliverAnswer(this, lead, passUpAnswerWake(this, lead, who, kind, r, decision, answers, message));
      },
      noteTurnMessage: (id, newTurn, timer) => {
        if (newTurn ? timer : timer || this.reminder.has(id)) this.reminder.add(id);
        else this.reminder.delete(id);
      },
      facts: (id) => {
        const s = this.threads.get(id);
        if (!s) return undefined;
        const phase = s.setup?.phase;
        const unfinished = phase !== undefined && phase !== ThreadSetupPhase.DONE;
        return {
          name: s.name,
          createdBy: s.createdBy,
          archived: s.archivedAt !== null,
          snoozed: s.snoozedUntil !== null || s.savedAt !== null,
          settingUp: phase === ThreadSetupPhase.RUNNING,
          setupBackground: s.setup?.background === true,
          setupUnfinished: unfinished,
          setupError: s.setup?.error ?? "",
          effort: s.effort,
        };
      },
      createdByChain: (id, by) => this.createdByChain(id, by),
      backToList: (id, rv) => {
        const s = this.threads.get(id);
        if (!s) return;
        if (s.archivedAt !== null && (rv.user || this.createdByChain(id, rv.by))) this.archiveThread(id, false);
        if (rv.user && (s.snoozedUntil !== null || s.savedAt !== null)) this.snoozeThread(id, null);
      },
      nameFromFirstMessage: (id, composer, text) => {
        const s = this.threads.get(id);
        if (!s || s.name || s.resident) return;
        const cut = provisionalName(composer, text);
        if (!cut) return;
        s.name = cut;
        s.autoNamed = false;
        s.nameProvisional = true;
        // The namer runs once the transcript has the message (runner.go startNaming).
        s.nameIn = 2;
        s.pendingName = `thread-${id}`;
        this.publishThread(s);
      },
      stagedSize: (path) => (path === MOCK_ATTACHMENT ? MOCK_ATTACHMENT_PNG.length : this.attachments.get(path)?.size),
    },
    (ev) => this.events.publish({ source: EventSource.THREAD, event: { event: { case: "thread", value: ev } } }),
  );
  /** The git operations store (mock/gitops.ts); its commands are mock/areas/projectGitOps.ts. */
  readonly gitops = new MockGitOps((e) => this.gitopsEvents.publish(e));
  readonly settings = new MockSettings(
    () => this.declaredRegistry().map((e) => e.cmd),
    (snap) => {
      this.convertLayoutOnModeChange();
      this.events.publish({ source: EventSource.SETTINGS, event: { event: { case: "settings", value: { event: { case: "snapshot", value: snap } } } } });
      // A card's undo says where the slots stand now (internal/daemon undo_follow.go).
      this.undos.recheck();
      // Like the daemon: a new cache TTL moves every expiry, so those threads are republished.
      for (const s of this.threads.values()) if (s.lastResultAt) this.publishThread(s);
      // And a new plugins.registries re-reads Browse (internal/daemon/plugin_registry.go).
      this.plugins.registry.settingsChanged();
      this.emberSettingsChanged();
      this.dictation.settingsChanged();
      // update.channel: the updater follows it (internal/daemon applyUpdateChannel).
      this.update.setChannel(this.settings.value("update.channel"));
      // A flipped github.dashboards_enabled is announced (mock/github.ts).
      this.gh.settingsChanged();
    },
  );
  /** Agent search and the search history (mock/agentSearch.ts; the search.* names). */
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
    setting: (key) => this.settings.value(key),
    emit: (name, params) => this.emitTo({ intent: { case: "showView", value: { name, params } } }),
  });
  readonly vocabulary = new MockVocabulary({
    enabled: () => this.settings.value("dictation.enabled") === "true",
    learns: () => this.settings.value("dictation.learn_corrections") === "true",
    emit: (name) => this.emitTo({ intent: { case: "showView", value: { name } } }),
    status: () => this.operationResult("dictation.status"),
    read: (resource) => this.operationResult(resource),
    undo: (c, command, label, back) => this.undos.record(undoPrincipal(c), command, label, back),
  });
  /**
   * Ember's status and task board (mock/ember.ts; EmberService). Enabled is ember.enabled;
   * turning it on adds the resident thread and the board's worker threads.
   */
  readonly emberVersions = new MockEmberVersions(this);
  readonly ember = new MockEmber({
    versions: this.emberVersions,
    items: () => this.logs.itemsOf(EMBER_THREAD),
    enabled: () => this.settings.value("ember.enabled") === "true",
    epochContextTokens: () => Number(this.settings.value("ember.epoch_context_tokens")),
    residentId: () => (this.threads.has(EMBER_THREAD) ? EMBER_THREAD : ""),
    thread: (id) => {
      const s = this.threads.get(id);
      return s && { name: s.name, state: s.state, status: s.status, statusReason: s.statusReason, createdAt: s.createdAt, lastActivityAt: s.lastActivityAt, archived: s.archivedAt !== null, saved: s.savedAt !== null, setup: s.setup ?? undefined, ...threadNeeds(s) };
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
  /** What threads asked the app to do and the user has to allow first (mock/requests.ts). */
  readonly requests: MockRequests = new MockRequests(this);
  /** What changes took, for undo.run (internal/store/undo). */
  readonly undos: MockUndos = new MockUndos((v) => this.events.publish({ source: EventSource.UNDO, event: { event: { case: "undo", value: v } } }));
  /** Actions and their runs (mock/actions.ts); terminal runs are kind=action terminals here. */
  readonly actions = new MockActions({
    printed: () => { this.textChanged(); },
    publish: (v) => {
      this.events.publish({ source: EventSource.ACTION, event: { event: { case: "action", value: v } } });
      // The daemon hands every run_finished to the thread store (ActionRunFinished).
      if (v.event?.case === "runFinished") runFinished(this, v.event.value.runId ?? "");
    },
    projects: () => [...this.projects.values()].map((r) => ({ id: r.id, name: r.name, worktrees: r.worktrees.map((w) => w.path) })),
    thread: (id) => {
      const s = this.threads.get(id);
      if (!s) return undefined;
      const checkouts: Record<string, string> = {};
      for (const c of this.checkoutsOf(s)) if (c.path && !c.missing) checkouts[c.projectId] = c.path;
      return { projectId: s.projectId, worktreePath: s.worktreePath, checkouts };
    },
    startTerminal: (argv, cwd, labels) => this.create(argv, cwd, labels, "action").id,
    openTerminalTab: (ctx, id, thread) => openTerminalTab(this, ctx, thread, id, ""),
    hangup: (id) => this.hangup(id),
    shellOwner: (ctx, cwd, here, missing) => shellOwner(this, ctx, cwd, here, missing),
    write: (id, text) => {
      const t = this.terms.get(id);
      if (t?.state === TerminalState.RUNNING) this.output(t, text);
    },
    exit: (id, code) => {
      if (this.terms.has(id)) this.kill(id, code);
    },
  });
  /** Plugins and their surfaces (mock/pluginStore.ts); the EventService plugin source. */
  readonly plugins = new MockPlugins({
    publish: (v) => this.events.publish({ source: EventSource.PLUGIN, event: { event: { case: "plugin", value: v } } }),
    userRan: (plugin) => { this.questions.userRan(plugin); },
    sendToThread: (id, text) => {
      if (!this.threads.has(id)) throw new CommandError("notfound", `no thread ${id}`);
      this.logs.send(id, text, []);
    },
    registries: () => this.settings.list("plugins.registries"),
    hostVersion: () => this.update.status.currentVersion,
    showView: (name) => this.emitTo({ intent: { case: "showView", value: { name } } }),
    openTab: (tab, focus, pane, by, keyboard?: boolean) => {
      const { result, rev } = this.layout.apply({ op: "open_surface", tab, focus, by, ...(pane ? { pane } : {}) }, "", { keep_focus: !focus }, keyboard === true);
      return { ...result, rev };
    },
    thread: (id) => {
      const t = this.threads.get(id);
      const pr = t?.linkedPullRequests[0];
      return t ? { id, archived: t.archivedAt !== null, projectId: t.projectId, worktreePath: t.worktreePath, workspaceId: t.workspaceId, ...(pr ? { pr: { slug: pr.slug, number: pr.number, url: pr.url } } : {}) } : undefined;
    },
    projectExists: (id) => this.projects.has(id),
    workspaceExists: (id) => this.workspaces.has(id),
    ownedThreads: (owner) => [...this.threads.values()].filter((t) => t.owner === owner).map((t) => t.id),
    archiveThread: (id) => {
      if (this.threads.get(id)?.archivedAt === null) this.archiveThread(id, true);
    },
    removeThread: (id) => {
      if (this.threads.has(id)) this.forgetThread(id);
    },
    threadTotal: () => threadTotal(this),
    // A plugin's folder as the mock disk has it: POST /__mock/fs/write of its plugin.json, /__mock/fs/remove of the folder or the file.
    pluginSource: (dir) => {
      const f = this.files;
      if (!f) return "seed";
      if (f.removed(dir)) return "gone";
      const text = f.textOf(`${dir}/plugin.json`);
      if (text !== null) return { text };
      return f.removed(`${dir}/plugin.json`) ? "nomanifest" : "seed";
    },
    fileOnDisk: (path) => (this.files?.textOf(path) ?? null) !== null,
    diskFiles: (dir) => {
      const f = this.files;
      if (!f) return {};
      const real = systemReal(f.realOf(dir));
      return Object.fromEntries(f.filesUnder(real).map((path) => [path.slice(real.length + 1), f.bytesAt(path) ?? new Uint8Array()]));
    },
    realOf: (path) => this.files?.realOf(path) ?? path,
    fileGrants: () => this.fileGrants,
    holdPage: (view) => this.pageLinks?.hold(view) ?? (() => undefined),
    tabOf: (id) => findTab(this.layout.state(), id)?.tab,
    checkout: (path) => {
      const all = [...this.projects.values()].flatMap((p) => p.worktrees.map((w) => ({ projectId: p.id, worktreePath: w.path })));
      return all.filter((w) => `${path}/`.startsWith(`${w.worktreePath}/`)).sort((a, b) => b.worktreePath.length - a.worktreePath.length)[0];
    },
    helloShell: () => {
      // owned.shell: the running Clock terminal, else a new one.
      const t =
        [...this.terms.values()].find((x) => x.labels[LABEL_KIND] === "plugin" && x.labels.plugin === "hello" && x.labels.title === "Clock" && x.state === TerminalState.RUNNING) ??
        this.create(["sh", "-c", "while true; do date; sleep 2; done"], `${HOME}/.code-foundry/plugin-data/hello`, { kind: "plugin", plugin: "hello", title: "Clock" }, "clock");
      // The emulator's plain text: no escapes, lines ending at \n.
      // oxlint-disable-next-line no-control-regex
      const text = t.history.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(\x07|\x1b\\)/g, "").replace(/\r\n/g, "\n").replace(/\r/g, "");
      return { id: t.id, text, rows: t.rows };
    },
    pluginTerminals: (name) => [...this.terms.values()].filter((t) => t.labels[LABEL_KIND] === "plugin" && t.labels.plugin === name).map((t) => t.id),
    closeTerminal: (id) => {
      this.kill(id);
      if (this.terms.get(id)?.state === TerminalState.EXITED) this.remove(id);
    },
    invoke: (name, args, ctx) => this.invoke(name, ctx, args, false, true),
    notes: {
      post: (p) => void this.notifications.post(p),
      pluginPost: (p) => this.notifications.pluginPost(p),
      withdrawActive: (source, key) => this.notifications.withdrawActive(source, key),
      keys: (source) => this.notifications.keys(source),
      retire: (source, key) => {
        this.notifications.retire(source, key);
      },
      withdrawAll: (source) => this.notifications.withdrawAll(source),
    },
    fireWake: (plugin, display, source, match, title, payload) => firePlugin(this, plugin, display, source, match, title, payload),
    endWakes: (plugin, display, why) => pluginWakesGone(this, plugin, display, null, why),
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
    thread: (id) => this.threads.get(id),
  });
  /** The bell's notifications (mock/notifications.ts); the EventService notification source. */
  readonly notifications = new MockNotifications({
    publish: (v) => this.events.publish({ source: EventSource.NOTIFICATION, event: { event: { case: "notification", value: v } } }),
    hasThread: (id) => this.threads.has(id),
    invoke: (name, args, ctx, answer) => this.invoke(name, ctx, args, answer, true),
    pluginState: (name, state, reason) => {
      this.plugins.setState(name, state, reason);
    },
    githubCards: (opts) => {
      this.githubCards(opts);
    },
    toast: (level, title, body, link, linkLabel) =>
      this.emitTo({ intent: { case: "notify", value: { level: TOAST_LEVELS[level] ?? UiIntent_Notify_Level.INFO, title, body, link, ...(linkLabel && { linkLabel }) } } }).windows,
    closeToast: (id) => this.emitTo({ intent: { case: "showView", value: { name: "notification.toast.close", params: { toast: id } } } }),
    onScreen: (id) => {
      // As the daemon's command.ThreadOnScreen.
      const st = this.layout.state();
      const sp = st.spaces.find((x) => x.id === st.current_space);
      return !!sp && layoutPanes(sp.root).some((p) => (p.tabs ?? []).some((t) => t.kind === "thread" && t.thread === id));
    },
  });
  /** The files that the user showed to the plugin's view of a File tab (mock/fileGrants.ts). */
  readonly fileGrants = new FileGrants({
    layout: () => this.layout.state(),
    view: () => this.settings.value("plugins.file_view"),
    drawnBy: (chosen, path) => this.plugins.drawnBy("file", chosen, path),
    builtIn: () => this.plugins.builtInKind("file"),
    release: (plugin) => this.plugins.releaseOf(plugin),
    realOf: (path) => this.files?.realOf(path) ?? path,
    isFile: (path) => this.files?.kindAt(path) === "file",
    exists: (path) => this.files?.kindAt(path) !== undefined,
  });
  /** The window shell's layout (mock/layout.ts); LayoutService and the EventService layout source. */
  readonly layout = new MockLayout({
    publish: (v) => {
      this.events.publish({ source: EventSource.LAYOUT, event: { event: { case: "layout", value: v } } });
      this.focusMoved();
    },
    applied: (op, result) => {
      this.endClosedTerminals(op, result);
      this.restoreShown(false);
    },
    smartSwap: () => this.settings.value("layout.smart_swap") !== "false",
    smartPlacement: () => this.settings.value("layout.smart_placement") !== "false",
    threadsOpenAs: () => this.threadsOpenAs(),
    // Manager.SetWindowVisible(clients.Visible): the newest report of a visible window is the viewport.
    visible: (id) => this.clients.visible(id),
    creators: () => {
      const out: Record<string, string> = {};
      for (const t of this.threads.values()) if (t.createdBy && this.threads.has(t.createdBy)) out[t.id] = t.createdBy;
      return out;
    },
  });
  /** The window's focused thread at the last layout commit (thread_focus.go): "" for none. */
  private focused = "";
  /**
   * Marks held against the view they were made in front of (unread.go unreadHold): the
   * thread's status change the mark made, so that any later change ends the hold.
   */
  private readonly unreadHolds = new Map<string, Date>();

  /** A layout commit (thread_focus.go startThreadFocus): a thread gaining the focus ends its mark's hold and is seen (unread.go FocusChanged). */
  private focusMoved(): void {
    const id = focusedThread(this.layout.state());
    if (id === this.focused) return;
    this.focused = id;
    if (!id || !this.threads.has(id)) return;
    this.unreadHolds.delete(id);
    this.logs.focused(id);
  }

  /** Whether thread `id`'s mark is held: no view opening sees it (unread.go unreadHold). */
  unreadHeld(id: string): boolean {
    const at = this.unreadHolds.get(id);
    return at !== undefined && this.threads.get(id)?.statusChangedAt === at;
  }

  /** A view of thread `id` opens (unread.go addViewer): a held mark ends unless it is the focused thread's own view. */
  viewOpened(id: string): void {
    if (this.focused !== id) this.unreadHolds.delete(id);
  }

  /**
   * thread.unread's mark is held against a view there now, or the focused thread's while
   * presence is attended, whose view's stream may not be up yet (unread.go showingLocked).
   */
  holdUnread(s: MockThread): void {
    if (this.logs.viewed(s.id) || (this.focused === s.id && this.clients.presence().attended)) this.unreadHolds.set(s.id, s.statusChangedAt);
    else this.unreadHolds.delete(s.id);
  }

  /** The setting layout.threads_open_as as the daemon reads it (unknown: tabs). */
  private threadsOpenAs(): ThreadsOpenAs {
    const v = this.settings.value("layout.threads_open_as");
    return v === "panes" || v === "single" ? v : "tabs";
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
    windows: () => this.clients.windows(),
    publish: (v) => {
      // Like the user theme store: the settings see the new themes (SetThemes) before the theme event.
      this.settings.refresh();
      this.events.publish({ source: EventSource.THEME, event: { event: { case: "theme", value: v } } });
      // A card's undo says where the themes stand now (internal/daemon undo_follow.go).
      this.undos.recheck();
    },
    slot: (scheme) => this.settings.values()[`appearance.theme_${scheme}`] ?? "",
    setSlot: (scheme, id) => this.settings.update({ [`appearance.theme_${scheme}`]: id }),
    slotNote: (scheme) => themeSchemeNote(this.settings.value("appearance.theme"), themeShowing(this.settings.value("appearance.theme")), scheme),
    card: (threadId, card, change) => {
      showThemeCard(this, threadId, card, change);
    },
    emit: (intent) => {
      this.emit(intent);
    },
  });
  /** The updater: publishes into the events hub as the update source. */
  readonly update = new MockUpdater(
    (v) => this.events.publish({ source: EventSource.UPDATE, event: { event: { case: "update", value: v } } }),
    () => this.restartCost(),
    () => {
      this.restartDaemon();
    },
    () => (this.files ? unsavedRow(this.files.unsaved.list()) : ""),
    () => this.files?.unsaved.list() ?? [],
  );

  /** The daemon's command.RestartCostOf over the threads (ActiveThread: archiveInterrupts). */
  private restartCost(): RestartCost {
    const c: RestartCost = { threads: 0, midTurn: 0, agents: 0, shells: 0, waking: 0 };
    for (const s of this.threads.values()) {
      if (this.interrupts(s).why === "") continue;
      c.threads++;
      const agents = s.state === ThreadState.CONNECTED ? agentCounts(this.logs.agentRunsOf(s.id)).backgroundAgentsRunning : 0;
      const shells = s.state === ThreadState.CONNECTED ? this.logs.shellsOf(s.id) : 0;
      c.agents += agents;
      c.shells += shells;
      if (midTurn(s) !== "") c.midTurn++;
      else if (agents + shells === 0 && this.threadMsg(s).backgroundWakePending) c.waking++;
    }
    return c;
  }
  /**
   * The GitHub notifications' glue (internal/daemon/github_notifications.go): the rules'
   * input from the GitHub world, the threads and the projects. A cold store (before its first
   * poll) has no fetch time, a signed-out one no viewer: then nothing is posted or withdrawn.
   */
  private ghNotifyInput(): GhNotifyInput {
    const d = this.gh.dashboard;
    // pickLinkedThreads: a thread not archived that links the pull request, its own link before
    // one copied from a child, then the newest link, then the id.
    const best = new Map<string, { id: string; child: boolean; at: number }>();
    // reviewThreads: the threads not archived with a review link, the latest hand-off first.
    const reviews = new Map<string, ReviewThread[]>();
    for (const th of this.threads.values()) {
      if (th.archivedAt) continue;
      for (const l of th.linkedPullRequests) {
        const k = `${l.slug.toLowerCase()}#${String(l.number)}`;
        if (l.review) {
          reviews.set(k, [...(reviews.get(k) ?? []), { id: th.id, headSha: l.review.headSha, at: l.review.at.getTime() }]);
          continue; // a review link is never Send to thread's target
        }
        const c = { id: th.id, child: l.via !== undefined, at: l.linkedAt.getTime() };
        const b = best.get(k);
        if (!b || (b.child !== c.child ? b.child : b.at !== c.at ? c.at > b.at : b.id > c.id)) best.set(k, c);
      }
    }
    const projects = new Map<string, string>();
    for (const p of this.projects.values()) {
      const slug = p.githubSlug.toLowerCase();
      if (slug !== "" && !projects.has(slug)) projects.set(slug, p.id);
    }
    return {
      off: this.settings.value("github.dashboards_enabled") === "false",
      viewer: this.gh.authenticated ? d.viewer.login : "",
      fetched: !this.gh.isCold && !!d.fetchedAt,
      disabled: false,
      ...this.gh.toldLists(),
      threads: new Map([...best].map(([k, v]) => [k, v.id])),
      reviews: new Map([...reviews].map(([k, list]) => [k, list.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))])),
      projects,
    };
  }

  /** startGitHubNotifications' debounce: a burst of changes is one evaluation 300 ms after the first. */
  private ghCardsTimer: ReturnType<typeof setTimeout> | undefined;
  private pokeGitHubCards(): void {
    if (this.ghCardsTimer) return;
    this.ghCardsTimer = setTimeout(() => {
      this.ghCardsTimer = undefined;
      this.reconcileGitHubCards();
    }, 300);
    this.ghCardsTimer.unref();
  }

  /**
   * githubNotifier.reconcile: withdraws the source's active cards whose condition is known to
   * be gone, then posts the plan's cards (one refused for the source's cap waits for room).
   */
  private reconcileGitHubCards(opts: { quiet?: boolean; seen?: boolean } = {}): void {
    const plan = planGitHubNotifications(this.ghNotifyInput());
    for (const key of this.notifications.keys(GITHUB_SOURCE)) if (plan.withdraw(key)) this.notifications.withdrawActive(GITHUB_SOURCE, key);
    for (const p of plan.posts) {
      try {
        this.notifications.postResult(p, opts);
      } catch {
        // ErrFull waits for room; a thread gone since the input is named or not next time.
      }
    }
  }

  /** The github control: the dashboard the rules post the four cards for, evaluated at once. */
  private githubCards(opts: { quiet: boolean; seen: boolean }): void {
    githubCardsFixture(this.gh);
    this.linkPullRequest("s-4", "alexwaumann/code-foundry", 145);
    // s-2 reviewed gp#14 at 14a (pr.task review); 14b was pushed since: its review card names s-2.
    this.linkPullRequestByHand("s-2", "alexwaumann/ghostty-playground#14", { headSha: "14a".padEnd(40, "0") });
    // #139's request left the list once since its card was dismissed (withdrawn), so it shows again.
    this.notifications.retire(GITHUB_SOURCE, "pr/alexwaumann/code-foundry#139/review-requested");
    clearTimeout(this.ghCardsTimer);
    this.ghCardsTimer = undefined;
    this.reconcileGitHubCards(opts);
    this.gh.dashboardChanged();
  }

  /** Phase 3a GitHub dashboards/activity and worktree details (mock/github.ts). */
  readonly gh = new GhWorld(
    (e) => {
      this.events.publish(ghEvent(e));
      if (e.event?.case === "dashboardUpdated" || e.event?.case === "branchPullRequestsUpdated") this.scheduleBranchLinks();
      if (e.event?.case === "dashboardUpdated" || e.event?.case === "viewerUpdated") this.pokeGitHubCards();
      // startWakePullRequests: every PullRequestChanged goes to the thread store's subscriptions.
      if (e.event?.case === "pullRequestChanged") pullRequestChanged(this, e.event.value);
    },
    (e) => this.projectEvents.publish(e),
    { setting: (key) => this.settings.value(key), projects: () => [...this.projects.values()], landed: (slug, headRef, baseRef) => { this.fetchAfterMerge(slug, headRef, baseRef); } },
  );
  /** EventService watchers that include UI intents (the hub subscribes the intents while there is one). */
  uiEventWatchers = 0;
  /**
   * The GUI clients holding an EventService.Watch stream, and the presence they make
   * (mock/clients.ts). When it becomes attended, every open thread view is seen.
   */
  readonly clients = new MockClients((from, to) => {
    if (to.attended && !from.attended) this.logs.attendedRose();
  });
  /** What a window missed while it was away: the closes of its dialogs (missedCloses.ts). */
  private readonly missedCloses = new MissedCloses<UiIntentInit>(this.clients, (intent) => {
    this.intents.publish(intent);
  });
  /** Each window's sidebar order, which thread.next goes by (internal/sidebar); one of a window that went is dropped at its next use. */
  readonly sidebarOrders = new SidebarOrders(() => this.clients.front());
  /** The save dialogs of file.write --save-as, in the window in front (internal/windowdialog). */
  readonly saveDialogs = new MockWindowDialogs<SaveDialogAnswer>(this.clients);
  /** The app's dialogs of actions that a call with ask waits for, in the window in front (appDialogs.ts). */
  readonly appDialogs = new MockWindowDialogs<DialogAnswer>(this.clients);
  /** The plugins' questions (dialog.show), one at a time in the window in front (questions.ts). */
  readonly questions = new MockQuestions(this.clients);
  /** ThreadService.StageAttachment uploads, by returned path. */
  attachments = new Map<string, { name: string; mimeType: string; size: number; pages: number }>();
  /** The bytes of files staged as bytes, which ReadAttachment serves back (one staged by path reads as the scripted PNG). */
  attachmentBytes = new Map<string, Uint8Array>();
  /** What composer.stage holds for each thread until a window takes it (composer.take): in memory, as the daemon's (internal/store/composer). */
  readonly composerHeld = new Map<string, { text: string; attachments: { path: string; name: string }[] }[]>();
  /** The setup state the next thread.new with background-setup stops in; "": it finishes at once (POST /__mock/thread-setup). */
  nextSetup = "";
  /** How long thread.new takes to create a worktree (ms). */
  worktreeDelayMs = WORKTREE_MS;
  /** How long a thread.new that makes no worktree sets up before Claude starts (ms). */
  setupDelayMs = SETUP_MS;
  /** How long Claude takes to answer the handshake once spawned (ms). */
  startDelayMs = START_MS;
  /** thread.move: how long placing and naming take (POST /__mock/thread/move-delay). */
  moveDelayMs = MOVE_MS;
  /** thread.move fails with this once it has placed and named, as a refused set_cwd (POST /__mock/thread/move-fail); null: it lands. */
  moveFail: string | null = null;
  /** terminal.new: how long it takes (ms), and whether its next run fails (the reason). POST /__mock/terminal/new. */
  terminalNewDelayMs = 0;
  terminalNewFail: string | null = null;
  /** Bumped by reset(), so a thread.new still sleeping from before a reset does nothing. */
  generation = 0;
  invocations: Invocation[] = [];
  /** The mock's disk (mock/files.ts), which server.ts sets: the files area reads and writes it. */
  files: MockFiles | null = null;
  /** Where each located project lives now, by id, removed ones too (project_moves, moved.go): adding that folder again gives the id back. */
  readonly movedTo = new Map<string, string>();
  pageLinks: PageLinks | null = null;
  /** A worktree's folder is gone (git worktree remove): its files, tree window and detail with it (server.ts). */
  onWorktreeRemoved: (path: string) => void = () => {};
  /** FilesystemService.ReadFile over the mock's disk (mock/server.ts sets it): what the item verbs read of a file, as the daemon's do. */
  readFile: ((baseDir: string, path: string) => DiskRead) | null = null;
  writes: { id: string; data: string }[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private seconds = 0;
  private nextId = 1;
  /** The id the next createThread takes: the daemon picks it before placing the worktree, whose fallback branch (cf/<id>) and pending name use it. */
  private upcomingId = "";
  /** The next workspace's number: never reused, so a removal frees no id. */

  constructor() {
    // Like the daemon: the theme slots list the user's themes first (store/usertheme).
    this.settings.userThemes = () => this.themes.themeSet();
    followUndoLines(this);
    this.reset();
  }

  reset(): void {
    this.emberLive = false;
    this.sidebarOrders.reset();
    this.pages.reset();
    this.artifacts.reset();
    for (const t of this.terms.values()) t.attach.publish("end");
    this.terms.clear();
    this.projects.clear();
    this.movedTo.clear();
    this.removedThreads.clear();
    this.retired = retiredFixture();
    this.workspaces.clear();
    this.invocations = [];
    this.attachments.clear();
    this.attachmentBytes.clear();
    this.composerHeld.clear();
    this.logs.reset();
    this.unreadHolds.clear();
    this.passUpOverlay.clear();
    this.wakeLimited.clear();
    this.waitShown.clear();
    this.reminder.clear();
    this.worktreeDelayMs = WORKTREE_MS;
    this.setupDelayMs = SETUP_MS;
    this.startDelayMs = START_MS;
    this.nextSetup = "";
    this.terminalNewDelayMs = 0;
    this.terminalNewFail = null;
    this.pendingShells.clear();
    this.pendingQuick.clear();
    this.moveFail = null;
    this.moveDelayMs = MOVE_MS;
    this.generation++;
    if (this.branchLinkTimer !== null) clearTimeout(this.branchLinkTimer);
    this.branchLinkTimer = null;
    this.gitops.reset();
    this.settings.reset();
    this.backdrops.reset();
    this.writes = [];
    this.nextId = 1;
    this.upcomingId = "";
    for (const r of initialProjects()) this.projects.set(r.id, r);
    this.gh.reset();
    this.plugins.reset();
    this.fileGrants.reset();
    this.skills.reset();
    this.memory.reset();
    this.requests.reset();
    this.undos.reset();
    this.notifications.reset();
    this.themes.reset();
    this.layout.reset();
    // The setting is back to its default (Panes, a new home's), which the empty layout already
    // conforms to: the next switch away from it is seen as one.
    this.threadsOpenAsSeen = this.threadsOpenAs();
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
    this.addThread({ id: "s-4", projectId: "repo-cf", worktreePath: `${CFW}/feat-sidebar`, name: "Investigate flaky e2e", model: "claude-haiku-5-5[1m]", effort: "", state: ThreadState.DISCONNECTED, disconnectReason: "crashed", exitCode: 139, createdAt: ago(200), lastActivityAt: ago(17), usage: pageUsage("s-4") });
    this.addThread({ id: "s-5", projectId: "repo-cf", worktreePath: `${CFW}/feat-sidebar`, name: "Write thread docs", model: "claude-opus-5-5[1m]", effort: "low", state: ThreadState.STARTING, settleIn: 8, createdAt: ago(0) });
    this.addThread({ id: "s-6", projectId: "repo-dot", worktreePath: `${HOME}/dotfiles`, name: "Tidy zshrc", model: "claude-sonnet-5-5[1m]", effort: "", state: ThreadState.CLOSING, settleIn: 8, createdAt: ago(61) });
    // Archived 90 min ago (the sidebar's Archived section, collapsed by default).
    this.addThread({ id: "s-7", projectId: "repo-cf", worktreePath: CF, name: "Spike a canvas sidebar", model: "claude-sonnet-5-5[1m]", effort: "", state: ThreadState.DISCONNECTED, disconnectReason: "closed", status: ThreadStatus.NEEDS_ATTENTION, statusReason: "finished", statusChangedAt: ago(95), createdAt: ago(600), lastActivityAt: ago(95), archivedAt: ago(90) });
    // Snoozed (the sidebar's Snoozed section, collapsed by default): s-8 wakes in 2.5 h (a
    // finished turn, so it does not count as attention while snoozed), s-9 in 4 days.
    const later = (min: number) => new Date(Date.now() + min * 60_000);
    this.addThread({ id: "s-8", projectId: "repo-cf", worktreePath: CF, name: "Refactor the gh poller", model: "claude-sonnet-5-5[1m]", effort: "", state: ThreadState.DISCONNECTED, disconnectReason: "closed", status: ThreadStatus.NEEDS_ATTENTION, statusReason: "finished", statusChangedAt: ago(30), createdAt: ago(500), lastActivityAt: ago(30), snoozedUntil: later(150) });
    this.addThread({ id: "s-9", projectId: "repo-gp", worktreePath: GP, name: "Bump wails to v3.1", model: "claude-opus-5-5[1m]", effort: "medium", state: ThreadState.DISCONNECTED, disconnectReason: "closed", createdAt: ago(450), lastActivityAt: ago(20), snoozedUntil: later(4 * 24 * 60 + 60) });
    // The hello plugin's own assistant thread and clock terminal (its demo's Assistant and
    // Shell tabs): hidden from the user's lists.
    this.addThread({ id: HELLO_THREAD, projectId: "", worktreePath: `${HOME}/.code-foundry/plugin-data/hello`, name: "Hello assistant", model: "claude-haiku-5-5[1m]", effort: "low", state: ThreadState.DISCONNECTED, disconnectReason: "idle", status: ThreadStatus.NEEDS_ATTENTION, statusReason: "finished", statusChangedAt: ago(2), createdAt: ago(3), lastActivityAt: ago(2), owner: "plugin:hello", usage: sampleUsage() });
    this.addTerm({ id: HELLO_TERMINAL, argv: ["sh", "-c", "while true; do date; sleep 2; done"], cwd: `${HOME}/.code-foundry/plugin-data/hello`, title: "", kind: "clock", labels: { kind: "plugin", plugin: "hello", title: "Clock" }, startedAt: ago(3) });
    for (const [id, h] of Object.entries(SEEDS)) if (h) this.logs.seed(id, h);
    // The daemon's branch links run a pass at once on start (startBranchLinks).
    this.linkBranchPullRequests();
    // Republish so connected watchers converge on the reset state.
    for (const t of this.terms.values()) this.termEvents.publish({ event: { case: "updated", value: this.terminalMsg(t) } });
    for (const r of this.projects.values()) this.projectEvents.publish({ event: { case: "projectUpdated", value: this.projectMsg(r) } });
    this.workspaceEvents.publish(this.workspaceSnapshot());
    this.threadListEvents.publish(this.threadListSnapshot());
    // The seeded dashboard's cards were dismissed in an earlier session: the bell starts empty,
    // and a card shows when its content changes (startGitHubNotifications' first evaluation).
    clearTimeout(this.ghCardsTimer);
    this.ghCardsTimer = undefined;
    for (const p of planGitHubNotifications(this.ghNotifyInput()).posts) this.notifications.dismissedHistory(p);
    this.actions.reset();
    this.update.reset();
    this.dictation.reset();
    this.vocabulary.reset();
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
   * The Workspace message (internal/api/workspace.go): member project ids sorted, root, default primary, managed
   * dir, and what the managed dir holds (the instructions file, a rooted workspace's under
   * its root; the skills).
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
      rootMissing: w.rootMissing ?? false,
    };
  }

  publishWorkspace(w: MockWorkspace): void {
    this.workspaceEvents.publish({ event: { case: "updated", value: this.workspaceMsg(w) } });
  }

  workspaceSnapshot(): WorkspaceEventInit {
    const list = this.workspaceList();
    return { event: { case: "snapshot", value: { workspaces: list.map((w) => this.workspaceMsg(w)) } } };
  }

  /** The workspaces in the store's order: by name in any case, then id. */
  workspaceList(): MockWorkspace[] {
    const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    return [...this.workspaces.values()].sort((a, b) => cmp(a.name.toLowerCase(), b.name.toLowerCase()) || cmp(a.id, b.id));
  }

  /** workspace.ResolveProject: by id, by name when unique, or by a path inside it. */
  projectRef(ref: string): MockProject {
    return resolveProject(this.projects.values(), ref);
  }

  /**
   * Scenario: "Worktrees without threads" on a project's page. Three leftovers, as the
   * daemon leaves them: cf/perf-spike (made by the app, 3 commits not in origin/main, its
   * thread archived 12 days ago), cf/old-copy (made by the app, 4 uncommitted files, its
   * commits landed, its thread archived 3 weeks ago) and exp/shaders (made outside the app,
   * clean, merged). `withClean`: also cf/usage-polish, made by the app, clean and merged with no
   * thread (what worktree.cleanup removes). POST /__mock/leftovers. Idempotent.
   */
  addLeftovers(projectRef: string, withClean: boolean): string[] {
    const project = this.projectRef(projectRef);
    requireGit(project);
    const root = `${WORKTREE_ROOT}/${this.worktreeDirKey(project)}`;
    const base = `origin/${project.defaultBranch || "main"}`;
    const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000);
    const add = (w: MockWorktree) => {
      if (project.worktrees.some((x) => x.path === w.path)) return;
      project.worktrees.push(w);
      // reconcile: a worktree joining the list is the whole project (ProjectUpdated), not one worktree's update.
      this.projectEvents.publish({ event: { case: "projectUpdated", value: this.projectMsg(project) } });
    };
    const spike = `${root}/cf-perf-spike`;
    const copy = `${root}/cf-old-copy`;
    const shaders = `${project.path}-shaders`;
    add({ path: spike, branch: "cf/perf-spike", head: "5p1ke000", isMain: false, managed: true, createdAt: daysAgo(14), createdHead: "0ld5ta7e", status: clean({ upstream: "origin/cf/perf-spike", baseRef: base, baseAhead: 3, baseBehind: 9 }) });
    add({ path: copy, branch: "cf/old-copy", head: "01dc0b1e", isMain: false, managed: true, createdAt: daysAgo(23), createdHead: "0ld5ta7e", status: clean({ upstream: "", modified: 2, untracked: 2, dirty: true, baseRef: base, baseAhead: 0, baseBehind: 30 }) });
    add({ path: shaders, branch: "exp/shaders", head: "5had3r50", isMain: false, managed: false, status: clean({ upstream: "", baseRef: base, baseAhead: 0, baseBehind: 4 }) });
    const out = [spike, copy, shaders];
    if (withClean) {
      const polish = `${root}/cf-usage-polish`;
      add({ path: polish, branch: "cf/usage-polish", head: "9011sh00", isMain: false, managed: true, createdAt: daysAgo(5), createdHead: "0ld5ta7e", status: clean({ upstream: "", baseRef: base }) });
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

  /** Why the daemon's cleanupHold keeps a worktree: a thread on it, a running terminal; "" for nothing. */
  cleanupHold(path: string): string {
    const { thread, terminal } = this.cleanupHolder(path);
    if (thread) return thread.name ? `thread ${thread.name} is on it` : "a thread is on it";
    return terminal ? "a terminal is open in it" : "";
  }

  /** Who the daemon's cleanupHolder says keeps a worktree: a thread on it (its cwd, else another thread's checkout, as checkoutThreads lists them), else a running terminal. */
  cleanupHolder(path: string): { thread?: MockThread; terminal?: string } {
    const thread = this.threadsIn([path])[0] ?? [...this.threads.values()].find((t) => t.archivedAt === null && this.checkoutsOf(t).some((c) => !c.missing && c.path === path));
    if (thread) return { thread };
    for (const t of this.terms.values()) {
      if (t.state === TerminalState.RUNNING && (t.labels[LABEL_WORKTREE] === path || t.cwd === path || t.cwd.startsWith(`${path}/`))) return { terminal: t.id };
    }
    return {};
  }

  /** ProjectService.CleanupWorktrees: what worktree.cleanup removes (dry: only says so) and what it keeps, with why. */
  cleanupWorktrees(projectRef: string, path: string, dry: boolean): { removed: { w: MockWorktree; reason: string; kind: number }[]; skipped: { w: MockWorktree; reason: string }[] } {
    const project = this.projectRef(projectRef);
    // project.Cleanup: its not-git refusal names no project.
    if (project.git === false) throw new CommandError("refused", "failed precondition: not a git repository");
    const candidates = path ? project.worktrees.filter((w) => w.path === path) : project.worktrees.filter((w) => !w.isMain);
    if (path && candidates.length === 0) throw noWorktree(path, project.name);
    const out: { removed: { w: MockWorktree; reason: string; kind: number }[]; skipped: { w: MockWorktree; reason: string }[] } = { removed: [], skipped: [] };
    const now = Date.now();
    for (const w of candidates) {
      const v = cleanupJudge(w, now, this.cleanupAbandoned(w.path));
      const reason = v.removable ? this.cleanupHold(w.path) : v.reason;
      if (reason) {
        out.skipped.push({ w, reason });
        continue;
      }
      if (!dry) this.dropWorktree(w.path);
      out.removed.push({ w, reason: v.reason, kind: v.kind });
    }
    return out;
  }

  /**
   * The daemon's cleanupAbandoned (daemon/cleanup.go): no thread that is not archived is on
   * path (its cwd is the worktree or inside it), and an archived one or a removed one (its
   * tombstone) was. Cleanup then removes it although it was made less than FreshFor ago.
   */
  cleanupAbandoned(path: string): boolean {
    const inside = (p: string) => p !== "" && (p === path || p.startsWith(`${path.replace(/\/$/, "")}/`));
    let was = false;
    for (const t of this.threads.values()) {
      if (!inside(t.worktreePath)) continue;
      if (t.archivedAt === null) return false;
      was = true;
    }
    for (const r of this.removedThreads.values()) if (inside(r.worktreePath)) was = true;
    return was;
  }

  /**
   * ProjectService.CleanupWorktrees as internal/api/project_cleanup.go: only what goes (or
   * would), each with its kind; with a path, a real run that keeps it fails with why.
   */
  cleanupWorktreesMsg(projectRef: string, path: string, dry: boolean) {
    const project = this.projectRef(projectRef);
    const res = this.cleanupWorktrees(projectRef, path, dry);
    const kept = res.skipped[0];
    if (path && !dry && res.removed.length === 0 && kept) throw new ConnectError(`${kept.w.branch || (kept.w.path.split("/").pop() ?? "")} was not removed: ${kept.reason}`, Code.FailedPrecondition);
    return { projectId: project.id, removed: res.removed.map((x) => ({ worktree: this.worktreeMsg(project.id, x.w), reason: x.reason, kind: x.kind })) };
  }

  /**
   * thread.placement like the daemon's (thread/placement_check.go), simplified:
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
    const b = trimSpace(branch);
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
  worktreePathFor(project: MockProject, branch: string): string {
    return `${HOME}/.code-foundry/worktrees/${this.worktreeDirKey(project)}/${branch.replace(/\//g, "-")}`;
  }

  /**
   * worktreeDirKey: the project's folder under the worktree root, its GitHub slug or
   * _local/<its folder's name>, ending in "-<the first 8 characters of its id>" when a git
   * project registered before it has the same one (case-insensitively, as APFS compares).
   */
  private worktreeDirKey(project: MockProject): string {
    const keyOf = (p: MockProject) => p.githubSlug || `_local/${p.path.split("/").pop() ?? ""}`;
    const key = keyOf(project);
    const at = (p: MockProject) => (p.registeredAt ?? SEEDED_AT).getTime();
    for (const o of this.projects.values()) {
      if (o.id === project.id || o.git === false || keyOf(o).toLowerCase() !== key.toLowerCase()) continue;
      if (at(o) < at(project) || (at(o) === at(project) && o.id < project.id)) return `${key}-${project.id.slice(0, 8)}`;
    }
    return key;
  }

  /** A new worktree on `branch` in `project` (published), where the daemon would put it. */
  addWorktree(project: MockProject, branch: string, baseRef: string): MockWorktree {
    requireGit(project);
    const w: MockWorktree = {
      path: this.worktreePathFor(project, branch),
      branch,
      head: "c0ffee00",
      isMain: false,
      status: clean({ upstream: "", baseRef }),
      // The made record (recordMade): when and at which HEAD, for cleanup's FreshFor rule.
      createdAt: new Date(),
      createdHead: "c0ffee00",
    };
    project.worktrees.push(w);
    this.projectEvents.publish({ event: { case: "projectUpdated", value: this.projectMsg(project) } });
    return w;
  }

  /** refs/remotes/origin/<name> exists (the mock's refs: ListRefs'). */
  private originHas(project: MockProject, name: string): boolean {
    return project.remotes.includes("origin") && this.listRefs(project.id).refs.includes(`origin/${name}`);
  }

  /** rev-list --count origin/<name>..<name>: what the local branch's worktree says it has that origin's copy has not. */
  private localAhead(project: MockProject, name: string): number {
    const wt = project.worktrees.find((w) => w.branch === name);
    if (!wt) return 0;
    if (wt.status.upstream === `origin/${name}`) return wt.status.ahead;
    return wt.status.baseRef === `origin/${name}` ? (wt.status.baseAhead ?? 0) : 0;
  }

  /**
   * project.CreateWorktree's start point for a new branch from `base` (startpoint.go), and
   * the remote branch its fetch refreshes ("" when none runs): with fromOrigin a bare
   * branch name (the default branch without a base) is origin's copy unless the local one is
   * ahead or origin has none; a remote branch, a commit or an expression is used as typed;
   * without fromOrigin it is the local branch, never fetched.
   */
  startPoint(project: MockProject, base: string, fromOrigin: boolean): { start: string; fetched: string } {
    const def = project.defaultBranch || "main";
    const local = (name: string) => project.worktrees.some((w) => w.branch === name) || (project.branches ?? []).includes(name);
    if (!fromOrigin) {
      if (base) return { start: base, fetched: "" };
      return { start: !local(def) && this.originHas(project, def) ? `origin/${def}` : def, fetched: "" };
    }
    const remote = project.remotes.find((r) => base.startsWith(`${r}/`));
    if (remote) return { start: base, fetched: base };
    const plain = base === "" || !(base === "HEAD" || base === "@" || /^(refs\/|-|\/)/.test(base) || /[~^:?*[\\ \t]|@\{|\.\./.test(base));
    const sha = /^[0-9a-fA-F]{4,64}$/.test(base) && !local(base) && project.worktrees.some((w) => w.head.startsWith(base.toLowerCase()));
    if (!plain || sha) return { start: base, fetched: "" };
    const name = base || def;
    const fetched = project.remotes.includes("origin") ? `origin/${name}` : "";
    if (!this.originHas(project, name) || this.localAhead(project, name) > 0) return { start: name, fetched };
    return { start: `origin/${name}`, fetched };
  }

  /**
   * project.CreateWorktree for a thread (the thread store's makeWorktree): `branch` made from
   * the start point of `base` (startPoint), or checked out when it exists (`existing`: its
   * base is ignored). The new worktree has no upstream (--no-track) and HEAD where it
   * started; its status reads against origin's default branch as any worktree's does. A
   * start point no ref names fails as git's worktree add does.
   */
  makeThreadWorktree(project: MockProject, branch: string, base: string, fromOrigin: boolean, existing: boolean): { wt: MockWorktree; start: string; fetched: string } {
    requireGit(project);
    const def = project.defaultBranch || "main";
    const at = existing ? { start: "", fetched: "" } : this.startPoint(project, base, fromOrigin);
    const path = this.worktreePathFor(project, branch);
    const ref = at.start.startsWith("origin/") ? at.start.slice("origin/".length) : at.start;
    const from = existing ? undefined : project.worktrees.find((w) => w.branch === ref) ?? project.worktrees.find((w) => at.start.length >= 4 && w.head.startsWith(at.start.toLowerCase()));
    const known = existing || from !== undefined || (project.branches ?? []).includes(at.start) || this.listRefs(project.id).refs.includes(at.start);
    if (!known) {
      throw new CommandError("refused", `create worktree ${branch} in ${project.name}: failed precondition: git worktree add --no-track -b ${branch} ${path} ${at.start} (in ${project.path}): exit 128: fatal: invalid reference: ${at.start}`);
    }
    // origin's copy is where the local branch is when neither is ahead of the other.
    const same = from !== undefined && (!at.start.startsWith("origin/") || (from.status.ahead === 0 && from.status.behind === 0));
    const w: MockWorktree = {
      path,
      branch,
      head: same ? from.head : "c0ffee00",
      isMain: false,
      status: clean({ upstream: "", baseRef: this.originHas(project, def) ? `origin/${def}` : "", baseAhead: same ? (from.status.baseAhead ?? 0) : 0, baseBehind: same ? (from.status.baseBehind ?? 0) : 0 }),
    };
    project.worktrees.push(w);
    this.projectEvents.publish({ event: { case: "projectUpdated", value: this.projectMsg(project) } });
    return { wt: w, ...at };
  }

  /** validateRef (newworktree.go): a base ref git could take for an option, or too long, or with spaces. */
  checkBaseRef(base: string): void {
    if (!validRef(base)) throw new CommandError("invalid", `invalid argument: base ref ${goQuote(base)}`);
  }

  /** projects.base_from_origin, or thread new's --base-from-origin over it. */
  baseFromOrigin(override: string | undefined): boolean {
    if (override === "yes") return true;
    if (override === "no") return false;
    return this.settings.value("projects.base_from_origin") !== "false";
  }

  /**
   * A worktree-mode placement (the thread store's placeWorktrees): the branch named (an
   * existing one is checked out, its base ignored), then each git member's worktree on it,
   * made from its base where there is none yet. Thread.base_ref is the start point of the
   * worktree made, else the base given, else what its status compares against, else the
   * default branch. The steps are what ran, from t0 to now (runSetupSteps publishes them).
   */
  placeThreadWorktrees(members: readonly { project: MockProject; base: string }[], branch: string, fromOrigin: boolean, t0: Date): { members: { projectId: string; path: string; baseRef: string; made: boolean }[]; steps: RanStep[] } {
    this.refusePlacement(members.map((m) => m.project), branch);
    const now = new Date();
    const span = Math.max(0, now.getTime() - t0.getTime());
    const at = (f: number) => new Date(t0.getTime() + Math.round(span * f));
    const existing = this.branchExists(members.map((m) => m.project), branch);
    const steps: RanStep[] = [{ kind: ThreadSetupStepKind.NAME, branch, ...(existing ? { existing: true } : {}), startedAt: t0, endedAt: at(0.1) }];
    // setupSteps: each project's fetch, then its worktree, the projects in id order.
    const perProject: { id: string; steps: RanStep[] }[] = [];
    const out = members.map(({ project: p, base }) => {
      if (p.git === false) return { projectId: p.id, path: p.path, baseRef: "", made: false };
      const have = p.worktrees.find((w) => !w.isMain && w.branch === branch);
      if (have) return { projectId: p.id, path: have.path, baseRef: (existing ? "" : base) || have.status.baseRef || p.defaultBranch, made: false };
      const r = this.makeThreadWorktree(p, branch, base, fromOrigin, existing);
      const who = { projectId: p.id, projectName: p.name };
      perProject.push({
        id: p.id,
        steps: [
          ...(r.fetched ? [{ kind: ThreadSetupStepKind.FETCH, ...who, ref: r.fetched, startedAt: t0, endedAt: at(0.5) }] : []),
          { kind: ThreadSetupStepKind.WORKTREE, ...who, ref: r.start, branch, startedAt: at(0.5), endedAt: now },
        ],
      });
      return { projectId: p.id, path: r.wt.path, baseRef: r.start || (existing ? "" : base) || r.wt.status.baseRef || p.defaultBranch, made: true };
    });
    perProject.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return { members: out, steps: [...steps, ...perProject.flatMap((x) => x.steps)] };
  }

  /** Whether branch is there to check out in a git project of the set (the name step's existing). */
  private branchExists(projects: readonly MockProject[], branch: string): boolean {
    return projects.some((p) => p.git !== false && (p.worktrees.some((w) => w.branch === branch) || (p.branches ?? []).includes(branch)));
  }

  /**
   * The steps a setup that makes worktrees plans (setup_run.go setupSteps): naming the
   * branch, then each git project's fetch (bases from origin) and worktree, in id order.
   */
  private worktreePlan(members: readonly { project: MockProject; base: string }[], fromOrigin: boolean): PlannedStep[] {
    const plan: PlannedStep[] = [{ kind: ThreadSetupStepKind.NAME }];
    for (const { project: p, base } of [...members].sort((a, b) => (a.project.id < b.project.id ? -1 : a.project.id > b.project.id ? 1 : 0))) {
      if (p.git === false) continue;
      const who = { projectId: p.id, projectName: p.name };
      if (fromOrigin) plan.push({ kind: ThreadSetupStepKind.FETCH, ...who, ref: `origin/${(base || p.defaultBranch || "main").replace(/^origin\//, "")}` });
      plan.push({ kind: ThreadSetupStepKind.WORKTREE, ...who });
    }
    return plan;
  }

  /**
   * workspace.new as the workspace store does it (store.go Create): the name cleaned
   * and free, the root checked, members resolved (a project listed twice is refused), at
   * least one of them or a root; the default primary is `primary`, else "workspace" for a
   * rooted one (or one without projects), else the first project given. Nothing on disk
   * changes. Test control: POST /__mock/workspace (`fixture`: its root is not checked
   * against the mock's disk, and instructions and skills are as a thread would have
   * written them).
   */
  addWorkspace(name: string, refs: readonly string[], o: { root?: string; primary?: string; instructions?: string; skills?: readonly string[]; fixture?: boolean } = {}): MockWorkspace {
    const n = cleanName(name);
    const root = o.fixture ? (o.root ?? "").trim() : cleanRoot(o.root ?? "", this.projects.values());
    const given: string[] = [];
    for (const ref of refs) {
      const r = this.projectRef(ref);
      if (given.includes(r.id)) throw new CommandError("invalid", `invalid argument: project ${r.name} is listed twice`);
      given.push(r.id);
    }
    if (given.length === 0 && !root) throw new CommandError("invalid", "invalid argument: a workspace needs at least one project or a root folder");
    const w: MockWorkspace = {
      id: `w-${randomBytes(6).toString("hex")}`,
      name: n,
      members: [...given].sort(),
      rootPath: root,
      defaultPrimary: "workspace",
      instructions: o.instructions ?? "",
      skills: [...(o.skills ?? [])].sort(),
      createdAt: new Date(),
    };
    if ((o.primary ?? "").trim()) w.defaultPrimary = this.primaryOf(w, o.primary ?? "");
    else if (!root && given[0]) w.defaultPrimary = given[0];
    nameFree([...this.workspaces.values()], n, "");
    this.workspaces.set(w.id, w);
    this.publishWorkspace(w);
    return w;
  }

  /** The store's primaryOf: the keyword (no project answers to it), or a member. */
  private primaryOf(w: MockWorkspace, ref: string): string {
    return isKeyword(this.projects.values(), ref) ? "workspace" : memberRef(w, this.projects, ref);
  }

  /** ResolveWorkspace: by id, else by name in any case. */
  workspaceRef(ref: string): MockWorkspace {
    return resolveWorkspace(this.workspaces.values(), ref);
  }

  /**
   * workspace.edit (the store's Edit): every part is checked, then all of them are applied or
   * none, and the workspace is published once. Taking out comes first; a default that was taken
   * out moves (fallbackPrimary) unless the call sets one.
   */
  editWorkspace(ref: string, e: WorkspaceEdit): MockWorkspace {
    const name = e.name?.trim() ? cleanName(e.name) : "";
    const root = e.root?.trim() ? cleanRoot(e.root, this.projects.values()) : "";
    const add: string[] = [];
    for (const r of e.add) {
      const id = this.projectRef(r).id;
      if (add.includes(id)) throw new CommandError("invalid", `invalid argument: project ${this.projects.get(id)?.name ?? id} is listed twice`);
      add.push(id);
    }
    const before = this.workspaceRef(ref);
    const w: MockWorkspace = { ...before, members: [...before.members] };
    const remove: string[] = [];
    for (const r of e.remove) {
      const id = memberRef(w, this.projects, r);
      const label = this.projects.get(id)?.name ?? id;
      if (remove.includes(id)) throw new CommandError("invalid", `invalid argument: project ${label} is listed twice`);
      if (add.includes(id)) throw new CommandError("invalid", `invalid argument: project ${label} is both added and taken out`);
      remove.push(id);
    }
    for (const id of add) {
      if (w.members.includes(id)) throw new CommandError("refused", `failed precondition: ${this.projects.get(id)?.name ?? id} is already in workspace ${w.name}`);
    }
    w.members = [...w.members.filter((id) => !remove.includes(id)), ...add].sort();
    if (e.primary?.trim()) w.defaultPrimary = this.primaryOf(w, e.primary);
    else if (remove.includes(w.defaultPrimary)) w.defaultPrimary = fallbackPrimary(w);
    if (name) {
      nameFree([...this.workspaces.values()], name, w.id);
      w.name = name;
    }
    if (root) {
      if (!w.rootPath) throw new CommandError("refused", `failed precondition: workspace ${w.name} has no root (its folder is ${this.managedDirOf(w)}); a root is set when it is created`);
      w.rootPath = root;
      w.rootMissing = false;
    }
    Object.assign(before, w);
    this.publishWorkspace(before);
    return before;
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
      const s = this.addThread({ id: `s-t-${String(this.nextId++)}`, projectId: r.id, worktreePath: path, name: `${prefix} ${String(i)}`, model: "claude-haiku-5-5[1m]", effort: "", status, createdAt: new Date() });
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
      { id: "s-k-passed-up", name: "Choose sidebar density", status: A, statusReason: "question: From Docs: Which density should the sidebar use?", min: 90, state: D, disconnectReason: "idle" },
    ];
    const out: string[] = [];
    for (const { min, ...k } of kinds) {
      out.push(k.id);
      if (this.threads.has(k.id)) continue;
      const s = this.addThread({ projectId: "repo-cf", worktreePath: CF, model: "claude-haiku-5-5[1m]", effort: "medium", createdAt: ago(min + 5), lastActivityAt: ago(min), statusChangedAt: ago(min), ...k });
      this.publishThread(s);
    }
    return out;
  }

  /**
   * Scenario: the snooze holds: another thread's message started snoozed s-8, which works and
   * stays snoozed; and a snoozed thread asking for a permission, which is under Needs you. POST
   * /__mock/snooze-holds. Idempotent; returns the two ids. Not in the default world, whose rows
   * e2e pins.
   */
  /**
   * Scenario: a lead with three workers (mock/workerCard.ts): s-wl-lead and its workers
   * s-wl-1..3, created by it (so out of the sidebar), in `state`. POST
   * /__mock/workers?state=live|needs|frozen. Replaces them when they exist; returns the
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
   * Scenario: two lead threads talking (mock/peerLines.ts): the sender s-pl-a, the receiver
   * s-pl-b, a third lead s-pl-c and (state "workers") A's worker s-pl-w, in `state`. POST
   * /__mock/peers?state=waiting|replied|asked-back|workers|frozen. Replaces them when they exist;
   * returns both ids. Held, so the clock leaves them alone.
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
   * Scenario: the resident thread "ember": the daemon's own agent, stopped, in its own
   * directory, in its second epoch, with no project. Kept out of the sidebar and the
   * counts like a plugin's thread. Idempotent; returns its id.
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
        ...live, createdAt: ago(600), resident: "ember", epoch: 2, held: !this.ember.emptyStart });
      if (!this.ember.emptyStart) this.logs.seedEmber(id, this.emberLive);
      this.publishThread(s);
      this.ember.changed();
    }
    return id;
  }

  /**
   * Ember's reply naming a task (POST /__mock/ember/deliver, mock/emberChat.ts scriptDelivered),
   * appended to its chat now, so the task's card arrives there. False for an unknown task.
   */
  deliverEmberTask(id: string, text: string): boolean {
    const task = this.ember.task(id);
    if (!task) return false;
    const worker = task.threadId ? this.threads.get(task.threadId) : undefined;
    const say = text || (task.state === EmberTaskState.BLOCKED ? `${task.title} is stuck: ${task.outcome}` : `${task.title} is done.`);
    this.logs.script(this.addResident(), (s) => {
      scriptDelivered(s, { id, title: task.title, threadId: worker?.id ?? "", threadName: worker?.name ?? "", text: say });
    }, true);
    return true;
  }

  /**
   * Ember turned on (ember.enabled, POST /__mock/ember?enabled=true): the resident thread and
   * the seeded tasks' worker threads (mock/ember.ts), created by it, so out of the
   * sidebar. Held. Idempotent.
   */
  addEmberWorkers(): void {
    const resident = this.addResident();
    if (this.ember.emptyStart) return;
    // A lead waits on its team by its subscriptions to them (the daemon's rule: World.applyWaiting).
    const teams = new Map<string, string[]>();
    for (const w of emberWorkers()) if (w.createdBy && !this.threads.has(w.id)) teams.set(w.createdBy, [...(teams.get(w.createdBy) ?? []), w.id]);
    for (const [lead, team] of teams) {
      this.logs.setWakes(lead, [
        ...this.logs.listWakes(lead),
        ...team.map((t) => ({ id: `sub-${t.slice(2)}`, subscriberThreadId: lead, target: ThreadSubscriptionTarget.THREAD, targetId: t, condition: ThreadSubscriptionCondition.SETTLED, createdAt: timestampFromDate(emberWorkers().find((x) => x.id === t)?.createdAt ?? new Date()) })),
      ]);
    }
    for (const w of emberWorkers()) {
      if (this.threads.has(w.id)) continue;
      const s = this.addThread({ id: w.id, projectId: "repo-cf", worktreePath: CF, name: w.name, model: w.model, effort: "high", state: w.state, status: w.status, statusReason: w.statusReason,
        statusChangedAt: w.lastActivityAt, createdAt: w.createdAt, lastActivityAt: w.lastActivityAt, createdBy: w.createdBy ?? resident,
        createdByName: w.createdBy ? (emberWorkers().find((x) => x.id === w.createdBy)?.name ?? "") : "Ember", brief: w.brief, held: true });
      this.publishThread(s);
    }
  }

  /**
   * Scenario: the sidebar row's live count. "Port the settings page" works with two
   * background subagents (badge 2). "Split the inbox rewrite" is a lead waiting on two
   * child threads and its own background subagent ("waiting on 2 child threads and 1
   * subagent"): one child works, one ("Rewrite the row tests") is a nested lead waiting
   * on its own worker, one finished (badge 1 + 2 = 3). Every child is out of the sidebar
   * (its creator exists); the nested lead's count shows in its thread info card. "Watch
   * the e2e run" waits on a shell alone ("waiting on 1 shell", no badge). All held. POST
   * /__mock/live-count. Idempotent; returns the ids.
   */
  /**
   * Scenario: the shell sidebar's rows: asks of each kind, one without a project; a long title;
   * threads without a project with and without counts. Idempotent; returns the ids.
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
   * POST /__mock/needs-you: four of the user's threads that wait on real asks, as the hover
   * card and popup read them: a permission for a long command (code-foundry), a question
   * (ghostty-playground), a short permission without a project, and one with three open
   * requests at once (two commands and a question).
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
        // Three open requests at once: the row lists them, the popup steps through them.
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
      { id: L, name: LN, model: "claude-opus-5-5[1m]", effort: "high", status: A, statusReason: "finished", min: 4, worktreePath: `${CFW}/fix-resize` },
      { id: "s-lc-row", name: "Inbox row layout", createdBy: L, createdByName: LN, brief: "Lay the inbox row out on three lines", status: B, statusReason: "working", min: 12 },
      { id: N, name: NN, createdBy: L, createdByName: LN, brief: "Rewrite the row tests for the three-line row", status: A, statusReason: "finished", min: 3, worktreePath: `${CFW}/feat-sidebar` },
      { id: "s-lc-snap", name: "Row snapshot tests", createdBy: N, createdByName: NN, brief: "Snapshot every status kind", status: B, statusReason: "working", min: 9 },
      { id: "s-lc-done", name: "Inbox row tooltips", createdBy: L, createdByName: LN, brief: "Hover card for the row", status: A, statusReason: "finished", state: ThreadState.DISCONNECTED, min: 10 },
      { id: "s-lc-shell", name: "Watch the e2e run", status: I, statusReason: "at prompt", min: 2 },
    ];
    // What they wait on, by the daemon's rule (World.applyWaiting): the lead's subscriptions to its
    // three children, the nested lead's to its worker, and the shell's thread's running shell.
    const waits: Record<string, string[]> = { [L]: ["s-lc-row", N, "s-lc-done"], [N]: ["s-lc-snap"] };
    const shells: Record<string, ShellCall[]> = {
      "s-lc-shell": [{ toolUseId: "toolu_lc_shell", taskId: "blc0e2e", command: "make gui-e2e", description: "Run the e2e suite", monitor: false, startedAt: ago(2), ports: [] }],
    };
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
      const sh = shells[s.id];
      if (sh) this.logs.setShells(s.id, sh);
      this.publishThread(s);
    }
    for (const [who, targets] of Object.entries(waits)) {
      if (this.logs.listWakes(who).length > 0) continue;
      this.logs.setWakes(
        who,
        targets.map((t, i) => ({ id: `sub-lc-${who.slice(5)}-${String(i)}`, subscriberThreadId: who, target: ThreadSubscriptionTarget.THREAD, targetId: t, condition: ThreadSubscriptionCondition.SETTLED, createdAt: timestampFromDate(ago(20 - i)) })),
      );
    }
    return out;
  }

  /**
   * Scenario: thread lineage. "Fix login redirect" (working) created "Add retry to login
   * redirect" (finished; its log starts with the daemon's "Created by" note) and six siblings
   * of it, one archived; "Add retry…" created "Write retry backoff tests". All held (the
   * clock leaves them alone). Every created thread is out of the sidebar while its creator
   * exists (lib/inSidebar.ts). POST /__mock/lineage. Idempotent. Returns the ids, creator
   * first, then the child, its siblings and its child in spawn order.
   */
  addLineage(): string[] {
    const ago = (min: number) => new Date(Date.now() - min * 60_000);
    const A = ThreadStatus.NEEDS_ATTENTION;
    const D = ThreadState.DISCONNECTED;
    const P = "s-l-parent";
    const PN = "Fix login redirect";
    const C = "s-l-child";
    const CN = "Add retry to login redirect";
    // Models and efforts vary, for the thread info card's lineage rows (their hover cards); Haiku 5.5 at medium otherwise.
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
      const s = this.addThread({ projectId: "repo-cf", worktreePath: CF, model: "claude-haiku-5-5[1m]", effort: "medium", createdAt: ago(min), lastActivityAt: ago(min - 1), statusChangedAt: ago(min - 1), held: true, ...o });
      if (s.id === P) {
        // The creator was woken when its child settled (thread.new --notify): a wake message.
        const payload = {
          kind: "thread",
          subscription_id: "sub-l-1",
          condition: "settled",
          fired_at: ago(min - 20).toISOString(),
          thread: { id: C, name: CN, state: "disconnected", status: "attention", status_reason: "finished", project_id: "repo-cf", worktree_path: `${CFW}/fix-resize`, created_by: P, labels: ["auth"], report: { status: "done", summary: "Retry added around exchangeToken, 3 attempts; PR opened", data: { pr: 412 }, at: ago(min - 20).toISOString() } },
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
                  thread: { id: "s-l-logs", name: "Tidy redirect logging", state: "connected", status: "attention", status_reason: "finished", project_id: "repo-cf", worktree_path: CF, created_by: P, labels: [], report: null, last_message: "Dropped the four debug logs around the redirect.\n\nCommitted on cf/tidy-redirect-logging; no remote, so nothing to push." },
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
   * Scenario: a first run. The world is emptied (no projects), then the welcome thread
   * s-welcome (no project) and one demo thread it created, s-welcome-demo, busy and out of
   * the sidebar. POST /__mock/welcome.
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
    if (primary !== "workspace" && !ws.members.includes(primary)) throw new CommandError("refused", `project ${project} is not in workspace ${ws.name}`);
    const branch = `cf/${ws.name}`;
    let cwd = primary === "workspace" ? this.workspaceDirOf(ws) : "";
    for (const id of ws.members) {
      const r = this.projectRef(id);
      const path = r.git === false ? r.path : (r.worktrees.find((w) => w.branch === branch)?.path ?? this.addWorktree(r, branch, r.remotes.length > 0 ? `origin/${r.defaultBranch}` : r.defaultBranch).path);
      if (id === primary) cwd = path;
    }
    const s = this.addThread({ id: `s-ws-${String(this.nextId++)}`, projectId: primary === "workspace" ? "" : primary, worktreePath: cwd, projectIds: [...ws.members], branch, createdWorktree: true, name, model: "claude-haiku-5-5[1m]", effort: "", workspaceId: ws.id, status, createdAt: new Date() });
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
    const s = this.addThread({ id: id || `s-mp-${String(this.nextId++)}`, projectId: primary, worktreePath: cwd, projectIds: ids, branch, createdWorktree: true, name, model: "claude-haiku-5-5[1m]", effort: "", workspaceId: ws?.id ?? "", createdBy, createdAt: new Date() });
    this.publishThread(s);
    return s;
  }

  /**
   * Test control: the thread info card's scenarios (POST
   * /__mock/thread-info?scenario=…). Each adds its threads (held: the clock leaves them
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
   *           and Previous agents both hold several rows.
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
        // Servers roll up to the parent: the parent s-ti-1 runs Debug daemon on 7788; its child
        // s-ti-kid-srv runs Dev (a terminal, 5173 and 24678) and has the "servers" state's
        // shells. Returns the parent; a second call starts nothing.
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
          const r: MockProject = { id: `repo-${n}`, path, name: n, defaultBranch: "main", ...withOrigin(`https://github.com/acme/${n}.git`), remotes: ["origin"], worktrees: [{ path, branch: "main", head: "a1b2c3d4", isMain: true, status: clean() }] };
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
        let s = this.threads.get("s-ti-home");
        if (!s) {
          s = this.addThread({ ...base, id: "s-ti-home", projectId: "", worktreePath: HOME, name: "Plan the week" });
          // A conversation, as a thread that ran has: a move names the thread from it (moveNaming).
          this.logs.seed(s.id, { prompt: "Plan the week: what is left on the login redirect fix?", intro: "Looking at the open work.", command: "ls", output: "notes.md", reply: "The redirect fix needs a retry and its e2e test.", minutesAgo: 30, end: "done" });
        }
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
    if (this.projectIdsOf(s).includes(p.id)) throw new CommandError("refused", `project ${p.name} is already one of thread ${s.id}'s projects`);
    let path = this.mainPathOf(p.id);
    let made = false;
    if (s.createdWorktree && s.branch && p.git !== false) {
      const m: { outcome: PlacementOutcome; path?: string; message?: string } | undefined = this.checkPlacement([p.id], s.branch, false).members[0];
      if (m?.outcome === PlacementOutcome.REFUSED) throw new CommandError("refused", (m.message ?? "").replace(/^failed precondition: /, ""));
      made = m?.outcome === PlacementOutcome.NEW;
      // members.go: the project's default base, fetched as projects.base_from_origin says.
      if (made) path = this.makeThreadWorktree(p, s.branch, "", this.baseFromOrigin(undefined), (p.branches ?? []).includes(s.branch)).wt.path;
      else path = m?.path ?? path;
    }
    const left = this.leaveWorkspace(s);
    s.projectIds = [...this.projectIdsOf(s), p.id].sort();
    s.checkoutPaths = { ...s.checkoutPaths, [p.id]: path };
    this.logs.addNote(s.id, `Added project ${p.name} to this thread (${made ? "new worktree" : "checkout"} ${path}).${left}`);
    if (made) this.actions.worktreeCreated(s.id, p.id, path);
    this.publishThread(s);
    return s;
  }

  /** thread.project.remove like the daemon: never the cwd's project; the checkout stays; the thread leaves its workspace. */
  removeThreadProject(s: MockThread, ref: string): MockThread {
    this.refuseSetChange(s);
    const p = this.projects.get(ref) ?? [...this.projects.values()].find((x) => x.name === ref);
    const id = p?.id ?? ref;
    if (!this.projectIdsOf(s).includes(id)) throw new CommandError("refused", `"${ref}" is not one of thread ${s.id}'s projects`);
    const name = p?.name ?? id;
    if (id === s.projectId) throw new CommandError("refused", `${name} is where thread ${s.id} runs; run it in another project first (thread move)`);
    const path = s.checkoutPaths[id] ?? "";
    const left = this.leaveWorkspace(s);
    s.projectIds = this.projectIdsOf(s).filter((x) => x !== id);
    const { [id]: _gone, ...rest } = s.checkoutPaths;
    s.checkoutPaths = rest;
    // dropBranchLinks: the branch links of its repository go, unless another member works in it.
    const slug = (p?.githubSlug ?? "").toLowerCase();
    if (slug && !s.projectIds.some((x) => (this.projects.get(x)?.githubSlug ?? "").toLowerCase() === slug)) {
      s.linkedPullRequests = s.linkedPullRequests.filter((l) => l.branch !== true || l.slug.toLowerCase() !== slug);
    }
    this.logs.addNote(s.id, `Removed project ${name} from this thread.${path ? ` Its checkout (${path}) stays on disk.` : ""}${left}`);
    this.publishThread(s);
    return s;
  }

  refuseSetChange(s: MockThread): void {
    if (s.archivedAt !== null) throw new CommandError("refused", `thread ${s.id} is archived; unarchive it first`);
    if (this.projectIdsOf(s).length === 0 && !s.workspaceId) throw new CommandError("refused", `thread ${s.id} has no project; start a thread in the project instead`);
    if (!s.projectId && s.workspaceId) throw new CommandError("refused", `thread ${s.id}: it runs in workspace ${s.workspaceId}'s folder; move it to one of its projects first (thread move)`);
  }

  /** Clears the thread's workspace reference; the note's sentence about it ("" when it had none). */
  leaveWorkspace(s: MockThread): string {
    if (!s.workspaceId) return "";
    const name = this.workspaces.get(s.workspaceId)?.name ?? s.workspaceId;
    s.workspaceId = "";
    return ` The thread no longer follows workspace ${name}: its projects are its own set now.`;
  }

  /** A project's main worktree (its folder without git). */
  mainPathOf(projectId: string): string {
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
    if (s.projectId || s.workspaceId || this.projectIdsOf(s).length > 0) throw new CommandError("refused", `thread ${s.id} already has a project; only a thread without one can be moved`);
    if (s.archivedAt !== null) throw new CommandError("refused", `thread ${s.id} is archived; unarchive it first`);
    if (s.resident) throw new CommandError("refused", `thread ${s.id} is the resident ${s.resident} thread; it cannot be moved`);
    if (s.transcriptMissing) throw new CommandError("refused", `thread ${s.id} cannot be moved: ${TRANSCRIPT_MISSING_MESSAGE}`);
    if (s.pendingMove) throw passing(`thread ${s.id} is already moving`);
    if (!args.project && !args.workspace && !args.worktree) throw new CommandError("invalid", "name the project or workspace to move the thread to");
    const ws = args.workspace ? this.workspaceRef(args.workspace) : undefined;
    const ids = ws ? [...ws.members] : [this.projectRef(args.project || this.projectOfPath(args.worktree ?? "")).id];
    let primary = ws ? (args.project === "workspace" ? "workspace" : args.project ? this.projectRef(args.project).id : ws.defaultPrimary || ids[0] || "workspace") : (ids[0] ?? "");
    if (ws && primary !== "workspace" && !ids.includes(primary)) throw new CommandError("refused", `${args.project ?? ""} is not in workspace ${ws.name}`);
    if (!primary) primary = "workspace";
    const flag = args["new-worktree"];
    const newWorktree = args.worktree ? false : flag === "true" ? true : flag === "false" ? false : this.settings.values()["threads.default_worktree"] === "new";
    const git = ids.filter((id) => this.projectRef(id).git !== false);
    if (newWorktree && git.length === 0) {
      const p = this.projectRef(ids[0] ?? "");
      throw new CommandError("refused", `${p.name} is not a git repository; threads run in its current checkout`);
    }
    if (newWorktree) this.checkBaseRef(trimSpace(args.base ?? ""));
    // moveNaming: the namer (the mock's MOVED_NAME) names it from its conversation; without one the name stays and the branch falls back.
    const conv = this.logs.snapshotValue(s.id).items.some((it) => it.payload?.case === "userMessage");
    const branch = newWorktree ? newBranchName(this, args.branch ?? "", conv ? promptSlug(MOVED_NAME) : "", s.id, ids.map((id) => this.projectRef(id))) : "";
    if (newWorktree) {
      const members: { outcome: PlacementOutcome; message?: string }[] = this.checkPlacement(git, branch, false).members;
      const refused = members.find((m) => m.outcome === PlacementOutcome.REFUSED);
      if (refused) throw new CommandError("refused", (refused.message ?? "").replace(/^failed precondition: /, ""));
    }
    // claimMove: the target is published first; Naming only while the namer has a conversation to name from (moveNaming).
    const place = ws ? `workspace ${ws.name}` : this.projectRef(ids[0] ?? "").name;
    s.pendingMove = { projectId: primary === "workspace" ? "" : primary, workspaceId: ws?.id ?? "", worktreePath: "", branch: "" };
    s.naming = conv;
    this.publishThread(s);
    const gen = this.generation;
    if (newWorktree) {
      await sleep(this.worktreeDelayMs);
      if (gen !== this.generation) throw new CommandError("refused", "mock reset while thread.move ran");
    }
    // placeMove: the worktrees are made before the move is queued, a busy thread's too.
    const paths: Record<string, string> = {};
    const made: string[] = [];
    let baseRef = "";
    if (newWorktree) {
      // Placed as thread.new places one (move.go), projects.base_from_origin applying.
      let placed: ReturnType<World["placeThreadWorktrees"]>;
      try {
        placed = this.placeThreadWorktrees(ids.map((id) => ({ project: this.projectRef(id), base: trimSpace(args.base ?? "") })), branch, this.baseFromOrigin(undefined), new Date());
      } catch (err) {
        // releaseMove: the thread is as it was.
        s.pendingMove = null;
        s.naming = false;
        this.publishThread(s);
        throw err;
      }
      for (const m of placed.members) {
        paths[m.projectId] = m.path;
        if (m.made) made.push(m.projectId);
        if (m.projectId === primary) baseRef = m.baseRef;
      }
    } else for (const id of ids) paths[id] = args.worktree && id === ids[0] ? args.worktree : this.mainPathOf(id);
    const target = primary === "workspace" && ws ? this.workspaceDirOf(ws) : (paths[primary] ?? "");
    // placeMove's target (the branch and cwd placed), then queueMove's pending cwd (the tick leaves it to land).
    s.pendingMove = { ...s.pendingMove, worktreePath: target, branch };
    this.publishThread(s);
    s.pendingWorktreePath = target;
    this.publishThread(s);
    const land = (): string => {
      s.landMove = null;
      s.naming = false;
      s.pendingWorktreePath = "";
      if (this.moveFail !== null) {
        const why = this.moveFail;
        // failMove: the worktrees the move made go again.
        for (const id of made) this.dropWorktree(paths[id] ?? "");
        s.pendingMove = null;
        s.lastError = why;
        this.logs.addNote(s.id, `Could not move this thread to ${place}: ${why}. It stays where it was, without a project.`);
        this.publishThread(s);
        throw new CommandError("refused", `Claude did not move to ${place}: ${why}`);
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
      s.baseRef = baseRef;
      if (conv) {
        s.name = MOVED_NAME;
        s.autoNamed = true;
      }
      s.lastError = "";
      const how = newWorktree ? (made.length > 0 && !args.branch ? ` (new worktree on ${branch})` : ` (new worktree on existing branch ${branch})`) : ` (${cwd})`;
      this.logs.addNote(s.id, `Moved this thread to ${place}${how}.`);
      for (const id of made) this.actions.worktreeCreated(s.id, id, paths[id] ?? "");
      this.publishThread(s);
      return `moved thread ${s.name ? `${s.name} (${s.id})` : s.id} to ${ws ? `workspace ${ws.id}, ` : `${place}, `}in ${cwd}${how}`;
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
    if (gen !== this.generation) throw new CommandError("refused", "mock reset while thread.move ran");
    return { message: land(), resultJson: JSON.stringify({ id: s.id, worktreePath: s.worktreePath }) };
  }

  /** The project whose worktree holds `path` (thread.move --worktree without a project). */
  private projectOfPath(path: string): string {
    for (const p of this.projects.values()) if (p.worktrees.some((w) => w.path === path)) return p.id;
    throw new CommandError("notfound", `no project has a checkout at ${path}`);
  }

  /**
   * thread.move like the daemon: the target is one of the thread's checkouts (by project
   * or path) or "workspace" (its workspace's folder). A stopped thread moves at once; a
   * running one gets the target as pendingWorktreePath and moves ~2s after it stops being
   * busy (MockThread.moveIn). Asking for the current checkout cancels a queued move.
   */
  runIn(s: MockThread, projectRef: string, worktree: string): MockThread {
    const target = this.runInTarget(s, projectRef, worktree);
    if (s.state === ThreadState.CLOSING) throw new CommandError("refused", `thread ${s.id} is closing`);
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

  runInTarget(s: MockThread, projectRef: string, worktree: string): { projectId: string; path: string } {
    const ws = s.workspaceId ? this.workspaces.get(s.workspaceId) : undefined;
    if (projectRef === "workspace" || (ws && worktree && worktree === this.workspaceDirOf(ws))) {
      if (!ws) throw new CommandError("refused", `thread ${s.id} has no workspace`);
      return { projectId: "", path: this.workspaceDirOf(ws) };
    }
    const cos = this.checkoutsOf(s).filter((c) => c.path);
    if (cos.length < 2 && !ws) throw new CommandError("refused", `thread ${s.id} has one checkout`);
    const c = worktree ? cos.find((x) => x.path === worktree) : cos.find((x) => x.projectId === this.projectRef(projectRef).id);
    if (!c) throw new CommandError("refused", `${projectRef || worktree} is not one of thread ${s.id}'s checkouts`);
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
  moveTo(s: MockThread, projectId: string, path: string): void {
    if (s.projectId) s.checkoutPaths = { ...s.checkoutPaths, [s.projectId]: s.worktreePath };
    s.worktreePath = path;
    s.projectId = projectId;
    if (projectId) s.checkoutPaths = { ...s.checkoutPaths, [projectId]: path };
  }

  /** Live threads whose cwd is in one of these worktrees (the daemon's removal guard). */
  private threadsIn(paths: readonly string[]): MockThread[] {
    // The daemon's worktreeThreads: every thread but an archived one, whatever its state.
    return [...this.threads.values()].filter((s) => s.archivedAt === null && paths.some((p) => s.worktreePath === p || s.worktreePath.startsWith(`${p}/`)));
  }

  dropWorktree(path: string): void {
    for (const project of this.projects.values()) {
      if (!project.worktrees.some((w) => w.path === path)) continue;
      project.worktrees = project.worktrees.filter((w) => w.path !== path);
      // reconcile: WorktreeRemoved, then the project as it is now.
      this.projectEvents.publish({ event: { case: "worktreeRemoved", value: { projectId: project.id, path } } });
      this.projectEvents.publish({ event: { case: "projectUpdated", value: this.projectMsg(project) } });
      this.onWorktreeRemoved(path);
    }
    this.closeShells((l) => l[LABEL_WORKTREE] === path);
    this.actions.stopBackground((r) => r.worktreePath === path);
  }

  /**
   * workspace.remove: the workspace (the daemon keeps a synthetic one's managed dir for the undo, then trashes it);
   * threads keep their projects. A synthetic one a thread that is not archived runs in is
   * refused (the daemon's workspaceInUse). It answers the workspace as it was, for its undo.
   */
  removeWorkspace(workspace: string): MockWorkspace {
    const ws = this.workspaceRef(workspace);
    if (!ws.rootPath) {
      const dir = this.managedDirOf(ws);
      const names = [...this.threads.values()].filter((t) => t.archivedAt === null && t.worktreePath !== "" && (t.worktreePath === dir || t.worktreePath.startsWith(`${dir}/`))).map((t) => (t.name ? `${t.name} (${t.id})` : t.id));
      if (names.length === 1) throw new CommandError("refused", `failed precondition: workspace ${ws.name}: thread ${names[0] ?? ""} runs in its folder; archive it or move it with thread move`);
      if (names.length > 1) throw new CommandError("refused", `failed precondition: workspace ${ws.name}: threads ${names.join(", ")} run in its folder; archive them or move them with thread run-in`);
    }
    this.workspaces.delete(ws.id);
    this.workspaceEvents.publish({ event: { case: "removedId", value: ws.id } });
    this.clearPlace("workspace", ws.id);
    return { ...ws, members: [...ws.members], skills: [...ws.skills] };
  }

  /**
   * workspace.remove's undo (the store's Restore): the workspace as it was, with its id, less the
   * projects that are not registered since. The caller has checked that its name is free.
   */
  restoreWorkspace(gone: MockWorkspace): MockWorkspace {
    const members = gone.members.filter((id) => this.projects.has(id));
    const w: MockWorkspace = { ...gone, members, skills: [...gone.skills] };
    if (w.defaultPrimary !== "workspace" && !members.includes(w.defaultPrimary)) w.defaultPrimary = w.rootPath || !members[0] ? "workspace" : members[0];
    this.workspaces.set(w.id, w);
    this.publishWorkspace(w);
    return w;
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
    // A fixture that has run Claude was made by Create, which records its setup: ended with
    // Claude started, at its creation. A resident thread has none; Create and fork pass their own.
    if (o.setup === undefined && s.claudeSessionId !== "" && s.resident === "") s.setup = setupDone(s.createdAt, s.createdAt, [], false);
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
   * worktree.list --thread (the daemon's CheckoutsOf): per project of the set, by id, the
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
      ...threadNeeds(s),
      // The daemon's process tracks it: a stopped thread has none.
      busyTool: s.state === ThreadState.CONNECTED ? s.busyTool : "",
      busyUnderPassUp: s.busyUnderPassUp ?? false,
      ...(s.statusUnset ? {} : { statusChangedAt: timestampFromDate(s.statusChangedAt) }),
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
      linkedPullRequests: s.linkedPullRequests.map(linkedPullRequestMsg),
      ...usageFields(s.usage),
      ...contextFields(s, this.cacheTTLSeconds()),
      contextWindow: contextWindow(s.model),
      ...agentCounts(this.logs.agentRunsOf(s.id)),
      agentRuns: listRuns(this.logs.agentRunsOf(s.id)),
      // Shells die with the thread's process (mock/shells.ts).
      backgroundShellsRunning: s.state === ThreadState.CONNECTED || s.state === ThreadState.CLOSING ? this.logs.shellsOf(s.id) : 0,
      backgroundShells:
        s.state === ThreadState.CONNECTED || s.state === ThreadState.CLOSING
          ? this.logs.backgroundShellsOf(s.id).map((c) => ({ taskId: c.taskId, description: c.description, command: c.command, startedAt: timestampFromDate(c.startedAt), ports: c.ports }))
          : [],
      ...(s.report ? { reportStatus: s.report.status, reportSummary: s.report.summary, reportData: s.report.data, reportAt: timestampFromDate(s.report.at) } : {}),
      ...(s.budgetUsd ? { budgetUsd: s.budgetUsd } : {}),
      ...(s.retry ? { retry: { attempt: s.retry.attempt, maxRetries: s.retry.maxRetries, retryAt: timestampFromDate(s.retry.retryAt), errorStatus: s.retry.errorStatus, error: s.retry.error } } : {}),
      // thread_metadata.go, thread_restart.go, thread_reseed.go: the report, budget and session facts.
      ...(s.report ? { reportStatus: s.report.status, reportSummary: s.report.summary, reportData: s.report.data, reportAt: timestampFromDate(s.report.at) } : {}),
      ...(s.turnStartedAt ? { turnStartedAt: timestampFromDate(s.turnStartedAt) } : {}),
      reportStale: s.report !== undefined && s.turnStartedAt !== undefined && s.report.at.getTime() < s.turnStartedAt.getTime(),
      budgetUsd: s.budgetUsd ?? 0,
      // Never on a thread that is not running.
      pluginEnvStale: s.state === ThreadState.CONNECTED && s.pluginEnvStale === true,
      pluginEnvChange: s.state === ThreadState.CONNECTED && s.pluginEnvStale === true ? (s.pluginEnvChange ?? "") : "",
      backgroundWakePending: s.state === ThreadState.CONNECTED && s.wakePending === true,
      reseedPending: s.state !== ThreadState.DISCONNECTED && s.reseedPending === true,
      seedPending: s.seedPending === true,
    };
  }

  threadListSnapshot(): ThreadListEventInit {
    return { event: { case: "snapshot", value: { threads: [...this.threads.values()].map((s) => this.threadMsg(s)), retiredUsage: retiredUsage(this.retired) } } };
  }

  /**
   * An operation's result, as a command named like it prints it with --json (internal/command
   * operation_read.go). A method here, so the command areas reach the page reads without
   * importing them: the reads import some of those areas.
   */
  operationResult(resource: string, args: Record<string, unknown> = {}, signal?: AbortSignal, thread?: string, by?: ChatAsker): Promise<unknown> {
    return operationResult(this, resource, args, signal, thread, by);
  }

  /** Registry.Recheck: what the yes to a request's call was given for has changed since its question (Command.AskedAgain). */
  askedAgainOf(call: { command: string; args: Record<string, string> }): boolean {
    return this.effectiveRegistry().find((e) => e.cmd.name === call.command)?.askedAgain?.(call.args) ?? false;
  }

  /** The store's lookup: a removed thread (a day's tombstone) is NotFound with its RemovedThread, any other unknown id "thread not found: <id>". */
  thread(id: string): MockThread {
    const s = this.threads.get(id);
    if (!s) throw this.threadNotFound(id);
    return s;
  }

  /** Manager.notFound: the tombstone's RemovedError, else ErrNotFound. */
  threadNotFound(id: string): CommandError {
    const r = this.removedThreads.get(id);
    if (r && Date.now() - r.removedAtMs < 86_400_000) {
      const label = r.name ? `${JSON.stringify(r.name)} (${id})` : id;
      const at = new Date(r.removedAtMs);
      const p2 = (n: number) => String(n).padStart(2, "0");
      const when = `${String(at.getFullYear())}-${p2(at.getMonth() + 1)}-${p2(at.getDate())} ${p2(at.getHours())}:${p2(at.getMinutes())}:${p2(at.getSeconds())}`;
      return new CommandError("notfound", `thread ${label} was removed at ${when}`, false, { removed: r });
    }
    return new CommandError("notfound", `thread not found: ${id}`);
  }

  /** A thread's fields changed outside World (an area's verb): published as the daemon's commit does. */
  threadChanged(id: string): void {
    this.publishThread(this.thread(id));
  }

  publishThread(s: MockThread): void {
    this.applyWaiting(s);
    this.threadListEvents.publish({ event: { case: "updated", value: this.threadMsg(s) } });
    if (this.ember.watches(s.id)) this.ember.changed();
    this.layoutGlue(s);
    // rewaitLocked: its subscribers may wait on it now, or no more.
    for (const r of this.logs.listWakes("")) if (r.target === ThreadSubscriptionTarget.THREAD && r.targetId === s.id) this.rewait(r.subscriberThreadId ?? "");
  }

  /** The waiting overlay's side of each thread shown waiting: its raw status and the waiting status last shown (waitState). */
  private readonly waitShown = new Map<string, { raw: StatusVal; reason: string; at: Date }>();
  /** Threads whose current or last turn a timer wake started or joined (waitState.reminder). */
  private readonly reminder = new Set<string>();

  /** rawStatus: the thread's own status, under the waiting overlay when it shows it (a waiting status with none behind it is a finished turn: unwaitLoaded). */
  rawOf(s: MockThread): StatusVal {
    if (!shownWaiting(s.status, s.statusReason)) return { status: s.status, reason: s.statusReason, at: s.statusChangedAt };
    return this.waitShown.get(s.id)?.raw ?? { status: ThreadStatus.NEEDS_ATTENTION, reason: "finished", at: s.statusChangedAt };
  }

  /** What waitingLocked reads of the world. */
  private readonly waitWorld: WaitWorld = {
    thread: (id) => {
      const t = this.threads.get(id);
      if (!t) return undefined;
      const pu = this.passUpOverlay.get(id);
      return { raw: pu ? { ...pu.raw, at: t.statusChangedAt } : this.rawOf(t), state: t.state, archived: t.archivedAt !== null, createdBy: t.createdBy, reminder: this.reminder.has(id) };
    },
    ownWork: (id) => {
      const t = this.threads.get(id);
      if (t?.state !== ThreadState.CONNECTED) return { agents: 0, shells: 0, wake: false };
      return { agents: agentCounts(this.logs.agentRunsOf(id)).backgroundAgentsRunning, shells: this.logs.shellsOf(id), wake: t.wakePending === true };
    },
    waitTargets: (id) => {
      const conds = [ThreadSubscriptionCondition.SETTLED, ThreadSubscriptionCondition.IDLE, ThreadSubscriptionCondition.ATTENTION];
      const out = new Set<string>();
      for (const r of this.logs.listWakes(id)) if (r.target === ThreadSubscriptionTarget.THREAD && conds.includes(r.condition ?? ThreadSubscriptionCondition.UNSPECIFIED)) out.add(r.targetId ?? "");
      return [...out].sort();
    },
    wakeQueued: (id) => wakeQueued(this, id),
  };

  /** shownLocked's waiting part: the status s shows now (its pass-up overlay is the logs' to show). */
  private shownOf(s: MockThread): { status: ThreadStatus; reason: string } {
    if (this.passUpOverlay.has(s.id)) return { status: s.status, reason: s.statusReason };
    const reason = waitingOf(this.waitWorld, s.id);
    if (reason !== undefined) return { status: ThreadStatus.IDLE, reason };
    const raw = this.rawOf(s);
    return { status: raw.status, reason: raw.reason };
  }

  /**
   * applyWaitingLocked before a publish: the shown status is the overlay's verdict over the raw
   * one. Its time is kept while the same waiting reason shows (a raw change it hides), and when
   * nothing changed; else it is now.
   */
  private applyWaiting(s: MockThread): void {
    if (this.passUpOverlay.has(s.id)) {
      this.waitShown.delete(s.id);
      return;
    }
    const raw = this.rawOf(s);
    const show = this.shownOf(s);
    const prev = this.waitShown.get(s.id);
    const waiting = shownWaiting(show.status, show.reason);
    let at: Date;
    if (waiting && prev && prev.reason === show.reason) at = prev.at;
    else if (show.status === s.status && show.reason === s.statusReason) at = s.statusChangedAt;
    else at = new Date();
    if (waiting) this.waitShown.set(s.id, { raw, reason: show.reason, at });
    else this.waitShown.delete(s.id);
    s.busyTool = busyToolFor(show.status, show.reason, s.busyTool);
    [s.status, s.statusReason, s.statusChangedAt] = [show.status, show.reason, at];
  }

  /** rewaitLocked for one thread: published again when what it shows changes. */
  rewait(id: string): void {
    const s = this.threads.get(id);
    if (!s) return;
    const show = this.shownOf(s);
    if (show.status !== s.status || show.reason !== s.statusReason) this.publishThread(s);
  }

  /** What the layout glue last saw of each thread (the daemon's glue remembers the same). */
  private layoutSeen = new Map<string, LayoutSeen>();

  /**
   * The daemon's layout glue for a thread's change (internal/daemon/layout.go): an archive closes its
   * tabs everywhere and a snooze its tabs in its space, a pane whose only tab was its own staying with
   * New thread in its place; unarchived, woken, renamed or pinned keeps its tab when that is a preview; a wake clears the
   * layout's snoozed mark and puts back the tab the snooze closed.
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
   * is kept, except busy and a request of its own turn, which died with the process: ERROR "interrupted".
   * `status`, when given, is the status it had at that moment (tests use it: s-1 flips
   * busy/idle on a timer).
   */
  stopThread(id: string, reason: string, code: number, status?: ThreadStatus): void {
    const s = this.thread(id);
    if (status !== undefined) this.setStatus(s, status);
    // closeStatus is the stream's: a process that never answered the handshake is Unknown "starting".
    if (s.state === ThreadState.STARTING && s.status === ThreadStatus.UNSPECIFIED && s.setup?.phase !== ThreadSetupPhase.RUNNING) s.statusReason = "starting";
    // beginClose: a close (the user's, an archive, the idle stop, a reseed) is published
    // CLOSING first; a process that ended by itself and the daemon's own stop are not.
    if (s.state !== ThreadState.CLOSING && !["crashed", "exited", "daemon stopped"].includes(reason)) {
      s.state = ThreadState.CLOSING;
      this.publishThread(s);
    }
    // endRuns, endBgShells: its background runs and shells end with the process.
    this.logs.orphanBackground(id, reason === "daemon stopped" ? "the daemon stopped" : "the thread's process ended");
    const asking = s.status === ThreadStatus.NEEDS_ATTENTION && /^(permission|question):/.test(s.statusReason) && !this.passUpOverlay.has(id);
    if (s.status === ThreadStatus.BUSY || asking) this.setStatus(s, ThreadStatus.ERROR, "interrupted");
    s.state = ThreadState.DISCONNECTED;
    s.disconnectReason = reason;
    s.exitCode = code;
    s.settleIn = 0;
    // finish: its tool calls ended with it (BusyTool ""), and the next process's projector starts empty.
    s.busyTool = "";
    if (s.runningTool !== undefined) s.runningTool = "";
    // A stop while starting: the queued reply never comes (the daemon drops it with the process).
    s.onReady = [];
    // A steer Claude had not read yet never will be (closeUnfinished: Unsent).
    this.logs.dropQueued(id);
    // The runner's process end keeps the last activity it read (runner.go): an exit is none.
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
    if (s.linkedPullRequests.some((l) => l.url.toLowerCase() === url.toLowerCase()) || isOff(s, url)) return false;
    const linkedAt = new Date(Date.now() - agoMs);
    s.linkedPullRequests = [...s.linkedPullRequests, { slug, number, url, linkedAt }];
    this.publishThread(s);
    if (up) this.copyLinkUp(s, { slug, number, url, linkedAt });
    return true;
  }

  private branchLinkTimer: ReturnType<typeof setTimeout> | null = null;

  /** startBranchLinks: a pass branchLinkDelay (200 ms) after the first event that may change what it finds. */
  private scheduleBranchLinks(): void {
    if (this.branchLinkTimer !== null) return;
    const gen = this.generation;
    this.branchLinkTimer = setTimeout(() => {
      this.branchLinkTimer = null;
      if (gen === this.generation) this.linkBranchPullRequests();
    }, 200);
  }

  /**
   * One branch-link pass (the daemon's linkBranchPullRequests): every thread that is not
   * archived gets the cached pull requests on its branches it has not linked, each copied up
   * the creator chain. Returns how many were added.
   */
  linkBranchPullRequests(): number {
    const threads = [...this.threads.values()].map((t) => ({
      id: t.id,
      createdAt: t.createdAt,
      archived: t.archivedAt !== null,
      branch: t.branch,
      linkedUrls: t.linkedPullRequests.map((l) => l.url),
      checkouts: this.checkoutsOf(t),
    }));
    let n = 0;
    for (const f of branchLinksFor(threads, (id) => this.projects.get(id), this.gh.cachedPullRequests(), new Date())) {
      const s = this.threads.get(f.id);
      if (!s) continue;
      const added = f.links.filter((l) => !s.linkedPullRequests.some((x) => x.url.toLowerCase() === l.url.toLowerCase()) && !isOff(s, l.url));
      if (added.length === 0) continue;
      s.linkedPullRequests = [...s.linkedPullRequests, ...added.map((l) => ({ slug: l.slug, number: l.number, url: l.url, linkedAt: l.linkedAt, branch: true as const }))];
      this.publishThread(s);
      for (const l of added) this.copyLinkUp(s, { slug: l.slug, number: l.number, url: l.url, linkedAt: l.linkedAt });
      n += added.length;
    }
    return n;
  }

  /**
   * A new link copied up the creator chain as the daemon does (prlink_children.go
   * propagateLinksLocked), via the direct child at each hop; a creator that has the URL
   * keeps its row.
   */
  private copyLinkUp(s: MockThread, link: { slug: string; number: number; url: string; linkedAt: Date }): void {
    const seen = new Set([s.id]);
    let child = s;
    for (;;) {
      const p = this.threads.get(child.createdBy);
      if (!p || seen.has(p.id)) break;
      seen.add(p.id);
      if (!p.linkedPullRequests.some((l) => l.url.toLowerCase() === link.url.toLowerCase()) && !isOff(p, link.url)) {
        // A copy is a plain link: the creator does not review it.
        p.linkedPullRequests = [...p.linkedPullRequests, { slug: link.slug, number: link.number, url: link.url, linkedAt: link.linkedAt, via: child.id }];
        this.publishThread(p);
      }
      child = p;
    }
  }

  /**
   * A pull request linked to the thread by hand (thread.pr.link),
   * as the daemon's Manager.LinkPullRequest: a GitHub pull request URL or owner/name#N, its
   * slug GitHub's when the gh cache knows the pull request (a renamed repository, case). A
   * URL linked already (case aside) is kept, and a copy from a child becomes the thread's
   * own (keepManualLocked); a new one is appended and copied up the creator chain.
   * With review (LinkThreadPullRequestParams.Review, prlink_review.go) the link, new or
   * kept, is marked a review of headSha ("" keeps the recorded head) at now and the
   * thread is published either way; the copies up the chain carry no review.
   */
  linkPullRequestByHand(id: string, ref: string, review?: { headSha: string }): { linked: boolean; link: MockThread["linkedPullRequests"][number] } {
    const { slug, number, url } = this.pullRequestRef(ref);
    // The ref is parsed before the thread is looked up (Manager.LinkPullRequest).
    const s = this.thread(id);
    // clearOffLocked: a link by hand or a review lets it be linked again.
    if (isOff(s, url)) s.pullRequestsOff = (s.pullRequestsOff ?? []).filter((u) => u.toLowerCase() !== url.toLowerCase());
    const at = s.linkedPullRequests.findIndex((l) => l.url.toLowerCase() === url.toLowerCase());
    const had = s.linkedPullRequests[at];
    const marked = (prev?: MockReview): MockReview | undefined => (review ? { headSha: review.headSha || (prev?.headSha ?? ""), at: new Date() } : prev);
    if (had) {
      // keepManualLocked: a branch link or a child's copy becomes the thread's own.
      if (had.via === undefined && had.branch !== true && !review) return { linked: false, link: had };
      const r = marked(had.review);
      const own = { slug: had.slug, number: had.number, url: had.url, linkedAt: had.linkedAt, ...(r ? { review: r } : {}) };
      s.linkedPullRequests = s.linkedPullRequests.map((l, i) => (i === at ? own : l));
      this.publishThread(s);
      return { linked: false, link: own };
    }
    const r = marked();
    const link = { slug, number, url, linkedAt: new Date(), ...(r ? { review: r } : {}) };
    s.linkedPullRequests = [...s.linkedPullRequests, link];
    this.publishThread(s);
    this.copyLinkUp(s, link);
    return { linked: true, link };
  }

  /** ParsePullRequestLink and canonicalPullRequestSlug: a GitHub pull request URL or owner/name#N, its slug GitHub's when the gh cache knows the pull request. */
  private pullRequestRef(ref: string): { slug: string; number: number; url: string } {
    const t = trimSpace(ref);
    const owner = "([A-Za-z0-9][A-Za-z0-9_-]{0,38})";
    const name = "([A-Za-z0-9._-]{1,100})";
    const m = new RegExp(`^${owner}/${name}#([0-9]{1,9})$`).exec(t) ?? new RegExp(`^(?:https?://)?(?:www\\.)?github\\.com/${owner}/${name}/pull/([0-9]{1,9})(?:[/?#].*)?$`).exec(t);
    if (!m || m[2] === "." || m[2] === "..") {
      throw new CommandError("invalid", `invalid argument: ${goQuote(t)} is not a GitHub pull request (want a https://github.com/owner/name/pull/123 URL or owner/name#123)`);
    }
    const number = Number(m[3] ?? "0");
    if (number <= 0) throw new CommandError("invalid", `invalid argument: pull request number in ${goQuote(t)}`);
    let slug = `${m[1] ?? ""}/${m[2] ?? ""}`;
    // canonicalPullRequestSlug: GitHub's name for it, from the cached pull request's URL.
    const known = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)$/.exec(this.gh.findPr(slug, number)?.url ?? "");
    if (known && Number(known[2]) === number) slug = known[1] ?? slug;
    return { slug, number, url: `https://github.com/${slug}/pull/${String(number)}` };
  }

  /**
   * A pull request taken off the thread by hand, and kept off (thread.pr.link --linked=false,
   * Manager.UnlinkPullRequest): Claude's record, a branch and a child no longer link it, only a
   * link by hand or a review. Whether the thread had it; one that it did not have is kept off
   * all the same, and nothing that the thread shows changes then.
   */
  unlinkPullRequestByHand(id: string, ref: string): { removed: boolean; slug: string; number: number; url: string } {
    const parsed = this.pullRequestRef(ref);
    const s = this.thread(id);
    const at = s.linkedPullRequests.findIndex((l) => l.url.toLowerCase() === parsed.url.toLowerCase());
    const had = s.linkedPullRequests[at];
    const url = had?.url ?? parsed.url;
    if (!isOff(s, url)) s.pullRequestsOff = [...(s.pullRequestsOff ?? []), url];
    if (!had) return { removed: false, ...parsed, url };
    s.linkedPullRequests = s.linkedPullRequests.filter((_, i) => i !== at);
    this.publishThread(s);
    return { removed: true, ...parsed, url };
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
      const link = { threadId: id, linked: r.linked, repo: r.link.slug, number: r.link.number, url: r.link.url };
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
   * stop or a refused start.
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
   * screenshot of the muted, italic name; thread.rename --auto turns it on only for its wait.
   */
  setNaming(id: string, on: boolean): void {
    const s = this.thread(id);
    s.naming = on;
    this.publishThread(s);
  }

  /**
   * holds.go createdByLocked: thread `by` created `id`, or created the thread that did, and so
   * on up the creator chain (at most MaxLineageDepth+1 levels).
   */
  createdByChain(id: string, by: string): boolean {
    if (!by) return false;
    let cur = this.threads.get(id);
    for (let i = 0; cur && i <= 9; i++) {
      if (cur.createdBy === by) return true;
      cur = this.threads.get(cur.createdBy);
    }
    return false;
  }

  /** The daemon's refusal of a message or fork to a thread whose transcript is gone. */
  refuseTranscriptMissing(id: string): void {
    const s = this.thread(id);
    if (s.transcriptMissing && s.state === ThreadState.DISCONNECTED) throw new CommandError("refused", TRANSCRIPT_MISSING_MESSAGE);
  }

  /** thread.restart: a running thread restarts with the current environment; any other is left as it is. */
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
    if (phase === ThreadSetupPhase.RUNNING && s.setup?.background !== true) throw new CommandError("refused", `thread ${id} is still being set up; it cannot be sent to yet`);
    s.setupHold ??= { draftJson: "", first: null, queued: [] };
    s.setupHold.queued.push(m);
    if (phase !== ThreadSetupPhase.RUNNING) this.retrySetup(id);
    return true;
  }

  /** thread.restart: back to running, or refused as scripted. */
  retrySetup(id: string): void {
    const s = this.thread(id);
    if (!isSetupStopped(s.setup?.phase)) throw new CommandError("refused", `thread ${id} has no setup to try again`);
    const again = s.setupAgain;
    if (!again || !s.setup) {
      this.scriptSetup(id, "running", false);
      return;
    }
    // beginRetryLocked: running again (from the failed step, or from the start after a cancel), then the stage.
    s.setup = setupRetried(s.setup);
    const row = setupRowState(ThreadSetupPhase.RUNNING);
    s.state = row.state;
    this.setStatus(s, row.status, row.reason);
    s.disconnectReason = "";
    s.lastError = "";
    this.publishThread(s);
    void again().catch(() => undefined);
  }

  /** thread.interrupt: what a running background setup made goes; too late once it is done. */
  cancelSetup(id: string): void {
    const s = this.thread(id);
    if (s.setup?.phase === ThreadSetupPhase.DONE) {
      throw new CommandError("refused", `thread ${id} finished its setup: it was too late to cancel it, and Claude is starting; interrupt it instead`);
    }
    if (s.setup?.phase !== ThreadSetupPhase.RUNNING) throw new CommandError("refused", `thread ${id}'s setup is not running`);
    if (s.setup.background !== true) throw new CommandError("refused", `thread ${id}'s creator is waiting for its setup; stop that call instead`);
    if (!s.setupAgain) {
      this.scriptSetup(id, "cancelled", false);
      return;
    }
    // endCancelled: the run stops where it waits, before it made anything; the steps under way go back to pending.
    s.setupRunId = (s.setupRunId ?? 0) + 1;
    s.setup = setupCancelled(s.setup);
    const row = setupRowState(ThreadSetupPhase.CANCELLED);
    s.state = row.state;
    this.setStatus(s, row.status, row.reason);
    s.disconnectReason = row.reason;
    this.publishThread(s);
  }

  /** thread.setup.discard: the thread goes, and what it kept comes back. No tombstone, as the daemon leaves none. */
  discardSetup(id: string): string {
    const s = this.thread(id);
    if (!isSetupStopped(s.setup?.phase)) throw new CommandError("refused", `only a failed or canceled setup can be discarded; thread ${id} has none`);
    const hold = s.setupHold;
    // An unscripted thread gives back its own first message; protojson leaves out what is empty.
    const first = hold?.first ?? (s.setupAgain ? s.firstMessage : { text: SETUP_PROMPT, composerText: "", attachments: [] });
    const message = (m: SetupMessage) => ({ text: m.text, ...(m.composerText ? { composerText: m.composerText } : {}), ...(m.attachments.length > 0 ? { attachments: m.attachments } : {}) });
    const queued = hold?.queued ?? [];
    const out = { ...(hold?.draftJson ? { draftJson: hold.draftJson } : {}), ...(s.setup?.error ? { error: s.setup.error } : {}), ...(first ? { first: message(first) } : {}), ...(queued.length > 0 ? { queued: queued.map(message) } : {}) };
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
    if (s.state === ThreadState.DISCONNECTED) throw new CommandError("refused", "thread is disconnected");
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
  /** Threads whose wakes reached the wake limit (stream_status.go wakeLimit): cleared by the user's message or a look. */
  readonly wakeLimited = new Set<string>();
  private readonly passUpOverlay = new Map<string, { question: string; raw: { status: ThreadStatus; reason: string }; app?: boolean }>();

  /** Shows a lead's status under its passed-up question's overlay (applyWaitingLocked). */
  private showPassUp(s: MockThread, pu: { question: string; raw: { status: ThreadStatus; reason: string }; app?: boolean }): void {
    const own = pu.raw.status === ThreadStatus.NEEDS_ATTENTION && /^(permission|question):/.test(pu.raw.reason);
    if (own) this.setStatus(s, pu.raw.status, pu.raw.reason);
    else {
      const tool = s.runningTool ?? s.busyTool;
      this.setStatus(s, ThreadStatus.NEEDS_ATTENTION, pu.question);
      // The raw tool stays while it is busy (runner.go publishStatus reads the raw status).
      if (pu.raw.status === ThreadStatus.BUSY) s.busyTool = busyToolFor(pu.raw.status, pu.raw.reason, tool);
    }
    s.busyUnderPassUp = !own && pu.raw.status === ThreadStatus.BUSY;
    s.appAskShown = !own && pu.app === true;
  }

  /**
   * The projector's running tool changed (a top-level tool call started or got its result, a
   * background launch launched): busy_tool follows it under the raw status (runner.go
   * publishStatus, busyToolFor). Whether busy_tool changed.
   */
  private noteTools(s: MockThread): boolean {
    s.runningTool = this.logs.busyLine(s.id, s.worktreePath);
    const raw = this.passUpOverlay.get(s.id)?.raw ?? { status: s.status, reason: s.statusReason };
    const next = busyToolFor(raw.status, raw.reason, s.runningTool);
    if (next === s.busyTool) return false;
    s.busyTool = next;
    return true;
  }

  /** Sets status and reason, stamping statusChangedAt when either changes (Thread.setStatus). */
  /** A command's question for a page's call (asks.go pageQuestion), sealed as Invoke seals its own. */
  confirmNeeded(name: string, title: string, message: string, label: string, bind: Record<string, string>, detail = ""): ConfirmNeeded {
    return sealQuestion(new ConfirmNeeded(name, title, message, label, {}, "", bind, undefined, detail), declaredCommand(name));
  }

  /**
   * What thread `id` shows over its own status (internal/store/thread/waiting.go shownLocked): a
   * worker's question or prompt passed up to it, or a request of the app's that stands on it
   * ("permission: Run …"); null for none. setStatus then sets the status under it.
   */
  overlay(id: string, question: string | null, app = false): void {
    const s = this.thread(id);
    const pu = this.passUpOverlay.get(id);
    if (question === null) {
      if (!pu) return;
      this.passUpOverlay.delete(id);
      s.busyUnderPassUp = false;
      s.appAskShown = false;
      this.setStatus(s, pu.raw.status, pu.raw.reason);
    } else {
      const next = { question, raw: pu?.raw ?? { status: s.status, reason: s.statusReason }, app };
      this.passUpOverlay.set(id, next);
      this.showPassUp(s, next);
    }
    this.publishThread(s);
  }

  setStatus(s: MockThread, status: ThreadStatus, reason: string = defaultReason(status)): void {
    s.busyTool = busyToolFor(status, reason, s.runningTool ?? s.busyTool);
    if (s.status === status && s.statusReason === reason) return;
    if (status === ThreadStatus.BUSY && s.status !== ThreadStatus.BUSY) s.turnStartedAt = new Date();
    s.status = status;
    s.statusReason = reason;
    s.statusChangedAt = new Date();
    s.statusUnset = false;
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
    // A thread is made before its first message: a long script's turns go back further than ten minutes.
    const at = this.logs.itemsOf(id)[0]?.createdAt;
    const first = at ? new Date(Number(at.seconds ?? 0n) * 1000 + Math.floor((at.nanos ?? 0) / 1e6)) : null;
    if (first !== null && first < s.createdAt) {
      s.createdAt = first;
      if (s.setup) s.setup = setupDone(first, first, [], false);
    }
    // The agents panel sketch's thread (mock/agents.ts).
    if (state === "agents") s.name = "Agents panel";
    if (state === "crashed") {
      // Claude exited before its handshake (maybeExited, !initialized): no turn ran, so no
      // transcript; a non-zero exit is "crashed" with its last stderr line, status error "did not start".
      s.lastError = CRASH_STDERR;
      s.claudeSessionId = "";
      s.contextTokens = 0;
      s.lastResultAt = null;
      this.stopThread(id, "crashed", 1, ThreadStatus.UNSPECIFIED);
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

  /** Emits FocusThread for an existing thread; `explicit` as thread.open --focus sends it. */
  focusThread(id: string, explicit = false): number {
    this.thread(id);
    return this.emit({ intent: { case: "focusThread", value: explicit ? { threadId: id, explicit } : { threadId: id } } });
  }

  /**
   * `code-foundry thread.open <id> --focus` from the CLI: the layout commit that names the tab
   * for the keyboard, then the FocusThread intent. Returns the receivers as focusThread does;
   * with none it does nothing, so that a caller can retry until a window is watching (a
   * snapshot sent to a window that subscribes later carries no keyboard).
   */
  async openFocused(id: string): Promise<number> {
    this.thread(id);
    const receivers = this.intents.size + (this.uiEventWatchers > 0 ? 1 : 0);
    if (receivers === 0) return 0;
    await this.invoke("thread.open", create(UiContextSchema, { origin: CallOrigin.CLI }), { thread: id, focus: "true" }, false, true);
    return receivers;
  }

  /**
   * Like the daemon's focusCreated: a new thread is focused unless focus=false or another
   * thread created it.
   */
  focusCreated(s: MockThread, args: Record<string, string>): void {
    if (args.focus !== "false" && !s.createdBy) this.focusThread(s.id);
  }

  /**
   * An intent as a command emits it, to WatchIntents watchers and EventService watchers with
   * UI. Returns the receivers as the daemon's bus counts them: each WatchIntents stream, and
   * the events hub's one subscription while any events stream wants UI intents.
   */
  emit(intent: UiIntentInit): number {
    this.missedCloses.saw(intent);
    return this.intents.publish(intent) + (this.uiEventWatchers > 0 ? 1 : 0);
  }

  /** command.EmitTo: sends the intent and reports the app windows (mock/emit.ts). */
  emitTo(intent: UiIntentInit): EmitResult {
    this.emit(intent);
    return new EmitResult(this.clients.windows());
  }

  /** thread.newID: s- and six random bytes in hex, fixed until createThread takes it. */
  private upcomingThreadId(): string {
    return (this.upcomingId ||= `s-${randomBytes(6).toString("hex")}`);
  }

  /**
   * A new thread in STARTING, its setup only Claude's start, run at once. Unnamed for ~1s,
   * then named `pendingName` (the daemon names it in the background), connected a few ms after spawn.
   */
  createThread(projectId: string, path: string, model: string, effort: string, extra: Partial<MockThread> = {}): MockThread {
    const s = this.openThread(projectId, path, model, effort, extra);
    this.startClaude(s);
    return s;
  }

  /**
   * Create's commit (internal/store/thread/setup_run.go beginSetup): the thread listed at
   * once, STARTING and busy "setting up", its setup running with the planned steps pending
   * (setupSteps) and its first message written. One whose worktrees are still to be made has
   * no cwd yet (path ""). The setup's run publishes each step (runSetup); startClaude ends it.
   * A fork (extra.setup null) has no setup and no status: nothing is published before spawn's commit.
   */
  private openThread(projectId: string, path: string, model: string, effort: string, extra: Partial<MockThread>, plan: readonly PlannedStep[] = [], background = false): MockThread {
    const id = this.upcomingThreadId();
    this.upcomingId = "";
    const now = new Date();
    // No conversation is saved until Claude writes its transcript (the first turn; World.logs' setStatus).
    const fork = extra.setup === null;
    const setup = fork ? { status: ThreadStatus.UNSPECIFIED, statusReason: "" } : { status: ThreadStatus.BUSY, statusReason: "setting up", setup: setupPlanned(now, plan, background) };
    const s = this.addThread({ id, projectId, worktreePath: path, name: "", model, effort, state: ThreadState.STARTING, nameIn: 1, pendingName: `thread-${id}`, createdAt: now, claudeSessionId: "", ...extra, ...setup });
    // Only the namer's title sets auto_named (a fork's is its parent's).
    if (extra.autoNamed === undefined) s.autoNamed = false;
    // Unplaced: no checkout is recorded until the placement lands.
    if (!path) s.checkoutPaths = {};
    this.logs.noCommandsYet(id);
    // provisional.go: a thread with a first message and no name is named from it at once, until the namer's title lands.
    const first = s.firstMessage;
    const cut = !s.name && first ? provisionalName(first.composerText, first.text) : "";
    if (cut) {
      s.name = cut;
      s.autoNamed = false;
      s.nameProvisional = true;
    }
    // Create writes the first message as sent at once; it goes out after the handshake.
    if (first) {
      this.logs.send(id, first.text, first.attachments, first.composerText, { first: true });
      linkArtifactTags(this, id, first.composerText);
    }
    if (!fork) this.publishThread(s);
    return s;
  }

  /** A step of s's setup edited and published, as the daemon's tracker does (setupTracker.edit). */
  private stepSetup(s: MockThread, kind: ThreadSetupStepKind, projectId: string, edit: StepEdit): void {
    if (!s.setup) return;
    s.setup = setupStep(s.setup, kind, projectId, edit);
    this.publishThread(s);
  }

  /** The branch named (setupTracker.named): the name step ends, and every worktree step goes on that branch. */
  private nameSetup(s: MockThread, branch: string, existing: boolean): void {
    this.stepSetup(s, ThreadSetupStepKind.NAME, "", { do: "begin" });
    if (!s.setup) return;
    s.setup = setupOnBranch(s.setup, branch);
    this.stepSetup(s, ThreadSetupStepKind.NAME, "", { do: "end", status: ThreadSetupStepStatus.DONE, fields: { branch, ...(existing ? { existing } : {}) } });
  }

  /**
   * What placeThreadWorktrees will do for each git member, in id order: the base its prefetch
   * fetches ("": nothing to fetch, as with no origin or a branch that exists), and whether it
   * makes a worktree (none: the branch's worktree is there already).
   */
  private worktreeWork(members: readonly { project: MockProject; base: string }[], branch: string, fromOrigin: boolean): { id: string; fetch: string; make: boolean; prefetch: boolean }[] {
    const existing = this.branchExists(members.map((m) => m.project), branch);
    return members
      .filter(({ project: p }) => p.git !== false)
      .sort((a, b) => (a.project.id < b.project.id ? -1 : a.project.id > b.project.id ? 1 : 0))
      .map(({ project: p, base }) => {
        const make = !p.worktrees.some((w) => !w.isMain && w.branch === branch);
        // startPrefetches: none at all off origin or for a branch that exists.
        const prefetch = fromOrigin && !existing;
        return { id: p.id, fetch: make && prefetch ? this.startPoint(p, base, fromOrigin).fetched : "", make, prefetch };
      });
  }

  /** Whether s's setup has a step of kind for project id. */
  private hasStep(s: MockThread, kind: ThreadSetupStepKind, id: string): boolean {
    return (s.setup?.steps ?? []).some((st) => st.kind === kind && (st.projectId ?? "") === id);
  }

  /**
   * placeWorktrees' first moment (placement.go): every member's prefetch starts at once
   * (startPrefetches; one with nothing to fetch drops its step, setupTracker.fetched), and a
   * member with no fetch to wait for starts adding its worktree (makeWorktrees, in parallel).
   */
  private stepsFetching(s: MockThread, work: ReturnType<World["worktreeWork"]>): void {
    for (const w of work) {
      if (w.fetch) this.stepSetup(s, ThreadSetupStepKind.FETCH, w.id, { do: "begin" });
      else if (w.prefetch && this.hasStep(s, ThreadSetupStepKind.FETCH, w.id)) this.stepSetup(s, ThreadSetupStepKind.FETCH, w.id, { do: "drop" });
    }
    for (const w of work) if (w.make && !w.fetch) this.stepSetup(s, ThreadSetupStepKind.WORKTREE, w.id, { do: "begin" });
  }

  /**
   * The fetches end (WorktreeFetchEnded, then the fetched edit, published again): each member
   * adds its worktree, or drops its steps when its worktree is there (nothingToMake).
   */
  private stepsAdding(s: MockThread, work: ReturnType<World["worktreeWork"]>): void {
    for (const w of work) {
      if (w.fetch) {
        this.stepSetup(s, ThreadSetupStepKind.FETCH, w.id, { do: "end", status: ThreadSetupStepStatus.DONE, fields: { ref: w.fetch } });
        this.publishThread(s);
      }
      if (w.make && w.fetch) this.stepSetup(s, ThreadSetupStepKind.WORKTREE, w.id, { do: "begin" });
      if (!w.make && s.setup) {
        s.setup = setupStep(setupStep(s.setup, ThreadSetupStepKind.FETCH, w.id, { do: "drop" }), ThreadSetupStepKind.WORKTREE, w.id, { do: "drop" });
        this.publishThread(s);
      }
    }
  }

  /** Each worktree made (setupTracker.made): a fetch still pending goes, the step ends with its start point and branch. */
  private stepsMade(s: MockThread, work: ReturnType<World["worktreeWork"]>, ran: readonly RanStep[]): void {
    for (const w of work) {
      const made = ran.find((r) => r.kind === ThreadSetupStepKind.WORKTREE && r.projectId === w.id);
      if (!made || !s.setup) continue;
      const pending = (s.setup.steps ?? []).some((st) => st.kind === ThreadSetupStepKind.FETCH && st.projectId === w.id && st.status === ThreadSetupStepStatus.PENDING);
      if (pending) s.setup = setupStep(s.setup, ThreadSetupStepKind.FETCH, w.id, { do: "drop" });
      this.stepSetup(s, ThreadSetupStepKind.WORKTREE, w.id, { do: "end", status: ThreadSetupStepStatus.DONE, fields: { ref: made.ref ?? "", branch: made.branch ?? "" } });
    }
  }

  /**
   * Claude started after the setup (runSetup's end): the start step runs, then spawn's commit
   * ends the setup. With a first prompt the thread is on that turn already; without one the
   * fresh process has no status until its handshake (StatusUnknown). Connected a few ms later (handshakeLater).
   */
  private startClaude(s: MockThread): void {
    this.stepSetup(s, ThreadSetupStepKind.START, "", { do: "begin" });
    if (s.setup) s.setup = setupEnded(s.setup);
    if (s.firstMessage) this.setStatus(s, ThreadStatus.BUSY, "working");
    else this.setStatus(s, ThreadStatus.UNSPECIFIED, "");
    s.lastActivityAt = new Date();
    this.publishThread(s);
    this.handshakeLater(s);
  }

  /**
   * A setup that failed (setup_run.go): a creator that waited gets the error and the thread
   * goes as if never made (discardCreate: no tombstone); a background one stays, failed, for
   * Try again or Discard.
   */
  /** makeWorktrees: a main checkout on the branch, or its default path holding another branch, refuses the lot before a worktree step begins. */
  private refusePlacement(projects: readonly MockProject[], branch: string): void {
    const gitIds = projects.filter((p) => p.git !== false).map((p) => p.id);
    const refused = gitIds.length > 0 ? this.checkPlacement(gitIds, branch, false).members.filter((m) => m.outcome === PlacementOutcome.REFUSED) : [];
    if (refused.length > 0) throw new CommandError("refused", refused.map((m) => ("message" in m ? m.message : "")).join("\n"));
  }

  /** A background setup run (setup.go's stage): Create does not wait for it; thread.restart runs it again. */
  private runInBackground(s: MockThread, run: () => Promise<void>): void {
    s.setupAgain = run;
    void run().catch(() => undefined);
  }

  /** Whether the setup named its branch already (a retried run goes on after it: setupResume.named). */
  private named(s: MockThread): boolean {
    return s.setup?.steps?.find((st) => st.kind === ThreadSetupStepKind.NAME)?.status === ThreadSetupStepStatus.DONE;
  }

  private failCreate(s: MockThread, err: unknown, background: boolean): void {
    if (err === SETUP_HALTED) return; // cancelled: CancelSetup settled it
    // The setup keeps the store's error; the "failed precondition: " code prefix is the API's (Create's answer).
    const why = (err instanceof Error ? err.message : String(err)).replace(/^failed precondition: /, "");
    if (!s.setup || !this.threads.has(s.id)) throw err;
    // A worktree that could not be made fails its step (setupTracker.worktreeFailed), a start that could not run the start step.
    const add = s.setup.steps?.find((st) => st.kind === ThreadSetupStepKind.WORKTREE && st.status !== ThreadSetupStepStatus.DONE);
    if (add) s.setup = setupStep(s.setup, ThreadSetupStepKind.WORKTREE, add.projectId ?? "", { do: "begin" });
    // A waited setup's step ends alone; its record goes with the thread.
    s.setup = setupFailed(s.setup, why, background);
    if (!background) {
      this.publishThread(s);
      this.threads.delete(s.id);
      this.threadListEvents.publish({ event: { case: "removedId", value: s.id } });
      throw err;
    }
    const row = setupRowState(ThreadSetupPhase.FAILED);
    s.state = row.state;
    this.setStatus(s, row.status, row.reason);
    s.disconnectReason = row.reason;
    s.lastError = why;
    this.publishThread(s);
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
  putAwayFirst(id: string, next: string | undefined, kind: "close" | "snooze"): void {
    if (!next) return;
    const st = this.layout.state();
    const open = st.spaces.some((sp) => layoutPanes(sp.root).some((p) => (p.tabs ?? []).some((tb) => tb.kind === "thread" && tb.thread === id)));
    if (!open || st.threads?.[id]?.snoozed === true) return;
    if (kind === "snooze") this.layout.threadSnoozed(id, next);
    else this.layout.apply({ op: "close_thread", thread: id, next, next_only: true });
  }

  /** ids with the thread whose tab has the focus last (Go's focusedLast), when the window sent a next thread. */
  focusedLast(ids: string[], next: string | undefined): string[] {
    if (!next) return ids;
    const st = this.layout.state();
    const sp = st.spaces.find((x) => x.id === st.current_space);
    const pane = sp ? layoutPanes(sp.root).find((p) => p.id === sp.focus) : undefined;
    const front = pane?.tabs?.find((tb) => tb.id === pane.active);
    const f = front?.kind === "thread" ? (front.thread ?? "") : "";
    return ids.includes(f) ? [...ids.filter((x) => x !== f), f] : ids;
  }

  /** Removes one thread: closes Claude, removes its shells, stops its background runs, forgets it. */
  removeOne(s: MockThread): void {
    this.requests.dropThread(s.id); // before its shells go (appask.go)
    if (s.state !== ThreadState.DISCONNECTED) {
      // Closed first, as an archive closes it: watchers see the cut turn before the thread goes.
      this.logs.closeCut(s.id);
      this.stopThread(s.id, "closed", 0);
    }
    this.closeShells((l) => l[LABEL_THREAD] === s.id);
    this.actions.stopBackground((r) => r.threadId === s.id);
    this.threads.delete(s.id);
    // Manager.Remove: its usage retires into the ledger and a tombstone stays for a day.
    const { costUsd, unpriced } = usageFields(s.usage);
    this.removedThreads.set(s.id, {
      id: s.id,
      name: s.name,
      createdBy: s.createdBy,
      labels: [...s.labels],
      projectId: s.projectId,
      ...(s.report ? { reportStatus: s.report.status, reportSummary: s.report.summary, reportData: s.report.data, reportAt: timestampFromDate(s.report.at) } : {}),
      removedAt: timestampFromDate(new Date()),
      costUsd,
      unpriced,
      budgetUsd: s.budgetUsd ?? 0,
      removedAtMs: Date.now(),
      createdAt: s.createdAt,
      worktreePath: s.worktreePath,
      workspaceId: s.workspaceId,
      owner: s.owner,
    });
    retire(this.retired, s.usage);
    this.threadListEvents.publish({ event: { case: "removedId", value: s.id } });
    // The daemon's startNotificationThreads: a removed thread's notifications are withdrawn.
    this.notifications.threadGone(s.id);
    if (s.usage.length > 0) this.threadListEvents.publish({ event: { case: "retiredUsage", value: { buckets: retiredUsage(this.retired) } } });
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

  /** Archives one thread (no cascade): closes Claude, removes its shells, stops its background runs, unpins, unsnoozes, stamps it. */
  archiveOne(s: MockThread): void {
    if (s.state !== ThreadState.DISCONNECTED) {
      // A turn the close cuts off reads idle "archived", not error "interrupted" (putaway.go).
      const cut = this.logs.closeCut(s.id);
      this.stopThread(s.id, "closed", 0);
      if (cut) this.setStatus(s, ThreadStatus.IDLE, "archived");
    }
    this.closeShells((l) => l[LABEL_THREAD] === s.id);
    this.actions.stopBackground((r) => r.threadId === s.id);
    s.pinned = false;
    s.archivedAt ??= new Date();
    s.snoozedUntil = null;
    s.savedAt = null;
    this.clearWake(s);
    // After the stop's settled requests withdraw theirs (requestSettled runs first in the daemon too).
    queueMicrotask(() => {
      this.logs.putAwayPassUps(s.id);
    });
    // dropAppAsks: what it asked the user is withdrawn, before its shells go.
    this.requests.dropThread(s.id);
    this.publishThread(s);
    this.cleanLeftCheckouts(s);
  }

  /**
   * The daemon's archive cleaner (internal/daemon/cleanup_archived.go, project.ArchivedVerdict),
   * after s was archived or removed: each worktree-mode checkout of s the app made, on a branch,
   * clean, with no operation in progress and nothing else holding it (cleanupHold), is removed.
   * Never its branch, which stays a local branch.
   */
  cleanLeftCheckouts(s: MockThread): void {
    for (const c of this.checkoutsOf(s)) {
      if (!c.worktreeMode || c.missing || !c.path) continue;
      const project = this.projects.get(c.projectId);
      const w = project?.worktrees.find((x) => x.path === c.path);
      if (!project || !w || w.isMain || !managed(w) || w.status.operation || w.detached || !w.branch || w.status.error) continue;
      const st = w.status;
      if (st.dirty || st.staged + st.modified + st.untracked + (st.conflicted ?? 0) > 0 || this.cleanupHold(w.path)) continue;
      this.dropWorktree(w.path);
      project.branches = [...new Set([...(project.branches ?? []), w.branch])];
    }
  }

  /** The daemon's clearSnoozeEnded: a woken thread's "snooze ended" becomes idle "at prompt"; whether it did. */
  clearWake(s: MockThread): boolean {
    if (s.status !== ThreadStatus.NEEDS_ATTENTION || s.statusReason !== "snooze ended") return false;
    this.setStatus(s, ThreadStatus.IDLE, "at prompt");
    return true;
  }

  /**
   * thread.snooze (POST /__mock/thread/snooze does what the CLI does). A snooze only hides the
   * thread: Claude, its shells, its background runs and its pin stay as they are; it is unarchived
   * and the wake time set (a re-snooze replaces it); null unsnoozes (no attention). Returns the
   * message.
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
  recentSnoozePlugins: string[] = [];

  /**
   * thread.snooze-options: the thread's linked pull requests that are open and not drafts,
   * newest first, each with the events still pending (no checks finish once its checks are
   * done, no reviewed once approved); the running plugins' wake sources; the recent plugin
   * sources. A linked pull request the GitHub mock does not hold is taken as open with checks
   * running.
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
        const conditions = open ? SNOOZE_PR_EVENTS.map((e) => e.condition).filter((c) => !(c === "checks-done" && checksDone) && !(c === "review" && approved)) : [];
        return { target: `${l.slug.toLowerCase()}#${String(l.number)}`, number: l.number, title: pr?.title ?? `Pull request ${String(l.number)}`, conditions };
      })
      .filter((p) => p.conditions.length > 0)
      .sort((a, b) => b.number - a.number);
    const plugins = this.plugins.wakeSources().map((p) => ({ ...p, args: {} }));
    return { pullRequests, plugins, recentPlugins: [...this.recentSnoozePlugins] };
  }

  /**
   * thread.snooze with until-pr/on or until-plugin: a save for later that the event ends. What
   * the thread cannot wait on now is refused as the daemon refuses it (an event already true, a
   * closed pull request, an unknown source). Returns the message.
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
      const condition = args.on || "checks-done";
      const want = pr.startsWith("#") ? pr : `#${pr.split("#").pop() ?? ""}`;
      const p = evs.pullRequests.find((x) => x.target === pr.toLowerCase() || `#${String(x.number)}` === want);
      const words = SNOOZE_PR_EVENTS.find((e) => e.condition === condition);
      if (!p || !words) throw new CommandError("refused", `failed precondition: ${pr} is not an open pull request of this thread`);
      if (!p.conditions.includes(condition)) throw new CommandError("refused", `failed precondition: checks on #${String(p.number)} already finished; there is nothing to wait for`);
      const n = `#${String(p.number)}`;
      ev = { kind: "pr", target: p.target, condition, args: {}, title: p.title, pluginName: "", label: `${n} ${words.label}`, waitingFor: words.waiting(n), since: new Date() };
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
      backgroundWork: t.wakePending === true || this.logs.shellsOf(t.id) > 0 || agentCounts(this.logs.agentRunsOf(t.id)).backgroundAgentsRunning > 0,
      pendingMove: t.pendingMove !== null || t.pendingWorktreePath !== "" || t.reseedPending === true,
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
   * process, STARTING until the handshake (handshakeLater), back in the thread list; the status it
   * persisted is replaced by busy "working" at once. `ready` runs once Claude is up; a
   * thread already starting (or stopping: the mock just starts it again) queues it.
   */
  startThread(id: string, ready: () => void): void {
    const s = this.thread(id);
    s.onReady.push(ready);
    if (s.state === ThreadState.STARTING) return;
    s.state = ThreadState.STARTING;
    // A message starts a turn: the saved status is replaced at once, like the daemon.
    this.setStatus(s, ThreadStatus.BUSY, "working");
    s.disconnectReason = "";
    s.exitCode = 0;
    s.lastError = "";
    s.lastActivityAt = new Date();
    this.publishThread(s);
    this.handshakeLater(s);
  }

  /**
   * Claude answered the handshake: CONNECTED (onInitialized's commit, with the activity it
   * read), the first message delivered (stream.go deliver), then the status Claude's idle
   * state gives, published after the runner's debounce. A message waiting for the handshake
   * keeps it busy: the reply follows.
   */
  private connect(s: MockThread): void {
    s.state = ThreadState.CONNECTED;
    s.lastActivityAt = new Date();
    const first = s.firstMessage;
    s.firstMessage = null;
    if (first) {
      s.turnStartedAt = new Date();
      this.logs.replyFirst(s.id);
    }
    this.logs.handshake(s.id);
    this.publishThread(s);
    if (s.onReady.length === 0 && !first && (s.status !== ThreadStatus.IDLE || s.statusReason !== "at prompt")) {
      const start = s.startSeq;
      const was = `${String(s.status)} ${s.statusReason}`;
      setTimeout(() => {
        // Anything that changed the status since (a message, a request) is the status now.
        if (this.threads.get(s.id) !== s || s.startSeq !== start || s.state !== ThreadState.CONNECTED || `${String(s.status)} ${s.statusReason}` !== was) return;
        this.setStatus(s, ThreadStatus.IDLE);
        this.publishThread(s);
      }, STATUS_DEBOUNCE_MS);
    }
    // A stopped thread started by a message: the reply follows now.
    const ready = s.onReady;
    s.onReady = [];
    for (const f of ready) f();
  }

  /**
   * A spawned Claude answers the handshake startDelayMs later (connect). While it has not,
   * the runner's first tick publishes Unknown "starting" (stream_status.go), unless a message
   * waits for it (busy "working"). A held thread (POST /__mock/thread/hold) connects on the
   * clock once it is let go.
   */
  private handshakeLater(s: MockThread): void {
    s.settleIn = 0;
    const start = (s.startSeq ?? 0) + 1;
    s.startSeq = start;
    const gen = this.generation;
    const live = () => gen === this.generation && this.threads.get(s.id) === s && s.startSeq === start && s.state === ThreadState.STARTING;
    setTimeout(() => {
      if (!live()) return;
      if (s.held) s.settleIn = 1;
      else this.connect(s);
    }, this.startDelayMs);
    setTimeout(() => {
      if (!live() || s.status !== ThreadStatus.UNSPECIFIED || s.statusReason !== "") return;
      s.statusReason = "starting";
      s.statusChangedAt = new Date();
      s.lastActivityAt = new Date();
      this.publishThread(s);
    }, FIRST_TICK_MS);
  }

  /**
   * setLive's wait: a starting process takes a control request (a model, a mode, an MCP
   * check, an interrupt) once it answered the handshake. A reserved start (a setup under
   * way) is not waited for: its caller refuses it first.
   */
  async untilStarted(id: string): Promise<void> {
    const gen = this.generation;
    // The runner's StartTimeout (15 s) bounds a start the daemon waits on.
    for (const until = Date.now() + 15_000; Date.now() < until; ) {
      const s = this.threads.get(id);
      if (!s || s.state !== ThreadState.STARTING || s.setup?.phase === ThreadSetupPhase.RUNNING || gen !== this.generation) return;
      await sleep(5);
    }
  }

  /** archiveInterrupts over the thread's own background agents and shells. */
  private interrupts(s: MockThread): { why: string; ends: string } {
    const { backgroundAgentsRunning } = agentCounts(this.logs.agentRunsOf(s.id));
    return archiveInterrupts(s, backgroundAgentsRunning, this.logs.shellsOf(s.id));
  }

  private tickThreads(): void {
    for (const s of this.threads.values()) {
      if (s.held) continue;
      if (s.snoozedUntil !== null && s.snoozedUntil.getTime() <= Date.now()) this.wakeThread(s.id);
      // A queued run-in: the daemon sends set_cwd once the thread is idle.
      if (s.pendingWorktreePath && !s.pendingMove && s.status !== ThreadStatus.BUSY && --s.moveIn <= 0) this.applyMove(s);
      // A thread.move queued mid-turn: it lands once the turn ended (World.moveThread).
      if (s.landMove && s.status !== ThreadStatus.BUSY && --s.moveIn <= 0) s.landMove();
      // maybeReseed: a pending reseed stops Claude once nothing holds it (no turn, no open request, started).
      if (s.reseedPending && s.state === ThreadState.CONNECTED && !this.logs.isRestarting(s.id) && s.status !== ThreadStatus.BUSY && !/^(permission|question):/.test(s.statusReason)) {
        s.reseedPending = false;
        this.stopThread(s.id, "reseed", 0);
        continue;
      }
      // threads.auto_name off: the namer refuses (settingsNamer's errAutoNameOff) and the name stays as it is.
      // The namer takes seconds: its countdown starts once a setup is over (a mock setup takes a moment).
      if (s.nameIn > 0 && s.setup?.phase !== ThreadSetupPhase.RUNNING && --s.nameIn === 0 && (!s.name || s.nameProvisional) && this.settings.value("threads.auto_name") !== "false") {
        // applyNamerTitle: the title replaces a provisional name.
        s.name = s.pendingName;
        s.autoNamed = true;
        s.nameProvisional = false;
        this.publishThread(s);
      }
      if (s.settleIn > 0 && --s.settleIn === 0) {
        if (s.state === ThreadState.STARTING) {
          this.connect(s);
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

  private addTerm(o: { id: string; argv: string[]; cwd: string; title: string; kind: Kind; labels: Record<string, string>; startedAt?: Date; cols?: number; rows?: number }): MockTerm {
    const t: MockTerm = {
      id: o.id,
      argv: o.argv,
      cwd: o.cwd,
      cols: o.cols ?? 120,
      rows: o.rows ?? 36,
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
    // startAutoTidy: the daemon's auto-tidy runs every SnoozeCheckInterval (30 s); with both settings off (the default) it does nothing.
    if (this.seconds % 30 === 0) this.autoTidy();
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
    this.textChanged();
  }

  private textChanged(): void {
    if (this.printing || this.printed.size === 0) return;
    this.printing = true;
    setTimeout(() => {
      this.printing = false;
      this.printed.publish(null);
    }, 100);
  }

  /** Program output on a terminal, as if its process printed it (mock-only). */
  print(id: string, text: string): void {
    this.output(this.term(id), text);
  }

  /**
   * A program printing `line` as fast as it can (`yes`), until the shell reads ^C (mock-only):
   * 64 KiB (the daemon's largest output event) a millisecond, several times what xterm parses, so
   * the GUI falls behind as it does on a real flood.
   */
  flood(id: string, line: string): void {
    const t = this.term(id);
    if (t.flood || !line) return;
    const chunk = line.repeat(Math.ceil((64 << 10) / line.length));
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
    if (!t) throw new CommandError("notfound", `terminal not found: ${id}`);
    return t;
  }

  /** Store.List: every terminal by start time, then id. */
  terminalList(): TerminalInit[] {
    return [...this.terms.values()].sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((t) => this.terminalMsg(t));
  }

  /** The raw output that makes what a terminal shows. */
  terminalOutput(t: MockTerm): string {
    return t.altScreen ? topFrame(t.tick, t.cols, t.rows) : t.history;
  }

  snapshot(t: MockTerm): AttachEventInit {
    let data = `\x1b[0m${t.history}`;
    if (t.altScreen) data += ENTER_ALT + topFrame(t.tick, t.cols, t.rows);
    return { event: { case: "snapshot", value: { data: enc.encode(data), cols: t.cols, rows: t.rows, altScreen: t.altScreen } } };
  }

  /** Store.Create: a terminal 80x24 unless a size is given. */
  create(argv: string[], cwd: string, labels: Record<string, string>, kind: Kind, size: { cols?: number; rows?: number } = {}): MockTerm {
    const id = `t-${randomBytes(6).toString("hex")}`;
    const t = this.addTerm({ id, argv, cwd, title: "", kind, labels, cols: size.cols || 80, rows: size.rows || 24 });
    this.publishTerm(t);
    return t;
  }

  write(id: string, data: Uint8Array): void {
    const t = this.term(id);
    const text = new TextDecoder().decode(data);
    this.writes.push({ id, data: text });
    if (t.state !== TerminalState.RUNNING) throw new CommandError("refused", "terminal has exited");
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
          // mock/shellLine.ts: builtins print, sleep is a foreground job until it ends (then the
          // last command, as the process table reads it), an unknown command runs nothing.
          const ran = shellLine(cmd);
          const play = (step: ShellStep) => {
            if (step.text) this.output(t, step.text);
            if (step.foreground !== undefined) {
              if (t.foreground) t.lastCommand = t.foreground;
              t.foreground = step.foreground;
              this.publishTerm(t);
            }
          };
          for (const step of ran.steps.filter((x) => x.at === 0)) {
            if (step.text) out += step.text;
            if (step.foreground !== undefined) play({ at: 0, foreground: step.foreground });
          }
          if (ran.end === 0) out += prompt(t.liveCwd);
          else {
            // Not after the terminal went (closed, or the mock was reset): its steps end with it.
            const live = () => this.terms.get(t.id) === t && t.state === TerminalState.RUNNING;
            for (const step of ran.steps.filter((x) => x.at > 0))
              setTimeout(() => {
                if (live()) play(step);
              }, step.at);
            setTimeout(() => {
              if (live()) this.output(t, prompt(t.liveCwd));
            }, ran.end);
          }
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
    if (cols === 0 || rows === 0 || cols > MAX_DIMENSION || rows > MAX_DIMENSION) throw new CommandError("invalid", `invalid terminal spec: size ${String(cols)}x${String(rows)}`);
    const t = this.term(id);
    if (t.cols === cols && t.rows === rows) return;
    t.cols = cols;
    t.rows = rows;
    t.attach.publish({ event: { case: "resized", value: { cols, rows } } });
    this.textChanged();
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
    // Attach streams stay open after the exit (a later resize still arrives); they end when it is removed.
    t.attach.publish({ event: { case: "exited", value: { exitCode: code } } });
    this.publishTerm(t);
    // An action run's terminal: its run finishes with this code (the terminal stays, EXITED).
    this.actions.terminalExited(id, code);
    // A command that the user allowed a thread: the thread is told how it ended.
    this.requests.terminalExited(id, code);
    // A skill's setup script: exit 0 is setup done (the daemon's skill_setup_exits.go).
    if (t.labels[LABEL_KIND] === KIND_SETUP) this.skills.setupExited(t.labels.skill ?? "", code);
    // Like the daemon's shell reaper: a shell terminal.new started is removed once it exits.
    if (t.labels[LABEL_KIND] === KIND_SHELL && !keep) this.remove(id);
  }

  /**
   * Store.Kill: SIGHUP, which ends the program (129), or, for one that ignores it (an action
   * run's script that says so), SIGKILL (137) after the grace period. An exited terminal is
   * left as it is. Resolves once it has exited.
   */
  hangup(id: string): Promise<void> {
    const t = this.term(id);
    if (t.state !== TerminalState.RUNNING) return Promise.resolve();
    const grace = this.actions.hangupGraceMs(id);
    if (grace === 0) {
      this.kill(id);
      return Promise.resolve();
    }
    const gen = this.generation;
    return new Promise((done) => {
      setTimeout(() => {
        if (gen === this.generation && this.terms.get(id) === t) this.kill(id, 137);
        done();
      }, grace);
    });
  }

  /**
   * CloseShell (terminal.remove): a shell's or an action run's terminal
   * killed as Store.Kill does, then removed once it has exited. Any other terminal is refused.
   */
  async close(id: string): Promise<void> {
    const t = this.terms.get(id);
    if (!t) throw new CommandError("notfound", `close terminal ${id}: terminal not found: ${id}`);
    if (!isPanel(t.labels)) throw new CommandError("refused", `close terminal ${id}: not a shell terminal`);
    await this.hangup(id);
    if (this.terms.get(id) === t) this.remove(id);
  }

  /** Closes every running or exited shell or action terminal whose labels match (thread or worktree removal). */
  private closeShells(match: (labels: Record<string, string>) => boolean): void {
    for (const t of [...this.terms.values()]) {
      if (isPanel(t.labels) && match(t.labels) && this.terms.has(t.id)) void this.close(t.id).catch(() => undefined);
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
    if (ctx?.activeThreadId || ctx?.activeWorktreePath) {
      const o = shellOwner(this, ctx, "", "", "");
      labels = shellLabels(o.thread, o.project, o.worktree);
    }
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
   * A daemon restart as the GUI sees it: every shell is gone (the daemon prunes them) with
   * no `removed` events, and the event streams end, so the GUI reconnects and learns it
   * from the terminal source's snapshot. Threads stay, stopped; other terminals stay. The shells the layout
   * holds come back fresh (the daemon's termsave and layout_restore.go): see restoreShown.
   */
  restartDaemon(): void {
    // The unsaved text was in its memory alone.
    this.files?.unsaved.reset();
    // The daemon's streams end as it stops: a watch learns the cut from its next snapshot.
    this.logs.endWatches();
    // Manager.Shutdown: nothing fires while it stops (a thread wake is recorded for the next
    // start) and the held wakes are recorded too (subscriptions_restart.go).
    stopWakes(this);
    // runner.shutdown: every Claude process goes with the daemon; a turn running is
    // interrupted, and the thread disconnects "daemon stopped". One that had filed its final
    // report after its last message finished: needs attention "finished" (restartcut.go).
    for (const s of this.threads.values()) {
      if (s.state === ThreadState.DISCONNECTED) continue;
      if (this.logs.restartCut(s.id, s.report) && s.status === ThreadStatus.BUSY) this.setStatus(s, ThreadStatus.NEEDS_ATTENTION, "finished");
      this.logs.orphanBackground(s.id, "the daemon stopped");
      this.stopThread(s.id, "daemon stopped", 0);
    }
    const saved: { id: string; shell: SavedShell }[] = [];
    for (const t of [...this.terms.values()]) {
      if (!isPanel(t.labels)) continue;
      if (t.labels[LABEL_KIND] === KIND_SHELL) saved.push({ id: t.id, shell: { labels: { ...t.labels }, cwd: t.liveCwd || t.cwd, foreground: t.foreground } });
      this.terms.delete(t.id);
      t.attach.publish("end");
    }
    this.actions.restart();
    this.searches.restarted();
    // The updater starts again as a new daemon's does (from the install on disk).
    this.update.comeBack();
    this.ember.endAll();
    // The plugins stop with it, and the pages on screen lose what their documents held.
    this.plugins.daemonRestarted();
    // A new instance: a new epoch and numbering (the GUI reloads its schema), pid and uptime.
    this.events.restart();
    this.termEvents.endAll();
    this.logs.renumber();
    this.startedAt = Date.now();
    this.pid += 1;
    this.loadSaved(saved);
    this.restoreShown(true);
    // The new daemon is up: the wakes the restart owes (DeliverRestartWakes).
    deliverRestartWakes(this);
  }

  /** Shells a previous instance left that wait for a fresh one: a held tab's, by its old terminal id, and an open quick terminal's, by thread. */
  private pendingShells = new Map<string, SavedShell>();
  private pendingQuick = new Map<string, SavedShell>();

  /** Tabs of the layout showing terminal id. */
  private terminalTabs(id: string): { space: string; pane: string; tab: string; active: boolean }[] {
    const out: { space: string; pane: string; tab: string; active: boolean }[] = [];
    for (const sp of this.layout.state().spaces)
      for (const p of layoutPanes(sp.root))
        for (const tab of p.tabs ?? []) if (tab.kind === "terminal" && tab.params?.terminal === id) out.push({ space: sp.id, pane: p.id, tab: tab.id, active: p.active === tab.id && p.collapsed !== true });
    return out;
  }

  /** loadSaved: which held terminals and open quick terminals wait for a fresh shell. */
  private loadSaved(saved: { id: string; shell: SavedShell }[]): void {
    this.pendingShells.clear();
    this.pendingQuick.clear();
    const st = this.layout.state();
    for (const { id, shell } of saved) {
      const th = shell.labels[LABEL_THREAD] ?? "";
      if (th && shell.labels.slot === "quick") {
        if (st.threads?.[th]?.quick?.open === true) this.pendingQuick.set(th, shell);
      } else if (this.terminalTabs(id).length > 0) this.pendingShells.set(id, shell);
    }
  }

  /**
   * restoreShown: the waiting shells on screen start. At the restart every waiting tab of the
   * current space does; after it, a tab when it is shown (the active tab of an expanded pane
   * of the current space), and a quick terminal when its thread's tab is. What the layout no
   * longer holds stops waiting.
   */
  private restoreShown(atStart: boolean): void {
    if (this.pendingShells.size === 0 && this.pendingQuick.size === 0) return;
    const st = this.layout.state();
    for (const id of [...this.pendingShells.keys()]) if (this.terminalTabs(id).length === 0) this.pendingShells.delete(id);
    for (const th of [...this.pendingQuick.keys()]) if (st.threads?.[th]?.quick?.open !== true) this.pendingQuick.delete(th);
    const sp = st.spaces.find((x) => x.id === st.current_space);
    if (!sp) return;
    const tabs: { tab: string; old: string; thread: string }[] = [];
    const quick: string[] = [];
    for (const p of layoutPanes(sp.root)) {
      for (const tab of p.tabs ?? []) {
        const shown = p.collapsed !== true && tab.id === p.active;
        const old = tab.params?.terminal ?? "";
        if (tab.kind === "terminal" && this.pendingShells.has(old) && (atStart || shown)) tabs.push({ tab: tab.id, old, thread: tab.thread ?? "" });
        if (tab.kind === "thread" && this.pendingQuick.has(tab.thread ?? "") && shown) quick.push(tab.thread ?? "");
      }
    }
    for (const x of tabs) {
      const s = this.pendingShells.get(x.old);
      this.pendingShells.delete(x.old);
      if (!s) continue;
      const spec = this.restoreSpec(x.thread || (s.labels[LABEL_THREAD] ?? ""), s, false);
      if (!spec) {
        this.layout.apply({ op: "close_tab", tab: x.tab });
        continue;
      }
      const t = this.create([...DEFAULT_SHELL], spec.cwd, spec.labels, "shell");
      // replace_terminal with the old shell's foreground command as the tab's "Run again" line.
      this.layout.apply({ op: "replace_terminal", old: x.old, new: t.id, ...(s.foreground ? { ran: s.foreground } : {}) });
    }
    for (const th of quick) {
      const s = this.pendingQuick.get(th);
      this.pendingQuick.delete(th);
      if (!s) continue;
      const running = [...this.terms.values()].some((t) => t.state === TerminalState.RUNNING && t.labels[LABEL_THREAD] === th && t.labels.slot === "quick");
      if (running) continue;
      const spec = this.restoreSpec(th, s, true);
      if (!spec) {
        this.layout.apply({ op: "set_quick", thread: th, open: false });
        continue;
      }
      this.create([...DEFAULT_SHELL], spec.cwd, spec.labels, "shell");
      if (s.foreground) this.layout.apply({ op: "set_quick", thread: th, open: true, ran: s.foreground });
    }
  }

  /**
   * restoreSpec: where a saved shell's fresh one starts and its labels. A thread's starts in its
   * saved folder, labelled as the thread's shell now, and gets none when the thread is gone or
   * has no checkout; a thread-less one keeps its labels and gets none when its worktree is
   * gone (a free shell's folder is the home directory).
   */
  private restoreSpec(thread: string, s: SavedShell, quick: boolean): { cwd: string; labels: Record<string, string> } | null {
    // restoreCwd: the saved folder while it is a folder still, else the fallback.
    const cwdOr = (fallback: string) => (s.cwd !== "" && folderOnDisk(this, s.cwd) ? s.cwd : fallback);
    if (thread) {
      const th = this.threads.get(thread);
      if (!th?.worktreePath || !folderOnDisk(this, th.worktreePath)) return null;
      const labels = shellLabels(th.id, th.projectId, th.worktreePath);
      return { cwd: cwdOr(th.worktreePath), labels: quick ? { ...labels, slot: "quick" } : labels };
    }
    if (quick || s.labels[LABEL_KIND] !== KIND_SHELL) return null;
    const { replaces: _replaces, ...labels } = s.labels;
    let fallback = labels[LABEL_WORKTREE] ?? "";
    // The reaper's rule: its worktree is gone from disk.
    if (fallback && !folderOnDisk(this, fallback)) return null;
    fallback ||= HOME;
    return { cwd: cwdOr(fallback), labels };
  }

  remove(id: string): void {
    const t = this.term(id);
    if (t.state === TerminalState.RUNNING) throw new CommandError("refused", "terminal is still running");
    this.terms.delete(id);
    t.attach.publish("end");
    this.termEvents.publish({ event: { case: "removedId", value: id } });
    this.actions.terminalRemoved(id);
    this.dropTerminalTab(id);
  }

  // ---- Terminals in the window shell's layout (the daemon's glue, internal/daemon/layout.go) ----

  /**
   * The daemon's glue for a reset (replace_terminal): a tab showing the old terminal shows the
   * new one. The mock's layout does not run the glue's ops, so the tab's params change.
   */
  followReset(old: string, fresh: string): void {
    for (const sp of this.layout.state().spaces)
      for (const p of layoutPanes(sp.root))
        for (const tab of p.tabs ?? []) if (tab.kind === "terminal" && tab.params?.terminal === old) this.layout.apply({ op: "set_tab_params", tab: tab.id, params: { ...tab.params, terminal: fresh } });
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
      if (t && isPanel(t.labels)) void this.close(id).catch(() => undefined);
    }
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
   * worktree made from `base` first, which takes a moment. The thread is listed at once,
   * setting up (openThread), and each step published as it runs. A prompt containing FAIL
   * fails the way a git error would: a waited setup's thread goes, a background one stays
   * failed. `init`: Create's own fields (brief, labels, budget). The settings' model and effort
   * are in args when thread.new ran (effectiveRegistry, as the daemon's ArgDefaults);
   * thread.new gets none, so a request without them makes a thread with Claude's
   * defaults (model and effort "").
   */
  async newThread(ctx: UiContext | undefined, given: Record<string, string>, init: Partial<MockThread> = {}): Promise<InvokeOut> {
    const args = given.attachments ? { ...given, attachments: this.stageAttachments(given.attachments, askerOf(ctx)).join("\n") } : given;
    if (args["no-project"] === "true") return this.newHomeThread(ctx, args, init);
    if (args.like) return this.newLikeThread(args.like, args, init);
    if (args.workspace || args.projects) return this.newWorkspaceThread(args, init);
    // Like the daemon: from a thread (its CLI, or a page it shows) with no placement, where that thread runs.
    const caller = !args.project && !args.worktree && ctx?.activeView === "" && ctx.activeThreadId ? this.threads.get(ctx.activeThreadId) : undefined;
    if (caller && !caller.projectId) return this.newHomeThread(undefined, args, init);
    const project = this.projects.get(args.project || ctx?.activeProjectId || caller?.projectId || "") ?? this.worktreeOf(ctx)?.project;
    if (!project) throw new CommandError("invalid", "a worktree or project is required");
    const first = firstMessageOf(args);
    const prompt = args.prompt ?? "";
    const permission = args.permission ?? "";
    if (permission && !(permission in permissionModes)) throw new CommandError("invalid", `permission must be supervised, accept-edits or auto`);
    const lineage = this.createdByArgs(args);
    const slug = promptSlug(prompt);
    const gen = this.generation;
    const settle = async (ms: number) => {
      const runId = s.setupRunId;
      await sleep(ms);
      if (gen !== this.generation) throw new CommandError("refused", "mock reset while thread.new ran");
      if (s.setupRunId !== runId) throw SETUP_HALTED;
    };
    let path = args.worktree ?? caller?.worktreePath ?? "";
    let madePath = "";
    const created = args["new-worktree"] === "true";
    if (created) requireGit(project);
    const scripted = this.scriptedSetup(args);
    const background = args["background-setup"] === "true";
    const fromOrigin = this.baseFromOrigin(args["base-from-origin"]);
    const t0 = new Date();
    const base = created ? trimSpace(args.base ?? "") : "";
    let branch = "";
    if (created) {
      this.checkBaseRef(base);
      branch = newBranchName(this, args.branch ?? "", slug, this.upcomingThreadId(), [project]);
    } else {
      path ||= project.worktrees.find((w) => w.isMain)?.path ?? project.path;
      if (!project.worktrees.some((w) => w.path === path)) throw new CommandError("refused", `failed precondition: ${path} is not a worktree of project ${project.id}`);
    }
    const s = this.openThread(
      project.id,
      created ? "" : path,
      args.model ?? "",
      args.effort ?? "",
      {
        ...init,
        name: args.name ?? "",
        // Named in the background a moment after it starts (1–2 ticks), like the daemon; nothing to name it from without a message.
        nameIn: args.name || !first ? 0 : 2,
        pendingName: promptTitle(prompt) || `thread-${this.upcomingThreadId()}`,
        permissionMode: permissionModes[permission] ?? PermissionMode.AUTO,
        firstMessage: scripted ? null : first,
        ...lineage,
      },
      created ? this.worktreePlan([{ project, base }], fromOrigin) : [],
      background,
    );
    const run = async (): Promise<void> => {
      try {
        if (created) {
          const members = [{ project, base }];
          const work = this.worktreeWork(members, branch, fromOrigin);
          if (!scripted) {
            if (!this.named(s)) this.nameSetup(s, branch, this.branchExists([project], branch));
            this.refusePlacement([project], branch);
            this.stepsFetching(s, work);
            await settle(this.worktreeDelayMs / 2);
          }
          if (prompt.includes("FAIL")) {
            const failRef = base || (project.remotes.length > 0 ? `origin/${project.defaultBranch}` : project.defaultBranch);
            throw new CommandError("refused", project.remotes.length > 0 ? `create worktree: git fetch origin ${failRef.replace(/^origin\//, "")}: exit status 128` : `create worktree: git worktree add: invalid reference: ${failRef}`);
          }
          if (!scripted) {
            this.stepsAdding(s, work);
            await settle(this.worktreeDelayMs / 2);
          }
          const placed = this.placeThreadWorktrees(members, branch, fromOrigin, t0);
          if (!scripted) this.stepsMade(s, work, placed.steps);
          const p = placed.members[0];
          path = p?.path ?? "";
          madePath = p?.made ? path : "";
          // landPlacement: the cwd, base and branch, published before Claude starts.
          Object.assign(s, { worktreePath: path, baseRef: p?.baseRef ?? "", createdWorktree: true, branch });
          s.checkoutPaths = this.recordedPaths(s);
        } else {
          await settle(this.setupDelayMs);
          if (prompt.includes("FAIL")) throw new CommandError("refused", "start claude: exec: \"claude\": executable file not found in $PATH");
        }
        // landPlacement's commit, published before Claude starts (unchanged without a worktree to make).
        if (!scripted) this.publishThread(s);
        if (!scripted) this.startClaude(s);
      } catch (err) {
        this.failCreate(s, err, background);
        madePath = "";
      }
      // Like the daemon's WorktreeCreated: the project's on-worktree-create actions, in the background, for a worktree it made.
      if (madePath) this.actions.worktreeCreated(s.id, project.id, madePath);
    };
    // A background setup is not waited for (setup.go): Create answers with the thread as it committed it.
    if (background && !scripted) this.runInBackground(s, run);
    else await run();
    this.holdForSetup(s, scripted, args, first);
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
    const by = trimSpace(args["created-by"] ?? "");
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
  async newHomeThread(ctx: UiContext | undefined, args: Record<string, string>, init: Partial<MockThread> = {}): Promise<InvokeOut> {
    for (const name of ["project", "worktree", "workspace", "projects", "new-worktree", "base"]) {
      if (args[name]) throw new CommandError("invalid", `no-project starts a thread without a project; it does not take ${name}`);
    }
    if (ctx?.activeProjectId) throw new CommandError("invalid", "no-project starts a thread without a project; it does not take project");
    if (ctx?.activeWorktreePath) throw new CommandError("invalid", "no-project starts a thread without a project; it does not take worktree");
    const prompt = args.prompt ?? "";
    const permission = args.permission ?? "";
    const lineage = this.createdByArgs(args);
    const gen = this.generation;
    const first = firstMessageOf(args);
    const background = args["background-setup"] === "true";
    const s = this.openThread("", HOME, args.model ?? "", args.effort ?? "", {
      ...init,
      name: args.name ?? "",
      nameIn: args.name || !first ? 0 : 2,
      pendingName: promptTitle(prompt) || `thread-${this.upcomingThreadId()}`,
      permissionMode: permissionModes[permission] ?? PermissionMode.AUTO,
      firstMessage: first,
      ...lineage,
    }, [], background);
    const run = async (): Promise<void> => {
      await sleep(this.setupDelayMs);
      if (gen !== this.generation) throw new CommandError("refused", "mock reset while thread.new ran");
      // landPlacement's commit, then Claude.
      this.publishThread(s);
      this.startClaude(s);
    };
    // A background setup is not waited for (setup.go).
    if (background) void run().catch(() => undefined);
    else await run();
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
  private async newWorkspaceThread(args: Record<string, string>, init: Partial<MockThread> = {}): Promise<InvokeOut> {
    const created = args["new-worktree"] === "true";
    const prompt = args.prompt ?? "";
    const permission = args.permission ?? "";
    const first = firstMessageOf(args);
    const lineage = this.createdByArgs(args);
    const scripted = this.scriptedSetup(args);
    const gen = this.generation;
    const settle = async (ms: number) => {
      const runId = s.setupRunId;
      await sleep(ms);
      if (gen !== this.generation) throw new CommandError("refused", "mock reset while thread.new ran");
      if (s.setupRunId !== runId) throw SETUP_HALTED;
    };
    const ws = args.workspace ? this.workspaceRef(args.workspace) : undefined;
    // project:base (placement.go): a project's own base over --base; each base checked as validateRef does.
    const bases: Record<string, string> = {};
    const base = trimSpace(args.base ?? "");
    if (created) this.checkBaseRef(base);
    const refs = (args.projects ?? "").split(",").map((r) => trimSpace(r)).filter(Boolean).map((r) => {
      const at = r.indexOf(":");
      const own = at < 0 ? "" : trimSpace(r.slice(at + 1));
      if (own) this.checkBaseRef(own);
      const id = this.projectRef(at < 0 ? r : trimSpace(r.slice(0, at))).id;
      if (own) bases[id] = own;
      return id;
    });
    const ids = refs.length > 0 ? [...new Set(refs)] : [...(ws?.members ?? [])];
    let primary = args.project ? (args.project === "workspace" ? "workspace" : this.projectRef(args.project).id) : ws && (ws.defaultPrimary === "workspace" || ids.includes(ws.defaultPrimary)) ? ws.defaultPrimary : (ids[0] ?? "");
    if (!primary && ws) primary = "workspace";
    if (primary === "workspace" && !ws) throw new CommandError("invalid", "project workspace needs a workspace");
    if (primary !== "workspace" && !ids.includes(primary)) ids.push(primary);
    const t0 = new Date();
    const slug = promptSlug(prompt);
    const branch = created ? newBranchName(this, args.branch ?? "", slug, this.upcomingThreadId(), ids.map((id) => this.projectRef(id))) : "";
    const background = args["background-setup"] === "true";
    const fromOrigin = this.baseFromOrigin(args["base-from-origin"]);
    const members = ids.map((id) => ({ project: this.projectRef(id), base: bases[id] || base }));
    // Create's commit has no cwd while worktrees are to be made, the workspace folder's neither: the placement brings it.
    let cwd = created ? "" : ws && primary === "workspace" ? this.workspaceDirOf(ws) : this.mainPathOf(primary);
    const madePaths: { projectId: string; path: string }[] = [];
    const s = this.openThread(
      primary === "workspace" ? "" : primary,
      cwd,
      args.model ?? "",
      args.effort ?? "",
      {
        ...init,
        name: args.name ?? "",
        nameIn: args.name || !first ? 0 : 2,
        pendingName: promptTitle(prompt) || `thread-${this.upcomingThreadId()}`,
        permissionMode: permissionModes[permission] ?? PermissionMode.AUTO,
        projectIds: [...ids].sort(),
        workspaceId: ws?.id ?? "",
        // Unplaced: no member's checkout is recorded until the placement lands.
        ...(created ? { checkoutPaths: {} } : {}),
        firstMessage: scripted ? null : first,
        ...lineage,
      },
      created ? this.worktreePlan(members, fromOrigin) : [],
      background,
    );
    const work = created ? this.worktreeWork(members, branch, fromOrigin) : [];
    const run = async (): Promise<void> => {
      try {
        if (created && !scripted) {
          if (!this.named(s)) this.nameSetup(s, branch, this.branchExists(members.map((m) => m.project), branch));
          this.refusePlacement(members.map((m) => m.project), branch);
          this.stepsFetching(s, work);
        }
        if (!scripted) await settle(created ? this.worktreeDelayMs / 2 : this.setupDelayMs);
        if (prompt.includes("FAIL")) throw new CommandError("refused", "start claude: exec: \"claude\": executable file not found in $PATH");
        if (created) {
          if (!scripted) {
            this.stepsAdding(s, work);
            await settle(this.worktreeDelayMs / 2);
          }
          const placed = this.placeThreadWorktrees(members, branch, fromOrigin, t0);
          if (!scripted) this.stepsMade(s, work, placed.steps);
          let baseRef = "";
          for (const m of placed.members) {
            if (m.made) madePaths.push({ projectId: m.projectId, path: m.path });
            if (m.projectId === primary) [cwd, baseRef] = [m.path, m.baseRef];
          }
          if (ws && primary === "workspace") cwd = this.workspaceDirOf(ws);
          // landPlacement: the cwd, base and branch, published before Claude starts.
          Object.assign(s, { worktreePath: cwd, baseRef, createdWorktree: true, branch });
          s.checkoutPaths = this.recordedPaths(s);
        }
        // landPlacement's commit (unchanged without worktrees to make), then Claude.
        if (!scripted) this.publishThread(s);
        if (!scripted) this.startClaude(s);
      } catch (err) {
        this.failCreate(s, err, background);
        madePaths.length = 0;
      }
      for (const m of madePaths) this.actions.worktreeCreated(s.id, m.projectId, m.path);
    };
    // A background setup is not waited for (setup.go): Create answers with the thread as it committed it.
    if (background && !scripted) this.runInBackground(s, run);
    else await run();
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

  /** The daemon's collision hints for a thread just made (CreateThreadResult.Hints). */
  hintsFor(s: MockThread): string[] {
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
      model: "claude-haiku-5-5[1m]",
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

  /** thread.edit --workspace: the reference set or cleared (""); a thread in its workspace's folder keeps it. */
  setThreadWorkspace(s: MockThread, ref: string): string {
    const label = s.name ? `${s.name} (${s.id})` : s.id;
    const id = trimSpace(ref) ? this.workspaceRef(trimSpace(ref)).id : "";
    if (id === s.workspaceId) return `thread ${label} ${id ? `references workspace ${id}` : "references no workspace"}`;
    if (!s.projectId && s.workspaceId) throw new CommandError("refused", `thread ${label} runs in its workspace's folder; its workspace cannot change`);
    s.workspaceId = id;
    this.publishThread(s);
    return `thread ${label} ${id ? `now references workspace ${id}` : "references no workspace"}; it applies from the thread's next start`;
  }

  /**
   * thread.new --like: the source thread's set, branch, primary,
   * workspace reference and mode; `project` picks another primary of the set (or
   * `workspace`). In worktree mode the placement is the setup's (planWorktrees): Create's
   * commit has no cwd yet, a member whose checkout the source still has on disk shares it
   * (sharedCheckouts), one whose worktree for the branch is there is found, and every other
   * gets a fetch of the branch and its worktree again, refused as makeWorktrees refuses.
   */
  private async newLikeThread(srcId: string, args: Record<string, string>, init: Partial<MockThread> = {}): Promise<InvokeOut> {
    const src = this.threads.get(srcId);
    if (!src) throw new CommandError("notfound", `thread ${srcId} not found`);
    // planThread: an unplaced thread has nothing to copy yet (setupRefusal "copied").
    if (src.setup && src.setup.phase !== ThreadSetupPhase.DONE && src.setup.phase !== ThreadSetupPhase.UNSPECIFIED && !src.worktreePath) {
      throw new CommandError("refused", src.setup.phase === ThreadSetupPhase.RUNNING ? `failed precondition: thread ${src.id} is still being set up; it cannot be copied yet` : `failed precondition: thread ${src.id} did not finish its setup, so it cannot be copied: ${src.setup.error || "it was canceled"}; try its setup again first`);
    }
    const set = this.projectIdsOf(src);
    const ws = src.workspaceId ? this.workspaces.get(src.workspaceId) : undefined;
    const inFolder = args.project === "workspace" || (!args.project && !src.projectId && ws !== undefined);
    if (inFolder && !ws) throw new CommandError("invalid", `thread ${src.id} has no workspace to run in`);
    const primary = inFolder ? "" : args.project ? this.projectRef(args.project).id : src.projectId;
    if (!inFolder && !set.includes(primary)) throw new CommandError("invalid", `invalid argument: project ${primary} is not one of thread ${src.id}'s projects (${set.join(", ")}); give the set with projects`);
    const prompt = args.prompt ?? "";
    const permission = args.permission ?? "";
    const first = firstMessageOf(args);
    const lineage = this.createdByArgs(args);
    const scripted = this.scriptedSetup(args);
    const gen = this.generation;
    const settle = async (ms: number) => {
      const runId = s.setupRunId;
      await sleep(ms);
      if (gen !== this.generation) throw new CommandError("refused", "mock reset while thread.new ran");
      if (s.setupRunId !== runId) throw SETUP_HALTED;
    };
    const worktreeMode = src.createdWorktree && src.branch !== "";
    const branch = worktreeMode ? src.branch : "";
    // The daemon's sharedCheckouts: the same mode and branch, so the same checkouts, whatever they have checked out.
    const shared = this.recordedPaths(src);
    // placeWorktrees' todo: the git members without a shared checkout; setupSteps plans a fetch of
    // the branch and a worktree for each whose worktree for the branch is not on disk.
    const onDisk = (p: MockProject) => p.worktrees.find((w) => !w.isMain && w.branch === branch);
    const todo = worktreeMode ? set.map((id) => this.projects.get(id)).filter((p): p is MockProject => p !== undefined && p.git !== false && !shared[p.id]) : [];
    const missing = todo.filter((p) => !onDisk(p)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const plan: PlannedStep[] = missing.flatMap((p) => [
      { kind: ThreadSetupStepKind.FETCH, projectId: p.id, projectName: p.name, ref: `origin/${branch || p.defaultBranch || "main"}` },
      { kind: ThreadSetupStepKind.WORKTREE, projectId: p.id, projectName: p.name, branch },
    ]);
    const placeOf = (): string => {
      if (inFolder && ws) return this.workspaceDirOf(ws);
      if (shared[primary]) return shared[primary];
      const p = this.projectRef(primary);
      if (worktreeMode && p.git !== false) return onDisk(p)?.path ?? "";
      return primary === src.projectId && src.worktreePath ? src.worktreePath : this.mainPathOf(primary);
    };
    const background = args["background-setup"] === "true";
    // A worktree-mode copy is placed by its setup: no cwd at Create's commit (a workspace folder's neither), no checkouts.
    let path = worktreeMode ? "" : placeOf();
    const s = this.openThread(primary, path, args.model ?? "", args.effort ?? "", {
      ...init,
      name: args.name ?? "",
      nameIn: args.name || !first ? 0 : 2,
      pendingName: promptTitle(prompt) || `thread-${this.upcomingThreadId()}`,
      permissionMode: permissionModes[permission] ?? PermissionMode.AUTO,
      // A worktree-mode copy's branch, base and worktree come with its placement (landPlacement).
      baseRef: worktreeMode ? "" : src.baseRef,
      createdWorktree: false,
      branch: "",
      projectIds: set,
      checkoutPaths: worktreeMode ? {} : shared,
      workspaceId: src.workspaceId,
      firstMessage: scripted ? null : first,
      ...lineage,
    }, plan, background);
    const madePaths: { projectId: string; path: string }[] = [];
    const run = async (): Promise<void> => {
      try {
        if (missing.length > 0) {
          // makeWorktrees: a main checkout on the branch, or its default path holding another, refuses the lot first.
          const refused = this.checkPlacement(missing.map((p) => p.id), branch, false).members.filter((m) => m.outcome === PlacementOutcome.REFUSED);
          if (refused.length > 0) throw new CommandError("refused", refused.map((m) => ("message" in m ? m.message : "")).join("\n"));
          // An existing branch is checked out: nothing to fetch ahead of it (no prefetch); the add runs at once.
          if (!scripted) for (const p of missing) this.stepSetup(s, ThreadSetupStepKind.WORKTREE, p.id, { do: "begin" });
          if (!scripted) await settle(this.worktreeDelayMs);
          for (const p of missing) {
            const local = p.worktrees.some((w) => w.branch === branch) || (p.branches ?? []).includes(branch);
            const r = this.makeThreadWorktree(p, branch, "", this.baseFromOrigin(undefined), local);
            madePaths.push({ projectId: p.id, path: r.wt.path });
            if (scripted || !s.setup) continue;
            s.setup = setupStep(s.setup, ThreadSetupStepKind.FETCH, p.id, { do: "drop" });
            this.stepSetup(s, ThreadSetupStepKind.WORKTREE, p.id, { do: "end", status: ThreadSetupStepStatus.DONE, fields: { ref: r.start, branch } });
          }
        } else if (!scripted) await settle(this.setupDelayMs);
        if (prompt.includes("FAIL")) throw new CommandError("refused", 'start claude: exec: "claude": executable file not found in $PATH');
        if (worktreeMode) {
          // landPlacement: the cwd and every member's checkout.
          path = placeOf();
          s.worktreePath = path;
          s.baseRef = src.baseRef;
          s.branch = branch;
          s.createdWorktree = true;
          s.checkoutPaths = { ...shared };
          s.checkoutPaths = this.recordedPaths(s);
        }
        if (!scripted) this.publishThread(s);
        if (!scripted) this.startClaude(s);
      } catch (err) {
        this.failCreate(s, err, background);
        madePaths.length = 0;
      }
      for (const m of madePaths) this.actions.worktreeCreated(s.id, m.projectId, m.path);
    };
    // A background setup is not waited for (setup.go): Create answers with the thread as it committed it.
    if (background && !scripted) this.runInBackground(s, run);
    else await run();
    this.holdForSetup(s, scripted, args, first);
    this.focusCreated(s, args);
    const warnings = this.hintsFor(s);
    return { message: `created thread ${s.id} in ${path}`, resultJson: JSON.stringify({ id: s.id, worktreePath: path, projectIds: this.projectIdsOf(s) }), ...(warnings.length > 0 ? { warnings } : {}) };
  }

  /**
   * ThreadService.StageAttachment: keeps the bytes' size, the page hint and a PDF's bytes,
   * returns a fake path; a PDF's carries the count like the daemon's (the hint, else "~1").
   */
  stageAttachment(name: string, declaredType: string, data: Uint8Array, pages = 0): string {
    const size = data.length;
    // The daemon's texts (internal/store/thread/attachments.go).
    const declared = declaredType.split(";")[0]?.trim().toLowerCase() ?? "";
    if (!(declared in ATTACHMENT_TYPES)) {
      throw new CommandError("invalid", `invalid argument: attachment type ${goQuote(declaredType)} (want image/png, image/jpeg, image/gif, image/webp or application/pdf)`);
    }
    if (size === 0) throw new CommandError("invalid", "invalid argument: attachment is empty");
    // contentAttachmentType: the stored type is the content's.
    const sniffed = detectContentType(data);
    if (!(sniffed in ATTACHMENT_TYPES)) throw new CommandError("invalid", `invalid argument: attachment declared ${declared} but its content is ${sniffed}`);
    const mimeType = sniffed;
    const max = mimeType === "application/pdf" ? 20 : 10;
    if (size > max * 1024 * 1024) throw new CommandError("invalid", `invalid argument: attachment is ${String(size)} bytes; the limit for ${mimeType === "application/pdf" ? "a PDF" : "an image"} is ${String(max)} MiB`);
    const ext = ATTACHMENT_TYPES[mimeType] ?? "";
    // settlePDFPages: the hint when given, else ceil(size / 100 KiB), marked as an estimate.
    const count = mimeType === "application/pdf" ? `-${pages > 0 ? String(pages) : `~${String(Math.max(1, Math.ceil(size / (100 << 10))))}`}p` : "";
    // The daemon's name: 16 random bytes in hex.
    const path = `${HOME}/.code-foundry/attachments/${randomBytes(16).toString("hex")}${count}${ext}`;
    this.attachments.set(path, { name, mimeType, size, pages });
    if (size > 0) this.attachmentBytes.set(path, data.slice());
    return path;
  }

  /**
   * stageAttachments (commands_thread_attachments.go): the files of --attachments, one a line; a
   * staged one is itself. `by`: who attaches them, a page or a thread reading as its caller.
   */
  stageAttachments(files: string, by: ChatAsker = {}): string[] {
    return files.split("\n").filter(Boolean).map((p) => (p === MOCK_ATTACHMENT || this.attachments.has(p) ? p : this.stageAttachmentPath(p, "", 0, by)));
  }

  /**
   * ThreadService.StageAttachment with a path (StageAttachmentFile): absolute, a declared type
   * checked when given, then the file on the mock's disk read and its content sniffed, as the
   * daemon does; the type and the stored extension are the content's. A page or a thread (`by`)
   * reads it as file.read reads for them (api openerFor): within the home and temp folders, and
   * no key or Code Foundry's own data, by the file a link leads to.
   */
  stageAttachmentPath(path: string, declaredType: string, pages = 0, by: ChatAsker = {}): string {
    if (!path.startsWith("/")) throw new CommandError("invalid", `invalid argument: attachment path ${goQuote(path)} is not absolute`);
    if (by.outside || by.thread) {
      if (!readable(path)) throw new CommandError("invalid", `invalid argument: attachment ${path} is outside your home directory and the temp folders`);
      if (pageRefused(path) || pageRefused(this.files?.realOf(path) ?? path)) throw new CommandError("invalid", `invalid argument: attachment ${goQuote(path)}: keys and Code Foundry's own data may not be read`);
    }
    const declared = declaredType === "" ? "" : (declaredType.split(";")[0]?.trim().toLowerCase() ?? "");
    if (declaredType !== "" && !(declared in ATTACHMENT_TYPES)) {
      throw new CommandError("invalid", `invalid argument: attachment type ${goQuote(declaredType)} (want image/png, image/jpeg, image/gif, image/webp or application/pdf)`);
    }
    const kind = this.files?.kindAt(path);
    if (!kind) throw new ConnectError(`attachment ${goQuote(path)} does not exist`, Code.NotFound);
    if (kind === "dir") throw new CommandError("invalid", `invalid argument: attachment ${goQuote(path)} is a directory`);
    const data = this.files?.bytesAt(path) ?? new Uint8Array();
    if (data.length === 0) throw new CommandError("invalid", "invalid argument: attachment is empty");
    const sniffed = detectContentType(data);
    if (!(sniffed in ATTACHMENT_TYPES)) {
      if (declared === "") throw new CommandError("invalid", `invalid argument: attachment type ${goQuote(sniffed)} (want image/png, image/jpeg, image/gif, image/webp or application/pdf)`);
      throw new CommandError("invalid", `invalid argument: attachment declared ${declared} but its content is ${sniffed}`);
    }
    return this.stageAttachment(path.slice(path.lastIndexOf("/") + 1), sniffed, data, pages);
  }

  /**
   * ProjectService.ListRefs (parse.go parseRefs): local branches, then every remote's
   * remote-tracking refs, each by name; the branch names (local and origin's merged) by
   * newest commit, then name (BRANCH_AGE_MIN: the mock's commit dates); the default
   * branch, and the default ref naming it ("origin/<default>" only when there is no local
   * one).
   */
  listRefs(projectId: string): { refs: string[]; defaultRef: string; branches: string[]; defaultBranch: string } {
    const { local, remote, defaultRef, branches, defaultBranch } = this.refsOf(projectId);
    return { refs: [...local, ...remote], defaultRef, branches, defaultBranch };
  }

  /** project.Refs: listRefs with the two kinds of branch apart, and when a branch's last commit was made. */
  refsOf(projectId: string): { local: string[]; remote: string[]; defaultRef: string; branches: string[]; defaultBranch: string; committedAt: (branch: string) => string } {
    const project = this.projects.get(projectId);
    if (!project) throw noProject(projectId);
    requireGit(project);
    const local = [...new Set([...project.worktrees.map((w) => w.branch), ...(project.branches ?? [])].filter(Boolean))].sort();
    const remoteOf = (r: string) => (r !== "origin" ? [`${r}/${project.defaultBranch}`] : project.githubSlug ? ["origin/main", "origin/release/v0.3", "origin/feat/sidebar"] : [`origin/${project.defaultBranch}`]);
    const remote = project.remotes.flatMap(remoteOf).filter((r) => !(project.goneRemote ?? []).includes(r)).sort();
    const def = project.defaultBranch;
    const age = (n: string) => BRANCH_AGE_MIN[n] ?? 0;
    const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    const names = [...new Set([...local, ...remote.filter((r) => r.startsWith("origin/")).map((r) => r.slice("origin/".length))])];
    const branches = names.sort((a, b) => age(a) - age(b) || cmp(a, b));
    const defaultRef = !local.includes(def) && remote.includes(`origin/${def}`) ? `origin/${def}` : def;
    return { local, remote, defaultRef, branches, defaultBranch: def, committedAt: (n) => new Date(this.startedAt - age(n) * 60_000).toISOString() };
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
    return this.setCheckoutStatus(path, (was) => ({ modified, dirty: modified > 0 || was.staged > 0 || was.untracked > 0 }));
  }

  /** The store read a checkout's status and found another one. */
  setCheckoutStatus(path: string, change: (was: MockWorktree["status"]) => Partial<MockWorktree["status"]>): boolean {
    for (const project of this.projects.values()) {
      const w = project.worktrees.find((x) => x.path === path);
      if (!w) continue;
      w.status = { ...w.status, ...change(w.status) };
      this.projectEvents.publish({ event: { case: "worktreeUpdated", value: this.worktreeMsg(project.id, w) } });
      return true;
    }
    return false;
  }

  /**
   * The fetch that follows a merge by itself (daemon/merged_fetch.go): soon after the reply the
   * checkouts of slug's projects count from the new base, and the merged branch's has landed.
   * None with fetching turned off.
   */
  fetchAfterMerge(slug: string, headRef: string, baseRef: string): void {
    if (baseRef === "" || this.settings.value("projects.fetch_interval_seconds") === "0") return;
    const projects = [...this.projects.values()].filter((p) => p.githubSlug.toLowerCase() === slug.toLowerCase());
    setTimeout(() => {
      for (const p of projects) {
        if (this.projects.get(p.id) !== p) continue; // removed, or the mock was reset
        for (const w of p.worktrees) {
          if (w.status.baseRef !== `origin/${baseRef}`) continue;
          if (headRef !== "" && w.branch === headRef) w.baseMerged = true;
          this.setCheckoutStatus(w.path, (was) => ({ baseBehind: (was.baseBehind ?? 0) + 1, ...(was.upstream === `origin/${baseRef}` ? { behind: was.behind + 1 } : {}) }));
        }
      }
    }, 200);
  }

  // ---- Project API -----------------------------------------------------------------

  worktreeMsg(projectId: string, w: MockWorktree): WorktreeInit {
    return { projectId, path: w.path, branch: w.branch, head: w.head, detached: w.detached ?? false, isMain: w.isMain, mergedClean: mergedClean(w), managed: managed(w), landed: landed(w), cleanupReason: cleanupJudge(w).reason,
      // A folder without git is never read by git status: its status stays empty, without a refresh time.
      status: this.projects.get(projectId)?.git === false ? {} : { ...w.status, refreshedAt: timestampFromDate(new Date()) } };
  }

  projectMsg(r: MockProject): ProjectInit {
    const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    // The store's order: the main worktree first, then by path.
    const worktrees = [...r.worktrees].sort((a, b) => Number(b.isMain) - Number(a.isMain) || cmp(a.path, b.path));
    return {
      id: r.id,
      path: r.path,
      name: r.name,
      defaultBranch: r.defaultBranch,
      githubSlug: r.githubSlug,
      originPath: originPath(r),
      error: r.error ?? "",
      folderGone: r.error === FOLDER_GONE,
      remotes: r.remotes,
      git: r.git !== false,
      includeIgnored: r.includeIgnored ?? [],
      registeredAt: timestampFromDate(r.registeredAt ?? SEEDED_AT),
      // The daemon lists none while the folder is not there (folderChanged).
      worktrees: r.error === FOLDER_GONE ? [] : worktrees.map((w) => this.worktreeMsg(r.id, w)),
    };
  }

  /** Every project in the store's snapshot order: by name, then path. */
  projectsInOrder(): MockProject[] {
    const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    return [...this.projects.values()].sort((a, b) => cmp(a.name, b.name) || cmp(a.path, b.path));
  }

  /**
   * A typed path as ProjectService.Register and InspectFolder take it: command.ExpandPath
   * ("~" expanded, absolute, cleaned), then the store's resolveDir (it must exist; a file
   * is its folder) and its home check.
   */
  private folderPath(raw: string): string {
    if (raw === "") throw new CommandError("invalid", "invalid argument: path is required");
    let path: string;
    try {
      path = expandPath(raw);
    } catch (err) {
      throw new CommandError("invalid", (err as Error).message);
    }
    // resolveDir: EvalSymlinks (a parent that is a file is "not a directory", nothing there
    // "does not exist"), then a file is its folder; then the home check. Outside home the
    // mock's disk has a Mac's system folders (systemFolder) and its own files (/etc/hosts).
    const isFile = (p: string) => (this.files?.textOf(p) ?? null) !== null;
    const inHome = path === HOME || path.startsWith(`${HOME}/`);
    const isDir = (p: string) => systemFolder(p) !== undefined || (p === HOME || p.startsWith(`${HOME}/`) ? projectFolder(p) || cloneExists(p) || (this.files?.hasFolder(p) ?? false) : false);
    if (!isDir(path) && !isFile(path)) {
      for (let d = path.slice(0, path.lastIndexOf("/")); d !== ""; d = d.slice(0, d.lastIndexOf("/"))) {
        if (isFile(d)) throw new CommandError("invalid", `invalid argument: ${path}: not a directory`);
      }
      throw new CommandError("invalid", `invalid argument: ${path} does not exist`);
    }
    if (!inHome) throw new CommandError("invalid", `invalid argument: ${path} is outside your home directory`);
    if (isDir(path)) return path;
    return path.slice(0, path.lastIndexOf("/"));
  }

  /**
   * ProjectService.InspectFolder: is the folder (inside) a repository, else its child
   * repositories, which only a folder that may be a workspace's root lists (the store's
   * mayBeRoot: not home, not in a registered project's folder or worktree).
   */
  inspectFolder(raw: string): { path: string; isRepo: boolean; childRepos: { path: string; name: string }[] } {
    const path = this.folderPath(raw);
    const info = folderInfo(path) ?? { path, isRepo: false, childRepos: [] };
    const inProject = [...this.projects.values()].some((r) => [r.path, ...r.worktrees.map((w) => w.path)].some((p) => p === path || path.startsWith(`${p}/`)));
    if (path === HOME || inProject) return { ...info, childRepos: [] };
    return info;
  }

  /**
   * A folder went from disk (gone) or a file was written under one (back): a project at or under
   * it has the daemon's error while its folder is not there (project.probeGit, errFolderGone), and
   * worktree.list refuses it. The daemon clears it once the folder is back.
   */
  folderChanged(path: string, gone: boolean): void {
    for (const p of this.projects.values()) {
      const hit = gone ? p.path === path || p.path.startsWith(path + "/") : path === p.path || path.startsWith(p.path + "/");
      if (!hit || gone === (p.error === FOLDER_GONE)) continue;
      if (gone) p.error = FOLDER_GONE;
      else delete p.error;
      this.projectEvents.publish({ event: { case: "projectUpdated", value: this.projectMsg(p) } });
    }
  }

  /**
   * ProjectService.Register (the Add Project dialog's On this Mac tab and an existing clone
   * destination), with the daemon's rules: "~" expands, the path must be absolute and
   * under home, a folder inside a git repository adds that repository, any other folder
   * a project without git, and an already registered project is returned unchanged.
   */
  registerFolder(raw: string): MockProject {
    const path = this.folderPath(raw);
    const registered = (p: string) =>
      [...this.projects.values()].find((r) => r.path === p || p.startsWith(`${r.path}/`) || r.worktrees.some((w) => w.path === p || p.startsWith(`${w.path}/`)));
    const known = registered(path);
    if (known) return known;
    const folder = projectFolder(path) ?? (cloneExists(path) ? { path, git: true } : { path, git: false });
    const again = registered(folder.path);
    if (again) return again;
    const name = folder.path.split("/").pop() || folder.path;
    const id = this.newProjectId(name, folder.path);
    const project: MockProject = folder.git
      ? // No remote: no upstream and no base ref (the daemon's BaseRef wants origin's default branch).
        { id, path: folder.path, name, defaultBranch: "main", githubSlug: "", remotes: [], worktrees: [{ path: folder.path, branch: "main", head: "deadbeef", isMain: true, status: clean({ upstream: "", baseRef: "" }) }] }
      : {
          id,
          path: folder.path,
          name,
          defaultBranch: "",
          githubSlug: "",
          remotes: [],
          git: false,
          // No git: no status at all, like the store's synthetic checkout.
          worktrees: [{ path: folder.path, branch: "", head: "", isMain: true, status: { upstream: "", ahead: 0, behind: 0, staged: 0, modified: 0, untracked: 0, dirty: false } }],
        };
    project.registeredAt = new Date();
    this.projects.set(id, project);
    this.projectEvents.publish({ event: { case: "projectUpdated", value: this.projectMsg(project) } });
    return project;
  }

  /**
   * A new project's id (idForLocked): the id of a located project that lived at path and was
   * removed since, else one from its name that no project has, or had and lives elsewhere now.
   */
  private newProjectId(name: string, path: string): string {
    const back = [...this.movedTo].find(([k, p]) => p === path && !this.projects.has(k))?.[0];
    if (back) return back;
    const taken = (k: string) => this.projects.has(k) || (this.movedTo.has(k) && this.movedTo.get(k) !== path);
    let id = `repo-${name.toLowerCase()}`;
    for (let n = 2; taken(id); n++) id = `repo-${name.toLowerCase()}-${String(n)}`;
    return id;
  }

  /** ProjectService.Clone's last step: a cloned GitHub repository registered at path. */
  addClone(owner: string, name: string, path: string): MockProject {
    const id = this.newProjectId(name, path);
    const project: MockProject = {
      id,
      path,
      name,
      defaultBranch: "main",
      // gh repo clone's origin (https, gh's default protocol).
      ...withOrigin(`https://github.com/${owner}/${name}.git`),
      remotes: ["origin"],
      worktrees: [{ path, branch: "main", head: "c1013ed0", isMain: true, status: clean() }],
    };
    project.registeredAt = new Date();
    this.projects.set(id, project);
    this.projectEvents.publish({ event: { case: "projectUpdated", value: this.projectMsg(project) } });
    return project;
  }

  /**
   * git.init: a project without git becomes a git repository
   * on main (the empty "Initial commit"), its folder the main worktree on that branch.
   */
  initGit(id: string): MockProject {
    const project = this.projects.get(id);
    if (!project) throw noProject(id);
    if (project.git !== false) throw new CommandError("refused", `failed precondition: ${project.name} is already a git repository`);
    project.git = true;
    project.defaultBranch = "main";
    project.worktrees = project.worktrees.map((w) => (w.isMain ? { ...w, branch: "main", head: "1a1t1a10", status: clean({ upstream: "", baseRef: "", untracked: 3, dirty: true }) } : w));
    this.projectEvents.publish({ event: { case: "projectUpdated", value: this.projectMsg(project) } });
    return project;
  }

  // ---- New projects and publishing (mock/create.ts) --------------------------------

  /** Every project's folder (project.new refuses a taken one). */
  projectPaths(): string[] {
    return [...this.projects.values()].map((r) => r.path);
  }

  projectInfo(id: string): { name: string; path: string; git: boolean; remotes: string[] } | undefined {
    const r = this.projects.get(id);
    return r && { name: r.name, path: r.path, git: r.git !== false, remotes: r.remotes };
  }

  /** What removing the project id stops, as project.remove's plan counts it (command.ProjectRemoval): its running action runs, and its open terminals, which the shell reaper closes. */
  projectRunning(id: string): { running: number; terminals: number } {
    const panel = ["shell", "action", "setup", "command"];
    const terminals = [...this.terms.values()].filter((t) => t.state !== TerminalState.EXITED && panel.includes(t.labels.kind ?? "") && t.labels.project === id).length;
    return { running: this.actions.running(id), terminals };
  }

  /** What project.remove's undo records of the project id before it goes: the registration, its actions and its places in the workspaces. */
  removedProject(id: string): RemovedProject {
    const project = this.projectRef(id);
    const places = this.workspaceList()
      .filter((w) => w.members.includes(project.id))
      .map((w) => ({ id: w.id, primary: w.defaultPrimary === project.id }));
    return { project, actions: this.actions.ofProject(project.id), places };
  }

  /** Puts back what removedProject recorded, part by part, as project.restore and workspace.edit do: the registration first, under its id. */
  restoreProject(g: RemovedProject): { done: string[]; refused: { part: string; code: string; error: string }[] } {
    const done: string[] = [], refused: { part: string; code: string; error: string }[] = [];
    const id = g.project.id;
    if (this.projects.has(id)) done.push(`project:${id}`);
    else if ([...this.projects.values()].some((p) => p.path === g.project.path)) {
      refused.push({ part: `project:${id}`, code: "changed", error: "its folder was added again since, as another project" });
    } else {
      this.projects.set(id, g.project);
      this.projectEvents.publish({ event: { case: "projectUpdated", value: this.projectMsg(g.project) } });
      done.push(`project:${id}`);
    }
    const back = this.projects.get(id) === g.project;
    for (const a of g.actions) {
      const why = back ? this.actions.restore(a) : "its project did not come back";
      if (why) refused.push({ part: `action:${a.id}`, code: back ? "changed" : "not_found", error: why });
      else done.push(`action:${a.id}`);
    }
    for (const place of g.places) {
      const w = this.workspaces.get(place.id);
      if (!w || !back) {
        refused.push({ part: `member:${place.id}`, code: "not_found", error: w ? "its project did not come back" : "the workspace was removed" });
        continue;
      }
      if (!w.members.includes(id)) w.members = [...w.members, id];
      if (place.primary) w.defaultPrimary = id;
      this.publishWorkspace(w);
      done.push(`member:${place.id}`);
      if (place.primary) done.push(`primary:${place.id}`);
    }
    return { done, refused };
  }

  /** project.delete and project.remove: the project is gone. */
  removeProject(id: string): void {
    this.actions.removeProject(id);
    this.projects.delete(id);
    this.projectEvents.publish({ event: { case: "projectRemovedId", value: id } });
    // The daemon's startWorkspaceProjects: an unregistered project leaves every workspace.
    for (const w of this.workspaceList()) {
      if (!w.members.includes(id)) continue;
      dropMember(w, id);
      this.publishWorkspace(w);
    }
    this.clearPlace("project", id);
  }

  /**
   * The daemon's startLayoutPlaces (layout_places.go): a Projects tab on a place that went goes
   * back to the overview, its param cleared and a project's worktree row with it.
   */
  private clearPlace(param: "project" | "workspace", id: string): void {
    for (const sp of this.layout.state().spaces) {
      for (const p of layoutPanes(sp.root)) {
        for (const tab of p.tabs ?? []) {
          if (tab.kind !== "projects" || tab.params?.[param] !== id) continue;
          const going = param === "project" ? ["project", "worktree"] : ["workspace"];
          const params = Object.fromEntries(Object.entries(tab.params).filter(([k]) => !going.includes(k)));
          this.layout.apply({ op: "set_tab_params", tab: tab.id, params });
        }
      }
    }
  }

  /** project.new: a git project on main with its empty first commit, no remote. */
  addCreated(name: string, path: string): { id: string; name: string; path: string } {
    const id = this.newProjectId(name, path);
    const project: MockProject = {
      id,
      path,
      name,
      defaultBranch: "main",
      githubSlug: "",
      remotes: [],
      worktrees: [{ path, branch: "main", head: "1n1t1a10", isMain: true, status: clean({ upstream: "", baseRef: "" }) }],
    };
    project.registeredAt = new Date();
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

  /** project.edit --include-ignored (mock/includeIgnored.ts). */
  setProjectIncludes(id: string, patterns: string[]): void {
    const project = this.projects.get(id);
    if (!project) return;
    const same = (project.includeIgnored ?? []).join("\0") === patterns.join("\0");
    project.includeIgnored = patterns;
    if (!same) this.projectEvents.publish({ event: { case: "projectUpdated", value: this.projectMsg(project) } });
  }

  /**
   * project.locate (project.Registry.Locate, moved.go): a project takes the folder it moved to and
   * keeps its id; its worktrees inside it, the threads at it and the open tabs with a path in it
   * follow (daemon/moved.go). The folder it was added at must be gone; one it was only located at
   * may still be there. The mock's disk has no origins or worktree links, so only a git project
   * moving to a folder without git is refused as another repository, and no worktree is left.
   */
  /** project.Registry.Locatable: refuses a project whose folder is still where it was added and that
   * was never located, which no folder can be given for; nothing for an id it does not know. */
  locatable(id: string): void {
    const p = this.projects.get(id);
    if (p && !p.located && folderExists(p.path) && !this.files?.removedTree(p.path)) throw new CommandError("refused", `${p.name}'s folder is still there (${p.path}); a project follows its folder only once it is gone from there`);
  }

  locateProject(id: string, raw: string): MockProject {
    const p = this.projects.get(id);
    if (!p) throw new CommandError("notfound", `no project ${goQuote(id)}`);
    const found = projectFolder(this.folderPath(raw)) ?? { path: this.folderPath(raw), git: false };
    const to = found.path;
    if (to === p.path) throw new CommandError("refused", `${p.name} is already in ${to}`);
    this.locatable(id);
    const other = [...this.projects.values()].find((r) => r.id !== id && r.path === to);
    if (other) throw new CommandError("refused", `${to} is the folder of project ${other.name}`);
    if (p.git !== false && !found.git) throw new CommandError("refused", `${to} is not a git repository, and ${p.name} is`);
    const from = p.path;
    const moved = (path: string) => (path === from ? to : path.startsWith(`${from}/`) ? to + path.slice(from.length) : path);
    p.path = to;
    p.located = true;
    for (const [k, path] of this.movedTo) if (path === to) this.movedTo.delete(k);
    this.movedTo.set(id, to);
    p.error = "";
    if (found.git) p.git = undefined;
    p.worktrees = p.worktrees.map((w) => ({ ...w, path: moved(w.path) }));
    this.projectEvents.publish({ event: { case: "projectUpdated", value: this.projectMsg(p) } });
    for (const s of this.threads.values()) {
      const paths = [s.worktreePath, s.pendingWorktreePath, ...Object.values(s.checkoutPaths)];
      if (!paths.some((path) => moved(path) !== path)) continue;
      const cwdMoved = moved(s.worktreePath) !== s.worktreePath;
      s.worktreePath = moved(s.worktreePath);
      s.pendingWorktreePath = moved(s.pendingWorktreePath);
      s.checkoutPaths = Object.fromEntries(Object.entries(s.checkoutPaths).map(([k, v]) => [k, moved(v)]));
      const live = s.state === ThreadState.CONNECTED;
      this.logs.addNote(s.id, `The project's folder is now ${to} (it was ${from}): this thread works there now.${live ? " Claude restarts there once it is idle." : ""}`);
      // The daemon restarts it once it is idle (folder_moved.go); here an idle one at once, a busy one not at all.
      if (live && cwdMoved && s.status !== ThreadStatus.BUSY) this.logs.addOutput(s.id, `Restarted Claude in ${s.worktreePath}`);
      this.publishThread(s);
    }
    for (const sp of this.layout.state().spaces)
      for (const pane of layoutPanes(sp.root))
        for (const tab of pane.tabs ?? []) {
          const params = tab.params ?? {};
          const next = Object.fromEntries(Object.entries(params).map(([k, v]) => [k, (k === "path" || k === "worktree") && typeof v === "string" ? moved(v) : v]));
          if (Object.keys(params).some((k) => next[k] !== params[k])) this.layout.apply({ op: "set_tab_params", tab: tab.id, params: next });
        }
    return p;
  }

  projectIncludes(id: string): string[] {
    return this.projects.get(id)?.includeIgnored ?? [];
  }

  /** project.publish succeeded: origin on GitHub, main tracking origin/main. */
  setOrigin(id: string, slug: string): void {
    const project = this.projects.get(id);
    if (!project) return;
    project.remotes = ["origin"];
    Object.assign(project, withOrigin(`https://github.com/${slug}.git`));
    project.worktrees = project.worktrees.map((w) => (w.isMain ? { ...w, status: { ...w.status, upstream: "origin/main", baseRef: "origin/main" } } : w));
    this.projectEvents.publish({ event: { case: "projectUpdated", value: this.projectMsg(project) } });
  }

  // ---- Commands -----------------------------------------------------------------

  worktreeOf(ctx: UiContext | undefined): { project: MockProject; wt: MockWorktree } | null {
    if (!ctx?.activeWorktreePath) return null;
    for (const project of this.projects.values()) {
      const wt = project.worktrees.find((w) => w.path === ctx.activeWorktreePath);
      if (wt) return { project, wt };
    }
    return null;
  }

  /** pr.task (mock/prTask.ts, mock/prThreads.ts), over the world. */
  private prThreadEntries(): CommandEntry[] {
    const d: PrTaskDeps = {
      pullRequest: (slug, n, refresh) => prDetailCall(() => this.gh.prDetails.get(slug, n, refresh)),
      fetch: async (mainPath, branch) => {
        gitOpResult(await fetchOp(this, mainPath, "origin", branch));
      },
      removed: (id) => {
        const r = this.removedThreads.get(id);
        return r && Date.now() - r.removedAtMs < 86_400_000 ? create(RemovedThreadSchema, r) : undefined;
      },
      projects: () => [...this.projects.values()],
      addClone: (owner, name, path) => this.addClone(owner, name, path),
      addWorktree: (project, branch, head) => {
        const p = this.projects.get(project.id);
        if (!p) throw new CommandError("notfound", `project ${project.id} not found`);
        // CreateWorktree from origin/<head>: the branch tracks it; status compares with origin's default branch.
        const path = this.worktreePathFor(p, branch);
        if (p.worktrees.some((x) => x.path === path)) throw new CommandError("refused", `failed precondition: ${path} already exists`);
        const w: MockWorktree = { path, branch, head, isMain: false, status: clean({ upstream: `origin/${branch}`, baseRef: `origin/${p.defaultBranch || "main"}` }), createdAt: new Date(), createdHead: head };
        p.worktrees.push(w);
        p.branches = (p.branches ?? []).filter((b) => b !== branch);
        this.projectEvents.publish({ event: { case: "projectUpdated", value: this.projectMsg(p) } });
        return w;
      },
      thread: (id) => this.threads.get(id),
      work: (slug, canon, n, head, asker, self) => workOf(this, slug, canon, n, head, asker, self),
      linkReview: (id, ref, headSha) => {
        this.linkPullRequestByHand(id, ref, { headSha });
      },
      addNote: (id, text) => {
        this.logs.addNote(id, text);
      },
      home: () => HOME,
      startThread: (projectId, path, model, effort, text) => this.createThread(projectId, path, model, effort, { firstMessage: { text, attachments: [], composerText: "" } }),
      // sendPRTaskTo: a task from another thread carries no reply wanted.
      send: (id, text, by) => Number(sendMessage(this, { threadId: id, text, attachments: [], composerText: "", byThreadId: by, noNotify: false, reply: by && by !== id ? ReplyMark.NONE : ReplyMark.UNSPECIFIED }).ordinal ?? 0n),
      forwardWake: (subscriber, target, note) => {
        try {
          const r = subscribe(this, { subscriberThreadId: subscriber, targetThreadId: target, targetRunId: "", targetPullRequest: "", targetPlugin: "", args: {}, condition: ThreadSubscriptionCondition.SETTLED, repeat: false, note }, { beforeSend: true });
          return { made: r.existed ? "" : (r.subscription.id ?? "") };
        } catch (err) {
          // errMessage: the message without its code.
          return { refused: (err instanceof Error ? err.message : String(err)).replace(/^(failed precondition|invalid argument|not found): /, "") };
        }
      },
      dropWake: (id) => {
        this.logs.removeWake(id);
      },
      sendNext: (caller, id, ordinal) => sendNext(this, caller, id, BigInt(ordinal)),
      focusThread: (id) => this.focusThread(id),
      defaults: () => this.threadDefaults(),
      failNext: this.gh.prDetails.failNext,
      delayMs: () => this.gh.prDetails.threadDelayMs,
    };
    return [prTaskCommand(d)];
  }

  /** The registry: definitions plus a `when` predicate over the caller's context. */
  private registry(): CommandEntry[] {
    return [
      ...this.actions.commands(this),
      ...this.skills.commands(this),
      ...this.memory.commands(),
      ...this.notifications.commands(),
      ...this.themes.commands(this),
      ...this.prThreadEntries(),
      ...layoutCommands({
        layout: this.layout,
        hasThread: (id) => this.threads.has(id),
        lookupThread: (id) => {
          this.thread(id);
        },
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
        stageAttachments: (files, ctx) => this.stageAttachments(files, askerOf(ctx)),
        threadCheckout: (id) => {
          const t = this.threads.get(id);
          return { projectId: t?.projectId ?? "", worktreePath: t?.worktreePath ?? "" };
        },
        threadInfoDefault: () => this.settings.value("layout.thread_info") !== "false",
        agentRun: (id, ref) => findAgentRun(this.logs.agentsOf(id), id, ref).id ?? "",
        threadItem: (id, ref) => listItems(this, create(ListThreadItemsRequestSchema, { threadId: id, query: { item: ref } })).page?.items[0]?.id ?? "",
        viewed: (id) => this.logs.viewed(id),
        projectId: (ref) => {
          // resolveProjectRef, strict: what the ProjectID arg passed on unknown is refused.
          const id = this.projectIdOfRef(ref);
          if (!this.projects.has(id)) throw new CommandError("invalid", `no project ${goQuote(ref)} (code-foundry project list)`);
          return id;
        },
        workspaceId: (ref) => findWorkspace(this, ref).id,
        workspacePrimary: (workspace, ref) => {
          // layout.composerPrimary: among the workspace's projects, by id or name; else its folder.
          const w = findWorkspace(this, workspace);
          const hit = w.members.find((id) => id === ref || this.projects.get(id)?.name === ref);
          if (hit) return hit;
          if (ref.toLowerCase() === "workspace") return "workspace";
          throw new CommandError("invalid", `argument "primary": ${legible(ref)} is no project of workspace ${legible(w.name)} (code-foundry workspace list)`);
        },
        checkoutOf: (path, project) => {
          // layout.checkoutOf: a registered checkout, or a folder without Git, by its path.
          const at = path.replace(/\/+$/, "");
          for (const p of this.projects.values()) {
            const hit = p.git === false ? (p.path === at ? p.path : "") : (p.worktrees.find((w) => w.path === at)?.path ?? "");
            if (!hit) continue;
            if (project && p.id !== project) throw new CommandError("invalid", `${path} is a checkout of project ${p.name}, not of ${this.projects.get(project)?.name ?? project}`);
            return { project: p.id, path: hit };
          }
          throw new CommandError("notfound", `no project has a checkout at ${path} (code-foundry worktree list)`);
        },
        emit: (intent) => {
          this.emit(intent);
        },
        recordUndo: (ctx, command, label, back) => this.undos.record(undoPrincipal(ctx), command, label, back),
        threadName: (id) => this.threads.get(id)?.name ?? "",
      }),
      verb("composer.history", { run: (ctx) => this.emitTo({ intent: { case: "showView", value: { name: "composer.history" } } }).cliResult(ctx) }),
      // Like internal/command/commands_theme_pick.go: the Themes page, optionally on a slot.
      ...this.update.commands(this),
      ...this.dictation.commands(this),
      ...this.vocabulary.commands(),
      ...this.searches.commands(this),
    ];
  }

  /** threads.default_model and threads.default_effort ("" when unset). */
  threadDefaults(): { model: string; effort: string } {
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
    // RegisterReads runs last, for the reads that no command above has the name of.
    for (const e of readCommands(this, (name) => byName.has(name))) byName.set(e.cmd.name, { ...e, cmd: asDaemonDeclares(e.cmd) });
    return [...byName.values()];
  }

  private effectiveRegistry(): CommandEntry[] {
    const entries = this.declaredRegistry();
    const kb = this.settings.keybindings();
    const defaults: Record<string, string> = this.threadDefaults();
    const startsThread = new Set(["thread.new", "pr.task"]);
    // threads.default_snooze: where cmd+shift+s (thread.snooze --snoozed) puts a thread.
    const snooze = this.settings.values()["threads.default_snooze"] ?? "";
    return entries.map((e) => ({
      ...e,
      cmd: {
        ...e.cmd,
        keybindings: kb[e.cmd.name] ?? e.cmd.keybindings,
        rows: e.cmd.rows?.map((r) => ({ ...r, keybindings: kb[r.call] ?? r.keybindings })),
        args: e.cmd.args.map((a) => {
          let d = startsThread.has(e.cmd.name) && (a.name === "model" || a.name === "effort") ? defaults[a.name] : "";
          if (e.cmd.name === "thread.snooze" && a.name === "at") d = snooze;
          // Registry.effective: a default that does not parse for the arg is ignored, and a required arg has none.
          return d && !a.required && (a.type !== ArgType.ENUM || a.enumValues?.includes(d)) ? { ...a, defaultValue: d } : a;
        }),
      },
    }));
  }

  listCommands(ctx: UiContext | undefined, includeUnavailable: boolean): (Omit<CmdDef, "confirm" | "confirmIf" | "rows"> & { available: boolean; requiresConfirmation: boolean; rows: (Omit<RowDef, "when"> & { available: boolean })[] })[] {
    // What is internal is the window's alone, and what a question carries back nobody's.
    const window = fromWindow(ctx);
    return this.effectiveRegistry()
      // Agent search's own run is never the one that lists: the window stands in for it only to run.
      .filter(({ cmd }) => declaredCommand(cmd.name)?.internal !== "search" && mayRunInternal(declaredCommand(cmd.name), ctx, window, this.ember.status().threadId))
      .map((e) => ({ ...e, cmd: { ...e.cmd, args: e.cmd.args.filter((a) => {
        const internal = declaredCommand(e.cmd.name)?.args?.[a.name]?.internal;
        return !internal || (window && internal === "window");
      }) } }))
      // The window offers the command's own call, which callWhen can narrow (api command.go).
      .map(({ cmd: { confirm, confirmIf: _if, confirmLabel: _label, rows, dynamicTitle, ...cmd }, when, callWhen, declared }) => ({ ...cmd, title: dynamicTitle?.(ctx) || cmd.title, available: when(ctx) && (callWhen?.(ctx) ?? true), rows: (rows ?? []).map(({ when: rowWhen, dynamicTitle: rowTitle, ...r }) => ({ ...r, title: rowTitle?.(ctx) || r.title, available: when(ctx) && (rowWhen?.(ctx) ?? true) })), requiresConfirmation: daemonCommand(cmd.name)?.requiresConfirmation ?? (confirm !== undefined || declared?.confirm !== undefined) }))
      .filter((c) => includeUnavailable || c.available)
      .sort(listOrder);
  }

  /**
   * What resolves an id arg (internal/command resolve.go): every id of a kind now, the ids a
   * suffix falls back to, and the kinds given by reference. A kind with no entry passes its
   * values through, as a registry without its lister does. Areas add theirs.
   */
  readonly ids: {
    /** A lister may take who asks, for ids that some callers may not know of (artifactsKept.ts). */
    listers: Partial<Record<IdKind, (ctx?: UiContext) => string[]>>;
    fallbacks: Partial<Record<IdKind, () => string[]>>;
    refs: Partial<Record<IdKind, (ref: string) => string>>;
  } = {
    listers: {
      thread: () => [...this.threads.keys()],
      terminal: () => [...this.terms.keys()],
      // RegisterAction's runIDs: every run the action store remembers.
      run: () => this.actions.list("").runs.map((r) => r.id ?? ""),
      // RegisterLayout's: every tab, pane, split and draft in the layout now.
      ...layoutIdListers(() => this.layout.state()),
    },
    // Registry.idFallbacks: a suffix naming no live thread resolves against those removed in the last day.
    fallbacks: { thread: () => [...this.removedThreads.keys()] },
    refs: { project: (ref) => this.projectIdOfRef(ref), space: (ref) => resolveSpaceRef(this.layout.state(), ref) },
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
   * Registry.Availability (internal/command pick.go): whether the command is available in each of
   * the contexts, and why not, as the listing and Invoke decide it. What is not the caller's to run
   * is an unknown command, as the listing leaves it out.
   */
  availability(name: string, contexts: readonly UiContext[]): { available: boolean; reason: string }[] {
    const entry = this.effectiveRegistry().find((e) => e.cmd.name === name);
    const decl = declaredCommand(name) ?? entry?.declared;
    return contexts.map((ctx) => {
      if (!entry || !mayRunInternal(decl, ctx, fromWindow(ctx), this.ember.status().threadId)) throw new CommandError("notfound", `unknown command ${goQuote(name)}`);
      const available = entry.when(ctx);
      return { available, reason: available ? "" : (entry.cmd.whyUnavailable?.(ctx) ?? "") };
    });
  }

  /**
   * Registry.Invoke (internal/command/registry.go), in its order: the name, the args'
   * syntax, id suffixes, availability (with the explicit context-bound args laid over the
   * caller's context), required args, the confirmation, and an unnamed caller's question; then the
   * entry's run, which sees the effective context and the parsed args. `fromRpc` is a call
   * over CommandService.Invoke: only such a caller can be an unnamed one (Context.Unnamed);
   * the mock's own calls are the app's.
   */
  invoke(name: string, ctx: UiContext | undefined, raw: Record<string, string>, answer: Answer = false, fromRpc = false, signal?: AbortSignal): string | Promise<InvokeOut> {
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
            activePullRequest: ctx.activePullRequest,
          }
        : null,
      args: raw,
      confirmed: answer === true,
      ...(answer === "yes" && { yes: true }),
      ...(answer === "ask" && { ask: true }),
      ...(answer === "pick" && { pick: true }),
      at: new Date().toISOString(),
    });
    if (!entry) {
      // AbsentError: a command of a plugin that does not run says what it needs.
      const why = this.plugins.whyAbsent(name);
      throw why ? new CommandError("refused", why) : new CommandError("notfound", RENAMED[name] ?? `unknown command ${goQuote(name)}`);
    }
    const { cmd } = entry;
    const decl = declaredCommand(name) ?? entry.declared;
    const window = !fromRpc || fromWindow(ctx);
    // Ask: the dialog asks the user, so nothing is confirmed and what is left out is no error.
    const ask = answer === "ask" || answer === "pick";
    if (ask) {
      const asking: CallContext = { ...(ctx ?? create(UiContextSchema)), callerThreadId: ctx?.activeThreadId ?? "", fromUser: !fromRpc || fromUser(ctx, ctx?.activeThreadId ?? ""), ...(afterClick(ctx) && { afterClick: true }) };
      if (answer === "pick") mayPick(name, asking);
      else mayAsk(name, asking, false);
      answer = false;
    }
    const refusal = internalRefusal(name, decl);
    if (refusal && (fromRpc && decl?.internal === "search" || !mayRunInternal(decl, ctx, window, this.ember.status().threadId))) throw new CommandError("refused", refusal, true, { why: "not-applicable" });
    const parsed = parseArgs(name, cmd.args, decl, ownArgs(name, decl, raw, window), ctx);
    const args = parsed.args;
    const eff = resolveIds(name, cmd.args, decl, args, parsed.eff, {
      list: (kind) => this.ids.listers[kind]?.(ctx),
      fallback: (kind) => this.ids.fallbacks[kind]?.(),
      ref: (kind) => this.ids.refs[kind],
    });
    if (!entry.when(eff)) {
      // From a CLI the usual reason is no --id and no active thread: say so, not "unavailable".
      const missing = missingContextArg(name, cmd.args, decl, args);
      if (missing && !ctx?.activeView) throw missing;
      const why = cmd.whyUnavailable?.(eff) ?? "";
      if (cmd.whenUnknown?.(eff)) throw new CommandError("refused", `${name}: ${why || "not known yet"}`, true, { why: "unavailable" });
      // The same call is refused again until the context changes (registry.go prepare).
      throw new CommandError("refused", `${name}: not available in this context${why ? `: ${why}` : ""}`, true, { why: "not-applicable" });
    }
    if (!ask) checkRequired(name, cmd.args, decl, args);
    if (daemonCommand(name)?.watch && args.values.watch === "true") throw new CommandError("invalid", "--watch follows the read on the command line; a page and a plugin follow it with a watch of their own");
    const isUnnamed = fromRpc && unnamed(ctx);
    const caller = ctx?.activeThreadId ?? "";
    // A yes up front does not count for consent, nor from a caller that does not say who it is.
    if (answer === "yes" && (decl?.consent || isUnnamed)) answer = false;
    const confirmed = answer !== false;
    const call: CallContext = { ...(eff ?? create(UiContextSchema)), callerThreadId: caller, answer, unnamed: isUnnamed, fromUser: !fromRpc || fromUser(ctx, caller), given: args.given, blank: args.blank, signal, ...(viewFile(ctx) && { viewFile: viewFile(ctx) }), ...(afterClick(ctx) && { afterClick: true }), ...(dialogCaller(ctx) && { dialogCaller: dialogCaller(ctx) }) };
    const values = args.values;
    const computed = new Set<string>(decl?.computed ?? []);
    // ConfirmError.Title is the command's own Title, not its DynamicTitle.
    const title = titleFor(daemonCommand(name)?.title ?? cmd.title, cmd.rows, args.given, values);
    // Command.ConfirmIf: whether this call is asked at all, whoever makes it.
    const confirmWanted = () => (computed.has("confirmIf") && cmd.confirmIf ? cmd.confirmIf(call, values) : true);
    // Command.question: the daemon's template, with what it computes when asked from the entry.
    const question = (confirm: string): ConfirmNeeded => {
      let message = renderConfirm(confirm, cmd.args, args);
      let detail = renderConfirm(decl?.confirmDetail ?? "", cmd.args, args);
      if (computed.has("confirm") && cmd.confirm) {
        // DynamicConfirm: a question replaces both, with its own detail or none.
        const [q, d] = questionOf(cmd.confirm(call, values));
        if (q) [message, detail] = [q, d];
      }
      let label = decl?.confirmLabel ?? "";
      if (computed.has("confirmLabel") && typeof cmd.confirmLabel === "function") label = cmd.confirmLabel(call, values) || label;
      const text = detail ? `${message}\n${detail}` : message;
      const bind: Record<string, string> = {};
      if (decl?.bindConfirm) bind[decl.bindConfirm] = computed.has("confirmBind") && cmd.confirmBind ? cmd.confirmBind(call, values, text) : confirmDigest(text);
      const consent = computed.has("consentParts") ? cmd.consentParts?.(call, values, message) : undefined;
      return new ConfirmNeeded(name, title, message, label, {}, decl?.confirmTone ?? "", bind, undefined, detail, consent);
    };
    if (ask) return openDialog(this, name, call, args.values);
    if (decl?.speaksForUser && decl.confirm) {
      // Registry.ask of what speaks for the user: a thread's call, or a page's, asks in every thread.
      const confirm = decl.confirm;
      if (confirmWanted() && !(computed.has("callersOwn") && cmd.callersOwn?.(call, values))) {
        const card = computed.has("cardQuestion") && cmd.cardQuestion ? () => cmd.cardQuestion?.(call, values) ?? ["", ""] : undefined;
        const asked = this.requests.forUser(name, call, values, () => question(confirm), heldCall(decl, values, args.given, args.blank), card);
        if (asked) return Promise.resolve(asked);
      }
    } else if (entry.asks) {
      // Registry.ask: a sandboxed thread's call that gets past its sandbox waits for the user's yes.
      const asked = this.requests.gate(name, entry.asks, call, values, !!decl?.consent && confirmWanted());
      if (asked) return Promise.resolve(asked);
    }
    if (decl?.confirm) {
      if (!confirmed && confirmWanted()) {
        const q = question(decl.confirm);
        const unnamedOf = () => {
          const [message, detail] = unnamedConfirm(name, cmd.args, decl, args, q.message, q.detail);
          return new ConfirmNeeded(name, title, message, q.confirmLabel, {}, q.tone, q.bind, undefined, detail);
        };
        throw sealQuestion(isUnnamed ? unnamedOf() : q, decl);
      }
    } else if (cmd.confirm && !confirmed && (cmd.confirmIf?.(call, values) ?? true)) {
      // No template: a plugin's command, or a question the daemon's own Run raises.
      const label = typeof cmd.confirmLabel === "function" ? cmd.confirmLabel(call, values) : cmd.confirmLabel;
      const [message, detail] = isUnnamed ? unnamedConfirm(name, cmd.args, decl, args, ...questionOf(cmd.confirm(call, values))) : questionOf(cmd.confirm(call, values));
      throw new ConfirmNeeded(name, title, message, label, {}, cmd.confirmTone ?? "", {}, undefined, detail);
    }
    if (!confirmed && isUnnamed && !cmd.readOnly) {
      throw new ConfirmNeeded(name, title, unnamedQuestion(name, cmd.args, decl, args, cmd.callDetail?.(call, values) ?? ""), "Allow");
    }
    // shortIDHint: a NotFound after an id too short to be a suffix says so.
    const hinted = (err: unknown): unknown => {
      if (err instanceof ConfirmNeeded && err.command === name) return sealQuestion(err, decl);
      // askAgain: what the yes answered is out of date; the question is put again, with its fresh words.
      if (err instanceof AskedAgain && decl?.confirm) {
        const q = sealQuestion(question(decl.confirm), decl);
        askedAgain.add(q);
        return q;
      }
      const hint = err instanceof CommandError && err.kind === "notfound" ? shortIdHint(cmd.args, decl, args) : "";
      return hint && err instanceof CommandError ? new CommandError("notfound", err.message + hint) : err;
    };
    // Command.AskedAgain (registry.go): the yes does not cover what changed since its question.
    if (entry.askedAgain?.(values)) throw hinted(new AskedAgain());
    if (values.select !== undefined && DATA.resources.some((r) => r.name === name)) {
      // read_flags.go: --select prints only those fields of what --json is.
      const pick = declaredSelection(name, values.select.split(/[,\n]/).map((p) => p.trim()).filter(Boolean));
      // The verb runs as --json does, without --select: the daemon's Run never sees it (readOf).
      const { select: _select, ...rest } = values;
      return (async () => {
        const out = await entry.run(call, rest);
        const resultJson = JSON.stringify(pick(JSON.parse(typeof out === "string" ? "null" : out.resultJson || "null")));
        return { message: JSON.stringify(JSON.parse(resultJson), null, 2), resultJson };
      })().catch((err: unknown) => {
        throw hinted(err);
      });
    }
    try {
      const fromDialog = runFromDialog(this, name, values, async () => {
        const out = await entry.run(call, values);
        return typeof out === "string" ? { message: out, resultJson: "" } : out;
      });
      if (fromDialog) {
        return fromDialog.catch((err: unknown) => {
          throw hinted(err);
        });
      }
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

/** Whether the pull request at url was taken off the thread by hand (Thread.PullRequestsOff). */
function isOff(s: MockThread, url: string): boolean {
  return (s.pullRequestsOff ?? []).some((u) => u.toLowerCase() === url.toLowerCase());
}
