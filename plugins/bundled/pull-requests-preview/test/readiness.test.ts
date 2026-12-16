import { expect, it } from "bun:test";
import type { CheckRun, PullRequest, PullRequestDetail, PullRequestMergeMethod, PullRequestReviewer } from "@cf/view";
import { allowedMethods, checkSummary, checkTone, keepBranchReason, mergeGuard, preferredMethod, readiness } from "../src/readiness";

const sha = "1".repeat(40);
const methods: PullRequestMergeMethod[] = ["PULL_REQUEST_MERGE_METHOD_REBASE", "PULL_REQUEST_MERGE_METHOD_SQUASH"];
/** One whose commit is the head: what the summary and the commit both have is equal. */
function detail(pr: Partial<PullRequest> = {}, extra: Partial<PullRequestDetail> = {}, checkRuns: CheckRun[] = []): PullRequestDetail {
  const summary = {
    author: "aria", repoSlug: "org/repo", state: "PULL_REQUEST_STATE_OPEN", headSha: sha,
    baseRef: "main", headRef: "topic", baseSha: "2".repeat(40),
    mergeable: "MERGEABLE_MERGEABLE", mergeStateStatus: "MERGE_STATE_STATUS_CLEAN", ...pr,
  };
  const { headSha, baseSha, mergeable, mergeStateStatus, checks } = summary;
  return {
    summary, commit: { headSha, isHead: true, baseSha, mergeable, mergeStateStatus, checks, checkRuns, commits: [] },
    reviewers: [], reviewThreads: [], mergeMethodsAllowed: methods, defaultBranch: "main",
    viewerCanUpdate: true, viewerCanClose: true, ...extra,
  } as PullRequestDetail;
}

it("separates author, reviewer, close, reopen and revert permissions", () => {
  const reader = { viewerCanUpdate: false, viewerCanClose: false };
  expect(readiness(detail({}, reader), "reader")).toMatchObject({ secondary: [] });
  expect(readiness(detail({}, reader), "reader").main).toBeUndefined();
  expect(readiness(detail({}, reader), "Aria").secondary).toEqual(["draft"]);
  expect(readiness(detail({ draft: true }, reader), "Aria").main).toBe("ready");
  expect(readiness(detail({ draft: true }, reader), "else").main).toBeUndefined();
  expect(readiness(detail({ draft: true }), "writer")).toMatchObject({ main: "ready", secondary: ["close"] });
  const closed = { state: "PULL_REQUEST_STATE_CLOSED" } as const;
  expect(readiness(detail(closed), "writer").main).toBeUndefined();
  expect(readiness(detail(closed, { ...reader, viewerCanReopen: true }), "reader").main).toBe("reopen");
  const merged = { state: "PULL_REQUEST_STATE_MERGED" } as const;
  expect(readiness(detail(merged, { viewerCanReopen: true }), "writer")).toMatchObject({ main: "revert", secondary: [] });
  expect(readiness(detail(merged, reader), "reader").main).toBeUndefined();
  expect(readiness(detail({ state: "PULL_REQUEST_STATE_UNSPECIFIED" }), "writer").secondary).toEqual([]);
});

it("distinguishes immediate merge, auto-merge and unavailable states", () => {
  for (const mergeStateStatus of ["MERGE_STATE_STATUS_CLEAN", "MERGE_STATE_STATUS_HAS_HOOKS", "MERGE_STATE_STATUS_UNSTABLE"] as const) {
    expect(readiness(detail({ mergeStateStatus }), "me").main).toBe("merge");
  }
  for (const mergeStateStatus of ["MERGE_STATE_STATUS_BEHIND", "MERGE_STATE_STATUS_BLOCKED"] as const) {
    expect(readiness(detail({ mergeStateStatus }), "me").main).toBeUndefined();
    expect(readiness(detail({ mergeStateStatus }, { autoMergeAllowed: true }), "me").main).toBe("auto");
    expect(readiness(detail({ mergeStateStatus, mergeable: "MERGEABLE_CONFLICTING" }, { autoMergeAllowed: true }), "me").main).toBeUndefined();
  }
  for (const mergeStateStatus of ["MERGE_STATE_STATUS_DIRTY", "MERGE_STATE_STATUS_DRAFT"] as const) {
    expect(readiness(detail({ mergeStateStatus }, { autoMergeAllowed: true }), "me").main).toBeUndefined();
  }
  expect(readiness(detail({ headSha: "short" }), "me").main).toBeUndefined();
  expect(readiness(detail({ headSha: "x".repeat(40) }), "me").main).toBeUndefined();
  expect(readiness(detail({ headSha: "a".repeat(64) }), "me").main).toBe("merge");
  expect(readiness(detail({ headSha: "" }, { autoMergeEnabled: true }), "me").main).toBe("cancel");
  expect(readiness(detail({}, { autoMergeEnabled: true, viewerCanUpdate: false }), "me").main).toBeUndefined();
});

it("keeps optional failures informative and surfaces workflow approvals and conversations", () => {
  const checks = [{ name: "Unit", conclusion: "CHECK_CONCLUSION_FAILURE" },
    { name: "Deploy", status: "CHECK_STATUS_WAITING", conclusion: "CHECK_CONCLUSION_UNSPECIFIED" }] as CheckRun[];
  const reviewers = [{ login: "me", requested: true, stale: true }] as PullRequestReviewer[];
  const d = detail({ mergeStateStatus: "MERGE_STATE_STATUS_UNSTABLE", reviewDecision: "REVIEW_DECISION_REVIEW_REQUIRED" },
    { reviewers, reviewThreads: [{ path: "src/main.ts", line: 8, isResolved: false }] as PullRequestDetail["reviewThreads"] }, checks);
  const status = readiness(d, "Me");
  expect(status).toMatchObject({ title: "Waiting on your review", main: "merge" });
  expect(status.rows.map(row => row.detail)).toEqual(expect.arrayContaining(["Unit", "Deploy", "@me", "src/main.ts:8"]));
  expect(status.rows.some(r => r.text.includes("since your review"))).toBe(true);
  expect(checkTone({ conclusion: "CHECK_CONCLUSION_STALE" } as CheckRun)).toBe("skipped");
  expect(checkTone({ conclusion: "CHECK_CONCLUSION_ACTION_REQUIRED" } as CheckRun)).toBe("approval");
});

it("orders allowed methods, prefers a valid saved choice and falls back to squash", () => {
  const allowed = allowedMethods(methods);
  expect(allowed).toEqual(["squash", "rebase"]);
  expect(preferredMethod(allowed, "rebase")).toBe("rebase");
  expect(preferredMethod(allowed, "merge")).toBe("squash");
  expect(preferredMethod(["merge"], null)).toBe("merge");
  expect(allowedMethods([])).toEqual(["merge", "squash", "rebase"]);
  expect(readiness(detail({}, { mergeMethodsAllowed: ["PULL_REQUEST_MERGE_METHOD_UNSPECIFIED"] }), "me").main).toBeUndefined();
});

it("guards stale dialogs and rechecks permission, action, method and remote branch", () => {
  const start = detail();
  const guard = (d: PullRequestDetail) => mergeGuard(start, d, "merge", "squash", false, true, "me");
  expect(guard(start)).toBe("");
  for (const change of [{ headSha: "3".repeat(40) }, { baseSha: "4".repeat(40) }, { headRef: "new" }, { baseRef: "release" }]) {
    expect(guard(detail(change))).toContain("changed");
  }
  expect(guard(detail({}, { viewerCanUpdate: false }))).toBeTruthy();
  expect(guard(detail({}, { autoMergeEnabled: true }))).toBeTruthy();
  expect(guard(detail({}, { mergeMethodsAllowed: ["PULL_REQUEST_MERGE_METHOD_REBASE"] }))).toContain("method");
  expect(mergeGuard(start, start, "merge", "squash", false, false, "me")).toBeTruthy();
  expect(keepBranchReason(start)).toBe("");
  for (const changed of [detail({ isCrossRepository: true }), detail({ headRepoSlug: "fork/repo" }),
    detail({ headRef: "main" }), detail({ headRef: "" }), detail({ baseRef: "topic" }), detail({}, { defaultBranch: "" })]) {
    expect(keepBranchReason(changed)).toBeTruthy();
    expect(mergeGuard(start, changed, "merge", "squash", true, true, "me")).toBeTruthy();
  }
});

it("judges the commit that it shows after a push, and lets nobody merge it", () => {
  const before = detail({ checks: { state: "CHECK_ROLLUP_STATE_SUCCESS", total: 1, passed: 1, failed: 0, pending: 0, skipped: 0 } });
  const pushed = { ...before, commit: { ...before.commit, isHead: false }, summary: { ...before.summary, headSha: "3".repeat(40),
    mergeable: "MERGEABLE_UNKNOWN", mergeStateStatus: "MERGE_STATE_STATUS_UNKNOWN", checks: undefined } } satisfies PullRequestDetail;
  expect(readiness(pushed, "me")).toEqual(readiness(before, "me"));
  expect(checkSummary(pushed).text).toBe("1 check passed");
  for (const shown of [before, pushed]) expect(mergeGuard(shown, pushed, "merge", "squash", false, true, "me")).toContain("changed");
  // What the summary alone has is the pull request's own, whatever the commit.
  expect(readiness({ ...pushed, summary: { ...pushed.summary, state: "PULL_REQUEST_STATE_CLOSED" } }, "me").title).toBe("Closed without merging");
});

it("offers a single personal review and restricts tasks that push to the author and writers", () => {
  const reviewers = [{ login: "me", requested: true, stale: true }] as PullRequestReviewer[];
  const checks = [{ name: "Unit", conclusion: "CHECK_CONCLUSION_FAILURE" }] as CheckRun[];
  const d = detail({ mergeStateStatus: "MERGE_STATE_STATUS_BEHIND", reviewDecision: "REVIEW_DECISION_CHANGES_REQUESTED" },
    { viewerCanUpdate: false, reviewers, reviewThreads: [{ isResolved: false }] as PullRequestDetail["reviewThreads"] }, checks);
  const tasks = (login: string) => readiness(d, login).rows.flatMap(r => r.task ?? []);
  expect(tasks("me")).toEqual(["review-request"]);
  expect(tasks("other")).toEqual([]);
  expect(tasks("Aria")).toEqual(["behind", "checks", "review", "conversations"]);
  reviewers[0]!.isTeam = true;
  expect(tasks("me")).toEqual([]);
  d.viewerCanUpdate = true;
  d.commit.mergeStateStatus = "MERGE_STATE_STATUS_DIRTY";
  expect(tasks("me")).toEqual(["conflicts", "checks", "review", "conversations"]);
  d.summary.state = "PULL_REQUEST_STATE_CLOSED";
  expect(tasks("me")).toEqual([]);
});

it("allows preparing options while GitHub checks the head, without submitting early", () => {
  const checking = detail({ mergeStateStatus: "MERGE_STATE_STATUS_UNKNOWN" });
  expect(readiness(checking, "me").main).toBe("merge");
  expect(mergeGuard(checking, checking, "merge", "squash", true, true, "me")).toContain("Waiting for GitHub");
  expect(mergeGuard(checking, detail({}), "merge", "squash", true, true, "me")).toBe("");
});
