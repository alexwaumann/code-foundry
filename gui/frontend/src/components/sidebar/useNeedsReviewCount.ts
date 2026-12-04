import { needsReviewCount } from "@/components/prs/reviewQueue";
import { DASHBOARD_KEY, dashboardResource } from "@/stores/gh";

/**
 * How many pull requests need the viewer's review: the Pull Requests page's "Needs your review"
 * count (reviewQueue), from the dashboard the sidebar already watches (useSidebarDashboard), so it
 * adds no read and no polling; 0 until the dashboard loads. A number, so a row re-renders only when
 * it changes. docs/notes/sidebar-page-rows.md.
 */
export function useNeedsReviewCount(): number {
  return dashboardResource.store((s) => {
    const d = s.entries[DASHBOARD_KEY]?.data;
    return d ? needsReviewCount(d.reviewRequested, d.reviewed, d.viewer?.login ?? "") : 0;
  });
}

/** What the count says in words: the rail's tooltip and a screen reader's name for the row. */
export function toReview(count: number): string {
  return `${String(count)} to review`;
}

/** The rail icon's tooltip for Pull Requests: the name, then the count in words when there is one (the rail shows no number). */
export function pullRequestsTip(count: number): string {
  return count > 0 ? `Pull Requests · ${toReview(count)}` : "Pull Requests";
}
