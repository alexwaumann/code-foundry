// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { PrNeedView, PrStatusView, PullRequestView } from "@/api/gh";
import { authoredRows, authoredStatus } from "./authoredStatus";

const fix = (kind: PrNeedView["kind"]): PrNeedView => ({ kind, reason: "", pushedSince: false });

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

describe("authoredRows", () => {
  it("what needs the author first, worst first; then the rest newest updated first", () => {
    const rows = authoredRows([
      pr("ready", { number: 1, updatedAtMs: 90 }),
      pr("behind", { number: 2, updatedAtMs: 10, needs: [fix("behind")] }),
      pr("draft", { number: 3, updatedAtMs: 80 }),
      pr("conflicts", { number: 4, updatedAtMs: 5, needs: [fix("conflicts"), fix("checks")] }),
      pr("checks-running", { number: 5, updatedAtMs: 95 }),
      pr("checks-failing", { number: 6, updatedAtMs: 50, needs: [fix("checks")] }),
      pr("", { number: 7, updatedAtMs: null }),
      pr("", { number: 8, updatedAtMs: 60 }),
    ]);
    expect(rows.map((r) => r.pr.number)).toEqual([4, 6, 2, 5, 1, 3, 8, 7]);
  });
});
