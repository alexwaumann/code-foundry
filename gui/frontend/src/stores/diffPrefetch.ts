import { pageFailure } from "@/api/pageFailure";
import { prefetchResource } from "@/api/plugin";
import { preloadFor } from "@/components/page/pagePreload";
import { comparisonRead } from "@/pagelib/comparisonRead";
import type { ComparisonTarget } from "@/pagelib/useComparison";
import { threadOfTarget, type TabTarget } from "@/shell/host";
import { getViewChoice, pageSurface } from "./pluginViews";
import { startPrefetch } from "./prefetch";

/** What this reads, as pages name it: it shares its limits. */
const COMPARE = "diff.get";

/** How long the daemon's read ahead may take; it keeps the answer for the next page (prefetchKept). */
const PAGE_PREFETCH_MS = 15_000;

/**
 * The pointer pressed something that opens target's diff in a tab at `opens`. When a plugin's
 * page draws the diff view, that page's document loads now (pagePreload.ts), and the daemon
 * compares the checkout for the tab's thread as the page's useComparison starts to
 * (comparisonRead: the same arguments), and keeps the answer for the page's own read.
 *
 * target has the sides that the tab opens at: a tab that comes back, or a link with a base, gives
 * its own. Left out, they are a new tab's, as the bundled Diff Viewer has them. A page that starts
 * with another comparison, or none, leaves the one read here unused: one comparison of the
 * checkout, which the daemon drops after its 30 s. The files' contents are not read ahead: their reads name
 * the etags of this one's answer. A tab of target that is open already is shown, not read for: the
 * caller does not press for it.
 */
export function pressComparison(target: ComparisonTarget, opens: TabTarget = "current"): void {
  if (!pageSurface(getViewChoice("diff"))) return;
  const argsJson = JSON.stringify(comparisonRead({ base: { kind: "merge-base" }, head: { kind: "working-tree" }, ...target }));
  const thread = threadOfTarget(opens);
  preloadFor(COMPARE, argsJson);
  startPrefetch(COMPARE, `${argsJson} ${thread}`, async () => {
    try {
      await prefetchResource(COMPARE, argsJson, thread, AbortSignal.timeout(PAGE_PREFETCH_MS));
    } catch (err) {
      // A checkout that is gone says nothing of the next one.
      if (pageFailure(err).code !== "not-found") throw err;
    }
  });
}
