/**
 * What a pull request needs (internal/store/gh/pr_needs.go): its status, and what of it the
 * viewer should do, the most pressing first. The daemon's records carry both, and so does every
 * pull request that the mock tells (mock/ghRecords.ts); the window's test fixtures get theirs
 * here too (src/test/prWorld.ts), so that nothing but this port and the daemon works them out.
 * Words only, and no import: the window's tests take it without the mock.
 */
export type StatusWord =
  | ""
  | "conflicts"
  | "checks-failing"
  | "changes-requested"
  | "behind"
  | "blocked"
  | "draft"
  | "awaiting-review"
  | "no-reviewers"
  | "checks-running"
  | "ready"
  | "open";

export interface NeedWord {
  kind: "review" | "conflicts" | "checks" | "changes" | "behind" | "blocked";
  reason: "" | "requested" | "team" | "new-commits" | "dismissed";
  pushedSince: boolean;
}

/** What the rule reads of a pull request, in GitHub's words in lower case ("conflicting", "clean", "changes_requested"). */
export interface NeedFacts {
  open: boolean;
  /** Known only by its fingerprint. */
  partial: boolean;
  draft: boolean;
  author: string;
  headSha: string;
  mergeable: string;
  mergeState: string;
  checks: { state: string; failed: number; pending: number };
  /** GitHub's review decision; "" when it decides nothing. */
  review: string;
  latestReviews: readonly { author: string; state: string; commitSha: string }[];
  reviewRequests: readonly string[];
  latestReviewsTotal?: number;
  reviewRequestsTotal?: number;
  /** Its reviews' commits were read (gh.PullRequest.ReviewCommits). */
  reviewCommits: boolean;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const conflicting = (p: NeedFacts) => p.mergeable === "conflicting" || p.mergeState === "dirty";
const checksFailing = (p: NeedFacts) => p.checks.failed > 0 || p.checks.state === "failure" || p.checks.state === "error";
const checksRunning = (p: NeedFacts) => !checksFailing(p) && (p.checks.pending > 0 || p.checks.state === "pending" || p.checks.state === "expected");
const changesRequested = (p: NeedFacts) => p.review === "changes_requested" || p.latestReviews.some((r) => r.state === "changes_requested");
const blockedAlone = (p: NeedFacts, running: boolean) => p.mergeState === "blocked" && !p.draft && p.review !== "review_required" && !running;
const mergeableNow = (s: string) => s === "clean" || s === "unstable" || s === "has_hooks";

/** statusOf. */
export function statusOf(p: NeedFacts): StatusWord {
  if (!p.open || p.partial) return "";
  const running = checksRunning(p);
  if (conflicting(p)) return "conflicts";
  if (checksFailing(p)) return "checks-failing";
  if (changesRequested(p)) return "changes-requested";
  if (p.mergeState === "behind") return "behind";
  if (blockedAlone(p, running)) return "blocked";
  if (p.draft) return "draft";
  // GitHub's counts where it gave them: the lists have the first few.
  const requests = p.reviewRequestsTotal ?? p.reviewRequests.length;
  const reviews = p.latestReviewsTotal ?? p.latestReviews.length;
  if (requests > 0 && p.review !== "approved") return "awaiting-review";
  if (requests === 0 && reviews === 0 && (p.review === "review_required" || p.review === "")) return "no-reviewers";
  if (running) return "checks-running";
  if ((p.review === "approved" || p.review === "") && mergeableNow(p.mergeState)) return "ready";
  return "open";
}

/** pushedSinceChanges: the head moved after every latest review that asks for changes. */
function pushedSinceChanges(p: NeedFacts): boolean {
  let since = false;
  for (const r of p.latestReviews) {
    if (r.state !== "changes_requested") continue;
    if (!p.reviewCommits || r.commitSha === "" || p.headSha === "" || r.commitSha === p.headSha) return false;
    since = true;
  }
  return since;
}

function ownNeeds(p: NeedFacts): NeedWord[] {
  if (p.partial) return [];
  const need = (kind: NeedWord["kind"], pushedSince = false): NeedWord => ({ kind, reason: "", pushedSince });
  const out: NeedWord[] = [];
  if (conflicting(p)) out.push(need("conflicts"));
  if (checksFailing(p)) out.push(need("checks"));
  if (changesRequested(p)) out.push(need("changes", pushedSinceChanges(p)));
  if (p.mergeState === "behind") out.push(need("behind"));
  if (out.length === 0 && blockedAlone(p, checksRunning(p))) out.push(need("blocked"));
  return out;
}

/** needsOf: requested says that the search for the viewer's review requests found it. */
export function needsOf(p: NeedFacts, viewer: string, requested: boolean): NeedWord[] {
  if (!p.open) return [];
  if (viewer !== "" && same(p.author, viewer)) return ownNeeds(p);
  const review = (reason: NeedWord["reason"]): NeedWord[] => [{ kind: "review", reason, pushedSince: false }];
  const named = viewer !== "" && p.reviewRequests.some((r) => same(r, viewer));
  if (requested || named) {
    // Through a team when the requests, all of them, name the viewer nowhere.
    const team = !named && viewer !== "" && p.reviewRequests.length > 0 && (p.reviewRequestsTotal ?? 0) <= p.reviewRequests.length;
    return review(team ? "team" : "requested");
  }
  if (viewer === "" || p.partial || !p.reviewCommits) return [];
  const mine = p.latestReviews.find((r) => same(r.author, viewer));
  if (!mine) return [];
  if (p.headSha !== "" && mine.commitSha !== p.headSha) return review("new-commits");
  if (mine.state === "dismissed") return review("dismissed");
  return [];
}
