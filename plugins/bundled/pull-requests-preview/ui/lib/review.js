import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { Button, SegmentedTabs, DropdownMenuItem as Item, DropdownMenuItemContent as Content, DropdownMenuLabel as Label, DropdownMenuSeparator as Separator, DropdownMenuShortcut } from "@cf/ui";
import { useEffect, useMemo, useState } from "react";
import { ArrowDownUp, ChevronDown, Eye, FileDiff, GitCommitHorizontal, History, RefreshCw } from "@cf/icons";
import { Markdown, parsePullRequestUrl, PluginsMenu, useDraft, useResource, useView, view } from "@cf/view";
import { Changes, copied, Empty, useActions, useClock } from "./common.js";
import { useDetail } from "./data.js";
import { missingText } from "./detail.js";
import { attachment } from "./images.js";
import { Discussion } from "./discussion.js";
import { Files } from "./files.js";
import { activity, address, age } from "./model.js";
import { Lifecycle } from "./lifecycle.js";
import { Metadata } from "./metadata.js";
import { Requirements } from "./requirements.js";
import { useFeedback } from "./compose.js";
import { reviewAccess, verdicts } from "./feedback.js";
import { ReviewerPicker } from "./reviewers.js";
function Description({ detail, prTarget, actions, allowWrites, manage, links, now, login, writable, missing }) {
    // This component is keyed by the source. Drop local values when the
    // authoritative description changes, including a change to task order.
    const [checked, setChecked] = useState(new Map());
    const editable = allowWrites && detail.viewer.canUpdate && !actions.busy;
    const [hidden, hide] = useDraft("hideDescription", false);
    return _jsxs("div", { className: "overview", children: [_jsx(Metadata, { detail: detail, manage: manage, links: links, now: now }), _jsxs("section", { className: "body", children: [_jsx(Requirements, { detail: detail, target: prTarget, links: links, login: login, actions: actions, writable: writable }), _jsx("h2", { className: "text-heading", children: _jsxs("button", { className: "disclosure", "aria-expanded": !hidden, onClick: () => hide(!hidden), children: ["Description ", _jsx(ChevronDown, { className: "muted" })] }) }), !hidden && (missing ? _jsx("p", { className: "muted", children: "Description not loaded." }) : detail.body ? _jsx("div", { className: "markdown", children: _jsx(Markdown, { ...links.markdown, text: detail.body, taskOverrides: checked, onTask: editable ? async ({ index, text }, value) => {
                                const previous = checked;
                                setChecked(new Map(checked).set(index, value));
                                const saved = await actions.run("task", () => view.invoke("pr.checkbox", { ...prTarget, index, text, checked: value }), "Task updated");
                                if (!saved)
                                    setChecked(previous);
                            } : undefined }) }) : _jsx("p", { className: "muted", children: "No description provided." })), !missing && _jsx(Discussion, { detail: detail, now: now, links: links })] })] });
}
/** The kinds of pr.task that start a thread of their own; the app asks for ask's question. */
const threadActions = [["ask", "Ask a question"], ["explain", "Explain this PR"], ["findings", "Fix findings"]];
export function Review({ prTarget, hosted }) {
    const { detail: d, error, loading, missing } = useDetail(prTarget);
    const snapshot = useView();
    const viewer = useResource("pr.list", snapshot?.reads.includes("pr.list") ? { relation: "authored" } : null, { select: ["authenticated", "error", "account.login"] });
    const login = viewer.data?.authenticated && !viewer.error && !viewer.data.error ? viewer.data.account?.login ?? "" : "";
    const available = snapshot?.commands.includes("pr.task") ? threadActions : [];
    const [tab, setTab] = useDraft("tab", "overview");
    const [, selectFile] = useDraft("file", "");
    const [location, locate] = useState();
    const hasFiles = snapshot?.reads.includes("diff.get");
    const section = tab === "files" && !hasFiles ? "overview" : tab;
    const now = useClock();
    const actions = useActions();
    const { run, busy, message } = actions;
    const pr = d?.pullRequest, commit = d?.commit;
    const [oldest, order] = useDraft("oldest", false);
    const timeline = useMemo(() => d && !missing && section === "activity" ? activity(d, oldest) : undefined, [d, missing, section, oldest]);
    function switchTab(next) {
        if (next !== "files")
            locate(undefined);
        if (next !== section)
            window.scrollTo(0, 0);
        setTab(next);
    }
    const diff = (path) => void run("diff", () => view.invoke("diff.open", { ...prTarget, ...(path && { path: [path] }) }));
    const external = (url) => void run("link", () => view.invoke("url.open", { url }));
    function follow(url) {
        const ref = parsePullRequestUrl(url);
        if (!ref || (ref.anchored && ref.number === prTarget.number && ref.repo.toLowerCase() === prTarget.repo.toLowerCase())) {
            external(url);
            return;
        }
        const next = { repo: ref.repo, number: ref.number };
        void run("open", () => hosted ? view.invoke("pr.open", next) : view.invoke("plugin.open", { view: "detail", ...next }));
    }
    const links = {
        thread: t => {
            if (!hasFiles || !commit?.sha || t.outdated || t.line < 1 || !t.side) {
                diff(t.path);
                return;
            }
            locate({ path: t.path, line: t.line, side: t.side, head: commit.sha, at: Date.now() });
            selectFile(t.path);
            setTab("files");
        },
        external, github: () => external(address(prTarget)),
        markdown: { image: attachment, linkBase: "https://github.com/", onLink: follow, onExternalLink: external },
    };
    function copy() { void run("copy", () => copied(address(prTarget)), "Link copied"); }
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
    const stale = error || d?.error;
    const title = pr?.title;
    // The tab says which pull request this is: "#12 Fix the parser".
    useEffect(() => { if (title)
        view.setTitle?.("#" + prTarget.number + " " + title, snapshot?.instance); }, [title, prTarget.number]);
    const access = d && pr && reviewAccess(d, login);
    const fresh = !!d && !stale && !d.refreshing && !!pr && !pr.partial;
    // The patch is one click away, for the Files tab and the app's own diff tab.
    const headSha = fresh && hasFiles ? d.commit.sha : "", baseSha = commit?.baseSha;
    useEffect(() => headSha && baseSha ? view.prefetch("diff.get", { ...prTarget, head: headSha, base: baseSha }) : undefined, [prTarget.repo, prTarget.number, headSha, baseSha]);
    const granted = {
        comment: snapshot?.commands.includes("pr.comment"),
        review: snapshot?.commands.includes("pr.review"),
        reviewers: snapshot?.commands.includes("pr.request-review") && snapshot.reads.includes("pr.reviewers"),
    };
    // A task is a line of the description, and whether it can merge depends on the conversations.
    const complete = fresh && !missing;
    const writable = complete && !!login;
    const comment = useFeedback("comment", d, prTarget, login, writable && !!granted.comment, actions);
    const review = useFeedback("review", d, prTarget, login, writable && !!granted.review, actions);
    const refreshing = busy === "refresh" || !!d?.refreshing;
    function refresh() { void run("refresh", () => view.read("pr.get", { ...prTarget, fresh: true }, { select: ["fetchedAt"] }), "Refreshed"); }
    useEffect(() => view.setTabMenu?.([
        { id: "refresh", label: "Refresh", disabled: !!busy || refreshing, onSelect: refresh },
        { id: "copy", label: "Copy link", disabled: !!busy, copy: address(prTarget), onSelect: () => void run("copy", () => Promise.resolve({ ok: true, data: null }), "Link copied") },
        { id: "github", label: "Open on GitHub", disabled: !!busy, onSelect: links.github },
    ]), [busy, refreshing, prTarget.repo, prTarget.number]);
    const refreshLabel = _jsxs(_Fragment, { children: [_jsx(RefreshCw, { className: refreshing ? "spin" : "" }), refreshing ? "Refreshing…" : "Refresh"] });
    const fetched = age(d?.fetchedAt, now);
    const hint = refreshing ? "Refreshing…" : (fetched ? "Updated " + fetched + (fetched === "now" ? "" : " ago") : "Not fetched yet") +
        (stale ? " · last fetch failed" : "");
    const menu = (secondary) => _jsxs(_Fragment, { children: [!!available.length && _jsx(Label, { children: "Start a thread" }), available.map(([kind, label]) => _jsx(Item, { disabled: !!busy || (kind === "findings" && !fresh), onSelect: () => void run(kind, () => view.invoke("pr.task", { ...prTarget, kind })), children: _jsx(Content, { title: label }) }, kind)), !!available.length && _jsx(Separator, {}), _jsx(Label, { children: "This pull request" }), !hosted && _jsx(Item, { disabled: !!busy, onSelect: () => void run("show", () => view.invoke("pr.open", prTarget)), children: _jsx(Content, { title: "Open in app" }) }), granted.comment && _jsx(Item, { disabled: !!busy || !writable, onSelect: comment.open, children: _jsx(Content, { title: comment.draft ? "Edit comment" : "Comment" }) }), secondary, snapshot?.commands.includes("thread.pr.link") && _jsx(Item, { disabled: !!busy, onSelect: () => void run("link", () => view.invoke("thread.pr.link", prTarget), "Thread linked"), children: _jsx(Content, { title: "Link to thread" }) }), _jsx(PluginsMenu, { target: prTarget, disabled: !!busy, onRun: (go, c) => void run(c.name, go, message => { if (message)
                    actions.note(message); }), children: _jsx(Content, { title: "Plugins" }) }), _jsx(Separator, {}), _jsx(Item, { disabled: !!busy, onSelect: links.github, children: _jsx(Content, { title: "Open on GitHub" }) }), _jsx(Item, { "aria-keyshortcuts": "Meta+Shift+C", disabled: !!busy, onSelect: copy, children: _jsx(Content, { title: "Copy link", children: _jsx(DropdownMenuShortcut, { children: "\u21E7\u2318C" }) }) }), pr?.head.branch &&
                _jsx(Item, { disabled: !!busy, onSelect: () => void run("branch", () => copied(pr.head.branch), "Branch copied"), children: _jsx(Content, { title: "Copy branch name" }) }), _jsx(Item, { disabled: !!busy || refreshing, onSelect: (e) => { e.preventDefault(); refresh(); }, children: _jsx(Content, { title: "Refresh", busy: refreshing, hint: hint }) })] });
    const reviewButton = access?.review && granted.review && _jsxs(Button, { size: "sm", variant: access.requested ? "default" : "outline", disabled: !!busy || !writable, onClick: review.open, children: [_jsx(Eye, {}), review.draft ? "Resume review" : access.mine ? verdicts[access.mine].mine : "Review"] });
    return _jsxs("div", { className: "review", children: [stale && _jsxs("p", { className: "alert warning", role: "alert", children: [pr && "Last known version. ", error || d?.error || "Refresh failed."] }), missing && pr && _jsx("p", { className: "alert warning", role: "alert", children: missingText(missing) }), message, !pr || !commit ? _jsxs(_Fragment, { children: [_jsxs("header", { className: "headline queue-title", children: [_jsxs("span", { className: "repo", children: [prTarget.repo, " #", prTarget.number] }), _jsx(Button, { className: "push", variant: "outline", size: "sm", disabled: !!busy || refreshing, onClick: refresh, children: refreshLabel })] }), _jsx(Empty, { title: loading || d?.refreshing || !stale ? "Loading pull request…" : "Couldn’t load pull request", detail: stale ? "Check your GitHub connection and refresh." : undefined })] }) : _jsxs(_Fragment, { children: [_jsx(Lifecycle, { detail: d, target: prTarget, actions: actions, login: login, writable: writable, now: now, hosted: hosted, menu: menu, review: reviewButton }), _jsxs("div", { className: "detail-nav", children: [_jsx(SegmentedTabs, { label: "Pull request", value: section, onChange: switchTab, items: [
                                    { id: "overview", label: "Overview" }, { id: "activity", label: "Activity" },
                                    ...(hasFiles ? [{ id: "files", label: "Files" }] : []),
                                ] }), timeline && _jsxs(_Fragment, { children: [_jsxs("span", { className: "activity-count muted text-caption", children: [_jsx(History, {}), timeline.length, " ", timeline.length === 1 ? "entry" : "entries", " \u00B7 ", _jsx(GitCommitHorizontal, {}), commit.commits.total] }), _jsxs("button", { className: "sort", onClick: () => order(!oldest), "aria-label": oldest ? "Show newest first" : "Show oldest first", children: [_jsx(ArrowDownUp, {}), _jsx("span", { children: oldest ? "Oldest first" : "Newest first" })] })] }), _jsxs(Button, { variant: "outline", size: "xs", className: "push diff", title: commit.changedFiles + " files, +" + commit.additions + " −" + commit.deletions, disabled: !!busy, onClick: () => diff(), children: [_jsx(FileDiff, {}), "Diff ", _jsxs("span", { className: "muted file-count", children: [commit.changedFiles, " ", commit.changedFiles === 1 ? "file" : "files"] }), _jsx(Changes, { pr: commit })] })] }), !login && !viewer.loading && _jsx("p", { className: "alert warning", children: viewer.error || viewer.data?.error || "Sign in to GitHub to post feedback." }), section === "files" ? commit.sha ?
                        _jsx(Files, { target: { ...prTarget, headSha: commit.sha, baseSha: commit.baseSha }, diff: diff, location: location?.head === commit.sha ? location : undefined, clearLocation: () => locate(undefined) }) :
                        _jsx(Empty, { title: "Refresh to load the latest commit" }) :
                        section === "activity" ? missing ? _jsx(Empty, { title: "Activity not loaded" }) :
                            _jsx(Discussion, { detail: d, now: now, timeline: timeline, links: links }) :
                            _jsx(Description, { detail: d, prTarget: prTarget, actions: actions, allowWrites: complete, missing: missing, login: login, writable: writable, links: links, now: now, manage: access?.request && granted.reviewers && _jsx(ReviewerPicker, { detail: d, target: prTarget, login: login, writable: writable, actions: actions }, login) }, d.body)] })] });
}
