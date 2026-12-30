import { useEffect } from "react";
import { runCommandForResult } from "@/stores/commands";
import { pullRequestDetailResource, pullRequestKey, usePullRequestDetail } from "@/stores/gh";
import type { PrRef } from "@/surfaces/pullrequestTarget";

/**
 * The pull request that a dialog of PrTextDialog's shows, watched while it shows, and Try again's
 * read of it: the detail when it has not been read, else a fresh read from GitHub.
 */
export function useDialogPullRequest(pr: PrRef, shown: boolean) {
  const key = pullRequestKey(pr.slug, pr.number);
  useEffect(() => (shown ? pullRequestDetailResource.watch(key) : undefined), [key, shown]);
  const detail = usePullRequestDetail(key);
  const loadError = pullRequestDetailResource.store((s) => s.entries[key]?.error ?? null);
  const retry = () => {
    if (detail === null) pullRequestDetailResource.invalidate(key);
    else void runCommandForResult("pr.get", { repo: pr.slug, number: String(pr.number), fresh: "true", select: "pullRequest.number" }, { quiet: true, expected: () => true });
  };
  return { key, detail, loadError, retry };
}
