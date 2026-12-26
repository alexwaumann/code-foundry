/** Pure view logic of a pull request: its state badge, a check's tone, ages and links. */
import type { CheckView, PullRequestView, ReviewThreadView } from "@/api/gh";
import { PR_AGE } from "@/lib/pr/format";
import { formatAge } from "@/lib/duration";

export type Tone = "success" | "failure" | "pending" | "neutral" | "merged" | "draft";

/** The header's state badge: Open, Draft, Merged or Closed. */
export function stateBadge(pr: Pick<PullRequestView, "state" | "draft">): { label: string; tone: Tone } {
  switch (pr.state) {
    case "merged":
      return { label: "Merged", tone: "merged" };
    case "closed":
      return { label: "Closed", tone: "failure" };
    case "open":
      return pr.draft ? { label: "Draft", tone: "draft" } : { label: "Open", tone: "success" };
    default:
      return { label: "Unknown", tone: "neutral" };
  }
}

const failing = new Set(["failure", "timed_out", "cancelled", "action_required", "startup_failure", "error"]);
const skipped = new Set(["skipped", "neutral", "stale"]);

/** One check's status bucket: from its conclusion once completed, else pending. */
export function checkTone(c: Pick<CheckView, "conclusion" | "status">): "success" | "failure" | "pending" | "skipped" {
  if (c.conclusion === "success") return "success";
  if (failing.has(c.conclusion)) return "failure";
  if (skipped.has(c.conclusion)) return "skipped";
  return c.status === "completed" && c.conclusion !== "" ? "skipped" : "pending";
}

/**
 * Relative age with "ago", on the Pull Requests page's scale (PR_AGE): "just now",
 * "5m ago", "3h ago", "2d ago", "3w ago", "4mo ago"; "" when unknown.
 */
export function ago(ms: number | null, now: number): string {
  return ms === null ? "" : formatAge(ms, now, PR_AGE);
}

/** A thread's location: "path:line" (the line is left out when unknown). */
export function threadLocation(t: Pick<ReviewThreadView, "path" | "line">): string {
  return t.line > 0 ? `${t.path}:${String(t.line)}` : t.path;
}

/** Absolute http(s) URL for a link in a GitHub body (relative ones are github.com paths); null otherwise. */
export function resolveLink(href: string | undefined): string | null {
  if (!href || href.startsWith("#")) return null;
  try {
    const u = new URL(href, "https://github.com/");
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

/** Same pull request: the slug ignoring case (GitHub's names are), and the number. */
export function samePullRequest(a: { slug: string; number: number }, b: { slug: string; number: number }): boolean {
  return a.number === b.number && a.slug.toLowerCase() === b.slug.toLowerCase();
}
