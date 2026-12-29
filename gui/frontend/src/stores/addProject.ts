import { notify } from "@/lib/notify";
import { create } from "zustand";
import { inspectFolder, registerProject, type AddedProjectView, type FolderInfoView } from "@/api/addProject";
import { errorMessage } from "@/api/stream";
import { answerAsked, onAskedClose, type AskedDialog } from "./askedDialog";
import { invokeConfirmed, refreshCommands } from "./commands";
import { requestChoice, requestConfirm, registerOwnDialog } from "./confirm";
import { deleteProject, type CreatedProject } from "./publish";
import { useProjectsStore } from "./projects";
import { showWorkspacePage } from "./projectsPage";
import { showProjectOnProjectsPage } from "./projectsPage";

/** The Add Project dialog's tabs, in display order. */
export type AddProjectTab = "new" | "local" | "github";

interface AddProjectState {
  open: boolean;
  tab: AddProjectTab;
  /** Incremented on every open, so the dialog's body starts fresh. */
  seq: number;
  /**
   * The project the New tab created this opening (its publish may have been refused).
   * All tabs consult this on dismissal. Reset on each opening, left as it was on close
   * so the closing dialog still shows it.
   */
  created: CreatedProject | null;
  /** What the New tab is doing; while it creates or publishes, the dialog cannot be closed. */
  busy: NewProjectBusy;
  /**
   * The dialog was opened by project.add's intent (a page's click, a thread or the CLI): what it
   * adds is not shown on the Projects page, so the window stays where it is. Kept until the
   * next open.
   */
  stay: boolean;
  /** The daemon's dialog that a caller's project.add with ask waits for, answered once (answerAdded). */
  asked: AskedDialog | null;
}

/** What the user added in the dialog, which a caller's project.add with ask waits for. */
export type AddedInDialog = { project: string } | { workspace: string };

/** The New tab's call in flight: project.new, project.publish, or none. */
export type NewProjectBusy = "create" | "publish" | null;

export const useAddProjectStore = create<AddProjectState>()(() => ({ open: false, tab: "local", seq: 0, created: null, busy: null, stay: false, asked: null }));
// A page's guarded question waits while it is open, as for the app's other dialogs.
registerOwnDialog(useAddProjectStore, (s) => s.open);

export interface OpenAddProjectOptions {
  /** Do not move the window to what gets added (see AddProjectState.stay). */
  stay?: boolean;
  /** A caller's project.add with ask waits for what the user adds (AddProjectState.asked). */
  asked?: AskedDialog;
}

/**
 * Opens the Add Project dialog (project.add's presenter; project.new opens it on New), on
 * Local folder unless the caller says. Deferred, so that a
 * palette closing after its presenter ran does not take focus back from the dialog. A page that
 * waited for the dialog it replaces hears that nothing was added there.
 */
export function openAddProject(tab: AddProjectTab = "local", { stay = false, asked }: OpenAddProjectOptions = {}): void {
  queueMicrotask(() => {
    answerAdded();
    useAddProjectStore.setState((s) => ({ open: true, tab, seq: s.seq + 1, created: null, busy: null, stay, asked: asked ?? null }));
    // A caller that goes closes the dialog, unless its work started (the daemon then does not ask).
    onAskedClose(asked ?? null, () => {
      const s = useAddProjectStore.getState();
      if (s.asked === asked && s.busy === null) useAddProjectStore.setState({ open: false, asked: null });
    });
  });
}

/**
 * Escape, the overlay and the close button all come here, even after switching tabs.
 * A failed publish leaves a real project on disk. Dismissal alone never removes it.
 */
export function closeAddProject(): void {
  const s = useAddProjectStore.getState();
  if (!s.open || s.busy !== null) return;
  if (s.created) void askAboutCreated(s.seq, s.created);
  else finishAddProject();
}

function stillChoosing(seq: number, project: CreatedProject): boolean {
  const s = useAddProjectStore.getState();
  return s.open && s.seq === seq && s.created === project && !s.busy;
}

async function askAboutCreated(seq: number, project: CreatedProject): Promise<void> {
  const keep = {
    title: "Keep this project on your Mac?",
    message: `You can publish “${project.name}” to GitHub later.`,
    tone: "neutral",
    confirmLabel: "Keep local",
    cancelLabel: "Go back",
    initialFocus: "confirm",
  } as const;
  // Never offer deletion if we cannot show the folder the daemon created.
  if (!project.path) {
    if (await requestConfirm(keep) && stillChoosing(seq, project)) finishNewProject(seq, project);
    return;
  }
  const choice = await requestChoice({ ...keep, message: `${keep.message}\n\n${project.path}`, alternateLabel: "Delete folder…" });
  if (!stillChoosing(seq, project) || choice === "cancel") return;
  if (choice === "confirm") {
    finishNewProject(seq, project);
    return;
  }
  const confirmed = await requestConfirm({
    title: "Delete this local folder?",
    message: `This permanently deletes the folder and everything in it. This cannot be undone.\n\n${project.path}`,
    confirmLabel: "Delete folder",
    initialFocus: "cancel",
  });
  if (!confirmed || !stillChoosing(seq, project)) return;
  finishAddProject();
  await discardCreated(project);
}

/** The New tab and the dismissal choice keep the same project in the same way. */
export function finishNewProject(seq: number, project: CreatedProject, description?: string): void {
  const s = useAddProjectStore.getState();
  if (!s.open || s.seq !== seq) return;
  noticeAdded({ title: `Created ${project.name}`, ...(description ? { description } : {}) });
  finishAddProject({ project: project.id });
  selectAddedProject(project.id);
}

/**
 * Closes the dialog keeping what it made (a project added, created, kept or published), and
 * tells a page that waited for it what that was: without `added`, that nothing was added.
 */
export function finishAddProject(added?: AddedInDialog): void {
  useAddProjectStore.setState({ open: false });
  answerAdded(added);
}

/**
 * Answers the dialog that a caller waits for (dialog.answered), once: done with what was added,
 * or declined. An answer after the caller stopped waiting changes nothing: what the dialog added
 * is in project.list all the same.
 */
function answerAdded(added?: AddedInDialog): void {
  const asked = useAddProjectStore.getState().asked;
  if (!asked) return;
  useAddProjectStore.setState({ asked: null });
  if (added === undefined) answerAsked(asked, "declined");
  else answerAsked(asked, "done", "project" in added ? `project:${added.project}` : `workspace:${added.workspace}`);
}

/**
 * Tells the caller that waits for the dialog that its work started (a clone, a new project), or
 * stopped before it was done: a wait that ends while it runs is then running, not timeout, and
 * a caller that goes leaves the dialog to finish it.
 */
export function askedWork(on: boolean): void {
  answerAsked(useAddProjectStore.getState().asked, on ? "started" : "stopped");
}

/**
 * The success toast for what the dialog added ("Added api"), only when the window stays
 * where it is (`stay`: a page or the CLI opened it). Otherwise the dialog closes onto the
 * new project or workspace (selectAddedProject, showAddedWorkspace), which shows it.
 */
export function noticeAdded(n: { title: string; description?: string }): void {
  if (useAddProjectStore.getState().stay) notify({ level: "success", ...n });
}

/**
 * The New tab's step (what it created, what it is doing) for the opening it started in
 * (`seq`): an answer that arrives after the dialog was opened again changes nothing, as the
 * tab it belonged to is gone.
 */
export function setNewProjectStep(seq: number, step: Partial<Pick<AddProjectState, "created" | "busy">>): void {
  if (useAddProjectStore.getState().seq === seq) useAddProjectStore.setState(step);
}

async function discardCreated(p: CreatedProject): Promise<void> {
  try {
    await deleteProject(p.id);
    notify({ level: "info", title: `Deleted ${p.name}`, description: p.path });
  } catch (err) {
    notify({ level: "error", title: `Could not delete ${p.name}`, description: errorMessage(err) });
  }
}

export function setAddProjectTab(tab: AddProjectTab): void {
  useAddProjectStore.setState({ tab });
}

/**
 * Adds a folder as a project (the Local folder tab, and an existing clone destination)
 * with project.add: resolves with the project's id and name. Errors reject with
 * the daemon's message; nothing is toasted (the dialog shows them in place). Commands
 * are refreshed afterwards so their When guards see the new project.
 */
export async function registerFolder(path: string): Promise<AddedProjectView> {
  try {
    return await registerProject(trimSlash(path));
  } finally {
    void refreshCommands();
  }
}

function trimSlash(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

/**
 * The folder-of-repos scan: the folder when it is not a git repository but has git
 * repositories directly inside it, so the dialog offers to add it as a workspace; null
 * otherwise. Null too when the daemon cannot say (a path it refuses): the dialog then adds
 * the folder as before, and project.add reports the error.
 */
export async function folderOfRepos(path: string): Promise<FolderInfoView | null> {
  try {
    const f = await inspectFolder(trimSlash(path));
    return !f.isRepo && f.childRepos.length > 0 ? f : null;
  } catch {
    return null;
  }
}

/** A workspace that workspace.new --root made. */
export interface AddedWorkspaceView {
  id: string;
  name: string;
}

/**
 * Adds a folder of repositories as a workspace (workspace.new --root): each repository
 * inside becomes a project, and a rooted workspace named after the folder holds them.
 * Errors reject with the daemon's message; nothing is toasted (the dialog shows them).
 */
export async function addFolderAsWorkspace(path: string): Promise<AddedWorkspaceView> {
  try {
    const res = await invokeConfirmed("workspace.new", { root: trimSlash(path) });
    if (!res) throw new Error("cancelled");
    const w = JSON.parse(res.resultJson || "{}") as { id?: string; name?: string };
    if (!w.id) throw new Error(res.message || "the daemon did not say which workspace it made");
    return { id: w.id, name: w.name ?? w.id };
  } finally {
    void refreshCommands();
  }
}

/** A step inside a tab that Escape leaves before it closes the dialog (the Local folder tab's two choices). */
let escapeBack: (() => void) | null = null;

/** Registers the step's way back while it shows; returns the unregister. */
export function onAddProjectEscape(back: () => void): () => void {
  escapeBack = back;
  return () => {
    if (escapeBack === back) escapeBack = null;
  };
}

/** The dialog's Escape: true when a step went back (the dialog stays open). */
export function addProjectEscapeBack(): boolean {
  if (!escapeBack) return false;
  escapeBack();
  return true;
}

/**
 * Shows a workspace just added: the Projects page, its cursor on the new card (scrolled into
 * view) once the card is there. Nothing when the dialog was opened to stay.
 */
export function showAddedWorkspace(workspaceId: string): void {
  if (useAddProjectStore.getState().stay) return;
  showWorkspacePage(workspaceId);
}

/**
 * Shows a project just added (its row on the Projects page) once the projects store has it: the command or
 * clone answers before the project event arrives on the event stream. Gives up after
 * timeoutMs (the user can open it from the Projects page). Nothing when the dialog was
 * opened to stay: the project shows wherever projects are listed.
 */
export function selectAddedProject(projectId: string, timeoutMs = 5000): void {
  if (useAddProjectStore.getState().stay) return;
  if (useProjectsStore.getState().byId[projectId]) {
    showProjectOnProjectsPage(projectId);
    return;
  }
  const timer = setTimeout(() => {
    unsub();
  }, timeoutMs);
  const unsub = useProjectsStore.subscribe((s) => {
    if (!s.byId[projectId]) return;
    clearTimeout(timer);
    unsub();
    showProjectOnProjectsPage(projectId);
  });
}
