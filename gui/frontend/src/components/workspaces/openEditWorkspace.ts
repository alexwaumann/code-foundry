/**
 * The Edit Workspace dialog as a call opens it (components/workspaces/EditWorkspaceDialog.tsx):
 * workspace.edit's presenter (the palette, for the workspace picked there) and a caller's
 * workspace.edit with ask.
 */
import { defineDialog } from "@/lib/openDialog";
import { WORKSPACE_PRIMARY } from "@/lib/projectSet";
import { noEdits, type WorkspaceEdits } from "@/lib/workspaceEdit";
import { openAskedDialog, showAsked } from "@/stores/askedOpenDialog";
import { useProjectsStore } from "@/stores/projects";
import { useWorkspacesStore } from "@/stores/workspaces";
import { EditWorkspaceDialog } from "./EditWorkspaceDialog";

export const EditWorkspace = defineDialog(EditWorkspaceDialog);

/** The ids of the projects that refs (ids, names or paths, one per line or comma-separated, as a repeated arg comes) name. */
function projectIds(refs: string | undefined): string[] {
  const projects = useProjectsStore.getState();
  return (refs ?? "")
    .split(/[,\n]/)
    .map((r) => r.trim().toLowerCase())
    .filter(Boolean)
    .flatMap((r) => projects.order.filter((id) => id.toLowerCase() === r || projects.byId[id]?.name.toLowerCase() === r || projects.byId[id]?.path.toLowerCase() === r));
}

/** What a call of workspace.edit gave (its ShowView's params), as edits that the dialog starts with. */
export function givenEdits(params: Readonly<Record<string, string>> | undefined): WorkspaceEdits {
  // A project named "workspace" wins over the keyword, as the daemon has it.
  const primary = params?.primary?.trim();
  const start = primary ? (projectIds(primary)[0] ?? (primary.toLowerCase() === WORKSPACE_PRIMARY ? WORKSPACE_PRIMARY : null)) : null;
  return { name: params?.name ?? null, added: projectIds(params?.["add-project"]), removed: projectIds(params?.["remove-project"]), start };
}

/** Opens the dialog for the workspace, after a palette or menu that asked has closed; false for one the window does not have. */
export function openEditWorkspaceDialog(workspaceId: string): boolean {
  if (!useWorkspacesStore.getState().byId[workspaceId]) return false;
  queueMicrotask(() => {
    void showAsked(EditWorkspace, { workspaceId, given: noEdits, asked: null }, null);
  });
  return true;
}

/** workspace.edit with ask (its ShowView): the dialog for its workspace, with what the call gave. */
export function presentAskedEditWorkspace(params: Readonly<Record<string, string>> | undefined): void {
  openAskedDialog(params, EditWorkspace, (asked) => ({ workspaceId: params?.workspace ?? "", given: givenEdits(params), asked }));
}
