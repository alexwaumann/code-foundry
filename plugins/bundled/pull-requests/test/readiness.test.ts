import { expect, it } from "bun:test";
import type { Check, Checks, WorkPlace, Mergeable, MergeBlocker, MergeMethod, MergeStatus, PullRequestDetail, PullRequestNeed, PullRequestReviewer, PullRequestReviewThread, PullRequestState, ReviewDecision, ReviewReason } from "@cf/view";
import { allowedMethods, checkSummary, checkTone, keepBranchReason, mergeGuard, optionalChecks, preferredMethod, readiness, stands, taskButton } from "../src/readiness";

const sha = "1".repeat(40);
const methods: MergeMethod[] = ["rebase", "squash"];
type Change = {
  state?: PullRequestState; draft?: boolean; crossRepository?: boolean; headRepo?: string; headRef?: string; baseRef?: string;
  decision?: ReviewDecision; sha?: string; baseSha?: string; mergeable?: Mergeable; mergeStatus?: MergeStatus;
  canUpdate?: boolean; canClose?: boolean; canReopen?: boolean; autoMergeAllowed?: boolean; autoMergeEnabled?: boolean;
  methods?: MergeMethod[]; reviewers?: PullRequestReviewer[]; reviewThreads?: Partial<PullRequestReviewThread>[];
  defaultBranch?: string; rollup?: Partial<Checks>; needs?: PullRequestNeed[];
  /** What the app says keeps the viewer from merging; nothing unless the case says. */
  blocker?: MergeBlocker; unknown?: boolean;
};
/** What the app says of a pull request that needs the user's review. */
const asked = (reason: ReviewReason): PullRequestNeed[] => [{ kind: "review", reason }];
const none = { total: 0, passed: 0, failed: 0, pending: 0, skipped: 0 };
/** One whose commit is the head: what the pull request and the commit both have is equal. */
function detail(c: Change = {}, items: Check[] = []): PullRequestDetail {
  const head = c.sha ?? sha, mergeable = c.mergeable ?? "mergeable", mergeStatus = c.mergeStatus ?? "clean";
  const rollup = { ...none, ...c.rollup };
  return {
    pullRequest: {
      repo: "org/repo", number: 1, url: "", revision: 1, partial: false, title: "Fix", state: c.state ?? "open", draft: !!c.draft,
      author: { login: "aria" }, crossRepository: !!c.crossRepository,
      head: { branch: c.headRef ?? "topic", sha: head, ...(c.headRepo && { repo: c.headRepo }) }, base: { branch: c.baseRef ?? "main" },
      checks: rollup, review: { decision: c.decision, requested: { items: [], more: false }, latest: { items: [], more: false } }, mergeable, mergeStatus,
      needs: c.needs ?? [], additions: 0, deletions: 0, changedFiles: 0, commentCount: 0, reviewCount: 0,
    },
    commit: {
      sha: head, baseSha: c.baseSha ?? "2".repeat(40), current: true, checks: { ...rollup, items, more: false },
      commits: { items: [], more: false, total: 0 }, additions: 0, deletions: 0, changedFiles: 0, mergeable, mergeStatus,
    },
    body: "", labels: { items: [], more: false }, comments: { items: [], more: false },
    reviewers: { items: c.reviewers ?? [], more: false },
    reviewThreads: { items: (c.reviewThreads ?? []) as PullRequestReviewThread[], more: false },
    defaultBranch: "defaultBranch" in c ? c.defaultBranch : "main",
    viewer: { canUpdate: c.canUpdate ?? true, canClose: c.canClose ?? true, canReopen: !!c.canReopen },
    merging: { methods: c.methods ?? methods, autoMerge: { allowed: !!c.autoMergeAllowed, enabled: !!c.autoMergeEnabled },
      ...(c.blocker && { blocker: c.blocker, reason: "Not now: " + c.blocker }), ...(c.unknown && { unknown: true }) },
    refreshing: false,
  } as PullRequestDetail;
}

it("separates author, reviewer, close, reopen and revert permissions", () => {
  const reader = { canUpdate: false, canClose: false, blocker: "access" } as const;
  expect(readiness(detail(reader), "reader")).toMatchObject({ secondary: [] });
  expect(readiness(detail(reader), "reader").main).toBeUndefined();
  expect(readiness(detail(reader), "Aria").secondary).toEqual(["draft"]);
  expect(readiness(detail({ draft: true, ...reader }), "Aria").main).toBe("ready");
  expect(readiness(detail({ draft: true, ...reader }), "else").main).toBeUndefined();
  expect(readiness(detail({ draft: true }), "writer")).toMatchObject({ main: "ready", secondary: ["close"] });
  const closed = { state: "closed" } as const;
  expect(readiness(detail(closed), "writer").main).toBeUndefined();
  expect(readiness(detail({ ...closed, ...reader, canReopen: true }), "reader").main).toBe("reopen");
  const merged = { state: "merged" } as const;
  expect(readiness(detail({ ...merged, canReopen: true }), "writer")).toMatchObject({ main: "revert", secondary: [] });
  expect(readiness(detail({ ...merged, ...reader }), "reader").main).toBeUndefined();
});

it("distinguishes immediate merge, auto-merge and unavailable states", () => {
  for (const mergeStatus of ["clean", "has-hooks", "unstable"] as const) {
    expect(readiness(detail({ mergeStatus }), "me").main).toBe("merge");
  }
  // Whether it can merge is the app's (merging.blocker): GitHub's facts only make the rows.
  for (const blocker of ["behind", "blocked"] as const) {
    expect(readiness(detail({ mergeStatus: blocker, blocker }), "me").main).toBeUndefined();
    expect(readiness(detail({ mergeStatus: blocker, blocker, autoMergeAllowed: true }), "me").main).toBe("auto");
  }
  for (const blocker of ["conflicts", "draft", "access"] as const) {
    expect(readiness(detail({ blocker, autoMergeAllowed: true }), "me").main).toBeUndefined();
  }
  expect(readiness(detail({ blocker: "draft" }), "me").title).toBe("Not now: draft");
  expect(readiness(detail({ sha: "short" }), "me").main).toBeUndefined();
  expect(readiness(detail({ sha: "x".repeat(40) }), "me").main).toBeUndefined();
  expect(readiness(detail({ sha: "a".repeat(64) }), "me").main).toBe("merge");
  expect(readiness(detail({ sha: "", autoMergeEnabled: true }), "me").main).toBe("cancel");
  expect(readiness(detail({ autoMergeEnabled: true, canUpdate: false }), "me").main).toBeUndefined();
});

it("keeps optional failures informative and surfaces workflow approvals and conversations", () => {
  const checks = [{ name: "Unit", conclusion: "failure" },
    { name: "Deploy", status: "waiting" }] as Check[];
  const reviewers = [{ kind: "user", login: "me", requested: true }] as PullRequestReviewer[];
  const d = detail({ mergeStatus: "unstable", decision: "review-required", needs: asked("requested"),
    reviewers, reviewThreads: [{ path: "src/main.ts", line: 8, resolved: false }] }, checks);
  const status = readiness(d, "Me");
  expect(status).toMatchObject({ title: "Waiting on your review", main: "merge" });
  expect(status.rows.map(row => row.detail)).toEqual(expect.arrayContaining(["Unit", "Deploy", "@me", "src/main.ts:8"]));
  // The app says why the user should review it again.
  const again = (reason: ReviewReason) => readiness(detail({ needs: asked(reason) }), "me").rows.filter(r => r.task === "review").map(r => r.text);
  expect(again("new-commits")).toEqual(["New commits since your review"]);
  expect(again("dismissed")).toEqual(["Your review was dismissed"]);
  expect(readiness(detail({ needs: asked("team") }), "me").title).toBe("Waiting on your review");
  expect(checkTone({ conclusion: "stale" } as Check)).toBe("skipped");
  expect(checkTone({ conclusion: "action-required" } as Check)).toBe("approval");
});

it("orders allowed methods, prefers a valid saved choice and falls back to squash", () => {
  const allowed = allowedMethods(methods);
  expect(allowed).toEqual(["squash", "rebase"]);
  expect(preferredMethod(allowed, "rebase")).toBe("rebase");
  expect(preferredMethod(allowed, "merge")).toBe("squash");
  expect(preferredMethod(["merge"], null)).toBe("merge");
  expect(allowedMethods([])).toEqual(["merge", "squash", "rebase"]);
});

it("guards stale dialogs and rechecks permission, action, method and remote branch", () => {
  const start = detail();
  const guard = (d: PullRequestDetail) => mergeGuard(start, d, "merge", "squash", false, true, "me");
  expect(guard(start)).toBe("");
  for (const change of [{ sha: "3".repeat(40) }, { baseSha: "4".repeat(40) }, { headRef: "new" }, { baseRef: "release" }]) {
    expect(guard(detail(change))).toContain("changed");
  }
  expect(guard(detail({ canUpdate: false, blocker: "access" }))).toBeTruthy();
  expect(guard(detail({ autoMergeEnabled: true }))).toBeTruthy();
  expect(guard(detail({ methods: ["rebase"] }))).toContain("method");
  expect(mergeGuard(start, start, "merge", "squash", false, false, "me")).toBeTruthy();
  expect(keepBranchReason(start)).toBe("");
  for (const changed of [detail({ crossRepository: true }), detail({ headRepo: "fork/repo" }),
    detail({ headRef: "main" }), detail({ headRef: "" }), detail({ baseRef: "topic" }), detail({ defaultBranch: "" })]) {
    expect(keepBranchReason(changed)).toBeTruthy();
    expect(mergeGuard(start, changed, "merge", "squash", true, true, "me")).toBeTruthy();
  }
});

it("judges the commit that it shows after a push, and lets nobody merge it", () => {
  const before = detail({ rollup: { state: "success", total: 1, passed: 1 } });
  const pr = before.pullRequest;
  const pushed = { ...before, commit: { ...before.commit, current: false }, pullRequest: { ...pr, head: { ...pr.head, sha: "3".repeat(40) },
    mergeable: "unknown", mergeStatus: "unknown", checks: undefined } } satisfies PullRequestDetail;
  expect(readiness(pushed, "me")).toEqual(readiness(before, "me"));
  expect(checkSummary(pushed).text).toBe("1 check passed");
  for (const shown of [before, pushed]) expect(mergeGuard(shown, pushed, "merge", "squash", false, true, "me")).toContain("changed");
  // What the pull request alone has is its own, whatever the commit.
  expect(readiness({ ...pushed, pullRequest: { ...pushed.pullRequest, state: "closed" } }, "me").title).toBe("Closed without merging");
});

it("offers a single personal review and restricts tasks that push to the author and writers", () => {
  const reviewers = [{ kind: "user", login: "me", requested: true, stale: true }] as PullRequestReviewer[];
  const checks = [{ name: "Unit", conclusion: "failure" }] as Check[];
  const d = detail({ mergeStatus: "behind", decision: "changes-requested",
    canUpdate: false, reviewers, reviewThreads: [{ resolved: false }] }, checks);
  // The app's needs are of the user that login names.
  const tasks = (login: string, needs: PullRequestNeed[] = []) =>
    readiness({ ...d, pullRequest: { ...d.pullRequest, needs } }, login).rows.flatMap(r => r.task ?? []);
  expect(tasks("me", asked("requested"))).toEqual(["review"]);
  expect(tasks("me", asked("team"))).toEqual(["review"]);
  expect(tasks("other")).toEqual([]);
  expect(tasks("Aria")).toEqual(["behind", "checks", "changes", "conversations"]);
  expect(tasks("me")).toEqual([]);
  d.viewer.canUpdate = true;
  d.commit.mergeStatus = "dirty";
  expect(tasks("me")).toEqual(["conflicts", "checks", "changes", "conversations"]);
  d.pullRequest.state = "closed";
  expect(tasks("me")).toEqual([]);
});

it("lets a merge go while GitHub checks the head: GitHub decides", () => {
  const checking = detail({ mergeable: "unknown", mergeStatus: "unknown", unknown: true });
  expect(readiness(checking, "me")).toMatchObject({ title: "Checking mergeability", main: "merge" });
  expect(mergeGuard(checking, checking, "merge", "squash", true, true, "me")).toBe("");
});

it("says that optional checks fail only when one did, also while the others run", () => {
  const failing = "GitHub allows merging with failing optional checks";
  const of = (rollup: Partial<Checks>, items: Check[] = []) => {
    const d = detail({ mergeStatus: "unstable", rollup }, items);
    const { title, main, rows } = readiness(d, "me");
    expect(main).toBe("merge");
    return [title, rows.some(r => r.text === failing), optionalChecks(d)];
  };
  const queued = { name: "quick", status: "queued" } as Check, failed = { name: "lint", conclusion: "failure" } as Check;
  expect(of({ state: "pending", total: 1, pending: 1 }, [queued])).toEqual(["Ready to merge", false, "running"]);
  expect(of({ state: "expected" })).toEqual(["Ready to merge", false, "running"]);
  expect(of({}, [{ name: "deploy", status: "waiting" } as Check])).toEqual(["Ready to merge", false, "running"]);
  expect(of({ state: "failure", total: 2, failed: 1, pending: 1 }, [failed, queued])).toEqual(["Merge allowed with warnings", true, "failing"]);
  // GitHub says that something does not pass, and nothing here says what.
  expect(of({})).toEqual(["Merge allowed with warnings", true, "failing"]);
  expect(optionalChecks(detail({ rollup: { state: "pending", total: 1, pending: 1 } }))).toBe("");
});

it("lets go of what an action said once the pull request is not as it left it", () => {
  const open = detail(), draft = detail({ draft: true }), auto = detail({ autoMergeEnabled: true });
  const closed = detail({ state: "closed" }), merged = detail({ state: "merged" });
  const all = { open, draft, auto, closed, merged };
  const during = (operation: Parameters<typeof stands>[0]["operation"], pending = false) =>
    Object.entries(all).flatMap(([name, d]) => stands({ operation, pending }, d) ? [name] : []);
  expect(during("draft")).toEqual(["draft"]);
  expect(during("ready")).toEqual(["open", "auto"]);
  expect(during("close")).toEqual(["closed"]);
  expect(during("reopen")).toEqual(["open", "draft", "auto"]);
  expect(during("auto")).toEqual(["auto"]);
  expect(during("cancel")).toEqual(["open", "draft"]);
  expect(during("merge")).toEqual(["merged"]);
  expect(during("merge", true)).toEqual(["open", "draft", "auto"]);
  expect(during("revert")).toEqual(["merged"]);
});

it("names where a task goes as the app's work says, for the tab's thread", () => {
  const work = (fix: WorkPlace, review: WorkPlace) => ({ fix: { goes: fix, places: [fix] }, review: { goes: review, places: [review] } });
  const fresh = {}, here = { threadId: "s-1", asks: true };
  expect(taskButton("checks", work(here, fresh))).toBe("Fix in this thread");
  expect(taskButton("conflicts", work(fresh, fresh))).toBe("Resolve in new thread");
  expect(taskButton("review", work(here, fresh))).toBe("Review in new thread");
  expect(taskButton("review", work(fresh, { threadId: "s-2" }))).toBe("Re-review in same thread");
  expect(taskButton("review", work(fresh, { threadId: "s-2", opens: true }))).toBe("Open thread");
});
