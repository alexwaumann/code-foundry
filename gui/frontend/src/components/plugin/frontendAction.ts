import { callFrontend, type FrontendCall } from "@/api/plugin";
import { isPRWindowAction } from "@/api/prWindowActions";
import { confirmAction } from "./confirmAction";
import { runPRWindowAction, type ThreadPrompt } from "./prWindowAction";

export type { ThreadPrompt, ThreadOutcome } from "./prWindowAction";

// Only the shell gets the question. The document's promise stays pending
// until this window has answered and the daemon has completed the action.
export async function runFrontendCall(req: FrontendCall, signal: AbortSignal, prompt?: ThreadPrompt) {
  const { question, ...result } = await callFrontend(req, signal);
  if (isPRWindowAction(req.command)) {
    if (req.readOnly || question || result.asked || result.exitCode) throw new Error("Invalid pull request destination");
    const stopped = await runPRWindowAction(req.command, result.data, signal, async () => {
      signal.throwIfAborted();
      const check = await callFrontend(req, signal);
      signal.throwIfAborted();
      if (check.question || check.asked || check.exitCode || JSON.stringify(check.data) !== JSON.stringify(result.data)) {
        throw new Error("Pull request destination changed");
      }
    }, prompt);
    return stopped ?? { ...result, data: null, ...(req.command.startsWith("pr.thread.") && { message: "" }) };
  }
  if (!question) return result;
  if (req.readOnly || !question.id || !result.asked) throw new Error("Invalid action confirmation");

  const stopped = await confirmAction(req.command, question, signal);
  const confirmationId = question.id;
  if (stopped || signal.aborted) {
    // Release the slot even after the originating document disappears.
    // A lost dismissal expires on the daemon and can never run the command.
    void callFrontend(req, new AbortController().signal, { confirmationId, approved: false }).catch(() => {});
    return stopped ?? { ok: false, error: "Action cancelled", reason: "cancelled" };
  }
  const { question: again, ...done } = await callFrontend(req, signal, { confirmationId, approved: true });
  if (again || done.asked) throw new Error("Action needs another confirmation");
  return done;
}
