import { cancelled, declined, failed, restartedBeforeAnswer } from "@/api/pageFailure";
import { pageOperations } from "@/api/pageOperations";
import type { PageQuestion, PageReply } from "@/api/pageActRun";
import type { TaskKind } from "@/lib/pr/readiness";
import type { PageFailure, PageResult } from "@/pagelib/result";
import { onDaemonLost } from "@/stores/health";
import type { PrRef } from "@/surfaces/pullrequestTarget";
import { confirmAction } from "./confirmAction";

type ThreadIntent = { caller: string; pr: PrRef } & (
  | { operation: "ask" | "explain" | "fix" | "link" }
  | { operation: "task"; kind: TaskKind }
);
/** Passes a question on to the user, which gives null for a yes, or refuses it as one too many. */
export type QuestionGate = (ask: () => Promise<PageFailure | null>) => Promise<PageFailure | null>;
export type ThreadOutcome = "done" | "declined" | "cancelled" | "failed";
/** Asks which thread a pull request is for and takes it there, after `agree` has told the daemon. */
export type ThreadPrompt = (intent: ThreadIntent, signal: AbortSignal, agree: () => Promise<void>) => Promise<ThreadOutcome>;

/** The daemon's side of a question: what comes of a yes to it, which may ask again, and how to take it back. */
export interface Answer {
  agree: (question: PageQuestion) => Promise<PageReply>;
  withdraw: (question: PageQuestion) => void;
}

function task(value: string): value is TaskKind {
  return value === "checks" || value === "changes" || value === "conversations" || value === "conflicts" || value === "behind" || value === "review";
}

/** pr.task's kinds that start a thread of their own, and the dialog that asks for each. */
const ownThread: Readonly<Record<string, "ask" | "explain" | "fix">> = { ask: "ask", explain: "explain", findings: "fix" };

function threadIntent({ caller, thread }: PageQuestion): ThreadIntent {
  if (thread?.repo && thread.number > 0) {
    const { operation } = thread, pr = { slug: thread.repo, number: thread.number };
    if (operation === "task" && task(thread.task)) return { pr, caller, operation, kind: thread.task };
    const own = operation === "task" ? ownThread[thread.task] : undefined;
    if (own) return { pr, caller, operation: own };
    if (operation === "link") return { pr, caller, operation };
  }
  throw new Error("Invalid thread action");
}

async function pickThread(question: PageQuestion, signal: AbortSignal, agree: () => Promise<void>, prompt?: ThreadPrompt): Promise<PageFailure | null> {
  const intent = threadIntent(question);
  if (!prompt) throw new Error("Invalid thread action");
  const outcome = await prompt(intent, signal, agree);
  if (outcome === "done") return null;
  return { declined, cancelled, failed: failed("unavailable", "the app could not ask which thread this is for") }[outcome];
}

/** The tab that an operation opens, or where it takes the user (an action with focus, which a
 * click gives), often covers its page, which then still hears how it went. */
export const opensTab = (command: string) => {
  const op = pageOperations.get(command);
  return op?.kind === "navigation" || op?.args.focus !== undefined;
};

/** A signal that aborts with the first of the two. */
function either(a: AbortSignal, b: AbortSignal): AbortSignal {
  const controller = new AbortController();
  for (const signal of [a, b]) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", () => { controller.abort(); }, { once: true });
  }
  return controller.signal;
}

/** Ends an action of a page: asks the user what the daemon asks, and again when what a yes was
 * about has changed since. The page gets the result and does not learn the question. Its promise
 * stays pending until then. `shown` ends what needs the page on screen. `agreed` hears the user's
 * yes. */
export async function endAction(command: string, reply: PageReply, life: AbortSignal, answer: Answer, { prompt, gate = ask => ask(), shown, agreed: onAgreed }: { prompt?: ThreadPrompt | undefined; gate?: QuestionGate | undefined; shown?: AbortSignal | undefined; agreed?: (() => void) | undefined } = {}): Promise<PageResult<unknown>> {
  const signal = shown ? either(life, shown) : life;
  let done = reply;
  for (let again = false; done.question; again = true) {
    const { question } = done;
    if (!question.id || !done.asked) throw new Error("Invalid action confirmation");
    let agreed: PageReply | undefined;
    // From the yes on, the act is the daemon's: a daemon that goes then ends it with the call's
    // own failure, which must not say that nothing ran.
    let yesGiven = false;
    const agree = () => {
      yesGiven = true;
      onAgreed?.();
      return answer.agree(question);
    };
    // One yes per question: the daemon takes it with the first, so a pick tried again after the
    // app's part failed gets that yes's reply and runs only the app's part. A yes that failed is
    // sent again, and the daemon says what is true then.
    let yes: Promise<PageReply> | undefined;
    const agreeOnce = () => yes ??= agree().catch((err: unknown) => {
      yes = undefined;
      throw err;
    });
    const gone = new AbortController();
    const stopWatching = onDaemonLost(() => { if (!yesGiven) gone.abort(); });
    const asking = either(signal, gone.signal);
    const ask = () => question.thread
      ? pickThread(question, asking, async () => { agreed = await agreeOnce(); }, prompt)
      : confirmAction(command, question, asking);
    // Nobody is asked for a page that has gone meanwhile. Asked again after a yes, it is no new question to count.
    let stopped: PageFailure | null;
    try {
      stopped = signal.aborted ? cancelled : await (again ? ask() : gate(ask));
    } finally {
      stopWatching();
    }
    if (gone.signal.aborted && !agreed) {
      answer.withdraw(question);
      return restartedBeforeAnswer;
    }
    if (!agreed && (stopped || signal.aborted)) answer.withdraw(question);
    if (stopped) return stopped;
    if (!agreed && signal.aborted) return cancelled;
    done = agreed ?? await agree();
  }
  if (done.asked) throw new Error("Invalid action confirmation");
  // What it says of itself with an exit code, which a terminal shows, is a failure here.
  if (done.exitCode) return { ...failed("failed", done.message), ...(done.data !== undefined && { data: done.data }) };
  return { ok: true, data: done.data, ...(done.message && { message: done.message }) };
}
