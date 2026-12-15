// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { Code } from "@connectrpc/connect";
import { expect, it, vi } from "vitest";
import { ArtifactResourceQuerySchema } from "../src/gen/codefoundry/v1/page_pb";
import type { ProjectWorktrees } from "../src/pagelib/operations";
import { artifactResource, watchArtifactResource } from "./artifactResources";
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
