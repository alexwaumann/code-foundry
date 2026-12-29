import { expect, it } from "bun:test";
import { refreshOutcome, stillFailed, type FailedRefresh } from "../src/refresh";

const copy = { fetchedAt: "2026-12-28T10:00:00Z" };

it("takes a fresh read that answered with the copy and why for a refresh that failed", () => {
  expect(refreshOutcome({ ok: true, data: copy })).toEqual({ result: { ok: true, data: copy } });
  const kept = { ...copy, error: "github graphql: 502 Bad Gateway" };
  expect(refreshOutcome({ ok: true, data: kept })).toEqual({
    result: { ok: false, code: "unavailable", error: "Could not refresh: github graphql: 502 Bad Gateway", data: kept },
    failed: "github graphql: 502 Bad Gateway",
  });
  expect(refreshOutcome({ ok: false, code: "unavailable", error: "offline" })).toEqual({
    result: { ok: false, code: "unavailable", error: "Could not refresh: offline" }, failed: "offline",
  });
  // The page ended it: nothing failed.
  const cancelled = { ok: false, code: "cancelled", error: "the page ended the call" } as const;
  expect(refreshOutcome(cancelled)).toEqual({ result: cancelled });
});

it("keeps a refresh that failed until the watch tells another copy, with the same fetchedAt or not", () => {
  const shown = { ...copy, checks: 1 };
  const failed: FailedRefresh<object> = { error: "502" };
  const on = stillFailed(failed, shown);
  expect(on).toEqual({ error: "502", on: shown });
  expect(stillFailed(on, shown)).toBe(on);
  expect(stillFailed(on, { ...shown })).toBeUndefined();
  expect(stillFailed(on, { ...copy, checks: 2 })).toBeUndefined();
  expect(stillFailed(on, { fetchedAt: "2026-12-28T10:05:00Z", checks: 1 })).toBeUndefined();
  // Before the page has drawn anything: on is that nothing, and a copy that comes ends it.
  const before = stillFailed(failed, undefined);
  expect(before).toEqual({ error: "502", on: undefined });
  expect(stillFailed(before, undefined)).toBe(before);
  expect(stillFailed(before, shown)).toBeUndefined();
  expect(stillFailed(undefined, shown)).toBeUndefined();
});
