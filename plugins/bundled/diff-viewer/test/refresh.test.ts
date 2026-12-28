import { expect, it } from "bun:test";
import { refreshed } from "../src/refresh";

it("takes a fresh read that answered with the copy and why for a refresh that failed", () => {
  const copy = { fetchedAt: "2026-12-28T10:00:00Z" };
  expect(refreshed({ ok: true, data: copy })).toEqual({ ok: true, data: copy });
  const kept = { ...copy, error: "github graphql: 502 Bad Gateway" };
  expect(refreshed({ ok: true, data: kept })).toEqual({ ok: false, code: "unavailable", error: "Could not refresh: github graphql: 502 Bad Gateway", data: kept });
  expect(refreshed({ ok: false, code: "timeout", error: "no answer" })).toEqual({ ok: false, code: "timeout", error: "Could not refresh: no answer" });
  const declined = { ok: false, code: "declined", error: "the user said no" } as const;
  expect(refreshed(declined)).toBe(declined);
});
