/**
 * Agent search and the search history mapped to view models for the search dialog. The
 * entries are search.list's, read and followed by name; what the sidebar's row reads comes
 * with EventService's search source.
 */
import { SearchStatus, type SearchActivity } from "@/gen/codefoundry/v1/search_pb";
import type { SearchEntry, SearchHit, SearchState, SearchStep } from "@/pagelib/operations";
import type { PageFailure } from "@/pagelib/result";
import { invokeCommand } from "./command";
import { daemon, type DaemonConnection } from "./endpoint";
import { isNotFound } from "./errors";
import { FailedRead, failed, pageFailure } from "./pageFailure";
import { follow, read, WINDOW } from "./reads";
import { HEARTBEAT, type Heartbeat } from "./stream";
import type { SearchSpeakerView } from "./threadSearch";

export type SearchStatusView = "running" | "done" | "failed" | "stopped";
export type SearchModeView = "agent" | "find";

/** A message an agent search reported and the daemon verified by its quote. */
export interface AgentHitView {
  /** 1 up, in report order; the answer cites it as [n]. */
  n: number;
  threadId: string;
  /** The thread's name now. */
  threadName: string;
  archived: boolean;
  itemId: string;
  ordinal: number;
  speaker: SearchSpeakerView;
  itemAtMs: number | null;
  /** The quote as the message reads rendered (one line). */
  quote: string;
  /** Why it answers the question: model text, shown as plain text. */
  why: string;
  opened: boolean;
}

/** A step of the run (a search or a read), ready to show. */
export interface AgentStepView {
  index: number;
  kind: "search" | "read" | "other";
  done: boolean;
  failed: boolean;
  text: string;
  /** A search's query. */
  query: string;
  /** A read's thread name. */
  threadName: string;
}

/** One entry of the search history: an agent search (with its run) or a Find search. */
export interface SearchEntryView {
  id: string;
  mode: SearchModeView;
  query: string;
  createdAtMs: number;
  finishedAtMs: number | null;
  status: SearchStatusView;
  /** Why it failed, or how it ended ("stopped at the 2m0s limit"). */
  error: string;
  /** The final answer: model text, plain, citing hits as [n]. */
  answer: string;
  hits: readonly AgentHitView[];
  steps: readonly AgentStepView[];
  searches: number;
  threadsRead: number;
  model: string;
  costUsd: number;
  durationMs: number;
  /** It finished and the dialog has not shown its result yet. */
  unseen: boolean;
  version: number;
  promotedThreadId: string;
  /** A Find entry's result count when recorded; 0 when not known. */
  findHits: number;
}

/** What the sidebar's search row reads: EventService's search source, whole on connect and per change. */
export interface SearchActivityView {
  /** The newest running agent search; "" when none runs. */
  runningId: string;
  /** The unseen finished agent search that finished last; "" for none. */
  unseenId: string;
  unseenStatus: SearchStatusView;
  /** Its hits. */
  unseenHits: number;
}

/** A Watch event: the entry whole, or a change to it. Versions grow by one per change. */
export type SearchWatchEventView =
  | { kind: "snapshot"; version: number; entry: SearchEntryView }
  | { kind: "step"; version: number; step: AgentStepView }
  | { kind: "hit"; version: number; hit: AgentHitView }
  | { kind: "answer"; version: number; text: string }
  | { kind: "status"; version: number; status: SearchStatusView; error: string; finishedAtMs: number | null; costUsd: number; durationMs: number; unseen: boolean };

const statuses: Record<SearchStatus, SearchStatusView> = {
  [SearchStatus.UNSPECIFIED]: "done",
  [SearchStatus.RUNNING]: "running",
  [SearchStatus.DONE]: "done",
  [SearchStatus.FAILED]: "failed",
  [SearchStatus.STOPPED]: "stopped",
};

const states: Record<SearchState, SearchStatusView> = { running: "running", done: "done", failed: "failed", cancelled: "stopped" };

const at = (t: string | undefined): number | null => (t ? Date.parse(t) : null);

export function toAgentHitView(h: SearchHit): AgentHitView {
  return {
    n: h.n,
    threadId: h.threadId,
    threadName: h.threadName ?? "",
    archived: h.archived,
    itemId: h.itemId,
    ordinal: h.ordinal,
    speaker: h.speaker ?? "assistant",
    itemAtMs: at(h.createdAt),
    quote: h.quote,
    why: h.why,
    opened: h.opened,
  };
}

export function toAgentStepView(s: SearchStep): AgentStepView {
  return { index: s.index, kind: s.kind, done: s.done, failed: s.failed, text: s.text, query: s.query ?? "", threadName: s.threadName ?? "" };
}

/** search.list's entry as the dialog shows it. version orders a followed entry's values (watchSearch); 0 for one read once. */
export function toSearchEntryView(e: SearchEntry, version = 0): SearchEntryView {
  return {
    id: e.id,
    mode: e.mode,
    query: e.query,
    createdAtMs: at(e.createdAt) ?? 0,
    finishedAtMs: at(e.endedAt),
    status: e.mode === "find" ? "done" : e.state ? states[e.state] : "done",
    error: e.error ?? "",
    answer: e.answer ?? "",
    hits: e.hits.map(toAgentHitView),
    steps: e.steps.map(toAgentStepView),
    searches: e.searches,
    threadsRead: e.threadsRead,
    model: e.model ?? "",
    costUsd: e.costUsd ?? 0,
    durationMs: e.durationMs ?? 0,
    unseen: e.unseen,
    version,
    promotedThreadId: e.promotedThreadId ?? "",
    findHits: e.findHits ?? 0,
  };
}

export function toSearchActivityView(a: SearchActivity): SearchActivityView {
  return { runningId: a.runningId, unseenId: a.unseenId, unseenStatus: statuses[a.unseenStatus], unseenHits: a.unseenHits };
}

/** Whether an error says that the search is gone (forgotten), as a read or as a follow. */
export function isSearchGone(err: unknown): boolean {
  return isNotFound(err) || pageFailure(err).code === "not-found";
}

/** search.start --wait=false: the RUNNING entry, which the dialog then follows (watchSearch). */
export async function startAgentSearch(question: string, conn: DaemonConnection = daemon): Promise<SearchEntryView> {
  const res = await invokeCommand("search.start", WINDOW, { question, wait: "false" }, conn);
  return toSearchEntryView(JSON.parse(res.resultJson) as SearchEntry);
}

/** One entry, read once; it throws not-found once forgotten. */
export async function getSearch(id: string, conn?: DaemonConnection): Promise<SearchEntryView> {
  const [e] = (await read("search.list", { search: id }, { conn })).items;
  if (!e) throw new FailedRead(failed("not-found", `there is no search with the id ${id}`));
  return toSearchEntryView(e);
}

/**
 * search.list --search id followed: the entry whole on each change, as a snapshot whose
 * version counts the values of this follow. It ends after a value of an ended search, as the
 * old stream ended after the status, and throws when the search is forgotten.
 */
export async function* watchSearch(id: string, signal: AbortSignal, conn?: DaemonConnection): AsyncGenerator<SearchWatchEventView | Heartbeat> {
  let version = 0;
  const gone = (f: PageFailure<never>) => {
    throw new FailedRead(f);
  };
  for await (const v of follow("search.list", { search: id }, (h) => h.items[0], signal, { conn, onFailure: gone })) {
    if (v === HEARTBEAT) {
      yield v;
    } else if (v) {
      version++;
      const entry = toSearchEntryView(v, version);
      yield { kind: "snapshot", version, entry };
      if (entry.status !== "running") return;
    }
  }
}

/** search.list followed: the history now and after every change, newest first (the last 50). */
export async function* watchRecentSearches(signal: AbortSignal, conn?: DaemonConnection): AsyncGenerator<SearchEntryView[] | Heartbeat> {
  yield* follow("search.list", {}, (h) => h.items.map((e) => toSearchEntryView(e)), signal, { conn });
}
