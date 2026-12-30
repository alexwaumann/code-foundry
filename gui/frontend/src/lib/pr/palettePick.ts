/**
 * The palette's Merge Pull Request…, Review Pull Request… and Comment on Pull Request…
 * (stores/prPick.ts): Go to Pull Request as a pick of the open pull requests (a comment's of any),
 * in groups, a pull request in the first that fits, and those that cannot be merged or reviewed
 * now dimmed with the reason why. They stay pickable: the dialog says what is missing. Pure.
 */
import type { KnownPr } from "@/lib/knownPrs";
import { authoredStatus, statusLabel, type AuthoredStatusKind } from "./authoredStatus";
import { sameLogin } from "./review";
import { reviewNeed } from "./reviewQueue";

export const THREAD_GROUP = "This thread's";
export const READY_GROUP = "Ready to merge";
export const WAITING_GROUP = "Waiting for your review";
export const OTHERS_GROUP = "Other open pull requests";
export const CLOSED_GROUP = "Merged and closed";

/** A pick's groups: their titles in order, and the one a pull request is in. */
export interface PickGroups {
  titles: readonly string[];
  of: (k: KnownPr) => string;
}

/**
 * Merge's groups: those the thread in front links (`thread`, their prKeys; none outside a
 * thread), those the daemon says are ready to merge, then the other open ones. Under "Other
 * open pull requests" and not "Not ready": one that nothing has read yet may be ready.
 */
export function mergeGroups(thread: ReadonlySet<string>): PickGroups {
  return {
    titles: [THREAD_GROUP, READY_GROUP, OTHERS_GROUP],
    of: (k) => (thread.has(k.key) ? THREAD_GROUP : k.pr?.status === "ready" ? READY_GROUP : OTHERS_GROUP),
  };
}

/** Review's groups: those the daemon says wait for the viewer's review, those the thread in front links, then the other open ones. */
export function reviewGroups(thread: ReadonlySet<string>): PickGroups {
  return {
    titles: [WAITING_GROUP, THREAD_GROUP, OTHERS_GROUP],
    of: (k) => (k.pr !== null && reviewNeed(k.pr) !== null ? WAITING_GROUP : thread.has(k.key) ? THREAD_GROUP : OTHERS_GROUP),
  };
}

/**
 * Comment's groups: those the thread in front links, the other open ones, then the merged and
 * closed ones that the list has already. A comment goes on any of them, so none is dimmed.
 */
export function commentGroups(thread: ReadonlySet<string>): PickGroups {
  return {
    titles: [THREAD_GROUP, OTHERS_GROUP, CLOSED_GROUP],
    of: (k) => (thread.has(k.key) ? THREAD_GROUP : stillOpen(k) ? OTHERS_GROUP : CLOSED_GROUP),
  };
}

/** What a blocked pull request's status may name as what blocks it: GitHub does not say which of its rules is unmet. */
const BLOCKED_BY: ReadonlySet<AuthoredStatusKind> = new Set(["checks-failing", "changes-requested", "awaiting-review", "no-reviewers", "checks-running"]);

/**
 * Why the viewer cannot merge k now, in the page's words, as the merge dialog's blockers go
 * (internal/store/gh Mergeability): Draft, Conflicts, Behind base, or for a blocked one what
 * its status names ("CI failing", "Awaiting review · 2", ...), else Blocked. "" when the list
 * knows of nothing: GitHub decides when asked, and write access is the dialog's to tell.
 */
export function mergeReason(k: KnownPr): string {
  const pr = k.pr;
  if (pr === null || pr.partial || pr.state !== "open") return "";
  const m = pr.mergeState;
  if (pr.draft || m === "draft") return statusLabel("draft");
  if (pr.mergeable === "conflicting" || m === "dirty") return statusLabel("conflicts");
  if (m === "behind") return statusLabel("behind");
  if (m !== "blocked") return "";
  const status = authoredStatus(pr);
  return status !== null && BLOCKED_BY.has(status.kind) ? status.label : statusLabel("blocked");
}

/** Why the viewer cannot review k as they could another's: their own takes a comment only (GitHub refuses approving it). "" for any other. */
export function reviewReason(k: KnownPr, viewer: string): string {
  return k.pr !== null && sameLogin(k.pr.author, viewer) ? "Yours: comment only" : "";
}

/** Whether a merge's or a review's pick may offer k: neither dialog can do anything with a merged or a closed pull request. One not read yet stays. */
export function stillOpen(k: KnownPr): boolean {
  return k.pr?.state !== "merged" && k.pr?.state !== "closed";
}
