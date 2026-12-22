/**
 * git.log, git.commit and git.refs, the pages' reads of a project's commits and branches
 * (internal/pageop/git_log.go, git_commit.go, git_refs.go), over what the Diff tab and its
 * pickers have (MockFiles.compareCommits, World.refsOf).
 */
import { create } from "@bufbuild/protobuf";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import { CompareWorktreeResponseSchema, ListCompareCommitsResponseSchema, type CompareCommit } from "../src/gen/codefoundry/v1/project_pb";
import type { CheckoutCommit, CommitDetails, GitHistory, ProjectRefs, ReadTypes } from "../src/pagelib/operations";
import { asked, checkout, cursor, digest, resolved, source } from "./gitCompare";
import { goQuote } from "./invoke";
import { pageReadFailed, pageReadRefused } from "./pageReadFailed";
import type { World } from "./world";

const PAGE_COMMITS = 500;
const PAGE_REFS = 2000;

const commit = (c: CompareCommit): CheckoutCommit => {
  const at = c.authoredAt && timestampDate(c.authoredAt).toISOString();
  return {
    sha: c.sha, subject: c.subject, author: { name: "Ada Park", email: "ada@example.com" }, ...(at && { authoredAt: at, committedAt: at }),
    shortSha: c.shortSha, parents: c.parent ? [c.parent] : [], shallow: c.shallow,
  };
};

export function gitLog(world: World, a: ReadTypes["git.log"][0]): GitHistory {
  const base = a.base ?? { kind: "merge-base" }, head = a.head ?? { kind: "working-tree" };
  const [from, to] = [source(base), source(head)];
  const { start, id: wanted } = cursor(a.after);
  const files = checkout(world, a);
  return asked(() => {
    // The files on disk and the index stand on HEAD.
    const at = source({ kind: "ref", ref: "HEAD" });
    const onHead = (kind: string) => kind === "working-tree" || kind === "index";
    const sides = create(CompareWorktreeResponseSchema, files.compare(a.project, a.worktree, onHead(base.kind) ? at : from, onHead(head.kind) ? at : to));
    const log = create(ListCompareCommitsResponseSchema, files.compareCommits(a.project, a.worktree, from, to));
    if (log.error) throw pageReadFailed(log.error, "not-found");
    const ends = { base: resolved(base, sides.base?.sha, sides.baseRef), head: resolved(head, sides.head?.sha, sides.baseRef) };
    const commits = head.kind === "empty" ? [] : log.commits;
    const id = digest(JSON.stringify([a.project, ends.base.commit, ends.head.commit, commits.map((c) => c.sha)])).slice(0, 24);
    if (wanted && wanted !== id) throw pageReadFailed("a side is at another commit since the first page", "changed");
    const end = start + PAGE_COMMITS;
    return { ...ends, items: commits.slice(start, end).map(commit), more: end < commits.length, ...(end < commits.length && { next: `${String(end)}.${id}` }), total: commits.length };
  });
}

export function gitCommit(world: World, a: ReadTypes["git.commit"][0]): CommitDetails {
  const files = checkout(world, a);
  return asked(() => {
    const { body, error } = files.compareCommitBody(a.project, a.worktree, a.commit);
    const log = create(ListCompareCommitsResponseSchema, files.compareCommits(a.project, a.worktree, undefined, undefined));
    const found = log.commits.find((c) => c.sha === a.commit);
    if (error || !found) throw pageReadFailed(error || "this commit is not in this checkout", "not-found");
    return { ...commit(found), body: body.trim() };
  });
}

export function gitRefs(world: World, a: ReadTypes["git.refs"][0]): ProjectRefs {
  if (!a.project) throw pageReadRefused("expected a project's id");
  const { start, id: wanted } = cursor(a.after);
  const project = world.projects.get(a.project);
  if (!project) throw pageReadFailed(`no project with the id ${goQuote(a.project)}`, "not-found");
  if (project.error) throw pageReadFailed(`cannot read the project's checkouts: ${project.error}`, "unavailable");
  if (project.git === false) throw pageReadFailed("the project's folder is not a Git repository", "not-found");
  const { local, remote, defaultBranch, defaultRef, committedAt } = world.refsOf(a.project);
  const all = [...local.map((name) => ({ name, remote: false, committedAt: committedAt(name) })), ...remote.map((name) => ({ name, remote: true, committedAt: committedAt(name.slice(name.indexOf("/") + 1)) }))];
  const id = digest(JSON.stringify([a.project, defaultBranch, defaultRef, local, remote])).slice(0, 24);
  if (wanted && wanted !== id) throw pageReadFailed("the project's branches have changed since the first page", "changed");
  const end = start + PAGE_REFS;
  return { ...(defaultBranch && { defaultBranch }), ...(defaultRef && { defaultRef }), items: all.slice(start, end), more: end < all.length, ...(end < all.length && { next: `${String(end)}.${id}` }), total: all.length };
}
