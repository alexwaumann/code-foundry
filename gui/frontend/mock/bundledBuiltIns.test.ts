// @vitest-environment node
import { readFileSync } from "node:fs";
import { create } from "@bufbuild/protobuf";
import { afterEach, expect, it } from "vitest";
import { PluginSchema, PluginState, SurfaceRefSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import { builtInsOff, builtInsOn, mockBuiltIns, resetBuiltIns } from "./pluginStore";
import { World } from "./world";

// internal/store/plugin's bundled.go includeBuiltIn: the package of a built-in view comes with the
// app, is on from the start and asks nothing. The mock reads it from plugins/bundled as built.
afterEach(() => {
  resetBuiltIns();
});

it("has a built-in's bundled package from the start: on, running, asking nothing, installed with the app", () => {
  const p = create(PluginSchema, new World().plugins.pluginMsg("diff-viewer"));
  expect(p).toMatchObject({ enabled: true, state: PluginState.RUNNING, builtIn: true, needsConsent: false, consentText: "", dir: "", version: "0.4.0" });
  expect(p.install).toMatchObject({ kind: "bundled", source: "Code Foundry", version: "0.4.0", sha256: "" });
  expect(p.install?.installedAt).toBeUndefined();
  expect(p.consentedAt).toBeUndefined();
  expect(p.surfaces.map((s) => [s.id, s.builtInFor])).toEqual([["diff", "diff"]]);
});

it("has no bundled package of a view whose built-in is off (/__mock/built-ins?off=)", () => {
  builtInsOff(["file"]);
  expect(new World().plugins.pluginMsg("file-viewer")).toBeUndefined();
});

it("serves the built-in's page from its folder in plugins/bundled", async () => {
  const world = new World();
  const worktree = [...world.projects.values()].flatMap((p) => p.worktrees)[0]?.path ?? "";
  const ref = create(SurfaceRefSchema, { plugin: "diff-viewer", surface: "diff", target: `worktree:${worktree}` });
  const { view } = await world.plugins.getSurface({ ref, waitMs: 2000, settleMs: 0 });
  const files = view?.frontend?.files ?? {};
  const index = new URL("../../../plugins/bundled/diff-viewer/ui/index.html", import.meta.url);
  expect(view?.frontend?.entry).toBe("ui/index.html");
  expect(new TextDecoder().decode(files["ui/index.html"]?.data)).toBe(readFileSync(index, "utf8"));
  expect(Object.keys(files).every((path) => path.startsWith("ui/"))).toBe(true);
});

it("leaves a seeded plugin that a test names as a built-in as it is", () => {
  mockBuiltIns.diff = { package: "hello", surface: "checks" };
  const world = new World();
  expect(world.plugins.pluginMsg("hello")?.install?.kind).toBe("path");
});

it("turns on a coming built-in after the reset, its package then listed as the seed lists the app's", () => {
  const world = new World();
  expect(world.plugins.pluginMsg("projects")).toBeUndefined();
  builtInsOn(["projects"]);
  world.plugins.builtInsChanged();
  expect(world.plugins.builtInKind("projects")).toBe("plugin.projects.page");
  expect(world.plugins.pluginMsg("projects")).toMatchObject({ enabled: true, state: PluginState.RUNNING, builtIn: true, needsConsent: false });
  resetBuiltIns();
  world.plugins.reset();
  expect(world.plugins.pluginMsg("projects")).toBeUndefined();
});

it("refuses a kind it does not know, on or off, and changes nothing", () => {
  const before = structuredClone(mockBuiltIns);
  expect(() => { builtInsOn(["project"]); }).toThrow("no coming built-in for project");
  // The app's own built-ins are already on.
  expect(() => { builtInsOn(["prs"]); }).toThrow("no coming built-in for prs");
  expect(() => { builtInsOff(["file", "prz"]); }).toThrow("no original for prz");
  // The pull request and diff views' originals are gone: there is nothing to draw instead of their built-in.
  expect(() => { builtInsOff(["pr"]); }).toThrow("no original for pr");
  expect(() => { builtInsOff(["diff"]); }).toThrow("no original for diff");
  expect(mockBuiltIns).toEqual(before);
});
