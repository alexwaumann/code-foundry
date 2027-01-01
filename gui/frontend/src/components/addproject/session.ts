/**
 * One opening of the Add Project dialog (AddProjectDialog.tsx), as its tabs and steps see it: what
 * the New tab made and is doing, the step that follows the tabs, and the ways it ends. It lives and
 * goes with the opening, so that nothing of one is left for the next.
 */
import { createContext, useContext } from "react";
import type { AddedInDialog, FolderChoiceAsk, NewProjectBusy, RefusedPublish } from "@/stores/addProject";
import type { CreatedProject } from "@/stores/publish";

/** What a run of the dialog added, and the toast that says it. */
export interface Added {
  what: AddedInDialog;
  notice: { title: string; description?: string };
}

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
   * Runs what adds a project or a workspace (On this Mac, its folder step, GitHub). A caller that
   * waits is held until it ends, and hears what was added, also when the user closed the dialog
   * meanwhile. Added: it closes on it, with the toast when the window stays where it is (a page, a
   * thread or the CLI opened it), else the Projects page on it; the toast or the page shows it also
   * after a close. Refused while the dialog shows: the refusal, for the step to show in place.
   * Refused after a close: a toast (`failed`), and the caller hears it. Null otherwise (added, or
   * stopped: a clone that the close or the next clone stopped).
   */
  adding: (run: () => Promise<Added>, failed: string) => Promise<string | null>;
  /** The step dropped the refusal that `adding` gave it (an edit made it stale): a caller's close no longer answers with it. */
  refusalGone: () => void;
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
