/**
 * The read-only conversation verbs: thread.read (internal/command/commands_thread_read.go) and
 * thread.search (commands_thread_search.go), with --role user the prompts the user sent, over the
 * mock's ListItems, ListPrompts and Search, with the daemon's texts and JSON.
 */
import { createHash } from "node:crypto";
import { create } from "@bufbuild/protobuf";
import { timestampDate, type Timestamp } from "@bufbuild/protobuf/wkt";
import { ListPromptsRequestSchema, PromptScope } from "../../../src/gen/codefoundry/v1/thread_prompts_pb";
import { ListThreadItemsRequestSchema } from "../../../src/gen/codefoundry/v1/thread_pb";
import { SearchInclude, SearchSpeaker, SearchThreadsRequestSchema } from "../../../src/gen/codefoundry/v1/thread_search_pb";
import { verb, type CommandEntry } from "../../command";
import { askerOf, dropChat, keepChat, keptFromChat } from "../../emberChatKept";
import { CommandError } from "../../errors";
import { listPrompts } from "../../prompts";
import { listItems, searchThreads } from "../../search";
import type { World } from "../../world";
import { formatThreadItems, goTable, plural, type ItemInit } from "./format";
import { orRemoved, plainResult } from "./rpc";
import { readFor } from "../../readRegistry";
import { ITEM_KINDS, transcriptItem } from "../../publicRecords";
import { goQuote, type CallContext } from "../../invoke";
import type { UiContext } from "../../../src/gen/codefoundry/v1/command_pb";
import { pluginOwner } from "../threadLifecycle";
import { fields, trimSpace } from "../../goStrings";

/** Args.Given: the caller passed the arg, not its default. */
const givenArg = (ctx: UiContext | undefined, name: string) => (ctx as CallContext | undefined)?.given?.has(name) ?? false;

const hasThread = (ctx: { activeThreadId?: string } | undefined) => Boolean(ctx?.activeThreadId);

const INCLUDES: [string, SearchInclude][] = [["children", SearchInclude.CHILDREN], ["subagents", SearchInclude.SUBAGENTS], ["owned", SearchInclude.OWNED]];
const SPEAKERS: Partial<Record<SearchSpeaker, string>> = { [SearchSpeaker.USER]: "you", [SearchSpeaker.ASSISTANT]: "claude", [SearchSpeaker.QUESTION]: "question" };

const splitList = (v: string | undefined) => (v ?? "").split(/[,\n]/).map((p) => trimSpace(p)).filter(Boolean);
const oneLineText = (s: string) => fields(s).join(" ");

function truncateRunes(s: string, max: number): string {
  const r = Array.from(s);
  return r.length <= max ? s : `${trimSpace(r.slice(0, max - 1).join(""))}…`;
}

function intArg(a: Record<string, string>, name: string, def: number): number {
  const v = a[name];
  return v === undefined || v === "" ? def : Number(v);
}

/** command.age: "now", "12s", "5m", "3h", "4d"; "-" for none. */
function age(t: unknown, now = Date.now()): string {
  if (!t) return "-";
  const at = timestampDate(t as Timestamp).getTime();
  if (at <= 0) return "-";
  const d = now - at;
  if (d < 1000) return "now";
  if (d < 60_000) return `${String(Math.floor(d / 1000))}s`;
  if (d < 3_600_000) return `${String(Math.floor(d / 60_000))}m`;
  if (d < 48 * 3_600_000) return `${String(Math.floor(d / 3_600_000))}h`;
  return `${String(Math.floor(d / 86_400_000))}d`;
}


export function readCommands(world: World): CommandEntry[] {
  /** thread.search --role user: the prompts the user sent, in one thread, the projects' threads (none: those without a project) or all of them (searchPrompts). */
  const searchPrompts = async (ctx: Parameters<typeof askerOf>[0], a: Record<string, string>) => {
    for (const name of ["children", "subagents", "plugin", "all", "per-thread"]) {
      if (givenArg(ctx, name)) throw new CommandError("invalid", `--role user lists your own prompts: ${name} does not go with it`);
    }
    const full = a.full === "true", noProject = a["no-project"] === "true";
    const limit = intArg(a, "limit", 50), most = full ? 50 : 200;
    if (limit < 1 || limit > most) throw new CommandError("invalid", `with ${full ? "--full" : "--role user"}, limit must be 1 to ${String(most)}, not ${String(limit)}`);
    const projects = splitList(a.projects);
    if (noProject && projects.length > 0) throw new CommandError("invalid", "--no-project is the threads without one: not with --projects");
    const thread = trimSpace(a.thread ?? ""), query = trimSpace(a.query ?? "");
    let scope = PromptScope.ALL;
    if (projects.length > 0 || noProject) scope = PromptScope.PROJECT;
    else if (thread) scope = PromptScope.THREAD;
    const req = create(ListPromptsRequestSchema, { scope, threadId: thread, projectIds: projects, query, limit: limit + 1 });
    const chat = keptFromChat(world, askerOf(ctx));
    const prompts = (listPrompts(world, req).prompts ?? []).filter((p) => !chat || p.threadId !== chat).slice(0, limit);
    const now = Date.now();
    const msg =
      prompts.length === 0
        ? "no prompts"
        : goTable(prompts.map((p) => [age(p.sentAt, now), p.threadId ?? "", p.threadName || "(unnamed)", truncateRunes(oneLineText(p.text ?? ""), 100)]));
    const args = { role: "user", query, limit, ...(projects.length > 0 ? { projects } : {}), ...(thread ? { thread } : {}), ...(noProject ? { noProject } : {}), ...(full ? { full } : {}) };
    return plainResult(msg, dropChat(world, askerOf(ctx), "thread.search", await readFor(world, "thread.search", args)));
  };
  return [
    verb("thread.read", {
      when: hasThread,
      run: (ctx, a) =>
        orRemoved(() => {
          const last = intArg(a, "limit", 20);
          if (last < 0) throw new CommandError("invalid", `limit must be 0 (all) or more, not ${String(last)}`);
          const id = a.thread ?? "";
          const since = a.after ?? "", before = a.before ?? "", item = a.item ?? "";
          if (since && before) throw new CommandError("invalid", "give before or after, not both");
          if (item && (since || before)) throw new CommandError("invalid", "item is one item: give it without before or after");
          const kinds = splitList(a.kinds);
          for (const k of kinds) if (!ITEM_KINDS.includes(k)) throw new CommandError("invalid", `${goQuote(k)} is no kind of item: one of ${ITEM_KINDS.join(", ")}`);
          world.thread(id);
          keepChat(world, ctx, id);
          const res = listItems(world, create(ListThreadItemsRequestSchema, { threadId: id, query: { last, since, before, item, agent: a.agent ?? "", kinds } }));
          const page = (res as { page?: { items: ItemInit[]; nextSince: string; more: boolean; before: string } }).page ?? { items: [], nextSince: since, more: false, before: "" };
          const mark = page.nextSince, after = !page.more || !page.items.length ? "" : mark === since ? page.items.at(-1)?.id ?? "" : mark;
          // One item is whole.
          const full = a.full === "true" || item !== "";
          let msg = formatThreadItems(id, page.items, full);
          if (page.items.length === 0 && since !== "") msg = `(nothing after ${since} yet)`;
          else if (page.items.length === 0 && before) msg = `(nothing before ${before})`;
          if (page.before && !since) msg = `(earlier: --before ${page.before})\n${msg}`;
          if (after && !before) msg += `\n(more: --after ${after} reads on)`;
          // The read's TranscriptPage: what there is none of is left out, and the etag is of the rest.
          const json = { items: page.items.map((it) => transcriptItem(it, full)), ...(page.before && { before: page.before }), ...(after && { after }), ...(mark && { mark }) };
          return plainResult(msg, { ...json, etag: createHash("sha256").update(JSON.stringify(json)).digest("hex").slice(0, 16) });
        }),
    }),
    verb("thread.search", {
      run: async (ctx, a) => {
        if (a.role === "user") return searchPrompts(ctx, a);
        for (const name of ["thread", "no-project", "full"]) {
          if (givenArg(ctx, name)) throw new CommandError("invalid", `${name} goes with --role user, which lists your prompts`);
        }
        const limit = intArg(a, "limit", 50);
        const per = intArg(a, "per-thread", 5);
        if (limit < 1 || limit > 500) throw new CommandError("invalid", `limit must be 1 to 500, not ${String(limit)}`);
        if (per < 1 || per > 500) throw new CommandError("invalid", `per-thread must be 1 to 500, not ${String(per)}`);
        const query = a.query ?? "";
        if (trimSpace(query.replaceAll('"', "")) === "") throw new CommandError("invalid", "query must have a word (--role user lists your prompts without one)");
        const include: SearchInclude[] = [], only: SearchInclude[] = [];
        const projects = splitList(a.projects);
        const more: Record<string, unknown> = projects.length > 0 ? { projects } : {};
        for (const [name, inc] of INCLUDES) {
          const how = (name === "owned" ? "" : a[name]) || (a.all === "true" ? "include" : "");
          if (!how) continue;
          (how === "only" ? only : include).push(inc);
          if (name !== "owned") more[name] = how;
        }
        if (a.plugin) more.plugin = a.plugin;
        const res = withoutChat(keptFromChat(world, askerOf(ctx)), searchThreads(world, create(SearchThreadsRequestSchema, { query, projectIds: projects, limit, perThread: per, include, only, owner: pluginOwner(a.plugin ?? "") })));
        return plainResult(formatSearch(res), dropChat(world, askerOf(ctx), "thread.search", await readFor(world, "thread.search", { query, limit, perThread: per, ...more })));
      },
    }),
  ];
}

/** FormatSearch. */
/** api withoutChat: a search without Ember's chat, for who may not have it. */
function withoutChat(chat: string, res: ReturnType<typeof searchThreads>): ReturnType<typeof searchThreads> {
  if (!chat) return res;
  const threads = (res.threads ?? []).filter((t) => t.threadId !== chat);
  const gone = (res.groups ?? []).filter((g) => g.threadId === chat);
  return {
    ...res, threads, groups: (res.groups ?? []).filter((g) => g.threadId !== chat),
    totalNames: (res.totalNames ?? 0) - ((res.threads ?? []).length - threads.length),
    totalThreads: (res.totalThreads ?? 0) - gone.length,
    totalHits: (res.totalHits ?? 0) - gone.reduce((n, g) => n + (g.totalHits ?? 0), 0),
  } as ReturnType<typeof searchThreads>;
}

function formatSearch(res: ReturnType<typeof searchThreads>): string {
  const name = (id: string, n: string | undefined, archived: boolean | undefined) => `${id}  ${n || "(unnamed)"}${archived ? " (archived)" : ""}`;
  const threads = res.threads ?? [];
  const groups = res.groups ?? [];
  let sb = "";
  if (threads.length > 0) sb += `Thread names:\n${threads.map((t) => `  ${name(t.threadId ?? "", t.name, t.archived)}\n`).join("")}`;
  if (res.namesOnly) return threads.length === 0 ? "no thread names match (messages need a word of 3 characters or more)" : `${sb}(messages need a word of 3 characters or more)`;
  if (groups.length === 0) return threads.length === 0 ? "no matches" : `${sb}no messages match`;
  if (sb) sb += "\n";
  const shown = groups.reduce((n, g) => n + (g.hits?.length ?? 0), 0);
  const total = res.totalHits ?? 0;
  sb += `Messages: ${String(total)} in ${plural(res.totalThreads ?? 0, "thread")}`;
  if (shown < total) sb += ` (${String(shown)} shown)`;
  if (res.truncated) sb += "; more matched than a search reads, these are among the newest: narrow the query";
  sb += "\n";
  const now = Date.now();
  for (const g of groups) {
    sb += `\n${name(g.threadId ?? "", g.threadName, g.archived)}  (${plural(g.totalHits ?? 0, "hit")})\n`;
    const rows = (g.hits ?? []).map((h) => {
      const who = SPEAKERS[h.speaker ?? SearchSpeaker.UNSPECIFIED] ?? "";
      return [`  #${String(h.ordinal ?? 0)}`, h.parentToolUseId ? `subagent ${who}` : who, age(h.createdAt, now), h.snippet ?? ""];
    });
    if (rows.length > 0) sb += `${goTable(rows)}\n`;
  }
  return `${sb}\nRead around a hit: code-foundry thread read <thread> --after <#N-3> --limit 6`;
}
