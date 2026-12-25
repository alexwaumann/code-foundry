import { expect, it, vi } from "vitest";
import type { LocationChange } from "@/pagelib/view";
import { locationWrites } from "./locationWrites";

const sent = vi.hoisted(() => ({ answers: [] as (() => void)[] }));
const tab = { params: {} as Record<string, string> };
vi.mock("@/shell/host", () => ({ findTab: () => tab, tabParamsSent: () => new Promise<void>((resolve) => { sent.answers.push(resolve); }) }));

it("sends one at a time, and what came meanwhile after it as one", async () => {
  const kept: LocationChange[] = [];
  const write = locationWrites("diff", "worktree:/r", "t-1", (change) => kept.push(change));
  expect(write({ path: "b.ts", oldPath: "a.ts" })).toBeUndefined();
  expect(write({ path: "c.ts", oldPath: "x.ts" })).toBeUndefined();
  expect(write({ base: { kind: "index" } })).toBeUndefined();
  expect(write({ path: "d.ts" })).toBeUndefined();
  // One that is refused changes nothing of the others.
  expect(write({ path: "/d.ts" })).toMatch(/^path: /);
  expect(kept).toEqual([{ path: "b.ts", oldPath: "a.ts" }]);
  for (let i = 0; i < 2; i++) {
    sent.answers.at(-1)?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(kept).toEqual([{ path: "b.ts", oldPath: "a.ts" }, { base: { kind: "index" }, path: "d.ts", oldPath: null }]);
  }
  // Nothing waits any more.
  write({ path: "e.ts" });
  expect(kept).toHaveLength(3);
});

it("takes the source of a rename only with a file, the tab's or the one on its way", () => {
  const write = locationWrites("diff", "worktree:/r", "t-1", () => undefined);
  expect(write({ oldPath: "a.ts" })).toMatch(/^oldPath goes with a path/);
  tab.params = { path: "b.ts" };
  expect(write({ oldPath: "a.ts" })).toBeUndefined();
  expect(write({ path: null })).toBeUndefined();
  expect(write({ oldPath: "a.ts" })).toMatch(/^oldPath goes with a path/);
});

it("puts the tab at a commit, and a side that comes after it leaves it", async () => {
  const sha = "c".repeat(40);
  const commit = { sha, back: { base: { kind: "merge-base" }, head: { kind: "working-tree" } } } as const;
  const sides = { base: { kind: "empty" }, head: { kind: "ref", ref: sha } } as const;
  const kept: LocationChange[] = [];
  const write = locationWrites("diff", "worktree:/r", "t-1", (change) => kept.push(change));
  tab.params = {};
  expect(write({ commit })).toMatch(/^commit goes with a head/);
  tab.params = { head: "ref:" + sha };
  expect(write({ commit })).toBeUndefined();
  tab.params = {};
  const rest = async () => {
    sent.answers.at(-1)?.();
    await Promise.resolve();
    await Promise.resolve();
    return kept.at(-1);
  };
  expect(write({ ...sides, commit })).toBeUndefined();
  expect(write({ path: "a.ts" })).toBeUndefined();
  expect(write({ head: sides.head })).toBeUndefined();
  expect(await rest()).toEqual({ ...sides, commit, path: "a.ts", oldPath: null });
  expect(write({ ...sides, commit })).toBeUndefined();
  expect(write({ base: { kind: "index" } })).toBeUndefined();
  expect(await rest()).toEqual({ ...sides, base: { kind: "index" }, commit: null });
});
