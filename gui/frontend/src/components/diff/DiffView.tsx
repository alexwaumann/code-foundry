import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { GitCompare, TriangleAlert } from "lucide-react";
import { compareWorktree, listCompareCommits, type CompareCommitView, type CompareLogView, type CompareSource, type CompareTarget, type CompareView } from "@/api/compare";
import { FileEmptyState, FileLoading, NoticeBar } from "@/components/viewer/states";
import { useOnWindowVisible, useTabRead, useThrottled, useWorktreeChanges } from "@/components/viewer/useTabRead";
import { Button } from "@/components/ui/button";
import { DefaultView } from "@/components/plugin/DefaultView";
import { listPace, REFRESH_DEBOUNCE_MS } from "@/lib/pace";
import { useHeight, useWidth } from "@/lib/useWidth";
import type { DiffLocation, LocationChange } from "@/pagelib/view";
import { setTabParams } from "@/shell/host";
import { useShellPane } from "@/shell/paneContext";
import { findWorktree, useProjectsStore } from "@/stores/projects";
import { diffOfTab, diffTab, leavesMark, sameSource, sourceParam, type DiffTarget } from "@/surfaces/diffTarget";
import { diffLocation, diffViewTarget, movedDiff } from "@/surfaces/pageLocation";
import { CommitBand } from "./CommitBand";
import { CommitList } from "./CommitList";
import { commitsHeight, commitsShown, leaveCommit, listSides, viewCommit } from "./commits";
import { CompareBar } from "./CompareBar";
import { compareLogCache, compareWorktreeCache, invalidateWorktreeDiffCaches } from "./diffCaches";
import { DiffFile } from "./DiffFile";
import { DiffBand, PageFrame } from "./DiffFrame";
import { useDiffName } from "./diffName";
import { FileList } from "@/components/changes/FileList";
import { buildFileRows, type FileRow } from "@/lib/changes";
import { diffTitle, pickRow, shortRef, sourceLabel } from "./files";
import { useIndexChanges, useStatusChanges } from "./useStatusChanges";

/** Below this the panel cannot hold a rail beside a readable diff: the list goes on top. Its real width, not the window's. */
export const RAIL_MIN = 620;

const NO_REMOTES: readonly string[] = [];
const NO_PATHS: readonly string[] = [];
const NO_COMMITS: readonly CompareCommitView[] = [];

interface DiffViewProps {
  tabId: string;
  tabTitle: string;
  target: DiffTarget;
}

/**
 * Changes what the tab shows and keeps: nothing about that opens or activates it. Each change goes
 * over the tab's newest params (one still on its way included, the seam's queue), not the ones of a
 * render, so two changes in a row (a filter, then a swap) both stand.
 */
function useKeep(tabId: string, target: DiffTarget) {
  return useCallback(
    (t: Partial<DiffTarget>) => {
      setTabParams("current", tabId, (now) => diffTab({ ...(diffOfTab({ params: now }) ?? target), ...t, ...(leavesMark(t) && { mark: undefined }) }).params);
    },
    [target, tabId],
  );
}

function Comparison({ tabId, tabTitle, target }: DiffViewProps) {
  const { project, worktree, base, head } = target;
  const compare = useMemo<CompareTarget>(() => ({ projectId: project, worktree, base, head }), [project, worktree, base, head]);
  const paths = target.paths ?? NO_PATHS;
  const [pace, setPace] = useState(REFRESH_DEBOUNCE_MS);
  // A commit does not change, so only Refresh reads it again.
  const inCommit = target.commit !== undefined;
  const read = useTabRead<CompareView>(
    [project, worktree, sourceParam(base), sourceParam(head), ...paths].join("\u0000"),
    async (signal) => {
      const start = performance.now();
      const view = await compareWorktree(compare, paths, undefined, signal);
      setPace(listPace(performance.now() - start));
      return view;
    },
    { cache: compareWorktreeCache, mode: inCommit ? "fresh" : "revalidate" },
  );
  // The Commits section's list, of the sides the tab had before a commit took them.
  const showCommits = commitsShown(target);
  const sides = listSides(target);
  const log = useTabRead<CompareLogView | null>(
    [project, worktree, sourceParam(sides.base), sourceParam(sides.head), String(showCommits)].join("\u0000"),
    async (signal) => (showCommits ? listCompareCommits({ projectId: project, worktree, ...sides }, undefined, signal) : null),
    { cache: compareLogCache, mode: "revalidate" },
  );
  const { reload: readList } = read;
  const { reload: readLog } = log;
  const reload = useCallback(() => {
    invalidateWorktreeDiffCaches(project, worktree);
    readList();
    readLog();
  }, [project, worktree, readList, readLog]);
  const throttled = useThrottled(reload, pace, read.loading);
  const later = useCallback(() => {
    if (!inCommit) throttled();
  }, [inCommit, throttled]);
  useOnWindowVisible(later);
  useWorktreeChanges(project, worktree, later);
  useStatusChanges(project, worktree, later);
  useIndexChanges(base.kind === "staged" || head.kind === "staged" ? worktree : "", later);

  const [ref, width] = useWidth(RAIL_MIN);
  const height = useHeight(ref);
  const rail = width >= RAIL_MIN;
  const view = read.data;
  // Moving between commits keeps the last list up until the next answers, so the rail and the place in it stay.
  const [lastView, setLastView] = useState<CompareView | null>(null);
  if (view && view !== lastView) setLastView(view);
  const listView = view ?? (inCommit && !read.error ? lastView : null);
  const rows = useMemo(() => buildFileRows(listView?.files ?? []), [listView]);
  const current = view ? pickRow(rows, target.file) : null;
  const listed = current !== null && rows.includes(current);
  const remotes = useProjectsStore((s) => s.byId[project]?.remotes) ?? NO_REMOTES;
  const slug = useProjectsStore((s) => s.byId[project]?.githubSlug);
  const name = useProjectsStore((s) => s.byId[project]?.name ?? project);
  const branch = useProjectsStore((s) => findWorktree(s, project, worktree)?.branch ?? "");

  useDiffName(tabId, tabTitle, target, view ? diffTitle(view, { branch, remotes, project: name, own: target.own }) : "");

  // What the tab shows and keeps as it is used.
  const keep = useKeep(tabId, target);
  const go = keep;
  // The first file shown is the tab's from here on, or the next one to sort above it takes over. It
  // goes only in a tab with no file in its newest params: a pick still on its way to the layout is
  // the tab's already, and the list answering again before the layout has it must not undo it.
  useEffect(() => {
    if (target.file || !current) return;
    setTabParams("current", tabId, (now) => {
      const was = diffOfTab({ params: now }) ?? target;
      return was.file ? now : diffTab({ ...was, file: current.path, oldPath: current.oldPath, mark: undefined }).params;
    });
  }, [tabId, target, current]);
  const pick = useCallback(
    (r: FileRow) => {
      go({ file: r.path, oldPath: r.oldPath });
    },
    [go],
  );
  const setSources = (b: CompareSource, h: CompareSource) => {
    // Swapped, a rename runs the other way: the same file, listed under its other name.
    const swapped = current?.oldPath && sameSource(b, head) && sameSource(h, base);
    // Picking a side leaves the commit: this is a comparison of the user's own now.
    go({ base: b, head: h, commit: undefined, ...(swapped ? { file: current.oldPath, oldPath: current.path } : {}) });
  };
  const pickCommit = useCallback(
    (c: CompareCommitView) => {
      if (c.sha !== target.commit?.sha) go(viewCommit(target, c));
    },
    [go, target],
  );

  // A side's name does not wait for, or fall with, the other side: only the merge base needs the answer.
  const [baseRef, setBaseRef] = useState("");
  if (view?.baseRef && view.baseRef !== baseRef) setBaseRef(view.baseRef);
  const mergeBase = baseRef || (read.error ? "merge base" : "…");
  const baseLabel = shortRef(view?.base.label ?? sourceLabel(base, mergeBase), NO_REMOTES);
  const headLabel = shortRef(view?.head.label ?? sourceLabel(head, mergeBase), NO_REMOTES);
  const compared = `${headLabel} and ${baseLabel} are the same here`;
  const refresh = (
    <Button variant="outline" size="sm" onClick={reload} data-testid="diff-refresh">
      Refresh
    </Button>
  );
  const hide = target.hide ?? [];
  const commits = showCommits && log.data ? log.data.commits : NO_COMMITS;
  const commitsOpen = target.commitsOpen ?? false;
  const shownCommit = target.commit ? (commits.find((c) => c.sha === target.commit?.sha) ?? null) : null;
  return (
    <div ref={ref} className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="diff-surface" data-project={project} data-path={worktree} data-loading={read.loading || undefined}>
      <DiffBand target={target} keep={keep} />
      {!hide.includes("compare") && (
        <CompareBar
          projectId={project}
          base={baseLabel}
          head={headLabel}
          baseSource={base}
          headSource={head}
          baseLabel={view?.baseRef || "HEAD"}
          wide={rail}
          onChange={setSources}
          onAllChanges={
            target.commit
              ? () => {
                  if (target.commit) go(leaveCommit(target.commit));
                  // Live updates paused for the commit, and its sides are the list's own, so nothing else reads it.
                  readLog();
                }
              : undefined
          }
        />
      )}
      {view && read.error && <NoticeBar testId="diff-refresh-error">Refresh failed: {read.error}</NoticeBar>}
      {!view && read.error ? (
        <FileEmptyState icon={TriangleAlert} heading="Cannot compare" detail={read.error} testId="diff-compare-failed">
          <Button variant="outline" size="sm" onClick={reload} data-testid="diff-retry">
            Retry
          </Button>
        </FileEmptyState>
      ) : !listView ? (
        <FileLoading />
      ) : listView.error ? (
        <FileEmptyState icon={TriangleAlert} heading="Cannot compare" detail={listView.error} testId="diff-source-missing">
          {refresh}
        </FileEmptyState>
      ) : view && !current && view.skippedNames === 0 && !inCommit && commits.length === 0 ? (
        <FileEmptyState icon={GitCompare} heading="No changes" detail={`${compared}.`} testId="diff-empty">
          {refresh}
        </FileEmptyState>
      ) : (
        <div className={rail ? "flex min-h-0 flex-1" : "flex min-h-0 flex-1 flex-col"}>
          {!hide.includes("files") && (
            <FileList
              view={listView}
              rows={rows}
              current={listed ? current : null}
              onPick={pick}
              rail={rail}
              height={height}
              query={target.filter ?? ""}
              onQuery={(filter) => {
                keep({ filter });
              }}
              fold={target.fold}
              onFold={(fold) => {
                keep({ fold });
              }}
              foot={
                commits.length > 0 && log.data ? (
                  <CommitList
                    log={log.data}
                    current={target.commit?.sha ?? ""}
                    open={commitsOpen}
                    onOpen={(o) => {
                      keep({ commitsOpen: o });
                    }}
                    onPick={pickCommit}
                    rail={rail}
                    height={height}
                  />
                ) : null
              }
              footHeight={commits.length > 0 ? commitsHeight(commits.length, height, rail, commitsOpen) : 0}
            />
          )}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {target.commit && <CommitBand projectId={project} worktree={worktree} sha={target.commit.sha} commit={shownCommit} slug={slug} />}
            {current ? (
              <DiffFile key={current.key} target={compare} row={current} listed={listed} compared={compared} onRefresh={reload} live={!inCommit} mark={current.path === target.file ? target.mark : undefined} seq={target.seq} />
            ) : !view ? (
              <FileLoading />
            ) : view.skippedNames === 0 ? (
              <FileEmptyState icon={GitCompare} heading="No changes" detail={`${compared}.`} testId="diff-empty">
                {refresh}
              </FileEmptyState>
            ) : (
              <FileEmptyState icon={GitCompare} heading="Nothing to show" detail={view.skippedNames === 1 ? "The one file that differs has a name that is not UTF-8." : `The ${String(view.skippedNames)} files that differ have names that are not UTF-8.`} testId="diff-only-skipped" />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** The tab for whoever draws it: a plugin's page with the role "diff" if one is chosen in Settings (pluginsdk/unstable/hostkit/view_role.go), or `children`. */
function ProvidedDiff({ children, ...props }: DiffViewProps & { children: ReactNode }) {
  const { tabId, target } = props;
  const pane = useShellPane();
  const keep = useKeep(tabId, target);
  const of = diffViewTarget(target);
  const json = JSON.stringify(diffLocation(target));
  const location = useMemo(() => JSON.parse(json) as DiffLocation, [json]);
  const keepPage = useCallback(
    (change: LocationChange) => {
      setTabParams("current", tabId, (now) => {
        const t = diffOfTab({ params: now });
        return t && diffViewTarget(t) === of ? diffTab(movedDiff(t, change)).params : now;
      });
    },
    [tabId, of],
  );
  return (
    <DefaultView
      view="diff"
      tabId={pane?.tabId ?? tabId}
      target={of}
      location={location}
      keep={keepPage}
      above={<PageFrame {...props} keep={keep} />}
    >
      {children}
    </DefaultView>
  );
}

/**
 * The Diff surface (surfaces/diff.ts): two sources of one checkout, compared
 * file by file. The list comes from ProjectService.CompareWorktree and only the file on
 * screen is read. It is a rail beside the diff when the panel is wide and a list above it
 * when narrow. It does not take focus when it mounts.
 */
export function DiffView(props: DiffViewProps) {
  const { project, worktree } = props.target;
  const known = useProjectsStore((s) => s.byId[project] !== undefined);
  const git = useProjectsStore((s) => s.byId[project]?.git !== false);
  const exists = useProjectsStore((s) => findWorktree(s, project, worktree) !== undefined);
  if (!known) return <FileEmptyState icon={TriangleAlert} heading="Project not found" testId="diff-no-project" />;
  if (!git) return <FileEmptyState icon={GitCompare} heading="Not a git repository" detail="There are no changes to list." testId="diff-nogit" />;
  if (!exists) return <FileEmptyState icon={GitCompare} heading="This worktree is gone" detail="Removed, or not made yet." testId="diff-missing" />;
  return (
    <ProvidedDiff {...props}>
      <Comparison key={worktree} {...props} />
    </ProvidedDiff>
  );
}
