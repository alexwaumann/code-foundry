import { CommandService, type InvokeCommandResponse } from "@/gen/codefoundry/v1/command_pb";
import { daemon } from "./endpoint";
import { currentClientId } from "./events";
import type { PageRefInit } from "./pageRef";
import { withUndo } from "./command";
import type { UndoView } from "./undo";

/** A question that a page's act waits on, until the user answers it. Only the window gets it, and
 * answers it with answerPage. The daemon ends it unanswered when its page goes, and says so to the
 * window that shows it (ShowView dialog.close). */
export interface PageAskView {
  id: string;
  /** What the user knows the page by. */
  caller: string;
  /** The command's title, the question alone (the dialog's title), and the text under it. */
  title: string;
  message: string;
  detail: string;
  /** The words on the button that says yes, "" for the command's own. */
  label: string;
  /** "success", "neutral", or "" for a warning. */
  tone: string;
  /** Set instead of the texts: the window asks which thread is to have this pull request, does that, then answers yes. */
  thread?: { repo: string; number: number; operation: string; task: string };
}

/** The tab that a navigation took the user's focus to, and the layout's revision with it there. */
export interface OpenedTab { tabId: string; revision: number }

/**
 * What a page's act answered: a question for the user, nothing run yet, or what it did. `settled`
 * is how far the stream of the watches that the act named (`settle`) must be before the page hears
 * of it, as DataService.Settle answers; without it the window asks Settle. `opened` is the tab of a
 * navigation that took the user's focus, for the window alone: the page gets the data. `undo` is
 * how the act's change can be taken back, which the window offers: the act was the user's click.
 */
export type PageActView = { asked: PageAskView } | { asked: null; message: string; resultJson: string; exitCode: number; settled?: number; opened?: OpenedTab; undo?: UndoView };

/**
 * The number that a page's act brought for the stream of `session`, which PageWatches.settled waits
 * for in place of asking Settle. The wait stays within one budget: the daemon holds the reply for
 * the reads that the act changed for a second at most (settleWait in internal/store/plugin
 * page_settle.go), and the page then waits the rest of settleLimit (PageWatches), half a second.
 * At worst the page hears of its act 1.5 s after the act ended, as when it asks Settle.
 */
export interface SettledReply { session: string; number: number }

/** The reply's number for the stream that the act named, undefined when it named none or brought none. */
export function settledReply(session: string | undefined, view: PageActView): SettledReply | undefined {
  return session && !view.asked && view.settled !== undefined ? { session, number: view.settled } : undefined;
}

function actView(res: InvokeCommandResponse): PageActView {
  const q = res.asked;
  if (!q) {
    return { asked: null, message: res.message, resultJson: res.resultJson, exitCode: res.exitCode, ...(res.settled !== undefined && { settled: Number(res.settled) }),
      ...(res.layoutTab && { opened: { tabId: res.layoutTab, revision: Number(res.layoutRevision) } }), ...withUndo(res.undoJson) };
  }
  return { asked: {
    id: q.id, caller: q.caller, title: q.title, message: q.message, detail: q.detail, label: q.label, tone: q.tone,
  } };
}

/**
 * A page's act after its click or key (CommandService.Invoke with the page and the gesture): the
 * command called name, with the page's argument object as JSON, for the thread the page acts for
 * ("" for none), with the page's own yes. Only the window's credential names a page. `settle` is
 * the session of the page's watches that the reply is to bring the number of (PageWatches.settleSession).
 * It names this window, whose going ends the question that the act asks.
 */
export async function actPage(page: PageRefInit, name: string, argsJson: string, opts: { threadId: string; yes: boolean; ask?: boolean; pick?: boolean; overPageDialog?: boolean; signal: AbortSignal; settle?: string | undefined; timeoutMs?: number }): Promise<PageActView> {
  const c = await daemon.client(CommandService);
  const res = await c.invoke({ name, page, argsJson, gesture: true, yes: opts.yes, ...(opts.ask && { ask: true }), ...(opts.pick && { pick: true }), ...(opts.overPageDialog && { overPageDialog: true }), context: { activeThreadId: opts.threadId }, ...(opts.settle && { settle: opts.settle }), window: currentClientId() }, { signal: opts.signal, ...(opts.timeoutMs !== undefined && { timeoutMs: opts.timeoutMs }) });
  return actView(res);
}

/** The user's answer to the question that a page's act asked: a yes answers what the act answers then, which may ask again. `settle` as for actPage. */
export async function answerPage(page: PageRefInit, requestId: string, allow: boolean, opts: { signal?: AbortSignal; settle?: string | undefined; timeoutMs?: number } = {}): Promise<PageActView> {
  const c = await daemon.client(CommandService);
  return actView(await c.invoke({ page, answer: { requestId, allow }, ...(allow && opts.settle && { settle: opts.settle }) }, { ...(opts.signal && { signal: opts.signal }), ...(opts.timeoutMs !== undefined && { timeoutMs: opts.timeoutMs }) }));
}
