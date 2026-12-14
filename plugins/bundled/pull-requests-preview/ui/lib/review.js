import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useEffect, useMemo, useState } from "react";
import { ArrowDownUp, ChevronDown, Copy, ExternalLink, Eye, FileDiff, GitCommitHorizontal, History, MessageSquare, PanelsTopLeft, RefreshCw } from "@cf/icons";
import { Markdown, parsePullRequestUrl, useDraft, useResource, useView, view } from "@cf/view";
import { Changes, Empty, useActions, useClock } from "./common.js";
import { attachment } from "./images.js";
import { Discussion } from "./discussion.js";
import { Files } from "./files.js";
import { activity } from "./model.js";
import { Lifecycle } from "./lifecycle.js";
import { Metadata } from "./metadata.js";
import { Requirements } from "./requirements.js";
import { Feedback } from "./compose.js";
import { reviewAccess, verdicts } from "./feedback.js";
import { ReviewerPicker } from "./reviewers.js";
function Description({ detail, prTarget, actions, allowWrites, manage, links, now, login, writable }) {
    // This component is keyed by the source. Drop local values when the
    // authoritative description changes, including a change to task order.
    const [checked, setChecked] = useState(new Map());
    const editable = allowWrites && detail.viewerCanUpdate && !actions.busy;
    const [hidden, hide] = useDraft("hideDescription", false);
    return _jsxs("div", { className: "overview", children: [_jsx(Metadata, { detail: detail, manage: manage, links: links, now: now }), _jsxs("section", { className: "body", children: [_jsx(Requirements, { detail: detail, target: prTarget, links: links, login: login, actions: actions, writable: writable }), _jsx("h2", { className: "text-heading", children: _jsxs("button", { className: "disclosure", "aria-expanded": !hidden, onClick: () => hide(!hidden), children: ["Description ", _jsx(ChevronDown, { className: "muted" })] }) }), !hidden && (detail.body ? _jsx("div", { className: "markdown", children: _jsx(Markdown, { ...links.markdown, text: detail.body, taskOverrides: checked, onTask: editable ? async ({ index, text }, value) => {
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
    const [oldest, order] = useDraft("oldest", false);
    const timeline = useMemo(() => d && section === "activity" ? activity(d, oldest) : undefined, [d, section, oldest]);
    function switchTab(next) {
        if (next !== "files")
            locate(undefined);
        if (next !== section)
            window.scrollTo(0, 0);
        setTab(next);
    }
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
    const refresh = _jsxs("button", { className: "control", disabled: !!busy || d?.refreshing, onClick: () => void run("refresh", () => view.invoke("pr.refresh", prTarget), "Refreshed"), children: [_jsx(RefreshCw, { className: busy === "refresh" || d?.refreshing ? "spin" : "" }), " Refresh"] });
    const menu = _jsxs(_Fragment, { children: [!!available.length && _jsx("span", { className: "muted text-caption", children: "Start a thread" }), available.map(([name, label]) => _jsxs("button", { disabled: !!busy || (name === "pr.thread.fix" && !fresh), onClick: () => void run(name, () => view.invoke(name, prTarget), name === "pr.thread.link" ? "Thread linked" : ""), children: [label, "\u2026"] }, name)), _jsx("span", { className: "muted text-caption", children: "This pull request" }), !hosted && _jsxs("button", { disabled: !!busy, onClick: () => void run("show", () => view.invoke("pr.show", prTarget)), children: [_jsx(PanelsTopLeft, {}), "Open in app"] }), granted.comment && _jsxs("button", { disabled: !!busy || !writable, onClick: () => open("comment"), children: [_jsx(MessageSquare, {}), comment ? "Edit comment" : "Comment"] }), _jsxs("button", { disabled: !!busy, onClick: links.github, children: [_jsx(ExternalLink, {}), "Open on GitHub"] }), _jsxs("button", { "aria-keyshortcuts": "Meta+Shift+C", disabled: !!busy, onClick: copy, children: [_jsx(Copy, {}), "Copy link ", _jsx("span", { className: "push muted", children: "\u21E7\u2318C" })] }), pr?.headRef && pr.headSha && snapshot?.commands.includes("pr.branch.copy") &&
                _jsxs("button", { disabled: !!busy, onClick: () => void run("branch", () => view.invoke("pr.branch.copy", { ...prTarget, headSha: pr.headSha }), "Branch copied"), children: [_jsx(Copy, {}), "Copy branch name"] }), refresh] });
    const review = access?.review && granted.review && _jsxs("button", { className: "control" + (access.requested ? " primary" : ""), disabled: !!busy || !writable, onClick: () => open("review"), children: [_jsx(Eye, {}), draft ? "Resume review" : access.mine ? verdicts[access.mine].mine : "Review"] });
    return _jsxs("div", { className: "review", children: [stale && _jsxs("p", { className: "alert warning", role: "alert", children: [pr && "Last known version. ", error || d?.lastError || "Refresh failed."] }), props && editor ? editor === "reviewers" ? _jsx(ReviewerPicker, { ...props }, login) :
                _jsx(Feedback, { ...props, mode: editor }) : message, !pr || !d ? _jsxs(_Fragment, { children: [_jsxs("header", { className: "headline queue-title", children: [_jsxs("span", { className: "repo", children: [prTarget.repo, " #", prTarget.number] }), _jsx("div", { className: "push", children: refresh })] }), _jsx(Empty, { title: loading || d?.refreshing || !stale ? "Loading pull request…" : "Couldn’t load pull request", detail: stale ? "Check your GitHub connection and refresh." : undefined })] }) : _jsxs(_Fragment, { children: [_jsx(Lifecycle, { detail: d, target: prTarget, actions: actions, login: login, writable: writable, now: now, hosted: hosted, menu: menu, review: review }), _jsxs("div", { className: "detail-nav", children: [_jsxs("nav", { className: "tabs", "aria-label": "Pull request", children: [_jsx("button", { "aria-pressed": section === "overview", onClick: () => switchTab("overview"), children: "Overview" }), _jsx("button", { "aria-pressed": section === "activity", onClick: () => switchTab("activity"), children: "Activity" }), hasFiles && _jsx("button", { "aria-pressed": section === "files", onClick: () => switchTab("files"), children: "Files" })] }), timeline && _jsxs(_Fragment, { children: [_jsxs("span", { className: "activity-count muted text-caption", children: [_jsx(History, {}), timeline.length, " ", timeline.length === 1 ? "entry" : "entries", " \u00B7 ", _jsx(GitCommitHorizontal, {}), d.commitCount] }), _jsxs("button", { className: "sort", onClick: () => order(!oldest), "aria-label": oldest ? "Show newest first" : "Show oldest first", children: [_jsx(ArrowDownUp, {}), _jsx("span", { children: oldest ? "Oldest first" : "Newest first" })] })] }), _jsxs("button", { className: "control push diff", title: pr.changedFiles + " files, +" + pr.additions + " −" + pr.deletions, disabled: !!busy, onClick: () => diff(), children: [_jsx(FileDiff, {}), "Diff ", _jsxs("span", { className: "muted", children: [pr.changedFiles, " ", pr.changedFiles === 1 ? "file" : "files"] }), _jsx(Changes, { pr: pr })] })] }), !login && !viewer.loading && _jsx("p", { className: "alert warning", children: viewer.error || viewer.data?.lastError || "Sign in to GitHub to post feedback." }), section === "files" ? pr.headSha ?
                        _jsx(Files, { target: { ...prTarget, headSha: pr.headSha }, baseSha: pr.baseSha, diff: diff, location: location?.head === pr.headSha ? location : undefined, clearLocation: () => locate(undefined) }, pr.headSha + ":" + pr.baseSha) :
                        _jsx(Empty, { title: "Refresh to load the latest commit" }) :
                        section === "activity" ? _jsx(Discussion, { detail: d, now: now, timeline: timeline, links: links }) :
                            _jsx(Description, { detail: d, prTarget: prTarget, actions: actions, allowWrites: fresh, login: login, writable: writable, links: links, now: now, manage: access?.request && granted.reviewers && writable && !busy ? () => open("reviewers") : undefined }, d.body)] })] });
}
