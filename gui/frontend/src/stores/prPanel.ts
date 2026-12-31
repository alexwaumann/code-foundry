/**
 * What the app does for a pull request around the page that draws it: open its tab, copy its
 * link. Actions are registry commands; components call these, never RPCs.
 */
import { notify } from "@/lib/notify";
import { copyText } from "@/lib/clipboard";
import { pullRequestTab, type PrRef } from "@/surfaces/pullrequestTarget";
import { findTab, openTab, type Tab, type TabTarget } from "@/shell/host";

/**
 * Opens a pull request's tab: the current selection's (a row on the Pull Requests page or the
 * worktree overview), or a thread's (the sidebar's linked pull request tag, with
 * `focus: false`). Returns false with nothing selected.
 */
export function openPullRequestInPanel(ref: PrRef, target: TabTarget = "current", opts: { focus?: boolean } = {}): boolean {
  return openTab(target, panelPullRequestTab(ref, target), opts);
}

/** The tab to open for a pull request: the one the panel holds, so it keeps the slug it shows, else a new one. */
export function panelPullRequestTab(ref: PrRef, target: TabTarget): Tab {
  const tab = pullRequestTab(ref);
  return findTab(target, tab.id) ?? tab;
}

export function pullRequestUrl(ref: PrRef): string {
  return `https://github.com/${ref.slug}/pull/${String(ref.number)}`;
}

/** Menu → Copy link (and shift+cmd+c in the panel). */
export async function copyPullRequestLink(ref: PrRef, url = pullRequestUrl(ref)): Promise<void> {
  try {
    await copyText(url);
    notify({ level: "success", title: "Link copied", description: url });
  } catch {
    notify({ level: "error", title: "Copy failed" });
  }
}
