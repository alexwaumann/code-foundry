import { cancelled, failed, restartedBeforeAnswer } from "@/api/pageFailure";
import { pageOperations } from "@/api/pageOperations";
import type { PageQuestion, PageReply } from "@/api/pageActRun";
import type { PageFailure, PageResult } from "@/pagelib/result";
import { onDaemonLost } from "@/stores/health";
import { confirmAction } from "./confirmAction";

/** Passes a question on to the user, which gives null for a yes, or refuses it as one too many. */
export type QuestionGate = (ask: () => Promise<PageFailure | null>) => Promise<PageFailure | null>;

/** The daemon's side of a question: what comes of a yes to it, which may ask again, and how to take it back. */
export interface Answer {
  agree: (question: PageQuestion) => Promise<PageReply>;
  withdraw: (question: PageQuestion) => void;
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
export async function endAction(command: string, reply: PageReply, life: AbortSignal, answer: Answer, { gate = ask => ask(), shown, agreed: onAgreed }: { gate?: QuestionGate | undefined; shown?: AbortSignal | undefined; agreed?: (() => void) | undefined } = {}): Promise<PageResult<unknown>> {
  const signal = shown ? either(life, shown) : life;
  let done = reply;
  for (let again = false; done.question; again = true) {
    const { question } = done;
    if (!question.id || !done.asked) throw new Error("Invalid action confirmation");
    // A daemon that goes while the user is asked has the question withdrawn: nothing ran.
    const gone = new AbortController();
    const stopWatching = onDaemonLost(() => { gone.abort(); });
    const asking = either(signal, gone.signal);
    const ask = () => confirmAction(command, question, asking);
    // Nobody is asked for a page that has gone meanwhile. Asked again after a yes, it is no new question to count.
    let stopped: PageFailure | null;
    try {
      stopped = signal.aborted ? cancelled : await (again ? ask() : gate(ask));
    } finally {
      stopWatching();
    }
    if (gone.signal.aborted) {
      answer.withdraw(question);
      return restartedBeforeAnswer;
    }
    if (stopped || signal.aborted) answer.withdraw(question);
    if (stopped) return stopped;
    if (signal.aborted) return cancelled;
    onAgreed?.();
    done = await answer.agree(question);
  }
  if (done.asked) throw new Error("Invalid action confirmation");
  // What it says of itself with an exit code, which a terminal shows, is a failure here.
  if (done.exitCode) return { ...failed("failed", done.message), ...(done.data !== undefined && { data: done.data }) };
  return { ok: true, data: done.data, ...(done.message && { message: done.message }) };
}
