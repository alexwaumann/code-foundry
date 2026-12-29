import type { PullRequestDetailView, PullRequestView } from "@/api/gh";

// Who reviews a pull request: whether the daemon says that it asks for the viewer's review, and
// whether the readiness box offers Review (readiness.ts).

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
