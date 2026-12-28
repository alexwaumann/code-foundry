// @vitest-environment node
import { ConnectError } from "@connectrpc/connect";
import { expect, it } from "vitest";
import { PageCallFailureSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import type { ReadTypes } from "../src/pagelib/operations";
import { pageResource, watchPageResource, type PageCaller } from "./pageResources";
import { World } from "./world";

const page: PageCaller = { path: "", view: "", check: () => {} };
const repo = "alexwaumann/code-foundry";

it("reads and watches a pull request, its checks and its repository", async () => {
  const world = new World();
  const stop = new AbortController();
  const read = async <N extends keyof ReadTypes>(resource: N, args: object = {}, select?: string[]) =>
    JSON.parse(await pageResource(world, page, { resource, argsJson: JSON.stringify(args), ...(select && { select }) }, stop.signal)) as ReadTypes[N][1];
  const failure = (resource: keyof ReadTypes, args: object) => read(resource, args).then(
    () => { throw new Error("it was read"); },
    (err: unknown) => ConnectError.from(err).findDetails(PageCallFailureSchema)[0]?.code);
  const watch = <N extends keyof ReadTypes>(resource: N, args: object, caller = page, select?: string[]) => {
    const updates = watchPageResource(world, caller, { resource, argsJson: JSON.stringify(args), ...(select && { select }) }, stop.signal);
    return async () => JSON.parse(((await updates.next()).value as { dataJson: string }).dataJson) as ReadTypes[N][1];
  };
  const authored = async () => (await read("pr.list", { relation: "authored" })).items;

  // A row of a list and the pull request by itself are the same record.
  const board = await read("pr.list");
  expect(board.total).toBeGreaterThanOrEqual(board.items.length);
  const reviewed = await read("pr.list", { relation: "reviewed" });
  expect(reviewed.more).toBe(reviewed.total > reviewed.items.length);
  const row = (await authored()).find((pr) => pr.number === 142);
  expect(board.items).toContainEqual(row);
  const watched = watch("pr.get", { repo: repo.toUpperCase(), number: 142 }, page, ["pullRequest"]);
  const summary = async () => (await watched()).pullRequest;
  expect(await summary()).toEqual(row);
  world.gh.mark(repo, 142, { title: "Renamed" });
  const renamed = await summary();
  expect(renamed.title).toBe("Renamed");
  expect(renamed.revision).toBeGreaterThan(row?.revision ?? 0);
  expect(renamed).toEqual((await authored()).find((pr) => pr.number === 142));
  // After a push the detail keeps the commit that it was read of until it is read again, and its
  // pull request is the new one's at once.
  const head = "a".repeat(40);
  const before = await read("pr.get", { repo, number: 142 });
  expect(before.pullRequest).toEqual(renamed);
  const { state: _, ...counts } = renamed.checks ?? {};
  expect(before.commit).toMatchObject({ sha: renamed.head.sha, current: true, checks: counts, commits: { total: before.commit.commits.items.length } });
  expect(world.gh.prDetails.markStale(repo, 142, -1, "", head)).toBe(true);
  const pushed = await summary();
  expect(pushed.head.sha).toBe(head);
  expect(pushed.revision).toBeGreaterThan(renamed.revision);
  const behind = await read("pr.get", { repo, number: 142 });
  expect(behind.pullRequest).toEqual(pushed);
  expect(behind.commit).toEqual({ ...before.commit, current: false });
  // One that is on no list is asked for.
  expect((await read("pr.get", { repo, number: 147 }, ["pullRequest"])).pullRequest).toMatchObject({ repo, number: 147 });
  expect(await failure("pr.get", { repo, number: 99999 })).toBe("not-found");
  // Its reviews and requests are the first few of what GitHub counts, and a closed one has no count.
  const many = (await read("pr.list", { relation: "project", state: "open" })).items.find((pr) => pr.number === 148);
  expect(many?.review.requested).toEqual({ items: [{ kind: "user", login: "teammate-lee" }, { kind: "user", login: "someone" }], more: true, total: 12 });
  expect(many?.review.latest).toEqual({ items: [], more: false, total: 0 });
  const merged = (await read("pr.list", { relation: "merged" })).items[0];
  expect(merged?.state).toBe("merged");
  expect(merged?.review).toMatchObject({ requested: { items: [], more: false }, latest: { items: [], more: false } });
  expect(merged?.review.requested).not.toHaveProperty("total");

  // A thread's checks go over to the pull request that is linked to it.
  const thread = [...world.threads.values()].find((t) => t.linkedPullRequests.length === 0 && !t.projectId);
  if (!thread) throw new Error("no thread without a project");
  world.linkPullRequestByHand(thread.id, `${repo}#145`);
  const checks = watch("pr.get", {}, { ...page, thread: thread.id }, ["pullRequest.repo", "pullRequest.number", "commit.checks"]);
  expect((await checks()).pullRequest).toEqual({ repo, number: 145 });
  world.linkPullRequestByHand(thread.id, `${repo}#142`);
  expect((await checks()).pullRequest).toEqual({ repo, number: 142 });

  // A project's activity is that of its repository, which the polls find.
  const project = [...world.projects.values()].find((p) => p.githubSlug === repo);
  if (!project) throw new Error("no project on GitHub");
  const activity = (await read("project.list", { project: project.id })).items[0]?.activity;
  expect(activity).toMatchObject({ repo, tracked: true, recentlyMerged: { more: false } });
  expect(activity?.defaultBranch?.branch).toBe("main");
  expect(activity?.recentlyMerged.items.map((pr) => pr.state)).toContain("merged");
  const local = [...world.projects.values()].find((p) => !p.githubSlug);
  if (local) expect((await read("project.list", { project: local.id })).items[0]).not.toHaveProperty("activity");

  const found = await read("repo.get", { repo: "OCTO-ORG/legacy-api" });
  expect(found).toMatchObject({ owner: "octo-org", visibility: "internal", archived: true });
  expect(await read("repo.search", { query: "legacy" })).toEqual({ items: [found], more: false, total: 1 });
  expect(await failure("repo.get", { repo: "octo-org/none" })).toBe("not-found");
  expect(await failure("repo.search", { query: " " })).toBe("invalid");
  stop.abort();
});

// As the daemon (internal/pageop/pr_get.go): the copy is still current, so only the answer to the
// read that asked GitHub says that it failed. Its watches and later reads have the copy as before.
it("answers a refresh whose fetch failed with the copy and why, and tells no one else", async () => {
  const world = new World();
  const stop = new AbortController();
  const read = async (args: object, select?: string[]) =>
    JSON.parse(await pageResource(world, page, { resource: "pr.get", argsJson: JSON.stringify(args), ...(select && { select }) }, stop.signal)) as ReadTypes["pr.get"][1];
  const updates = watchPageResource(world, page, { resource: "pr.get", argsJson: JSON.stringify({ repo, number: 145 }), select: ["fetchedAt", "error"] }, stop.signal);
  // The watch's next value, or undefined when none comes.
  const next = async () => {
    const value = await Promise.race([updates.next(), new Promise<undefined>((resolve) => { setTimeout(resolve, 300); })]);
    return value && JSON.parse((value.value as { dataJson: string }).dataJson) as ReadTypes["pr.get"][1];
  };
  const first = await next();
  expect(Object.keys(first ?? {})).toEqual(["fetchedAt"]);

  for (const select of [["fetchedAt", "error"], undefined]) {
    world.gh.prDetails.failNext.add("pr.get");
    const failed = await read({ repo, number: 145, fresh: true }, select);
    expect(failed).toMatchObject({ fetchedAt: first?.fetchedAt, error: "github graphql: 502 Bad Gateway" });
  }
  expect(await next()).toBeUndefined();
  expect((await read({ repo, number: 145 })).error).toBeUndefined();

  const landed = await read({ repo, number: 145, fresh: true }, ["fetchedAt", "error"]);
  expect(Object.keys(landed)).toEqual(["fetchedAt"]);
  stop.abort();
});
