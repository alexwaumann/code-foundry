import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useMemo } from "react";
import { Button, Tip, cn } from "@cf/ui";
import { VirtualList, view } from "@cf/view";
import { ArrowDown, ArrowUp, Broom, Bug, Check, FileDiff, FlaskConical, FolderRoot, Hammer, Layers, ListChecks, Play, Split, Trash2, Wrench } from "@cf/icons";
import { copyWithToast, newTerminalIn, newThreadIn, openThread, removeWorktree, run, runAsked, showChanges, cleanup } from "./actions.js";
import { ChecksBadge, Pill, PrStateIcon, RowAction, SectionHeader, StatusDot, useNow } from "./bits.js";
import { useBranchPr } from "./data.js";
import { checkoutOpenIn } from "./entries.js";
import { GearItem, SubSeparator } from "./gear.js";
import { MenuItem, RowMenu } from "./menus.js";
import { BADGE_WORD, badge, changesCell, checkoutColumns, checkoutThreads, hasChanges, holdsWork, lastArchivedOn, leftoverReason, onCheckout, removeCleanLabel, syncState, terminalHolds, threadsCell, tildify, } from "./model.js";
import { NavRow, useCursorKey, useNavCursor } from "./nav.js";
import { useWidth } from "./page.js";
/** A checkout's or a leftover's row key on its project's page. */
export const worktreeKey = (path) => `pw:${path}`;
export const ACTION_ICON = { play: Play, test: FlaskConical, lint: ListChecks, configure: Wrench, build: Hammer, debug: Bug };
function tableColumns(c) {
    return [
        { label: "Branch", track: "minmax(0,1fr)" },
        c.threads && { label: "Threads", track: "9.5rem" },
        c.changes && { label: "Changes", track: "6.5rem" },
        c.sync && { label: "Sync", track: "7rem" },
        c.pr && { label: "Pull request", track: "7.5rem" },
    ].filter((x) => x !== false);
}
/** Open pull requests read green, drafts neutral, merged blue, closed red. */
function prTone(state, draft) {
    if (state === "merged")
        return "info";
    if (state === "closed")
        return "error";
    return draft ? "neutral" : "success";
}
function PrCell({ pr }) {
    if (!pr)
        return _jsx("span", { className: "text-body-sm text-cf-text-muted", children: "\u2014" });
    return (_jsx(Tip, { label: `#${String(pr.number)} ${pr.title}`, children: _jsx("button", { type: "button", tabIndex: -1, className: "flex w-fit", onClick: () => void run(view.invoke("pr.open", { repo: pr.repo, number: pr.number })), children: _jsxs(Pill, { tone: prTone(pr.state, pr.draft), className: "pr-pill", children: [_jsx(PrStateIcon, { state: pr.state, draft: pr.draft }), "#", pr.number, pr.state === "open" && pr.checks && _jsx(ChecksBadge, { checks: pr.checks, compact: true })] }) }) }));
}
const SYNC_LOOK = {
    none: { tone: "text-cf-text-muted", Icon: null },
    even: { tone: "text-cf-success-text", Icon: Check },
    ahead: { tone: "text-cf-info-text", Icon: ArrowUp },
    behind: { tone: "text-cf-warning-text", Icon: ArrowDown },
    diverged: { tone: "text-cf-warning-text", Icon: Split },
};
function SyncCell({ w }) {
    if (!w.status)
        return _jsx("span", {});
    const sync = syncState(w.status);
    const { tone, Icon } = SYNC_LOOK[sync.kind];
    return (_jsxs("span", { className: cn("flex min-w-0 items-center gap-1 text-body-sm", tone), children: [Icon && _jsx(Icon, { className: "size-3.5 shrink-0", "aria-hidden": true }), _jsx("span", { className: "truncate", children: sync.text })] }));
}
const SIGNAL = "size-3.5 shrink-0 text-cf-text-muted";
function MainSignal({ path }) {
    return (_jsx(Tip, { className: "tip-wide", label: _jsxs(_Fragment, { children: [_jsx("span", { className: "font-medium", children: "Main checkout" }), _jsxs("span", { className: "text-cf-text-muted", children: [" \u00B7 the project folder, ", tildify(path)] })] }), children: _jsx(FolderRoot, { className: SIGNAL, "aria-label": "Main checkout" }) }));
}
/** A workspace checkout's signal; its card names the workspace, its projects and the threads on the checkout from it. */
function WorkspaceSignal({ ws, path, projects, threads }) {
    if (!ws)
        return null;
    const members = ws.projectIds.map((p) => projects.get(p)?.name ?? p);
    const on = threads.filter((t) => t.archivedAt === null && t.workspaceId === ws.id && onCheckout(t, path)).map((t) => t.name);
    return (_jsx(Tip, { className: "tip-card", label: _jsxs("span", { className: "flex flex-col gap-0.5", children: [_jsxs("span", { className: "flex items-center gap-1.5 font-medium", children: [_jsx(Layers, { className: "size-3.5 shrink-0", "aria-hidden": true }), _jsx("span", { className: "min-w-0 truncate", children: ws.name })] }), _jsxs("span", { className: "text-cf-text-muted", children: ["Workspace \u00B7 ", members.join(", ")] }), on.length > 0 && _jsxs("span", { className: "text-cf-text-muted", children: [on.length === 1 ? "1 thread" : `${String(on.length)} threads`, " \u00B7 ", on.join(", ")] })] }), children: _jsx(Layers, { className: SIGNAL, "aria-label": `Workspace ${ws.name}` }) }));
}
function ThreadsSub({ threads }) {
    return threads.map((t) => {
        const b = badge(t);
        return (_jsxs(MenuItem, { onSelect: () => openThread(t.id), children: [_jsx(StatusDot, { live: b === "busy" }), _jsx("span", { className: "min-w-0 truncate", children: t.name }), _jsx("span", { className: cn("ml-auto shrink-0 pl-4 text-caption text-cf-text-muted", b === "attention" && "text-cf-warning-text", b === "error" && "text-cf-error-text"), children: BADGE_WORD[b] })] }, t.id));
    });
}
/** Run action ›: each action runs in the checkout, its gear opens its editor; then Add action. */
function ActionsSub({ actions, project, path }) {
    return (_jsxs(_Fragment, { children: [actions.map((a) => {
                const Icon = ACTION_ICON[a.icon] ?? Play;
                return _jsx(GearItem, { label: a.name, icon: _jsx(Icon, { "aria-hidden": true }), onRun: () => void run(view.invoke("action.run", { action: a.id, worktree: path })), onGear: () => void runAsked(view.invoke("action.edit", { action: a.id }, { ask: true })) }, a.id);
            }), _jsx(SubSeparator, {}), _jsx(MenuItem, { onSelect: () => void runAsked(view.invoke("action.add", { project }, { ask: true })), children: "Add action" })] }));
}
/** A checkout's menu: its threads, new thread and terminal here, what to look at, where it is, its actions, remove. */
function checkoutMenu(p, w, threads, pr, actions) {
    const path = w.path;
    const open = threads.filter((t) => t.archivedAt === null && onCheckout(t, path));
    const items = [];
    const only = open.length === 1 ? open[0] : undefined;
    if (only)
        items.push({ label: `Open “${only.name}”`, onSelect: () => openThread(only.id) });
    else if (open.length > 1)
        items.push({ kind: "sub", label: "Open thread", children: _jsx(ThreadsSub, { threads: open }) });
    items.push({ label: "New thread here", onSelect: () => newThreadIn(p.id, path) }, { label: "New terminal here", onSelect: () => newTerminalIn(path) });
    const look = [];
    if (w.status && hasChanges(w.status))
        look.push({ label: "Show changes", onSelect: () => showChanges(p.id, path) });
    if (pr)
        look.push({ label: `Open pull request #${String(pr.number)}`, onSelect: () => void run(view.invoke("pr.open", { repo: pr.repo, number: pr.number })) });
    if (look.length > 0)
        items.push("separator", ...look);
    items.push("separator", { kind: "open-in", target: checkoutOpenIn(path) }, { label: "Copy path", onSelect: () => void copyWithToast(path, "Path") });
    if (w.branch)
        items.push({ label: "Copy branch name", onSelect: () => void copyWithToast(w.branch, "Branch name") });
    if (actions.length > 0)
        items.push({ kind: "sub", label: "Run action", children: _jsx(ActionsSub, { actions: actions, project: p.id, path: path }) });
    if (!w.isMain)
        items.push("separator", { label: "Remove worktree", destructive: true, onSelect: () => removeWorktree(path) });
    return items;
}
function CheckoutRow({ p, w, threads, workspaces, projects, actions, columns, template }) {
    const setCursor = useNavCursor();
    const key = worktreeKey(w.path);
    const t = checkoutThreads(threads, w.path);
    // The default branch has none of its own; off GitHub there are none.
    const pr = useBranchPr(columns.pr && w.branch !== p.defaultBranch ? p.repo : "", w.branch);
    return (_jsx(RowMenu, { onOpen: () => setCursor(key), entries: () => checkoutMenu(p, w, threads, pr, actions), children: _jsx(NavRow, { navKey: key, passive: true, className: "h-9 rounded-md", children: _jsxs("span", { className: "grid h-full items-center gap-3 px-2 text-body", style: { gridTemplateColumns: template }, children: [_jsxs("span", { className: "flex min-w-0 items-center gap-2", children: [_jsx(StatusDot, { live: t.working > 0 }), _jsx("span", { className: "min-w-0 truncate text-code", children: w.branch || w.path.slice(w.path.lastIndexOf("/") + 1) }), w.isMain && _jsx(MainSignal, { path: w.path }), t.workspaceId && _jsx(WorkspaceSignal, { ws: workspaces.get(t.workspaceId), path: w.path, projects: projects, threads: threads })] }), columns.threads && _jsx("span", { className: "truncate text-body-sm text-cf-text-secondary", children: threadsCell(t.working, t.idle) }), columns.changes && _jsx("span", { className: "truncate text-body-sm text-cf-text-secondary", children: w.status ? changesCell(w.status) : "" }), columns.sync && _jsx(SyncCell, { w: w }), columns.pr && _jsx("span", { className: "flex min-w-0 items-center", children: _jsx(PrCell, { pr: pr }) })] }) }) }));
}
/**
 * Main and the checkouts a thread is on: Branch | Threads | Changes | Sync | Pull request, the
 * columns dropping by the table's own width. A row has no click: its right-click menu holds what it
 * does.
 */
export function CheckoutsTable(props) {
    const [ref, width] = useWidth();
    const columns = checkoutColumns(width, { remote: props.p.remotes.length > 0, github: props.p.repo !== "" });
    const cols = tableColumns(columns);
    const template = cols.map((c) => c.track).join(" ");
    const cursor = useCursorKey();
    const byKey = useMemo(() => new Map(props.rows.map((w) => [worktreeKey(w.path), w])), [props.rows]);
    const keys = useMemo(() => [...byKey.keys()], [byKey]);
    return (_jsxs("div", { ref: ref, className: "rounded-lg border", children: [_jsx("div", { className: "grid gap-3 border-b px-2 py-1 text-overline", style: { gridTemplateColumns: template }, children: cols.map((c) => _jsx("span", { className: "truncate", children: c.label }, c.label)) }), _jsx("div", { className: "p-0.5", children: _jsx(VirtualList, { label: "Checkouts", items: keys, estimateSize: 36, ...(cursor !== null && byKey.has(cursor) ? { activeItem: cursor } : {}), getText: (key) => {
                        const w = byKey.get(key);
                        if (!w)
                            return "";
                        const t = checkoutThreads(props.threads, w.path);
                        return [w.branch || w.path, threadsCell(t.working, t.idle), w.status ? changesCell(w.status) : "", w.status ? syncState(w.status).text : ""].join(" ");
                    }, renderItem: (key) => {
                        const w = byKey.get(key);
                        return w && _jsx(CheckoutRow, { ...props, w: w, columns: columns, template: template });
                    } }) })] }));
}
/**
 * The leftovers' one set of columns, shared by the header and every row (each a subgrid of it):
 * Branch as wide as the longest branch, Why it stayed the rest, the two 24px icon slots. The floors
 * give way as a share of the table below about 23rem, so the narrowest pane never overflows.
 */
const LEFTOVER_TEMPLATE = "minmax(min(6rem,25%),max-content) minmax(min(10rem,35%),1fr) 3.25rem";
function leftoverMenu(p, w, archived) {
    const path = w.path;
    const items = [];
    // Opened, not unarchived: a global page may not archive or unarchive a thread (thread.archive
    // needs the thread's own tab). The thread's tab offers Unarchive.
    if (archived)
        items.push({ label: `Open “${archived.name}”`, onSelect: () => openThread(archived.id) });
    items.push({ label: "New thread here", onSelect: () => newThreadIn(p.id, path) }, { label: "New terminal here", onSelect: () => newTerminalIn(path) });
    if (holdsWork(w))
        items.push("separator", { label: "Show changes", onSelect: () => showChanges(p.id, path) });
    items.push("separator", { kind: "open-in", target: checkoutOpenIn(path) }, { label: "Copy path", onSelect: () => void copyWithToast(path, "Path") });
    if (w.branch)
        items.push({ label: "Copy branch name", onSelect: () => void copyWithToast(w.branch, "Branch name") });
    items.push("separator", { label: "Remove worktree", destructive: true, onSelect: () => removeWorktree(path) });
    return items;
}
function LeftoverRow({ p, w, threads, terminals }) {
    const setCursor = useNavCursor();
    const now = useNow(60_000);
    const key = worktreeKey(w.path);
    const work = holdsWork(w);
    const archived = lastArchivedOn(threads, w.path);
    const reason = leftoverReason(w, { defaultBranch: p.defaultBranch, archivedAt: archived?.archivedAt ?? null, terminal: terminalHolds(terminals, w.path), now });
    return (_jsx(RowMenu, { onOpen: () => setCursor(key), entries: () => leftoverMenu(p, w, archived), className: "subgrid", children: _jsx(NavRow, { navKey: key, passive: true, className: "subgrid h-9 rounded-md", children: _jsxs("span", { className: "subgrid h-full items-center px-2 text-body", children: [_jsxs("span", { className: "flex min-w-0 items-center gap-2", children: [_jsx("span", { className: cn("size-1.5 shrink-0 rounded-full", work ? "bg-cf-warning" : "bg-cf-border-strong"), "aria-hidden": true }), _jsx("span", { className: "min-w-0 truncate text-code", children: w.branch || w.path.slice(w.path.lastIndexOf("/") + 1) })] }), _jsx(Tip, { label: reason, whenTruncated: true, align: "start", children: _jsx("span", { className: "min-w-0 truncate text-body-sm text-cf-text-secondary", children: reason }) }), _jsxs("span", { className: "flex items-center justify-end gap-1", children: [work ? _jsx(RowAction, { label: "Show diff", onClick: () => showChanges(p.id, w.path), children: _jsx(FileDiff, {}) }) : _jsx("span", { className: "size-6 shrink-0", "aria-hidden": true }), _jsx(RowAction, { label: "Remove worktree", destructive: true, onClick: () => removeWorktree(w.path), children: _jsx(Trash2, {}) })] })] }) }) }));
}
/** "Worktrees without threads": every other worktree, why it stayed, Show diff and Remove; the clean ones at once. */
export function Leftovers({ p, rows, clean, threads, terminals }) {
    return (_jsxs("div", { children: [_jsx(SectionHeader, { label: "Worktrees without threads", count: rows.length, right: clean > 0 ? _jsxs(Button, { type: "button", variant: "ghost", size: "sm", className: "h-6 text-cf-text-secondary", onClick: () => void cleanup(p.id, true), children: [_jsx(Broom, {}), removeCleanLabel(clean)] }) : undefined }), rows.length === 0 ? (_jsx("p", { className: "rounded-lg border px-3 py-2 text-body-sm text-cf-text-muted", children: "Nothing kept. Every worktree here has a thread." })) : (_jsxs("div", { className: "grid gap-x-3 rounded-lg border", style: { gridTemplateColumns: LEFTOVER_TEMPLATE }, children: [_jsxs("div", { className: "subgrid border-b px-2 py-1 text-overline", children: [_jsx("span", { className: "truncate", children: "Branch" }), _jsx("span", { className: "truncate", children: "Why it stayed" }), _jsx("span", { "aria-hidden": true })] }), _jsx("div", { className: "subgrid p-0.5", children: rows.map((w) => _jsx(LeftoverRow, { p: p, w: w, threads: threads, terminals: terminals }, w.path)) })] }))] }));
}
