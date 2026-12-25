import { expect, it } from "bun:test";
import type { PullRequest } from "@cf/view";
import type { Standing, Written } from "../src/data";
import { detailState, missingText, seedDetail } from "../src/detail";
import { readiness } from "../src/readiness";

const standing = { pullRequest: { title: "Ship" }, commit: { sha: "abc", commits: { total: 1, more: false } } } as unknown as Standing;
const written = { body: "Description", commit: { commits: { items: [{ sha: "abc" }] } } } as unknown as Written;
const tooLarge = { error: "resource exceeds 2 MiB", code: "too-large" };

it.each([
  ["both parts arrived", { data: standing }, { data: written }, { loading: false, body: "Description", commits: 1, missing: false }],
  ["the texts are on their way", { data: standing }, { loading: true }, { loading: true, detail: false, missing: false }],
  ["the texts are too large", { data: standing }, tooLarge, { loading: false, body: "", commits: 0, missing: true }],
  ["the texts failed but the last ones are kept", { data: standing }, { data: written, error: "offline", code: "unavailable" }, { loading: false, body: "Description", missing: false }],
  ["the rest failed", { error: "offline", code: "unavailable" }, { data: written }, { loading: false, detail: false, error: "offline" }],
  ["the rest is on its way", { loading: true }, tooLarge, { loading: true, detail: false }],
] as const)("%s", (_, now, texts, want) => {
  const got = detailState({ loading: false, ...now }, { loading: false, ...texts });
  expect(got.loading).toBe(want.loading);
  if ("detail" in want) expect(!!got.detail).toBe(want.detail);
  if ("body" in want) expect(got.detail?.body).toBe(want.body);
  if ("commits" in want) {
    expect(got.detail?.commit.commits.items).toHaveLength(want.commits);
    expect(got.detail?.commit.commits.total).toBe(1);
    expect(got.detail?.pullRequest.title).toBe("Ship");
  }
  if ("missing" in want) expect(!!got.missing).toBe(want.missing);
  if ("error" in want) expect(got.error).toBe(want.error);
});

it("says why the texts are missing", () => {
  expect(missingText(tooLarge)).toContain("too large");
  expect(missingText({ error: "boom" })).toContain("boom");
});

/** A row as the lists have it: asked of "me" by name, approved by "kim" before the last push. */
const row = {
  repo: "org/repo", number: 7, url: "", revision: 1, partial: false, title: "Fix", state: "open", draft: false,
  author: { login: "aria" }, crossRepository: false, head: { branch: "topic", sha: "new" }, base: { branch: "main" },
  checks: { state: "success", total: 3, passed: 3, failed: 0, pending: 0, skipped: 0 },
  review: { decision: "review-required", requested: { items: [{ kind: "user", login: "me" }], more: false },
    latest: { items: [{ author: { login: "kim" }, state: "approved", commitSha: "old" }], more: false } },
  mergeable: "mergeable", mergeStatus: "blocked", needs: [{ kind: "review", reason: "requested" }],
  additions: 1, deletions: 2, changedFiles: 1, commentCount: 0, reviewCount: 1,
} as PullRequest;

it("seeds the readiness rows from the row, granting nothing and saying no verdict", () => {
  const seed = seedDetail(row);
  expect(seed.viewer).toEqual({ canUpdate: false, canClose: false, canReopen: false });
  expect(seed.merging).toMatchObject({ methods: [], unknown: true });
  expect(seed.reviewers.items).toEqual([
    { kind: "user", login: "me", requested: true, stale: false },
    { kind: "user", login: "kim", state: "approved", requested: false, stale: true },
  ]);
  const { rows } = readiness(seed, "me");
  expect(rows.map(r => r.text)).toEqual(["3 checks passed", "Review required", "No conflicts with main"]);
  expect(rows.find(r => r.requested)?.task).toBe("review");
});
