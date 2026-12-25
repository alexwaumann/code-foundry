import type { PrNeedView, PullRequestView } from "@/api/gh";
import { sameLogin, type YourReview } from "@/components/pr/review";
import { pullRequestKey } from "@/stores/gh";

/** Why a pull request needs the viewer's review: the daemon's reason (internal/store/gh/pr_needs.go). */
export type NeedsWhy = Exclude<PrNeedView["reason"], "">;

/** The viewer's verdict on a pull request they reviewed and need not look at again yet. */
export type Verdict = YourReview;

export interface NeedsRow {
  pr: PullRequestView;
  why: NeedsWhy;
}

export interface ReviewedRow {
  pr: PullRequestView;
  verdict: Verdict;
}

export interface ReviewQueue {
  needs: NeedsRow[];
  reviewed: ReviewedRow[];
}

/** Newest updated first; unknown times last. Stable, so the daemon's order breaks ties. */
const byUpdated = (a: { pr: PullRequestView }, b: { pr: PullRequestView }): number => (b.pr.updatedAtMs ?? -Infinity) - (a.pr.updatedAtMs ?? -Infinity);

const prId = (p: PullRequestView): string => pullRequestKey(p.repoSlug, p.number);

/** Why pr needs the viewer's review, as the daemon says it; null when it does not. */
export function reviewNeed(pr: Pick<PullRequestView, "needs">): NeedsWhy | null {
  const n = pr.needs.find((x) => x.kind === "review");
  return n ? n.reason || "requested" : null;
}

/** Whether the daemon says that pr asks for the viewer's review: by name or through a team. */
export function asksForReview(pr: Pick<PullRequestView, "needs">): boolean {
  const why = reviewNeed(pr);
  return why === "requested" || why === "team";
}

/**
 * Splits the dashboard's review lists into what needs the viewer's review and what they
 * reviewed that waits on the author. The daemon says which needs it, and why: requested (by
 * name or through a team), or reviewed before and changed since or dismissed. The rest of
 * the reviewed ones show the viewer's latest review (a pending or missing one reads as
 * "commented"). Both lists are newest updated first.
 */
export function reviewQueue(requested: readonly PullRequestView[], reviewed: readonly PullRequestView[], viewer: string): ReviewQueue {
  const needs: NeedsRow[] = [];
  const done: ReviewedRow[] = [];
  const seen = new Set<string>();
  for (const [list, wasReviewed] of [
    [requested, false],
    [reviewed, true],
  ] as const) {
    for (const pr of list) {
      if (seen.has(prId(pr))) continue;
      seen.add(prId(pr));
      const why = reviewNeed(pr);
      if (why) {
        needs.push({ pr, why });
        continue;
      }
      if (!wasReviewed) continue;
      const mine = pr.latestReviews.find((r) => sameLogin(r.author, viewer));
      done.push({ pr, verdict: mine?.state === "approved" || mine?.state === "changes_requested" ? mine.state : "commented" });
    }
  }
  return { needs: needs.sort(byUpdated), reviewed: done.sort(byUpdated) };
}

/** How many pull requests need the viewer's review (the sidebar's count). */
export function needsReviewCount(requested: readonly PullRequestView[], reviewed: readonly PullRequestView[], viewer: string): number {
  return reviewQueue(requested, reviewed, viewer).needs.length;
}

export const needsLabel: Record<NeedsWhy, string> = {
  requested: "Requested",
  team: "Requested · via team",
  "new-commits": "Re-review · new commits",
  dismissed: "Re-review · review dismissed",
};
