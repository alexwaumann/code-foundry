import { confirmButtonLabel } from "@/api/command";
import { cancelled, declined, failed } from "@/api/pageFailure";
import { requestConfirm, withdrawConfirm, type ConfirmRequest } from "@/stores/confirm";

/** The question stood for 90 s. */
export const unanswered = failed("timeout", "the user did not answer in 90 s");

async function confirm(pending: ConfirmRequest, signal: AbortSignal) {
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

  if (timeout.signal.aborted) return unanswered;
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
