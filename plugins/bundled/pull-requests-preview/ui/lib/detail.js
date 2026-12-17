/** What a page has in place of texts it could not get: none, and lists that say there are more. */
const none = {
    body: "", labels: { items: [], more: true }, comments: { items: [], more: true },
    reviewThreads: { items: [], more: true }, commit: { commits: { items: [] } },
};
/**
 * The two parts of a pull request as one. Without the texts the detail is undefined while they
 * are on their way. When they failed it has the rest with empty texts, and `missing` says why:
 * the rest is worth showing, and what needs the texts is not to be offered. `error` is the rest's.
 */
export function detailState(now, texts) {
    const missing = !texts.data && texts.error ? { error: texts.error, code: texts.code } : undefined;
    const written = texts.data ?? (missing && none);
    const detail = now.data && written && {
        ...now.data, ...written,
        commit: { ...now.data.commit, ...written.commit, commits: { ...now.data.commit.commits, ...written.commit.commits } },
    };
    return { detail, error: now.error, loading: now.loading || !!now.data && !written, missing };
}
/** What to say about texts that are missing. */
export function missingText(missing) {
    return missing.code === "too-large" ?
        "The description and conversations are too large to show here. Open the pull request on GitHub to read them." :
        "Couldn’t load the description and conversations: " + missing.error;
}
