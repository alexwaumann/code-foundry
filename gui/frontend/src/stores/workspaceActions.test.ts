import { describe, expect, it } from "vitest";
import type { WorkspaceView } from "@/api/workspace";
import type { ProjectsData } from "./projects";
import { hasWorkspaceTerminal } from "./workspaceActions";

const projects = {
  byId: { api: { id: "api", path: "/u/api", worktrees: [{ path: "/u/api", isMain: true }] }, web: { id: "web", path: "/u/web", worktrees: [{ path: "/u/web-main", isMain: true }] } },
  order: ["api", "web"],
} as unknown as ProjectsData;

function ws(over: Partial<WorkspaceView>): WorkspaceView {
  return { id: "w-1", name: "login", members: [], rootPath: "", defaultPrimary: "", managedDir: "", instructions: "", skills: [], ...over } as unknown as WorkspaceView;
}

describe("hasWorkspaceTerminal (a workspace's New terminal)", () => {
  it.each([
    { name: "its own folder, with a registered member to own the shell", w: ws({ managedDir: "/cf/ws/login", members: [{ projectId: "gone" }, { projectId: "web" }] as never }), want: true },
    { name: "its root", w: ws({ rootPath: "/u/mono", members: [{ projectId: "api" }] as never }), want: true },
    { name: "no folder: none", w: ws({ members: [{ projectId: "api" }] as never }), want: false },
    { name: "no registered member to own the shell: none", w: ws({ managedDir: "/cf/ws/login", members: [{ projectId: "gone" }] as never }), want: false },
    { name: "an unknown workspace: none", w: undefined, want: false },
  ])("$name", ({ w, want }) => {
    expect(hasWorkspaceTerminal(w, projects)).toBe(want);
  });
});
