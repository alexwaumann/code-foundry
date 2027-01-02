import { useMemo, type ReactNode } from "react";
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
export function PagePicker({ icon, name, project = "", workspace = "" }: { icon: ReactNode; name: string; project?: string; workspace?: string }) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button type="button" className="page-picker flex min-w-0 shrink-0 items-center gap-2 rounded-md" aria-label={`${name}: switch project or workspace`}>
          {icon}
          <span className="min-w-0 truncate text-heading">{name}</span>
          <ChevronDown className="size-4 shrink-0 text-cf-text-muted" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="picker-menu"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          document.querySelector<HTMLElement>("[data-focus-root]")?.focus({ preventScroll: true });
        }}
      >
        <PickerItems project={project} workspace={workspace} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function PickerItems({ project, workspace }: { project: string; workspace: string }) {
  const go = useGo();
  const place = usePlace();
  const order = useOrder();
  const projects = useProjects().byId;
  const workspaces = useWorkspaces().byId;
  return (
    <>
      {order.projects.map((id) => {
        const p = projects.get(id);
        return (
          <DropdownMenuItem key={id} className={cn(id === project && "bg-cf-control-active")} onSelect={() => { if (id !== project) go({ project: id }); }}>
            {p && <KindIcon kind={projectKind(p).kind} />}
            <span className="min-w-0 truncate">{p?.name ?? id}</span>
            <AgeText at={order.pLast.get(id) ?? null} className="ml-auto pl-4" />
          </DropdownMenuItem>
        );
      })}
      {order.workspaces.length > 0 && <DropdownMenuSeparator />}
      {order.workspaces.map((id) => (
        <DropdownMenuItem key={id} className={cn(id === workspace && "bg-cf-control-active")} onSelect={() => { if (id !== workspace) go({ workspace: id }); }}>
          <WorkspaceIcon />
          <span className="min-w-0 truncate">{workspaces.get(id)?.name ?? id}</span>
          <AgeText at={order.wLast.get(id) ?? null} className="ml-auto pl-4" />
        </DropdownMenuItem>
      ))}
      <DropdownMenuSeparator />
      <DropdownMenuItem className="text-cf-text-muted" onSelect={() => void addProject(place)}>Add project</DropdownMenuItem>
    </>
  );
}

/**
 * project.add with ask: the app's Add Project dialog (on a tab, with `from`); the project it added
 * shows its page. `place` moves this page's own tab (usePlace): the dialog can be open long past a
 * click, and the user can go to another space meanwhile.
 */
export async function addProject(place: (to: { project?: string; workspace?: string }) => void, from?: "folder" | "github" | "new"): Promise<void> {
  const added = await runAsked(view.invoke("project.add", from ? { from } : {}, { ask: true }));
  if (added?.id) place({ project: added.id });
  else if (added?.workspace?.id) place({ workspace: added.workspace.id });
}
