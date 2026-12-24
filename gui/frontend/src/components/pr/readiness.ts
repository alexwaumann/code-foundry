/**
 * The Pull request surface's readiness as pure data: the header's status (headline) and
 * buttons (footer), and one row per requirement (draft, checks, reviews, conversations,
 * conflicts, behind) for Overview's cards (ReadinessBox.tsx). Table-tested in readiness.test.ts. The daemon and GitHub decide; this
 * only says what the detail shows.
 */
import type { CheckView, PullRequestDetailView, PullRequestReviewerView } from "@/api/gh";
import { mergeAvailability } from "./merge";
import { ago, checkTone, threadLocation, type Tone } from "./model";
import { reviewVisible, sameLogin } from "./review";

/** A row's or the headline's colour: the PR tones plus info (auto-merge). */
export type ReadyTone = Tone | "info";

/** The glyph of a row or the headline (ReadinessBox maps them to lucide icons). */
export type ReadyIcon =
  | "draft"
  | "failure"
  | "running"
  | "success"
  | "clock"
  | "eye"
  | "conversation"
  | "conflict"
  | "behind"
  | "approval"
  | "merged"
  | "closed"
  | "warning"
  | "auto-merge"
  | "lock"
  | "none";

/**
 * The issue an issue row hands to a thread: pr.task's kinds (internal/command). PR D2 fills
 * the row's slot with its "Fix/Address/Resolve/Update/Review in …" button.
 */
/** A row's task: a pr.task kind. "review" is a read-only review of someone else's; "changes" addresses the ones requested. */
export type TaskKind = "checks" | "changes" | "conversations" | "conflicts" | "behind" | "review";

export type RowId = "draft" | "checks" | "workflow-approval" | "review" | "review-request" | "review-stale" | "conversations" | "conflicts" | "behind" | "blocked" | "mergeable" | "merged" | "closed";

/** A line under a row's title. */
export type SubLine =
  | { kind: "text"; text: string }
  /** A check by name (the component adds its duration with its own clock). */
  | { kind: "check"; check: CheckView }
  | { kind: "person"; login: string; avatarUrl: string; tone: ReadyTone; text: string }
  /** Review threads: "file.go:12" each, the full path for the tooltip. */
  | { kind: "locations"; items: { text: string; path: string; outdated: boolean }[] }
  | { kind: "commit"; sha: string };

/** A row's own button (the thread tasks are `task`, not an action; the state's own action is the header's, ReadinessFooter.main). */
export type RowAction = { kind: "approve-workflow"; url: string };

export interface ReadinessRow {
  id: RowId;
  tone: ReadyTone;
  icon: ReadyIcon;
  title: string;
  /** Muted text after the title ("· 2 pending · 2 passed"); "" for none. */
  meta: string;
  lines: SubLine[];
  action: RowAction | null;
  /** The issue this row can hand to a thread; null for passing rows. */
  task: TaskKind | null;
  /**
   * It keeps the pull request from merging ("Not ready to merge"). Never when GitHub can
   * merge it now (mergeableNow): the row then only informs.
   */
  blocking: boolean;
  /** The checks row: it expands to every check. */
  expandable: boolean;
}

export type FooterMerge = "merge" | "auto-merge" | "cancel-auto-merge";

/** The state's main action in the header: a merge control, Ready for review (a draft), or Revert (merged). */
export type MainAction = FooterMerge | "ready" | "revert";

/** The header's buttons. */
export interface ReadinessFooter {
  /** Review ▾ (reviewVisible). */
  review: boolean;
  /** The viewer's review is requested: Review ▾ is the primary button. */
  reviewPrimary: boolean;
  /** The right-hand control; null when the viewer has none (no write access, closed). */
  main: MainAction | null;
  /** A line inside the Merge ▾ menu ("Auto-merge is off for this repository"). */
  mergeNote: string | null;
}

export interface Readiness {
  /**
   * The header's status: the state in words ("Ready to merge", "Merged"); quiet text after them
   * only for an end state ("a3f9c21 into main 2h ago", "3d ago").
   */
  headline: { icon: ReadyIcon; tone: ReadyTone; title: string; meta: string };
  rows: ReadinessRow[];
  footer: ReadinessFooter;
}

/**
 * The header's wash and the colour of its status: ready is success; open but not ready
 * (a pending or info headline) is warning; merged and closed their own; a draft, a viewer
 * who cannot merge and a merge state still being computed none (neutral).
 */
export type StatusTone = "success" | "warning" | "merged" | "failure" | "neutral";

export function statusTone(t: ReadyTone): StatusTone {
  switch (t) {
    case "success":
    case "merged":
    case "failure":
      return t;
    case "pending":
    case "info":
      return "warning";
    default:
      return "neutral";
  }
}

/** Keep the daemon's order (failures first, then pending). Runs awaiting approval have their own card. */
export function cardChecks(checks: readonly CheckView[]): CheckView[] {
  return checks.filter((c) => {
    const tone = checkTone(c);
    return (tone === "failure" || tone === "pending") && !awaitingApproval(c);
  });
}

/**
 * The requirement cards under Overview: `issues`, one card each (what is not passing), and
 * `passed`, one quiet card for them all. A checks row only skipped checks counts as passed;
 * the other neutral rows ("No reviews yet", "No checks") say nothing the details do not.
 * Merged and closed pull requests have none.
 */
export function readinessCards(rows: readonly ReadinessRow[], state: string): { issues: ReadinessRow[]; passed: ReadinessRow[] } {
  if (state !== "open") return { issues: [], passed: [] };
  const issue = (row: ReadinessRow) => row.tone === "failure" || row.tone === "pending" || row.tone === "info" || row.tone === "draft";
  return {
    issues: rows.filter(issue),
    passed: rows.filter((row) => row.tone === "success" || (row.tone === "neutral" && row.id === "checks" && row.expandable)),
  };
}

export const AUTO_MERGE_OFF_NOTE = "Auto-merge is off for this repository";

/** How many failing (or running) checks a row names before "and N more". */
export const NAMED_CHECKS = 3;

const plural = (n: number, one: string, many = `${one}s`): string => `${String(n)} ${n === 1 ? one : many}`;
const baseOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/**
 * Whether the detail is not a cached copy served in place of a fetch: after one failed
 * (fetchFailed), or ahead of one on its way (refreshing). That copy may predate fields such
 * as autoMergeAllowed, which then read false, so never treat false as final for it.
 * lastError alone cannot tell: a fresh fetch whose checks page failed sets it too
 * (checksTruncated), and a stale copy may carry a stored checksTruncated.
 */
export function detailFresh(d: Pick<PullRequestDetailView, "fetchFailed" | "refreshing">): boolean {
  return !d.fetchFailed && !d.refreshing;
}

/**
 * A queued run a maintainer has to approve: a first-time contributor's workflow
 * (GitHub's action_required), or a run waiting on an approval.
 */
export function awaitingApproval(c: Pick<CheckView, "conclusion" | "status" | "description">): boolean {
  if (c.conclusion === "action_required" || c.status === "waiting") return true;
  return checkTone(c) === "pending" && /approv/i.test(c.description);
}

interface CheckCounts {
  failed: number;
  running: number;
  passed: number;
  skipped: number;
  /** The rollup says failing without a failed count (a commit status). */
  failing: boolean;
}

/**
 * The checks' counts: from the list (approval runs left out), else from the rollup (a
 * detail built from a summary lists none, and a list read before the rollup moved has the old
 * ones). A truncated list counts the larger of the
 * rollup's and the list's per state: neither alone sees every check.
 */
function checkCounts(d: PullRequestDetailView, checks: CheckView[]): CheckCounts {
  const r = d.pullRequest.checks;
  const rollupFailing = r.state === "failure" || r.state === "error";
  if (d.checks.length === 0 || d.checksBehind) return { failed: r.failed, running: r.pending, passed: r.passed, skipped: r.skipped, failing: r.failed === 0 && rollupFailing };
  const n = { failed: 0, running: 0, passed: 0, skipped: 0, failing: false };
  for (const c of checks) {
    const t = checkTone(c);
    if (t === "failure") n.failed++;
    else if (t === "pending") n.running++;
    else if (t === "success") n.passed++;
    else n.skipped++;
  }
  if (!d.checksTruncated) return n;
  const failed = Math.max(n.failed, r.failed);
  return { failed, running: Math.max(n.running, r.pending), passed: Math.max(n.passed, r.passed), skipped: Math.max(n.skipped, r.skipped), failing: failed === 0 && rollupFailing };
}

const named = (checks: CheckView[]): SubLine[] => {
  const lines: SubLine[] = checks.slice(0, NAMED_CHECKS).map((check) => ({ kind: "check", check }));
  if (checks.length > NAMED_CHECKS) lines.push({ kind: "text", text: `and ${String(checks.length - NAMED_CHECKS)} more` });
  return lines;
};

/** The checks row, or null when every check waits for approval (that row says so). */
function checksRow(d: PullRequestDetailView, checks: CheckView[], open: boolean): ReadinessRow | null {
  if (d.checks.length > 0 && checks.length === 0) return null;
  const n = checkCounts(d, checks);
  const total = n.failed + n.running + n.passed + n.skipped;
  const row = (tone: ReadyTone, icon: ReadyIcon, title: string, meta: string[], lines: SubLine[], blocking: boolean): ReadinessRow => ({
    id: "checks",
    tone,
    icon,
    title,
    meta: meta.filter(Boolean).join(" · "),
    lines,
    action: null,
    // Failing checks are a task even when they do not block (optional ones): PR D2 offers "Fix in …".
    task: tone === "failure" && open ? "checks" : null,
    blocking: blocking && open,
    expandable: d.checks.length > 0,
  });
  // A failing card's pending count includes queued checks as well as those already running.
  const running = n.running > 0 ? `${String(n.running)} ${n.failed > 0 || n.failing ? "pending" : "running"}` : "";
  const passed = n.passed > 0 ? `${String(n.passed)} passed` : "";
  const skipped = n.skipped > 0 ? `${String(n.skipped)} skipped` : "";
  if (d.checksTruncated) return truncatedChecksRow(d, checks, n, row, [running, passed, skipped]);
  if (n.failed > 0) {
    return row("failure", "failure", `${plural(n.failed, "check")} failing`, [running, passed, skipped], named(checks.filter((c) => checkTone(c) === "failure")), true);
  }
  if (n.failing) return row("failure", "failure", "Checks failing", [running, passed, skipped], [], true);
  if (n.running > 0) {
    return row("pending", "running", `${plural(n.running, "check")} running`, [passed, skipped], open ? named(checks.filter((c) => checkTone(c) === "pending")) : [], true);
  }
  if (total === 0) return row("neutral", "none", "No checks", [], [], false);
  if (n.passed === 0) return row("neutral", "none", `${plural(n.skipped, "check")} skipped`, [], [], false);
  const title = n.passed === 1 && n.skipped === 0 ? "1 check passed" : open ? `All ${plural(n.passed, "check")} passed` : `${plural(n.passed, "check")} passed`;
  return row("success", "success", title, [skipped], open ? [] : [{ kind: "text", text: "on the last push" }], false);
}

/**
 * The checks row when not every check was fetched: "120+ checks · 50 failing · 3 pending".
 * "All N passed" only when the rollup (which sees every check) says success.
 */
function truncatedChecksRow(
  d: PullRequestDetailView,
  checks: CheckView[],
  n: CheckCounts,
  row: (tone: ReadyTone, icon: ReadyIcon, title: string, meta: string[], lines: SubLine[], blocking: boolean) => ReadinessRow,
  [running, passed, skipped]: readonly [string, string, string],
): ReadinessRow {
  const r = d.pullRequest.checks;
  const total = Math.max(r.total, checks.length, n.failed + n.running + n.passed + n.skipped);
  const title = `${String(total)}+ checks`;
  const failing = n.failed > 0 ? `${String(n.failed)} failing` : n.failing ? "failing" : "";
  if (failing) return row("failure", "failure", title, [failing, running, passed, skipped], named(checks.filter((c) => checkTone(c) === "failure")), true);
  if (n.running > 0 || r.state === "pending" || r.state === "expected") return row("pending", "running", title, [running || "running", passed, skipped], named(checks.filter((c) => checkTone(c) === "pending")), true);
  if (r.state === "success") return row("success", "success", `All ${plural(total, "check")} passed`, [skipped], [], false);
  return row("neutral", "none", title, [passed, skipped], [], false);
}

const names = (rs: readonly PullRequestReviewerView[]): string => rs.map((r) => r.login).join(", ");

/** The viewer's own review as the stale row's line says it: "You approved 2d ago". */
const YOUR_REVIEW: Partial<Record<PullRequestReviewerView["state"], string>> = {
  approved: "You approved",
  changes_requested: "You requested changes",
  commented: "You commented",
  dismissed: "Your review was dismissed",
};

/**
 * The viewer's submitted review that commits landed after, with no new request for it (the
 * bell's "Review again", reviewQueue's new_commits): never on their own pull request.
 */
function staleReview(d: PullRequestDetailView, viewer: string): PullRequestReviewerView | undefined {
  if (sameLogin(d.pullRequest.author, viewer)) return undefined;
  return d.reviewers.find((r) => !r.isTeam && sameLogin(r.login, viewer) && !r.requested && r.stale && r.state !== "" && r.state !== "pending");
}

/**
 * The reviews rows of an open pull request: the viewer's requested review (or their review
 * that the head moved past: "Changed since your review", calm, never blocking), then what
 * the reviews say (changes requested, approved, required). The viewer is never in the
 * "waiting on" lists: their own row says it.
 */
function reviewRows(d: PullRequestDetailView, viewer: string, now: number): ReadinessRow[] {
  const pr = d.pullRequest;
  const isViewer = (r: PullRequestReviewerView) => !r.isTeam && sameLogin(r.login, viewer);
  const mine = d.reviewers.find((r) => r.requested && isViewer(r));
  const rows: ReadinessRow[] = [];
  const base = { action: null, expandable: false } as const;
  if (mine) {
    rows.push({
      ...base,
      id: "review-request",
      tone: "pending",
      icon: "eye",
      title: "Your review is requested",
      meta: "",
      lines: [{ kind: "text", text: pr.author ? `${pr.author} asked for your review` : "Asked for your review" }],
      task: "review",
      // Required reviews: the viewer's is the one missing.
      blocking: pr.review === "review_required",
    });
  }
  const stale = mine ? undefined : staleReview(d, viewer);
  if (stale) {
    const when = stale.submittedAtMs === null ? "" : ` ${ago(stale.submittedAtMs, now)}`;
    rows.push({
      ...base,
      id: "review-stale",
      tone: "info",
      icon: "eye",
      title: "Changed since your review",
      meta: "",
      lines: [{ kind: "text", text: `${YOUR_REVIEW[stale.state] ?? "You reviewed"}${when}` }],
      task: "review",
      blocking: false,
    });
  }
  const changes = d.reviewers.filter((r) => r.state === "changes_requested");
  const approved = d.reviewers.filter((r) => r.state === "approved");
  const waiting = d.reviewers.filter((r) => r.requested && r.state !== "changes_requested" && !isViewer(r));
  const approvals: SubLine[] = approved.slice(0, NAMED_CHECKS).map((r) => ({
    kind: "person",
    login: r.login,
    avatarUrl: r.avatarUrl,
    tone: "success",
    // As reviewerStatus says it: commits landed after the approval.
    text: `${r.login} approved${r.submittedAtMs === null ? "" : ` ${ago(r.submittedAtMs, now)}`}${r.stale ? " · on an older commit" : ""}`,
  }));
  if (changes.length > 0 || pr.review === "changes_requested") {
    const who = [names(changes), waiting.length > 0 ? `still waiting on ${names(waiting)}` : ""].filter(Boolean).join(" · ");
    rows.push({ ...base, id: "review", tone: "failure", icon: "failure", title: "Changes requested", meta: "", lines: who ? [{ kind: "text", text: who }] : [], task: "changes", blocking: true });
    return rows;
  }
  if (pr.review === "review_required") {
    if (mine && approvals.length === 0 && waiting.length === 0) return rows;
    const lines: SubLine[] = [...approvals, { kind: "text", text: waiting.length > 0 ? `Waiting on ${names(waiting)}` : "Waiting on a reviewer with write access" }];
    rows.push({ ...base, id: "review", tone: "pending", icon: "clock", title: approvals.length > 0 ? "More approvals required" : "Review required", meta: "", lines, task: null, blocking: true });
    return rows;
  }
  if (approvals.length > 0 || pr.review === "approved") {
    // Reviewers still requested (a code-owner team, say): when GitHub reports BLOCKED, they are why.
    const still: SubLine[] = waiting.length > 0 ? [{ kind: "text", text: `Still waiting on ${names(waiting)}` }] : [];
    const held = waiting.length > 0 && pr.mergeState === "blocked";
    rows.push({ ...base, id: "review", tone: held ? "pending" : "success", icon: held ? "clock" : "success", title: "Approved", meta: "", lines: [...approvals, ...still], task: null, blocking: held });
    return rows;
  }
  // Reviews are not required here.
  if (mine) return rows;
  rows.push({
    ...base,
    id: "review",
    tone: "neutral",
    icon: "clock",
    title: waiting.length > 0 ? "Review requested" : "No reviews yet",
    meta: "",
    lines: waiting.length > 0 ? [{ kind: "text", text: `Waiting on ${names(waiting)}` }] : [],
    task: null,
    blocking: false,
  });
  return rows;
}

function conversationsRow(d: PullRequestDetailView): ReadinessRow | null {
  const open = d.reviewThreads.filter((t) => !t.isResolved);
  if (open.length === 0) return null;
  // "3+": more threads exist than were fetched, so never the singular.
  const title = `${String(open.length)}${d.reviewThreadsTruncated ? "+" : ""} unresolved ${open.length === 1 && !d.reviewThreadsTruncated ? "conversation" : "conversations"}`;
  return {
    id: "conversations",
    tone: "pending",
    icon: "conversation",
    title,
    meta: "",
    lines: [{ kind: "locations", items: open.map((t) => ({ text: threadLocation({ path: baseOf(t.path), line: t.line }), path: threadLocation(t), outdated: t.isOutdated })) }],
    action: null,
    task: "conversations",
    blocking: true,
    expandable: false,
  };
}

/** Conflicts, behind (only when GitHub reports BEHIND: it then blocks), or no conflicts. */
function mergeabilityRows(d: PullRequestDetailView): ReadinessRow[] {
  const pr = d.pullRequest;
  const base = pr.baseRef || "the base branch";
  const row = (id: RowId, tone: ReadyTone, icon: ReadyIcon, title: string, lines: SubLine[], task: TaskKind | null): ReadinessRow => ({ id, tone, icon, title, meta: "", lines, action: null, task, blocking: task !== null, expandable: false });
  if (pr.mergeable === "conflicting" || pr.mergeState === "dirty") return [row("conflicts", "failure", "conflict", `Conflicts with ${base}`, [], "conflicts")];
  const rows: ReadinessRow[] = [];
  if (pr.mergeState === "behind") rows.push(row("behind", "pending", "behind", `Behind ${base}`, [{ kind: "text", text: `This repository only merges branches that are up to date with ${base}.` }], "behind"));
  if (pr.mergeable === "mergeable") rows.push(row("mergeable", "success", "success", `No conflicts with ${base}`, [], null));
  return rows;
}

function openRows(d: PullRequestDetailView, viewer: string, now: number): ReadinessRow[] {
  const pr = d.pullRequest;
  const rows: ReadinessRow[] = [];
  if (pr.draft) {
    rows.push({
      id: "draft",
      tone: "draft",
      icon: "draft",
      title: "Still a draft",
      meta: "",
      lines: [{ kind: "text", text: "Reviewers are not notified until it is ready." }],
      action: null,
      task: null,
      blocking: true,
      expandable: false,
    });
  }
  const approval = d.checks.filter(awaitingApproval);
  const checks = d.checks.filter((c) => !awaitingApproval(c));
  const c = checksRow(d, checks, true);
  if (c) rows.push(c);
  if (approval.length > 0) {
    rows.push({
      id: "workflow-approval",
      tone: "pending",
      icon: "approval",
      title: `${plural(approval.length, "workflow")} waiting for approval`,
      meta: "",
      lines: [{ kind: "text", text: "A maintainer has to approve the run before it starts." }],
      action: { kind: "approve-workflow", url: approval.find((a) => a.url)?.url || pr.url },
      task: null,
      blocking: true,
      expandable: false,
    });
  }
  rows.push(...reviewRows(d, viewer, now));
  const conv = conversationsRow(d);
  if (conv) rows.push(conv);
  rows.push(...mergeabilityRows(d));
  // GitHub can merge it now: failing optional checks, running ones, unresolved
  // conversations (without the rule that requires resolving them) and the like only inform.
  if (mergeableNow(d)) return rows.map((r) => ({ ...r, blocking: false }));
  // Blocked with nothing above to say why: a requirement this detail does not show.
  if (pr.mergeState === "blocked" && !rows.some((r) => r.blocking)) {
    rows.push({ id: "blocked", tone: "pending", icon: "warning", title: "Blocked by branch protection", meta: "", lines: [{ kind: "text", text: "A required check, review or rule is not met yet." }], action: null, task: null, blocking: true, expandable: false });
  }
  return rows;
}

/**
 * GitHub's merge state says it can merge now: CLEAN, UNSTABLE (a check that is not
 * required fails) or HAS_HOOKS (pre-receive hooks run on merge). BLOCKED, BEHIND, DIRTY,
 * DRAFT and UNKNOWN (still computing) leave the rows to say what blocks.
 */
export function mergeableNow(d: PullRequestDetailView): boolean {
  const pr = d.pullRequest;
  return !pr.draft && pr.mergeable !== "conflicting" && (pr.mergeState === "clean" || pr.mergeState === "unstable" || pr.mergeState === "has_hooks");
}

/**
 * The buttons of an open pull request: Review ▾, and Merge, Auto-merge or Cancel auto-merge;
 * a draft's is Ready for review, for the author or anyone with write access.
 */
function openFooter(d: PullRequestDetailView, viewer: string, fresh: boolean, reviewPrimary: boolean): ReadinessFooter {
  const pr = d.pullRequest;
  const review = reviewVisible(d, viewer);
  const out = (main: MainAction | null, mergeNote: string | null = null): ReadinessFooter => ({ review, reviewPrimary: review && reviewPrimary, main, mergeNote });
  if (pr.draft) return out(d.viewerCanUpdate || sameLogin(pr.author, viewer) ? "ready" : null);
  if (!d.viewerCanUpdate) return out(null);
  if (d.autoMergeEnabled) return out("cancel-auto-merge");
  if (mergeAvailability(d).reason === null) return out("merge");
  // Requirements still pending (checks, reviews, an update): GitHub can merge it once they pass.
  const pending = pr.mergeable !== "conflicting" && (pr.mergeState === "blocked" || pr.mergeState === "behind");
  if (!pending || !fresh) return out("merge");
  return d.autoMergeAllowed ? out("auto-merge") : out("merge", AUTO_MERGE_OFF_NOTE);
}

/** GitHub has computed neither mergeability nor the merge state yet. */
function computingMergeability(d: PullRequestDetailView): boolean {
  const pr = d.pullRequest;
  return (pr.mergeable === "unknown" || pr.mergeable === null) && (pr.mergeState === "unknown" || pr.mergeState === "");
}

/**
 * An open pull request's state in words, with no quiet text after them: what is behind the
 * words (what runs, what fails, who can merge) is on Overview's cards.
 */
function openHeadline(d: PullRequestDetailView, rows: ReadinessRow[]): Readiness["headline"] {
  if (d.pullRequest.draft) return { icon: "draft", tone: "draft", title: "Draft", meta: "" };
  if (d.autoMergeEnabled) return { icon: "auto-merge", tone: "pending", title: "Auto-merge on", meta: "" };
  if (rows.some((r) => r.id === "review-request")) return { icon: "eye", tone: "pending", title: "Waiting on your review", meta: "" };
  if (!d.viewerCanUpdate) return { icon: "lock", tone: "neutral", title: "You can't merge this", meta: "" };
  const blocking = rows.filter((r) => r.blocking);
  if (blocking.length === 0) {
    // GitHub is still computing (just after a push): say so, not "Ready". Merge stays as GitHub allows.
    if (computingMergeability(d)) return { icon: "clock", tone: "neutral", title: "Checking mergeability", meta: "" };
    if (mergeAvailability(d).reason === null) return { icon: "success", tone: "success", title: "Ready to merge", meta: "" };
    return { icon: "warning", tone: "pending", title: "Not ready to merge", meta: "" };
  }
  const [only] = blocking;
  if (blocking.length === 1 && only?.id === "checks" && only.tone === "pending") {
    return { icon: "running", tone: "pending", title: "Waiting on checks", meta: "" };
  }
  return { icon: "warning", tone: "pending", title: "Not ready to merge", meta: "" };
}

/**
 * The readiness of d as `viewer` sees it at `now`. `fresh` (detailFresh): the detail
 * was fetched on this read, so autoMergeAllowed=false is the repository's setting and not
 * a cached copy's default; a stale copy shows nothing about auto-merge.
 */
export function readiness(d: PullRequestDetailView, viewer: string, fresh: boolean, now: number): Readiness {
  const pr = d.pullRequest;
  const base = pr.baseRef || "the base branch";
  const none: ReadinessFooter = { review: false, reviewPrimary: false, main: null, mergeNote: null };
  if (pr.state === "merged") {
    const by = d.mergedBy ? ` by ${d.mergedBy}` : "";
    const when = ago(pr.mergedAtMs ?? d.closedAtMs, now);
    // "a3f9c21 into main 2h ago": the commit leads when the detail has it.
    const meta = [d.mergeCommitSha.slice(0, 7), `into ${base}`, when].filter(Boolean).join(" ");
    return {
      headline: { icon: "merged", tone: "merged", title: "Merged", meta },
      rows: [
        {
          id: "merged",
          tone: "merged",
          icon: "merged",
          title: `Merged into ${base}${by}${when ? ` ${when}` : ""}`,
          meta: "",
          lines: d.mergeCommitSha ? [{ kind: "commit", sha: d.mergeCommitSha }] : [],
          action: null,
          task: null,
          blocking: false,
          expandable: false,
        },
      ],
      footer: { ...none, main: d.viewerCanUpdate ? "revert" : null },
    };
  }
  if (pr.state === "closed") {
    const when = ago(d.closedAtMs, now);
    const rows: ReadinessRow[] = [{ id: "closed", tone: "failure", icon: "closed", title: when ? `Closed ${when}` : "Closed", meta: "", lines: [], action: null, task: null, blocking: false, expandable: false }];
    const c = checksRow(d, d.checks, false);
    if (c) rows.push(c);
    // The detail has no "closed by": the time alone.
    return { headline: { icon: "closed", tone: "failure", title: "Closed", meta: when }, rows, footer: none };
  }
  if (pr.state !== "open") return { headline: { icon: "none", tone: "neutral", title: "Unknown state", meta: "" }, rows: [], footer: none };
  const rows = openRows(d, viewer, now);
  return { headline: openHeadline(d, rows), rows, footer: openFooter(d, viewer, fresh, rows.some((r) => r.id === "review-request")) };
}
