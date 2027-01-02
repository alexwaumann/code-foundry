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
  const app = await run("memory.list");
  expect(await list()).toEqual({ items: [] });
  const added = await run("ember.memory.add", { kind: "project", text: "  Use\nBun ", project: "App", source: "The build guide" }) as EmberMemoryEntry;
  expect(added).toMatchObject({ kind: "project", text: "Use Bun", project: "App", source: "The build guide" });
  expect(added.id).toBeTruthy();
  expect(added.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  const edited = await run("ember.memory.edit", { id: added.id, kind: "working", text: "Use pnpm" });
  expect(edited).toEqual({ id: added.id, kind: "working", text: "Use pnpm", source: added.source, date: added.date });
  expect(await list()).toEqual({ items: [edited] });
  expect(await run("ember.memory.remove", { id: added.id })).toEqual(edited);
  await expect(run("ember.memory.remove", { id: added.id })).rejects.toMatchObject({ code: Code.NotFound });
  await expect(run("ember.memory.add", { kind: "personal", text: "   " })).rejects.toThrow("a memory needs text");
  await expect(run("ember.memory.add", { kind: "other", text: "x" })).rejects.toThrow("kind");
  expect(await list()).toEqual({ items: [] });
  const old = await run("ember.memory.add", { kind: "historical", text: "Old note" }) as EmberMemoryEntry;
  const corrected = await run("ember.memory.edit", { id: old.id, kind: "personal", text: "New note" });
  expect(await list()).toEqual({ items: [corrected] });
  const quoted = await run("ember.memory.add", { kind: "personal", text: "Old color", source: "You asked for old color." }) as EmberMemoryEntry;
  expect(await run("ember.memory.edit", { id: quoted.id, text: "New color", kind: "personal" })).toMatchObject({ source: "Edited in Ember" });
  await run("settings.set", { key: "ember.enabled", value: "true" });
  const resident = create(UiContextSchema, { origin: CallOrigin.CLI, activeThreadId: EMBER_THREAD });
  expect(await run("ember.memory.add", { kind: "historical", text: "Done" }, resident)).toMatchObject({ source: "Saved by Ember" });
  for (const ctx of [{ origin: CallOrigin.PAGE, activeThreadId: EMBER_THREAD }, { origin: CallOrigin.PLUGIN }, { origin: CallOrigin.CLI, activeThreadId: "s-worker" }]) {
    await expect(run("ember.memory.list", {}, create(UiContextSchema, ctx))).rejects.toThrow("ember.memory.list is Ember's own: only Ember and the user run it; send Ember a message instead");
  }
  expect(await run("memory.list")).toEqual(app);
});

it("takes a forget back with its undo, where it was, once", async () => {
  const world = new World();
  world.ember.reset(true);
  const window = create(UiContextSchema, { activeView: "thread", activeThreadId: "s-other" });
  const invoke = async (name: string, args: Record<string, string> = {}) => {
    const res = await world.invoke(name, window, args, false, true);
    if (typeof res === "string") throw new Error("expected a JSON result");
    return res;
  };
  for (const text of ["First", "Second", "Third"]) await invoke("ember.memory.add", { kind: "project", text });
  const before = JSON.parse((await invoke("ember.memory.list")).resultJson) as { items: EmberMemoryEntry[] };
  const forgot = await invoke("ember.memory.remove", { id: before.items[1]?.id ?? "" });
  const undo = JSON.parse(forgot.undoJson ?? "{}") as { undoId?: string; label?: string };
  expect(undo.label).toBe("Forgot a memory");
  const ran = JSON.parse((await invoke("undo.run", { undo: undo.undoId ?? "" })).resultJson) as { done: string[] };
  expect(ran.done).toEqual([before.items[1]?.id]);
  expect(JSON.parse((await invoke("ember.memory.list")).resultJson)).toEqual(before);
  await expect(invoke("undo.run", { undo: undo.undoId ?? "" })).rejects.toThrow("no undo");
});
