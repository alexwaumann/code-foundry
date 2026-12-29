import { actPage, answerPage, settledReply, type OpenedTab, type PageActView, type SettledReply } from "./pageAct";
import type { PageRefInit } from "./pageRef";
import { declined, failed } from "./pageFailure";
import type { PageResult } from "@/pagelib/result";

/** A question that a page's act asks, for the window and never for the page. */
export interface PageQuestion {
  id: string; caller: string; title: string; message: string; label: string; tone: string;
}

/** What an act of a page did, the same for a plugin's page and a trusted HTML file. With a question nothing has run yet. */
export interface PageReply { ok: boolean; message: string; data: unknown; exitCode: number; asked: boolean; question?: PageQuestion }

/** How the window ends a page's act: it asks the user what the daemon asks (endAction), and answers with agree or withdraw. */
export type EndAct = (reply: PageReply, signal: AbortSignal, answer: { agree: (question: PageQuestion) => Promise<PageReply>; withdraw: (question: PageQuestion) => void }) => Promise<PageResult<unknown>>;

/** `yes`: the page's own to the question the command asks first. `threadId`: the thread an HTML
 * page acts for, from the window and never from the page, "" for none or for a plugin's page.
 * `settle`: the stream of the page's watches that the reply is to bring the number of
 * (PageWatches.settleSession), and what hears the number of the reply that ends the act.
 * `timeoutMs`: how long the window waits for the act, and again for a yes, if it is to give up
 * before the daemon does. `before`: what the window asks the user before the act is sent, such as
 * about text that only a page holds (stores/unheldGuards.ts pageActFirst); a no ends the act as
 * the user's no to a question does, and the daemon hears nothing of it. Its question is about the
 * window's own text, so a daemon that goes meanwhile leaves it open: the act goes after the yes,
 * and fails by itself if the daemon is still gone. `opened` hears the tab of a navigation that
 * took the user's focus, as its reply arrives (shell/keyboardFollowsOpen.ts keyboardToOpened). */
export interface PageAct {
  command: string; argsJson: string; yes: boolean; threadId: string;
  /** The command's dialog in the app asks the user (InvokeCommandRequest.ask). */
  ask?: boolean;
  /** The command's picker in the app has the user pick (InvokeCommandRequest.pick). */
  pick?: boolean;
  settle?: { session: string | undefined; got: (reply: SettledReply | undefined) => void };
  timeoutMs?: number;
  before?: () => true | Promise<boolean>;
  opened?: (tab: OpenedTab) => void;
}

/** An act's answer as a page's call's reply, with its question for the window. */
function replyOf(view: PageActView): PageReply {
  if (!view.asked) {
    const { message, resultJson, exitCode } = view;
    return { ok: true, message, data: resultJson ? JSON.parse(resultJson) as unknown : null, exitCode, asked: false };
  }
  const { id, caller, title, message, label, tone } = view.asked;
  return { ok: true, message: "", data: null, exitCode: 0, asked: true, question: { id, caller, title, message, label, tone } };
}

/** The page's answer when its question ended unanswered, as the daemon ends it. */
const unanswered = failed("timeout", "the user did not answer in time");

/** One act of a page, after its click or key: CommandService.Invoke with the page and the gesture,
 * which `end` ends in this window. The daemon asks its question and keeps it, and the window's yes
 * runs exactly the call it asked about. The window sends it after the page's press (PageGesture),
 * save for a plugin page's hand-in of the text typed in it (file.edit). */
export async function runPageAct(page: PageRefInit, act: PageAct, lifetime: AbortSignal, end: EndAct): Promise<PageResult<unknown>> {
  lifetime.throwIfAborted();
  const go = act.before?.() ?? true;
  if (go !== true) {
    if (!(await go)) return declined;
    // The page may have gone while the user answered.
    lifetime.throwIfAborted();
  }
  const controller = new AbortController();
  const { signal } = controller;
  const cancel = () => { controller.abort(); };
  lifetime.addEventListener("abort", cancel, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Set by the timer, which the type checker does not follow into.
  const ended = { expired: false };
  const settle = act.settle?.session;
  const time = act.timeoutMs === undefined ? {} : { timeoutMs: act.timeoutMs };
  try {
    const first = await actPage(page, act.command, act.argsJson, { threadId: act.threadId, yes: act.yes, ...(act.ask && { ask: true }), ...(act.pick && { pick: true }), signal, settle, ...time });
    signal.throwIfAborted();
    // The daemon lets go of a question unanswered at its time, as a no: its dialog goes then.
    const until = (view: PageActView) => {
      clearTimeout(timer);
      if (view.asked) timer = setTimeout(() => { ended.expired = true; cancel(); }, Math.max(0, view.asked.expiresAtMs - Date.now()));
      else {
        act.settle?.got(settledReply(settle, view));
        if (view.opened) act.opened?.(view.opened);
      }
      return replyOf(view);
    };
    const result = await end(until(first), signal, {
      // The question ends with the yes: what it runs has its own time, the act's whole time again,
      // and the question's timer must not stop it halfway.
      agree: async (q) => {
        clearTimeout(timer);
        return until(await answerPage(page, q.id, true, { signal, settle, ...time }));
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
