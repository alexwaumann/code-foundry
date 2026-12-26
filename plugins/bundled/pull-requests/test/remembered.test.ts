import { expect, it } from "bun:test";
import { ORDER, remember, SHARED_LIMIT, type Kept, type RepositoryValue } from "../src/remembered";

/** The record after a change, as the window keeps it: null takes a value out. */
function apply(kept: Kept, change: Record<string, unknown>): Kept {
  return Object.fromEntries(Object.entries({ ...kept, ...change }).filter(([, v]) => v !== null));
}
const size = (kept: Kept) => new TextEncoder().encode(JSON.stringify(kept)).length;
const repos = Array.from({ length: 40 }, (_, i) => `acme-industries/service-number-${String(i)}`);
const team = (repo: string) => Array.from({ length: 8 }, (_, i) => ({ login: `reviewer-${String(i)}-of-${repo.split("/")[1] ?? ""}`, kind: "user", name: `Reviewer ${String(i)}` }));
const write = (kept: Kept, kind: RepositoryValue, repo: string, value: unknown) => apply(kept, remember(kept, kind, repo, value));

it("keeps 40 repositories' merge methods and reviewers within the limit, the newest reviewers kept", () => {
  let kept: Kept = {};
  for (const repo of repos) {
    kept = write(kept, "method", repo, "squash");
    kept = write(kept, "reviewers", repo, team(repo));
    expect(size(kept)).toBeLessThanOrEqual(SHARED_LIMIT);
    expect(kept["reviewers:" + repo]).toEqual(team(repo));
  }
  expect(repos.every((repo) => kept["method:" + repo] === "squash")).toBe(true);
  const remembered = repos.filter((repo) => Object.hasOwn(kept, "reviewers:" + repo));
  expect(remembered.length).toBeGreaterThan(1);
  expect(remembered.length).toBeLessThan(40);
  // The ones used last.
  expect(remembered).toEqual(repos.slice(-remembered.length));
  expect(kept[ORDER]).toEqual([...repos].reverse());
});

it("never loses a merge method to reviewers: a full record makes room for one", () => {
  let kept: Kept = {};
  for (const repo of repos) kept = write(kept, "reviewers", repo, team(repo));
  for (const repo of repos) {
    kept = write(kept, "method", repo, "rebase");
    expect(size(kept)).toBeLessThanOrEqual(SHARED_LIMIT);
  }
  expect(repos.every((repo) => kept["method:" + repo] === "rebase")).toBe(true);
});

it("counts a repository as used when it is written again, so that it outlasts older ones", () => {
  let kept: Kept = {};
  for (const repo of repos.slice(0, 10)) kept = write(kept, "reviewers", repo, team(repo));
  expect(repos.slice(0, 10).every((repo) => Object.hasOwn(kept, "reviewers:" + repo))).toBe(true);
  const [first = "", second = ""] = repos;
  kept = write(kept, "method", first, "merge");
  for (const repo of repos.slice(10, 15)) kept = write(kept, "reviewers", repo, team(repo));
  expect(kept["reviewers:" + first]).toEqual(team(first));
  expect(Object.hasOwn(kept, "reviewers:" + second)).toBe(false);
  expect((kept[ORDER] as string[]).slice(0, 6)).toEqual([...repos.slice(10, 15).reverse(), first]);
});

it("takes a repository with nothing left out of the order, and counts one copied in without it as the oldest", () => {
  const copied: Kept = { "method:acme/old": "merge", "reviewers:acme/old": team("acme/old") };
  let kept = write(copied, "method", "acme/new", "squash");
  expect(kept[ORDER]).toEqual(["acme/new", "acme/old"]);
  kept = write(kept, "method", "acme/new", null);
  expect(kept[ORDER]).toEqual(["acme/old"]);
  expect(Object.hasOwn(kept, "method:acme/new")).toBe(false);
  const small = remember(copied, "reviewers", "acme/new", team("acme/new"), size(copied) + 40);
  expect(small["reviewers:acme/old"]).toBeNull();
  expect(small["method:acme/old"]).toBeUndefined();
});
