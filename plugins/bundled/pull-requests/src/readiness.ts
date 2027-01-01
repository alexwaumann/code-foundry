import type { Check, MergeMethod, PRTaskKind, Work, WorkPlace } from "@cf/view";

/** The kinds of pr.task that a requirement hands to a thread: not those that start one of their own. */
export type RowTask = Exclude<PRTaskKind, "ask" | "explain" | "findings">;
/** The kinds of pr.task that a click hands over at once: all but ask, whose question the app's dialog asks. */
export type ClickTask = Exclude<PRTaskKind, "ask">;
import type { Detail } from "./data.js";
import { reviewAccess } from "./feedback.js";
import type { Tone } from "./model.js";

export const methods = {
  merge: { title: "Merge commit" },
  squash: { title: "Squash" },
  rebase: { title: "Rebase" },
} as const;
export type Method = keyof typeof methods;
export type Operation = "merge" | "auto";
export type Change = "ready" | "draft" | "close" | "reopen" | "revert" | "cancel";
const controlLabels: Record<Operation | Change, string> = {
  merge: "Merge…", auto: "Merge when ready…", cancel: "Cancel auto-merge", ready: "Ready for review",
  draft: "Convert to draft", close: "Close pull request", reopen: "Reopen pull request", revert: "Revert",
};
/**
 * A lifecycle button's words, with `running` the page's action that runs. Merge… and Merge when
 * ready… keep theirs while they run: they open the app's merge dialog over the page, where the
 * user is still deciding, and the dialog shows its own progress. The others say Working….
 */
export function controlLabel(key: Operation | Change, running = ""): string {
  return running === key && key !== "merge" && key !== "auto" ? "Working…" : controlLabels[key];
}
const taskLabels: Record<RowTask, string> = {
  checks: "Fix", changes: "Address", conversations: "Address", conflicts: "Resolve", behind: "Update", review: "Review",
};
/**
 * A task button's words: where pr.task sends the task when nobody picks, as pr.get's work says for
 * this tab's thread. The window's buttons say the same. A task that pushes goes only to the thread
 * that asks, or to a new one.
 */
export function taskButton(kind: RowTask, work: Work): string {
  if (kind === "review") {
    const goes = work.review.goes;
    return goes.opens ? "Open thread" : goes.threadId ? "Re-review in same thread" : "Review in new thread";
  }
  return taskLabels[kind] + (work.fix.goes.threadId ? " in this thread" : " in new thread");
}
const taskTitles: Record<ClickTask, string> = {
  checks: "Fix the checks of", changes: "Address the changes requested on", conversations: "Address the conversations on",
  conflicts: "Resolve the conflicts of", behind: "Update", review: "Review", explain: "Explain", findings: "Fix the findings on",
};
/** What a task does, as the toast that says where it went names it: "Fix the checks of #145". */
export function taskTitle(kind: ClickTask, number: number): string {
  return taskTitles[kind] + " #" + number;
}
/** Where a task goes as pr.get's work says it, and the other places it can go; none for a kind that starts a thread of its own. */
export function routeOf(kind: ClickTask, work: Work) {
  return kind === "review" ? work.review : kind === "explain" || kind === "findings" ? undefined : work.fix;
}
/** A place in a task button's menu: "In a new thread", "In this thread", "In “Fix resize race”", "Open “Fix resize race”". */
export function placeLabel(place: WorkPlace, name: (id: string) => string): string {
  if (!place.threadId) return "In a new thread";
  if (place.opens) return "Open “" + name(place.threadId) + "”";
  return place.asks ? "In this thread" : "In “" + name(place.threadId) + "”";
}
export interface Requirement { requested?: boolean; check?: "rollup" | "approval"; link?: string; task?: RowTask; text: string; detail?: string; tone: Tone }
export interface Readiness {
  title: string;
  tone: Tone;
  rows: Requirement[];
  main?: Change | Operation;
  secondary: Change[];
}

const order = Object.keys(methods) as Method[];
export function allowedMethods(allowed: MergeMethod[]) {
  // Older cached details have an empty list. The daemon and GitHub
  // recheck the method when performing the action.
  return order.filter(key => !allowed.length || allowed.includes(key));
}

export function checkTone(c: Check) {
  switch (c.conclusion) {
    case "action-required": return "approval";
    case "success": return "success";
    case "neutral":
    case "skipped":
    case "stale": return "skipped";
    case undefined:
      return c.status === "waiting" || /approv/i.test(c.description ?? "") ? "approval" : "pending";
    default: return "error";
  }
}

function requirements(d: Detail, login: string) {
  const pr = d.pullRequest;
  const rows: Requirement[] = [];
  const { checks } = d.commit, checkRuns = checks.items;
  const waiting = checkRuns.filter(c => checkTone(c) === "approval");
  if (waiting.length) rows.push({ check: "approval", tone: "warning", text: "Workflow approval needed", link: waiting.find(c => c.url)?.url, detail: waiting.map(c => c.name).join(", ") });
  const failed = checkRuns.filter(c => checkTone(c) === "error");
  if (failed.length || checks.failed || checks.state === "error" || checks.state === "failure") {
    rows.push({ check: "rollup", tone: "error", text: "Checks failing", task: "checks", detail: failed.slice(0, 3).map(c => c.name).join(", ") });
  }
  if (checks.pending || checks.state === "pending" || checks.state === "expected" ||
    checkRuns.some(c => checkTone(c) === "pending")) rows.push({ check: "rollup", tone: "warning", text: "Waiting on checks" });
  if (checks.total && !rows.length && checks.passed + checks.skipped === checks.total) {
    const passed = checks.passed === 1 ? "1 check passed" : checks.passed + " checks passed";
    rows.push({ check: "rollup", tone: checks.passed ? "success" : "muted", text: passed + (checks.skipped ? " · " + checks.skipped + " skipped" : "") });
  }
  if (checks.more) rows.push({ check: "rollup", tone: "muted", text: "Some checks are only available on GitHub" });

  const pending = d.reviewers.items.filter(r => r.requested).map(r => "@" + r.login).join(", ");
  const required = pr.review.decision === "review-required";
  const changes = d.reviewers.items.filter(r => !r.stale && r.state === "changes-requested");
  if (pr.review.decision === "changes-requested" || changes.length) {
    rows.push({ tone: "error", text: "Changes requested", task: "changes", detail: changes.map(r => "@" + r.login).join(", ") });
  } else if (pr.review.decision === "approved") {
    rows.push({ tone: "success", text: "Review approved" });
  }
  const { requested, again } = reviewAccess(d, login);
  if (required || pending) {
    rows.push({ requested, tone: required || requested ? "warning" : "accent", task: requested ? "review" : undefined, text: required ? "Review required" : "Review requested", detail: pending });
  }
  if (again) rows.push({ tone: "warning", task: "review", text: again === "dismissed" ? "Your review was dismissed" : "New commits since your review" });
  const threads = d.reviewThreads.items.filter(t => !t.resolved);
  if (threads.length) {
    rows.push({ tone: "warning", task: "conversations", text: threads.length + (d.reviewThreads.more ? "+" : "") +
      (threads.length === 1 && !d.reviewThreads.more ? " unresolved conversation" : " unresolved conversations"),
      detail: threads.slice(0, 3).map(t => t.path + (t.line ? ":" + t.line : "")).join(", ") });
  }
  return rows;
}

/** GitHub says "unstable" of failing checks that are not required, and as well while they only run. */
export function optionalChecks(d: Detail): "" | "running" | "failing" {
  if (d.commit.mergeStatus !== "unstable") return "";
  const { failure, waiting, approvals } = checkSummary(d);
  return !failure && (waiting || approvals) ? "running" : "failing";
}

/** Whether the pull request is still as an action left it. Another tab, gh or GitHub can have changed it since. */
export function stands({ operation, pending }: { operation: Change | Operation; pending?: boolean }, d: Detail) {
  const { state, draft } = d.pullRequest;
  const open = state === "open", auto = d.merging.autoMerge.enabled;
  switch (operation) {
    case "merge": return pending ? open : state === "merged";
    case "revert": return state === "merged";
    case "close": return state === "closed";
    case "reopen": return open;
    case "ready": return open && !draft;
    case "draft": return open && draft;
    case "auto": return open && auto;
    case "cancel": return open && !auto;
  }
}

export function readiness(d: Detail, login: string): Readiness {
  const pr = d.pullRequest;
  const base = pr.base.branch || "the base branch";
  const writer = d.viewer.canUpdate;
  if (pr.state === "merged") return {
    title: "Merged into " + base + (d.mergedBy?.login ? " by @" + d.mergedBy.login : ""), tone: "merged",
    main: writer ? "revert" : undefined, secondary: [], rows: [],
  };
  if (pr.state === "closed") return {
    title: "Closed without merging", tone: "muted", main: d.viewer.canReopen ? "reopen" : undefined, secondary: [], rows: [],
  };

  const rows = requirements(d, login);
  const { own, requested } = reviewAccess(d, login);
  const secondary: Change[] = [];
  if (!pr.draft && (writer || own)) secondary.push("draft");
  if (d.viewer.canClose) secondary.push("close");
  const result = (title: string, tone: Tone, main?: Change | Operation): Readiness => ({ title, tone, main, rows, secondary });
  const { sha: headSha, mergeable, mergeStatus: state } = d.commit;
  // Whether it can merge, and why not, is the daemon's: pr.merge holds every caller to it. The rows show GitHub's facts.
  const { methods: allowed, autoMerge, blocker, unknown, reason } = d.merging;
  const conflict = mergeable === "conflicting" || state === "dirty";
  const behind = state === "behind";
  const blocked = blocker === "behind" || blocker === "blocked";
  if (conflict) rows.unshift({ tone: "error", task: "conflicts", text: "Resolve conflicts with " + base });
  else if (behind) rows.unshift({ tone: "warning", task: "behind", text: "Update this branch from " + base });
  else if (mergeable === "mergeable") rows.push({ tone: "success", text: "No conflicts with " + base });
  if (!writer && !own) {
    for (const row of rows) if (row.task !== "review") delete row.task;
  }
  if (blocked && !rows.some(r => r.tone === "error" || r.tone === "warning")) {
    rows.unshift({ tone: "warning", text: "Branch protection requirements are still pending" });
  }
  if (autoMerge.enabled) {
    const method = autoMerge.method;
    return result("Auto-merge on" + (method ? " · " + methods[method].title : ""), "accent", writer ? "cancel" : undefined);
  }
  if (pr.draft) return result("Draft pull request", "muted", writer || own ? "ready" : undefined);
  if (blocker === "access") return result(requested ? "Waiting on your review" : "Write access required to merge", "muted");
  if (blocker === "conflicts") return result("Merge conflicts", "error");
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(headSha) || !pr.base.branch) return result("Refresh to verify the merge target", "warning");
  if (!allowedMethods(allowed).length) return result("No supported merge methods", "warning");
  if (blocked) {
    if (!autoMerge.allowed) rows.push({ tone: "muted", text: "Auto-merge is off for this repository" });
    const title = blocker === "behind" ? "Branch is behind " + base : requested ? "Waiting on your review" :
      rows.find(r => r.tone === "error" || r.tone === "warning")?.text ?? "Merge blocked";
    return result(title, "warning", autoMerge.allowed ? "auto" : undefined);
  }
  if (blocker) return result(reason ?? "Merge blocked", "warning");
  // GitHub has not said yet: the merge is tried, and GitHub decides.
  if (unknown) return result("Checking mergeability", "muted", "merge");
  const failing = optionalChecks(d) === "failing";
  if (failing) rows.unshift({ tone: "warning", text: "GitHub allows merging with failing optional checks" });
  if (state === "has-hooks") rows.push({ tone: "muted", text: "Repository hooks run at merge time" });
  return requested ? result("Waiting on your review", "warning", "merge") :
    failing ? result("Merge allowed with warnings", "warning", "merge") :
    result("Ready to merge", "success", "merge");
}

// The aggregate and the list of runs can be from different instants.
// Never hide an aggregate failure just because its run isn't listed.
export function checkSummary(d: Detail) {
  const rollup = d.commit.checks, runs = rollup.items;
  const count = (tone: ReturnType<typeof checkTone>) => runs.filter(c => checkTone(c) === tone).length;
  const approvals = count("approval");
  const total = Math.max(rollup?.total ?? 0, runs.length);
  const failed = Math.max(rollup?.failed ?? 0, count("error"));
  const pending = Math.max((rollup?.pending ?? 0) - approvals, count("pending"));
  const passed = total === runs.length ? count("success") : rollup?.passed ?? 0;
  const skipped = total === runs.length ? count("skipped") : rollup?.skipped ?? 0;
  const failure = failed || rollup?.state === "failure" || rollup?.state === "error";
  const waiting = pending || (!approvals && (rollup?.state === "pending" || rollup?.state === "expected"));
  const label = (n: number, what: string) => n + (n === 1 ? " check " : " checks ") + what;
  const text = failure ? failed ? label(failed, "failing") : "Checks failing" :
    waiting ? pending ? label(pending, "running") : "Waiting on checks" :
    passed ? label(passed, "passed") : skipped ? label(skipped, "skipped") : "Checks";
  const detail = [failure && pending && pending + " running", (failure || waiting) && passed && passed + " passed",
    (failure || waiting || passed) && skipped && skipped + " skipped"].filter(Boolean).join(" · ");
  return { total, text, detail, failure: !!failure, waiting: !!waiting, approvals, passed };
}
