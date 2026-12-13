// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { Code } from "@connectrpc/connect";
import { expect, it, vi } from "vitest";
import { ArtifactResourceQuerySchema } from "../src/gen/codefoundry/v1/page_pb";
import { artifactResource } from "./artifactResources";
import { HOME } from "./filesystem";
import { MockPages } from "./pages";
import type { World } from "./world";

it("uses the mock page's current group, checks after invocation and exposes only SDK fields", async () => {
  const pages = new MockPages();
  const bytes = new TextEncoder().encode("<!-- cf:artifact -->");
  pages.world = {
    bytesAt: () => bytes, resolve: path => path, kindAt: () => "file",
    threadExists: () => false, shownBy: () => [],
  };
  const path = HOME + "/dashboard.html";
  const artifactId = "dashboard";
  const { documentId } = pages.script(path, { artifact: artifactId });
  function decide(allow: string, deny: string) {
    const { revision } = pages.permissions({ path }, false);
    pages.permissions({ path, artifact: artifactId, revision, allow, deny }, true);
  }
  const invoke = vi.fn().mockResolvedValue({ resultJson: '{"projects":[{"id":"p","path":"/p","remotes":["private"]}]}' });
  const world = { pages, invoke } as unknown as World;
  const read = (resource: string, argsJson = "{}") => artifactResource(world,
    create(ArtifactResourceQuerySchema, { resource, argsJson, path, artifactId, documentId }), new AbortController().signal);
  decide("projects.read", "threads.read");
  await expect(read("thread.list")).rejects.toMatchObject({ code: Code.PermissionDenied });
  await expect(read("project.list", '{"all":true}')).rejects.toMatchObject({ code: Code.InvalidArgument });
  expect(invoke).not.toHaveBeenCalled();
  await expect(read("project.list")).resolves.toBe('{"projects":[{"id":"p","path":"/p"}]}');
  const late = read("project.list");
  decide("threads.read", "projects.read");
  await expect(late).rejects.toMatchObject({ code: Code.PermissionDenied });
  invoke.mockResolvedValue({ resultJson: '{"id":"s","name":"Example","claudeSessionId":"private"}' });
  await expect(read("thread.get")).rejects.toMatchObject({ code: Code.InvalidArgument });
  await expect(read("thread.get", '{"id":"s"}')).resolves.toBe('{"id":"s","name":"Example"}');
});
