/** git.worktrees, the pages' read of a project's checkouts (internal/pageop/git_worktrees.go). */
import { create } from "@bufbuild/protobuf";
import { Code } from "@connectrpc/connect";
import { ProjectSchema, type Worktree as WorktreeMessage } from "../src/gen/codefoundry/v1/project_pb";
import type { GitOperation, ProjectWorktrees, Worktree } from "../src/pagelib/operations";
import { goQuote } from "./invoke";
import { pageReadFailed } from "./pageReadFailed";
import type { World } from "./world";

export function gitWorktrees(world: World, projectId: string): ProjectWorktrees {
  if (!projectId) throw pageReadFailed("invalid argument: expected a project's id", Code.InvalidArgument);
  const project = world.projects.get(projectId);
  const fail = (text: string, code: "not-found" | "unavailable") => pageReadFailed(`failed precondition: ${text}`, Code.FailedPrecondition, code);
  if (!project) throw fail(`no project with the id ${goQuote(projectId)}`, "not-found");
  const p = create(ProjectSchema, world.projectMsg(project));
  if (p.error) throw fail(`cannot read the project's checkouts: ${p.error}`, "unavailable");
  if (!p.git) return { state: "not-git", remotes: [], worktrees: [] };
  const gone = new Set(project.goneRemote);
  return {
    state: "current",
    ...(p.defaultBranch && { defaultBranch: p.defaultBranch }),
    remotes: p.remotes,
    worktrees: p.worktrees.map((w) => worktree(w, gone, world.startedAt)),
  };
}

/** A mock checkout always has a status: one whose read failed keeps what the mock started with. */
function worktree(w: WorktreeMessage, gone: ReadonlySet<string>, startedAt: number): Worktree {
  const st = w.status;
  return {
    path: w.path, main: w.isMain, managed: w.managed,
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
