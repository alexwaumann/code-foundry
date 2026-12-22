// @vitest-environment node
import { expect, it } from "vitest";
import { countsLine } from "./areas/github";
import { mayAppear } from "./prRecords";

const none = { total: 0, failed: 0, pending: 0, passed: 0, skipped: 0, items: [] };
const now = Date.UTC(2026, 11, 22, 10);

// The same lines as TestPullRequestChecksText (internal/command).
it.each([
  ["no checks", none],
  ["pending: 1 pending (not listed yet)", { ...none, state: "pending", total: 1, pending: 1 }],
  ["pending (not listed yet)", { ...none, state: "pending" }],
  ["pending: 2 pending, 1 passed", { ...none, state: "pending", total: 3, pending: 2, passed: 1, items: [1] }],
  ["success: 1 passed", { ...none, state: "success", total: 1, passed: 1, items: [1] }],
])("pr.checks says %s", (want, checks) => {
  expect(countsLine(checks, now)).toBe(want);
});

// The same as TestChecksMayAppear (internal/command).
it.each([
  ["no checks yet: the pull request changed 12s ago, and GitHub can take a minute to list them", true, 12, "2026-12-22T10:01:48Z"],
  ["no checks yet: the pull request changed 1m 05s ago, and GitHub can take a minute to list them", true, 65, "2026-12-22T10:00:55Z"],
  ["no checks yet: the pull request changed 1s ago, and GitHub can take a minute to list them", true, -3, "2026-12-22T10:02:03Z"],
  ["no checks", true, 120, undefined],
  ["no checks", false, 12, undefined],
])("pr.checks says %s", (want, open, secondsAgo, until) => {
  const may = mayAppear(none, open, now - secondsAgo * 1000, now);
  expect(may.mayAppearUntil).toBe(until);
  expect(countsLine({ ...none, ...may }, now)).toBe(want);
});

it("expects none where there are some", () => {
  expect(mayAppear({ ...none, state: "pending", total: 1 }, true, now, now)).toEqual({});
});
