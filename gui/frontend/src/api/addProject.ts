import { ProjectService } from "@/gen/codefoundry/v1/project_pb";
import type { GitHubRepository } from "@/pagelib/operations";
import { invokeCommand } from "./command";
import { daemon, type DaemonConnection } from "./endpoint";
import { pageFailure } from "./pageFailure";
import { toProjectView, type ProjectView } from "./project";
import { read, WINDOW } from "./reads";

/**
 * The Add Project dialog's Local folder tab (project.add, project.inspect) and GitHub tab
 * (repo.search, repo.get and ProjectService.Clone, which streams the clone's progress).
 */

/** A project just added: what the dialog needs to say so and open it. */
export interface AddedProjectView {
  id: string;
  name: string;
}

/**
 * Adds a folder under home as a project (project.add): a git repository adds that
 * repository, any other folder a project without git. The daemon expands "~" and refuses
 * paths outside home; errors are the daemon's ConnectError.
 */
export async function registerProject(path: string, conn: DaemonConnection = daemon): Promise<AddedProjectView> {
  const res = await invokeCommand("project.add", WINDOW, { path }, conn);
  const p = JSON.parse(res.resultJson || "{}") as { id?: string; name?: string };
  if (!p.id) throw new Error("the daemon did not say which project it added");
  return { id: p.id, name: p.name || p.id };
}

/** What project.add would make of a folder (project.inspect). */
export interface FolderInfoView {
  /** Absolute, symlinks resolved. */
  path: string;
  /** The folder is (inside) a git repository: project.add adds that repository. */
  isRepo: boolean;
  /** When not a repository: the git repositories directly inside it, sorted by name. */
  childRepos: { path: string; name: string }[];
}

/**
 * Asks the daemon what a folder is before it is added (the folder-of-repos scan).
 * Errors are the daemon's (the same path rules as project.add).
 */
export async function inspectFolder(path: string, conn: DaemonConnection = daemon): Promise<FolderInfoView> {
  const res = await read("project.inspect", { path }, { conn });
  return { path: res.path, isRepo: res.git, childRepos: res.childRepos.map((r) => ({ path: r.path, name: r.name })) };
}

export type RepoVisibility = "public" | "private" | "internal" | "";

/** A github.com repository as the dialog lists it. */
export interface GitHubRepoView {
  owner: string;
  name: string;
  /** "owner/name" as GitHub spells it. */
  slug: string;
  description: string;
  visibility: RepoVisibility;
  archived: boolean;
  fork: boolean;
  url: string;
  /** Where Clone puts it (<config home>/projects/<owner>/<name>). */
  clonePath: string;
  /** Something is there already; Clone refuses. */
  clonePathExists: boolean;
}

export function toGitHubRepoView(r: GitHubRepository): GitHubRepoView {
  return {
    owner: r.owner,
    name: r.name,
    slug: `${r.owner}/${r.name}`,
    description: r.description ?? "",
    visibility: r.visibility ?? "",
    archived: r.archived,
    fork: r.fork,
    url: r.url,
    clonePath: r.clonePath,
    clonePathExists: r.clonePathExists,
  };
}

/** Searches github.com (first 20, best match first). */
export async function searchGitHub(query: string, conn: DaemonConnection = daemon, signal?: AbortSignal): Promise<GitHubRepoView[]> {
  const res = await read("repo.search", { query }, { conn, signal });
  return res.items.map(toGitHubRepoView);
}

/** One github.com repository; null when it does not exist or the viewer cannot see it. */
export async function lookupGitHub(owner: string, name: string, conn: DaemonConnection = daemon, signal?: AbortSignal): Promise<GitHubRepoView | null> {
  try {
    return toGitHubRepoView(await read("repo.get", { repo: `${owner}/${name}` }, { conn, signal }));
  } catch (err) {
    if (pageFailure(err).code === "not-found") return null;
    throw err;
  }
}

/** One line of a clone's output. A transient line is replaced by the next one. */
export interface CloneProgressView {
  line: string;
  transient: boolean;
}

/**
 * Clones owner/name into the projects directory and registers it, calling onProgress
 * for every output line; resolves with the new project. Aborting the signal cancels the
 * clone (the daemon removes what it wrote).
 */
export async function cloneRepo(
  owner: string,
  name: string,
  onProgress: (p: CloneProgressView) => void,
  conn: DaemonConnection = daemon,
  signal?: AbortSignal,
): Promise<ProjectView> {
  const c = await conn.client(ProjectService);
  let project: ProjectView | null = null;
  for await (const ev of c.clone({ owner, name }, { signal })) {
    if (ev.event.case === "progress") onProgress({ line: ev.event.value.line, transient: ev.event.value.transient });
    else if (ev.event.case === "project") project = toProjectView(ev.event.value);
  }
  if (!project) throw new Error("the clone ended without a project");
  return project;
}

/** Appends a progress line to a transcript: a transient last line is replaced. */
export function appendProgress(lines: readonly CloneProgressView[], p: CloneProgressView, max = 200): CloneProgressView[] {
  const last = lines.at(-1);
  const next = last?.transient ? [...lines.slice(0, -1), p] : [...lines, p];
  return next.length > max ? next.slice(next.length - max) : next;
}
