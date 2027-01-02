/**
 * Threads in the mock daemon: one scripted conversation, the sketch's "Fix stale PR badge"
 * (docs/sketches/rendered-thread), in the states the sketch shows, a short history for each
 * default-world thread (seed), plus ThreadService.WatchThread / Send / Interrupt and the
 * EventService `thread` source (pending requests only, like the daemon's).
 *
 *   POST /__mock/thread?state=permission|question|streaming|idle|parallel|multi[&id=s-r1]
 *        (re)creates the scripted thread in that state; returns { id }. parallel: an Edit
 *        and a Bash permission pending at once (oldest first); multi: a multi-select question;
 *        html: a working turn with two inline pages, one rendering and one whose file is gone;
 *        theme: a finished turn that made and applied Ocean Dusk, its theme card, the dark slot on it
 *   POST /__mock/thread/delta?id=s-r1&text=…   appends text to the streaming answer
 *   POST /__mock/thread/stream?id=s-r1&text=…  starts a new streaming text item
 *   POST /__mock/thread/finish?id=s-r1          ends the streaming turn (turn_end, idle)
 *   POST /__mock/thread/fail-turn[?subtype=…]  the next message's turn ends in error before any text
 *   POST /__mock/thread/api-error[?text=…]     the next message's turn ends with Claude Code's API-error text
 *   GET  /__mock/thread/calls                  thread.* invocations ("send <id> <text> [attachments]", ...)
 *   POST /__mock/thread/cache?id=s-r1&ago=<s>  the last result <s> seconds ago (mock/context.ts)
 *
 * thread.send appends the user message, streams a short reply over ~1 s and ends the turn;
 * thread.interrupt ends a running turn as interrupted and withdraws its pending requests (not a
 * worker's question it passed up to the user, which outlives its turn); the user's own queued
 * steers become not sent first, like the daemon's hold. thread.message.cancel takes back the
 * user's own queued or not sent message (it leaves the log: an update with delivery CANCELLED);
 * POST /__mock/thread/steer?do=late makes the next Cancel find it read. thread.message.resend
 * sends a not sent one again and drops the old one. thread.respond
 * resolves a request like the daemon: once nothing is pending, an allowed tool runs and Claude
 * carries on, a denied one makes Claude reply to the reason, answers are echoed; then the turn
 * ends. thread.edit --effort applies at once when idle ("Set reasoning to …" after ~300 ms), else
 * when the turn ends (Thread.effort_pending meanwhile).
 */
import { sampleWakes, scriptWaiting, type WakeInit } from "./wakes";
import { ANSWER, ANSWER_HEAD, ANSWER_STREAMING, EDIT_NEW, EDIT_OLD, EDIT_PATCH, FAIL_OUTPUT, GO_BLOCK, GREP_OUTPUT, MOCK_ATTACHMENT, PUSH, QUESTIONS } from "./threadScript";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError } from "@connectrpc/connect";
import { RemovedThreadSchema, ThreadReportStatus, ThreadStatus } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import {
  McpCheckTrigger,
  MessageDelivery,
  MessageOrigin,
  ReplyMark,
  ThreadRelation,
  ThreadAgentStatus,
  ThreadItemDelta_Field,
  ThreadRequestState,
  ToolCallStatus,
  ArtifactKind,
  type HtmlItemSchema,
  type ThreadEventSchema,
  type ThreadItemSchema,
  type ThreadPendingRequestSchema,
  type ThemeItemSchema,
  type ChangeSchema,
} from "../src/gen/codefoundry/v1/thread_pb";
import { scriptAgents, type AgentRunInit } from "./agents";
import { scriptEmberChat, scriptEmberLive, type EmberChatScript } from "./emberChat";
import type { WorkerCardScript } from "./workerCard";
import { CommandError, passing } from "./errors";
import { goQuote } from "./invoke";
import { HOME } from "./filesystem";
import { claudeKnows, EFFORT_LEVELS } from "./models";
import { toolLine } from "./busyTool";
import { Hub } from "./hub";
import { mcpFixture, type McpStatusInit } from "./mcp";
import { SETUP_PROMPT, type SetupMessage } from "./setup";
import { refuseSlashCommand, slashCommandsFixture, type SlashCommandInit } from "./slashCommands";
import { scriptServers, shellSummary, type ShellCall } from "./shells";
import { answerReply, scriptReplies } from "./replies";
import { PASSUP_PERMISSION, PASSUP_PERMISSION_SUMMARY, PASSUP_QUESTION, PASSUP_REQUEST, PASSUP_WORKER } from "./passUp";
import { isAppRequest, type MockRequests } from "./requests";
import { answersText, type PassUpKind, type PassUpRequest } from "./wakeText";

export { MOCK_ATTACHMENT };

export type ThreadEventInit = MessageInitShape<typeof ThreadEventSchema>;
type ItemInit = MessageInitShape<typeof ThreadItemSchema>;
type PendingInit = MessageInitShape<typeof ThreadPendingRequestSchema>;
export type ThemeItemInit = MessageInitShape<typeof ThemeItemSchema>;
type HtmlItemInit = MessageInitShape<typeof HtmlItemSchema>;
export type ChangeInit = MessageInitShape<typeof ChangeSchema>;

/** thread.MaxChanges: the entries a changes item lists; older ones are counted as dropped. */
const MAX_CHANGES = 50;
/** One request a Needs-you thread asks (seedAsk): a command to run, or AskUserQuestion's questions. */
export type MockAsk = { command: string; description: string } | { questions: unknown[] };

/**
 * A default-world thread's history (MockThreadLogs.seed): the prompt, Claude's first words
 * and one Bash call, then by `end`: a finished turn ("done"), a reply still streaming
 * ("working"), the next Bash call waiting for permission ("permission"), or the daemon's
 * "Claude stopped unexpectedly" ("cut": the process ended mid-turn; no turn_end follows).
 */
export interface SeedHistory {
  prompt: string;
  intro: string;
  command: string;
  output: string;
  /** "done": the closing reply; "working": the streaming start of it; "permission": the command that waits. */
  reply: string;
  minutesAgo: number;
  end: "done" | "working" | "permission" | "cut";
  /** "cut": the exit code the error item names. */
  exitCode?: number;
  /**
   * A daemon note before the first message (an agent-made thread's "Created by …", id
   * note-created-by, with its creator's id in createdBy).
   */
  note?: { id: string; text: string; createdBy?: string };
  /** Wake messages the daemon sent after the history: header line and JSON payload. */
  wakes?: { title: string; json: string }[];
}

/** The world the threads live in (mock/world.ts implements it). */
export interface ThreadWorld {
  /** The thread's worktree; throws when the thread does not exist. */
  worktreeOf(id: string): string;
  /** Claude runs for the thread (CONNECTED). Internal to the daemon: the GUI never shows it. */
  isConnected(id: string): boolean;
  /** A setup that has not finished keeps the message (World.heldBySetup). */
  heldBySetup(id: string, m: SetupMessage): boolean;
  /**
   * Starts a stopped thread for a message, as the daemon's Send does (STARTING, back in the
   * thread list; a thread already starting just queues); `ready` runs once Claude is up.
   */
  start(id: string, ready: () => void): void;
  /** `looked`: the user only looked at the thread, which the daemon does not count as activity (attended.go seenStoppedLocked). */
  setStatus(id: string, status: ThreadStatus, reason: string, looked?: boolean): void;
  /**
   * A worker's question passed up to lead `id` is shown over its own status ("question: From …"),
   * or no longer (null): the daemon's overlay (internal/store/thread/waiting.go). setStatus then
   * sets the status under it; statusOf and reasonOf read that one.
   */
  passUp(id: string, question: string | null, app?: boolean): void;
  /** The queue of what threads asked the app to do (mock/requests.ts): thread.respond answers its requests. */
  readonly requests: Pick<MockRequests, "shownOn" | "answer">;
  setModel(id: string, model: string): void;
  setPermission(id: string, permission: string): void;
  setEffort(id: string, effort: string, pending: boolean): void;
  statusOf(id: string): ThreadStatus;
  /** Presence is attended: a GUI window is visible and focused, so an open thread view counts as seen (mock/clients.ts). */
  attended(): boolean;
  /** The thread's mark is held against the view it was made in front of: no look sees it (World.unreadHeld). */
  unreadHeld(id: string): boolean;
  /** A view of the thread opens, before it is seen: a held mark ends unless the thread is focused (World.viewOpened). */
  viewOpened(id: string): void;
  /** The thread's status reason ("snooze ended", "finished"). */
  reasonOf(id: string): string;
  /** Throws the daemon's refusal when Claude Code deleted the thread's transcript (World.refuseTranscriptMissing). */
  refuseTranscriptMissing(id: string): void;
  /** The seed prefix a reseed left for the first message of the new session, then cleared ("" for none). */
  takeSeedPrefix(id: string): string;
  /** The thread's model as picked ("claude-opus-5-5[1m]"). */
  modelOf(id: string): string;
  /** A turn ended: the thread's context totals move to now (mock/context.ts). */
  recordResult(id: string, model: string): void;
  /** A created thread's turn ended normally: its report becomes the daemon's own "finished" unless it reported in that turn (turnreport.go). */
  turnReport(id: string, startedMs: number, text: string): void;
  /** The thread's context size after its last turn. */
  contextTokensOf(id: string): number;
  /** Claude is starting for the thread (STARTING). */
  isStarting(id: string): boolean;
  /** Resolves once the thread's start is over (connected, stopped, or set up meanwhile). */
  untilStarted(id: string): Promise<void>;
  /** A compaction ended: the context is `tokens`. */
  recordCompaction(id: string, tokens: number): void;
  /** The thread's subagent runs changed: its thread's running counts follow (mock/agents.ts). */
  agentsChanged(id: string): void;
  /** A top-level tool call started or ended: busy_tool follows (busyLine). */
  toolsChanged(id: string): void;
  userMessageChanged(id: string): void;
  /** The thread's subscriptions changed: whether it waits follows (waiting.go: Subscribe, Unsubscribe rewait). */
  wakesChanged(id: string): void;
  /** noteTurnMessage (waiting_reminder.go): a message that starts a turn sets whether a timer's wake started it; one joining a turn only sets it. */
  noteTurnMessage(id: string, newTurn: boolean, timer: boolean): void;
  /** The user's message or a look ends the wake limit (stream_status.go sent, Acknowledge); whether it was reached. */
  clearWakeLimit(id: string): boolean;
  /** tellLeadLocked (passup.go): the wake telling lead what the user answered of a request worker passed up. */
  tellLead(lead: string, worker: string, kind: PassUpKind, r: PassUpRequest, decision: "allow" | "allow-session" | "deny", answers: Record<string, string>, message: string): void;
  /** What the conversation's rules read of a thread; undefined for none. */
  facts(id: string): ThreadFacts | undefined;
  /** Whether thread `by` is above `id` in the creator chain (holds.go createdByLocked). */
  createdByChain(id: string, by: string): boolean;
  /**
   * After a message went: the user's (or a /compact) unarchives and unsnoozes the thread, its
   * creator's unarchives it (holds.go backToList).
   */
  backToList(id: string, rv: Revive): void;
  /** provisional.go nameFromFirstMessage: an unnamed thread is named from the first user message sent to it, and its namer runs. */
  nameFromFirstMessage(id: string, composer: string, text: string): void;
  /** Whether the attachment path is a staged one (in the attachments dir, not reaped), and its size. */
  stagedSize(path: string): number | undefined;
  /** One of the user's themes as a theme card's file (mock/userThemes.ts), for the scripted theme state. */
  themeCard(id: string): ThemeItemInit["theme"];
  /** The undo of thread id's save that moved theme's slot off previous (mock/themeUndo.ts): its id, "" for none. */
  themeUndo(id: string, theme: string, previous: string): string;
  /** The undos of thread id's own changes in the scripted changes states (mock/undoLines.ts): their lines. */
  seedChanges(id: string, many: boolean, at: number): ChangeInit[];
  /** Puts a scheme's slot on a theme (the settings), as theme save --apply does. */
  setThemeSlot(scheme: "dark" | "light", id: string): void;
}

/** Who a message comes from, for what it may do to an archived or snoozed thread (holds.go revive). */
export interface Revive {
  user: boolean;
  by: string;
}

/** A thread as the conversation's refusals read it. */
export interface ThreadFacts {
  name: string;
  createdBy: string;
  archived: boolean;
  snoozed: boolean;
  /** Its setup runs (Thread.SettingUp). */
  settingUp: boolean;
  /** Its setup runs in the background (the creator does not wait for it). */
  setupBackground: boolean;
  /** Its setup did not finish: running, failed or canceled (setupUnfinished). */
  setupUnfinished: boolean;
  setupError: string;
  /** Its effort as recorded (the row's). */
  effort: string;
}

/** thread.send's message: who sends it and what it asks (internal/store/thread Message). */
export interface SendOpts {
  /** The sending thread (SendThreadMessageParams.ByThreadID); "" for the user. */
  by?: string;
  reply?: string;
  noNotify?: boolean;
  origin?: MessageOrigin;
  /** A /compact: sent by the thread itself, left out of prompt history. */
  compact?: boolean;
  /** A wake's header and JSON (origin WAKE: mock/wakeText.ts). */
  wake?: { title: string; json: string };
  /**
   * A new thread's first message: written as sent when the thread is created (Create's
   * commit, before its setup runs, which neither refuses nor holds it), it goes out once
   * Claude answered the handshake (stream.go deliver, replyFirst).
   */
  first?: boolean;
}

/** setupRefusal as the error: one still being set up may pass (refuse.Passing). */
const setupError = (id: string, f: ThreadFacts, doing: string): CommandError =>
  f.settingUp ? passing(setupRefusal(id, f, doing)) : new CommandError("refused", setupRefusal(id, f, doing));

/** Thread.SettingUp's refusal, or the unfinished setup's (setup.go setupRefusal); "" for neither. */
export function setupRefusal(id: string, f: ThreadFacts, doing: string): string {
  if (f.settingUp) return `failed precondition: thread ${id} is still being set up; it cannot be ${doing} yet`;
  if (f.setupUnfinished) return `failed precondition: thread ${id} did not finish its setup, so it cannot be ${doing}: ${f.setupError || "it was canceled"}; try its setup again first`;
  return "";
}

/** The effort levels a thread takes (internal/store/thread Efforts: model.EffortValues). */
export const EFFORTS: readonly string[] = EFFORT_LEVELS.map((e) => e.value);

/** holds.go archivedRefusal: a thread asked to do what would unarchive a thread it did not create. */
export function archivedRefusal(id: string, what: string): string {
  return `failed precondition: thread ${id} is archived, and a thread cannot ${what}: only the user can unarchive it. Read it instead (code-foundry thread read ${id}), or, if it is needed, tell the user`;
}

/** filepath.Clean of an absolute path. */
function cleanAbs(p: string): string {
  const out: string[] = [];
  for (const part of p.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return `/${out.join("/")}`;
}

type RequestValue = Extract<NonNullable<MessageInitShape<typeof ThreadItemSchema>["payload"]>, { case: "permission" }>["value"];

/** A request state as the store names it (items.go RequestState). */
export function requestStateWord(state: ThreadRequestState): string {
  switch (state) {
    case ThreadRequestState.PENDING:
      return "pending";
    case ThreadRequestState.ALLOWED:
      return "allowed";
    case ThreadRequestState.DENIED:
      return "denied";
    case ThreadRequestState.CANCELLED:
      return "cancelled";
    default:
      return "";
  }
}

/** respond_resolved.go resolution: a resolved request's outcome in words. */
export function resolution(r: RequestValue): string {
  const state = requestStateWord(r.state ?? ThreadRequestState.UNSPECIFIED);
  const answers = Object.entries(r.answers ?? {});
  if (r.state === ThreadRequestState.ALLOWED && answers.length > 0) {
    return `answered ${answers
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([q, a]) => `${goQuote(q)}: ${a}`)
      .join("; ")}`;
  }
  let out = state;
  if (r.decision && r.state !== ThreadRequestState.CANCELLED) out += ` (${r.decision})`;
  if (r.message) out += `: ${r.message}`;
  return out;
}

/** The most media one message sends inline (attachments.go MaxMessageMediaBytes). */
const MAX_MESSAGE_MEDIA = 24 << 20;

/** subscriptions_fire.go oneLine: whitespace runs as one space, at most max characters (cut with "…"). */
/**
 * reportCoversTurn (restartcut.go): report is a final one (done, failed, blocked) filed at or
 * after the last top-level user message in items (to the millisecond); false without one.
 */
/** denyMessage (project.go): Claude Code's own rejection, with the user's reason when there is one. */
function denyMessage(reason: string): string {
  const reject = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file).";
  const why = trimSpace(reason);
  return why ? `${reject} To tell you how to proceed, the user said:\n${why}` : `${reject} STOP what you are doing and wait for the user to tell you how to proceed.`;
}

export function reportCoversTurn(report: { status: ThreadReportStatus; at: Date } | undefined, items: readonly ItemInit[]): boolean {
  if (!report || (report.status !== ThreadReportStatus.DONE && report.status !== ThreadReportStatus.FAILED && report.status !== ThreadReportStatus.BLOCKED)) return false;
  const last = items.findLast((x) => x.payload?.case === "userMessage" && !x.parentToolUseId);
  if (!last?.createdAt) return false;
  const at = Number(last.createdAt.seconds ?? 0n) * 1000 + Math.floor((last.createdAt.nanos ?? 0) / 1e6);
  return report.at.getTime() >= at;
}

export function oneLine(s: string, max: number): string {
  const t = fields(s).join(" ");
  const r = Array.from(t);
  if (r.length <= max) return t;
  return `${trimSpace(r.slice(0, max - 1).join(""))}…`;
}

interface Log {
  seq: number;
  items: ItemInit[];
  pending: PendingInit[];
  nextOrdinal: number;
  /** Open Watch streams: a finished turn is seen at once while one is open. */
  watchers: number;
  /** thread.edit --effort while on a turn: applied when it ends. */
  pendingEffort: string;
  /** The effort the running Claude has (st.effort); "" until it started. */
  runningEffort: string;
  /** Ids the user cancelled (wasCancelled): a second cancel says so. */
  cancelled: Set<string>;
  /** An interrupt by another thread mid-turn: the next message starts with it (resumenote.go). */
  resumeNote: string;
  /** The last `subscriptions` list sent to watchers, as JSON: the next goes only when it differs. */
  sentWakes: string;
}

/** The staged image the scripted first message refers to (MOCK_ATTACHMENT), a 48×32 PNG. */
export const MOCK_ATTACHMENT_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAAb0lEQVR42mOQt9YZVIhh1EGD1UFml+oJOGj24x3kITKcgowG2EForsF00yB2EH3SDS40YIl6cIXQYHQQCbnMf101jRCZ5RCdHTRadYw6iPYOommFOuqg0UQ96qDB6KCBqryGjoNG09Cog0YdRBsEAH1iaYqNxtrOAAAAAElFTkSuQmCC",
  "base64",
);

/** How long a compaction takes. */
const COMPACT_MS = 600;

/**
 * The scripted conversation's states. servers: two background shells with two dev servers
 * listening beside them (mock/shells.ts scriptServers); crashed: Claude did not start for a message (its item, not sent, the error
 * item and the daemon's process_ended turn end; mock/world.ts stops the thread with status
 * error "did not start").
 */
/** isTimerWake (waiting_reminder.go): a wake's JSON is a timer's. */
function isTimerWake(json: string): boolean {
  try {
    return json !== "" && (JSON.parse(json) as { kind?: unknown }).kind === "timer";
  } catch {
    return false;
  }
}

export type ThreadState = "permission" | "question" | "streaming" | "idle" | "multi" | "subagent" | "agents" | "waiting" | "servers" | "crashed" | "visual" | "html" | "html-idle" | "html-scroll" | "long" | "short-turns" | "html-repeat" | "theme" | "bridge" | "pagelib" | "replies" | "changes" | "changes-many";
export const THREAD_STATES: readonly ThreadState[] = ["permission", "question", "streaming", "idle", "multi", "subagent", "agents", "waiting", "servers", "crashed", "visual", "html", "html-idle", "html-scroll", "long", "short-turns", "html-repeat", "theme", "bridge", "pagelib", "replies", "changes", "changes-many"];

/** The stderr line of the "crashed" state's claude (Thread.last_error). */
export const CRASH_STDERR = "error: unknown option '--bogus'";

/** The message the "crashed" state's claude did not start for: an image chip, a file tag and a skill. */
export const CRASHED_PROMPT = {
  text: `The PR badge in the sidebar stays green after a force-push, see [Image: pr-badge-stale.png; ref=${MOCK_ATTACHMENT}] Look at @cf-file://repo-cf/internal/store/pr/poller.go and tell me why the fingerprint misses it with /tdd .`,
  attachments: [MOCK_ATTACHMENT],
  composerText:
    "The PR badge in the sidebar stays green after a force-push, see ![pr-badge-stale.png](cf-attachment://0) Look at [poller.go](cf-file://repo-cf/internal/store/pr/poller.go) and tell me why the fingerprint misses it with [/tdd](cf-skill://~/tdd).",
};

/** What /__mock/thread/finish completes the streaming answer with. */
const ANSWER_REST = ANSWER.slice(ANSWER_STREAMING.length);

const TEST_FILE = `package pr

import "testing"

func TestFingerprintChangesOnForcePush(t *testing.T) {
	before := PullRequest{HeadRefOid: "9f3c2e1", Checks: make([]Check, 3), ReviewDecision: "APPROVED"}
	after := before
	after.HeadRefOid = "b71d0aa"

	a, b := fingerprintOf(before), fingerprintOf(after)
	if a == b {
		t.Fatalf("fingerprint unchanged after the head moved\\n\\tgot:  %+v\\n\\twant: a different fingerprint", a)
	}
}

func TestFingerprintStableWithoutChanges(t *testing.T) {
	pr := PullRequest{HeadRefOid: "9f3c2e1"}
	if fingerprintOf(pr) != fingerprintOf(pr) {
		t.Fatal("fingerprint changed without a change")
	}
}
`;
import { fields, trimSpace } from "./goStrings";
const MULTI = {
  questions: [
    {
      question: "Which checks should I run before pushing?",
      header: "Checks",
      multiSelect: true,
      options: [
        { label: "go test ./...", description: "The whole suite (about 40 s)" },
        { label: "go vet ./...", description: "" },
        { label: "staticcheck", description: "Lint, as CI does" },
      ],
    },
  ],
};

/** The scripted reply to a message, in the pieces it streams in. */
const REPLY_PARTS = ["Got it", ": I'll ", "take a look", " now."];

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export class MockThreadLogs {
  private logs = new Map<string, Log>();
  /** MCP status per thread (mock/mcp.ts); absent: none (not running). */
  private mcp = new Map<string, McpStatusInit>();
  /** Slash commands per thread (mock/slashCommands.ts); absent: the fixture once Claude started (commandsOf). */
  private slash = new Map<string, SlashCommandInit[]>();
  /** Subagent runs per thread in spawn order (mock/agents.ts); absent: none. */
  private agents = new Map<string, AgentRunInit[]>();
  /** Wake subscriptions per thread in creation order (mock/wakes.ts); absent: none. */
  private wakes = new Map<string, WakeInit[]>();
  /** Running background shells per thread, oldest first (mock/shells.ts); absent: none. */
  private shells = new Map<string, ShellCall[]>();
  /** Every thread event, for the Watch streams. */
  private readonly hub = new Hub<{ threadId: string; event?: ThreadEventInit; removed?: boolean; ended?: boolean }>();
  /** thread.* calls, for GET /__mock/thread/calls. */
  calls: string[] = [];
  /** Bumped by reset(): a scripted reply still sleeping from before stops. */
  private generation = 0;
  /**
   * Each thread's life, bumped as it is removed: what was scripted for it (a reply still
   * sleeping, a steer Claude is to read, a restart's line) ends with it, as the daemon's runner
   * goes with the thread (Manager.Remove closes it; closeUnfinished marks what Claude had not read
   * Unsent), and does not answer into the log of a thread that is gone.
   */
  private readonly lives = new Map<string, number>();
  /** Open passed-up requests (passup.go m.passUps): the lead's request id → the worker's request and its kind ("" for an ask). */
  private readonly passUps = new Map<string, { lead: string; worker: string; workerReq: string; kind: PassUpKind }>();
  /** Threads whose /compact is running. */
  private readonly compacting = new Set<string>();
  /** Threads whose Claude restarts (thread.restart, an effort change): a /compact waits. */
  private readonly restarting = new Set<string>();
  /**
   * POST /__mock/thread/fail-turn[?subtype=…]: the next message's turn ends in error before
   * Claude writes any text (a turn_end with is_error and that subtype, default
   * error_during_execution); "" for none.
   */
  failTurn = "";
  /**
   * POST /__mock/thread/api-error[?text=…]: the next message's request fails the way Claude
   * Code reports it: a synthetic assistant text with its error wording (api_error set;
   * default the captured invalid-key text), then an is_error turn end with subtype success;
   * "" for none.
   */
  apiError = "";

  /** `source` gets what the EventService thread source carries (pending events only). */
  constructor(
    private readonly world: ThreadWorld,
    private readonly source: (ev: ThreadEventInit) => void,
  ) {}

  reset(): void {
    this.logs.clear();
    this.mcp.clear();
    this.slash.clear();
    this.agents.clear();
    this.wakes.clear();
    this.shells.clear();
    this.calls = [];
    this.failTurn = "";
    this.apiError = "";
    this.holdSteers = false;
    this.passUps.clear();
    this.lives.clear();
    this.generation++;
  }

  /** Whether what is scripted for `id` now may still go on when it wakes: no reset or reload since, and the thread not removed. */
  private still(id: string): () => boolean {
    const gen = this.generation;
    const life = this.lives.get(id) ?? 0;
    return () => gen === this.generation && life === (this.lives.get(id) ?? 0);
  }

  has(id: string): boolean {
    return this.logs.has(id);
  }

  private log(id: string): Log {
    let l = this.logs.get(id);
    if (!l) {
      l = { seq: 0, items: [], pending: [], nextOrdinal: 1, watchers: 0, pendingEffort: "", runningEffort: "", cancelled: new Set(), resumeNote: "", sentWakes: "[]" };
      this.logs.set(id, l);
    }
    return l;
  }

  private publish(id: string, event: ThreadEventInit): void {
    this.hub.publish({ threadId: id, event });
    const change = event.event;
    if ((change?.case === "appended" || change?.case === "updated") && change.value.item?.payload?.case === "userMessage") this.world.userMessageChanged(id);
  }

  /** ListItems' snapshot; WatchThread's adds the subscriptions (itemsSnapshotToProto sets none). */
  snapshotValue(id: string, withWakes = false): { threadId: string; seq: bigint; items: ItemInit[]; pending: PendingInit[]; mcp?: McpStatusInit; commands: SlashCommandInit[]; agents: AgentRunInit[]; subscriptions: WakeInit[] } {
    this.world.worktreeOf(id);
    const l = this.log(id);
    return { threadId: id, seq: BigInt(l.seq), items: l.items, pending: l.pending, mcp: this.mcp.get(id), commands: this.commandsOf(id), agents: this.agents.get(id) ?? [], subscriptions: withWakes ? this.shownWakes(id) : [] };
  }

  /**
   * The held wakes whose subscription is gone (heldOnlyLocked, mock/wakeText.ts): the
   * Watch and the listing show them with the thread's own.
   */
  heldWakes: (id: string) => WakeInit[] = () => [];

  private shownWakes(id: string): WakeInit[] {
    return [...(this.wakes.get(id) ?? []), ...this.heldWakes(id)];
  }

  /** Publishes the thread's subscriptions again: its held ones changed. */
  refreshWakes(id: string): void {
    this.setWakes(id, this.wakes.get(id) ?? []);
  }

  resetResident(id: string): void {
    const log = this.log(id);
    log.items = [];
    log.pending = [];
    log.seq++;
    log.nextOrdinal = 1;
    this.wakes.delete(id);
    this.agents.delete(id);
    this.shells.delete(id);
    this.publish(id, this.snapshot(id));
  }

  /** The thread's items (no check), for the verbs that read them. */
  itemsOf(id: string): readonly ItemInit[] {
    return this.logs.get(id)?.items ?? [];
  }

  /** The thread's pending requests (no check). */
  pendingOf(id: string): readonly PendingInit[] {
    return this.logs.get(id)?.pending ?? [];
  }

  /** ListSubscriptions: the thread's, or every thread's for "". */
  listWakes(id: string): WakeInit[] {
    return id ? (this.wakes.get(id) ?? []) : [...this.wakes.values()].flat();
  }

  /**
   * Replaces the thread's subscriptions and publishes the Watch's `subscriptions` event (the
   * whole list, no seq) when it differs from the one sent last, as the daemon's watch does.
   */
  setWakes(id: string, wakes: WakeInit[]): void {
    if (wakes.length > 0) this.wakes.set(id, wakes);
    else this.wakes.delete(id);
    const l = this.log(id);
    const shown = this.shownWakes(id);
    const json = JSON.stringify(shown, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v));
    if (json !== l.sentWakes) {
      l.sentWakes = json;
      this.publish(id, { event: { case: "subscriptions", value: { threadId: id, subscriptions: shown } } });
    }
    this.world.wakesChanged(id);
  }

  /** thread.unsubscribe by id, and POST /__mock/thread/wake-fire: false when no thread has it. */
  removeWake(sub: string): boolean {
    for (const [id, wakes] of this.wakes) {
      if (!wakes.some((w) => w.id === sub)) continue;
      this.setWakes(id, wakes.filter((w) => w.id !== sub));
      return true;
    }
    return false;
  }

  /** POST /__mock/thread/wakes: the sample subscriptions (mock/wakes.ts) on a thread in whatever state it is in (a working one too). */
  addSampleWakes(id: string): void {
    this.setWakes(id, sampleWakes(id));
  }

  /** POST /__mock/thread/wake-status: the target's words change. */
  setWakeStatus(id: string, sub: string, status: string): void {
    this.setWakes(id, (this.wakes.get(id) ?? []).map((w) => (w.id === sub ? { ...w, targetStatus: status } : w)));
  }

  /** The thread's running shells by name, for thread.unsubscribe --all --shells's question. */
  shellNames(id: string): string[] {
    return (this.shells.get(id) ?? []).map((c) => c.command || c.description);
  }

  /** thread.unsubscribe --all: its wakes go, and with shells its shells stop. Subagents run on. */
  stopWaiting(id: string, shells: boolean): { wakes: number; shells: number } {
    const wakes = this.wakes.get(id)?.length ?? 0;
    const running = shells ? [...(this.shells.get(id) ?? [])] : [];
    this.setWakes(id, []);
    for (const c of running) this.stopShell(id, c.taskId);
    return { wakes, shells: running.length };
  }

  /** A fixture's running background shells, oldest first, with no conversation behind them. */
  setShells(id: string, shells: ShellCall[]): void {
    if (shells.length > 0) this.shells.set(id, shells);
    else this.shells.delete(id);
    this.world.agentsChanged(id);
  }

  /** The thread's subagent runs in spawn order ([] for none). Throws for an unknown thread. */
  agentsOf(id: string): AgentRunInit[] {
    this.world.worktreeOf(id);
    return this.agents.get(id) ?? [];
  }

  /** The runs of a thread for its Thread's counts (no check: the thread may be going away). */
  agentRunsOf(id: string): readonly AgentRunInit[] {
    return this.agents.get(id) ?? [];
  }

  /** The thread's running background shells, for its Thread's count. */
  shellsOf(id: string): number {
    return this.shells.get(id)?.length ?? 0;
  }

  /** The thread's running background shells, oldest first (Thread.background_shells). */
  backgroundShellsOf(id: string): readonly ShellCall[] {
    return this.shells.get(id) ?? [];
  }

  /**
   * thread.shell.stop: the stop note, then the shell ends killed, as the daemon's stop
   * does once Claude reports it.
   */
  stopShell(id: string, taskId: string): void {
    const shell = (this.shells.get(id) ?? []).find((c) => c.taskId === taskId);
    if (!shell) throw new CommandError("notfound", `thread ${id} runs no background shell "${taskId}"`);
    this.append(id, this.item(id, { case: "note", value: { text: `Stopped background shell: ${shell.command || shell.description}` } }));
    this.endShell(id, true, taskId);
  }

  /**
   * The oldest running shell (or taskId's) ends like the daemon ends it: its call finishes
   * with Claude's summary (an error when failed), the count is published.
   */
  endShell(id: string, failed: boolean, taskId?: string): void {
    this.world.worktreeOf(id);
    const all = this.shells.get(id) ?? [];
    const shell = taskId === undefined ? all[0] : all.find((c) => c.taskId === taskId);
    const running = shell ? [shell, ...all.filter((c) => c !== shell)] : all;
    if (!shell) throw new CommandError("invalid", `thread ${id} has no background shell running`);
    const call = this.log(id).items.find((x) => x.id === shell.toolUseId);
    if (call?.payload?.case === "toolCall") {
      this.update(id, {
        ...call,
        updatedAt: timestampFromDate(new Date()),
        payload: { case: "toolCall", value: { ...call.payload.value, status: failed ? ToolCallStatus.ERROR : ToolCallStatus.DONE, isError: failed, output: shellSummary(shell, failed) } },
      } as ItemInit);
    }
    if (running.length > 1) this.shells.set(id, running.slice(1));
    else this.shells.delete(id);
    this.world.agentsChanged(id);
  }

  /**
   * endRuns and endBgShells (agents_runner.go, bgshells_runner.go): the process is gone
   * (why, "the daemon stopped"), so the runs still running fail with `<why> before the agent
   * finished` and the shells end with `<why> before the shell finished`; a background call's
   * error becomes its output.
   */
  orphanBackground(id: string, why: string): void {
    const now = new Date();
    const ms = (t: AgentRunInit["startedAt"]) => (t ? Number(t.seconds ?? 0n) * 1000 + Math.floor((t.nanos ?? 0) / 1e6) : 0);
    const endCall = (toolUseId: string, output: string) => {
      const call = this.log(id).items.find((x) => x.id === toolUseId);
      if (call?.payload?.case !== "toolCall") return;
      this.update(id, { ...call, updatedAt: timestampFromDate(now), payload: { case: "toolCall", value: { ...call.payload.value, status: ToolCallStatus.ERROR, isError: true, output } } } as ItemInit);
    };
    const runs = this.agents.get(id) ?? [];
    if (runs.some((r) => r.status === ThreadAgentStatus.RUNNING)) {
      const ended = runs.map((r): AgentRunInit => {
        if (r.status !== ThreadAgentStatus.RUNNING) return r;
        const from = ms(r.resumedAt) || ms(r.startedAt);
        const ran = from > 0 ? now.getTime() - from : 0;
        return { ...r, status: ThreadAgentStatus.FAILED, error: `${why} before the agent finished`, endedAt: timestampFromDate(now), durationMs: BigInt(Math.max(Number(r.durationMs ?? 0n), ran)) };
      });
      for (const r of ended) if (r.background && r.toolUseId && r.error === `${why} before the agent finished`) endCall(r.toolUseId, r.error);
      this.setAgents(id, ended);
    }
    const shells = this.shells.get(id) ?? [];
    if (shells.length === 0) return;
    for (const sh of shells) if (sh.toolUseId) endCall(sh.toolUseId, `${why} before the shell finished`);
    this.shells.delete(id);
    this.world.agentsChanged(id);
  }

  /** Replaces the thread's runs, publishes the Watch's `agents` event (the whole list) and the thread's counts. */
  setAgents(id: string, runs: AgentRunInit[]): void {
    // runList: by start time (none last), then id.
    const by = <T>(x: T, y: T) => (x < y ? -1 : x > y ? 1 : 0);
    runs = runs.toSorted((a, b) => by(!a.startedAt, !b.startedAt) || by(a.startedAt?.seconds ?? 0n, b.startedAt?.seconds ?? 0n) || by(a.startedAt?.nanos ?? 0, b.startedAt?.nanos ?? 0) || by(a.id ?? "", b.id ?? ""));
    if (runs.length > 0) this.agents.set(id, runs);
    else this.agents.delete(id);
    const l = this.log(id);
    l.seq++;
    this.publish(id, { event: { case: "agents", value: { threadId: id, seq: BigInt(l.seq), agents: runs } } });
    this.world.agentsChanged(id);
  }

  /** A new thread's Claude has not answered initialize yet: it offers none (the daemon's nil list). */
  noCommandsYet(id: string): void {
    this.slash.set(id, []);
  }

  /**
   * Claude answered initialize (runner.onSlashCommands): its list replaces the cached one,
   * and a change (setSlashCommands) publishes the Watch's `commands` event.
   */
  handshake(id: string): void {
    const next = slashCommandsFixture();
    if (JSON.stringify(this.commandsOf(id)) === JSON.stringify(next)) {
      this.slash.set(id, next);
      return;
    }
    this.slash.set(id, next);
    const l = this.log(id);
    l.seq++;
    this.publish(id, { event: { case: "commands", value: { threadId: id, seq: BigInt(l.seq), commands: next } } });
  }

  /** Whether the thread offers a slash command called name (the daemon's offersSlashCommand). */
  offersSlashCommand(id: string, name: string): boolean {
    return this.commandsOf(id).some((c) => c.name === name);
  }

  /**
   * The slash commands Claude last reported. The daemon caches them and keeps them after
   * the process ends (threadcache_db.go), so a thread whose Claude ever started has them,
   * running or not; one whose Claude failed before its handshake has none.
   */
  private commandsOf(id: string): SlashCommandInit[] {
    const own = this.slash.get(id);
    if (own) return own;
    if (this.world.statusOf(id) === ThreadStatus.ERROR && this.world.reasonOf(id) === "did not start") return [];
    return slashCommandsFixture();
  }

  /** The thread's MCP status (mock/mcp.ts); undefined when it has none. Throws for an unknown thread. */
  mcpOf(id: string): McpStatusInit | undefined {
    this.world.worktreeOf(id);
    return this.mcp.get(id);
  }

  /** Replaces the thread's MCP status and publishes the Watch's `mcp` event. */
  setMcp(id: string, status: McpStatusInit | undefined): void {
    if (status) this.mcp.set(id, status);
    else this.mcp.delete(id);
    const l = this.log(id);
    l.seq++;
    this.publish(id, { event: { case: "mcp", value: { threadId: id, seq: BigInt(l.seq), status } } });
  }

  /** The Watch's first event. */
  snapshot(id: string): ThreadEventInit {
    return { event: { case: "snapshot", value: this.snapshotValue(id, true) } };
  }

  /** The EventService thread source's snapshot: pending requests of threads that have any. */
  pendingSnapshot(): ThreadEventInit {
    const threads = [...this.logs.entries()].filter(([, l]) => l.pending.length > 0).map(([threadId, l]) => ({ threadId, seq: BigInt(l.seq), pending: l.pending }));
    return { event: { case: "pendingSnapshot", value: { threads } } };
  }

  /** Whether a window shows the thread now: a WatchThread stream is open on it (the daemon's PresenceDeps.Viewed). */
  viewed(id: string): boolean {
    return (this.logs.get(id)?.watchers ?? 0) > 0;
  }

  /**
   * ThreadService.WatchThread: the snapshot, then this thread's events; counts as a viewer
   * while open. An unknown thread throws here, before any event (NotFound); a thread removed
   * while watched ends the stream with NotFound (api/thread.go), via `removed`.
   */
  watch(id: string, signal: AbortSignal): AsyncGenerator<ThreadEventInit> {
    this.world.worktreeOf(id);
    return this.watchLive(id, signal);
  }

  private async *watchLive(id: string, signal: AbortSignal): AsyncGenerator<ThreadEventInit> {
    const l = this.log(id);
    l.watchers++;
    this.world.viewOpened(id);
    this.seen(id);
    try {
      const live = this.hub.subscribe(signal);
      yield this.snapshot(id);
      for await (const { threadId, event, removed, ended } of live) {
        if (ended) return;
        if (threadId !== id) continue;
        if (removed) {
          // The store's RemovedError: the tombstone's name, id and time.
          try {
            this.world.worktreeOf(id);
          } catch (err) {
            if (err instanceof CommandError) throw new ConnectError(err.message, Code.NotFound, undefined, err.detail?.removed ? [{ desc: RemovedThreadSchema, value: err.detail.removed }] : undefined);
          }
          throw new ConnectError(`thread not found: ${id}`, Code.NotFound);
        }
        if (event) yield event;
      }
    } finally {
      l.watchers--;
    }
  }

  /** Every thread's log events, for the watches of pages. Unlike watch this is no viewer: nothing counts as seen. */
  follow(signal: AbortSignal): AsyncGenerator {
    return this.hub.subscribe(signal);
  }

  /** The daemon stops (World.restartDaemon): every open watch ends, before the stop cuts a turn, as the daemon's do when it exits. */
  endWatches(): void {
    this.hub.publish({ threadId: "", ended: true });
  }

  /** A new daemon instance: each thread's events are numbered from 1 again (seq is per instance). */
  renumber(): void {
    for (const l of this.logs.values()) l.seq = 0;
  }

  /** The thread was removed: its open watches end with NotFound, its log goes, and what was scripted for it ends (still). */
  removed(id: string): void {
    this.lives.set(id, (this.lives.get(id) ?? 0) + 1);
    this.hub.publish({ threadId: id, removed: true });
  }

  /**
   * A finished turn is seen while someone watches: "finished" becomes "at prompt". An error
   * status stays, like the daemon's (a failed start ends with a turn end too), and so does a
   * woken snooze (the daemon's clearedWhenSeen): only Clear, a send, a snooze or archiving end it.
   */
  /**
   * Presence became attended (attended.go AttendedChanged): every thread with an open
   * Watch is seen, as if its view had just opened.
   */
  attendedRose(): void {
    for (const [id, l] of this.logs) if (l.watchers > 0) this.seen(id);
  }

  /** The thread gained the window's focus (unread.go FocusChanged): a watched thread is seen. */
  focused(id: string): void {
    this.seen(id);
  }

  /** A viewer counts as the user seeing the thread only while presence is attended. */
  private attendedBy(l: { watchers: number }): boolean {
    return l.watchers > 0 && this.world.attended();
  }

  private seen(id: string): void {
    // A mark held against the view it was made in front of stays (unread.go unreadHold).
    if (this.world.unreadHeld(id)) return;
    const l = this.log(id);
    if (this.attendedBy(l) && this.world.clearWakeLimit(id) && this.world.reasonOf(id) === "wake limit") {
      this.world.setStatus(id, ThreadStatus.IDLE, "at prompt", true);
      return;
    }
    const last = l.items[l.items.length - 1];
    // A thread reading waiting stays so: the overlay outlives a look, like the daemon's (mock/wakes.ts).
    if (this.attendedBy(l) && l.pending.length === 0 && last?.payload?.case === "turnEnd" && this.world.statusOf(id) !== ThreadStatus.ERROR && this.world.reasonOf(id) !== "snooze ended" && !this.wakes.has(id)) this.world.setStatus(id, ThreadStatus.IDLE, "at prompt", true);
  }

  private item(id: string, payload: ItemInit["payload"], over: Partial<ItemInit> & { at?: Date; until?: Date } = {}): ItemInit {
    const l = this.log(id);
    const { at, until, ...rest } = over;
    const created = at ?? new Date();
    // Consecutive, like the daemon's (items.go nextOrd++): `#N` counts items.
    const n = l.nextOrdinal++;
    // Every message that is not a wake is the user's origin, as the daemon sends it (MESSAGE_ORIGIN_USER).
    const p = payload?.case === "userMessage" && !payload.value.origin ? { case: "userMessage" as const, value: { ...payload.value, origin: MessageOrigin.USER } } : payload;
    return { id: `${id}-i${String(n)}`, ordinal: BigInt(n), createdAt: timestampFromDate(created), updatedAt: timestampFromDate(until ?? created), payload: p, ...rest } as ItemInit;
  }

  private append(id: string, it: ItemInit): ItemInit {
    const l = this.log(id);
    l.items.push(it);
    l.seq++;
    this.publish(id, { event: { case: "appended", value: { threadId: id, seq: BigInt(l.seq), item: it } } });
    if (it.payload?.case === "toolCall" && !it.parentToolUseId) this.world.toolsChanged(id);
    return it;
  }

  private update(id: string, it: ItemInit): void {
    const l = this.log(id);
    const i = l.items.findIndex((x) => x.id === it.id);
    if (i < 0) return;
    l.items[i] = it;
    l.seq++;
    this.publish(id, { event: { case: "updated", value: { threadId: id, seq: BigInt(l.seq), item: it } } });
    this.requestSettled(id, it);
    if (it.payload?.case === "toolCall" && !it.parentToolUseId) this.world.toolsChanged(id);
  }

  /**
   * The projector's running tool (busytool.go busyCalls.line): the latest started top-level
   * tool call whose result has not arrived, as its line; "" for none. A background Agent or
   * shell call stays running here until its run ends, but its launch was its result there.
   */
  busyLine(id: string, cwd: string): string {
    const live = new Set<string>();
    for (const r of this.agents.get(id) ?? []) if (r.status === ThreadAgentStatus.RUNNING && r.toolUseId) live.add(r.toolUseId);
    for (const sh of this.shells.get(id) ?? []) if (sh.toolUseId) live.add(sh.toolUseId);
    const it = this.log(id).items.findLast((x) => x.payload?.case === "toolCall" && !x.parentToolUseId && x.payload.value.status === ToolCallStatus.RUNNING && !live.has(x.id ?? ""));
    return it?.payload?.case === "toolCall" ? toolLine(it.payload.value.name ?? "", it.payload.value.inputJson ?? "", cwd) : "";
  }

  /** requestSettled (passup.go): a worker's request that left pending withdraws its pass-up, after the caller. */
  private requestSettled(id: string, it: ItemInit): void {
    const p = it.payload;
    if (this.passUps.size === 0 || (p?.case !== "question" && p?.case !== "permission") || p.value.state === ThreadRequestState.PENDING) return;
    const req = p.value.requestId ?? "";
    const why = `withdrawn: the worker's ${p.case === "permission" ? "permission prompt" : "question"} was answered or withdrawn`;
    queueMicrotask(() => {
      this.withdrawPassUps((x) => x.worker === id && x.kind !== "ask" && x.workerReq === req, why);
    });
  }

  /** withdrawPassUps (passup.go): the open pass-ups match picks go, their items on the lead cancelled with why. */
  private withdrawPassUps(match: (p: { lead: string; worker: string; workerReq: string; kind: PassUpKind }) => boolean, why: string): void {
    for (const [req, p] of [...this.passUps]) {
      if (!match(p)) continue;
      this.passUps.delete(req);
      this.cancelPassUpItem(p.lead, req, why);
    }
  }

  /** putAwayPassUpsLocked (passup.go): thread id archived withdraws the pass-ups it is the lead or the worker of. */
  putAwayPassUps(id: string): void {
    const first = [...this.passUps.values()].find((p) => p.lead === id || p.worker === id);
    if (!first) return;
    this.withdrawPassUps((p) => p.lead === id || p.worker === id, first.lead === id ? "withdrawn: this thread was archived or removed" : "withdrawn: the worker was archived or removed");
  }

  /** cancelPassUpItem (passup.go): lead's passed-up request requestId, still pending, is cancelled with why; the lead's status follows. */
  private cancelPassUpItem(lead: string, requestId: string, why: string): void {
    if (!this.logs.has(lead)) return;
    const l = this.log(lead);
    const it = l.items.find((x) => (x.payload?.case === "question" || x.payload?.case === "permission") && x.payload.value.requestId === requestId);
    if ((it?.payload?.case === "question" || it?.payload?.case === "permission") && it.payload.value.state === ThreadRequestState.PENDING) {
      this.update(lead, { ...it, updatedAt: timestampFromDate(new Date()), payload: { ...it.payload, value: { ...it.payload.value, state: ThreadRequestState.CANCELLED, message: why } } } as ItemInit);
    }
    if (l.pending.some((x) => x.requestId === requestId)) this.setPending(lead, l.pending.filter((x) => x.requestId !== requestId));
    this.showPassUps(lead);
  }

  /**
   * A request of the app's own on thread `id` (mock/requests.ts; appask.go writeAppAsk): its
   * permission item and its pending entry. It blocks no turn.
   */
  addAppAsk(id: string, value: Extract<ItemInit["payload"], { case: "permission" }>["value"], pending: { requestId: string; toolName: string; summary: string; fromThreadId?: string }): void {
    const it = this.append(id, this.item(id, { case: "permission", value }));
    this.setPending(id, [...this.log(id).pending, { ...pending, question: false, itemId: it.id ?? "" }]);
  }

  /**
   * ReaskAppAsk (appask.go): request `requestId`'s item on thread `id` waits again, with `value`
   * in place of what it asked (its passed-up line kept), and is pending again. false when the
   * thread has no such item.
   */
  reopenAppAsk(id: string, requestId: string, value: Extract<ItemInit["payload"], { case: "permission" }>["value"], pending: { requestId: string; toolName: string; summary: string; fromThreadId?: string }): boolean {
    if (!this.logs.has(id)) return false;
    const l = this.log(id);
    const it = l.items.find((x) => x.payload?.case === "permission" && x.payload.value.requestId === requestId);
    if (it?.payload?.case !== "permission") return false;
    const passedUp = it.payload.value.passedUp;
    this.update(id, { ...it, updatedAt: timestampFromDate(new Date()), payload: { case: "permission", value: { ...value, ...(passedUp && { passedUp }) } } } as ItemInit);
    this.setPending(id, [...l.pending.filter((x) => x.requestId !== requestId), { ...pending, question: false, itemId: it.id ?? "" }]);
    return true;
  }

  /** closeAppItems (appask.go): request `requestId`'s item on thread `id` changes with `change`, and leaves pending; undefined when it has none. */
  closeAppAsk(id: string, requestId: string, change: (v: Extract<ItemInit["payload"], { case: "permission" }>["value"]) => Extract<ItemInit["payload"], { case: "permission" }>["value"]): ItemInit | undefined {
    if (!this.logs.has(id)) return undefined;
    const l = this.log(id);
    const it = l.items.find((x) => x.payload?.case === "permission" && x.payload.value.requestId === requestId);
    let out: ItemInit | undefined;
    if (it?.payload?.case === "permission" && it.payload.value.state === ThreadRequestState.PENDING) {
      out = { ...it, updatedAt: timestampFromDate(new Date()), payload: { case: "permission", value: change(it.payload.value) } } as ItemInit;
      this.update(id, out);
    }
    if (l.pending.some((x) => x.requestId === requestId)) this.setPending(id, l.pending.filter((x) => x.requestId !== requestId));
    return out;
  }

  /** passUpOverlayLocked (passup.go): the lead shows its oldest open passed-up request, or its own status once none is open. */
  private showPassUps(lead: string): void {
    const p = this.log(lead).pending.find((x) => x.fromThreadId);
    this.world.passUp(lead, p ? `${p.question ? "question" : "permission"}: ${p.summary ?? ""}` : null, isAppRequest(p?.requestId ?? ""));
  }

  private setPending(id: string, pending: PendingInit[]): void {
    const l = this.log(id);
    l.pending = pending;
    l.seq++;
    const value = { threadId: id, seq: BigInt(l.seq), pending };
    this.publish(id, { event: { case: "pending", value } });
    this.source({ event: { case: "pending", value } });
  }

  /**
   * POST /__mock/thread/ask: Claude asks in the thread's turn (one starts when none runs) the
   * captured AskUserQuestion (claudestream/testdata/ask.jsonl) or a Write permission
   * (write-allow.jsonl), appended to its conversation; thread.respond answers it as any other.
   */
  askNow(id: string, kind: "question" | "permission"): void {
    this.world.worktreeOf(id);
    if (!this.world.isConnected(id)) throw new CommandError("refused", `thread ${id} is not running`);
    if (this.world.statusOf(id) !== ThreadStatus.BUSY) this.world.setStatus(id, ThreadStatus.BUSY, "working");
    const l = this.log(id);
    const n = String(l.nextOrdinal);
    const question = kind === "question";
    const input = question
      ? { questions: [{ question: "Which color do you prefer?", header: "Color", options: [{ label: "Red", description: "Choose red as your preferred color." }, { label: "Blue", description: "Choose blue as your preferred color." }], multiSelect: false }] }
      : { file_path: `${this.world.worktreeOf(id)}/hello.txt`, content: "hi" };
    const name = question ? "AskUserQuestion" : "Write";
    const toolUseId = `toolu_ask_${id}_${n}`;
    this.append(id, this.item(id, { case: "toolCall", value: { toolUseId, name, inputJson: JSON.stringify(input), status: ToolCallStatus.RUNNING } }, { id: toolUseId }));
    const requestId = `req-ask-${id}-${n}`;
    const value = { requestId, toolName: name, displayName: name, toolUseId, inputJson: JSON.stringify(input), description: question ? "" : "hello.txt", state: ThreadRequestState.PENDING };
    const item = this.append(id, this.item(id, question ? { case: "question", value } : { case: "permission", value }));
    const summary = question ? "Which color do you prefer?" : "Write hello.txt";
    this.setPending(id, [...l.pending, { requestId, itemId: item.id, question, toolName: name, summary }]);
    this.world.setStatus(id, ThreadStatus.NEEDS_ATTENTION, `${question ? "question" : "permission"}: ${summary}`);
  }

  /** The open question's answer (or, with unanswered, why none came): mock/replies.ts. */
  answerReply(id: string, unanswered: string): boolean {
    return answerReply(
      this.log(id).items,
      unanswered,
      (payload) => this.append(id, this.item(id, payload)),
      (it) => {
        this.update(id, it);
      },
    );
  }

  /** An item replaced in place by `f` (a sent note the daemon updates: mock/peerLines.ts), published to the thread's watchers. */
  patch(id: string, itemId: string, f: (it: ItemInit) => ItemInit): void {
    const it = this.log(id).items.find((x) => x.id === itemId);
    if (it) this.update(id, f(it));
  }

  /** thread.Manager.MarkUndone: the theme item of thread id that carries the undo undoId says undone; false for none. */
  markUndone(id: string, undoId: string): boolean {
    const it = this.log(id).items.find((x) => x.payload?.case === "theme" && x.payload.value.undoId === undoId);
    if (it?.payload?.case !== "theme") return false;
    const value: ThemeItemInit = { ...it.payload.value, $typeName: undefined, undone: true };
    this.update(id, { ...it, $typeName: undefined, payload: { case: "theme", value } });
    return true;
  }

  /**
   * thread.Manager.ShowChange (store/thread changes.go): the change of a thread's own call, or of
   * a page's in its tab, in the turn's changes item, a new one after the latest user message;
   * nothing for an undo that an item shows already.
   */
  showChange(id: string, c: ChangeInit): void {
    if (!this.world.facts(id)) return;
    const items = this.log(id).items;
    if (items.some((it) => carries(it, c.undoId ?? ""))) return;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it?.payload?.case === "userMessage") break;
      if (it?.payload?.case !== "changes") continue;
      const entries = [...(it.payload.value.entries ?? []), c];
      const over = Math.max(0, entries.length - MAX_CHANGES);
      const value = { entries: entries.slice(over), dropped: (it.payload.value.dropped ?? 0) + over };
      this.update(id, { ...it, $typeName: undefined, updatedAt: timestampFromDate(new Date()), payload: { case: "changes", value } });
      return;
    }
    this.append(id, this.item(id, { case: "changes", value: { entries: [c], dropped: 0 } }));
  }

  /**
   * thread.Manager.MarkUndo: every changes entry, in every thread (a fork's copy too), of the
   * undo undoId says undone, or what its last run left; false for none.
   */
  markUndo(undoId: string, undone: boolean, note: string): boolean {
    let any = false;
    for (const [id, l] of this.logs) {
      for (const it of l.items) {
        if (it.payload?.case !== "changes" || !carries(it, undoId)) continue;
        const entries = (it.payload.value.entries ?? []).map((e) => (e.undoId !== undoId ? e : undone ? { ...e, undone: true, note: "" } : { ...e, note }));
        this.update(id, { ...it, $typeName: undefined, payload: { case: "changes", value: { ...it.payload.value, $typeName: undefined, entries } } });
        any = true;
      }
    }
    return any;
  }

  /** A new streaming text item (e.g. a subagent's reply arriving while a prompt waits); /delta extends it. */
  stream(id: string, text: string): void {
    this.append(id, this.item(id, { case: "assistantText", value: { text } }, { streaming: true }));
  }

  /**
   * A tool call that starts running now and keeps running (POST /__mock/thread/tool): the
   * live turn's running row, or one more of a parallel batch. Its item id is its tool_use
   * id, like the daemon's; /finish ends it interrupted.
   */
  runTool(id: string, name: string, input: object, done = false): void {
    const toolUseId = `toolu_mock_run_${String(this.log(id).nextOrdinal)}`;
    this.append(id, this.item(id, { case: "toolCall", value: { toolUseId, name, inputJson: JSON.stringify(input), status: done ? ToolCallStatus.DONE : ToolCallStatus.RUNNING } }, { id: toolUseId }));
  }

  /** Text appended to the streaming text item (a delta). */
  delta(id: string, text: string): void {
    const l = this.log(id);
    const it = [...l.items].reverse().find((x) => x.streaming && x.payload?.case === "assistantText");
    if (!it || it.payload?.case !== "assistantText") return;
    it.payload.value = { text: (it.payload.value.text ?? "") + text };
    l.seq++;
    this.publish(id, { event: { case: "delta", value: { threadId: id, seq: BigInt(l.seq), itemId: it.id, ordinal: it.ordinal, field: ThreadItemDelta_Field.TEXT, text } } });
  }

  /**
   * Ends the running turn like the daemon: the turn_end carries Claude's running total
   * (the previous one + 0.04, or `total`), the turn's own cost (0.04, or `turnCost`: a
   * restart can make it differ from the totals' difference) and the model that replied.
   */
  finish(id: string, opts: { rest?: string; interrupted?: boolean; total?: number; turnCost?: number; model?: string; terminalReason?: string } = {}): void {
    const l = this.log(id);
    const it = [...l.items].reverse().find((x) => x.streaming);
    if (it) {
      if (opts.rest) this.delta(id, opts.rest);
      this.update(id, { ...it, streaming: false, updatedAt: timestampFromDate(new Date()) });
    }
    // A worker's question it passed up is no request of its turn: it stays open (passup.go unfinished).
    const own = l.pending.filter((p) => !p.fromThreadId);
    if (own.length > 0) {
      for (const p of own) {
        const req = l.items.find((x) => x.id === p.itemId);
        if (req && (req.payload?.case === "permission" || req.payload?.case === "question")) {
          // Claude's control_cancel_request on the interrupt (stream.go: "withdrawn by Claude").
          this.update(id, { ...req, payload: { case: req.payload.case, value: { ...req.payload.value, state: ThreadRequestState.CANCELLED, message: "withdrawn by Claude" } } } as ItemInit);
        }
      }
      this.setPending(id, l.pending.filter((p) => p.fromThreadId));
    }
    // A background Agent call stays running until its run ends (mock/agents.ts endAgent); so do its
    // run's calls, and a background shell's call until the shell ends (bgshells.go).
    const runs = this.agents.get(id) ?? [];
    const live = new Set(runs.filter((r) => r.status === ThreadAgentStatus.RUNNING).map((r) => r.toolUseId ?? ""));
    for (const sh of this.shells.get(id) ?? []) if (sh.toolUseId) live.add(sh.toolUseId);
    for (const x of l.items) {
      if (x.payload?.case === "toolCall" && x.payload.value.status === ToolCallStatus.RUNNING && !live.has(x.id ?? "") && !live.has(x.parentToolUseId ?? "")) {
        this.update(id, { ...x, payload: { case: "toolCall", value: { ...x.payload.value, status: ToolCallStatus.ERROR, isError: true, output: "Interrupted" } } } as ItemInit);
      }
    }
    // The turn's opening message: the first message after the previous turn_end (a steer is none).
    const lastEnd = l.items.findLastIndex((x) => x.payload?.case === "turnEnd");
    const opening = l.items.slice(lastEnd + 1).find((x) => x.payload?.case === "userMessage" && x.payload.value.delivery !== MessageDelivery.QUEUED);
    const started = opening?.createdAt ? Number(opening.createdAt.seconds) * 1000 + Math.floor((opening.createdAt.nanos ?? 0) / 1e6) : Date.now();
    const prevCost = [...l.items].reverse().find((x) => x.payload?.case === "turnEnd");
    const cost = opts.total ?? (prevCost?.payload?.case === "turnEnd" ? (prevCost.payload.value.costUsd ?? 0) : 0) + 0.04;
    const turnCostUsd = opts.turnCost ?? 0.04;
    const picked = this.world.modelOf(id);
    // Claude names the model of a reply without the context window's "[1m]".
    const model = opts.model ?? picked.replace(/\[1m\]$/, "");
    this.append(
      id,
      this.item(id, {
        case: "turnEnd",
        value: opts.interrupted
          ? { subtype: "error_during_execution", isError: true, interrupted: true, terminalReason: opts.terminalReason ?? (own.length > 0 ? "aborted_tools" : "aborted_streaming"), durationMs: BigInt(Date.now() - started), costUsd: cost, turnCostUsd, model }
          : { subtype: "success", durationMs: BigInt(Date.now() - started), numTurns: 3, costUsd: cost, turnCostUsd, model, stopReason: "end_turn" },
      }),
    );
    this.world.recordResult(id, model);
    if (!opts.interrupted) {
      const said = l.items.slice(lastEnd + 1).findLast((x) => !x.parentToolUseId && x.payload?.case === "assistantText" && trimSpace(x.payload.value.text ?? "") !== "");
      this.world.turnReport(id, started, said?.payload?.case === "assistantText" ? trimSpace(said.payload.value.text ?? "") : "");
    }
    this.endTurnStatus(id, opts.interrupted ? null : "");
    if (l.pendingEffort) {
      const effort = l.pendingEffort;
      l.pendingEffort = "";
      this.applyEffort(id, effort);
    }
  }

  /**
   * The status a turn's result leaves (stream_status.go): "finished", or "error: <code>" for a
   * failed turn (`error`: its API status or subtype), until seen; an interrupted turn
   * (`error` null) is seen at once, the user stopped it.
   */
  private endTurnStatus(id: string, error: string | null): void {
    if (error === null || this.attendedBy(this.log(id))) this.world.setStatus(id, ThreadStatus.IDLE, "at prompt");
    else this.world.setStatus(id, ThreadStatus.NEEDS_ATTENTION, error ? `error: ${error}` : "finished");
  }

  /** The restart with the new effort is done: the timeline says so, the flag clears. */
  private applyEffort(id: string, effort: string): void {
    this.append(id, this.item(id, { case: "commandOutput", value: { text: `Set reasoning to ${EFFORT_LEVELS.find((e) => e.value === effort)?.label ?? (effort || "Claude's default")}` } }));
    this.log(id).runningEffort = effort;
    this.world.setEffort(id, effort, false);
  }

  /**
   * thread.restart on a running thread: a running turn is interrupted first, then after a
   * short "restart" the timeline says "Restarted Claude" (the daemon's RestartNote); the
   * conversation is the same.
   */
  restart(id: string): void {
    const l = this.log(id);
    if (this.world.statusOf(id) === ThreadStatus.BUSY || l.pending.length > 0) {
      this.generation++;
      this.finish(id, { interrupted: true });
    }
    const ok = this.still(id);
    this.restarting.add(id);
    setTimeout(() => {
      this.restarting.delete(id);
      if (ok()) this.append(id, this.item(id, { case: "commandOutput", value: { text: "Restarted Claude" } }));
    }, 300);
  }

  /** Whether a restart's new process is still starting (streamState.restart): a reseed waits for it (reseedHoldOf). */
  isRestarting(id: string): boolean {
    return this.restarting.has(id);
  }

  /** A daemon note in the timeline (thread.project.add and remove). */
  addNote(id: string, text: string): void {
    this.append(id, this.item(id, { case: "note", value: { text } }));
  }

  /** A line the daemon writes in the timeline (commandOutput), such as a restart's. */
  addOutput(id: string, text: string): void {
    this.append(id, this.item(id, { case: "commandOutput", value: { text } }));
  }

  /**
   * thread.edit --effort (effort.go): an effort that is not one of
   * Claude's is refused, and so is a thread whose setup runs. A stopped thread only keeps it
   * for its next start. A running one restarts with it once idle (after a short "restart":
   * "Set reasoning to …"), or when its turn ends; an effort the running Claude has already
   * changes nothing (no pending flag, no restart).
   */
  setEffort(id: string, effort: string): "after-turn" | "restart" | "next-message" {
    if (!EFFORTS.includes(effort)) throw new CommandError("invalid", `invalid argument: effort ${goQuote(effort)} (want one of ${EFFORTS.join(", ")})`);
    this.world.worktreeOf(id);
    const f = this.world.facts(id);
    if (f?.settingUp) throw setupError(id, f, "given an effort change");
    if (this.world.isStarting(id)) {
      // A starting process is live: the change waits (EffortPending) and maybeRestart applies it
      // once the handshake is done.
      const l = this.log(id);
      l.runningEffort ||= f?.effort ?? "";
      const pending = effort !== l.runningEffort;
      this.world.setEffort(id, effort, pending);
      if (pending) void this.world.untilStarted(id).then(() => {
        if (this.world.isConnected(id) && this.world.facts(id)?.effort === effort) this.setEffort(id, effort);
      });
      return "restart";
    }
    if (!this.world.isConnected(id)) {
      this.world.setEffort(id, effort, false);
      return "next-message";
    }
    const l = this.log(id);
    l.runningEffort ||= f?.effort ?? "";
    const status = this.world.statusOf(id);
    const onTurn = status === ThreadStatus.BUSY || l.pending.length > 0;
    const pending = effort !== l.runningEffort;
    this.world.setEffort(id, effort, pending);
    if (!pending) {
      l.pendingEffort = "";
      return onTurn ? "after-turn" : "restart";
    }
    if (onTurn) {
      l.pendingEffort = effort;
      return "after-turn";
    }
    const ok = this.still(id);
    this.restarting.add(id);
    setTimeout(() => {
      this.restarting.delete(id);
      if (ok()) this.applyEffort(id, effort);
    }, 300);
    return "restart";
  }

  /**
   * thread.edit --model (conversation.go SetModel): a model is required and must look
   * like one (validateModelEffort); a thread whose setup runs refuses, and a running Claude
   * refuses a model it does not know.
   */
  checkModel(model: string): void {
    if (model === "") throw new CommandError("invalid", "invalid argument: a model is required");
    if (!/^[A-Za-z0-9][A-Za-z0-9._\-[\]]{0,79}$/.test(model)) throw new CommandError("invalid", `invalid argument: model ${goQuote(model)}`);
  }

  setModel(id: string, model: string): void {
    this.checkModel(model);
    this.world.worktreeOf(id);
    const f = this.world.facts(id);
    if (f?.settingUp) throw setupError(id, f, "given a model change");
    // A running Claude takes it over set_model and refuses a model it does not know (setLive,
    // controlErr); a stopped thread's row just takes it.
    if ((this.world.isConnected(id) || this.world.isStarting(id)) && !claudeKnows(model)) {
      throw new CommandError("invalid", `invalid argument: claude refused set_model: Model '${model}' not found`);
    }
    this.world.setModel(id, model);
  }

  /** thread.edit --permission: supervised, accept-edits or auto (thread.new's words); a thread whose setup runs refuses. */
  setPermission(id: string, permission: string): void {
    this.world.worktreeOf(id);
    const f = this.world.facts(id);
    if (f?.settingUp) throw setupError(id, f, "given a permission mode change");
    this.world.setPermission(id, permission);
  }

  /**
   * A worker's question passed up to the user on lead `id` (mock/passUp.ts): its question item
   * (passed_up set) and its pending request with from_thread_id, the lead's status the question.
   * The lead's status before it comes back once it is answered.
   */
  seedPassUp(id: string): void {
    const l = this.log(id);
    const w = PASSUP_WORKER;
    const item = l.items.find((x) => x.payload?.case === "question" && x.payload.value.requestId === PASSUP_REQUEST);
    if (!item) throw new Error(`thread ${id} has no passed-up question`);
    l.pending = [{ requestId: PASSUP_REQUEST, itemId: item.id ?? "", question: true, toolName: "AskUserQuestion", summary: `From ${w.name}: ${PASSUP_QUESTION}`, fromThreadId: w.id }];
    this.passUps.set(PASSUP_REQUEST, { lead: id, worker: w.id, workerReq: "", kind: "ask" });
    this.world.passUp(id, `question: From ${w.name}: ${PASSUP_QUESTION}`);
    this.setPending(id, l.pending);
  }

  /**
   * A worker's request passed up to lead `id` (thread.pass-up, mock/areas/conversation/metadata.ts):
   * the item on the lead, its pending entry with from_thread_id, the lead's status the request.
   */
  passUpTo(id: string, payload: ItemInit["payload"], pending: { requestId: string; question: boolean; toolName: string; summary: string; fromThreadId: string }, reason: string, workerReq: string, kind: PassUpKind): ItemInit {
    this.passUps.set(pending.requestId, { lead: id, worker: pending.fromThreadId, workerReq, kind });
    const it = this.append(id, this.item(id, payload));
    this.world.passUp(id, reason);
    this.setPending(id, [...this.log(id).pending, { ...pending, itemId: it.id ?? "" }]);
    return it;
  }

  /**
   * A worker's permission prompt the app passed up to lead `id` (mock/passUp.ts
   * PASSUP_PERMISSION): its pending request with from_thread_id, the lead's status the prompt.
   */
  seedPassUpPermission(id: string): void {
    const l = this.log(id);
    const p = PASSUP_PERMISSION;
    const item = l.items.find((x) => x.payload?.case === "permission" && x.payload.value.requestId === p.request);
    if (!item) throw new Error(`thread ${id} has no passed-up permission prompt`);
    l.pending = [{ requestId: p.request, itemId: item.id ?? "", question: false, toolName: "Bash", summary: PASSUP_PERMISSION_SUMMARY, fromThreadId: p.worker.id }];
    this.passUps.set(p.request, { lead: id, worker: p.worker.id, workerReq: p.workerRequest, kind: "permission" });
    // The worker's own prompt, still open: the user's answer goes to it.
    const w = this.log(p.worker.id);
    const r = l.items.find((x) => x.id === item.id)?.payload;
    if (r?.case === "permission" && !w.pending.some((x) => x.requestId === p.workerRequest)) {
      const toolUseId = `toolu_${p.workerRequest}`;
      this.append(p.worker.id, this.item(p.worker.id, { case: "toolCall", value: { toolUseId, name: "Bash", inputJson: r.value.inputJson, status: ToolCallStatus.RUNNING } }, { id: toolUseId }));
      const ask = this.append(p.worker.id, this.item(p.worker.id, { case: "permission", value: { ...r.value, requestId: p.workerRequest, toolUseId, passedUp: undefined } }));
      this.setPending(p.worker.id, [...w.pending, { requestId: p.workerRequest, itemId: ask.id ?? "", question: false, toolName: "Bash", summary: `Bash ${p.command}` }]);
    }
    this.world.passUp(id, `permission: ${PASSUP_PERMISSION_SUMMARY}`);
    this.setPending(id, l.pending);
  }

  /**
   * respond for a request a worker passed up (passup.go answerPassUp): a question or a
   * permission prompt is answered on the worker (a worker that no longer asks it withdraws the
   * item: "no longer open"), an ask's answer goes to the worker as the lead's message; the
   * lead's item resolves and the lead gets a wake saying what the user answered.
   */
  private answerPassUp(id: string, p: PendingInit, req: ItemInit, decision: "allow" | "allow-session" | "deny", answers: Record<string, string>, message: string): ItemInit {
    if (req.payload?.case !== "permission" && req.payload?.case !== "question") throw new Error("not a request");
    const requestId = p.requestId ?? "";
    const pu = this.passUps.get(requestId);
    if (!pu) throw new CommandError("notfound", `thread not found: no pending request ${requestId} on thread ${id}`);
    this.passUps.delete(requestId);
    const r = req.payload.value;
    const deny = decision === "deny";
    if (pu.kind !== "ask") {
      try {
        this.respond(pu.worker, pu.workerReq, decision, answers, message);
      } catch (e) {
        if (!(e instanceof CommandError)) throw e;
        this.cancelPassUpItem(id, requestId, "withdrawn: the worker no longer asks it");
        throw new CommandError(e.kind, `thread ${pu.worker}'s request is no longer open: ${e.message}`, e.failed);
      }
    } else if (!deny) {
      const text = `The user answered the question you asked (your lead passed it up to them):\n${answersText(r.inputJson ?? "", answers)}`;
      try {
        this.send(pu.worker, text, [], "", { by: id, reply: "none" });
      } catch (e) {
        this.passUps.set(requestId, pu);
        throw e;
      }
    }
    const word = deny ? "deny" : decision === "allow-session" && req.payload.case === "permission" ? "allow_session" : "allow";
    const resolved = {
      ...req,
      updatedAt: timestampFromDate(new Date()),
      payload:
        req.payload.case === "permission"
          ? { case: "permission", value: { ...r, state: deny ? ThreadRequestState.DENIED : ThreadRequestState.ALLOWED, decision: word, message: deny ? message : "" } }
          : { case: "question", value: { ...r, state: deny ? ThreadRequestState.DENIED : ThreadRequestState.ALLOWED, decision: word, message: deny ? "skipped" : "", answers: deny ? {} : answers } },
    } as ItemInit;
    this.update(id, resolved);
    this.setPending(id, this.log(id).pending.filter((x) => x.requestId !== requestId));
    this.showPassUps(id);
    this.calls.push(`pass-up answered ${pu.worker} ${pu.kind === "permission" ? word : deny ? "skipped" : JSON.stringify(answers)}`);
    this.world.tellLead(id, pu.worker, pu.kind, r, decision, answers, message);
    return resolved;
  }

  /**
   * thread.respond (conversation.go Respond): resolves request
   * `requestId`. A worker's request passed up to the user is answered whatever the lead's
   * state; else a thread that is not running has none pending (FailedPrecondition), and a
   * request no longer pending is NotFound, both naming how it was resolved. Once nothing is
   * pending, the turn carries on: an allowed tool finishes, Claude streams a short reply to
   * what was decided, and the turn ends. A deny with `interrupt` holds the user's queued
   * messages and stops the turn instead.
   */
  respond(id: string, requestId: string, decision: "allow" | "allow-session" | "deny", answers: Record<string, string>, message: string, interrupt = false): ItemInit {
    if (requestId === "") throw new CommandError("invalid", "invalid argument: a request id is required");
    this.world.worktreeOf(id);
    const l = this.log(id);
    if (isAppRequest(requestId)) {
      // answerAppAsk: the app's own, answered on the thread that asked or the one that shows it.
      if (!this.world.requests.shownOn(id, requestId)) throw this.notPending("notfound", id, requestId, "");
      this.world.requests.answer(requestId, { allow: decision !== "deny", inThread: decision === "allow-session", message });
      const it = l.items.find((x) => x.payload?.case === "permission" && x.payload.value.requestId === requestId);
      if (!it) throw new CommandError("notfound", `thread not found: request ${requestId} has no item`);
      return it;
    }
    const p = l.pending.find((x) => x.requestId === requestId);
    if (!p?.fromThreadId) {
      if (!this.world.isConnected(id) && !this.world.isStarting(id)) throw this.notPending("refused", id, requestId, ": Claude is not running");
      if (!p) throw this.notPending("notfound", id, requestId, "");
    }
    const req = l.items.find((x) => x.id === p.itemId);
    if (req?.payload?.case !== "permission" && req?.payload?.case !== "question") throw new CommandError("notfound", `thread not found: request ${requestId} has no item`);
    const r = req.payload.value;
    const isQuestion = req.payload.case === "question";
    const deny = decision === "deny";
    if (isQuestion && !deny) {
      const qs = (JSON.parse(r.inputJson ?? "{}") as { questions?: { question: string }[] }).questions ?? [];
      const missing = qs.find((q) => !trimSpace(answers[q.question] ?? ""));
      if (missing) throw new CommandError("invalid", `invalid argument: no answer for question ${goQuote(missing.question)}`);
    }
    if (r.passedUp) return this.answerPassUp(id, p, req, decision, answers, message);
    // A deny that stops the turn stops like Interrupt: the user's queued messages are held (cancel.go).
    if (deny && interrupt) this.dropQueued(id);
    const resolved = {
      ...req,
      updatedAt: timestampFromDate(new Date()),
      payload: {
        case: req.payload.case,
        value: {
          ...r,
          state: deny ? ThreadRequestState.DENIED : ThreadRequestState.ALLOWED,
          decision: deny ? "deny" : decision === "allow-session" ? "allow_session" : "allow",
          message: deny ? message : "",
          answers: isQuestion && !deny ? answers : {},
        },
      },
    } as ItemInit;
    this.update(id, resolved);
    // The answer clears the request at once; the tool's result is Claude's, after it.
    const rest = l.pending.filter((x) => x.requestId !== p.requestId);
    this.setPending(id, rest);
    const tool = l.items.find((x) => x.payload?.case === "toolCall" && x.payload.value.toolUseId === r.toolUseId);
    if (tool?.payload?.case === "toolCall") {
      const output = deny
        ? denyMessage(message)
        : isQuestion
          ? Object.entries(answers)
              .map(([q, a]) => `"${q}"="${a}"`)
              .join(", ")
          : r.toolName === "Bash"
            ? "To github.com:alexwaumann/code-foundry.git\n + 9f3c2e1...b71d0aa cf/pr-badge-stale -> cf/pr-badge-stale (forced update)"
            : "The file has been updated.";
      this.update(id, { ...tool, updatedAt: timestampFromDate(new Date()), payload: { case: "toolCall", value: { ...tool.payload.value, status: deny ? ToolCallStatus.ERROR : ToolCallStatus.DONE, isError: deny, output } } } as ItemInit);
    }
    if (deny && interrupt) {
      this.generation++;
      this.finish(id, { interrupted: true });
      return resolved;
    }
    const next = rest[0];
    if (next) {
      this.world.setStatus(id, ThreadStatus.NEEDS_ATTENTION, `${next.question ? "question" : "permission"}: ${next.summary ?? ""}`);
      return resolved;
    }
    this.world.setStatus(id, ThreadStatus.BUSY, "working");
    const reply = isQuestion
      ? deny
        ? "No problem, I'll leave those for later."
        : `Thanks: ${Object.values(answers).join("; ")}.`
      : deny
        ? message
          ? `Understood, I won't run that. You said: ${message}`
          : "Understood, I stopped there. Tell me how you'd like to proceed."
        : r.toolName === "Bash"
          ? "Pushed. PR #63 now has the fix."
          : `Done: ${r.toolName ?? "the tool"} ran.`;
    const ok = this.still(id);
    void (async () => {
      await sleep(200);
      if (!ok()) return;
      this.append(id, this.item(id, { case: "assistantText", value: { text: "" } }, { streaming: true }));
      for (const part of reply.match(/.{1,12}/gs) ?? []) {
        await sleep(40);
        if (!ok()) return;
        this.delta(id, part);
      }
      await sleep(80);
      if (!ok() || !this.log(id).items.some((x) => x.streaming)) return;
      this.finish(id);
    })();
    return resolved;
  }

  /**
   * A thread put in a setup (World.scriptSetup): its first message and, for a setup that did
   * not finish, the turn end the daemon closes it with. Watchers get a new snapshot, as for a
   * retry (ItemsReset, which deletes that turn end). The message keeps its id across states.
   */
  loadSetup(id: string, closed: boolean, queued: boolean, first: SetupMessage | null = null): void {
    this.generation++;
    const l = this.log(id);
    const promptId = `${id}-setup-prompt`;
    const prompt = l.items.find((x) => x.id === promptId) ?? this.item(id, { case: "userMessage", value: first ?? { text: SETUP_PROMPT, attachments: [] } }, { id: promptId, at: new Date(Date.now() - 3000) });
    const extra = queued ? [l.items.find((x) => x.id === `${promptId}-queued`) ?? this.item(id, { case: "userMessage", value: { text: "Also check the badge's tooltip.", attachments: [], queued: true } }, { id: `${promptId}-queued` })] : [];
    // Messages sent during the setup stay, as on the daemon's row.
    extra.push(...l.items.filter((x) => x.payload?.case === "userMessage" && x.payload.value.queued === true && x.id !== `${promptId}-queued`));
    const end = closed ? [this.item(id, { case: "turnEnd", value: { subtype: "process_ended", interrupted: true, durationMs: BigInt(5000) } }, { id: `turn-synth-${promptId}` })] : [];
    l.items = [prompt, ...extra, ...end];
    l.pending = [];
    l.seq++;
    this.publish(id, this.snapshot(id));
  }

  /** (Re)builds the scripted conversation in `state` (the sketch's three states, or idle: both turns done). */
  load(id: string, state: ThreadState): void {
    // A scripted reply still running for the previous conversation stops.
    this.generation++;
    this.logs.delete(id);
    this.agents.delete(id);
    this.wakes.delete(id);
    this.shells.delete(id);
    // Checked at the start of its last turn (the status outlives the process); a thread
    // whose Claude never started has none.
    if (state === "crashed") {
      this.mcp.delete(id);
      this.slash.delete(id);
    } else {
      this.mcp.set(id, mcpFixture());
      this.slash.set(id, slashCommandsFixture());
    }
    const l = this.log(id);
    const ago = (min: number, sec = 0) => new Date(Date.now() - min * 60_000 + sec * 1000);
    const it = (payload: ItemInit["payload"], over: Partial<ItemInit> & { at?: Date; until?: Date } = {}) => {
      const x = this.item(id, payload, over);
      l.items.push(x);
      return x;
    };
    if (state === "crashed") {
      // Like the daemon's Send to a stopped thread whose claude exited before the initialize
      // handshake: the message's item, the error item, and the turn end the daemon writes
      // for a turn that never ran (turnclose.go closeOpenTurn). Claude never got the
      // message: the daemon marks it not sent (lifecycle.go unsentStart).
      const prompt = it({ case: "userMessage", value: { ...CRASHED_PROMPT, delivery: MessageDelivery.UNSENT } }, { at: ago(0, -3) });
      it({ case: "error", value: { text: `Claude did not start: exit code 1: ${CRASH_STDERR}` } }, { at: ago(0, -2) });
      it({ case: "turnEnd", value: { subtype: "process_ended", interrupted: true, durationMs: BigInt(1000) } }, { id: `turn-synth-${prompt.id ?? ""}`, at: ago(0, -2) });
      l.seq = l.items.length;
      return;
    }
    const tool = (name: string, input: object, value: { output?: string; isError?: boolean; resultJson?: string; status?: ToolCallStatus }, over: Partial<ItemInit> & { at?: Date; until?: Date } = {}) => {
      const toolUseId = `toolu_${name.toLowerCase()}_${String(l.nextOrdinal)}`;
      // A tool call's item id is its tool_use id, like the daemon's.
      return it({ case: "toolCall", value: { toolUseId, name, inputJson: JSON.stringify(input), status: ToolCallStatus.DONE, ...value } }, { id: toolUseId, ...over });
    };
    const cwd = this.world.worktreeOf(id);
    if (state === "agents") {
      // The agents panel sketch (mock/agents.ts): idle at its prompt, background runs going on,
      // and one background shell (mock/shells.ts).
      const shells: ShellCall[] = [];
      const runs = scriptAgents({ cwd, it, tool, shells });
      this.agents.set(id, runs);
      this.shells.set(id, shells);
      l.seq = l.items.length;
      this.world.setStatus(id, ThreadStatus.IDLE, "at prompt");
      this.world.agentsChanged(id);
      return;
    }
    if (state === "waiting") {
      // Everything that can wake a thread (mock/wakes.ts), idle at its prompt.
      const { shells, runs } = scriptWaiting({ cwd, it, tool });
      this.shells.set(id, shells);
      this.agents.set(id, runs);
      this.wakes.set(id, sampleWakes(id));
      l.seq = l.items.length;
      // Idle at its prompt; the daemon's rule shows it waiting on what is still running (World.applyWaiting).
      this.world.setStatus(id, ThreadStatus.IDLE, "at prompt");
      this.world.agentsChanged(id);
      return;
    }
    if (state === "replies") {
      // Reply marks (mock/replies.ts): told one thread, asked another (still waiting), and
      // answered a third's question; idle at its prompt.
      scriptReplies({ cwd, it, tool });
      l.seq = l.items.length;
      this.world.setStatus(id, ThreadStatus.IDLE, "at prompt");
      return;
    }
    if (state === "servers") {
      // Background shells only (mock/shells.ts): idle at its prompt, two shells running
      // and two servers listening.
      this.shells.set(id, scriptServers({ cwd, it, tool }));
      l.seq = l.items.length;
      this.world.setStatus(id, ThreadStatus.IDLE, "at prompt");
      this.world.agentsChanged(id);
      return;
    }
    if (state === "visual") {
      it({ case: "html", value: { title: "Results", markup: '<div data-tabs><section data-tab="Summary">All runs</section><section data-tab="Detail"><details><summary>Speed</summary><p>Latency fell by half</p></details></section></div>' } }, { at: ago(0, 48) });
      l.seq = l.items.length;
      this.world.setStatus(id, ThreadStatus.IDLE, "at prompt");
      return;
    }
    if (state === "html") {
      // Inline pages, the turn still working so the cards show open: one that renders
      // (mock/files.ts INLINE_PAGE_HTML, themed, asks for its height) and one whose file is
      // gone (the failed state). /__mock/thread/finish ends the turn.
      it({ case: "userMessage", value: { text: "Show me a small page that says hello with a button, inline.", attachments: [] } }, { at: ago(1) });
      tool("Write", { file_path: `${cwd}/docs/hello.html`, content: "<!doctype html>…" }, { output: `File created successfully at: ${cwd}/docs/hello.html` }, { at: ago(0, 50) });
      tool("Bash", { command: "code-foundry artifact.attach docs/hello.html" }, { output: `shown docs/hello.html in thread Fix stale PR badge` }, { at: ago(0, 48) });
      it({ case: "html", value: { path: "docs/hello.html", title: "", baseDir: cwd } }, { at: ago(0, 48) });
      it({ case: "assistantText", value: { text: "Here it is: a heading and a Wave button." } }, { at: ago(0, 46) });
      it({ case: "html", value: { path: "docs/gone.html", title: "An older page", baseDir: cwd } }, { at: ago(0, 44) });
      it({ case: "assistantText", value: { text: "That second one was deleted since, so it cannot be shown." } }, { at: ago(0, 42), streaming: true });
      l.seq = l.items.length;
      this.world.setStatus(id, ThreadStatus.BUSY, "working");
      return;
    }
    if (state === "bridge") {
      // A page that calls Code Foundry through its bridge (mock/bridge-page.html), shown
      // in a working turn: archiving the thread asks first.
      it({ case: "userMessage", value: { text: "Show me a page that checks the bridge.", attachments: [] } }, { at: ago(1) });
      tool("Bash", { command: "code-foundry artifact.attach docs/bridge.html" }, { output: `shown docs/bridge.html in thread Fix stale PR badge` }, { at: ago(0, 48) });
      it({ case: "html", value: { path: "docs/bridge.html", title: "Bridge check", baseDir: cwd } }, { at: ago(0, 48) });
      it({ case: "assistantText", value: { text: "Here it is." } }, { at: ago(0, 46), streaming: true });
      l.seq = l.items.length;
      this.world.setStatus(id, ThreadStatus.BUSY, "working");
      return;
    }
    if (state === "pagelib") {
      // Pages built on the page library (mock/pagelib/): a React board with @cf/ui, the
      // Tailwind runtime, a TSX syntax error and a free-styled mockup; the others show one
      // case each, which the title names.
      it({ case: "userMessage", value: { text: "Show me what pages can be made of.", attachments: [] } }, { at: ago(1) });
      for (const [name, title] of [
        ["tailwind", "Tailwind runtime"], ["broken", "Broken TSX"], ["mockup", "Streaks mockup"], ["roles", "Roles and utilities"], ["margin", "Margins"],
        ["both", "ui.css and the runtime"], ["throw", "Render throws"], ["mismatch", "Mismatched tag"], ["pinned", "Light only"], ["old", "Old addresses"], ["mixed", "Old and new addresses"], ["board", "Thread board"],
      ] as const) {
        it({ case: "html", value: { path: `docs/pagelib/${name}.html`, title, baseDir: cwd } }, { at: ago(0, 48) });
      }
      it({ case: "assistantText", value: { text: "Here they are." } }, { at: ago(0, 46), streaming: true });
      l.seq = l.items.length;
      this.world.setStatus(id, ThreadStatus.BUSY, "working");
      return;
    }
    if (state === "theme") {
      // The model made a theme: it saved and applied the seeded Ocean Dusk, whose card
      // follows the save (Undo back to Catppuccin Mocha).
      it({ case: "userMessage", value: { text: "Make me a dark theme that feels like a tide pool at night. Teal accent, keep the sidebar quieter than Mocha.", attachments: [] } }, { at: ago(2) });
      tool("Bash", { command: "code-foundry theme list catppuccin-mocha" }, { output: '{\n  "id": "catppuccin-mocha", …' }, { at: ago(1, 55) });
      tool("Write", { file_path: "/Users/dev/.code-foundry/artifacts/s-r1/ocean-dusk.json", content: '{ "id": "ocean-dusk", … }' }, { output: "File created successfully" }, { at: ago(1, 50) });
      tool("Bash", { command: "code-foundry theme save --file ~/.code-foundry/artifacts/s-r1/ocean-dusk.json --apply" }, { output: "saved Ocean Dusk (ocean-dusk), a dark theme\napplied: dark theme = Ocean Dusk (ocean-dusk)" }, { at: ago(1, 45) });
      const card = this.world.themeCard("ocean-dusk");
      if (card) it({ case: "theme", value: { theme: card, applied: true, previous: "catppuccin-mocha", undoId: this.world.themeUndo(id, "ocean-dusk", "catppuccin-mocha") } }, { at: ago(1, 45) });
      it(
        {
          case: "assistantText",
          value: {
            text: "Done. I started from Catppuccin Mocha, moved the canvas and surface to a deep blue-black, set the accent to teal, and pinned `sidebar-row-selected` a step lighter so the selected thread still reads on the quieter sidebar. Want the warning colour warmer, or a light pair for daytime?",
          },
        },
        { at: ago(1, 40) },
      );
      it({ case: "turnEnd", value: { subtype: "success", durationMs: 24_000n, numTurns: 4, costUsd: 0.04, turnCostUsd: 0.04, stopReason: "end_turn" } }, { at: ago(1, 40) });
      l.seq = l.items.length;
      this.world.setThemeSlot("dark", "ocean-dusk");
      this.world.setStatus(id, ThreadStatus.IDLE, "at prompt");
      return;
    }
    if (state === "changes" || state === "changes-many") {
      // The thread tidied the user's projects on its own: its changes, each with the user's
      // Undo, under the reply (mock/undoLines.ts), one from a page in its tab.
      it({ case: "userMessage", value: { text: "Tidy up my projects: Web is called Storefront now, docs-old is dead, and drop the Scratch workspace.", attachments: [] } }, { at: ago(2) });
      tool("Bash", { command: "code-foundry workspace list" }, { output: "Web\nScratch" }, { at: ago(1, 55) });
      it({ case: "changes", value: { entries: this.world.seedChanges(id, state === "changes-many", ago(1, 50).getTime()), dropped: 0 } }, { at: ago(1, 50) });
      it({ case: "assistantText", value: { text: "Done. The workspace is called Storefront, docs-old is out of it (its folder is untouched), and Scratch is gone." } }, { at: ago(1, 40) });
      it({ case: "turnEnd", value: { subtype: "success", durationMs: 30_000n, numTurns: 3, costUsd: 0.03, turnCostUsd: 0.03, stopReason: "end_turn" } }, { at: ago(1, 40) });
      l.seq = l.items.length;
      this.world.setStatus(id, ThreadStatus.IDLE, "at prompt");
      return;
    }
    if (state === "html-idle") {
      // Pages a verb showed while the thread sat at its prompt (artifact.attach --thread from a
      // terminal or a child): after a finished turn and outside any, so they arrive open.
      // One follows cf:theme and acks it (hello), one only links the stylesheet (plain), one
      // hard-codes a prefers-color-scheme block (scheme).
      it({ case: "userMessage", value: { text: "Write the release notes.", attachments: [] } }, { at: ago(3) });
      it({ case: "assistantText", value: { text: "Done: the notes are in RELEASE.md." } }, { at: ago(2, 50) });
      it({ case: "turnEnd", value: { subtype: "success", durationMs: 10_000n, numTurns: 1, costUsd: 0.02, turnCostUsd: 0.02, stopReason: "end_turn" } }, { at: ago(2, 50) });
      it({ case: "html", value: { path: "docs/hello.html", title: "", baseDir: cwd } }, { at: ago(1) });
      it({ case: "html", value: { path: "docs/plain.html", title: "", baseDir: cwd } }, { at: ago(1, 5) });
      it({ case: "html", value: { path: "docs/scheme.html", title: "", baseDir: cwd } }, { at: ago(1, 10) });
      l.seq = l.items.length;
      this.world.setStatus(id, ThreadStatus.IDLE, "at prompt");
      return;
    }
    if (state === "long") {
      // Forty short exchanges, many rows taller than the pane: the virtualized list mounts
      // only the rows near the viewport.
      for (let n = 1; n <= 40; n++) {
        it({ case: "userMessage", value: { text: `Question ${String(n)}: what does step ${String(n)} change?`, attachments: [] } }, { at: ago(90 - 2 * n) });
        tool("Bash", { command: `go test ./internal/store/pr/... -run Step${String(n)}` }, { output: Array.from({ length: 6 }, (_, i) => `ok  \tgithub.com/alexwaumann/code-foundry/internal/store/pr/s${String(i)}\t0.${String(i + 1)}s`).join("\n") }, { at: ago(90 - 2 * n, 10) });
        it({ case: "assistantText", value: { text: n % 2 === 0 ? `Answer ${String(n)}:\n\n${ANSWER_HEAD}${GO_BLOCK}` : `Answer ${String(n)}: step ${String(n)} moves one piece of the work along, and the notes say why at some length.` } }, { at: ago(90 - 2 * n, 30) });
        it({ case: "turnEnd", value: { subtype: "success", durationMs: 5_000n, numTurns: 1, costUsd: 0.01, turnCostUsd: 0.01, stopReason: "end_turn" } }, { at: ago(90 - 2 * n, 30) });
      }
      l.seq = l.items.length;
      this.world.setStatus(id, ThreadStatus.IDLE, "at prompt");
      return;
    }
    if (state === "short-turns") {
      // Forty exchanges of one-line rows (folded, four rows of about 26 to 80 px each): the
      // rows near the end are far shorter than the pane, so many of them fill it.
      for (let n = 1; n <= 40; n++) {
        it({ case: "userMessage", value: { text: `Question ${String(n)}?`, attachments: [] } }, { at: ago(90 - 2 * n) });
        tool("Bash", { command: `go test ./internal/store/pr/... -run Step${String(n)}` }, { output: "ok" }, { at: ago(90 - 2 * n, 10) });
        it({ case: "assistantText", value: { text: `Answer ${String(n)}.` } }, { at: ago(90 - 2 * n, 30) });
        it({ case: "turnEnd", value: { subtype: "success", durationMs: 5_000n, numTurns: 1, costUsd: 0.01, turnCostUsd: 0.01, stopReason: "end_turn" } }, { at: ago(90 - 2 * n, 30) });
      }
      l.seq = l.items.length;
      this.world.setStatus(id, ThreadStatus.IDLE, "at prompt");
      return;
    }
    if (state === "html-scroll") {
      // A conversation longer than the pane, ending in a page taller than its card (mock/files.ts
      // TALL_PAGE_HTML), shown outside any turn so it arrives open at the bottom: a wheel up over
      // the page scrolls the thread.
      const long = Array.from({ length: 12 }, (_, i) => `Paragraph ${String(i + 1)}: the notes go on for a while so the thread is taller than its pane.`).join("\n\n");
      for (const n of [1, 2]) {
        it({ case: "userMessage", value: { text: `Write part ${String(n)} of the notes.`, attachments: [] } }, { at: ago(4 - n) });
        it({ case: "assistantText", value: { text: long } }, { at: ago(4 - n, 50) });
        it({ case: "turnEnd", value: { subtype: "success", durationMs: 10_000n, numTurns: 1, costUsd: 0.02, turnCostUsd: 0.02, stopReason: "end_turn" } }, { at: ago(4 - n, 50) });
      }
      it({ case: "html", value: { path: "docs/tall.html", title: "", baseDir: cwd } }, { at: ago(1) });
      l.seq = l.items.length;
      this.world.setStatus(id, ThreadStatus.IDLE, "at prompt");
      return;
    }
    if (state === "html-repeat") {
      // The same page shown in three turns: only the last show is a card, the two before it
      // are link rows to it. The turns' text makes the thread taller than its pane, so a
      // link row's click has somewhere to scroll.
      const long = Array.from({ length: 5 }, (_, i) => `Paragraph ${String(i + 1)}: what changed in this version of the page, at some length.`).join("\n\n");
      const asks = ["Show me a page that says hello.", "Make the greeting bigger.", "Add a wave button."];
      asks.forEach((ask, i) => {
        const at = 6 - 2 * i;
        it({ case: "userMessage", value: { text: ask, attachments: [] } }, { at: ago(at) });
        it({ case: "assistantText", value: { text: long } }, { at: ago(at, 10) });
        it({ case: "html", value: { path: "docs/hello.html", title: i === 2 ? "Hello, third show" : "", baseDir: cwd } }, { at: ago(at, 20) });
        it({ case: "assistantText", value: { text: `Version ${String(i + 1)} is above.` } }, { at: ago(at, 25) });
        it({ case: "turnEnd", value: { subtype: "success", durationMs: 10_000n, numTurns: 1, costUsd: 0.02, turnCostUsd: 0.02, stopReason: "end_turn" } }, { at: ago(at, 25) });
      });
      l.seq = l.items.length;
      this.world.setStatus(id, ThreadStatus.IDLE, "at prompt");
      return;
    }
    const p = (rel: string) => `${cwd}/${rel}`;
    const text = (t: string, over: Partial<ItemInit> & { at?: Date } = {}) => it({ case: "assistantText", value: { text: t } }, over);
    const read = (rel: string, lines: number, at: Date, parent = "") =>
      tool("Read", { file_path: p(rel) }, { output: `     1\tpackage pr\n`, resultJson: JSON.stringify({ type: "text", file: { filePath: p(rel), content: "package pr\n\n// …\n", numLines: lines, startLine: 1, totalLines: lines } }) }, { at, parentToolUseId: parent });

    // Turn 1.
    it(
      {
        case: "userMessage",
        value: {
          text: `The PR badge in the sidebar stays green after a force-push, see [Image: pr-badge-stale.png; ref=${MOCK_ATTACHMENT}] Look at @cf-file://repo-cf/internal/store/pr/poller.go and fix it with /tdd . Keep the fingerprint check-count based in /tmp.`,
          attachments: [MOCK_ATTACHMENT],
          composerText:
            "The PR badge in the sidebar stays green after a force-push, see ![pr-badge-stale.png](cf-attachment://0) Look at [poller.go](cf-file://repo-cf/internal/store/pr/poller.go) and fix it with [/tdd](cf-skill://~/tdd). Keep the fingerprint check-count based in /tmp.",
        },
      },
      { at: ago(9) },
    );
    it({ case: "thinking", value: { text: "The badge reads the poller's fingerprint. If a force-push keeps the check count, nothing changes…" } }, { at: ago(9, 1), until: ago(9, 10) });
    text("I'll read the poller and the fingerprint first, then write a failing test.", { at: ago(9, 11) });
    read("internal/store/pr/poller.go", 212, ago(9, 12));
    read("internal/store/pr/poller_test.go", 148, ago(9, 13));
    tool("Grep", { pattern: "fingerprint", path: p("internal/store/pr") }, { output: "internal/store/pr/poller.go:88:\tfp := fingerprintOf(pr)", resultJson: JSON.stringify({ mode: "content", numLines: 1, numFiles: 1 }) }, { at: ago(9, 14) });
    read("internal/store/pr/gh/client.go", 301, ago(9, 15));
    tool("Grep", { pattern: "Checks", path: p("internal/store/pr/gh") }, { output: "internal/store/pr/gh/client.go:120:\tChecks []Check", resultJson: JSON.stringify({ mode: "content", numLines: 1, numFiles: 1 }) }, { at: ago(9, 16) });
    text("Now the fingerprint itself.", { at: ago(9, 18) });
    read("internal/store/pr/fingerprint.go", 84, ago(9, 19));
    tool("Grep", { pattern: "HeadRefOid", path: p("internal/") }, { output: GREP_OUTPUT, resultJson: JSON.stringify({ mode: "content", numLines: 5, numFiles: 5 }) }, { at: ago(9, 20) });
    read("internal/store/pr/gh/query.graphql", 61, ago(9, 21));
    text(
      "The fingerprint is `CheckCount` + `ReviewState` only, so a force-push that keeps the same checks looks unchanged and the poller never refreshes the badge. The head SHA is already in the batched query.",
      { at: ago(9, 25) },
    );
    const ask = tool(
      "AskUserQuestion",
      { questions: [{ question: "How should the poller notice a force-push?", header: "Fix approach", multiSelect: false, options: [{ label: "Head SHA in the fingerprint", description: "" }, { label: "Poll the PR's events", description: "" }] }] },
      {},
      { at: ago(8, 0) },
    );
    const askCall = ask.payload?.case === "toolCall" ? ask.payload.value : undefined;
    it(
      {
        case: "question",
        value: {
          requestId: "req-approach",
          toolName: "AskUserQuestion",
          toolUseId: askCall?.toolUseId ?? "",
          inputJson: askCall?.inputJson ?? "",
          state: ThreadRequestState.ALLOWED,
          decision: "allow",
          answers: { "How should the poller notice a force-push?": "Head SHA in the fingerprint" },
        },
      },
      { at: ago(8, 1) },
    );
    tool(
      "Write",
      { file_path: p("internal/store/pr/fingerprint_test.go"), content: TEST_FILE },
      { output: `File created successfully at: ${p("internal/store/pr/fingerprint_test.go")}`, resultJson: JSON.stringify({ type: "create", filePath: p("internal/store/pr/fingerprint_test.go"), content: TEST_FILE, structuredPatch: [] }) },
      { at: ago(7, 30) },
    );
    tool("Bash", { command: "go test ./internal/store/pr/ -run TestFingerprint", description: "Run the new test" }, { status: ToolCallStatus.ERROR, isError: true, output: FAIL_OUTPUT }, { at: ago(7, 40), until: ago(7, 40.9) });
    tool(
      "Edit",
      { file_path: p("internal/store/pr/fingerprint.go"), old_string: EDIT_OLD, new_string: EDIT_NEW },
      { output: "The file has been updated.", resultJson: JSON.stringify({ filePath: p("internal/store/pr/fingerprint.go"), structuredPatch: EDIT_PATCH }) },
      { at: ago(7, 0) },
    );
    tool("Bash", { command: "go test ./internal/store/pr/" }, { output: "ok  \tgithub.com/alexwaumann/code-foundry/internal/store/pr\t0.388s", resultJson: JSON.stringify({ stdout: "ok  \tgithub.com/alexwaumann/code-foundry/internal/store/pr\t0.388s", stderr: "" }) }, { at: ago(6, 50), until: ago(6, 51.3) });
    const agent = tool(
      "Agent",
      { description: "Review the fingerprint change", subagent_type: "code-reviewer", prompt: "Review the fingerprint change for missed cases." },
      {
        output: "Looks right.",
        resultJson: JSON.stringify({
          status: "completed",
          totalToolUseCount: 4,
          totalDurationMs: 41_000,
          content: [{ type: "text", text: "Looks right. `HeadRefOid` is already selected in `query.graphql:23`, so no query change. Nit: the test name could say *ForcePush* rather than *HeadMoved*." }],
        }),
      },
      { at: ago(6, 40) },
    );
    const agentId = agent.payload?.case === "toolCall" ? (agent.payload.value.toolUseId ?? "") : "";
    read("internal/store/pr/fingerprint.go", 91, ago(6, 45), agentId);
    read("internal/store/pr/poller.go", 212, ago(6, 46), agentId);
    tool("Grep", { pattern: "fingerprintOf(", path: p("internal/") }, { output: "internal/store/pr/poller.go:88:\tfp := fingerprintOf(pr)", resultJson: JSON.stringify({ mode: "content", numLines: 3, numFiles: 2 }) }, { at: ago(6, 50), parentToolUseId: agentId });
    tool("Bash", { command: "go vet ./internal/store/pr/..." }, { output: "" }, { at: ago(7, 0), parentToolUseId: agentId });
    if (state === "streaming") {
      text(ANSWER_STREAMING, { at: ago(5, 30), streaming: true });
      l.seq = l.items.length;
      this.world.setStatus(id, ThreadStatus.BUSY, "working");
      return;
    }
    text(ANSWER, { at: ago(5, 30) });
    it({ case: "turnEnd", value: { subtype: "success", durationMs: 248_000n, numTurns: 22, costUsd: 1.12, stopReason: "end_turn", inputTokens: 48_200n, outputTokens: 6_100n } }, { at: ago(4, 52) });

    // Turn 2.
    it({ case: "userMessage", value: { text: "Looks good. Run the full suite, then push the branch.", attachments: [] } }, { at: ago(4) });
    tool("Bash", { command: "go test ./..." }, { output: "ok  \tgithub.com/alexwaumann/code-foundry/...\t(412 tests)", resultJson: JSON.stringify({ stdout: "ok  \t…/internal/store/pr\t0.41s\nok  \t…/internal/api\t3.2s\n(412 tests passed)", stderr: "" }) }, { at: ago(3, 12), until: ago(3, 50) });
    if (state === "idle") {
      text("All 412 tests pass and the branch is pushed: PR #63 picked up the fix. The notes are in README.md, and the poller starts at `src/app.ts:12`.", { at: ago(2) });
      // Turn 1 has no turn_cost_usd or model (stored before they were recorded, or a cost the
      // daemon could not tell); turn 2 ran in a new process that started its totals afresh (the difference of
      // the totals would say $0.38).
      it({ case: "turnEnd", value: { subtype: "success", durationMs: 62_000n, numTurns: 4, costUsd: 1.5, turnCostUsd: 1.5, model: "claude-sonnet-5", stopReason: "end_turn" } }, { at: ago(1, 58) });
      l.seq = l.items.length;
      this.world.setStatus(id, ThreadStatus.IDLE, "at prompt");
      return;
    }
    if (state === "multi") {
      text("All 412 tests pass. One thing before I push.", { at: ago(3) });
      const q = tool("AskUserQuestion", MULTI, { status: ToolCallStatus.RUNNING }, { at: ago(2, 58) });
      const qCall = q.payload?.case === "toolCall" ? q.payload.value : undefined;
      const item = it({ case: "question", value: { requestId: "req-checks", toolName: "AskUserQuestion", toolUseId: qCall?.toolUseId ?? "", inputJson: JSON.stringify(MULTI), state: ThreadRequestState.PENDING } }, { at: ago(2, 57) });
      const summary = MULTI.questions[0]?.question ?? "";
      l.pending = [{ requestId: "req-checks", itemId: item.id, question: true, toolName: "AskUserQuestion", summary }];
      l.seq = l.items.length;
      this.world.setStatus(id, ThreadStatus.NEEDS_ATTENTION, `question: ${summary}`);
      this.source({ event: { case: "pending", value: { threadId: id, seq: BigInt(l.seq), pending: l.pending } } });
      return;
    }
    if (state === "subagent") {
      // A subagent's Write waits for permission: the request carries its agent_id, its
      // tool call sits under the Agent call (parent_tool_use_id).
      text("All 412 tests pass. A helper writes the changelog entry before I push.", { at: ago(3) });
      const agent = tool("Agent", { description: "Write the changelog entry", subagent_type: "general-purpose", prompt: "Add a CHANGELOG.md entry for the force-push fix." }, { status: ToolCallStatus.RUNNING, output: "" }, { at: ago(2, 59) });
      const agentUse = agent.payload?.case === "toolCall" ? (agent.payload.value.toolUseId ?? "") : "";
      const write = tool("Write", { file_path: p("CHANGELOG.md"), content: "## Unreleased\n\n- The PR badge refreshes after a force-push.\n" }, { status: ToolCallStatus.RUNNING }, { at: ago(2, 58), parentToolUseId: agentUse });
      const writeCall = write.payload?.case === "toolCall" ? write.payload.value : undefined;
      const perm = it(
        {
          case: "permission",
          value: {
            requestId: "req-sub",
            toolName: "Write",
            displayName: "Write",
            toolUseId: writeCall?.toolUseId ?? "",
            agentId: "a69def54e0124efca",
            inputJson: writeCall?.inputJson ?? "",
            description: "CHANGELOG.md",
            suggestionsJson: JSON.stringify([{ type: "setMode", mode: "acceptEdits", destination: "session" }]),
            state: ThreadRequestState.PENDING,
          },
        },
        { at: ago(2, 57) },
      );
      l.pending = [{ requestId: "req-sub", itemId: perm.id, question: false, toolName: "Write", summary: "Write CHANGELOG.md" }];
      l.seq = l.items.length;
      this.world.setStatus(id, ThreadStatus.NEEDS_ATTENTION, "permission: Write CHANGELOG.md");
      this.source({ event: { case: "pending", value: { threadId: id, seq: BigInt(l.seq), pending: l.pending } } });
      return;
    }
    if (state === "question") {
      text("All 412 tests pass. Two things to settle before I push.", { at: ago(3) });
      const q = tool("AskUserQuestion", QUESTIONS, { status: ToolCallStatus.RUNNING }, { at: ago(2, 58) });
      const qCall = q.payload?.case === "toolCall" ? q.payload.value : undefined;
      const item = it({ case: "question", value: { requestId: "req-push-q", toolName: "AskUserQuestion", toolUseId: qCall?.toolUseId ?? "", inputJson: JSON.stringify(QUESTIONS), state: ThreadRequestState.PENDING } }, { at: ago(2, 57) });
      l.pending = [{ requestId: "req-push-q", itemId: item.id, question: true, toolName: "AskUserQuestion", summary: QUESTIONS.questions[0]?.question ?? "" }];
      l.seq = l.items.length;
      this.world.setStatus(id, ThreadStatus.NEEDS_ATTENTION, `question: ${QUESTIONS.questions[0]?.question ?? ""}`);
      this.source({ event: { case: "pending", value: { threadId: id, seq: BigInt(l.seq), pending: l.pending } } });
      return;
    }
    text("All 412 tests pass. The branch was rebased onto `main` earlier, so this needs a force-push.", { at: ago(3) });
    const push = tool("Bash", { command: PUSH, description: "Force-push the rebased branch so PR #63 picks up the fix." }, { status: ToolCallStatus.RUNNING }, { at: ago(2, 58), streaming: false });
    const pushCall = push.payload?.case === "toolCall" ? push.payload.value : undefined;
    const perm = it(
      {
        case: "permission",
        value: {
          requestId: "req-push",
          toolName: "Bash",
          displayName: "Bash",
          toolUseId: pushCall?.toolUseId ?? "",
          inputJson: pushCall?.inputJson ?? "",
          description: "Force-push the rebased branch so PR #63 picks up the fix.",
          decisionReason: "Accept edits asks before commands",
          suggestionsJson: JSON.stringify([{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "git push:*" }], behavior: "allow", destination: "session" }]),
          state: ThreadRequestState.PENDING,
        },
      },
      { at: ago(2, 57) },
    );
    l.pending = [{ requestId: "req-push", itemId: perm.id, question: false, toolName: "Bash", summary: `Bash ${PUSH}` }];
    l.seq = l.items.length;
    this.world.setStatus(id, ThreadStatus.NEEDS_ATTENTION, `permission: Bash ${PUSH}`);
    this.source({ event: { case: "pending", value: { threadId: id, seq: BigInt(l.seq), pending: l.pending } } });
  }

  /**
   * A default-world thread's short history (mock/world.ts reset), so its timeline is not
   * empty. Leaves the thread's status alone (the world's seed sets it); a "permission"
   * end publishes its pending request on the EventService thread source.
   */
  seed(id: string, h: SeedHistory): void {
    this.logs.delete(id);
    this.agents.delete(id);
    this.shells.delete(id);
    if (h.end === "working" || h.end === "permission") {
      this.mcp.set(id, mcpFixture());
      this.slash.set(id, slashCommandsFixture());
    } else {
      this.mcp.delete(id);
      this.slash.delete(id);
    }
    const l = this.log(id);
    const at = (sec: number) => new Date(Date.now() - h.minutesAgo * 60_000 + sec * 1000);
    const push = (payload: ItemInit["payload"], over: Partial<ItemInit> & { at?: Date; until?: Date } = {}) => {
      const x = this.item(id, payload, over);
      l.items.push(x);
      return x;
    };
    const bash = (command: string, value: { output?: string; status?: ToolCallStatus }, sec: number) => {
      const toolUseId = `toolu_bash_${id}_${String(l.nextOrdinal)}`;
      return push({ case: "toolCall", value: { toolUseId, name: "Bash", inputJson: JSON.stringify({ command }), status: ToolCallStatus.DONE, ...value } }, { id: toolUseId, at: at(sec), until: at(sec + 1) });
    };
    if (h.note) push({ case: "note", value: { text: h.note.text, createdBy: h.note.createdBy ?? "" } }, { id: h.note.id, at: at(0) });
    push({ case: "userMessage", value: { text: h.prompt, attachments: [] } }, { at: at(0) });
    push({ case: "assistantText", value: { text: h.intro } }, { at: at(5) });
    bash(h.command, { output: h.output }, 8);
    if (h.end === "done") {
      push({ case: "assistantText", value: { text: h.reply } }, { at: at(20) });
      push({ case: "turnEnd", value: { subtype: "success", durationMs: 21_000n, numTurns: 3, costUsd: 0.21, turnCostUsd: 0.21, stopReason: "end_turn" } }, { at: at(21) });
    } else if (h.end === "working") {
      push({ case: "assistantText", value: { text: h.reply } }, { at: at(20), streaming: true });
    } else if (h.end === "permission") {
      const call = bash(h.reply, { status: ToolCallStatus.RUNNING }, 20);
      const use = call.payload?.case === "toolCall" ? call.payload.value : undefined;
      const perm = push(
        { case: "permission", value: { requestId: `req-${id}`, toolName: "Bash", displayName: "Bash", toolUseId: use?.toolUseId ?? "", inputJson: use?.inputJson ?? "", description: h.reply, state: ThreadRequestState.PENDING } },
        { at: at(21) },
      );
      l.pending = [{ requestId: `req-${id}`, itemId: perm.id, question: false, toolName: "Bash", summary: `Bash ${h.reply}` }];
    } else {
      push({ case: "error", value: { text: `Claude stopped unexpectedly (exit code ${String(h.exitCode ?? 1)})` } }, { at: at(12) });
    }
    for (const [i, w] of (h.wakes ?? []).entries()) {
      const text = `[code-foundry wake] ${w.title}\n\`\`\`json\n${w.json}\n\`\`\``;
      push({ case: "userMessage", value: { text, attachments: [], origin: MessageOrigin.WAKE, wakeTitle: w.title, wakeJson: w.json } }, { at: at(30 + i) });
    }
    l.seq = l.items.length;
    if (l.pending.length > 0) this.source({ event: { case: "pending", value: { threadId: id, seq: BigInt(l.seq), pending: l.pending } } });
  }

  /**
   * A Needs-you thread's history (World.addNeedsYou): the prompt, Claude's words, then a pending
   * permission to run `command` or a pending question, and the requests in `more` after it, each
   * still open. Sets the thread's status to the oldest ask and publishes them on the EventService
   * thread source.
   */
  seedAsk(id: string, a: { prompt: string; intro: string; minutesAgo: number; ask: MockAsk; more?: MockAsk[] }): void {
    this.logs.delete(id);
    this.agents.delete(id);
    this.shells.delete(id);
    this.mcp.set(id, mcpFixture());
    this.slash.set(id, slashCommandsFixture());
    const l = this.log(id);
    const at = (sec: number) => new Date(Date.now() - a.minutesAgo * 60_000 + sec * 1000);
    const push = (payload: ItemInit["payload"], over: Partial<ItemInit> & { at?: Date; until?: Date } = {}) => {
      const x = this.item(id, payload, over);
      l.items.push(x);
      return x;
    };
    push({ case: "userMessage", value: { text: a.prompt, attachments: [] } }, { at: at(0) });
    push({ case: "assistantText", value: { text: a.intro } }, { at: at(6) });
    l.pending = [a.ask, ...(a.more ?? [])].map((ask, i) => {
      // The first keeps the ids it always had (e2e asserts them); the rest are numbered from 2.
      const n = i === 0 ? "" : `-${String(i + 1)}`;
      const isQuestion = "questions" in ask;
      const name = isQuestion ? "AskUserQuestion" : "Bash";
      const input = "questions" in ask ? { questions: ask.questions } : { command: ask.command, description: ask.description };
      const toolUseId = `toolu_ask_${id}${n}`;
      push({ case: "toolCall", value: { toolUseId, name, inputJson: JSON.stringify(input), status: ToolCallStatus.RUNNING } }, { id: toolUseId, at: at(8 + i * 3) });
      const requestId = `req-ask-${id}${n}`;
      const value = { requestId, toolName: name, displayName: name, toolUseId, inputJson: JSON.stringify(input), description: "questions" in ask ? "" : ask.description, state: ThreadRequestState.PENDING };
      const item = push(isQuestion ? { case: "question", value } : { case: "permission", value }, { at: at(9 + i * 3) });
      const summary = "questions" in ask ? ((ask.questions[0] as { question?: string } | undefined)?.question ?? "") : `Bash ${ask.command.split("\n")[0] ?? ""}`;
      return { requestId, itemId: item.id, question: isQuestion, toolName: name, summary };
    });
    const first = l.pending[0];
    l.seq = l.items.length;
    this.world.setStatus(id, ThreadStatus.NEEDS_ATTENTION, `${first?.question ? "question" : "permission"}: ${first?.summary ?? ""}`);
    this.source({ event: { case: "pending", value: { threadId: id, seq: BigInt(l.seq), pending: l.pending } } });
  }

  /**
   * Ember's chat (mock/emberChat.ts): the resident thread's history, matching the seeded
   * board. Leaves the thread's status alone (idle at its prompt, as World.addResident makes it).
   */
  /**
   * A history written by a script (mock/workerCard.ts) in place of the thread's log; `live`
   * appends to it instead, publishing each item to the thread's watchers.
   */
  script(id: string, write: (s: WorkerCardScript) => void, live = false): void {
    if (!live) {
      this.logs.delete(id);
      this.agents.delete(id);
      this.shells.delete(id);
    }
    const l = this.log(id);
    const it = (payload: ItemInit["payload"], over: Partial<ItemInit> & { at?: Date; until?: Date } = {}) => {
      const x = this.item(id, payload, over);
      if (live) return this.append(id, x);
      l.items.push(x);
      return x;
    };
    const tool = (name: string, input: object, value: { output?: string; status?: ToolCallStatus }, over: Partial<ItemInit> & { at?: Date; until?: Date } = {}) => {
      const toolUseId = `toolu_${name.toLowerCase()}_${id}_${String(l.nextOrdinal)}`;
      return it({ case: "toolCall", value: { toolUseId, name, inputJson: JSON.stringify(input), status: ToolCallStatus.DONE, ...value } }, { id: toolUseId, ...over });
    };
    write({ it, tool });
    if (!live) l.seq = l.items.length;
  }

  /** Ember's chat (mock/emberChat.ts); `live`: a turn still running at its end, a message queued behind it. */
  seedEmber(id: string, live = false, script: (s: EmberChatScript) => void = scriptEmberChat): void {
    this.logs.delete(id);
    this.agents.delete(id);
    this.shells.delete(id);
    const l = this.log(id);
    const it = (payload: ItemInit["payload"], over: Partial<ItemInit> & { at?: Date; until?: Date } = {}) => {
      const x = this.item(id, payload, over);
      l.items.push(x);
      return x;
    };
    const tool = (name: string, input: object, value: { output?: string; status?: ToolCallStatus }, over: Partial<ItemInit> & { at?: Date; until?: Date } = {}) => {
      const toolUseId = `toolu_${name.toLowerCase()}_${String(l.nextOrdinal)}`;
      return it({ case: "toolCall", value: { toolUseId, name, inputJson: JSON.stringify(input), status: ToolCallStatus.DONE, ...value } }, { id: toolUseId, ...over });
    };
    script({ it, tool });
    if (live) scriptEmberLive({ it, tool });
    l.seq = l.items.length;
  }

  /**
   * thread.fork --at, like the daemon (internal/store/thread/forkcut.go) as far as the
   * items tell: the index in the parent's log of the turn end `at` names (its id or
   * "#<ordinal>"), its number and the number of turns. Refused as the daemon does for
   * an item that is not a top-level turn end, one of the turn still running, and a turn
   * a later /compact dropped (the mock's stand-in for the transcript: the turn right
   * before a compaction is in its kept tail).
   */
  forkTurn(parentId: string, at: string, busy: boolean): { end: number; n: number; total: number } {
    const items = this.logs.get(parentId)?.items ?? [];
    let idx = items.findIndex((x) => x.id === at);
    if (idx < 0 && at.startsWith("#")) idx = items.findIndex((x) => String(x.ordinal) === at.slice(1));
    const it = items.at(idx);
    if (idx < 0 || !it) throw new CommandError("invalid", `invalid argument: the thread has no item ${at} (give a turn end's item id, or its #ordinal from thread read)`);
    const isEnd = (x: ItemInit) => x.payload?.case === "turnEnd" && !x.parentToolUseId;
    const ends = items.flatMap((x, i) => (isEnd(x) ? [i] : []));
    if (!isEnd(it)) {
      if (busy && idx > (ends.at(-1) ?? -1) && !it.parentToolUseId) {
        throw passing(`failed precondition: #${String(it.ordinal)} is in the turn that is still running: fork from its turn end once it finishes`);
      }
      // The daemon's item kind, its "_" as spaces (items.go: user_message, permission_request, …).
      const kind = it.payload?.case === "permission" ? "permission request" : (it.payload?.case ?? "item").replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`);
      throw new CommandError("invalid", `invalid argument: #${String(it.ordinal)} (${kind}) is not a turn end: --at takes the turn end of a finished turn (a "turn end" line of thread read)`);
    }
    const n = ends.indexOf(idx) + 1;
    const compaction = items.findIndex((x, i) => i > idx && x.payload?.case === "compaction");
    if (compaction >= 0 && ends.some((e) => e > idx && e < compaction)) {
      throw new CommandError("refused", `failed precondition: the conversation was compacted after turn ${String(n)} and Claude keeps only a summary of it, so a fork cannot start from it; fork from a later turn, or fork the whole thread`);
    }
    return { end: idx, n, total: ends.length };
  }

  /**
   * thread.fork, like the daemon (internal/store/thread/fork.go): the fork's log starts
   * as a copy of the parent's items, renumbered, never live (streaming text dropped, a
   * running tool an error, a pending request cancelled), then the note "Forked from
   * <parent>" where the copy ends. With turn (forkTurn), the copy ends with that turn's
   * end and the note names it.
   */
  fork(parentId: string, id: string, parentName: string, turn?: { end: number; n: number; total: number }): void {
    this.logs.delete(id);
    const why = "the thread was forked before it finished";
    const l = this.log(id);
    const src0 = this.logs.get(parentId)?.items ?? [];
    for (const src of turn ? src0.slice(0, turn.end + 1) : src0) {
      if (src.streaming) continue;
      const it = structuredClone(src);
      it.ordinal = BigInt(l.nextOrdinal++);
      const p = it.payload;
      if (p?.case === "toolCall" && p.value.status === ToolCallStatus.RUNNING) {
        p.value.status = ToolCallStatus.ERROR;
        p.value.output ||= `Interrupted: ${why}.`;
      }
      if ((p?.case === "permission" || p?.case === "question") && p.value.state === ThreadRequestState.PENDING) {
        p.value.state = ThreadRequestState.CANCELLED;
        p.value.message = why;
      }
      l.items.push(it);
    }
    const text = turn
      ? `Forked from ${parentName} at turn ${String(turn.n)} of ${String(turn.total)}. The files are as they are now, not as they were after that turn.`
      : `Forked from ${parentName}`;
    l.items.push(this.item(id, { case: "note", value: { text } }, { id: `note-fork-${parentId}` }));
    l.seq = l.items.length;
  }

  /**
   * Every thread whose log showed the page at `abs` (an html item), with when it first did (ms):
   * owners PageService answers (mock/pages.ts).
   */
  shownBy(abs: string): { threadId: string; at: number }[] {
    const out = new Map<string, number>();
    for (const [id, l] of this.logs) {
      for (const it of l.items) {
        if (it.payload?.case !== "html" || !it.payload.value.path) continue;
        const v = it.payload.value;
        const path = v.path ?? "";
        const full = path.startsWith("/") ? path : `${v.baseDir ?? ""}/${path}`;
        if (full.replace(/\/+/g, "/") !== abs) continue;
        const at = Number(it.createdAt?.seconds ?? 0n) * 1000;
        out.set(id, Math.min(out.get(id) ?? at, at));
      }
    }
    return [...out].map(([threadId, at]) => ({ threadId, at }));
  }

  /** A drawing at the end of the log (thread.ShowVisual). */
  showVisual(id: string, markup: string, title: string): ItemInit {
    if (Buffer.byteLength(markup) > 256 * 1024) throw new CommandError("invalid", "invalid visual HTML");
    return this.append(id, this.item(id, { case: "html", value: { markup, title: title.trim() } }));
  }

  /**
   * The card of an artifact (Manager.AttachArtifact), whose path is relative to the thread's cwd
   * when it is inside it, unless that cwd is home (a thread of no project: absolute reads as
   * `~/…`). Unless `again`, a card of the same artifact since the user's last message is changed in
   * place; a new one names an older one of it in `earlier`.
   */
  attachCard(id: string, a: { id: string; kind: ArtifactKind; givenTitle: string; description: string; icon: string; files: string[] }, file: string, again: boolean, icon: string): { item: ItemInit; reused: boolean; earlier: string } {
    const cwd = this.world.worktreeOf(id) || HOME, abs = cleanAbs(file);
    const l = this.log(id);
    const absOf = (v: HtmlItemInit): string => (v.path?.startsWith("/") ? v.path : cleanAbs(`${v.baseDir ?? ""}/${v.path ?? ""}`));
    // threadLog.shownCard: newest first, since the user's last message unless anywhere.
    const shown = (anywhere: boolean): { it: ItemInit; card: HtmlItemInit } | undefined => {
      for (const it of l.items.toReversed()) {
        const u = it.payload?.case === "userMessage" ? it.payload.value : undefined;
        if (!anywhere && u && !u.queued && u.delivery !== MessageDelivery.QUEUED && u.delivery !== MessageDelivery.UNSENT) return undefined;
        const card = it.payload?.case === "html" ? it.payload.value : undefined;
        if (card && !card.markup && (card.artifactId ? card.artifactId === a.id : a.files.includes(absOf(card)))) return { it, card };
      }
      return undefined;
    };
    const value: HtmlItemInit = {
      artifactId: a.id, kind: a.kind, title: a.givenTitle, description: a.description, icon: a.icon, files: a.kind === ArtifactKind.IMAGES ? a.files : [],
      path: cwd !== HOME && abs.startsWith(`${cwd}/`) ? abs.slice(cwd.length + 1) : abs, baseDir: cwd,
    };
    const prev = shown(false);
    if (!prev || again) return { item: this.append(id, this.item(id, { case: "html", value })), reused: false, earlier: shown(true)?.it.id ?? "" };
    const kept: HtmlItemInit = absOf(prev.card) === abs ? { path: prev.card.path ?? "", baseDir: prev.card.baseDir ?? "" } : {};
    const changed = { ...prev.it, payload: { case: "html", value: { ...value, ...kept, thumbnail: icon ? "" : (prev.card.thumbnail ?? "") } } } as ItemInit;
    this.update(id, changed);
    return { item: changed, reused: true, earlier: "" };
  }

  /**
   * theme.save (code-foundry theme save from the thread): a theme item at
   * the end of the log. Previous is what the slot showed just before the save, as the
   * daemon's store keeps it: none when not applied, the replaced version when previous is
   * the theme itself. undoId is the save's undo (mock/themeUndo.ts).
   */
  showTheme(id: string, theme: ThemeItemInit): ItemInit {
    const themeId = theme.theme?.id ?? "";
    let { previous = "", previousVersion = "", previousGone = false } = theme;
    if (!theme.applied || (previous === themeId && !previousVersion && !previousGone)) [previous, previousVersion, previousGone] = ["", "", false];
    else if (previous !== themeId) previousVersion = "";
    return this.append(id, this.item(id, { case: "theme", value: { ...theme, previous, previousVersion, previousGone } }));
  }

  /**
   * thread.send (internal/store/thread conversation.go Send): the
   * message at once, then a short streamed reply and the turn's end. Refused, in the
   * daemon's order, for an unknown or missing reply mark from another thread, an archived
   * thread the sender may not unarchive, a setup that does not take it, a transcript that
   * is gone, a slash command the app replaces, an attachment that is not staged (or more
   * than 24 MiB of them), an empty message and a NUL byte. A stopped thread starts first,
   * like the daemon's Send: the reply waits for Claude. Sent while a turn runs it is a
   * steer: the message lands queued, and Claude reads it 600ms later (or when POST
   * /__mock/thread/steer?do=read says, after do=hold): the text streaming at that moment
   * completes, the message is placed after the newest item that is not queued and marked
   * read, and Claude replies to it in the same turn (or, once the turn ended, as the
   * next). The user's message (or a /compact) then unarchives and unsnoozes the thread;
   * its creator's message unarchives it.
   */
  send(id: string, text: string, attachments: string[], composerText = "", opts: SendOpts = {}): ItemInit {
    const origin = opts.origin ?? MessageOrigin.USER;
    const by = trimSpace(opts.by ?? "");
    let reply = opts.reply ?? "";
    // replies.go checkReply.
    if (reply !== "" && reply !== "wanted" && reply !== "none") throw new CommandError("invalid", `invalid argument: reply ${goQuote(reply)} (want wanted or none)`);
    const fromThread = by !== "" && by !== id && origin === MessageOrigin.USER && !opts.compact;
    if (fromThread && reply === "") {
      throw new CommandError(
        "invalid",
        `invalid argument: thread ${by} is sending this to thread ${id}, so it needs a reply mark: --reply wanted when you need its answer ` +
          "(a question, or a request whose result you need; you are woken when it answers), or --reply none for an instruction, a hand-off " +
          "or information (it will not confirm or report back). Nothing was sent; send it again with one of them",
      );
    }
    if (!fromThread) reply = "";
    this.world.worktreeOf(id);
    const f = this.world.facts(id);
    // holds.go sender: a /compact is the user's, a wake no one's, else the sending thread's.
    const rv: Revive = opts.compact ? { user: true, by: "" } : origin === MessageOrigin.WAKE ? { user: false, by: "" } : by ? { user: false, by } : { user: true, by: "" };
    if (f?.archived && !rv.user && !this.world.createdByChain(id, rv.by)) {
      if (rv.by === "") throw new CommandError("refused", `failed precondition: thread ${id} is archived; a wake does not unarchive it`);
      throw new CommandError("refused", archivedRefusal(id, "message an archived thread it did not create"));
    }
    if (!opts.first && f?.setupUnfinished && (origin !== MessageOrigin.USER || (f.settingUp && !f.setupBackground))) throw setupError(id, f, "sent to");
    this.world.refuseTranscriptMissing(id);
    refuseSlashCommand(text, (name) => this.offersSlashCommand(id, name));
    let inline = 0;
    for (const p of attachments) {
      const size = this.world.stagedSize(p);
      if (size === undefined) throw new CommandError("invalid", `invalid argument: attachment ${goQuote(p)} is not a staged attachment`);
      // attachment.inline: a PDF over MaxInlinePDFPages (its count from the staged name, else
      // ceil(size / 100 KiB)) is read with Claude's Read tool, not sent inline.
      const named = /-~?([1-9][0-9]{0,6})p\.pdf$/i.exec(p);
      const pages = named ? Number(named[1]) : Math.max(1, Math.ceil(size / (100 << 10)));
      if (!/\.pdf$/i.test(p) || pages <= 10) inline += size;
    }
    if (inline > MAX_MESSAGE_MEDIA) throw new CommandError("invalid", `invalid argument: the attachments sent with one message total ${String(inline)} bytes; the limit is ${String(MAX_MESSAGE_MEDIA >> 20)} MiB`);
    if (trimSpace(text) === "" && attachments.length === 0) throw new CommandError("invalid", "invalid argument: the message is empty");
    if (text.includes("\0")) throw new CommandError("invalid", "invalid argument: message contains a NUL byte");
    const l = this.log(id);
    const value: Extract<NonNullable<ItemInit["payload"]>, { case: "userMessage" }>["value"] = { text: trimSpace(text), attachments, composerText: trimSpace(composerText), origin };
    if (by) value.sentByThreadId = by;
    if (opts.wake && origin === MessageOrigin.WAKE) [value.wakeTitle, value.wakeJson] = [opts.wake.title, opts.wake.json];
    if (fromThread) {
      value.senderRelation = this.relation(id, by);
      value.reply = reply === "wanted" ? ReplyMark.WANTED : ReplyMark.NONE;
    }
    if (!opts.compact && l.resumeNote) {
      value.resumeNote = l.resumeNote;
      l.resumeNote = "";
    }
    const seed = opts.compact ? "" : this.world.takeSeedPrefix(id);
    if (seed) value.seedPrefix = seed;
    if (origin === MessageOrigin.USER && !l.items.some((x) => x.payload?.case === "userMessage")) this.world.nameFromFirstMessage(id, trimSpace(composerText), trimSpace(text));
    const held = !opts.first && this.world.heldBySetup(id, { text, attachments, composerText });
    // A timer's wake starting (or joining) a turn: its end needs attention (waiting_reminder.go).
    const timer = origin === MessageOrigin.WAKE && isTimerWake(opts.wake?.json ?? "");
    // stream_status.go sent: a message that is not a wake ends the wake limit.
    if (origin !== MessageOrigin.WAKE && !held) this.world.clearWakeLimit(id);
    let msg: ItemInit;
    if (held) msg = this.append(id, this.item(id, { case: "userMessage", value: { ...value, queued: true } }));
    else if (opts.first) msg = this.append(id, this.item(id, { case: "userMessage", value }));
    else if (this.world.isStarting(id)) {
      // runner.go queue: a message before the handshake waits behind the one Claude starts
      // with, queued until Claude has it; then Claude reads it, as a steer if a turn runs.
      msg = this.append(id, this.item(id, { case: "userMessage", value: { ...value, queued: true, delivery: MessageDelivery.QUEUED } }));
      // stream_status.go: a message waiting for the handshake is a turn already.
      this.world.noteTurnMessage(id, this.world.statusOf(id) !== ThreadStatus.BUSY, timer);
      if (this.world.statusOf(id) !== ThreadStatus.BUSY) this.world.setStatus(id, ThreadStatus.BUSY, "working");
      const ok = this.still(id);
      const itemId = msg.id ?? "";
      this.world.start(id, () => {
        if (!ok()) return;
        if (this.world.statusOf(id) !== ThreadStatus.BUSY) this.readQueued(id, itemId);
        else this.readSteer(id, itemId);
      });
    } else if ((this.world.statusOf(id) === ThreadStatus.BUSY || this.ownPending(id)) && this.world.isConnected(id)) {
      // Mid-turn (working, or asking within the turn): a steer Claude reads once it is not
      // waiting on an answer (runner.go queue; a permission holds it).
      msg = this.append(id, this.item(id, { case: "userMessage", value: { ...value, queued: true, delivery: MessageDelivery.QUEUED } }));
      this.world.noteTurnMessage(id, false, timer);
      this.readSteer(id, msg.id ?? "");
    } else {
      this.world.noteTurnMessage(id, true, timer);
      msg = this.append(id, this.item(id, { case: "userMessage", value }));
      if (this.world.isConnected(id)) this.reply(id);
      else {
        const ok = this.still(id);
        this.world.start(id, () => {
          if (ok()) this.reply(id);
        });
      }
    }
    this.world.backToList(id, rv);
    return msg;
  }

  /** Claude reads a steer ~600 ms after it lands, once it is not waiting on an answer (a permission holds it); not while steers are held. */
  private readSteer(id: string, itemId: string): void {
    if (this.holdSteers) return;
    const ok = this.still(id);
    const read = () => {
      if (!ok()) return;
      if (this.ownPending(id)) setTimeout(read, 600);
      else this.readQueued(id, itemId);
    };
    setTimeout(read, 600);
  }

  /** The first message's turn: Claude answered the handshake and has it (createThread wrote it). */
  replyFirst(id: string): void {
    this.reply(id);
  }

  /** Whether the thread asks the user something within its own turn (not a worker's question passed up). */
  private ownPending(id: string): boolean {
    return this.log(id).pending.some((p) => !p.fromThreadId);
  }

  /** What thread `by` is to thread `to` (replies.go relationOf): its lead, its worker, or another. */
  relation(to: string, by: string): ThreadRelation {
    const t = this.world.facts(to);
    const b = this.world.facts(by);
    if (!b) return ThreadRelation.OTHER;
    if (t?.createdBy && t.createdBy === by) return ThreadRelation.LEAD;
    if (b.createdBy && b.createdBy === to) return ThreadRelation.WORKER;
    return ThreadRelation.OTHER;
  }

  /** A daemon note on a thread (AddNote, a sent message's note): the given payload at the end of its log. */
  note(id: string, value: Extract<NonNullable<ItemInit["payload"]>, { case: "note" }>["value"]): ItemInit {
    this.world.worktreeOf(id);
    return this.append(id, this.item(id, { case: "note", value }));
  }

  /**
   * thread.interrupt (conversation.go Interrupt): nothing for a thread in setup or
   * not running. A live one first holds the user's queued messages (not sent), then stops
   * its turn: only a running turn (busy, or asking within the turn) ends, as interrupted.
   * With by (another thread) mid-turn, the next message starts with the resume note.
   */
  interrupt(id: string, by = ""): void {
    this.world.worktreeOf(id);
    if (this.world.facts(id)?.settingUp) return;
    if (!this.world.isConnected(id) && !this.world.isStarting(id)) return;
    const l = this.log(id);
    const midTurn = this.world.statusOf(id) === ThreadStatus.BUSY || l.pending.some((p) => !p.fromThreadId);
    this.dropQueued(id);
    if (!midTurn) return;
    this.generation++;
    this.finish(id, { interrupted: true });
    if (by && by !== id) {
      const name = this.world.facts(by)?.name ?? "";
      const who = name && name !== by ? `"${name}" (${by})` : by;
      l.resumeNote = `[code-foundry] Your previous turn was interrupted by thread ${who} through Code Foundry, not rejected by anyone; your last tool call may have run partially, so check its effects before repeating it.`;
    }
  }

  /**
   * runner.shutdown: the daemon's stop cuts a running turn (busy, or asking the user). What
   * it left open closes (closeUnfinished "the daemon stopped": streaming items end, running
   * tool calls fail, its own requests are cancelled), the turn gets the daemon's turn end
   * (process_ended, interrupted), and the next message carries the restart's resume note,
   * unless the turn had filed its final report after its last message (restartcut.go
   * reportCoversTurn): it finished, all but its last words, so no note, and true (the
   * runner's reportedAtStop: a busy thread ends needs attention "finished"). The thread's own
   * stop (World.stopThread) follows.
   */
  restartCut(id: string, report?: { status: ThreadReportStatus; at: Date }): boolean {
    const l = this.log(id);
    const reported = reportCoversTurn(report, l.items);
    if (!this.cutOpen(id, "the daemon stopped")) return false;
    if (!reported) l.resumeNote = "[code-foundry] Your previous turn was stopped because the Code Foundry app restarted, not rejected by anyone; your last tool call may have run partially, so check its effects before repeating it.";
    return reported;
  }

  /**
   * A close (archive) mid-turn (stream.go beginClose): the thread's own requests are cancelled
   * "the thread was closed" and answered with an interrupt, so Claude ends that turn
   * interrupted; a turn running without one is cut when the process ends (closeUnfinished
   * "the thread's process ended", cutTurn). Whether a turn was cut off.
   */
  closeCut(id: string): boolean {
    const l = this.log(id);
    const own = l.pending.filter((p) => !p.fromThreadId);
    if (own.length === 0) return this.cutOpen(id, "the thread's process ended");
    for (const p of own) {
      const req = l.items.find((x) => x.id === p.itemId);
      if (req?.payload?.case === "permission" || req?.payload?.case === "question") {
        this.update(id, { ...req, updatedAt: timestampFromDate(new Date()), payload: { case: req.payload.case, value: { ...req.payload.value, state: ThreadRequestState.CANCELLED, message: "the thread was closed" } } } as ItemInit);
      }
    }
    this.setPending(id, l.pending.filter((p) => p.fromThreadId));
    this.generation++;
    this.finish(id, { interrupted: true, terminalReason: "aborted_tools" });
    return true;
  }

  /** closeUnfinished and cutTurn for a process that ends mid-turn (busy, or asking the user); whether one was. */
  private cutOpen(id: string, why: string): boolean {
    const l = this.log(id);
    const own = l.pending.filter((p) => !p.fromThreadId);
    if (this.world.statusOf(id) !== ThreadStatus.BUSY && own.length === 0) return false;
    this.generation++;
    const now = timestampFromDate(new Date());
    for (const x of [...l.items]) {
      const p = x.payload;
      const running = p?.case === "toolCall" && p.value.status === ToolCallStatus.RUNNING;
      const asking = (p?.case === "permission" || p?.case === "question") && p.value.state === ThreadRequestState.PENDING && own.some((o) => o.itemId === x.id);
      if (!x.streaming && !running && !asking) continue;
      let payload = p;
      if (running) payload = { case: "toolCall", value: { ...p.value, status: ToolCallStatus.ERROR, output: p.value.output || `Interrupted: ${why}.` } };
      if (asking) payload = { case: p.case, value: { ...p.value, state: ThreadRequestState.CANCELLED, message: why } };
      this.update(id, { ...x, streaming: false, updatedAt: now, payload } as ItemInit);
    }
    // With its requests cancelled the turn reads busy again, so the stop that follows makes it error "interrupted" (disconnectedStatus).
    if (own.length > 0) {
      this.setPending(id, l.pending.filter((p) => p.fromThreadId));
      this.world.setStatus(id, ThreadStatus.BUSY, "working");
    }
    // closeOpenTurn: the turn opened by the first message after the last turn end.
    const lastEnd = l.items.findLastIndex((x) => x.payload?.case === "turnEnd" && !x.parentToolUseId);
    const opening = l.items.slice(lastEnd + 1).find((x) => x.payload?.case === "userMessage" && x.payload.value.delivery !== MessageDelivery.QUEUED);
    if (opening) {
      const started = opening.createdAt ? Number(opening.createdAt.seconds) * 1000 + Math.floor((opening.createdAt.nanos ?? 0) / 1e6) : Date.now();
      this.append(id, this.item(id, { case: "turnEnd", value: { subtype: "process_ended", interrupted: true, durationMs: BigInt(Math.max(0, Date.now() - started)) } }, { id: `turn-synth-${opening.id ?? ""}` }));
    }
    return true;
  }

  /** The newest permission or question item of request `requestId` (thread_respond_resolved.go requestItem). */
  requestItem(id: string, requestId: string): ItemInit | undefined {
    const items = this.logs.get(id)?.items ?? [];
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      const p = it?.payload;
      if ((p?.case === "permission" || p?.case === "question") && p.value.requestId === requestId) return it;
    }
    return undefined;
  }

  /** respond_resolved.go notPending: the request's outcome when it was resolved, else that none is pending. */
  private notPending(kind: "refused" | "notfound", id: string, requestId: string, why: string): CommandError {
    const prefix = kind === "refused" ? "failed precondition" : "thread not found";
    const it = this.requestItem(id, requestId);
    const r = it?.payload?.case === "permission" || it?.payload?.case === "question" ? it.payload.value : undefined;
    if (r && r.state !== ThreadRequestState.PENDING) return new CommandError(kind, `${prefix}: request ${requestId} on thread ${id} is no longer pending: ${resolution(r)}`);
    return new CommandError(kind, `${prefix}: no pending request ${requestId} on thread ${id}${why}`);
  }

  /** POST /__mock/thread/steer?do=hold: a message sent mid-turn stays queued until do=read or do=drop. */
  holdSteers = false;

  /** The steers still queued (a setup's held messages are not: they wait for Claude to start). */
  private queuedSteers(id: string, itemId = ""): ItemInit[] {
    return this.log(id).items.filter((x) => x.payload?.case === "userMessage" && x.payload.value.delivery === MessageDelivery.QUEUED && (itemId === "" || x.id === itemId));
  }

  /**
   * A queued message read (READ, with the time) or never read (UNSENT), like the daemon's
   * consume (internal/store/thread/queued.go): it moves after the newest item that is not
   * queued, where the GUI already draws it.
   */
  private settleQueued(id: string, it: ItemInit, delivery: MessageDelivery): void {
    if (it.payload?.case !== "userMessage") return;
    const now = new Date();
    let anchor = 0n;
    for (const x of this.log(id).items) {
      const waiting = x.payload?.case === "userMessage" && x.payload.value.queued === true;
      if (x.id !== it.id && !waiting && (x.ordinal ?? 0n) > anchor) anchor = x.ordinal ?? 0n;
    }
    const value = { ...it.payload.value, queued: false, delivery, ...(delivery === MessageDelivery.READ ? { readAt: timestampFromDate(now) } : {}) };
    this.update(id, { ...it, updatedAt: timestampFromDate(now), ...(anchor > (it.ordinal ?? 0n) ? { placedAfter: anchor } : {}), payload: { case: "userMessage", value } } as ItemInit);
    // The log stays in itemOrder (queued.go): a message Claude read later sits after its anchor.
    const l = this.log(id);
    const key = (x: ItemInit) => x.placedAfter ?? x.ordinal ?? 0n;
    l.items = l.items
      .map((x, i) => ({ x, i }))
      .sort((a, b) => {
        const ka = key(a.x);
        const kb = key(b.x);
        if (ka !== kb) return ka < kb ? -1 : 1;
        // Placed after its anchor: after the anchor itself, then by ordinal.
        const pa = a.x.placedAfter ? 1 : 0;
        const pb = b.x.placedAfter ? 1 : 0;
        if (pa !== pb) return pa - pb;
        return a.i - b.i;
      })
      .map((e) => e.x);
  }

  /**
   * Claude reads the queued steers (all, or `itemId`): the text it was writing completes,
   * each is placed and marked read, and it answers them, in the same turn while it runs or
   * as the next turn when the turn ended first (too late); with `answer` false it only reads
   * them, the turn going on as scripted (/tool, /stream, /finish). False when none is queued.
   */
  readQueued(id: string, itemId = "", answer = true): boolean {
    const q = this.queuedSteers(id, itemId);
    if (q.length === 0) return false;
    for (const x of this.log(id).items) if (x.streaming) this.update(id, { ...x, streaming: false, updatedAt: timestampFromDate(new Date()) });
    for (const it of q) this.settleQueued(id, it, MessageDelivery.READ);
    if (answer) this.reply(id);
    return true;
  }

  /** Claude never reads the queued steers: its process ended, or it dropped them (UNSENT). */
  dropQueued(id: string): boolean {
    const q = this.queuedSteers(id);
    for (const it of q) this.settleQueued(id, it, MessageDelivery.UNSENT);
    return q.length > 0;
  }

  /** POST /__mock/thread/steer?do=late: the next Cancel finds the message read (Claude read it first), and Claude reads it. */
  cancelLate = false;

  /** The user's own message Cancel or Re-send may take back (queued or not sent), or why not, like the daemon's (internal/store/thread cancel.go takeBackTarget). */
  private takeBackTarget(id: string, itemId: string, verb: string, done: string): ItemInit {
    if (itemId === "") throw new CommandError("invalid", "invalid argument: a message id is required");
    this.world.worktreeOf(id);
    if (this.world.facts(id)?.archived) throw new CommandError("refused", `failed precondition: thread ${id} is archived; unarchive it to ${verb} its messages`);
    const l = this.log(id);
    const it = l.items.find((x) => x.id === itemId);
    if (!it && l.cancelled.has(itemId)) throw new CommandError("refused", `failed precondition: message ${itemId} was cancelled already`);
    if (!it) throw new CommandError("notfound", `thread not found: thread ${id} has no message ${itemId}`);
    if (it.payload?.case !== "userMessage" || it.parentToolUseId) throw new CommandError("invalid", `invalid argument: item ${itemId} of thread ${id} is not a message you sent`);
    const v = it.payload.value;
    if (v.origin === MessageOrigin.WAKE) throw new CommandError("refused", `failed precondition: message ${itemId} is a wake, not yours: only your own messages can be ${done}`);
    if (v.sentByThreadId) throw new CommandError("refused", `failed precondition: message ${itemId} was sent by thread ${v.sentByThreadId}, not by you: only your own messages can be ${done}`);
    if (v.delivery !== MessageDelivery.QUEUED && v.delivery !== MessageDelivery.UNSENT)
      throw new CommandError("refused", `failed precondition: message ${itemId}: already read by Claude; only a queued or not sent message can be ${done}`);
    return it;
  }

  /** The message leaves the log: the one update that says CANCELLED, as the daemon's takeBack. */
  private takeBack(id: string, it: ItemInit): ItemInit {
    if (it.payload?.case !== "userMessage") return it;
    const l = this.log(id);
    l.items = l.items.filter((x) => x.id !== it.id);
    l.cancelled.add(it.id ?? "");
    l.seq++;
    const gone = { ...it, payload: { case: "userMessage", value: { ...it.payload.value, queued: false, delivery: MessageDelivery.CANCELLED } } } as ItemInit;
    this.publish(id, { event: { case: "updated", value: { threadId: id, seq: BigInt(l.seq), item: gone } } });
    return gone;
  }

  /** thread.message.cancel: a queued message leaves Claude's queue (unless cancelLate: Claude read it first), a not sent one just goes. */
  cancelMessage(id: string, itemId: string): ItemInit {
    const it = this.takeBackTarget(id, itemId, "cancel", "cancelled");
    if (this.cancelLate && it.payload?.case === "userMessage" && it.payload.value.delivery === MessageDelivery.QUEUED) {
      this.cancelLate = false;
      this.readQueued(id, itemId, false);
      throw new CommandError("refused", `failed precondition: message ${itemId}: already read by Claude`);
    }
    return this.takeBack(id, it);
  }

  /**
   * thread.message.resend: a not sent message goes again as a new one (a send), and the old
   * one leaves. Attachments no longer staged are left out of what goes (the item still shows
   * them), and their base names returned.
   */
  resendMessage(id: string, itemId: string): { item: ItemInit; gone: string[] } {
    const it = this.takeBackTarget(id, itemId, "re-send", "re-sent");
    if (it.payload?.case !== "userMessage" || it.payload.value.delivery !== MessageDelivery.UNSENT)
      throw new CommandError("refused", `failed precondition: message ${itemId} is still queued: Claude reads it at its next tool call; cancel it to take it back`);
    const { text, attachments = [], composerText } = it.payload.value;
    const keep = attachments.filter((p) => this.world.stagedSize(p) !== undefined);
    const gone = attachments.filter((p) => !keep.includes(p));
    const sent = this.send(id, text ?? "", keep, composerText ?? "");
    if (gone.length > 0 && sent.payload?.case === "userMessage") {
      // msg.shownAttachments: the bubble shows a gone one dashed, as on any message.
      sent.payload.value.attachments = [...attachments];
    }
    this.takeBack(id, it);
    return { item: sent, gone: gone.map((p) => p.slice(p.lastIndexOf("/") + 1)) };
  }

  /**
   * thread.compact, like the daemon's Manager.Compact (internal/store/thread/compact.go): a
   * setup that has not finished refuses, and so does a thread with no conversation yet; then
   * /compact goes as the thread's own message (sent_by_thread_id the thread itself: no prompt
   * history, no Cancel), refused unless Claude is at its prompt; a stopped thread starts with it.
   */
  compact(id: string): ItemInit {
    this.world.worktreeOf(id);
    const f = this.world.facts(id);
    if (f?.setupUnfinished) throw setupError(id, f, "compacted");
    const l = this.log(id);
    if (!l.items.some((x) => x.payload?.case === "userMessage")) throw new CommandError("refused", `failed precondition: thread ${id} has no conversation to compact yet`);
    this.world.refuseTranscriptMissing(id);
    const hold = this.compactHold(id);
    if (hold) throw passing(`failed precondition: thread ${id} ${hold}; compact it once Claude is back at its prompt`);
    const msg = this.append(id, this.item(id, { case: "userMessage", value: { text: "/compact", attachments: [], sentByThreadId: id } }));
    if (this.world.isConnected(id)) this.runCompact(id);
    else {
      const ok = this.still(id);
      this.world.start(id, () => {
        if (ok()) this.runCompact(id);
      });
    }
    this.world.backToList(id, { user: true, by: "" });
    return msg;
  }

  /** What the daemon says after "thread <id>" when Claude cannot take a /compact now (streamState.compactHold); "" when it can. */
  private compactHold(id: string): string {
    const l = this.log(id);
    if (this.world.isStarting(id)) return "is starting";
    if (this.restarting.has(id)) return "is restarting";
    if (!this.world.isConnected(id)) return "";
    if (this.compacting.has(id)) return "is already compacting";
    // Its own Claude's asks: a worker's question passed up to it is no ask of its stream.
    if (l.pending.some((p) => !p.fromThreadId)) return "is waiting for an answer";
    if (this.world.statusOf(id) === ThreadStatus.BUSY) return "is in the middle of a turn";
    return "";
  }

  /** The compaction's stream: busy "compacting", then its row, Claude's "Compacted" and a turn with no request. */
  private runCompact(id: string): void {
    const l = this.log(id);
    this.compacting.add(id);
    this.world.setStatus(id, ThreadStatus.BUSY, "compacting");
    const ok = this.still(id);
    void (async () => {
      await sleep(COMPACT_MS);
      this.compacting.delete(id);
      if (!ok()) return;
      const pre = this.world.contextTokensOf(id);
      const post = Math.round(pre / 12);
      // compact_boundary makes the row; the summary Claude sends after it fills it in (project.go).
      const row = this.append(id, this.item(id, { case: "compaction", value: { trigger: "manual", preTokens: BigInt(pre), postTokens: BigInt(post) } }));
      this.update(id, { ...row, updatedAt: timestampFromDate(new Date()), payload: { case: "compaction", value: { trigger: "manual", preTokens: BigInt(pre), postTokens: BigInt(post), summary: "The conversation so far, in short." } } } as ItemInit);
      // The replayed <local-command-stdout>, its text trimmed (localCommandOutput).
      this.append(id, this.item(id, { case: "commandOutput", value: { text: "Compacted" } }));
      // The compaction is a request too: its result carries Claude's running total and its cost.
      const prev = [...l.items].reverse().find((x) => x.payload?.case === "turnEnd");
      const costUsd = (prev?.payload?.case === "turnEnd" ? (prev.payload.value.costUsd ?? 0) : 0) + 0.02;
      this.append(id, this.item(id, { case: "turnEnd", value: { subtype: "success", durationMs: BigInt(COMPACT_MS), numTurns: 0, costUsd, turnCostUsd: 0.02 } }));
      this.world.recordCompaction(id, post);
      this.world.setStatus(id, this.attendedBy(l) ? ThreadStatus.IDLE : ThreadStatus.NEEDS_ATTENTION, this.attendedBy(l) ? "at prompt" : "finished");
    })();
  }

  /** The scripted reply to a message: thinking, a streamed answer, the turn's end. */
  private reply(id: string): void {
    this.world.setStatus(id, ThreadStatus.BUSY, "working");
    const ok = this.still(id);
    void (async () => {
      await sleep(250);
      if (!ok()) return;
      // mcp.go checkMcp: every system/init (a turn's start) asks Claude for its servers.
      this.setMcp(id, { ...(this.mcp.get(id) ?? mcpFixture()), checkedAt: timestampFromDate(new Date()), trigger: McpCheckTrigger.TURN_START, server: "" });
      if (this.apiError) {
        // POST /__mock/thread/api-error: Claude Code's synthetic API-error message, not streamed
        // and with nothing before it (the request never reached the model).
        const text = this.apiError;
        this.apiError = "";
        this.append(id, this.item(id, { case: "assistantText", value: { text, apiError: true } }));
        this.append(id, this.item(id, { case: "turnEnd", value: { subtype: "success", isError: true, terminalReason: "api_error", durationMs: BigInt(120), numTurns: 1 } }));
        this.endTurnStatus(id, "401");
        return;
      }
      this.append(id, this.item(id, { case: "thinking", value: { text: "" } }));
      await sleep(250);
      if (!ok()) return;
      if (this.failTurn) {
        // POST /__mock/thread/fail-turn: the turn ends in error before any text.
        const subtype = this.failTurn;
        this.failTurn = "";
        this.append(id, this.item(id, { case: "turnEnd", value: { subtype, isError: true, durationMs: BigInt(500), numTurns: 1 } }));
        this.endTurnStatus(id, subtype);
        return;
      }
      this.append(id, this.item(id, { case: "assistantText", value: { text: "" } }, { streaming: true }));
      for (const part of REPLY_PARTS) {
        await sleep(120);
        if (!ok()) return;
        this.delta(id, part);
      }
      await sleep(150);
      if (!ok() || !this.log(id).items.some((x) => x.streaming)) return;
      this.finish(id);
    })();
  }

  /**
   * A turn that already ran, all at once (POST /__mock/thread/turn): the user's message, the
   * scripted reply and the turn's end, without the second that reply takes to stream.
   */
  pastTurn(id: string, text: string): void {
    this.append(id, this.item(id, { case: "userMessage", value: { text: trimSpace(text), attachments: [] } }));
    this.append(id, this.item(id, { case: "assistantText", value: { text: REPLY_PARTS.join("") } }));
    this.append(id, this.item(id, { case: "turnEnd", value: { subtype: "success", durationMs: 1_000n, numTurns: 1, costUsd: 0.04, turnCostUsd: 0.04, stopReason: "end_turn" } }));
  }

  /** Text for the streaming answer's remainder (finish). */
  static readonly answerRest = ANSWER_REST;
}

/** thread carries: whether it shows the change of undo, a card that carries it or a changes item that lists it. */
function carries(it: ItemInit, undo: string): boolean {
  if (!undo) return false;
  const p = it.payload;
  if (p?.case === "theme") return p.value.undoId === undo;
  if (p?.case === "changes") return p.value.entries?.some((e) => e.undoId === undo) ?? false;
  return false;
}
