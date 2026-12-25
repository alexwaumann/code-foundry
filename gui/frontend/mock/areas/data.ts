/**
 * The reads, for a caller without a page: a command of each one's name (internal/command
 * commands_reads.go, data_request.go), and command.list, which names them all
 * (commands_command_list.go).
 */
import type { UiContext } from "../../src/gen/codefoundry/v1/command_pb";
import type { CommandKind } from "../../src/pagelib/operations";
import { pageOperations } from "../../src/api/pageOperations";
import { verb, type CommandEntry } from "../command";
import { formatCatalog, formatCommand, formatMenu } from "../commandList";
import { askerOf } from "../emberChatKept";
import { DATA, daemonCommand, type DataResource } from "../gen";
import { callerThread, callSignal, givenArg, goQuote, type CallContext } from "../invoke";
import { READ_ACTION } from "../requests";
import { threadRefusal } from "../pageOwnReads";
import { nowCalled, pageReadFailed, pageReadRefused } from "../pageReadFailed";
import { pageResource, type PageCaller } from "../pageResources";
import type { World } from "../world";
import type { AreaCommands } from "./area";

/** Operation.CheckCaller: why this is no read, if it is none. */
function refusal(resource: string): string | undefined {
  if (!pageOperations.has(resource)) return `there is no resource ${goQuote(resource)}${nowCalled(resource)}`;
  return DATA.refused[resource];
}

interface Asked { resource: string; argsJson: string; select: string[]; threadId: string; ctx: UiContext | undefined }

/** A query as a page could ask it, and who asks: a thread that a resource takes is the caller's when the arguments name none. */
function asked(world: World, { resource, argsJson, select, threadId, ctx }: Asked) {
  const why = refusal(resource);
  if (why) throw pageReadRefused(why);
  const kept = threadRefusal(world, resource, threadId);
  if (kept) throw pageReadFailed(kept, "invalid");
  const caller: PageCaller = { path: "", view: "", check: () => {}, thread: threadId, by: askerOf(ctx) };
  let args: unknown;
  try { args = JSON.parse(argsJson || "{}"); } catch { /* refused as it is */ }
  if (!args || typeof args !== "object" || Array.isArray(args)) return { caller, query: { resource, argsJson, select } };
  const given = { ...args } as Record<string, unknown>;
  // Only the thread of pageapi.Thread: the caller's own, which no page names.
  if (typeof given.thread === "string" && pageOperations.get(resource)?.args.thread?.thread) {
    // No page names it, so the arguments of a page have none.
    caller.thread = given.thread || threadId;
    delete given.thread;
  }
  return { caller, query: { resource, argsJson: JSON.stringify(given), select } };
}

/**
 * Manager.PrefetchData (PluginService.PrefetchResource): the window reads ahead for the page of a
 * tab it is about to open, as the user, in that tab's thread. The mock keeps nothing: it checks
 * what the daemon checks, and its reads take no time.
 */
export async function prefetchForTab(world: World, { resource, argsJson, threadId }: { resource: string; argsJson: string; threadId: string }, signal: AbortSignal): Promise<void> {
  const { caller, query } = asked(world, { resource, argsJson, select: [], threadId, ctx: undefined });
  await pageResource(world, caller, { ...query, prefetch: true }, signal);
}

/** kebab (commands_reads.go): a read's argument as its command's flag, filesOnly as files-only. */
const flagOf = (arg: string) => arg.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** readArgs (same_read.go): what the command was given, as its read's arguments. */
function readArgsOf(r: DataResource, ctx: UiContext | undefined, given: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const { name, type } of r.args) {
    const flag = flagOf(name), v = given[flag];
    if (v === undefined) continue;
    if (type === "bool") {
      if (givenArg(ctx, flag) || v === "true") out[name] = v === "true";
    } else if (type === "number") out[name] = Number(v);
    else if (type.startsWith("list of")) {
      // An empty one is left out: a read takes no null for a list.
      const list = v.split(/[,\n]/).map((p) => p.trim()).filter(Boolean);
      if (list.length > 0) out[name] = list;
    } else if (type.startsWith("{")) out[name] = JSON.parse(v) as unknown;
    else out[name] = v;
  }
  return out;
}

/** readOnce (same_read.go): the read of the command's name, with what the command was given, as its caller reads it. */
async function readOnce(world: World, r: DataResource, ctx: UiContext | undefined, a: Record<string, string>): Promise<string> {
  // readAs: who asks is the caller's thread, unless the user does.
  const thread = (ctx as Partial<CallContext> | undefined)?.fromUser === false ? callerThread(ctx) : "";
  const { caller, query } = asked(world, { resource: r.name, argsJson: JSON.stringify(readArgsOf(r, ctx, a)), select: [], threadId: thread, ctx });
  return pageResource(world, caller, query, callSignal(ctx) ?? new AbortController().signal);
}

export const commands: AreaCommands = (world) => [
  verb("command.list", {
    // RegisterCommandList: it prints the read of its name.
    run: async (ctx, a) => {
      const read = DATA.resources.find((r) => r.name === "command.list");
      if (!read) throw new Error("command.list is no read");
      const resultJson = await readOnce(world, read, ctx, a);
      const { items } = JSON.parse(resultJson) as { items: Parameters<typeof formatCatalog>[0] };
      const one = a.command && items.length === 1 ? items[0] : undefined;
      const message = a.menu ? formatMenu(items) : one ? formatCommand(one) : formatCatalog(items, (a.kind ?? "") as CommandKind | "");
      return { message, resultJson };
    },
  }),
];

/**
 * RegisterReads (commands_reads.go): a command for each public read that has none of its name, whose
 * --json is the read. Its text is the read too, where the daemon writes some of them out in words.
 */
export function readCommands(world: World, has: (name: string) => boolean): CommandEntry[] {
  return DATA.resources.filter((r) => !has(r.name) && daemonCommand(r.name)).map((r) => verb(r.name, {
    // terminalTextAsk: the question of a read of terminal.text.
    ...(r.name === READ_ACTION ? { asks: (ctx: CallContext, a: Record<string, string>) => world.requests.readAsk(ctx, { resource: r.name, args: JSON.stringify({ terminal: a.terminal ?? "" }) }) } : {}),
    run: async (ctx, a) => {
      const resultJson = await readOnce(world, r, ctx, a);
      return { message: JSON.stringify(JSON.parse(resultJson), null, 2), resultJson };
    },
  }));
}
