import { create } from "zustand";
import { registerOwnDialog } from "./confirm";
import type { UiContextView } from "@/api/command";
import type { TaskKind } from "@/lib/pr/readiness";
import type { PrRef } from "@/surfaces/pullrequestTarget";
import { answerAsked, onAskedClose, type AskedDialog } from "./askedDialog";
import { getUiContext } from "./context";
import { pullRequestKey } from "./gh";

/**
 * The dialog that asks which thread a pull request is for (components/plugin/ThreadDialog.tsx):
 * thread.pr.link's Link to thread, and pr.task's, which asks where a task goes or, for ask, the
 * question. A call with ask opens it (stores/views.ts), mostly a page's of the pull request: the
 * daemon checks that page again at the user's answer, and closes the dialog when it goes
 * (internal/command/dialog.go, Guarded). The question that the user typed for ask outlives the
 * dialog, as the review and comment dialogs keep their drafts (stores/prTextDialog.ts): closed
 * unsent, however it closed, the next open for that pull request has it; only a thread started
 * with it clears it, and only while it is still what was sent.
 */
export type PrThreadIntent = { caller: string; pr: PrRef } & (
  | { operation: "ask" | "explain" | "fix" | "link" }
  | { operation: "task"; kind: TaskKind }
);

interface PrThreadDialogState {
  intent: PrThreadIntent | null;
  /** The thread of the caller's context, for which the dialog offers what pr.get's work names; null for none. */
  thread: string | null;
  /** The caller's ask that waits for the dialog. */
  asked: AskedDialog | null;
  /** Incremented on every open, so the dialog's body starts fresh. */
  seq: number;
  /** Each pull request's unsent question for ask, by pullRequestKey. */
  questions: Readonly<Record<string, string>>;
}

export const usePrThreadDialogStore = create<PrThreadDialogState>()(() => ({ intent: null, thread: null, asked: null, seq: 0, questions: {} }));
// A page's guarded question waits while it is open, as for the app's other dialogs.
registerOwnDialog(usePrThreadDialogStore, (s) => s.intent !== null);

/** A run of the dialog's command: the answer to the caller's ask, in the context of the caller's thread. */
export interface AskedRun {
  asked: AskedDialog | null;
  ctx: UiContextView;
  /** Hears why the run failed, for a dialog that says it in place. */
  onError?: (message: string) => void;
}

const taskKinds: readonly string[] = ["review", "checks", "changes", "conversations", "conflicts", "behind"] satisfies TaskKind[];
/** pr.task's kinds that start a thread of their own, and the dialog that asks for each. */
const ownThread: Readonly<Record<string, "ask" | "explain" | "fix">> = { ask: "ask", explain: "explain", findings: "fix" };

/** What a ShowView of thread.pr.link or pr.task asks, null for params that name no pull request or kind. */
export function prThreadIntent(view: string, params: Readonly<Record<string, string>> | undefined): PrThreadIntent | null {
  const number = Number(params?.number ?? "");
  const slug = params?.repo ?? "";
  if (!slug || !Number.isSafeInteger(number) || number <= 0) return null;
  const pr = { slug, number }, caller = params?.caller ?? "";
  if (view === "thread.pr.link") return { pr, caller, operation: "link" };
  const kind = params?.kind ?? "";
  if (taskKinds.includes(kind)) return { pr, caller, operation: "task", kind: kind as TaskKind };
  const own = ownThread[kind];
  return own ? { pr, caller, operation: own } : null;
}

/** Opens the dialog for intent, for the caller's thread. An ask it was open for is answered: the user opened it for another. */
export function openPrThreadDialog(intent: PrThreadIntent, thread: string | null, asked: AskedDialog | null): void {
  declineAsk();
  usePrThreadDialogStore.setState((s) => ({ intent, thread, asked, seq: s.seq + 1 }));
  onAskedClose(asked, () => {
    if (usePrThreadDialogStore.getState().asked === asked) usePrThreadDialogStore.setState({ intent: null, asked: null });
  });
}

/** The user's Cancel, Escape or a click outside, which the caller hears as declined. */
export function closePrThreadDialog(): void {
  declineAsk();
  usePrThreadDialogStore.setState({ intent: null });
}

/** The dialog's run answered the caller: it closes, and nobody is told more. */
export function finishPrThreadDialog(asked: AskedDialog | null): void {
  if (usePrThreadDialogStore.getState().asked === asked) usePrThreadDialogStore.setState({ intent: null, asked: null });
}

/** pr's unsent question, "" for none. */
export function prQuestion(s: Pick<PrThreadDialogState, "questions">, pr: PrRef): string {
  return s.questions[pullRequestKey(pr.slug, pr.number)] ?? "";
}

/** Keeps what the user typed as pr's question. */
export function setPrQuestion(pr: PrRef, text: string): void {
  const key = pullRequestKey(pr.slug, pr.number);
  usePrThreadDialogStore.setState((s) => {
    const { [key]: _was, ...rest } = s.questions;
    return { questions: text === "" ? rest : { ...rest, [key]: text } };
  });
}

/** Forgets pr's question, a thread started with it, unless the user wrote on since `sent`. */
export function clearPrQuestion(pr: PrRef, sent: string): void {
  if (prQuestion(usePrThreadDialogStore.getState(), pr) === sent) setPrQuestion(pr, "");
}

/** A run's options for runCommandForResult: none without one. */
export function askedOptions(run: AskedRun | undefined): { ctx?: UiContextView; onError?: (message: string) => void } {
  return run ? { ctx: run.ctx, ...(run.onError && { onError: run.onError }) } : {};
}

/** The run of the dialog that is open, with onError. */
export function askedRun(onError?: (message: string) => void): AskedRun {
  const { asked, thread } = usePrThreadDialogStore.getState();
  return { asked, ctx: { ...getUiContext(), activeThreadId: thread ?? "" }, ...(onError && { onError }) };
}

function declineAsk(): void {
  const { asked } = usePrThreadDialogStore.getState();
  if (!asked) return;
  usePrThreadDialogStore.setState({ asked: null });
  answerAsked(asked, "declined");
}
