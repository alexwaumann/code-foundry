import type { GitStatus, Project, ProjectEvent, Worktree } from "@/gen/codefoundry/v1/project_pb";
import type { GitRef } from "@/pagelib/operations";
import { daemon, type DaemonConnection } from "./endpoint";
import { pageFailure } from "./pageFailure";
import { read } from "./reads";
import { ms } from "./timestamp";

export interface GitStatusView {
  upstream: string;
  ahead: number;
  behind: number;
  staged: number;
  modified: number;
  untracked: number;
  /** Unmerged (conflicted) entries; counted in dirty, not in staged or modified. */
  conflicted?: number;
  dirty: boolean;
  refreshedAtMs: number | null;
  /** Remote-tracking default branch HEAD is compared with ("origin/main"); "" when none. */
  baseRef?: string;
  baseAhead?: number;
  baseBehind?: number;
  /**
   * Git operation in progress: "" (none), "rebase", "am", "merge", "cherry-pick",
   * "revert" or "bisect". Read by the daemon from the worktree's git admin dir.
   */
  operation?: string;
  /** A rebase's (or am's) current patch, 1-based, and its last; 0 when unknown. */
  operationStep?: number;
  operationTotal?: number;
  /** The branch a rebase in progress is rebasing (HEAD is detached meanwhile); "" otherwise. */
  operationBranch?: string;
  /** Last status refresh error ("" when fine). */
  error?: string;
}

export interface WorktreeView {
  projectId: string;
  path: string;
  branch: string;
  head: string;
  /** HEAD is detached (branch is ""). */
  detached: boolean;
  isMain: boolean;
  status: GitStatusView;
  /**
   * The git half of "safe to clean up" (the daemon's project.MergedCleanReason): not main,
   * on a branch, nothing uncommitted, every commit in status.baseRef. Live threads,
   * terminals and workspaces are checked against their own slices
   * (components/projects/useCleanable.ts). Absent counts as false.
   */
  mergedClean?: boolean;
  /** Code Foundry made it (recorded when made); only these can be cleaned up. Absent counts as false. */
  managed?: boolean;
  /** HEAD's work is in status.baseRef (no commits ahead, or a rebased or squash-merged copy landed). Absent counts as false. */
  landed?: boolean;
  /** The daemon's cleanup reason: why the git half keeps it ("3 commits not in origin/main", "rebase in progress", …) or why it may go. */
  cleanupReason?: string;
}

export interface ProjectView {
  id: string;
  path: string;
  name: string;
  defaultBranch: string;
  githubSlug: string;
  /** Configured git remotes ("origin", …), sorted; empty for a local-only repository. */
  remotes: string[];
  /**
   * The project is a git repository. Without git it has one synthetic main worktree
   * (its folder) with an empty branch and head and a zero status, which nothing may
   * render as a real branch or status: show the "No git" state instead.
   */
  git: boolean;
  worktrees: WorktreeView[];
  /** The project's own include patterns (git-ignored files its file search lists too), in order; the setting's are not here. Absent: none. */
  includeIgnored?: string[];
}

/**
 * A git repository with no remote (not one without git): offers Publish to GitHub.
 * Shown only once the project has been reconciled (it has a worktree).
 */
export function isRemoteless(r: Pick<ProjectView, "git" | "remotes" | "worktrees">): boolean {
  return r.git && r.remotes.length === 0 && r.worktrees.length > 0;
}

export type ProjectEventView =
  | { kind: "snapshot"; projects: ProjectView[] }
  | { kind: "projectUpdated"; project: ProjectView }
  | { kind: "projectRemoved"; id: string }
  | { kind: "worktreeUpdated"; worktree: WorktreeView }
  | { kind: "worktreeRemoved"; projectId: string; path: string }
  /** The worktree's detail changed (see api/worktreeDetail.ts); project state is unchanged. */
  | { kind: "worktreeDetailUpdated"; projectId: string; path: string };

const cleanStatus: GitStatusView = {
  upstream: "",
  ahead: 0,
  behind: 0,
  staged: 0,
  modified: 0,
  untracked: 0,
  conflicted: 0,
  dirty: false,
  refreshedAtMs: null,
  baseRef: "",
  baseAhead: 0,
  baseBehind: 0,
  operation: "",
  operationStep: 0,
  operationTotal: 0,
  operationBranch: "",
  error: "",
};

export function toGitStatusView(s: GitStatus | undefined): GitStatusView {
  if (!s) return cleanStatus;
  return {
    upstream: s.upstream,
    ahead: s.ahead,
    behind: s.behind,
    staged: s.staged,
    modified: s.modified,
    untracked: s.untracked,
    conflicted: s.conflicted,
    dirty: s.dirty,
    refreshedAtMs: ms(s.refreshedAt),
    baseRef: s.baseRef,
    baseAhead: s.baseAhead,
    baseBehind: s.baseBehind,
    operation: s.operation,
    operationStep: s.operationStep,
    operationTotal: s.operationTotal,
    operationBranch: s.operationBranch,
    error: s.error,
  };
}

export function toWorktreeView(w: Worktree): WorktreeView {
  return { projectId: w.projectId, path: w.path, branch: w.branch, head: w.head, detached: w.detached, isMain: w.isMain, status: toGitStatusView(w.status), mergedClean: w.mergedClean, managed: w.managed, landed: w.landed, cleanupReason: w.cleanupReason };
}

export function toProjectView(r: Project): ProjectView {
  return {
    id: r.id,
    path: r.path,
    name: r.name,
    defaultBranch: r.defaultBranch,
    githubSlug: r.githubSlug,
    remotes: [...r.remotes],
    git: r.git,
    worktrees: r.worktrees.map(toWorktreeView),
    includeIgnored: [...r.includeIgnored],
  };
}

export function toProjectEventView(ev: ProjectEvent): ProjectEventView | null {
  const e = ev.event;
  switch (e.case) {
    case "snapshot":
      return { kind: "snapshot", projects: e.value.projects.map(toProjectView) };
    case "projectUpdated":
      return { kind: "projectUpdated", project: toProjectView(e.value) };
    case "projectRemovedId":
      return { kind: "projectRemoved", id: e.value };
    case "worktreeUpdated":
      return { kind: "worktreeUpdated", worktree: toWorktreeView(e.value) };
    case "worktreeRemoved":
      return { kind: "worktreeRemoved", projectId: e.value.projectId, path: e.value.path };
    case "worktreeDetailUpdated":
      return { kind: "worktreeDetailUpdated", projectId: e.value.projectId, path: e.value.path };
    default:
      return null;
  }
}

export interface RefsView {
  /** Local branches, then remote-tracking refs ("origin/main"), each sorted. */
  refs: string[];
  /** The default branch as a base: "<default branch>", or "origin/<default branch>" when only origin's copy exists. The daemon decides which copy at creation (projects.base_from_origin: origin's unless the local branch is ahead). */
  defaultRef: string;
  /** Branch short names, local and origin's merged by name, newest commit first (the composer's pickers). */
  branches: string[];
  /** The default branch's short name; "" when unknown. */
  defaultBranch: string;
}

/**
 * Refs a new worktree can be based on (git.branch.list, every page of up to 2000). `branches`
 * is worked out here as the daemon's store has it: local and origin's merged by name, the newer
 * commit of the two first, ties by name. Branches that move between pages start it again.
 */
export async function listRefs(projectId: string, conn: DaemonConnection = daemon, signal?: AbortSignal): Promise<RefsView> {
  for (let tries = 1; ; tries++) {
    try {
      const items: GitRef[] = [];
      let page = await read("git.branch.list", { project: projectId }, { conn, signal });
      const { defaultRef = "", defaultBranch = "" } = page;
      for (;;) {
        items.push(...page.items);
        if (!page.next) break;
        page = await read("git.branch.list", { project: projectId, after: page.next }, { conn, signal });
      }
      return { refs: items.map((r) => r.name), defaultRef, branches: branchesByRecency(items), defaultBranch };
    } catch (err) {
      if (tries >= 3 || pageFailure(err).code !== "changed") throw err;
    }
  }
}

/** Branch short names, local and origin's merged, the most recent commit first (project.Refs.Branches). */
export function branchesByRecency(items: readonly GitRef[]): string[] {
  const newest = new Map<string, string>();
  for (const r of items) {
    const name = r.remote ? (r.name.startsWith("origin/") ? r.name.slice("origin/".length) : "") : r.name;
    if (!name || name === "HEAD") continue;
    const at = r.committedAt ?? "";
    if ((newest.get(name) ?? "") <= at) newest.set(name, at);
  }
  return [...newest.entries()]
    .sort(([a, at], [b, bt]) => (bt === at ? (a < b ? -1 : a > b ? 1 : 0) : bt < at ? -1 : 1))
    .map(([name]) => name);
}

/** Why a cleanup removes a worktree, in a few words (the dialog's right column). */
export type CleanupKindView = "merged" | "squash-merged" | "no commits" | "";

/** A worktree worktree.cleanup would remove (worktree.cleanable). */
export interface CleanupRowView {
  path: string;
  /** Its branch, else its directory's name. */
  branch: string;
  kind: CleanupKindView;
  /** The base its work is in ("origin/main"); "" when unknown. */
  baseRef: string;
}

const cleanupKinds: Record<string, CleanupKindView> = { merged: "merged", "squash-merged": "squash-merged", "no-commits": "no commits" };

/**
 * What worktree.cleanup would remove now (worktree.cleanable: the daemon's snapshot, before
 * the fetch the command runs).
 */
export async function previewCleanup(project: string, conn: DaemonConnection = daemon, signal?: AbortSignal): Promise<CleanupRowView[]> {
  const res = await read("worktree.cleanable", { project }, { conn, signal });
  return res.items.map((w) => ({
    path: w.path, branch: w.branch || w.path.slice(w.path.lastIndexOf("/") + 1), kind: cleanupKinds[w.kind ?? ""] ?? "", baseRef: w.base ?? "",
  }));
}

/** The branches (else directory names) a worktree.cleanup result removed, from its JSON. */
export function removedByCleanup(resultJson: string): string[] {
  let v: unknown;
  try {
    v = JSON.parse(resultJson || "null");
  } catch {
    return [];
  }
  const removed = (v as { removed?: { branch?: unknown; path?: unknown }[] } | null)?.removed;
  if (!Array.isArray(removed)) return [];
  return removed.map((r) => {
    const branch = typeof r.branch === "string" ? r.branch : "";
    const path = typeof r.path === "string" ? r.path : "";
    return branch || path.slice(path.lastIndexOf("/") + 1);
  });
}
