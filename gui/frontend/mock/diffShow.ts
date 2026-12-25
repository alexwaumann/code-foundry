/** diff.open of a checkout: its Diff tab, for a page (internal/pageop/diff_open.go, diff_show.go). */
import { Code, ConnectError } from "@connectrpc/connect";
import { comparedPath, isRepoPath } from "../src/lib/repoPath";
import type { CommandTypes, DiffSource, DiffSourceKind } from "../src/pagelib/operations";
import { checkSource } from "./files";
import { checkout, EMPTY_TREE, sideOf, source } from "./gitCompare";
import { pageReadRefused } from "./pageReadFailed";
import type { World } from "./world";

type DiffOpenArgs = CommandTypes["diff.open"][0];

/** A side as diff.open names it, or why it is refused. */
function sideNamed(name: string | undefined, def: DiffSourceKind): DiffSource | string | undefined {
  if (!name) return undefined;
  try {
    return sideOf(name, def);
  } catch (err) {
    if (err instanceof Error) return err.message;
    throw err;
  }
}

/** Why diff.get would not take a side either. */
function sideRefused(side: DiffSource): string {
  try {
    checkSource(source(side));
    return "";
  } catch (err) {
    if (err instanceof ConnectError) return err.rawMessage.replace(/^invalid argument: /, "");
    throw err;
  }
}

/** Normalize, as why it is refused. */
export function diffRefused(a: DiffOpenArgs): string | false {
  const checkout = !!a.project || !!a.worktree, pr = !!a.repo || !!a.number;
  if (checkout && pr) return "expected a checkout (project and worktree) or a pull request (repo and number), not both";
  if (!checkout && !pr) return "expected a checkout (project and worktree) or a pull request (repo and number)";
  if ((a.path?.length ?? 0) > 1) return "path is one file: the tab lists the whole comparison";
  const path = a.path?.[0];
  const mark = markRefused(a, !!path);
  if (mark) return mark;
  if (a.commit && (a.base || a.head)) return "commit is both sides, the commit and its parent: not with base or head";
  if (pr) {
    if (a.base || a.head || a.commit) return "a pull request's diff is all of it: base, head and commit are a checkout's";
    return !!path && !isRepoPath(path) && "expected a repository-relative file path";
  }
  if (!a.project || !a.worktree) return "expected a project's id and the path of one of its checkouts";
  const sides = [sideNamed(a.base, "merge-base"), sideNamed(a.head, "working-tree")];
  const bad = sides.find((s) => typeof s === "string");
  if (typeof bad === "string") return bad;
  const commit = a.commit ? sideRefused({ kind: "ref", ref: a.commit }) : "";
  return sides.map((s) => s && typeof s !== "string" && sideRefused(s)).find(Boolean) || commit || (!!path && (comparedPath(path).refused ?? false));
}

/** lineMark.check: why a line cannot be marked. */
function markRefused({ line = 0, endLine = 0, side }: DiffOpenArgs, oneFile: boolean): string {
  if (line < 0 || endLine < 0) return "a line is counted from 1";
  if (line > 0 && !oneFile) return "line is a line of one file: give it with path";
  if (endLine > 0 && endLine < line) return "endLine is the last line of a range that begins at line, so from line on";
  if (line === 0 && (endLine > 0 || side)) return "endLine and side go with line";
  return "";
}

/** lineMark.mark: the line a diff tab opens at, "" taking away the open tab's. */
export function markParams({ line = 0, endLine = 0, side }: DiffOpenArgs): Record<string, string> {
  return { line: line > 0 ? String(line) : "", endLine: line > 0 && endLine > line ? String(endLine) : "", side: line > 0 && side === "base" ? "base" : "" };
}

/** sideParam: a side as the Diff tab's param has it, "" for the one that a tab without the param compares. */
function sideParam({ kind, ref = "" }: DiffSource, without: DiffSourceKind): string {
  if (kind === without) return "";
  if (kind === "ref" || kind === "empty") return `ref:${kind === "empty" ? EMPTY_TREE : ref}`;
  return kind === "working-tree" ? "working" : kind === "index" ? "staged" : kind;
}

export function diffTabOf(world: World, a: DiffOpenArgs): { title: string; params: Record<string, string> } {
  const at = { project: a.project ?? "", worktree: a.worktree ?? "" };
  checkout(world, at);
  const path = a.path?.[0] && comparedPath(a.path[0]).path;
  const commit = a.commit ? commitSides(world, at, a.commit) : undefined;
  return {
    // The mock has no plugin's page: a trusted file's tab has no thread, whose own checkout it could be.
    title: `Diff · ${world.projects.get(at.project)?.name ?? ""}`,
    params: {
      ...at,
      ...(a.base && { base: sideParam(sideOf(a.base, "merge-base"), "merge-base") }),
      ...(a.head && { head: sideParam(sideOf(a.head, "working-tree"), "working-tree") }),
      ...(commit && { commit: commit.head, base: `ref:${commit.base}`, head: `ref:${commit.head}` }),
      ...(path && { path, oldPath: "", seq: String(Date.now()), ...markParams(a) }),
    },
  };
}

/** diffShow.commitSides: the commit and its first parent as SHAs, the empty tree for a root commit. */
function commitSides(world: World, at: { project: string; worktree: string }, commit: string): { base: string; head: string } {
  const files = world.files;
  if (!files) throw new ConnectError("no comparisons here", Code.Unimplemented);
  const ref = (r: string) => source({ kind: "ref", ref: r });
  let m = files.compare(at.project, at.worktree, ref(`${commit}^`), ref(commit));
  if (m.error) m = files.compare(at.project, at.worktree, ref(EMPTY_TREE), ref(commit));
  if (m.error) throw pageReadRefused(`${commit} names no commit in this checkout`);
  return { base: m.base?.sha ?? "", head: m.head?.sha ?? "" };
}
