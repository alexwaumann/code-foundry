// @vitest-environment node
import { describe, expect, it } from "vitest";
import { savedDiff, withDiff, type DiffPlace } from "./diffPlace";
import { withPlace } from "./place";

const place: DiffPlace = { path: "a.ts", side: "base", line: 9, offset: -3, left: 40 };

describe("a page's diffs", () => {
  it("keeps a place, folds and the last reveal beside what else is kept", () => {
    const code = withPlace({ filter: "x" }, "a.ts", { line: 1, offset: 0, left: 0 });
    const draft = withDiff(code, "Local changes", { place, reveal: "r", folded: { "b.ts": true } });
    expect(draft).toMatchObject(code);
    expect(savedDiff(draft, "Local changes")).toEqual({ place, reveal: "r", folded: { "b.ts": true } });
    expect(savedDiff(draft, "constructor")).toEqual({});
  });

  it("keeps the latest folds of a diff with very many", () => {
    const folded = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`f${String(i)}`, true]));
    const kept = savedDiff(withDiff(null, "d", { folded }), "d").folded ?? {};
    expect(Object.keys(kept)).toHaveLength(200);
    expect(kept).toHaveProperty("f299");
  });

  it("ignores what it cannot read", () => {
    expect(savedDiff({ "cf.diff": { d: { place: { path: "a.ts", line: "9" }, folded: { a: "yes", b: false }, reveal: {} } } }, "d")).toEqual({ folded: { b: false } });
    expect(withDiff([], "d", { place })).toEqual({ "cf.diff": { d: { place } } });
  });
});
