/**
 * What a thread needs the user for, as the daemon decides it (internal/store/thread/needs.go):
 * from its status alone, nothing when its transcript is gone or it is archived, and nothing for
 * one snoozed or saved unless it waits for an answer. The window counts every place from it.
 */
import { ThreadStatus } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";

/** The thread's fields that its need follows. */
export interface NeedsOf {
  status: ThreadStatus;
  statusReason: string;
  transcriptMissing: boolean;
  archivedAt: Date | null;
  snoozedUntil: Date | null;
  savedAt: Date | null;
  /** Thread.AppAskShown: its status shows a request of the app's own (mock/requests.ts). */
  appAskShown?: boolean;
}

/** needOf: the need a reason of NEEDS_ATTENTION stands for, old rows' screen dialogs as they were read then. */
function needOf(reason: string): string {
  switch (reason.split(":")[0]?.trim()) {
    case "permission":
    case "waiting for approval":
    case "plan":
    case "trust":
      return "permission";
    case "question":
    case "waiting for input":
      return "question";
    case "finished":
      return "done";
    case "error":
      return "failed";
    case "snooze ended":
      return "woke";
    case "budget reached":
      return "budget";
    default:
      return "other";
  }
}

/** Need.Answer: a permission, a question or a request waits for the user's answer. */
const answers = (n: string) => n === "permission" || n === "question" || n === "request";

/** Thread.Needs, with needs_answer: "" and false when it needs nothing. */
export function threadNeeds(s: NeedsOf): { needs: string; needsAnswer: boolean } {
  if (s.status !== ThreadStatus.NEEDS_ATTENTION || s.transcriptMissing || s.archivedAt !== null) return { needs: "", needsAnswer: false };
  let n = needOf(s.statusReason);
  if (n === "permission" && s.appAskShown === true) n = "request";
  if ((s.snoozedUntil !== null || s.savedAt !== null) && !answers(n)) return { needs: "", needsAnswer: false };
  return { needs: n, needsAnswer: answers(n) };
}
