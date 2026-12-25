// @vitest-environment node
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { create } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { afterAll, beforeAll, expect, it } from "vitest";
import { ArtifactResourceQuerySchema, HoldArtifactRequestSchema } from "../src/gen/codefoundry/v1/page_pb";
import { PageCallFailureSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import type { FileInfo } from "../src/pagelib/operations";
import { artifactResource, holdArtifact } from "./artifactResources";
import { MockFiles } from "./files";
import { HOME } from "./filesystem";
import { PageLinks } from "./pageLinks";
import { World } from "./world";

const server = createServer((req, res) => { world.pageLinks?.serve(req, res, new URL(req.url ?? "/", "http://mock").pathname); });
const world = new World();
beforeAll(() => new Promise<void>(resolve => { server.listen(0, "127.0.0.1", resolve); }));
afterAll(() => { server.close(); });

it("gives an open page's read of file.stat an address that ends with it, as the daemon does", async () => {
  const disk = new MockFiles(() => undefined);
  world.files = disk;
  world.pageLinks = new PageLinks(disk, `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`);
  const bytes = new TextEncoder().encode("<!-- cf:artifact v1 -->");
  world.pages.world = { bytesAt: () => bytes, resolve: path => path, kindAt: () => "file", threadExists: () => false, shownBy: () => [] };
  const page = { path: HOME + "/shots.html", artifactId: "shots" };
  const { documentId } = world.pages.script(page.path, { artifact: "shots", trusted: "true" });
  const write = (text: string) => { disk.writeFile({ path: `${HOME}/notes/one two.png`, baseDir: "", contents: new TextEncoder().encode(text), modifiedAt: 0n, size: 0n, force: true, create: false }); };
  write("0123456789");
  const signal = new AbortController().signal;
  const read = async (path: string, viewId = "v") => JSON.parse(await artifactResource(world,
    create(ArtifactResourceQuerySchema, { ...page, documentId, resource: "file.stat", argsJson: JSON.stringify({ path }), viewId }), signal)) as FileInfo & { url: string; etag: string };
  const code = (path: string, viewId?: string) => read(path, viewId).then(() => "", (err: unknown) => (err as ConnectError).findDetails(PageCallFailureSchema)[0]?.code);

  expect((await read("~/notes/one two.png")).url).toBeUndefined();
  const view = holdArtifact(world, create(HoldArtifactRequestSchema, { ...page, documentId, viewId: "v" }), signal);
  await view.next();
  expect((await read("~/notes/one two.png", "other")).url).toBeUndefined();
  expect((await read("~/notes")).url).toBeUndefined();
  expect((await read("~/notes/none")).url).toBeUndefined();
  expect(await code("~/.ssh/id")).toBe("invalid");

  const first = await read("~/notes/one two.png");
  expect(first).toMatchObject({ mime: "image/png", size: 10 });
  expect(await read("~/notes/one two.png")).toEqual(first);
  const part = await fetch(first.url, { headers: { Range: "bytes=2-4" } });
  expect([part.status, await part.text(), part.headers.get("access-control-allow-origin"), part.headers.get("etag")]).toEqual([206, "234", "*", `"${first.etag}"`]);
  expect((await fetch(first.url, { method: "POST" })).status).toBe(405);
  expect((await fetch(first.url, { method: "OPTIONS" })).status).toBe(204);
  write("new");
  expect(await (await fetch(first.url)).text()).toBe("new");
  const next = await read("~/notes/one two.png");
  expect(next.url).not.toBe(first.url);
  expect(next.url.split("?")[0]).toBe(first.url.split("?")[0]);

  await view.return(undefined);
  const gone = await fetch(next.url);
  expect([gone.status, gone.headers.get("access-control-allow-origin")]).toEqual([404, null]);

  const held = holdArtifact(world, create(HoldArtifactRequestSchema, { ...page, documentId, viewId: "v" }), signal);
  await held.next();
  const { url } = await read("~/notes/one two.png");
  const ended = held.next();
  world.pages.script(page.path, { trusted: "false" });
  await expect(ended).rejects.toMatchObject({ code: Code.PermissionDenied });
  expect((await fetch(url)).status).toBe(404);
});
