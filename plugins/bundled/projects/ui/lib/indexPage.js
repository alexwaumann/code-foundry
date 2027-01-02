import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Input, Kbd, Tip, cn } from "@cf/ui";
import { Broom, FolderOpen, FolderPlus, Folders, GitPullRequest, Layers, Search } from "@cf/icons";
import { view } from "@cf/view";
import { initGit, publish, run, runAsked } from "./actions.js";
import { AgeText, Checks, ChecksBadge, GithubMark, HeaderButton, KindIcon, NameEditor, Pill, SectionHeader, StatusDot, WorkspaceIcon } from "./bits.js";
import { useProjects, useThreadList, useWorktrees, useWorkspaces } from "./data.js";
import { projectMenu, workspaceMenu } from "./entries.js";
import { RowMenu } from "./menus.js";
import { cleanable, filterIndex, folderProblem, indexColumns, nextStep, nameHint, prCountLabel, projectActivity, projectKind, projectNameError, projectSentence, tidyLabel, tildify, workspaceActivity, workspaceContents, workspaceHasTerminal, workspaceNameError, workspaceSentence, workspaceWorkingBranches, } from "./model.js";
import { NavProvider, NavRow, useNav, useNavCursor } from "./nav.js";
import { Page, useGo, useTakesFocus, useWidth } from "./page.js";
import { addProject, useOrder } from "./picker.js";
import { usePrefetch } from "./prefetch.js";
import { endRename, projectKey, useRenaming, workspaceKey } from "./state.js";
// Flexible tracks with a floor; the two tables share them, so that their columns line up.
const TRACK = { name: "minmax(7rem,1.2fr)", activity: "minmax(8rem,1.4fr)", third: "minmax(9rem,1fr)", fourth: "minmax(9rem,1.2fr)", updated: "4.5rem" };
function projectColumns(c) {
    return [
        { label: "Project", track: TRACK.name },
        c.activity && { label: "Activity", track: TRACK.activity },
        c.branch && { label: "Default branch", track: TRACK.third },
        { label: "Needs a look", track: TRACK.fourth },
        c.updated && { label: "Updated", track: TRACK.updated, right: true },
    ].filter((x) => x !== false);
}
function workspaceColumns(c) {
    return [
        { label: "Workspace", track: TRACK.name },
        c.activity && { label: "Activity", track: TRACK.activity },
        { label: "Projects", track: TRACK.third },
        c.branch && { label: "Contents", track: TRACK.fourth },
        c.updated && { label: "Updated", track: TRACK.updated, right: true },
    ].filter((x) => x !== false);
}
const template = (cols) => cols.map((c) => c.track).join(" ");
function IndexTable({ columns, children }) {
    return (_jsxs("div", { className: "rounded-lg border", children: [_jsx("div", { className: "grid gap-3 border-b px-2 py-1 text-overline", style: { gridTemplateColumns: template(columns) }, children: columns.map((c) => _jsx("span", { className: cn("truncate", c.right && "text-right"), children: c.label }, c.label)) }), _jsx("div", { className: "p-0.5", children: children })] }));
}
/** How many of the branches have an open pull request (draft included), watched while shown. */
function useOpenPrs(repo, branches) {
    const [open, setOpen] = useState({});
    const joined = branches.join("\n");
    useEffect(() => {
        if (!repo || !joined)
            return;
        const stops = joined.split("\n").map((branch) => view.watch("pr.list", { repo, branch }, (r) => {
            const items = r.ok ? r.data.items : r.data?.items;
            if (items)
                setOpen((o) => ({ ...o, [branch]: items.some((p) => p.state === "open") }));
        }, { select: ["items.state"] }));
        return () => { for (const stop of stops)
            stop(); };
    }, [repo, joined]);
    return branches.filter((b) => open[b]).length;
}
function DefaultBranchCell({ p }) {
    const c = p.repo ? p.checks : undefined;
    if (!c)
        return _jsx("span", { className: "text-body-sm text-cf-text-muted", children: "\u2014" });
    return (_jsxs("span", { className: "flex min-w-0 items-center gap-2", children: [_jsx("span", { className: "min-w-0 shrink truncate font-mono text-caption text-cf-text-muted", children: c.branch }), _jsx(Checks, { url: c.failingUrl, children: _jsx(ChecksBadge, { checks: c.rollup }) })] }));
}
const ROW = "h-9 rounded-md";
const ROW_INNER = "grid h-full items-center gap-3 px-2 text-body";
function ProjectRow({ p, all, worktrees, threads, columns, cols, prefetch }) {
    const id = p.id;
    const key = projectKey(id);
    const setCursor = useNavCursor();
    const { kind } = projectKind(p);
    const mine = useMemo(() => worktrees.filter((w) => w.project === id), [worktrees, id]);
    const step = nextStep(p, mine.length);
    const { working, last } = useMemo(() => projectActivity(threads, id), [threads, id]);
    const hint = useMemo(() => nameHint(all, id), [all, id]);
    const branches = useMemo(() => mine.filter((w) => w.branch && w.branch !== p.defaultBranch).map((w) => w.branch), [mine, p.defaultBranch]);
    const prs = useOpenPrs(p.repo, branches);
    const tidy = cleanable(worktrees, id);
    const renaming = useRenaming(key);
    // The row going (the filter, another page) closes its editor; its blur has renamed by then.
    useEffect(() => () => endRename(key), [key]);
    const main = mine.find((w) => w.isMain)?.path ?? p.path;
    return (_jsx(RowMenu, { onOpen: () => setCursor(key), entries: () => projectMenu(id, { kind, step, cleanup: kind !== "nogit" && p.remotes.length > 0 ? tidy : null, main }, false), children: _jsx(NavRow, { navKey: key, activateOnClick: true, className: ROW, onPointerMove: () => prefetch.move(id), onPointerLeave: prefetch.leave, children: _jsxs("span", { className: ROW_INNER, style: { gridTemplateColumns: cols }, children: [_jsxs("span", { className: "flex min-w-0 items-center gap-3", children: [_jsx(KindIcon, { kind: kind }), renaming ? (_jsx(NameEditor, { name: p.name, label: "Project name", validate: (v) => projectNameError(v, all.filter((o) => o.id !== id)), onRename: (name) => void run(view.invoke("project.rename", { project: id, name: name.trim() })), onDone: () => endRename(key) })) : (_jsxs("span", { className: "flex min-w-0 items-baseline gap-1.5", children: [_jsx("span", { className: "truncate font-medium", children: p.name }), hint && (_jsx(Tip, { label: hint, whenTruncated: true, children: _jsx("span", { className: "min-w-0 truncate text-caption text-cf-text-muted", children: hint }) }))] }))] }), columns.activity && (_jsxs("span", { className: "flex min-w-0 items-center gap-2 text-body-sm text-cf-text-secondary", children: [_jsx(StatusDot, { live: working > 0 }), _jsx("span", { className: "truncate", children: projectSentence({ working, checkouts: mine.length, git: kind !== "nogit" }) })] })), columns.branch && _jsx(DefaultBranchCell, { p: p }), _jsxs("span", { className: "flex min-w-0 items-center gap-1.5 overflow-hidden", children: [p.error && (_jsx(Tip, { label: `${tildify(p.path)}: ${p.error}`, children: _jsx("span", { className: "min-w-0 truncate text-caption text-cf-error-text", children: folderProblem(p) }) })), prs > 0 && _jsxs(Pill, { tone: "success", children: [_jsx(GitPullRequest, { "aria-hidden": true }), prCountLabel(prs)] }), tidy > 0 && _jsxs(Pill, { tone: "warning", children: [_jsx(Broom, { "aria-hidden": true }), tidyLabel(tidy)] }), step === "publish" && _jsx(LinkButton, { onClick: () => publish(id), children: "Publish to GitHub" }), step === "init" && _jsx(LinkButton, { onClick: () => initGit(id), children: "Initialize git" })] }), columns.updated && _jsx(AgeText, { at: last, className: "truncate text-right" })] }) }) }));
}
function LinkButton({ onClick, children }) {
    return (_jsx("button", { type: "button", tabIndex: -1, className: "shrink-0 truncate text-caption text-cf-link hover:underline", onClick: (e) => { e.stopPropagation(); onClick(); }, children: children }));
}
function WorkspaceRow({ w, all, projects, threads, columns, cols }) {
    const id = w.id;
    const key = workspaceKey(id);
    const go = useGo();
    const setCursor = useNavCursor();
    const { working, last } = useMemo(() => workspaceActivity(threads, id), [threads, id]);
    const branches = useMemo(() => workspaceWorkingBranches(threads, id), [threads, id]);
    const members = w.projectIds.map((p) => projects.get(p)?.name ?? p).sort((a, b) => a.localeCompare(b));
    const renaming = useRenaming(key);
    useEffect(() => () => endRename(key), [key]);
    const terminal = workspaceHasTerminal(w, projects);
    return (_jsx(RowMenu, { onOpen: () => setCursor(key), entries: () => workspaceMenu(id, terminal, go), children: _jsx(NavRow, { navKey: key, activateOnClick: true, className: ROW, children: _jsxs("span", { className: ROW_INNER, style: { gridTemplateColumns: cols }, children: [_jsxs("span", { className: "flex min-w-0 items-center gap-3", children: [_jsx(WorkspaceIcon, {}), renaming ? (_jsx(NameEditor, { name: w.name, label: "Workspace name", validate: (v) => workspaceNameError(v, all.filter((o) => o.id !== id).map((o) => o.name)), onRename: (name) => void run(view.invoke("workspace.rename", { workspace: id, name: name.trim() })), onDone: () => endRename(key) })) : (_jsx("span", { className: "truncate font-medium", children: w.name }))] }), columns.activity && (_jsxs("span", { className: "flex min-w-0 items-center gap-2 text-body-sm text-cf-text-secondary", children: [_jsx(StatusDot, { live: working > 0 }), _jsx("span", { className: "truncate", children: workspaceSentence(working, branches) })] })), _jsx("span", { className: "truncate text-body-sm text-cf-text-secondary", children: members.join(" + ") }), columns.branch && _jsx("span", { className: "truncate text-caption text-cf-text-muted", children: workspaceContents(w) }), columns.updated && _jsx(AgeText, { at: last, className: "truncate text-right" })] }) }) }));
}
function EmptyIndex() {
    const go = useGo();
    return (_jsxs("div", { className: "empty-index flex flex-col items-center px-6 text-center", children: [_jsx(Folders, { className: "size-6 text-cf-text-muted", "aria-hidden": true }), _jsx("p", { className: "mt-3 text-body font-medium", children: "No projects yet" }), _jsx("p", { className: "mt-1 max-w-md text-body-sm text-cf-text-muted", children: "A project is a folder or git repository threads work in. Add one to start." }), _jsxs("div", { className: "mt-5 flex flex-wrap justify-center gap-2", children: [_jsxs(Button, { type: "button", variant: "outline", size: "sm", onClick: () => void addProject(go, "folder"), children: [_jsx(FolderOpen, {}), "On this Mac\u2026"] }), _jsxs(Button, { type: "button", variant: "outline", size: "sm", onClick: () => void addProject(go, "github"), children: [_jsx(GithubMark, {}), "From GitHub\u2026"] }), _jsxs(Button, { type: "button", variant: "outline", size: "sm", onClick: () => void addProject(go, "new"), children: [_jsx(FolderPlus, {}), "New\u2026"] })] }), _jsxs("p", { className: "mt-5 text-caption text-cf-text-muted", children: ["or ", _jsx("span", { className: "font-mono", children: "code-foundry project add ~/src/app" })] })] }));
}
/**
 * The index: the projects by last activity with their status, default branch checks, what needs a
 * look and age; then the workspaces the same way. Columns drop as the pane narrows. A click or Enter
 * opens a row's page; / goes to the filter, Escape there clears it and comes back.
 */
export function IndexPage() {
    const go = useGo();
    const projects = useProjects();
    const workspaces = useWorkspaces();
    const worktrees = useWorktrees();
    const threads = useThreadList();
    const order = useOrder();
    const [query, setQuery] = useState("");
    const filtering = query.trim() !== "";
    const shown = useMemo(() => filterIndex(query, projects.list ?? [], worktrees ?? [], workspaces.list ?? []), [query, projects.list, worktrees, workspaces.list]);
    const projectIds = order.projects.filter((id) => shown.projects.has(id));
    const workspaceIds = order.workspaces.filter((id) => shown.workspaces.has(id));
    const navItems = useMemo(() => [
        ...projectIds.map((id) => ({ key: projectKey(id), activate: () => go({ project: id }) })),
        ...workspaceIds.map((id) => ({ key: workspaceKey(id), activate: () => go({ workspace: id }) })),
    ], [projectIds.join("\n"), workspaceIds.join("\n"), go]); // oxlint-disable-line react/exhaustive-deps
    const nav = useNav(navItems);
    const cursor = nav.ctx.cursor;
    const prefetch = usePrefetch(cursor?.startsWith("p:") ? cursor.slice(2) : null);
    const root = useRef(null);
    const filter = useRef(null);
    const [content, width] = useWidth();
    const columns = indexColumns(width);
    const projectCols = projectColumns(columns);
    const workspaceCols = workspaceColumns(columns);
    useTakesFocus(root);
    const loaded = projects.list !== undefined;
    const empty = loaded && projects.list?.length === 0;
    const all = projects.list ?? [];
    const allWs = workspaces.list ?? [];
    const header = (_jsxs(_Fragment, { children: [_jsx(Folders, { className: "size-4 shrink-0 text-cf-text-muted", "aria-hidden": true }), _jsx("h1", { className: "text-heading", children: "Projects" }), _jsxs("div", { className: "filter relative ml-1 flex min-w-0 shrink items-center", children: [_jsx(Search, { className: "filter-icon pointer-events-none absolute size-3.5 text-cf-text-muted", "aria-hidden": true }), _jsx(Input, { ref: filter, type: "text", value: query, placeholder: "Filter\u2026", "aria-label": "Filter projects and workspaces", spellCheck: false, autoComplete: "off", className: "filter-input text-body-sm", onChange: (e) => setQuery(e.target.value), onKeyDown: (e) => {
                            if (e.key !== "Escape")
                                return;
                            e.preventDefault();
                            setQuery("");
                            root.current?.focus({ preventScroll: true });
                        } }), !query && _jsx(Kbd, { size: "sm", className: "filter-kbd absolute", "aria-hidden": true, children: "/" })] })] }));
    return (_jsx(Page, { pageKey: "index", label: "Projects", header: header, contentRef: content, gap: "gap-3", children: _jsx(NavProvider, { value: nav.ctx, children: _jsx("div", { ref: root, tabIndex: 0, role: "listbox", "aria-label": "Projects and workspaces", "aria-activedescendant": nav.activeDescendant, className: "column flex flex-col gap-6", "data-focus-root": true, onKeyDown: (e) => {
                    if (e.key === "/" && e.target === e.currentTarget && !e.metaKey && !e.ctrlKey && !e.altKey) {
                        e.preventDefault();
                        filter.current?.focus();
                        return;
                    }
                    nav.onKeyDown(e);
                }, children: !loaded ? (_jsx("p", { className: "px-2 text-body text-cf-text-muted", children: "Loading\u2026" })) : empty ? (_jsx(EmptyIndex, {})) : projectIds.length === 0 && workspaceIds.length === 0 ? (_jsxs("div", { className: "rounded-lg border bg-cf-surface px-4 py-7 text-center text-body text-cf-text-muted", children: ["Nothing matches \u201C", query.trim(), "\u201D. The filter looks at names, GitHub slugs, branches and paths."] })) : (_jsxs(_Fragment, { children: [projectIds.length > 0 && (_jsxs("section", { children: [_jsx(SectionHeader, { label: "Projects", count: projectIds.length, right: _jsx(HeaderButton, { variant: "outline", className: "h-7", icon: _jsx(FolderPlus, {}), label: "Add project", onClick: () => void addProject(go) }) }), _jsx(IndexTable, { columns: projectCols, children: projectIds.map((id) => {
                                        const p = projects.byId.get(id);
                                        return p && _jsx(ProjectRow, { p: p, all: all, worktrees: worktrees ?? [], threads: threads ?? [], columns: columns, cols: template(projectCols), prefetch: prefetch }, id);
                                    }) })] })), (workspaceIds.length > 0 || (!filtering && allWs.length === 0)) && (_jsxs("section", { children: [_jsx(SectionHeader, { label: "Workspaces", count: workspaceIds.length, detail: "sets of projects threads start in together", right: _jsx(HeaderButton, { variant: "outline", className: "h-7", icon: _jsx(Layers, {}), label: "Add workspace", onClick: () => void runAsked(view.invoke("workspace.new", {}, { ask: true })) }) }), workspaceIds.length > 0 ? (_jsx(IndexTable, { columns: workspaceCols, children: workspaceIds.map((id) => {
                                        const w = workspaces.byId.get(id);
                                        return w && _jsx(WorkspaceRow, { w: w, all: allWs, projects: projects.byId, threads: threads ?? [], columns: columns, cols: template(workspaceCols) }, id);
                                    }) })) : (_jsxs("p", { className: "text-body-sm text-cf-text-muted", children: ["None yet: Add workspace, or ", _jsx("span", { className: "font-mono", children: "code-foundry workspace new" }), "."] }))] }))] })) }) }) }));
}
