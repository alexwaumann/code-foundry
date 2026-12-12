import { Clipboard } from "@wailsio/runtime";
import { openExternal } from "@/api/app";
import { confirmButtonLabel } from "@/api/command";
import { callFrontend, type FrontendCall } from "@/api/plugin";
import { requestConfirm, withdrawConfirm, type ConfirmRequest } from "@/stores/confirm";

// Only the shell gets the question. The document's promise stays pending
// until this window has answered and the daemon has completed the action.
export async function runFrontendCall(req: FrontendCall, signal: AbortSignal) {
  const { question, ...result } = await callFrontend(req, signal);
  if (req.command === "pr.github.open" || req.command === "pr.link.copy") {
    // Only the daemon can supply the canonical link. Complete the gesture
    // in its originating window and keep the internal response local.
    signal.throwIfAborted();
    const url = result.data;
    if (req.readOnly || question || result.asked || result.exitCode || typeof url !== "string" || !url.startsWith("https://github.com/")) {
      throw new Error("Invalid pull request link");
    }
    if (req.command === "pr.github.open") await openExternal(url);
    else await Clipboard.SetText(url);
    return { ...result, data: null };
  }
  if (!question) return result;
  if (req.readOnly || !question.id || !result.asked) throw new Error("Invalid action confirmation");

  const pending: ConfirmRequest = {
    guarded: true, caller: question.caller, title: question.title, message: question.message,
    command: req.command, confirmLabel: confirmButtonLabel(question.title, question.label),
    ...(question.tone === "success" ? { tone: "success" } : {}),
  };
  const timeout = new AbortController();
  const cancel = () => { withdrawConfirm(pending); };
  const timer = setTimeout(() => { timeout.abort(); cancel(); }, 90000);
  signal.addEventListener("abort", cancel, { once: true });
  let yes: boolean;
  try {
    yes = !signal.aborted && await requestConfirm(pending);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }

  const confirmationId = question.id;
  if (!yes || signal.aborted || timeout.signal.aborted) {
    // Release the slot even after the originating document disappears.
    // A lost dismissal expires on the daemon and can never run the command.
    void callFrontend(req, new AbortController().signal, { confirmationId, approved: false }).catch(() => {});
    if (timeout.signal.aborted) return { ok: false, error: "Confirmation timed out", reason: "timeout" };
    if (signal.aborted) return { ok: false, error: "Action cancelled", reason: "cancelled" };
    return { ok: false, error: "Action declined", reason: "declined" };
  }
  const { question: again, ...done } = await callFrontend(req, signal, { confirmationId, approved: true });
  if (again || done.asked) throw new Error("Action needs another confirmation");
  return done;
}
