const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
export const sameSide = (a, b) => a.kind === b.kind && (a.ref ?? "") === (b.ref ?? "");
export const sideKey = ({ kind, ref }) => (ref ? `${kind}:${ref}` : kind);
/** What a side is called. `mergeBase` is the branch that the checkout's one left. */
export function sideName({ kind, ref = "" }, mergeBase) {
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
export const fresh = { base: { kind: "merge-base" }, head: { kind: "working-tree" }, seq: 0 };
/** `now` after a change, as the app makes it when a page sets one: null is what a new tab has, and a path without an `oldPath` has none. */
export function moved(now, { base = now.base, head = now.head, path, oldPath }) {
    const to = path === undefined ? { path: now.path, oldPath: now.oldPath } : { path, oldPath };
    return { seq: now.seq, base: base ?? fresh.base, head: head ?? fresh.head, ...(to.path && { path: to.path }), ...(to.path && to.oldPath && { oldPath: to.oldPath }) };
}
/** A commit beside its first parent. */
export const commitSides = ({ commit, parents: [parent] }) => ({ base: parent ? { kind: "ref", ref: parent } : { kind: "empty" }, head: { kind: "ref", ref: commit } });
/** The visit that the tab is at. Once it has other sides, whoever chose them, the visit is over. */
export const visitAt = (visit, { base, head }) => visit && sameSide(visit.base, base) && head.kind === "ref" && head.ref === visit.commit ? visit : null;
/** Going on to another commit keeps the way back to where the first one was chosen. */
export function visitTo(commit, from, { base, head, path, oldPath }) {
    return { commit: commit.commit, base: commitSides(commit).base, back: from?.back ?? { base, head, ...(path && { path }), ...(oldPath && { oldPath }) } };
}
