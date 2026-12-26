import type { ArtifactDocument } from "./page";
import { pageOperations } from "./pageOperations";
import { actPage, answerPage, settledReply, type PageActView, type SettledReply } from "./pageAct";
import { htmlPageRef } from "./pageRef";
import type { PageQuestion, PageReply } from "./plugin";
import { failed } from "./pageFailure";
import type { PageResult } from "@/pagelib/result";

/** What a trusted page that is not a plugin's may run. The daemon checks again, with the
 * arguments. */
export const artifactActions: readonly string[] = [...pageOperations]
  .flatMap(([name, op]) => op.kind !== "read" && !op.pluginPagesOnly ? [name] : []);

type End = (reply: PageReply, signal: AbortSignal, answer: { agree: (question: PageQuestion) => Promise<PageReply>; withdraw: (question: PageQuestion) => void }) => Promise<PageResult<unknown>>;

/** `yes`: the page's own to the question the command asks first. `threadId`: the thread the
 * page belongs to, from the window and never from the page, "" for none. `settle`: the stream of
 * the page's watches that the reply is to bring the number of (PageWatches.settleSession), and
 * what hears the number of the reply that ends the act. */
interface ArtifactAction {
  command: string; argsJson: string; yes: boolean; threadId: string;
  settle?: { session: string | undefined; got: (reply: SettledReply | undefined) => void };
}

/** An act's answer as a page's call's reply (pageReply), with its question for the window. */
function replyOf(view: PageActView): PageReply {
  if (!view.asked) {
    const { message, resultJson, exitCode } = view;
    return { ok: true, message, data: resultJson ? JSON.parse(resultJson) as unknown : null, exitCode, asked: false };
  }
  const { id, caller, title, message, label, tone, thread } = view.asked;
  return { ok: true, message: "", data: null, exitCode: 0, asked: true, question: { id, caller, title, message, label, tone, ...(thread && { thread }) } };
}

/** The page's answer when its question ended unanswered, as the daemon ends it. */
const unanswered = failed("timeout", "the user did not answer in time");

/** One action of a trusted HTML file: the page's act on CommandService.Invoke, which `end` ends
 * in this window. The daemon asks its question and keeps it, and the window's yes runs exactly
 * the call it asked about. */
export async function runArtifactAction(doc: ArtifactDocument, action: ArtifactAction, lifetime: AbortSignal, end: End): Promise<PageResult<unknown>> {
  lifetime.throwIfAborted();
  const controller = new AbortController();
  const { signal } = controller;
  const cancel = () => { controller.abort(); };
  lifetime.addEventListener("abort", cancel, { once: true });
  const page = htmlPageRef(doc);
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Set by the timer, which the type checker does not follow into.
  const ended = { expired: false };
  const settle = action.settle?.session;
  try {
    const first = await actPage(page, action.command, action.argsJson, { threadId: action.threadId, yes: action.yes, signal, settle });
    signal.throwIfAborted();
    // The daemon lets go of a question unanswered at its time, as a no: its dialog goes then.
    const until = (view: PageActView) => {
      clearTimeout(timer);
      if (view.asked) timer = setTimeout(() => { ended.expired = true; cancel(); }, Math.max(0, view.asked.expiresAtMs - Date.now()));
      else action.settle?.got(settledReply(settle, view));
      return replyOf(view);
    };
    const result = await end(until(first), signal, {
      // The question ends with the yes: what it runs has its own time, however long, and the timer
      // must not stop it halfway.
      agree: async (q) => {
        clearTimeout(timer);
        return until(await answerPage(page, q.id, true, { signal, settle }));
      },
      // A no, or the page that went: the daemon lets go of it now rather than at its time.
      withdraw: (q) => { if (!ended.expired) void answerPage(page, q.id, false).catch(() => undefined); },
    });
    return ended.expired && !result.ok && result.code === "cancelled" ? unanswered : result;
  } finally {
    clearTimeout(timer);
    lifetime.removeEventListener("abort", cancel);
    cancel();
  }
}
