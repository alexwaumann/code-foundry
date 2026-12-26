/**
 * The reads and watches of a page, whoever has it open: a trusted HTML page (artifactResources.ts) or
 * a plugin's (pluginStore.ts). internal/store/plugin resources.go.
 */
import { setInterval } from "node:timers/promises";
import { ConnectError, Code } from "@connectrpc/connect";
import { EventSource } from "../src/gen/codefoundry/v1/events_pb";
import { pageOperations } from "../src/api/pageOperations";
import { PageCallFailureSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import { appChanges, appSources } from "./appReads";
import { type ChatAsker, dropChat, keepRead } from "./emberChatKept";
import { Hub } from "./hub";
import { nowCalled, pageReadError, pageReadFailed, pageReadRefused } from "./pageReadFailed";
import { ownSources } from "./pageOwnReads";
import { pageReads } from "./pageReads";
import { declaredArgs, declaredResult, declaredSelection, keepsValue } from "./pageResults";
import { paced } from "./threadReads";
import type { MockGrant } from "./fileGrants";
import type { World } from "./world";

export interface PageCaller {
  path: string;
  /** What the window holds the page open by. */
  view: string;
  /** Throws when the page may not read, or not any more. */
  check: () => void;
  /** The thread of a plugin's tab, or that a caller without a page is in or names (areas/data.ts). */
  thread?: string;
  /** Who reads, for what is kept from some (emberChatKept.ts): a page or a plugin if not said. */
  by?: ChatAsker;
  /** The file of the File tab whose plugin's view reads or acts, where its links lead (Manager.viewFile); "" for anybody else. */
  file?: string;
  /** The tab the window shows the page in, for a call it relays: what its act opens of that tab's own uses it (Context.ViewTab). */
  tab?: string;
  /** The file of that tab that the user showed to the view, which pages may not read (pageCaller.grant). */
  grant?: MockGrant;
}

/** grantedReads (frontend_call.go): the reads that have the file that the user showed in a tab. */
const grantedReads: ReadonlySet<string> = new Set(["file.stat", "file.read"]);
interface Query { resource: string; argsJson: string; prefetch?: boolean; select?: string[] }

export async function pageResource(world: World, caller: PageCaller, { resource, argsJson, prefetch, select }: Query, signal: AbortSignal): Promise<string> {
  caller.check();
  if (prefetch && !pageOperations.get(resource)?.prefetch) throw pageReadRefused(`${resource} cannot be prefetched${nowCalled(resource)}`);
  const selected = declaredSelection(resource, select);
  const value = await wholeValue(world, caller, { resource, argsJson, select }, signal);
  // A prefetch has no data, and the mock keeps none: its reads take no time.
  return prefetch ? "" : JSON.stringify(selected(value));
}

/**
 * An operation's result as a command that shares its name prints it with --json
 * (internal/command operation_read.go): the same read a page makes, without a page.
 */
export function operationResult(world: World, resource: string, args: Record<string, unknown> = {}, signal: AbortSignal = new AbortController().signal, thread?: string, by?: ChatAsker): Promise<unknown> {
  return wholeValue(world, { path: "", view: "", check: () => undefined, ...(thread ? { thread } : {}), ...(by ? { by } : {}) }, { resource, argsJson: JSON.stringify(args) }, signal);
}

/** The value of a read; a watch's (followed) gets what the polls bring, never asking GitHub again itself. */
async function wholeValue(world: World, { path, view, check, thread, file = "", grant, by = { outside: path !== "" || view !== "" } }: PageCaller, { resource, argsJson, select }: Query, signal: AbortSignal, followed = false): Promise<unknown> {
  const args = declaredArgs(resource, argsJson, thread);
  const answer = pageReads.get(resource);
  if (!answer) throw pageReadFailed(`${resource} is unavailable${nowCalled(resource)}`);
  let value: unknown;
  let failure: unknown;
  try {
    keepRead(world, by, resource, args);
    value = dropChat(world, by, resource, await answer({ world, args, path, view, thread, signal, select, followed, by, file, ...(grant && grantedReads.has(resource) && { grant }) }));
  } catch (err) { failure = pageReadError(err); }
  // A page that may not read any more hears neither the value nor what went wrong.
  signal.throwIfAborted();
  check();
  // oxlint-disable-next-line typescript/only-throw-error
  if (failure) throw failure;
  return declaredResult(resource, value);
}

/** Gives a value only when what the watch selects of it, or the error, is another than before. */
export async function* watchPageResource(world: World, caller: PageCaller, query: Query, signal: AbortSignal) {
  caller.check();
  const selected = declaredSelection(query.resource, query.select);
  let previous: string | undefined;
  for await (const whole of watchWhole(world, caller, query, signal)) {
    const update = selectedOf(whole, selected);
    const said = JSON.stringify(update);
    if (said !== previous) yield update;
    previous = said;
  }
}

/** The value of a watch and how it is now (resources.go ResourceSnapshot). With an error it is the last one that was read, if that still stands. */
export interface Whole { value?: unknown; error?: string; code?: string; cleared?: true }

/** How far a watch is: `changed` counts the changes that concern it, `has` is how many of them its value has for certain (resources.go resourceFeed). */
/** `changedAt` is when the last change came, by Date.now(). */
export interface Marks { changed: number; changedAt?: number; has: number; outdated?: () => void }

/** The whole value of a watch each time that it may be another one. One that cannot be read is an update too, unless the arguments are refused. */
export async function* watchWhole(world: World, caller: PageCaller, query: Query, signal: AbortSignal, marks: Marks = { changed: 0, has: 0 }): AsyncGenerator<Whole> {
  let last: Whole = {};
  const outdated = () => { marks.changed++; marks.changedAt = Date.now(); marks.outdated?.(); };
  for await (const reason of changes(world, query.resource, signal, outdated)) {
    void reason;
    const asked = marks.changed;
    try {
      last = { value: await wholeValue(world, caller, query, signal, true) };
    } catch (err) {
      const failure = pageFailureOf(err);
      if (!failure || failure.refused) throw err;
      const { value, cleared } = last;
      last = { error: failure.error, code: failure.code,
        ...(!keepsValue(failure.code) || cleared ? { cleared: true } : value !== undefined && { value }) };
    }
    marks.has = asked;
    yield last;
  }
}

/** resources.go MaxReadBytes. */
const maxReadBytes = 2 << 20;

/** What a watch that selects these fields is told of the whole (selection.go of). */
export function selectedOf({ value, ...status }: Whole, selected: (value: unknown) => unknown): { dataJson?: string; error?: string; code?: string; cleared?: true } {
  if (value === undefined) return status;
  const dataJson = JSON.stringify(selected(value));
  if (Buffer.byteLength(dataJson) <= maxReadBytes) return { dataJson, ...status };
  return { error: "resource exceeds 2 MiB", code: "too-large", ...status, cleared: true };
}

/** What a page hears of an error, if it is one for pages. */
export function pageFailureOf(err: unknown) {
  const code = err instanceof ConnectError ? err.findDetails(PageCallFailureSchema)[0]?.code : undefined;
  return code && err instanceof ConnectError ? { error: err.rawMessage, code, refused: err.code === Code.InvalidArgument } : null;
}

/** Whose events may change what a read of this area gives. What a terminal or a run prints is no event: World.printed says it. */
const SOURCES: Record<string, readonly EventSource[]> = {
  action: [EventSource.ACTION, EventSource.PROJECT],
  diff: [EventSource.PROJECT, EventSource.ACTION, EventSource.GH], // a checkout's, or a pull request's
  git: [EventSource.PROJECT, EventSource.ACTION], // a worktree's setup is actions
  pr: [EventSource.GH],
  "pr.get": [EventSource.GH, EventSource.PROJECT, EventSource.THREAD_LIST], // a thread's pull request is the one of its branch or the last one linked
  project: [EventSource.PROJECT],
  "project.list": [EventSource.PROJECT, EventSource.GH], // the activity of each one's repository
  repo: [EventSource.GH],
  terminal: [EventSource.TERMINAL],
  thread: [EventSource.THREAD_LIST, EventSource.PROJECT, EventSource.WORKSPACE, EventSource.ACTION],
  // How the target of a subscription is doing: a thread, a run, a pull request or a plugin.
  "thread.subscriptions": [EventSource.THREAD_LIST, EventSource.ACTION, EventSource.GH, EventSource.PLUGIN],
  workspace: [EventSource.WORKSPACE],
  // Checkouts, their setup and the Git operations in them; a thread's as it moves.
  worktree: [EventSource.PROJECT, EventSource.ACTION, EventSource.GITOPS, EventSource.THREAD_LIST, EventSource.WORKSPACE],
};

/** The reasons to read a watch's value, first at once (the provider's Changes). `outdated` hears of each later one when it comes, whenever it is read. */
export async function* changes(world: World, resource: string, signal: AbortSignal, outdated: () => void = () => {}) {
  const own = ownSources(world, resource, signal), ofThreads = resource.startsWith("thread.");
  const area = resource.slice(0, resource.indexOf("."));
  const from = own?.events ?? appSources[resource] ?? SOURCES[resource] ?? SOURCES[area] ?? [];
  const reasons = new Hub<null>();
  const pass = async (from: AsyncIterable<unknown>) => { for await (const reason of from) { void reason; outdated(); reasons.publish(null); } };
  const events = async function* () {
    for await (const e of world.events.subscribe(signal)) if (e.source === EventSource.PAGE || from.includes(e.source)) yield e;
  };
  // The stream ends with the events', as when the daemon goes away.
  void pass(events()).catch(() => {}).finally(() => { reasons.endAll(); });
  if (resource === "diff.get" || resource === "diff.file" || resource === "git.branch.list" || resource === "file.stat") void pass(world.checkoutReads.subscribe(signal));
  for (const other of own?.others ?? []) void pass(other).catch(() => {});
  if (ofThreads) void pass(world.logs.follow(signal));
  // Nothing tells of a timer that is due.
  if (resource === "thread.subscriptions") void pass(setInterval(600_000, undefined, { signal })).catch(() => {});
  if (resource === "terminal.text" || resource === "action.output") void pass(world.printed.subscribe(signal));
  const others = appChanges(world, resource, signal);
  if (others) void pass(others);
  // As the daemon, a file is asked for every second, and only another answer is news.
  if (resource === "file.stat") void pass(setInterval(1000, undefined, { signal })).catch(() => {});
  const all = reasons.subscribe(signal, [null]);
  // A thread changes all the time while it works, so its watches have at most 10 values a second.
  yield* paced(all, ofThreads ? 100 : 0);
}
