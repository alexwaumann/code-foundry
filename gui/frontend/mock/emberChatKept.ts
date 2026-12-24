/**
 * What the user and Ember say to each other, kept from a page, a plugin and another thread's CLI
 * (internal/pageop ember_chat_kept.go, internal/api thread_ember_chat.go, and keptFromPages of
 * internal/store/plugin data.go). Ember's name and status stay, without its words
 * (withheldThread). The mock has no tokens: another thread is a CLI that says it is.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import { CallOrigin, type UiContext } from "../src/gen/codefoundry/v1/command_pb";
import { clone, create } from "@bufbuild/protobuf";
import { ThreadReportStatus, ThreadSchema } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import type { ThreadInit } from "./areas/conversation/format";
import { callerThread } from "./invoke";
import { pageReadRefused } from "./pageReadFailed";
import { threadRecord } from "./publicRecords";
import type { World } from "./world";

/** Who reads, as far as Ember's own goes: a page or a plugin (outside), or the thread whose CLI asks. */
export interface ChatAsker { outside?: boolean; thread?: string }

/** command.Context.dataAsker. */
export function askerOf(ctx: UiContext | undefined): ChatAsker {
  if (!ctx) return {}; // the mock's own call
  const outside = ctx.origin === CallOrigin.PAGE || ctx.origin === CallOrigin.PLUGIN || (ctx.origin === CallOrigin.UNSPECIFIED && !ctx.activeView);
  return { outside, thread: ctx.origin === CallOrigin.CLI ? callerThread(ctx) : "" };
}

/** Ember's resident thread, "" while there is none. */
const emberChat = (world: World) => world.ember.status().threadId ?? "";

/** keptFromChat: who asks is neither the user nor Ember. */
export function keptFromChat(world: World, by: ChatAsker): string {
  const chat = emberChat(world);
  if (!chat || (!by.outside && !by.thread)) return "";
  return by.thread === chat ? "" : chat;
}

const chatRefusal = (id: string) => `thread ${id} is Ember's chat, which is for the user and Ember alone: send Ember a message instead`;

/** The reads of a thread that name it by id, and refuse Ember's chat. */
const BY_ID = new Set(["thread.transcript", "thread.item", "thread.prompts", "thread.pending", "thread.agents"]);

/** The reads that a page or a plugin may not have at all: what threads are kept from too (pageop emberPrivate, emberForUser). */
export function keptFromPages(resource: string): string | undefined {
  if (!resource.startsWith("ember.") || ["ember.status", "ember.task.list"].includes(resource)) return undefined;
  return `${resource} is for the user and Ember alone: a page or a plugin cannot read it`;
}

/** Refuses a read before it is made: keptFromPages, and Ember's chat by its id. */
export function keepRead(world: World, by: ChatAsker, resource: string, args: Record<string, unknown>): void {
  const page = by.outside ? keptFromPages(resource) : undefined;
  if (page) throw pageReadRefused(page);
  const chat = keptFromChat(world, by);
  if (chat && BY_ID.has(resource) && args.id === chat) throw pageReadRefused(chatRefusal(chat));
  if (chat && resource === "request.list" && args.thread === chat) throw pageReadRefused(chatRefusal(chat));
  if (chat && resource === "thread.attachment" && typeof args.path === "string" && attachedIn(world, chat, args.path)) {
    throw pageReadRefused(`attachment ${baseName(args.path)} is in Ember's chat, which is for the user and Ember alone`);
  }
}

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** Whether the conversation of thread id has the attachment at path. */
function attachedIn(world: World, id: string, path: string): boolean {
  return world.logs.itemsOf(id).some((it) => it.payload?.case === "userMessage" && (it.payload.value.attachments ?? []).some((a) => baseName(a) === baseName(path)));
}

/**
 * api withheldThread: Ember's record without the words of its chat. Its status reason keeps
 * "question" or "permission", its running tool its name.
 */
export function withheldThread(t: ThreadInit): ThreadInit {
  const w = clone(ThreadSchema, create(ThreadSchema, t)); // the world's own stays whole
  w.statusReason = w.statusReason.split(":")[0] ?? "";
  w.busyTool = w.busyTool.split(" ")[0] ?? "";
  Object.assign(w, { reportStatus: ThreadReportStatus.UNSPECIFIED, reportSummary: "", reportData: "", reportAt: undefined, reportStale: false, pending: undefined });
  for (const r of w.agentRuns) r.description = "";
  for (const b of w.backgroundShells) Object.assign(b, { description: "", command: "" });
  return w;
}

/** t, the record of a thread, as the command of ctx gets it (api chatRecord). */
export function recordFor(world: World, ctx: UiContext | undefined, t: ThreadInit): ThreadInit {
  const chat = keptFromChat(world, askerOf(ctx));
  return chat && t.id === chat ? withheldThread(t) : t;
}

/** api replyFrom: the answer thread `to` gave `by` to by's latest message to it, in by's own timeline. */
export function replyFrom(world: World, to: string, by: string): string {
  if (!by || !world.threads.has(by)) return "";
  const items = world.logs.itemsOf(by);
  for (let i = items.length - 1; i >= 0; i--) {
    const p = items[i]?.payload;
    if (p?.case !== "note" || p.value.sent?.toThreadId !== to) continue;
    const reply = p.value.sent.replyItemId ?? "";
    const it = reply ? items.slice(i + 1).find((x) => x.id === reply) : undefined;
    return it?.payload?.case === "userMessage" ? (it.payload.value.text ?? "") : "";
  }
  return "";
}

interface Named { threadId?: string }
interface Grouped extends Named { total?: number; totalHits?: number }

/** What a read gives of several threads, without Ember's chat (thread.search, thread.prompts). */
export function dropChat(world: World, by: ChatAsker, resource: string, value: unknown): unknown {
  const chat = keptFromChat(world, by);
  if (!chat || !value || typeof value !== "object") return value;
  const withheld = () => (world.threads.has(chat) ? threadRecord(withheldThread(world.threadMsg(world.thread(chat)))) : { id: chat });
  if (resource === "thread.get") return (value as Named & { id?: string }).id === chat ? withheld() : value;
  if (resource === "thread.list") {
    const v = value as { items: { id?: string }[] };
    return { ...v, items: v.items.map((t) => (t.id === chat ? withheld() : t)) };
  }
  if (resource === "thread.pending" || resource === "request.list") {
    const v = value as { items: Named[] | null };
    return { ...v, items: v.items?.filter((p) => p.threadId !== chat) ?? v.items };
  }
  if (resource === "notification.list" || resource === "notification.get") {
    // What Ember posted to the bell itself (thread.look), without its title and body.
    type Note = { threadId?: string; source?: string; title?: string; body?: string };
    const blank = (n: Note): Note => (n.threadId === chat && n.source === "command" ? { ...n, title: "", body: undefined } : n);
    if (resource === "notification.get") return blank(value);
    const v = value as { items: Note[]; closed?: { items: Note[] } };
    return { ...v, items: v.items.map(blank), ...(v.closed ? { closed: { ...v.closed, items: v.closed.items.map(blank) } } : {}) };
  }
  if (resource === "thread.subscriptions") {
    const v = value as { items: { subscriberThreadId?: string; note?: string; target?: { threadId?: string }; targetStatus?: string }[] };
    return {
      ...v,
      items: v.items.map((s) => ({
        ...s,
        ...(s.subscriberThreadId === chat ? { note: undefined } : {}),
        ...(s.target?.threadId === chat && s.targetStatus ? { targetStatus: s.targetStatus.split(":")[0] } : {}),
      })),
    };
  }
  if (resource === "thread.prompts") {
    const v = value as { items: Named[] };
    return { ...v, items: v.items.filter((p) => p.threadId !== chat) };
  }
  if (resource !== "thread.search") return value;
  const v = value as { threads: { items: Named[]; total: number }; groups: { items: Grouped[]; total: number; hitCount: number } };
  const names = v.threads.items.filter((n) => n.threadId !== chat);
  const gone = v.groups.items.filter((g) => g.threadId === chat);
  return {
    ...v,
    threads: { ...v.threads, items: names, total: v.threads.total - (v.threads.items.length - names.length) },
    groups: { ...v.groups, items: v.groups.items.filter((g) => g.threadId !== chat), total: v.groups.total - gone.length, hitCount: v.groups.hitCount - gone.reduce((n, g) => n + (g.total ?? 0), 0) },
  };
}

/** api keepChat: a command's refusal of Ember's chat by its id. */
export function keepChat(world: World, ctx: UiContext | undefined, id: string): void {
  const chat = keptFromChat(world, askerOf(ctx));
  if (chat && id === chat) throw new ConnectError(chatRefusal(id), Code.PermissionDenied);
}
