import type { CheckRun, PullRequestMergeMethod, PullRequestTaskKind } from "@cf/view";
import type { Detail } from "./data.js";
import { reviewAccess } from "./feedback.js";
import type { Tone } from "./model.js";

export const methods = {
  merge: { title: "Merge commit", value: "PULL_REQUEST_MERGE_METHOD_MERGE" },
  squash: { title: "Squash", value: "PULL_REQUEST_MERGE_METHOD_SQUASH" },
  rebase: { title: "Rebase", value: "PULL_REQUEST_MERGE_METHOD_REBASE" },
} as const;
export type Method = keyof typeof methods;
export type Operation = "merge" | "auto";
export type Change = "ready" | "draft" | "close" | "reopen" | "revert" | "cancel";
export const taskLabels: Record<PullRequestTaskKind, string> = {
  checks: "Fix", review: "Address", conversations: "Address", conflicts: "Resolve", behind: "Update", "review-request": "Review",
};
export interface Requirement { requested?: boolean; check?: "rollup" | "approval"; link?: string; task?: PullRequestTaskKind; text: string; detail?: string; tone: Tone }
export interface Readiness {
  title: string;
  tone: Tone;
  rows: Requirement[];
  main?: Change | Operation;
  secondary: Change[];
}

const order = Object.keys(methods) as Method[];
export function allowedMethods(allowed: PullRequestMergeMethod[]) {
  // Older cached details have an empty list. The daemon and GitHub
  // recheck the method when performing the action.
  return order.filter(key => !allowed.length || allowed.includes(methods[key].value));
}

export function preferredMethod(allowed: Method[], previous: Method | null) {
  return previous && allowed.includes(previous) ? previous : allowed.includes("squash") ? "squash" : allowed[0];
}

export function methodHint(key: Method, count: number, base: string) {
  const commits = count === 1 ? "1 commit" : count > 1 ? count + " commits" : "the commits";
  if (key === "squash") return "Add one combined commit to " + base + ".";
  if (key === "rebase") return "Replay " + commits + " on top of " + base + ".";
  return "Add " + commits + " and a merge commit to " + base + ".";
}

export function keepBranchReason(d: Detail) {
  const { headRef, baseRef, isCrossRepository, repoSlug, headRepoSlug } = d.summary;
  if (isCrossRepository || (headRepoSlug && headRepoSlug.toLowerCase() !== repoSlug.toLowerCase())) return "The branch belongs to a fork.";
  if (!headRef || !baseRef || !d.defaultBranch) return "Branch information is incomplete.";
  if (headRef === d.defaultBranch) return "This is the default branch.";
  if (headRef === baseRef) return "This is the base branch.";
  return "";
}

export function checkTone(c: CheckRun) {
  switch (c.conclusion) {
    case "CHECK_CONCLUSION_ACTION_REQUIRED": return "approval";
    case "CHECK_CONCLUSION_SUCCESS": return "success";
    case "CHECK_CONCLUSION_NEUTRAL":
    case "CHECK_CONCLUSION_SKIPPED":
    case "CHECK_CONCLUSION_STALE": return "skipped";
    case "CHECK_CONCLUSION_UNSPECIFIED":
      return c.status === "CHECK_STATUS_WAITING" || /approv/i.test(c.description) ? "approval" : "pending";
    default: return "error";
  }
}

function requirements(d: Detail, login: string) {
  const pr = d.summary;
  const rows: Requirement[] = [];
  const { checks, checkRuns } = d.commit;
  const waiting = checkRuns.filter(c => checkTone(c) === "approval");
  if (waiting.length) rows.push({ check: "approval", tone: "warning", text: "Workflow approval needed", link: waiting.find(c => c.url)?.url, detail: waiting.map(c => c.name).join(", ") });
  const failed = checkRuns.filter(c => checkTone(c) === "error");
  if (failed.length || checks?.failed || checks?.state === "CHECK_ROLLUP_STATE_ERROR" || checks?.state === "CHECK_ROLLUP_STATE_FAILURE") {
    rows.push({ check: "rollup", tone: "error", text: "Checks failing", task: "checks", detail: failed.slice(0, 3).map(c => c.name).join(", ") });
  }
  if (checks?.pending || checks?.state === "CHECK_ROLLUP_STATE_PENDING" || checks?.state === "CHECK_ROLLUP_STATE_EXPECTED" ||
    checkRuns.some(c => checkTone(c) === "pending")) rows.push({ check: "rollup", tone: "warning", text: "Waiting on checks" });
  if (checks?.total && !rows.length && checks.passed + checks.skipped === checks.total) {
    const passed = checks.passed === 1 ? "1 check passed" : checks.passed + " checks passed";
    rows.push({ check: "rollup", tone: checks.passed ? "success" : "muted", text: passed + (checks.skipped ? " · " + checks.skipped + " skipped" : "") });
  }
  if (d.commit.checkRunsTruncated) rows.push({ check: "rollup", tone: "muted", text: "Some checks are only available on GitHub" });

  const pending = d.reviewers.filter(r => r.requested).map(r => "@" + r.login).join(", ");
  const required = pr.reviewDecision === "REVIEW_DECISION_REVIEW_REQUIRED";
  const changes = d.reviewers.filter(r => !r.stale && r.state === "PULL_REQUEST_REVIEW_STATE_CHANGES_REQUESTED");
  if (pr.reviewDecision === "REVIEW_DECISION_CHANGES_REQUESTED" || changes.length) {
    rows.push({ tone: "error", text: "Changes requested", task: "review", detail: changes.map(r => "@" + r.login).join(", ") });
  } else if (pr.reviewDecision === "REVIEW_DECISION_APPROVED") {
    rows.push({ tone: "success", text: "Review approved" });
  }
  const { requested } = reviewAccess(d, login);
  if (required || pending) {
    rows.push({ requested, tone: required || requested ? "warning" : "accent", task: requested ? "review-request" : undefined, text: required ? "Review required" : "Review requested", detail: pending });
  }
  if (login && d.reviewers.some(r => r.stale && !r.isTeam && r.login.toLowerCase() === login.toLowerCase())) {
    rows.push({ tone: "warning", task: requested ? undefined : "review-request", text: "New commits since your review" });
  }
  const threads = d.reviewThreads.filter(t => !t.isResolved);
  if (threads.length) {
    rows.push({ tone: "warning", task: "conversations", text: threads.length + (d.reviewThreadsTruncated ? "+" : "") +
      (threads.length === 1 && !d.reviewThreadsTruncated ? " unresolved conversation" : " unresolved conversations"),
      detail: threads.slice(0, 3).map(t => t.path + (t.line ? ":" + t.line : "")).join(", ") });
  }
  return rows;
}

export function readiness(d: Detail, login: string): Readiness {
  const pr = d.summary;
  const base = pr.baseRef || "the base branch";
  const writer = d.viewerCanUpdate;
  if (pr.state === "PULL_REQUEST_STATE_MERGED") return {
    title: "Merged into " + base + (d.mergedBy ? " by @" + d.mergedBy : ""), tone: "merged",
    main: writer ? "revert" : undefined, secondary: [], rows: [],
  };
  if (pr.state === "PULL_REQUEST_STATE_CLOSED") return {
    title: "Closed without merging", tone: "muted", main: d.viewerCanReopen ? "reopen" : undefined, secondary: [], rows: [],
  };
  if (pr.state !== "PULL_REQUEST_STATE_OPEN") return { title: "Status unavailable", tone: "muted", secondary: [], rows: [] };

  const rows = requirements(d, login);
  const { own, requested } = reviewAccess(d, login);
  const secondary: Change[] = [];
  if (!pr.draft && (writer || own)) secondary.push("draft");
  if (d.viewerCanClose) secondary.push("close");
  const result = (title: string, tone: Tone, main?: Change | Operation): Readiness => ({ title, tone, main, rows, secondary });
  const { headSha, mergeable, mergeStateStatus: state } = d.commit;
  const conflict = mergeable === "MERGEABLE_CONFLICTING" || state === "MERGE_STATE_STATUS_DIRTY";
  const behind = state === "MERGE_STATE_STATUS_BEHIND";
  const blocked = behind || state === "MERGE_STATE_STATUS_BLOCKED";
  if (conflict) rows.unshift({ tone: "error", task: "conflicts", text: "Resolve conflicts with " + base });
  else if (behind) rows.unshift({ tone: "warning", task: "behind", text: "Update this branch from " + base });
  else if (mergeable === "MERGEABLE_MERGEABLE") rows.push({ tone: "success", text: "No conflicts with " + base });
  if (!writer && !own) {
    for (const row of rows) if (row.task !== "review-request") delete row.task;
  }
  if (blocked && !rows.some(r => r.tone === "error" || r.tone === "warning")) {
    rows.unshift({ tone: "warning", text: "Branch protection requirements are still pending" });
  }
  if (d.autoMergeEnabled) {
    const method = order.find(k => methods[k].value === d.autoMergeMethod);
    return result("Auto-merge on" + (method ? " · " + methods[method].title : ""), "accent", writer ? "cancel" : undefined);
  }
  if (pr.draft) return result("Draft pull request", "muted", writer || own ? "ready" : undefined);
  if (conflict) return result("Merge conflicts", "error");
  if (!writer) return result(requested ? "Waiting on your review" : "Write access required to merge", "muted");
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(headSha) || !pr.baseRef) return result("Refresh to verify the merge target", "warning");
  if (!allowedMethods(d.mergeMethodsAllowed).length) return result("No supported merge methods", "warning");
  if (blocked) {
    if (!d.autoMergeAllowed) rows.push({ tone: "muted", text: "Auto-merge is off for this repository" });
    const title = behind ? "Branch is behind " + base : requested ? "Waiting on your review" :
      rows.find(r => r.tone === "error" || r.tone === "warning")?.text ?? "Merge blocked";
    return result(title, "warning", d.autoMergeAllowed ? "auto" : undefined);
  }
  if (state !== "MERGE_STATE_STATUS_CLEAN" && state !== "MERGE_STATE_STATUS_UNSTABLE" && state !== "MERGE_STATE_STATUS_HAS_HOOKS") {
    return result("Checking mergeability", "muted", state === "MERGE_STATE_STATUS_DRAFT" ? undefined : "merge");
  }
  if (state === "MERGE_STATE_STATUS_UNSTABLE") rows.unshift({ tone: "warning", text: "GitHub allows merging with failing optional checks" });
  if (state === "MERGE_STATE_STATUS_HAS_HOOKS") rows.push({ tone: "muted", text: "Repository hooks run at merge time" });
  return requested ? result("Waiting on your review", "warning", "merge") :
    state === "MERGE_STATE_STATUS_UNSTABLE" ? result("Merge allowed with warnings", "warning", "merge") :
    result("Ready to merge", "success", "merge");
}

export function mergeGuard(previous: Detail, current: Detail, operation: Operation, method: Method | undefined,
  deleteBranch: boolean, enabled: boolean, login: string) {
  const before = previous.summary, pr = current.summary;
  const { headSha, baseSha, isHead, mergeStateStatus } = current.commit;
  if (!isHead || previous.commit.headSha !== headSha || before.headRef !== pr.headRef || before.baseRef !== pr.baseRef || previous.commit.baseSha !== baseSha) {
    return "The head or base changed. Close this dialog and review the latest diff.";
  }
  if (!enabled || readiness(current, login).main !== operation) return "Merge availability changed. Check the latest status.";
  if (operation === "merge" && (mergeStateStatus === "MERGE_STATE_STATUS_UNKNOWN" ||
      mergeStateStatus === "MERGE_STATE_STATUS_UNSPECIFIED")) return "Waiting for GitHub to check mergeability.";
  if (!method || !allowedMethods(current.mergeMethodsAllowed).includes(method)) return "Choose an available method.";
  if (deleteBranch && (operation !== "merge" || keepBranchReason(current))) return "Branch deletion is unavailable. Review the latest status.";
  return "";
}

// The aggregate and the list of runs can be from different instants.
// Never hide an aggregate failure just because its run isn't listed.
export function checkSummary(d: Detail) {
  const { checks: rollup, checkRuns: runs } = d.commit;
  const count = (tone: ReturnType<typeof checkTone>) => runs.filter(c => checkTone(c) === tone).length;
  const approvals = count("approval");
  const total = Math.max(rollup?.total ?? 0, runs.length);
  const failed = Math.max(rollup?.failed ?? 0, count("error"));
  const pending = Math.max((rollup?.pending ?? 0) - approvals, count("pending"));
  const passed = total === runs.length ? count("success") : rollup?.passed ?? 0;
  const skipped = total === runs.length ? count("skipped") : rollup?.skipped ?? 0;
  const failure = failed || rollup?.state === "CHECK_ROLLUP_STATE_FAILURE" || rollup?.state === "CHECK_ROLLUP_STATE_ERROR";
  const waiting = pending || (!approvals && (rollup?.state === "CHECK_ROLLUP_STATE_PENDING" || rollup?.state === "CHECK_ROLLUP_STATE_EXPECTED"));
  const label = (n: number, what: string) => n + (n === 1 ? " check " : " checks ") + what;
  const text = failure ? failed ? label(failed, "failing") : "Checks failing" :
    waiting ? pending ? label(pending, "running") : "Waiting on checks" :
    passed ? label(passed, "passed") : skipped ? label(skipped, "skipped") : "Checks";
  const detail = [failure && pending && pending + " running", (failure || waiting) && passed && passed + " passed",
    (failure || waiting || passed) && skipped && skipped + " skipped"].filter(Boolean).join(" · ");
  return { total, text, detail, failure: !!failure, waiting: !!waiting, approvals, passed };
}
