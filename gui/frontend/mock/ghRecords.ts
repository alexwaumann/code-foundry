/**
 * What the GitHub store's record of a pull request adds to it whenever the daemon tells it
 * (internal/store/gh/pr_record.go): GitHub's node id, and the revision, which is higher for
 * every later version of it and the same until something about it changes. The fixtures hold
 * one object per pull request, which its lists and its detail share, so whatever names it
 * tells the same one.
 */
import { PullRequestState } from "../src/gen/codefoundry/v1/gh_pb";
import type { PrInit } from "./github";

/** GitHub's node id of a pull request. */
export function prNodeId(slug: string, number: number): string {
  return slug.toLowerCase() === "alexwaumann/code-foundry" ? `PR_kwMock${String(number)}` : `PR_kwMock_${slug.toLowerCase()}_${String(number)}`;
}

/** What a pull request has of its head commit (pr_record.go keepCommit). */
const OF_COMMIT = ["updatedAt", "headSha", "baseSha", "checks", "mergeable", "mergeStateStatus", "additions", "deletions", "changedFiles"] as const;

export type OfCommit = Partial<Pick<PrInit, (typeof OF_COMMIT)[number]>>;

export const ofCommit = (p: PrInit): OfCommit => Object.fromEntries(OF_COMMIT.map((k) => [k, p[k]]));

/** A pull request in a detail that has the commits and checks of `own`, from before a push: older than any told. */
export const behind = (told: PrInit, own: OfCommit): PrInit => ({ ...told, ...own, revision: 0 });

export class PrRecords {
  /** Starts past every earlier world's, as a restarted daemon does: the clock in microseconds. */
  private revision = Date.now() * 1000;
  private readonly seen = new Map<string, { of: string; revision: number }>();

  /** p as the daemon tells it now. */
  told(p: PrInit): PrInit {
    const key = `${p.repoSlug.toLowerCase()}#${String(p.number)}`;
    const of = JSON.stringify(p, (_k, v: unknown) => (typeof v === "bigint" ? String(v) : v));
    let at = this.seen.get(key);
    if (at?.of !== of) {
      at = { of, revision: ++this.revision };
      this.seen.set(key, at);
    }
    return { ...p, ...counted(p), nodeId: prNodeId(p.repoSlug, p.number), revision: at.revision };
  }
}

/**
 * How many latest reviews and review requests an open pull request has, which its detail fetch
 * counts (internal/store/gh/decode.go): at least as many as its lists. A closed one and one known
 * only by its fingerprint have no count.
 */
function counted(p: PrInit): Pick<PrInit, "latestReviewsTotal" | "reviewRequestsTotal"> {
  if (p.state !== PullRequestState.OPEN || p.partial) return { latestReviewsTotal: undefined, reviewRequestsTotal: undefined };
  return {
    latestReviewsTotal: Math.max(p.latestReviewsTotal ?? 0, p.latestReviews?.length ?? 0),
    reviewRequestsTotal: Math.max(p.reviewRequestsTotal ?? 0, p.reviewRequests?.length ?? 0),
  };
}
