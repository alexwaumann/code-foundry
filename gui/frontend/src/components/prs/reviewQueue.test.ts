import { describe, expect, it } from "vitest";
import type { PrNeedView, PullRequestView, ReviewEntryView } from "@/api/gh";
import { asksForReview } from "@/components/pr/review";
import { needsReviewCount, reviewNeed, reviewQueue, type NeedsWhy, type Verdict } from "./reviewQueue";

const review = (author: string, state: string): ReviewEntryView => ({ author, state, submittedAtMs: 1, commitSha: "h" });
const needs = (reason: PrNeedView["reason"]): PrNeedView[] => [{ kind: "review", reason, pushedSince: false }];

/** One whose needs the daemon gave (its rule is internal/store/gh/pr_needs.go's, tested there). */
function pr(number: number, o: Partial<PullRequestView> = {}): PullRequestView {
  return { repoSlug: "o/r", number, updatedAtMs: 1000 - number, latestReviews: [], needs: [], ...o } as PullRequestView;
}

describe("reviewNeed", () => {
  it.each<[PrNeedView[], NeedsWhy | null, boolean]>([
    [needs("requested"), "requested", true],
    [needs("team"), "team", true],
    [needs("new-commits"), "new-commits", false],
    [needs("dismissed"), "dismissed", false],
    [[{ kind: "checks", reason: "", pushedSince: false }], null, false],
    [[], null, false],
  ])("%o", (n, why, asks) => {
    expect(reviewNeed(pr(1, { needs: n }))).toBe(why);
    expect(asksForReview(pr(1, { needs: n }))).toBe(asks);
  });
});

describe("reviewQueue", () => {
  it.each<[string, Partial<PullRequestView>, { needs: NeedsWhy } | { verdict: Verdict }]>([
    ["changed since", { needs: needs("new-commits"), latestReviews: [review("me", "approved")] }, { needs: "new-commits" }],
    ["dismissed", { needs: needs("dismissed"), latestReviews: [review("me", "dismissed")] }, { needs: "dismissed" }],
    ["approved", { latestReviews: [review("ME", "approved")] }, { verdict: "approved" }],
    ["changes requested", { latestReviews: [review("me", "changes_requested")] }, { verdict: "changes_requested" }],
    ["commented", { latestReviews: [review("me", "commented")] }, { verdict: "commented" }],
    ["pending reads as commented", { latestReviews: [review("me", "pending")] }, { verdict: "commented" }],
    ["no review of mine", { latestReviews: [review("kim", "approved")] }, { verdict: "commented" }],
  ])("reviewed, %s", (_name, o, want) => {
    const q = reviewQueue([], [pr(1, o)], "me");
    if ("needs" in want) {
      expect(q.needs.map((r) => r.why)).toEqual([want.needs]);
      expect(q.reviewed).toEqual([]);
    } else {
      expect(q.reviewed.map((r) => r.verdict)).toEqual([want.verdict]);
      expect(q.needs).toEqual([]);
    }
  });

  it("a requested pull request also in reviewed is listed once, as the daemon says", () => {
    const p = pr(1, { needs: needs("team"), latestReviews: [review("me", "approved")] });
    const q = reviewQueue([p], [p], "me");
    expect(q.needs.map((r) => [r.pr.number, r.why])).toEqual([[1, "team"]]);
    expect(q.reviewed).toEqual([]);
  });

  it("both lists newest updated first; unknown times last", () => {
    const asked = needs("requested");
    const q = reviewQueue(
      [pr(1, { updatedAtMs: 10, needs: asked }), pr(2, { updatedAtMs: null, needs: asked })],
      [pr(3, { updatedAtMs: 30, needs: needs("new-commits") }), pr(4, { updatedAtMs: 5 }), pr(5, { updatedAtMs: 50 })],
      "me",
    );
    expect(q.needs.map((r) => r.pr.number)).toEqual([3, 1, 2]);
    expect(q.reviewed.map((r) => r.pr.number)).toEqual([5, 4]);
    expect(needsReviewCount([pr(1, { needs: asked })], [pr(3, { needs: needs("dismissed") }), pr(4)], "me")).toBe(2);
  });
});
