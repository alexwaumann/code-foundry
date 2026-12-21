// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { CheckRollupView } from "@/api/gh";
import { checksSummary, freshness } from "./format";

const NOW = new Date(2026, 9, 8, 12, 0, 0).getTime();
const M = 60 * 1000;

describe("freshness", () => {
  it.each([
    [NOW - M, "", "fresh"],
    [NOW - 10 * M, "", "stale"],
    [NOW - M, "boom", "error"],
    [null, "", "never"],
  ] as const)("%s %s -> %s", (ms, err, want) => {
    expect(freshness(ms, err, NOW, 5 * M)).toBe(want);
  });
});

describe("checksSummary", () => {
  const r = (o: Partial<CheckRollupView>): CheckRollupView => ({ state: "success", total: 0, passed: 0, failed: 0, pending: 0, skipped: 0, ...o });
  it.each([
    [r({}), "none", "no checks"],
    [r({ total: 12, passed: 10, skipped: 2 }), "success", "12/12 passed"],
    [r({ state: "failure", total: 14, passed: 12, failed: 2 }), "failure", "2/14 failing"],
    [r({ state: "pending", total: 13, passed: 9, pending: 4 }), "pending", "4/13 pending"],
    [r({ state: "error", total: 1, passed: 1 }), "failure", "failing"],
  ])("%j", (c, tone, label) => {
    expect(checksSummary(c)).toEqual({ tone, label });
  });
});
