import { expect, test } from "bun:test";
import { commitSides, moved, sideName, visitAt, visitTo } from "../src/sides.ts";

const sha = (c: string) => c.repeat(40);
const commit = (c: string, ...parents: string[]) => ({ commit: sha(c), shortCommit: c.repeat(7), parents: parents.map(sha), shallow: false, subject: c, author: "" });
const tab = { base: { kind: "merge-base" }, head: { kind: "working-tree" }, path: "new.ts", oldPath: "old.ts", seq: 2 } as const;

test("what a side is called", () => {
  expect(sideName({ kind: "merge-base" }, "origin/main")).toBe("origin/main");
  expect(sideName({ kind: "merge-base", ref: "main" }, "…")).toBe("main");
  expect(sideName({ kind: "ref", ref: sha("a") }, "")).toBe("aaaaaaa");
  expect(sideName({ kind: "ref", ref: "v1.2" }, "")).toBe("v1.2");
  expect(sideName({ kind: "stash", ref: "2" } as never, "")).toBe("2");
});

test("a commit is compared with its first parent, and the first commit with nothing", () => {
  expect(commitSides(commit("b", "a", "c"))).toEqual({ base: { kind: "ref", ref: sha("a") }, head: { kind: "ref", ref: sha("b") } });
  expect(commitSides(commit("a")).base).toEqual({ kind: "empty" });
});

test("the way back leads to where the first commit was chosen", () => {
  const first = visitTo(commit("b", "a"), null, tab);
  const second = visitTo(commit("c", "b"), first, { ...tab, ...commitSides(commit("b", "a")), path: "other.ts" });
  expect(second.back).toEqual({ base: tab.base, head: tab.head, path: "new.ts", oldPath: "old.ts" });
});

test("other sides end the visit", () => {
  const visit = visitTo(commit("b", "a"), null, tab);
  expect(visitAt(visit, commitSides(commit("b", "a")))).toBe(visit);
  expect(visitAt(visit, tab)).toBeNull();
  expect(visitAt(visit, { ...commitSides(commit("b", "a")), base: { kind: "merge-base" } })).toBeNull();
});

test("only what a change names is another", () => {
  expect(moved(tab, { base: { kind: "index" } })).toEqual({ ...tab, base: { kind: "index" } });
  expect(moved(tab, { path: "a.ts" })).toEqual({ base: tab.base, head: tab.head, path: "a.ts", seq: 2 });
  expect(moved({ ...tab, head: { kind: "index" } }, { head: null, path: null })).toEqual({ base: tab.base, head: tab.head, seq: 2 });
});
