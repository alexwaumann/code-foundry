import type { Detail, Standing, Written } from "./data.js";

/** Why the texts of a pull request (description, labels, commits, conversations) are not there. */
export interface Missing { error: string; code?: string }

/** One of the two parts a page asks for, as useResource gives it. */
interface Part<T> { data?: T; error?: string; code?: string; loading: boolean }

/** What a page has in place of texts it could not get: none, and lists that say there are more. */
const none: Written = {
  body: "", labels: { items: [], more: true }, comments: { items: [], more: true },
  reviewThreads: { items: [], more: true }, commit: { commits: { items: [] } },
};

/**
 * The two parts of a pull request as one. Without the texts the detail is undefined while they
 * are on their way. When they failed it has the rest with empty texts, and `missing` says why:
 * the rest is worth showing, and what needs the texts is not to be offered. `error` is the rest's.
 */
export function detailState(now: Part<Standing>, texts: Part<Written>) {
  const missing: Missing | undefined = !texts.data && texts.error ? { error: texts.error, code: texts.code } : undefined;
  const written = texts.data ?? (missing && none);
  const detail: Detail | undefined = now.data && written && {
    ...now.data, ...written,
    commit: { ...now.data.commit, ...written.commit, commits: { ...now.data.commit.commits, ...written.commit.commits } },
  };
  return { detail, error: now.error, loading: now.loading || !!now.data && !written, missing };
}

/** What to say about texts that are missing. */
export function missingText(missing: Missing) {
  return missing.code === "too-large" ?
    "The description and conversations are too large to show here. Open the pull request on GitHub to read them." :
    "Couldn’t load the description and conversations: " + missing.error;
}
