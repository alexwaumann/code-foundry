import { CommandError } from "./errors";

const NANOS_PER_MS = BigInt(1_000_000);

/**
 * listpage.After: the page of list (the latest change first) after the cursor after, at most limit
 * of it, and the cursor of the page that follows ("" after the last): the last one's change in Unix
 * nanoseconds and its id.
 */
export function listPage<T extends { id: string; updatedAt: Date }>(list: T[], after: string, limit: number): { page: T[]; next: string } {
  const nanos = (n: T) => BigInt(n.updatedAt.getTime()) * NANOS_PER_MS;
  let start = 0;
  if (after !== "") {
    const dot = after.indexOf(".");
    const at = after.slice(0, Math.max(dot, 0)), id = after.slice(dot + 1);
    if (dot < 0 || !/^-?\d+$/.test(at) || id === "") throw new CommandError("invalid", "after is not the next of a page of this list");
    const first = list.findIndex((n) => nanos(n) < BigInt(at) || (nanos(n) === BigInt(at) && n.id > id));
    start = first < 0 ? list.length : first;
  }
  const end = Math.min(list.length, start + limit), last = list[end - 1];
  return { page: list.slice(start, end), next: end < list.length && end > start && last ? `${String(nanos(last))}.${last.id}` : "" };
}
