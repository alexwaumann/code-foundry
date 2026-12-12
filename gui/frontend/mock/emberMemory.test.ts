// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { Code } from "@connectrpc/connect";
import { expect, it } from "vitest";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { type EmberMemoryEntry, EMBER_THREAD } from "./ember";
import { World } from "./world";

it("runs the private memory verbs through the mock registry and keeps app memory separate", async () => {
  const world = new World();
  world.ember.reset(true);
  const window = create(UiContextSchema, { activeView: "thread", activeThreadId: "s-other" });
  const run = async (name: string, args: Record<string, string> = {}, ctx = window) => {
    const res = await world.invoke(name, ctx, args, false, true);
    if (typeof res === "string") throw new Error("expected a JSON result");
    return JSON.parse(res.resultJson) as unknown;
  };
  const list = () => run("ember.memory.list");
  const app = await run("memory.show");
  expect(await list()).toEqual({ entries: [] });
  const added = await run("ember.memory.add", { kind: "project", text: "  Use\nBun ", project: "App", source: "The build guide" }) as EmberMemoryEntry;
  expect(added).toMatchObject({ kind: "project", text: "Use Bun", project: "App", source: "The build guide" });
  expect(added.id).toBeTruthy();
  expect(added.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  const edited = await run("ember.memory.edit", { id: added.id, kind: "working", text: "Use pnpm" });
  expect(edited).toEqual({ id: added.id, kind: "working", text: "Use pnpm", source: added.source, date: added.date });
  expect(await list()).toEqual({ entries: [edited] });
  expect(await run("ember.memory.forget", { id: added.id })).toEqual(edited);
  await expect(run("ember.memory.forget", { id: added.id })).rejects.toMatchObject({ code: Code.NotFound });
  await expect(run("ember.memory.add", { kind: "personal", text: "   " })).rejects.toThrow("a memory needs text");
  await expect(run("ember.memory.add", { kind: "other", text: "x" })).rejects.toThrow("kind");
  expect(await list()).toEqual({ entries: [] });
  await run("ember.remember", { fact: "Old note" });
  const { entries } = await list() as { entries: EmberMemoryEntry[] };
  expect(entries).toMatchObject([{ kind: "historical", text: "Old note", source: "MEMORY.md · Notes" }]);
  const corrected = await run("ember.memory.edit", { id: entries[0]?.id ?? "", kind: "personal", text: "New note" });
  expect(await list()).toEqual({ entries: [corrected] });
  await run("ember.remember", { fact: "OLD note!" });
  await run("ember.remember", { fact: "Use pnpm" });
  const restored = (await list() as { entries: EmberMemoryEntry[] }).entries;
  expect(restored).toMatchObject([corrected, { text: "OLD note!" }, { text: "Use pnpm" }]);
  expect(restored.every((e) => e.id.startsWith("m-"))).toBe(true);
  const quoted = await run("ember.memory.add", { kind: "personal", text: "Old color", source: "You asked for old color." }) as EmberMemoryEntry;
  expect(await run("ember.memory.edit", { id: quoted.id, text: "New color", kind: "personal" })).toMatchObject({ source: "Edited in Ember" });
  await run("ember.enable");
  const resident = create(UiContextSchema, { origin: CallOrigin.CLI, activeThreadId: EMBER_THREAD });
  expect(await run("ember.memory.add", { kind: "historical", text: "Done" }, resident)).toMatchObject({ source: "Saved by Ember" });
  for (const ctx of [{ origin: CallOrigin.PAGE, activeThreadId: EMBER_THREAD }, { origin: CallOrigin.PLUGIN }, { origin: CallOrigin.CLI, activeThreadId: "s-worker" }]) {
    await expect(run("ember.memory.list", {}, create(UiContextSchema, ctx))).rejects.toMatchObject({ code: Code.PermissionDenied });
  }
  expect(await run("memory.show")).toEqual(app);
});
