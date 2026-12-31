/**
 * The text and verdict of a review that an earlier version of the page kept in its draft
 * ("review": a send that failed), for the app's review dialog; nothing for none, or no text.
 */
export function handedReview(kept) {
    if (typeof kept !== "object" || kept === null)
        return {};
    const { body, verdict } = kept;
    if (typeof body !== "string" || !body.trim())
        return {};
    return { body, ...(typeof verdict === "string" && Object.hasOwn(verdicts, verdict) && { verdict: verdict }) };
}
/**
 * The text of a comment that an earlier version of the page kept in its draft ("comment": the
 * page's own comment box), for the app's comment dialog; nothing for none, or no text.
 */
export function handedComment(kept) {
    if (typeof kept !== "object" || kept === null)
        return {};
    const { body } = kept;
    return typeof body === "string" && body.trim() ? { body } : {};
}
/** What the Review button says of the user's own review. */
export const verdicts = {
    comment: { mine: "You commented" },
    approve: { mine: "You approved" },
    "request-changes": { mine: "You requested changes" },
};
function same(a, b) {
    return !!a && a.toLowerCase() === b.toLowerCase();
}
export function reviewAccess(d, login) {
    const pr = d.pullRequest;
    const own = same(login, pr.author?.login ?? "");
    const me = d.reviewers.items.find(r => r.kind === "user" && same(login, r.login));
    const mine = me?.state === "approved" ? "approve" :
        me?.state === "changes-requested" ? "request-changes" :
            me?.state === "commented" ? "comment" : null;
    const open = pr.state === "open";
    // The app says whether it asks for the user's review, by name or through a team.
    const reason = pr.needs.find(n => n.kind === "review")?.reason ?? "";
    const requested = reason === "requested" || reason === "team";
    return {
        mine, own, requested,
        /** Why the app says that the user should review it again; "" when it does not. */
        again: reason === "new-commits" || reason === "dismissed" ? reason : "",
        review: open && (d.viewer.canUpdate || requested),
        request: open && d.viewer.canUpdate,
    };
}
/** The user said no, or the page took its question back. Neither is an error. */
export const ended = (r) => !r.ok && (r.code === "declined" || r.code === "cancelled");
/** A call with ask that ended with its dialog still the user's, or the work they started there going on. */
export const askEnded = (r) => ended(r) || (!r.ok && (r.code === "timeout" || r.code === "running"));
