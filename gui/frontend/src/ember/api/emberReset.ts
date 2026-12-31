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
  /** Chats that earlier versions kept at a reset. This reset deletes them too. */
  earlierChats: number;
  blockers: readonly { title: string; detail: string; threadId: string }[];
}

export interface EmberResetResult {
  threadId: string;
  enabled: boolean;
  resetId: string;
}

/** What the daemon prints: a field it leaves out is empty. */
interface ResetJSON extends Omit<EmberResetReview, "threadId" | "blockers"> {
  threadId?: string;
  blockers: readonly { title: string; detail: string; threadId?: string }[];
}
async function command<T>(name: string, args: Record<string, string> = {}, confirmed = false): Promise<T> {
  const response = await invokeCommand(name, {
    // The reset is the Settings page's alone.
    activeView: "settings",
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
