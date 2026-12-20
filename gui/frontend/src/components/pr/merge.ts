/**
 * The merge button's pure logic: whether it shows, why it is disabled, which methods it
 * offers, and pr.merge's args. Table-tested in merge.test.ts.
 */
import type { MergeMethodView, PullRequestDetailView } from "@/api/gh";
import type { PrRef } from "@/surfaces/pullrequestTarget";

/** GitHub's merge button labels, in its order. */
export const MERGE_METHOD_LABELS: Record<MergeMethodView, string> = {
  merge: "Create a merge commit",
  squash: "Squash and merge",
  rebase: "Rebase and merge",
};

const MERGE_METHOD_ORDER: readonly MergeMethodView[] = ["merge", "squash", "rebase"];

/** The split button's label for a method (the menu keeps GitHub's longer ones). */
export const MERGE_BUTTON_LABELS: Record<MergeMethodView, string> = {
  merge: "Merge",
  squash: "Squash and merge",
  rebase: "Rebase and merge",
};

/** The split button's words while that method's merge runs (until the detail shows it merged). */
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
 * The split button's method: the one last picked in this repository (stores/mergeDefaults.ts)
 * when it is still allowed, else squash when allowed, else the first allowed.
 */
export function defaultMergeMethod(methods: readonly MergeMethodView[], last: MergeMethodView | undefined): MergeMethodView {
  if (last && methods.includes(last)) return last;
  if (methods.includes("squash")) return "squash";
  return methods[0] ?? "squash";
}

export interface MergeAvailability {
  /** Shown only for an open pull request. */
  visible: boolean;
  /** Why it is disabled (the tooltip); null when it can be used. */
  reason: string | null;
  /** The methods to offer, in GitHub's order. */
  methods: MergeMethodView[];
  /** Notes for the dropdown: merging anyway is allowed, but worth knowing. */
  notes: string[];
}

/**
 * Whether the merge button shows and works for d. The daemon and GitHub check again; this
 * only keeps the button from offering what GitHub refuses. GitHub reports BEHIND only when
 * the repository requires up-to-date branches, so it blocks; mergeability GitHub has not
 * computed yet is allowed.
 */
export function mergeAvailability(d: PullRequestDetailView): MergeAvailability {
  const pr = d.pullRequest;
  // No methods means unknown (a detail cached before they were fetched; GitHub always
  // allows one): offer all three and let the daemon refuse.
  const methods = d.mergeMethods.length === 0 ? [...MERGE_METHOD_ORDER] : MERGE_METHOD_ORDER.filter((m) => d.mergeMethods.includes(m));
  const notes: string[] = [];
  if (pr.mergeState === "unstable") {
    // GitHub says this of checks that fail, and as well while they only run.
    const { failed, pending, state } = pr.checks;
    const running = failed === 0 && (state === "pending" || state === "expected" || (pending > 0 && state !== "failure" && state !== "error"));
    notes.push(`Some checks that are not required are ${running ? "still running" : "failing"}.`);
  }
  const out = (reason: string | null): MergeAvailability => ({ visible: pr.state === "open", reason, methods, notes });
  if (pr.state !== "open") return out(null);
  if (pr.draft || pr.mergeState === "draft") return out("Draft pull requests cannot be merged");
  if (!d.viewerCanUpdate) return out("Merging needs write access");
  if (pr.mergeable === "conflicting" || pr.mergeState === "dirty") return out("Resolve conflicts first");
  if (pr.mergeState === "behind") return out(`Behind ${pr.baseRef || "the base branch"}: this repository merges only up-to-date branches`);
  if (pr.mergeState === "blocked") return out("Blocked: required checks or reviews are missing");
  return out(null);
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
 * pr.merge's args. headSha is the head commit the panel shows: the daemon refuses the
 * merge if GitHub's head is another one, so nothing unseen is merged.
 */
export function mergeArgs(ref: PrRef, method: MergeMethodView, deleteBranch: boolean, headSha: string): Record<string, string> {
  const args: Record<string, string> = { repo: ref.slug, number: String(ref.number), method, "delete-branch": String(deleteBranch) };
  if (headSha) args["head-sha"] = headSha;
  return args;
}

/** The line under a method in the dropdown, after GitHub's descriptions. */
export function mergeMethodHint(method: MergeMethodView, commitCount: number, baseRef: string): string {
  const commits = commitCount === 1 ? "its commit" : commitCount > 1 ? `its ${String(commitCount)} commits` : "its commits";
  const base = baseRef || "the base branch";
  switch (method) {
    case "merge":
      return `Adds ${commits} to ${base} with a merge commit.`;
    case "squash":
      return commitCount === 1 ? `Adds its commit to ${base} as one commit.` : `Combines ${commits} into one commit on ${base}.`;
    case "rebase":
      return `Replays ${commits} onto ${base}.`;
  }
}

/** The line under a method in the Auto-merge menu. */
export function autoMergeHint(method: MergeMethodView): string {
  const how = method === "merge" ? "with a merge commit" : method === "squash" ? "as one commit" : "by rebasing";
  return `GitHub merges it ${how} once its required checks and reviews pass.`;
}
