/**
 * What the GitHub store's record of a pull request adds to it whenever the daemon tells it
 * (internal/store/gh/pr_record.go): GitHub's node id, and the revision, which is higher for
 * every later version of it and the same until something about it changes. The fixtures hold
 * one object per pull request, which its lists and its detail share, so whatever names it
 * tells the same one. Its status and needs are the records' too (records.shown), so a revision
 * covers them.
 */
import {
  CheckRollupState,
  Mergeable,
  MergeStateStatus,
  PullRequestNeedKind,
  PullRequestReviewState,
  PullRequestState,
  PullRequestStatus,
  ReviewDecision,
  ReviewReason,
} from "../src/gen/codefoundry/v1/gh_pb";
import type { PrInit } from "./github";
import { needsOf, statusOf, type NeedFacts } from "./prNeeds";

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

/** Whom the needs are of, and whether the search for their review requests lists a pull request. */
export interface NeedsOf {
  viewer: () => string;
  requested: (p: PrInit) => boolean;
}

export class PrRecords {
  /** Starts past every earlier world's, as a restarted daemon does: the clock in microseconds. */
  private revision = Date.now() * 1000;
  private readonly seen = new Map<string, { of: string; revision: number }>();

  constructor(private readonly of: NeedsOf = { viewer: () => "", requested: () => false }) {}

  /** p as the daemon tells it now. */
  told(p: PrInit): PrInit {
    const key = `${p.repoSlug.toLowerCase()}#${String(p.number)}`;
    const shown = withNeeds({ ...p, ...counted(p) }, this.of.viewer(), this.of.requested(p));
    const of = JSON.stringify(shown, (_k, v: unknown) => (typeof v === "bigint" ? String(v) : v));
    let at = this.seen.get(key);
    if (at?.of !== of) {
      at = { of, revision: ++this.revision };
      this.seen.set(key, at);
    }
    return { ...shown, nodeId: prNodeId(p.repoSlug, p.number), revision: at.revision };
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

/** An enum value's name in lower case without its prefix; "" for UNSPECIFIED. */
const word = (names: Record<number, string>, v: number | undefined) => (v ? (names[v] ?? "").toLowerCase() : "");

/** What the rule reads of a mock pull request. */
function factsOf(p: PrInit): NeedFacts {
  return {
    open: p.state === PullRequestState.OPEN,
    partial: p.partial === true,
    draft: p.draft === true,
    author: p.author,
    headSha: p.headSha ?? "",
    mergeable: word(Mergeable, p.mergeable),
    mergeState: word(MergeStateStatus, p.mergeStateStatus),
    checks: { state: word(CheckRollupState, p.checks.state), failed: p.checks.failed, pending: p.checks.pending },
    review: word(ReviewDecision, p.reviewDecision),
    latestReviews: (p.latestReviews ?? []).map((r) => ({ author: r.author, state: word(PullRequestReviewState, r.state), commitSha: r.commitSha })),
    reviewRequests: p.reviewRequests ?? [],
    latestReviewsTotal: p.latestReviewsTotal,
    reviewRequestsTotal: p.reviewRequestsTotal,
    reviewCommits: p.reviewCommits === true,
  };
}

const enumOf = <E extends number>(values: Record<string, E | string>, w: string): E => (w === "" ? 0 : values[w.toUpperCase().replaceAll("-", "_")]) as E;

/** p with its status and needs of viewer as the daemon's records tell them. */
function withNeeds(p: PrInit, viewer: string, requested: boolean): PrInit {
  const f = factsOf(p);
  return {
    ...p,
    status: enumOf(PullRequestStatus, statusOf(f)),
    needs: needsOf(f, viewer, requested).map((n) => ({ kind: enumOf(PullRequestNeedKind, n.kind), reason: enumOf(ReviewReason, n.reason), pushedSince: n.pushedSince })),
  };
}
