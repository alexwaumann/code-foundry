/**
 * A plugin's question (dialog.show, internal/command/dialog_show.go). The daemon keeps the questions
 * in one line and hands this window one at a time, in a ShowView with its id, title, text and
 * buttons. It waits its turn behind any dialog that is up (requestQuestion), and the answer is the
 * id of the button that the user pressed (dialog.answered done), or declined when they closed it.
 * The daemon takes it back with dialog.close when the plugin or its page went, or its window was away.
 */
import { currentClientId } from "@/api/events";
import { answerAsked, onQuestionClose } from "./askedDialog";
import { confirmShown, requestQuestion, withdrawConfirm, type QuestionButton } from "./confirm";

/** Shows the question that the ShowView names, in the window it names. */
export function showQuestion(params: Readonly<Record<string, string>> | undefined): void {
  const id = params?.id ?? "";
  const window = currentClientId();
  if (!id || !window || params?.window !== window) return;
  const asked = { id, window };
  const req = { title: params.title ?? "", message: params.text ?? "", markdown: true, buttons: buttonsOf(params.buttons), guarded: true as const, confirmLabel: "" };
  let taken = false;
  // Taken back: down without an answer, and said to have been on screen only if it was.
  const unregister = onQuestionClose(id, () => {
    const shown = confirmShown(req);
    taken = true;
    withdrawConfirm(req);
    return shown;
  });
  void requestQuestion(req).then((button) => {
    unregister();
    if (!taken) answerAsked(asked, button === null ? "declined" : "done", button ?? undefined);
  });
}

/** The buttons as the daemon wrote them, which it checked: none of what it did not. */
function buttonsOf(json: string | undefined): QuestionButton[] {
  try {
    const all = JSON.parse(json ?? "[]") as unknown;
    if (!Array.isArray(all)) return [];
    return all.flatMap((b: unknown) => {
      if (typeof b !== "object" || b === null) return [];
      const { id, label, destructive } = b as Record<string, unknown>;
      return typeof id === "string" && typeof label === "string" ? [{ id, label, destructive: destructive === true }] : [];
    });
  } catch {
    return [];
  }
}
