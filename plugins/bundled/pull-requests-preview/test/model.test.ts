import { expect, it } from "bun:test";
import type { GetDashboardResponse, PullRequest, PullRequestDetail } from "@cf/view";
import { activity, age, conversation, filtered, key, matchingFiles, queues, state, target } from "../src/model";

function pr(number: number, extra: Partial<PullRequest> = {}): PullRequest {
  return {
    repoSlug: "Org/Atlas", number, title: "Restore tab focus", author: "Rory",
    headRef: "ui", headSha: "new", reviewRequests: [], latestReviews: [], ...extra,
  } as PullRequest;
}

function board(extra: Partial<GetDashboardResponse>) {
  return queues({ viewer: { login: "ME" }, reviewRequested: [], reviewed: [], authored: [], recentlyMerged: [], ...extra } as GetDashboardResponse);
}

it("deduplicates team requests and brings stale and dismissed reviews back to the queue", () => {
  const review = { author: "me", commitSha: "old", state: "PULL_REQUEST_REVIEW_STATE_APPROVED" as const };
  const d = board({
    reviewRequested: [pr(4, { reviewRequests: ["team"] }), pr(4), pr(9, { reviewRequests: ["me"] })],
    reviewed: [
      pr(4, { repoSlug: "org/atlas" }), pr(1, { latestReviews: [review] }),
      pr(2, { latestReviews: [{ ...review, commitSha: "new", state: "PULL_REQUEST_REVIEW_STATE_DISMISSED" }] }),
      pr(3, { headSha: "", latestReviews: [review] }),
    ],
  });
  expect(d.needs.map(row => row.reason)).toEqual(["Team request", "Requested", "New commits", "Dismissed"]);
  expect(d.reviewed.map(row => row.pr.number)).toEqual([3]);
});

it("keeps the repository in the identity and removes repeated project rows", () => {
  const other = pr(7, { repoSlug: "Org/Other" });
  const d = board({
    authored: [pr(7)], recentlyMerged: [pr(2)],
    projectOpen: { totalCount: 2, searchUrl: "", pullRequests: [pr(7), other] },
    projectMerged: { totalCount: 2, searchUrl: "", pullRequests: [pr(2), pr(3)] },
  });
  expect(d.projects.map(row => key(row.pr))).toEqual(["org/other#7"]);
  expect(d.merged).toHaveLength(2);
  expect(target(other)).toEqual({ repo: "Org/Other", number: 7 });
});

it("orders blockers ahead of newer PRs and combines text, repo and action filters", () => {
  const d = board({ authored: [
    pr(3, { updatedAt: "2026-01-02", draft: true }),
    pr(2, { checks: { state: "CHECK_ROLLUP_STATE_FAILURE", total: 5, failed: 1, passed: 4, skipped: 0, pending: 0 } }),
    pr(1, { mergeable: "MERGEABLE_CONFLICTING" }),
  ] });
  expect(d.authored.map(row => row.status.label)).toEqual(["Conflicts", "Checks failing", "Draft"]);
  expect(filtered(d, "Focus @rOrY #2", "Org/Atlas", true).authored.map(row => row.pr.number)).toEqual([2]);
  expect(filtered(d, "", "", true).authored).toHaveLength(2);
  expect(filtered(d, "focus", "other", false).authored).toHaveLength(0);
  expect(state(pr(5, { partial: true, mergeStateStatus: "MERGE_STATE_STATUS_CLEAN" })).label).toBe("Partial data");
});

it("presents one conversation with its replies and keeps commits in time order", () => {
  const reply = { id: "r", createdAt: "2026-01-02" };
  const detail = {
    comments: [reply, { id: "c", createdAt: "2026-01-01" }],
    reviewThreads: [{ id: "t", comments: [reply] }],
    summary: {}, commit: { commits: [{ sha: "abc", committedAt: "2026-01-03" }] },
  } as PullRequestDetail;
  expect(activity(detail).map(row => row.id)).toEqual(["commit-abc", "comment-c", "opened"]);
  expect(conversation(detail).map(row => row.id)).toEqual(["thread-t", "comment-c"]);
  expect(age(undefined, 1)).toBe("");
  expect(age("2026-01-02T00:00:00Z", Date.parse("2026-01-02T02:00:00Z"))).toBe("2h");
});

it("orders the conversation by first reply and preserves the internal reply order", () => {
  const detail = {
    comments: [{ id: "missing" }, { id: "mid", createdAt: "2026-12-03" }],
    reviewThreads: [{ id: "alpha", comments: [{ id: "start", createdAt: "2026-12-01" }, { id: "latest", createdAt: "2026-12-04" }] }],
  } as PullRequestDetail;
  expect(conversation(detail).map(r => r.id)).toEqual(["comment-mid", "thread-alpha", "comment-missing"]);
  expect(conversation(detail, true).map(r => r.id)).toEqual(["thread-alpha", "comment-mid", "comment-missing"]);
  expect(detail.reviewThreads[0]?.comments.map(c => c.id)).toEqual(["start", "latest"]);
});

it("orders tied timeline events and treats an undated close as the final event", () => {
  const at = "2026-02-08";
  const detail = {
    summary: { author: "me", createdAt: at, state: "PULL_REQUEST_STATE_CLOSED" },
    comments: [{ id: "review", kind: "PULL_REQUEST_COMMENT_KIND_REVIEW", createdAt: at }, { id: "first", createdAt: at }],
    reviewThreads: [], commit: { commits: [{ sha: "abc", committedAt: at }] },
  } as PullRequestDetail;
  const order = ["closed", "comment-review", "comment-first", "commit-abc", "opened"];
  expect(activity(detail).map(r => r.id)).toEqual(order);
  expect(activity(detail, true).map(r => r.id)).toEqual(order.toReversed());
  detail.summary.state = "PULL_REQUEST_STATE_MERGED";
  detail.mergedBy = "morgan";
  detail.closedAt = at;
  expect(activity(detail)[0]).toMatchObject({ id: "merged", at, actor: "morgan" });
});

it("finds a changed file by both names of a rename", () => {
  const files = [{ path: "src/now.ts", oldPath: "src/Before.ts" }, { path: "README.md" }];
  expect(matchingFiles(files, " before")).toEqual([files[0]!]);
  expect(matchingFiles(files, "NOW")).toEqual([files[0]!]);
  expect(matchingFiles(files, "nothing")).toEqual([]);
  expect(matchingFiles(files, " ")).toEqual(files);
});
