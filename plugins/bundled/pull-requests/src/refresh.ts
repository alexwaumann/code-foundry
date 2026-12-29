import type { PageResult } from "@cf/view";
import { ended } from "./feedback.js";

/**
 * What the fresh read of a Refresh says: the result for its notice, and the error that the page
 * shows beside the copy it keeps when the refresh failed. When asking GitHub fails the app answers
 * with the copy it has and says why in `error`, an answer that is ok: for the one who asked, that
 * is a refresh that failed. A read that failed whole failed it too, unless the page ended it.
 */
export function refreshOutcome<T extends { error?: string }>(answer: PageResult<T>): { result: PageResult<T>; failed?: string } {
  if (!answer.ok) return ended(answer) ? { result: answer } : { result: { ...answer, error: "Could not refresh: " + answer.error }, failed: answer.error };
  const failed = answer.data.error;
  if (!failed) return { result: answer };
  return { result: { ok: false, code: "unavailable", error: "Could not refresh: " + failed, data: answer.data }, failed };
}

/** A refresh that failed, with the copy the page showed once it had drawn since (`on`). */
export type FailedRefresh<T> = { error: string; on?: T };

/**
 * What is left of a refresh that failed when the page draws `copy`: all of it while the watch has
 * told no other copy. Another one ends it: a fetch that landed, with a newer fetchedAt, and a copy
 * that changed without one, as when only its checks were fetched again or the lists brought a newer
 * row. Others than the one who asked read the copy without an error, and so does the watch.
 */
export function stillFailed<T>(failed: FailedRefresh<T> | undefined, copy: T): FailedRefresh<T> | undefined {
  if (!failed) return undefined;
  if (!("on" in failed)) return { ...failed, on: copy };
  return failed.on === copy ? failed : undefined;
}
