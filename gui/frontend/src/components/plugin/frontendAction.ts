import { pageCallMs, readPluginPage, type FrontendCall } from "@/api/plugin";
import { runPageAct, type PageAct } from "@/api/pageActRun";
import { callMs } from "@/api/pageOperations";
import { pluginPageRef } from "@/api/pageRef";
import type { PageResult } from "@/pagelib/result";
import { useLayoutStore } from "@/stores/layout";
import { pageActFirst } from "@/stores/unheldGuards";
import { offerUndo } from "@/stores/undos";
import { endAction } from "./pageAction";

/** The page of a call as the window names it to the daemon. */
const pageOf = ({ instance, binding, version, tabId }: Pick<FrontendCall, "instance" | "binding" | "version" | "tabId">) =>
  pluginPageRef({ instance, binding, version, tabId: tabId ?? "" });

/** A plugin page's call: a read, or its act after a click or key (runPageAct), which asks what
 * the daemon asks and again when what a yes was about has changed. `settle` and `opened` as runPageAct's.
 * The act was the user's click, so the window offers its undo. */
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
  return runPageAct(pageOf(req), { command: req.command, argsJson: req.argsJson, yes: req.yes ?? false, ask: req.ask ?? false, pick: req.pick ?? false, ...(req.overPageDialog && { overPageDialog: true }), threadId: "", timeoutMs: pageCallMs(req.command, callMs), before, undo: offerUndo, ...(agreed && { answered: agreed }), ...(settle && { settle }), ...(opened && { opened }) }, signal,
    (reply, life, answer) => endAction(req.command, reply, life, answer, { shown: asks, agreed }));
}
