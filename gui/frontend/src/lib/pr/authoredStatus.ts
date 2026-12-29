import type { PrStatusView, PullRequestView } from "@/api/gh";

/** A pull request's status: the daemon's (internal/store/gh/pr_needs.go), of one that it has read. */
export type AuthoredStatusKind = Exclude<PrStatusView, "">;

export type StatusTone = "error" | "warning" | "success" | "neutral";

export interface AuthoredStatus {
  kind: AuthoredStatusKind;
  label: string;
  tone: StatusTone;
}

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

/** A status in the page's words, with no count: "CI failing", "Behind base", ... */
export function statusLabel(kind: AuthoredStatusKind): string {
  return LOOKS[kind].label;
}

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
  return { kind: pr.status, label, tone: look.tone };
}

/**
 * Someone else's open pull request's status, in the same words, except that an approved,
 * mergeable one is "Approved" (and one mergeable without a required review "Mergeable"):
 * "Ready to merge" is an author's call.
 */
export function otherStatus(pr: Input & Pick<PullRequestView, "review">): AuthoredStatus | null {
  const s = authoredStatus(pr);
  if (s?.kind !== "ready") return s;
  return { ...s, label: pr.review === "approved" ? "Approved" : "Mergeable" };
}
