import type { PullRequestTarget } from "@cf/view";

/** What spaceThreads reads of a pane tree: a pane's tabs, a split's children. */
type Node = { tabs: readonly { kind: string; threadId?: string }[]; children: readonly Node[] };

/**
 * The threads with a tab in the space that the window shows, in the panes' order and each once:
 * the rows of Link to thread, as the app's own menu had them.
 */
export function spaceThreads(layout: { currentSpaceId: string; spaces: readonly { id: string; root?: Node }[] } | undefined): string[] {
  const out: string[] = [];
  const walk = (n: Node) => {
    for (const t of n.tabs) if (t.kind === "thread" && t.threadId && !out.includes(t.threadId)) out.push(t.threadId);
    n.children.forEach(walk);
  };
  const root = layout?.spaces.find(s => s.id === layout.currentSpaceId)?.root;
  if (root) walk(root);
  return out;
}

/** Whether links has the pull request: its number in its repository, in any case. */
export function linksPullRequest(links: readonly PullRequestTarget[] | undefined, target: PullRequestTarget) {
  return !!links?.some(l => l.number === target.number && l.repo.toLowerCase() === target.repo.toLowerCase());
}
