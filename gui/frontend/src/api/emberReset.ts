import { invokeCommand } from "./command";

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
  nextOffset: number | null;
}

async function command<T>(name: string, args: Record<string, string> = {}, confirmed = false): Promise<T> {
  const response = await invokeCommand(name, {
    activeView: name.startsWith("ember.reset.") ? "settings" : "thread",
    activeThreadId: "", activeWorkspaceId: "", activeTerminalId: "", activeProjectId: "", activeWorktreePath: "",
  }, args, undefined, { confirmed });
  if (response.exitCode) throw new Error(response.message);
  return JSON.parse(response.resultJson) as T;
}

export function reviewEmberReset() {
  return command<EmberResetReview>("ember.reset.review");
}

export async function resetEmber(review: EmberResetReview, confirmation: string) {
  const { applyEmberReset } = await import("@/stores/emberReset");
  const result = await command<EmberResetResult>("ember.reset.apply", { token: review.token, confirmation }, true);
  applyEmberReset(result);
  return result;
}

export function listEmberArchives() {
  return command<readonly EmberArchive[]>("ember.archive.list");
}

export function readEmberArchive(id: string, offset = 0) {
  return command<EmberArchivePage>("ember.archive.read", { id, offset: String(offset) });
}
