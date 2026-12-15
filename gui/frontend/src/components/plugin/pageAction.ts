import { Clipboard } from "@wailsio/runtime";
import { openExternal } from "@/api/app";
import { pageOperations } from "@/api/pageOperations";
import type { PageQuestion, PageReply } from "@/api/plugin";
import type { TaskKind } from "@/components/pr/readiness";
import type { PrRef } from "@/surfaces/pullrequestTarget";
import { confirmAction } from "./confirmAction";

type ThreadIntent = { caller: string; pr: PrRef } & (
  | { operation: "ask" | "explain" | "fix" | "link" }
  | { operation: "task"; kind: TaskKind }
);
export type ThreadOutcome = "done" | "declined" | "timeout" | "cancelled" | "failed";
/** Asks which thread a pull request is for and takes it there, after `agree` has told the daemon. */
export type ThreadPrompt = (intent: ThreadIntent, signal: AbortSignal, agree: () => Promise<void>) => Promise<ThreadOutcome>;

/** The daemon's side of a question: what comes of a yes, and how to take the question back. */
export interface Answer {
  agree: () => Promise<PageReply>;
  withdraw: () => void;
}

function task(value: string): value is TaskKind {
  return value === "checks" || value === "review" || value === "conversations" || value === "conflicts" || value === "behind" || value === "review-request";
}

function threadIntent({ caller, thread }: PageQuestion): ThreadIntent {
  if (thread?.repo && thread.number > 0) {
    const { operation } = thread, pr = { slug: thread.repo, number: thread.number };
    if (operation === "task" && task(thread.task)) return { pr, caller, operation, kind: thread.task };
    if (operation === "link" || operation === "ask" || operation === "explain" || operation === "fix") return { pr, caller, operation };
  }
  throw new Error("Invalid thread action");
}

async function pickThread(question: PageQuestion, signal: AbortSignal, agree: () => Promise<void>, prompt?: ThreadPrompt) {
  const intent = threadIntent(question);
  if (!prompt) throw new Error("Invalid thread action");
  const outcome = await prompt(intent, signal, agree);
  if (outcome === "done") return null;
  return { ok: false, reason: outcome, error: outcome === "timeout" ? "Confirmation timed out" :
    outcome === "failed" ? "Thread action unavailable" : "Action cancelled" } as const;
}

async function carryOut({ to, text }: NonNullable<PageReply["handover"]>) {
  if (to === "copy") {
    await Clipboard.SetText(text);
    return;
  }
  const url = new URL(text);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) throw new Error("Invalid destination");
  await openExternal(url.href);
}

const cancelled = { ok: false, error: "Action cancelled", reason: "cancelled" } as const;

/** A controller for the part of a navigation that its page must be on screen for: a question, and
 * what this window does. The tab it opens often covers the page, which is then no reason to
 * cancel the rest, and the page hears how it went. Undefined for any other operation. */
export function navigationAsks(command: string): AbortController | undefined {
  return pageOperations.get(command)?.kind === "navigation" ? new AbortController() : undefined;
}

/** A signal that aborts with the first of the two. */
function either(a: AbortSignal, b: AbortSignal): AbortSignal {
  const controller = new AbortController();
  for (const signal of [a, b]) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", () => { controller.abort(); }, { once: true });
  }
  return controller.signal;
}

/** Ends an action of a page: asks the user what the daemon asks, and does in this window what
 * the daemon leaves to it. The page gets the result and learns neither the question nor the
 * destination. Its promise stays pending until then. `asks` is the signal of navigationAsks. */
export async function endAction(command: string, reply: PageReply, life: AbortSignal, answer: Answer, prompt?: ThreadPrompt, asks?: AbortSignal) {
  const signal = asks ? either(life, asks) : life;
  let done = reply;
  const { question } = reply;
  if (question) {
    if (!question.id || !reply.asked) throw new Error("Invalid action confirmation");
    let agreed: PageReply | undefined;
    const stopped = question.thread
      ? await pickThread(question, signal, async () => { agreed = await answer.agree(); }, prompt)
      : await confirmAction(command, question, signal);
    if (!agreed && (stopped || signal.aborted)) answer.withdraw();
    if (stopped) return stopped;
    if (!agreed && signal.aborted) return cancelled;
    done = agreed ?? await answer.agree();
    if (done.question || done.asked) throw new Error("Action needs another confirmation");
  }
  const result = { ok: done.ok, message: done.message, data: done.data, exitCode: done.exitCode, asked: done.asked };
  if (done.handover) {
    life.throwIfAborted();
    if (signal.aborted) return cancelled;
    await carryOut(done.handover);
  }
  return result;
}
