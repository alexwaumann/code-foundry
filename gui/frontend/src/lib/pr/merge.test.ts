// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { MergeabilityView, MergeMethodView, PrStateView, PullRequestDetailView } from "@/api/gh";
import { branchDelete, defaultMergeMethod, MERGE_BUSY_LABELS, mergeArgs, mergeDialogState, mergeFacts, mergeMethodsOf, mergeOutcome, type MergeDialogState } from "./merge";

interface Shape {
  state?: PrStateView;
  mergeState?: string;
  checks?: Partial<PullRequestDetailView["pullRequest"]["checks"]>;
  /** The daemon's; nothing blocks unless the case says. */
  mergeability?: MergeabilityView;
  methods?: MergeMethodView[];
  fork?: boolean;
  headRef?: string;
  baseRef?: string;
  defaultBranch?: string;
  autoMergeAllowed?: boolean;
  autoMergeEnabled?: boolean;
  fetchFailed?: boolean;
  lastError?: string;
  headSha?: string;
}

/** Only the fields the merge logic reads. */
function detail(s: Shape = {}): PullRequestDetailView {
  return {
    pullRequest: {
      state: s.state ?? "open",
      mergeState: s.mergeState ?? "clean",
      checks: { state: "", total: 0, passed: 0, failed: 0, pending: 0, skipped: 0, ...s.checks },
      baseRef: s.baseRef ?? "main",
      headRef: s.headRef ?? "feat/x",
      isCrossRepository: s.fork ?? false,
      headSha: s.headSha ?? "e2e0142",
    },
    mergeability: s.mergeability ?? { blocker: null, unknown: false, reason: "" },
    mergeMethods: s.methods ?? ["merge", "squash", "rebase"],
    defaultBranch: s.defaultBranch ?? "main",
    autoMergeAllowed: s.autoMergeAllowed ?? false,
    autoMergeEnabled: s.autoMergeEnabled ?? false,
    autoMergeMethod: s.autoMergeEnabled ? "squash" : null,
    fetchFailed: s.fetchFailed ?? false,
    lastError: s.lastError ?? "",
  } as PullRequestDetailView;
}

const blocked = (blocker: NonNullable<MergeabilityView["blocker"]>, reason: string): Shape => ({ mergeability: { blocker, unknown: false, reason } });

describe("mergeDialogState", () => {
  const can = { warn: false, confirm: "merge", offerOpen: false, offerRetry: false } as const;
  const cannot = (line: string, confirm: MergeDialogState["confirm"] = null): MergeDialogState => ({ line, warn: true, confirm, offerOpen: true, offerRetry: false });
  const cases: { name: string; d: Shape; want: MergeDialogState }[] = [
    { name: "open, clean", d: {}, want: { ...can, line: null } },
    // Whether it can merge is the daemon's (internal/store/gh/pr_mergeability.go): the dialog says its reason.
    { name: "merged", d: blocked("merged", "It is merged already"), want: cannot("It is merged already") },
    { name: "closed", d: blocked("closed", "Closed pull requests cannot be merged"), want: cannot("Closed pull requests cannot be merged") },
    { name: "draft, auto-merge allowed: GitHub refuses it on a draft", d: { ...blocked("draft", "Draft pull requests cannot be merged"), autoMergeAllowed: true }, want: cannot("Draft pull requests cannot be merged") },
    { name: "no write access", d: blocked("access", "Merging needs write access"), want: cannot("Merging needs write access") },
    { name: "conflicts", d: { ...blocked("conflicts", "Resolve conflicts first"), autoMergeAllowed: true }, want: cannot("Resolve conflicts first") },
    { name: "behind, no auto-merge", d: blocked("behind", "Behind main: this repository merges only up-to-date branches"), want: cannot("Behind main: this repository merges only up-to-date branches") },
    { name: "behind, auto-merge allowed: merge when ready", d: { ...blocked("behind", "Behind main: this repository merges only up-to-date branches"), autoMergeAllowed: true }, want: cannot("Behind main: this repository merges only up-to-date branches", "auto") },
    { name: "blocked, auto-merge allowed: merge when ready", d: { ...blocked("blocked", "Checks are still running; GitHub does not allow merging yet"), autoMergeAllowed: true }, want: cannot("Checks are still running; GitHub does not allow merging yet", "auto") },
    { name: "blocked, auto-merge on already", d: { ...blocked("blocked", "Checks are still running; GitHub does not allow merging yet"), autoMergeAllowed: true, autoMergeEnabled: true },
      want: { line: "Auto-merge is on (squash): GitHub merges it once it is ready", warn: false, confirm: null, offerOpen: true, offerRetry: false } },
    { name: "auto-merge on, conflicts: the conflicts", d: { ...blocked("conflicts", "Resolve conflicts first"), autoMergeEnabled: true }, want: cannot("Resolve conflicts first") },
    { name: "unstable is allowed, with a note", d: { mergeState: "unstable" }, want: { ...can, line: "Some checks that are not required are failing." } },
    { name: "unstable while checks only run", d: { mergeState: "unstable", checks: { state: "pending", pending: 1 } }, want: { ...can, line: "Some checks that are not required are still running." } },
    { name: "unstable with one failed while others run", d: { mergeState: "unstable", checks: { state: "failure", failed: 1, pending: 1 } }, want: { ...can, line: "Some checks that are not required are failing." } },
    // What GitHub has not worked out refuses nothing: it decides when asked.
    { name: "not known yet: said, and GitHub decides", d: { mergeState: "unknown", mergeability: { blocker: null, unknown: true, reason: "GitHub has not worked out yet whether it can be merged: it decides when asked" } },
      want: { ...can, line: "GitHub has not worked out yet whether it can be merged: it decides when asked" } },
    { name: "a copy that could not be refreshed is not merged from", d: { fetchFailed: true, lastError: "GitHub is unreachable" },
      want: { line: "Could not refresh #142: GitHub is unreachable. What is shown may be old", warn: true, confirm: null, offerOpen: false, offerRetry: true } },
  ];
  it.each(cases)("$name", ({ d, want }) => {
    expect(mergeDialogState(142, { detail: detail(d) })).toEqual(want);
  });

  it("says it loads, and why it could not", () => {
    expect(mergeDialogState(142, { detail: null, error: null })).toEqual({ line: "Loading #142…", warn: false, confirm: null, offerOpen: false, offerRetry: false });
    expect(mergeDialogState(142, { detail: null, error: "not found" })).toEqual({ line: "Could not load #142: not found", warn: true, confirm: null, offerOpen: false, offerRetry: true });
  });

  it.each([
    { name: "methods unknown: all three", d: { methods: [] }, methods: ["merge", "squash", "rebase"] },
    { name: "methods in GitHub's order", d: { methods: ["rebase", "squash"] }, methods: ["squash", "rebase"] },
  ] as const)("$name", ({ d, methods }) => {
    expect(mergeMethodsOf(detail({ methods: [...d.methods] }))).toEqual(methods);
  });

  it("a refusal's facts move with the pull request, not with a refresh of it", () => {
    const a = detail();
    expect(mergeFacts({ ...a, refreshing: true })).toBe(mergeFacts(a));
    expect(mergeFacts(detail({ headSha: "f00" }))).not.toBe(mergeFacts(a));
    expect(mergeFacts(detail(blocked("blocked", "Blocked")))).not.toBe(mergeFacts(a));
    expect(mergeFacts(detail({ autoMergeEnabled: true }))).not.toBe(mergeFacts(a));
  });
});

describe("defaultMergeMethod", () => {
  it.each([
    { name: "last chosen, still allowed", methods: ["merge", "squash", "rebase"], last: "rebase", want: "rebase" },
    { name: "last chosen, no longer allowed: squash", methods: ["merge", "squash"], last: "rebase", want: "squash" },
    { name: "nothing chosen: squash", methods: ["merge", "squash", "rebase"], last: undefined, want: "squash" },
    { name: "no squash: the first allowed", methods: ["merge", "rebase"], last: undefined, want: "merge" },
  ] as const)("$name", ({ methods, last, want }) => {
    expect(defaultMergeMethod(methods, last)).toBe(want);
  });
});

describe("merge args and labels", () => {
  it("builds pr.merge's args, with the head shown", () => {
    const sha = "e2e0142e2e0142e2e0142e2e0142e2e0142e2e01";
    expect(mergeArgs({ slug: "o/r", number: 142 }, "squash", true, sha)).toEqual({ repo: "o/r", number: "142", method: "squash", "delete-branch": "true", head: sha });
    expect(mergeArgs({ slug: "o/r", number: 7 }, "merge", false, "")).toEqual({ repo: "o/r", number: "7", method: "merge", "delete-branch": "false" });
    // Merge when ready: GitHub's auto-merge deletes no branch.
    expect(mergeArgs({ slug: "o/r", number: 142 }, "squash", true, sha, true)).toEqual({ repo: "o/r", number: "142", method: "squash", "delete-branch": "false", head: sha, auto: "true" });
  });

  it.each([
    { name: "own branch", d: {}, deletable: true, subtitle: "Deletes origin/feat/x; local branches and worktrees are untouched" },
    { name: "fork", d: { fork: true }, deletable: false, subtitle: "The branch is in a fork" },
    { name: "no head ref", d: { headRef: "" }, deletable: false, subtitle: "The branch is unknown" },
    { name: "the default branch", d: { headRef: "main", baseRef: "release" }, deletable: false, subtitle: "origin/main is the default branch" },
    { name: "the base branch", d: { headRef: "release", baseRef: "release" }, deletable: false, subtitle: "origin/release is the base branch" },
    {
      name: "default branch unknown: the daemon decides",
      d: { defaultBranch: "" },
      deletable: true,
      subtitle: "Deletes origin/feat/x; local branches and worktrees are untouched",
    },
  ])("branch delete: $name", ({ d, deletable, subtitle }) => {
    expect(branchDelete(detail(d))).toEqual({ deletable, subtitle });
  });
});

describe("the merge words", () => {
  it.each([
    ["merge", 3, "3 commits and a merge commit"],
    ["squash", 3, "3 commits become 1"],
    ["squash", 1, "1 commit, as is"],
    ["rebase", 3, "3 commits replayed on top"],
    ["rebase", 1, "1 commit replayed on top"],
    ["squash", 0, "Its commits become 1"],
  ] as const)("mergeOutcome(%s, %i) is %s", (method, n, want) => {
    expect(mergeOutcome(method, n)).toBe(want);
  });

  it("each method has its own busy words", () => {
    expect(MERGE_BUSY_LABELS).toEqual({ merge: "Merging…", squash: "Squashing and merging…", rebase: "Rebasing and merging…" });
  });
});
