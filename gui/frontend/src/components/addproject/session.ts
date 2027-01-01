/**
 * One opening of the Add Project dialog (AddProjectDialog.tsx), as its tabs and steps see it: what
 * the New tab made and is doing, the step that follows the tabs, and the ways it ends. It lives and
 * goes with the opening, so that nothing of one is left for the next.
 */
import { createContext, useContext } from "react";
import type { AddedInDialog, FolderChoiceAsk, NewProjectBusy, RefusedPublish } from "@/stores/addProject";
import type { CreatedProject } from "@/stores/publish";

export interface NewProjectStep {
  /** The project the New tab created (its publish may have been refused). */
  created: CreatedProject | null;
  /** What the New tab is doing; while it creates, publishes or deletes, the dialog cannot be closed. */
  busy: NewProjectBusy;
  /** The publish of `created` that GitHub refused: the step after the tabs. Null while the tabs show. */
  refused: RefusedPublish | null;
}

export interface AddProjectSession extends NewProjectStep {
  /** The repository that project.add with ask gave: the GitHub tab opens on it, looked up. */
  repo: string | null;
  /** The folder of repositories that On this Mac asks about: the step after the tabs. */
  folderChoice: FolderChoiceAsk | null;
  setStep: (step: Partial<NewProjectStep>) => void;
  /** Asks how to add a folder of repositories, or goes back to the tabs (null). */
  setFolderChoice: (ask: FolderChoiceAsk | null) => void;
  /**
   * Tells the caller that waits for the dialog that its work started (a clone, a new project), or
   * stopped before it was done: a wait that ends while it runs is then running, not timeout, and a
   * caller that goes leaves the dialog to finish it.
   */
  working: (on: boolean) => void;
  /**
   * Closes it on what it added: the toast when the window stays where it is (a page, a thread or
   * the CLI opened it), else the Projects page on it; a caller that waits hears what it was. Added
   * after the user closed it, the toast or the page still shows it.
   */
  added: (what: AddedInDialog, notice: { title: string; description?: string }) => void;
  /** Keeps the project the New tab made: Create, a publish, Keep it on this Mac and closing all end here. */
  finishNew: (project: CreatedProject, description?: string) => void;
  /** Delete folder, after a refused publish: the dialog closes once the folder is in the Trash; the daemon's refusal is thrown. */
  deleteCreated: (project: CreatedProject) => Promise<void>;
  /** Cancel: the close path, as Escape takes. */
  close: () => void;
}

export const AddProjectSessionContext = createContext<AddProjectSession | null>(null);

/** The opening that a tab or step of the dialog is drawn in. */
export function useAddProjectSession(): AddProjectSession {
  const s = useContext(AddProjectSessionContext);
  if (!s) throw new Error("useAddProjectSession: drawn outside the Add Project dialog");
  return s;
}
