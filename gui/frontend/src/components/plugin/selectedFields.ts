import { failed } from "@/api/pageFailure";

/** What to send the daemon of the `select` of a page's read or watch: nothing when there is none,
 * and null for what is no list of paths. The daemon holds the paths to the operation's result. */
export function selectedFields(select: unknown): { select?: string[] } | null {
  if (select === undefined) return {};
  return Array.isArray(select) && select.every((path) => typeof path === "string") ? { select } : null;
}

export const notSelected = failed("invalid", "select is a list of paths to fields");
