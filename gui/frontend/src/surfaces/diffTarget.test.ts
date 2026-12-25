import { describe, expect, it } from "vitest";
import { COMMITTED_HEAD, DEFAULT_BASE, DEFAULT_HEAD, DIFF_KIND, diffOfTab, diffTab, leavesMark, sameSource, sourceOfParam, sourceParam, type DiffTarget } from "./diffTarget";

const target = (o: Partial<DiffTarget> = {}): DiffTarget => ({ project: "web", worktree: "/w", base: DEFAULT_BASE, head: DEFAULT_HEAD, file: "", oldPath: "", own: false, paths: [], thread: "", heading: "", note: "", hide: [], ...o });

describe("sources as tab params", () => {
  it.each([
    [{ kind: "merge-base" } as const, "merge-base"],
    [{ kind: "working" } as const, "working"],
    [{ kind: "staged" } as const, "staged"],
    [{ kind: "ref", ref: "origin/main" } as const, "ref:origin/main"],
    [{ kind: "ref", ref: "HEAD@{1}" } as const, "ref:HEAD@{1}"],
  ])("%j round-trips", (source, param) => {
    expect(sourceParam(source)).toBe(param);
    expect(sourceOfParam(param, DEFAULT_BASE)).toEqual(source);
  });

  it.each([[undefined], [""], ["ref:"], ["nonsense"]])("%j is the fallback", (v) => {
    expect(sourceOfParam(v, DEFAULT_HEAD)).toEqual(DEFAULT_HEAD);
  });

  it("two refs are the same source only by name", () => {
    expect(sameSource({ kind: "ref", ref: "a" }, { kind: "ref", ref: "a" })).toBe(true);
    expect(sameSource({ kind: "ref", ref: "a" }, { kind: "ref", ref: "b" })).toBe(false);
  });
});

describe("diffTab", () => {
  it("one id per checkout, whatever it compares or shows", () => {
    const id = diffTab(target()).id;
    expect(diffTab(target({ file: "a.ts", head: COMMITTED_HEAD, base: { kind: "staged" } })).id).toBe(id);
    expect(diffTab(target({ worktree: "/other" })).id).not.toBe(id);
    expect(diffTab(target({ project: "api" })).id).not.toBe(id);
    expect(diffTab(target()).kind).toBe(DIFF_KIND);
  });

  it("a thread's titled tab is its own, never the user's: the same title is the same tab", () => {
    const mine = diffTab(target()).id;
    const a = diffTab(target({ heading: "Review" }));
    expect(a.id).not.toBe(mine);
    expect(a.title).toBe("Review");
    expect(diffTab(target({ heading: "Review", file: "x.ts", base: { kind: "staged" } })).id).toBe(a.id);
    expect(diffTab(target({ heading: "Other" })).id).not.toBe(a.id);
  });

  it("a tab a thread framed is never the checkout's own, and the next call finds it", () => {
    const mine = diffTab(target()).id;
    const framed = diffTab(target({ thread: "s1", paths: ["a.ts", "b.ts"] }));
    expect(framed.id).not.toBe(mine);
    expect(framed.title).toBe("From thread");
    expect(diffTab(target({ thread: "s1", note: "Why", hide: ["compare"] })).id).toBe(framed.id);
    expect(diffTab(target({ thread: "s2" })).id).not.toBe(framed.id);
    expect(diffTab(target({ thread: "s1", heading: "Review" })).id).not.toBe(framed.id);
  });

  it("keeps at which opening it is, and nothing that is none", () => {
    expect(diffOfTab(diffTab(target({ file: "a.ts", seq: 12 })))).toEqual(target({ file: "a.ts", seq: 12 }));
    expect(diffTab(target()).params).not.toHaveProperty("seq");
    for (const seq of ["0", "-1", "x", ""]) expect(diffOfTab({ params: { project: "web", worktree: "/w", seq } })).not.toHaveProperty("seq");
  });

  it("keeps the line it was opened at with its file, and nothing that is none", () => {
    const range = target({ file: "a.ts", seq: 3, mark: { line: 4, endLine: 9, side: "base" } });
    expect(diffTab(range).params).toMatchObject({ path: "a.ts", line: "4", endLine: "9", side: "base" });
    expect(diffOfTab(diffTab(range))).toEqual(range);
    const one = target({ file: "a.ts", mark: { line: 4, side: "head" } });
    expect(diffTab(one).params).toEqual({ project: "web", worktree: "/w", path: "a.ts", line: "4" });
    expect(diffOfTab(diffTab(one))).toEqual(one);
    expect(diffTab(target({ mark: { line: 4, side: "head" } })).params).not.toHaveProperty("line");
    for (const line of ["0", "-2", "x", "1.5"]) expect(diffOfTab({ params: { project: "web", worktree: "/w", path: "a.ts", line } })).not.toHaveProperty("mark");
    expect(diffOfTab({ params: { project: "web", worktree: "/w", line: "4" } })).not.toHaveProperty("mark");
    expect(diffOfTab({ params: { project: "web", worktree: "/w", path: "a.ts", line: "4", endLine: "2" } })?.mark).toEqual({ line: 4, side: "head" });
  });

  it("leaves the line with another file or other sides, not with a filter", () => {
    for (const change of [{ file: "b.ts" }, { base: DEFAULT_BASE }, { head: COMMITTED_HEAD }, { commit: undefined }]) expect(leavesMark(change)).toBe(true);
    for (const change of [{ filter: "x" }, { fold: true }, { file: "b.ts", mark: { line: 1, side: "head" as const } }]) expect(leavesMark(change)).toBe(false);
  });

  it("round-trips what a thread sets; a part it cannot hide is dropped", () => {
    const t = target({ thread: "s1", paths: ["a.ts", "src"], heading: "Review", note: "Why", hide: ["compare", "files"] });
    expect(diffOfTab(diffTab(t))).toEqual(t);
    expect(diffOfTab({ params: { project: "web", worktree: "/w", hide: "compare,nonsense" } })?.hide).toEqual(["compare"]);
  });

  it("leaves defaults out of the params", () => {
    expect(diffTab(target()).params).toEqual({ project: "web", worktree: "/w" });
  });

  it("round-trips everything else", () => {
    const t = target({ base: { kind: "ref", ref: "v1" }, head: { kind: "staged" }, file: "new.md", oldPath: "old.md", own: true });
    expect(diffTab(t).params).toEqual({ project: "web", worktree: "/w", base: "ref:v1", head: "staged", path: "new.md", oldPath: "old.md", own: "1" });
    expect(diffOfTab(diffTab(t))).toEqual(t);
  });

  it("keeps the filter and the fold, and an unset fold stays unset", () => {
    const t = target({ filter: "src/", fold: false });
    expect(diffTab(t).params).toMatchObject({ filter: "src/", fold: "0" });
    expect(diffOfTab(diffTab(t))).toEqual(t);
    expect(diffOfTab(diffTab(target({ fold: true })))?.fold).toBe(true);
    expect(diffTab(target()).params.fold).toBeUndefined();
    expect(diffOfTab(diffTab(target()))?.fold).toBeUndefined();
  });

  it("a rename's source means nothing without a file, or equal to it", () => {
    expect(diffTab(target({ oldPath: "x" })).params.oldPath).toBeUndefined();
    expect(diffTab(target({ file: "x", oldPath: "x" })).params.oldPath).toBeUndefined();
  });

  it("a tab that names no checkout is none", () => {
    expect(diffOfTab({ params: { project: "web" } })).toBeNull();
    expect(diffOfTab({ params: { worktree: "/w" } })).toBeNull();
  });
});
