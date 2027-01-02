import { describe, expect, it } from "vitest";
import {
  projectKind,
  projectRef,
  type ProjectKind,
  type ProjectsSlice,
} from "./projects";

const projects: ProjectsSlice = {
  order: ["api", "dot", "web"],
  byId: {
    web: {
      id: "web",
      name: "web",
      worktrees: [
        { path: "/src/web", isMain: true },
        { path: "/wt/web/feat", isMain: false },
        { path: "/wt/web/cf-login", isMain: false },
      ],
    },
    api: { id: "api", name: "api", worktrees: [{ path: "/src/api", isMain: true }, { path: "/wt/api/cf-login", isMain: false }] },
    dot: { id: "dot", name: "web", worktrees: [{ path: "/src/dot", isMain: true }] },
  },
};
describe("projectKind", () => {
  it.each<[string, { git?: boolean; githubSlug: string; remotes: string[] }, ProjectKind, string]>([
    ["a GitHub repository shows its slug", { git: true, githubSlug: "alexwaumann/code-foundry", remotes: ["origin"] }, "github", "alexwaumann/code-foundry"],
    ["git absent counts as git", { githubSlug: "acme/infra", remotes: ["origin"] }, "github", "acme/infra"],
    ["no remote: local only", { git: true, githubSlug: "", remotes: [] }, "git", "local only · no remote"],
    ["a remote that is not GitHub names it", { git: true, githubSlug: "", remotes: ["origin"] }, "git", "origin · not GitHub"],
    ["the first remote, sorted by the daemon", { git: true, githubSlug: "", remotes: ["gitlab", "origin"] }, "git", "gitlab · not GitHub"],
    ["no git: the badge says it", { git: false, githubSlug: "", remotes: [] }, "nogit", ""],
  ])("%s", (_name, project, kind, meta) => {
    const info = projectKind(project);
    expect(info.kind).toBe(kind);
    expect(info.meta).toBe(meta);
    expect(info.title).toMatch(/\.$/);
  });
});

describe("projectRef", () => {
  it("the name when unique, else the id", () => {
    expect(projectRef(projects, "api")).toBe("api");
    // "dot" is named web too: the name is ambiguous, so its id.
    expect(projectRef(projects, "dot")).toBe("dot");
    // Once the other is renamed, the name is unique again.
    expect(projectRef({ ...projects, byId: { ...projects.byId, web: { id: "web", name: "site", worktrees: [] } } }, "dot")).toBe("web");
    expect(projectRef(projects, "nope")).toBe("nope");
  });
});
