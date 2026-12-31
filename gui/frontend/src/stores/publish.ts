import { create } from "zustand";
import { registerOwnDialog } from "./confirm";
import { invokeCommand } from "@/api/command";
import { visibilityOrder, type Visibility } from "@/lib/publish";
import { answerAsked, askedArgs, onAskedClose, type AskedDialog } from "./askedDialog";
import { invokeConfirmed, refreshCommands } from "./commands";
import { getUiContext } from "./context";
import { useProjectsStore } from "./projects";

/**
 * Creating a project (project.new, the Add Project dialog's New tab), publishing one to
 * GitHub (project.publish: the New tab's second step, and the publish dialog the
 * project page's Publish to GitHub button, the projects index row's link, the project
 * menus and the palette open) and deleting one the New tab made when its publish was
 * refused (project.delete). Errors reject with the daemon's message,
 * which for a refused publish is gh's own words; nothing is toasted here (the dialogs
 * show errors in place).
 */

interface PublishDialogState {
  open: boolean;
  busy: boolean;
  projectId: string;
  /** Incremented on every open, so the dialog's body starts fresh. */
  seq: number;
  /** What the call that opened it gave. */
  given: GivenPublish;
  /** The caller's ask that waits for the dialog (stores/askedDialog). */
  asked: AskedDialog | null;
}

/** What a call of project.publish with ask gave, which the dialog starts with. */
export interface GivenPublish {
  owner?: string;
  name?: string;
  visibility?: Visibility;
}

export const usePublishDialogStore = create<PublishDialogState>()(() => ({ open: false, busy: false, projectId: "", seq: 0, given: {}, asked: null }));
// A page's guarded question waits while it is open, as for the app's other dialogs.
registerOwnDialog(usePublishDialogStore, (s) => s.open);

/** project.publish's visibility as the dialog takes it: undefined for none or one it does not know. */
export function givenVisibility(v: string | undefined): Visibility | undefined {
  return visibilityOrder.find((x) => x === v);
}

/**
 * Opens the publish dialog for a project (project.publish's presenter, and a caller's ask). False
 * when there is no such project, so the command falls back to its prompts and a caller's ask hears
 * that it could not show. Deferred like openAddProject, so a palette closing after its presenter
 * ran keeps focus off.
 */
export function openPublishDialog(projectId: string, given: GivenPublish = {}, asked: AskedDialog | null = null): boolean {
  if (!projectId || !useProjectsStore.getState().byId[projectId]) return false;
  queueMicrotask(() => {
    declinePublishAsk();
    usePublishDialogStore.setState((s) => ({ open: true, busy: false, projectId, seq: s.seq + 1, given, asked }));
    onAskedClose(asked, () => {
      const s = usePublishDialogStore.getState();
      if (s.asked === asked && !s.busy) usePublishDialogStore.setState({ open: false, asked: null });
    });
  });
  return true;
}

/** Closes the dialog; a caller that waits for it hears that the user closed it (declined). */
export function closePublishDialog(): void {
  if (usePublishDialogStore.getState().busy) return;
  declinePublishAsk();
  usePublishDialogStore.setState({ open: false });
}

function declinePublishAsk(): void {
  const { asked } = usePublishDialogStore.getState();
  if (!asked) return;
  usePublishDialogStore.setState({ asked: null });
  answerAsked(asked, "declined");
}

/** Cancel, Escape and outside clicks share the same lock, even before the next render. */
export function beginPublish(seq: number): boolean {
  const s = usePublishDialogStore.getState();
  if (!s.open || s.seq !== seq || s.busy) return false;
  usePublishDialogStore.setState({ busy: true });
  return true;
}

/** Only the opening that started a publish may close, show an error or announce success. */
export function finishPublish(seq: number, success: boolean): boolean {
  const s = usePublishDialogStore.getState();
  if (!s.open || s.seq !== seq) return false;
  // A publish that went through was the answer to a caller that waits: closing declines nothing.
  usePublishDialogStore.setState({ busy: false, open: !success, ...(success && { asked: null }) });
  return true;
}

export interface CreatedProject {
  id: string;
  name: string;
  path: string;
}

/** project.new: a new project in the projects directory, git initialized. */
export async function createProject(name: string): Promise<CreatedProject> {
  try {
    const res = await invokeConfirmed("project.new", { name });
    if (!res) throw new Error("cancelled");
    const project = JSON.parse(res.resultJson || "{}") as { id?: string; name?: string; path?: string };
    if (!project.id) throw new Error(res.message || "the daemon did not say which project it created");
    return { id: project.id, name: project.name ?? name, path: project.path ?? "" };
  } finally {
    void refreshCommands();
  }
}

export interface PublishRequest {
  projectId: string;
  owner: string;
  /** GitHub repository name; the project's name when empty. */
  name: string;
  visibility: Visibility;
  /** The publish dialog's caller that waits, which this run answers. */
  asked?: AskedDialog | null;
}

/**
 * project.publish for one project. The context names only that project, so the
 * daemon judges availability (git, no origin) for it and not for what is selected.
 */
export async function publishProject(req: PublishRequest): Promise<string> {
  const ctx = { ...getUiContext(), activeProjectId: req.projectId, activeWorktreePath: "", activeThreadId: "", activeTerminalId: "", activeWorkspaceId: "" };
  try {
    const res = await invokeConfirmed("project.publish", { project: req.projectId, owner: req.owner, name: req.name, visibility: req.visibility, ...askedArgs(req.asked ?? null) }, ctx);
    if (!res) throw new Error("cancelled");
    return res.message;
  } finally {
    void refreshCommands();
  }
}

/**
 * project.delete for the project the Add Project dialog made, when its publish was refused: the
 * folder goes to the Trash, and only while it holds nothing but what the dialog made (untouched);
 * otherwise the daemon refuses and the project stays as it is.
 */
export async function deleteCreatedProject(projectId: string): Promise<void> {
  const ctx = { ...getUiContext(), activeProjectId: projectId, activeWorktreePath: "", activeThreadId: "", activeTerminalId: "", activeWorkspaceId: "" };
  try {
    await invokeCommand("project.delete", ctx, { project: projectId, untouched: "true" }, undefined, { confirmed: true });
  } finally {
    void refreshCommands();
  }
}
