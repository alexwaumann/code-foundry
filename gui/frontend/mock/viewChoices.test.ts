// @vitest-environment node
import { beforeEach, expect, it } from "vitest";
import { MockFiles } from "./files";
import { World } from "./world";

// internal/store/plugin/turned_off_test.go and settings/views_test.go: the user turning a plugin
// off or removing it puts the views chosen for it back on the built-in; a restart keeps them.
let world: World;
beforeEach(() => {
  world = new World();
  world.files = new MockFiles(() => undefined);
  world.settings.update({ "plugins.file_view": "plugin.hello.file", "plugins.diff_view": "plugin.hello.diff", "plugins.projects_view": "plugin.hello-two.projects" });
});

const views = () => ["plugins.file_view", "plugins.diff_view", "plugins.projects_view"].map((k) => world.settings.value(k));

it.each([
  ["turned off", { name: "plugin.enable", args: { plugin: "hello", enabled: "false" } }],
  ["uninstalled", { name: "plugin.uninstall", args: { plugin: "hello" } }],
])("puts the views of a plugin the user %s back on the built-in, and only its", async (_, { name, args }) => {
  await world.invoke(name, undefined, args, true);
  expect(views()).toEqual(["", "", "plugin.hello-two.projects"]);
});

it("keeps them over a restart of the plugin", async () => {
  await world.invoke("plugin.restart", undefined, { plugin: "hello" }, true);
  expect(views()).toEqual(["plugin.hello.file", "plugin.hello.diff", "plugin.hello-two.projects"]);
});

it("says in the plugin's log which views are back on the built-in", async () => {
  await world.invoke("plugin.enable", undefined, { plugin: "hello", enabled: "false" }, true);
  expect(world.plugins.logs("hello").lines.map((l) => l.text)).toContain("back on the built-in: File viewer, Diff viewer");
});
