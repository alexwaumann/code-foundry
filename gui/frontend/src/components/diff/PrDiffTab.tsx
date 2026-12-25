import { useCallback, useMemo, type ReactNode } from "react";
import { DefaultView } from "@/components/plugin/DefaultView";
import type { LocationChange, PullRequestDiffLocation } from "@/pagelib/view";
import { setTabParams } from "@/shell/host";
import { useShellPane } from "@/shell/paneContext";
import { movedPrDiff, prDiffLocation } from "@/surfaces/pageLocation";
import { prDiffOfTab, prDiffTab, prDiffTabId, type PrDiffTarget } from "@/surfaces/prDiffTarget";
import { PrDiffView } from "./PrDiffView";

/**
 * A pull request's diff tab for whoever draws it: a plugin's page with the role "diff", given the
 * pull request as its target, if one is chosen in Settings (pluginsdk/unstable/hostkit/view_role.go), or the app's own view (PrDiffView).
 */
export function PrDiffTab({ tabId, target, review }: { tabId: string; target: PrDiffTarget; review: ReactNode }) {
  const pane = useShellPane();
  const of = prDiffTabId(target.slug, target.number);
  const json = JSON.stringify(prDiffLocation(target));
  const location = useMemo(() => JSON.parse(json) as PullRequestDiffLocation, [json]);
  const keep = useCallback(
    (change: LocationChange) => {
      setTabParams("current", tabId, (now) => {
        const t = prDiffOfTab({ params: now });
        return t && prDiffTabId(t.slug, t.number) === of ? prDiffTab(movedPrDiff(t, change)).params : now;
      });
    },
    [tabId, of],
  );
  return (
    <DefaultView view="diff" tabId={pane?.tabId ?? tabId} target={`pr:${target.slug.toLowerCase()}#${String(target.number)}`} location={location} keep={keep}>
      <PrDiffView tabId={tabId} target={target} review={review} />
    </DefaultView>
  );
}
