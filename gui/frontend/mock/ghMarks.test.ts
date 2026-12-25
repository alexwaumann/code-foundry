// @vitest-environment node
import type { MessageInitShape } from "@bufbuild/protobuf";
import { expect, it } from "vitest";
import { MergeStateStatus, PullRequestMergeMethod, PullRequestReviewEvent, ReviewerKind, type GhEventSchema } from "../src/gen/codefoundry/v1/gh_pb";
import { GhWorld, VIEWER } from "./github";
import type { PrDetailWorld } from "./prDetail";

const CF = "alexwaumann/code-foundry";
const APPROVE = PullRequestReviewEvent.APPROVE;
const asked = (requested: boolean) => (d: PrDetailWorld, n: number) => d.setReviewRequest(CF, n, VIEWER, ReviewerKind.USER, requested);
const merge = (d: PrDetailWorld, n: number) => d.merge(CF, n, PullRequestMergeMethod.SQUASH, false);
const closed = (is: boolean) => (d: PrDetailWorld, n: number) => d.setClosed(CF, n, is);

// Each step of a case is a write, and the lists that have the pull request right after it.
it.each<[string, number, [string, (d: PrDetailWorld, n: number) => unknown, string][]]>([
  ["one that the viewer is asked to review", 139, [
    ["review", (d, n) => d.submitReview(CF, n, APPROVE, ""), "reviewed"],
    ["ask again", asked(true), "reviewRequested"],
    ["withdraw", asked(false), "reviewed"],
    ["close", closed(true), ""],
    ["reopen", closed(false), "reviewed"],
    ["merge", merge, "recentlyMerged projectMerged"],
  ]],
  ["another one in a project", 144, [
    ["comment", (d, n) => d.postComment(CF, n, "Thanks"), "projectOpen"],
    ["close", closed(true), ""],
    ["reopen", closed(false), "projectOpen"],
    ["ask the viewer", asked(true), "reviewRequested"],
    ["withdraw", asked(false), "projectOpen"],
    ["merge", merge, "projectMerged"],
  ]],
])("a write shows in every list at once: %s", (_name, number, steps) => {
  const events: MessageInitShape<typeof GhEventSchema>[] = [];
  const gh = new GhWorld((e) => events.push(e), () => {}, { setting: () => undefined, projects: () => [{ id: "cf", githubSlug: CF }] as never });
  // Nothing is in the way of the viewer's writes.
  gh.prDetails.get(CF, number, false);
  for (const d of gh.prDetails["details"].values()) Object.assign(d, { viewerCanUpdate: true, viewerPermission: "write" });
  gh.mark(CF, number, { mergeStateStatus: MergeStateStatus.CLEAN });
  const look = () => {
    const d = gh.getDashboard();
    const lists = {
      authored: [d.authored, d.authoredTotal], reviewRequested: [d.reviewRequested, d.reviewRequestedTotal],
      reviewed: [d.reviewed, d.reviewedTotal], recentlyMerged: [d.recentlyMerged, d.recentlyMergedTotal],
      projectOpen: [d.projectOpen.pullRequests, d.projectOpen.totalCount], projectMerged: [d.projectMerged.pullRequests, d.projectMerged.totalCount],
    } as const;
    const all = Object.entries(lists);
    const rows = all.flatMap(([, [prs]]) => prs.filter((p) => p.repoSlug === CF && p.number === number));
    return {
      rows,
      names: all.filter(([, [prs]]) => prs.some((p) => p.repoSlug === CF && p.number === number)).map(([name]) => name),
      totals: Object.fromEntries(all.map(([name, [, total]]) => [name, total ?? 0])),
    };
  };
  for (const [step, write, want] of steps) {
    const before = look();
    events.length = 0;
    write(gh.prDetails, number);
    const after = look();
    expect(after.names.join(" "), step).toBe(want);
    for (const [name, total] of Object.entries(after.totals)) {
      expect(total - (before.totals[name] ?? 0), `${step}: total of ${name}`).toBe(Number(after.names.includes(name)) - Number(before.names.includes(name)));
    }
    const detail = gh.prDetails.get(CF, number, false).pullRequest;
    for (const row of after.rows) expect(row, step).toMatchObject({ updatedAt: detail?.updatedAt, state: detail?.state, commentCount: detail?.commentCount });
    const told = events.map((e) => e.event?.case);
    expect(told.filter((c) => c === "pullRequestDetailUpdated"), step).toHaveLength(1);
    if (before.names.length + after.names.length > 0) expect(told.slice(0, 2), step).toEqual(["dashboardUpdated", "pullRequestDetailUpdated"]);
  }
});

it("a comment review of the viewer's own pull request counts, and makes no reviewer of them", () => {
  const gh = new GhWorld(() => {}, () => {}, { setting: () => undefined, projects: () => [{ id: "cf", githubSlug: CF }] as never });
  const before = gh.prDetails.get(CF, 142, false);
  const reviewers = before.reviewers;
  expect(before.pullRequest?.author).toBe(VIEWER);
  gh.prDetails.submitReview(CF, 142, PullRequestReviewEvent.COMMENT, "note");
  const after = gh.prDetails.get(CF, 142, false);
  expect(after.reviewers).toEqual(reviewers);
  expect(after.pullRequest?.latestReviews ?? []).toEqual(before.pullRequest?.latestReviews ?? []);
  expect(after.pullRequest?.reviewCount).toBe((before.pullRequest?.reviewCount ?? 0) + 1);
});

it("a merge that deletes its branch moves the pull requests stacked on it to its base", () => {
  const events: MessageInitShape<typeof GhEventSchema>[] = [];
  const gh = new GhWorld((e) => events.push(e), () => {}, { setting: () => undefined, projects: () => [{ id: "cf", githubSlug: CF }] as never });
  const d = gh.prDetails;
  gh.mark(CF, 142, { mergeStateStatus: MergeStateStatus.CLEAN });
  const branch = gh.findPr(CF, 142)?.headRef ?? "";
  gh.mark(CF, 145, { baseRef: branch });
  const base = () => d.get(CF, 145, false).pullRequest;
  const merged = d.merge(CF, 142, PullRequestMergeMethod.SQUASH, true);
  expect(merged).toMatchObject({ branchDeleted: true });
  expect(merged.message).toContain(`; moved #145 to main; deleted origin/${branch}`);
  expect(base()).toMatchObject({ baseRef: "main" });
  expect(gh.findPr(CF, 145)?.baseRef).toBe("main");
  expect(events.some((e) => e.event?.case === "pullRequestDetailUpdated" && e.event.value.number === 145)).toBe(true);
});

it("a closed pull request whose base branch is gone is not reopened, and says why", () => {
  const gh = new GhWorld(() => {}, () => {}, { setting: () => undefined, projects: () => [{ id: "cf", githubSlug: CF }] as never });
  const d = gh.prDetails;
  gh.mark(CF, 142, { mergeStateStatus: MergeStateStatus.CLEAN });
  const branch = gh.findPr(CF, 142)?.headRef ?? "";
  const closed = d.get(CF, 131, false);
  expect(closed.viewerCanReopen).toBe(true);
  Object.assign(d["details"].get(`${CF}#131`)?.pullRequest ?? {}, { baseRef: branch });
  d.merge(CF, 142, PullRequestMergeMethod.SQUASH, true);
  expect(d.get(CF, 131, false).viewerCanReopen).toBe(false);
  expect(() => d.setClosed(CF, 131, false)).toThrow(`pull request #131 cannot be reopened: its base branch ${branch} was deleted on GitHub; restore that branch first`);
});
