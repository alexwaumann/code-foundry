/**
 * The Add Project dialog as a call opens it (components/addproject/AddProjectDialog.tsx): project.add's
 * and project.new's presenters (the palette, a key), the Projects page's Add project, the composer's
 * project picker, and a caller's project.add with ask.
 */
import { defineDialog } from "@/lib/openDialog";
import { openAskedDialog, showAsked } from "@/stores/askedOpenDialog";
import type { AddProjectTab } from "@/stores/addProject";
import { AddProjectDialog } from "./AddProjectDialog";

export const AddProject = defineDialog(AddProjectDialog);

export interface OpenAddProjectOptions {
  /** Do not move the window to what gets added (AddProjectProps.stay). */
  stay?: boolean;
  /** The repository the GitHub tab opens on. */
  repo?: string;
}

/**
 * Opens the Add Project dialog, on On this Mac unless the caller says, after a palette or menu
 * that asked has closed and handed back the focus.
 */
export function openAddProject(tab: AddProjectTab = "local", { stay = false, repo }: OpenAddProjectOptions = {}): void {
  queueMicrotask(() => {
    void showAsked(AddProject, { tab, stay, repo: repo ?? null, asked: null }, null);
  });
}

/**
 * project.add's intent (its ShowView): the dialog on the tab that it names (the GitHub tab on its
 * repository), which leaves the window where it is once the project is added. A caller that waits
 * names the one window that shows it (stores/askedOpenDialog.ts).
 */
export function presentAskedAddProject(params: Readonly<Record<string, string>> | undefined): void {
  const tab: AddProjectTab = params?.tab === "github" || params?.tab === "new" ? params.tab : "local";
  const repo = tab === "github" ? (params?.repo ?? null) : null;
  openAskedDialog(params, AddProject, (asked) => ({ tab, stay: true, repo, asked }));
}
