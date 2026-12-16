/** git.worktrees and git.worktree, the pages' reads of a project's checkouts (internal/pageop/git_worktrees.go, git_worktree.go). */
import { create } from "@bufbuild/protobuf";
import { ActionRunState, ActionRunTrigger } from "../src/gen/codefoundry/v1/action_pb";
import { ProjectSchema, type Worktree as WorktreeMessage } from "../src/gen/codefoundry/v1/project_pb";
import type { CheckoutTarget, GitOperation, ProjectWorktrees, Worktree, WorktreeSetup } from "../src/pagelib/operations";
import { goQuote } from "./invoke";
import { pageReadFailed, pageReadRefused } from "./pageReadFailed";
import type { World } from "./world";

export function gitWorktrees(world: World, projectId: string): ProjectWorktrees {
  if (!projectId) throw pageReadRefused("expected a project's id");
  const project = world.projects.get(projectId);
  if (!project) throw pageReadFailed(`no project with the id ${goQuote(projectId)}`, "not-found");
  const p = create(ProjectSchema, world.projectMsg(project));
  if (p.error) throw pageReadFailed(`cannot read the project's checkouts: ${p.error}`, "unavailable");
  if (!p.git) return { state: "not-git", remotes: [], worktrees: [] };
  const gone = new Set(project.goneRemote);
  return {
    state: "current",
    ...(p.defaultBranch && { defaultBranch: p.defaultBranch }),
    remotes: p.remotes,
    worktrees: p.worktrees.map((w) => ({ ...worktree(w, gone, world.startedAt), setup: setup(world, w.path) })),
  };
}

export function gitWorktree(world: World, { projectId, worktree: path }: CheckoutTarget): Worktree {
  if (!projectId || !path) throw pageReadRefused("expected a project's id and the path of one of its checkouts");
  const { state, worktrees } = gitWorktrees(world, projectId);
  if (state === "not-git") throw pageReadFailed("the project's folder is not a Git repository", "not-found");
  const found = worktrees.find((w) => w.path === path);
  if (!found) throw pageReadFailed(`the project has no checkout at ${goQuote(path)}`, "not-found");
  return found;
}

/** The runs a worktree was set up with: of the last thread it was made for, and of an action the newest. */
function setup(world: World, path: string): WorktreeSetup[] {
  const runs = world.actions.list("").runs.filter((r) => r.trigger === ActionRunTrigger.WORKTREE_CREATE && r.worktreePath === path);
  const last = runs.filter((r, i) => r.threadId === runs[0]?.threadId && runs.findIndex((x) => x.actionId === r.actionId) === i);
  return last.reverse().map((r) => ({
    action: r.actionName ?? "", state: r.state === ActionRunState.RUNNING ? "running" : r.exitCode ? "failed" : "done", exitCode: r.exitCode,
  }));
}

/** A mock checkout always has a status: one whose read failed keeps what the mock started with. */
function worktree(w: WorktreeMessage, gone: ReadonlySet<string>, startedAt: number): Worktree {
  const st = w.status;
  return {
    path: w.path, main: w.isMain, managed: w.managed, cleanup: { removable: w.mergedClean, reason: w.cleanupReason },
    ...(w.branch && { branch: w.branch }),
    ...(w.head && { head: w.head }),
    state: !st ? "loading" : st.error ? "stale" : "current",
    ...(st?.error && { error: st.error, readAt: new Date(startedAt).toISOString() }),
    ...(st && {
      status: {
        staged: st.staged, modified: st.modified, untracked: st.untracked, conflicted: st.conflicted,
        ...(w.branch && st.upstream && { upstream: { name: st.upstream, gone: gone.has(st.upstream), ahead: st.ahead, behind: st.behind } }),
        // The message's landed is false after a failed read; a stale status keeps its own.
        ...(st.baseRef && { base: { name: st.baseRef, ahead: st.baseAhead, behind: st.baseBehind, landed: w.landed || st.baseAhead === 0 } }),
        ...(st.operation && {
          operation: {
            kind: st.operation as GitOperation,
            ...(st.operationStep && { step: st.operationStep }),
            ...(st.operationTotal && { total: st.operationTotal }),
            ...(st.operationBranch && { branch: st.operationBranch }),
          },
        }),
      },
    }),
  };
}
