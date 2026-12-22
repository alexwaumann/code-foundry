import type { CheckoutCommit, DiffCommit, DiffLocation, DiffSource, LocationChange, ResolvedSource, Worktree } from "@cf/view";

const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export const sameSide = (a: DiffSource, b: DiffSource) => a.kind === b.kind && (a.ref ?? "") === (b.ref ?? "");
export const sideKey = ({ kind, ref }: DiffSource) => (ref ? `${kind}:${ref}` : kind);

/** What a side is called. `mergeBase` is the branch that the checkout's one left. */
export function sideName({ kind, ref = "" }: DiffSource | ResolvedSource, mergeBase: string): string {
  switch (kind) {
    case "working-tree": return "Working tree";
    case "index": return "Staged";
    case "empty": return "No files";
    case "merge-base": return ref || mergeBase;
    case "ref": return COMMIT.test(ref) ? ref.slice(0, 7) : ref;
    // A later app can have more kinds. It knows how to compare them.
    default: return ref || kind;
  }
}

/** The branch that a checkout's one left: the remote's default branch, or without one the project's own, unless that is the one checked out. */
export const baseBranch = ({ head, branch, status }: Pick<Worktree, "head" | "branch"> & { status?: { base?: { name: string } } }, defaultBranch: string | undefined) =>
  status?.base?.name ?? (head && defaultBranch && branch !== defaultBranch ? defaultBranch : "HEAD");

/** What a tab shows that nothing was asked of: all that the branch changed, committed or not. */
export const fresh: DiffLocation = { base: { kind: "merge-base" }, head: { kind: "working-tree" }, seq: 0 };

/** `now` after a change, as the app makes it when a page sets one: null is what a new tab has, a path without an `oldPath` has none, and another side leaves the commit. */
export function moved(now: DiffLocation, { base: toBase = now.base, head: toHead = now.head, path, oldPath, commit }: LocationChange): DiffLocation {
  const base = toBase ?? fresh.base, head = toHead ?? fresh.head;
  const file = path === undefined ? { path: now.path, oldPath: now.oldPath } : { path, oldPath };
  const at = commit === undefined && sameSide(base, now.base) && sameSide(head, now.head) ? now.commit : commit;
  return { seq: now.seq, base, head, ...(file.path && { path: file.path }), ...(file.path && file.oldPath && { oldPath: file.oldPath }), ...(at && { commit: at }) };
}

/** To a commit of the list, beside its first parent. Going on to another keeps the way back to where the first one was chosen. */
export function toCommit({ sha: commit, parents: [parent] }: Pick<CheckoutCommit, "sha" | "parents">, { base, head, path, oldPath, commit: from }: DiffLocation): LocationChange {
  return {
    base: parent ? { kind: "ref", ref: parent } : { kind: "empty" },
    head: { kind: "ref", ref: commit },
    path: null,
    commit: { sha: commit, back: from?.back ?? { base, head, ...(path && { path }), ...(oldPath && { oldPath }) } },
  };
}

/** From a commit back to what the tab showed before. */
export const allChanges = ({ back }: DiffCommit): LocationChange => ({ path: null, ...back, commit: null });
