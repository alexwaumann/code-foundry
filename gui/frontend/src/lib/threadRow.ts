/**
 * What a sidebar thread row shows besides its name and status: the project it runs in
 * (or, for several projects, its workspace's name or "N projects"), the branch, and a
 * queued "Run in…" move. Pure, over the projects and workspaces slices.
 */
import type { ThreadView } from "@/api/threads";
import type { WorkspaceView } from "@/api/workspace";
import type { Choice } from "./compose";
import { modelName } from "./models";
import { basename, isWithin } from "./path";

/** The slices of the projects store these helpers read. */
export interface ProjectLookup {
  /** `git` false: a project without git, whose checkout has no branch (absent counts as git). */
  byId: Readonly<Record<string, { name: string; git?: boolean; worktrees: readonly { path: string; branch: string; head: string; isMain?: boolean; status?: { operationBranch?: string } }[] } | undefined>>;
}


/** Whether projectId is a known project without git. */
export function isNoGit(projects: ProjectLookup, projectId: string): boolean {
  return projects.byId[projectId]?.git === false;
}

/** What a thread without a project shows where a project name would be (with the House icon). */
export const NO_PROJECT = "No project";

/**
 * A thread without a project (docs/notes/no-project-1-daemon.md): no workspace, no project
 * id, and a cwd (the daemon's home directory) inside no known project's worktree. Older
 * rows with an empty project id whose path is inside a project are placed by their path
 * instead, so they are not this.
 */
export function isNoProject(s: Pick<ThreadView, "projectId" | "workspaceId" | "worktreePath">, projects: ProjectLookup): boolean {
  if (s.projectId || s.workspaceId) return false;
  for (const r of Object.values(projects.byId)) if (r?.worktrees.some((w) => isWithin(s.worktreePath, w.path))) return false;
  return true;
}

export interface WorkspaceLookup {
  byId: Readonly<Record<string, Pick<WorkspaceView, "name"> | undefined>>;
}

export interface ThreadRowModel {
  /** The cwd's project name (the project id when unknown); NO_PROJECT for a thread without one. */
  project: string;
  /** A thread without a project (isNoProject): no branch, no worktree, the House icon. */
  noProject: boolean;
  /**
   * The branch checked out in the cwd, read from its HEAD (branch, else the short head, else
   * the directory name; docs/notes/thread-checkouts.md); "" without git. A multi-project
   * thread with no checkout to read there (its workspace's folder, a plain folder) shows the
   * branch it was created for (Thread.branch).
   */
  branch: string;
  /** The cwd's project is not a git repository: show the No git badge instead of a branch. */
  noGit: boolean;
  /**
   * What line 2 names instead of the project for a thread of several projects (or one that
   * runs in its workspace's folder): its workspace's name, else "N projects"; null for a
   * single-project thread (docs/notes/workspaces-v2-3-composer.md).
   */
  set: string | null;
  /** Project name of the checkout a queued Run in moves the thread to; null when none is queued. */
  movingTo: string | null;
  /** The cwd is a linked worktree, not the project's main checkout (false when unknown or without git). */
  worktree: boolean;
  /**
   * Where the thread runs, in the composer's Work in words (threadPlace): "fresh" in a
   * worktree Code Foundry made for it, "folder" in the project's own checkout (or a project
   * without git); null in a worktree the user picked, a workspace's folder, or no project.
   */
  place: ThreadPlace;
}

/** ThreadRowModel.place. */
export type ThreadPlace = "fresh" | "folder" | null;

/**
 * Where a thread with a project runs: its project's checkout ("folder": the main checkout,
 * or the folder of a project without git), else a worktree made for it ("fresh": worktree
 * mode, createdWorktree, including one missing until its next start), else null (a worktree
 * the user picked, the cwd unknown). The words are lib/compose's FRESH_COPY and PROJECT_FOLDER.
 */
export function threadPlace(projects: ProjectLookup, s: Pick<ThreadPlaceInput, "projectId" | "worktreePath" | "createdWorktree">): ThreadPlace {
  if (s.projectId === "") return null;
  if (isNoGit(projects, s.projectId)) return "folder";
  if (projects.byId[s.projectId]?.worktrees.find((w) => w.path === s.worktreePath)?.isMain === true) return "folder";
  return s.createdWorktree === true ? "fresh" : null;
}

/**
 * Branch label for a worktree: its branch, else the branch a rebase in progress is
 * rebasing (HEAD is detached meanwhile), else the short head (detached), else the
 * directory name. "" for a project without git, which has no branch to show.
 */
export function worktreeBranch(projects: ProjectLookup, projectId: string, path: string): string {
  if (isNoGit(projects, projectId)) return "";
  const w = projects.byId[projectId]?.worktrees.find((x) => x.path === path);
  return w?.branch || w?.status?.operationBranch || (w?.head ? w.head.slice(0, 7) : basename(path));
}

/**
 * The project a worktree path belongs to, by name: a project whose worktrees include it,
 * else one with a worktree containing it (an older thread row with no project id), else the
 * directory name.
 */
export function projectOfPath(projects: ProjectLookup, path: string): string {
  const all = Object.values(projects.byId);
  for (const r of all) if (r?.worktrees.some((w) => w.path === path)) return r.name;
  for (const r of all) if (r?.worktrees.some((w) => isWithin(path, w.path))) return r.name;
  return basename(path);
}

/** What threadRowModel reads of a thread: its place, and (for line 2 of a multi-project thread) its set size, branch and mode. */
export type ThreadPlaceInput = Pick<ThreadView, "projectId" | "worktreePath" | "workspaceId" | "pendingWorktreePath"> & {
  /** projectIds.length; absent counts as one. */
  projectCount?: number;
  branch?: string;
  createdWorktree?: boolean;
};

/**
 * The set label of a thread (ThreadRowModel.set): several projects, or a primary in its
 * workspace's folder (no project id), read as the workspace's name, else "N projects".
 */
export function setLabel(s: Pick<ThreadPlaceInput, "projectId" | "workspaceId" | "projectCount">, workspaces: WorkspaceLookup): string | null {
  const n = s.projectCount ?? 1;
  if (n <= 1 && !(s.projectId === "" && s.workspaceId !== "")) return null;
  if (s.workspaceId) return workspaces.byId[s.workspaceId]?.name ?? s.workspaceId;
  return projectsLabel(n);
}

/** "N projects" ("1 project"): an unnamed set's label, and the card's count beside a named workspace. */
export function projectsLabel(n: number): string {
  return `${String(n)} ${n === 1 ? "project" : "projects"}`;
}

export function threadRowModel(s: ThreadPlaceInput, projects: ProjectLookup, workspaces: WorkspaceLookup): ThreadRowModel {
  if (isNoProject(s, projects)) return { project: NO_PROJECT, noProject: true, branch: "", noGit: false, set: null, movingTo: null, worktree: false, place: null };
  const set = setLabel(s, workspaces);
  // The cwd's HEAD, even when the branch moved; a multi-project thread whose cwd has no git (its workspace's folder, a plain folder) shows the branch it was created for.
  const here = worktreeBranch(projects, s.projectId, s.worktreePath);
  const branch = set !== null && (s.projectId === "" || (here === "" && s.createdWorktree === true)) ? (s.branch ?? "") : here;
  return {
    noProject: false,
    // A thread in its workspace's folder (no project id) is in no project: its set label names it, never the folder's w-<id>.
    project: projects.byId[s.projectId]?.name ?? (s.projectId || (s.workspaceId && set !== null ? set : projectOfPath(projects, s.worktreePath))),
    branch,
    noGit: set === null && isNoGit(projects, s.projectId),
    set,
    movingTo: s.pendingWorktreePath && s.pendingWorktreePath !== s.worktreePath ? projectOfPath(projects, s.pendingWorktreePath) : null,
    worktree: !isNoGit(projects, s.projectId) && projects.byId[s.projectId]?.worktrees.find((w) => w.path === s.worktreePath)?.isMain === false,
    place: threadPlace(projects, s),
  };
}

/** What the "New thread on this branch" and "Run in…" rules read of a thread. */
export type ThreadPlaces = Pick<ThreadView, "projectIds" | "workspaceId">;

/**
 * Whether "New thread on this branch" (thread.new-like) is offered for a thread: it has a
 * project or a workspace. The daemon's availability is the same rule
 * (internal/command canNewLike); the row and header menus and the palette follow it.
 */
export function canNewLike(t: ThreadPlaces | undefined): boolean {
  return t !== undefined && (t.projectIds.length > 0 || t.workspaceId !== "");
}

/**
 * Whether "Run in…" (thread.run-in) is offered for a thread: two or more places to run
 * among its projects and its workspace's folder. The daemon's availability is the same
 * rule (internal/command runElsewhere).
 */
export function canRunElsewhere(t: ThreadPlaces | undefined): boolean {
  return t !== undefined && t.projectIds.length + (t.workspaceId ? 1 : 0) > 1;
}

/** The model as the thread tooltip names it: its registry label, else the raw id; "Default" when unset. */
export function modelLabel(model: string, models: readonly Choice[]): string {
  const m = model.trim();
  return m ? modelName(models, m) : "Default";
}
