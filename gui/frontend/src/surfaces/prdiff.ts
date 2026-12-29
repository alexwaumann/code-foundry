import { createElement } from "react";
import { FileDiff } from "lucide-react";
import { PrDiffTab } from "@/components/diff/PrDiffTab";
import { PR_DIFF_KIND, PR_DIFF_TITLE, prDiffOfTab } from "./prDiffTarget";
import { pluginMenuTargetOf } from "./pullrequestTarget";
import type { SurfaceSpec } from "./types";

/**
 * Pull request diff: one pull request's diff from GitHub in a tab of its own
 * (components/diff/PrDiffTab.tsx), beside the pull request's tab. Opened only for a pull request
 * (diff.open with --repo and --number), so it is not listed and has no letter. Tabs: params
 * { slug, number, path? }, title "Diff #N" (surfaces/prDiffTarget.ts).
 */
export const prDiffSurface: SurfaceSpec = {
  kind: PR_DIFF_KIND,
  title: PR_DIFF_TITLE,
  icon: FileDiff,
  available: () => "hidden",
  // Its tab's menu offers the pull request's plugin actions, whichever view draws it.
  useMenuTarget: (tab) => {
    const target = prDiffOfTab(tab);
    return target ? pluginMenuTargetOf(target) : null;
  },
  render: (tab) => {
    const target = prDiffOfTab(tab);
    return target ? createElement(PrDiffTab, { tabId: tab.id, target }) : null;
  },
  openDefault: () => null,
};
