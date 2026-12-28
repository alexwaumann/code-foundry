// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { PrStatusView, PullRequestView } from "@/api/gh";
import { authoredStatus, otherStatus } from "./authoredStatus";

/** One whose status the daemon gave (its rule is internal/store/gh/pr_needs.go's, tested there). */
function pr(status: PrStatusView, o: Partial<PullRequestView> = {}): PullRequestView {
  return { number: 1, status, needs: [], reviewRequests: [], updatedAtMs: 1, ...o } as PullRequestView;
}

describe("authoredStatus", () => {
  it.each<[PrStatusView, Partial<PullRequestView>, string, string]>([
    ["conflicts", {}, "Conflicts", "error"],
    ["checks-failing", {}, "CI failing", "error"],
    ["changes-requested", {}, "Changes requested", "error"],
    ["behind", {}, "Behind base", "warning"],
    ["blocked", {}, "Blocked", "warning"],
    ["draft", {}, "Draft", "neutral"],
    ["awaiting-review", { reviewRequests: ["kim", "acme/core"] }, "Awaiting review · 2", "neutral"],
    ["awaiting-review", { reviewRequests: ["kim"], reviewRequestsTotal: 12 }, "Awaiting review · 12", "neutral"],
    ["no-reviewers", {}, "No reviewers", "neutral"],
    ["checks-running", {}, "CI running", "neutral"],
    ["ready", {}, "Ready to merge", "success"],
    ["open", {}, "Open", "neutral"],
  ])("%s %o", (status, o, label, tone) => {
    const s = authoredStatus(pr(status, o));
    expect([s?.kind, s?.label, s?.tone]).toEqual([status, label, tone]);
  });

  it("none for one not read yet: the page draws it loading", () => {
    expect(authoredStatus(pr(""))).toBeNull();
  });
});

describe("otherStatus", () => {
  it.each<[string, PrStatusView, Partial<PullRequestView>, string]>([
    ["ready, approved", "ready", { review: "approved" }, "Approved"],
    ["ready, no review required", "ready", { review: null }, "Mergeable"],
    ["draft", "draft", {}, "Draft"],
    ["awaiting two reviewers", "awaiting-review", { reviewRequests: ["kim", "lee"] }, "Awaiting review · 2"],
    ["changes requested", "changes-requested", { review: "approved" }, "Changes requested"],
  ])("%s", (_name, status, o, label) => {
    const s = otherStatus(pr(status, o));
    expect([s?.kind, s?.label]).toEqual([status, label]);
  });

  it("none for one not read yet", () => {
    expect(otherStatus(pr(""))).toBeNull();
  });
});
