/**
 * The app's review dialog (components/pr/ReviewDialog.tsx): one per window, for one pull
 * request at a time, and each pull request's unsent review (verdict and text). The palette's
 * Review #142 opens it for the pull request in front of the user (presentReview); it runs
 * pr.review itself, as the question pr.review would ask (`asked`), and shows a refusal in place.
 * Registered with registerOwnDialog, so that a page's guarded question waits for it.
 *
 * The draft outlives the dialog: Cancel, Escape, Open diff and a refusal keep the text for the
 * next open; only a posted review clears it. A refusal stays until the next try or until the
 * pull request changes (reviewFacts). Closed while its review is sent, the dialog lets it run,
 * and a refusal that nothing shows then is toasted.
 */
import { create } from "zustand";
import { notify } from "@/lib/notify";
import type { Verdict } from "@/lib/pr/review";
import { prRefOf, type PrRef } from "@/surfaces/pullrequestTarget";
import { runCommandForResult } from "./commands";
import { registerOwnDialog } from "./confirm";
import { getUiContext } from "./context";
import { pullRequestDetail, pullRequestKey } from "./gh";

export interface ReviewDraft {
  /** The verdict the user picked; null: none yet, so the dialog opens on initialVerdict's. */
  verdict: Verdict | null;
  text: string;
}

export interface ReviewDialogOpen {
  pr: PrRef;
  /**
   * The head commit the reviewer was shown, which the review is of; "" for none, when the
   * dialog's first read gives it. One that is not the pull request's head now is said at once.
   */
  head: string;
  /** Each opening's own: a dialog for the same pull request opened again starts afresh. */
  seq: number;
}

interface ReviewDialogState {
  /** The last opening; kept while it closes, so that it is drawn until it is gone. */
  open: ReviewDialogOpen | null;
  /** It shows. */
  shown: boolean;
  /** The verdict being sent. */
  running: Verdict | null;
  /** The last refusal, and the facts of the pull request it was about (reviewFacts). */
  refusal: { message: string; facts: string } | null;
  /** Unsent reviews by pullRequestKey. */
  drafts: Readonly<Record<string, ReviewDraft>>;
}

export const useReviewDialogStore = create<ReviewDialogState>()(() => ({ open: null, shown: false, running: null, refusal: null, drafts: {} }));

registerOwnDialog(useReviewDialogStore, (s) => s.shown);

let seq = 0;

const EMPTY: ReviewDraft = { verdict: null, text: "" };

/** ref's unsent review; an empty one when it has none. */
export function reviewDraft(s: Pick<ReviewDialogState, "drafts">, ref: PrRef): ReviewDraft {
  return s.drafts[pullRequestKey(ref.slug, ref.number)] ?? EMPTY;
}

/**
 * Opens the review dialog for pr. `head`: the commit the caller was shown (the detail's when
 * left out); `verdict`: the caller's pick, else the draft's when its text is worth keeping, else
 * the dialog's initialVerdict.
 */
export function openReviewDialog(pr: PrRef, opts: { head?: string; verdict?: Verdict } = {}): void {
  seq += 1;
  const key = pullRequestKey(pr.slug, pr.number);
  const head = opts.head ?? pullRequestDetail(key)?.pullRequest.headSha ?? "";
  useReviewDialogStore.setState((s) => {
    const was = s.drafts[key] ?? EMPTY;
    const verdict = opts.verdict ?? (was.text.trim() !== "" ? was.verdict : null);
    return { open: { pr, head, seq }, shown: true, running: null, refusal: null, drafts: { ...s.drafts, [key]: { verdict, text: was.text } } };
  });
}

/** Closes the dialog; the draft stays, and a review it sent runs on. */
export function closeReviewDialog(): void {
  if (useReviewDialogStore.getState().shown) useReviewDialogStore.setState({ shown: false, refusal: null });
}

export function setReviewDraft(ref: PrRef, draft: Partial<ReviewDraft>): void {
  const key = pullRequestKey(ref.slug, ref.number);
  useReviewDialogStore.setState((s) => ({ drafts: { ...s.drafts, [key]: { ...EMPTY, ...s.drafts[key], ...draft } } }));
}

/** Forgets ref's draft (its review was posted). */
function clearReviewDraft(ref: PrRef): void {
  const key = pullRequestKey(ref.slug, ref.number);
  useReviewDialogStore.setState((s) => {
    const { [key]: _gone, ...rest } = s.drafts;
    return { drafts: rest };
  });
}

/**
 * The palette's Review #142: the review dialog for the pull request in front of the user (the
 * focused tab's, or the thread's one open pull request: stores/context.ts), which the row
 * names. false with none, so that the palette asks for the arguments.
 */
export function presentReview(): boolean {
  const pr = prRefOf(getUiContext().activePullRequest ?? "");
  if (pr === null) return false;
  openReviewDialog(pr);
  return true;
}

/**
 * The dialog's confirm: pr.review with the verdict and text, of `head` (the commit the reviewer
 * was shown). The dialog asked, so the daemon does not ask again. On success it closes, the
 * draft goes and the daemon's message is toasted; a refusal stays in the dialog, about the pull
 * request as it was (`facts`). A second press while one runs sends nothing.
 */
export async function confirmReview(verdict: Verdict, text: string, head: string, facts: string): Promise<void> {
  const s = useReviewDialogStore.getState();
  const open = s.open;
  if (!open || !s.shown || s.running !== null) return;
  useReviewDialogStore.setState({ running: verdict, refusal: null });
  const failed: { message: string | null } = { message: null };
  const args: Record<string, string> = { repo: open.pr.slug, number: String(open.pr.number), verdict, head };
  if (text.trim() !== "") args.body = text;
  const res = await runCommandForResult("pr.review", args, {
    quiet: true,
    asked: true,
    onError: (message) => {
      failed.message = message;
    },
    expected: () => true,
  });
  const now = useReviewDialogStore.getState();
  // Opened again since, the dialog is another's: what it runs is its own.
  const ours = now.open?.seq === open.seq;
  const still = ours && now.shown;
  if (res) {
    clearReviewDraft(open.pr);
    notify({ level: "success", title: res.message || `Reviewed #${String(open.pr.number)}` });
    if (still) useReviewDialogStore.setState({ shown: false, running: null, refusal: null });
    else if (ours) useReviewDialogStore.setState({ running: null });
    return;
  }
  if (still) {
    useReviewDialogStore.setState({ running: null, refusal: failed.message === null ? null : { message: failed.message, facts } });
    return;
  }
  if (ours) useReviewDialogStore.setState({ running: null });
  if (failed.message !== null) notify({ level: "error", title: `Could not review #${String(open.pr.number)}`, description: failed.message });
}
