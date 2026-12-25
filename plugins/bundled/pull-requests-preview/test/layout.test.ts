import { expect, it } from "bun:test";
import type { Check, PullRequestDetail } from "@cf/view";
import { checksBadge, columns, rowText } from "../src/columns";
import { countScale } from "../src/dashboard";
import { groups, type Row } from "../src/model";
import { checkSummary } from "../src/readiness";

it("keeps the review reason and title aligned when less important columns drop out", () => {
  expect(columns("needs", 1152).names).toEqual(["Repository", "#", "Author", "Title", "Why", "Checks", "Diff", "Age"]);
  expect(columns("authored", 1152).names).toEqual(["Repository", "#", "Title", "Status", "Checks", "Comments", "Diff", "Age"]);
  expect(columns("reviewed", 320).names).toEqual(["#", "Title", "Your review"]);
  expect(columns("projects", 320).names).toEqual(["#", "Title", "Status"]);
  expect(columns("merged", 320).names).toEqual(["#", "Title", "Merged"]);
  for (const group of groups) {
    let previous = columns(group, 280).names;
    for (let width = 320; width < 1200; width += 40) {
      const { names, style } = columns(group, width);
      expect(names.filter(n => previous.includes(n))).toEqual(previous);
      expect(style.gridTemplateColumns.split(" ")).toHaveLength(names.length);
      previous = names;
    }
  }
});

it("uses the original dashboard's whole-count axis for empty and populated plots", () => {
  expect(countScale(0)).toEqual({ top: 1, ticks: [0, 1] });
  expect(countScale(9).ticks).toEqual([0, 2, 4, 6, 8, 10]);
  expect(countScale(28).ticks).toEqual([0, 10, 20, 30]);
  expect(countScale(121).ticks).toEqual([0, 50, 100, 150]);
});

it("counts failing or pending checks instead of successful runs in the dashboard badge", () => {
  const checks = { state: "success", total: 6, passed: 5, skipped: 1, pending: 0, failed: 0 } as const;
  expect(checksBadge(checks).text).toBe("6/6 passed");
  expect(checksBadge({ ...checks, passed: 2, pending: 3 }).text).toBe("3/6 pending");
  expect(checksBadge({ ...checks, passed: 4, failed: 1 }).text).toBe("1/6 failing");
  expect(checksBadge(undefined).text).toBe("no checks");
});

it("separates workflow approvals, running checks and aggregate-only failures", () => {
  const items = [
    { conclusion: "action-required" },
    { status: "in-progress" },
    { conclusion: "success" },
  ] as Check[];
  const commit = { checks: { pending: 2, total: 3, items } } as PullRequestDetail["commit"];
  const detail = { commit } as PullRequestDetail;
  expect(checkSummary(detail)).toMatchObject({ text: "1 check running", detail: "1 passed", approvals: 1 });
  commit.checks.failed = 1;
  expect(checkSummary(detail)).toMatchObject({ text: "1 check failing", failure: true });
});

it("finds a row that is not drawn by the words its cells show", () => {
  const now = Date.parse("2026-12-25T12:00:00Z");
  const row = {
    pr: { repo: "org/atlas", number: 12, title: "Restore focus", draft: true, partial: false, author: { login: "Me" },
      checks: { total: 2, passed: 1, failed: 1, pending: 0, skipped: 0 }, commentCount: 2, reviewCount: 1,
      additions: 1200, deletions: 3, updatedAt: "2026-12-25T10:00:00Z" },
    reason: "Approved", status: { label: "Checks failing", tone: "error", rank: 0 },
  } as unknown as Row;
  expect(rowText(columns("reviewed", 1152), row, "me", now)).toBe("atlas #12 you DRAFT Restore focus You approved 1/2 failing +1,200 −3 2h");
  expect(rowText(columns("authored", 1152), { ...row, pr: { ...row.pr, partial: true } }, "me", now)).toBe("atlas #12 DRAFT Restore focus CI failing 1/2 failing 2h");
});
