import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useMemo, useState } from "react";
import { ArrowLeft, ChevronDown, CircleCheck, CircleDashed, CircleX, Copy, ExternalLink, FileDiff, GitCommitHorizontal, MessageSquare, PanelsTopLeft, RefreshCw, UserPlus } from "@cf/icons";
import { Markdown, VirtualList, useDraft, useResource, useView, view } from "@cf/view";
import { Changes, Empty, PullIcon, Rollup, Time, useActions, useClock } from "./common.js";
import { activity } from "./model.js";
import { Files } from "./files.js";
import { Lifecycle } from "./lifecycle.js";
import { checkTone } from "./readiness.js";
import { Feedback } from "./compose.js";
import { reviewAccess, verdicts } from "./feedback.js";
import { ReviewerPicker } from "./reviewers.js";
function Checks({ detail, manage }) {
    const pr = detail.pullRequest;
    return _jsxs(_Fragment, { children: [_jsxs("details", { open: !!pr.checks?.failed || detail.checks.length <= 6, children: [_jsxs("summary", { className: "text-heading", children: ["Checks ", _jsx(Rollup, { pr: pr })] }), !detail.checks.length && _jsx("p", { className: "muted", children: pr.checks?.total ? "Check details unavailable" : "No checks reported" }), detail.checks.map((check, i) => {
                        const result = check.conclusion.replace("CHECK_CONCLUSION_", "").toLowerCase().replaceAll("_", " ");
                        const outcome = checkTone(check);
                        const pending = outcome === "pending" || outcome === "approval";
                        const skip = outcome === "skipped";
                        const Icon = pending || skip ? CircleDashed : outcome === "success" ? CircleCheck : CircleX;
                        const tone = pending ? "warning" : skip ? "muted" : outcome;
                        return _jsxs("div", { className: "check", children: [_jsx(Icon, { className: tone, "aria-label": pending ? "Pending" : result }), _jsx("span", { title: [check.workflow, check.name, check.description].filter(Boolean).join(" · "), children: check.name || check.workflow || check.app }), (tone === "error" || skip || outcome === "approval") &&
                                    _jsx("span", { className: tone + " text-caption", children: outcome === "approval" ? "Needs approval" : result })] }, i);
                    }), detail.checksTruncated && _jsx("p", { className: "warning", children: "More checks on GitHub" })] }), _jsxs("section", { children: [_jsxs("div", { className: "headline manage", children: [_jsx("h2", { className: "text-heading", children: "Reviewers" }), manage && _jsx("button", { className: "push icon", title: "Manage reviewers", "aria-label": "Manage reviewers", onClick: manage, children: _jsx(UserPlus, {}) })] }), !detail.reviewers.length && _jsx("p", { className: "muted", children: "None requested" }), detail.reviewers.map(reviewer => {
                        const label = reviewer.requested ? "Requested" : reviewer.stale ? "Outdated" :
                            reviewer.state === "PULL_REQUEST_REVIEW_STATE_APPROVED" ? "Approved" :
                                reviewer.state === "PULL_REQUEST_REVIEW_STATE_CHANGES_REQUESTED" ? "Changes requested" :
                                    reviewer.state === "PULL_REQUEST_REVIEW_STATE_COMMENTED" ? "Commented" :
                                        reviewer.state === "PULL_REQUEST_REVIEW_STATE_DISMISSED" ? "Dismissed" : "Pending";
                        return _jsxs("div", { className: "reviewer", children: [_jsxs("span", { children: ["@", reviewer.login] }), _jsx("span", { className: "text-caption " + (label === "Approved" ? "success" : label === "Changes requested" ? "error" : "muted"), children: label })] }, (reviewer.isTeam ? "team:" : "user:") + reviewer.login);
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
function Description({ detail, prTarget, actions, allowWrites, manage }) {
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
                            } : undefined }) }) : _jsx("p", { className: "muted", children: "No description provided." })] }), _jsx("aside", { children: _jsx(Checks, { detail: detail, manage: manage }) })] });
}
const threadActions = [
    ["pr.thread.ask", "Ask a question"], ["pr.thread.explain", "Explain this PR"],
    ["pr.thread.fix", "Fix findings"], ["pr.thread.link", "Link to thread"],
];
export function Review({ prTarget, hosted }) {
    const { data, error, loading } = useResource("pr.detail", prTarget);
    const snapshot = useView();
    const viewer = useResource("pr.viewer", snapshot?.reads.includes("pr.viewer") ? {} : null);
    const login = viewer.data?.authenticated && !viewer.error && !viewer.data.lastError ? viewer.data.viewer?.login ?? "" : "";
    const [threads, showThreads] = useState(false);
    const available = threadActions.filter(([name]) => snapshot?.commands.includes(name));
    const [editor, setEditor] = useState();
    const [draft] = useDraft("review", null);
    const [comment] = useDraft("comment", null);
    const [tab, setTab] = useDraft("tab", "overview");
    const hasFiles = snapshot?.reads.includes("pr.diff");
    const section = tab === "files" && !hasFiles ? "overview" : tab;
    const now = useClock();
    const actions = useActions();
    const { run, busy, message } = actions;
    const d = data?.detail;
    const pr = d?.pullRequest;
    const diff = (path) => void run("diff", () => view.invoke("pr.diff.show", { ...prTarget, path }));
    const stale = d?.fetchFailed || error || d?.lastError;
    const access = d && pr && reviewAccess(d, login);
    const fresh = !!d && !stale && !d.refreshing && !!pr && !pr.partial;
    const granted = {
        comment: snapshot?.commands.includes("pr.comment"),
        review: snapshot?.commands.includes("pr.review"),
        reviewers: snapshot?.commands.includes("pr.review.request") && snapshot.reads.includes("pr.reviewers"),
    };
    const writable = fresh && !!login;
    function open(mode) {
        actions.clear();
        setEditor(mode);
    }
    const props = d && pr && editor && {
        target: prTarget, detail: d, login, writable: writable && !!granted[editor], actions, close: () => setEditor(undefined),
    };
    return _jsxs("div", { className: "review", children: [_jsxs("header", { className: "headline", children: [pr && _jsx(PullIcon, { pr: pr }), _jsxs("span", { className: "repo text-label", children: [prTarget.repo, " ", _jsxs("span", { className: "muted", children: ["#", prTarget.number] })] }), _jsxs("div", { className: "tools push", children: [!hosted && _jsxs("button", { className: "control", disabled: !!busy, onClick: () => void run("show", () => view.invoke("pr.show", prTarget)), children: [_jsx(PanelsTopLeft, {}), "Open in app"] }), !!available.length && _jsxs("button", { className: "control", "aria-expanded": threads, onClick: () => showThreads(!threads), children: ["Threads ", _jsx(ChevronDown, {})] }), _jsx("button", { className: "icon", title: "Copy link", "aria-label": "Copy link", disabled: !!busy, onClick: () => void run("copy", () => view.invoke("pr.link.copy", prTarget), "Link copied"), children: _jsx(Copy, {}) }), _jsx("button", { className: "icon", title: "Open on GitHub", "aria-label": "Open on GitHub", disabled: !!busy, onClick: () => void run("github", () => view.invoke("pr.github.open", prTarget)), children: _jsx(ExternalLink, {}) }), _jsx("button", { className: "icon", title: "Refresh", "aria-label": "Refresh", disabled: !!busy || d?.refreshing, onClick: () => void run("refresh", () => view.invoke("pr.refresh", prTarget), "Refreshed"), children: _jsx(RefreshCw, { className: busy === "refresh" || d?.refreshing ? "spin" : "" }) })] })] }), threads && !!available.length && _jsx("div", { className: "tools thread-actions", role: "group", "aria-label": "Thread actions", children: available.map(([name, label]) => _jsxs("button", { className: "control", disabled: !!busy || (name === "pr.thread.fix" && !fresh), onClick: () => void run(name, () => view.invoke(name, prTarget), name === "pr.thread.link" ? "Thread linked" : ""), children: [label, "\u2026"] }, name)) }), stale && _jsxs("p", { className: "alert warning", role: "alert", children: [pr && "Last known version. ", error || d?.lastError || "Refresh failed."] }), props && editor ? editor === "reviewers" ? _jsx(ReviewerPicker, { ...props }, login) :
                _jsx(Feedback, { ...props, mode: editor }) : message, !pr || !d ? _jsx(Empty, { title: loading || d?.refreshing || !stale ? "Loading pull request…" : "Couldn’t load pull request", detail: stale ? "Check your GitHub connection and refresh." : undefined }) : _jsxs(_Fragment, { children: [_jsx("h1", { className: "text-title", children: pr.title }), _jsxs("div", { className: "meta summary text-body-sm", children: [_jsx("span", { className: "status", children: pr.state === "PULL_REQUEST_STATE_MERGED" ? "Merged" : pr.state === "PULL_REQUEST_STATE_CLOSED" ? "Closed" :
                                    pr.state === "PULL_REQUEST_STATE_OPEN" ? pr.draft ? "Draft" : "Open" : "Unknown" }), _jsxs("span", { children: ["@", pr.author] }), _jsxs("span", { className: "branches", children: [_jsx("code", { children: pr.baseRef }), _jsx(ArrowLeft, {}), _jsx("code", { children: pr.headRef })] }), _jsxs("span", { children: ["Updated ", _jsx(Time, { value: pr.updatedAt, now: now })] })] }), _jsx(Lifecycle, { detail: d, target: prTarget, actions: actions, login: login, writable: writable, now: now, hosted: hosted }), _jsxs("div", { className: "detail-nav", children: [_jsxs("nav", { className: "tabs", "aria-label": "Pull request", children: [_jsx("button", { "aria-pressed": section === "overview", onClick: () => setTab("overview"), children: "Overview" }), _jsx("button", { "aria-pressed": section === "activity", onClick: () => setTab("activity"), children: "Activity" }), hasFiles && _jsx("button", { "aria-pressed": section === "files", onClick: () => setTab("files"), children: "Files" })] }), _jsxs("div", { className: "tools push decisions", children: [_jsxs("button", { className: "control", title: pr.changedFiles + " files, +" + pr.additions + " −" + pr.deletions, disabled: !!busy, onClick: () => diff(), children: [_jsx(FileDiff, {}), "Diff ", _jsxs("span", { className: "muted", children: [pr.changedFiles, " files"] }), _jsx(Changes, { pr: pr })] }), granted.comment && _jsxs("button", { className: "control", disabled: !!busy || !writable, onClick: () => open("comment"), children: [_jsx(MessageSquare, {}), comment ? "Edit comment" : "Comment"] }), access?.review && granted.review && _jsx("button", { className: "control" + (access.requested ? " primary" : ""), disabled: !!busy || !writable, onClick: () => open("review"), children: draft ? "Resume review" : access.mine ? verdicts[access.mine].mine : "Review" })] })] }), !login && !viewer.loading && _jsx("p", { className: "alert warning", children: viewer.error || viewer.data?.lastError || "Sign in to GitHub to post feedback." }), section === "files" ? pr.headSha ?
                        _jsx(Files, { target: { ...prTarget, headSha: pr.headSha }, baseSha: pr.baseSha, diff: diff }, pr.headSha + ":" + pr.baseSha) :
                        _jsx(Empty, { title: "Refresh to load the latest commit" }) :
                        section === "activity" ? _jsx(Timeline, { detail: d, now: now, diff: diff }) :
                            _jsx(Description, { detail: d, prTarget: prTarget, actions: actions, allowWrites: fresh, manage: access?.request && granted.reviewers && writable && !busy ? () => open("reviewers") : undefined }, d.body)] })] });
}
