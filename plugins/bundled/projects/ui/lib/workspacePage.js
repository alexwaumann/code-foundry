import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useEffect, useMemo, useRef, useState } from "react";
import { VirtualList, view } from "@cf/view";
import { Button, Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, Popover, PopoverContent, PopoverTrigger, Tip, cn } from "@cf/ui";
import { Check, ChevronDown, ChevronRight, FileText, Folder, FolderPlus, Layers, MapPin, Sparkles, Unlink } from "@cf/icons";
import { copyWithToast, openThread, run } from "./actions.js";
import { CopyPath, DetailButton, DetailRow, KindIcon, MetaDot, NameEditor, Pill, RowAction, SectionHeader, StatusDot, TitleBlock, WorkspaceIcon } from "./bits.js";
import { useProjects, useThreadList, useWorkspaces, useWorktrees } from "./data.js";
import { checkoutOpenIn, workspaceMenu, workspaceOpenIn } from "./entries.js";
import { OpenInSplit, Overflow } from "./menus.js";
import { COMPACT_BELOW, WORKSPACE_PRIMARY, hasChanges, instructionsName, instructionsPrompt, instructionsThread, isWorking, memberCaption, memberCheckoutPath, projectKind, threadChangesCell, threadPlace, tildify, workspaceContents, workspaceFolder, workspaceHasTerminal, workspaceNameError, workspaceThreads, } from "./model.js";
import { NavProvider, NavRow, useCursorKey, useNav } from "./nav.js";
import { Crumb, Page, useGo, useGoneToIndex, useTakesFocus, useWidth } from "./page.js";
import { PagePicker } from "./picker.js";
import { closeAdding, endRename, openAdding, useAdding, useRenaming, workspaceKey } from "./state.js";
const memberKey = (ws, project) => `wm:${ws}:${project}`;
const threadKey = (ws, thread) => `wt:${ws}:${thread}`;
/** Member ids by project name, case ignored (an unregistered one by its id), id as the tiebreak. */
function byName(ids, projects) {
    const name = (id) => projects.get(id)?.name ?? id;
    return [...ids].sort((a, b) => name(a).toLowerCase().localeCompare(name(b).toLowerCase()) || a.localeCompare(b));
}
/** The mark on where new threads in the workspace start (its default primary). */
function StartsHere() {
    return (_jsxs(Pill, { tone: "info", small: true, children: [_jsx(MapPin, { "aria-hidden": true }), "starts here"] }));
}
/** A row's hover action: a small ghost button with its label. */
function HoverAction({ label, icon, onClick, destructive }) {
    return (_jsxs(Button, { type: "button", variant: "ghost", size: "xs", tabIndex: -1, className: cn("hover-action font-normal text-cf-text-secondary hover:text-cf-text", destructive && "destructive"), onClick: (e) => {
            e.stopPropagation();
            onClick();
        }, onDoubleClick: (e) => e.stopPropagation(), children: [icon, label] }));
}
/** A row's trailing actions: hidden at rest, shown on hover or with the keyboard cursor on the row. */
function RowActions({ children }) {
    return _jsx("span", { className: "row-actions ml-auto flex shrink-0 items-center gap-1", children: children });
}
const ROW = "member-row flex h-full items-center gap-2.5 border-cf-divider text-body";
const setPrimary = (ws, primary) => void run(view.invoke("workspace.edit", { workspace: ws, primary }));
/**
 * The workspace's own folder as where new threads can start: a rooted workspace's root, always; a
 * workspace without one only while its folder is the default. Not a keyboard row.
 */
function FolderRow({ ws }) {
    const isDefault = ws.defaultPrimary === WORKSPACE_PRIMARY;
    if (!ws.rootPath && !isDefault)
        return null;
    const root = ws.rootPath;
    return (_jsxs("div", { className: cn(ROW, "h-11"), children: [_jsx(Folder, { className: "size-4 shrink-0 text-cf-text-muted", "aria-hidden": true }), _jsx("span", { className: "shrink-0 font-medium", children: "Workspace folder" }), isDefault && _jsx(StartsHere, {}), root ? (_jsx(Tip, { label: ws.rootMissing ? `${root} is missing (moved or renamed?). Set the workspace's root to its new place.` : root, whenTruncated: !ws.rootMissing, children: _jsxs("span", { className: "flex min-w-0 items-center gap-2.5", children: [_jsx("span", { className: "min-w-0 truncate text-caption text-cf-text-muted", children: tildify(root) }), ws.rootMissing && _jsx("span", { className: "shrink-0 text-caption text-cf-error-text", children: "missing" })] }) })) : (_jsx("span", { className: "min-w-0 truncate text-caption text-cf-text-muted", children: "kept by the app" })), !isDefault && (_jsx(RowActions, { children: _jsx(HoverAction, { label: "Start here", icon: _jsx(MapPin, {}), onClick: () => setPrimary(ws.id, WORKSPACE_PRIMARY) }) }))] }));
}
/** One member: kind, name, "starts here" on the default, its caption; hover Start here and Remove. It opens nothing. */
function MemberRow({ ws, id, p, first }) {
    const isDefault = ws.defaultPrimary === id;
    return (_jsx(NavRow, { navKey: memberKey(ws.id, id), className: cn(ROW, "h-11", !first && "border-t"), children: _jsxs("span", { className: "flex h-full min-w-0 flex-1 items-center gap-2.5", children: [_jsx(KindIcon, { kind: p ? projectKind(p).kind : "git" }), _jsx("span", { className: "min-w-0 shrink truncate font-medium", children: p?.name ?? id }), isDefault && _jsx(StartsHere, {}), p ? _jsx("span", { className: "min-w-0 truncate text-caption text-cf-text-muted", children: memberCaption(p) }) : _jsx("span", { className: "shrink-0 text-caption text-cf-warning-text", children: "not registered" }), _jsxs(RowActions, { children: [!isDefault && _jsx(HoverAction, { label: "Start here", icon: _jsx(MapPin, {}), onClick: () => setPrimary(ws.id, id) }), _jsx(HoverAction, { label: "Remove", icon: _jsx(Unlink, {}), destructive: true, onClick: () => void run(view.invoke("workspace.edit", { workspace: ws.id, removeProject: id })) })] })] }) }));
}
/**
 * Add project: the projects that are not members yet, filtered as typed. Its list is open while the
 * pages' state says so, so that a menu's Add project opens it.
 */
function AddMember({ ws, projects }) {
    const open = useAdding(ws.id);
    const [adding, setAdding] = useState(null);
    const addable = useMemo(() => {
        const inWs = new Set(ws.projectIds);
        return projects.filter((p) => !inWs.has(p.id)).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    }, [projects, ws.projectIds]);
    const text = adding ? `Adding ${adding}…` : "Add project";
    return (_jsxs(Popover, { open: open, onOpenChange: (o) => (o ? openAdding(ws.id) : closeAdding()), children: [_jsx(PopoverTrigger, { asChild: true, children: _jsxs(Button, { type: "button", variant: "ghost", size: "xs", disabled: adding !== null, "aria-label": `Add project: ${text}`, className: "picker-trigger min-w-0 shrink font-normal text-cf-text-secondary hover:text-cf-text", children: [_jsx(FolderPlus, { "aria-hidden": true }), _jsx("span", { className: "truncate", children: text }), _jsx(ChevronDown, { "aria-hidden": true, className: "opacity-60" })] }) }), _jsx(PopoverContent, { align: "end", className: "add-member flex flex-col p-0", children: _jsxs(Command, { children: [_jsx(CommandInput, { placeholder: "Filter projects\u2026" }), _jsxs(CommandList, { children: [addable.length > 0 && _jsx(CommandEmpty, { children: "No match." }), _jsxs(CommandGroup, { heading: "Add a project", children: [addable.map((p) => (_jsxs(CommandItem, { value: p.id, keywords: [p.name], onSelect: () => {
                                                closeAdding();
                                                setAdding(p.name);
                                                void run(view.invoke("workspace.edit", { workspace: ws.id, addProject: p.id })).finally(() => setAdding(null));
                                            }, children: [_jsx(Check, { "aria-hidden": true, className: "invisible size-3.5" }), _jsx("span", { className: "truncate", children: p.name })] }, p.id))), addable.length === 0 && _jsx("div", { className: "px-2 py-1.5 text-caption", role: "status", children: _jsx("p", { className: "text-caption", children: "Every project is in it." }) })] })] })] }) })] }));
}
/** The Projects card: the workspace's folder (when rooted, or where threads start), its projects by name, Add project. */
function Members({ ws, members, projects }) {
    const folderShown = Boolean(ws.rootPath) || ws.defaultPrimary === WORKSPACE_PRIMARY;
    return (_jsxs("div", { children: [_jsx(SectionHeader, { label: "Projects", count: members.length, detail: "every thread checks these out together on one branch", right: _jsx(AddMember, { ws: ws, projects: projects.list ?? [] }) }), _jsxs("div", { className: "overflow-hidden rounded-lg border bg-cf-surface", children: [_jsx(FolderRow, { ws: ws }), members.map((id, i) => _jsx(MemberRow, { ws: ws, id: id, p: projects.byId.get(id), first: !folderShown && i === 0 }, id)), members.length === 0 && !folderShown && _jsx("p", { className: "px-3.5 py-3 text-body-sm text-cf-text-muted", children: "No projects yet. Add project puts one in it." })] })] }));
}
/** Branch | Thread | Runs in | Changes | hover actions; below RUNS_IN_BELOW of table Runs in drops. */
const TEMPLATE = "minmax(9rem,1.4fr) minmax(8rem,1fr) minmax(8rem,11rem) 9rem 3.5rem";
const TEMPLATE_NARROW = "minmax(9rem,1.4fr) minmax(8rem,1fr) 9rem 3.5rem";
const RUNS_IN_BELOW = 720;
/** A thread's member checkouts as worktree.list has them (one not made yet has none). */
function memberCheckouts(t, members, byPath) {
    return members.flatMap((projectId) => {
        const path = memberCheckoutPath(t, projectId);
        const w = path ? byPath.get(path) : undefined;
        return w ? [{ projectId, path, status: w.status }] : [];
    });
}
function RunsIn({ t, projects }) {
    const place = threadPlace(t);
    const p = place?.kind === "checkout" ? projects.get(place.projectId) : undefined;
    return (_jsx("span", { className: "flex min-w-0 items-center gap-1.5 text-body-sm text-cf-text-secondary", children: place === null ? (_jsx("span", { className: "text-cf-text-muted", children: "\u2014" })) : (_jsxs(_Fragment, { children: [place.kind === "checkout" ? _jsx(KindIcon, { kind: p ? projectKind(p).kind : "git", className: "size-3.5" }) : _jsx(Layers, { className: "size-3.5 shrink-0 text-cf-text-muted", "aria-hidden": true }), _jsx("span", { className: "min-w-0 truncate", children: place.kind === "checkout" ? (p?.name ?? place.projectId) : "workspace folder" })] })) }));
}
/** Show changes in <project> for each member checkout that is not clean; Open in Finder and Copy path where the thread runs. */
function threadMenu(t, ws, members, byPath, projects, terminal) {
    const items = memberCheckouts(t, members, byPath)
        .filter((c) => c.status && hasChanges(c.status) && projects.get(c.projectId)?.git)
        .map((c) => ({ label: `Show changes in ${projects.get(c.projectId)?.name ?? c.projectId}`, onSelect: () => void run(view.invoke("diff.open", { project: c.projectId, worktree: c.path })) }));
    if (items.length > 0)
        items.push("separator");
    const place = threadPlace(t);
    if (place)
        items.push({ kind: "open-in", target: place.kind === "checkout" ? checkoutOpenIn(place.path) : workspaceOpenIn(ws.id, terminal) });
    items.push({ label: "Copy path", disabled: !t.worktreePath, onSelect: () => void copyWithToast(t.worktreePath, "Path") });
    return items;
}
function ThreadRow({ t, ws, members, byPath, projects, terminal, runsIn }) {
    const changes = threadChangesCell(memberCheckouts(t, members, byPath).flatMap((c) => c.status ?? []));
    const quiet = changes === "" || changes === "clean";
    return (_jsx(NavRow, { navKey: threadKey(ws.id, t.id), activateOnClick: true, className: "thread-row h-9 rounded-md", children: _jsxs("span", { className: "grid h-full items-center gap-3 px-2 text-body", style: { gridTemplateColumns: runsIn ? TEMPLATE : TEMPLATE_NARROW }, children: [_jsxs("span", { className: "flex min-w-0 items-center gap-2", children: [_jsx(StatusDot, { live: isWorking(t) }), _jsx("span", { className: "min-w-0 truncate text-code", children: t.branch || "—" })] }), _jsx("span", { className: "min-w-0 truncate text-body-sm text-cf-text-secondary", children: t.name }), runsIn && _jsx(RunsIn, { t: t, projects: projects }), _jsx("span", { className: cn("truncate text-body-sm", quiet ? "text-cf-text-muted" : "text-cf-text-secondary"), children: changes || "—" }), _jsxs("span", { className: "row-actions flex items-center justify-end gap-1", children: [_jsx(RowAction, { label: "Open thread", onClick: () => openThread(t.id), children: _jsx(ChevronRight, {}) }), _jsx(Overflow, { label: "More actions", entries: threadMenu(t, ws, members, byPath, projects, terminal) })] })] }) }));
}
/** The Threads table: Branch | Thread | Runs in | Changes | hover Open thread and a menu. Archived ones are counted, not listed. */
function Threads({ ws, members, ids, caption, threads, projects, terminal }) {
    const [ref, width] = useWidth();
    const runsIn = width >= RUNS_IN_BELOW;
    const worktrees = useWorktrees();
    const byPath = useMemo(() => new Map((worktrees ?? []).map((w) => [w.path, w])), [worktrees]);
    const cursor = useCursorKey();
    const byKey = useMemo(() => new Map(ids.map((id) => [threadKey(ws.id, id), id])), [ids, ws.id]);
    const keys = useMemo(() => [...byKey.keys()], [byKey]);
    return (_jsxs("div", { children: [_jsx(SectionHeader, { label: "Threads", detail: caption }), ids.length === 0 ? (_jsx("p", { className: "rounded-lg border bg-cf-surface px-3.5 py-3 text-body-sm text-cf-text-muted", children: "No thread is working in this workspace. New thread starts one with every project checked out on one branch." })) : (_jsxs("div", { ref: ref, className: "rounded-lg border", children: [_jsxs("div", { className: "grid gap-3 border-b px-2 py-1 text-overline", style: { gridTemplateColumns: runsIn ? TEMPLATE : TEMPLATE_NARROW }, children: [_jsx("span", { className: "truncate", children: "Branch" }), _jsx("span", { className: "truncate", children: "Thread" }), runsIn && _jsx("span", { className: "truncate", children: "Runs in" }), _jsx("span", { className: "truncate", children: "Changes" }), _jsx("span", { "aria-hidden": true })] }), _jsx("div", { className: "p-0.5", children: _jsx(VirtualList, { label: "Threads", items: keys, estimateSize: 36, ...(cursor !== null && byKey.has(cursor) ? { activeItem: cursor } : {}), getText: (key) => {
                                const t = threads.get(byKey.get(key) ?? "");
                                return t ? [t.branch, t.name].join(" ") : "";
                            }, renderItem: (key) => {
                                const t = threads.get(byKey.get(key) ?? "");
                                return t && _jsx(ThreadRow, { t: t, ws: ws, members: members, byPath: byPath, projects: projects, terminal: terminal, runsIn: runsIn });
                            } }) })] }))] }));
}
/** Per workspace, the thread the last Edit instructions press sent to or started. */
const lastEdit = new Map();
const live = (t) => t.status === "busy" || t.state === "starting";
/**
 * Edit instructions: steers the user's thread already in the workspace's folder and shows it, else
 * starts one there (in the members' own checkouts: it edits instructions, not code) with the file as
 * context. While the thread the last press reached is still live, a press only shows it.
 */
async function editInstructions(ws, threads) {
    const target = instructionsThread(threads, ws);
    const last = lastEdit.get(ws.id) ?? "";
    const lastThread = last ? threads.find((t) => t.id === last) : undefined;
    if (target === null && last && (!lastThread || live(lastThread)))
        return void run(view.invoke("thread.open", { thread: last, focus: true }));
    if (target !== null && target.id === last && live(target))
        return void run(view.invoke("thread.open", { thread: last, focus: true }));
    const prompt = instructionsPrompt(ws);
    if (target !== null) {
        if ((await run(view.invoke("thread.send", { thread: target.id, text: prompt }))) === null)
            return;
        lastEdit.set(ws.id, target.id);
        void run(view.invoke("thread.open", { thread: target.id, focus: true }));
        return;
    }
    const made = await run(view.invoke("thread.new", { workspace: ws.id, project: WORKSPACE_PRIMARY, newWorktree: false, prompt }));
    if (made)
        lastEdit.set(ws.id, made.thread.id);
}
/** Instructions and skills: what every thread in the workspace gets, in Details' grammar. */
function Contents({ ws, threads, terminal, compact }) {
    const [busy, setBusy] = useState(false);
    // Until thread.list has answered, the thread already in the folder is unknown: a press then
    // would start a second one beside it, so the button waits.
    const reach = threads ? instructionsThread(threads, ws) : null;
    const reachText = !threads ? "Waiting for the list of threads" : reach ? `Sends to ${reach.name}` : "Starts a thread";
    const file = ws.instructions;
    const dir = workspaceFolder(ws);
    return (_jsxs("div", { children: [_jsx(SectionHeader, { label: "Instructions and skills", detail: "added to every thread in this workspace" }), _jsxs("div", { className: "rounded-lg border bg-cf-surface", children: [_jsx(DetailRow, { icon: _jsx(FileText, { "aria-hidden": true }), label: instructionsName(file) || "CLAUDE.md", value: file ? tildify(file) : "None yet", ...(file ? { full: file } : {}), right: _jsxs(_Fragment, { children: [file && _jsx(DetailButton, { onClick: () => void run(view.invoke("file.open", { path: file })), children: "View" }), _jsx(Tip, { label: reachText, children: _jsx("span", { className: "inline-flex", children: _jsx(DetailButton, { busy: busy || !threads, onClick: () => {
                                                if (!threads)
                                                    return;
                                                setBusy(true);
                                                void editInstructions(ws, threads).finally(() => setBusy(false));
                                            }, children: busy ? (reach ? "Sending…" : "Starting…") : file ? "Edit instructions" : "Write instructions" }) }) })] }) }), _jsx(DetailRow, { icon: _jsx(Sparkles, { "aria-hidden": true }), label: "Skills", value: ws.skills.length === 0 ? "None yet" : ws.skills.join(", "), right: _jsx(DetailButton, { onClick: () => void run(view.invoke("settings.open", { page: "skills" })), children: "Browse marketplace" }) }), _jsx(DetailRow, { icon: _jsx(Folder, { "aria-hidden": true }), label: "Folder", value: tildify(dir), full: dir, detail: ws.rootPath ? "its root" : "kept by the app", right: _jsxs(_Fragment, { children: [dir && _jsx(CopyPath, { path: dir }), _jsx(OpenInSplit, { target: workspaceOpenIn(ws.id, terminal), compact: compact })] }) })] })] }));
}
/**
 * A workspace's page: the header (crumb, picker or the name editor), its title block ("N projects ·
 * contents" and its ⋯), Projects, Threads, and Instructions and skills. ↑/↓ walk the member rows
 * (which open nothing) and the thread rows (Enter opens the thread).
 */
export function WorkspacePage({ id }) {
    const go = useGo();
    const workspaces = useWorkspaces();
    const projects = useProjects();
    const ws = workspaces.byId.get(id);
    const threadList = useThreadList();
    const all = useMemo(() => threadList ?? [], [threadList]);
    const byId = useMemo(() => new Map(all.map((t) => [t.id, t])), [all]);
    useGoneToIndex(workspaces.list !== undefined, ws !== undefined);
    const key = workspaceKey(id);
    const renaming = useRenaming(key);
    useEffect(() => () => endRename(key), [key]);
    const members = useMemo(() => (ws ? byName(ws.projectIds, projects.byId) : []), [ws, projects.byId]);
    const listed = useMemo(() => workspaceThreads(all, id), [all, id]);
    const navItems = useMemo(() => [
        ...members.map((p) => ({ key: memberKey(id, p) })),
        ...listed.ids.map((t) => ({ key: threadKey(id, t), activate: () => openThread(t) })),
    ], [id, members, listed.ids]);
    const nav = useNav(navItems);
    const root = useRef(null);
    const [content, width] = useWidth();
    const compact = width < COMPACT_BELOW;
    useTakesFocus(root);
    const terminal = ws ? workspaceHasTerminal(ws, projects.byId) : false;
    const name = ws?.name ?? id;
    const header = renaming && ws ? (_jsxs(_Fragment, { children: [_jsx(Crumb, {}), _jsxs("span", { className: "flex min-w-0 shrink-0 items-center gap-2 px-1", children: [_jsx(WorkspaceIcon, {}), _jsx(NameEditor, { name: ws.name, label: "Workspace name", validate: (v) => workspaceNameError(v, (workspaces.list ?? []).filter((o) => o.id !== id).map((o) => o.name)), onRename: (v) => void run(view.invoke("workspace.rename", { workspace: id, name: v.trim() })), onDone: () => endRename(key) })] })] })) : (_jsxs(_Fragment, { children: [_jsx(Crumb, {}), _jsx(PagePicker, { icon: _jsx(WorkspaceIcon, {}), name: name, workspace: id })] }));
    return (_jsx(Page, { pageKey: `workspace:${id}`, label: name, header: header, contentRef: content, children: _jsx(NavProvider, { value: nav.ctx, children: _jsx("div", { ref: root, tabIndex: 0, role: "listbox", "aria-label": `${name} workspace`, "aria-activedescendant": nav.activeDescendant, className: "column flex flex-col gap-6", "data-focus-root": true, onKeyDown: nav.onKeyDown, children: ws && (_jsxs(_Fragment, { children: [_jsx(TitleBlock, { icon: _jsx(WorkspaceIcon, {}), name: ws.name, meta: _jsxs(_Fragment, { children: [_jsxs("span", { className: "shrink-0", children: [members.length, " ", members.length === 1 ? "project" : "projects"] }), workspaceContents(ws) && (_jsxs(_Fragment, { children: [_jsx(MetaDot, {}), _jsx("span", { className: "min-w-0 truncate", children: workspaceContents(ws) })] }))] }), right: _jsx(Overflow, { label: "More workspace actions", size: "md", entries: workspaceMenu(id, terminal, go) }) }), _jsx(Members, { ws: ws, members: members, projects: projects }), _jsx(Threads, { ws: ws, members: members, ids: listed.ids, caption: listed.caption, threads: byId, projects: projects.byId, terminal: terminal }), _jsx(Contents, { ws: ws, threads: threadList, terminal: terminal, compact: compact })] })) }) }) }));
}
