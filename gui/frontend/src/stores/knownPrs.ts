import { useEffect, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { knownPullRequests, prKey, type KnownPr, type LinkedPrRef } from "@/lib/knownPrs";
import { DASHBOARD_KEY, dashboardResource, watchProjects } from "./gh";
import { prefetchPullRequest } from "./prPrefetch";
import { pullRequestAt, usePullRequestsStore } from "./pullRequests";
import { useThreadsStore } from "./threads";

/**
 * The one list of pull requests the GUI knows (lib/knownPrs.ts): what every picker reads (the
 * composer's `#`, the Go to Pull Request page). A pull request tag's tooltip reads one of them
 * (stores/gh useKnownPullRequest).
 */

const SEP = "\u0001";
const NO_LINKS: readonly string[] = [];

export interface KnownPullRequests {
  /** Each pull request once (lib/knownPrs KnownPr); empty while not watching. */
  list: readonly KnownPr[];
  /** The dashboard's first read has settled (data or an error): until then a picker shows no card. */
  loaded: boolean;
}

const NOT_WATCHING: KnownPullRequests = { list: [], loaded: false };

/**
 * Every pull request the GUI knows, while `watch`: those the window has a copy of (the
 * dashboard's lists, the project-wide ones with them, the branches' and the details on hand)
 * and every thread's linked ones, one nothing has read kept without a copy. Every
 * repository: a picker ranks the draft's own first.
 *
 * Watching holds the dashboard's watch and the project-wide lists' lease
 * (stores/gh watchProjects, as the Pull Requests page does while mounted), so those lists
 * are present and kept fresh; nothing else is polled. Not watching, it selects nothing and
 * returns an empty list: hold it only while the picker is open.
 */
export function useKnownPullRequests(watch: boolean): KnownPullRequests {
  useEffect(() => {
    if (!watch) return undefined;
    // The lease first: a dashboard read the watch starts then already renews it.
    const releaseProjects = watchProjects();
    const release = dashboardResource.watch(DASHBOARD_KEY);
    return () => {
      release();
      releaseProjects();
    };
  }, [watch]);
  const loaded = dashboardResource.store((s) => {
    const entry = watch ? s.entries[DASHBOARD_KEY] : undefined;
    return entry !== undefined && (entry.data !== null || entry.error !== null);
  });
  const read = usePullRequestsStore((s) => (watch ? s : null));
  // Primitive strings: a thread update that leaves its links alone re-renders nothing.
  const links = useThreadsStore(
    useShallow((s) => (watch ? Object.values(s.byId).flatMap((t) => t.linkedPullRequests.map((l) => [l.slug, String(l.number), l.url].join(SEP))) : NO_LINKS)),
  );
  return useMemo(() => {
    if (read === null) return NOT_WATCHING;
    const linked = links.map((l): LinkedPrRef => {
      const [slug = "", n = "0", url = ""] = l.split(SEP);
      // By the name the pull request has now: a link keeps the one its repository had.
      const pr = pullRequestAt(read, prKey(slug, Number(n)));
      return pr ? { slug: pr.repoSlug, number: pr.number, url } : { slug, number: Number(n), url };
    });
    return { list: knownPullRequests(Object.values(read.byKey), linked), loaded };
  }, [read, links, loaded]);
}

/**
 * Reads the detail of each listed pull request with no title yet (a linked one nothing has
 * read, a partial poll row), so its row gains a title and state while the card is open. A
 * one-off read each, within the hover prefetch's caps and backoff (stores/prPrefetch.ts); no
 * polling: the read is not kept alive.
 */
export function useReadUntitled(rows: readonly KnownPr[]): void {
  const keys = rows.filter((k) => !k.pr?.title).map((k) => k.key).join(" ");
  useEffect(() => {
    if (keys === "") return;
    for (const key of keys.split(" ")) prefetchPullRequest(key);
  }, [keys]);
}
