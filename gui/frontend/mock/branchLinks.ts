/**
 * Branch links, as the daemon's (internal/daemon/linked_prs_branch.go): a thread's linked
 * pull requests include every pull request the GitHub cache lists (the dashboards and the
 * watched branches) whose head is a branch the thread works on, in its project's GitHub
 * repository, other than the project's default branch. Pure: the world gives it the threads,
 * each one's checkouts and the cached pull requests, and links what it returns.
 */
import type { PrInit } from "./github";

/** One of a thread's checkouts, as branch links read it (the world's MockCheckout). */
export interface BranchCheckout {
  projectId: string;
  branch: string;
  missing: boolean;
  primary: boolean;
  worktreeMode: boolean;
}

/** A thread, as branch links read it. */
export interface BranchThread {
  id: string;
  createdAt: Date;
  archived: boolean;
  /** Thread.branch: the branch a worktree-mode thread was created for. */
  branch: string;
  linkedUrls: readonly string[];
  checkouts: readonly BranchCheckout[];
}

/** A project, as branch links read it. */
export interface BranchProject {
  githubSlug: string;
  defaultBranch: string;
}

/** A new branch link: the pull request, linked at its creation (now when unknown), and the head it matched. */
export interface BranchLink {
  slug: string;
  number: number;
  url: string;
  linkedAt: Date;
  head: string;
}

const key = (slug: string, head: string) => `${slug.toLowerCase()}\u0000${head}`;

/** prsByHead: by repository and head branch, each branch's oldest first; placeholders and forks left out. */
function prsByHead(prs: readonly PrInit[]): Map<string, PrInit[]> {
  const out = new Map<string, PrInit[]>();
  const seen = new Set<string>();
  for (const p of prs) {
    if (!p.headRef || !p.url || p.number <= 0 || !p.repoSlug || p.isCrossRepository) continue;
    // The cache holds one copy of each pull request.
    const ref = `${p.repoSlug.toLowerCase()}#${String(p.number)}`;
    if (seen.has(ref)) continue;
    seen.add(ref);
    const k = key(p.repoSlug, p.headRef);
    out.set(k, [...(out.get(k) ?? []), p]);
  }
  const ms = (p: PrInit) => (p.createdAt ? Number(p.createdAt.seconds) * 1000 + Math.floor(p.createdAt.nanos / 1e6) : 0);
  for (const list of out.values()) list.sort((a, b) => ms(a) - ms(b) || a.number - b.number);
  return out;
}

/** threadBranches: the branches t works on, each in its project's repository; the default branch and slugless projects left out. */
function threadBranches(t: BranchThread, project: (id: string) => BranchProject | undefined): { slug: string; head: string }[] {
  const out: { slug: string; head: string }[] = [];
  for (const c of t.checkouts) {
    const r = project(c.projectId);
    if (!r?.githubSlug || !r.defaultBranch) continue;
    const head = c.missing && (c.worktreeMode || c.primary) ? t.branch : c.branch;
    if (!head || head === r.defaultBranch) continue;
    const slug = r.githubSlug.toLowerCase();
    if (!out.some((k) => k.slug === slug && k.head === head)) out.push({ slug, head });
  }
  return out;
}

/**
 * branchLinksFor: each thread that is not archived, oldest first, with the pull requests on
 * its branches it has not linked yet. Threads with nothing new are left out.
 */
export function branchLinksFor(threads: readonly BranchThread[], project: (id: string) => BranchProject | undefined, cached: readonly PrInit[], now: Date): { id: string; links: BranchLink[] }[] {
  const idx = prsByHead(cached);
  if (idx.size === 0) return [];
  const sorted = [...threads].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const out: { id: string; links: BranchLink[] }[] = [];
  for (const t of sorted) {
    if (t.archived) continue;
    const links: BranchLink[] = [];
    const has = (url: string) => t.linkedUrls.some((u) => u.toLowerCase() === url.toLowerCase()) || links.some((l) => l.url.toLowerCase() === url.toLowerCase());
    for (const k of threadBranches(t, project)) {
      for (const p of idx.get(key(k.slug, k.head)) ?? []) {
        if (has(p.url)) continue;
        const at = p.createdAt ? new Date(Number(p.createdAt.seconds) * 1000 + Math.floor(p.createdAt.nanos / 1e6)) : now;
        links.push({ slug: k.slug, number: p.number, url: p.url, linkedAt: at, head: k.head });
      }
    }
    if (links.length > 0) out.push({ id: t.id, links });
  }
  return out;
}
