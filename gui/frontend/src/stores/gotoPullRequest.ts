/**
 * Go to Pull Request's presentation, its hand-off and the jump to it from the command list
 * (pr.goto; docs/notes/palette-go-to-pull-request.md). The page is a page of the command
 * palette (components/palette/GotoPullRequest.tsx).
 */
import { useMemo } from "react";
import type { CommandView } from "@/api/command";
import type { PrStatusViewer } from "@/lib/gotoPullRequest";
import { prKey } from "@/lib/knownPrs";
import { rankCommands } from "@/palette/rank";
import { DASHBOARD_KEY, dashboardResource } from "./gh";
import { openPullRequestInPanel } from "./prPanel";
import { closeQuietly } from "./threadSearch";
import { useUiStore } from "./ui";

/**
 * pr.goto in this window: the palette's Go to Pull Request page. Deferred, so that picked in
 * the palette (which closes after a presenter runs) it reopens on the page. Works from any
 * view; the CLI's ShowView reaches every window.
 */
export function presentGotoPullRequest(): boolean {
  queueMicrotask(() => {
    useUiStore.getState().openPullRequestsPalette();
  });
  return true;
}

/**
 * Enter (or a click) on a row: the pull request opens in its tab, as a row of the Pull
 * Requests page opens it (openPullRequestInPanel, in the focused pane; an open tab of it is
 * activated). The palette closes without handing the keyboard back: the tab takes it.
 */
export function openGotoPullRequest(slug: string, number: number): void {
  closeQuietly();
  openPullRequestInPanel({ slug, number });
}

/**
 * Whether text typed into the command list's empty field makes it Go to Pull Request: it
 * starts with "#", or with a digit that no command matches (rankCommands, as the list ranks
 * them: title, name or category). Today no command's words hold a digit, but a plugin's may,
 * and then the commands stay.
 */
export function jumpsToPullRequests(typed: string, commands: readonly CommandView[]): boolean {
  if (typed.startsWith("#")) return true;
  if (!/^\d/.test(typed)) return false;
  return rankCommands(commands, typed).length === 0;
}

const NO_REQUESTED: ReadonlySet<string> = new Set();

/**
 * What a row's status needs of the viewer (lib/gotoPullRequest prRowStatus): their login
 * and the pull requests asking for their review, from the dashboard the page watches (the
 * known list's watch holds it).
 */
export function usePrStatusViewer(): PrStatusViewer {
  const data = dashboardResource.store((s) => s.entries[DASHBOARD_KEY]?.data ?? null);
  return useMemo(
    () => ({
      login: data?.viewer?.login ?? "",
      requested: data ? new Set(data.reviewRequested.map((p) => prKey(p.repoSlug, p.number))) : NO_REQUESTED,
    }),
    [data],
  );
}
