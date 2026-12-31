/**
 * People recently asked to review, per repository: the Request a Review dialog's suggestions
 * (components/pr/RequestReviewDialog.tsx). Added (moved to the front) when the dialog asks
 * somebody successfully. Newest first, RECENT_REVIEWERS_MAX per repository. Persisted
 * (localStorage "code-foundry.reviewerRecents"): a preference of this window, not a setting the
 * daemon or the CLI reads. Repositories are never pruned.
 */
import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { ReviewerKindView } from "@/api/gh";
import { isRecord, persistedRecord, recordOf } from "./persisted";

export interface RecentReviewer {
  login: string;
  name: string;
  kind: ReviewerKindView;
}

export const RECENT_REVIEWERS_MAX = 8;

interface ReviewerRecentsState {
  /** Lower-case repository slug → newest first. */
  bySlug: Readonly<Record<string, readonly RecentReviewer[]>>;
}

function recentReviewer(v: unknown): RecentReviewer | undefined {
  if (!isRecord(v) || typeof v.login !== "string" || !v.login || (v.kind !== "user" && v.kind !== "team")) return undefined;
  return { login: v.login, name: typeof v.name === "string" ? v.name : "", kind: v.kind };
}

export const useReviewerRecentsStore = create<ReviewerRecentsState>()(
  persist((): ReviewerRecentsState => ({ bySlug: {} }), {
    name: "code-foundry.reviewerRecents",
    version: 1,
    // Only well-formed reviewers in lists (stores/persisted.ts); an older build's extra fields are dropped.
    merge: (persisted, current) => ({
      ...current,
      bySlug: recordOf(persistedRecord(persisted).bySlug, (v) => {
        const list = Array.isArray(v) ? v.map(recentReviewer).filter((r) => r !== undefined) : [];
        return list.length > 0 ? list.slice(0, RECENT_REVIEWERS_MAX) : undefined;
      }),
    }),
  }),
);

const slugKey = (slug: string): string => slug.toLowerCase();
const same = (a: RecentReviewer, b: RecentReviewer): boolean => a.kind === b.kind && a.login.toLowerCase() === b.login.toLowerCase();

const EMPTY: readonly RecentReviewer[] = [];

/** One repository's recents (a stable empty list when there are none). */
export function useRecentReviewers(slug: string): readonly RecentReviewer[] {
  return useReviewerRecentsStore((s) => s.bySlug[slugKey(slug)] ?? EMPTY);
}

/** Puts r first in slug's recents. */
export function addRecentReviewer(slug: string, r: RecentReviewer): void {
  const key = slugKey(slug);
  useReviewerRecentsStore.setState((s) => {
    const rest = (s.bySlug[key] ?? EMPTY).filter((x) => !same(x, r));
    return { bySlug: { ...s.bySlug, [key]: [{ login: r.login, name: r.name, kind: r.kind }, ...rest].slice(0, RECENT_REVIEWERS_MAX) } };
  });
}
