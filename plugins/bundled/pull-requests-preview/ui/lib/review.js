import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useEffect, useState } from "react";
import { ArrowLeft, ChevronDown, CircleCheck, CircleDashed, CircleX, Copy, ExternalLink, FileDiff, MessageSquare, PanelsTopLeft, RefreshCw, UserPlus } from "@cf/icons";
import { Markdown, parsePullRequestUrl, useDraft, useResource, useView, view } from "@cf/view";
import { Changes, Empty, PullIcon, Rollup, Time, useActions, useClock } from "./common.js";
import { Avatar, attachment } from "./images.js";
import { Discussion } from "./discussion.js";
import { Files } from "./files.js";
import { Lifecycle } from "./lifecycle.js";
import { checkTone } from "./readiness.js";
import { Feedback } from "./compose.js";
import { reviewAccess, verdicts } from "./feedback.js";
import { ReviewerPicker } from "./reviewers.js";
function Checks({ detail, manage, links }) {
    const pr = detail.pullRequest;
    return _jsxs(_Fragment, { children: [_jsxs("details", { open: !!pr.checks?.failed || detail.checks.length <= 6, children: [_jsxs("summary", { className: "text-heading", children: ["Checks ", _jsx(Rollup, { pr: pr })] }), !detail.checks.length && _jsx("p", { className: "muted", children: pr.checks?.total ? "Check details unavailable" : "No checks reported" }), detail.checks.map((check, i) => {
                        const result = check.conclusion.replace("CHECK_CONCLUSION_", "").toLowerCase().replaceAll("_", " ");
                        const outcome = checkTone(check);
                        const pending = outcome === "pending" || outcome === "approval";
                        const skip = outcome === "skipped";
                        const Icon = pending || skip ? CircleDashed : outcome === "success" ? CircleCheck : CircleX;
                        const tone = pending ? "warning" : skip ? "muted" : outcome;
                        const label = check.name || check.workflow || check.app || "Check";
                        const hint = [check.workflow, check.name, check.description].filter(Boolean).join(" · ");
                        return _jsxs("div", { className: "check", children: [_jsx(Icon, { className: tone, "aria-label": pending ? "Pending" : result }), check.url ? _jsxs("button", { className: "check-link", title: hint, onClick: () => links.external(check.url), children: [_jsx("span", { children: label }), _jsx(ExternalLink, {})] }) : _jsx("span", { title: hint, children: label }), (tone === "error" || skip || outcome === "approval") &&
                                    _jsx("span", { className: tone + " text-caption", children: outcome === "approval" ? "Needs approval" : result })] }, i);
                    }), detail.checksTruncated && _jsx("button", { className: "text-link", onClick: links.github, children: "More checks on GitHub" })] }), _jsxs("section", { children: [_jsxs("div", { className: "headline manage", children: [_jsx("h2", { className: "text-heading", children: "Reviewers" }), manage && _jsx("button", { className: "push icon", title: "Manage reviewers", "aria-label": "Manage reviewers", onClick: manage, children: _jsx(UserPlus, {}) })] }), !detail.reviewers.length && _jsx("p", { className: "muted", children: "None requested" }), detail.reviewers.map(reviewer => {
                        const label = reviewer.requested ? "Requested" : reviewer.stale ? "Outdated" :
                            reviewer.state === "PULL_REQUEST_REVIEW_STATE_APPROVED" ? "Approved" :
                                reviewer.state === "PULL_REQUEST_REVIEW_STATE_CHANGES_REQUESTED" ? "Changes requested" :
                                    reviewer.state === "PULL_REQUEST_REVIEW_STATE_COMMENTED" ? "Commented" :
                                        reviewer.state === "PULL_REQUEST_REVIEW_STATE_DISMISSED" ? "Dismissed" : "Pending";
                        return _jsxs("div", { className: "reviewer", children: [_jsxs("span", { className: "identity", children: [_jsx(Avatar, { login: reviewer.login, url: reviewer.avatarUrl }), "@", reviewer.login] }), _jsx("span", { className: "text-caption " + (label === "Approved" ? "success" : label === "Changes requested" ? "error" : "muted"), children: label })] }, (reviewer.isTeam ? "team:" : "user:") + reviewer.login);
                    }), detail.reviewersTruncated && _jsx("button", { className: "text-link", onClick: links.github, children: "More reviewers on GitHub" })] }), detail.labels.length > 0 && _jsxs("section", { children: [_jsx("h2", { className: "text-heading", children: "Labels" }), _jsx("div", { className: "labels", children: detail.labels.map(label => _jsx("span", { className: "text-caption", children: label.name }, label.name)) }), detail.labelsTruncated && _jsx("button", { className: "text-link", onClick: links.github, children: "More labels on GitHub" })] })] });
}
function Description({ detail, prTarget, actions, allowWrites, manage, links, now }) {
    // This component is keyed by the source. Drop local values when the
    // authoritative description changes, including a change to task order.
    const [checked, setChecked] = useState(new Map());
    const editable = allowWrites && detail.viewerCanUpdate && !actions.busy;
    const [hidden, hide] = useDraft("hideDescription", false);
    return _jsxs("div", { className: "overview", children: [_jsx("aside", { children: _jsx(Checks, { detail: detail, manage: manage, links: links }) }), _jsxs("section", { className: "body", children: [_jsx("h2", { className: "text-heading", children: _jsxs("button", { className: "disclosure", "aria-expanded": !hidden, onClick: () => hide(!hidden), children: ["Description ", _jsx(ChevronDown, { className: "muted" })] }) }), !hidden && (detail.body ? _jsx("div", { className: "markdown", children: _jsx(Markdown, { ...links.markdown, text: detail.body, taskOverrides: checked, onTask: editable ? async ({ index, text }, value) => {
                                const previous = checked;
                                setChecked(new Map(checked).set(index, value));
                                const saved = await actions.run("task", () => view.invoke("pr.checkbox", { ...prTarget, index, text, checked: value }), "Task updated");
                                if (!saved)
                                    setChecked(previous);
                            } : undefined }) }) : _jsx("p", { className: "muted", children: "No description provided." })), _jsx(Discussion, { detail: detail, now: now, links: links })] })] });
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
    const [, selectFile] = useDraft("file", "");
    const [location, locate] = useState();
    const hasFiles = snapshot?.reads.includes("pr.diff");
    const section = tab === "files" && !hasFiles ? "overview" : tab;
    const now = useClock();
    const actions = useActions();
    const { run, busy, message } = actions;
    const d = data?.detail;
    const pr = d?.pullRequest;
    const diff = (path) => void run("diff", () => view.invoke("pr.diff.show", { ...prTarget, path }));
    const external = (url) => void run("link", () => view.invoke("pr.link.open", { ...prTarget, url }));
    function follow(url) {
        const ref = parsePullRequestUrl(url);
        if (!ref || (ref.anchored && ref.number === prTarget.number && ref.slug.toLowerCase() === prTarget.repo.toLowerCase())) {
            external(url);
            return;
        }
        const next = { repo: ref.slug, number: ref.number };
        void run("open", () => hosted ? view.invoke("pr.show", next) : view.invoke("surface.open", { surface: "detail", ...next }));
    }
    const links = {
        thread: t => {
            if (!hasFiles || !pr?.headSha || t.isOutdated || t.line < 1 || t.side === "DIFF_SIDE_UNSPECIFIED") {
                diff(t.path);
                return;
            }
            locate({ path: t.path, line: t.line, side: t.side === "DIFF_SIDE_LEFT" ? "old" : "next", head: pr.headSha });
            selectFile(t.path);
            setTab("files");
        },
        external, github: () => void run("github", () => view.invoke("pr.github.open", prTarget)),
        markdown: { image: attachment, linkBase: "https://github.com/", onLink: follow, onExternalLink: external },
    };
    function copy() { void run("copy", () => view.invoke("pr.link.copy", prTarget), "Link copied"); }
    useEffect(() => {
        function shortcut(e) {
            if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || !e.metaKey || !e.shiftKey ||
                e.key.toLowerCase() !== "c" || document.querySelector("dialog[open]"))
                return;
            e.preventDefault();
            if (!e.repeat)
                copy();
        }
        document.addEventListener("keydown", shortcut);
        return () => document.removeEventListener("keydown", shortcut);
    });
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
    return _jsxs("div", { className: "review", children: [_jsxs("header", { className: "headline", children: [pr && _jsx(PullIcon, { pr: pr }), _jsxs("span", { className: "repo text-label", children: [prTarget.repo, " ", _jsxs("span", { className: "muted", children: ["#", prTarget.number] })] }), _jsxs("div", { className: "tools push", children: [!hosted && _jsxs("button", { className: "control", disabled: !!busy, onClick: () => void run("show", () => view.invoke("pr.show", prTarget)), children: [_jsx(PanelsTopLeft, {}), "Open in app"] }), !!available.length && _jsxs("button", { className: "control", "aria-expanded": threads, onClick: () => showThreads(!threads), children: ["Threads ", _jsx(ChevronDown, {})] }), _jsx("button", { className: "icon", title: "Copy link (\u21E7\u2318C)", "aria-label": "Copy link", "aria-keyshortcuts": "Meta+Shift+C", disabled: !!busy, onClick: copy, children: _jsx(Copy, {}) }), _jsx("button", { className: "icon", title: "Open on GitHub", "aria-label": "Open on GitHub", disabled: !!busy, onClick: links.github, children: _jsx(ExternalLink, {}) }), _jsx("button", { className: "icon", title: "Refresh", "aria-label": "Refresh", disabled: !!busy || d?.refreshing, onClick: () => void run("refresh", () => view.invoke("pr.refresh", prTarget), "Refreshed"), children: _jsx(RefreshCw, { className: busy === "refresh" || d?.refreshing ? "spin" : "" }) })] })] }), threads && !!available.length && _jsx("div", { className: "tools thread-actions", role: "group", "aria-label": "Thread actions", children: available.map(([name, label]) => _jsxs("button", { className: "control", disabled: !!busy || (name === "pr.thread.fix" && !fresh), onClick: () => void run(name, () => view.invoke(name, prTarget), name === "pr.thread.link" ? "Thread linked" : ""), children: [label, "\u2026"] }, name)) }), stale && _jsxs("p", { className: "alert warning", role: "alert", children: [pr && "Last known version. ", error || d?.lastError || "Refresh failed."] }), props && editor ? editor === "reviewers" ? _jsx(ReviewerPicker, { ...props }, login) :
                _jsx(Feedback, { ...props, mode: editor }) : message, !pr || !d ? _jsx(Empty, { title: loading || d?.refreshing || !stale ? "Loading pull request…" : "Couldn’t load pull request", detail: stale ? "Check your GitHub connection and refresh." : undefined }) : _jsxs(_Fragment, { children: [_jsx("h1", { className: "text-title", tabIndex: -1, children: pr.title }), _jsxs("div", { className: "meta summary text-body-sm", children: [_jsx("span", { className: "status", children: pr.state === "PULL_REQUEST_STATE_MERGED" ? "Merged" : pr.state === "PULL_REQUEST_STATE_CLOSED" ? "Closed" :
                                    pr.state === "PULL_REQUEST_STATE_OPEN" ? pr.draft ? "Draft" : "Open" : "Unknown" }), _jsxs("span", { className: "identity", children: [_jsx(Avatar, { login: pr.author }), "@", pr.author] }), _jsxs("span", { className: "branches", children: [_jsx("code", { children: pr.baseRef }), _jsx(ArrowLeft, {}), _jsx("code", { children: pr.headRef }), pr.headRef && pr.headSha && snapshot?.commands.includes("pr.branch.copy") &&
                                        _jsx("button", { className: "permalink", title: "Copy branch name", "aria-label": "Copy branch name", disabled: !!busy, onClick: () => void run("branch", () => view.invoke("pr.branch.copy", { ...prTarget, headSha: pr.headSha }), "Branch copied"), children: _jsx(Copy, {}) })] }), pr.createdAt && _jsxs("span", { children: ["Opened ", _jsx(Time, { value: pr.createdAt, now: now })] }), _jsxs("span", { children: ["Updated ", _jsx(Time, { value: pr.updatedAt, now: now })] })] }), _jsx(Lifecycle, { detail: d, target: prTarget, actions: actions, login: login, writable: writable, now: now, hosted: hosted }), _jsxs("div", { className: "detail-nav", children: [_jsxs("nav", { className: "tabs", "aria-label": "Pull request", children: [_jsx("button", { "aria-pressed": section === "overview", onClick: () => { locate(undefined); setTab("overview"); }, children: "Overview" }), _jsx("button", { "aria-pressed": section === "activity", onClick: () => { locate(undefined); setTab("activity"); }, children: "Activity" }), hasFiles && _jsx("button", { "aria-pressed": section === "files", onClick: () => setTab("files"), children: "Files" })] }), _jsxs("div", { className: "tools push decisions", children: [_jsxs("button", { className: "control", title: pr.changedFiles + " files, +" + pr.additions + " −" + pr.deletions, disabled: !!busy, onClick: () => diff(), children: [_jsx(FileDiff, {}), "Diff ", _jsxs("span", { className: "muted", children: [pr.changedFiles, " files"] }), _jsx(Changes, { pr: pr })] }), granted.comment && _jsxs("button", { className: "control", disabled: !!busy || !writable, onClick: () => open("comment"), children: [_jsx(MessageSquare, {}), comment ? "Edit comment" : "Comment"] }), access?.review && granted.review && _jsx("button", { className: "control" + (access.requested ? " primary" : ""), disabled: !!busy || !writable, onClick: () => open("review"), children: draft ? "Resume review" : access.mine ? verdicts[access.mine].mine : "Review" })] })] }), !login && !viewer.loading && _jsx("p", { className: "alert warning", children: viewer.error || viewer.data?.lastError || "Sign in to GitHub to post feedback." }), section === "files" ? pr.headSha ?
                        _jsx(Files, { target: { ...prTarget, headSha: pr.headSha }, baseSha: pr.baseSha, diff: diff, location: location?.head === pr.headSha ? location : undefined, clearLocation: () => locate(undefined) }, pr.headSha + ":" + pr.baseSha) :
                        _jsx(Empty, { title: "Refresh to load the latest commit" }) :
                        section === "activity" ? _jsx(Discussion, { detail: d, now: now, timeline: true, links: links }) :
                            _jsx(Description, { detail: d, prTarget: prTarget, actions: actions, allowWrites: fresh, links: links, now: now, manage: access?.request && granted.reviewers && writable && !busy ? () => open("reviewers") : undefined }, d.body)] })] });
}
