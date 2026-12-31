/**
 * The app's Request a Review dialog (components/pr/RequestReviewDialog.tsx): one per window, for
 * one pull request at a time. The palette's Request a Review on #142 opens it for the pull request
 * in front of the user (presentRequestReview), Request a Review… after a pick, and a caller's
 * pr.request-review with ask for the one it names (stores/views.ts), with the login it gives
 * picked already, such as the Pull Request page's "+" by Reviewers.
 *
 * The user picks several people there, and its main button asks each with a run of
 * pr.request-review, one after the other. Those asked are taken off the picked and put first in
 * the repository's recents; a refusal stays in the dialog with those it was about still picked,
 * so that the user can try again or take them off. Once all are asked the dialog closes with a
 * toast. A caller's ask hears who was asked (dialog.answered done, their logins), else the refusal
 * that the dialog showed as the user closed it, else declined. Kept here, not in the dialog, so
 * that a guarded confirm (a page's question) waits for it like for the app's other dialogs
 * (registerOwnDialog).
 */
import { create } from "zustand";
import type { ReviewerKindView } from "@/api/gh";
import { notify } from "@/lib/notify";
import { reviewerKey, type Reviewer } from "@/lib/pr/reviewerPick";
import { prRefOf, prRefOfTab, type PrRef } from "@/surfaces/pullrequestTarget";
import { answerAsked, onAskedClose, openAsked, type AskedDialog } from "./askedDialog";
import { runCommandForResult } from "./commands";
import { registerOwnDialog } from "./confirm";
import { getUiContext } from "./context";
import { addRecentReviewer } from "./reviewerRecents";

export interface RequestReviewOpen {
  pr: PrRef;
  /** Each opening's own: the dialog opened again starts afresh. */
  seq: number;
  /** The caller's ask that waits for this opening; null for none, and once it is answered. */
  asked: AskedDialog | null;
}

interface RequestReviewState {
  /** The last opening; kept while it closes, so that it is drawn until it is gone. */
  open: RequestReviewOpen | null;
  shown: boolean;
  /** Who the user picked and is not asked yet, in the order picked. */
  picked: readonly Reviewer[];
  /** Who this opening asked: its caller hears them. */
  done: readonly Reviewer[];
  /** The requests are being sent. */
  running: boolean;
  /** Why the last request was refused; null for none. */
  refusal: string | null;
}

export const useRequestReviewDialogStore = create<RequestReviewState>()(() => ({ open: null, shown: false, picked: [], done: [], running: false, refusal: null }));

registerOwnDialog(useRequestReviewDialogStore, (s) => s.shown);

let seq = 0;

const logins = (people: readonly Reviewer[]): string => people.map((p) => p.login).join(",");

/** Answers the caller of the opening there, which the user leaves: who it asked, else the refusal it shows, else declined. */
function settleAsk(): void {
  const s = useRequestReviewDialogStore.getState();
  const open = s.open;
  if (!open?.asked) return;
  if (s.done.length > 0) answerAsked(open.asked, "done", logins(s.done));
  else answerAsked(open.asked, s.refusal === null ? "declined" : "refused", s.refusal ?? undefined);
  useRequestReviewDialogStore.setState({ open: { ...open, asked: null } });
}

/** What a caller of the dialog gives it (all optional). */
export interface RequestReviewAsk {
  /** Somebody picked already: a login, or "org/team" with kind team. */
  login?: string;
  kind?: ReviewerKindView;
  asked?: AskedDialog | null;
}

/** Opens the dialog for pr, with what the caller gives (RequestReviewAsk). An opening that it replaces answers its caller. */
export function openRequestReviewDialog(pr: PrRef, opts: RequestReviewAsk = {}): void {
  settleAsk();
  seq += 1;
  const asked = opts.asked ?? null;
  const login = opts.login?.trim() ?? "";
  const picked: Reviewer[] = login === "" ? [] : [{ login, kind: opts.kind ?? (login.includes("/") ? "team" : "user"), name: "" }];
  useRequestReviewDialogStore.setState({ open: { pr, seq, asked }, shown: true, picked, done: [], running: false, refusal: null });
  // The caller went before the user answered: the dialog closes, and nobody hears it.
  onAskedClose(asked, () => {
    const s = useRequestReviewDialogStore.getState();
    if (s.open?.asked === asked) useRequestReviewDialogStore.setState({ open: { ...s.open, asked: null }, shown: false });
  });
}

/** The palette's Request a Review on #142: the dialog for the pull request in front of the user; false with none, so that the palette asks for the arguments. */
export function presentRequestReview(): boolean {
  const pr = prRefOf(getUiContext().activePullRequest ?? "");
  if (pr === null) return false;
  openRequestReviewDialog(pr);
  return true;
}

/** pr.request-review with ask (its ShowView): the dialog for the pull request that the call names, with its login picked. */
export function presentAskedRequestReview(params: Readonly<Record<string, string>> | undefined): void {
  const pr = prRefOfTab({ params: { slug: params?.repo ?? "", number: params?.number ?? "" } });
  const kind = params?.kind === "team" ? "team" : params?.kind === "user" ? "user" : undefined;
  openAsked(params, () => useRequestReviewDialogStore.getState().shown, (asked) => {
    if (pr === null) return "the call named no pull request";
    openRequestReviewDialog(pr, { ...(params?.login && { login: params.login }), ...(kind && { kind }), asked });
    return null;
  });
}

/**
 * Closes the dialog: the user's Cancel, Escape or a click outside. The caller hears what the
 * dialog did; requests on their way go on, and their end answers it.
 */
export function closeRequestReviewDialog(): void {
  if (!useRequestReviewDialogStore.getState().running) settleAsk();
  useRequestReviewDialogStore.setState({ shown: false });
}

/** Picks person, or takes them off the picked. Nothing while the requests are sent. */
export function toggleReviewer(person: Reviewer): void {
  const s = useRequestReviewDialogStore.getState();
  if (s.running || !s.shown) return;
  const key = reviewerKey(person);
  const picked = s.picked.some((p) => reviewerKey(p) === key) ? s.picked.filter((p) => reviewerKey(p) !== key) : [...s.picked, person];
  useRequestReviewDialogStore.setState({ picked });
}

const andList = (parts: readonly string[]): string => (parts.length < 2 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1) ?? ""}`);

/**
 * The main button: pr.request-review for each picked, one after the other. Each asked is taken
 * off the picked and put in the recents; the first refusal stays in the dialog. All asked: the
 * dialog closes with a toast, and its caller hears who. Closed meanwhile, the requests go on, a
 * refusal is toasted, and the end answers the caller. Opened again meanwhile, the new opening is
 * left alone: the old one's caller heard what it had done when it was replaced.
 */
export async function confirmRequestReview(): Promise<void> {
  const s = useRequestReviewDialogStore.getState();
  const open = s.open;
  if (!open || !s.shown || s.running || s.picked.length === 0) return;
  const mine = () => useRequestReviewDialogStore.getState().open?.seq === open.seq;
  useRequestReviewDialogStore.setState({ running: true, refusal: null });
  const asked: Reviewer[] = [];
  let refusal: string | null = null;
  for (const person of s.picked) {
    // Set by onError, which control flow does not follow.
    let failed = null as string | null;
    const res = await runCommandForResult(
      "pr.request-review",
      { repo: open.pr.slug, number: String(open.pr.number), login: person.login, kind: person.kind },
      {
        quiet: true,
        onError: (message) => {
          failed = message;
        },
        expected: () => true,
      },
    );
    if (res) {
      asked.push(person);
      addRecentReviewer(open.pr.slug, person);
      if (mine()) useRequestReviewDialogStore.setState((now) => ({ picked: now.picked.filter((p) => reviewerKey(p) !== reviewerKey(person)), done: [...now.done, person] }));
    } else refusal ??= failed ?? `Could not ask ${person.login}`;
  }
  if (!mine()) {
    if (refusal !== null) notify({ level: "error", title: "Could not request a review", description: refusal });
    return;
  }
  useRequestReviewDialogStore.setState({ running: false, refusal });
  const shown = useRequestReviewDialogStore.getState().shown;
  if (refusal !== null) {
    if (!shown) {
      notify({ level: "error", title: "Could not request a review", description: refusal });
      settleAsk();
    }
    return;
  }
  notify({ level: "success", title: asked.length === 1 ? "Requested a review" : "Requested reviews", description: `From ${andList(asked.map((p) => p.login))} on #${String(open.pr.number)}` });
  closeRequestReviewDialog();
}
