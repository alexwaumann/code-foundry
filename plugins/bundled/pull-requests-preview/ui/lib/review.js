import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useMemo, useState } from "react";
import { ArrowLeft, CircleCheck, CircleDashed, CircleX, Copy, ExternalLink, FileDiff, GitCommitHorizontal, PanelsTopLeft, RefreshCw } from "@cf/icons";
import { Markdown, VirtualList, useDraft, useResource, view } from "@cf/view";
import { Changes, Empty, PullIcon, Rollup, Time, useActions, useClock } from "./common.js";
import { activity, state } from "./model.js";
function Checks({ detail }) {
    const pr = detail.pullRequest;
    return _jsxs(_Fragment, { children: [_jsxs("details", { open: !!pr.checks?.failed || detail.checks.length <= 6, children: [_jsxs("summary", { className: "text-heading", children: ["Checks ", _jsx(Rollup, { pr: pr })] }), !detail.checks.length && _jsx("p", { className: "muted", children: pr.checks?.total ? "Check details unavailable" : "No checks reported" }), detail.checks.map((check, i) => {
                        const result = check.conclusion.replace("CHECK_CONCLUSION_", "").toLowerCase().replaceAll("_", " ");
                        const pending = check.status !== "CHECK_STATUS_COMPLETED";
                        const skip = result === "neutral" || result === "skipped";
                        const Icon = pending || skip ? CircleDashed : result === "success" ? CircleCheck : CircleX;
                        const tone = pending ? "warning" : skip ? "muted" : result === "success" ? "success" : "error";
                        return _jsxs("div", { className: "check", children: [_jsx(Icon, { className: tone, "aria-label": pending ? "Pending" : result }), _jsx("span", { title: [check.workflow, check.name, check.description].filter(Boolean).join(" · "), children: check.name || check.workflow || check.app }), (tone === "error" || skip) && _jsx("span", { className: tone + " text-caption", children: result })] }, i);
                    }), detail.checksTruncated && _jsx("p", { className: "warning", children: "More checks on GitHub" })] }), _jsxs("section", { children: [_jsx("h2", { className: "text-heading", children: "Reviewers" }), !detail.reviewers.length && _jsx("p", { className: "muted", children: "None requested" }), detail.reviewers.map(reviewer => {
                        const label = reviewer.requested ? "Requested" : reviewer.stale ? "Outdated" :
                            reviewer.state === "PULL_REQUEST_REVIEW_STATE_APPROVED" ? "Approved" :
                                reviewer.state === "PULL_REQUEST_REVIEW_STATE_CHANGES_REQUESTED" ? "Changes requested" :
                                    reviewer.state === "PULL_REQUEST_REVIEW_STATE_COMMENTED" ? "Commented" :
                                        reviewer.state === "PULL_REQUEST_REVIEW_STATE_DISMISSED" ? "Dismissed" : "Pending";
                        return _jsxs("div", { className: "reviewer", children: [_jsxs("span", { children: ["@", reviewer.login] }), _jsx("span", { className: "text-caption " + (label === "Approved" ? "success" : label === "Changes requested" ? "error" : "muted"), children: label })] }, reviewer.login);
                    }), detail.reviewersTruncated && _jsx("p", { className: "warning", children: "More reviewers on GitHub" })] }), detail.labels.length > 0 && _jsxs("section", { children: [_jsx("h2", { className: "text-heading", children: "Labels" }), _jsx("div", { className: "labels", children: detail.labels.map(label => _jsx("span", { className: "text-caption", children: label.name }, label.name)) }), detail.labelsTruncated && _jsx("p", { className: "warning", children: "More labels on GitHub" })] })] });
}
function Comment({ comment, now }) {
    return _jsxs("div", { className: "comment", children: [_jsxs("div", { className: "meta text-caption", children: [_jsxs("strong", { children: ["@", comment.author || "unknown"] }), comment.reviewState === "PULL_REQUEST_REVIEW_STATE_APPROVED" ? _jsx("span", { className: "success", children: "Approved" }) :
                        comment.reviewState === "PULL_REQUEST_REVIEW_STATE_CHANGES_REQUESTED" ? _jsx("span", { className: "error", children: "Changes requested" }) : "Commented", _jsx(Time, { value: comment.createdAt, now: now })] }), comment.body && _jsx("div", { className: "markdown", children: _jsx(Markdown, { text: comment.body }) })] });
}
function Timeline({ detail, now, diff }) {
    const rows = useMemo(() => activity(detail), [detail]);
    const [oldest, setOldest] = useDraft("oldest", false);
    const items = useMemo(() => (oldest ? [...rows].reverse() : rows).map(row => row.id), [rows, oldest]);
    return _jsxs(_Fragment, { children: [_jsxs("div", { className: "headline timeline-heading", children: [_jsx("h2", { className: "text-heading", children: "Activity" }), _jsx("button", { className: "control push", onClick: () => setOldest(!oldest), children: oldest ? "Oldest first" : "Newest first" })] }), (detail.commentsTruncated || detail.reviewThreadsTruncated || detail.commitCount > detail.commits.length) &&
                _jsx("p", { className: "alert warning", children: "Showing part of the activity. Open GitHub for the full history." }), items.length === 0 && _jsx(Empty, { title: "No activity yet" }), _jsx(VirtualList, { label: "Activity", items: items, estimateSize: 106, renderItem: (_, i) => {
                    const row = rows[oldest ? rows.length - 1 - i : i];
                    if (!row)
                        return null;
                    if (row.kind === "commit")
                        return _jsxs("div", { className: "commit", children: [_jsx(GitCommitHorizontal, {}), _jsx("code", { children: row.commit.sha.slice(0, 7) }), _jsx("span", { children: row.commit.headline }), _jsx("span", { className: "muted", children: row.commit.authorLogin || row.commit.authorName }), _jsx(Time, { value: row.at, now: now })] });
                    if (row.kind === "comment")
                        return _jsx("article", { children: _jsx(Comment, { comment: row.comment, now: now }) });
                    const { thread } = row;
                    return _jsxs("article", { children: [_jsxs("div", { className: "meta thread", children: [_jsxs("button", { className: "text-link", onClick: () => diff(thread.path), children: [thread.path, thread.line > 0 && ":" + thread.line] }), thread.isResolved && _jsx("span", { className: "success", children: "Resolved" }), thread.isOutdated && _jsx("span", { children: "Outdated" })] }), thread.comments.map(c => _jsx(Comment, { comment: c, now: now }, c.id)), thread.commentsTruncated && _jsx("p", { className: "warning", children: "More replies on GitHub" })] });
                } })] });
}
function Description({ detail, prTarget, actions, allowWrites }) {
    // This component is keyed by the source. Drop local values when the
    // authoritative description changes, including a change to task order.
    const [checked, setChecked] = useState(new Map());
    const editable = allowWrites && detail.viewerCanUpdate && !actions.busy;
    return _jsxs("div", { className: "overview", children: [_jsxs("section", { className: "body", children: [_jsx("h2", { className: "text-heading", children: "Description" }), detail.body ? _jsx("div", { className: "markdown", children: _jsx(Markdown, { text: detail.body, taskOverrides: checked, onTask: editable ? async ({ index, text }, value) => {
                                const previous = checked;
                                setChecked(new Map(checked).set(index, value));
                                const saved = await actions.run("task", () => view.invoke("pr.checkbox", { ...prTarget, index, text, checked: value }), "Task updated");
                                if (!saved)
                                    setChecked(previous);
                            } : undefined }) }) : _jsx("p", { className: "muted", children: "No description provided." })] }), _jsx("aside", { children: _jsx(Checks, { detail: detail }) })] });
}
export function Review({ prTarget, hosted }) {
    const { data, error, loading } = useResource("pr.detail", prTarget);
    const [timeline, setTimeline] = useDraft("timeline", false);
    const now = useClock();
    const actions = useActions();
    const { run, busy, message } = actions;
    const d = data?.detail;
    const pr = d?.pullRequest;
    const status = pr && state(pr);
    const diff = (path) => void run("diff", () => view.invoke("pr.diff.show", { ...prTarget, path }));
    const stale = d?.fetchFailed || error || d?.lastError;
    return _jsxs("div", { className: "review", children: [_jsxs("header", { className: "headline", children: [pr && _jsx(PullIcon, { pr: pr }), _jsxs("span", { className: "repo text-label", children: [prTarget.repo, " ", _jsxs("span", { className: "muted", children: ["#", prTarget.number] })] }), _jsxs("div", { className: "tools push", children: [!hosted && _jsxs("button", { className: "control", disabled: !!busy, onClick: () => void run("show", () => view.invoke("pr.show", prTarget)), children: [_jsx(PanelsTopLeft, {}), "Open in app"] }), _jsx("button", { className: "icon", title: "Copy link", "aria-label": "Copy link", disabled: !!busy, onClick: () => void run("copy", () => view.invoke("pr.link.copy", prTarget), "Link copied"), children: _jsx(Copy, {}) }), _jsx("button", { className: "icon", title: "Open on GitHub", "aria-label": "Open on GitHub", disabled: !!busy, onClick: () => void run("github", () => view.invoke("pr.github.open", prTarget)), children: _jsx(ExternalLink, {}) }), _jsx("button", { className: "icon", title: "Refresh", "aria-label": "Refresh", disabled: !!busy || d?.refreshing, onClick: () => void run("refresh", () => view.invoke("pr.refresh", prTarget), "Refreshed"), children: _jsx(RefreshCw, { className: busy === "refresh" || d?.refreshing ? "spin" : "" }) })] })] }), stale && _jsxs("p", { className: "alert warning", role: "alert", children: [pr && "Last known version. ", error || d?.lastError || "Refresh failed."] }), message, !pr || !d || !status ? _jsx(Empty, { title: loading || d?.refreshing || !stale ? "Loading pull request…" : "Couldn’t load pull request", detail: stale ? "Check your GitHub connection and refresh." : undefined }) : _jsxs(_Fragment, { children: [_jsx("h1", { className: "text-title", children: pr.title }), _jsxs("div", { className: "meta summary text-body-sm", children: [_jsx("span", { className: "status " + status.tone, children: status.label }), _jsxs("span", { children: ["@", pr.author] }), _jsxs("span", { className: "branches", children: [_jsx("code", { children: pr.baseRef }), _jsx(ArrowLeft, {}), _jsx("code", { children: pr.headRef })] }), _jsxs("span", { children: ["Updated ", _jsx(Time, { value: pr.updatedAt, now: now })] })] }), _jsxs("div", { className: "detail-nav", children: [_jsxs("nav", { className: "tabs", "aria-label": "Pull request", children: [_jsx("button", { "aria-pressed": !timeline, onClick: () => setTimeline(false), children: "Overview" }), _jsx("button", { "aria-pressed": timeline, onClick: () => setTimeline(true), children: "Activity" })] }), _jsxs("button", { className: "control push", disabled: !!busy, onClick: () => diff(), children: [_jsx(FileDiff, {}), "Diff ", _jsxs("span", { className: "muted", children: [pr.changedFiles, " files"] }), _jsx(Changes, { pr: pr })] })] }), timeline ? _jsx(Timeline, { detail: d, now: now, diff: diff }) :
                        _jsx(Description, { detail: d, prTarget: prTarget, actions: actions, allowWrites: !stale && !d.refreshing && !pr.partial }, d.body)] })] });
}
