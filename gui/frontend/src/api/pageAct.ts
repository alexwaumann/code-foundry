import { CommandService, type InvokeCommandResponse } from "@/gen/codefoundry/v1/command_pb";
import { daemon } from "./endpoint";
import type { PageRefInit } from "./pageRef";
import { ms } from "./timestamp";

/** A question that a page's act waits on. Only the window gets it, and answers it with answerPage. */
export interface PageAskView {
  id: string;
  title: string;
  message: string;
  /** The words on the button that says yes, "" for the command's own. */
  label: string;
  /** "success", "neutral", or "" for a warning. */
  tone: string;
  /** When the daemon ends it unanswered, as a no: the dialog goes by then. */
  expiresAtMs: number;
}

/** What a page's act answered: a question for the user, nothing run yet, or what it did. */
export type PageActView = { asked: PageAskView } | { asked: null; message: string; resultJson: string; exitCode: number };

function actView(res: InvokeCommandResponse): PageActView {
  const q = res.asked;
  if (!q) return { asked: null, message: res.message, resultJson: res.resultJson, exitCode: res.exitCode };
  return { asked: { id: q.id, title: q.title, message: q.message, label: q.label, tone: q.tone, expiresAtMs: ms(q.expiresAt) ?? Date.now() } };
}

/**
 * A page's act after its click or key (CommandService.Invoke with the page and the gesture): the
 * command called name, with the page's argument object as JSON, for the thread the page acts for
 * ("" for none), with the page's own yes. Only the window's credential names a page.
 */
export async function actPage(page: PageRefInit, name: string, argsJson: string, opts: { threadId: string; yes: boolean; signal: AbortSignal }): Promise<PageActView> {
  const c = await daemon.client(CommandService);
  const res = await c.invoke({ name, page, argsJson, gesture: true, yes: opts.yes, context: { activeThreadId: opts.threadId } }, { signal: opts.signal });
  return actView(res);
}

/** The user's answer to the question that a page's act asked: a yes answers what the act answers then, which may ask again. */
export async function answerPage(page: PageRefInit, requestId: string, allow: boolean, opts: { signal?: AbortSignal } = {}): Promise<PageActView> {
  const c = await daemon.client(CommandService);
  return actView(await c.invoke({ page, answer: { requestId, allow } }, { ...(opts.signal && { signal: opts.signal }) }));
}
