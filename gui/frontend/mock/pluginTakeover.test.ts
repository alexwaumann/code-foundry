// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { expect, it } from "vitest";
import { UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { ConfirmNeeded, World } from "./world";

const ctx = create(UiContextSchema, {});

// internal/command/plugin_takeover_test.go's rules, which the mock's plugin.install has too, of a registry's plugin and of a folder.
it("a name another source's plugin left its data behind under is asked about, and --force takes it", async () => {
  const world = new World();
  const run = async (name: string, args: Record<string, string>) => world.invoke(name, ctx, args, true, true);
  const ref = "someone/code-foundry-plugin-test-watcher";
  await run("plugin.uninstall", { plugin: "test-watcher" });

  const question: unknown = await run("plugin.install", { ref }).catch((e: unknown) => e);
  if (!(question instanceof ConfirmNeeded)) throw new Error(`not asked: ${String(question)}`);
  expect(question).toMatchObject({ title: "Replace Plugin", confirmLabel: "Replace plugin", args: { force: "true" } });
  expect(question.message).toBe("Replace test-watcher?");
  expect(question.detail).toMatch(/^The one you have came from .+\. The new one is from .+\.\n\nThis deletes what the one you have keeps: the consent you gave it\. This cannot be undone\.$/);
  expect(world.plugins.pluginMsg("test-watcher")).toBeUndefined();

  await run("plugin.install", { ref, ...question.args });
  expect(world.plugins.pluginMsg("test-watcher")).toMatchObject({ enabled: false, needsConsent: true, install: { source: ref } });
});
