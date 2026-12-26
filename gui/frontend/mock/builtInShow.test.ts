// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { afterEach, expect, it } from "vitest";
import { PluginSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import { mockBuiltIns } from "./pluginStore";
import { World } from "./world";

// internal/store/plugin's TestBuiltInSurfaceHasNoShowCommand and internal/api's
// TestBuiltInSurfaceShowsNoCommand: a view's built-in surface has no show command, since the app's
// command for the view opens it, and the package's other surfaces keep theirs. The mock does not
// check the map as builtin.go does, so hello's pull request surface stands in for a built-in here,
// in place of the real one (pull-requests' detail), which each test puts back.
const real = { ...mockBuiltIns };
afterEach(() => {
  Object.assign(mockBuiltIns, real);
});

it("leaves out the show command of a view's built-in surface, and keeps the package's others", () => {
  const shows = (world: World) => world.plugins.commands().map((c) => c.cmd.name).filter((n) => n.startsWith("plugin.hello.show."));
  const surfaces = (world: World) => Object.fromEntries(create(PluginSchema, world.plugins.pluginMsg("hello")).surfaces.map((s) => [s.id, s.showCommand]));

  expect(shows(new World())).toContain("plugin.hello.show.checks");
  mockBuiltIns.pr = { package: "hello", surface: "checks" };
  const world = new World();
  expect(shows(world)).not.toContain("plugin.hello.show.checks");
  expect(shows(world)).toContain("plugin.hello.show.demo");
  expect(surfaces(world)).toMatchObject({ checks: "", demo: "plugin.hello.show.demo" });
});

it("refuses plugin.open for a view's built-in surface, naming the command that opens the view", () => {
  mockBuiltIns.pr = { package: "hello", surface: "checks" };
  const world = new World();
  expect(() => world.plugins.openPluginTab(undefined, { plugin: "hello", view: "checks" })).toThrow(
    "hello.checks is the app's own pull request details, with no tab of its own: pr.open opens it",
  );
});
