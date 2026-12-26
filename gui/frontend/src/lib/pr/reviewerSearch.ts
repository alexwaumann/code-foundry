/** A search asks GitHub for at most this many words on their own (the daemon's cap). */
export const REVIEWER_SEARCH_MAX_TOKENS = 4;

/**
 * The words of a search, as the daemon splits them (internal/store/gh/reviewer_search.go):
 * on whitespace and commas, empty pieces dropped, at most REVIEWER_SEARCH_MAX_TOKENS.
 */
export function reviewerSearchTokens(term: string): string[] {
  return term
    .split(/[\s,]+/u)
    .filter((t) => t !== "")
    .slice(0, REVIEWER_SEARCH_MAX_TOKENS);
}

/** Lowercased, letters and digits only: "Doe, Jane" and "jane-doe" compare by their letters. */
const fold = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/**
 * Whether a person matches a search: every word (folded; words with no letter or digit
 * are ignored) is in the login or the name. "jane doe" matches a name stored as "Doe, Jane".
 */
export function matchesReviewerSearch(login: string, name: string, term: string): boolean {
  const l = fold(login);
  const n = fold(name);
  return reviewerSearchTokens(term)
    .map(fold)
    .filter((t) => t !== "")
    .every((t) => l.includes(t) || n.includes(t));
}
