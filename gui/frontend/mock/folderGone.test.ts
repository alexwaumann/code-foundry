// @vitest-environment node
import { expect, it, vi } from "vitest";
import { FOLDER_GONE, World } from "./world";

it("gives a project whose folder went the daemon's error, folderGone and no checkouts, until a write under it brings it back", () => {
  const world = new World();
  const seen: string[] = [];
  vi.spyOn(world.projectEvents, "publish").mockImplementation((e) => { if (e.event?.case === "projectUpdated") seen.push(`${e.event.value.id ?? ""}:${e.event.value.error ?? ""}`); return 0; });
  const project = world.projects.get("repo-gp");
  if (!project) throw new Error("no repo-gp");
  const parent = project.path.slice(0, project.path.lastIndexOf("/"));

  // Its parent goes: so does it, and only it and its siblings under that folder.
  world.folderChanged(parent, true);
  expect(project.error).toBe(FOLDER_GONE);
  expect(world.projectMsg(project).worktrees).toEqual([]);
  expect(world.projectMsg(project).folderGone).toBe(true);
  expect(seen).toContain(`repo-gp:${FOLDER_GONE}`);
  expect(world.projects.get("repo-dot")?.error).toBeUndefined();

  // Gone again, or a write elsewhere: nothing changes.
  const before = seen.length;
  world.folderChanged(parent, true);
  world.folderChanged("/Users/dev/elsewhere/a.txt", false);
  expect(seen).toHaveLength(before);

  world.folderChanged(`${project.path}/README.md`, false);
  expect(project.error).toBeUndefined();
  expect(world.projectMsg(project).worktrees?.length).toBeGreaterThan(0);
  expect(world.projectMsg(project).folderGone).toBe(false);
  expect(seen.at(-1)).toBe("repo-gp:");
});
