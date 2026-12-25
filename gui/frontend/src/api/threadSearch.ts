/**
 * Thread search (thread.search) mapped to view models for the Find dialog. The daemon's match
 * ranges count code points; the
 * views count UTF-16 units, as JavaScript strings do, so `text.slice(start, end)` is the
 * match.
 */
import { ThreadItemRole, ThreadService } from "@/gen/codefoundry/v1/thread_pb";
import type { ThreadHit, ThreadHits, ThreadNameMatch, ThreadSearchResult, TextRange as RecordRange, TranscriptItem, TranscriptItemKind } from "@/pagelib/operations";
import { daemon, type DaemonConnection } from "./endpoint";
import { pageFailure } from "./pageFailure";
import { read } from "./reads";
import { toThreadItemView, type ThreadItemView } from "./thread";

/** A match in a text: [start, end) in UTF-16 units. */
export interface TextRange {
  start: number;
  end: number;
}

/** Whose text a hit is: the user's message, Claude's text, or Claude's question and its answer. */
export type SearchSpeakerView = "user" | "assistant" | "question";

/** A thread whose name matches. */
export interface SearchNameView {
  threadId: string;
  name: string;
  ranges: readonly TextRange[];
  archived: boolean;
  lastActivityMs: number | null;
}

/** One item that matches: a one-line snippet of its indexed text with the matches in it. */
export interface SearchHitView {
  threadId: string;
  itemId: string;
  ordinal: number;
  speaker: SearchSpeakerView;
  createdAtMs: number | null;
  /** The item's indexed text on one line, cut around its first match ("…" where cut). Not the item's text. */
  snippet: string;
  /** The matches in snippet only. */
  ranges: readonly TextRange[];
}

/** One thread's message hits, at most per_thread of them, in conversation order. */
export interface SearchGroupView {
  threadId: string;
  /** The thread's current name; "" when it has none yet. */
  threadName: string;
  archived: boolean;
  /** Every item of the thread that matches (hits holds the best few). */
  totalHits: number;
  hits: readonly SearchHitView[];
}

/** A search's answer. */
export interface SearchResultView {
  /** The query this answers. */
  query: string;
  /** Thread names, most recently active first. */
  threads: readonly SearchNameView[];
  /** Message hits by thread, the best first. */
  groups: readonly SearchGroupView[];
  /** The query has an upper-case letter: matches are exact. */
  caseSensitive: boolean;
  /** Every term is shorter than three characters: only names were searched. */
  namesOnly: boolean;
  totalHits: number;
  totalThreads: number;
  /** More items matched than the daemon reads: the hits and totals are among the most recent. */
  truncated: boolean;
}

/**
 * Code-point ranges into `text` as UTF-16 ranges. An astral character (an emoji) is one
 * code point and two UTF-16 units, so every range after one shifts. Ranges past the end
 * clamp to it; an empty or reversed one is dropped.
 */
export function codePointRanges(text: string, ranges: readonly { start: number; end: number }[]): TextRange[] {
  if (ranges.length === 0) return [];
  // offsets[k]: the UTF-16 index of code point k (and the text's length past the last).
  const offsets: number[] = [];
  let i = 0;
  for (const ch of text) {
    offsets.push(i);
    i += ch.length;
  }
  offsets.push(text.length);
  const at = (cp: number) => offsets[Math.max(0, Math.min(cp, offsets.length - 1))] ?? text.length;
  const out: TextRange[] = [];
  for (const r of ranges) {
    const start = at(r.start);
    const end = at(r.end);
    if (end > start) out.push({ start, end });
  }
  return out;
}

function rangesOf(text: string, ranges: readonly RecordRange[]): TextRange[] {
  return codePointRanges(text, ranges);
}

const msOf = (at: string | undefined) => (at ? Date.parse(at) : null);

export function toSearchNameView(n: ThreadNameMatch): SearchNameView {
  return { threadId: n.threadId, name: n.name, ranges: rangesOf(n.name, n.ranges), archived: n.archived ?? false, lastActivityMs: msOf(n.lastActivityAt) };
}

export function toSearchHitView(threadId: string, h: ThreadHit): SearchHitView {
  return {
    threadId,
    itemId: h.itemId,
    ordinal: h.ordinal,
    speaker: h.speaker ?? "assistant",
    createdAtMs: msOf(h.createdAt),
    snippet: h.snippet,
    ranges: rangesOf(h.snippet, h.ranges),
  };
}

export function toSearchGroupView(g: ThreadHits): SearchGroupView {
  return { threadId: g.threadId, threadName: g.threadName ?? "", archived: g.archived ?? false, totalHits: g.total, hits: g.items.map((h) => toSearchHitView(g.threadId, h)) };
}

export function toSearchResultView(query: string, r: ThreadSearchResult): SearchResultView {
  return {
    query,
    threads: r.threads.items.map(toSearchNameView),
    groups: r.groups.items.map(toSearchGroupView),
    caseSensitive: r.caseSensitive ?? false,
    namesOnly: r.namesOnly ?? false,
    totalHits: r.groups.hitCount,
    totalThreads: r.groups.total,
    truncated: r.partial ?? false,
  };
}

/** How many hits the dialog shows per thread (the rest is "N more"). */
export const HITS_PER_THREAD = 3;

/** thread.search over the default scope (what the sidebar can show, archived included). */
export async function searchThreads(query: string, opts: { limit?: number; perThread?: number; signal?: AbortSignal } = {}, conn?: DaemonConnection): Promise<SearchResultView> {
  const res = await read("thread.search", { query, ...(opts.limit ? { limit: opts.limit } : {}), perThread: opts.perThread ?? HITS_PER_THREAD }, { conn, signal: opts.signal });
  return toSearchResultView(query, res);
}

/** A page of a thread's items (ListItems with a query), as views: the Needs card's, whose request has what no name gives yet. */
async function readPage(threadId: string, query: { since?: string; last?: number; role?: ThreadItemRole }, conn: DaemonConnection): Promise<ThreadItemView[]> {
  const c = await conn.client(ThreadService);
  const res = await c.listItems({ threadId, query: { since: query.since ?? "", last: query.last ?? 0, role: query.role ?? ThreadItemRole.UNSPECIFIED } });
  return (res.page?.items ?? []).flatMap((it) => {
    const v = toThreadItemView(it);
    return v ? [v] : [];
  });
}

/**
 * An item of thread.read as the preview draws it: a message of the user's, Claude's text or a
 * question with its answers, the kinds a search finds. Any other kind is null, as is a message
 * the user took back.
 */
export function toPreviewItem(it: TranscriptItem): ThreadItemView | null {
  const base = {
    id: it.id,
    ordinal: it.ordinal,
    parentToolUseId: it.parentToolUseId ?? "",
    createdAtMs: msOf(it.createdAt),
    updatedAtMs: msOf(it.updatedAt),
    streaming: it.streaming ?? false,
  };
  switch (it.kind) {
    case "user-message": {
      const m = it.message;
      if (m?.delivery === "cancelled") return null;
      return {
        ...base,
        kind: "user",
        text: it.text ?? "",
        attachments: m?.attachments ?? [],
        composerText: m?.composerText ?? "",
        ...(m?.origin === "wake" ? { wake: { title: m.wakeTitle ?? "", json: m.wake ?? "" } } : {}),
      };
    }
    case "assistant-text":
      return { ...base, kind: "text", text: it.text ?? "", ...(it.apiError ? { apiError: true as const } : {}) };
    case "question": {
      const r = it.request;
      if (!r) return null;
      return {
        ...base,
        kind: "question",
        request: {
          requestId: r.requestId,
          toolName: r.tool,
          displayName: r.displayName ?? "",
          title: r.title ?? "",
          description: r.description ?? "",
          toolUseId: r.toolUseId ?? "",
          agentId: r.agentId ?? "",
          blockedPath: r.blockedPath ?? "",
          decisionReason: r.decisionReason ?? "",
          inputJson: r.input ?? "",
          suggestionsJson: "",
          state: r.state,
          decision: (r.decision ?? "").replace("-", "_"),
          message: r.message ?? "",
          answers: Object.fromEntries(r.answers.map((a) => [a.question, a.answer])),
        },
      };
    }
    default:
      return null;
  }
}

/** A thread's items of these kinds before an item (or its last ones), whole, oldest first; `before` is where the page before them starts. */
async function readItems(thread: string, args: { before?: string; kinds: TranscriptItemKind[]; limit: number }, conn?: DaemonConnection): Promise<{ items: ThreadItemView[]; before?: string }> {
  const page = await read("thread.read", { thread, ...args, full: true }, { conn });
  return { items: page.items.flatMap((it) => toPreviewItem(it) ?? []), before: page.before };
}

/** The item is no longer in the thread: not-found for the item itself, changed for a page that starts at it. */
function gone(err: unknown): boolean {
  const code = pageFailure(err).code;
  return code === "not-found" || code === "changed";
}

/** The item a hit names, whole; null when it is gone. */
export async function readHitItem(threadId: string, itemId: string, conn?: DaemonConnection): Promise<ThreadItemView | null> {
  try {
    const page = await read("thread.read", { thread: threadId, item: itemId }, { conn });
    const it = page.items[0];
    return it ? toPreviewItem(it) : null;
  } catch (err) {
    if (gone(err)) return null;
    throw err;
  }
}

/** How many of the thread's messages each read before a hit takes, looking for the prompt it answers. */
export const PROMPT_PAGE = 20;

/**
 * The user's message before an item (the prompt Claude's text answers): the thread's own last
 * message before it that no wake sent; null for none. Its messages are read back a page at a
 * time from the hit, and the first page nearly always has it.
 */
export async function readPromptBefore(threadId: string, itemId: string, conn?: DaemonConnection): Promise<ThreadItemView | null> {
  let before: string | undefined = itemId;
  while (before) {
    let page: Awaited<ReturnType<typeof readItems>>;
    try {
      page = await readItems(threadId, { before, kinds: ["user-message"], limit: PROMPT_PAGE }, conn);
    } catch (err) {
      // The hit left the thread meanwhile: the preview says so, from readHitItem.
      if (gone(err)) return null;
      throw err;
    }
    for (let i = page.items.length - 1; i >= 0; i--) {
      const it = page.items[i];
      if (it?.kind === "user" && !it.wake) return it;
    }
    before = page.before;
  }
  return null;
}

/**
 * A thread's latest text from Claude, for a name match's preview; null for none. The last
 * few texts, as an API error may be the very last.
 */
export async function readLastReply(threadId: string, conn?: DaemonConnection): Promise<ThreadItemView | null> {
  const { items } = await readItems(threadId, { kinds: ["assistant-text"], limit: 8 }, conn);
  return items.filter((it) => it.kind === "text" && !it.apiError).at(-1) ?? null;
}

/** How many of a thread's last tool items the Needs-you card reads looking for the ask. */
export const ASK_WINDOW = 12;

/**
 * A pending ask's own item and the last text Claude wrote, read without a Watch: the thread's
 * last tool items (permissions and questions are tools) and its last two replies. The ask is
 * null when it is not among them (answered meanwhile).
 */
export async function readAskItems(threadId: string, itemId: string, conn: DaemonConnection = daemon): Promise<{ ask: ThreadItemView | null; replies: ThreadItemView[] }> {
  const [tools, replies] = await Promise.all([readPage(threadId, { last: ASK_WINDOW, role: ThreadItemRole.TOOL }, conn), readPage(threadId, { last: 2, role: ThreadItemRole.ASSISTANT }, conn)]);
  return { ask: tools.find((it) => it.id === itemId) ?? null, replies };
}
