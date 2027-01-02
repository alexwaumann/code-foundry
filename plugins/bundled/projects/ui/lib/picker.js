import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useMemo } from "react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, cn } from "@cf/ui";
import { ChevronDown } from "@cf/icons";
import { runAsked } from "./actions.js";
import { AgeText, KindIcon, WorkspaceIcon } from "./bits.js";
import { useProjects, useThreadList, useWorkspaces } from "./data.js";
import { projectActivity, projectKind, sortByActivity, workspaceActivity } from "./model.js";
import { useGo, usePlace } from "./page.js";
import { view } from "@cf/view";
/** Projects and workspaces by last activity, as the index orders them, with that time. */
export function useOrder() {
    const projects = useProjects();
    const workspaces = useWorkspaces();
    const threads = useThreadList();
    return useMemo(() => {
        const t = threads ?? [];
        const pLast = new Map((projects.list ?? []).map((p) => [p.id, projectActivity(t, p.id).last]));
        const wLast = new Map((workspaces.list ?? []).map((w) => [w.id, workspaceActivity(t, w.id).last]));
        return {
            projects: sortByActivity([...pLast.keys()], (id) => pLast.get(id) ?? null, (id) => projects.byId.get(id)?.name ?? id),
            workspaces: sortByActivity([...wLast.keys()], (id) => wLast.get(id) ?? null, (id) => workspaces.byId.get(id)?.name ?? id),
            pLast,
            wLast,
        };
    }, [projects, workspaces, threads]);
}
/** The page's name with a chevron: every project, then every workspace, then Add project; a pick shows its page. */
export function PagePicker({ icon, name, project = "", workspace = "" }) {
    return (_jsxs(DropdownMenu, { modal: false, children: [_jsx(DropdownMenuTrigger, { asChild: true, children: _jsxs("button", { type: "button", className: "page-picker flex min-w-0 shrink-0 items-center gap-2 rounded-md", "aria-label": `${name}: switch project or workspace`, children: [icon, _jsx("span", { className: "min-w-0 truncate text-heading", children: name }), _jsx(ChevronDown, { className: "size-4 shrink-0 text-cf-text-muted", "aria-hidden": true })] }) }), _jsx(DropdownMenuContent, { align: "start", className: "picker-menu", onCloseAutoFocus: (e) => {
                    e.preventDefault();
                    document.querySelector("[data-focus-root]")?.focus({ preventScroll: true });
                }, children: _jsx(PickerItems, { project: project, workspace: workspace }) })] }));
}
function PickerItems({ project, workspace }) {
    const go = useGo();
    const place = usePlace();
    const order = useOrder();
    const projects = useProjects().byId;
    const workspaces = useWorkspaces().byId;
    return (_jsxs(_Fragment, { children: [order.projects.map((id) => {
                const p = projects.get(id);
                return (_jsxs(DropdownMenuItem, { className: cn(id === project && "bg-cf-control-active"), onSelect: () => { if (id !== project)
                        go({ project: id }); }, children: [p && _jsx(KindIcon, { kind: projectKind(p).kind }), _jsx("span", { className: "min-w-0 truncate", children: p?.name ?? id }), _jsx(AgeText, { at: order.pLast.get(id) ?? null, className: "ml-auto pl-4" })] }, id));
            }), order.workspaces.length > 0 && _jsx(DropdownMenuSeparator, {}), order.workspaces.map((id) => (_jsxs(DropdownMenuItem, { className: cn(id === workspace && "bg-cf-control-active"), onSelect: () => { if (id !== workspace)
                    go({ workspace: id }); }, children: [_jsx(WorkspaceIcon, {}), _jsx("span", { className: "min-w-0 truncate", children: workspaces.get(id)?.name ?? id }), _jsx(AgeText, { at: order.wLast.get(id) ?? null, className: "ml-auto pl-4" })] }, id))), _jsx(DropdownMenuSeparator, {}), _jsx(DropdownMenuItem, { className: "text-cf-text-muted", onSelect: () => void addProject(place), children: "Add project" })] }));
}
/**
 * project.add with ask: the app's Add Project dialog (on a tab, with `from`); the project it added
 * shows its page. `place` moves this page's own tab (usePlace): the dialog can be open long past a
 * click, and the user can go to another space meanwhile.
 */
export async function addProject(place, from) {
    const added = await runAsked(view.invoke("project.add", from ? { from } : {}, { ask: true }));
    if (added?.id)
        place({ project: added.id });
    else if (added?.workspace?.id)
        place({ workspace: added.workspace.id });
}
