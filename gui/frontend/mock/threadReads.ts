/**
 * The reads of threads, of what they wait for and of what was said in them (internal/pageop
 * thread_*.go), over the mock's world. As the daemon, each is filled from the messages that the
 * app's own windows get.
 */
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { create } from "@bufbuild/protobuf";
import {
  CheckPlacementResponseSchema, ThreadSchema,
} from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { BuiltinSlashCommandsResponseSchema, McpStatusResponseSchema, ThreadAgentRunSchema } from "../src/gen/codefoundry/v1/thread_pb";
import { ListPromptsRequestSchema, ListPromptsResponseSchema, PromptScope } from "../src/gen/codefoundry/v1/thread_prompts_pb";
import { SearchInclude, SearchThreadsRequestSchema, SearchThreadsResponseSchema } from "../src/gen/codefoundry/v1/thread_search_pb";
import { mcpStatusStarted } from "./areas/conversation/mcp";
import { listSubscriptions } from "./areas/conversation/subscriptions";
import * as lifecycle from "./areas/lifecycleBackend";
import { LIST_STATES, LIST_STATUSES, pluginOwner } from "./areas/threadLifecycle";
import { goQuote, resolveId } from "./invoke";
import { pageReadError, pageReadFailed, pageReadRefused } from "./pageReadFailed";
import type { PageRead } from "./pageReads";
import { declaredValue } from "./pageResults";
import { threadNeeds } from "./needs";
import { listPrompts } from "./prompts";
import { cut, ITEM_KINDS, itemKind, list, MAX_PAGE, MAX_TOOL_TEXT, message, number, removedRecord, strings, pendingRequest, subscriptionRecord, text, threadSummary, tokens, transcriptItem, type Json } from "./publicRecords";
import { registerReads } from "./readRegistry";
import { searchThreads } from "./search";
import { builtinSlashCommandsFixture } from "./slashCommands";
import { MOCK_ATTACHMENT, MOCK_ATTACHMENT_PNG } from "./thread";
import { retire, usageFields, type MockUsage } from "./usage";
import { markOf } from "./pageFiles";
import type { World } from "./world";

/** The argument thread of the reads that 1.0.0 named (needThread). */
function threadArg(args: Json): string {
  const id = text(args.thread).trim();
  if (!id) throw pageReadRefused("name a thread with the argument thread");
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

/** What thread.list leaves out by itself, as its args ask for it (pageapi.Inclusion). */
const picked = ({ archived, resident }: PageRead["args"]) =>
  ({ includeArchived: archived === "include", onlyArchived: archived === "only", includeResident: resident === "include", onlyResident: resident === "only" });

/**
 * The threads that refs name, by their ids or the ends of them, live or removed: gone says that
 * one of them was removed (threadList.named). One that is neither is not found.
 */
function named(world: World, refs: string[]): { ids: string[]; gone: boolean } {
  const known = [...world.threads.keys(), ...lifecycle.tombstones(world).map((r) => r.id ?? "")];
  const ids = refs.map((ref) => {
    let id: string;
    try {
      id = resolveId("thread", ref, known);
    } catch (err) {
      throw pageReadError(err);
    }
    if (!known.includes(id)) throw pageReadFailed(`thread ${id} not found`, "not-found");
    return id;
  });
  return { ids, gone: ids.some((id) => !world.threads.has(id)) };
}

/** thread.list (thread_list.go): the live threads, the removed ones after them, and what they wait for. */
function listThreads({ world, args }: PageRead) {
  const limit = Number(args.limit ?? 50);
  if (limit < 1) throw pageReadRefused("limit must be a positive integer");
  const report = text(args.report) === "any" ? "" : text(args.report), removed = text(args.removed);
  const { ids, gone } = named(world, strings(args.thread).map((ref) => ref.trim()));
  const trimmed = (name: string) => text(args[name]).trim();
  // Whatever the store does not choose by itself is chosen here, among all of them.
  const whole = !!report || !!removed || !!args.all || gone;
  const listed = lifecycle.list(world, {
    all: ids.length > 0 || !!args.all, ...picked(args), includeRemoved: !!removed || !!args.all || gone,
    ...(LIST_STATUSES[text(args.status)] && { status: LIST_STATUSES[text(args.status)] }), ...(LIST_STATES[text(args.state)] && { state: LIST_STATES[text(args.state)] }),
    project: trimmed("project"), workspace: trimmed("workspace"), createdBy: trimmed("createdBy"), descendantsOf: trimmed("descendantsOf"),
    labels: strings(args.labels), owner: pluginOwner(text(args.plugin)),
  });
  const found = removed === "only" ? [] : listed.threads.filter(({ s }) =>
    (!ids.length || ids.includes(s.id)) && (args.sidebar === undefined || args.sidebar === world.inSidebar(s)) &&
    (args.snoozed === undefined || args.snoozed === (s.snoozedUntil !== null || s.savedAt !== null)) && (args.pinned === undefined || args.pinned === s.pinned) &&
    (args.needs === undefined || args.needs === (threadNeeds(s).needs !== "")));
  const summary = ({ s }: (typeof found)[number]) => threadSummary(message(ThreadSchema, lifecycle.getThread(world, s.id, false)));
  const reported = (r: Json) => !report || ((r.report as Json | undefined)?.status ?? "none") === report;
  let live = found.map((t) => ({ t, row: summary(t) })).filter(({ row }) => reported(row));
  let gones = (removed || args.all || gone ? listed.removed : []).filter((r) => !ids.length || ids.includes(r.id ?? "")).map(removedRecord).filter(reported);
  let total = live.length;
  if (whole) {
    total = live.length + gones.length;
    live = live.slice(0, limit);
    gones = gones.slice(0, limit - live.length);
  } else {
    const latest = new Set(live.map(({ t }) => t.s).sort((a, b) => b.lastActivityAt.getTime() - a.lastActivityAt.getTime()).slice(0, limit));
    live = live.filter(({ t }) => latest.has(t.s));
  }
  const items = [...live.map(({ row }) => row), ...gones];
  return {
    items, more: total > items.length, total,
    depths: trimmed("descendantsOf") ? live.map(({ t }) => t.depth ?? 0) : [],
    pending: pending(world, live.map(({ t }) => t.s)),
  };
}

/** thread.list's total with no arguments, without the rows: what hello's watch of it selects. */
export function threadTotal(world: PageRead["world"]): number {
  return lifecycle.list(world, {
    all: false, includeArchived: false, includeResident: false, project: "", workspace: "", createdBy: "", descendantsOf: "", labels: [""], owner: pluginOwner(""),
  }).threads.length;
}

// ---- What was said ---------------------------------------------------------------------


/** A page of a thread's conversation, or one item of it whole (store.PageOf and thread_read.go). */
function read({ world, args }: PageRead) {
  const id = threadArg(args), before = text(args.before), after = text(args.after), kinds = strings(args.kinds);
  const itemId = text(args.item).trim();
  if (itemId && (before || after || args.limit !== undefined || kinds.length)) throw pageReadRefused("item is one item: give it without before, after, limit or kinds");
  if (itemId) return item(world, id, itemId);
  if (before && after) throw pageReadRefused("give before or after, not both");
  for (const k of kinds) if (!ITEM_KINDS.includes(k)) throw pageReadRefused(`kinds has ${goQuote(k)}, not one of ${ITEM_KINDS.join(", ")}`);
  const limit = limited(args.limit, 20, 200);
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
    .filter((it) => (it.parentToolUseId ?? "") === parent && itemKind(it) && (!kinds.length || kinds.includes(itemKind(it))));
  const page: unknown[] = [], took: typeof all = [];
  let size = 0;
  for (const it of after ? among : among.toReversed()) {
    const item = declaredValue("TranscriptItem", transcriptItem(it, !!args.full));
    size += Buffer.byteLength(JSON.stringify(item)) + 1;
    if (page.length === limit || (size > MAX_PAGE && page.length)) break;
    page.push(item);
    took.push(it);
  }
  const more = page.length < among.length;
  const items = (after ? page : page.reverse()) as Json[];
  const first = items[0]?.id, last = items.at(-1)?.id;
  // Both ends are left out of a page without items: there is no item to go on from.
  const out = {
    items, ...(first !== undefined && (after || more) && { before: first }), ...(last !== undefined && (after ? more : !!before) && { after: last }),
  };
  const mark = nextSince(took, after);
  return { ...out, ...(mark && { mark }), etag: etag(JSON.stringify(out)) };
}

/** Where a later read goes on (thread.NextSince): the highest-ordinal item before the first one still streaming, else since. */
function nextSince(items: { id?: string; ordinal?: bigint | number; streaming?: boolean }[], since: string) {
  for (const it of items.toSorted((a, b) => Number(a.ordinal ?? 0) - Number(b.ordinal ?? 0))) {
    if (it.streaming) break;
    since = it.id ?? "";
  }
  return since;
}

/** What the daemon compares a page by: the first 8 bytes of its sha256, in hex. */
const etag = (page: string) => createHash("sha256").update(page).digest("hex").slice(0, 16);

/** The page of one item, whole. */
function item(world: World, id: string, itemId: string) {
  threadOf(world, id);
  const it = world.logs.snapshotValue(id).items.find((i) => i.id === itemId);
  if (!it) throw pageReadFailed(`thread: no such item: ${itemId}`, "not-found");
  const out = { items: [declaredValue("TranscriptItem", transcriptItem(it, true))] };
  // After the item, as thread.read of one item on the command line.
  return { ...out, mark: itemId, etag: etag(JSON.stringify(out)) };
}

/** file.read of an image or PDF sent to a thread (file_read_attachment.go); undefined for a path that is none. */
export function attachmentPart(world: World, args: Record<string, unknown>) {
  const path = text(args.path), from = Number(args.offset ?? 0), length = Number(args.length ?? 0), size = 1 << 20;
  const bytes = world.attachmentBytes.get(path), known = path === MOCK_ATTACHMENT || world.attachments.has(path);
  if (!path || (!bytes && !known)) return undefined;
  if (args.etag && args.etag !== "attachment") throw pageReadFailed(`${path} has changed`, "changed");
  if (args.after || args.tail) throw pageReadRefused(`${path} was sent to a thread, and is read by offset`);
  const data = Buffer.from(bytes ?? MOCK_ATTACHMENT_PNG);
  if (from > data.length) throw pageReadRefused(`the attachment has only ${String(data.length)} bytes`);
  const to = Math.min(from + (length || size), from + size, data.length);
  return {
    etag: "attachment", size: data.length, offset: from, ...(to < data.length ? { next: to } : {}), binary: true,
    mark: markOf(data, from, to), mime: (bytes && world.attachments.get(path)?.mimeType) ?? "image/png", contents: data.subarray(from, to).toString("base64"),
  };
}

/** What the threads wait for the user to answer, the oldest first: thread.list's pending. */
function pending(world: World, threads: readonly { id: string; name: string }[]) {
  const requests = threads.flatMap((t) => {
    const { items, pending: waiting } = world.logs.snapshotValue(t.id);
    return items.flatMap((it) => pendingRequest(t, it, waiting.find((w) => w.itemId === it.id)?.summary ?? "") ?? []);
  });
  return requests.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

// ---- The rest --------------------------------------------------------------------------

function agents({ world, args }: PageRead) {
  const t = threadOf(world, threadArg(args));
  const used = new Map(list(message(ThreadSchema, world.threadMsg(t)).agentRuns).map((r) => [r.id, r]));
  return {
    items: world.logs.agentsOf(t.id).map((init) => {
      const r = message(ThreadAgentRunSchema, init), run = used.get(r.id);
      return {
        ...r, contextTokens: number(r.totalTokens), toolUses: number(r.toolUses), durationMs: number(r.durationMs), state: r.status ?? "done",
        costUsd: run?.costUsd, unpriced: run?.unpriced, usage: tokens(list(run?.usage)),
      };
    }),
  };
}

/** usage.get (usage_get.go). */
function usage({ world, args }: PageRead) {
  const id = text(args.thread).trim(), agent = text(args.agent), from = text(args.from), to = text(args.to);
  if (args.all && id) throw pageReadRefused("all is every thread: leave out thread, or all");
  if (agent && !id) throw pageReadRefused("agent is one of a thread: name that with thread");
  for (const [name, day] of [["from", from], ["to", to]] as const) {
    if (day && (!/^\d{4}-\d\d-\d\d$/.test(day) || Number.isNaN(Date.parse(day)))) throw pageReadRefused(`${name} is ${goQuote(day)}, not a day as YYYY-MM-DD`);
  }
  if (from && to && to < from) throw pageReadRefused(`to (${to}) is before from (${from})`);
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
  if (from || to) buckets = buckets.filter((b) => b.day !== "unknown" && (!from || text(b.day) >= from) && (!to || text(b.day) <= to));
  const counts = ["requests", "input", "output", "cacheRead", "cacheWrite5m", "cacheWrite1h"];
  const day = (b: Json) => (b.day === "unknown" ? "" : text(b.day));
  // By day, then by model.
  buckets = buckets.toSorted((a, b) => day(a).localeCompare(day(b)) || text(a.model).localeCompare(text(b.model)));
  return {
    buckets: buckets.map((b) => ({ ...b, day: day(b) || undefined, ...Object.fromEntries(counts.map((name) => [name, number(b[name])])) })),
    costUsd: buckets.reduce((sum, b) => sum + number(b.costUsd), 0), unpriced: buckets.some((b) => b.unpriced),
  };
}

/** The most JSON of whole prompts in one answer (publicrecord.MaxFullPrompts). */
const MAX_FULL_PROMPTS = 1 << 20;

/** thread.search with role user: what the user sent, in one thread, in the projects' threads (none: those without a project) or in all of them. */
function prompts(world: World, args: Json) {
  if (args.children !== undefined || args.subagents !== undefined || args.plugin !== undefined || args.perThread !== undefined) {
    throw pageReadRefused("role user is the user's own messages: children, subagents, plugin and perThread do not go with it");
  }
  const projectIds = strings(args.projects).toSorted();
  const noProject = args.noProject === true, full = args.full === true, thread = text(args.thread).trim();
  if (noProject && projectIds.length) throw pageReadRefused("noProject is the threads without one: not with projects");
  let scope = PromptScope.ALL;
  if (projectIds.length || noProject) scope = PromptScope.PROJECT;
  else if (thread) scope = PromptScope.THREAD;
  const limit = full ? limited(args.limit, 50, 50) : limited(args.limit, 50, 200);
  // One more than the limit says whether there are more.
  const res = listPrompts(world, create(ListPromptsRequestSchema, { scope, threadId: thread, projectIds, query: text(args.query).trim(), limit: limit + 1 }));
  const found = list(message(ListPromptsResponseSchema, res).prompts);
  const items: Json[] = [];
  let size = 0, more = found.length > limit;
  for (const p of found.slice(0, limit)) {
    if (full) {
      const item = { ...p, createdAt: p.sentAt };
      size += JSON.stringify(item).length;
      if (items.length > 0 && size > MAX_FULL_PROMPTS) {
        more = true;
        break;
      }
      items.push(item);
      continue;
    }
    const said = cut(text(p.text), MAX_TOOL_TEXT), composer = cut(text(p.composerText), MAX_TOOL_TEXT), long = said.cut || composer.cut;
    items.push({ ...p, createdAt: p.sentAt, text: said.text, truncated: long, composerText: long ? "" : composer.text });
  }
  return { threads: { items: [], more: false, total: 0 }, groups: { items: [], more: false, total: 0, hitCount: 0 }, prompts: { more, items } };
}

function search({ world, args }: PageRead) {
  if (text(args.role) === "user") return prompts(world, args);
  if (args.thread !== undefined || args.noProject !== undefined || args.full !== undefined) throw pageReadRefused("thread, noProject and full go with role user, which lists the user's own messages");
  const query = text(args.query).trim();
  if (!query) throw pageReadRefused("query is empty");
  const limit = limited(args.limit, 50, 500), perThread = limited(args.perThread, 5, 500);
  const asked = (how: string) => ([["children", SearchInclude.CHILDREN], ["subagents", SearchInclude.SUBAGENTS]] as const)
    .flatMap(([name, v]) => (args[name] === how ? [v] : []));
  const m = message(SearchThreadsResponseSchema, searchThreads(world, create(SearchThreadsRequestSchema, { query, projectIds: strings(args.projects), include: asked("include"), only: asked("only"), owner: pluginOwner(text(args.plugin)), limit, perThread })));
  const names = list(m.threads), groups = list(m.groups), totalNames = number(m.totalNames), totalThreads = number(m.totalThreads);
  return {
    ...m, partial: m.truncated,
    threads: { items: names.map((n) => ({ ...n, ranges: list(n.ranges) })), more: names.length < totalNames, total: totalNames },
    groups: {
      items: groups.map((g) => {
        const hits = list(g.hits), total = number(g.totalHits);
        return { ...g, items: hits.map((h) => ({ ...h, ordinal: number(h.ordinal) })), more: hits.length < total, total };
      }),
      more: groups.length < totalThreads, total: totalThreads, hitCount: number(m.totalHits),
    },
  };
}

/** thread.request: a request whole, with the terminal it asks to read (the window's own read). */
function request({ world, args }: PageRead) {
  const id = threadArg(args), itemId = text(args.item).trim();
  if (!itemId) throw pageReadRefused("name the request's item with item");
  threadOf(world, id);
  const it = world.logs.snapshotValue(id).items.find((i) => i.id === itemId);
  if (!it) throw pageReadFailed(`thread: no such item: ${itemId}`, "not-found");
  const p = it.payload;
  if (p?.case !== "permission" && p?.case !== "question") throw pageReadFailed(`the item ${itemId} is no request`, "not-found");
  const t = p.value.app?.terminal;
  return {
    item: declaredValue("TranscriptItem", transcriptItem(it, true)),
    ...(t ? { terminal: { name: t.name ?? "", folder: t.folder ?? "", ...(t.command ? { command: t.command } : {}), tail: [...(t.tail ?? [])] } } : {}),
  };
}

export const threadReads: Record<string, (read: PageRead) => unknown> = {
  "thread.list": listThreads,
  "thread.read": read,
  "thread.request": request,
  "thread.agents": agents,
  "usage.get": usage,
  "thread.subscriptions": ({ world, args }) => {
    return { items: listSubscriptions(world, text(args.thread)).map(subscriptionRecord) };
  },
  "thread.commands.builtin": () => ({ items: message(BuiltinSlashCommandsResponseSchema, { commands: builtinSlashCommandsFixture() }).commands, claudeCodeVersion: "2.1.339" }),
  "mcp.list": async ({ world, args }) => {
    const id = text(args.thread).trim();
    if (!id) throw pageReadRefused("name a thread with thread");
    const { status } = message(McpStatusResponseSchema, { status: await mcpStatusStarted(world, id, false) }) as { status?: Json };
    return { checked: !!status, checkedAt: status?.checkedAt, items: list(status?.servers).map((s) => ({ ...s, state: s.status })) };
  },
  "thread.search": search,
  "thread.placement": ({ world, args }) => {
    if (!strings(args.projects).length) throw pageReadRefused("name at least one project with projects");
    const m = message(CheckPlacementResponseSchema, lifecycle.checkPlacement(world, strings(args.projects), text(args.branch), !!args.checkout));
    return { ...m, projects: m.members };
  },
};
registerReads(threadReads);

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
