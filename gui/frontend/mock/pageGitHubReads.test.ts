// @vitest-environment node
import { ConnectError } from "@connectrpc/connect";
import { expect, it } from "vitest";
import { PageReadFailureSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import type { ReadTypes } from "../src/pagelib/operations";
import { pageResource, watchPageResource, type PageCaller } from "./pageResources";
import { World } from "./world";

const page: PageCaller = { path: "", view: "", check: () => {} };
const repo = "alexwaumann/code-foundry";

it("reads and watches a pull request, its checks and its repository", async () => {
  const world = new World();
  const stop = new AbortController();
  const read = async <N extends keyof ReadTypes>(resource: N, args: object = {}) =>
    JSON.parse(await pageResource(world, page, { resource, argsJson: JSON.stringify(args) }, stop.signal)) as ReadTypes[N][1];
  const failure = (resource: keyof ReadTypes, args: object) => read(resource, args).then(
    () => { throw new Error("it was read"); },
    (err: unknown) => ConnectError.from(err).findDetails(PageReadFailureSchema)[0]?.code);
  const watch = <N extends keyof ReadTypes>(resource: N, args: object, caller = page) => {
    const updates = watchPageResource(world, caller, { resource, argsJson: JSON.stringify(args) }, stop.signal);
    return async () => JSON.parse(((await updates.next()).value as { dataJson: string }).dataJson) as ReadTypes[N][1];
  };

  // A row of a list and the pull request by itself are the same record.
  const board = await read("pr.dashboard", { projects: true });
  expect(board).toMatchObject({ authoredTotal: board.authored.length, reviewedTotal: board.reviewed.length });
  const row = board.authored.find((pr) => pr.number === 142);
  const summary = watch("pr.summary", { repo: repo.toUpperCase(), number: 142 });
  expect(await summary()).toEqual(row);
  world.gh.mark(repo, 142, { title: "Renamed" });
  const renamed = await summary();
  expect(renamed.title).toBe("Renamed");
  expect(renamed.revision).toBeGreaterThan(row?.revision ?? 0);
  expect(renamed).toEqual((await read("pr.dashboard")).authored.find((pr) => pr.number === 142));
  // After a push the detail keeps the commit that it was read of until it is read again, and its
  // summary is the new one's at once.
  const head = "a".repeat(40);
  const { detail: before } = await read("pr.detail", { repo, number: 142 });
  expect(before?.summary).toEqual(renamed);
  expect(before?.commit).toMatchObject({ headSha: renamed.headSha, baseSha: renamed.baseSha, isHead: true, checks: renamed.checks, commitCount: before?.commit.commits.length });
  expect(world.gh.prDetails.markStale(repo, 142, -1, "", head)).toBe(true);
  const pushed = await summary();
  expect(pushed.headSha).toBe(head);
  expect(pushed.revision).toBeGreaterThan(renamed.revision);
  const { detail: behind } = await read("pr.detail", { repo, number: 142 });
  expect(behind?.summary).toEqual(pushed);
  expect(behind?.commit).toEqual({ ...before?.commit, isHead: false });
  // One that is on no list is asked for.
  expect(await read("pr.summary", { repo, number: 147 })).toMatchObject({ repoSlug: repo, number: 147 });
  expect(await failure("pr.summary", { repo, number: 99999 })).toBe("not-found");

  // A thread's checks go over to the pull request that is linked to it.
  const thread = [...world.threads.values()].find((t) => t.linkedPullRequests.length === 0 && !t.projectId);
  if (!thread) throw new Error("no thread without a project");
  world.linkPullRequestByHand(thread.id, `${repo}#145`);
  const checks = watch("pr.checks", {}, { ...page, thread: thread.id });
  expect(await checks()).toMatchObject({ repo, number: 145 });
  world.linkPullRequestByHand(thread.id, `${repo}#142`);
  expect(await checks()).toMatchObject({ repo, number: 142 });

  const activity = await read("repo.activity", { repo });
  expect(activity).toMatchObject({ repoSlug: repo, tracked: true, recentlyMergedTruncated: false });
  expect(activity.defaultBranch?.branch).toBe("main");
  expect(activity.recentlyMerged.map((pr) => pr.state)).toContain("PULL_REQUEST_STATE_MERGED");
  expect(await read("repo.activity", { repo: "cli/cli" })).toMatchObject({ tracked: false, recentlyMerged: [] });

  const found = await read("repo.get", { repo: "OCTO-ORG/legacy-api" });
  expect(found).toMatchObject({ owner: "octo-org", visibility: "REPOSITORY_VISIBILITY_INTERNAL", isArchived: true });
  expect((await read("repo.search", { query: "legacy" })).repositories).toEqual([found]);
  expect(await failure("repo.get", { repo: "octo-org/none" })).toBe("not-found");
  expect(await failure("repo.search", { query: " " })).toBe("invalid");
  stop.abort();
});
