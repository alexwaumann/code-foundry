/**
 * The resources that pages read, for a caller without a page: data.list, data.read, data.watch
 * and DataService (internal/command commands_data.go, internal/store/plugin data.go).
 */
import type { UiContext } from "../../src/gen/codefoundry/v1/command_pb";
import type { DataService } from "../../src/gen/codefoundry/v1/data_pb";
import { pageOperations } from "../../src/api/pageOperations";
import { verb, type CommandEntry } from "../command";
import { askerOf } from "../emberChatKept";
import { CommandError } from "../errors";
import { DATA, daemonCommand, type DataResource } from "../gen";
import { callerThread, callSignal, givenArg, goQuote, type CallContext } from "../invoke";
import { READ_ACTION } from "../requests";
import { threadRefusal } from "../pageOwnReads";
import { nowCalled, pageReadFailed, pageReadRefused } from "../pageReadFailed";
import { pageResource, watchPageResource, type PageCaller } from "../pageResources";
import type { World } from "../world";
import type { AreaCommands, AreaService } from "./area";

/** Operation.CheckCaller: why this is no resource to read, or to watch, if it is none. */
function refusal(resource: string, watch: boolean): string | undefined {
  if (!pageOperations.has(resource)) return `there is no resource ${goQuote(resource)}${nowCalled(resource)}`;
  return DATA.refused[resource] ?? (watch ? DATA.unwatched[resource] : undefined);
}

interface Asked { resource: string; argsJson: string; select: string[]; threadId: string; ctx: UiContext | undefined }

/** A query as a page could ask it, and who asks: a thread that a resource takes is the caller's when the arguments name none. */
function asked(world: World, { resource, argsJson, select, threadId, ctx }: Asked, watch: boolean) {
  const why = refusal(resource, watch);
  if (why) throw pageReadRefused(why);
  const kept = threadRefusal(world, resource, threadId);
  if (kept) throw pageReadFailed(kept, "invalid");
  const caller: PageCaller = { path: "", view: "", check: () => {}, thread: threadId, by: askerOf(ctx) };
  let args: unknown;
  try { args = JSON.parse(argsJson || "{}"); } catch { /* refused as it is */ }
  if (!args || typeof args !== "object" || Array.isArray(args)) return { caller, query: { resource, argsJson, select } };
  const given = { ...args } as Record<string, unknown>;
  if (typeof given.thread === "string" && DATA.resources.some((r) => r.name === resource && r.args.some((a) => a.name === "thread"))) {
    // No page names it, so the arguments of a page have none.
    caller.thread = given.thread || threadId;
    delete given.thread;
  }
  return { caller, query: { resource, argsJson: JSON.stringify(given), select } };
}

/** command.SelectPaths. */
const selectPaths = (v = "") => v.split(/[,\n]/).map((p) => p.trim()).filter(Boolean);

const pathLines = (r?: DataResource) => (r?.paths ?? []).map((p) => "  " + p);

/** data.list's text: a line for each resource, or all about one, and with --paths the fields. */
function listText(resource: string, paths: boolean): string {
  const text = resource ? DATA.texts[resource] ?? "" : DATA.text;
  if (!paths) return text;
  if (resource) return [text, "fields:", ...pathLines(DATA.resources.find((r) => r.name === resource))].join("\n");
  const [head, ...rows] = text.split("\n");
  return [head, ...rows.flatMap((row, i) => [row, ...pathLines(DATA.resources[i])])].join("\n");
}

export const commands: AreaCommands = (world) => [
  verb("data.list", {
    run: (_ctx, { resource = "", paths }) => {
      const withPaths = paths === "true";
      const why = resource && refusal(resource, false);
      if (why) throw new CommandError("invalid", why);
      const all = DATA.resources.filter((r) => !resource || r.name === resource);
      return Promise.resolve({
        message: listText(resource, withPaths),
        resultJson: JSON.stringify({ items: withPaths ? all : all.map((r) => ({ ...r, paths: [] })) }),
      });
    },
  }),
  verb("data.read", {
    asks: (ctx, a) => world.requests.readAsk(ctx, a),
    run: async (ctx, a) => {
      const { caller, query } = asked(world, { resource: a.resource ?? "", argsJson: a.args ?? "", select: selectPaths(a.select), threadId: ctx?.activeThreadId ?? "", ctx }, false);
      const resultJson = await pageResource(world, caller, query, new AbortController().signal);
      return { message: JSON.stringify(JSON.parse(resultJson), null, 2), resultJson };
    },
  }),
  verb("data.watch", {
    run: () => { throw new CommandError("unavailable", "data.watch prints in the CLI; a page and a plugin's backend have a watch of their own", true); },
  }),
];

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

/**
 * RegisterReads (commands_reads.go): a command for each public read that has none of its name, whose
 * --json is the read. Its text is the read too, where the daemon writes some of them out in words.
 */
export function readCommands(world: World, has: (name: string) => boolean): CommandEntry[] {
  return DATA.resources.filter((r) => !has(r.name) && daemonCommand(r.name)).map((r) => verb(r.name, {
    // terminalTextAsk: the question of data.read's of terminal.text.
    ...(r.name === READ_ACTION ? { asks: (ctx: CallContext, a: Record<string, string>) => world.requests.readAsk(ctx, { resource: r.name, args: JSON.stringify({ terminal: a.terminal ?? "" }) }) } : {}),
    run: async (ctx, a) => {
      // readAs: who asks is the caller's thread, unless the user does.
      const thread = (ctx as Partial<CallContext> | undefined)?.fromUser === false ? callerThread(ctx) : "";
      const { caller, query } = asked(world, { resource: r.name, argsJson: JSON.stringify(readArgsOf(r, ctx, a)), select: [], threadId: thread, ctx }, false);
      const resultJson = await pageResource(world, caller, query, callSignal(ctx) ?? new AbortController().signal);
      return { message: JSON.stringify(JSON.parse(resultJson), null, 2), resultJson };
    },
  }));
}

export const dataService: AreaService<typeof DataService> = (world) => ({
  watch: async function* (req, ctx) {
    const { caller, query } = asked(world, { ...req, ctx: undefined }, true); // the user's own CLI
    yield { heartbeat: {} };
    yield* watchPageResource(world, caller, query, ctx.signal);
  },
});
