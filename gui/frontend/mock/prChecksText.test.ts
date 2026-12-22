// @vitest-environment node
import { expect, it } from "vitest";
import { countsLine, noChecksLine } from "./areas/github";

const none = { total: 0, failed: 0, pending: 0, passed: 0, skipped: 0, items: [] };

// The same lines as TestPullRequestChecksText (internal/command).
it.each([
  ["no checks", none],
  ["pending: 1 pending (not listed yet)", { ...none, state: "pending", total: 1, pending: 1 }],
  ["pending (not listed yet)", { ...none, state: "pending" }],
  ["pending: 2 pending, 1 passed", { ...none, state: "pending", total: 3, pending: 2, passed: 1, items: [1] }],
  ["success: 1 passed", { ...none, state: "success", total: 1, passed: 1, items: [1] }],
])("pr.checks says %s", (want, checks) => {
  expect(countsLine(checks)).toBe(want);
});

// The same lines as TestNoChecksLine (internal/command).
it.each([
  ["no checks yet: the pull request changed 12s ago, and GitHub can take a minute to list them", true, 12],
  ["no checks yet: the pull request changed 1m 05s ago, and GitHub can take a minute to list them", true, 65],
  ["no checks yet: the pull request changed 1s ago, and GitHub can take a minute to list them", true, -3],
  ["no checks", true, 120],
  ["no checks", false, 12],
])("pr.checks says %s", (want, open, secondsAgo) => {
  const now = Date.UTC(2026, 11, 22, 10);
  expect(noChecksLine(open, now - secondsAgo * 1000, now)).toBe(want);
});
