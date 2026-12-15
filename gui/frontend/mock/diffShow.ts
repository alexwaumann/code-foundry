/** diff.show: the checkout's Diff tab, for a page (internal/pageop/diff_show.go). */
import { ConnectError } from "@connectrpc/connect";
import type { CommandTypes, DiffSource, DiffSourceKind } from "../src/pagelib/operations";
import { checkSource } from "./files";
import { checkout, EMPTY_TREE, source } from "./gitCompare";
import type { World } from "./world";

type DiffShowArgs = CommandTypes["diff.show"][0];

/** Why git.compare would not take a side either. */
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
export function diffRefused(a: DiffShowArgs, isRepoPath: (path: string) => boolean): string | false {
  if (!a.projectId || !a.worktree) return "expected a project's id and the path of one of its checkouts";
  return (a.base && sideRefused(a.base)) || (a.head && sideRefused(a.head)) ||
    (!!a.path && !isRepoPath(a.path.replace(/\/$/, "")) && "path is a file of the comparison, relative to the checkout");
}

/** sideParam: a side as the Diff tab's param has it, "" for the one that a tab without the param compares. */
function sideParam({ kind, ref = "" }: DiffSource, without: DiffSourceKind): string {
  if (kind === without) return "";
  if (kind === "ref" || kind === "empty") return `ref:${kind === "empty" ? EMPTY_TREE : ref}`;
  return kind === "working-tree" ? "working" : kind === "index" ? "staged" : kind;
}

export function diffTabOf(world: World, a: DiffShowArgs): { title: string; params: Record<string, string> } {
  checkout(world, a);
  return {
    // The mock has no plugin's page: a trusted file's tab has no thread, whose own checkout it could be.
    title: `Diff · ${world.projects.get(a.projectId)?.name ?? ""}`,
    params: {
      project: a.projectId, worktree: a.worktree,
      ...(a.base && { base: sideParam(a.base, "merge-base") }),
      ...(a.head && { head: sideParam(a.head, "working-tree") }),
      ...(a.path && { path: a.path, oldPath: "", seq: String(Date.now()) }),
    },
  };
}
