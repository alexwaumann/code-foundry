/**
 * A thread's MCP servers (internal/store/thread/mcp.go, internal/command/commands_mcp.go):
 * McpStatus and McpReconnect with the store's refusals, thread.mcp's FormatMcpStatus table,
 * thread.mcp-reconnect's words, and view.open.mcp (with its old name view.panel.mcp).
 * The servers and the reconnect's outcome are mock/mcp.ts's fixtures.
 */
import { timestampDate, type Timestamp } from "@bufbuild/protobuf/wkt";
import { ThreadState } from "../../../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { McpCheckTrigger, McpReconnectResponseSchema, McpServerStatus, McpStatusResponseSchema } from "../../../src/gen/codefoundry/v1/thread_pb";
import { verb, type CommandEntry } from "../../command";
import { CommandError } from "../../errors";
import { reconnectMcp, refreshMcp, type McpStatusInit } from "../../mcp";
import type { World } from "../../world";
import { goTable } from "./format";
import { result } from "./rpc";

const hasThread = (ctx: { activeThreadId?: string } | undefined) => Boolean(ctx?.activeThreadId);

const WORDS: Partial<Record<McpServerStatus, string>> = {
  [McpServerStatus.CONNECTED]: "connected",
  [McpServerStatus.FAILED]: "failed",
  [McpServerStatus.NEEDS_AUTH]: "needs login",
  [McpServerStatus.PENDING]: "connecting",
  [McpServerStatus.DISABLED]: "disabled",
};
const word = (s: McpServerStatus | undefined) => WORDS[s ?? McpServerStatus.UNSPECIFIED] ?? "unknown";
const dash = (s: string | undefined) => s || "-";

function firstLine(s: string | undefined): string {
  const line = (s ?? "").trim().split("\n")[0] ?? "";
  const r = Array.from(line);
  return r.length > 100 ? `${r.slice(0, 100).join("")}…` : line;
}

function ago(ms: number): string {
  if (ms < 5000) return "just now";
  if (ms < 60_000) return `${String(Math.floor(ms / 1000))}s ago`;
  if (ms < 3_600_000) return `${String(Math.floor(ms / 60_000))} min ago`;
  return `${String(Math.floor(ms / 3_600_000))} h ago`;
}

function checkedLine(st: McpStatusInit, now: number): string {
  let line = "checked";
  if (st.checkedAt) line += ` ${ago(now - timestampDate(st.checkedAt as Timestamp).getTime())}`;
  if (st.trigger === McpCheckTrigger.TURN_START) line += ", at the start of the last turn";
  else if (st.trigger === McpCheckTrigger.RECONNECT) line += `, after reconnecting ${st.server ?? ""}`;
  return line;
}

/** FormatMcpStatus. */
export function formatMcpStatus(st: McpStatusInit | undefined, full: boolean, now = Date.now()): string {
  if (!st) return "no MCP status yet: Claude has not reported this thread's MCP servers";
  const servers = st.servers ?? [];
  if (servers.length === 0) return `no MCP servers (${checkedLine(st, now)})`;
  const connected = servers.filter((s) => s.status === McpServerStatus.CONNECTED).length;
  const rows = [["SERVER", "STATUS", "SCOPE", "TRANSPORT", "VERSION", "TOOLS"]];
  for (const s of servers) rows.push([s.name ?? "", word(s.status), dash(s.scope), dash(s.transport), dash(s.version), s.status === McpServerStatus.CONNECTED ? String(s.tools?.length ?? 0) : "-"]);
  let out = `MCP servers: ${String(connected)} of ${String(servers.length)} connected (${checkedLine(st, now)})\n${goTable(rows)}\n`;
  for (const s of servers) {
    const lines: string[] = [];
    if (s.error) lines.push(`  error: ${s.error}`);
    if (s.status === McpServerStatus.NEEDS_AUTH) lines.push(`  needs login: run claude in a shell and log in with /mcp, then thread mcp-reconnect --server '${s.name ?? ""}'`);
    if (full && (s.tools?.length ?? 0) > 0) {
      const hints = (t: NonNullable<typeof s.tools>[number]) => [t.readOnly ? "read-only" : "writes", ...(t.destructive ? ["destructive"] : []), ...(t.openWorld ? ["open-world"] : [])].join(", ");
      lines.push(...goTable((s.tools ?? []).map((t) => [`  ${t.name ?? ""}`, hints(t), firstLine(t.description)])).split("\n"));
    }
    if (lines.length > 0) out += `\n${s.name ?? ""}\n${lines.join("\n")}\n`;
  }
  return out.trimEnd();
}

/** Manager.McpStatus: the last check; a running thread never checked, or a refresh, asks Claude now. */
export function mcpStatus(world: World, id: string, refresh: boolean): McpStatusInit | undefined {
  const s = world.thread(id);
  world.refuseTranscriptMissing(id);
  if (!refresh) {
    const cur = world.logs.mcpOf(id);
    if (cur) return cur;
    if (s.state !== ThreadState.CONNECTED && s.state !== ThreadState.STARTING) return undefined;
  }
  return refreshMcp(world.logs, id);
}

/** Manager.McpReconnect's refusals, then mock/mcp.ts's reconnect. */
export function mcpReconnect(world: World, id: string, server: string): ReturnType<typeof reconnectMcp> {
  if (!server.trim()) throw new CommandError("invalid", "invalid argument: a server name is required");
  world.thread(id);
  world.refuseTranscriptMissing(id);
  return reconnectMcp(world.logs, id, server);
}

export function mcpCommands(world: World): CommandEntry[] {
  const open = (name: string) =>
    verb(name, {
      when: hasThread,
      run: (ctx, a) => {
        const t = a.thread ?? "";
        if (!t) throw new CommandError("invalid", "needs a thread whose tab to open (--thread, or run it inside a thread)");
        world.thread(t);
        // wantsFocus: --focus when given, else the user's call (the app) takes the focus.
        const focus = a.focus === undefined ? Boolean(ctx?.activeView) : a.focus === "true";
        world.placeItemTab({ op: "open_surface", tab: { id: "", kind: "mcp", thread: t, params: {} }, focus, ...(a.pane ? { pane: a.pane } : {}) }, !focus);
        return ctx?.activeView ? "" : `opened the MCP tab for thread ${t}`;
      },
    });
  return [
    verb("thread.mcp", {
      when: hasThread,
      run: (_ctx, a) => {
        const id = a.id ?? "";
        const refresh = a.refresh === "true";
        world.logs.calls.push(`mcp ${id}${refresh ? " refresh" : ""}`);
        const st = mcpStatus(world, id, refresh);
        return result(formatMcpStatus(st, a.full === "true"), McpStatusResponseSchema, st ? { status: st } : {});
      },
    }),
    verb("thread.mcp-reconnect", {
      when: hasThread,
      run: async (_ctx, a) => {
        const id = a.id ?? "";
        const server = a.server ?? "";
        world.logs.calls.push(`mcp-reconnect ${id} ${server}`);
        const res = await mcpReconnect(world, id, server);
        const s = res.status.servers?.find((x) => x.name === server);
        const status = s ? word(s.status) : "not listed any more";
        const message = res.error ? `reconnect ${server} failed: ${res.error} (${status})` : `reconnected ${server}: ${status}`;
        return result(message, McpReconnectResponseSchema, res);
      },
    }),
    open("view.open.mcp"),
    open("view.panel.mcp"),
  ];
}
