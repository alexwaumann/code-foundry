import type { ResourceResultView } from "@/api/plugin";
import type { GetDashboardResponse } from "@/pagelib/resourceTypes";
import { pullRequestKey } from "@/stores/gh";
import { armPrefetch, disarmPrefetch } from "@/stores/prPrefetch";

// Per mounted document. A pointer or keyboard hint has no response and
// can only warm a PR in a dashboard the daemon actually sent to this page.
export class DashboardPrefetch {
  private rows = new Map<number, Set<string>>();
  private armed: string | null = null;

  private includes(key: string) {
    for (const rows of this.rows.values()) if (rows.has(key)) return true;
    return false;
  }

  update(id: number, result?: ResourceResultView) {
    const d = result?.ok ? result.data as GetDashboardResponse | null : null;
    if (d?.authenticated && !d.dashboardsDisabled) {
      const rows = new Set<string>();
      for (const list of [d.reviewRequested, d.reviewed, d.authored, d.recentlyMerged, d.projectOpen?.pullRequests, d.projectMerged?.pullRequests]) {
        for (const pr of list ?? []) rows.add(pullRequestKey(pr.repoSlug, pr.number));
      }
      this.rows.set(id, rows);
    } else this.rows.delete(id);
    if (this.armed && !this.includes(this.armed)) this.hint(null);
  }

  hint(target: unknown) {
    if (this.armed) disarmPrefetch(this.armed);
    this.armed = null;
    if (!target || typeof target !== "object" || !("repo" in target) || typeof target.repo !== "string" ||
      !("number" in target) || typeof target.number !== "number" || !Number.isSafeInteger(target.number)) return;
    const key = pullRequestKey(target.repo, target.number);
    if (!this.includes(key)) return;
    this.armed = key;
    armPrefetch(key);
  }
}
