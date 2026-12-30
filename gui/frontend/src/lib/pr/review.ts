import type { PullRequestDetailView, PullRequestReviewerView, PullRequestView } from "@/api/gh";

// Who reviews a pull request: whether the daemon says that it asks for the viewer's review, and
// whether the readiness box offers Review (readiness.ts). Then the app's review dialog
// (components/pr/ReviewDialog.tsx): what each verdict says and requires, and who may give it; and
// what it and the comment dialog (components/pr/CommentDialog.tsx) say of their pull request.

/** pr.review's verdict arg; GitHub's events are APPROVE, REQUEST_CHANGES and COMMENT. */
export type Verdict = "approve" | "request-changes" | "comment";

/** The dialog's segmented control, left to right. */
export const VERDICTS: readonly Verdict[] = ["comment", "approve", "request-changes"];

interface VerdictSpec {
  /** The segment's label. */
  title: string;
  /** The dialog's confirm button. */
  confirm: string;
  /** The confirm's words while this verdict is submitted. */
  busy: string;
  /** GitHub (and the daemon) refuse a blank body: the confirm waits for text. */
  bodyRequired: boolean;
  /** The dialog's hint while a required body is blank. */
  emptyHint: string;
  placeholder: string;
}

export const VERDICT_SPECS: Record<Verdict, VerdictSpec> = {
  approve: { title: "Approve", confirm: "Approve", busy: "Approving…", bodyRequired: false, emptyHint: "", placeholder: "Optional comment" },
  "request-changes": {
    title: "Request changes",
    confirm: "Request changes",
    busy: "Requesting changes…",
    bodyRequired: true,
    emptyHint: "Say what should change",
    placeholder: "What needs to change before this merges?",
  },
  comment: { title: "Comment", confirm: "Submit comment", busy: "Commenting…", bodyRequired: true, emptyHint: "Write a comment", placeholder: "Leave a comment" },
};

/** The dialog's keys hint while it can submit. */
export const REVIEW_KEYS_HINT = "⌘⏎ submit · esc cancel";

/** The dialog's line under the verdicts on the viewer's own pull request. */
export const OWN_PULL_REQUEST_NOTE = "You can’t approve or request changes on your own pull request.";

/** Whether the dialog may submit this text (an approval needs none). */
export function canSubmit(verdict: Verdict, text: string): boolean {
  return !VERDICT_SPECS[verdict].bodyRequired || text.trim() !== "";
}

/** The dialog's footer hint: what a blank required body waits for, else the keys. */
export function reviewHint(verdict: Verdict, text: string): string {
  return canSubmit(verdict, text) ? REVIEW_KEYS_HINT : VERDICT_SPECS[verdict].emptyHint;
}

/** The verdicts GitHub refuses here: approving or requesting changes on your own pull request. An unknown viewer ("") is refused nothing. */
export function disabledVerdicts(author: string, viewer: string): readonly Verdict[] {
  return sameLogin(author, viewer) ? ["approve", "request-changes"] : [];
}

/** The verdict a review of that state gave. */
const YOUR_REVIEW_VERDICT: Record<YourReview, Verdict> = { approved: "approve", changes_requested: "request-changes", commented: "comment" };

/**
 * The verdict the dialog opens on: the one left in an unsent draft, else the viewer's
 * previous review, else Comment on their own pull request and Approve on anyone else's;
 * never one GitHub would refuse here.
 */
export function initialVerdict(draft: Verdict | null, mine: YourReview | null, disabled: readonly Verdict[]): Verdict {
  for (const v of [draft, mine && YOUR_REVIEW_VERDICT[mine]]) if (v && !disabled.includes(v)) return v;
  return disabled.includes("approve") ? "comment" : "approve";
}

/**
 * The viewer's latest submitted review from the detail's reviewers (one entry per reviewer,
 * its latest review's state); null when they have none, or only a pending (unsubmitted) or
 * dismissed one.
 */
export function yourReview(reviewers: readonly Pick<PullRequestReviewerView, "login" | "isTeam" | "state">[], viewer: string): YourReview | null {
  const me = reviewers.find((r) => !r.isTeam && sameLogin(r.login, viewer));
  switch (me?.state) {
    case "approved":
    case "changes_requested":
    case "commented":
      return me.state;
    default:
      return null;
  }
}

/** Same GitHub login (logins are case-insensitive); "" matches nothing. */
export function sameLogin(a: string, b: string): boolean {
  return a !== "" && b !== "" && a.toLowerCase() === b.toLowerCase();
}

/** Whether the daemon says that pr asks for the viewer's review: by name or through a team. */
export function asksForReview(pr: Pick<PullRequestView, "needs">): boolean {
  return pr.needs.some((n) => n.kind === "review" && (n.reason === "" || n.reason === "requested" || n.reason === "team"));
}

/**
 * Whether the readiness box offers Review: an open pull request (drafts too) whose
 * repository the viewer can write to, or that asks for the viewer's review, by name or
 * through a team, as its row and the plugin say (GitHub takes reviews from read access too).
 * Merged and closed ones get nothing.
 */
export function reviewVisible(d: Pick<PullRequestDetailView, "viewerCanUpdate"> & { pullRequest: Pick<PullRequestDetailView["pullRequest"], "state" | "needs"> }): boolean {
  if (d.pullRequest.state !== "open") return false;
  return d.viewerCanUpdate || asksForReview(d.pullRequest);
}

export type YourReview = "approved" | "changes_requested" | "commented";

/** What the review dialog says under the box, and whether its confirm can send. */
export interface ReviewDialogState {
  /** Why it cannot send, or what is worth knowing; null for none. */
  line: string | null;
  /** The line says why it cannot send (the warning tone), not a note. */
  warn: boolean;
  /** The confirm can send (the text still has to do: canSubmit). */
  sendable: boolean;
  /** Its detail could not be read: the dialog offers to read it again. */
  offerRetry: boolean;
}

/**
 * What the review dialog says for #number: still being read, not read, not open any more, or
 * pushed to since it opened (`moved`, the head it opened at and the one now). A review is of
 * the commit the reviewer looked at, and the daemon refuses one of a commit that is not the
 * head any more, so after a push the reviewer looks at the new commits first (Open diff) and
 * opens it again; the draft waits. A copy the daemon could not refresh still takes a review of
 * what it shows: the daemon holds it to that head.
 */
export function reviewDialogState(number: number, detail: DialogDetail | null, error: string | null, moved: { from: string; to: string } | null): ReviewDialogState {
  if (detail === null) return unread(number, error);
  const cannot = (line: string) => ({ line, warn: true, sendable: false, offerRetry: false });
  if (detail.pullRequest.state === "merged") return cannot("It is merged already");
  if (detail.pullRequest.state === "closed") return cannot("It is closed: reopen it to review it");
  if (moved) return cannot(`New commits since this opened (${moved.from.slice(0, 7)} → ${moved.to.slice(0, 7)}): look at them, then open the review again`);
  return read(number, detail);
}

/**
 * What the comment dialog says for #number: still being read, or not read. A comment goes on the
 * conversation of any pull request, merged and closed ones too (GitHub says if it is locked), and
 * of no commit, so neither its state nor a push keeps it from being sent.
 */
export function commentDialogState(number: number, detail: DialogDetail | null, error: string | null): ReviewDialogState {
  return detail === null ? unread(number, error) : read(number, detail);
}

type DialogDetail = Pick<PullRequestDetailView, "fetchFailed" | "lastError"> & { pullRequest: Pick<PullRequestView, "state"> };

/** A dialog's pull request not read yet, or that could not be read (`error`). */
function unread(number: number, error: string | null): ReviewDialogState {
  const n = `#${String(number)}`;
  return error === null ? { line: `Loading ${n}…`, warn: false, sendable: false, offerRetry: false } : { line: `Could not load ${n}: ${error}`, warn: true, sendable: false, offerRetry: true };
}

/** A dialog's pull request read: a copy the daemon could not refresh still takes what the dialog sends. */
function read(number: number, detail: DialogDetail): ReviewDialogState {
  if (detail.fetchFailed) return { line: `Could not refresh #${String(number)}: ${detail.lastError || "GitHub did not answer"}. What is shown may be old`, warn: true, sendable: true, offerRetry: true };
  return { line: null, warn: false, sendable: true, offerRetry: false };
}

/** The comment dialog's hint: what a blank comment waits for, else the keys. */
export function commentHint(text: string): string {
  return text.trim() === "" ? VERDICT_SPECS.comment.emptyHint : REVIEW_KEYS_HINT;
}

/**
 * What a refusal shown in the review dialog was about: it stays until the next try or until
 * the pull request is merged, closed or pushed to.
 */
export function reviewFacts(d: { pullRequest: Pick<PullRequestView, "state" | "headSha"> } | null): string {
  return d === null ? "" : `${d.pullRequest.state}|${d.pullRequest.headSha}`;
}
