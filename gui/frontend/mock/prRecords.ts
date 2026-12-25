/**
 * The GitHub store's messages as the pull request reads give them (internal/pageop
 * pr_records.go): a page gets the contract's records, which group what belongs together. The
 * input is a message as JSON in the contract's words (publicJson); what is left out or empty here,
 * declaredResult leaves out or fills in as the operation declares it.
 */

type Json = Readonly<Record<string, unknown>>;

const list = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);
const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" ? Number(v) : 0);
const str = (v: unknown) => (typeof v === "string" ? v : "");
/** One of the words given, else none. */
const oneOf = (v: unknown, words: readonly string[]) => (typeof v === "string" && words.includes(v) ? v : "");

function account(v: Json | undefined) {
  if (!v?.login) return undefined;
  return { login: v.login, name: v.name, avatarUrl: v.avatarUrl, url: v.url };
}

/** A login as a person, none for a deleted account. */
const someone = (login: unknown) => (login ? { login } : undefined);

function rollupOf(c: Json | undefined) {
  return { state: (c?.state ?? "") as string, total: num(c?.total), passed: num(c?.passed), failed: num(c?.failed), pending: num(c?.pending), skipped: num(c?.skipped) };
}

/** publicvalue.CheckProvider: who reported a check. */
export function checkProvider(app: string, url: string): string {
  if (app) return app;
  return /^https:\/\/github\.com\/[^/]+\/[^/]+\/actions\//.test(url) ? "github-actions" : "status";
}

/** command.CheckOf, of a CheckRun as JSON. */
const checkOf = (c: Json) => ({
  id: str(c.id), ...(num(c.checkRunId) ? { checkRunId: num(c.checkRunId) } : {}), ...(num(c.workflowRunId) ? { workflowRunId: num(c.workflowRunId) } : {}),
  name: c.name, workflow: c.workflow, app: c.app, provider: checkProvider(str(c.app), str(c.url)), status: c.status ?? "", conclusion: c.conclusion ?? "",
  description: c.description, url: c.url, startedAt: c.startedAt, endedAt: c.completedAt,
});

const requestedOf = (logins: unknown) => (Array.isArray(logins) ? (logins as unknown[]) : []).map((login) => ({ kind: str(login).includes("/") ? "team" : "user", login }));

const reviewOf = (r: Json) => ({ author: someone(r.author), state: r.state ?? "", submittedAt: r.submittedAt, commitSha: r.commitSha });

/** A list of the first few of what GitHub counts, if it was counted. */
function cut<T>(items: T[], total: unknown) {
  if (total === undefined) return { items, more: false };
  const n = Math.max(num(total), items.length);
  return { items, more: n > items.length, total: n };
}

/** One thing a pull request needs: a reason only of a review, pushedSince only when it is so. */
const needOf = (n: Json) => ({ kind: n.kind, ...(str(n.reason) ? { reason: n.reason } : {}), ...(n.pushedSince ? { pushedSince: true } : {}) });

/** pullRequestOf: a pull request as the lists have it. */
export function pullRequestOf(pr: Json) {
  return {
    repo: pr.repoSlug, number: num(pr.number), id: pr.nodeId, url: pr.url, revision: num(pr.revision), partial: !!pr.partial,
    title: pr.title, state: pr.state ?? "", draft: !!pr.draft, author: someone(pr.author), crossRepository: !!pr.isCrossRepository,
    head: { repo: pr.headRepoSlug, branch: pr.headRef, sha: pr.headSha }, base: { branch: pr.baseRef, sha: pr.baseSha },
    ...(pr.checks ? { checks: rollupOf(pr.checks as Json) } : {}),
    review: {
      decision: pr.reviewDecision ?? "",
      requested: cut(requestedOf(pr.reviewRequests), pr.reviewRequestsTotal),
      latest: cut(list(pr.latestReviews).map(reviewOf), pr.latestReviewsTotal),
    },
    mergeable: pr.mergeable ?? "", mergeStatus: pr.mergeStateStatus ?? "",
    status: pr.status ?? "", needs: list(pr.needs).filter((n) => str(n.kind) !== "").map(needOf),
    additions: num(pr.additions), deletions: num(pr.deletions), changedFiles: num(pr.changedFiles),
    commentCount: num(pr.commentCount), reviewCount: num(pr.reviewCount),
    createdAt: pr.createdAt, updatedAt: pr.updatedAt, mergedAt: pr.mergedAt,
  };
}

const pullRequestsOf = (prs: unknown) => list(prs).map(pullRequestOf);

/** cutList: a list of at most a few that GitHub counts all of. */
function cutList(prs: unknown, total: unknown) {
  const items = pullRequestsOf(prs);
  return { items, more: num(total) > items.length, total: Math.max(num(total), items.length) };
}

function activityOf(s: Json | undefined) {
  if (!s) return undefined;
  return {
    months: list(s.months).map((m) => ({ month: m.month, commits: num(m.commits), merged: num(m.merged) })),
    commitsSource: oneOf(s.commitsSource, ["search", "contributions"]),
    fetchedAt: s.fetchedAt, error: s.lastError,
  };
}

function projectListOf(p: Json | undefined) {
  if (!p) return undefined;
  const items = pullRequestsOf(p.pullRequests);
  return { items, more: num(p.totalCount) > items.length, total: Math.max(num(p.totalCount), items.length), searchUrl: p.searchUrl };
}

export function dashboardOf(d: Json) {
  return {
    account: account(d.viewer as Json | undefined), authenticated: !!d.authenticated, disabled: !!d.dashboardsDisabled,
    authored: cutList(d.authored, d.authoredTotal), reviewRequested: cutList(d.reviewRequested, d.reviewRequestedTotal),
    reviewed: cutList(d.reviewed, d.reviewedTotal), recentlyMerged: cutList(d.recentlyMerged, d.recentlyMergedTotal),
    stats: activityOf(d.stats as Json | undefined), fetchedAt: d.fetchedAt, error: d.lastError, trackedRepos: Array.isArray(d.trackedSlugs) ? (d.trackedSlugs as unknown[]) : [],
    projectOpen: projectListOf(d.projectOpen as Json | undefined), projectMerged: projectListOf(d.projectMerged as Json | undefined),
    projectsFetchedAt: d.projectsFetchedAt, projectsError: d.projectsLastError,
  };
}

export const viewerOf = (v: Json) => ({ account: account(v.viewer as Json | undefined), authenticated: !!v.authenticated, fetchedAt: v.fetchedAt, error: v.lastError });

export const branchOf = (b: Json) => ({ items: pullRequestsOf(b.pullRequests), fetchedAt: b.fetchedAt, error: b.lastError });

export const reviewerCandidatesOf = (r: Json) => ({
  more: !!r.more,
  items: list(r.candidates).map((c) => ({
    kind: c.kind || "user", login: c.login, id: c.id, name: c.name, avatarUrl: c.avatarUrl, requested: !!c.isRequested,
  })),
});

function commentOf(c: Json) {
  return {
    id: c.id, kind: c.kind ?? "", body: c.body, createdAt: c.createdAt, url: c.url, path: c.path,
    reviewState: c.reviewState ?? "", reviewId: c.reviewId,
    ...(c.author ? { author: { login: c.author, avatarUrl: c.authorAvatarUrl, bot: !!c.authorIsBot } } : {}),
  };
}

const commentsOf = (comments: unknown, more: unknown) => ({ items: list(comments).map(commentOf), more: !!more });

const reviewerOf = (r: Json) => ({
  kind: r.isTeam ? "team" : "user", login: r.login, avatarUrl: r.avatarUrl, bot: !!r.isBot,
  state: r.state ?? "", submittedAt: r.submittedAt, requested: !!r.requested, stale: !!r.stale,
});

/** checksAppearWithin of commands_pr_checks.go. */
export const CHECKS_APPEAR_WITHIN_MS = 120_000;

export interface CountedChecks {
  state?: string;
  total: number;
  items: readonly unknown[];
}

export const withoutChecks = (c: CountedChecks): boolean => !c.state && c.total === 0 && c.items.length === 0;

/** ChecksMayAppearUntil: an open pull request without checks that changed (ms) moments ago may still get them. */
export function mayAppear(c: CountedChecks, open: boolean, updated: number, now: number): { mayAppearUntil?: string } {
  const until = updated + CHECKS_APPEAR_WITHIN_MS;
  return withoutChecks(c) && open && updated && until > now ? { mayAppearUntil: new Date(until).toISOString().replace(".000Z", "Z") } : {};
}

/**
 * detailOf: the GitHub store's d as a page gets it. After a push, all of d's pull request is of
 * the commit before, while the rest of the app shows the new one: so now is pullRequest, and of
 * d's pull request only what belongs to its commit is taken, under commit.
 */
export function detailOf(d: Json, now: Json) {
  const at = (d.pullRequest ?? {}) as Json;
  const commits = list(d.commits);
  const checks = { ...rollupOf(at.checks as Json | undefined), items: list(d.checks).map(checkOf) };
  const current = at.headSha === now.headSha;
  const permission = oneOf(d.viewerPermission, ["admin", "maintain", "write", "triage", "read"]);
  return {
    pullRequest: pullRequestOf(now),
    commit: {
      sha: at.headSha, baseSha: at.baseSha, current,
      checks: {
        ...checks, more: !!d.checksTruncated, ...(d.fetchFailed ? {} : { error: d.lastError }),
        ...(current && mayAppear(checks, now.state === "open", Date.parse(typeof now.updatedAt === "string" ? now.updatedAt : "") || 0, Date.now())),
      },
      commits: {
        items: commits.map((c) => ({ sha: c.sha, subject: c.headline, author: { login: c.authorLogin, name: c.authorName }, committedAt: c.committedAt })),
        more: num(d.commitCount) > commits.length, total: Math.max(num(d.commitCount), commits.length),
      },
      additions: num(at.additions), deletions: num(at.deletions), changedFiles: num(at.changedFiles),
      mergeable: at.mergeable ?? "", mergeStatus: at.mergeStateStatus ?? "",
    },
    body: d.body,
    labels: { items: list(d.labels).map((l) => ({ name: l.name, color: l.color })), more: !!d.labelsTruncated },
    reviewers: { items: list(d.reviewers).map(reviewerOf), more: !!d.reviewersTruncated },
    comments: commentsOf(d.comments, d.commentsTruncated),
    reviewThreads: {
      items: list(d.reviewThreads).map((t) => ({
        id: t.id, path: t.path, line: num(t.line), side: t.side ?? "", resolved: !!t.isResolved, outdated: !!t.isOutdated,
        comments: commentsOf(t.comments, t.commentsTruncated),
      })),
      more: !!d.reviewThreadsTruncated,
    },
    defaultBranch: d.defaultBranch,
    viewer: { canUpdate: !!d.viewerCanUpdate, canClose: !!d.viewerCanClose, canReopen: !!d.viewerCanReopen, permission },
    merging: {
      methods: (Array.isArray(d.mergeMethodsAllowed) ? (d.mergeMethodsAllowed as unknown[]) : []).filter((m) => m),
      autoMerge: { allowed: !!d.autoMergeAllowed, enabled: !!d.autoMergeEnabled, method: d.autoMergeMethod ?? "" },
      ...mergingOf((d.mergeability ?? {}) as Json),
    },
    mergedBy: someone(d.mergedBy), mergeCommitSha: d.mergeCommitSha, closedAt: d.closedAt,
    fetchedAt: d.fetchedAt, refreshing: !!d.refreshing, ...(d.fetchFailed ? { error: d.lastError } : {}),
  };
}

/** Whether the viewer can merge it now, as the daemon decides it (mock/prMergeability.ts). */
const mergingOf = (m: Json) => ({ blocker: m.blocker ?? "", unknown: !!m.unknown, reason: m.reason ?? "" });

export const repositoryOf = (r: Json) => ({
  owner: r.owner, name: r.name, description: r.description, visibility: r.visibility ?? "", archived: !!r.isArchived, url: r.url,
  fork: !!r.isFork, clonePath: r.clonePath, clonePathExists: !!r.clonePathExists,
});

export function repoActivityOf(a: Json) {
  const b = a.defaultBranch as Json | undefined;
  return {
    repo: a.repoSlug, tracked: !!a.tracked, stats: activityOf(a.stats as Json | undefined),
    recentlyMerged: { items: pullRequestsOf(a.recentlyMerged), more: !!a.recentlyMergedTruncated },
    ...(b ? {
      defaultBranch: {
        branch: b.branch, ...(b.sha ? { commit: { sha: b.sha, subject: b.headline, committedAt: b.committedAt } } : {}),
        ...(b.rollup ? { checks: rollupOf(b.rollup as Json) } : {}),
        failing: list(b.failing).map(checkOf), fetchedAt: b.fetchedAt, error: b.lastError,
      },
    } : {}),
  };
}
