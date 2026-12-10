/**
 * Mock token usage (docs/notes/session-usage.md): a thread's buckets priced like the
 * daemon's internal/pricing; a model it has no rate for is unpriced. Seeded on s-1.
 */
import type { MessageInitShape } from "@bufbuild/protobuf";
import type { UsageBucketSchema } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";

type UsageBucketInit = MessageInitShape<typeof UsageBucketSchema>;

/** One bucket as the mock keeps it (counters are plain numbers). */
export interface MockUsage {
  model: string;
  tier?: string;
  speed?: string;
  /** UTC "YYYY-MM-DD". */
  day: string;
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
}

interface Rate {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
}

/** USD per million tokens: internal/pricing's rates (standard tier and speed). */
const RATES: Record<string, Rate> = {
  "claude-fable-5-1": { input: 10, output: 50, cacheRead: 0.25, cacheWrite5m: 12.5, cacheWrite1h: 20 },
  "claude-fable-5": { input: 10, output: 50, cacheRead: 1, cacheWrite5m: 12.5, cacheWrite1h: 20 },
  "claude-mythos-5-1": { input: 10, output: 50, cacheRead: 0.25, cacheWrite5m: 12.5, cacheWrite1h: 20 },
  "claude-mythos-5": { input: 10, output: 50, cacheRead: 1, cacheWrite5m: 12.5, cacheWrite1h: 20 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite5m: 5, cacheWrite1h: 8 },
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5, cacheWrite5m: 6.25, cacheWrite1h: 10 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5, cacheWrite5m: 6.25, cacheWrite1h: 10 },
  "claude-opus-4-7": { input: 5, output: 25, cacheRead: 0.5, cacheWrite5m: 6.25, cacheWrite1h: 10 },
  "claude-opus-4-6": { input: 5, output: 25, cacheRead: 0.5, cacheWrite5m: 6.25, cacheWrite1h: 10 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite5m: 2.5, cacheWrite1h: 4 },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2, cacheWrite5m: 2.5, cacheWrite1h: 4 },
  "claude-sonnet-4-6": { input: 3, output: 15, cacheRead: 0.3, cacheWrite5m: 3.75, cacheWrite1h: 6 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite5m: 0.125, cacheWrite1h: 0.2 },
  "claude-haiku-4-5": { input: 1, output: 5, cacheRead: 0.1, cacheWrite5m: 1.25, cacheWrite1h: 2 },
};

/** pricing's long-context tier rows. */
const LONG_RATES: Record<string, Rate> = {
  "claude-haiku-5-5": { input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite5m: 0.625, cacheWrite1h: 1 },
};

/** pricing's fast-mode multipliers. */
const FAST_MULTIPLIER: Record<string, number> = { "claude-opus-5-5": 2, "claude-opus-5": 2, "claude-opus-4-8": 2 };

/** pricing.versionSuffix: what may follow a table id in a model id ("[1m]", "@…", "-20260101"). */
function versionSuffix(rest: string): boolean {
  if (rest.startsWith("[") || rest.startsWith("@")) return true;
  if (rest.length >= 9 && rest[0] === "-" && /^\d{8}$/.test(rest.slice(1, 9))) return rest.length === 9 || !/\d/.test(rest[9] ?? "");
  return false;
}

/** pricing.canonical: the table id a model id prices as (the longest prefix with a version suffix). */
function canonical(model: string): string | undefined {
  if (RATES[model]) return model;
  let best = "";
  for (const id of Object.keys(RATES)) if (id.length > best.length && model.startsWith(id) && versionSuffix(model.slice(id.length))) best = id;
  return best || undefined;
}

/** pricing.Lookup: a bucket's rate by model, tier and speed; undefined when unpriced. */
export function lookup(model: string, tier = "", speed = ""): Rate | undefined {
  const id = canonical(model);
  if (!id) return undefined;
  let r = RATES[id];
  if (tier === "long") r = LONG_RATES[id];
  else if (tier !== "") return undefined;
  if (!r) return undefined;
  if (speed === "fast") {
    const m = FAST_MULTIPLIER[id];
    if (!m) return undefined;
    r = { input: r.input * m, output: r.output * m, cacheRead: r.cacheRead * m, cacheWrite5m: r.cacheWrite5m * m, cacheWrite1h: r.cacheWrite1h * m };
  } else if (speed !== "") return undefined;
  return r;
}

function bucketMsg(u: MockUsage): UsageBucketInit {
  const r = lookup(u.model, u.tier, u.speed);
  const cost = (n: number, rate: number | undefined) => (r && rate !== undefined ? (n * rate) / 1e6 : 0);
  const c = {
    inputCostUsd: cost(u.input, r?.input),
    outputCostUsd: cost(u.output, r?.output),
    cacheReadCostUsd: cost(u.cacheRead, r?.cacheRead),
    cacheWrite5mCostUsd: cost(u.cacheWrite5m, r?.cacheWrite5m),
    cacheWrite1hCostUsd: cost(u.cacheWrite1h, r?.cacheWrite1h),
  };
  return {
    model: u.model,
    tier: u.tier ?? "",
    speed: u.speed ?? "",
    day: u.day,
    requests: BigInt(u.requests),
    input: BigInt(u.input),
    output: BigInt(u.output),
    cacheRead: BigInt(u.cacheRead),
    cacheWrite5m: BigInt(u.cacheWrite5m),
    cacheWrite1h: BigInt(u.cacheWrite1h),
    costUsd: c.inputCostUsd + c.outputCostUsd + c.cacheReadCostUsd + c.cacheWrite5mCostUsd + c.cacheWrite1hCostUsd,
    unpriced: !r,
    // pricing.CacheSavings: cache reads at (input rate - cache read rate).
    cacheSavingsUsd: cost(u.cacheRead, r ? r.input - r.cacheRead : undefined),
    ...c,
  };
}

/** Thread.usage, cost_usd and unpriced for a thread's buckets. */
export function usageFields(list: readonly MockUsage[]): { usage: UsageBucketInit[]; costUsd: number; unpriced: boolean } {
  const usage = [...list].sort((a, b) => a.day.localeCompare(b.day) || a.model.localeCompare(b.model)).map(bucketMsg);
  return { usage, costUsd: usage.reduce((s, b) => s + (b.costUsd ?? 0), 0), unpriced: usage.some((b) => b.unpriced) };
}

/** UTC "YYYY-MM-DD", daysAgo before now. */
export function utcDay(daysAgo = 0): string {
  return new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);
}

/**
 * s-1's usage: Opus 5.5 over two days and Fable 5.1, about the mockup's thread
 * ($141, 362M tokens, 412 requests).
 */
export function sampleUsage(): MockUsage[] {
  return [
    { model: "claude-opus-5-5", day: utcDay(1), requests: 170, input: 5800, output: 420_000, cacheRead: 148_000_000, cacheWrite5m: 640_000, cacheWrite1h: 4_300_000 },
    { model: "claude-opus-5-5", day: utcDay(0), requests: 120, input: 4000, output: 300_000, cacheRead: 104_000_000, cacheWrite5m: 460_000, cacheWrite1h: 3_100_000 },
    { model: "claude-fable-5-1", day: utcDay(0), requests: 122, input: 3100, output: 260_000, cacheRead: 97_000_000, cacheWrite5m: 400_000, cacheWrite1h: 3_300_000 },
  ];
}

// ---- The Usage page's fixtures -----------------------------------------------------
// Two weeks of models from all four families on s-3 and s-4, two of opus and two of
// sonnet (s-1 keeps sampleUsage, s-2 stays empty for the panel's "No usage yet"), an
// empty day, an unpriced model, and a retired ledger reaching past 30 days with a model
// outside the families ("Other").

/** A bucket of about `millions` million tokens, mostly cache reads (the real mix). */
function mix(model: string, daysAgo: number, millions: number, requests: number): MockUsage {
  const total = Math.round(millions * 1e6);
  const input = Math.round(total * 0.00005);
  const output = Math.round(total * 0.003);
  const cacheWrite5m = Math.round(total * 0.005);
  const cacheWrite1h = Math.round(total * 0.03);
  return { model, day: utcDay(daysAgo), requests, input, output, cacheRead: total - input - output - cacheWrite5m - cacheWrite1h, cacheWrite5m, cacheWrite1h };
}

// Millions of tokens per day, 13 days ago to today; 0 is no bucket (9 days ago is empty for every model).
const OPUS = [12, 58, 71, 40, 0, 95, 132, 118, 160, 210, 188, 141, 126, 88];
const FABLE = [4, 19, 22, 9, 0, 31, 48, 37, 52, 71, 64, 55, 49, 37];
const SONNET = [3, 11, 15, 8, 0, 21, 27, 23, 31, 42, 36, 29, 25, 19];
const NAMING = [0, 0.2, 0, 0, 0, 0.1, 0.3, 0.2, 0.1, 0.2, 0.1, 0, 0.2, 0.1];
const HAIKU = [0, 0, 0, 0, 0, 0.1, 0.2, 0, 0.3, 0.1, 0.2, 0.1, 0.1, 0.1];

function daily(model: string, values: readonly number[], perRequest: number): MockUsage[] {
  return values.flatMap((m, i) => (m > 0 ? [mix(model, values.length - 1 - i, m, Math.max(1, Math.round(m / perRequest)))] : []));
}

/** s-3: Opus 5.5 every day, plus claude-opus-4-1 (no rate: "unpriced"). s-4: Fable, Sonnet 5, Sonnet 4.6 and Haiku. */
export function pageUsage(threadId: string): MockUsage[] {
  switch (threadId) {
    case "s-3":
      return [...daily("claude-opus-5-5", OPUS, 1), mix("claude-opus-4-1", 2, 18, 9), mix("claude-opus-4-1", 1, 10.4, 5)];
    case "s-4":
      return [...daily("claude-fable-5-1", FABLE, 0.8), ...daily("claude-sonnet-5", SONNET, 0.3), ...daily("claude-sonnet-4-6", NAMING, 0.01), ...daily("claude-haiku-5-5", HAIKU, 0.04)];
    default:
      return [];
  }
}

/** The retired ledger the mock starts with: removed threads' usage before this session. */
export function retiredFixture(): MockUsage[] {
  return [mix("claude-opus-5-5", 20, 64, 70), mix("claude-fable-5-1", 20, 21, 25), mix("claude-opus-5-5", 33, 90, 80), mix("claude-opus-5-5", 60, 45, 40), mix("claude-opus-4-8", 12, 6, 4), mix("<synthetic>", 5, 0.4, 2)];
}

/** The daemon's retire: a removed thread's buckets added into the ledger, merged by model, tier, speed and day. */
export function retire(ledger: MockUsage[], buckets: readonly MockUsage[]): void {
  for (const b of buckets) {
    const at = ledger.find((x) => x.model === b.model && (x.tier ?? "") === (b.tier ?? "") && (x.speed ?? "") === (b.speed ?? "") && x.day === b.day);
    if (!at) {
      ledger.push({ ...b });
      continue;
    }
    at.requests += b.requests;
    at.input += b.input;
    at.output += b.output;
    at.cacheRead += b.cacheRead;
    at.cacheWrite5m += b.cacheWrite5m;
    at.cacheWrite1h += b.cacheWrite1h;
  }
}

/** ThreadListSnapshot.retired_usage / ListThreadsResponse.retired_usage: removed threads' usage. */
export function retiredUsage(ledger: readonly MockUsage[]): UsageBucketInit[] {
  return usageFields(ledger).usage;
}
