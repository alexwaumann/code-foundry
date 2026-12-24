/**
 * thread.agents and thread.agent.open (internal/command/commands_agents.go,
 * commands_agents_view.go): the FormatAgents table of the read thread.agents with its JSON, and the
 * subagent view's intent with EmitResult JSON (its message only from the CLI).
 */
import { Code, ConnectError } from "@connectrpc/connect";
import type { ThreadAgent, ThreadAgentList } from "../../../src/pagelib/operations";
import type { AgentRunInit } from "../../agents";
import { verb, type CommandEntry } from "../../command";
import type { World } from "../../world";
import { goTable } from "./format";
import { readFor } from "../../readRegistry";
import { trimSpace } from "../../goStrings";
import { keepChat } from "../../emberChatKept";

const hasThread = (ctx: { activeThreadId?: string } | undefined) => Boolean(ctx?.activeThreadId);

const dash = (s: string | undefined) => s || "-";

function firstLine(s: string | undefined): string {
  const line = trimSpace(s ?? "").split("\n")[0] ?? "";
  const r = Array.from(line);
  return r.length > 100 ? `${r.slice(0, 100).join("")}…` : line;
}

const label = (r: ThreadAgent) => r.description || dash(r.agentType);

function name(r: ThreadAgent): string {
  const d = r.spawnDepth;
  return d > 1 ? `${"  ".repeat(d - 2)}↳ ${label(r)}` : label(r);
}

function model(r: ThreadAgent): string {
  const m = r.model || "inherit";
  return r.effort ? `${m} ${r.effort}` : m;
}

const at = (t: string | undefined) => (t ? Date.parse(t) : undefined);

function elapsed(r: ThreadAgent, now: number): number {
  const from = at(r.resumedAt) ?? at(r.startedAt);
  if (r.state === "running" && from !== undefined) return Math.max(now - from, 0);
  if ((r.durationMs ?? 0) > 0) return r.durationMs ?? 0;
  const end = at(r.endedAt);
  if (from !== undefined && end !== undefined) return Math.max(end - from, 0);
  return 0;
}

function shortDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (ms <= 0) return "-";
  if (s < 60) return `${String(s)}s`;
  if (s < 3600) return `${String(Math.floor(s / 60))}m ${String(s % 60).padStart(2, "0")}s`;
  return `${String(Math.floor(s / 3600))}h ${String(Math.floor(s / 60) % 60).padStart(2, "0")}m`;
}

function shortTokens(n: number): string {
  if (n <= 0) return "-";
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

/** FormatAgents: the runs as thread.agents reads them. */
export function formatAgents(runs: readonly ThreadAgent[], now = Date.now()): string {
  if (runs.length === 0) return "no subagent runs in this thread";
  const running = runs.filter((r) => r.state === "running");
  const background = running.filter((r) => r.background && r.spawnDepth <= 1).length;
  const head = `Agents: ${String(running.length)} running (${String(background)} in the background) · ${String(runs.length)} this thread`;
  const rows = [["NAME", "TYPE", "MODEL", "MODE", "STATUS", "ELAPSED", "TOOLS", "TOKENS"]];
  for (const r of runs) {
    const tools = r.toolUses ?? 0;
    rows.push([name(r), dash(r.agentType), model(r), r.background ? "background" : "foreground", dash(r.state), shortDuration(elapsed(r, now)), tools > 0 ? String(tools) : "-", shortTokens(r.contextTokens ?? 0)]);
  }
  const lines: string[] = [];
  for (const r of runs) {
    let what: string;
    if (r.state === "running") {
      what = firstLine(r.activity);
      if (r.lastTool) what = trimSpace(`${what} (${r.lastTool})`);
    } else if (r.state === "failed") what = `error: ${firstLine(r.error)}`;
    else what = firstLine(r.summary);
    if (what) lines.push(`${label(r)}: ${what}`);
  }
  return `${head}\n${goTable(rows)}${lines.length > 0 ? `\n\n${lines.join("\n")}` : ""}`.trimEnd();
}

/** findAgentRun: by id, else the one run whose id starts with ref; only a thread's own runs open. */
function findAgentRun(runs: readonly AgentRunInit[], threadId: string, ref: string): AgentRunInit {
  const exact = runs.find((r) => r.id === ref);
  const match = exact ? [exact] : runs.filter((r) => (r.id ?? "").startsWith(ref));
  if (match.length === 0) throw new ConnectError(`thread ${threadId} has no agent run ${JSON.stringify(ref)} (see thread agents --json)`, Code.NotFound);
  if (match.length > 1) throw new ConnectError(`agent run ${JSON.stringify(ref)} is ambiguous in thread ${threadId}: ${String(match.length)} runs start with it`, Code.InvalidArgument);
  const [run] = match;
  if (!run) throw new ConnectError(`thread ${threadId} has no agent run ${JSON.stringify(ref)} (see thread agents --json)`, Code.NotFound);
  if ((run.spawnDepth ?? 0) > 1) throw new ConnectError(`agent run ${run.id ?? ""} was spawned by another agent: only a thread's own runs open`, Code.FailedPrecondition);
  return run;
}

export function agentCommands(world: World): CommandEntry[] {
  return [
    verb("thread.agents", {
      when: hasThread,
      run: async (ctx, a) => {
        const id = a.id ?? "";
        world.logs.calls.push(`agents ${id}`);
        world.thread(id);
        keepChat(world, ctx, id);
        // One read, which the text shows and the JSON is.
        const list = (await readFor(world, "thread.agents", { id })) as ThreadAgentList;
        return { message: formatAgents(list.items), resultJson: JSON.stringify(list) };
      },
    }),
    verb("thread.agent.open", {
      when: hasThread,
      run: (ctx, a) => {
        const id = a.id ?? "";
        world.logs.calls.push(`agent open ${id} ${a.run ?? ""}`);
        world.thread(id);
        const run = findAgentRun(world.logs.agentsOf(id), id, a.run ?? "");
        return world.emitTo({ intent: { case: "showAgentRun", value: { threadId: id, runId: run.id ?? "" } } }).cliResult(ctx);
      },
    }),
    verb("thread.agent.up", {
      // inSubagentView: the GUI shows a subagent run, or the CLI, which asks every window to go back up.
      when: (ctx) => ctx?.activeView === "thread.agent" || !ctx?.activeView,
      run: (ctx) => world.emitTo({ intent: { case: "showView", value: { name: "agent.up" } } }).cliResult(ctx),
    }),
  ];
}
