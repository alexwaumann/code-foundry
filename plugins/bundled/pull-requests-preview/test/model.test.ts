import { expect, it } from "bun:test";
import type { Dashboard, PullRequest, PullRequestDetail, Review, ReviewReason } from "@cf/view";
import { activity, age, conversation, filtered, key, matchingFiles, queues, state, target } from "../src/model";

type Change = Partial<PullRequest> & { headSha?: string; requested?: string[]; moreRequested?: boolean; latest?: Review[] };
function pr(number: number, { headSha = "new", requested = [], moreRequested = false, latest = [], ...extra }: Change = {}): PullRequest {
  return {
    repo: "Org/Atlas", number, title: "Restore tab focus", author: { login: "Rory" },
    state: "open", needs: [], head: { branch: "ui", sha: headSha }, base: { branch: "main" },
    review: { requested: { items: requested.map(login => ({ kind: "user", login })), more: moreRequested }, latest: { items: latest, more: false } }, ...extra,
  } as PullRequest;
}
const list = (items: PullRequest[], total = items.length) => ({ items, more: total > items.length, total });
const asks = (reason: ReviewReason): Change => ({ needs: [{ kind: "review", reason }] });

type Lists = "reviewRequested" | "reviewed" | "authored" | "recentlyMerged";
function board(extra: Partial<Record<Lists, PullRequest[]>> & Pick<Partial<Dashboard>, "projectOpen" | "projectMerged"> = {}) {
  const { reviewRequested = [], reviewed = [], authored = [], recentlyMerged = [], ...rest } = extra;
  return queues({
    authenticated: true, disabled: false, trackedRepos: [], account: { login: "ME" },
    reviewRequested: list(reviewRequested), reviewed: list(reviewed), authored: list(authored), recentlyMerged: list(recentlyMerged), ...rest,
  } as Dashboard);
}

it("queues what the app says needs the user's review once, and why, and shows the user's verdict on the rest", () => {
  const review: Review = { author: { login: "me" }, commitSha: "old", state: "approved" };
  const d = board({
    reviewRequested: [pr(4, asks("team")), pr(4, asks("requested")), pr(9, asks("requested")), pr(10, asks("requested"))],
    reviewed: [
      pr(4, { repo: "org/atlas" }), pr(1, { latest: [review], ...asks("new-commits") }),
      pr(2, { latest: [{ ...review, commitSha: "new", state: "dismissed" }], ...asks("dismissed") }),
      pr(3, { headSha: "", latest: [review] }),
    ],
  });
  expect(d.needs.map(row => row.reason)).toEqual(["Team request", "Requested", "Requested", "New commits", "Dismissed"]);
  expect(d.reviewed.map(row => [row.pr.number, row.reason])).toEqual([[3, "Approved"]]);
});

it("keeps the repository in the identity and removes repeated project rows", () => {
  const other = pr(7, { repo: "Org/Other" });
  const d = board({
    authored: [pr(7)], recentlyMerged: [pr(2)],
    projectOpen: list([pr(7), other]),
    projectMerged: list([pr(2), pr(3)]),
  });
  expect(d.projects.map(row => key(row.pr))).toEqual(["org/other#7"]);
  expect(d.merged).toHaveLength(2);
  expect(target(other)).toEqual({ repo: "Org/Other", number: 7 });
});

it("orders blockers ahead of newer PRs and combines text, repo and action filters", () => {
  const d = board({ authored: [
    pr(3, { updatedAt: "2026-01-02", draft: true, status: "draft" }),
    pr(2, { status: "checks-failing", needs: [{ kind: "checks" }] }),
    pr(1, { status: "conflicts", needs: [{ kind: "conflicts" }] }),
  ] });
  expect(d.authored.map(row => row.status.label)).toEqual(["Conflicts", "Checks failing", "Draft"]);
  expect(filtered(d, "Focus @rOrY #2", "Org/Atlas", true).authored.map(row => row.pr.number)).toEqual([2]);
  expect(filtered(d, "", "", true).authored).toHaveLength(2);
  expect(filtered(d, "focus", "other", false).authored).toHaveLength(0);
  expect(state(pr(5, { partial: true, mergeStatus: "clean" })).label).toBe("Partial data");
  expect(state(pr(5, { state: "merged" })).label).toBe("Merged");
});

it("counts the reviewers GitHub has, past the first few that a list gives", () => {
  const asked = (requested: string[], total?: number) => {
    const p = pr(6, { requested, status: requested.length || total ? "awaiting-review" : "no-reviewers" });
    return state({ ...p, review: { ...p.review, requested: { ...p.review.requested, more: (total ?? 0) > requested.length, total } } }).label;
  };
  expect(asked(["a", "b"])).toBe("Awaiting review · 2");
  expect(asked(["a", "b"], 12)).toBe("Awaiting review · 12");
  expect(asked([], 0)).toBe("No reviewers");
});

it("presents one conversation with its replies and keeps commits in time order", () => {
  const reply = { id: "r", createdAt: "2026-01-02" };
  const detail = {
    comments: { items: [reply, { id: "c", createdAt: "2026-01-01" }] },
    reviewThreads: { items: [{ id: "t", comments: { items: [reply] } }] },
    pullRequest: { author: {} }, commit: { commits: { items: [{ sha: "abc", committedAt: "2026-01-03" }] } },
  } as PullRequestDetail;
  expect(activity(detail).map(row => row.id)).toEqual(["commit-abc", "comment-c", "opened"]);
  expect(conversation(detail).map(row => row.id)).toEqual(["thread-t", "comment-c"]);
  expect(age(undefined, 1)).toBe("");
  expect(age("2026-01-02T00:00:00Z", Date.parse("2026-01-02T02:00:00Z"))).toBe("2h");
});

it("orders the conversation by first reply and preserves the internal reply order", () => {
  const detail = {
    comments: { items: [{ id: "missing" }, { id: "mid", createdAt: "2026-12-03" }] },
    reviewThreads: { items: [{ id: "alpha", comments: { items: [{ id: "start", createdAt: "2026-12-01" }, { id: "latest", createdAt: "2026-12-04" }] } }] },
  } as PullRequestDetail;
  expect(conversation(detail).map(r => r.id)).toEqual(["comment-mid", "thread-alpha", "comment-missing"]);
  expect(conversation(detail, true).map(r => r.id)).toEqual(["thread-alpha", "comment-mid", "comment-missing"]);
  expect(detail.reviewThreads.items[0]?.comments.items.map(c => c.id)).toEqual(["start", "latest"]);
});

it("orders tied timeline events and treats an undated close as the final event", () => {
  const at = "2026-02-08";
  const detail = {
    pullRequest: { author: { login: "me" }, createdAt: at, state: "closed" },
    comments: { items: [{ id: "review", kind: "review", createdAt: at }, { id: "first", createdAt: at }] },
    reviewThreads: { items: [] }, commit: { commits: { items: [{ sha: "abc", committedAt: at }] } },
  } as PullRequestDetail;
  const order = ["closed", "comment-review", "comment-first", "commit-abc", "opened"];
  expect(activity(detail).map(r => r.id)).toEqual(order);
  expect(activity(detail, true).map(r => r.id)).toEqual(order.toReversed());
  detail.pullRequest.state = "merged";
  detail.mergedBy = { login: "morgan" };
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
