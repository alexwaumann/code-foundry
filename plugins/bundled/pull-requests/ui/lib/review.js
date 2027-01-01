import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { Button, SegmentedTabs, DropdownMenuItem as Item, DropdownMenuItemContent as Content, DropdownMenuLabel as Label, DropdownMenuSeparator as Separator, DropdownMenuShortcut } from "@cf/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownUp, ChevronDown, Eye, FileDiff, GitCommitHorizontal, History, RefreshCw, SearchX, TriangleAlert } from "@cf/icons";
import { Markdown, parsePullRequestUrl, PluginsMenu, useDraft, useResource, useView, view } from "@cf/view";
import { Changes, copied, Empty, useActions, useClock } from "./common.js";
import { useDetail, useRow, useWork } from "./data.js";
import { handOver } from "./handOver.js";
import { AskDialog } from "./ask.js";
import { missingText, seedDetail } from "./detail.js";
import { attachment } from "./images.js";
import { Discussion } from "./discussion.js";
import { activity, address, age } from "./model.js";
import { Lifecycle } from "./lifecycle.js";
import { Metadata } from "./metadata.js";
import { Requirements } from "./requirements.js";
import { askEnded, handedComment, handedReview, reviewAccess, verdicts } from "./feedback.js";
import { RequestReview, Withdraw } from "./reviewers.js";
import { refreshOutcome, stillFailed } from "./refresh.js";
import { LinkToThread } from "./linkThread.js";
import { Loading, Seeded } from "./seed.js";
/** on, once it has been for ms: a refresh that is taking its time, and not each one. */
function useLate(on, ms) {
    const [late, setLate] = useState(false);
    useEffect(() => {
        if (!on)
            return;
        const id = setTimeout(() => setLate(true), ms);
        return () => { clearTimeout(id); setLate(false); };
    }, [on, ms]);
    return on && late;
}
function Description({ detail, prTarget, actions, allowWrites, manage, withdraw, links, now, login, writable, missing }) {
    // Ticks not yet in the description; dropped when the description changes, which may also
    // reorder its tasks. Not by a key on this component: that would draw the whole Overview
    // again and lose the page's scroll.
    const [checked, setChecked] = useState(new Map());
    const [body, setBody] = useState(detail.body);
    if (body !== detail.body) {
        setBody(detail.body);
        setChecked(new Map());
    }
    const editable = allowWrites && detail.viewer.canUpdate && !actions.busy;
    const [hidden, hide] = useDraft("hideDescription", false);
    return _jsxs("div", { className: "overview", children: [_jsx(Metadata, { detail: detail, manage: manage, withdraw: withdraw, links: links, now: now }), _jsxs("section", { className: "body", children: [_jsx(Requirements, { detail: detail, target: prTarget, links: links, login: login, actions: actions, writable: writable }), _jsx("h2", { className: "text-heading", children: _jsxs("button", { className: "disclosure", "aria-expanded": !hidden, onClick: () => hide(!hidden), children: ["Description ", _jsx(ChevronDown, { className: "muted" })] }) }), !hidden && (missing ? _jsx("p", { className: "muted", children: "Description not loaded." }) : detail.body ? _jsx("div", { className: "markdown", children: _jsx(Markdown, { ...links.markdown, text: detail.body, taskOverrides: checked, onTask: editable ? async ({ index, text }, value) => {
                                const previous = checked;
                                setChecked(new Map(checked).set(index, value));
                                const saved = await actions.run("task", () => view.invoke("pr.checkbox", { ...prTarget, index, text, checked: value }), "Task updated");
                                if (!saved)
                                    setChecked(previous);
                            } : undefined }) }) : _jsx("p", { className: "muted", children: "No description provided." })), !missing && _jsx(Discussion, { detail: detail, now: now, links: links })] })] });
}
/** The kinds of pr.task that start a thread of their own: at once, but ask, whose question the page's own dialog asks. */
const threadActions = [["ask", "Ask a question"], ["explain", "Explain this PR"], ["findings", "Fix findings"]];
export function Review({ prTarget, hosted }) {
    const { detail: d, error, code, loading, missing } = useDetail(prTarget);
    const row = useRow(prTarget);
    const snapshot = useView();
    const viewer = useResource("pr.list", snapshot?.reads.includes("pr.list") ? { relation: "authored" } : null, { select: ["authenticated", "error", "account.login"] });
    const login = viewer.data?.authenticated && !viewer.error && !viewer.data.error ? viewer.data.account?.login ?? "" : "";
    const available = snapshot?.commands.includes("pr.task") ? threadActions : [];
    const work = useWork(prTarget);
    const [tab, setTab] = useDraft("tab", "overview");
    // A tab of an older version may have kept "files": the changes are the app's diff tab now.
    const section = tab === "activity" ? "activity" : "overview";
    const now = useClock();
    const actions = useActions();
    const { run, busy } = actions;
    const pr = d?.pullRequest, commit = d?.commit;
    const [oldest, order] = useDraft("oldest", false);
    const [asking, setAsking] = useState(false);
    // Ask's dialog opens once the menu has given the keyboard back to ⋯: it takes it from there,
    // and gives it back there as it closes.
    const askNext = useRef(false);
    const timeline = useMemo(() => d && !missing && section === "activity" ? activity(d, oldest) : undefined, [d, missing, section, oldest]);
    function switchTab(next) {
        if (next !== section)
            window.scrollTo(0, 0);
        setTab(next);
    }
    // The Diff tab marks a line of path when given one (and side, the version it counts in).
    const diff = (path, at) => void run("diff", () => view.invoke("diff.open", { ...prTarget, ...(path && { path: [path] }), ...at }));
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
        // An outdated thread's line is where it was written, which the diff no longer has: the file alone.
        thread: t => diff(t.path, !t.outdated && t.line > 0 && t.side ? { line: t.line, side: t.side } : undefined),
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
    // A refresh that failed leaves the copy on screen marked until the watch tells another one.
    const [failedRefresh, setFailedRefresh] = useState();
    const failedOn = stillFailed(failedRefresh, d);
    if (failedOn !== failedRefresh)
        setFailedRefresh(failedOn);
    const stale = error || d?.error || failedOn?.error;
    const access = d && pr && reviewAccess(d, login);
    const fresh = !!d && !stale && !d.refreshing && !!pr && !pr.partial;
    // The patch is one click away, for the diff tab that Diff opens.
    const headSha = fresh && snapshot?.reads.includes("diff.get") ? d.commit.sha : "", baseSha = commit?.baseSha;
    useEffect(() => headSha && baseSha ? view.prefetch("diff.get", { ...prTarget, head: headSha, base: baseSha }) : undefined, [prTarget.repo, prTarget.number, headSha, baseSha]);
    // Asked again as the pointer presses Diff: the app then loads the Diff Viewer's document with
    // the patch beside it, before the click opens the tab.
    const pressDiff = () => { if (headSha && baseSha)
        view.prefetch("diff.get", { ...prTarget, head: headSha, base: baseSha })(); };
    const granted = {
        comment: snapshot?.commands.includes("pr.comment"),
        review: snapshot?.commands.includes("pr.review"),
        reviewers: snapshot?.commands.includes("pr.request-review"),
    };
    // A task is a line of the description, and whether it can merge depends on the conversations.
    const complete = fresh && !missing;
    const writable = complete && !!login;
    const [oldReview, dropOldReview] = useDraft("review", null);
    const [oldComment, dropOldComment] = useDraft("comment", null);
    const refreshing = busy === "refresh" || !!d?.refreshing;
    // A copy the app is still refreshing, said after two seconds: quiet, and nothing on a normal open.
    const updating = useLate(!!d?.refreshing && !stale, 2000);
    function refresh() {
        void run("refresh", async () => {
            const { result, failed } = refreshOutcome(await view.read("pr.get", { ...prTarget, fresh: true }, { select: ["fetchedAt", "error"] }));
            if (failed)
                setFailedRefresh({ error: failed });
            else if (result.ok)
                setFailedRefresh(undefined);
            return result;
        }, "Refreshed");
    }
    useEffect(() => view.setTabMenu?.([
        { id: "refresh", label: "Refresh", disabled: !!busy || refreshing, onSelect: refresh },
        { id: "copy", label: "Copy link", disabled: !!busy, copy: address(prTarget), onSelect: () => void run("copy", () => Promise.resolve({ ok: true, data: null }), "Link copied") },
        { id: "github", label: "Open on GitHub", disabled: !!busy, onSelect: links.github },
    ]), [busy, refreshing, prTarget.repo, prTarget.number]);
    const refreshLabel = _jsxs(_Fragment, { children: [_jsx(RefreshCw, { className: refreshing ? "spin" : "" }), refreshing ? "Refreshing…" : "Refresh"] });
    const fetched = age(d?.fetchedAt, now);
    const hint = refreshing ? "Refreshing…" : (fetched ? "Updated " + fetched + (fetched === "now" ? "" : " ago") : "Not fetched yet") +
        (stale ? " · last fetch failed" : "");
    const menu = (secondary, close) => _jsxs(_Fragment, { children: [!!available.length && _jsx(Label, { children: "Start a thread" }), available.map(([kind, label]) => _jsx(Item, { disabled: !!busy || (kind === "findings" && !fresh), onSelect: () => { if (kind === "ask")
                    askNext.current = true;
                else
                    handOver(prTarget, actions, kind, work); }, children: _jsx(Content, { title: label }) }, kind)), !!available.length && _jsx(Separator, {}), _jsx(Label, { children: "This pull request" }), !hosted && _jsx(Item, { disabled: !!busy, onSelect: () => void run("show", () => view.invoke("pr.open", prTarget)), children: _jsx(Content, { title: "Open in app" }) }), granted.comment && _jsx(Item, { disabled: !!busy || !writable, onSelect: commentOn, children: _jsx(Content, { title: "Comment" }) }), secondary, snapshot?.commands.includes("thread.pr.link") && snapshot.reads.includes("layout.get") && snapshot.reads.includes("thread.list") &&
                _jsx(LinkToThread, { target: prTarget, onLinked: close, onFailed: actions.fail }), _jsx(PluginsMenu, { target: prTarget, disabled: !!busy, onRun: (go, c) => void run(c.name, go, message => { if (message)
                    actions.note(message); }), children: _jsx(Content, { title: "Plugins" }) }), _jsx(Separator, {}), _jsx(Item, { disabled: !!busy, onSelect: links.github, children: _jsx(Content, { title: "Open on GitHub" }) }), _jsx(Item, { "aria-keyshortcuts": "Meta+Shift+C", disabled: !!busy, onSelect: copy, children: _jsx(Content, { title: "Copy link", children: _jsx(DropdownMenuShortcut, { children: "\u21E7\u2318C" }) }) }), pr?.head.branch &&
                _jsx(Item, { disabled: !!busy, onSelect: () => void run("branch", () => copied(pr.head.branch), "Branch copied"), children: _jsx(Content, { title: "Copy branch name" }) }), _jsx(Item, { disabled: !!busy || refreshing, onSelect: (e) => { e.preventDefault(); refresh(); }, children: _jsx(Content, { title: "Refresh", busy: refreshing, hint: hint }) })] });
    // The app's comment dialog asks for the text and keeps the draft; it says what GitHub did. A
    // comment this page kept itself before (its own box) goes to it once, as the text it starts with
    // when it has none of the user's.
    function commentOn() {
        void actions.runAsked("comment", async () => {
            const result = await view.invoke("pr.comment", { ...prTarget, ...handedComment(oldComment) }, { ask: true });
            if (oldComment && (result.ok || askEnded(result)))
                dropOldComment(null);
            return result;
        });
    }
    // The app's review dialog asks for the verdict and the text, of the commit shown here, and keeps
    // the draft; it says what GitHub did. A review this page kept itself before (a send that failed)
    // goes to it once, as the text it starts with when it has none of the user's.
    const reviewButton = access?.review && granted.review && _jsxs(Button, { size: "sm", variant: access.requested ? "default" : "outline", disabled: !!busy || !writable, onClick: () => void actions.runAsked("review", async () => {
            const result = await view.invoke("pr.review", { ...prTarget, head: commit?.sha ?? "", ...handedReview(oldReview) }, { ask: true });
            if (oldReview && (result.ok || askEnded(result)))
                dropOldReview(null);
            return result;
        }), children: [_jsx(Eye, {}), access.mine ? verdicts[access.mine].mine : "Review"] });
    const tabs = { label: "Pull request", value: section, onChange: switchTab,
        items: [{ id: "overview", label: "Overview" }, { id: "activity", label: "Activity" }] };
    return _jsxs("div", { className: "review", children: [stale && pr && _jsxs("p", { className: "alert warning", role: "alert", children: ["Last known version. ", stale] }), missing && pr && _jsx("p", { className: "alert warning", role: "alert", children: missingText(missing) }), !pr || !commit ? code === "not-found" ?
                _jsx(Empty, { page: true, icon: SearchX, title: "Pull request not found", detail: prTarget.repo + "#" + prTarget.number + " does not exist, or this GitHub account cannot see it." }) :
                row && !row.partial && row.state ? _jsx(Seeded, { pr: row, failed: loading ? undefined : stale, tabs: tabs, requirements: _jsx(Requirements, { seeded: true, detail: seedDetail(row), target: prTarget, links: links, login: login, actions: actions, writable: false }), diff: _jsxs(Button, { variant: "outline", size: "xs", className: "push diff", disabled: !!busy, onClick: () => diff(), children: [_jsx(FileDiff, {}), "Diff"] }) }) :
                    stale && !loading ? _jsx(Empty, { page: true, icon: TriangleAlert, title: "Cannot load this pull request", detail: stale, children: _jsx(Button, { className: "retry", variant: "outline", size: "sm", disabled: !!busy || refreshing, onClick: refresh, children: refreshLabel }) }) : _jsx(Loading, {}) : _jsxs(_Fragment, { children: [_jsx(Lifecycle, { detail: d, target: prTarget, actions: actions, login: login, writable: writable, now: now, hosted: hosted, menu: menu, review: reviewButton, reviewAsked: !!reviewButton && !!access?.requested, menuClosed: () => { if (askNext.current) {
                            askNext.current = false;
                            setAsking(true);
                        } } }), _jsx(AskDialog, { open: asking, onOpenChange: setAsking, target: prTarget, title: pr.title || "#" + pr.number, actions: actions }), _jsxs("div", { className: "detail-nav", children: [_jsx(SegmentedTabs, { ...tabs }), timeline && _jsxs(_Fragment, { children: [_jsxs("span", { className: "activity-count muted text-caption", children: [_jsx(History, {}), timeline.length, " ", timeline.length === 1 ? "entry" : "entries", " \u00B7 ", _jsx(GitCommitHorizontal, {}), commit.commits.total] }), _jsxs("button", { className: "sort", onClick: () => order(!oldest), "aria-label": oldest ? "Show newest first" : "Show oldest first", children: [_jsx(ArrowDownUp, {}), _jsx("span", { children: oldest ? "Oldest first" : "Newest first" })] })] }), updating && _jsx("span", { className: "push muted text-caption updating", role: "status", children: "Updating\u2026" }), _jsxs(Button, { variant: "outline", size: "xs", className: (updating ? "" : "push ") + "diff", title: commit.changedFiles + " files, +" + commit.additions + " −" + commit.deletions, disabled: !!busy, onPointerDown: pressDiff, onClick: () => diff(), children: [_jsx(FileDiff, {}), "Diff ", _jsxs("span", { className: "muted file-count", children: [commit.changedFiles, " ", commit.changedFiles === 1 ? "file" : "files"] }), _jsx(Changes, { pr: commit })] })] }), !login && !viewer.loading && _jsx("p", { className: "alert warning", children: viewer.error || viewer.data?.error || "Sign in to GitHub to post feedback." }), section === "activity" ? missing ? _jsx(Empty, { title: "Activity not loaded" }) :
                        _jsx(Discussion, { detail: d, now: now, timeline: timeline, links: links }) :
                        _jsx(Description, { detail: d, prTarget: prTarget, actions: actions, allowWrites: complete, missing: missing, login: login, writable: writable, links: links, now: now, manage: access?.request && granted.reviewers && _jsx(RequestReview, { target: prTarget, writable: writable, actions: actions }), withdraw: access?.request && granted.reviewers ? (r) => _jsx(Withdraw, { reviewer: r, target: prTarget, writable: writable, actions: actions }) : undefined })] })] });
}
