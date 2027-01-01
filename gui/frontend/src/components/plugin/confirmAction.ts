import { confirmButtonLabel, confirmWords } from "@/api/command";
import { cancelled, declined, failed } from "@/api/pageFailure";
import { onQuestionClose } from "@/stores/askedDialog";
import { questionShown, requestConfirm, type ConfirmRequest } from "@/stores/confirm";

// The dialog keeps no time of its own: a page's question waits for the user, and ends without them
// only when its page goes (signal) or the daemon ends it (onQuestionClose).
async function confirm(pending: ConfirmRequest, signal: AbortSignal, id: string) {
  const taken = new AbortController();
  const cancel = () => { taken.abort(); };
  signal.addEventListener("abort", cancel, { once: true });
  let closed: string | undefined;
  const stopClose = onQuestionClose(id, (said) => {
    const shown = questionShown(pending);
    closed = said;
    taken.abort();
    return shown;
  });
  let yes: boolean;
  try {
    yes = !signal.aborted && await requestConfirm(pending, taken.signal);
  } finally {
    signal.removeEventListener("abort", cancel);
    stopClose();
  }

  if (signal.aborted) return cancelled;
  if (closed !== undefined) return failed("unavailable", closed || "the question closed before the user answered");
  if (!yes) return declined;
  return null;
}

type Question = { id: string; caller: string; title: string; message: string; detail: string; label: string; tone: string };

export function confirmAction(command: string, question: Question, signal: AbortSignal) {
  const pending: ConfirmRequest = {
    guarded: true, caller: question.caller, ...confirmWords(question.title, question.message, question.detail),
    command, confirmLabel: confirmButtonLabel(question.title, question.label),
    ...(question.tone === "success" || question.tone === "neutral" ? { tone: question.tone } : {}),
  };
  return confirm(pending, signal, question.id);
}
