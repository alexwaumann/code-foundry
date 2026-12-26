import { describe, expect, it } from "vitest";
import { ago, checkTone, resolveLink, stateBadge } from "./model";

const NOW = new Date(2026, 9, 8, 12, 0, 0).getTime();
const M = 60_000;
const H = 60 * M;
const D = 24 * H;

describe("stateBadge", () => {
  it.each([
    ["open", false, "Open", "success"],
    ["open", true, "Draft", "draft"],
    ["merged", false, "Merged", "merged"],
    ["closed", false, "Closed", "failure"],
    ["unknown", false, "Unknown", "neutral"],
  ] as const)("%s draft=%s -> %s", (state, draft, label, tone) => {
    expect(stateBadge({ state, draft })).toEqual({ label, tone });
  });
});

describe("checkTone", () => {
  it.each([
    ["success", "completed", "success"],
    ["failure", "completed", "failure"],
    ["timed_out", "completed", "failure"],
    ["cancelled", "completed", "failure"],
    ["skipped", "completed", "skipped"],
    ["neutral", "completed", "skipped"],
    ["", "in_progress", "pending"],
    ["", "queued", "pending"],
    ["", "", "pending"],
  ])("%s/%s -> %s", (conclusion, status, want) => {
    expect(checkTone({ conclusion, status })).toBe(want);
  });

});

describe("ago", () => {
  it.each([
    [null, ""],
    [NOW - 20 * 1000, "just now"],
    [NOW - 36 * M, "36m ago"],
    [NOW - 5 * H, "5h ago"],
    [NOW - 3 * D, "3d ago"],
    [NOW - 20 * D, "2w ago"],
    [NOW - 90 * D, "3mo ago"],
    [NOW - 800 * D, "2y ago"],
  ])("%s -> %s", (ms, want) => {
    expect(ago(ms, NOW)).toBe(want);
  });
});

describe("resolveLink", () => {
  it.each([
    [undefined, null],
    ["", null],
    ["#section", null],
    ["https://example.com/a?b=1", "https://example.com/a?b=1"],
    ["http://example.com", "http://example.com/"],
    ["/alexwaumann/code-foundry/issues/3", "https://github.com/alexwaumann/code-foundry/issues/3"],
    ["javascript:alert(1)", null],
    ["file:///etc/passwd", null],
    ["mailto:a@b.c", null],
  ])("%s -> %s", (href, want) => {
    expect(resolveLink(href)).toBe(want);
  });
});
