/**
 * The app's merge dialog's pure logic (components/pr/MergeDialog.tsx): what it says and offers
 * for a pull request, which methods it offers, and pr.merge's args. Table-tested in merge.test.ts.
 */
import type { MergeMethodView, PullRequestDetailView } from "@/api/gh";
import type { PrRef } from "@/surfaces/pullrequestTarget";

/** GitHub's order of the methods. */
const MERGE_METHOD_ORDER: readonly MergeMethodView[] = ["merge", "squash", "rebase"];

/** The merge dialog's heading and confirm for a method. */
export const MERGE_BUTTON_LABELS: Record<MergeMethodView, string> = {
  merge: "Merge",
  squash: "Squash and merge",
  rebase: "Rebase and merge",
};

/** The merge dialog's confirm while that method's merge runs. */
export const MERGE_BUSY_LABELS: Record<MergeMethodView, string> = {
  merge: "Merging…",
  squash: "Squashing and merging…",
  rebase: "Rebasing and merging…",
};

/** The merge dialog's Method segments. */
export const MERGE_SHORT_LABELS: Record<MergeMethodView, string> = {
  merge: "Merge commit",
  squash: "Squash",
  rebase: "Rebase",
};

/**
 * What a method does to the pull request's commits, at the right of the merge dialog's
 * Into row: "3 commits become 1". commitCount 0 is unknown.
 */
export function mergeOutcome(method: MergeMethodView, commitCount: number): string {
  const commits = commitCount === 1 ? "1 commit" : commitCount > 1 ? `${String(commitCount)} commits` : "Its commits";
  switch (method) {
    case "merge":
      return `${commits} and a merge commit`;
    case "squash":
      return commitCount === 1 ? "1 commit, as is" : `${commits} become 1`;
    case "rebase":
      return `${commits} replayed on top`;
  }
}

/**
 * The merge dialog's first method: the one last picked in this repository
 * (stores/mergeDefaults.ts) when it is still allowed, else squash when allowed, else the first
 * allowed.
 */
export function defaultMergeMethod(methods: readonly MergeMethodView[], last: MergeMethodView | undefined): MergeMethodView {
  if (last && methods.includes(last)) return last;
  if (methods.includes("squash")) return "squash";
  return methods[0] ?? "squash";
}

/** The methods to offer for d, in GitHub's order. */
export function mergeMethodsOf(d: PullRequestDetailView): MergeMethodView[] {
  // No methods means unknown (a detail cached before they were fetched; GitHub always
  // allows one): offer all three and let the daemon refuse.
  return d.mergeMethods.length === 0 ? [...MERGE_METHOD_ORDER] : MERGE_METHOD_ORDER.filter((m) => d.mergeMethods.includes(m));
}

/** What the merge dialog's confirm does: merge now, turn GitHub's auto-merge on (Merge when ready), or nothing (off). */
export type MergeConfirm = "merge" | "auto" | null;

export interface MergeDialogState {
  /** The line under the rows: why it cannot merge now, or what is worth knowing; null for none. */
  line: string | null;
  /** The line says why it cannot merge now (the warning tone), not a note. */
  warn: boolean;
  confirm: MergeConfirm;
  /** It cannot merge now: the dialog offers to open the pull request. */
  offerOpen: boolean;
  /** Its detail could not be read: the dialog offers to read it again. */
  offerRetry: boolean;
}

/** Where the merge dialog's detail is: read, still being read, or not read (`error`). */
export type MergeDetail = { detail: PullRequestDetailView } | { detail: null; error: string | null };

/**
 * What the merge dialog says and offers for its pull request #number: the daemon's
 * mergeability, which pr.merge holds every caller to, in its own words. A pull request that
 * is behind or blocked can be merged when it is ready where the repository allows GitHub's
 * auto-merge; nothing else that blocks it can. What GitHub has not worked out yet refuses
 * nothing: GitHub decides when asked, as the merge button did. A copy the daemon could not
 * refresh is not merged from: it may be old.
 */
export function mergeDialogState(number: number, at: MergeDetail): MergeDialogState {
  const none = { confirm: null, offerOpen: false } as const;
  const d = at.detail;
  if (d === null) {
    return at.error === null
      ? { ...none, line: `Loading #${String(number)}…`, warn: false, offerRetry: false }
      : { ...none, line: `Could not load #${String(number)}: ${at.error}`, warn: true, offerRetry: true };
  }
  const pr = d.pullRequest;
  const { blocker, unknown, reason } = d.mergeability;
  const cannot = (line: string, confirm: MergeConfirm = null): MergeDialogState => ({ line, warn: true, confirm, offerOpen: true, offerRetry: false });
  if (d.fetchFailed) return { ...none, line: `Could not refresh #${String(number)}: ${d.lastError || "GitHub did not answer"}. What is shown may be old`, warn: true, offerRetry: true };
  switch (blocker) {
    case "merged":
    case "closed":
    case "draft":
    case "access":
    case "conflicts":
      return cannot(reason);
    case "behind":
    case "blocked":
      if (d.autoMergeEnabled) break;
      return cannot(reason, d.autoMergeAllowed ? "auto" : null);
    case null:
      break;
  }
  if (d.autoMergeEnabled) {
    const how = d.autoMergeMethod ? ` (${MERGE_SHORT_LABELS[d.autoMergeMethod].toLowerCase()})` : "";
    return { line: `Auto-merge is on${how}: GitHub merges it once it is ready`, warn: false, confirm: null, offerOpen: true, offerRetry: false };
  }
  const ok = { warn: false, confirm: "merge", offerOpen: false, offerRetry: false } as const;
  if (unknown) return { ...ok, line: reason };
  if (pr.mergeState === "unstable") {
    // GitHub says this of checks that fail, and as well while they only run.
    const { failed, pending, state } = pr.checks;
    const running = failed === 0 && (state === "pending" || state === "expected" || (pending > 0 && state !== "failure" && state !== "error"));
    return { ...ok, line: `Some checks that are not required are ${running ? "still running" : "failing"}.` };
  }
  return { ...ok, line: null };
}

/**
 * What a refusal shown in the merge dialog was about: it stays until the next try or until
 * the pull request changes, and a refresh that brings the same pull request leaves it.
 */
export function mergeFacts(d: PullRequestDetailView | null): string {
  if (d === null) return "";
  const pr = d.pullRequest;
  return [pr.state, pr.headSha, pr.mergeState, pr.mergeable ?? "", d.mergeability.blocker ?? "", String(d.autoMergeEnabled), pr.checks.state, pr.review ?? "", pr.draft].join("|");
}

export interface BranchDelete {
  /** "Delete branch after merge" can be checked (it starts checked when it can). */
  deletable: boolean;
  /** The line under it: what it deletes, or why it cannot. */
  subtitle: string;
}

/**
 * Whether the merge may delete the head branch on GitHub (origin), and the line saying
 * so. Never a fork's branch, the default branch, or the base branch (the daemon checks
 * again, also when the default branch is unknown here). Local branches and worktrees
 * are never touched.
 */
export function branchDelete(d: PullRequestDetailView): BranchDelete {
  const { headRef, baseRef, isCrossRepository } = d.pullRequest;
  const remote = `origin/${headRef}`;
  if (headRef === "") return { deletable: false, subtitle: "The branch is unknown" };
  if (isCrossRepository) return { deletable: false, subtitle: "The branch is in a fork" };
  if (headRef === d.defaultBranch) return { deletable: false, subtitle: `${remote} is the default branch` };
  if (headRef === baseRef) return { deletable: false, subtitle: `${remote} is the base branch` };
  return { deletable: true, subtitle: `Deletes ${remote}; local branches and worktrees are untouched` };
}

/**
 * pr.merge's args. headSha is the head commit the dialog shows: the daemon refuses the
 * merge if GitHub's head is another one, so nothing unseen is merged. `auto` is Merge when
 * ready (GitHub's auto-merge), which deletes no branch.
 */
export function mergeArgs(ref: PrRef, method: MergeMethodView, deleteBranch: boolean, headSha: string, auto = false): Record<string, string> {
  const args: Record<string, string> = { repo: ref.slug, number: String(ref.number), method, "delete-branch": String(deleteBranch && !auto) };
  if (headSha) args.head = headSha;
  if (auto) args.auto = "true";
  return args;
}
