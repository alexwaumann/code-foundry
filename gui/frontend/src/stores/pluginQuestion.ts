/**
 * A plugin's or a trusted page's question (dialog.show, internal/command/dialog_show.go). The daemon
 * keeps the questions in one line and hands this window one at a time, in a ShowView with its id,
 * title, subtitle, text, notice, buttons and how it closes. It waits its turn behind any dialog that
 * is up (ask, guarded and persistent), but for a child (`child`), a page's question over its own
 * dialog, which comes over it at once. The answer is the id of the button that the user pressed (dialog.answered
 * done), or declined with how they closed it. The daemon takes it back with dialog.close when the
 * plugin or its page went, or its window was away.
 */
import { currentClientId } from "@/api/events";
import type { DialogNotice } from "@/pagelib/operations";
import { answerAsked, couldNotShow, onQuestionClose } from "./askedDialog";
import { ask, questionShown, type QuestionButton, type QuestionOptions } from "./confirm";

/** Shows the question that the ShowView names, in the window it names. */
export function showQuestion(params: Readonly<Record<string, string>> | undefined): void {
  const id = params?.id ?? "";
  const window = currentClientId();
  if (!id || !window || params?.window !== window) return;
  const asked = { id, window };
  const notice = noticeOf(params.notice);
  const options: QuestionOptions = {
    title: params.title ?? "",
    buttons: buttonsOf(params.buttons),
    ...(params.text && { text: params.text }),
    ...(params.subtitle && { subtitle: params.subtitle }),
    ...(notice && { notice }),
    ...(params.cancelLabel && { cancelLabel: params.cancelLabel }),
    ...(params.position === "center" && { position: "center" as const }),
    ...(params.dismissOnEscape === "false" && { dismissOnEscape: false }),
    ...(params.dismissOnOutsideClick === "false" && { dismissOnOutsideClick: false }),
  };
  const taken = new AbortController();
  // Taken back: down without an answer, and said to have been on screen only if it was.
  const unregister = onQuestionClose(id, () => {
    const shown = questionShown(options);
    taken.abort();
    return shown;
  });
  ask(options, { guarded: true, persistent: true, ...(params.child === "true" && { child: true }), signal: taken.signal }).then(
    (r) => {
      unregister();
      if (taken.signal.aborted) return;
      if (r.status === "resolved") answerAsked(asked, "done", r.data.button);
      else answerAsked(asked, "declined", r.reason);
    },
    (err: unknown) => {
      unregister();
      couldNotShow(asked, err instanceof Error ? err.message : String(err));
    },
  );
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

const tones = new Set<string>(["info", "success", "warning", "error"]);

/** The notice as the daemon wrote it, which it checked, or none. */
function noticeOf(json: string | undefined): DialogNotice | undefined {
  if (!json) return undefined;
  try {
    const { tone, text } = JSON.parse(json) as Record<string, unknown>;
    return typeof tone === "string" && tones.has(tone) && typeof text === "string" && text ? { tone: tone as DialogNotice["tone"], text } : undefined;
  } catch {
    return undefined;
  }
}
