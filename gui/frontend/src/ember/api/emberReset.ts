import { invokeCommand } from "@/api/command";

export interface EmberResetReview {
  token: string;
  threadId: string;
  enabled: boolean;
  memories: number;
  requests: number;
  tasks: number;
  followUps: number;
  questions: number;
  timers: number;
  proposals: number;
  messages: number;
  blockers: readonly { title: string; detail: string; threadId: string }[];
}

export interface EmberResetResult {
  threadId: string;
  enabled: boolean;
  resetId: string;
  archived: boolean;
}

export interface EmberArchive {
  id: string;
  atMs: number;
  messages: number;
}

export interface EmberArchiveMessage {
  atMs: number;
  user: boolean;
  text: string;
}

export interface EmberArchivePage {
  messages: readonly EmberArchiveMessage[];
  /** The page that follows, null on the last one. */
  next: string | null;
}

/** What the daemon prints: times are RFC 3339, and a field it leaves out is empty. */
interface ResetJSON extends Omit<EmberResetReview, "threadId" | "blockers"> {
  threadId?: string;
  blockers: readonly { title: string; detail: string; threadId?: string }[];
}
interface ArchiveJSON { id: string; at?: string; messages: number }
interface ArchivePageJSON { items: readonly { at?: string; user: boolean; text: string }[]; more: boolean; next?: string }

const ms = (at: string | undefined) => (at ? Date.parse(at) : 0);

async function command<T>(name: string, args: Record<string, string> = {}, confirmed = false): Promise<T> {
  const response = await invokeCommand(name, {
    activeView: name.startsWith("ember.reset.") ? "settings" : "thread",
    activeThreadId: "", activeWorkspaceId: "", activeTerminalId: "", activeProjectId: "", activeWorktreePath: "",
  }, args, undefined, { confirmed });
  if (response.exitCode) throw new Error(response.message);
  return JSON.parse(response.resultJson) as T;
}

export async function reviewEmberReset(): Promise<EmberResetReview> {
  const r = await command<ResetJSON>("ember.reset.prepare");
  return { ...r, threadId: r.threadId ?? "", blockers: r.blockers.map((b) => ({ ...b, threadId: b.threadId ?? "" })) };
}

export async function resetEmber(review: EmberResetReview, confirmation: string) {
  const { applyEmberReset } = await import("@/ember/stores/emberReset");
  const result = await command<EmberResetResult>("ember.reset.apply", { token: review.token, confirmation }, true);
  applyEmberReset(result);
  return result;
}

export async function listEmberArchives(): Promise<readonly EmberArchive[]> {
  const { items } = await command<{ items: readonly ArchiveJSON[] }>("ember.archive.list");
  return items.map((a) => ({ id: a.id, atMs: ms(a.at), messages: a.messages }));
}

export async function readEmberArchive(id: string, after = ""): Promise<EmberArchivePage> {
  const page = await command<ArchivePageJSON>("ember.archive.read", { id, ...(after && { after }) });
  return {
    messages: page.items.map((m) => ({ atMs: ms(m.at), user: m.user, text: m.text })),
    next: page.next ?? null,
  };
}
