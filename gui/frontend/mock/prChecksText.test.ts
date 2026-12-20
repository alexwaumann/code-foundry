// @vitest-environment node
import { expect, it } from "vitest";
import { countsLine } from "./areas/github";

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
