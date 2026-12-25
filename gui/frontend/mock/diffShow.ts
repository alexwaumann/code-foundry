/** diff.open of a checkout: its Diff tab, for a page (internal/pageop/diff_open.go, diff_show.go). */
import { ConnectError } from "@connectrpc/connect";
import { comparedPath, isRepoPath } from "../src/lib/repoPath";
import type { CommandTypes, DiffSource, DiffSourceKind } from "../src/pagelib/operations";
import { checkSource } from "./files";
import { checkout, EMPTY_TREE, sideOf, source } from "./gitCompare";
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
  if (pr) {
    if (a.base || a.head) return "a pull request's diff is all of it: base and head are a checkout's";
    return !!path && !isRepoPath(path) && "expected a repository-relative file path";
  }
  if (!a.project || !a.worktree) return "expected a project's id and the path of one of its checkouts";
  const sides = [sideNamed(a.base, "merge-base"), sideNamed(a.head, "working-tree")];
  const bad = sides.find((s) => typeof s === "string");
  if (typeof bad === "string") return bad;
  return sides.map((s) => s && typeof s !== "string" && sideRefused(s)).find(Boolean) || (!!path && (comparedPath(path).refused ?? false));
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
  return {
    // The mock has no plugin's page: a trusted file's tab has no thread, whose own checkout it could be.
    title: `Diff · ${world.projects.get(at.project)?.name ?? ""}`,
    params: {
      ...at,
      ...(a.base && { base: sideParam(sideOf(a.base, "merge-base"), "merge-base") }),
      ...(a.head && { head: sideParam(sideOf(a.head, "working-tree"), "working-tree") }),
      ...(path && { path, oldPath: "", seq: String(Date.now()) }),
    },
  };
}
