import type { Commit, DiffLocation, DiffSource, LocationChange, ResolvedSource } from "@cf/view";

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

/** What a tab shows that nothing was asked of: all that the branch changed, committed or not. */
export const fresh: DiffLocation = { base: { kind: "merge-base" }, head: { kind: "working-tree" }, seq: 0 };

/** `now` after a change, as the app makes it when a page sets one: null is what a new tab has, and a path without an `oldPath` has none. */
export function moved(now: DiffLocation, { base = now.base, head = now.head, path, oldPath }: LocationChange): DiffLocation {
  const to = path === undefined ? { path: now.path, oldPath: now.oldPath } : { path, oldPath };
  return { seq: now.seq, base: base ?? fresh.base, head: head ?? fresh.head, ...(to.path && { path: to.path }), ...(to.path && to.oldPath && { oldPath: to.oldPath }) };
}

type Sides = Pick<DiffLocation, "base" | "head">;
/** What the tab showed before a commit of the list, for the way back. */
export interface Visit { commit: string; base: DiffSource; back: Pick<DiffLocation, "base" | "head" | "path" | "oldPath"> }

/** A commit beside its first parent. */
export const commitSides = ({ commit, parents: [parent] }: Pick<Commit, "commit" | "parents">): Sides =>
  ({ base: parent ? { kind: "ref", ref: parent } : { kind: "empty" }, head: { kind: "ref", ref: commit } });

/** The visit that the tab is at. Once it has other sides, whoever chose them, the visit is over. */
export const visitAt = (visit: Visit | null, { base, head }: Sides): Visit | null =>
  visit && sameSide(visit.base, base) && head.kind === "ref" && head.ref === visit.commit ? visit : null;

/** Going on to another commit keeps the way back to where the first one was chosen. */
export function visitTo(commit: Commit, from: Visit | null, { base, head, path, oldPath }: DiffLocation): Visit {
  return { commit: commit.commit, base: commitSides(commit).base, back: from?.back ?? { base, head, ...(path && { path }), ...(oldPath && { oldPath }) } };
}
