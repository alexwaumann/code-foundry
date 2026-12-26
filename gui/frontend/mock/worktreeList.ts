/** worktree.list, the pages' read of checkouts: a project's, one, a thread's or every project's (internal/pageop/worktree_list.go). */
import { create } from "@bufbuild/protobuf";
import { ActionRunTrigger } from "../src/gen/codefoundry/v1/action_pb";
import { ProjectSchema, type Worktree as WorktreeMessage } from "../src/gen/codefoundry/v1/project_pb";
import { ThreadCheckoutSchema } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import type { GitOperation, ReadTypes, Worktree, WorktreeListResult, WorktreeSetup } from "../src/pagelib/operations";
import * as lifecycle from "./areas/lifecycleBackend";
import { goQuote } from "./invoke";
import { pageReadFailed } from "./pageReadFailed";
import { gitOp, runState } from "./pageServices";
import type { World } from "./world";

type Args = ReadTypes["worktree.list"][0];

export function worktreeList(world: World, a: Args): WorktreeListResult {
  const thread = (a.thread ?? "").trim(), path = a.worktree ?? "";
  let project = a.project ?? "";
  if (path && !project) {
    // The checkout names its project: one spelling for both.
    project = world.projectsInOrder().find((p) => create(ProjectSchema, world.projectMsg(p)).worktrees.some((w) => w.path === path))?.id ?? "";
    if (!project) throw pageReadFailed(`no project has a checkout at ${goQuote(path)}`, "not-found");
  }
  const out: WorktreeListResult = thread ? ofThread(world, thread, project, path) : { items: ofProjects(world, project, path) };
  // The operations in each, from the same journal, and what of the app keeps a removable one from cleanup.
  const { active, last } = world.gitops.git();
  for (const w of out.items) {
    w.operations = [...active, ...last].filter((o) => w.path !== "" && o.worktreePath === w.path).map(gitOp);
    const { thread, terminal } = w.path && w.cleanup.removable ? world.cleanupHolder(w.path) : {};
    if (thread) w.cleanup = { ...w.cleanup, heldBy: { thread: thread.id } };
    else if (terminal) w.cleanup = { ...w.cleanup, heldBy: { terminal } };
  }
  return out;
}

/** The checkouts of project, or of every project, narrowed to path. */
function ofProjects(world: World, project: string, path: string): Worktree[] {
  const ids = project ? [project] : world.projectsInOrder().map((p) => p.id);
  const out = ids.flatMap((id) => checkoutsOf(world, id, !project));
  if (!path) return out;
  const found = out.find((w) => w.path === path);
  if (!found) throw pageReadFailed(`the project has no checkout at ${goQuote(path)}`, "not-found");
  return [found];
}

/** A project's checkouts; of all projects, one whose folder cannot be read has none to list. */
function checkoutsOf(world: World, id: string, all: boolean): Worktree[] {
  const project = world.projects.get(id);
  if (!project) throw pageReadFailed(`no project with the id ${goQuote(id)}`, "not-found");
  const p = create(ProjectSchema, world.projectMsg(project));
  if (p.error) {
    if (all) return [];
    throw pageReadFailed(`cannot read the project's checkouts: ${p.error}`, "unavailable");
  }
  // A folder without Git is its one checkout.
  if (!p.git) return [{ project: id, path: p.path, main: true, managed: false, state: "not-git", cleanup: { removable: false }, setup: [], operations: [] }];
  const gone = new Set(project.goneRemote);
  return p.worktrees.map((w) => worktree(world, id, w, gone));
}

/** Where a thread works: one checkout for each of its projects, with what the thread has of each. */
function ofThread(world: World, id: string, project: string, path: string): WorktreeListResult {
  const m = lifecycle.checkouts(world, id, "");
  const items = m.checkouts.map((init) => create(ThreadCheckoutSchema, init))
    .filter((c) => (!project || c.projectId === project) && (!path || c.path === path))
    .map((c): Worktree => {
      const thread = {
        ...(c.primary && { primary: true }), ...(c.worktreeMode && { createdWorktree: true }), ...(c.createdBranch && { createdBranch: c.createdBranch }),
        ...(c.moved && { moved: true }), ...(c.instructions && { instructions: c.instructions }),
      };
      const registered = world.projects.get(c.projectId);
      const base: Worktree = { project: c.projectId, path: c.path, main: false, managed: false, state: "missing", cleanup: { removable: false }, setup: [], operations: [], thread };
      if (!registered) return base;
      const p = create(ProjectSchema, world.projectMsg(registered));
      if (!c.git) return c.missing ? base : { ...base, main: true, state: "not-git" };
      const w = p.worktrees.find((x) => x.path === c.path);
      return w ? { ...worktree(world, c.projectId, w, new Set(registered.goneRemote)), thread } : base;
    });
  return { items, ...(m.workspaceId && { workspace: { id: m.workspaceId, ...(m.workspaceName && { name: m.workspaceName }), ...(m.workspaceDir && { dir: m.workspaceDir }), strays: [] } }) };
}

/** The runs a worktree was set up with: of the last thread it was made for, and of an action the newest. */
function setup(world: World, path: string): WorktreeSetup[] {
  const runs = world.actions.list("").runs.filter((r) => r.trigger === ActionRunTrigger.WORKTREE_CREATE && r.worktreePath === path);
  const last = runs.filter((r, i) => r.threadId === runs[0]?.threadId && runs.findIndex((x) => x.actionId === r.actionId) === i);
  return last.reverse().map((r) => ({
    action: r.actionName ?? "", state: runState(r), exitCode: r.exitCode,
  }));
}

/** A mock checkout always has a status: one whose read failed keeps what the mock started with. */
function worktree(world: World, project: string, w: WorktreeMessage, gone: ReadonlySet<string>): Worktree {
  const st = w.status;
  return {
    project, path: w.path, main: w.isMain, managed: w.managed,
    ...(w.branch && { branch: w.branch }),
    ...(w.head && { head: w.head }),
    state: !st ? "loading" : st.error ? "stale" : "current",
    ...(st?.error && { error: st.error, readAt: new Date(world.startedAt).toISOString() }),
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
    cleanup: { removable: w.mergedClean, reason: w.cleanupReason },
    setup: setup(world, w.path),
    operations: [],
  };
}
