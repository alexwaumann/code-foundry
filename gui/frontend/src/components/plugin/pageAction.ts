import { Clipboard } from "@wailsio/runtime";
import { openExternal } from "@/api/app";
import { cancelled, declined, failed } from "@/api/pageFailure";
import { pageOperations } from "@/api/pageOperations";
import type { PageQuestion, PageReply } from "@/api/plugin";
import type { TaskKind } from "@/components/pr/readiness";
import type { PageFailure, PageResult } from "@/pagelib/result";
import type { PrRef } from "@/surfaces/pullrequestTarget";
import { confirmAction, unanswered } from "./confirmAction";

type ThreadIntent = { caller: string; pr: PrRef } & (
  | { operation: "ask" | "explain" | "fix" | "link" }
  | { operation: "task"; kind: TaskKind }
);
/** Passes a question on to the user, which gives null for a yes, or refuses it as one too many. */
export type QuestionGate = (ask: () => Promise<PageFailure | null>) => Promise<PageFailure | null>;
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

async function pickThread(question: PageQuestion, signal: AbortSignal, agree: () => Promise<void>, prompt?: ThreadPrompt): Promise<PageFailure | null> {
  const intent = threadIntent(question);
  if (!prompt) throw new Error("Invalid thread action");
  const outcome = await prompt(intent, signal, agree);
  if (outcome === "done") return null;
  return { timeout: unanswered, declined, cancelled, failed: failed("unavailable", "the app could not ask which thread this is for") }[outcome];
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

export const isNavigation = (command: string) => pageOperations.get(command)?.kind === "navigation";

/** A controller for the part of a navigation that its page must be on screen for: a question, and
 * what this window does. The tab it opens often covers the page, which is then no reason to
 * cancel the rest, and the page hears how it went. Undefined for any other operation. */
export function navigationAsks(command: string): AbortController | undefined {
  return isNavigation(command) ? new AbortController() : undefined;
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
 * destination. Its promise stays pending until then. `shown` ends what needs the page on screen. `agreed`
 * hears the user's yes. */
export async function endAction(command: string, reply: PageReply, life: AbortSignal, answer: Answer, { prompt, gate = ask => ask(), shown, agreed: onAgreed }: { prompt?: ThreadPrompt | undefined; gate?: QuestionGate | undefined; shown?: AbortSignal | undefined; agreed?: (() => void) | undefined } = {}): Promise<PageResult<unknown>> {
  const signal = shown ? either(life, shown) : life;
  let done = reply;
  const { question } = reply;
  if (question) {
    if (!question.id || !reply.asked) throw new Error("Invalid action confirmation");
    let agreed: PageReply | undefined;
    const agree = () => {
      onAgreed?.();
      return answer.agree();
    };
    const stopped = await gate(() => question.thread
      ? pickThread(question, signal, async () => { agreed = await agree(); }, prompt)
      : confirmAction(command, question, signal));
    if (!agreed && (stopped || signal.aborted)) answer.withdraw();
    if (stopped) return stopped;
    if (!agreed && signal.aborted) return cancelled;
    done = agreed ?? await agree();
    if (done.question || done.asked) throw new Error("Action needs another confirmation");
  }
  // What it says of itself with an exit code, which a terminal shows, is a failure here.
  if (done.exitCode) return { ...failed("failed", done.message), ...(done.data !== undefined && { data: done.data }) };
  if (done.handover) {
    life.throwIfAborted();
    if (signal.aborted) return cancelled;
    await carryOut(done.handover);
  }
  return { ok: true, data: done.data, ...(done.message && { message: done.message }) };
}
