/**
 * A project as the app names and shows it elsewhere than on its Projects page (the Projects package
 * has its own): how a command names it, and what kind it is (the composer, a thread's place rows, the
 * sidebar's icons). Pure; inputs are the projects slice's shapes.
 */
import type { ProjectView, WorktreeView } from "@/api/project";

export interface ProjectsSlice {
  /** `git` false: a project without git (a plain folder); absent counts as git. */
  byId: Readonly<Record<string, { id: string; name: string; git?: boolean; worktrees: readonly Pick<WorktreeView, "path" | "isMain">[] } | undefined>>;
  /** Sorted by name. */
  order: readonly string[];
}

/**
 * How a command names a project: its name when no other registered project has it
 * (confirm prompts read better), else its id. The daemon resolves both.
 */
export function projectRef(projects: ProjectsSlice, projectId: string): string {
  const name = projects.byId[projectId]?.name;
  if (!name) return projectId;
  let n = 0;
  for (const id of projects.order) if (projects.byId[id]?.name === name) n++;
  return n === 1 ? name : projectId;
}

/**
 * What kind of project it is, as the Projects page's header shows it: a GitHub
 * repository (pull requests and checks), a git repository without a GitHub remote (local
 * only, or a remote elsewhere), or a plain folder without git.
 */
export type ProjectKind = "github" | "git" | "nogit";

export interface ProjectKindInfo {
  kind: ProjectKind;
  /** Muted text after the name: the GitHub slug, "local only · no remote", "origin · not GitHub", or "" (no git: the badge says it). */
  meta: string;
  /** The kind icon's tooltip, one sentence. */
  title: string;
}

export function projectKind(r: Pick<ProjectView, "githubSlug" | "remotes"> & { git?: boolean }): ProjectKindInfo {
  if (r.git === false) return { kind: "nogit", meta: "", title: "Not a git repository: threads and terminals run in the folder itself." };
  if (r.githubSlug) return { kind: "github", meta: r.githubSlug, title: "A GitHub repository: its branches show their pull requests and checks." };
  const remote = r.remotes[0];
  if (remote === undefined) return { kind: "git", meta: "local only · no remote", title: "A local git repository with no remote: nothing to fetch, push or open pull requests against." };
  return { kind: "git", meta: `${remote} · not GitHub`, title: `A git repository whose remote (${remote}) is not on GitHub: no pull requests or checks.` };
}

/** What the page's filter matches against, per project and per workspace (only built while filtering). */
