import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ExternalLink, GitCommitHorizontal, GitMerge, GitPullRequest, GitPullRequestClosed } from "@cf/icons";
import { Markdown, VirtualList, useDraft } from "@cf/view";
import { Avatar } from "./images.js";
import { Empty, Time } from "./common.js";
import { activity, conversation } from "./model.js";
function Comment({ comment, now, links }) {
    const review = comment.kind === "PULL_REQUEST_COMMENT_KIND_REVIEW";
    return _jsxs("div", { className: "comment", children: [_jsxs("div", { className: "meta text-caption", children: [_jsx(Avatar, { login: comment.author, url: comment.authorAvatarUrl }), _jsxs("strong", { children: ["@", comment.author || "unknown"] }), comment.reviewState === "PULL_REQUEST_REVIEW_STATE_APPROVED" ? _jsx("span", { className: "success", children: "Approved" }) :
                        comment.reviewState === "PULL_REQUEST_REVIEW_STATE_CHANGES_REQUESTED" ? _jsx("span", { className: "error", children: "Changes requested" }) :
                            comment.reviewState === "PULL_REQUEST_REVIEW_STATE_DISMISSED" ? "Review dismissed" : review ? "Reviewed" : "Commented", _jsx(Time, { value: comment.createdAt, now: now }), comment.url && _jsx("button", { className: "permalink push", title: "Open on GitHub", "aria-label": "Open " + (review ? "review" : "comment") + " by " + comment.author + " on GitHub", onClick: () => links.external(comment.url), children: _jsx(ExternalLink, {}) })] }), comment.body && _jsx("div", { className: "markdown", children: _jsx(Markdown, { ...links.markdown, text: comment.body }) })] });
}
export function Discussion({ detail, now, links, timeline = false }) {
    const [oldest, setOldest] = useDraft(timeline ? "oldest" : "oldestComments", false);
    const [collapsed, setCollapsed] = useDraft("hideComments", false);
    const rows = useMemo(() => timeline ? activity(detail, oldest) : conversation(detail, oldest), [timeline, detail, oldest]);
    const items = useMemo(() => rows.map(row => row.id), [rows]);
    const count = timeline ? rows.length : rows.reduce((n, row) => n + (row.kind === "thread" ? row.thread.comments.length : 1), 0);
    // End's animated native scroll can stop early when virtual rows
    // replace estimates with measured heights. Mount its target directly.
    const [jump, setJump] = useState(false);
    const last = useRef(null);
    const end = items.length > 40 && (timeline || !collapsed) ? items.at(-1) : undefined;
    useEffect(() => {
        if (!end)
            return;
        function navigate(e) {
            if (e.defaultPrevented || e.isComposing || e.metaKey || e.altKey || e.shiftKey || e.ctrlKey ||
                document.querySelector("dialog[open]") || (e.target instanceof Element && e.target.closest("textarea, input, select, [contenteditable]")))
                return;
            if (e.key === "End") {
                e.preventDefault();
                setJump(true);
            }
            if (e.key === "Home") {
                e.preventDefault();
                document.querySelector(".review h1")?.focus({ preventScroll: true });
                window.scrollTo(0, 0);
            }
        }
        document.addEventListener("keydown", navigate);
        return () => document.removeEventListener("keydown", navigate);
    }, [end]);
    useLayoutEffect(() => {
        if (!jump)
            return;
        last.current?.focus({ preventScroll: true });
        last.current?.scrollIntoView({ block: "end" });
        setJump(false);
    }, [jump]);
    const name = timeline ? "Activity" : "Comments";
    const truncated = detail.commentsTruncated || (timeline ? detail.commitCount > detail.commits.length : detail.reviewThreadsTruncated);
    return _jsxs("section", { className: timeline ? "discussion timeline" : "discussion", children: [_jsxs("div", { className: "headline", children: [_jsx("h2", { className: "text-heading", children: timeline ? _jsxs(_Fragment, { children: ["Activity ", _jsx("span", { className: "count", children: count })] }) :
                            _jsxs("button", { className: "disclosure", "aria-expanded": !collapsed, onClick: () => setCollapsed(!collapsed), children: ["Comments ", _jsx("span", { className: "count", children: count }), _jsx(ChevronDown, { className: "muted" })] }) }), (timeline || !collapsed) && rows.length > 1 && _jsx("button", { className: "control push", onClick: () => setOldest(!oldest), title: "Show " + (oldest ? "newest" : "oldest") + " first", children: oldest ? "Oldest first" : "Newest first" })] }), (timeline || !collapsed) && _jsxs(_Fragment, { children: [truncated && _jsxs("p", { className: "alert warning", children: ["Showing part of the history. ", _jsx("button", { className: "text-link", onClick: links.github, children: "See all on GitHub" })] }), items.length === 0 && (timeline ? _jsx(Empty, { title: "No activity yet" }) : _jsx("p", { className: "muted", children: "No comments yet." })), _jsx(VirtualList, { label: name, items: items, activeItem: jump ? end : undefined, estimateSize: 106, renderItem: (_, i) => {
                            const row = rows[i];
                            if (!row)
                                return null;
                            const atEnd = row.id === end ? (element) => { last.current = element; } : undefined;
                            if (row.kind === "event") {
                                const Icon = row.id === "merged" ? GitMerge : row.id === "closed" ? GitPullRequestClosed : GitPullRequest;
                                return _jsxs("div", { className: "commit", ref: atEnd, tabIndex: -1, children: [_jsx(Icon, { className: row.id === "closed" ? "error" : row.id === "merged" ? "merged" : "success" }), _jsx("span", { children: row.label }), row.actor && _jsxs("span", { className: "muted", children: ["@", row.actor] }), _jsx(Time, { value: row.at, now: now })] });
                            }
                            if (row.kind === "commit") {
                                const { commit } = row;
                                return _jsxs("button", { className: "commit", ref: atEnd, title: commit.sha, onClick: () => links.external("https://github.com/" + detail.pullRequest.repoSlug + "/commit/" + commit.sha), children: [_jsx(GitCommitHorizontal, {}), _jsx("code", { children: commit.sha.slice(0, 7) }), _jsx("span", { children: commit.headline }), _jsx("span", { className: "muted", children: commit.authorLogin || commit.authorName }), _jsx(Time, { value: row.at, now: now })] });
                            }
                            if (row.kind === "comment")
                                return _jsx("article", { ref: atEnd, tabIndex: -1, children: _jsx(Comment, { comment: row.comment, now: now, links: links }) });
                            const { thread } = row;
                            return _jsxs("article", { ref: atEnd, tabIndex: -1, children: [_jsxs("div", { className: "meta thread", children: [_jsxs("button", { className: "text-link", onClick: () => links.thread(thread), children: [thread.path, thread.line > 0 && ":" + thread.line] }), thread.isResolved && _jsx("span", { className: "success", children: "Resolved" }), thread.isOutdated && _jsx("span", { children: "Outdated" })] }), thread.comments.map(c => _jsx(Comment, { comment: c, now: now, links: links }, c.id)), thread.commentsTruncated && _jsx("button", { className: "text-link", onClick: links.github, children: "More replies on GitHub" })] });
                        } })] })] });
}
