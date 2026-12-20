import { findWorktree, useProjectsStore } from "@/stores/projects";
import { EMPTY_TREE, type DiffTarget } from "@/surfaces/diffTarget";
import type { CompareSource } from "@/api/compare";
import { useDiffName } from "./diffName";
import { diffTitle, sourceLabel } from "./files";
import { ModelBand } from "./ModelBand";

/** What the app says of a Diff tab whoever draws it: its name in the strip, and which thread framed it. */

const NO_REMOTES: readonly string[] = [];

/** Names the thread that framed the tab, quotes its note, and has the way back to the whole diff. */
export function DiffBand({ target, keep }: { target: DiffTarget; keep: (change: Partial<DiffTarget>) => void }) {
  const { thread = "", heading = "", note = "", paths = [], hide = [] } = target;
  if (!heading && !note && hide.length === 0 && paths.length === 0) return null;
  return (
    <ModelBand
      thread={thread}
      heading={heading}
      note={note}
      paths={paths}
      hidden={hide.length > 0}
      onReveal={() => {
        keep({ hide: [], paths: [] });
      }}
      onDismiss={() => {
        keep({ note: "" });
      }}
    />
  );
}

/**
 * Both for a tab that a plugin's page draws. Nothing is compared for the name: the sides are called
 * what the app's own comparison calls them, which the projects store knows without one: without a
 * remote that is the default branch, unless it is checked out here (detailBase in the daemon's
 * internal/store/project/detail.go).
 */
export function PageFrame({ tabId, tabTitle, target, keep }: { tabId: string; tabTitle: string; target: DiffTarget; keep: (change: Partial<DiffTarget>) => void }) {
  const { project, worktree, base, head, own } = target;
  const remotes = useProjectsStore((s) => s.byId[project]?.remotes) ?? NO_REMOTES;
  const name = useProjectsStore((s) => s.byId[project]?.name ?? project);
  const branch = useProjectsStore((s) => findWorktree(s, project, worktree)?.branch ?? "");
  // "" until the checkout's status was read.
  const mergeBase = useProjectsStore((s) => {
    const tree = findWorktree(s, project, worktree);
    if (!tree?.status.refreshedAtMs) return "";
    const local = s.byId[project]?.defaultBranch;
    return tree.status.baseRef || (tree.head && local && local !== tree.branch ? local : "HEAD");
  });
  const side = (source: CompareSource) => ({ source, label: source.kind === "ref" && source.ref === EMPTY_TREE ? "Empty tree" : sourceLabel(source, mergeBase), sha: "" });
  const sides = { base: side(base), head: side(head) };
  const known = sides.base.label !== "" && sides.head.label !== "";
  useDiffName(tabId, tabTitle, target, known ? diffTitle(sides, { branch, remotes, project: name, own }) : "");
  return <DiffBand target={target} keep={keep} />;
}
