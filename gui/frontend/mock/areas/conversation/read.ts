/**
 * The read-only conversation verbs: thread.items and thread.read
 * (internal/command/commands_thread.go, commands_thread_read.go), thread.prompts
 * (commands_thread_prompts.go), thread.search (commands_thread_search.go) and
 * thread.commands (commands_slash.go), over the mock's ListItems, ListPrompts, Search and
 * slash command list, with the daemon's texts and JSON.
 */
import { create } from "@bufbuild/protobuf";
import { timestampDate, type Timestamp } from "@bufbuild/protobuf/wkt";
import { ListPromptsRequestSchema, ListPromptsResponseSchema, PromptScope } from "../../../src/gen/codefoundry/v1/thread_prompts_pb";
import { ListThreadItemsRequestSchema, ThreadItemRole, ThreadItemsPageSchema, ThreadItemsSnapshotSchema } from "../../../src/gen/codefoundry/v1/thread_pb";
import { SearchInclude, SearchSpeaker, SearchThreadsRequestSchema, SearchThreadsResponseSchema } from "../../../src/gen/codefoundry/v1/thread_search_pb";
import { verb, type CommandEntry } from "../../command";
import { CommandError } from "../../errors";
import { listPrompts } from "../../prompts";
import { listItems, searchThreads } from "../../search";
import type { World } from "../../world";
import { formatThreadItems, goTable, plural, type ItemInit } from "./format";
import { orRemoved, plainResult, result } from "./rpc";
import { fields, trimSpace } from "../../goStrings";

const hasThread = (ctx: { activeThreadId?: string } | undefined) => Boolean(ctx?.activeThreadId);

const ROLES: Record<string, ThreadItemRole> = { user: ThreadItemRole.USER, assistant: ThreadItemRole.ASSISTANT, tool: ThreadItemRole.TOOL, note: ThreadItemRole.NOTE, wake: ThreadItemRole.WAKE };
const SCOPES: Record<string, PromptScope> = { thread: PromptScope.THREAD, project: PromptScope.PROJECT, all: PromptScope.ALL };
const INCLUDES: [string, SearchInclude][] = [["children", SearchInclude.CHILDREN], ["subagents", SearchInclude.SUBAGENTS], ["owned", SearchInclude.OWNED]];
const SPEAKERS: Partial<Record<SearchSpeaker, string>> = { [SearchSpeaker.USER]: "you", [SearchSpeaker.ASSISTANT]: "claude", [SearchSpeaker.QUESTION]: "question" };

const splitList = (v: string | undefined) => (v ?? "").split(",").map((p) => trimSpace(p)).filter(Boolean);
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

const firstLine = (s: string | undefined) => {
  const line = trimSpace(s ?? "").split("\n")[0] ?? "";
  const r = Array.from(line);
  return r.length > 100 ? `${r.slice(0, 100).join("")}…` : line;
};

export function readCommands(world: World): CommandEntry[] {
  return [
    verb("thread.items", {
      when: hasThread,
      run: (_ctx, a) =>
        orRemoved(() => {
          const id = a.id ?? "";
          world.thread(id);
          const snap = world.logs.snapshotValue(id);
          // ListItems' snapshot carries no subscriptions (only WatchThread's does).
          return result(formatThreadItems(id, snap.items, a.full === "true"), ThreadItemsSnapshotSchema, { ...snap, subscriptions: [] });
        }),
    }),
    verb("thread.read", {
      when: hasThread,
      run: (_ctx, a) =>
        orRemoved(() => {
          const last = intArg(a, "last", 20);
          if (last < 0) throw new CommandError("invalid", `last must be 0 (all) or more, not ${String(last)}`);
          const id = a.id ?? "";
          const since = a.since ?? "";
          world.thread(id);
          const res = listItems(world, create(ListThreadItemsRequestSchema, { threadId: id, query: { last, since, role: ROLES[a.role ?? ""] ?? ThreadItemRole.UNSPECIFIED } }));
          const page = (res as { page?: { items: ItemInit[]; nextSince: string; more: boolean } }).page ?? { items: [], nextSince: since, more: false };
          let msg = formatThreadItems(id, page.items, a.full === "true");
          if (page.items.length === 0 && since !== "") msg = `(nothing after ${since} yet)`;
          else if (page.more) msg += `\n(more: --since ${page.nextSince} reads on)`;
          return result(msg, ThreadItemsPageSchema, page);
        }),
    }),
    verb("thread.prompts", {
      run: (_ctx, a) => {
        const limit = intArg(a, "limit", 50);
        if (limit < 1 || limit > 500) throw new CommandError("invalid", `limit must be 1 to 500, not ${String(limit)}`);
        const id = trimSpace(a.thread ?? "");
        const projects = splitList(a.project);
        let scope = a.scope ?? "";
        if (scope === "" && projects.length > 0) scope = "project";
        else if (scope === "" && id !== "") scope = "thread";
        else if (scope === "") scope = "all";
        else if (projects.length > 0 && scope !== "project") throw new CommandError("invalid", `project is for project scope, not ${scope}`);
        const req = create(ListPromptsRequestSchema, { scope: SCOPES[scope], query: a.query ?? "", limit });
        if (scope === "thread" && id === "") throw new CommandError("invalid", "thread scope needs a thread: --thread, or run it inside one");
        if (scope === "project" && projects.length > 0) req.projectIds = projects;
        else if (scope !== "all") req.threadId = id;
        const res = listPrompts(world, req);
        const prompts = res.prompts ?? [];
        const now = Date.now();
        const msg =
          prompts.length === 0
            ? "no prompts"
            : goTable(prompts.map((p) => [age(p.sentAt, now), p.threadId ?? "", p.threadName || "(unnamed)", truncateRunes(oneLineText(p.text ?? ""), 100)]));
        return result(msg, ListPromptsResponseSchema, res);
      },
    }),
    verb("thread.search", {
      run: (_ctx, a) => {
        const limit = intArg(a, "limit", 50);
        const per = intArg(a, "per-thread", 5);
        if (limit < 1 || limit > 500) throw new CommandError("invalid", `limit must be 1 to 500, not ${String(limit)}`);
        if (per < 1) throw new CommandError("invalid", `per-thread must be 1 or more, not ${String(per)}`);
        const query = a.query ?? "";
        if (trimSpace(query.replaceAll('"', "")) === "") throw new CommandError("invalid", "query must have a word");
        const include: SearchInclude[] = [];
        const names = a.all === "true" ? INCLUDES.map(([n]) => n) : splitList(a.include);
        for (const n of names) {
          const inc = INCLUDES.find(([k]) => k === n)?.[1];
          if (inc === undefined) throw new CommandError("invalid", `include takes ${INCLUDES.map(([k]) => k).join(", ")}, not ${JSON.stringify(n)}`);
          if (!include.includes(inc)) include.push(inc);
        }
        const res = searchThreads(world, create(SearchThreadsRequestSchema, { query, projectIds: splitList(a.project), limit, perThread: per, include }));
        return result(formatSearch(res), SearchThreadsResponseSchema, res);
      },
    }),
    verb("thread.commands", {
      when: hasThread,
      run: (_ctx, a) => {
        const id = a.id ?? "";
        world.thread(id);
        const cs = world.logs.slashCommandsOf(id);
        const list = cs.map((c) => ({ name: c.name ?? "", description: c.description ?? "", argumentHint: c.argumentHint ?? "", ...(c.aliases?.length ? { aliases: c.aliases } : {}), builtin: c.builtin ?? false }));
        const msg =
          cs.length === 0
            ? "no slash commands yet: Claude has not run in this thread"
            : `${String(cs.length)} slash commands\n${goTable([["NAME", "ARGS", "DESCRIPTION"], ...cs.map((c) => [`/${c.name ?? ""}`, c.argumentHint || "-", firstLine(c.description)])])}`;
        return plainResult(msg, list);
      },
    }),
  ];
}

/** FormatSearch. */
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
  return `${sb}\nRead around a hit: code-foundry thread read --id <thread> --since <#N-3> --last 6`;
}
