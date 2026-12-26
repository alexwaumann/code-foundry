/** What the pull request tab shows before its detail: the app's row of it, or bars where it will be. */
import { SegmentedTabs, Skeleton } from "@cf/ui";
import { ArrowLeft, Ellipsis, GitMerge, GitPullRequestClosed } from "@cf/icons";
import type { ReactNode } from "react";
import type { PullRequest } from "@cf/view";

/** Bars of the header, the status and the text, so that nothing jumps when the detail comes. */
export function Loading() {
  return <div className="loading-detail" role="status" aria-busy="true" aria-label="Loading pull request">
    <Skeleton style={{ height: 14, width: "50%" }} />
    <Skeleton style={{ height: 20, width: "83%" }} />
    <Skeleton style={{ height: 14, width: "33%" }} />
    <Skeleton style={{ height: 12, width: "67%" }} />
    <Skeleton style={{ height: 28, width: 192, marginTop: 16 }} />
    <Text />
  </div>;
}

function Text() {
  return <>
    <Skeleton style={{ height: 12 }} />
    <Skeleton style={{ height: 12, width: "92%" }} />
    <Skeleton style={{ height: 12, width: "80%" }} />
  </>;
}

/**
 * The row the app already has (its lists, or the last read), drawn as the header will be: the
 * actions and the verdict of an open pull request need the detail, so they are not there yet.
 */
export function Seeded<T extends string>({ pr, failed, tabs, requirements, diff }: {
  pr: PullRequest; failed?: string; tabs: Parameters<typeof SegmentedTabs<T>>[0];
  /** The readiness box of the row, without buttons; diff: the Diff button, which needs only the pull request. */
  requirements: ReactNode; diff: ReactNode;
}) {
  const from = pr.head.branch ?? "its branch", into = pr.base.branch ?? "the base branch";
  const ended = pr.state === "merged" ? { tone: "merged", title: "Merged into " + into, Icon: GitMerge } :
    pr.state === "closed" ? { tone: "muted", title: "Closed without merging", Icon: GitPullRequestClosed } : undefined;
  return <>
    <header className={"review-header wash-" + (ended?.tone ?? "")}>
      <div className="headline">
        <span className="repo text-caption muted">{pr.repo} <span>#{pr.number}</span></span>
        {/* Where the ⋯ menu will be: each of its items needs the detail. */}
        <span className="menu-pending" aria-hidden="true"><Ellipsis /></span>
      </div>
      <h1 className="text-heading" tabIndex={-1}>{pr.title || "#" + pr.number}</h1>
      <div className="branches muted text-caption" title={into + " ← " + from}>
        <span>{into}</span><ArrowLeft /><span>{from}</span>
      </div>
      {ended ? <div className="headline readiness" aria-label="Merge status">
        <div className={"status text-heading " + ended.tone}><ended.Icon />{ended.title}</div>
      </div> : <div className="headline readiness" aria-hidden="true">
        {/* The verdict, Review and Merge need the detail. */}
        <Skeleton style={{ height: 24, width: 160 }} />
        <div className="tools push decisions"><Skeleton style={{ height: 28, width: 80 }} /><Skeleton style={{ height: 28, width: 128 }} /></div>
      </div>}
    </header>
    {failed && <p className="alert warning" role="alert">Couldn’t load the rest of this pull request: {failed}</p>}
    <div className="detail-nav">
      <SegmentedTabs<T> {...tabs} />
      {diff}
    </div>
    {tabs.value === "overview" && <div className="seed-requirements">{requirements}</div>}
    {!failed && <div className="loading-detail" role="status" aria-busy="true" aria-label="Loading pull request">
      <Text />
      <Skeleton style={{ height: 12, width: "33%", marginTop: 12 }} />
      <Skeleton style={{ height: 12 }} />
      <Skeleton style={{ height: 12, width: "67%" }} />
    </div>}
  </>;
}
