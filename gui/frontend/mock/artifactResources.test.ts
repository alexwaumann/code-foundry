// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { Code } from "@connectrpc/connect";
import { expect, it, vi } from "vitest";
import { ArtifactResourceQuerySchema } from "../src/gen/codefoundry/v1/page_pb";
import { artifactResource } from "./artifactResources";
import { HOME } from "./filesystem";
import { MockPages } from "./pages";
import type { World } from "./world";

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
