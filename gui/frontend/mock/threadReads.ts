/**
 * The reads of threads, of what they wait for and of what was said in them (internal/pageop
 * thread_*.go), over the mock's world. As the daemon, each is filled from the messages that the
 * app's own windows get.
 */
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { create, type DescMessage, type MessageInitShape } from "@bufbuild/protobuf";
import {
  CheckPlacementResponseSchema, RemovedThreadSchema, SnoozeEventsResponseSchema, ThreadCheckoutsResponseSchema, ThreadSchema,
} from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { McpStatusResponseSchema, SlashCommandsResponseSchema, ThreadAgentRunSchema, ThreadItemSchema } from "../src/gen/codefoundry/v1/thread_pb";
import { ListPromptsRequestSchema, ListPromptsResponseSchema, PromptScope } from "../src/gen/codefoundry/v1/thread_prompts_pb";
import { SearchInclude, SearchThreadsRequestSchema, SearchThreadsResponseSchema } from "../src/gen/codefoundry/v1/thread_search_pb";
import { ListThreadSubscriptionsResponseSchema } from "../src/gen/codefoundry/v1/thread_subscriptions_pb";
import { mcpStatusStarted } from "./areas/conversation/mcp";
import { listSubscriptions } from "./areas/conversation/subscriptions";
import * as lifecycle from "./areas/lifecycleBackend";
import { LIST_STATES, LIST_STATUSES, pluginOwner } from "./areas/threadLifecycle";
import { normalizeSlug } from "./ghRules";
import { gitWorktrees } from "./gitWorktrees";
import { goQuote, resolveId } from "./invoke";
import { pageReadFailed, pageReadRefused } from "./pageReadFailed";
import type { PageRead } from "./pageReads";
import { declaredValue } from "./pageResults";
import { listPrompts } from "./prompts";
import { publicJson } from "./publicValue";
import { searchThreads } from "./search";
import { builtinSlashCommandsFixture } from "./slashCommands";
import { MOCK_ATTACHMENT, MOCK_ATTACHMENT_PNG } from "./thread";
import { retire, usageFields, type MockUsage } from "./usage";
import type { World } from "./world";

type Json = Record<string, unknown>;

/** A message as Go's getters see it: what has no value is not there, also an enum's first one. */
const message = <D extends DescMessage>(schema: D, init: MessageInitShape<D>) => publicJson(schema, init);

const text = (v: unknown) => (typeof v === "string" ? v : "");
const list = (v: unknown) => (Array.isArray(v) ? v as Json[] : []);
const strings = (v: unknown) => (Array.isArray(v) ? v as string[] : []);
/** An int64 is a string in a message. */
const number = (v: unknown) => Number(v ?? 0);
const nameValues = (v: unknown) => Object.entries((v ?? {}) as Record<string, string>).sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, value]) => ({ name, value }));

function report(m: Json) {
  if (!m.reportStatus) return undefined;
  return { status: m.reportStatus, summary: m.reportSummary, data: m.reportData, at: m.reportAt, stale: m.reportStale };
}

/** The sum of a thread's buckets (threadTokens). */
function tokens(usage: Json[]) {
  if (!usage.length) return undefined;
  const sum = (...names: string[]) => usage.reduce((n, b) => n + names.reduce((m, name) => m + number(b[name]), 0), 0);
  return { requests: sum("requests"), input: sum("input"), output: sum("output"), cacheRead: sum("cacheRead"), cacheWrite: sum("cacheWrite5m", "cacheWrite1h") };
}

/** The app's thread with the names it has for a page (internal/pageop ThreadSummary). */
export function threadSummary(thread: unknown): Json {
  const t = thread as Json;
  const background = { agentCount: t.backgroundAgentsRunning, shellCount: t.backgroundShellsRunning, shells: t.backgroundShells, wakePending: t.backgroundWakePending };
  const snoozeEvent = t.snoozeEvent as Json | undefined;
  return {
    ...t, contextTokens: number(t.contextTokens), contextWindow: number(t.contextWindow),
    checkouts: list(t.checkoutPaths).filter((c) => c.path),
    linkedPullRequests: list(t.linkedPullRequests).map(({ slug, ...l }) => ({ ...l, repo: slug })),
    report: report(t), usageTotal: tokens(list(t.usage)),
    autoSavedAfterSeconds: Math.floor(Number.parseFloat(text(t.autoSavedAfter) || "0")),
    snoozeEvent: snoozeEvent && { ...snoozeEvent, args: nameValues(snoozeEvent.args), snoozedAt: snoozeEvent.since },
    background: Object.values(background).some((v) => (Array.isArray(v) ? v.length : v)) ? background : undefined,
  };
}

function threadID(args: Json): string {
  const id = text(args.id).trim();
  if (!id) throw pageReadRefused("name a thread with id");
  return id;
}

/** The store's thread, or an error in its words (Threads.thread). */
function threadOf(world: World, id: string) {
  const t = world.threads.get(id);
  if (!t) throw pageReadFailed(`no thread with the id ${goQuote(id)}`, "not-found");
  return t;
}

function limited(limit: unknown, usual: number, most: number): number {
  const n = Number(limit ?? usual);
  if (n > most) throw pageReadRefused(`limit is ${String(n)}, and at most ${String(most)}`);
  return n;
}

function listThreads({ world, args }: PageRead) {
  const limit = Number(args.limit ?? 50);
  if (limit < 1) throw pageReadRefused("limit must be a positive integer");
  const ids = strings(args.ids), trimmed = (name: string) => text(args[name]).trim();
  const found = lifecycle.list(world, {
    all: ids.length > 0, includeArchived: !!args.archived || !!args.onlyArchived, includeResident: !!args.resident,
    ...(LIST_STATUSES[text(args.status)] && { status: LIST_STATUSES[text(args.status)] }), ...(LIST_STATES[text(args.state)] && { state: LIST_STATES[text(args.state)] }),
    project: trimmed("project"), workspace: trimmed("workspace"), createdBy: trimmed("createdBy"), descendantsOf: trimmed("descendantsOf"),
    labels: text(args.label).split(","), owner: pluginOwner(text(args.plugin)),
  }).threads.filter(({ s }) =>
    (!ids.length || ids.includes(s.id)) && (!args.onlyArchived || s.archivedAt !== null) && (!args.sidebar || world.inSidebar(s)) &&
    (args.snoozed === undefined || args.snoozed === (s.snoozedUntil !== null || s.savedAt !== null)) && (args.pinned === undefined || args.pinned === s.pinned));
  const latest = new Set(found.map(({ s }) => s).sort((a, b) => b.lastActivityAt.getTime() - a.lastActivityAt.getTime()).slice(0, limit));
  const rows = found.filter(({ s }) => latest.has(s));
  return {
    items: rows.map(({ s }) => threadSummary(message(ThreadSchema, lifecycle.getThread(world, s.id, false)))), more: rows.length < found.length, total: found.length,
    depths: trimmed("descendantsOf") ? rows.map(({ depth }) => depth ?? 0) : [],
  };
}

/** thread.list's total with no arguments, without the rows: what hello's watch of it selects. */
export function threadTotal(world: PageRead["world"]): number {
  return lifecycle.list(world, {
    all: false, includeArchived: false, includeResident: false, project: "", workspace: "", createdBy: "", descendantsOf: "", labels: [""], owner: pluginOwner(""),
  }).threads.length;
}

// ---- What was said ---------------------------------------------------------------------

// The sizes of a page of a conversation (thread_transcript.go).
const MAX_TEXT = 32 << 10, MAX_TOOL_TEXT = 4 << 10, MAX_PAGE = 1 << 20;

const KINDS: Readonly<Record<string, string>> = {
  userMessage: "user-message", assistantText: "assistant-text", thinking: "thinking", toolCall: "tool-call", permission: "permission", question: "question",
  turnEnd: "turn-end", error: "error", compaction: "compaction", commandOutput: "command-output", note: "note", html: "html", theme: "theme",
};

/** The start of s, at most most bytes of it and no half character. */
function cut(s: string, most: number): { text: string; cut: boolean } {
  const bytes = Buffer.from(s);
  if (bytes.length <= most) return { text: s, cut: false };
  return { text: bytes.subarray(0, most).toString().replace(/�+$/, ""), cut: true };
}

/** What a permission or a question asks of the user (threadRequest). */
function threadRequest(kind: string, r: Json, whole: boolean) {
  let given: { plan?: string; questions?: unknown } = {};
  try { given = (JSON.parse(text(r.inputJson)) ?? {}) as typeof given; } catch { /* of any other tool it can be anything */ }
  const plan = r.toolName === "ExitPlanMode" && kind === "permission";
  const input = cut(text(r.inputJson), whole ? Infinity : MAX_TOOL_TEXT), planned = cut(plan ? given.plan ?? "" : "", whole ? Infinity : MAX_TEXT);
  const up = r.passedUp as Json | undefined;
  return {
    ...r, kind: plan ? "plan" : kind, tool: r.toolName, input: input.text, plan: planned.text, inputCut: input.cut || planned.cut,
    allowForSession: !!r.suggestionsJson, questions: kind === "question" ? given.questions : undefined,
    passedUp: up && { ...up, threadId: up.fromThreadId, name: up.fromName },
  };
}

/** An item as a page gets it, whole or at the sizes of a page of the conversation (transcriptItem). */
function transcriptItem(init: MessageInitShape<typeof ThreadItemSchema>, whole: boolean): Json {
  const m = message(ThreadItemSchema, init);
  const name = Object.keys(KINDS).find((k) => m[k]) ?? "", p = (m[name] ?? {}) as Json;
  let shorter = false;
  const sized = (v: unknown, most: number) => {
    const s = cut(text(v), whole ? Infinity : most);
    shorter ||= s.cut;
    return s.text;
  };
  const out: Json = { ...m, kind: KINDS[name], ordinal: number(m.ordinal), text: sized(name === "compaction" ? p.summary : p.text, MAX_TEXT) };
  switch (name) {
    case "userMessage":
      out.message = { ...p, composerText: sized(p.composerText, MAX_TEXT), wake: sized(p.wakeJson, MAX_TOOL_TEXT), seedPrefix: sized(p.seedPrefix, MAX_TOOL_TEXT), origin: p.origin ?? "user" };
      break;
    case "assistantText":
      out.apiError = p.apiError;
      break;
    case "toolCall":
      out.tool = { ...p, input: sized(p.inputJson, MAX_TOOL_TEXT), output: sized(p.output, MAX_TOOL_TEXT), hasResult: !!p.resultJson, result: whole ? p.resultJson : undefined };
      break;
    case "permission":
    case "question": {
      const request = threadRequest(name, p, whole);
      shorter ||= request.inputCut;
      out.request = { ...request, answers: nameValues(p.answers).map(({ name: question, value: answer }) => ({ question, answer })) };
      break;
    }
    case "turnEnd":
      out.turn = {
        ...p, durationMs: number(p.durationMs), costUsd: p.turnCostUsd, sessionCostUsd: p.costUsd,
        usage: { input: number(p.inputTokens), output: number(p.outputTokens), cacheRead: number(p.cacheReadTokens), cacheWrite: number(p.cacheWriteTokens) },
      };
      break;
    case "compaction":
      out.compaction = { trigger: p.trigger, before: number(p.preTokens), after: number(p.postTokens) };
      break;
    case "note": {
      const sent = p.sent as Json | undefined;
      out.note = { createdBy: p.createdBy, sent: sent && { ...sent, ordinal: number(sent.ordinal) } };
      break;
    }
    case "html":
      out.html = whole ? p : { ...p, markup: undefined, thumbnail: undefined };
      shorter = !whole && !!(p.markup || p.thumbnail);
      break;
    case "theme": {
      const theme = (p.theme ?? {}) as Json;
      out.theme = { ...p, id: theme.id, name: theme.name };
      break;
    }
  }
  out.cut = shorter;
  return out;
}

/** A page of a thread's conversation (store.PageOf and thread_transcript.go). */
function transcript({ world, args }: PageRead) {
  const id = threadID(args), before = text(args.before), after = text(args.after), kinds = strings(args.kinds);
  if (before && after) throw pageReadRefused("give before or after, not both");
  for (const k of kinds) if (!Object.values(KINDS).includes(k)) throw pageReadRefused(`kinds has ${goQuote(k)}, not one of ${Object.values(KINDS).join(", ")}`);
  const limit = limited(args.limit, 50, 200);
  const agent = text(args.agent);
  let parent = "";
  if (agent) {
    const run = list(message(ThreadSchema, world.threadMsg(threadOf(world, id))).agentRuns).find((r) => r.id === agent);
    if (!run) throw pageReadFailed(`the thread has no subagent with the id ${goQuote(agent)}`, "not-found");
    // A subagent whose call is not known has no items of its own.
    if (!run.toolUseId) return { items: [], etag: etag("[]") };
    parent = text(run.toolUseId);
  } else threadOf(world, id);
  const all = world.logs.snapshotValue(id).items;
  const at = before || after ? all.findIndex((it) => it.id === (before || after)) : -1;
  if ((before || after) && at < 0) throw pageReadFailed("the item is no longer in the conversation: read its last page again", "changed");
  const among = (before ? all.slice(0, at) : after ? all.slice(at + 1) : all)
    .filter((it) => (it.parentToolUseId ?? "") === parent && KINDS[it.payload?.case ?? ""] && (!kinds.length || kinds.includes(KINDS[it.payload?.case ?? ""] ?? "")));
  const page: unknown[] = [];
  let size = 0;
  for (const it of after ? among : among.toReversed()) {
    const item = declaredValue("TranscriptItem", transcriptItem(it, false));
    size += Buffer.byteLength(JSON.stringify(item)) + 1;
    if (page.length === limit || (size > MAX_PAGE && page.length)) break;
    page.push(item);
  }
  const more = page.length < among.length;
  const items = (after ? page : page.reverse()) as Json[];
  const first = items[0]?.id, last = items.at(-1)?.id;
  // Both ends are left out of a page without items: there is no item to go on from.
  const out = {
    items, ...(first !== undefined && (after || more) && { before: first }), ...(last !== undefined && (after ? more : !!before) && { after: last }),
  };
  return { ...out, etag: etag(JSON.stringify(out)) };
}

/** What the daemon compares a page by: the first 8 bytes of its sha256, in hex. */
const etag = (page: string) => createHash("sha256").update(page).digest("hex").slice(0, 16);

function item({ world, args }: PageRead) {
  const itemId = text(args.item);
  if (!itemId) throw pageReadRefused("name an item with item");
  const id = threadID(args);
  threadOf(world, id);
  const it = world.logs.snapshotValue(id).items.find((i) => i.id === itemId);
  if (!it) throw pageReadFailed(`thread: no such item: ${itemId}`, "not-found");
  return transcriptItem(it, true);
}

function attachment({ world, args }: PageRead) {
  const path = text(args.path), from = Number(args.offset ?? 0), size = 1 << 20;
  if (!path) throw pageReadRefused("name an attachment with path");
  const bytes = world.attachmentBytes.get(path), known = path === MOCK_ATTACHMENT || world.attachments.has(path);
  if (!bytes && !known) throw pageReadFailed(`thread not found: attachment ${goQuote(path)}`, "not-found");
  const data = Buffer.from(bytes ?? MOCK_ATTACHMENT_PNG);
  if (from > data.length) throw pageReadRefused(`the attachment has only ${String(data.length)} bytes`);
  const to = Math.min(from + size, data.length);
  return {
    mime: (bytes && world.attachments.get(path)?.mimeType) ?? "image/png", size: data.length,
    ...(to < data.length ? { next: to } : {}), contents: data.subarray(from, to).toString("base64"),
  };
}

function pending({ world, args }: PageRead) {
  const id = text(args.id).trim();
  const requests = (id ? [threadOf(world, id)] : [...world.threads.values()]).flatMap((t) => {
    const { items, pending: waiting } = world.logs.snapshotValue(t.id);
    return items.flatMap((it) => {
      const p = it.payload;
      if (p?.case !== "permission" && p?.case !== "question") return [];
      const m = message(ThreadItemSchema, it), r = m[p.case] as Json;
      if (r.state !== "pending") return [];
      return [{ ...threadRequest(p.case, r, false), threadId: t.id, threadName: t.name, itemId: it.id, createdAt: text(m.createdAt), summary: waiting.find((w) => w.itemId === it.id)?.summary ?? "" }];
    });
  });
  return { requests: requests.sort((a, b) => a.createdAt.localeCompare(b.createdAt)) };
}

// ---- The rest --------------------------------------------------------------------------

function agents({ world, args }: PageRead) {
  const t = threadOf(world, threadID(args));
  const used = new Map(list(message(ThreadSchema, world.threadMsg(t)).agentRuns).map((r) => [r.id, r]));
  return {
    agents: world.logs.agentsOf(t.id).map((init) => {
      const r = message(ThreadAgentRunSchema, init), run = used.get(r.id);
      return {
        ...r, contextTokens: number(r.totalTokens), toolUses: number(r.toolUses), durationMs: number(r.durationMs), status: r.status ?? "done",
        costUsd: run?.costUsd, unpriced: run?.unpriced, usage: tokens(list(run?.usage)),
      };
    }),
  };
}

function usage({ world, args }: PageRead) {
  const id = text(args.id).trim(), agent = text(args.agent), since = text(args.since);
  if (agent && !id) throw pageReadRefused("agent is one of a thread: name that with id");
  if (since && (!/^\d{4}-\d\d-\d\d$/.test(since) || Number.isNaN(Date.parse(since)))) throw pageReadRefused(`since is ${goQuote(since)}, not a day as YYYY-MM-DD`);
  let used: MockUsage[] = [];
  let buckets: Json[] | undefined;
  if (agent) {
    const run = list(message(ThreadSchema, world.threadMsg(threadOf(world, id))).agentRuns).find((r) => r.id === agent);
    if (!run) throw pageReadFailed(`the thread has no subagent with the id ${goQuote(agent)}`, "not-found");
    buckets = list(run.usage);
  } else if (id) used = threadOf(world, id).usage;
  else {
    used = world.retired.map((b) => ({ ...b }));
    for (const t of world.threads.values()) retire(used, t.usage);
  }
  buckets ??= list(message(ThreadSchema, usageFields(used)).usage);
  if (since) buckets = buckets.filter((b) => text(b.day) >= since && b.day !== "unknown");
  const counts = ["requests", "input", "output", "cacheRead", "cacheWrite5m", "cacheWrite1h"];
  return {
    buckets: buckets.map((b) => ({ ...b, ...Object.fromEntries(counts.map((name) => [name, number(b[name])])) })),
    costUsd: buckets.reduce((sum, b) => sum + number(b.costUsd), 0), unpriced: buckets.some((b) => b.unpriced),
  };
}

function checkouts({ world, args }: PageRead) {
  const m = message(ThreadCheckoutsResponseSchema, lifecycle.checkouts(world, threadID(args), ""));
  return {
    ...m, checkouts: list(m.checkouts).map((c) => {
      let worktree: unknown;
      // A project that cannot be read has no list of checkouts.
      if (c.git) try { worktree = gitWorktrees(world, text(c.projectId)).worktrees.find((w) => w.path === c.path); } catch { /* without it */ }
      return { ...c, worktree };
    }),
  };
}

function prompts({ world, args }: PageRead) {
  const threadId = text(args.id).trim(), projectIds = strings(args.projects);
  if (threadId && projectIds.length) throw pageReadRefused("give id or projects, not both");
  const scope = threadId ? PromptScope.THREAD : projectIds.length ? PromptScope.PROJECT : PromptScope.ALL;
  const limit = limited(args.limit, 50, 200);
  // One more than the limit says whether there are more.
  const res = listPrompts(world, create(ListPromptsRequestSchema, { scope, threadId, projectIds, query: text(args.query), limit: limit + 1 }));
  const found = list(message(ListPromptsResponseSchema, res).prompts);
  return {
    more: found.length > limit,
    items: found.slice(0, limit).map((p) => {
      const said = cut(text(p.text), MAX_TOOL_TEXT), composer = cut(text(p.composerText), MAX_TOOL_TEXT), long = said.cut || composer.cut;
      return { ...p, text: said.text, cut: long, composerText: long ? "" : composer.text };
    }),
  };
}

function search({ world, args }: PageRead) {
  const query = text(args.query).trim();
  if (!query) throw pageReadRefused("query is empty");
  const limit = limited(args.limit, 50, 500), perThread = limited(args.perThread, 5, 500);
  const include = [...(args.children ? [SearchInclude.CHILDREN] : []), ...(args.subagents ? [SearchInclude.SUBAGENTS] : []), ...(args.owned ? [SearchInclude.OWNED] : [])];
  const m = message(SearchThreadsResponseSchema, searchThreads(world, create(SearchThreadsRequestSchema, { query, projectIds: strings(args.projects), include, limit, perThread })));
  const names = list(m.threads), groups = list(m.groups), totalNames = number(m.totalNames), totalThreads = number(m.totalThreads);
  return {
    ...m, partial: m.truncated,
    threads: { items: names.map((n) => ({ ...n, ranges: list(n.ranges) })), more: names.length < totalNames, total: totalNames },
    groups: {
      items: groups.map((g) => {
        const hits = list(g.hits), total = number(g.totalHits);
        return { ...g, items: hits.map((h) => ({ ...h, ordinal: number(h.ordinal) })), more: hits.length < total, total };
      }),
      more: groups.length < totalThreads, total: totalThreads, hits: number(m.totalHits),
    },
  };
}

export const threadReads: Record<string, (read: PageRead) => unknown> = {
  "thread.list": listThreads,
  "thread.get": ({ world, args }) => threadSummary(message(ThreadSchema, lifecycle.getThread(world, resolveId("thread", threadID(args), [...world.threads.keys()]), false))),
  "thread.pending": pending,
  "thread.transcript": transcript,
  "thread.item": item,
  "thread.attachment": attachment,
  "thread.agents": agents,
  "thread.usage": usage,
  "thread.subscriptions": ({ world, args }) => {
    const m = message(ListThreadSubscriptionsResponseSchema, { subscriptions: listSubscriptions(world, text(args.id)) });
    return { subscriptions: list(m.subscriptions).map((s) => ({ ...s, args: nameValues(s.args) })) };
  },
  "thread.snooze-events": ({ world, args }) => {
    const m = message(SnoozeEventsResponseSchema, lifecycle.snoozeEvents(world, threadID(args)));
    return { ...m, plugins: list(m.plugins).map((p) => ({ ...p, args: nameValues(p.args) })) };
  },
  "thread.commands": ({ world, args }) => message(SlashCommandsResponseSchema, { commands: world.logs.slashCommandsOf(threadID(args)) }),
  "thread.commands.builtin": () => ({ ...message(SlashCommandsResponseSchema, { commands: builtinSlashCommandsFixture() }), claudeCodeVersion: "2.1.339" }),
  "thread.mcp": async ({ world, args }) => {
    const { status } = message(McpStatusResponseSchema, { status: await mcpStatusStarted(world, threadID(args), false) }) as { status?: Json };
    return { checked: !!status, checkedAt: status?.checkedAt, servers: status?.servers };
  },
  "thread.prompts": prompts,
  "thread.search": search,
  "thread.checkouts": checkouts,
  "thread.placement": ({ world, args }) => {
    if (!strings(args.projects).length) throw pageReadRefused("name at least one project with projects");
    const m = message(CheckPlacementResponseSchema, lifecycle.checkPlacement(world, strings(args.projects), text(args.branch), !!args.checkout));
    return { ...m, projects: m.members };
  },
  "thread.pull-request-owner": ({ world, args }) => {
    const id = threadID(args), number = Number(args.number ?? 0);
    let repo: string;
    try { repo = normalizeSlug(text(args.repo)); } catch { throw pageReadRefused("repo must be owner/name"); }
    if (number < 1) throw pageReadRefused("number must be a positive integer");
    return { threadId: lifecycle.pullRequestOwner(world, id, [repo], number) };
  },
  "thread.removed": ({ world }) => ({
    threads: lifecycle.tombstones(world).sort((a, b) => b.removedAtMs - a.removedAtMs).map((r) => {
      const m = message(RemovedThreadSchema, r);
      return { ...m, report: report(m) };
    }),
  }),
};

/**
 * Reasons that come together count as one, and there is at most one in each ms. Everyone's ms begin
 * at the same time, so what changes together is read together. The first one does not count
 * (plugin.Paced). Without ms each is one at once.
 */
export async function* paced(reasons: AsyncIterable<unknown>, ms: number): AsyncGenerator<null> {
  // An object, so that the loop reads again what the other side has set.
  const state = { due: false, ended: false, wake: () => {} };
  void (async () => {
    try {
      for await (const reason of reasons) {
        void reason;
        state.due = true;
        state.wake();
      }
    } finally {
      state.ended = true;
      state.wake();
    }
  })().catch(() => {});
  const now = () => Math.floor(Date.now() / ms);
  let last: number | undefined;
  for (let first = true; !state.ended || state.due;) {
    if (!state.due) {
      await new Promise<void>((resolve) => { state.wake = resolve; });
      continue;
    }
    if (ms && now() === last) {
      await sleep(ms - Date.now() % ms);
      continue;
    }
    if (!first) last = now();
    first = state.due = false;
    yield null;
  }
}
