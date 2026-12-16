/**
 * A pull request's diff tab's data (components/diff/PrDiffView.tsx): the pull request's diff,
 * read while the tab shows, and warmed ahead of it while the pull request's page does, for its
 * Diff button (warmPullRequestDiff). Keyed like the detail (pullRequestKey). The daemon serves its cached
 * diff when it was fetched for the head and base in the cached detail, so the tab reads it only
 * after the detail loaded; when either commit moves, a watched diff is read again (syncPullRequestDiffs).
 */
import { notify } from "@/lib/notify";
import { create } from "zustand";
import { getPullRequestDiff, getPullRequestFile, type PullRequestDiffView } from "@/api/prDiff";
import { errorMessage } from "@/api/stream";
import type { FileDiffContentsLoader } from "@pierre/diffs";
import { ExpandError, prFileLoader } from "@/components/pr/diffModel";
import { pullRequestDetailResource, pullRequestKey } from "./gh";
import { prefetchHeld } from "./prPrefetch";
import { createResource } from "./resource";

function parseKey(key: string): [string, number] {
  const i = key.lastIndexOf("#");
  return [key.slice(0, i), Number(key.slice(i + 1))];
}

/**
 * Key: pullRequestKey(slug, number). No keep-alive: both commit SHAs decide when to read again.
 * Like the detail's, a read nobody holds any more is aborted, and leaves the daemon's queue.
 */
export const pullRequestDiffResource = createResource(
  (key, signal) => {
    const [slug, number] = parseKey(key);
    return getPullRequestDiff(slug, number, false, undefined, signal);
  },
  { abortOnRelease: true },
);

/** How long a landed detail waits before its diff is read, and between looks at a busy queue. */
export const DIFF_WARM_AFTER_MS = 600;

/**
 * Reads key's diff before the diff tab asks, behind what someone is waiting for: it starts
 * once no detail read is in flight, and not at all while reads would fail or spend a budget
 * that is running out (prefetchHeld). Returns the release: a read not finished by then is
 * abandoned.
 */
export function warmPullRequestDiff(key: string): () => void {
  let release: (() => void) | null = null;
  const tick = () => {
    if (prefetchHeld()) return;
    const busy = Object.values(pullRequestDetailResource.store.getState().entries).some((e) => e.loading);
    if (busy) timer = setTimeout(tick, DIFF_WARM_AFTER_MS);
    else release = pullRequestDiffResource.watch(key);
  };
  let timer = setTimeout(tick, DIFF_WARM_AFTER_MS);
  return () => {
    clearTimeout(timer);
    release?.();
  };
}

interface PrDiffState {
  /** pullRequestKey → a refresh in flight. */
  refreshing: Readonly<Record<string, boolean>>;
}

export const usePrDiffStore = create<PrDiffState>()(() => ({ refreshing: {} }));

/**
 * The strip's refresh button: fetches the diff from GitHub (refresh=true) and writes it
 * into the resource. A failure becomes the entry's error over the diff shown.
 */
export async function refreshPullRequestDiff(slug: string, number: number): Promise<void> {
  const key = pullRequestKey(slug, number);
  if (usePrDiffStore.getState().refreshing[key]) return;
  usePrDiffStore.setState((s) => ({ refreshing: { ...s.refreshing, [key]: true } }));
  try {
    pullRequestDiffResource.set(key, { data: await getPullRequestDiff(slug, number, true) });
  } catch (err) {
    pullRequestDiffResource.set(key, { error: errorMessage(err) });
  } finally {
    usePrDiffStore.setState((s) => {
      const { [key]: _done, ...rest } = s.refreshing;
      return { refreshing: rest };
    });
  }
}

/** Commit pairs a re-read was already asked for, by key: the daemon may answer with the same diff (its detail not yet moved). */
const asked = new Map<string, string>();

/**
 * Ask once per head and base until the daemon catches up. Clearing a satisfied
 * request lets a later move back to the same pair trigger another read.
 */
function syncPullRequestDiff(key: string, head: string, base: string, diff: PullRequestDiffView | null): void {
  if (!head || !diff || (diff.headSha === head && (!base || diff.baseSha === base))) {
    asked.delete(key);
    return;
  }
  const pair = head + "/" + base;
  if (asked.get(key) === pair) return;
  asked.set(key, pair);
  pullRequestDiffResource.invalidate(key);
}

/**
 * Runs on every change to the details or the diffs: each diff someone watches (the diff tab,
 * or the pull request's page warming it) follows both commits. A diff nobody watches is
 * left alone, and keeps no re-read asked for: its next watch reads it anyway.
 */
function syncPullRequestDiffs(): void {
  const details = pullRequestDetailResource.store.getState().entries;
  const diffs = pullRequestDiffResource.store.getState().entries;
  const watched = new Set(pullRequestDiffResource.watched());
  for (const key of asked.keys()) if (!watched.has(key)) asked.delete(key);
  for (const key of watched) {
    const pr = details[key]?.data?.pullRequest;
    if (!diffs[key]?.loading) syncPullRequestDiff(key, pr?.headSha ?? "", pr?.baseSha ?? "", diffs[key]?.data ?? null);
  }
}
pullRequestDetailResource.store.subscribe(syncPullRequestDiffs);
pullRequestDiffResource.store.subscribe(syncPullRequestDiffs);

/** loadDiffFiles' read, through the daemon (cached there by repository, commit and path). */
export const readPullRequestFile = (repoSlug: string, ref: string, path: string) => getPullRequestFile(repoSlug, ref, path);

/** A hunk expansion that could not load its file: toasted once per file. */
export function expandFailed(path: string, err: unknown): void {
  const why = err instanceof ExpandError ? err.message : errorMessage(err);
  notify({ level: "error", title: "Cannot expand the diff", id: `pr-expand:${path}`, description: `${path}: ${why}` });
}

/**
 * What expands a pull request's hunks: the file read at the head commit (prFileLoader), a
 * failure toasted once per file. The head side of a fork's pull request lives in the fork;
 * GitHub also keeps the head commit in the base repository, which serves when the fork is
 * unknown (closed, deleted).
 */
export function pullRequestFileLoader(slug: string, headRepo: string, head: string): FileDiffContentsLoader {
  const load = prFileLoader(headRepo || slug, head, readPullRequestFile);
  return (fd) =>
    load(fd).catch((err: unknown) => {
      expandFailed(fd.name, err);
      throw err;
    });
}
