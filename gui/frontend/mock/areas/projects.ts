/**
 * Projects, workspaces, worktrees and git operations.
 *
 * This area's commands and RPCs, laid over what mock/world.ts and mock/server.ts serve
 * (mock/areas/index.ts): the project.* commands and ProjectService here, as
 * internal/command/commands_project*.go and internal/api/project*.go; git operations in
 * ./projectGitOps.ts; workspaces in ./projectWorkspaces.ts; the stores' rules and words in
 * ./projectRules.ts. Project, worktree and workspace state stays World's.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import type { UiContext } from "../../src/gen/codefoundry/v1/command_pb";
import { cloneNow } from "../clone";
import { verb, type CommandEntry } from "../command";
import { createProject, deleteProject, publishProject } from "../create";
import { CommandError } from "../errors";
import { HOME } from "../filesystem";
import { tildePath } from "../requests";
import { givenArg } from "../invoke";
import type { InvokeOut } from "../gitops";
import { appDialog, dialogAnswered, NothingToAsk } from "../appDialogs";
import { addProjectDialog } from "./projectAddDialog";
import type { WorktreeListResult } from "../../src/pagelib/operations";
import { formatCheckouts, formatWorktrees } from "./lifecycleWords";
import { cleanedWorktrees } from "../publicRecords";
import { renameProjectIn } from "../projectRename";
import { setIncludeIgnoredIn } from "../includeIgnored";
import { withProjectUndo } from "./projectUndo";
import { showsToast, undoPrincipal } from "../undoCaller";
import { ConfirmNeeded, mergedClean, type MockProject, type MockWorktree, type World } from "../world";
import type { AreaCommands } from "./area";
import { fetchOp, gitOpResult, gitOpsCommands, notGit, whyNotGit } from "./projectGitOps";
import { describe, projectNamer, workspaceCommands, workspaceOut } from "./projectWorkspaces";
import { noProject, noWorktree, notGitRepository, validBranchName, within } from "./projectRules";


const base = (p: string) => p.replace(/\/+$/, "").split("/").pop() ?? p;
const plural = (n: number, what: string) => `${String(n)} ${what}${n === 1 ? "" : "s"}`;
const commits = (n: number) => plural(n, "commit");

// ---- the project store --------------------------------------------------------------

function projectOf(world: World, id: string): MockProject {
  const p = world.projects.get(id);
  if (!p) throw noProject(id);
  return p;
}

function requireGit(p: MockProject): void {
  if (p.git === false) throw notGitRepository(p.name);
}

/** A change to project id: the message, and the project as project.list has it now, without its activity (publicrecord.Project). */
async function projectOut(world: World, message: string, id: string): Promise<InvokeOut> {
  const { items } = (await world.operationResult("project.list", { project: id })) as { items: Record<string, unknown>[] };
  const record = { ...items[0] };
  delete record.activity;
  return { message, resultJson: JSON.stringify(record) };
}

/** Status.HasUncommitted. */
function uncommitted(w: MockWorktree): boolean {
  const st = w.status;
  return st.dirty || st.staged + st.modified + st.untracked + (st.conflicted ?? 0) > 0;
}

/** Commits a worktree's branch has that its base lacks (0 when merged or landed as a copy). */
function unmerged(w: MockWorktree): number {
  return w.baseMerged ? 0 : (w.status.baseAhead ?? 0);
}

/** The base the store compares a branch with. */
const mergeBase = (p: MockProject, w?: MockWorktree) => w?.status.baseRef || (p.remotes.includes("origin") ? `origin/${p.defaultBranch}` : p.defaultBranch);

/** UncommittedError: a removal git refused only for uncommitted work. */
class UncommittedError extends CommandError {
  constructor(readonly worktrees: { projectId: string; w: MockWorktree }[]) {
    super("refused", `uncommitted changes in ${worktrees.map((x) => x.w.path).join(", ")}; commit them or remove with --force`);
  }
}

/** Store.CreateWorktree. */
function createWorktree(world: World, o: { projectId: string; branch: string; base: string; fromOrigin?: string }): { project: MockProject; w: MockWorktree } {
  const project = projectOf(world, o.projectId);
  requireGit(project);
  if (o.branch === "") throw new CommandError("invalid", "invalid argument: branch is required");
  if (!validBranchName(o.branch)) throw new CommandError("invalid", `invalid argument: invalid branch name "${o.branch}"`);
  const path = world.worktreePathFor(project, o.branch);
  if (project.worktrees.some((w) => w.path === path)) throw new CommandError("refused", `failed precondition: ${path} already exists`);
  // requireFree's Lstat: a folder name past the file system's 255 bytes.
  if (new TextEncoder().encode(path.slice(path.lastIndexOf("/") + 1)).length > 255) throw new CommandError("refused", `failed precondition: check ${path}: lstat ${path}: file name too long`);
  const on = project.worktrees.find((w) => w.branch === o.branch && !w.detached);
  if (on) {
    throw new CommandError("refused", `failed precondition: git worktree add ${path} ${o.branch} (in ${project.path}): exit 128: Preparing worktree (checking out '${o.branch}')\nfatal: '${o.branch}' is already used by worktree at '${on.path}'`);
  }
  // A new branch starts at the base's start point, which a ref must name (git worktree add -b fails otherwise).
  const refs = world.listRefs(project.id).refs;
  if (!(project.branches ?? []).includes(o.branch) && !(o.base === "" && refs.includes(`origin/${o.branch}`))) {
    const at = world.startPoint(project, o.base, world.baseFromOrigin(o.fromOrigin));
    const ref = at.start.startsWith("origin/") ? at.start.slice("origin/".length) : at.start;
    const known = project.worktrees.some((w) => w.branch === ref || (at.start.length >= 4 && w.head.startsWith(at.start.toLowerCase()))) || (project.branches ?? []).includes(at.start) || refs.includes(at.start);
    if (!known) throw new CommandError("refused", `failed precondition: git worktree add --no-track -b ${o.branch} ${path} ${at.start} (in ${project.path}): exit 128: fatal: invalid reference: ${at.start}`);
  }
  // Its status compares with origin's default branch; a repository without origin has none.
  const w = world.addWorktree(project, o.branch, project.remotes.includes("origin") ? `origin/${project.defaultBranch}` : "");
  project.branches = (project.branches ?? []).filter((b) => b !== o.branch);
  return { project, w };
}

/** Store.RemoveWorktree, with the API's hold check (cleanupHold) and delete-branch. */
function removeWorktree(world: World, o: { projectId: string; path: string; deleteBranch: boolean; force: boolean }): void {
  const project = projectOf(world, o.projectId);
  requireGit(project);
  const path = o.path.length > 1 ? o.path.replace(/\/+$/, "") : o.path;
  const w = project.worktrees.find((x) => x.path === path);
  if (!w) throw noWorktree(o.path, project.name);
  if (w.isMain) throw new CommandError("invalid", "invalid argument: cannot remove the main worktree");
  if (!o.force) {
    const held = world.cleanupHold(path);
    if (held) throw new CommandError("refused", `failed precondition: worktree ${path} is in use: ${held}; --force removes it anyway${uncommitted(w) ? ", deleting its uncommitted changes" : ""}`);
    if (uncommitted(w)) throw new UncommittedError([{ projectId: project.id, w }]);
  }
  world.dropWorktree(path);
  const branch = w.detached ? "" : w.branch;
  if (!branch) return;
  const n = unmerged(w);
  if (o.deleteBranch && (o.force || n === 0)) return;
  // The branch stays a local branch (ListRefs lists it).
  project.branches = [...new Set([...(project.branches ?? []), branch])];
  if (o.deleteBranch) {
    throw new CommandError("refused", `failed precondition: worktree removed, but kept branch ${branch}: it has ${commits(n)} not in ${mergeBase(project, w)} (code-foundry git branch delete ${branch} --project ${project.id} --force deletes it)`);
  }
}

/** Project.DeleteBranch: the store's, with what becomes of the open pull requests based on origin's branch. */
function deleteBranch(
  world: World,
  o: { projectId: string; branch: string; force: boolean; remote: boolean },
): { localDeleted: boolean; remoteDeleted: boolean; movedPullRequests: number[]; movedTo: string; closedPullRequests: number[]; localCommit: string; remoteCommit: string } {
  const project = projectOf(world, o.projectId);
  requireGit(project);
  const b = o.branch;
  if (b === "" || b.startsWith("-") || !validBranchName(b)) throw new CommandError("invalid", `invalid argument: invalid branch name "${b}"`);
  if (b === project.defaultBranch) throw new CommandError("invalid", `invalid argument: ${b} is the default branch of ${project.name}`);
  const wt = project.worktrees.find((w) => w.branch === b && !w.detached);
  const local = wt !== undefined || (project.branches ?? []).includes(b);
  let remote = false;
  if (o.remote) {
    if (!project.remotes.includes("origin")) throw new CommandError("refused", `failed precondition: ${project.name} has no origin remote`);
    remote = world.listRefs(project.id).refs.includes(`origin/${b}`);
  }
  if (!o.force && wt) {
    const n = unmerged(wt);
    if (n > 0) throw new CommandError("refused", `failed precondition: branch ${b} has ${commits(n)} not in ${mergeBase(project, wt)}; --force deletes it anyway`);
  }
  if (local) {
    if (wt) throw new CommandError("refused", `failed precondition: git branch -D ${b} (in ${project.path}): exit 1: error: cannot delete branch '${b}' used by worktree at '${wt.path}'`);
    project.branches = (project.branches ?? []).filter((x) => x !== b);
  }
  if (remote) project.goneRemote = [...(project.goneRemote ?? []), `origin/${b}`];
  // Who watches the branches looks again, and a checkout that follows this one shows that it is gone.
  world.checkoutReads.publish("");
  if (remote) for (const w of project.worktrees) if (w.status.upstream === `origin/${b}`) world.setCheckoutStatus(w.path, () => ({ ahead: 0, behind: 0 }));
  if (!local && !remote) throw new CommandError("notfound", `not found: no branch ${b} in ${project.name} ${o.remote ? "locally or on origin" : "locally"}`);
  const based = remote && project.githubSlug ? world.gh.prDetails.branchDeleted(project.githubSlug, b, project.defaultBranch, o.force) : [];
  // The commits it was at, at which its undo makes it again.
  const tips = { localCommit: local ? tipOf(b) : "", remoteCommit: remote ? tipOf(b) : "" };
  return {
    localDeleted: local,
    remoteDeleted: remote,
    ...tips,
    ...(o.force ? { movedPullRequests: [], movedTo: "", closedPullRequests: based } : { movedPullRequests: based, movedTo: based.length > 0 ? project.defaultBranch : "", closedPullRequests: [] }),
  };
}

/** The commit a branch of the mock is at: made up, the same for a name (the mock keeps no commits). */
function tipOf(branch: string): string {
  let h = 0;
  for (const c of branch) h = (h * 31 + (c.codePointAt(0) ?? 0)) >>> 0;
  return h.toString(16).padStart(8, "0").repeat(5);
}

/**
 * out with git.branch.delete's undo (commands_project_branch_undo.go): a part for each place the
 * branch went from, made again at the commit it was at, and left where one of that name is there
 * again. What the delete did on GitHub stays.
 */
function withBranchUndo(world: World, ctx: UiContext | undefined, a: Record<string, string>, res: { localCommit: string; remoteCommit: string }, out: InvokeOut): InvokeOut {
  const projectId = a.project ?? "", branch = a.branch ?? "";
  const parts = [...(res.localCommit ? [{ id: branch, commit: res.localCommit, originCommit: "" }] : []), ...(res.remoteCommit ? [{ id: `origin/${branch}`, commit: "", originCommit: res.remoteCommit }] : [])];
  if (parts.length === 0) return out;
  const remote = a.remote === "true";
  const label = `Deleted branch “${branch}”${remote ? " here and on origin" : ""}`;
  const loses = !remote ? "" : a.force === "true" ? "Pull requests that GitHub closed with it stay closed" : "Pull requests moved off it stay where they went";
  const undoJson = world.undos.record(undoPrincipal(ctx), "git.branch.delete", label, () => {
    const done: string[] = [], refused: { part: string; code: string; error: string }[] = [];
    for (const p of parts) {
      try {
        restoreBranch(world, { projectId, branch, commit: p.commit, originCommit: p.originCommit });
        done.push(p.id);
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        refused.push({ part: p.id, code: why.includes("exists again") ? "changed" : "failed", error: why });
      }
    }
    return Promise.resolve({ done, refused });
  }, { class: "compensating", loses });
  return undoJson ? { ...out, undoJson } : out;
}

/** Store.RestoreBranch: the branch made again where a commit is given, unless one of that name is there again. */
function restoreBranch(world: World, o: { projectId: string; branch: string; commit: string; originCommit: string }): { local: boolean; remote: boolean } {
  const project = projectOf(world, o.projectId);
  requireGit(project);
  const b = o.branch;
  if (b === "" || b.startsWith("-") || !validBranchName(b)) throw new CommandError("invalid", `invalid argument: invalid branch name "${b}"`);
  if (o.commit && (project.branches?.includes(b) || project.worktrees.some((w) => w.branch === b && !w.detached))) {
    throw new CommandError("refused", `failed precondition: ${b} exists again here; nothing changed`);
  }
  if (o.originCommit) {
    if (!project.remotes.includes("origin")) throw new CommandError("refused", `failed precondition: could not read origin's branches; nothing changed`);
    if (world.listRefs(project.id).refs.includes(`origin/${b}`)) throw new CommandError("refused", `failed precondition: ${b} exists again on origin; nothing changed`);
    project.goneRemote = (project.goneRemote ?? []).filter((r) => r !== `origin/${b}`);
  }
  if (o.commit) project.branches = [...(project.branches ?? []), b];
  world.checkoutReads.publish("");
  return { local: o.commit !== "", remote: o.originCommit !== "" };
}

/** Store.Refresh: one project (unknown: NotFound) or all; each git project's main worktree published with a fresh refreshed_at. */
function refresh(world: World, id: string): void {
  const p = projectOf(world, id);
  if (p.git === false) return;
  const main = p.worktrees.find((w) => w.isMain);
  if (main) world.projectEvents.publish({ event: { case: "worktreeUpdated", value: world.worktreeMsg(p.id, main) } });
}

/** git.fetch --project (fetchProject): a fetch in its main checkout if it has a remote, then its status read again. */
async function fetchProject(world: World, id: string): Promise<InvokeOut> {
  if (!id) throw new CommandError("invalid", "invalid argument: project: name a worktree or a project");
  const p = world.projects.get(id);
  const main = p && p.git !== false && p.remotes.length > 0 ? (p.worktrees.find((w) => w.isMain)?.path ?? p.path) : "";
  let fetched: InvokeOut | undefined;
  let failed: Error | undefined;
  if (main) {
    try {
      fetched = gitOpResult(await fetchOp(world, main));
    } catch (err) {
      failed = err instanceof Error ? err : new Error(String(err));
    }
  }
  refresh(world, id);
  if (failed !== undefined) throw failed;
  const name = p?.name ?? id;
  if (!fetched) return { message: `read the status of ${name} again`, resultJson: "" };
  return { ...fetched, message: `${fetched.message}; read the status of ${name} again` };
}

/**
 * project.remove: first the worktrees the app made that are clean and that no
 * thread, terminal or workspace holds (WithBeforeUnregister), then the project.
 */
function unregister(world: World, id: string, held = false): void {
  const project = projectOf(world, id);
  if (project.git !== false && !held) {
    for (const w of [...project.worktrees]) {
      if (!w.isMain && mergedCleanOrClean(w) && !world.cleanupHold(w.path)) world.dropWorktree(w.path);
    }
  }
  world.removeProject(id);
}

/** What a project's removal loses, as its plan says (command.ProjectRemoval): "" when nothing runs. */
function removalLoses(n: { running: number; terminals: number }): string {
  if (n.running > 0 && n.terminals > 0) return "Its running actions and open terminals were stopped";
  if (n.running === 1) return "Its running action was stopped";
  if (n.running > 1) return "Its running actions were stopped";
  if (n.terminals === 1) return "Its open terminal was closed";
  if (n.terminals > 1) return "Its open terminals were closed";
  return "";
}

/** The archived verdict's "may go": made by the app, on a branch, nothing uncommitted (merged or not). */
function mergedCleanOrClean(w: MockWorktree): boolean {
  return mergedClean(w) || (managedWorktree(w) && !w.detached && w.branch !== "" && !uncommitted(w) && !w.status.operation && !w.status.error);
}

function managedWorktree(w: MockWorktree): boolean {
  return w.managed ?? w.path.startsWith(`${HOME}/.code-foundry/worktrees/`);
}

/** changeCounts: "2 modified, 1 untracked", or "uncommitted changes". */
function changeCounts(w: MockWorktree): string {
  const st = w.status;
  const parts = (
    [
      [st.staged, "staged"],
      [st.modified, "modified"],
      [st.untracked, "untracked"],
      [st.conflicted ?? 0, "conflicted"],
    ] as const
  )
    .filter(([n]) => n > 0)
    .map(([n, what]) => `${String(n)} ${what}`);
  return parts.length > 0 ? parts.join(", ") : "uncommitted changes";
}

/** deleteWorkConfirm: the second stage of a removal git refused for uncommitted work. */
function deleteWorkConfirm(command: string, wts: MockWorktree[], what: string): ConfirmNeeded {
  const label = (w: MockWorktree) => w.branch || base(w.path);
  let message: string;
  const w0 = wts[0];
  if (wts.length === 1 && w0) {
    message = `The worktree of ${label(w0)} at ${w0.path} has uncommitted work: ${changeCounts(w0)}.\n\nRemoving ${what} deletes that work for good. Delete it?`;
  } else {
    message = `${String(wts.length)} worktrees have uncommitted work:${wts.map((w) => `\n- ${label(w)} at ${w.path}: ${changeCounts(w)}`).join("")}\n\nRemoving ${what} deletes that work for good. Delete it?`;
  }
  return new ConfirmNeeded(command, "Delete Uncommitted Work", message, "Delete", { force: "true" });
}

// ---- project.add, workspace.new --root -------------------------------------------

/** gh.ParseRepoRef: owner/repo or an https://github.com URL. */
function parseRepoRef(ref: string): { owner: string; name: string } {
  const s = ref.trim();
  const want = "use owner/repo or https://github.com/owner/repo";
  const invalid = (msg: string) => new CommandError("invalid", `invalid argument: ${msg}`);
  if (s === "") throw invalid(`no repository given; ${want}`);
  if (s.startsWith("git@") || s.toLowerCase().startsWith("ssh://")) throw invalid(`SSH URLs are not supported; ${want}`);
  const segments = (p: string) => (p.split(/[?#]/)[0] ?? "").split("/").filter(Boolean);
  const isGitHub = (h: string) => ["github.com", "www.github.com"].includes(h.toLowerCase());
  let segs: string[];
  const scheme = s.indexOf("://");
  if (scheme >= 0) {
    if (s.slice(0, scheme).toLowerCase() !== "https") throw invalid(`only https:// URLs are supported; ${want}`);
    let u: URL;
    try {
      u = new URL(`https://${s.slice(scheme + 3)}`);
    } catch {
      throw invalid(`not a URL: "${s}"`);
    }
    if (!isGitHub(u.host)) throw invalid(`only github.com repositories are supported, not ${u.host}`);
    segs = segments(u.pathname);
  } else {
    segs = segments(s);
    if (segs.length > 0 && (segs[0] ?? "").includes(".")) {
      if (!isGitHub(segs[0] ?? "")) throw invalid(`only github.com repositories are supported, not ${segs[0] ?? ""}`);
      segs = segs.slice(1);
    } else if (segs.length !== 2 || /[ \t]/.test(s)) {
      throw invalid(`"${s}" is not owner/repo; ${want}`);
    }
  }
  if (segs.length < 2) throw invalid(`"${s}" does not name a repository; ${want}`);
  const owner = segs[0] ?? "";
  const name = (segs[1] ?? "").replace(/\.git$/, "");
  const slug = `${owner}/${name}`.toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9-]{0,38})\/[a-z0-9._-]{1,100}$/.test(slug) || slug.endsWith("/.") || slug.endsWith("/..")) throw invalid(`"${owner}/${name}" is not a valid owner/repo`);
  return { owner, name };
}

/** freeWorkspaceName: the folder's name, else "<name> 2", … (any case; not the keyword); 100 bytes at most. */
function freeWorkspaceName(raw: string, taken: (n: string) => boolean): string {
  let name = raw.replace(/\p{Cc}/gu, " ").trim();
  if (name === "" || name === "." || name === "/") name = "Workspace";
  const free = (n: string) => !taken(n) && n.toLowerCase() !== "workspace";
  const bytes = (s: string) => Buffer.byteLength(s, "utf8");
  if (bytes(name) <= 100 && free(name)) return name;
  for (let n = 2; ; n++) {
    const suffix = ` ${String(n)}`;
    let cut = name;
    // Whole code points only: a low surrogate goes with its pair.
    while (bytes(cut) > 100 - suffix.length) cut = cut.slice(0, /[\uDC00-\uDFFF]$/.test(cut) ? -2 : -1);
    const c = cut.trim() + suffix;
    if (free(c)) return c;
  }
}

/** addFolderAsWorkspace. Test control: a child repository named "broken" fails to register. */
function addFolderAsWorkspace(world: World, folder: string, given = "", primary = ""): Promise<InvokeOut> {
  const ins = world.inspectFolder(folder);
  const dir = ins.path;
  if (ins.isRepo) throw new CommandError("refused", `${dir} is a git repository: add it as a project (\`code-foundry project add ${dir}\`)`);
  const known = new Map<string, MockProject>();
  for (const p of world.projectsInOrder()) {
    known.set(p.path, p);
    if (p.path && within(p.path, dir)) throw new CommandError("refused", `${dir} is inside project ${p.name} (${p.path}), so it cannot be a workspace's root`);
  }
  const children = ins.childRepos;
  if (children.length === 0 && dir === HOME) throw new CommandError("refused", "your home directory cannot be a workspace's root (its .claude is your own Claude config); pick a folder inside it");
  if (children.length === 0) throw new CommandError("refused", `no git repositories directly inside ${dir}: add it as a project (\`code-foundry project add ${dir}\`)`);
  const knownIds = new Set([...known.values()].map((p) => p.id));
  const ids: string[] = [];
  const added: string[] = [];
  const reused: string[] = [];
  const failed: string[] = [];
  for (const c of children) {
    let p = known.get(c.path);
    if (!p) {
      if (c.name === "broken") {
        failed.push(`${c.name}: permission denied`);
        continue;
      }
      p = world.registerFolder(c.path);
    }
    if (ids.includes(p.id)) continue;
    ids.push(p.id);
    (knownIds.has(p.id) ? reused : added).push(p.name);
  }
  if (failed.length > 0) {
    let msg = `could not add ${String(failed.length)} of ${String(children.length)} repositories in ${dir} (${failed.join("; ")}); no workspace was made`;
    if (added.length > 0) msg += `; added and kept as projects: ${added.join(", ")}`;
    throw new CommandError("refused", msg);
  }
  const name = projectNamer(world);
  const rooted = world.workspaceList().find((w) => w.rootPath === dir);
  if (rooted) {
    const missing = ids.filter((id) => !rooted.members.includes(id));
    const w = missing.length > 0 ? world.editWorkspace(rooted.id, { remove: [], add: missing }) : rooted;
    const joined = missing.map(name);
    let msg = `workspace ${describe(world, w)} already has this folder as its root and every repository inside`;
    if (joined.length > 0) msg = `added ${joined.join(", ")} to workspace ${describe(world, w)}, which already has this folder as its root`;
    if (added.length > 0) msg += `; new projects: ${added.join(", ")}`;
    return workspaceOut(world, msg, w);
  }
  const taken = new Set(world.workspaceList().map((w) => w.name.toLowerCase()));
  const w = world.addWorkspace(
    given.trim() || freeWorkspaceName(base(dir), (n) => taken.has(n.toLowerCase())),
    ids,
    { root: dir, primary },
  );
  let msg = `created workspace ${describe(world, w)}`;
  if (reused.length > 0 && added.length === 0) msg += "; every project was already added";
  else if (reused.length > 0) msg += `; added ${plural(added.length, "project")}, ${String(reused.length)} already added (${reused.join(", ")})`;
  return workspaceOut(world, msg, w);
}

/** newproject's nestedIn: another project, or a worktree of one, inside path. */
function nestedIn(world: World, id: string, path: string): { what: string; path: string } | undefined {
  for (const p of world.projects.values()) {
    if (p.id === id) continue;
    if (within(path, p.path)) return { what: `project ${p.name}`, path: p.path };
    for (const w of p.worktrees) if (within(path, w.path)) return { what: `a worktree of project ${p.name}`, path: w.path };
  }
  return undefined;
}

/** newproject.Deletable: directly inside ~/.code-foundry/projects. */
const deletablePath = (path: string) => path.slice(0, path.lastIndexOf("/")) === `${HOME}/.code-foundry/projects`;

// ---- commands -----------------------------------------------------------------------

/** worktree.cleanup's --worktree: the picked worktrees, a path a line (pickedWorktrees). */
function pickedWorktrees(a: Record<string, string>): string[] {
  return (a.worktree ?? "").split("\n").map((p) => p.trim()).filter(Boolean);
}

/** picksGo: refuses a picked worktree that the cleanup would not remove (dry, its dry run). */
function picksGo(dry: { removed: { worktree: { path?: string } }[] }, picked: readonly string[]): void {
  for (const p of picked)
    if (!dry.removed.some((r) => r.worktree.path === p))
      throw new CommandError("invalid", `invalid argument: worktree: ${p} is not one that the cleanup removes now: worktree.list says why it stays, and worktree.delete removes it`);
}

function projectCommands(world: World): CommandEntry[] {
  const hasProject = (ctx: UiContext | undefined) => (ctx?.activeProjectId ?? "") !== "";
  const hasWorktree = (ctx: UiContext | undefined) => (ctx?.activeWorktreePath ?? "") !== "";
  const name = projectNamer(world);
  const git = (ctx: UiContext | undefined) => hasProject(ctx) && !notGit(world, ctx);
  const ctxProject = (ctx: UiContext | undefined) => world.projects.get(ctx?.activeProjectId ?? "");
  addProjectDialog(projectOut);
  // worktree.delete with ask: the window's Remove Worktree dialog, on the worktree as its project has
  // it and what the call says of its branch and holds (commands_project.go removableWorktree).
  appDialog("worktree.delete", {
    view: "worktree.delete", name: "the Remove Worktree dialog", shows: "worktree.list",
    params: (_w, _c, a) => {
      const path = a.worktree ?? "";
      const project = [...world.projects.values()].find((p) => p.worktrees.some((w) => w.path === path));
      if (!project) throw new CommandError("notfound", `${path} is not a worktree of a registered project (code-foundry worktree list)`);
      if (project.worktrees.some((w) => w.path === path && w.isMain))
        throw new CommandError("invalid", `invalid argument: worktree: ${path} is the main checkout of ${project.name}, which worktree.delete does not remove: project.remove stops tracking the project`);
      return { project: project.id, worktree: path, ...(a["delete-branch"] === "true" && { "delete-branch": "true" }), ...(a.force === "true" && { force: "true" }) };
    },
  });
  // worktree.cleanup with ask: the window's Clean Up Worktrees dialog on the project, with the picks;
  // with nothing that would go, no dialog, and ok with none removed (commands_worktree_cleanup.go).
  const nothingToClean = (projectId: string): InvokeOut => ({ message: "No merged worktrees to remove", resultJson: JSON.stringify({ projectId, removed: [] }) });
  appDialog("worktree.cleanup", {
    view: "worktree.cleanup", name: "the Clean Up Worktrees dialog", shows: "worktree.list",
    params: (_w, _c, a) => {
      const dry = world.cleanupWorktreesMsg(a.project ?? "", "", true);
      const picked = pickedWorktrees(a);
      picksGo(dry, picked);
      if (dry.removed.length === 0) throw new NothingToAsk(nothingToClean(dry.projectId));
      return { project: dry.projectId, ...(picked.length > 0 && { worktree: picked.join("\n") }) };
    },
    nothing: (params) => nothingToClean(params.project ?? ""),
  });
  // The folder step (commands_project_locate.go locateStep): the palette at project.locate's folder
  // prompt, for the project a page names.
  appDialog("project.locate", {
    view: "project.locate",
    name: "the folder step",
    shows: "project.list",
    params: (w, c, a) => {
      const id = a.project ?? "";
      if (!id) throw new CommandError("invalid", "name the project whose folder step opens");
      if (givenArg(c, "path")) throw new CommandError("invalid", `argument "path": the folder step does not ask for path: give it without ask`);
      w.locatable(id);
      return { project: id };
    },
  });
  appDialog("project.publish", {
    view: "project.publish",
    name: "the publish dialog",
    shows: "project.list",
    threads: true,
  });
  return [
    verb("project.list", {
      run: async (_ctx, a) => {
        const one = a.project ?? "";
        const ps = one ? [projectOf(world, one)] : world.projectsInOrder();
        const json = JSON.stringify(await world.operationResult("project.list", one ? { project: one } : {}));
        // A folder that cannot be read says why, first (commands_project.go).
        const lines = ps.map((p) => `${p.name} (${p.id}) ${p.path}${p.error ? ` (${p.error})` : p.git === false ? " (no git)" : ""}`);
        return { message: lines.length === 0 ? "no projects" : lines.join("\n"), resultJson: json };
      },
    }),
    verb("worktree.list", {
      run: async (_ctx, a) => {
        // One read, which the text shows and --json is.
        const args = Object.fromEntries(["project", "worktree", "thread"].flatMap((k) => (a[k] ? [[k, a[k]]] : [])));
        const list = (await world.operationResult("worktree.list", args)) as WorktreeListResult;
        const names = new Map([...world.projects.values()].map((p) => [p.id, p.name]));
        const thread = (a.thread ?? "").trim();
        return { message: thread ? formatCheckouts(thread, list, a.cwd ?? "", names) : formatWorktrees(list, a.cwd ?? "", names), resultJson: JSON.stringify(list) };
      },
    }),
    verb("project.remove", {
      when: hasProject,
      // Its undo puts back everything but what runs (Undo.AskedUnlessToast, UndoPlan.Loses): not
      // where the toast offers it, and asked while an action runs or a terminal is open.
      confirmIf: (ctx, a) => !(showsToast(ctx) && undoPrincipal(ctx) !== "" && removalLoses(world.projectRunning(a.project ?? "")) === ""),
      confirm: (_ctx, a) => [
        `Remove “${name(a.project ?? "")}” from Code Foundry?`,
        `Its actions, settings and places in workspaces are deleted. Adding it again does not bring them back. ${world.projects.get(a.project ?? "")?.error ? "Nothing on disk is touched." : "The folder stays where it is."} Threads in it lose their worktree.`,
      ],
      run: (ctx, a) => {
        const id = a.project ?? "";
        const gone = world.removedProject(id);
        const loses = removalLoses(world.projectRunning(id));
        const principal = undoPrincipal(ctx);
        // With an undo, the worktrees it made stay until the undo ends (the mock's never does).
        unregister(world, id, principal !== "");
        const out = `removed project ${id}`;
        const undoJson = world.undos.record(principal, "project.remove", `Removed project “${gone.project.name}”`, () => Promise.resolve(world.restoreProject(gone)), loses ? { class: "compensating", loses } : {});
        return undoJson ? Promise.resolve({ message: out, resultJson: "", undoJson }) : out;
      },
    }),
    // project.remove's way back: the mock's undo restores the project itself, and the internal
    // check refuses every other caller before this runs.
    verb("project.restore", {
      run: () => {
        throw new CommandError("refused", "project.restore runs only as an undo's way back");
      },
    }),
    verb("worktree.new", {
      when: git,
      whyUnavailable: (ctx) => whyNotGit(world, ctx),
      run: async (_ctx, a) => {
        const { project, w } = createWorktree(world, { projectId: a.project ?? "", branch: a.branch ?? "", base: a.base ?? "", fromOrigin: a["base-from-origin"] });
        // The checkout as worktree.list has it.
        const { items } = (await world.operationResult("worktree.list", { project: project.id, worktree: w.path })) as { items: unknown[] };
        return { message: `created worktree ${w.path} on ${w.branch}`, resultJson: JSON.stringify(items[0]) };
      },
    }),
    verb("worktree.delete", {
      when: (ctx) => hasWorktree(ctx) && !notGit(world, ctx),
      whyUnavailable: (ctx) => (hasWorktree(ctx) ? whyNotGit(world, ctx) : "give the worktree"),
      confirm: (_ctx, a) => (a["delete-branch"] === "true" && a.force !== "true" ? `Remove worktree ${a.worktree ?? ""} and delete its branch? This deletes files on disk. A branch with commits not in the default branch is kept.` : ""),
      run: (_ctx, a) => {
        const path = a.worktree ?? "";
        // The worktree names its project.
        const projectId = [...world.projects.values()].find((p) => p.worktrees.some((w) => w.path === path))?.id ?? "";
        if (!projectId) throw new CommandError("notfound", `${path} is not a worktree of a registered project (code-foundry worktree list)`);
        const force = a.force === "true";
        try {
          removeWorktree(world, { projectId, path, deleteBranch: a["delete-branch"] === "true", force });
        } catch (err) {
          if (err instanceof UncommittedError && !force) throw deleteWorkConfirm("worktree.delete", err.worktrees.map((x) => x.w), a["delete-branch"] === "true" ? "the worktree and its branch (merged or not)" : "the worktree");
          throw err;
        }
        return `removed worktree ${path}`;
      },
    }),
    verb("git.branch.delete", {
      when: git,
      whyUnavailable: (ctx) => whyNotGit(world, ctx),
      // Without force only a merged branch goes, which loses nothing: it asks nothing.
      confirmIf: (_ctx, a) => a.force === "true",
      confirm: (_ctx, a) =>
        a.remote === "true"
          ? [`Delete “${a.branch ?? ""}” here and on origin?`, "Its commits that are on no other branch are lost, and open pull requests based on it are closed."]
          : [`Delete “${a.branch ?? ""}”?`, "Its commits that are on no other branch are lost."],
      run: (ctx, a) => {
        const branch = a.branch ?? "";
        const res = deleteBranch(world, { projectId: a.project ?? "", branch, force: a.force === "true", remote: a.remote === "true" });
        const where = [...(res.localDeleted ? ["locally"] : []), ...(res.remoteDeleted ? ["on origin"] : [])];
        let message = `deleted branch ${branch} ${where.join(" and ")}`;
        if (a.remote === "true" && !res.remoteDeleted) message += " (origin did not have it)";
        const numbers = (ns: number[]) => ns.map((n) => `#${String(n)}`).join(", ");
        if (res.movedPullRequests.length > 0) message += `; moved ${numbers(res.movedPullRequests)} to ${res.movedTo}`;
        if (res.closedPullRequests.length > 0) message += `; GitHub closes ${numbers(res.closedPullRequests)}, based on it`;
        const out = {
          message,
          resultJson: JSON.stringify({ branch, local: res.localDeleted, remote: res.remoteDeleted, ...(res.localCommit && { commit: res.localCommit }), ...(res.remoteCommit && { originCommit: res.remoteCommit }) }),
        };
        return Promise.resolve(withBranchUndo(world, ctx, a, res, out));
      },
    }),
    verb("git.branch.restore", {
      when: git,
      whyUnavailable: (ctx) => whyNotGit(world, ctx),
      run: (_ctx, a) => {
        const branch = a.branch ?? "";
        const commit = a.commit ?? "";
        const originCommit = a["origin-commit"] ?? "";
        if (!commit && !originCommit) throw new CommandError("invalid", "invalid argument: commit: give commit, origin-commit or both: the commits git.branch.delete's result names");
        const res = restoreBranch(world, { projectId: a.project ?? "", branch, commit, originCommit });
        const where = [...(res.local ? [`here at ${commit}`] : []), ...(res.remote ? [`on origin at ${originCommit}`] : [])];
        return Promise.resolve({ message: `made branch ${branch} again ${where.join(" and ")}`, resultJson: JSON.stringify({ branch, local: res.local, remote: res.remote }) });
      },
    }),
    verb("git.init", {
      when: (ctx) => hasProject(ctx) && notGit(world, ctx),
      whyUnavailable: (ctx) => (hasProject(ctx) && !notGit(world, ctx) ? "project is already a git repository" : ""),
      run: (_ctx, a) => {
        const p = world.initGit(a.project ?? "");
        return projectOut(world, `initialized git in ${p.name}${p.defaultBranch ? ` on ${p.defaultBranch}` : ""}`, p.id);
      },
    }),
    verb("worktree.cleanup", {
      when: git,
      whyUnavailable: (ctx) => whyNotGit(world, ctx),
      confirm: (_ctx, a) => {
        try {
          const rm = world.cleanupWorktreesMsg(a.project ?? "", "", true).removed;
          const first = rm[0]?.worktree;
          if (first) {
            const label = (w: { branch?: string; path?: string }) => w.branch || base(w.path ?? "");
            const where = rm.map((r) => r.worktree.status?.baseRef ?? "").find(Boolean) ?? "the default branch";
            if (rm.length === 1) return `Remove the merged worktree ${label(first)}? Its work is already in ${where}. The branch is kept.`;
            return `Remove ${String(rm.length)} merged worktrees? Their work is already in ${where}. Branches are kept.` + rm.map((r) => `\n- ${label(r.worktree)} (${r.kind === 2 ? "squash-merged" : "merged"})`).join("");
          }
        } catch {
          // the template, naming the project
        }
        return `Fetch ${name(a.project ?? "")} and remove the worktrees Code Foundry made whose work is already in the default branch? Branches are kept.`;
      },
      run: async (_ctx, a) => {
        const dry = world.cleanupWorktreesMsg(a.project ?? "", "", true);
        const picked = pickedWorktrees(a);
        picksGo(dry, picked);
        const project = projectOf(world, dry.projectId);
        if (project.remotes.includes("origin")) {
          const main = project.worktrees.find((w) => w.isMain)?.path ?? project.path;
          gitOpResult(await fetchOp(world, main));
        }
        // With picks, those alone go, each judged again after the fetch (commands_worktree_cleanup.go).
        let res = picked.length > 0 ? { projectId: dry.projectId, removed: [] } : world.cleanupWorktreesMsg(a.project ?? "", "", false);
        const kept: string[] = [];
        if (picked.length > 0) {
          // Each picked one again, as the rule has it after the fetch: one that it keeps now stays.
          const removed: typeof res.removed = [];
          for (const path of picked) {
            try {
              removed.push(...world.cleanupWorktreesMsg(dry.projectId, path, false).removed);
            } catch (err) {
              if (!(err instanceof ConnectError) || err.code !== Code.FailedPrecondition) throw err;
              kept.push(err.rawMessage);
            }
          }
          res = { projectId: dry.projectId, removed };
        }
        const names = res.removed.map((r) => r.worktree.branch || base(r.worktree.path ?? ""));
        let message = names.length === 0 ? "No merged worktrees to remove" : `Removed ${plural(names.length, "worktree")}: ${names.join(", ")}`;
        if (kept.length > 0) message += `; kept ${kept.join("; ")}`;
        return { message, resultJson: JSON.stringify({ projectId: res.projectId, removed: cleanedWorktrees(res) }) };
      },
    }),
    verb("project.add", {
      run: async (_ctx, a) => {
        if (a.path && a.repo) throw new CommandError("invalid", "invalid argument: repo: give a folder or a repository, not both");
        if (a.from) throw new CommandError("invalid", "names the Add Project dialog's tab: pass it with ask");
        if (a.repo) {
          const { owner, name: repo } = parseRepoRef(a.repo);
          const p = await cloneNow(world, owner, repo);
          return projectOut(world, `cloned ${p.name ?? ""} into ${p.path ?? ""} (${p.id ?? ""})`, p.id ?? "");
        }
        if (a.path) {
          const p = world.registerFolder(a.path);
          return projectOut(world, `registered ${p.name} (${p.id})`, p.id);
        }
        throw new CommandError("invalid", "give a folder or a repository (--repo), or pass ask for the Add Project dialog");
      },
    }),
    dialogAnswered(world),
    verb("project.new", {
      run: (_ctx, a) => {
        const r = createProject(world, a.name ?? "");
        return projectOut(world, `created ${r.name} in ${r.path} (${r.id})`, r.id);
      },
    }),
    verb("project.publish", {
      when: (ctx) => git(ctx) && !(ctxProject(ctx)?.remotes.includes("origin") ?? false),
      whyUnavailable: (ctx) => whyNotGit(world, ctx) || (hasProject(ctx) && ctxProject(ctx)?.remotes.includes("origin") ? "project already has an origin remote" : ""),
      run: async (_ctx, a) => {
        const vis = a.visibility ?? "";
        const id = a.project ?? "";
        if (!a.owner && !vis) throw new CommandError("invalid", "give the owner and the visibility, or pass ask for the app's publish dialog");
        if (!a.owner) throw new CommandError("invalid", "give the owner with the visibility");
        if (!vis) throw new CommandError("invalid", "give the visibility with the owner");
        const r = await publishProject(world, id, a.owner, a.name ?? "", vis);
        const p = projectOf(world, id);
        return projectOut(world, `published ${r.name}${p.githubSlug ? ` to https://github.com/${p.githubSlug}` : ""} (${vis})`, p.id);
      },
    }),
    verb("project.delete", {
      when: (ctx) => hasProject(ctx) && deletablePath(ctxProject(ctx)?.path ?? ""),
      whyUnavailable: (ctx) => (hasProject(ctx) && !deletablePath(ctxProject(ctx)?.path ?? "") ? "project is not in the projects directory; use Remove Project" : ""),
      confirm: (_ctx, a) => {
        const path = world.projects.get(a.project ?? "")?.path ?? "";
        return [`Delete “${name(a.project ?? "")}” and its folder?`, `${path ? tildePath(path) : "Its folder"} goes to the Trash with everything in it. GitHub is not touched.`];
      },
      // Its undo is project.remove's with the folder (commands_project_delete_undo.go): the mock
      // keeps no folder, so the undo brings the project back as project.remove's does. The Add
      // Project dialog's cleanup (untouched) records none.
      run: (ctx, a) => {
        const id = a.project ?? "";
        const named = name(id);
        const untouched = a.untouched === "true";
        const gone = world.removedProject(id);
        const loses = removalLoses(world.projectRunning(id));
        deleteProject(world, id, (path) => nestedIn(world, id, path), untouched);
        const undoJson = untouched ? undefined : world.undos.record(undoPrincipal(ctx), "project.delete", `Deleted project “${gone.project.name}”`, () => Promise.resolve(world.restoreProject(gone)), loses ? { class: "compensating", loses } : {});
        if (!undoJson) return `deleted ${named}: its folder is in the Trash`;
        return Promise.resolve({ message: `deleted ${named}: its folder goes to the Trash when its undo runs out`, resultJson: "", undoJson });
      },
    }),
    verb("project.rename", {
      when: hasProject,
      run: async (ctx, a) => {
        const was = world.projects.get(a.project ?? "")?.name ?? "";
        const r = renameProjectIn(world, a.project ?? "", a.name ?? "");
        const out = await projectOut(world, `renamed project ${r.id} to ${r.name}`, r.id);
        return withProjectUndo(world, ctx, "project.rename", `Renamed “${was}” to “${r.name}”`, { project: r.id, field: "name", before: [was], after: [r.name] }, out);
      },
    }),
    verb("project.locate", {
      when: hasProject,
      run: async (_ctx, a) => {
        // No undo: the way back would name a folder that is gone (commands_project_locate.go).
        const p = world.locateProject(projectOf(world, a.project ?? "").id, a.path ?? "");
        const out = await projectOut(world, `project ${p.name} is in ${p.path}`, p.id);
        return { ...out, resultJson: JSON.stringify({ project: JSON.parse(out.resultJson) as unknown, left: [] }) };
      },
    }),
    verb("project.edit", {
      when: hasProject,
      run: async (ctx, a) => {
        const p = projectOf(world, a.project ?? "");
        const was = [...(p.includeIgnored ?? [])];
        const list = (a["include-ignored"] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
        const set = setIncludeIgnoredIn(world, p.id, list);
        const out = await projectOut(world, set.length > 0 ? `project ${p.name} includes ignored files matching ${set.join(", ")}` : `project ${p.name} includes no ignored files of its own`, p.id);
        return withProjectUndo(world, ctx, "project.edit", `Changed the ignored files that “${p.name}” searches`, { project: p.id, field: "include-ignored", before: was, after: set }, out);
      },
    }),
  ];
}

export const commands: AreaCommands = (world) => [...projectCommands(world), ...gitOpsCommands(world, (id) => fetchProject(world, id)), ...workspaceCommands(world, (root, name, primary) => addFolderAsWorkspace(world, root, name, primary))];
