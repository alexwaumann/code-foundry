// @vitest-environment node
import { expect, it } from "vitest";
import { CheckConclusion, CheckStatus } from "../src/gen/codefoundry/v1/gh_pb";
import { World } from "./world";

type Detail = { pullRequest?: { checks?: { total: number; passed: number; failed: number; pending: number; skipped: number } }; checks?: { status?: CheckStatus; conclusion?: CheckConclusion }[] };

// A pull request page shows a rollup's counts beside its runs, so a detail that lists runs lists
// what its rollup counts. One with no runs is a detail that GitHub gave none of.
it("every detail's runs are what its rollup counts", () => {
  // The fixtures' own details (the map is private: no read lists them all).
  const details = (new World().gh.prDetails as unknown as { details: Map<string, Detail> }).details;
  for (const [key, d] of details) {
    const runs = d.checks ?? [];
    if (runs.length === 0) continue;
    const counted = { total: runs.length, passed: 0, failed: 0, pending: 0, skipped: 0 };
    for (const r of runs) {
      if (r.status !== CheckStatus.COMPLETED) counted.pending++;
      else if (r.conclusion === CheckConclusion.SUCCESS) counted.passed++;
      else if (r.conclusion === CheckConclusion.SKIPPED) counted.skipped++;
      else counted.failed++;
    }
    const { total, passed, failed, pending, skipped } = d.pullRequest?.checks ?? counted;
    expect({ key, total, passed, failed, pending, skipped }).toEqual({ key, ...counted });
  }
});
