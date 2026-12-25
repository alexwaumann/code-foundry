/**
 * usage.get (internal/command/commands_usage.go): the tokens used and their cost per model
 * with totals, of one thread (with its subagents) or of every thread there ever was. CLI only.
 * The buckets and their prices are the read's (mock/threadReads.ts).
 */
import { verb, type CommandEntry } from "../../command";
import { CommandError } from "../../errors";
import { readFor } from "../../readRegistry";
import type { World } from "../../world";
import type { ThreadAgent, ThreadAgentList, ThreadSummary, UsageBucket, UsageReport } from "../../../src/pagelib/operations";
import { goTable } from "./format";
import { plainResult } from "./rpc";

interface UsageRow {
  model: string;
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  tokens: number;
  costUsd: number;
  cacheSavingsUsd: number;
  unpriced: boolean;
  share: number;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** sumUsage: per model (most cost first), and the total. */
function sumUsage(buckets: readonly UsageBucket[]): { models: UsageRow[]; total: UsageRow } {
  const zero = (model: string): UsageRow =>
    ({ model, requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, tokens: 0, costUsd: 0, cacheSavingsUsd: 0, unpriced: false, share: 0 });
  const total = zero("TOTAL");
  const byModel = new Map<string, UsageRow>();
  const add = (m: UsageRow, b: UsageBucket) => {
    m.requests += b.requests;
    m.input += b.input;
    m.output += b.output;
    m.cacheRead += b.cacheRead;
    m.cacheWrite5m += b.cacheWrite5m;
    m.cacheWrite1h += b.cacheWrite1h;
    m.tokens += b.input + b.output + b.cacheRead + b.cacheWrite5m + b.cacheWrite1h;
    m.costUsd += b.costUsd;
    m.cacheSavingsUsd += b.cacheSavingsUsd;
    m.unpriced ||= b.unpriced ?? false;
  };
  for (const b of buckets) {
    const m = byModel.get(b.model) ?? zero(b.model);
    byModel.set(b.model, m);
    add(m, b);
    add(total, b);
  }
  const models = [...byModel.values()].map((m) => ({ ...m, share: !m.unpriced && total.costUsd > 0 ? m.costUsd / total.costUsd : 0 }));
  if (total.costUsd > 0) total.share = 1;
  models.sort((a, b) => b.costUsd - a.costUsd || b.tokens - a.tokens || cmp(a.model, b.model));
  return { models, total };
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

function renderUsage(heading: string, rep: UsageReport): string {
  const { models, total: t } = sumUsage(rep.buckets);
  let cost = formatUSD(t.costUsd);
  if (t.unpriced) cost += " + unpriced";
  let sb = `${heading}: ${groupInt(t.requests)} ${t.requests === 1 ? "request" : "requests"} · ${formatTokens(t.tokens)} tokens · ${cost}\n`;
  if (models.length === 0) return `${sb}No usage yet.\n`;
  const row = (m: UsageRow) => {
    let c = formatUSD(m.costUsd);
    let share = `${(m.share * 100).toFixed(0)}%`;
    if (m.unpriced && m.model !== "TOTAL") [c, share] = ["—", "—"];
    return [m.model, groupInt(m.requests), formatTokens(m.tokens), c, share];
  };
  sb += `\n${goTable([["MODEL", "REQUESTS", "TOKENS", "COST", "SHARE"], ...models.map(row), row(t)])}\n`;
  sb += `\nInput ${groupInt(t.input)} · Output ${groupInt(t.output)} · Cache read ${groupInt(t.cacheRead)} · Cache write 5m ${groupInt(t.cacheWrite5m)} · Cache write 1h ${groupInt(t.cacheWrite1h)}\n`;
  sb += `Cache savings ${formatUSD(t.cacheSavingsUsd)}\n`;
  return sb;
}

function renderAgentUsage(agents: readonly ThreadAgent[]): string {
  if (agents.length === 0) return "";
  const running = agents.filter((a) => a.state === "running").length;
  const rows = agents.map((a) => {
    const t = a.usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    return [
      a.state,
      (a.description ?? a.id) + (a.background ? " (background)" : ""),
      a.agentType ?? "—",
      a.model ?? "inherited",
      groupInt(t.requests ?? 0),
      formatTokens(t.input + t.output + t.cacheRead + t.cacheWrite),
      formatUSD(a.costUsd ?? 0) + (a.unpriced ? " + unpriced" : ""),
    ];
  });
  return `\n${String(agents.length)} ${agents.length === 1 ? "subagent" : "subagents"} (${String(running)} running), included above:\n\n${goTable([["STATUS", "SUBAGENT", "TYPE", "MODEL", "REQUESTS", "TOKENS", "COST"], ...rows])}\n`;
}

export function usageCommands(world: World): CommandEntry[] {
  return [
    verb("usage.get", {
      // CLI only: the palette has usage.open, which opens the Usage page.
      when: (ctx) => !ctx?.activeView,
      run: async (_ctx, a) => {
        const all = a.all === "true";
        if (all && a.thread) throw new CommandError("invalid", "with a thread: pass one or the other");
        const id = all ? "" : (a.thread ?? "");
        const rep = (await readFor(world, "usage.get", { ...(id ? { thread: id } : {}), ...(a.agent ? { agent: a.agent } : {}), ...(a.from ? { from: a.from } : {}), ...(a.to ? { to: a.to } : {}) })) as UsageReport;
        const days = a.from && a.to ? ` from ${a.from} to ${a.to}` : a.from ? ` since ${a.from}` : a.to ? ` until ${a.to}` : "";
        if (!id) return plainResult(renderUsage(`All threads, removed ones too${days}`, rep).trimEnd(), rep);
        const { items } = (await readFor(world, "thread.list", { thread: [id] })) as { items: ThreadSummary[] };
        const name = items.length === 1 ? items[0]?.name : "";
        const label = id + (name ? ` (${name})` : "");
        let text = renderUsage((a.agent ? `Subagent ${a.agent} of thread ${label}` : `Thread ${label}`) + days, rep);
        // What a subagent used has no days here, so only the whole thread's report lists them.
        if (!days && !a.agent) text += renderAgentUsage(((await readFor(world, "thread.agents", { thread: id })) as ThreadAgentList).items);
        return plainResult(text.trimEnd(), rep);
      },
    }),
  ];
}
