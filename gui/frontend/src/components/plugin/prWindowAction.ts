import { Clipboard } from "@wailsio/runtime";
import { openExternal } from "@/api/app";
import type { TaskKind } from "@/components/pr/readiness";
import type { PrRef } from "@/surfaces/pullrequestTarget";
import { confirm } from "./confirmAction";

type ThreadIntent = { caller: string; pr: PrRef } & (
  | { operation: "ask" | "explain" | "fix" | "link" }
  | { operation: "task"; kind: TaskKind }
);
export type ThreadOutcome = "done" | "declined" | "timeout" | "cancelled" | "failed";
export type ThreadPrompt = (intent: ThreadIntent, signal: AbortSignal, recheck: () => Promise<void>) => Promise<ThreadOutcome>;

function task(value: unknown): value is TaskKind {
  return value === "checks" || value === "review" || value === "conversations" || value === "conflicts" || value === "behind" || value === "review-request";
}

function threadIntent(name: string, value: unknown): ThreadIntent {
  if (value && typeof value === "object" &&
    "repo" in value && typeof value.repo === "string" && value.repo &&
    "number" in value && typeof value.number === "number" && Number.isSafeInteger(value.number) && value.number > 0 &&
    "caller" in value && typeof value.caller === "string" && value.caller) {
    const pr = { slug: value.repo, number: value.number };
    const operation = name.slice("pr.thread.".length);
    if (operation === "task" && "kind" in value && task(value.kind)) return { pr, caller: value.caller, operation, kind: value.kind };
    if (operation === "link" || operation === "ask" || operation === "explain" || operation === "fix") return { pr, caller: value.caller, operation };
  }
  throw new Error("Invalid thread action");
}

function destination(data: unknown) {
  if (data && typeof data === "object" && "url" in data && typeof data.url === "string" &&
    "caller" in data && typeof data.caller === "string" && data.caller) {
    const url = new URL(data.url);
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) {
      return { url, caller: data.caller };
    }
  }
  throw new Error("Invalid pull request destination");
}

// Only the host sees the target, clipboard value and user's selection.
// Return null on success. Never give the document the internal destination.
export async function runPRWindowAction(
  command: string, data: unknown, signal: AbortSignal, recheck: () => Promise<void>, prompt?: ThreadPrompt,
) {
  signal.throwIfAborted();
  if (command === "pr.branch.copy") {
    if (!data || typeof data !== "string") throw new Error("Missing branch");
    await Clipboard.SetText(data);
    return null;
  }
  if (command === "pr.link.open") {
    const { url, caller } = destination(data);
    if (url.origin !== "https://github.com") {
      const stopped = await confirm({
        guarded: true, caller, command, tone: "neutral", title: "Open " + url.host + " in your browser?",
        message: url.href, confirmLabel: "Open link",
      }, signal);
      if (stopped) return stopped;
      // A refresh can remove the link while its prompt is queued.
      await recheck();
    }
    signal.throwIfAborted();
    await openExternal(url.href);
    return null;
  }
  if (command === "pr.github.open" || command === "pr.link.copy" || command === "pr.search.open") {
    if (typeof data !== "string" || !data.startsWith("https://github.com/")) throw new Error("Invalid pull request link");
    if (command === "pr.link.copy") await Clipboard.SetText(data);
    else await openExternal(data);
    return null;
  }
  if (!prompt || !command.startsWith("pr.thread.")) throw new Error("Invalid thread action");
  const outcome = await prompt(threadIntent(command, data), signal, recheck);
  if (outcome === "done") return null;
  return { ok: false, reason: outcome, error: outcome === "timeout" ? "Confirmation timed out" :
    outcome === "failed" ? "Thread action unavailable" : "Action cancelled" } as const;
}
