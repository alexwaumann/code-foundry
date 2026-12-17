/**
 * usage.show (internal/command/commands_usage.go): token usage and its cost per model with
 * totals, for one thread (with its agent runs) or every thread plus removed ones. CLI only.
 * The buckets and their prices are the threads' own (mock/usage.ts).
 */
import type { MessageInitShape } from "@bufbuild/protobuf";
import { AgentRunStatus, type AgentRunSchema, type UsageBucketSchema } from "../../../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { verb, type CommandEntry } from "../../command";
import { CommandError } from "../../errors";
import { retiredUsage } from "../../usage";
import type { World } from "../../world";
import { goTable } from "./format";
import { plainResult } from "./rpc";

type Bucket = MessageInitShape<typeof UsageBucketSchema>;
type Run = MessageInitShape<typeof AgentRunSchema>;

interface UsageModel {
  model: string;
  requests: number;
  input: number;
  output: number;
  cache_read: number;
  cache_write_5m: number;
  cache_write_1h: number;
  tokens: number;
  cost_usd: number;
  cache_savings_usd: number;
  unpriced?: boolean;
  share: number;
}

const n = (v: bigint | number | undefined) => Number(v ?? 0);
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** summarizeUsage: per model (most cost first), the total, and the buckets by day. */
function summarize(buckets: readonly Bucket[]) {
  const zero = (model: string): UsageModel => ({ model, requests: 0, input: 0, output: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0, tokens: 0, cost_usd: 0, cache_savings_usd: 0, share: 0 });
  const total = zero("TOTAL");
  const byModel = new Map<string, UsageModel>();
  const add = (m: UsageModel, b: Bucket) => {
    m.requests += n(b.requests);
    m.input += n(b.input);
    m.output += n(b.output);
    m.cache_read += n(b.cacheRead);
    m.cache_write_5m += n(b.cacheWrite5m);
    m.cache_write_1h += n(b.cacheWrite1h);
    m.tokens += n(b.input) + n(b.output) + n(b.cacheRead) + n(b.cacheWrite5m) + n(b.cacheWrite1h);
    m.cost_usd += b.costUsd ?? 0;
    m.cache_savings_usd += b.cacheSavingsUsd ?? 0;
    if (m.unpriced || b.unpriced) m.unpriced = true;
  };
  const days = buckets.map((b) => {
    const model = b.model ?? "";
    const m = byModel.get(model) ?? zero(model);
    byModel.set(model, m);
    add(m, b);
    add(total, b);
    return {
      day: b.day ?? "",
      model,
      ...(b.tier ? { tier: b.tier } : {}),
      ...(b.speed ? { speed: b.speed } : {}),
      requests: n(b.requests),
      input: n(b.input),
      output: n(b.output),
      cache_read: n(b.cacheRead),
      cache_write_5m: n(b.cacheWrite5m),
      cache_write_1h: n(b.cacheWrite1h),
      cost_usd: b.costUsd ?? 0,
      cache_savings_usd: b.cacheSavingsUsd ?? 0,
      ...(b.unpriced ? { unpriced: true } : {}),
    };
  });
  const models = [...byModel.values()].map((m) => ({ ...m, share: !m.unpriced && total.cost_usd > 0 ? m.cost_usd / total.cost_usd : 0 }));
  if (total.cost_usd > 0) total.share = 1;
  models.sort((a, b) => b.cost_usd - a.cost_usd || b.tokens - a.tokens || cmp(a.model, b.model));
  days.sort((a, b) => cmp(a.day, b.day) || cmp(a.model, b.model) || cmp(a.tier ?? "", b.tier ?? "") || cmp(a.speed ?? "", b.speed ?? ""));
  return { models, total, buckets: days };
}

const trimZero = (s: string) => s.replace(/\.0$/, "");

function formatTokens(v: number): string {
  if (v < 1_000) return String(v);
  if (v < 1_000_000) return `${trimZero((v / 1e3).toFixed(1))}K`;
  if (v < 1_000_000_000) return `${trimZero((v / 1e6).toFixed(1))}M`;
  return `${trimZero((v / 1e9).toFixed(2))}B`;
}

const formatUSD = (v: number) => (v > 0 && v < 0.01 ? `$${v.toFixed(4)}` : `$${v.toFixed(2)}`);
const groupInt = (v: number) => (v < 0 ? "-" : "") + String(Math.abs(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

function renderUsage(heading: string, rep: ReturnType<typeof summarize>): string {
  const t = rep.total;
  let cost = formatUSD(t.cost_usd);
  if (t.unpriced) cost += " + unpriced";
  let sb = `${heading}: ${groupInt(t.requests)} ${t.requests === 1 ? "request" : "requests"} · ${formatTokens(t.tokens)} tokens · ${cost}\n`;
  if (rep.models.length === 0) return `${sb}No usage yet.\n`;
  const row = (m: UsageModel) => {
    let c = formatUSD(m.cost_usd);
    let share = `${(m.share * 100).toFixed(0)}%`;
    if (m.unpriced && m.model !== "TOTAL") [c, share] = ["—", "—"];
    return [m.model, groupInt(m.requests), formatTokens(m.tokens), c, share];
  };
  sb += `\n${goTable([["MODEL", "REQUESTS", "TOKENS", "COST", "SHARE"], ...rep.models.map(row), row(t)])}\n`;
  sb += `\nInput ${groupInt(t.input)} · Output ${groupInt(t.output)} · Cache read ${groupInt(t.cache_read)} · Cache write 5m ${groupInt(t.cache_write_5m)} · Cache write 1h ${groupInt(t.cache_write_1h)}\n`;
  sb += `Cache savings ${formatUSD(t.cache_savings_usd)}\n`;
  return sb;
}

function usageRuns(runs: readonly Run[]) {
  return runs.map((r) => {
    const t = summarize(r.usage ?? []).total;
    return {
      id: r.id ?? "",
      description: r.description ?? "",
      agent_type: r.agentType ?? "",
      model: r.model ?? "",
      ...(r.background ? { background: true } : {}),
      status: r.status === AgentRunStatus.OPEN ? "open" : "closed",
      spawn_depth: r.spawnDepth ?? 0,
      requests: t.requests,
      tokens: t.tokens,
      cost_usd: r.costUsd ?? 0,
      ...(r.unpriced ? { unpriced: true } : {}),
    };
  });
}

function renderRuns(runs: ReturnType<typeof usageRuns>): string {
  if (runs.length === 0) return "";
  const open = runs.filter((r) => r.status === "open").length;
  const rows = runs.map((r) => [
    r.status,
    (r.description || r.id) + (r.background ? " (background)" : ""),
    r.agent_type || "—",
    r.model || "inherited",
    groupInt(r.requests),
    formatTokens(r.tokens),
    formatUSD(r.cost_usd) + (r.unpriced ? " + unpriced" : ""),
  ]);
  return `\n${String(runs.length)} agent ${runs.length === 1 ? "run" : "runs"} (${String(open)} open), included above:\n\n${goTable([["STATUS", "RUN", "TYPE", "MODEL", "REQUESTS", "TOKENS", "COST"], ...rows])}\n`;
}

/** UsageReport's names: the summary's snake_case fields in camelCase (cache_write_5m is cacheWrite5m). */
function camel(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(camel);
  if (!v || typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase()), camel(x)]));
}

export function usageCommands(world: World): CommandEntry[] {
  return [
    verb("usage.show", {
      // CLI only: the palette has view.usage, which opens the Usage page.
      when: (ctx) => !ctx?.activeView,
      run: (_ctx, a) => {
        const all = a.all === "true";
        if (all && a.thread) throw new CommandError("invalid", "with --thread: pass one or the other");
        const id = a.thread ?? "";
        if (id && !all) {
          const s = world.threadMsg(world.thread(id));
          const rep = summarize(s.usage ?? []);
          const runs = usageRuns(s.agentRuns ?? []);
          const out = camel({ threadId: s.id, threads: 1, retired: false, models: rep.models, total: rep.total, buckets: rep.buckets, agentRuns: runs });
          const heading = `Thread ${s.id ?? ""}${s.name ? ` (${s.name})` : ""}`;
          return plainResult((renderUsage(heading, rep) + renderRuns(runs)).trimEnd(), out);
        }
        const threads = [...world.threads.values()].map((t) => world.threadMsg(t));
        const retired = retiredUsage(world.retired);
        const rep = summarize([...threads.flatMap((t) => t.usage ?? []), ...retired]);
        const out = camel({ threads: threads.length, retired: retired.length > 0, models: rep.models, total: rep.total, buckets: rep.buckets, agentRuns: [] });
        const heading = `All threads (${String(threads.length)}${retired.length > 0 ? " + removed" : ""})`;
        return plainResult(renderUsage(heading, rep).trimEnd(), out);
      },
    }),
  ];
}
