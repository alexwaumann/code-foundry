import type { DiffFile, GetDashboardResponse, LineSide, PullRequest, PullRequestDetail, PullRequestTarget } from "@cf/view";

export function target(pr: PullRequest): PullRequestTarget {
  return { repo: pr.repoSlug, number: pr.number };
}

export function key(pr: PullRequest) {
  return pr.repoSlug.toLowerCase() + "#" + pr.number;
}

export const sections = {
  needs: "Needs your review",
  reviewed: "Reviewed by you",
  authored: "Your pull requests",
  projects: "Everything else open",
  merged: "Merged · 7 days",
};
export type Section = keyof typeof sections;
export const groups = Object.keys(sections) as Section[];
export type Tone = "error" | "warning" | "success" | "muted" | "accent" | "merged";
export type Status = { label: string; tone: Tone; rank: number };
export interface Row {
  pr: PullRequest;
  status: Status;
  reason?: string;
  involved?: boolean;
}

export function statusLabel(label: string) {
  return label.replace(/^Checks /, "CI ");
}

export function state(pr: PullRequest): Status {
  function status(label: string, tone: Tone = "muted", rank = 6) {
    return { label, tone, rank };
  }
  const checks = pr.checks;
  const running = checks && (checks.pending > 0 || ["CHECK_ROLLUP_STATE_PENDING", "CHECK_ROLLUP_STATE_EXPECTED"].includes(checks.state));
  const merge = pr.mergeStateStatus;
  if (pr.state === "PULL_REQUEST_STATE_MERGED") return status("Merged", "merged");
  if (pr.state === "PULL_REQUEST_STATE_CLOSED") return status("Closed", "error");
  if (pr.mergeable === "MERGEABLE_CONFLICTING" || merge === "MERGE_STATE_STATUS_DIRTY") return status("Conflicts", "error", 1);
  if (checks && (checks.failed || ["CHECK_ROLLUP_STATE_ERROR", "CHECK_ROLLUP_STATE_FAILURE"].includes(checks.state))) return status("Checks failing", "error", 2);
  if (pr.reviewDecision === "REVIEW_DECISION_CHANGES_REQUESTED") return status("Changes requested", "error", 3);
  if (merge === "MERGE_STATE_STATUS_BEHIND") return status("Behind base", "warning", 4);
  if (merge === "MERGE_STATE_STATUS_BLOCKED" && !pr.draft && pr.reviewDecision !== "REVIEW_DECISION_REVIEW_REQUIRED" && !running) return status("Blocked", "warning", 5);
  if (pr.draft) return status("Draft");
  if (pr.partial) return status("Partial data");
  if (pr.reviewRequests.length && pr.reviewDecision !== "REVIEW_DECISION_APPROVED") return status("Awaiting review · " + pr.reviewRequests.length);
  if (!pr.reviewRequests.length && !pr.latestReviews.length && pr.reviewDecision !== "REVIEW_DECISION_APPROVED") return status("No reviewers");
  if (running) return status("Checks running", "warning");
  if (pr.reviewDecision !== "REVIEW_DECISION_REVIEW_REQUIRED" &&
    ["MERGE_STATE_STATUS_CLEAN", "MERGE_STATE_STATUS_HAS_HOOKS", "MERGE_STATE_STATUS_UNSTABLE"].includes(merge)) return status("Ready to merge", "success");
  return status("Open");
}

function time(value?: string) {
  return value ? Date.parse(value) || 0 : 0;
}

export function queues(d: GetDashboardResponse) {
  const viewer = d.viewer?.login.toLowerCase();
  const rows: Record<Section, Row[]> = { needs: [], authored: [], reviewed: [], projects: [], merged: [] };
  const row = (pr: PullRequest, reason?: string) => ({ pr, reason, status: state(pr) });
  const seen = new Set<string>();
  function include(pr: PullRequest) {
    if (seen.has(key(pr))) return false;
    seen.add(key(pr));
    return true;
  }
  for (const pr of d.reviewRequested) {
    if (include(pr)) {
      const team = viewer && pr.reviewRequests.length && !pr.reviewRequests.some(login => login.toLowerCase() === viewer);
      rows.needs.push(row(pr, team ? "Team request" : "Requested"));
    }
  }
  for (const pr of d.reviewed) {
    if (!include(pr)) continue;
    const mine = pr.latestReviews.find(r => r.author.toLowerCase() === viewer);
    if (mine && pr.headSha && mine.commitSha !== pr.headSha) rows.needs.push(row(pr, "New commits"));
    else if (mine?.state === "PULL_REQUEST_REVIEW_STATE_DISMISSED") rows.needs.push(row(pr, "Dismissed"));
    else rows.reviewed.push(row(pr, mine?.state === "PULL_REQUEST_REVIEW_STATE_APPROVED" ? "Approved" :
      mine?.state === "PULL_REQUEST_REVIEW_STATE_CHANGES_REQUESTED" ? "Changes requested" : "Commented"));
  }
  // An author may also appear in the reviewed list. Only the project
  // section excludes every PR already present in a personal queue.
  const authored = new Set<string>();
  for (const pr of d.authored) {
    if (!authored.has(key(pr))) rows.authored.push(row(pr));
    authored.add(key(pr));
    seen.add(key(pr));
  }
  for (const pr of d.projectOpen?.pullRequests ?? []) {
    if (!include(pr)) continue;
    const entry = row(pr);
    if (entry.status.label === "Ready to merge") entry.status.label = pr.reviewDecision === "REVIEW_DECISION_APPROVED" ? "Approved" : "Mergeable";
    rows.projects.push(entry);
  }
  seen.clear();
  for (const pr of d.recentlyMerged) if (include(pr)) rows.merged.push({ ...row(pr), involved: true });
  for (const pr of d.projectMerged?.pullRequests ?? []) if (include(pr)) rows.merged.push(row(pr));
  for (const section of groups) {
    rows[section].sort((a, b) => {
      if (section === "merged") return time(b.pr.mergedAt) - time(a.pr.mergedAt);
      if (section === "authored" && a.status.rank !== b.status.rank) return a.status.rank - b.status.rank;
      return time(b.pr.updatedAt) - time(a.pr.updatedAt);
    });
  }
  return rows;
}

export function filtered(rows: ReturnType<typeof queues>, query: string, repo: string, attention: boolean) {
  const words = query.trim().toLowerCase().split(/\s+/);
  const matches = { ...rows };
  for (const group of groups) {
    matches[group] = rows[group].filter(({ pr, reason, status }) => {
      if (repo && pr.repoSlug.toLowerCase() !== repo.toLowerCase()) return false;
      if (attention && group !== "needs" && !(group === "authored" && status.rank <= 5)) return false;
      const text = [key(pr), pr.title, "@" + pr.author, pr.headRef, reason, status.label, statusLabel(status.label)].join(" ").toLowerCase();
      return words.every(word => text.includes(word));
    });
  }
  return matches;
}

function comments(d: PullRequestDetail) {
  const ids = new Set(d.reviewThreads.flatMap(thread => thread.comments.map(c => c.id)));
  return d.comments.filter(c => !c.id || !ids.has(c.id))
    .map((comment, index) => ({
      kind: "comment" as const, id: "comment-" + (comment.id || index), at: comment.createdAt, comment,
      rank: comment.kind === "PULL_REQUEST_COMMENT_KIND_REVIEW" ? 4 : 3,
    }));
}

function ordered<T extends { at?: string; rank: number }>(rows: T[], oldest: boolean) {
  const dir = oldest ? 1 : -1;
  const date = (row: T) => time(row.at) || (row.rank === 5 ? Number.MAX_SAFE_INTEGER : null);
  return rows.sort((a, b) => {
    const left = date(a), right = date(b);
    if (left === null || right === null) return left === right ? 0 : left === null ? 1 : -1;
    return dir * (left - right || a.rank - b.rank);
  });
}

export function conversation(d: PullRequestDetail, oldest = false) {
  const threads = d.reviewThreads.map(thread => ({
    kind: "thread" as const, id: "thread-" + thread.id, at: thread.comments[0]?.createdAt, thread, rank: 3,
  }));
  return ordered([...comments(d).map(c => ({ ...c, rank: 3 })), ...threads], oldest);
}

export function activity(d: PullRequestDetail, oldest = false) {
  const pr = d.pullRequest;
  const events: { kind: "event"; id: string; label: string; actor?: string; at?: string; rank: number }[] = [];
  if (pr) {
    events.push({ kind: "event", id: "opened", label: "Pull request opened", actor: pr.author, at: pr.createdAt, rank: 1 });
    if (pr.state === "PULL_REQUEST_STATE_MERGED") {
      events.push({ kind: "event", id: "merged", label: "Pull request merged", actor: d.mergedBy, at: pr.mergedAt || d.closedAt, rank: 5 });
    } else if (pr.state === "PULL_REQUEST_STATE_CLOSED") {
      events.push({ kind: "event", id: "closed", label: "Pull request closed", at: d.closedAt, rank: 5 });
    }
  }
  const commits = d.commits.map(commit => ({
    kind: "commit" as const, id: "commit-" + commit.sha, at: commit.committedAt, commit, rank: 2,
  }));
  return ordered([...comments(d), ...commits, ...events], oldest);
}

export function age(value: string | undefined, now: number) {
  if (!value || !time(value)) return "";
  const minutes = Math.max(0, Math.floor((now - time(value)) / 60000));
  if (!minutes) return "now";
  if (minutes < 60) return minutes + "m";
  if (minutes < 1440) return Math.floor(minutes / 60) + "h";
  if (minutes < 10080) return Math.floor(minutes / 1440) + "d";
  return new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** A line that a comment is on, in the diff of the commit `head`. `at` tells one jump from the next. */
export interface Location { path: string; line: number; side: LineSide; head: string; at: number }

export function matchingFiles(files: DiffFile[], query: string) {
  const term = query.trim().toLowerCase();
  return term ? files.filter(f => f.path.toLowerCase().includes(term) || f.oldPath?.toLowerCase().includes(term)) : files;
}
