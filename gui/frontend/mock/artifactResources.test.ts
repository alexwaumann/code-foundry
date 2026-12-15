// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { Code, type ConnectError } from "@connectrpc/connect";
import { expect, it, vi } from "vitest";
import { ArtifactResourceQuerySchema } from "../src/gen/codefoundry/v1/page_pb";
import { PageReadFailureSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import type { CheckoutChanges, CommitDetails, GitComparison, GitFileVersion, GitHistory, ProjectRefs, ProjectWorktrees } from "../src/pagelib/operations";
import { artifactResource, watchArtifactResource } from "./artifactResources";
import { MockFiles } from "./files";
import { HOME } from "./filesystem";
import { MockPages } from "./pages";
import { World } from "./world";

it("checks the mock page's trust before and after invocation and exposes only SDK fields", async () => {
  const pages = new MockPages();
  const bytes = new TextEncoder().encode("<!-- cf:artifact -->");
  pages.world = {
    bytesAt: () => bytes, resolve: path => path, kindAt: () => "file",
    threadExists: () => false, shownBy: () => [],
  };
  const path = HOME + "/dashboard.html";
  const artifactId = "dashboard";
  let { documentId } = pages.script(path, { artifact: artifactId });
  // Trusting again is another document: the one refused does not come back.
  const decide = (trusted: boolean) => { ({ documentId } = pages.script(path, { trusted: String(trusted) })); };
  const invoke = vi.fn().mockResolvedValue({ resultJson: '{"projects":[{"id":"p","path":"/p","remotes":["private"]}]}' });
  const world = { pages, invoke } as unknown as World;
  const read = (resource: string, argsJson = "{}") => artifactResource(world,
    create(ArtifactResourceQuerySchema, { resource, argsJson, path, artifactId, documentId }), new AbortController().signal);
  decide(false);
  await expect(read("thread.list")).rejects.toMatchObject({ code: Code.PermissionDenied });
  decide(true);
  await expect(read("project.list", '{"all":true}')).rejects.toMatchObject({ code: Code.InvalidArgument });
  expect(invoke).not.toHaveBeenCalled();
  await expect(read("project.list")).resolves.toBe('{"projects":[{"id":"p","path":"/p"}]}');
  const late = read("project.list");
  decide(false);
  await expect(late).rejects.toMatchObject({ code: Code.PermissionDenied });
  decide(true);
  invoke.mockResolvedValue({ resultJson: '{"id":"s","name":"Example","claudeSessionId":"private"}' });
  await expect(read("thread.get")).rejects.toMatchObject({ code: Code.InvalidArgument });
  await expect(read("thread.get", '{"id":"s"}')).resolves.toBe('{"id":"s","name":"Example"}');
});

it("gives a page a project's checkouts and follows them as the daemon does", async () => {
  const world = new World();
  const { pages } = world;
  const bytes = new TextEncoder().encode("<!-- cf:artifact -->");
  pages.world = {
    bytesAt: () => bytes, resolve: path => path, kindAt: () => "file",
    threadExists: () => false, shownBy: () => [],
  };
  const path = HOME + "/worktrees.html";
  const { documentId } = pages.script(path, { artifact: "worktrees", trusted: "true" });
  const project = [...world.projects.values()].find(p => p.git !== false && p.worktrees.length > 1);
  if (!project) throw new Error("no project with worktrees");
  const stop = new AbortController();
  const query = (args: object) => create(ArtifactResourceQuerySchema, {
    resource: "git.worktrees", argsJson: JSON.stringify(args), path, artifactId: "worktrees", documentId });
  const read = async (args: object) => JSON.parse(await artifactResource(world, query(args), stop.signal)) as ProjectWorktrees;

  await expect(read({ projectId: "nowhere" })).rejects.toMatchObject({ rawMessage: 'failed precondition: no project with the id "nowhere"' });
  await expect(read({})).rejects.toMatchObject({ code: Code.InvalidArgument });
  const first = await read({ projectId: project.id });
  expect(first).toMatchObject({ state: "current", defaultBranch: project.defaultBranch, remotes: project.remotes });
  expect(first.worktrees).toHaveLength(project.worktrees.length);
  expect(first.worktrees[0]).toMatchObject({ path: project.path, main: true, state: "current" });

  const updates = watchArtifactResource(world, query({ projectId: project.id }), stop.signal);
  const next = async () => (await updates.next()).value as { dataJson?: string; error?: string; code?: string };
  expect(JSON.parse((await next()).dataJson ?? "")).toEqual(first);
  const linked = first.worktrees[1]?.path ?? "";
  world.checkout(linked, "");
  world.setDirty(linked, 7);
  const changed = JSON.parse((await next()).dataJson ?? "") as ProjectWorktrees;
  expect(changed.worktrees[1]).not.toHaveProperty("branch");
  expect(changed.worktrees[1]?.status).toMatchObject({ modified: 7 });
  expect(changed.worktrees[1]?.status).not.toHaveProperty("upstream");
  // A project that cannot be read is an update with its code, and the watch goes on.
  project.error = "project directory: gone";
  world.projectEvents.publish({ event: { case: "projectUpdated", value: world.projectMsg(project) } });
  expect(await next()).toEqual({ error: "failed precondition: cannot read the project's checkouts: project directory: gone", code: "unavailable" });
  project.error = "";
  project.git = false;
  world.projectEvents.publish({ event: { case: "projectUpdated", value: world.projectMsg(project) } });
  expect(JSON.parse((await next()).dataJson ?? "")).toEqual({ state: "not-git", remotes: [], worktrees: [] });
  stop.abort();
});

it("compares a checkout for a page and refuses what changed since", async () => {
  const world = new World();
  const { pages } = world;
  const bytes = new TextEncoder().encode("<!-- cf:artifact -->");
  pages.world = {
    bytesAt: () => bytes, resolve: path => path, kindAt: () => "file",
    threadExists: () => false, shownBy: () => [],
  };
  const path = HOME + "/diff.html";
  const { documentId } = pages.script(path, { artifact: "diff", trusted: "true" });
  const worktree = `${HOME}/src/code-foundry`;
  const project = [...world.projects.values()].find(p => p.path === worktree);
  if (!project) throw new Error("no project");
  const rows = [
    { path: "README.md", status: "M", added: 3, deleted: 1, uncommitted: true },
    { path: "src/app.ts", oldPath: "src/main.ts", status: "R" },
    { path: "aaa.txt", status: "?", added: 1, uncommitted: true },
  ];
  const files = world.files = new MockFiles(at => at === worktree ? { projectId: project.id, baseRef: "origin/main", files: rows } : undefined);
  files.checkouts = () => [worktree];
  files.onFileTouched = at => { world.checkoutReads.publish(at); };
  const stop = new AbortController();
  const query = (resource: string, args: object) => create(ArtifactResourceQuerySchema, {
    resource, argsJson: JSON.stringify({ projectId: project.id, worktree, ...args }), path, artifactId: "diff", documentId });
  const read = async <T>(resource: string, args: object = {}) => JSON.parse(await artifactResource(world, query(resource, args), stop.signal)) as T;
  const failure = (resource: string, args: object) => read(resource, args).then(() => "", (err: unknown) => {
    const e = err as ConnectError;
    return `${e.findDetails(PageReadFailureSchema)[0]?.code ?? ""}: ${e.rawMessage}`;
  });

  const all = await read<GitComparison>("git.compare");
  expect(all.files.map(f => [f.path, f.status])).toEqual([["README.md", "modified"], ["src/app.ts", "renamed"], ["aaa.txt", "untracked"]]);
  expect(all).toMatchObject({ base: { kind: "merge-base", ref: "origin/main" }, head: { kind: "working-tree" }, totals: { files: 3, added: 4, deleted: 1 }, unmatchedPaths: [] });
  expect(all.base.commit).toMatch(/^[0-9a-f]{40}$/);
  for (const f of all.files) {
    const sides = [{ source: { kind: "merge-base" }, path: f.oldPath ?? f.path, revision: f.baseRevision }, { source: { kind: "working-tree" }, path: f.path, revision: f.headRevision }];
    for (const side of sides) expect(await read("git.file", side)).toMatchObject({ exists: side.revision !== "none", revision: side.revision });
  }
  expect((await read<GitComparison>("git.compare", { head: { kind: "ref", ref: "HEAD" }, paths: ["src", "nope"] }))).toMatchObject({ files: [{ path: "src/app.ts" }], unmatchedPaths: ["nope"] });

  const readme = all.files[0];
  const updates = watchArtifactResource(world, query("git.changes", {}), stop.signal);
  const next = async () => JSON.parse(((await updates.next()).value as { dataJson: string }).dataJson) as CheckoutChanges;
  const first = await next();
  files.write(`${worktree}/README.md`, "# Other\n");
  expect((await next()).revision).not.toBe(first.revision);
  const now = { source: { kind: "working-tree" }, path: "README.md" };
  expect(await failure("git.file", { ...now, revision: readme?.headRevision })).toBe("changed: failed precondition: README.md has changed since the comparison");
  expect((await read<GitFileVersion>("git.file", now)).text).toBe("# Other\n");

  files.extraCompareFiles = 2500;
  const long = await read<GitComparison>("git.compare");
  expect(long.files).toHaveLength(2000);
  expect((await read<GitComparison>("git.compare", { after: long.next })).files).toHaveLength(503);
  files.extraCompareFiles = 2400;
  expect(await failure("git.compare", { after: long.next })).toBe("changed: failed precondition: the comparison has changed since its first page");

  for (const [args, want] of [
    [{ base: { kind: "ref" } }, 'invalid: invalid argument: a side of the kind "ref" needs a ref'],
    [{ base: { kind: "ref", ref: "-x" } }, 'invalid: failed precondition: ref "-x" cannot start with -'],
    [{ base: { kind: "ref", ref: "gone/x" } }, "not-found: failed precondition: gone/x does not name a commit in this checkout"],
    [{ base: { kind: "staged" } }, "invalid: invalid artifact resource"],
    [{ base: { kind: "index", more: 1 } }, "invalid: invalid artifact resource"],
    [{ paths: [1] }, "invalid: invalid artifact resource"],
    [{ worktree: "/nowhere" }, 'not-found: failed precondition: the project has no checkout at "/nowhere"'],
  ] as const) expect(await failure("git.compare", args)).toBe(want);

  files.extraCompareCommits = 600;
  const log = await read<GitHistory>("git.log");
  expect(log).toMatchObject({ base: { kind: "merge-base", ref: "origin/main" }, head: { kind: "working-tree" }, total: 600 });
  expect(log.head.commit).toBe((await read<GitComparison>("git.compare", { head: { kind: "ref", ref: "HEAD" } })).head.commit);
  expect(log.commits).toHaveLength(500);
  expect(log.commits[0]?.parents).toEqual([log.commits[1]?.commit]);
  const older = await read<GitHistory>("git.log", { after: log.next });
  expect(older.commits).toHaveLength(100);
  expect(older).not.toHaveProperty("next");
  expect(older.commits.at(-1)?.parents).toEqual([]);
  expect(await read<GitHistory>("git.log", { base: { kind: "index" } })).toMatchObject({ commits: [], total: 0 });
  const newest = await read<CommitDetails>("git.commit", { commit: log.commits[0]?.commit });
  expect(newest).toMatchObject({ ...log.commits[0], authoredAt: expect.any(String) as string, body: "Why it changed, in a few words.\n\nA second paragraph." });
  files.extraCompareCommits = 601;
  expect(await failure("git.log", { after: log.next })).toBe("changed: failed precondition: a side is at another commit since the first page");
  expect(await failure("git.log", { head: { kind: "ref", ref: "gone/x" } })).toBe("not-found: failed precondition: gone/x does not name a commit in this checkout");
  expect(await failure("git.commit", { commit: "HEAD" })).toBe('invalid: failed precondition: "HEAD" is not a full sha');
  expect(await failure("git.commit", { commit: "0".repeat(40) })).toBe("not-found: failed precondition: this commit is not in this checkout");

  const { refs, ...rest } = JSON.parse(await artifactResource(world, create(ArtifactResourceQuerySchema, {
    resource: "git.refs", argsJson: JSON.stringify({ projectId: project.id }), path, artifactId: "diff", documentId }), stop.signal)) as ProjectRefs;
  expect(rest).toEqual({ defaultBranch: "main", defaultRef: "main", total: refs.length });
  expect(refs.map(r => r.name)).toEqual(world.listRefs(project.id).refs);
  expect(refs.find(r => r.name === "origin/main")).toEqual({ name: "origin/main", remote: true });
  stop.abort();
});
