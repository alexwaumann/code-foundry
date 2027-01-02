import { actPage, answerPage, settledReply, type OpenedTab, type PageActView, type SettledReply } from "./pageAct";
import type { PageRefInit } from "./pageRef";
import { declined, pageFailure } from "./pageFailure";
import type { PageResult } from "@/pagelib/result";
import { pageOperations } from "./pageOperations";
import type { UndoView } from "./undo";

/** A question that a page's act asks, for the window and never for the page. */
export interface PageQuestion {
  /** title is the command's, message the question (the dialog's title) and detail the text under it. */
  id: string; caller: string; title: string; message: string; detail: string; label: string; tone: string;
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
 * before the daemon does; never for a call with ask or pick, which waits for the user. `before`: what the window asks the user before the act is sent, such as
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
  /** A question (dialog.show) over the page's own dialog, which is on top (InvokeCommandRequest.over_page_dialog). */
  overPageDialog?: boolean;
  settle?: { session: string | undefined; got: (reply: SettledReply | undefined) => void };
  timeoutMs?: number;
  before?: () => true | Promise<boolean>;
  opened?: (tab: OpenedTab) => void;
  /** Hears how the act's change can be taken back, as its reply arrives (stores/undos.ts offerUndo). */
  undo?: (u: UndoView) => void;
  /** Hears the user's own answer in the dialog or picker that ask or pick opened: what they made
   * or picked there, or work they started there that still runs. It is as good as a yes to a
   * question (PageGesture), as the user may take longer there than a click lets a page act. */
  answered?: () => void;
}

/** An act's answer as a page's call's reply, with its question for the window. */
function replyOf(view: PageActView): PageReply {
  if (!view.asked) {
    const { message, resultJson, exitCode } = view;
    return { ok: true, message, data: resultJson ? JSON.parse(resultJson) as unknown : null, exitCode, asked: false };
  }
  const { id, caller, title, message, detail, label, tone } = view.asked;
  return { ok: true, message: "", data: null, exitCode: 0, asked: true, question: { id, caller, title, message, detail, label, tone } };
}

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
  const settle = act.settle?.session;
  // A call with ask or pick, or a question (dialog.show), waits for the user in the app's dialog, however long they take.
  const waits = act.ask || act.pick || pageOperations.get(act.command)?.waitsForUser;
  const time = act.timeoutMs === undefined || waits ? {} : { timeoutMs: act.timeoutMs };
  try {
    let first: PageActView;
    try {
      first = await actPage(page, act.command, act.argsJson, { threadId: act.threadId, yes: act.yes, ...(act.ask && { ask: true }), ...(act.pick && { pick: true }), ...(act.overPageDialog && { overPageDialog: true }), signal, settle, ...time });
    } catch (err) {
      if ((act.ask || act.pick) && pageFailure(err).code === "running") act.answered?.();
      throw err;
    }
    // A no, a page that went, or a window that was busy is no answer, and renews nothing.
    if (act.ask || act.pick) act.answered?.();
    signal.throwIfAborted();
    // A question waits for the user's answer, however long they take.
    const until = (view: PageActView) => {
      if (!view.asked) {
        act.settle?.got(settledReply(settle, view));
        if (view.opened) act.opened?.(view.opened);
        if (view.undo) act.undo?.(view.undo);
      }
      return replyOf(view);
    };
    return await end(until(first), signal, {
      // What the yes runs has the act's whole time again.
      agree: async (q) => until(await answerPage(page, q.id, true, { signal, settle, ...time })),
      // A no, or the page that went: the daemon lets go of it now.
      withdraw: (q) => { void answerPage(page, q.id, false).catch(() => undefined); },
    });
  } finally {
    lifetime.removeEventListener("abort", cancel);
    cancel();
  }
}
