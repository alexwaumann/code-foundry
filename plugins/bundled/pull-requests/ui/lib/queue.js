import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button, Skeleton } from "@cf/ui";
import { ExternalLink, GitPullRequest, Search, X } from "@cf/icons";
import { VirtualList, useDraft, view } from "@cf/view";
import { columns, rowText } from "./columns.js";
import { Cells, headings, TableHeading } from "./queueTable.js";
import { pointerMoved } from "./pointer.js";
import { useWidth } from "./width.js";
import { Charts } from "./charts.js";
import { Empty, Time, useActions, useClock } from "./common.js";
import { queueItems, summaries, updated } from "./dashboard.js";
import { useBoard, useStatus } from "./data.js";
import { address, filtered, groups, key, queues, sections, target } from "./model.js";
export function Queue({ hosted }) {
    const { data, error } = useBoard();
    const status = useStatus().data;
    if (status?.disabled)
        return _jsx(Empty, { title: "Pull request dashboards are off", detail: "Enable dashboards in Source control settings to see your queues." });
    if (!data || !status)
        return error ? _jsx(Empty, { title: "Couldn\u2019t load pull requests", detail: error }) : _jsx(Loading, { login: data?.account?.login });
    const cached = status.fetchedAt || status.projectsFetchedAt || [data.reviewRequested, data.authored, data.reviewed, data.recentlyMerged,
        data.projectOpen, data.projectMerged].some(list => list?.items.length);
    if (!cached) {
        if (!status.authenticated)
            return _jsx(Empty, { title: "Connect GitHub", detail: status.error || "Sign in with gh auth login to see your pull requests." });
        const issue = error || status.error || status.projectsError;
        return issue ? _jsx(Empty, { title: "Couldn\u2019t load pull requests", detail: issue }) : _jsx(Loading, { login: data.account?.login });
    }
    return _jsx(Board, { data: data, hosted: hosted });
}
/** Before the first answer: the page's own shape (two charts, five cards, a table's rows), so that nothing jumps when it comes. */
function Loading({ login }) {
    return _jsxs(_Fragment, { children: [_jsxs("header", { className: "headline queue-title", children: [_jsx(GitPullRequest, { className: "muted" }), _jsx("h1", { className: "text-heading", children: "Pull Requests" }), login && _jsx("span", { className: "text-caption muted freshness push", children: _jsxs("code", { children: ["@", login] }) })] }), _jsxs("div", { className: "board loading", role: "status", "aria-busy": "true", "aria-label": "Loading pull requests", children: [_jsxs("div", { className: "charts", children: [_jsx(Skeleton, {}), _jsx(Skeleton, {})] }), _jsx("div", { className: "queue-groups", children: [0, 1, 2, 3, 4].map(i => _jsx(Skeleton, {}, i)) }), _jsx(Skeleton, { className: "heading" }), [0, 1, 2, 3].map(i => _jsx(Skeleton, { className: "row" }, i))] })] });
}
function Freshness({ now }) {
    const { data } = useStatus();
    const fetchedAt = data && updated(data);
    const stale = fetchedAt && now - Date.parse(fetchedAt) > 300000;
    return _jsx("span", { className: stale ? "warning" : "", children: fetchedAt ? _jsxs(_Fragment, { children: ["updated ", _jsx(Time, { value: fetchedAt, now: now, relative: true }), stale && " · stale"] }) : "Waiting for GitHub…" });
}
function Problems() {
    const { data, error } = useStatus();
    const issues = [...new Set([error, data?.error, data?.projectsError, data?.stats?.error].filter(Boolean))];
    if (!data || data.authenticated && !issues.length)
        return null;
    return _jsxs("div", { className: "alert warning", role: "status", children: [!data.authenticated && _jsxs("p", { children: ["GitHub is disconnected. Showing cached results. Run ", _jsx("code", { children: "gh auth login" }), " to reconnect."] }), issues.map(issue => _jsx("p", { children: issue }, issue))] });
}
function Board({ data, hosted }) {
    const now = useClock();
    const { run } = useActions();
    const [query, setQuery] = useDraft("query", "");
    const [repository, setRepository] = useDraft("repo", "");
    const [group, setGroup] = useDraft("group", "all");
    const [attention, setAttention] = useDraft("attention", false);
    const [board, width] = useWidth();
    const layouts = useMemo(() => new Map(groups.map(g => [g, columns(g, width)])), [width]);
    const [showFilters, toggleFilters] = useState(false);
    const search = useRef(null);
    useEffect(() => view.setTabMenu?.([
        { id: "filter", label: "Filter pull requests", onSelect: () => {
                toggleFilters(true);
                requestAnimationFrame(() => search.current?.focus());
            } },
        { id: "clear", label: "Clear filters", disabled: !query && !repository && !attention && group === "all", onSelect: () => {
                setQuery("");
                setRepository("");
                setAttention(false);
                setGroup("all");
            } },
    ]), [query, repository, attention, group]);
    const [cursor, setCursor] = useDraft("cursor", "");
    const [focus, setFocus] = useState();
    // The cursor's row should have the keyboard but did not take it (below, where the list takes it).
    const unplaced = useRef(false);
    const rows = useMemo(() => queues(data), [data]);
    const repos = useMemo(() => [...new Set(groups.flatMap(g => rows[g].map(row => row.pr.repo.toLowerCase())))].sort(), [rows]);
    const filters = Boolean(query.trim() || attention || repository);
    const matches = useMemo(() => filtered(rows, query, repository, attention), [rows, query, repository, attention]);
    const summary = useMemo(() => summaries(data, matches, filters), [data, matches, filters]);
    const selected = group !== "all" && summary[group]?.count ? group : "all";
    useEffect(() => { if (selected !== group)
        setGroup("all"); }, [selected, group, setGroup]);
    const items = useMemo(() => queueItems(matches, summary, selected, filters), [matches, summary, selected, filters]);
    const active = items.entries.has(cursor) ? cursor : items.links[0];
    useLayoutEffect(() => {
        if (showFilters)
            search.current?.focus();
    }, [showFilters]);
    useLayoutEffect(() => {
        if (!focus)
            return;
        const button = document.getElementById(focus);
        button?.focus({ preventScroll: true });
        button?.scrollIntoView({ block: "nearest" });
        setFocus(undefined);
    }, [focus]);
    useEffect(() => {
        function navigate(e) {
            if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
                return;
            if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)
                return;
            if (e.key === "/") {
                e.preventDefault();
                toggleFilters(true);
                search.current?.focus();
                search.current?.select();
                return;
            }
            if (e.key === "Escape" && (showFilters || filters || selected !== "all")) {
                e.preventDefault();
                if (selected !== "all")
                    setGroup("all");
                else {
                    setQuery("");
                    setRepository("");
                    setAttention(false);
                    toggleFilters(false);
                }
                return;
            }
            const { links } = items;
            if (!links.length)
                return;
            const index = active ? links.indexOf(active) : 0;
            const focused = document.activeElement?.id === active || (unplaced.current && document.activeElement === document.body);
            unplaced.current = false;
            let next;
            switch (e.key) {
                case "j":
                case "ArrowDown":
                    next = links[Math.min(links.length - 1, index + Number(focused))];
                    break;
                case "k":
                case "ArrowUp":
                    next = links[Math.max(0, index - Number(focused))];
                    break;
                case "Home":
                    next = links[0];
                    break;
                case "End":
                    next = links.at(-1);
                    break;
                default: return;
            }
            if (next) {
                e.preventDefault();
                setCursor(next);
                setFocus(next);
            }
        }
        // Consume local shortcuts before unhandled chords reach the shell.
        document.addEventListener("keydown", navigate);
        return () => document.removeEventListener("keydown", navigate);
    }, [items, active, setCursor, filters, showFilters, selected, setGroup, setQuery, setRepository, setAttention]);
    // The list takes the keyboard as it opens. A page gets the keyboard from the app, or from a click
    // in it: given it without a click, the cursor's row has it, so the arrows start there.
    // The row may not take it: it is not drawn yet (the lists are loading, or the virtual list draws
    // a frame later), or WebKit refuses a frame's focus() for a moment after the frame was given the
    // keyboard. The first arrow then goes on from the cursor's row all the same (unplaced), so that
    // it lands on the same row however the race went.
    const cursorRow = useRef(active);
    cursorRow.current = active;
    useEffect(() => {
        let clicked = false;
        const press = () => { clicked = true; unplaced.current = false; };
        const entered = () => {
            if (!clicked && (!document.activeElement || document.activeElement === document.body)) {
                const row = cursorRow.current ? document.getElementById(cursorRow.current) : null;
                row?.focus({ preventScroll: true });
                unplaced.current = !row || document.activeElement !== row;
            }
            clicked = false;
        };
        const left = () => { unplaced.current = false; };
        window.addEventListener("pointerdown", press, true);
        window.addEventListener("focus", entered);
        window.addEventListener("blur", left);
        if (document.hasFocus())
            entered();
        return () => {
            window.removeEventListener("pointerdown", press, true);
            window.removeEventListener("focus", entered);
            window.removeEventListener("blur", left);
        };
    }, []);
    // WebKit can synthesize a pointer move under a stationary mouse after
    // a keyboard jump. Let the focused row keep its dwell while scrolling.
    const pointer = useRef("");
    const hint = useRef(() => { });
    const scrolling = useRef(0);
    function leave() {
        if (pointer.current)
            hint.current();
        pointer.current = "";
    }
    useEffect(() => {
        function scrolled() {
            scrolling.current = performance.now() + 150;
            leave();
        }
        window.addEventListener("scroll", scrolled, { passive: true });
        return () => {
            window.removeEventListener("scroll", scrolled);
            hint.current();
        };
    }, []);
    function prefetch(pr) {
        hint.current();
        hint.current = view.prefetch("pr.get", pr);
    }
    const partial = summary.projects.capped || summary.merged.capped;
    return _jsxs(_Fragment, { children: [_jsxs("header", { className: "headline queue-title", children: [_jsx(GitPullRequest, { className: "muted" }), _jsx("h1", { className: "text-heading", children: "Pull Requests" }), _jsx(Button, { size: "icon-xs", variant: "ghost", className: "push", "aria-label": "Filter pull requests", "aria-keyshortcuts": "/", title: "Filter pull requests (/)", "aria-expanded": showFilters || filters, onClick: () => {
                            if (filters)
                                search.current?.focus();
                            else
                                toggleFilters(!showFilters);
                        }, children: _jsx(Search, {}) }), _jsxs("span", { className: "text-caption muted freshness", children: [data.account?.login && _jsxs(_Fragment, { children: [_jsxs("code", { children: ["@", data.account.login] }), " \u00B7 "] }), _jsx(Freshness, { now: now })] })] }), _jsxs("div", { className: "board", ref: board, children: [_jsx(Problems, {}), _jsx(Charts, { data: data, now: now }), (showFilters || filters) && _jsxs("div", { className: "filters", children: [_jsxs("label", { className: "search", children: [_jsx(Search, {}), _jsx("input", { type: "search", ref: search, placeholder: "Filter pull requests\u2026", "aria-label": "Filter pull requests", maxLength: 180, value: query, onChange: e => setQuery(e.target.value), onKeyDown: e => {
                                            if (e.nativeEvent.isComposing)
                                                return;
                                            if (e.key === "Escape") {
                                                e.preventDefault();
                                                if (query)
                                                    setQuery("");
                                                else {
                                                    e.currentTarget.blur();
                                                    toggleFilters(false);
                                                }
                                            }
                                            else if (e.key === "ArrowDown" && items.links[0]) {
                                                e.preventDefault();
                                                setFocus(items.links[0]);
                                            }
                                        } }), _jsx("kbd", { "aria-hidden": "true", children: "/" })] }), _jsxs("select", { value: repository, "aria-label": "Repository", onChange: e => setRepository(e.target.value), children: [_jsx("option", { value: "", children: "All repositories" }), repository && !repos.includes(repository) && _jsx("option", { children: repository }), repos.map(repo => _jsx("option", { children: repo }, repo))] }), _jsx("button", { type: "button", className: "control", "aria-pressed": attention, onClick: () => { setAttention(!attention); setGroup("all"); }, children: "Needs action" }), _jsx("button", { className: "icon", "aria-label": "Clear filters", onClick: () => {
                                    setQuery("");
                                    setRepository("");
                                    setAttention(false);
                                    setGroup("all");
                                    toggleFilters(false);
                                }, children: _jsx(X, {}) })] }), _jsx("nav", { className: "queue-groups", "aria-label": "Pull request lists", children: groups.map(g => _jsxs("button", { "aria-pressed": selected === g, disabled: !summary[g].count, onClick: () => setGroup(selected === g ? "all" : g), children: [_jsx("span", { className: "text-body-sm muted", children: sections[g] }), _jsx("strong", { className: "text-display-sm" + (g === "needs" && summary[g].count ? " warning" : ""), children: summary[g].count.toLocaleString() }), _jsx("small", { className: "muted text-caption", title: summary[g].subtitle, children: summary[g].subtitle })] }, g)) }), filters && partial && _jsx("p", { className: "muted text-caption", children: "Filters and counts cover loaded results only. Clear filters to see the full project searches." }), !items.ids.length && _jsx(Empty, { title: filters ? "No matches" : "Nothing waiting here", detail: filters ? "Clear the filters to see all pull requests." : undefined }), _jsx(VirtualList, { label: "Pull requests", items: items.ids, activeItem: focus ?? active, estimateSize: 28, getText: id => {
                            const item = items.entries.get(id);
                            if (!item)
                                return "";
                            if (item.kind === "section")
                                return headings[item.section] + " (" + summary[item.section].count + ")";
                            if (item.kind === "repo")
                                return item.repo + " " + item.count;
                            if (item.kind === "cap")
                                return "Showing " + matches[item.section].length + " of " + summary[item.section].count + (item.search ? " See all on GitHub" : "");
                            return rowText(layouts.get(item.section), item.row, data.account?.login, now);
                        }, renderItem: (id, index) => {
                            const item = items.entries.get(id);
                            if (!item)
                                return null;
                            const nav = { id, tabIndex: id === active ? 0 : -1, onFocus: () => { if (cursor !== id)
                                    setCursor(id); } };
                            if (item.kind === "section")
                                return _jsx(TableHeading, { section: item.section, layout: layouts.get(item.section), ...summary[item.section] });
                            if (item.kind === "repo")
                                return _jsxs("h3", { className: "repo-group text-label", children: [item.repo, " ", _jsx("span", { className: "muted", children: item.count })] });
                            if (item.kind === "cap") {
                                const { search, section } = item;
                                return _jsxs("div", { className: "cap muted text-caption", children: ["Showing ", matches[section].length, " of ", summary[section].count, search && _jsxs("button", { ...nav, className: "text-link", onClick: () => void run("search", () => view.invoke("url.open", { url: search })), children: ["See all on GitHub ", _jsx(ExternalLink, {})] })] });
                            }
                            const { pr, involved } = item.row;
                            const layout = layouts.get(item.section);
                            const next = items.ids[index + 1];
                            const last = !next || items.entries.get(next)?.kind === "section";
                            const external = () => void run("github", () => view.invoke("url.open", { url: address(target(pr)) }));
                            return _jsx("button", { ...nav, className: "queue-row text-body" + (last ? " last" : ""), style: layout.style, "data-quiet": item.section === "reviewed" || (item.section === "merged" && !involved), "aria-description": [key(pr), pr.author?.login, involved && "involving you", pr.partial && "partial data"].filter(Boolean).join(", "), "aria-keyshortcuts": "Meta+Enter", onPointerMove: () => {
                                    if (pointer.current === id || !pointerMoved() || performance.now() < scrolling.current)
                                        return;
                                    pointer.current = id;
                                    prefetch(target(pr));
                                }, onPointerLeave: leave, onFocus: () => {
                                    nav.onFocus();
                                    pointer.current = "";
                                    scrolling.current = performance.now() + 150;
                                    prefetch(target(pr));
                                }, onBlur: () => hint.current(), onKeyDown: e => {
                                    if (e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key === "Enter" && !e.nativeEvent.isComposing) {
                                        e.preventDefault();
                                        if (!e.repeat)
                                            external();
                                    }
                                }, onClick: e => e.metaKey ? external() : void run("open", () => hosted ? view.invoke("pr.open", target(pr)) :
                                    view.invoke("plugin.open", { view: "detail", ...target(pr) })), children: _jsx(Cells, { layout: layout, row: item.row, viewer: data.account?.login, now: now }) });
                        } })] })] });
}
