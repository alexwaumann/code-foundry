import { confirmButtonLabel } from "@/api/command";
import { cancelled, declined } from "@/api/pageFailure";
import { requestConfirm, withdrawConfirm, type ConfirmRequest } from "@/stores/confirm";

// The dialog keeps no time of its own: a page's question ends at the daemon's time, which
// runPageAct follows (PageAskView.expiresAtMs) and which ends the dialog through signal.
async function confirm(pending: ConfirmRequest, signal: AbortSignal) {
  const cancel = () => { withdrawConfirm(pending); };
  signal.addEventListener("abort", cancel, { once: true });
  let yes: boolean;
  try {
    yes = !signal.aborted && await requestConfirm(pending);
  } finally {
    signal.removeEventListener("abort", cancel);
  }

  if (signal.aborted) return cancelled;
  if (!yes) return declined;
  return null;
}

type Question = { caller: string; title: string; message: string; label: string; tone: string };

export function confirmAction(command: string, question: Question, signal: AbortSignal) {
  const pending: ConfirmRequest = {
    guarded: true, caller: question.caller, title: question.title, message: question.message,
    command, confirmLabel: confirmButtonLabel(question.title, question.label),
    ...(question.tone === "success" || question.tone === "neutral" ? { tone: question.tone } : {}),
  };
  return confirm(pending, signal);
}
