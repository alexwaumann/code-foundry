import { callFrontend, type FrontendCall } from "@/api/plugin";
import { notify } from "@/lib/notify";
import type { PageResult } from "@/pagelib/result";
import { commandSuccessNotice, useCommandsStore } from "@/stores/commands";
import { endAction, type ThreadPrompt } from "./pageAction";

export async function runFrontendCall(req: FrontendCall, signal: AbortSignal, prompt?: ThreadPrompt, asks?: AbortSignal) {
  const reply = await callFrontend(req, signal);
  if (req.readOnly && (reply.question || reply.handover)) throw new Error("Invalid answer to a read");
  const confirmationId = reply.question?.id ?? "";
  return endAction(req.command, reply, signal, {
    agree: () => callFrontend(req, signal, { confirmationId, approved: true }),
    // Release the slot even after the originating document disappears.
    // A lost dismissal expires on the daemon and can never run the command.
    withdraw: () => { void callFrontend(req, new AbortController().signal, { confirmationId, approved: false }).catch(() => {}); },
  }, { prompt, shown: asks });
}

/** Tells the user how an action ended that its page can no longer show, as the app does for its
 * own. `caller` names the page, for an action that is no command of the app. */
export function tellEnd(command: string, caller: string, result: PageResult<unknown>) {
  const title = useCommandsStore.getState().commands.find(c => c.name === command)?.title;
  if (result.ok) {
    if (result.message) notify({ level: "success", ...commandSuccessNotice(title ?? caller, result.message) });
  } else if (result.code !== "declined" && result.code !== "cancelled") {
    notify({ level: "error", title: title ? title + " failed" : "An action of " + caller + " failed", description: result.error });
  }
}

// A PR provider follows a successful revert in the same repository. The
// original gesture covers only the PR the daemon actually created. The
// separate pr.show call checks the live installation and navigation grant.
export async function followRevert(request: Omit<FrontendCall, "command" | "readOnly">, model: unknown, args: object, result: unknown, signal: AbortSignal) {
  if (signal.aborted || !model || typeof model !== "object" || !("repo" in model) || typeof model.repo !== "string" ||
    !("number" in model) || !("repo" in args) || typeof args.repo !== "string" || args.repo.toLowerCase() !== model.repo.toLowerCase() ||
    !("number" in args) || args.number !== model.number || !result || typeof result !== "object" || !("number" in result) ||
    typeof result.number !== "number" || !Number.isSafeInteger(result.number) || result.number < 1) return;
  const argsJson = JSON.stringify({ repo: model.repo, number: result.number });
  // A navigation failure must never turn a completed write into a retry.
  // The page retains the result and its manual link.
  await callFrontend({ ...request, command: "pr.show", readOnly: false, argsJson }, signal).catch(() => {});
}
