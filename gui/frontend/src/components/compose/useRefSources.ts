import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import type { KnownPr } from "@/lib/knownPrs";
import type { CompletionGroup } from "@/lib/completion";
import { artifactCandidates, mentionGroups, prCandidates, prEnterPicks, prItems, threadCandidates, type ThreadRow } from "@/lib/tagCandidates";
import { statusLine, statusText } from "@/lib/statusLine";
import { NO_PROJECT } from "@/lib/threadRow";
import { useArtifacts } from "@/stores/artifacts";
import { useKnownPullRequests, useReadUntitled } from "@/stores/knownPrs";
import { useProjectsStore } from "@/stores/projects";
import { useThreadsStore } from "@/stores/threads";
import type { EditorTrigger } from "./PromptEditor";
import type { CompletionSource } from "./useCompletion";

/**
 * The completion sources for thread and pull request tags: `@` offers other threads beside the
 * files, `#` the pull requests the GUI knows. Hooks only; matching and rows are
 * lib/tagCandidates.ts.
 */

const SEP = "\u0001";
const NONE: readonly string[] = [];
const NO_ROWS: readonly KnownPr[] = [];

/** What a thread is doing, in the sidebar's words, without a time: "Working", "Needs input · Bash", "Idle". */
function statusWords(t: Parameters<typeof statusLine>[0]): string {
  const l = statusLine(t);
  return l.kind === "place" ? "Idle" : statusText({ ...l, at: null }, 0);
}

/** The thread rows for a `@` query (null: none): name, then "project · status". */
function useThreadRows(query: string | null, currentId: string): ThreadRow[] {
  // Primitive strings, so a thread that changes in a way the rows do not show re-renders nothing.
  const keys = useThreadsStore(
    useShallow((s) =>
      query === null ? NONE : threadCandidates(Object.values(s.byId), query, currentId).map((t) => [t.id, t.name, t.projectId, statusWords(t)].join(SEP)),
    ),
  );
  const projects = useProjectsStore(
    useShallow((s) =>
      keys.map((k) => {
        const projectId = k.split(SEP)[2] ?? "";
        return projectId ? (s.byId[projectId]?.name ?? projectId) : NO_PROJECT;
      }),
    ),
  );
  return useMemo(
    () =>
      keys.map((k, i) => {
        const [id = "", name = "", , status = ""] = k.split(SEP);
        return { id, name, detail: `${projects[i] ?? ""} · ${status}` };
      }),
    [keys, projects],
  );
}

/** The artifacts a `@` query offers (lib/tagCandidates artifactCandidates), read while "@" is live. */
function useArtifactRows(query: string | null, currentId: string) {
  const all = useArtifacts(query !== null);
  const residents = useThreadsStore(useShallow((s) => (query === null ? NONE : Object.values(s.byId).flatMap((t) => (t.resident ? [t.id] : [])))));
  return useMemo(() => (query === null ? [] : artifactCandidates(all, query, currentId, new Set(residents))), [all, query, currentId, residents]);
}

/**
 * `@`: other threads (lib/tagCandidates threadCandidates: active, not this one, at most
 * three) in a "Threads" group, above the files, or below them when the best thread only
 * contains the query; and artifacts in an "Artifacts" group, always last (lib/tagCandidates
 * mentionGroups). The rows answer the query the files answer, so the groups move together
 * while the file search catches up; without files (a composer without a project) the
 * trigger's own.
 * Once threads are listed the files get a "Files" heading (a draft with several projects
 * keeps its project headings).
 */
export function useMentionSource(trigger: EditorTrigger | null, files: CompletionSource | null, currentThreadId: string): CompletionSource {
  const live = trigger?.char === "@" ? trigger.query : null;
  const withFiles = files !== null && files.available;
  const query = withFiles ? files.query : live;
  const rows = useThreadRows(query, currentThreadId);
  const artifacts = useArtifactRows(query, currentThreadId);
  // Only while "@" is live: otherwise every thread update would rank the whole list again.
  const anyThread = useThreadsStore((s) => live !== null && threadCandidates(Object.values(s.byId), "", currentThreadId, 1).length > 0);
  const fileGroups = withFiles ? files.groups : null;
  const groups = useMemo<CompletionGroup[]>(() => (query === null ? [] : mentionGroups(rows, query, fileGroups ?? [], artifacts)), [query, rows, fileGroups, artifacts]);
  const label = rows.length === 0 ? "Files" : withFiles ? "Threads and files" : "Threads";
  return {
    char: "@",
    label,
    available: withFiles || anyThread || artifacts.length > 0,
    groups,
    query,
    searching: withFiles && files.searching,
    emptyText: !withFiles ? "No threads match" : anyThread ? "No threads or files match" : files.emptyText,
  };
}

/** The draft's GitHub repositories ("owner/repo", lower case), from its projects: `#` ranks them first. */
export function useProjectSlugs(projectIds: readonly string[]): readonly string[] {
  return useProjectsStore(
    useShallow((s) => [...new Set(projectIds.map((id) => s.byId[id]?.githubSlug.toLowerCase() ?? "").filter((slug) => slug !== ""))]),
  );
}

/**
 * `#`: the pull requests the GUI knows in every repository (stores/knownPrs.ts, the one
 * list every picker reads; watched only while "#" is live), matched by number or title, the
 * draft's own repositories (`slugs`) first among equal matches, at most five. A query
 * nothing matches shows no card at all (quiet), so "#1 priority" or an issue number stays
 * text and Enter still sends; only a pick makes a tag, and Enter picks only on intent (arrow
 * keys, or the exact number: prEnterPicks), so "fixes #18" + Enter sends as typed while #187
 * is listed. No card until the list has loaded. A listed row with no title yet has its
 * detail read once (useReadUntitled).
 */
export function usePrSource(trigger: EditorTrigger | null, slugs: readonly string[]): CompletionSource {
  const query = trigger?.char === "#" ? trigger.query : null;
  const known = useKnownPullRequests(query !== null);
  const rows = useMemo(() => (query === null ? NO_ROWS : prCandidates(known.list, query, slugs)), [known.list, query, slugs]);
  useReadUntitled(rows);
  const groups = useMemo<CompletionGroup[]>(() => {
    if (query === null || rows.length === 0) return [];
    return [{ key: "prs", heading: null, items: prItems(rows, query) }];
  }, [rows, query]);
  return {
    char: "#",
    label: "Pull requests",
    available: known.loaded && known.list.length > 0,
    groups,
    query,
    searching: false,
    emptyText: "",
    quietEmpty: true,
    enterPicks: prEnterPicks,
  };
}
