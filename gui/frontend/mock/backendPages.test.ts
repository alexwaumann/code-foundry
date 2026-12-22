// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { expect, it } from "vitest";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { World } from "./world";

// internal/api/plugin_inspect_test.go's rules, for a plugin with a backend.
it("gives the page of a plugin with a backend the app's operations", async () => {
  const world = new World();
  const thread = [...world.threads.values()].find(t => !t.archivedAt)?.id ?? "";
  const run = async (verb: string, args: Record<string, string>) => {
    const out = await world.invoke(verb, create(UiContextSchema, { origin: CallOrigin.CLI }), { name: "hello", surface: "demo", thread, ...args });
    return JSON.parse(typeof out === "string" ? out : out.message) as Record<string, unknown>;
  };
  const shown = await run("plugin.surface", { model: "true" });
  const names = (list: unknown) => (list as { name: string }[]).map(o => o.name);
  const { kind, reads, commands, requests } = shown.model as Record<string, unknown>;
  expect({ kind, requests }).toEqual({ kind: "packaged", requests: [{ name: "ask-assistant" }] });
  expect(names(reads)).toContain("thread.get");
  expect(names(commands)).toContain("thread.pin");
  expect(await run("plugin.surface", { read: "thread.get", select: "id" })).toMatchObject({ read: "thread.get", data: { id: thread } });

  // Another model is the same page.
  const { instance = "", version = 0 } = shown as { instance?: string; version?: number };
  const page = { instance, binding: "page:" + instance, version: BigInt(version) };
  await world.plugins.act({ instance, action: "click", version: page.version } as Parameters<typeof world.plugins.act>[0]);
  expect(world.plugins.pageCaller(page, "thread.get")).toMatchObject({ thread });
  expect(() => world.plugins.pageCaller({ ...page, version: page.version + 5n }, "thread.get")).toThrow("the page changed");
});
