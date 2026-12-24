/**
 * What the user and Ember say to each other, kept from a page, a plugin and another thread's CLI
 * (internal/pageop ember_chat_kept.go, internal/api thread_ember_chat.go, and keptFromPages of
 * internal/store/plugin data.go). The mock has no tokens: another thread is a CLI that says it is.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import { CallOrigin, type UiContext } from "../src/gen/codefoundry/v1/command_pb";
import { callerThread } from "./invoke";
import { pageReadRefused } from "./pageReadFailed";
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
const BY_ID = new Set(["thread.transcript", "thread.item", "thread.prompts"]);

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
}

interface Named { threadId?: string }
interface Grouped extends Named { total?: number; totalHits?: number }

/** What a read gives of several threads, without Ember's chat (thread.search, thread.prompts). */
export function dropChat(world: World, by: ChatAsker, resource: string, value: unknown): unknown {
  const chat = keptFromChat(world, by);
  if (!chat || !value || typeof value !== "object") return value;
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
