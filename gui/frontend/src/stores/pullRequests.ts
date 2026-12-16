/**
 * The window's one copy of each pull request: the fields that every answer about it has
 * (PullRequestView). The lists (the dashboard, a branch's) and the details in stores/gh.ts
 * hold keys into it and what is their own, so a change that any answer brings shows in every
 * view in the same commit, and no two views can disagree.
 *
 * Of two answers about one pull request the one with the higher revision is the newer,
 * whichever arrived last. The daemon gives every change the next one, so nothing here
 * compares times or fields. A copy stays while a list or a detail names it (sweep).
 */
import { useMemo } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { PullRequestView } from "@/api/gh";
import { prKey } from "@/lib/knownPrs";

/** Key of a pull request: "owner/name#number", the slug in lower case, as the daemon's. */
export const pullRequestKey = prKey;

interface PullRequestsState {
  /** By pullRequestKey of the name each one has now. Read it through pullRequestAt. */
  byKey: Readonly<Record<string, PullRequestView>>;
  /** Other names that one was asked for by or had before (a renamed repository): that key to its key in byKey. */
  names: Readonly<Record<string, string>>;
  /**
   * Keys in byKey that only the project-wide lists name. The daemon polls those only while
   * the Pull Requests page or a picker is open (stores/gh watchProjects), so without one they
   * may say what was true at an earlier visit.
   */
  projectOnly: Readonly<Record<string, true>>;
}

const EMPTY: PullRequestsState = { byKey: {}, names: {}, projectOnly: {} };

export const usePullRequestsStore = create<PullRequestsState>()(() => EMPTY);

/** The key in byKey of the pull request that key names. */
const keyNow = (s: Pick<PullRequestsState, "byKey" | "names">, key: string): string => (key in s.byKey ? key : (s.names[key] ?? key));

/** The copy of the pull request that key names; null when nothing on hand names it. */
export const pullRequestAt = (s: PullRequestsState, key: string): PullRequestView | null => s.byKey[keyNow(s, key)] ?? null;

/** The copies that keys name, in their order. */
export const pullRequestsAt = (s: PullRequestsState, keys: readonly string[]): PullRequestView[] => keys.flatMap((k) => pullRequestAt(s, k) ?? []);

/** Whether only a list that nobody may be polling names it (projectOnly). */
export const isProjectOnly = (s: PullRequestsState, key: string): boolean => keyNow(s, key) in s.projectOnly;

/** The copy of one pull request, while mounted; null for none. */
export function usePullRequest(key: string | null): PullRequestView | null {
  return usePullRequestsStore((s) => (key === null ? null : pullRequestAt(s, key)));
}

const NONE: readonly string[] = [];

/** Looks up the copies among `keys` (pullRequestsAt), while mounted: the same function until one of them changes. */
export function usePullRequestsOf(keys: readonly string[] | null): (of: readonly string[]) => PullRequestView[] {
  const all = keys ?? NONE;
  const rows = usePullRequestsStore(useShallow((s) => all.map((k) => pullRequestAt(s, k))));
  return useMemo(() => {
    const at = new Map(all.map((k, i) => [k, rows[i] ?? null]));
    return (of) => of.flatMap((k) => at.get(k) ?? []);
  }, [all, rows]);
}

/**
 * The copies that were here when the daemon restarted. Its revisions start at its clock, and a
 * clock can be set back, so the first answer about each of these is taken whatever its revision.
 */
const beforeRestart = new Set<string>();

/** The daemon restarted (stores/events.ts). */
export function pullRequestsRestarted(): void {
  for (const key of Object.keys(usePullRequestsStore.getState().byKey)) beforeRestart.add(key);
}

/**
 * Whether an answer replaces the copy at key. The same revision is the same pull request, so
 * the copy stays the same object. 0 is older than any: a detail that keeps the commit before a
 * push has it, and must not put that back over the row. Between two without one (a daemon from
 * before it) nothing says which is newer: the last to arrive.
 */
function replaces(row: PullRequestView, held: PullRequestView, key: string): boolean {
  const restarted = beforeRestart.delete(key);
  if (!restarted && row.revision !== held.revision) return row.revision > held.revision;
  return (restarted || row.revision === 0) && JSON.stringify(row) !== JSON.stringify(held);
}

/**
 * Takes the pull requests of one answer into the store and returns their keys, in order.
 * `asked` is the key of the one that the answer was asked for by name, which may be an old
 * name of it.
 */
export function takePullRequests(rows: readonly PullRequestView[], asked?: string): string[] {
  const s = usePullRequestsStore.getState();
  const now: { byKey: Record<string, PullRequestView>; names: Record<string, string> } = { byKey: s.byKey, names: s.names };
  let byNode: Map<string, string> | null = null;
  const put = (key: string, row: PullRequestView) => {
    if (now.byKey === s.byKey) now.byKey = { ...s.byKey };
    now.byKey[key] = row;
    if (row.nodeId !== "") byNode?.set(row.nodeId, key);
  };
  const name = (key: string, of: string | null) => {
    if (of === null ? !(key in now.names) : now.names[key] === of) return;
    const { [key]: _was, ...rest } = now.names;
    now.names = of === null ? rest : { ...rest, [key]: of };
  };
  /** Where a pull request is held: under its name, or by its node id under the one it had before. */
  const find = (row: PullRequestView, key: string): string | null => {
    const at = keyNow(now, key);
    const held = now.byKey[at];
    if (held && (row.nodeId === "" || held.nodeId === "" || held.nodeId === row.nodeId)) return at;
    if (row.nodeId === "") return null;
    byNode ??= new Map(Object.entries(now.byKey).map(([k, p]) => [p.nodeId, k]));
    return byNode.get(row.nodeId) ?? null;
  };
  const keys = rows.map((row) => {
    const key = pullRequestKey(row.repoSlug, row.number);
    const at = find(row, key);
    if (at === null) {
      // New, or another repository has taken the name of one that is held.
      const taken = now.byKey[key];
      if (!taken || replaces(row, taken, key)) {
        name(key, null);
        put(key, row);
      }
      return key;
    }
    const held = now.byKey[at];
    if (held && !replaces(row, held, at)) return at;
    if (at !== key) {
      const { [at]: _moved, ...rest } = now.byKey;
      now.byKey = rest;
      name(key, null);
      name(at, key);
      for (const [k, to] of Object.entries(now.names)) if (to === at) name(k, key);
    }
    put(key, row);
    return key;
  });
  const [only] = keys;
  if (asked !== undefined && only !== undefined && asked !== only && !(asked in now.byKey)) name(asked, only);
  if (now.byKey !== s.byKey || now.names !== s.names) usePullRequestsStore.setState(now);
  return keys;
}

/** Who names pull requests now (stores/gh.ts): keys, each any number of times. */
export interface PullRequestHolders {
  /** The viewer's lists, the branches' and the details. */
  held: readonly string[];
  /** The project-wide lists. */
  projects: readonly string[];
  /** Details that are still being read. They keep a copy as it is, whoever named it before. */
  asked: readonly string[];
}

/**
 * Drops every copy that nobody names any more. stores/gh.ts runs it after each change of its
 * lists and details, so they bound what is here.
 */
export function sweepPullRequests({ held, projects, asked }: PullRequestHolders): void {
  const s = usePullRequestsStore.getState();
  const core = new Set(held.map((k) => keyNow(s, k)));
  const only = new Set(projects.map((k) => keyNow(s, k)).filter((k) => k in s.byKey && !core.has(k)));
  for (const k of asked) {
    const at = keyNow(s, k);
    if (!(at in s.byKey) || core.has(at) || only.has(at)) continue;
    (at in s.projectOnly ? only : core).add(at);
  }
  const next: Partial<PullRequestsState> = {};
  const gone = Object.keys(s.byKey).filter((k) => !core.has(k) && !only.has(k));
  if (gone.length > 0) {
    for (const k of gone) beforeRestart.delete(k);
    const byKey = Object.fromEntries(Object.entries(s.byKey).filter(([k]) => core.has(k) || only.has(k)));
    next.byKey = byKey;
    if (Object.values(s.names).some((to) => !(to in byKey))) next.names = Object.fromEntries(Object.entries(s.names).filter(([, to]) => to in byKey));
  }
  const was = Object.keys(s.projectOnly);
  if (was.length !== only.size || was.some((k) => !only.has(k))) next.projectOnly = Object.fromEntries([...only].map((k) => [k, true as const]));
  if (Object.keys(next).length > 0) usePullRequestsStore.setState(next);
}
