// @vitest-environment node
import { expect, it, vi } from "vitest";
import { MergeStateStatus, PullRequestMergeMethod } from "../src/gen/codefoundry/v1/gh_pb";
import type { ReadTypes } from "../src/pagelib/operations";
import { pageResource, type PageCaller } from "./pageResources";
import { World } from "./world";

const page: PageCaller = { path: "", view: "", check: () => {} };
const repo = "alexwaumann/code-foundry";

function reads() {
  const world = new World();
  const read = async <N extends keyof ReadTypes>(resource: N, args: object = {}, select?: string[]) =>
    JSON.parse(await pageResource(world, page, { resource, argsJson: JSON.stringify(args), ...(select && { select }) }, new AbortController().signal)) as ReadTypes[N][1];
  return { world, read };
}

it("has a new pull request in the user's list, on its branch and by itself with the reply", async () => {
  const { world, read } = reads();
  const project = [...world.projects.values()].find((p) => p.githubSlug === repo);
  const worktree = project?.worktrees.find((w) => !w.isMain && w.branch !== "");
  if (!project || !worktree) throw new Error("no worktree");
  const opened = world.gh.prDetails.revert(repo, 138);
  const mine = world.gh.findPr(repo, 138);
  await world.invoke("pr.create", undefined, { worktree: worktree.path });

  for (const [number, branch] of [[opened.number, `revert-138-${mine?.headRef ?? ""}`], [128, worktree.branch]] as const) {
    const row = (await read("pr.list", { relation: "authored" })).items.find((pr) => pr.number === number);
    expect(row).toMatchObject({ head: { branch }, state: "open" });
    expect((await read("pr.list", { repo, branch })).items).toContainEqual(row);
    expect((await read("pr.get", { repo, number }, ["pullRequest"])).pullRequest).toEqual(row);
  }
});

it("shows soon after a merge that the branch has landed, unless fetching is turned off", async () => {
  vi.useFakeTimers();
  try {
    for (const [interval, landed] of [["120", true], ["0", false]] as const) {
      const { world, read } = reads();
      world.settings.update({ "projects.fetch_interval_seconds": interval });
      const pr = world.gh.findPr(repo, 142);
      const project = [...world.projects.values()].find((p) => p.githubSlug === repo);
      const worktree = project?.worktrees.find((w) => !w.isMain);
      if (!pr || !project || !worktree) throw new Error("no fixture");
      worktree.branch = pr.headRef;
      worktree.baseMerged = false;
      world.setCheckoutStatus(worktree.path, () => ({ baseRef: "origin/main", baseAhead: 2, baseBehind: 0 }));
      const detail = world.gh.prDetails.get(repo, 142, false);
      detail.viewerCanUpdate = true;
      if (detail.pullRequest) detail.pullRequest.mergeStateStatus = MergeStateStatus.CLEAN;
      const base = async () => (await read("git.worktrees", { project: project.id })).worktrees.find((w) => w.path === worktree.path)?.status?.base;
      expect(await base()).toMatchObject({ behind: 0, landed: false });
      world.gh.prDetails.merge(repo, 142, PullRequestMergeMethod.SQUASH, false);
      await vi.advanceTimersByTimeAsync(500);
      expect(await base(), `fetched every ${interval} s`).toMatchObject({ behind: landed ? 1 : 0, landed });
    }
  } finally {
    vi.useRealTimers();
  }
});

it("makes no pull request on the default branch or on its base", async () => {
  const { world, read } = reads();
  const project = [...world.projects.values()].find((p) => p.githubSlug === repo);
  const main = project?.worktrees.find((w) => w.isMain);
  const feat = project?.worktrees.find((w) => !w.isMain && w.branch !== "");
  if (!main || !feat) throw new Error("no worktree");
  await expect(world.invoke("pr.create", undefined, { worktree: main.path })).rejects.toThrow("you are on main, the default branch: nothing was pushed. Make a branch");
  await expect(world.invoke("pr.create", undefined, { worktree: feat.path, base: feat.branch })).rejects.toThrow(`you are on ${feat.branch}, the base branch: nothing was pushed.`);
  expect((await read("pr.list", { relation: "authored" })).items.some((pr) => pr.number === 128)).toBe(false);
});
