import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Search, X } from "@cf/icons";
import { VirtualList, useDraft, useResource, view } from "@cf/view";
import { Changes, Empty, PullIcon, Rollup, Time, useActions, useClock } from "./common.js";
import { filtered, groups, key, queues, sections, target } from "./model.js";
export function Queue({ hosted }) {
    const { data, error } = useResource("pr.dashboard", { projects: true });
    if (!data)
        return _jsx(Empty, { title: error ? "Couldn’t load pull requests" : "Loading pull requests…", detail: error });
    if (data.dashboardsDisabled)
        return _jsx(Empty, { title: "Pull request dashboards are off", detail: "Enable dashboards in Source control settings to see your queues." });
    if (!data.authenticated)
        return _jsx(Empty, { title: "Connect GitHub", detail: data.lastError || "Sign in with gh auth login to see your pull requests." });
    return _jsx(Board, { data: data, error: error, hosted: hosted });
}
function Chart({ months, metric, label }) {
    const values = months.map(month => month[metric]);
    const peak = Math.max(1, ...values);
    return _jsxs("div", { className: "chart " + metric, children: [_jsxs("div", { children: [_jsx("div", { className: "text-label", children: label }), _jsx("strong", { className: "text-display-sm", children: values.reduce((sum, n) => sum + n, 0).toLocaleString() })] }), _jsx("div", { className: "spark", role: "img", "aria-label": months.map(m => m.month + ": " + m[metric]).join(", "), children: months.map(m => _jsx("span", { title: m.month + " · " + m[metric] + " " + label.toLowerCase(), style: { height: Math.max(4, 100 * m[metric] / peak) + "%" } }, m.month)) })] });
}
function Board({ data, error, hosted }) {
    const now = useClock();
    const { run, message } = useActions();
    const [query, setQuery] = useDraft("query", "");
    const [repository, setRepository] = useDraft("repo", "");
    const [group, setGroup] = useDraft("group", "all");
    const [attention, setAttention] = useDraft("attention", false);
    const search = useRef(null);
    const [cursor, setCursor] = useDraft("cursor", "");
    const [focus, setFocus] = useState();
    const rows = useMemo(() => queues(data), [data]);
    const repos = useMemo(() => [...new Set(groups.flatMap(g => rows[g].map(row => row.pr.repoSlug)))].sort(), [rows]);
    const matches = useMemo(() => filtered(rows, query, repository, attention), [rows, query, repository, attention]);
    const items = useMemo(() => {
        const entries = new Map();
        const links = [];
        for (const section of groups) {
            if (group !== "all" && group !== section || !matches[section].length)
                continue;
            entries.set(section, section);
            for (const row of matches[section]) {
                const id = section + "-" + key(row.pr);
                entries.set(id, row);
                links.push(id);
            }
        }
        return { entries, links, ids: [...entries.keys()] };
    }, [matches, group]);
    const active = items.entries.has(cursor) ? cursor : items.links[0];
    useLayoutEffect(() => {
        if (!focus)
            return;
        const button = document.getElementById(focus);
        button?.focus({ preventScroll: true });
        button?.scrollIntoView({ block: "nearest" });
    }, [focus]);
    useEffect(() => {
        function navigate(e) {
            if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey)
                return;
            if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)
                return;
            if (e.key === "/") {
                e.preventDefault();
                search.current?.select();
                return;
            }
            const { links } = items;
            if (!links.length)
                return;
            const index = active ? links.indexOf(active) : 0;
            const focused = document.activeElement?.id === active;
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
        window.addEventListener("keydown", navigate);
        return () => window.removeEventListener("keydown", navigate);
    }, [items, active, setCursor]);
    const months = data.stats?.months.filter(month => month.month).slice(0, 6).reverse();
    const issues = [...new Set([error, data.lastError, data.projectsLastError, data.stats?.lastError].filter(Boolean))];
    const filters = Boolean(query || attention || repository);
    const capped = [data.projectOpen, data.projectMerged].some(list => list && list.totalCount > list.pullRequests.length);
    const stale = data.fetchedAt && now - Date.parse(data.fetchedAt) > 300000;
    return _jsxs("div", { className: "board", children: [_jsxs("header", { className: "headline", children: [_jsx("h1", { className: "text-title", children: "Pull requests" }), _jsx("span", { className: "text-body muted", children: data.viewer?.login && "@" + data.viewer.login }), _jsx("span", { className: "push text-caption " + (stale ? "warning" : "muted"), children: data.fetchedAt ? _jsxs(_Fragment, { children: ["Updated ", _jsx(Time, { value: data.fetchedAt, now: now })] }) : "Waiting for GitHub…" })] }), issues.map(issue => _jsx("p", { className: "alert warning", role: "status", children: issue }, issue)), months?.length ? _jsxs("section", { className: "charts", "aria-label": "Last " + months.length + " months", children: [_jsx(Chart, { months: months, metric: "merged", label: "Merged PRs" }), _jsx(Chart, { months: months, metric: "commits", label: "Commits" }), _jsxs("div", { className: "period text-caption muted", children: [months[0]?.month, " \u2013 ", months.at(-1)?.month] })] }) : null, _jsxs("div", { className: "filters", children: [_jsxs("label", { className: "search", children: [_jsx(Search, {}), _jsx("input", { type: "search", ref: search, placeholder: "Filter pull requests\u2026", "aria-label": "Filter pull requests", maxLength: 180, value: query, onChange: e => setQuery(e.target.value), onKeyDown: e => { if (e.key === "Escape" && query) {
                                    e.preventDefault();
                                    setQuery("");
                                } } }), _jsx("kbd", { "aria-hidden": "true", children: "/" })] }), _jsxs("select", { value: repository, "aria-label": "Repository", onChange: e => setRepository(e.target.value), children: [_jsx("option", { value: "", children: "All repositories" }), repository && !repos.includes(repository) && _jsx("option", { children: repository }), repos.map(repo => _jsx("option", { children: repo }, repo))] }), _jsx("button", { type: "button", className: "control", "aria-pressed": attention, onClick: () => { setAttention(!attention); setGroup("all"); }, children: "Needs action" }), filters && _jsx("button", { className: "icon", "aria-label": "Clear filters", onClick: () => {
                            setQuery("");
                            setRepository("");
                            setAttention(false);
                        }, children: _jsx(X, {}) })] }), _jsxs("nav", { className: "tabs", "aria-label": "Pull request lists", children: [_jsx("button", { "aria-pressed": group === "all", onClick: () => setGroup("all"), children: "All" }), groups.map(g => _jsxs("button", { "aria-pressed": group === g, onClick: () => setGroup(g), children: [sections[g], " ", _jsx("span", { className: "count", children: matches[g].length })] }, g))] }), message, capped && _jsx("p", { className: "muted text-caption", children: "GitHub returned part of the project lists. Counts reflect loaded pull requests." }), !items.links.length && _jsx(Empty, { title: filters ? "No matches" : data.fetchedAt ? "Nothing waiting here" : "Loading your queues…", detail: filters ? "Clear the filters to see all pull requests." : undefined }), _jsx(VirtualList, { label: "Pull requests", items: items.ids, activeItem: focus ?? active, estimateSize: 67, renderItem: id => {
                    const item = items.entries.get(id);
                    if (!item)
                        return null;
                    if (typeof item === "string")
                        return _jsxs("h2", { className: "section text-heading", children: [sections[item], " ", _jsx("span", { className: "muted", children: matches[item].length })] });
                    const { pr, status, reason } = item;
                    return _jsxs("button", { id: id, className: "queue-row", tabIndex: id === active ? 0 : -1, onFocus: () => { if (cursor !== id)
                            setCursor(id); setFocus(undefined); }, onClick: () => void run("open", () => hosted ? view.invoke("pr.show", target(pr)) :
                            view.invoke("surface.open", { surface: "detail", ...target(pr) })), children: [_jsx(PullIcon, { pr: pr }), _jsxs("span", { className: "description", children: [_jsx("strong", { className: "text-label", children: pr.title || key(pr) }), _jsxs("span", { className: "meta text-caption", children: [_jsx("span", { children: key(pr) }), pr.author && _jsxs("span", { children: ["@", pr.author] }), reason && _jsx("span", { className: "accent", children: reason }), pr.partial && _jsx("span", { children: "Partial data" })] })] }), _jsx("span", { className: "row-status text-caption " + status.tone, children: status.label }), _jsxs("span", { className: "numbers text-caption", children: [_jsx(Rollup, { pr: pr }), !pr.partial && _jsx(Changes, { pr: pr })] }), _jsx(Time, { now: now, value: pr.mergedAt || pr.updatedAt })] });
                } })] });
}
