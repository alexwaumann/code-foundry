/**
 * The page reads of the user's own data: Ember, the app's memory, the agent searches and
 * dictation (internal/pageop ember*.go, memory_get.go, searches.go, dictation.go), and what a
 * watch of one looks again for.
 */
import type { JsonValue } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { DictationSnapshotSchema } from "../src/gen/codefoundry/v1/dictation_pb";
import { EmberBoardSchema, EmberStatusSchema } from "../src/gen/codefoundry/v1/ember_pb";
import { EventSource } from "../src/gen/codefoundry/v1/events_pb";
import { SearchEntrySchema } from "../src/gen/codefoundry/v1/search_pb";
import { BadAfter, evidenceNext, GoneAfter, publicMessage, publicRequest, recordSearchError, searchMessages, searchRecords, searchRequests, selectBoard, stateName } from "./areas/ember";
import { EMBER_DIR, unclosed } from "./ember";
import { CommandError } from "./errors";
import { pageRefused, cleanAbs } from "./fsRules";
import { HOME } from "./filesystem";
import { CHANGES, cursor, resolved, versionOf } from "./gitCompare";
import { goQuote } from "./invoke";
import { report, threadRecord } from "./publicRecords";
import { pageReadFailed, pageReadRefused } from "./pageReadFailed";
import { registerReads } from "./readRegistry";
import type { Answer } from "./pageReads";
import { wire } from "./pageWire";
import { publicWord } from "./publicValue";
import type { World } from "./world";

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** v with its dates as a page gets a time. */
const dated = (v: unknown) => JSON.parse(JSON.stringify(v)) as JsonValue;

// ---- Ember ----

type Task = Record<string, unknown> & { id: string };

/** pageop.emberTaskList: the tasks of task alone, or those the days choose; with state, only those in it. */
function taskList(world: World, args: Record<string, unknown>) {
  const limit = limited(args.limit, 50, 200);
  const ids = Array.isArray(args.task) ? args.task.map(text) : [];
  for (const id of ids) taskId(id);
  const all = args.all === true;
  if (all && (text(args.from) || text(args.to))) throw pageReadRefused("all: every day already; leave out from and to");
  const { from, to } = recordSearch({ from: args.from, to: args.to });
  const { items, timers } = everyTask(world);
  const tasks = world.ember.derived();
  let shown: string[];
  let more = false;
  let next = "";
  if (ids.length > 0) {
    for (const id of ids) if (!items.some((t) => t.id === id)) throw pageReadFailed(`Ember has no task with the id ${goQuote(id)}`, "not-found");
    shown = ids;
  } else {
    const b = selectBoard(tasks, { from, to, limit, all, after: text(args.after) }, new Date());
    shown = b.tasks.map((t) => t.id);
    ({ more, next } = b);
  }
  const state = text(args.state);
  const some = items.filter((t) => shown.includes(t.id) && (!state || stateName(tasks.find((x) => x.id === t.id)?.state ?? 0) === state));
  return { items: some, more, ...(next && { next }), total: items.length, timers };
}

function everyTask(world: World) {
  const b = wire(EmberBoardSchema, world.ember.board()) as { tasks: Task[]; timers: unknown[] };
  const all = world.ember.derived();
  return { timers: b.timers, items: b.tasks.map((t): Task => {
    const now = all.find((x) => x.id === t.id);
    const thread = t.thread as Reporter & { descendants?: Reporter[]; descendantsTotal?: number } | undefined;
    const team = thread && { items: (thread.descendants ?? []).map((d) => ({ ...d, report: emberReport(world, d) })), more: (thread.descendantsTotal ?? 0) > (thread.descendants?.length ?? 0), total: thread.descendantsTotal ?? 0 };
    return { ...t, endedAt: t.doneAt, unclosed: now ? unclosed(now, all) : "", ...(thread && { thread: { ...thread, report: emberReport(world, thread), descendants: team } }) };
  }) };
}

interface Reporter { id: string; reportStatus?: string; reportSummary?: string; reportAt?: string }

/** publicrecord.emberReport: what thread.list has of the report, of a thread of Ember's own data what the board has. */
function emberReport(world: World, t: Reporter) {
  if (!t.reportStatus) return undefined;
  const live = world.threads.get(t.id);
  return (live && threadRecord(world.threadMsg(live)).report) ?? report({ ...t });
}

/** FollowUpQuery.Select as ember.followup.list gives it: the flags' words, exclude a list. */
function followUpList(world: World, args: Record<string, unknown>) {
  const given = Object.entries(args).filter(([k, v]) => k !== "exclude" && typeof v === "string" && v !== "").map(([k, v]): [string, string] => [k === "moveTo" ? "move-to" : k, v as string]);
  const exclude = Array.isArray(args.exclude) ? args.exclude.filter((x): x is string => typeof x === "string") : [];
  const out = world.ember.agenda.list({ ...Object.fromEntries(given), ...(exclude.length && { exclude: exclude.join("\n") }) });
  return { zone: out.zone, followUps: out.followUps.map((f) => ({ ...f, events: f.events.map(({ at, ...e }) => ({ ...e, createdAt: at })) })), proposals: out.proposals, changes: out.changes ?? [], error: "" };
}

/** A search as a page has it: when it ended, not when it finished. */
function searchEntry(e: Parameters<typeof wire<typeof SearchEntrySchema>>[1]) {
  const { finishedAt, status, hits, ...rest } = wire(SearchEntrySchema, e) as Record<string, unknown> & { hits: Record<string, unknown>[] };
  return { ...rest, state: status, endedAt: finishedAt, hits: hits.map((h) => ({ ...h, createdAt: h.itemCreatedAt })) };
}

/** emberError: a message that is gone has changed, a next that no recall gave is invalid. */
function after<T>(read: () => T): T {
  try {
    return read();
  } catch (err) {
    if (err instanceof GoneAfter) throw pageReadFailed(err.message, "changed");
    if (err instanceof BadAfter) throw pageReadRefused(err.message);
    throw err;
  }
}

function taskId(v: unknown): string {
  if (!text(v)) throw pageReadRefused("expected a task's id");
  return text(v);
}

/** ember.Search as a page gives it. */
function recordSearch(args: Record<string, unknown>, usual = 20) {
  const search = { query: text(args.query), from: text(args.from), to: text(args.to), limit: limited(args.limit, usual, 200) };
  const bad = recordSearchError(search);
  if (bad) throw pageReadRefused(`${bad.field}: ${bad.text}`);
  return search;
}

/** pageop.checkLimit. */
export function limited(limit: unknown, usual: number, most: number): number {
  const n = Number(limit ?? 0) || usual;
  if (n > most) throw pageReadRefused(`limit is at most ${String(most)}`);
  return n;
}

/** A saved result's files, but those that file.read refuses (Deps.versionRoot, leaveOutRefused). */
function savedVersion(world: World, id: string, version: number) {
  const saved = world.emberVersions.get(id, version);
  const root = world.threads.get(world.ember.task(id)?.threadId ?? "")?.worktreePath || HOME;
  const refused = (path: string) => path !== "" && pageRefused(cleanAbs(`${root}/${path}`));
  return { ...saved, refused, hidden: saved.comparison.files.filter((f) => refused(f.path) || refused(f.oldPath)) };
}

export const ownReads: Readonly<Record<string, Answer>> = {
  "ember.status": ({ world }) => ({ ...wire(EmberStatusSchema, world.ember.status()), dir: EMBER_DIR, resetId: world.ember.resetId }),
  "ember.task.list": ({ world, args }) => taskList(world, args),
  "ember.request.list": ({ world, args }) => {
    const { rows, more } = searchRequests(world, recordSearch(args));
    const { messages } = world.ember.requestHistory();
    return { items: rows.map((r) => publicRequest(r, messages)), more };
  },
  "ember.request.messages": ({ world, args }) => {
    const { rows, more } = after(() => searchMessages(world, { ...recordSearch(args), after: text(args.after) }));
    return { items: rows.map(publicMessage), more, ...(more && { next: rows.at(-1)?.itemId }) };
  },
  "ember.followup.list": ({ world, args }) => followUpList(world, args),
  "ember.recall": ({ world, args }) => {
    const around = text(args.around);
    if (around && (text(args.query).trim() || args.from || args.to || args.limit || args.after)) throw pageReadRefused("around is in place of a search: give nothing else with it");
    const { entries, more } = after(() => searchRecords(world, { ...recordSearch(args), around, after: text(args.after) }));
    const last = entries.at(-1);
    return dated({ items: entries.map(({ state, at, ...e }) => ({ ...e, createdAt: at, ...(state && { state: publicWord(state) }) })), more, ...(more && !around && last && { next: evidenceNext(last) }) });
  },
  "ember.memory.list": ({ world }) => ({ items: world.ember.memory }),
  "ember.task.versions": ({ world, args }) => ({
    items: world.emberVersions.list(taskId(args.id)).map((v) => ({ ...v, updatedAt: new Date(v.updatedAtMs).toISOString() })),
  }),
  "ember.task.version": ({ world, args }) => {
    const { comparison: c, hidden } = savedVersion(world, taskId(args.id), Number(args.version));
    const sum = (key: "added" | "deleted") => hidden.reduce((n, f) => n + f[key], 0);
    return {
      base: resolved({ kind: "merge-base" }, c.base?.sha, c.baseRef), head: resolved({ kind: "working-tree" }, c.head?.sha, c.baseRef),
      items: c.files.filter((f) => !hidden.includes(f)).map(({ path, oldPath, status, added, deleted, binary, submodule, baseMode, headMode }) => ({
        path, oldPath, status: CHANGES[status] ?? "modified", added, deleted, binary, submodule, ...(baseMode && { baseMode, headMode }),
      })),
      totals: { files: c.totalFiles - hidden.length, added: c.totalAdded - sum("added"), deleted: c.totalDeleted - sum("deleted") },
      more: c.truncated, skippedNames: c.skippedNames, refusedFiles: hidden.length, error: c.error,
    };
  },
  "ember.task.version.file": ({ world, args }) => {
    const path = text(args.path);
    if (!path) throw pageReadRefused("expected a file's path, as ember.task.version gives it");
    const { comparison, files, refused } = savedVersion(world, taskId(args.id), Number(args.version));
    if (refused(path) || refused(comparison.files.find((f) => f.path === path)?.oldPath ?? "")) throw pageReadRefused(`keys and Code Foundry's own data may not be read: ${path}`);
    const sides = files.get(path);
    if (!sides) throw pageReadFailed("this file was not saved with the version", "not-found");
    return { base: versionOf(sides.old ?? {}, 1 << 19), head: versionOf(sides.new ?? {}, 1 << 19), error: sides.error };
  },
  "ember.archive.list": ({ world }) => ({ items: world.ember.archives.map(({ id, atMs, rows }) => ({ id, archivedAt: new Date(atMs).toISOString(), messages: rows.length })) }),
  "ember.archive.read": ({ world, args }) => {
    if (!text(args.id)) throw pageReadRefused("expected an archive's id");
    const rows = world.ember.archives.find((a) => a.id === args.id)?.rows, { start: offset, id: of } = cursor(text(args.after));
    if (!rows) throw new ConnectError("invalid archive id", Code.InvalidArgument);
    if (of !== undefined && of !== args.id) throw pageReadRefused("after is not the next of an earlier page");
    if (offset && offset >= rows.length) throw new ConnectError("invalid chat offset", Code.InvalidArgument);
    const next = offset + 50 < rows.length ? offset + 50 : 0;
    return { items: rows.slice(offset, offset + 50).map(({ atMs, user, text }) => ({ createdAt: new Date(atMs).toISOString(), user, text })), more: next > 0, ...(next && { next: `${String(next)}.${text(args.id)}` }) };
  },

  // ---- the rest ----

  "memory.list": ({ world }) => world.memory.appMemory(),
  "search.list": ({ world, args }) => {
    const id = text(args.search), after = text(args.after);
    if (id && (after || Number(args.limit ?? 0) !== 0)) throw pageReadRefused("search: one search is no page; leave out after and limit");
    if (id) {
      try {
        return { items: [searchEntry(world.searches.getMsg(id))], more: false };
      } catch (err) {
        if (err instanceof CommandError && err.kind === "notfound") throw pageReadFailed(`there is no search with the id ${goQuote(id)}`, "not-found");
        throw err;
      }
    }
    const limit = limited(args.limit, 50, 50);
    let list = world.searches.list();
    if (after) {
      const i = list.findIndex((e) => e.id === after);
      if (i < 0) throw pageReadFailed(`the search ${goQuote(after)} that the page ended with is gone: start again`, "changed");
      list = list.slice(i + 1);
    }
    const more = list.length > limit;
    if (more) list = list.slice(0, limit);
    return { items: list.map(searchEntry), more, ...(more && { next: list.at(-1)?.id }) };
  },
  "dictation.status": ({ world }) => {
    // Who dictates, the microphones and the Mac are the app's own.
    const { enabled, state, error, micDenied, model, session } = wire(DictationSnapshotSchema, world.dictation.snapshot()) as Record<string, unknown> & {
      model: { sizeBytes?: number; download?: { bytesPerSecond?: number } }; session?: Record<string, unknown>;
    };
    const { bytesPerSecond, ...download } = model.download ?? {};
    return {
      enabled, state, ...(error !== "" && { error }), micDenied,
      model: { ...model, size: model.sizeBytes, ...(model.download && { download: { ...download, ...(bytesPerSecond && { bytesPerSecond }) } }) },
      ...(session && { session: { id: session.id, startedAt: session.startedAt, stopping: session.stopping } }),
    };
  },
  // The oldest first, as the store keeps it; the app's stream has the newest first.
  "dictation.vocabulary.list": ({ world }) => ({
    items: (world.vocabulary.list().terms ?? []).toReversed().map((t) => ({ term: t.spelling ?? "", misheard: t.misheard ?? [], ...(t.learned && { learned: true }) })),
  }),
};

registerReads(ownReads);

/** pageop's emberPrivate and emberForUser: why the agent of a thread may not have this at the command line. */
export function threadRefusal(world: World, resource: string, thread: string): string | undefined {
  if (!thread || !resource.startsWith("ember.") || ["ember.status", "ember.task.list"].includes(resource)) return undefined;
  if (/^ember\.(archive|reset)\./.test(resource)) return "only the user can read this at the command line, not a thread";
  return thread === world.ember.status().threadId ? undefined : "only the user and Ember can read this at the command line, not another thread";
}

/** What a watch of one of these looks again for: the events, and whatever else. */
export function ownSources(world: World, resource: string, signal: AbortSignal): { events: EventSource[]; others: AsyncIterable<unknown>[] } | undefined {
  switch (resource.split(".")[0]) {
    case "ember": return { events: [], others: [world.ember.watch(signal), world.ember.wroteMemory.subscribe(signal)] };
    case "memory": return { events: [EventSource.MEMORY], others: [] };
    // A thread that is gone takes its messages out of every search.
    case "search": return { events: [EventSource.THREAD_LIST], others: [world.searches.watchRecent(signal)] };
    case "dictation":
      return resource === "dictation.vocabulary.list" ? { events: [], others: [world.vocabulary.watch(signal)] } : { events: [], others: world.dictation.changes(signal) };
    default: return undefined;
  }
}
