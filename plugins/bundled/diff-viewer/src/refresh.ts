import type { PageResult } from "@cf/view";

/**
 * The fresh read of a Refresh as an action that can fail. When asking GitHub fails the app answers
 * with the copy it has and says why in `error`, an answer that is ok: for the one who asked, that
 * is a refresh that failed. A read that the page ended failed nothing.
 */
export function refreshed<T extends { error?: string }>(answer: PageResult<T>): PageResult<T> {
  if (!answer.ok) return answer.code === "declined" || answer.code === "cancelled" ? answer : { ...answer, error: "Could not refresh: " + answer.error };
  return answer.data.error ? { ok: false, code: "unavailable", error: "Could not refresh: " + answer.data.error, data: answer.data } : answer;
}
