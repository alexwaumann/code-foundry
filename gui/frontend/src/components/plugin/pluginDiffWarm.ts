import type { ResourceResultView } from "@/api/plugin";
import type { GetPullRequestDetailResponse } from "@/pagelib/resourceTypes";
import { pullRequestKey } from "@/stores/gh";

// Match the original PR tab's delayed warmup. Only the pinned target
// of this visible page can warm a diff, never arbitrary dashboard rows.
// Use the authorized detail feed. No extra detail watch or patch in WebKit.
export function pluginDiffWarm(model: unknown, args: object) {
  if (!model || typeof model !== "object" || !("repo" in model) || typeof model.repo !== "string" ||
    !("number" in model) || typeof model.number !== "number" || !("repo" in args) ||
    typeof args.repo !== "string" || !("number" in args) ||
    args.repo.toLowerCase() !== model.repo.toLowerCase() || args.number !== model.number) return null;
  const key = pullRequestKey(model.repo, model.number);
  let head = "";
  let stop: (() => void) | undefined;
  function release() {
    head = "";
    stop?.();
    stop = undefined;
  }
  function update(result: ResourceResultView) {
    const d = result.ok ? (result.data as GetPullRequestDetailResponse | null)?.detail : null;
    const next = d && !d.fetchFailed && !d.refreshing && !d.pullRequest?.partial ? d.pullRequest?.headSha ?? "" : "";
    if (head === next) return;
    release();
    head = next;
    if (!head) return;
    // The surface registry is also loaded for ordinary HTML frames. Keep
    // the diff store and its subscriptions out of that import path.
    let cancelled = false;
    stop = () => { cancelled = true; };
    void import("@/stores/prDiff").then(({ pullRequestDiffResource, warmPullRequestDiff }) => {
      if (cancelled) return;
      const settled = () => {
        const entry = pullRequestDiffResource.store.getState().entries[key];
        return entry?.error != null || entry?.data?.headSha === head;
      };
      if (settled()) return;
      const cancel = warmPullRequestDiff(key);
      const unsubscribe = pullRequestDiffResource.store.subscribe(() => {
        if (settled()) stop?.();
      });
      stop = () => { unsubscribe(); cancel(); stop = undefined; };
    }, () => {
      // A failed prefetch must not interfere with the detail response.
      if (!cancelled) release();
    });
  }
  return { release, update };
}
