import type { PrStatusView, PullRequestView } from "@/api/gh";

/** A pull request's status: the daemon's (internal/store/gh/pr_needs.go), of one that it has read. */
export type AuthoredStatusKind = Exclude<PrStatusView, "">;

export type StatusTone = "error" | "warning" | "success" | "neutral";

export interface AuthoredStatus {
  kind: AuthoredStatusKind;
  label: string;
  tone: StatusTone;
  /** Sort rank, worst first: 1–5 need the author's action. */
  rank: number;
}

/** Statuses up to this rank need the author's action. */
export const ACTION_RANK = 5;

/** The page's words for the daemon's statuses, in the daemon's order. */
const LOOKS: Record<AuthoredStatusKind, { label: string; tone: StatusTone }> = {
  conflicts: { label: "Conflicts", tone: "error" },
  "checks-failing": { label: "CI failing", tone: "error" },
  "changes-requested": { label: "Changes requested", tone: "error" },
  behind: { label: "Behind base", tone: "warning" },
  blocked: { label: "Blocked", tone: "warning" },
  draft: { label: "Draft", tone: "neutral" },
  "awaiting-review": { label: "Awaiting review", tone: "neutral" },
  "no-reviewers": { label: "No reviewers", tone: "neutral" },
  "checks-running": { label: "CI running", tone: "neutral" },
  ready: { label: "Ready to merge", tone: "success" },
  open: { label: "Open", tone: "neutral" },
};

const ORDER = Object.keys(LOOKS) as AuthoredStatusKind[];

type Input = Pick<PullRequestView, "status" | "reviewRequests" | "reviewRequestsTotal">;

/**
 * A pull request's status in the page's words: Conflicts, CI failing, Changes requested, Behind
 * base, Blocked, Draft, Awaiting review · N, No reviewers, CI running, Ready to merge or Open.
 * The daemon says which, and null for one it has not read yet, which the page draws as loading.
 */
export function authoredStatus(pr: Input): AuthoredStatus | null {
  if (pr.status === "") return null;
  const look = LOOKS[pr.status];
  // GitHub's count where it gave one: the list has the first few.
  const label = pr.status === "awaiting-review" ? `${look.label} · ${String(pr.reviewRequestsTotal ?? pr.reviewRequests.length)}` : look.label;
  return { kind: pr.status, label, tone: look.tone, rank: ORDER.indexOf(pr.status) + 1 };
}

export interface AuthoredRow {
  pr: PullRequestView;
  /** Null while the pull request is not read yet. */
  status: AuthoredStatus | null;
}

/**
 * The viewer's open pull requests with their status: those that need something of the viewer
 * first (the daemon's needs), worst status first, then newest updated.
 */
export function authoredRows(prs: readonly PullRequestView[]): AuthoredRow[] {
  const rows = prs.map((pr) => ({ pr, status: authoredStatus(pr) }));
  const bucket = (r: AuthoredRow) => (r.pr.needs.length > 0 ? (r.status?.rank ?? ACTION_RANK) : ACTION_RANK + 1);
  return rows.sort((a, b) => bucket(a) - bucket(b) || (b.pr.updatedAtMs ?? -Infinity) - (a.pr.updatedAtMs ?? -Infinity));
}
