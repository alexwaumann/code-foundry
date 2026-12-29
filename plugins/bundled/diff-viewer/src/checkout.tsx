import { useCallback, useEffect, useMemo, useState } from "react";
import { Copy, FileText, FolderOpen, GitCompare, RefreshCw, SquareArrowOutUpRight, TriangleAlert } from "@cf/icons";
import { Button } from "@cf/ui";
import { useComparison, usePreference, useResource, view, type CheckoutComparison, type CheckoutCommit, type ComparisonFile, type DiffFile, type DiffLocation, type DiffSource, type LocationChange, type ViewContext } from "@cf/view";
import { CopyButton, IconButton } from "./buttons.js";
import { CommitBand, CommitList, commitsHeight, useCommits } from "./commits.js";
import { CompareBar } from "./compareBar.js";
import { FileList } from "./fileList.js";
import { FileView } from "./fileView.js";
import { useLook } from "./layout.js";
import { count } from "./rows.js";
import { allChanges, baseBranch, sideName, toCommit } from "./sides.js";
import { Notice, State } from "./states.js";
import { open, useAct } from "./useAct.js";
import { useLocation } from "./useLocation.js";
import { useHeight, useWidthOver } from "./useWindow.js";

/** From this width the list has room beside a diff that can be read. */
const BESIDE = 620;
const none: readonly ComparisonFile[] = [];

const at = ({ path, oldPath }: DiffFile): LocationChange => ({ path, ...(oldPath && { oldPath }) });

/** What the list leaves out. */
function notesOf({ skippedNames, refusedFiles }: CheckoutComparison): string[] {
  return [
    ...(refusedFiles ? [`${count(refusedFiles, "private file")} not shown`] : []),
    ...(skippedNames ? [`${count(skippedNames, "more file")} not listed: ${skippedNames === 1 ? "its name is" : "their names are"} not UTF-8`] : []),
  ];
}

/** Two sides of a checkout, one file at a time. */
export function Checkout({ model, given }: { model: ViewContext & Required<Pick<ViewContext, "projectId" | "worktreePath">>; given: Partial<DiffLocation> | null | undefined }) {
  const { projectId, worktreePath: worktree } = model;
  const { location, go, first } = useLocation(given);
  const { base, head, paths, hide = [], commit: visit } = location;
  const beside = useWidthOver(BESIDE);
  const height = useHeight();
  const look = useLook();
  const { act, problem, setProblem } = useAct();
  // Kept with the tab, as the app's own Diff tab did.
  const [query, setQuery] = usePreference("filter", "");
  const [folded, setFolded] = usePreference<boolean | null>("folded", null);
  const [commitsOpen, setCommitsOpen] = usePreference("commits", false);

  const target = { project: projectId, worktree, base, head, ...(paths && { paths }) };
  const { data, error, reload } = useComparison(target);
  // On the way to and from a commit the last list stays until the next is there, and with it the reader's place.
  const [last, setLast] = useState<{ data: CheckoutComparison; visit: boolean }>();
  if (data && data !== last?.data) setLast({ data, visit: !!visit });
  const listed = data ?? (!error && (visit || last?.visit) ? last?.data : undefined);

  const files = data?.items ?? none;
  const path = location.path ?? files[0]?.path;
  const found = files.find((file) => file.path === path);
  // A tab that lists only some paths can still be opened at another file.
  const other = useComparison(path && data && !data.more && !found && paths ? { ...target, paths: [path] } : null);
  const file = found ?? other.data?.items.find((one) => one.path === path);
  const pick = useCallback((to: DiffFile) => go(at(to)), [go]);
  // The first file shown is the tab's from here on, or the next one to sort above it takes over.
  useEffect(() => { if (!location.path && found) first(at(found)); }, [location.path, found, first]);

  const checkout = useResource("worktree.list", { project: projectId, worktree }, { select: ["items.head", "items.branch", "items.status.base"] });
  const row = checkout.data?.items[0];
  const branch = row?.status?.base;
  const local = useResource("project.list", row && !branch ? { project: projectId } : null, { select: ["items.defaultBranch"] });
  const waits = row ? !branch && !local.data && !local.error : !checkout.error && !error;
  const mergeBase = [data?.base, data?.head].find((side) => side?.kind === "merge-base")?.ref
    ?? (waits ? "…" : baseBranch(row ?? {}, local.data?.items[0]?.defaultBranch));
  const names = { base: sideName(base, mergeBase), head: sideName(head, mergeBase), mergeBase };
  const compared = `${names.head} against ${names.base}`;
  const same = `${names.head} and ${names.base} are the same here.`;

  // A thread that took something away fixed what the tab shows, and a commit would change that.
  const hasCommits = !hide.length && !paths;
  const of = visit?.back ?? location;
  // What moves the list: the commit that is checked out, the base branch, and a branch or a tag that is a side.
  const stamp = row || checkout.error ? JSON.stringify([row?.head, branch, !visit && [data?.base, data?.head].map((side) => side?.kind === "ref" && side.commit)]) : null;
  const { log, reload: readLog } = useCommits(hasCommits ? { project: projectId, worktree, base: of.base, head: of.head } : null, stamp);
  const commits = log?.items ?? [];
  const pickCommit = useCallback((commit: CheckoutCommit) => {
    if (commit.sha !== location.commit?.sha) go(toCommit(commit, location));
  }, [location, go]);

  const setSides = (toBase: DiffSource, toHead: DiffSource) => {
    // A rename runs the other way once the sides are swapped.
    const swapped = toBase === head && toHead === base;
    go({ base: toBase, head: toHead, ...(swapped && file?.oldPath && { path: file.oldPath, oldPath: file.path }) });
  };
  const refresh = () => { reload(); readLog(); };
  const refreshButton = <Button variant="outline" size="sm" onClick={refresh}>Refresh</Button>;
  const notes = useMemo(() => (listed ? notesOf(listed) : []), [listed]);

  function shown() {
    if (!data) return <p className="loading text-caption">Loading…</p>;
    if (path) {
      if (!file && (data.more || other.loading)) return <p className="loading text-caption">Loading…</p>;
      const full = `${worktree}/${path}`;
      const there = !!file && file.status !== "deleted";
      return <FileView key={`${compared}\n${path}`} file={file} path={path} fullPath={file?.oldPath ? `${full}\nrenamed from ${file.oldPath}` : full} compared={compared} look={look}
        gone={`${path} is no longer in this comparison.`} same={same} quotes={!!model.threadId} at={location} {...(file && !found && { notice: "Not in this comparison's file list" })}
        actions={(line) => <>
          {there && !file.submodule && <IconButton icon={FileText} label="Open file" onClick={() => { const to = line(); void act(view.invoke("file.open", { path, base: worktree, ...(to && { line: to }) })); }} />}
          <CopyButton icon={Copy} label="Copy path" text={full} />
          {there && <IconButton icon={SquareArrowOutUpRight} label="Open in editor" onClick={() => void act(open.editor(full, line()))} />}
          {there && <IconButton icon={FolderOpen} label="Open in Finder" onClick={() => void act(open.finder(full))} />}
          <IconButton icon={RefreshCw} label="Refresh" onClick={refresh} />
        </>} />;
    }
    if (notes.length) return <State icon={GitCompare} title="Nothing to show" detail={`${notes.join(". ")}.`} />;
    return <State icon={GitCompare} title="No changes" detail={same}>{refreshButton}</State>;
  }

  function body() {
    if (!listed) return error
      ? <State icon={TriangleAlert} title="Cannot compare" detail={error}><Button variant="outline" size="sm" onClick={refresh}>Retry</Button></State>
      : <p className="loading text-caption">Loading…</p>;
    if (data && !path && !visit && !commits.length) return shown();
    return <div className={beside ? "columns" : "stack"}>
      {/* A list of its own at each place, so that it opens at the file that is shown. */}
      {!hide.includes("files") && <FileList key={String(beside)} files={listed.items} current={found?.path} onPick={pick} beside={beside} height={height} query={query} onQuery={setQuery}
        folded={folded} onFold={setFolded} totals={listed.totals} notes={notes}
        footHeight={commits.length ? commitsHeight(commits.length, height, beside, commitsOpen) : 0}
        foot={log && commits.length > 0 && <CommitList log={log} current={visit?.sha} open={commitsOpen} onOpen={setCommitsOpen} onPick={pickCommit} beside={beside} height={height} />} />}
      <div className="right">
        {visit && <CommitBand key={visit.sha} projectId={projectId} worktree={worktree} sha={visit.sha} commit={commits.find(({ sha }) => sha === visit.sha)} onUrl={(url) => void act(view.invoke("url.open", { url }))} />}
        {shown()}
      </div>
    </div>;
  }

  return <main>
    {!hide.includes("compare") && <CompareBar projectId={projectId} base={base} head={head} names={names} wide={beside} look={look} onSides={setSides}
      onAll={visit ? () => go(allChanges(visit)) : undefined} />}
    {problem && <Notice onDismiss={() => setProblem("")}>{problem}</Notice>}
    {data && error && <Notice>Refresh failed: {error}</Notice>}
    {body()}
  </main>;
}
