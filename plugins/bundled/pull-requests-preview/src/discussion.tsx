import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ExternalLink, GitCommitHorizontal, GitMerge, GitPullRequest, GitPullRequestClosed } from "@cf/icons";
import { Markdown, VirtualList, useDraft, type MarkdownProps, type PullRequestReviewThread, type PullRequestComment, type PullRequestDetail } from "@cf/view";
import { Avatar } from "./images.js";
import { Empty, Time } from "./common.js";
import { activity, conversation } from "./model.js";

export interface Links {
  external: (url: string) => void;
  github: () => void;
  thread: (thread: PullRequestReviewThread) => void;
  markdown: Pick<MarkdownProps, "onLink" | "onExternalLink" | "linkBase" | "image">;
}

function Comment({ comment, now, links }: { comment: PullRequestComment; now: number; links: Links }) {
  const review = comment.kind === "PULL_REQUEST_COMMENT_KIND_REVIEW";
  return <div className="comment">
    <div className="meta text-caption">
      <Avatar login={comment.author} url={comment.authorAvatarUrl} />
      <strong>@{comment.author || "unknown"}</strong>
      {comment.reviewState === "PULL_REQUEST_REVIEW_STATE_APPROVED" ? <span className="success">Approved</span> :
        comment.reviewState === "PULL_REQUEST_REVIEW_STATE_CHANGES_REQUESTED" ? <span className="error">Changes requested</span> :
        comment.reviewState === "PULL_REQUEST_REVIEW_STATE_DISMISSED" ? "Review dismissed" : review ? "Reviewed" : "Commented"}
      <Time value={comment.createdAt} now={now} />
      {comment.url && <button className="permalink push" title="Open on GitHub"
        aria-label={"Open " + (review ? "review" : "comment") + " by " + comment.author + " on GitHub"}
        onClick={() => links.external(comment.url)}><ExternalLink /></button>}
    </div>
    {comment.body && <div className="markdown"><Markdown {...links.markdown} text={comment.body} /></div>}
  </div>;
}

export function Discussion({ detail, now, links, timeline = false }: {
  detail: PullRequestDetail; now: number; links: Links; timeline?: boolean;
}) {
  const [oldest, setOldest] = useDraft(timeline ? "oldest" : "oldestComments", false);
  const [collapsed, setCollapsed] = useDraft("hideComments", false);
  const rows = useMemo(() => timeline ? activity(detail, oldest) : conversation(detail, oldest), [timeline, detail, oldest]);
  const items = useMemo(() => rows.map(row => row.id), [rows]);
  const count = timeline ? rows.length : rows.reduce((n, row) => n + (row.kind === "thread" ? row.thread.comments.length : 1), 0);
  // End's animated native scroll can stop early when virtual rows
  // replace estimates with measured heights. Mount its target directly.
  const [jump, setJump] = useState(false);
  const last = useRef<HTMLElement | null>(null);
  const end = items.length > 40 && (timeline || !collapsed) ? items.at(-1) : undefined;
  useEffect(() => {
    if (!end) return;
    function navigate(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.metaKey || e.altKey || e.shiftKey || e.ctrlKey ||
        document.querySelector("dialog[open]") || (e.target instanceof Element && e.target.closest("textarea, input, select, [contenteditable]"))) return;
      if (e.key === "End") { e.preventDefault(); setJump(true); }
      if (e.key === "Home") {
        e.preventDefault();
        document.querySelector<HTMLElement>(".review h1")?.focus({ preventScroll: true });
        window.scrollTo(0, 0);
      }
    }
    document.addEventListener("keydown", navigate);
    return () => document.removeEventListener("keydown", navigate);
  }, [end]);
  useLayoutEffect(() => {
    if (!jump) return;
    last.current?.focus({ preventScroll: true });
    last.current?.scrollIntoView({ block: "end" });
    setJump(false);
  }, [jump]);
  const name = timeline ? "Activity" : "Comments";
  const truncated = detail.commentsTruncated || (timeline ? detail.commitCount > detail.commits.length : detail.reviewThreadsTruncated);
  return <section className={timeline ? "discussion timeline" : "discussion"}>
    <div className="headline">
      <h2 className="text-heading">{timeline ? <>Activity <span className="count">{count}</span></> :
        <button className="disclosure" aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>
          Comments <span className="count">{count}</span><ChevronDown className="muted" />
        </button>}
      </h2>
      {(timeline || !collapsed) && rows.length > 1 && <button className="control push" onClick={() => setOldest(!oldest)}
        title={"Show " + (oldest ? "newest" : "oldest") + " first"}>{oldest ? "Oldest first" : "Newest first"}</button>}
    </div>
    {(timeline || !collapsed) && <>
      {truncated && <p className="alert warning">Showing part of the history. <button className="text-link" onClick={links.github}>See all on GitHub</button></p>}
      {items.length === 0 && (timeline ? <Empty title="No activity yet" /> : <p className="muted">No comments yet.</p>)}
      <VirtualList label={name} items={items} activeItem={jump ? end : undefined} estimateSize={106} renderItem={(_, i) => {
        const row = rows[i];
        if (!row) return null;
        const atEnd = row.id === end ? (element: HTMLElement | null) => { last.current = element; } : undefined;
        if (row.kind === "event") {
          const Icon = row.id === "merged" ? GitMerge : row.id === "closed" ? GitPullRequestClosed : GitPullRequest;
          return <div className="commit" ref={atEnd} tabIndex={-1}>
            <Icon className={row.id === "closed" ? "error" : row.id === "merged" ? "merged" : "success"} />
            <span>{row.label}</span>
            {row.actor && <span className="muted">@{row.actor}</span>}
            <Time value={row.at} now={now} />
          </div>;
        }
        if (row.kind === "commit") {
          const { commit } = row;
          return <button className="commit" ref={atEnd} title={commit.sha}
            onClick={() => links.external("https://github.com/" + detail.pullRequest!.repoSlug + "/commit/" + commit.sha)}>
            <GitCommitHorizontal /><code>{commit.sha.slice(0, 7)}</code>
            <span>{commit.headline}</span>
            <span className="muted">{commit.authorLogin || commit.authorName}</span>
            <Time value={row.at} now={now} />
          </button>;
        }
        if (row.kind === "comment") return <article ref={atEnd} tabIndex={-1}><Comment comment={row.comment} now={now} links={links} /></article>;
        const { thread } = row;
        return <article ref={atEnd} tabIndex={-1}>
          <div className="meta thread">
            <button className="text-link" onClick={() => links.thread(thread)}>{thread.path}{thread.line > 0 && ":" + thread.line}</button>
            {thread.isResolved && <span className="success">Resolved</span>}
            {thread.isOutdated && <span>Outdated</span>}
          </div>
          {thread.comments.map(c => <Comment key={c.id} comment={c} now={now} links={links} />)}
          {thread.commentsTruncated && <button className="text-link" onClick={links.github}>More replies on GitHub</button>}
        </article>;
      }} />
    </>}
  </section>;
}
