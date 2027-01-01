/**
 * What of the app's Request a Review dialog (components/pr/RequestReviewDialog.tsx) outlives its
 * opening: the requests its main button sends, one run of pr.request-review per person picked, one
 * after the other, which go on when it closes. They belong to the opening that sent them, not to
 * the pull request: the dialog opened again meanwhile is left alone.
 *
 * Each person asked is put first in the repository's recents, and the opening that shows takes them
 * off its picked. A refusal stays in that dialog with those it was about still picked, so that the
 * user can try again or take them off. Once all are asked the dialog closes with a toast. A
 * caller's ask hears who was asked (done, their logins), else the refusal that the dialog showed as
 * the user closed it, else declined; closed while the requests are sent, their end answers it, and
 * a refusal that nothing shows then is toasted.
 */
import { notify } from "@/lib/notify";
import type { Reviewer } from "@/lib/pr/reviewerPick";
import type { PrRef } from "@/surfaces/pullrequestTarget";
import type { AskedAnswer } from "./askedOpenDialog";
import { runCommandForResult } from "./commands";
import { addRecentReviewer } from "./reviewerRecents";

/** The opening that shows now, and how it takes what its requests do. */
export interface RequestReviewShowing {
  opening: number;
  /** person was asked: off the picked, among those its caller hears. */
  asked: (person: Reviewer) => void;
  /** The requests ended: with the first refusal, which stays in it, or none, and it closes. */
  ended: (refusal: string | null) => void;
}

/** One at a time: the window has one Request a Review dialog open. */
let showing: RequestReviewShowing | null = null;

/** The dialog shows (while it is open); returns the way to say that it no longer does. */
export function showRequestReview(shows: RequestReviewShowing): () => void {
  showing = shows;
  return () => {
    if (showing === shows) showing = null;
  };
}

/** Logins as a caller hears them. */
export const reviewerLogins = (people: readonly Reviewer[]): string => people.map((p) => p.login).join(",");

const andList = (parts: readonly string[]): string => (parts.length < 2 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1) ?? ""}`);

/** The opening whose main button sends: its number, its pull request, the caller's ask it answers, and whom it asked before. */
export interface RequestReviewOpening {
  opening: number;
  pr: PrRef;
  asked: AskedAnswer | null;
  done: readonly Reviewer[];
}

/**
 * The main button: pr.request-review for each picked, one after the other. All asked: a toast, the
 * caller hears who, and the dialog that sent them closes. The first refusal stays in that dialog,
 * or is toasted when it no longer shows, and then the caller hears who was asked, else the refusal.
 */
export async function confirmRequestReview(from: RequestReviewOpening, picked: readonly Reviewer[]): Promise<void> {
  const { pr, asked } = from;
  const here = () => (showing?.opening === from.opening ? showing : null);
  // Their end answers the caller, also once the dialog has closed.
  asked?.hold(true);
  const done = [...from.done];
  const now: Reviewer[] = [];
  let refusal: string | null = null;
  for (const person of picked) {
    // Set by onError, which control flow does not follow.
    let failed = null as string | null;
    const res = await runCommandForResult(
      "pr.request-review",
      { repo: pr.slug, number: String(pr.number), login: person.login, kind: person.kind },
      {
        quiet: true,
        onError: (message) => {
          failed = message;
        },
        expected: () => true,
      },
    );
    if (res) {
      now.push(person);
      done.push(person);
      addRecentReviewer(pr.slug, person);
      here()?.asked(person);
    } else refusal ??= failed ?? `Could not ask ${person.login}`;
  }
  asked?.hold(false);
  const shows = here();
  if (refusal !== null) {
    if (shows) {
      shows.ended(refusal);
      return;
    }
    notify({ level: "error", title: "Could not request a review", description: refusal });
    if (done.length > 0) asked?.answer("done", reviewerLogins(done));
    else asked?.answer("refused", refusal);
    return;
  }
  notify({ level: "success", title: now.length === 1 ? "Requested a review" : "Requested reviews", description: `From ${andList(now.map((p) => p.login))} on #${String(pr.number)}` });
  asked?.answer("done", reviewerLogins(done));
  shows?.ended(null);
}
