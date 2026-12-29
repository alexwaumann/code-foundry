import { useCallback, useEffect, useState } from "react";
import { ChevronDown, Copy, ExternalLink, GitCompare, RefreshCw, TriangleAlert } from "@cf/icons";
import { Button, Popover, PopoverContent, PopoverTrigger, Tip } from "@cf/ui";
import { useDraft, usePullRequestDiff, useResource, view, type DiffFile, type PullRequestDiffLocation, type PullRequestTarget } from "@cf/view";
import { CopyButton, IconButton } from "./buttons.js";
import { Counts, FileList } from "./fileList.js";
import { FileView } from "./fileView.js";
import { Layout, useLook } from "./layout.js";
import { Review } from "./review.js";
import { count, ROW } from "./rows.js";
import { Notice, State } from "./states.js";
import { refreshed } from "./refresh.js";
import { useAct } from "./useAct.js";
import { useLocation } from "./useLocation.js";
import { useWidthOver } from "./useWindow.js";

/** From this width the files have a column of their own. Narrower they are in the menu alone. */
const BESIDE = 680;
const MENU = 360;
const fields = ["error", "commit.sha", "commit.baseSha", "pullRequest.head.branch", "pullRequest.base.branch", "pullRequest.url"] as const;

/** The keys go through the files as soon as the menu is open. */
function toList(e: Event) {
  e.preventDefault();
  (e.target as HTMLElement).querySelector<HTMLElement>("[role=listbox]")?.focus();
}

/** What a pull request changes, one file at a time, from GitHub's patch. */
export function PullRequest({ target, threadId, given }: { target: PullRequestTarget; threadId: string | undefined; given: PullRequestDiffLocation | null | undefined }) {
  const { location, go, first } = useLocation(given);
  const beside = useWidthOver(BESIDE);
  const look = useLook();
  const { act, problem, setProblem } = useAct();
  const [query, setQuery] = useDraft("filter", "");
  const [menu, setMenu] = useState(false);
  // The diff is the commit's, since "diff.get" is of the head that "pr.get" has read in `commit`. Its `pullRequest` can have a newer one already.
  const { data: detail, error: unread } = useResource("pr.get", target, { select: fields });
  const pr = detail?.pullRequest, commit = detail?.commit;
  const { data, error: failed, code, reload } = usePullRequestDiff(commit ? { ...target, headSha: commit.sha, baseSha: commit.baseSha } : null);
  const error = failed ?? (commit ? undefined : unread ?? detail?.error);

  const files = data?.files;
  const totals = data?.totals ?? { files: 0, added: 0, deleted: 0 };
  const path = location.path ?? files?.[0]?.path;
  const file = files?.find((one) => one.path === path);
  const pick = useCallback((to: DiffFile) => { setMenu(false); go({ path: to.path }); }, [go]);
  // The first file shown is the tab's from here on, as a checkout's is.
  useEffect(() => { if (!location.path && file) first({ path: file.path }); }, [location.path, file, first]);

  const onGitHub = () => void act(view.invoke("url.open", { url: `${pr?.url ?? `https://github.com/${target.repo}/pull/${target.number}`}/files` }));
  // The diff is asked for again once the pull request was: a refresh that failed keeps what is shown.
  const refresh = () => void act(view.read("pr.get", { ...target, fresh: true }, { select: ["fetchedAt", "error"] }).then(refreshed)).then((r) => { if (r.ok) reload(); });
  const refs = pr?.base.branch && pr.head.branch ? `${pr.base.branch} ← ${pr.head.branch}` : "";
  const list = files && <FileList files={files} current={file?.path} onPick={pick} beside query={query} onQuery={setQuery} />;

  function body() {
    if (!files) return error
      ? <State icon={TriangleAlert} title="Cannot load the diff" detail={error}><span className="row">
          {code !== "too-large" && <Button variant="outline" size="sm" onClick={refresh}>Retry</Button>}<Button variant="outline" size="sm" onClick={onGitHub}>Open on GitHub</Button></span></State>
      : <p className="loading text-caption">Loading…</p>;
    if (!path || !files.length) return <State icon={GitCompare} title="No changes" detail="This pull request changes no files." />;
    return <div className="columns">
      {beside && list}
      <div className="right">
        <FileView key={path} file={file} path={path} fullPath={file?.oldPath ? `${path}\nrenamed from ${file.oldPath}` : path} compared={`${target.repo}#${target.number}`} look={look}
          gone={`${path} is no longer in this pull request's diff.`} quotes={!!threadId} at={location}
          actions={() => <>
            <CopyButton icon={Copy} label="Copy path" text={path} />
            <IconButton icon={ExternalLink} label="Open on GitHub" onClick={onGitHub} />
            <IconButton icon={RefreshCw} label="Refresh" onClick={refresh} />
          </>} />
      </div>
    </div>;
  }

  return <main>
    <div className="bar pr row">
      <Tip label={refs} whenTruncated align="start"><span className="refs code text-caption">{refs}</span></Tip>
      {files && files.length > 0 && <Popover open={menu} onOpenChange={setMenu}>
        <PopoverTrigger asChild><Button variant="outline" size="xs" className="files-menu" aria-label={`Files: ${files.length}`}><span className="counts">{count(totals.files, "file")} <Counts {...totals} grouped /></span><ChevronDown /></Button></PopoverTrigger>
        <PopoverContent align="end" className="menu" style={{ height: Math.min(MENU, 44 + files.length * ROW) }} onOpenAutoFocus={toList}>{list}</PopoverContent>
      </Popover>}
      <Layout look={look} />
      <Review target={target} head={data?.headSha || commit?.sha} onProblem={setProblem} />
    </div>
    {problem && <Notice onDismiss={() => setProblem("")}>{problem}</Notice>}
    {data?.truncated && <Notice>The diff is over 4 MiB: showing its first {count(totals.files, "file")}. <button type="button" className="link" onClick={onGitHub}>Open on GitHub</button></Notice>}
    {data && error && <Notice>Could not refresh: {error}</Notice>}
    {body()}
  </main>;
}
