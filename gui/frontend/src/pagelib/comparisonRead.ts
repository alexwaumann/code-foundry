/**
 * The read with which useComparison starts, apart from it: a press that opens a checkout's diff
 * reads the same ahead, with the same arguments, for the page it opens (stores/diffPrefetch.ts).
 * Nothing here reaches the page's client, so the app may import it.
 */
import type { DiffSource } from "./operations";
import type { ComparisonTarget } from "./useComparison";

/** A side as "diff.get" and "diff.file" name it. A ref that has the name of a side's word is the commit it names (~0). */
export function sideName(source: DiffSource): string {
  switch (source.kind) {
    case "working-tree": return "working";
    case "index": return "staged";
    case "merge-base": case "empty": return source.kind;
    default: {
      const ref = source.ref ?? "";
      return /^(?:working|staged|merge-base|empty)$/.test(ref) ? `${ref}~0` : ref;
    }
  }
}

/** The arguments of "diff.get" for target, from `after` on (the first page without). */
export function comparisonRead({ project, worktree, base, head, paths }: ComparisonTarget, after?: string) {
  return { project, worktree, ...(base && { base: sideName(base) }), ...(head && { head: sideName(head) }), ...(paths && { paths: [...paths] }), ...(after !== undefined && { after }) };
}
