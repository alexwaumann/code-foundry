/**
 * Whether the viewer can merge a pull request now, as the daemon decides it
 * (internal/store/gh/pr_mergeability.go): the detail says it, and pr.merge refuses by it. What
 * GitHub has not said yet refuses nothing, and is said to be unknown. The mock's details carry it
 * (mock/prDetail.ts), and the window's test fixtures get theirs here too (src/test/prWorld.ts),
 * so that nothing but this port and the daemon works it out. Words only, and no import: the
 * window's tests take it without the mock.
 */
export type BlockerWord = "" | "merged" | "closed" | "draft" | "access" | "conflicts" | "behind" | "blocked";

export interface MergeWord {
  blocker: BlockerWord;
  unknown: boolean;
  reason: string;
}

/** What the rule reads of a pull request, in GitHub's words in lower case ("conflicting", "behind", "write"). */
export interface MergeFacts {
  state: string;
  draft: boolean;
  /** The viewer's permission on the repository; "" while it is not known. */
  permission: string;
  /** "" or "unknown" while GitHub computes it. */
  mergeable: string;
  /** "" or "unknown" while GitHub computes it. */
  mergeState: string;
  baseRef: string;
  /** The checks' rollup in lower case ("pending", "failure"); "" or "none" for none. */
  checks: string;
  /** The review decision in lower case ("review_required", "changes_requested"); "" for none. */
  review: string;
}

const writers = ["admin", "maintain", "write"];

/** pr.merge's refusal of what blocks it (mergeRefusal): a blocked one says where an admin still can. */
export function mergeRefusalOf(m: MergeWord): string {
  if (m.blocker === "blocked") return `${m.reason}; an admin can still merge it on GitHub`;
  return m.blocker === "" ? "" : m.reason;
}

/** What keeps a blocked one from merging, as far as GitHub has told (blockedReason). */
function blockedReason(f: MergeFacts): string {
  const known: string[] = [];
  if (f.checks === "pending" || f.checks === "expected") known.push("checks are still running");
  else if (f.checks === "failure" || f.checks === "error") known.push("checks are failing");
  if (f.review === "changes_requested") known.push("changes were requested");
  else if (f.review === "review_required") known.push("a review is required");
  if (known.length === 0) return "Blocked: required checks or reviews are missing";
  const s = known.join(" and ");
  return `${s.charAt(0).toUpperCase()}${s.slice(1)}; GitHub does not allow merging yet`;
}

export function mergeabilityOf(f: MergeFacts): MergeWord {
  const no = (blocker: BlockerWord, reason: string): MergeWord => ({ blocker, unknown: false, reason });
  const unknown = (reason: string): MergeWord => ({ blocker: "", unknown: true, reason });
  if (f.state === "merged") return no("merged", "It is merged already");
  if (f.state !== "open") return no("closed", "Closed pull requests cannot be merged");
  if (f.draft || f.mergeState === "draft") return no("draft", "Draft pull requests cannot be merged");
  if (f.permission !== "" && !writers.includes(f.permission)) return no("access", "Merging needs write access");
  if (f.mergeable === "conflicting" || f.mergeState === "dirty") return no("conflicts", "Resolve conflicts first");
  if (f.mergeState === "behind") return no("behind", `Behind ${f.baseRef || "the base branch"}: this repository merges only up-to-date branches`);
  if (f.mergeState === "blocked") return no("blocked", blockedReason(f));
  if (f.permission === "") return unknown("Your access to the repository is not known yet: GitHub decides when asked");
  const computing = (f.mergeable === "" || f.mergeable === "unknown") && (f.mergeState === "" || f.mergeState === "unknown");
  if (computing) return unknown("GitHub has not worked out yet whether it can be merged: it decides when asked");
  return { blocker: "", unknown: false, reason: "" };
}
