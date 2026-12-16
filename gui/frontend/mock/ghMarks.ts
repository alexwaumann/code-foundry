/**
 * The GitHub store's local marks and the poll after them, for the mock's dashboards
 * (internal/store/gh/pr_merged_overlay.go, pr_changes.go, api/gh_changes.go).
 *
 * A write the daemon made (a merge, a close or reopen, a draft toggle, a review, a comment,
 * a review request) shows in the lists at once: the rows take the change, the pull request
 * moves to the lists whose searches find it now (membership), dashboard_updated and
 * branch_pull_requests_updated go out for what moved, and the poll it asks for then publishes
 * one pull_request_changed with what changed since the last poll, in the change kinds' order.
 */
import type { MessageInitShape } from "@bufbuild/protobuf";
import { PullRequestChangeKind, PullRequestReviewState, PullRequestState, type GhEventSchema, type PullRequestChangeSchema } from "../src/gen/codefoundry/v1/gh_pb";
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

export type Section = keyof MarkedLists;
const DASHBOARD = ["authored", "reviewRequested", "reviewed", "recentlyMerged"] as const;
const PROJECTS = ["projectOpen", "projectMerged"] as const;
const SECTIONS: readonly Section[] = [...DASHBOARD, ...PROJECTS];
const RECENT_MS = 7 * 24 * 60 * 60_000;

/** What the searches depend on besides the pull requests. */
export interface Viewpoint {
  viewer: string;
  /** The repositories of the project lists, in lower case. */
  tracked: readonly string[];
}

/**
 * The lists whose search finds p, and those whose search does not; the ones that p does not
 * tell are left out (pr_merged_overlay.go membership). A review asked of a team may be asked
 * of the viewer, who may be in it.
 */
function membership(p: PrInit, v: Viewpoint): Partial<Record<Section, boolean>> {
  const same = (login: string) => login.toLowerCase() === v.viewer.toLowerCase();
  const mine = same(p.author);
  const reviewed = (p.latestReviews ?? []).some((r) => same(r.author) && r.state !== PullRequestReviewState.PENDING);
  const tracked = v.tracked.includes(p.repoSlug.toLowerCase());
  if (p.state !== PullRequestState.OPEN) {
    const merged = p.state === PullRequestState.MERGED;
    const recent = merged && Number(p.mergedAt?.seconds ?? 0n) * 1000 > Date.now() - RECENT_MS;
    return {
      authored: false,
      reviewRequested: false,
      reviewed: false,
      projectOpen: false,
      projectMerged: tracked && recent,
      ...(mine || reviewed || !recent ? { recentlyMerged: recent } : {}),
    };
  }
  const requests = p.reviewRequests ?? [];
  const requested = requests.some(same);
  const notRequested = !requested && !p.partial && !requests.some((r) => r.includes("/"));
  const notReviewed = !reviewed && !requested && !p.partial;
  const elsewhere = !tracked || mine || reviewed || requested;
  return {
    authored: mine,
    recentlyMerged: false,
    projectMerged: false,
    ...(requested || notRequested ? { reviewRequested: requested } : {}),
    ...(mine || reviewed || notReviewed ? { reviewed: reviewed && !mine } : {}),
    ...(elsewhere || (notReviewed && notRequested) ? { projectOpen: !elsewhere } : {}),
  };
}

/** The lists that a change bears on (pr_merged_overlay.go stateLists, reviewLists, requestLists). */
function sectionsOf(patch: Partial<PrInit>): readonly Section[] {
  if (patch.state !== undefined) return SECTIONS;
  if (patch.latestReviews || patch.reviewRequests) return ["reviewRequested", "reviewed", "projectOpen"];
  return [];
}

/**
 * The mark of row, a pull request, on the lists: every copy of it takes patch, and it goes
 * into the lists where it belongs by that. closedFrom remembers the lists that a closed one
 * left, for where the pull request does not tell on its reopen. Returns whether the
 * dashboard's lists changed.
 */
export function applyMark(
  lists: MarkedLists,
  branches: Iterable<PrInit[]>,
  row: PrInit,
  patch: Partial<PrInit>,
  closedFrom: Map<string, readonly Section[]>,
  v: Viewpoint,
): boolean {
  const key = `${row.repoSlug.toLowerCase()}#${String(row.number)}`;
  const is = (p: PrInit) => p.repoSlug.toLowerCase() === row.repoSlug.toLowerCase() && p.number === row.number;
  const listOf = (s: Section): PrInit[] => (s === "projectOpen" || s === "projectMerged" ? lists[s].pullRequests : lists[s]);
  const was = SECTIONS.filter((s) => listOf(s).some(is));
  for (const l of [...SECTIONS.map(listOf), ...branches]) for (const p of l) if (is(p)) Object.assign(p, patch);
  Object.assign(row, patch);

  const belongs = membership(row, v);
  const before = patch.state === PullRequestState.OPEN ? (closedFrom.get(key) ?? []) : [];
  if (patch.state === PullRequestState.CLOSED) closedFrom.set(key, was);
  else if (patch.state !== undefined) closedFrom.delete(key);
  let changed = was.length > 0;
  for (const s of sectionsOf(patch)) {
    const listed = was.includes(s);
    let to = belongs[s] ?? (listed || before.includes(s));
    // A review request leads: the list of reviewed ones leaves out what it has.
    if (s === "reviewed" && lists.reviewRequested.some(is)) to = false;
    if (to === listed) continue;
    changed = true;
    const prs = to ? [row, ...listOf(s)] : listOf(s).filter((p) => !is(p));
    if (s === "projectOpen" || s === "projectMerged") lists[s] = { ...lists[s], pullRequests: prs, totalCount: Math.max(0, lists[s].totalCount + (to ? 1 : -1)) };
    else lists[s] = prs;
  }
  return changed;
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
