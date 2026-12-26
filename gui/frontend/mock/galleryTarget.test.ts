// @vitest-environment node
import { expect, it } from "vitest";
import { placeTarget, type SurfaceOfTarget, type TargetDeps } from "./pluginPages";

// gallery_target_test.go: what the page of a Gallery tab is told, and the daemon's refusals.
const tabs: Record<string, { kind: string; thread?: string; params: Record<string, string> }> = {
  "t-g": { kind: "gallery", thread: "s-1", params: { title: "Shots", project: "p-1", base: "/wt/one", images: '[{"path":"/wt/one/a.png","caption":"Before","stamp":1},{"path":"shots/b.PNG","stamp":2},{"path":"~/x.png"}]' } },
  "t-j": { kind: "gallery", params: { title: "Mixed", base: "/wt/one", images: '[{"path":"/wt/one/a.png"},{"path":"/wt/one/c.jpg"}]' } },
  "t-f": { kind: "file", params: { path: "/wt/one/a.png" } },
};
const deps: TargetDeps = { checkout: () => undefined, tabOf: (id) => tabs[id] };
const viewer: SurfaceOfTarget = { id: "file", provides: "file", gallery: true };
const pics: SurfaceOfTarget = { id: "pics", provides: "file", gallery: true, globs: ["*.png"] };
const place = (surface: SurfaceOfTarget, target: string, tab: string) => placeTarget("file", ["file"], target, "s-2", deps, { tab, kind: `plugin.reader.${surface.id}` }, surface);

it("tells the page of a Gallery tab its images, its name, and its thread and checkout", () => {
  const { scope, context } = place(viewer, "gallery:t-g", "t-g");
  expect(JSON.stringify(context)).toBe('{"threadId":"s-1","projectId":"p-1","worktreePath":"/wt/one","title":"Shots","images":[{"path":"/wt/one/a.png","caption":"Before"},{"path":"/wt/one/shots/b.PNG","caption":""}]}');
  expect(scope).toMatch(/^gallery:[0-9a-f]{12}:t-g$/);
  expect(place(pics, "gallery:t-g", "t-g").scope).toBe(scope);
});

it.each([
  ["no tab", viewer, "gallery:t-g", "", "failed precondition: a gallery target is drawn only in its own tab"],
  ["another tab's id", viewer, "gallery:t-g", "t-j", "failed precondition: a gallery target is drawn only in its own tab"],
  ["gone", viewer, "gallery:t-x", "t-x", "not found: no tab t-x: open the gallery again with file.open --images"],
  ["no gallery", viewer, "gallery:t-f", "t-f", "invalid argument: tab t-f is no Gallery tab"],
  ["surface without gallery", { id: "table", provides: "file", globs: ["*.csv"] }, "gallery:t-g", "t-g", "invalid argument: table draws no Gallery tabs"],
  ["an image of other files", pics, "gallery:t-j", "t-j", "invalid argument: pics is for *.png: c.jpg is not one of them"],
] as const)("refuses %s as the daemon does", (_, surface, target, tab, message) => {
  expect(() => place(surface, target, tab)).toThrow(message);
});
