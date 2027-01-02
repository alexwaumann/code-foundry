import { beforeEach, expect, test } from "vitest";
import type { ProjectView } from "@/api/project";
import { useProjectsStore } from "@/stores/projects";
import { projectPick } from "./project";

function project(id: string, name: string, path: string, folderGone?: boolean): ProjectView {
  return { id, name, path, defaultBranch: "main", githubSlug: "", remotes: [], git: true, worktrees: [], ...(folderGone !== undefined && { folderGone }) };
}

beforeEach(() => {
  const ps = [project("repo-cf", "code-foundry", "/Users/dev/src/code-foundry", true), project("repo-gp", "ghostty-playground", "/Users/dev/src/ghostty-playground", false), project("repo-dot", "dotfiles", "/Users/dev/dotfiles")];
  useProjectsStore.setState({ byId: Object.fromEntries(ps.map((p) => [p.id, p])), order: ps.map((p) => p.id), loaded: true });
});

// A project whose folder is gone says so beside its path, in every project pick, and keeps its place.
test("a gone folder's row says so beside its path", () => {
  expect(projectPick.rows().map((r) => [r.id, r.detail, r.disabled])).toEqual([
    ["repo-cf", "~/src/code-foundry · folder not there", ""],
    ["repo-gp", "~/src/ghostty-playground", ""],
    ["repo-dot", "~/dotfiles", ""],
  ]);
});
