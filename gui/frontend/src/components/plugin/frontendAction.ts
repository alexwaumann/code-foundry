import { pageCallMs, readPluginPage, type FrontendCall } from "@/api/plugin";
import { actPage, answerPage } from "@/api/pageAct";
import { runPageAct, type PageAct } from "@/api/pageActRun";
import { callMs } from "@/api/pageOperations";
import { pluginPageRef } from "@/api/pageRef";
import type { PageResult } from "@/pagelib/result";
import { useLayoutStore } from "@/stores/layout";
import { pageActFirst } from "@/stores/unheldGuards";
import { endAction } from "./pageAction";

/** The page of a call as the window names it to the daemon. */
const pageOf = ({ instance, binding, version, tabId }: Pick<FrontendCall, "instance" | "binding" | "version" | "tabId">) =>
  pluginPageRef({ instance, binding, version, tabId: tabId ?? "" });

/** A plugin page's call: a read, or its act after a click or key (runPageAct), which asks what
 * the daemon asks and again when what a yes was about has changed. `settle` and `opened` as runPageAct's. */
export async function runFrontendCall(req: FrontendCall, signal: AbortSignal, asks?: AbortSignal, agreed?: () => void, settle?: PageAct["settle"], opened?: PageAct["opened"]): Promise<PageResult<unknown>> {
  if (req.readOnly) {
    const { data, message } = await readPluginPage(req, signal);
    return { ok: true, data, ...(message && { message }) };
  }
  // The daemon gives an act its limit by its context, which a command that does not heed it
  // outlives: the window gives up at the limit too, and the page hears `timeout`. What the act
  // takes away of text that only a page holds is asked about first, by its tab's thread, which the
  // daemon runs it for.
  const before = () => pageActFirst(req.command, req.argsJson, useLayoutStore.getState().tabs[req.tabId ?? ""]?.thread ?? "");
  return runPageAct(pageOf(req), { command: req.command, argsJson: req.argsJson, yes: req.yes ?? false, ask: req.ask ?? false, pick: req.pick ?? false, threadId: "", timeoutMs: pageCallMs(req.command, callMs), before, ...(agreed && { answered: agreed }), ...(settle && { settle }), ...(opened && { opened }) }, signal,
    (reply, life, answer) => endAction(req.command, reply, life, answer, { shown: asks, agreed }));
}

// A PR provider follows a successful revert in the same repository. The
// original gesture covers only the PR the daemon actually created. The
// separate pr.open call checks the live installation and navigation grant.
export async function followRevert(request: Omit<FrontendCall, "command" | "readOnly">, args: object, result: unknown, signal: AbortSignal) {
  // The pull request of the tab, as its instance names it (target.go), whatever the page's model is.
  const [, repo, number] = /\/pr:(?:[0-9a-f]{12}:)?([^/:#]+\/[^/#]+)#(\d+)$/.exec(request.instance) ?? [];
  if (signal.aborted || !repo || !("repo" in args) || typeof args.repo !== "string" || args.repo.toLowerCase() !== repo.toLowerCase() ||
    !("number" in args) || args.number !== Number(number) || !result || typeof result !== "object" || !("number" in result) ||
    typeof result.number !== "number" || !Number.isSafeInteger(result.number) || result.number < 1) return;
  const argsJson = JSON.stringify({ repo, number: result.number });
  // A navigation failure must never turn a completed write into a retry.
  // The page retains the result and its manual link.
  const page = pageOf(request);
  try {
    const opened = await actPage(page, "pr.open", argsJson, { threadId: "", yes: false, signal });
    // Nobody asked for it: a question it would put is let go of at once.
    if (opened.asked) void answerPage(page, opened.asked.id, false).catch(() => undefined);
  } catch {
    // As above.
  }
}
