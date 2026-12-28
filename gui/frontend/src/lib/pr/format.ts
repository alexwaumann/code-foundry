import type { CheckRollupView } from "@/api/gh";
import type { AgeUnits } from "@/lib/duration";

/** The tables' ages, minutes to years: "5m ago", "3h ago", "2d ago", "3w ago", "4mo ago", "2y ago". */
export const PR_AGE: AgeUnits = { minutes: true, hours: true, days: true, weeks: true, months: true, years: true };

/** A table cell's age: "now", "5m", "3h", "2d", "3w", "4mo", "2y". */
export const PR_CELL_AGE: AgeUnits = { ...PR_AGE, ago: false };

export type ChecksTone = "success" | "failure" | "pending" | "none";

/**
 * Display bucket and label for a check rollup: "12/12 passed", "2/14 failing", "4/13 pending",
 * "no checks"; just "failing" when the rollup fails without a failed check (a commit status).
 */
export function checksSummary(c: CheckRollupView): { tone: ChecksTone; label: string } {
  if (c.total === 0) return { tone: "none", label: "no checks" };
  if (c.failed > 0) return { tone: "failure", label: `${String(c.failed)}/${String(c.total)} failing` };
  if (c.state === "failure" || c.state === "error") return { tone: "failure", label: "failing" };
  if (c.pending > 0 || c.state === "pending" || c.state === "expected") return { tone: "pending", label: `${String(c.pending)}/${String(c.total)} pending` };
  return { tone: "success", label: `${String(c.passed + c.skipped)}/${String(c.total)} passed` };
}

/** "owner/name" -> "name" for narrow repo columns. */
export function repoName(slug: string): string {
  return slug.slice(slug.indexOf("/") + 1) || slug;
}
