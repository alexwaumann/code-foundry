import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger, Tip, cn, } from "@cf/ui";
import { ChevronDown, CloudUpload, Folder, FolderSearch, FolderX, GitBranchPlus, Play, RefreshCw, Trash2 } from "@cf/icons";
import { initGit, locateProject, newTerminalIn, newThreadIn, publish, removeProject, run, runAsked } from "./actions.js";
import { Checks, ChecksBadge, CopyPath, DetailRow, KindIcon, MetaDot, NameEditor, SectionHeader, TitleBlock, useNow } from "./bits.js";
import { ACTION_ICON, CheckoutsTable, Leftovers, worktreeKey } from "./checkouts.js";
import { useActions, useProjects, useTerminals, useThreadList, useWorkspaces, useWorktrees } from "./data.js";
import { checkoutOpenIn, projectMenu } from "./entries.js";
import { OpenInSplit, Overflow } from "./menus.js";
import { COMPACT_BELOW, actionsDetail, checkoutOrder, checkoutsHint, cleanable, folderProblem, freshness, inProject, nextStep, projectActivity, projectKind, projectNameError, remoteDetail, tildify, worktreesDetail, } from "./model.js";
import { NavProvider, useNav } from "./nav.js";
import { Crumb, Page, useGoneToIndex, useTakesFocus, useWidth } from "./page.js";
import { PagePicker } from "./picker.js";
import { IncludeSearch } from "./search.js";
import { endRename, projectKey, useRenaming } from "./state.js";
import { view } from "@cf/view";
/** A note card at the top of a project page (no remote, no git, its folder gone) with its button. */
function KindNote({ icon, children, action, error }) {
    return (_jsxs("div", { className: "note flex flex-wrap items-center gap-3 rounded-lg border bg-cf-surface px-4 py-3", children: [_jsx("span", { className: cn("note-icon flex shrink-0", error ? "text-cf-error-text" : "text-cf-text-muted"), children: icon }), _jsx("p", { className: "note-text min-w-0 flex-1 text-body-sm", children: children }), action] }));
}
/** A folder without git: no checkouts, so its threads in a sentence and the two ways to start one. */
function ThreadsBlock({ p, main }) {
    const threads = useThreadList();
    const { working, open, archived } = useMemo(() => {
        let open = 0;
        let archived = 0;
        for (const t of threads ?? []) {
            if (!inProject(t, p.id))
                continue;
            if (t.archivedAt === null)
                open++;
            else
                archived++;
        }
        return { working: projectActivity(threads ?? [], p.id).working, open, archived };
    }, [threads, p.id]);
    return (_jsxs("div", { children: [_jsx(SectionHeader, { label: "Threads", detail: `${open === 0 ? "none" : String(open)} open · ${String(archived)} archived` }), _jsxs("div", { className: "rounded-lg border bg-cf-surface px-4 py-3 text-body-sm text-cf-text-muted", children: [working === 0 ? "No thread is working here." : `${String(working)} ${working === 1 ? "thread is" : "threads are"} working here.`, " ", _jsx("button", { type: "button", className: "text-link hover:underline", onClick: () => newThreadIn(p.id), children: "New thread" }), " ", "or", " ", _jsx("button", { type: "button", className: "text-link hover:underline", onClick: () => newTerminalIn(main), children: "Terminal" }), "."] })] }));
}
/** git.fetch on the project, then its status read again; the icon spins meanwhile. */
function RefreshButton({ project }) {
    const [busy, setBusy] = useState(false);
    return (_jsx(Tip, { label: busy ? "Refreshing…" : "Fetch and refresh", children: _jsx("span", { className: "inline-flex", children: _jsx(Button, { type: "button", variant: "ghost", size: "icon-xs", tabIndex: -1, className: "refresh-button text-cf-text-muted hover:text-cf-text", "aria-label": "Fetch and refresh", disabled: busy, onClick: () => {
                    setBusy(true);
                    void run(view.invoke("git.fetch", { project })).finally(() => setBusy(false));
                }, children: _jsx(RefreshCw, { className: cn("size-3", busy && "animate-spin") }) }) }) }));
}
/** How old the main checkout's git state is (model.ts freshness), the failure in red with its error. */
function Freshness({ text, failed, error }) {
    if (!failed)
        return _jsx("span", { className: "shrink-0", children: text });
    return (_jsx(Tip, { label: error, children: _jsx("span", { className: "shrink-0 text-cf-error-text", children: text }) }));
}
/** The default branch with its checks in one badge, "⊗ main 2/16 failing"; the bare name until they are known. */
function TitleBranch({ p }) {
    const c = p.repo ? p.checks : undefined;
    if (!c)
        return p.defaultBranch ? _jsx("span", { className: "min-w-0 shrink truncate", children: p.defaultBranch }) : null;
    return (_jsx(Checks, { url: c.failingUrl, children: _jsx(ChecksBadge, { checks: c.rollup, branch: c.branch, className: "title-checks text-caption" }) }));
}
/**
 * The title block: kind icon and name, and a meta line: the GitHub slug, the kind's meta or without
 * git the path; the default branch with its checks; how old the git state is, with Refresh. A
 * narrow pane drops the slug first; without git the path is all there is and stays.
 */
function ProjectTitle({ p, main, worktrees, compact }) {
    const { kind, meta } = projectKind(p);
    const git = kind !== "nogit";
    const lead = p.git ? meta : tildify(p.path);
    const showLead = lead !== "" && (!git || !compact);
    const step = nextStep(p, worktrees.length);
    const now = useNow(30_000);
    const fresh = main ? freshness(main, now) : { text: "", failed: false };
    const entries = projectMenu(p.id, { kind, step, cleanup: git && p.remotes.length > 0 ? cleanable(worktrees, p.id) : null, main: main?.path ?? p.path }, true);
    return (_jsx(TitleBlock, { icon: _jsx(KindIcon, { kind: kind }), name: p.name, meta: _jsxs(_Fragment, { children: [showLead && (_jsx(Tip, { label: lead, whenTruncated: true, children: _jsx("span", { className: "min-w-0 shrink truncate", children: lead }) })), git && (_jsxs(_Fragment, { children: [p.defaultBranch !== "" && (_jsxs(_Fragment, { children: [showLead && _jsx(MetaDot, {}), _jsx(TitleBranch, { p: p })] })), (showLead || p.defaultBranch !== "") && fresh.text !== "" && _jsx(MetaDot, {}), fresh.text !== "" && _jsx(Freshness, { text: fresh.text, failed: fresh.failed, error: main?.error ?? "" }), _jsx(RefreshButton, { project: p.id })] }))] }), right: _jsx(Overflow, { label: "More project actions", size: "md", entries: entries }) }));
}
/** The project's actions by name; at the right "Edit ⌄" (each opens its editor, then New action), or "Add action" without any. */
function ActionsRow({ project }) {
    const actions = useActions(project) ?? [];
    const add = () => void runAsked(view.invoke("action.add", { project }, { ask: true }));
    const right = actions.length === 0 ? (_jsx(Button, { type: "button", variant: "ghost", size: "sm", tabIndex: -1, className: "h-7 text-cf-text-secondary", onClick: add, children: "Add action" })) : (_jsxs(DropdownMenu, { modal: false, children: [_jsx(DropdownMenuTrigger, { asChild: true, children: _jsxs(Button, { type: "button", variant: "ghost", size: "sm", tabIndex: -1, className: "edit-actions h-7 gap-1 text-cf-text-secondary", children: ["Edit", _jsx(ChevronDown, { "aria-hidden": true })] }) }), _jsxs(DropdownMenuContent, { align: "end", className: "actions-menu", children: [_jsx(DropdownMenuLabel, { className: "text-caption font-normal text-cf-text-muted", children: "Edit an action" }), actions.map((a) => {
                        const Icon = ACTION_ICON[a.icon] ?? Play;
                        return (_jsxs(DropdownMenuItem, { onSelect: () => void runAsked(view.invoke("action.edit", { action: a.id }, { ask: true })), children: [_jsx(Icon, { "aria-hidden": true }), _jsx("span", { className: "min-w-0 flex-1 truncate", children: a.name })] }, a.id));
                    }), _jsx(DropdownMenuSeparator, {}), _jsx(DropdownMenuItem, { onSelect: add, children: "New action" })] })] }));
    return _jsx(DetailRow, { label: "Actions", value: actionsDetail(actions.map((a) => a.name)), right: right });
}
/** The project's facts: path (Copy, Open in Finder with its list), remote, worktrees, actions. Without git: path and actions. */
function ProjectDetails({ p, main, worktrees, compact }) {
    const others = worktrees.filter((w) => !w.isMain);
    const remote = remoteDetail(p);
    return (_jsxs("div", { children: [_jsx(SectionHeader, { label: "Details" }), _jsxs("div", { className: "detail-card rounded-lg border bg-cf-surface", children: [_jsx(DetailRow, { label: "Path", value: tildify(p.path), full: p.path, right: _jsxs(_Fragment, { children: [_jsx(CopyPath, { path: p.path }), _jsx(OpenInSplit, { target: checkoutOpenIn(main), compact: compact })] }) }), p.git && remote && _jsx(DetailRow, { label: "Remote", value: remote }), p.git && others.length > 0 && _jsx(DetailRow, { label: "Worktrees", value: worktreesDetail(others.map((w) => w.path), others.filter((w) => w.managed).length) }), _jsx(ActionsRow, { project: p.id })] })] }));
}
/**
 * A project's page: the header (crumb, picker or the name editor), then its title block, a note for
 * a repository without a remote or a folder without git, the Checkouts table (main and the worktrees
 * a thread is on), Worktrees without threads, Details, and for a git project Search. A project whose
 * folder cannot be read has a note saying so instead of the tables, which would be empty. `reveal`:
 * the checkout whose row takes the cursor once the page lists it; `onRevealed` once it has.
 */
export function ProjectPage({ id, reveal, onRevealed }) {
    const projects = useProjects();
    const p = projects.byId.get(id);
    const worktrees = useWorktrees(id) ?? [];
    const threads = useThreadList() ?? [];
    const terminals = useTerminals() ?? [];
    const workspaces = useWorkspaces().byId;
    const actions = useActions(id) ?? [];
    const loaded = projects.list !== undefined;
    useGoneToIndex(loaded, p !== undefined);
    const key = projectKey(id);
    const renaming = useRenaming(key);
    // Leaving the page closes its editor (the field's blur has renamed by then).
    useEffect(() => () => endRename(key), [key]);
    const kind = p ? projectKind(p).kind : "git";
    const git = kind !== "nogit";
    const mainWt = worktrees.find((w) => w.isMain);
    const main = mainWt?.path ?? p?.path ?? "";
    const { checkouts, leftovers } = useMemo(() => checkoutOrder(worktrees, threads), [worktrees, threads]);
    const byPath = useMemo(() => new Map(worktrees.map((w) => [w.path, w])), [worktrees]);
    const working = projectActivity(threads, id).working;
    // A checkout's or a leftover's row has no activation: its right-click menu holds what it does.
    const navItems = useMemo(() => (git ? [...checkouts, ...leftovers].map((path) => ({ key: worktreeKey(path) })) : []), [git, checkouts, leftovers]);
    const nav = useNav(navItems, reveal ? worktreeKey(reveal) : null, onRevealed);
    const root = useRef(null);
    const [content, width] = useWidth();
    const compact = width < COMPACT_BELOW;
    useTakesFocus(root);
    const name = p?.name ?? id;
    const header = renaming && p ? (_jsxs(_Fragment, { children: [_jsx(Crumb, {}), _jsxs("span", { className: "flex min-w-0 shrink-0 items-center gap-2 px-1", children: [_jsx(KindIcon, { kind: kind }), _jsx(NameEditor, { name: p.name, label: "Project name", validate: (v) => projectNameError(v, (projects.list ?? []).filter((o) => o.id !== id)), onRename: (v) => void run(view.invoke("project.rename", { project: id, name: v.trim() })), onDone: () => endRename(key) })] })] })) : (_jsxs(_Fragment, { children: [_jsx(Crumb, {}), _jsx(PagePicker, { icon: _jsx(KindIcon, { kind: kind }), name: name, project: id })] }));
    const step = p ? nextStep(p, worktrees.length) : null;
    const rows = (paths) => paths.flatMap((path) => byPath.get(path) ?? []);
    return (_jsx(Page, { pageKey: `project:${id}`, label: name, header: header, contentRef: content, children: _jsx(NavProvider, { value: nav.ctx, children: _jsx("div", { ref: root, tabIndex: 0, role: "listbox", "aria-label": `${name} checkouts`, "aria-activedescendant": nav.activeDescendant, className: "column flex flex-col gap-6", "data-focus-root": true, onKeyDown: nav.onKeyDown, children: p && (_jsxs(_Fragment, { children: [_jsx(ProjectTitle, { p: p, main: mainWt, worktrees: worktrees, compact: compact }), p.error && (_jsxs(KindNote, { error: true, icon: _jsx(FolderX, {}), action: _jsxs("div", { className: "flex flex-wrap gap-2", children: [p.folderGone && _jsxs(Button, { type: "button", variant: "outline", size: "sm", className: "h-7", onClick: () => locateProject(id), children: [_jsx(FolderSearch, {}), "Locate project folder\u2026"] }), _jsxs(Button, { type: "button", variant: "outline", size: "sm", className: "h-7", onClick: () => removeProject(id), children: [_jsx(Trash2, {}), "Remove project"] })] }), children: [_jsxs("span", { className: "block font-medium", children: [folderProblem(p), "."] }), _jsx("span", { className: "text-cf-text-secondary", children: p.folderGone
                                        ? _jsxs(_Fragment, { children: ["Put it back at ", tildify(p.path), ", locate it where it went, or remove the project."] })
                                        : _jsxs(_Fragment, { children: ["Put it back at ", tildify(p.path), ", or remove the project."] }) })] })), step === "publish" && (_jsx(KindNote, { icon: _jsx(CloudUpload, {}), action: _jsxs(Button, { type: "button", variant: "outline", size: "sm", className: "h-7", onClick: () => publish(id), children: [_jsx(CloudUpload, {}), "Publish to GitHub\u2026"] }), children: "This repository has no remote. Threads can commit, but nothing can be pushed and there are no pull requests." })), step === "init" && (_jsx(KindNote, { icon: _jsx(Folder, {}), action: _jsxs(Button, { type: "button", variant: "outline", size: "sm", className: "h-7", onClick: () => initGit(id), children: [_jsx(GitBranchPlus, {}), "Initialize git"] }), children: "A plain folder, not a git repository. Threads run in it directly, so there are no worktrees, branches or pull requests." })), p.error ? null : git ? (_jsxs("div", { children: [_jsx(SectionHeader, { label: "Checkouts", count: checkouts.length, detail: checkoutsHint(working) }), _jsx(CheckoutsTable, { p: p, rows: rows(checkouts), threads: threads, workspaces: workspaces, projects: projects.byId, actions: actions })] })) : (_jsx(ThreadsBlock, { p: p, main: main })), git && !p.error && _jsx(Leftovers, { p: p, rows: rows(leftovers), clean: cleanable(worktrees, id), threads: threads, terminals: terminals }), _jsx(ProjectDetails, { p: p, main: main, worktrees: worktrees, compact: compact }), git && !p.error && _jsx(IncludeSearch, { p: p })] })) }) }) }));
}
