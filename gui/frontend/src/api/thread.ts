/**
 * Threads: the conversation the daemon records as items (ThreadService) mapped to view
 * models. Generated types stay in this file. Sync rules: ThreadService.WatchThread sends a
 * snapshot first, then appended / updated items, text deltas and pending-request changes, each
 * with the thread's seq. The EventService `thread` source carries only pending requests (a
 * pending_snapshot, then a pending event per change), for badges without a Watch.
 */
import {
  ArtifactKind,
  MessageDelivery,
  MessageOrigin,
  ThreadItemDelta_Field,
  ThreadRequestState,
  ThreadService,
  ToolCallStatus,
  type AppRequest,
  type ThreadEvent,
  type ThreadItem,
  type ThreadPendingRequest,
  type ThreadRequestItem,
} from "@/gen/codefoundry/v1/thread_pb";
import type { SentPrompt } from "@/pagelib/operations";
import { read, type ReadArgs } from "./reads";
import { daemon, type DaemonConnection } from "./endpoint";
import { HEARTBEAT, type Heartbeat } from "./stream";
import { toAgentRunViews, type AgentRunView } from "./agents";
import { toWakeViews, type WakeSubscriptionView } from "./wakes";
import { fromOf, sentOf, type MessageFromView, type SentMessageView } from "./replies";
import { toMcpStatusView, type McpStatusView } from "./mcp";
import { toSlashCommandViews, type SlashCommandView } from "./slashCommands";
import { toUserThemeFile } from "./theme";
import { toChangesView, type ChangesView } from "./undoChanges";
import type { UserThemeFile } from "@/themes";
import { ms } from "./timestamp";

/** What an artifact is. A card without a kind is a page's. */
export type ArtifactKindView = "page" | "document" | "images";

function toArtifactKind(kind: ArtifactKind): ArtifactKindView {
  return kind === ArtifactKind.DOCUMENT ? "document" : kind === ArtifactKind.IMAGES ? "images" : "page";
}

export type ToolStatusView = "running" | "done" | "error" | "unknown";
export type RequestStateView = "pending" | "allowed" | "denied" | "cancelled" | "unknown";

/** A permission prompt (can_use_tool) or an AskUserQuestion, and how it was resolved. */
export interface ThreadRequestView {
  /** Answer with thread.respond; "" for an auto-denied call. */
  requestId: string;
  toolName: string;
  displayName: string;
  title: string;
  /** What the call touches, e.g. a file name. */
  description: string;
  /** The tool_call item this request is about. */
  toolUseId: string;
  /** Set when a subagent asked. */
  agentId: string;
  blockedPath: string;
  decisionReason: string;
  /** The tool's input JSON (a question's: {questions: [...]}) */
  inputJson: string;
  /** Claude's permission_suggestions as JSON; "" when none. */
  suggestionsJson: string;
  state: RequestStateView;
  /** "allow", "allow_session", "deny" or "auto_denied" once resolved. */
  decision: string;
  /** The deny message, or why it was cancelled. */
  message: string;
  /** A question's answers: question -> chosen label(s), several joined with ", ". */
  answers: Readonly<Record<string, string>>;
  /** Set on a lead's question or permission request that is its worker's, passed up to the user. */
  passedUp?: PassedUpView;
  /**
   * Set on a request of the app's own: a thread asked the daemon to do something that the user
   * allows first (code-foundry terminal new --run). Its description is the thread's reason, its
   * input {"command"} the exact command; only the user answers it.
   */
  app?: AppRequestView;
}

/** What a request of the app's own has beside a tool's (proto AppRequest). */
export interface AppRequestView {
  /** The command the thread called, e.g. "terminal.new". */
  action: string;
  /** It in one line: "Run brew install jq". */
  summary: string;
  /** What comes of a yes: where it runs and what the thread gets. */
  note: string;
  allowLabel: string;
  denyLabel: string;
  /** The yes is drawn as a warning. */
  danger: boolean;
  /** "Allow in this thread" is offered (allow_session). */
  inThread: boolean;
  /** The user's terminal that the thread asks to read: only the window gets it. */
  terminal?: AppTerminalView;
}

/** What the user is shown of a terminal that a thread asks to read (proto AppRequestTerminal). */
export interface AppTerminalView {
  /** What runs in it ("zsh"), and the folder it is in. */
  name: string;
  folder: string;
  /** The command line that runs in it, or the last one that did; "" when none is known. */
  command: string;
  /** Its last lines. */
  tail: string[];
}

/** A worker's question or permission prompt its lead passed up to the user: the item is on the lead, its answer goes to the worker. */
export interface PassedUpView {
  /** The worker. */
  threadId: string;
  /** Its name when it was passed up (the threads store has the current one). */
  name: string;
  /** A thread ask (it keeps working on `assuming`); else its question tool's prompt or its permission prompt (it waits). */
  threadAsk: boolean;
  assuming: string;
  /** The app passed it up, not the lead: a permission prompt the lead did not answer. */
  byApp: boolean;
}

interface ItemBase {
  id: string;
  /** Order in the thread; only grows, not dense. */
  ordinal: number;
  /** The Agent tool_use a subagent's item belongs to; "" for the thread's own. */
  parentToolUseId: string;
  createdAtMs: number | null;
  updatedAtMs: number | null;
  /** Text or tool input still growing through deltas. */
  streaming: boolean;
  /**
   * A message Claude read later than it arrived: the ordinal of the item it is shown
   * after; absent for every other item. Order by stores/thread itemOrder, never by ordinal
   * alone.
   */
  placedAfter?: number;
}

export interface TurnEndView {
  /** "success", "error_during_execution", ... */
  subtype: string;
  isError: boolean;
  interrupted: boolean;
  stopReason: string;
  terminalReason: string;
  durationMs: number;
  numTurns: number;
  /** Claude's cumulative estimate for the process, not this turn's. */
  costUsd: number;
  /** This turn's cost as the daemon measured it (it knows Claude's restarts); null when it could not tell, or on a turn stored before it was recorded. */
  turnCostUsd: number | null;
  /** The model of the turn's own replies as Claude names it ("claude-haiku-5-5"); "" when unknown. */
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  errors: readonly string[];
}

export interface ToolCallView {
  toolUseId: string;
  /** "Bash", "Read", "Edit", "Agent", "mcp__…", ... */
  name: string;
  /** The input as JSON; partial while streaming. */
  inputJson: string;
  status: ToolStatusView;
  /** The tool_result's text. */
  output: string;
  isError: boolean;
  /** The tool's structured result (tool_use_result) as JSON; "" when absent or too big. */
  resultJson: string;
}

/**
 * A wake message's origin: the daemon sent it because a subscription fired (a thread the
 * thread subscribed to settled, an action run finished). title is the header line without
 * its "[code-foundry wake] " prefix (`Thread "Fix the login" (s-…) is idle: finished.`);
 * json the payload Claude got in the fenced block (kind, subscription_id, condition,
 * fired_at, and the thread or the run).
 */
export interface WakeView {
  title: string;
  json: string;
}

/** One entry of a thread's conversation; the kind says which payload it has. */
export type ThreadItemView = ItemBase &
  (
    /**
     * composerText: the composer's text with its tag tokens ("" when sent without the composer); see lib/userMessage.
     * wake: set when the daemon sent it for a wake subscription, not the user.
     * resumeNote: the line Claude got before the text after something other than the user stopped its previous turn
     * (the budget stop, another thread's interrupt, an app restart).
     * delivery: what became of a message that waited in Claude Code's queue: "queued" while Claude has not read it
     * yet (sent while it worked), "read" (readAtMs says when, absent on an item stored before it was recorded), "unsent" (Claude's
     * process ended or dropped it before it read it); absent for a message Claude took in at once.
     * from: set when another thread sent it with thread send: who, what it is to this thread, and its reply mark.
     */
    | {
        kind: "user";
        text: string;
        attachments: readonly string[];
        composerText: string;
        wake?: WakeView;
        resumeNote?: string;
        delivery?: DeliveryView;
        readAtMs?: number;
        from?: MessageFromView;
      }
    /**
     * Claude's text. apiError: Claude Code's synthetic API-error message (the request failed:
     * auth, rate limit, timeout, overload), so the text is its error wording, not a reply.
     */
    | { kind: "text"; text: string; apiError?: true }
    | { kind: "thinking"; text: string }
    | ({ kind: "tool" } & ToolCallView)
    | { kind: "permission"; request: ThreadRequestView }
    | { kind: "question"; request: ThreadRequestView }
    | ({ kind: "turnEnd" } & TurnEndView)
    | { kind: "error"; text: string }
    | { kind: "compaction"; trigger: string; preTokens: number; postTokens: number; summary: string }
    | { kind: "commandOutput"; text: string }
    /**
     * A line the daemon adds, not Claude (a fork's "Forked from <parent>", where the copied
     * history ends). createdBy: the creator thread's id when it is the "Created by …" note
     * at the top of an agent-made thread (a fork's copy too), else "". sent: the record of a
     * message this thread sent another thread, updated in place.
     */
    | { kind: "note"; text: string; createdBy: string; sent?: SentMessageView }
    /**
     * An immutable visual (markup), or the card of an artifact: its file, of images the first
     * one (path relative to baseDir or absolute). artifactId is absent on a page's card from
     * before artifacts had records.
     */
    | { kind: "html"; icon?: string; description?: string; thumbnail?: string; markup?: string; path: string; title: string; baseDir: string;
        artifactId?: string; artifactKind?: ArtifactKindView; imageCount?: number }
    /**
     * A theme the thread saved (code-foundry theme save): the file as saved (null when the
     * GUI's rules refuse it), whether the save changed what a slot shows, what the slot showed
     * before (another theme, or the theme's own id for its earlier colors; "" for none), and
     * the undo that puts that back (undo.list has it), "" for none; undone once it was used.
     */
    | { kind: "theme"; theme: UserThemeFile | null; applied: boolean; previous: string; undoId: string; undone: boolean }
    /** What the thread, or a page in its tab, changed on its own in a turn, each with its undo (api/undoChanges). */
    | ({ kind: "changes" } & ChangesView)
  );

export type ThreadItemKind = ThreadItemView["kind"];

/** A request waiting on the user. */
export interface ThreadPendingView {
  requestId: string;
  /** The permission or question item. */
  itemId: string;
  question: boolean;
  toolName: string;
  /** One line: "Write hello.txt", or the question ("From <worker>: <question>" for one passed up). */
  summary: string;
  /** A worker's question this lead passed up to the user: the worker. */
  fromThreadId?: string;
}

/** A thread's pending requests at seq. */
export interface ThreadPendingListView {
  threadId: string;
  seq: number;
  pending: readonly ThreadPendingView[];
}

export type ThreadEventView =
  | {
      kind: "snapshot";
      threadId: string;
      seq: number;
      items: ThreadItemView[];
      pending: ThreadPendingView[];
      mcp: McpStatusView | null;
      commands: SlashCommandView[];
      /** The thread's subagent runs in spawn order. */
      agents: AgentRunView[];
      /** The thread's wake subscriptions. */
      wakes?: WakeSubscriptionView[];
    }
  | { kind: "appended" | "updated"; threadId: string; seq: number; item: ThreadItemView }
  /** A message the user cancelled or sent again leaves the thread. */
  | { kind: "removed"; threadId: string; seq: number; itemId: string }
  | { kind: "delta"; threadId: string; seq: number; itemId: string; ordinal: number; field: "text" | "input"; text: string }
  | ({ kind: "pending" } & ThreadPendingListView)
  /** Watch only: the thread's MCP servers were checked again, or dropped (null: its process ended). */
  | { kind: "mcp"; threadId: string; seq: number; status: McpStatusView | null }
  /** Watch only: the thread's slash commands changed (the whole new list; empty: its process ended). */
  | { kind: "commands"; threadId: string; seq: number; commands: SlashCommandView[] }
  /** Watch only: the thread's subagent runs changed (the whole list, in spawn order). */
  | { kind: "agents"; threadId: string; seq: number; agents: AgentRunView[] }
  /** Watch only: the thread's wake subscriptions changed (the whole list). It has no seq: it does not advance the log's. */
  | { kind: "wakes"; threadId: string; wakes: WakeSubscriptionView[] }
  /** EventService only: the pending requests of every thread that has any. */
  | { kind: "pendingSnapshot"; threads: ThreadPendingListView[] };

const toolStatus: Record<ToolCallStatus, ToolStatusView> = {
  [ToolCallStatus.UNSPECIFIED]: "unknown",
  [ToolCallStatus.RUNNING]: "running",
  [ToolCallStatus.DONE]: "done",
  [ToolCallStatus.ERROR]: "error",
};

const requestState: Record<ThreadRequestState, RequestStateView> = {
  [ThreadRequestState.UNSPECIFIED]: "unknown",
  [ThreadRequestState.PENDING]: "pending",
  [ThreadRequestState.ALLOWED]: "allowed",
  [ThreadRequestState.DENIED]: "denied",
  [ThreadRequestState.CANCELLED]: "cancelled",
};

function appRequestView(a: AppRequest): AppRequestView {
  const t = a.terminal;
  return {
    action: a.action, summary: a.summary, note: a.note, allowLabel: a.allowLabel, denyLabel: a.denyLabel, danger: a.danger, inThread: a.inThread,
    ...(t ? { terminal: { name: t.name, folder: t.folder, command: t.command, tail: [...t.tail] } } : {}),
  };
}

function toRequestView(r: ThreadRequestItem): ThreadRequestView {
  return {
    requestId: r.requestId,
    toolName: r.toolName,
    displayName: r.displayName,
    title: r.title,
    description: r.description,
    toolUseId: r.toolUseId,
    agentId: r.agentId,
    blockedPath: r.blockedPath,
    decisionReason: r.decisionReason,
    inputJson: r.inputJson,
    suggestionsJson: r.suggestionsJson,
    state: requestState[r.state],
    decision: r.decision,
    message: r.message,
    answers: { ...r.answers },
    ...(r.passedUp ? { passedUp: { threadId: r.passedUp.fromThreadId, name: r.passedUp.fromName, threadAsk: r.passedUp.threadAsk, assuming: r.passedUp.assuming, byApp: r.passedUp.byApp } } : {}),
    ...(r.app ? { app: appRequestView(r.app) } : {}),
  };
}

/** What became of a user message that waited in Claude Code's queue. */
export type DeliveryView = "queued" | "read" | "unsent";

const deliveries: Partial<Record<MessageDelivery, DeliveryView>> = {
  [MessageDelivery.QUEUED]: "queued",
  [MessageDelivery.READ]: "read",
  [MessageDelivery.UNSENT]: "unsent",
};

/** A user message's delivery fields: `queued` alone says so too (an item stored before there was a `delivery`). */
function deliveryOf(d: MessageDelivery, queued: boolean, readAtMs: number | null): { delivery?: DeliveryView; readAtMs?: number } {
  const delivery = deliveries[d] ?? (queued ? "queued" : undefined);
  if (!delivery) return {};
  return { delivery, ...(delivery === "read" && readAtMs !== null ? { readAtMs } : {}) };
}

/**
 * A message the user took back (Cancel) or sent again (Re-send): the daemon drops it from the
 * thread and says so once, in the update that removes it.
 */
function isCancelled(it: ThreadItem): boolean {
  return it.payload.case === "userMessage" && it.payload.value.delivery === MessageDelivery.CANCELLED;
}

/** The item as a view, or null for a payload this GUI does not know (a newer daemon's) and for a cancelled message (no view shows it). */
export function toThreadItemView(it: ThreadItem): ThreadItemView | null {
  if (isCancelled(it)) return null;
  const base: ItemBase = {
    id: it.id,
    ordinal: Number(it.ordinal),
    parentToolUseId: it.parentToolUseId,
    createdAtMs: ms(it.createdAt),
    updatedAtMs: ms(it.updatedAt),
    streaming: it.streaming,
    ...(it.placedAfter > 0n ? { placedAfter: Number(it.placedAfter) } : {}),
  };
  const p = it.payload;
  switch (p.case) {
    case "userMessage":
      return {
        ...base,
        kind: "user",
        text: p.value.text,
        attachments: [...p.value.attachments],
        composerText: p.value.composerText,
        ...(p.value.origin === MessageOrigin.WAKE ? { wake: { title: p.value.wakeTitle, json: p.value.wakeJson } } : {}),
        ...(p.value.resumeNote ? { resumeNote: p.value.resumeNote } : {}),
        ...deliveryOf(p.value.delivery, p.value.queued, ms(p.value.readAt)),
        ...fromOf(p.value),
      };
    case "assistantText":
      return { ...base, kind: "text", text: p.value.text, ...(p.value.apiError ? { apiError: true as const } : {}) };
    case "thinking":
      return { ...base, kind: "thinking", text: p.value.text };
    case "toolCall":
      return {
        ...base,
        kind: "tool",
        toolUseId: p.value.toolUseId,
        name: p.value.name,
        inputJson: p.value.inputJson,
        status: toolStatus[p.value.status],
        output: p.value.output,
        isError: p.value.isError,
        resultJson: p.value.resultJson,
      };
    case "permission":
      return { ...base, kind: "permission", request: toRequestView(p.value) };
    case "question":
      return { ...base, kind: "question", request: toRequestView(p.value) };
    case "turnEnd": {
      const t = p.value;
      return {
        ...base,
        kind: "turnEnd",
        subtype: t.subtype,
        isError: t.isError,
        interrupted: t.interrupted,
        stopReason: t.stopReason,
        terminalReason: t.terminalReason,
        durationMs: Number(t.durationMs),
        numTurns: t.numTurns,
        costUsd: t.costUsd,
        turnCostUsd: t.turnCostUsd ?? null,
        model: t.model,
        inputTokens: Number(t.inputTokens),
        outputTokens: Number(t.outputTokens),
        cacheReadTokens: Number(t.cacheReadTokens),
        cacheWriteTokens: Number(t.cacheWriteTokens),
        errors: [...t.errors],
      };
    }
    case "error":
      return { ...base, kind: "error", text: p.value.text };
    case "compaction":
      return { ...base, kind: "compaction", trigger: p.value.trigger, preTokens: Number(p.value.preTokens), postTokens: Number(p.value.postTokens), summary: p.value.summary };
    case "commandOutput":
      return { ...base, kind: "commandOutput", text: p.value.text };
    case "note":
      return { ...base, kind: "note", text: p.value.text, createdBy: p.value.createdBy, ...sentOf(p.value.sent) };
    case "html":
      return { ...base, kind: "html", markup: p.value.markup, icon: p.value.icon, description: p.value.description, thumbnail: p.value.thumbnail, path: p.value.path, title: p.value.title, baseDir: p.value.baseDir,
        ...(p.value.artifactId ? { artifactId: p.value.artifactId } : {}), artifactKind: toArtifactKind(p.value.kind), imageCount: p.value.files.length };
    case "theme":
      return { ...base, kind: "theme", theme: p.value.theme ? toUserThemeFile(p.value.theme) : null, applied: p.value.applied, previous: p.value.previous,
        undoId: p.value.undoId, undone: p.value.undone };
    case "changes":
      return { ...base, kind: "changes", ...toChangesView(p.value) };
    default:
      return null;
  }
}

function toPendingView(p: ThreadPendingRequest): ThreadPendingView {
  return { requestId: p.requestId, itemId: p.itemId, question: p.question, toolName: p.toolName, summary: p.summary, ...(p.fromThreadId ? { fromThreadId: p.fromThreadId } : {}) };
}

function items(list: readonly ThreadItem[]): ThreadItemView[] {
  return list.flatMap((it) => {
    const v = toThreadItemView(it);
    return v ? [v] : [];
  });
}

export function toThreadEventView(ev: ThreadEvent): ThreadEventView | null {
  const e = ev.event;
  switch (e.case) {
    case "snapshot":
      return {
        kind: "snapshot",
        threadId: e.value.threadId,
        seq: Number(e.value.seq),
        items: items(e.value.items),
        pending: e.value.pending.map(toPendingView),
        mcp: toMcpStatusView(e.value.mcp),
        commands: toSlashCommandViews(e.value.commands),
        agents: toAgentRunViews(e.value.agents),
        wakes: toWakeViews(e.value.subscriptions),
      };
    case "appended":
    case "updated": {
      // A cancelled message leaves the log (stores/thread applyThreadEvent).
      if (e.value.item && isCancelled(e.value.item)) return { kind: "removed", threadId: e.value.threadId, seq: Number(e.value.seq), itemId: e.value.item.id };
      const item = e.value.item ? toThreadItemView(e.value.item) : null;
      return item && { kind: e.case, threadId: e.value.threadId, seq: Number(e.value.seq), item };
    }
    case "delta": {
      const field = e.value.field === ThreadItemDelta_Field.TEXT ? "text" : e.value.field === ThreadItemDelta_Field.INPUT ? "input" : null;
      return field && { kind: "delta", threadId: e.value.threadId, seq: Number(e.value.seq), itemId: e.value.itemId, ordinal: Number(e.value.ordinal), field, text: e.value.text };
    }
    case "pending":
      return { kind: "pending", threadId: e.value.threadId, seq: Number(e.value.seq), pending: e.value.pending.map(toPendingView) };
    case "mcp":
      return { kind: "mcp", threadId: e.value.threadId, seq: Number(e.value.seq), status: toMcpStatusView(e.value.status) };
    case "commands":
      return { kind: "commands", threadId: e.value.threadId, seq: Number(e.value.seq), commands: toSlashCommandViews(e.value.commands) };
    case "agents":
      return { kind: "agents", threadId: e.value.threadId, seq: Number(e.value.seq), agents: toAgentRunViews(e.value.agents) };
    case "subscriptions":
      return { kind: "wakes", threadId: e.value.threadId, wakes: toWakeViews(e.value.subscriptions) };
    case "pendingSnapshot":
      return {
        kind: "pendingSnapshot",
        threads: e.value.threads.map((t) => ({ threadId: t.threadId, seq: Number(t.seq), pending: t.pending.map(toPendingView) })),
      };
    default:
      return null;
  }
}

/** Opens ThreadService.WatchThread for one thread and yields mapped events (a snapshot first) and HEARTBEAT for heartbeats. */
export async function* watchThread(threadId: string, signal: AbortSignal, conn: DaemonConnection = daemon): AsyncGenerator<ThreadEventView | Heartbeat> {
  const c = await conn.client(ThreadService);
  for await (const ev of c.watchThread({ threadId }, { signal })) {
    if (ev.event.case === "heartbeat") {
      yield HEARTBEAT;
      continue;
    }
    const v = toThreadEventView(ev);
    if (v) yield v;
  }
}

/** Which threads prompt history reads. */
export type PromptScopeView = "thread" | "project" | "all";

/** One prompt the user sent. */
export interface SentPromptView {
  threadId: string;
  /** The thread's current name; "" when it has none yet. */
  threadName: string;
  /** The user_message item. */
  itemId: string;
  /** As the composer shows it: attachments dropped, a file tag as its path, a thread tag as its name, a pull request tag as #N. Never empty. */
  text: string;
  sentAt: Date;
  /** The composer's text with its tag tokens (lib/prompt.ts), image chips removed; "" when it was sent without tags. */
  composerText: string;
}

/** One read of prompt history: one thread's prompts, those of the threads in projects (none: the threads without a project), or every thread's. */
export type PromptsOf = { thread: string } | { projects: readonly string[] } | "all";

/** What prompt history lists: the prompts of each read in `of` together, newest first. `query` is a case-insensitive substring. */
export interface ListPromptsOptions {
  of: readonly PromptsOf[];
  query?: string;
  limit: number;
}

/** Prompts, newest first, and whether there are older ones. */
export interface PromptPage {
  prompts: SentPromptView[];
  more: boolean;
}

export function toSentPromptView(p: SentPrompt): SentPromptView {
  return { threadId: p.threadId, threadName: p.threadName ?? "", itemId: p.itemId, text: p.text, sentAt: p.createdAt ? new Date(p.createdAt) : new Date(0), composerText: p.composerText ?? "" };
}

function promptArgs(of: PromptsOf): ReadArgs<"thread.search"> {
  if (of === "all") return { role: "user" };
  if ("thread" in of) return { role: "user", thread: of.thread };
  return of.projects.length > 0 ? { role: "user", projects: [...of.projects] } : { role: "user", noProject: true };
}

/**
 * Pages of prompts as one, newest first, without doubles, at most `limit`. A page with more
 * may lack prompts newer than another page's, so the result stops at its oldest one and says
 * that there are more.
 */
export function mergePrompts(pages: readonly PromptPage[], limit: number): PromptPage {
  const seen = new Set<string>();
  const all: SentPromptView[] = [];
  for (const p of pages) {
    for (const s of p.prompts) {
      const key = `${s.threadId}\u0001${s.itemId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      all.push(s);
    }
  }
  all.sort((a, b) => b.sentAt.getTime() - a.sentAt.getTime());
  let until = -Infinity;
  for (const p of pages) {
    const last = p.prompts.at(-1);
    if (p.more && last) until = Math.max(until, last.sentAt.getTime());
  }
  const known = all.filter((s) => s.sentAt.getTime() >= until);
  const prompts = known.slice(0, limit);
  return { prompts, more: pages.some((p) => p.more) || known.length > limit };
}

/** thread.search --role user, whole: the prompts the user sent, newest first. Each read of `of` is one call; one read is one page as it is. */
export async function listPrompts(opts: ListPromptsOptions, conn?: DaemonConnection): Promise<PromptPage> {
  const pages = await Promise.all(
    opts.of.map(async (of): Promise<PromptPage> => {
      const res = await read("thread.search", { ...promptArgs(of), full: true, limit: opts.limit, ...(opts.query ? { query: opts.query } : {}) }, { conn });
      return { prompts: (res.prompts?.items ?? []).map(toSentPromptView), more: res.prompts?.more ?? false };
    }),
  );
  return pages.length === 1 && pages[0] ? pages[0] : mergePrompts(pages, opts.limit);
}
