/**
 * The New Workspace dialog as a call opens it (components/workspaces/NewWorkspaceDialog.tsx):
 * workspace.new's presenter (the Projects page's Add workspace, the palette, a key), a caller's
 * workspace.new with ask, and Save as workspace from a thread.
 */
import { defineDialog } from "@/lib/openDialog";
import { openAskedDialog, showAsked, type AskedAnswer } from "@/stores/askedOpenDialog";
import { useProjectsStore } from "@/stores/projects";
import { NewWorkspaceDialog, type NewWorkspaceProps } from "./NewWorkspaceDialog";

export const NewWorkspace = defineDialog(NewWorkspaceDialog);

/** What a call of workspace.new with ask gave, which the dialog starts with. */
export interface GivenWorkspace {
  name?: string;
  /** workspace.new's projects: ids, names or paths, comma-separated. */
  projects?: string;
}

function workspaceProps(given: GivenWorkspace, asked: AskedAnswer | null, threadId: string): NewWorkspaceProps {
  const projects = useProjectsStore.getState();
  const projectIds = (given.projects ?? "")
    .split(",")
    .map((r) => r.trim().toLowerCase())
    .filter(Boolean)
    .flatMap((r) => projects.order.filter((id) => id.toLowerCase() === r || projects.byId[id]?.name.toLowerCase() === r || projects.byId[id]?.path.toLowerCase() === r));
  return { name: given.name ?? "", projectIds, threadId, asked };
}

/**
 * Opens the dialog, after a palette or menu that asked has closed and handed back the focus. With
 * a thread, it saves that thread's projects (Save as workspace).
 */
export function openNewWorkspaceDialog(given: GivenWorkspace = {}, threadId = ""): boolean {
  queueMicrotask(() => {
    void showAsked(NewWorkspace, workspaceProps(given, null, threadId), null);
  });
  return true;
}

/** workspace.new with ask (its ShowView): the dialog, with what the call gave. */
export function presentAskedNewWorkspace(params: Readonly<Record<string, string>> | undefined): void {
  openAskedDialog(params, NewWorkspace, (asked) => workspaceProps({ name: params?.name, projects: params?.projects }, asked, ""));
}
