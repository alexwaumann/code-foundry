/**
 * Which pull request a selection resolves to, for the Pull request surface: the
 * selection's worktree (a thread's, a worktree row, a project row's main
 * worktree) → its branch → the branch's pull requests (branchPullRequestsResource).
 * Pure: the surface spec feeds it the stores' current state.
 */
import type { PullRequestView } from "@/api/gh";
import type { PluginMenuTarget } from "@/api/pluginMenu";
import { deriveContext } from "@/stores/context";
import { makeTab, pullRequestTabId, type Tab } from "@/shell/host";
import { findWorktree, type ProjectsData } from "@/stores/projects";
import type { ThreadsData } from "@/stores/threads";
import type { Selection } from "@/stores/ui";

export const PULL_REQUEST_KIND = "pullrequest";

/** A pull request a panel tab names. */
export interface PrRef {
  slug: string;
  number: number;
}

/** The tab for a pull request: params { slug, number }, title "#<number>", one id however the slug is spelled. */
export function pullRequestTab(ref: PrRef): Tab {
  const number = String(ref.number);
  return { ...makeTab(PULL_REQUEST_KIND, `#${number}`, { slug: ref.slug, number }), id: pullRequestTabId(ref.slug, number) };
}

/** A pull request as a Plugins ▸ menu names it (owner/name#123, in lower case). */
export function pluginMenuTargetOf(ref: PrRef): PluginMenuTarget {
  return { kind: "pr", ref: `${ref.slug.toLowerCase()}#${String(ref.number)}` };
}

/** owner/name#123 (the context's activePullRequest) as a PrRef; null for anything else. */
export function prRefOf(v: string): PrRef | null {
  const i = v.lastIndexOf("#");
  return i > 0 ? prRefOfTab({ params: { slug: v.slice(0, i), number: v.slice(i + 1) } }) : null;
}

/** The pull request a tab names, or null when its params are not one. */
export function prRefOfTab(tab: Pick<Tab, "params">): PrRef | null {
  const slug = tab.params.slug ?? "";
  const number = Number(tab.params.number);
  return slug.includes("/") && Number.isInteger(number) && number > 0 ? { slug, number } : null;
}

export interface SelectionStores {
  projects: ProjectsData;
  threads: ThreadsData;
}

/** GitHub slug (lower case, like branchKey's users) and branch the selection looks at; null without both. */
export function selectionBranch(sel: Selection, s: SelectionStores): { slug: string; branch: string } | null {
  if (sel.kind === "none" || sel.kind === "view") return null;
  const ctx = deriveContext(sel, s.projects, s.threads);
  const project = s.projects.byId[ctx.activeProjectId];
  const slug = project?.githubSlug.toLowerCase() ?? "";
  const branch = findWorktree(s.projects, ctx.activeProjectId, ctx.activeWorktreePath)?.branch ?? "";
  return slug && branch ? { slug, branch } : null;
}

/** The branch's pull request to show: the first open one, else the first listed (most recent). */
export function pickPullRequest(prs: readonly PullRequestView[]): PullRequestView | null {
  return prs.find((p) => p.state === "open") ?? prs[0] ?? null;
}

/**
 * The pull request of the selection's branch, if its branch pull requests are loaded.
 * `prsOf` are those of (slug, branch) as they are now; none while not loaded.
 */
export function selectionPullRequest(
  sel: Selection,
  s: SelectionStores,
  prsOf: (slug: string, branch: string) => readonly PullRequestView[],
): PrRef | null {
  const at = selectionBranch(sel, s);
  if (!at) return null;
  const pr = pickPullRequest(prsOf(at.slug, at.branch));
  return pr ? { slug: pr.repoSlug || at.slug, number: pr.number } : null;
}
