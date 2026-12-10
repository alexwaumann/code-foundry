/**
 * The GitHub store's local marks and the poll after them, for the mock's dashboards
 * (internal/store/gh/pr_merged_overlay.go, pr_changes.go, api/gh_changes.go).
 *
 * A write the daemon made (a merge, a close or reopen, a draft toggle, a review, a comment,
 * a review request) shows on the listed rows at once: the rows take the change, a merged or
 * closed pull request leaves the open lists (a merged one joins recently merged, a reopened
 * one returns to the list it left), dashboard_updated and branch_pull_requests_updated go
 * out for what moved, and the poll it asks for then publishes one pull_request_changed with
 * what changed since the last poll, in the change kinds' order.
 */
import type { MessageInitShape } from "@bufbuild/protobuf";
import { PullRequestChangeKind, PullRequestState, type GhEventSchema, type PullRequestChangeSchema } from "../src/gen/codefoundry/v1/gh_pb";
import type { PrInit } from "./github";

type GhEventInit = MessageInitShape<typeof GhEventSchema>;
type ChangeInit = MessageInitShape<typeof PullRequestChangeSchema>;

/** What a poll compares (pr_changes.go diffPullRequest). */
export interface Seen {
  state: PullRequestState;
  headSha: string;
  checks: string;
  checksRollup: PrInit["checks"];
  draft: boolean;
  title: string;
  reviewDecision: PrInit["reviewDecision"];
  reviews: number;
  comments: number;
  reviewRequests: string[];
  /** openDetail: open, with a merge state GitHub reported. */
  openDetail: boolean;
}

export function seenOf(p: PrInit): Seen {
  return {
    state: p.state,
    headSha: p.headSha ?? "",
    checks: JSON.stringify(p.checks),
    checksRollup: { ...p.checks },
    draft: p.draft ?? false,
    title: p.title,
    reviewDecision: p.reviewDecision,
    reviews: p.reviewCount ?? 0,
    comments: p.commentCount ?? 0,
    reviewRequests: [...(p.reviewRequests ?? [])],
    openDetail: p.state === PullRequestState.OPEN && (Boolean(p.mergeable) || Boolean(p.mergeStateStatus)),
  };
}

/** diffPullRequest: the changes from a to b, in the kind enum's order. */
export function diffSeen(a: Seen, b: Seen, viewer: string): ChangeInit[] {
  const out: ChangeInit[] = [];
  if (a.state !== b.state && a.state !== PullRequestState.UNSPECIFIED && b.state !== PullRequestState.UNSPECIFIED) {
    const kind = b.state === PullRequestState.MERGED ? PullRequestChangeKind.MERGED : b.state === PullRequestState.OPEN ? PullRequestChangeKind.REOPENED : PullRequestChangeKind.CLOSED;
    out.push({ kind, oldState: a.state, newState: b.state });
  }
  if (a.headSha !== b.headSha && a.headSha !== "" && b.headSha !== "") out.push({ kind: PullRequestChangeKind.HEAD_PUSHED, oldHeadSha: a.headSha, newHeadSha: b.headSha });
  if (a.checks !== b.checks) out.push({ kind: PullRequestChangeKind.CHECKS, oldChecks: a.checksRollup, newChecks: b.checksRollup });
  if (a.draft !== b.draft) out.push({ kind: PullRequestChangeKind.DRAFT, oldDraft: a.draft, newDraft: b.draft });
  if (a.title !== b.title) out.push({ kind: PullRequestChangeKind.TITLE, oldTitle: a.title, newTitle: b.title });
  if (a.openDetail && b.openDetail) {
    if (a.reviewDecision !== b.reviewDecision) out.push({ kind: PullRequestChangeKind.REVIEW_DECISION, oldReviewDecision: a.reviewDecision, newReviewDecision: b.reviewDecision });
    if (b.reviews > a.reviews) out.push({ kind: PullRequestChangeKind.REVIEWS, oldCount: a.reviews, newCount: b.reviews });
    if (b.comments > a.comments) out.push({ kind: PullRequestChangeKind.COMMENTS, oldCount: a.comments, newCount: b.comments });
    const added = b.reviewRequests.filter((r) => !a.reviewRequests.some((x) => x.toLowerCase() === r.toLowerCase()));
    if (added.length > 0) out.push({ kind: PullRequestChangeKind.REVIEW_REQUESTED, requested: added, viewerRequested: viewer !== "" && added.some((x) => x.toLowerCase() === viewer.toLowerCase()) });
  }
  return out.sort((x, y) => (x.kind ?? 0) - (y.kind ?? 0));
}

/** The lists a mark edits: the dashboard's and the project-wide ones, and the watched branches'. */
export interface MarkedLists {
  authored: PrInit[];
  reviewRequested: PrInit[];
  reviewed: PrInit[];
  recentlyMerged: PrInit[];
  projectOpen: { pullRequests: PrInit[]; totalCount: number };
  projectMerged: { pullRequests: PrInit[]; totalCount: number };
}

type Section = "authored" | "reviewRequested" | "reviewed";
const OPEN_SECTIONS: readonly Section[] = ["authored", "reviewRequested", "reviewed"];

/**
 * The mark of slug#number on the lists (applyLocalMark with the overlay applied): every
 * listed row takes patch, and a state in patch moves it between the lists. closedFrom
 * remembers the open list a closed pull request left, for its reopen. Returns whether the
 * dashboard's lists changed, and the first row (undefined: nothing lists it).
 */
export function applyMark(
  lists: MarkedLists,
  branches: Iterable<PrInit[]>,
  slug: string,
  number: number,
  patch: Partial<PrInit>,
  closedFrom: Map<string, Section>,
  viewer: string,
): { changed: boolean; row: PrInit | undefined } {
  const key = `${slug.toLowerCase()}#${String(number)}`;
  const is = (p: PrInit) => p.repoSlug.toLowerCase() === slug.toLowerCase() && p.number === number;
  const rows = new Set<PrInit>();
  const dashboardLists = [lists.authored, lists.reviewRequested, lists.reviewed, lists.recentlyMerged, lists.projectOpen.pullRequests, lists.projectMerged.pullRequests];
  let changed = false;
  for (const l of dashboardLists) {
    for (const p of l) {
      if (!is(p)) continue;
      rows.add(p);
      changed = true;
    }
  }
  for (const l of branches) for (const p of l) if (is(p)) rows.add(p);
  for (const p of rows) Object.assign(p, patch);
  const row = [...rows][0];
  const state = patch.state;
  if (row === undefined || state === undefined) return { changed, row };
  const inOpen = OPEN_SECTIONS.some((s) => lists[s].some(is));
  const drop = (s: Section) => {
    lists[s] = lists[s].filter((p) => !is(p));
  };
  const dropProject = (l: { pullRequests: PrInit[]; totalCount: number }) => {
    const n = l.pullRequests.length;
    l.pullRequests = l.pullRequests.filter((p) => !is(p));
    l.totalCount = Math.max(0, l.totalCount - (n - l.pullRequests.length));
  };
  if (state === PullRequestState.MERGED) {
    if (inOpen) {
      for (const s of OPEN_SECTIONS) drop(s);
      if (!lists.recentlyMerged.some(is)) lists.recentlyMerged = [row, ...lists.recentlyMerged];
    }
    if (lists.projectOpen.pullRequests.some(is)) {
      dropProject(lists.projectOpen);
      if (!lists.projectMerged.pullRequests.some(is)) {
        lists.projectMerged.pullRequests = [row, ...lists.projectMerged.pullRequests];
        lists.projectMerged.totalCount++;
      }
    }
  } else if (state === PullRequestState.CLOSED) {
    const from = OPEN_SECTIONS.find((s) => lists[s].some(is));
    if (from) closedFrom.set(key, from);
    for (const s of OPEN_SECTIONS) drop(s);
    dropProject(lists.projectOpen);
  } else if (state === PullRequestState.OPEN && !inOpen) {
    const to = closedFrom.get(key) ?? (viewer !== "" && row.author.toLowerCase() === viewer.toLowerCase() ? "authored" : undefined);
    closedFrom.delete(key);
    if (to) {
      lists[to] = [row, ...lists[to]];
      changed = true;
    }
  }
  return { changed, row };
}

/** The pull_request_changed a poll publishes for row (api/gh_changes.go). */
export function changedEvent(row: PrInit, changes: ChangeInit[]): GhEventInit {
  return {
    event: {
      case: "pullRequestChanged",
      value: { repoSlug: row.repoSlug.toLowerCase(), number: row.number, url: row.url, headRef: row.headRef, pullRequest: row, changes },
    },
  };
}
