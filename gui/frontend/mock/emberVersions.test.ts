// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { Code, createClient, createRouterTransport } from "@connectrpc/connect";
import { expect, it } from "vitest";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { EmberService, EmberTaskState } from "../src/gen/codefoundry/v1/ember_pb";
import { EMBER_THREAD } from "./ember";
import { emberService } from "./emberVersions";
import { MockFiles, type ChangedFile } from "./files";
import { HOME } from "./filesystem";
import { World } from "./world";

const id = "t-1a2b3c4d";
const root = HOME + "/src/code-foundry";
const path = "docs/release-notes/preview.png";

function fixture() {
  const world = new World();
  const rows = new Map<string, ChangedFile>();
  const disk = new MockFiles(() => ({ projectId: "repo-cf", baseRef: "origin/main", files: [...rows.values()] }));
  disk.checkouts = () => [root];
  disk.onWorktreeChange = (_, name, _before, row) => {
    if (row) rows.set(name, row);
    else rows.delete(name);
  };
  world.files = disk;
  world.settings.update({ "ember.enabled": "true" });
  const client = createClient(EmberService, createRouterTransport((router) => router.service(EmberService, emberService(world))));
  const user = create(UiContextSchema, { activeView: "thread", activeThreadId: EMBER_THREAD });
  const invoke = async (verb: string, args: Record<string, string>, ctx = user) => world.invoke("ember.task." + verb, ctx, args, false, true);
  // What the window reads by name (ember.task.versions, ember.task.version).
  const versions = async (taskId: string) => (await world.operationResult("ember.task.versions", { id: taskId })) as { items: { version: number; updatedAt?: string; outcome?: string }[] };
  const files = async (taskId: string, version: number) => (await world.operationResult("ember.task.version", { id: taskId, version })) as { items: { path: string }[] };
  return { client, world, disk, invoke, versions, files };
}

it("serves two saved document and image revisions after the worker and live files change", async () => {
  const { client, world, disk, versions, files } = fixture();
  world.emberVersions.seed();
  const taskId = id;
  const { items } = await versions(taskId);
  expect(items.map((v) => v.version)).toEqual([2, 1]);
  expect(Date.parse(items[0]?.updatedAt ?? "")).toBe(world.ember.task(id)?.updatedAt.getTime());
  expect(Date.parse(items[1]?.updatedAt ?? "")).toBeLessThan(Date.parse(items[0]?.updatedAt ?? ""));
  world.threads.delete("s-ember-notes");
  disk.reset();
  const image = async (version: number) => (await client.getVersionFile({ taskId, version, path })).sides;
  const [first, second] = await Promise.all([image(1), image(2)]);
  expect(first?.new?.binary).toBe(true);
  expect(first?.old?.contents).toEqual(second?.old?.contents);
  expect(first?.new?.contents).not.toEqual(second?.new?.contents);
  const notes = "docs/release-notes/0.20.md";
  expect((await files(taskId, 2)).items.map((f) => f.path)).toEqual([notes, path]);
  const text = async (version: number) => new TextDecoder().decode((await client.getVersionFile({ taskId, version, path: notes })).sides?.new?.contents);
  expect(await text(1)).not.toContain("#241");
  expect(await text(2)).toContain("#241");
  await expect(client.getVersionFile({ taskId, version: 1, path: "../other.png" })).rejects.toMatchObject({ code: Code.NotFound });
  world.reset();
  expect((await versions(taskId)).items).toEqual([]);
});

it("keeps late fixtures live only, then saves explicit completions and refuses stale receipts", async () => {
  const { invoke, disk, versions } = fixture();
  await invoke("done", { id, outcome: "Legacy" });
  disk.seedComparison(root + "/notes.md", Buffer.from("draft"), Buffer.from("ready"));
  expect((await versions(id)).items).toEqual([]);
  await invoke("done", { id, outcome: "One" });
  const [v] = (await versions(id)).items;
  expect(v).toMatchObject({ version: 1, outcome: "One" });
  const receipt = id + "@" + String(Date.parse(v?.updatedAt ?? ""));
  await invoke("edit", { receipt });
  disk.seedComparison(root + "/notes.md", Buffer.from("draft"), Buffer.from("revised"));
  await invoke("done", { id, outcome: "Two" });
  await expect(invoke("edit", { receipt })).rejects.toMatchObject({ code: Code.FailedPrecondition });
  for (const ctx of [{ origin: CallOrigin.PAGE }, { origin: CallOrigin.PLUGIN }, { origin: CallOrigin.CLI, activeThreadId: "s-worker" }]) {
    await expect(invoke("versions", { id }, create(UiContextSchema, ctx))).rejects.toThrow("is Ember's own");
  }
  expect((await versions(id)).items.map((item) => item.outcome)).toEqual(["Two", "One"]);
});

// The daemon's picture.go: the board names the current result's picture with its size, read from
// the saved file's header, and none once the task no longer has that result.
it("names the saved picture of the current result on the board", () => {
  const { world } = fixture();
  world.emberVersions.seed();
  const card = () => world.ember.board().tasks?.find((t) => t.id === id);
  expect(card()?.picture).toEqual({ version: 2, path, width: 480, height: 264 });
  world.ember.updateTask(id, { state: EmberTaskState.DOING });
  expect(card()?.picture).toBeUndefined();
});
