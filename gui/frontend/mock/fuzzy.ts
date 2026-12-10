/**
 * internal/fuzzy, ported: the file finder's and the composer's "@" ranking
 * (FilesystemService.SearchFiles). Pure. Indices are code points (Go's runes); lengths and
 * comparisons are of UTF-8 bytes, as Go's are. The daemon packs a score to stay exact in
 * a float64, so the numbers here are the daemon's.
 */

const TIER_NONE = 0;
const TIER_PATH = 1;
const TIER_BASE_SUBSEQ = 2;
const TIER_BASE_PREFIX = 3;
const TIER_BASE_EXACT = 4;

const BOUNDARY_BONUS = 4;
const P20 = 2 ** 20;
const P40 = 2 ** 40;
const P50 = 2 ** 50;

/** fuzzy.MaxWords. */
export const MAX_WORDS = 8;

/** fuzzy.Words: the query split at whitespace. */
export function words(query: string): string[] {
  return query.split(/\s+/).filter((w) => w !== "");
}

const isBoundary = (c: string | undefined) => c === "/" || c === "." || c === "-" || c === "_" || c === " ";

function boundary(s: readonly string[], i: number): number {
  return i === 0 || isBoundary(s[i - 1]) ? BOUNDARY_BONUS : 0;
}

/** subsequence over code points: the best bonus over every alignment, and that alignment's indices. */
function subsequence(s: string, q: string, positions: boolean): { bonus: number; pos: number[] | null } | null {
  if (q === "") return { bonus: 0, pos: null };
  const sr = Array.from(s);
  const qr = Array.from(q);
  // isSubsequence first.
  let k = 0;
  for (let i = 0; i < sr.length && k < qr.length; i++) if (sr[i] === qr[k]) k++;
  if (k !== qr.length) return null;
  return align(sr, qr, positions);
}

function align(s: readonly string[], q: readonly string[], positions: boolean): { bonus: number; pos: number[] | null } | null {
  const NONE = -(2 ** 30);
  const n = s.length;
  const m = q.length;
  let at = new Array<number>(m).fill(NONE);
  const best = new Array<number>(m).fill(NONE);
  let next = new Array<number>(m).fill(NONE);
  const table: number[] = positions ? new Array<number>(n * m).fill(NONE) : [];
  for (let i = 0; i < n; i++) {
    const b = boundary(s, i);
    for (let j = 0; j < m; j++) {
      next[j] = NONE;
      if (s[i] !== q[j]) continue;
      if (j === 0) {
        next[j] = b;
        continue;
      }
      const bj = best[j - 1] ?? NONE;
      if (bj !== NONE) next[j] = b + Math.max(bj, (at[j - 1] ?? NONE) + 1);
    }
    for (let j = 0; j < m; j++) best[j] = Math.max(best[j] ?? NONE, next[j] ?? NONE);
    if (positions) for (let j = 0; j < m; j++) table[i * m + j] = next[j] ?? NONE;
    [at, next] = [next, at];
  }
  const last = best[m - 1] ?? NONE;
  if (last === NONE) return null;
  if (!positions) return { bonus: last, pos: null };
  const pos = new Array<number>(m).fill(0);
  let i = 0;
  while (table[i * m + m - 1] !== last) i++;
  pos[m - 1] = i;
  for (let j = m - 1; j > 0; j--) {
    const want = (table[i * m + j] ?? NONE) - boundary(s, i);
    let k = i - 1;
    for (; k >= 0; k--) {
      let v = table[k * m + j - 1] ?? NONE;
      if (v === NONE) continue;
      if (k === i - 1) v++;
      if (v === want) break;
    }
    i = k;
    pos[j - 1] = i;
  }
  return { bonus: last, pos };
}

function match(path: string, query: string, positions: boolean): { score: number; pos: number[] | null } {
  if (query === "") return { score: 1, pos: null };
  const lp = path.toLowerCase();
  const lq = query.toLowerCase();
  let cut = lp.lastIndexOf("/") + 1;
  const base = lp.slice(cut);
  let tier = TIER_NONE;
  let bonus = 0;
  let pos: number[] | null = null;
  if (base === lq) tier = TIER_BASE_EXACT;
  else if (base.startsWith(lq)) tier = TIER_BASE_PREFIX;
  else {
    const b = subsequence(base, lq, positions);
    if (b) [tier, bonus, pos] = [TIER_BASE_SUBSEQ, b.bonus, b.pos];
    else {
      const p = subsequence(lp, lq, positions);
      if (p) [tier, bonus, pos, cut] = [TIER_PATH, p.bonus, p.pos, 0];
    }
  }
  if (tier === TIER_NONE) return { score: 0, pos: null };
  if (positions) {
    const off = Array.from(lp.slice(0, cut)).length;
    if (tier >= TIER_BASE_PREFIX) pos = Array.from(lq, (_, i) => i);
    pos = (pos ?? []).map((p) => p + off);
  }
  return { score: tier * P20 + Math.min(bonus, P20 - 1), pos };
}

/** fuzzy.Score. */
export function score(path: string, query: string): number {
  return match(path, query, false).score;
}

function combine(n: number, s: (i: number) => number): number {
  if (n === 0) return 1;
  let minTier = TIER_BASE_EXACT;
  let tiers = 0;
  let bonus = 0;
  for (let i = 0; i < n; i++) {
    const v = s(i);
    if (v === 0) return 0;
    const tier = Math.floor(v / P20);
    minTier = Math.min(minTier, tier);
    tiers += tier;
    bonus += v % P20;
  }
  return minTier * P50 + Math.min(tiers, 1023) * P40 + Math.min(bonus, P40 - 1);
}

function positionsWords(path: string, ws: readonly string[]): number[] | null {
  const all: number[] = [];
  for (const w of ws) {
    const pos = match(path, w, true).pos;
    if (pos === null) return null;
    all.push(...pos);
  }
  return [...new Set(all)].sort((a, b) => a - b);
}

/** fuzzy.Splits. */
function splits(ws: readonly string[], name: string, multi: boolean): { lo: number; hi: number }[] {
  const n = ws.length;
  const out = [{ lo: 0, hi: n }];
  if (!multi || n < 2) return out;
  const ln = name.toLowerCase();
  const inName = (w: string) => subsequence(ln, w.toLowerCase(), false) !== null;
  let lead = true;
  let trail = true;
  for (let k = 1; k < n; k++) {
    lead = lead && inName(ws[k - 1] ?? "");
    trail = trail && inName(ws[n - k] ?? "");
    if (lead) out.push({ lo: k, hi: n });
    if (trail) out.push({ lo: 0, hi: n - k });
    if (!lead && !trail) break;
  }
  return out;
}

/** One candidate list: a checkout's relative paths and its project's name. */
export interface FuzzySource {
  name: string;
  paths: readonly string[];
}

/** One match of rankSources. */
export interface FuzzyHit {
  source: number;
  index: number;
  pathPositions: number[];
  namePositions: number[];
}

const bytes = (s: string) => Buffer.byteLength(s, "utf8");
/** Go's string comparison: by UTF-8 bytes. */
const cmpBytes = (a: string, b: string) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
const slashes = (s: string) => s.split("/").length - 1;

/** fuzzy.RankSources. */
export function rankSources(sources: readonly FuzzySource[], rawQuery: string, limit: number): { hits: FuzzyHit[]; truncated: boolean } {
  const query = rawQuery.trim();
  const ws = words(query);
  const first: number[] = [];
  const seen = new Map<string, number>();
  ws.forEach((w, i) => {
    const lw = w.toLowerCase();
    if (!seen.has(lw)) seen.set(lw, i);
    first.push(seen.get(lw) ?? i);
  });
  const sp = sources.map((s) => splits(ws, s.name, sources.length > 1));
  const out: { source: number; index: number; score: number; split: number }[] = [];
  sources.forEach((src, si) => {
    src.paths.forEach((p, i) => {
      const scores = new Array<number>(ws.length).fill(-1);
      let best = 0;
      let which = 0;
      (sp[si] ?? []).forEach((s, k) => {
        const v = combine(s.hi - s.lo, (j) => {
          const w = first[s.lo + j] ?? 0;
          if ((scores[w] ?? -1) < 0) scores[w] = score(p, ws[w] ?? "");
          return scores[w] ?? 0;
        });
        if (v > best) [best, which] = [v, k];
      });
      if (best > 0) out.push({ source: si, index: i, score: best, split: which });
    });
  });
  const pathOf = (h: { source: number; index: number }) => sources[h.source]?.paths[h.index] ?? "";
  out.sort((a, b) => {
    const pa = pathOf(a);
    const pb = pathOf(b);
    const c = query === "" ? slashes(pa) - slashes(pb) || cmpBytes(pa, pb) : b.score - a.score || bytes(pa) - bytes(pb) || cmpBytes(pa, pb);
    return c || a.source - b.source || a.index - b.index;
  });
  let kept = out;
  let truncated = false;
  if (limit > 0 && out.length > limit) [kept, truncated] = [out.slice(0, limit), true];
  const hits = kept.map((h) => {
    const s = sp[h.source]?.[h.split] ?? { lo: 0, hi: ws.length };
    const nameWords = [...ws.slice(0, s.lo), ...ws.slice(s.hi)];
    const name = (sources[h.source]?.name ?? "").toLowerCase();
    const namePos = new Set<number>();
    for (const w of nameWords) for (const p of subsequence(name, w.toLowerCase(), true)?.pos ?? []) namePos.add(p);
    return { source: h.source, index: h.index, pathPositions: positionsWords(pathOf(h), ws.slice(s.lo, s.hi)) ?? [], namePositions: [...namePos].sort((a, b) => a - b) };
  });
  return { hits, truncated };
}
