import { useCallback, useMemo } from "react";
import { DefaultView } from "@/components/plugin/DefaultView";
import type { LocationChange, PullRequestDiffLocation } from "@/pagelib/view";
import { setTabParams } from "@/shell/host";
import { useShellPane } from "@/shell/paneContext";
import { movedPrDiff, prDiffLocation } from "@/surfaces/pageLocation";
import { prDiffOfTab, prDiffTab, prDiffTabId, type PrDiffTarget } from "@/surfaces/prDiffTarget";

/**
 * A pull request's diff tab: the diff view's page, the built-in or the plugin chosen in Settings
 * (pluginsdk/unstable/hostkit/view_role.go), given the pull request as its target.
 */
export function PrDiffTab({ tabId, target }: { tabId: string; target: PrDiffTarget }) {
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
    <DefaultView view="diff" tabId={pane?.tabId ?? tabId} target={`pr:${target.slug.toLowerCase()}#${String(target.number)}`} location={location} keep={keep} />
  );
}
