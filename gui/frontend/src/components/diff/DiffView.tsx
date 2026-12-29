import { useCallback, useMemo } from "react";
import { GitCompare, TriangleAlert } from "lucide-react";
import { FileEmptyState } from "@/components/viewer/states";
import { DefaultView } from "@/components/plugin/DefaultView";
import type { DiffLocation, LocationChange } from "@/pagelib/view";
import { setTabParams } from "@/shell/host";
import { useShellPane } from "@/shell/paneContext";
import { findWorktree, useProjectsStore } from "@/stores/projects";
import { diffOfTab, diffTab, leavesMark, type DiffTarget } from "@/surfaces/diffTarget";
import { diffLocation, diffViewTarget, movedDiff } from "@/surfaces/pageLocation";
import { PageFrame } from "./DiffFrame";

interface DiffViewProps {
  tabId: string;
  tabTitle: string;
  target: DiffTarget;
}

/**
 * Changes what the tab shows and keeps: nothing about that opens or activates it. Each change goes
 * over the tab's newest params (one still on its way included, the seam's queue), not the ones of a
 * render, so two changes in a row both stand.
 */
function useKeep(tabId: string, target: DiffTarget) {
  return useCallback(
    (t: Partial<DiffTarget>) => {
      setTabParams("current", tabId, (now) => diffTab({ ...(diffOfTab({ params: now }) ?? target), ...t, ...(leavesMark(t) && { mark: undefined }) }).params);
    },
    [target, tabId],
  );
}

/**
 * The Diff surface (surfaces/diff.ts): two sources of one checkout, compared file by file by the
 * diff view's page, the built-in or the plugin chosen in Settings (pluginsdk/unstable/hostkit/view_role.go).
 * The app names the tab and draws the band of the thread that framed it above the page, and says
 * itself why there is nothing to compare.
 */
export function DiffView(props: DiffViewProps) {
  const { tabId, target } = props;
  const { project, worktree } = target;
  const known = useProjectsStore((s) => s.byId[project] !== undefined);
  const git = useProjectsStore((s) => s.byId[project]?.git !== false);
  const exists = useProjectsStore((s) => findWorktree(s, project, worktree) !== undefined);
  const pane = useShellPane();
  const keep = useKeep(tabId, target);
  const of = diffViewTarget(target);
  const json = JSON.stringify(diffLocation(target));
  const location = useMemo(() => JSON.parse(json) as DiffLocation, [json]);
  const keepPage = useCallback(
    (change: LocationChange) => {
      setTabParams("current", tabId, (now) => {
        const t = diffOfTab({ params: now });
        return t && diffViewTarget(t) === of ? diffTab(movedDiff(t, change)).params : now;
      });
    },
    [tabId, of],
  );
  if (!known) return <FileEmptyState icon={TriangleAlert} heading="Project not found" testId="diff-no-project" />;
  if (!git) return <FileEmptyState icon={GitCompare} heading="Not a git repository" detail="There are no changes to list." testId="diff-nogit" />;
  if (!exists) return <FileEmptyState icon={GitCompare} heading="This worktree is gone" detail="Removed, or not made yet." testId="diff-missing" />;
  return <DefaultView view="diff" tabId={pane?.tabId ?? tabId} target={of} location={location} keep={keepPage} above={<PageFrame {...props} keep={keep} />} />;
}
