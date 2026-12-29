/**
 * The app's review dialog (components/pr/ReviewDialog.tsx): one per window, for one pull
 * request at a time, and each pull request's unsent review (verdict and text). The palette's
 * Review #142 opens it for the pull request in front of the user (presentReview), and a caller's
 * pr.review with ask for the one it names (stores/views.ts); it runs pr.review itself, as the
 * question pr.review would ask (`asked`), and shows a refusal in place. The run that a caller's
 * ask waits for carries its dialog and window (askedArgs), so that the daemon answers the caller
 * with its result. Closed, the dialog answers that caller: with the refusal it showed (refused),
 * else declined; closed while its review is sent, the review's end answers it. Registered with
 * registerOwnDialog, so that a page's guarded question waits for it.
 *
 * The draft outlives the dialog: Cancel, Escape, Open diff and a refusal keep the text for the
 * next open; only a posted review clears it, and only while the draft is still what was sent. A
 * refusal stays until the next try or until the pull request changes (reviewFacts). Closed while
 * its review is sent, the dialog lets it run, and a refusal that nothing shows then is toasted. A
 * review belongs to its pull request, not to one opening: the dialog opened again for it
 * meanwhile shows it sending, sends no second one, and takes its outcome; a later caller's ask
 * there hears that an earlier try sent it (unavailable), since the user closed nothing.
 */
import { create } from "zustand";
import { notify } from "@/lib/notify";
import { answerAsked, askedArgs, couldNotShow, onAskedClose, openAsked, type AskedDialog } from "./askedDialog";
import { VERDICTS, type Verdict } from "@/lib/pr/review";
import { prRefOf, prRefOfTab, type PrRef } from "@/surfaces/pullrequestTarget";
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
  /** The caller's ask that waits for this opening; null for none, and once it is answered. */
  asked: AskedDialog | null;
  /** The palette opened it: it has Pick another (stores/prPick.ts). Never for a caller's ask. */
  repick: boolean;
}

interface ReviewDialogState {
  /** The last opening; kept while it closes, so that it is drawn until it is gone. */
  open: ReviewDialogOpen | null;
  /** It shows. */
  shown: boolean;
  /** The verdict being sent for each pull request (pullRequestKey), and the opening that sent it. */
  running: Readonly<Record<string, { verdict: Verdict; seq: number }>>;
  /** The last refusal, and the facts of the pull request it was about (reviewFacts). */
  refusal: { message: string; facts: string } | null;
  /** Unsent reviews by pullRequestKey. */
  drafts: Readonly<Record<string, ReviewDraft>>;
}

export const useReviewDialogStore = create<ReviewDialogState>()(() => ({ open: null, shown: false, running: {}, refusal: null, drafts: {} }));

registerOwnDialog(useReviewDialogStore, (s) => s.shown);

let seq = 0;

const EMPTY: ReviewDraft = { verdict: null, text: "" };

/** ref's unsent review; an empty one when it has none. */
export function reviewDraft(s: Pick<ReviewDialogState, "drafts">, ref: PrRef): ReviewDraft {
  return s.drafts[pullRequestKey(ref.slug, ref.number)] ?? EMPTY;
}

/** What a caller of the review dialog gives it (all optional). */
export interface ReviewAsk {
  /** The commit the caller was shown, which the review is of; else the detail's, or the one it reads first. */
  head?: string;
  /** The caller's verdict, picked first, unless the user picked one with text of theirs. */
  verdict?: Verdict;
  /** The caller's text, which an empty box starts with: text the user wrote wins. */
  body?: string;
  /** The caller's ask that waits for the dialog. */
  asked?: AskedDialog | null;
  /** The palette opens it: it has Pick another. */
  repick?: boolean;
}

/**
 * Opens the review dialog for pr, with what the caller gives (ReviewAsk). The user's own text, and
 * the verdict they picked with it, win over the caller's, which fill only an empty draft. Else the
 * verdict is the dialog's initialVerdict. An opening that it replaces answers its caller.
 */
export function openReviewDialog(pr: PrRef, opts: ReviewAsk = {}): void {
  settleAsk(null);
  seq += 1;
  const key = pullRequestKey(pr.slug, pr.number);
  const head = opts.head ?? pullRequestDetail(key)?.pullRequest.headSha ?? "";
  const asked = opts.asked ?? null;
  useReviewDialogStore.setState((s) => {
    const was = s.drafts[key] ?? EMPTY;
    // A verdict picked with no text is not kept (the next open starts on the dialog's own).
    const mine = was.text.trim() !== "";
    const text = mine ? was.text : (opts.body ?? was.text);
    const verdict = (mine ? was.verdict : null) ?? opts.verdict ?? null;
    return { open: { pr, head, seq, asked, repick: asked === null && opts.repick === true }, shown: true, refusal: null, drafts: { ...s.drafts, [key]: { verdict, text } } };
  });
  // The caller went before the user answered: the dialog closes, the draft stays, and nobody hears it.
  onAskedClose(asked, () => {
    const s = useReviewDialogStore.getState();
    if (s.open?.asked === asked) useReviewDialogStore.setState({ open: { ...s.open, asked: null }, shown: false, refusal: null });
  });
}

/** The verdict being sent for ref, or null. */
export function reviewRunning(s: Pick<ReviewDialogState, "running">, ref: PrRef): Verdict | null {
  return s.running[pullRequestKey(ref.slug, ref.number)]?.verdict ?? null;
}

/**
 * Answers the ask of the opening there, which the user leaves: with the refusal that it showed
 * (refused), else declined. One whose review is being sent is answered by its end (confirmReview).
 */
function settleAsk(refused: string | null): void {
  const s = useReviewDialogStore.getState();
  const open = s.open;
  if (!open?.asked || s.running[pullRequestKey(open.pr.slug, open.pr.number)]?.seq === open.seq) return;
  answerAsked(open.asked, refused === null ? "declined" : "refused", refused ?? undefined);
  useReviewDialogStore.setState({ open: { ...open, asked: null } });
}

/** Answers the ask of the opening there, whose work an earlier try did: why, as unavailable (couldNotShow). */
function overtaken(why: string): void {
  const open = useReviewDialogStore.getState().open;
  if (!open?.asked) return;
  couldNotShow(open.asked, why);
  useReviewDialogStore.setState({ open: { ...open, asked: null } });
}

/** Whether the dialog shows the pull request `key` now. */
function showing(s: ReviewDialogState, key: string): boolean {
  return s.shown && s.open !== null && pullRequestKey(s.open.pr.slug, s.open.pr.number) === key;
}

function setRunning(key: string, what: { verdict: Verdict; seq: number } | null): void {
  useReviewDialogStore.setState((s) => {
    const { [key]: _was, ...rest } = s.running;
    return { running: what === null ? rest : { ...rest, [key]: what } };
  });
}

/**
 * Closes the dialog; the draft stays, and a review it sent runs on. A caller's ask hears the
 * refusal that the dialog shows (`refused`), else declined.
 */
export function closeReviewDialog(refused: string | null = null): void {
  if (!useReviewDialogStore.getState().shown) return;
  settleAsk(refused);
  useReviewDialogStore.setState({ shown: false, refusal: null });
}

export function setReviewDraft(ref: PrRef, draft: Partial<ReviewDraft>): void {
  const key = pullRequestKey(ref.slug, ref.number);
  useReviewDialogStore.setState((s) => ({ drafts: { ...s.drafts, [key]: { ...EMPTY, ...s.drafts[key], ...draft } } }));
}

/** Forgets ref's draft, its review posted, unless the user wrote on since `sent`; whether it did. */
function clearReviewDraft(ref: PrRef, sent: string): boolean {
  const key = pullRequestKey(ref.slug, ref.number);
  const s = useReviewDialogStore.getState();
  if ((s.drafts[key]?.text ?? "") !== sent) return false;
  const { [key]: _gone, ...rest } = s.drafts;
  useReviewDialogStore.setState({ drafts: rest });
  return true;
}

/**
 * The palette's Review #142: the review dialog for the pull request in front of the user (the
 * focused tab's, or the thread's one open pull request: stores/context.ts), which the row
 * names, with Pick another. false with none, so that the palette asks for the arguments.
 */
export function presentReview(): boolean {
  const pr = prRefOf(getUiContext().activePullRequest ?? "");
  if (pr === null) return false;
  openReviewDialog(pr, { repick: true });
  return true;
}

/**
 * pr.review with ask (its ShowView): the dialog for the pull request that the call names, with
 * what it gave filled in. A caller that waits names this window (stores/askedDialog).
 */
export function presentAskedReview(params: Readonly<Record<string, string>> | undefined): void {
  const pr = prRefOfTab({ params: { slug: params?.repo ?? "", number: params?.number ?? "" } });
  const verdict = VERDICTS.find((v) => v === params?.verdict);
  openAsked(params, () => useReviewDialogStore.getState().shown, (asked) => {
    if (pr === null) return "the call named no pull request";
    openReviewDialog(pr, { ...(params?.head && { head: params.head }), ...(verdict && { verdict }), ...(params?.body !== undefined && { body: params.body }), asked });
    return null;
  });
}

/**
 * The dialog's confirm: pr.review with the verdict and text, of `head` (the commit the reviewer
 * was shown). The dialog asked, so the daemon does not ask again. On success it closes, the
 * draft goes and the daemon's message is toasted; a refusal stays in the dialog, about the pull
 * request as it was (`facts`). A second press while one runs for that pull request sends
 * nothing, also from the dialog opened again for it. A caller's ask hears the result from the
 * daemon; a refusal that its opening no longer shows is told to it here (refused).
 */
export async function confirmReview(verdict: Verdict, text: string, head: string, facts: string): Promise<void> {
  const s = useReviewDialogStore.getState();
  const open = s.open;
  if (!open || !s.shown) return;
  const key = pullRequestKey(open.pr.slug, open.pr.number);
  if (s.running[key]) return;
  setRunning(key, { verdict, seq: open.seq });
  useReviewDialogStore.setState({ refusal: null });
  const { asked } = open;
  const failed: { message: string | null } = { message: null };
  const args: Record<string, string> = { repo: open.pr.slug, number: String(open.pr.number), verdict, head, ...askedArgs(asked) };
  if (text.trim() !== "") args.body = text;
  const res = await runCommandForResult("pr.review", args, {
    quiet: true,
    asked: true,
    onError: (message) => {
      failed.message = message;
    },
    expected: () => true,
  });
  setRunning(key, null);
  const now = useReviewDialogStore.getState();
  // The opening that sent it is still the one there, shown or closed meanwhile.
  const mine = now.open?.seq === open.seq;
  // The dialog that shows this pull request now, the one that sent it or opened again for it,
  // takes the outcome; another pull request's is left alone.
  const here = showing(now, key);
  if (res) {
    const cleared = clearReviewDraft(open.pr, text);
    notify({ level: "success", title: res.message || `Reviewed #${String(open.pr.number)}` });
    // The daemon answered the caller with this run.
    if (mine && now.open && asked) useReviewDialogStore.setState({ open: { ...now.open, asked: null } });
    // Opened again and written on while it was sent, the dialog stays with what is new. Opened
    // again for a later caller and not written on, the user closed nothing: it hears that an
    // earlier try sent the review (unavailable), not a no.
    if (here && cleared && !mine) overtaken(`#${String(open.pr.number)} was reviewed by an earlier try`);
    if (here && cleared) closeReviewDialog();
    return;
  }
  // Still in place for the caller to wait on, or told to it now that nothing shows it.
  if (asked && !(here && mine)) {
    answerAsked(asked, failed.message === null ? "declined" : "refused", failed.message ?? undefined);
    const after = useReviewDialogStore.getState().open;
    if (mine && after) useReviewDialogStore.setState({ open: { ...after, asked: null } });
  }
  if (here) {
    useReviewDialogStore.setState({ refusal: failed.message === null ? null : { message: failed.message, facts } });
    return;
  }
  if (failed.message !== null) notify({ level: "error", title: `Could not review #${String(open.pr.number)}`, description: failed.message });
}
