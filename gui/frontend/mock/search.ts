/**
 * thread.search and ListItems' pages over the world's threads, for the Find dialog.
 * The daemon's rules without an index: the threads the sidebar can show (no plugin's,
 * archived and snoozed included), their own user messages (wakes left out), Claude's texts
 * and answered questions. Every term must occur; smart case over the whole query; a query
 * of terms under three characters searches names only. Hits per thread: the newest
 * per_thread, in conversation order; groups by their newest hit. Ranges in code points.
 * Snippets are cut by the daemon's rule (snippetOf).
 *
 * Hits rank by tier (every term a whole word, then at a word's start, then inside one), then
 * the newer; a fork's copy of an item is one hit, under the oldest thread whose copy matches.
 * API-error texts are not indexed; a thread tag reads as its stored label (storedLabel).
 * Lower case is Go's per-rune unicode.ToLower (goLower), white space Go's unicode.IsSpace.
 */
import type { MessageInitShape } from "@bufbuild/protobuf";
import { timestampDate, timestampFromDate } from "@bufbuild/protobuf/wkt";
import { MessageOrigin, ThreadItemRole, ThreadRequestState, type ListThreadItemsRequest, type ThreadItemSchema } from "../src/gen/codefoundry/v1/thread_pb";
import { SearchInclude, SearchSpeaker, type SearchThreadsRequest, type SearchThreadsResponseSchema } from "../src/gen/codefoundry/v1/thread_search_pb";
import { CommandError } from "./errors";
import { promptText } from "./prompts";
import { itemKind, list, message, text } from "./publicRecords";
import { ThreadSchema } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import type { World } from "./world";

type ItemInit = MessageInitShape<typeof ThreadItemSchema>;
type SearchResponseInit = MessageInitShape<typeof SearchThreadsResponseSchema>;
type Range = { start: number; end: number };

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 500;
const DEFAULT_PER_THREAD = 5;
const SNIPPET = 160;
const BEFORE = 48;

/** Go's unicode.IsSpace: the White_Space property (U+0085 in, U+FEFF out, unlike JavaScript's \s). */
const SPACE = /\p{White_Space}/u;
const SPACES = /\p{White_Space}+/u;

/**
 * Go's unicode.ToLower over each code point: the simple mapping, one code point for one, so
 * positions hold (JavaScript's toLowerCase is the full mapping: `İ` becomes two code points
 * and a final `Σ` becomes `ς`).
 */
export function goLower(s: string): string[] {
  return Array.from(s, (c) => {
    if (c === "\u0130") return "i";
    const l = c.toLowerCase();
    return l.length === c.length || Array.from(l).length === 1 ? l : c;
  });
}

/** The daemon's splitTerms: white space separates, "a phrase" is one term, control characters dropped; distinct terms (parseSearch). */
function splitTerms(q: string): string[] {
  const out: string[] = [];
  let b = "";
  let quoted = false;
  const flush = () => {
    const t = b.split(SPACES).filter(Boolean).join(" ");
    if (t && !out.includes(t)) out.push(t);
    b = "";
  };
  for (const ch of q) {
    if (ch === '"') {
      flush();
      quoted = !quoted;
    } else if (SPACE.test(ch)) {
      if (quoted) b += " ";
      else flush();
    } else if (!/\p{Cc}/u.test(ch)) b += ch;
  }
  flush();
  return out;
}

/** Every term's matches in text (code points, sorted, overlaps merged), or null when a term is missing. */
function matchAll(text: string, terms: readonly string[], sensitive: boolean): Range[] | null {
  const hay = sensitive ? Array.from(text) : goLower(text);
  const all: Range[] = [];
  for (const term of terms) {
    const needle = sensitive ? Array.from(term) : goLower(term);
    let found = false;
    for (let i = 0; i + needle.length <= hay.length; i++) {
      if (needle.every((c, k) => hay[i + k] === c)) {
        all.push({ start: i, end: i + needle.length });
        found = true;
        i += needle.length - 1;
      }
    }
    if (!found) return null;
  }
  all.sort((a, b) => a.start - b.start);
  const out: Range[] = [];
  for (const m of all) {
    const last = out.at(-1);
    if (last && m.start <= last.end) last.end = Math.max(last.end, m.end);
    else out.push({ ...m });
  }
  return out;
}

/** One line: white space runs as one space. */
function oneLine(s: string): string {
  return s.split(SPACES).filter(Boolean).join(" ");
}

/** The daemon's searchQuery.tier: how well the worst term matches (0 a whole word, 1 a word's start, 2 inside one). */
function tier(text: string, terms: readonly string[], sensitive: boolean): number {
  const word = (c: string | undefined) => c !== undefined && /[\p{L}\p{Nd}_]/u.test(c);
  const hay = sensitive ? Array.from(text) : goLower(text);
  let worst = 0;
  for (const term of terms) {
    const needle = sensitive ? Array.from(term) : goLower(term);
    let best = 2;
    for (let i = 0; i + needle.length <= hay.length && best !== 0; i++) {
      if (!needle.every((c, k) => hay[i + k] === c)) continue;
      const startOK = i === 0 || !word(hay[i - 1]) || !word(needle[0]);
      const endOK = i + needle.length === hay.length || !word(hay[i + needle.length]) || !word(needle[needle.length - 1]);
      if (startOK && endOK) best = 0;
      else if (startOK) best = Math.min(best, 1);
    }
    worst = Math.max(worst, best);
  }
  return worst;
}

/** storedLabel: no name lookup, so a thread tag reads as the label it was sent with. */
const storedLabel = (): string | undefined => undefined;

/** The item's indexed text and speaker, or null for a kind the index leaves out. */
function indexed(it: ItemInit): { text: string; speaker: SearchSpeaker } | null {
  if (it.parentToolUseId) return null;
  const p = it.payload;
  switch (p?.case) {
    case "userMessage":
      if ((p.value.origin ?? MessageOrigin.USER) === MessageOrigin.WAKE) return null;
      return { text: oneLine(promptText(p.value.text ?? "", p.value.composerText ?? "", storedLabel).text), speaker: SearchSpeaker.USER };
    case "assistantText":
      // Claude Code's API-error text is drawn as an error, not a reply (assistantSearchText).
      if (p.value.apiError) return null;
      return { text: oneLine(p.value.text ?? ""), speaker: SearchSpeaker.ASSISTANT };
    case "question": {
      if (p.value.state === ThreadRequestState.PENDING) return null;
      let qs: { question?: string }[];
      try {
        qs = ((JSON.parse(p.value.inputJson ?? "{}") as { questions?: { question?: string }[] }).questions ?? []).filter((q) => typeof q.question === "string");
      } catch {
        qs = [];
      }
      const answers = p.value.answers ?? {};
      const lines = qs.flatMap((q) => [q.question ?? "", answers[q.question ?? ""] ?? ""]).filter(Boolean);
      return lines.length > 0 ? { text: oneLine(lines.join("\n")), speaker: SearchSpeaker.QUESTION } : null;
    }
    default:
      return null;
  }
}

/**
 * The daemon's cutSnippet (internal/store/thread/search_match.go): a text of at most
 * SNIPPET code points whole; else up to BEFORE before the first match, moved on to the
 * next word while that keeps the match; SNIPPET long, the start moved back when the end
 * runs out (so near the text's end the match can sit up to about 150 in, what the GUI's
 * fitSnippet exists for); the end back to the last space after the first match. "…" where
 * cut (one code point); the ranges inside it, shifted onto it.
 */
export function snippetOf(text: string, ranges: readonly Range[]): { snippet: string; ranges: Range[] } {
  const r = Array.from(text);
  const first = ranges[0];
  if (r.length <= SNIPPET || !first) return { snippet: text, ranges: [...ranges] };
  let start = Math.max(0, first.start - BEFORE);
  if (start > 0) {
    const i = r.slice(start, first.start).indexOf(" ");
    if (i >= 0) start += i + 1;
  }
  let end = Math.min(r.length, start + SNIPPET);
  if (end - start < SNIPPET) start = Math.max(0, end - SNIPPET);
  if (end < r.length) {
    const i = r.slice(first.end, end).lastIndexOf(" ");
    if (i >= 0) end = first.end + i;
  }
  const off = start > 0 ? 1 : 0;
  return {
    snippet: (start > 0 ? "…" : "") + r.slice(start, end).join("") + (end < r.length ? "…" : ""),
    ranges: ranges.filter((m) => m.start >= start && m.end <= end).map((m) => ({ start: m.start - start + off, end: m.end - start + off })),
  };
}

function ms(it: ItemInit): number {
  return it.createdAt ? timestampDate(it.createdAt as Parameters<typeof timestampDate>[0]).getTime() : 0;
}

/** The daemon's search of threads (thread.search) over the world. */
export function searchThreads(world: World, req: SearchThreadsRequest): SearchResponseInit {
  const terms = splitTerms(req.query);
  if (terms.length === 0) throw new CommandError("invalid", "invalid argument: a query is required");
  const sensitive = /\p{Lu}/u.test(req.query);
  const namesOnly = terms.every((t) => Array.from(t).length < 3);
  const limit = Math.min(req.limit > 0 ? req.limit : DEFAULT_LIMIT, MAX_LIMIT);
  const perThread = Math.min(req.perThread > 0 ? req.perThread : DEFAULT_PER_THREAD, limit);
  // SearchScope.has: whether the search takes what is (or is not) of the kind.
  const takes = (is: boolean, kind: SearchInclude) => (is ? req.include.includes(kind) || req.only.includes(kind) : !req.only.includes(kind));
  const scope = [...world.threads.values()].filter((t) => (req.owner ? (req.owner.endsWith(":") ? t.owner.startsWith(req.owner) : t.owner === req.owner) : takes(!!t.owner, SearchInclude.OWNED)) && takes(!world.inSidebar(t), SearchInclude.CHILDREN));

  const threads = (req.only.includes(SearchInclude.SUBAGENTS) ? [] : scope)
    .flatMap((t) => {
      const ranges = matchAll(t.name, terms, sensitive);
      return ranges ? [{ t, ranges }] : [];
    })
    .sort((a, b) => b.t.lastActivityAt.getTime() - a.t.lastActivityAt.getTime())
    .slice(0, limit)
    .map(({ t, ranges }) => ({ threadId: t.id, name: t.name, ranges, archived: t.archivedAt !== null, lastActivityAt: timestampFromDate(t.lastActivityAt) }));

  type Found = { t: (typeof scope)[number]; it: ItemInit; text: string; speaker: SearchSpeaker; ranges: Range[]; tier: number };
  // A fork's copies keep their ids: one hit per id, under the oldest thread whose copy matches.
  const older = (a: Found["t"], b: Found["t"]) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const byItem = new Map<string, Found>();
  if (!namesOnly) {
    for (const t of scope) {
      for (const it of world.logs.snapshotValue(t.id).items) {
        const doc = indexed(it);
        if (!doc || !takes(!!it.parentToolUseId, SearchInclude.SUBAGENTS)) continue;
        const ranges = matchAll(doc.text, terms, sensitive);
        if (!ranges) continue;
        const f: Found = { t, it, ...doc, ranges, tier: tier(doc.text, terms, sensitive) };
        const key = it.id ?? "";
        const held = byItem.get(key);
        if (!held || older(t, held.t) < 0) byItem.set(key, f);
      }
    }
  }
  // betterHit: the better tier, then the newer.
  const better = (a: Found, b: Found) => a.tier - b.tier || ms(b.it) - ms(a.it) || ((a.it.id ?? "") < (b.it.id ?? "") ? -1 : 1);
  const byThread = new Map<string, Found[]>();
  for (const f of byItem.values()) byThread.set(f.t.id, [...(byThread.get(f.t.id) ?? []), f]);
  const totalHits = byItem.size;
  const ranked = [...byThread.values()].map((hs) => hs.sort(better)).sort((a, b) => (a[0] && b[0] ? better(a[0], b[0]) : 0));
  // At most `limit` hits in all, the best per thread, shown in conversation order.
  let left = limit;
  const shown = ranked.flatMap((found) => {
    const t = found[0]?.t;
    if (left <= 0 || !t) return [];
    const best = found.slice(0, Math.min(perThread, left));
    left -= best.length;
    best.sort((a, b) => Number(a.it.ordinal ?? 0) - Number(b.it.ordinal ?? 0));
    return [{
      threadId: t.id,
      threadName: t.name,
      archived: t.archivedAt !== null,
      totalHits: found.length,
      hits: best.map((f) => ({ threadId: t.id, itemId: f.it.id ?? "", ordinal: BigInt(f.it.ordinal ?? 0), speaker: f.speaker, createdAt: f.it.createdAt, ...snippetOf(f.text, f.ranges) })),
    }];
  });
  return { threads, groups: shown, caseSensitive: sensitive, namesOnly, totalHits, totalThreads: byThread.size, truncated: false };
}

/** Whether an item is of a ListItems role (the daemon's roleMatches). */
function roleMatches(role: ThreadItemRole, it: ItemInit): boolean {
  const p = it.payload;
  const wake = p?.case === "userMessage" && (p.value.origin ?? MessageOrigin.USER) === MessageOrigin.WAKE;
  switch (role) {
    case ThreadItemRole.USER:
      return p?.case === "userMessage" && !wake;
    case ThreadItemRole.WAKE:
      return wake;
    case ThreadItemRole.ASSISTANT:
      return p?.case === "assistantText";
    case ThreadItemRole.TOOL:
      return p?.case === "toolCall" || p?.case === "permission" || p?.case === "question";
    case ThreadItemRole.NOTE:
      return p?.case === "note";
    default:
      return true;
  }
}

/**
 * thread_read.go itemOrdinal: the ordinal of the item with that id, else the number itself
 * ("5" or "#5", a whole number); null for "". Anything else is NotFound.
 */
export function sinceOrdinal(items: readonly ItemInit[], since: string): number | null {
  if (since === "") return null;
  const byId = items.find((it) => it.id === since);
  if (byId) return Number(byId.ordinal ?? 0);
  const n = since.replace(/^#/, "");
  if (/^[+-]?\d+$/.test(n) && Number(n) >= 0) return Number(n);
  throw new CommandError("notfound", `the thread has no item ${since} (give an item id or an ordinal)`);
}

/**
 * ListItems: the snapshot, or with a query a page (the daemon's pageItems): the items of
 * the role after `since` (an item id or ordinal), the first `last` of them by ordinal, else
 * the last `last`, with `before` of those before it; the page keeps the log's order and is cut by ordinal range. nextSince is
 * the highest-ordinal item before the first still streaming, else since.
 */
export function listItems(world: World, req: ListThreadItemsRequest) {
  const snap = world.logs.snapshotValue(req.threadId);
  const q = req.query;
  if (!q) return { snapshot: snap };
  const items = snap.items;
  const ord = (it: ItemInit) => Number(it.ordinal ?? 0);
  if (q.since && q.before) throw new CommandError("invalid", "give before or after, not both");
  if (q.item) {
    // The page of that one item: the item with that id, else that ordinal.
    if (q.since || q.before) throw new CommandError("invalid", "item is one item: give it without before or after");
    const at = sinceOrdinal(items, q.item), it = items.find((i) => ord(i) === at);
    if (!it) throw new CommandError("notfound", `the thread has no item ${q.item}`);
    return { page: { threadId: req.threadId, items: [it], nextSince: it.id ?? "", more: false, before: "" } };
  }
  let call = "";
  if (q.agent) {
    // The items of a subagent name the Agent call that started it.
    const runs = list(message(ThreadSchema, world.threadMsg(world.thread(req.threadId))).agentRuns);
    call = text(runs.find((r) => r.id === q.agent && r.toolUseId)?.toolUseId);
    if (!call) throw new CommandError("notfound", `the thread has no subagent with the id ${JSON.stringify(q.agent)} (thread agents lists them)`);
  }
  const since = sinceOrdinal(items, q.since), before = sinceOrdinal(items, q.before);
  const all = items.filter((it) => roleMatches(q.role, it) && (!q.kinds.length || q.kinds.includes(itemKind(it))) && (!call || it.parentToolUseId === call));
  const sel = all.filter((it) => (since === null || ord(it) > since) && (before === null || ord(it) < before));
  let page = sel;
  let more = before !== null && all.some((it) => ord(it) >= before);
  if (q.last > 0 && sel.length > q.last) {
    const byOrd = [...sel].sort((a, b) => ord(a) - ord(b));
    let keep = byOrd.slice(-q.last);
    if (since !== null) {
      keep = byOrd.slice(0, q.last);
      more = true;
    }
    const lo = ord(keep[0] ?? {});
    const hi = ord(keep.at(-1) ?? {});
    page = sel.filter((it) => ord(it) >= lo && ord(it) <= hi);
  }
  let nextSince = q.since;
  for (const it of [...page].sort((a, b) => ord(a) - ord(b))) {
    if (it.streaming) break;
    nextSince = it.id ?? "";
  }
  const first = Math.min(...page.map(ord));
  const earlier = all.some((it) => ord(it) < first) ? page.find((it) => ord(it) === first)?.id ?? "" : "";
  return { page: { threadId: req.threadId, items: page, nextSince, more, before: earlier } };
}
