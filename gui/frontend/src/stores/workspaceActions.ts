/**
 * Actions behind a workspace's page on the Projects view. Each is a registry command (workspace.*,
 * thread.new, thread.send) invoked with explicit args and the page's context, so the palette and the
 * CLI reach the same code; opening the instructions file is a File tab (GUI state, like a path chip).
 */
import { FINDER_BUNDLE_ID } from "@/api/gitops";
import { create } from "zustand";
import { registerOwnDialog } from "./confirm";
import type { UiContextView } from "@/api/command";
import type { WorkspaceView } from "@/api/workspace";
import { createdThreadId } from "@/lib/compose";
import { WORKSPACE_PRIMARY } from "@/lib/projectSet";
import { editInstructionsPrompt, instructionsStep, workspaceFolder } from "@/lib/workspaceCard";
import { notify } from "@/lib/notify";
import { projectRef } from "@/lib/projects";
import { newTerminalWith } from "@/shell/terminalActions";
import { answerAsked, askedArgs, onAskedClose, type AskedDialog } from "./askedDialog";
import { runCommand, runCommandForResult, type CommandSource } from "./commands";
import { emptyContext } from "./context";
import { openFileInPanel } from "./filePanel";
import { useProjectsStore, type ProjectsData } from "./projects";
import { useThreadsStore } from "./threads";
import { useUiStore } from "./ui";
import { useWorkspacesStore } from "./workspaces";

/** The context of an action on one workspace from the Projects page: no selection involved. */
export function workspaceContext(workspaceId: string): UiContextView {
  return { ...emptyContext, activeView: "projects", activeWorkspaceId: workspaceId };
}

function ref(projectId: string): string {
  return projectRef(useProjectsStore.getState(), projectId);
}

/** workspace.rename, from the page's name editor: the new name is the result, so no success toast. */
export function renameWorkspace(workspaceId: string, name: string): Promise<boolean> {
  return runCommand("workspace.rename", { name: name.trim(), workspace: workspaceId }, workspaceContext(workspaceId), { inView: true });
}

/**
 * workspace.edit --primary: a member project by its id, or the workspace's own folder
 * (WORKSPACE_PRIMARY). Never the project's name: the daemon reads "workspace" in any case
 * as the folder, so a project named so would set the folder (ids never collide with it).
 */
export function setWorkspacePrimary(workspaceId: string, primary: string): Promise<boolean> {
  // A member row's Start here: the row's default mark moves, so no success toast.
  return runCommand("workspace.edit", { primary, workspace: workspaceId }, workspaceContext(workspaceId), { inView: true });
}

/** workspace.edit --add-project, by the project's id: nothing on disk changes. From the page's picker: the new member row shows it, so no success toast. */
export function addWorkspaceProject(workspaceId: string, projectId: string): Promise<boolean> {
  return runCommand("workspace.edit", { "add-project": projectId, workspace: workspaceId }, workspaceContext(workspaceId), { inView: true });
}

/**
 * workspace.edit --remove-project, by the project's id (an unregistered member too): nothing on disk
 * changes; threads keep their projects. The user's Remove is their yes, so it asks nothing (a thread's
 * or a page's call still asks: the daemon's question). The row goes, and a toast says so with Undo,
 * which adds the project back, where new threads start too when they started in it. Its row comes
 * back in its place by itself: the list is by name.
 */
export async function removeWorkspaceProject(workspaceId: string, projectId: string): Promise<boolean> {
  const project = useProjectsStore.getState().byId[projectId]?.name ?? projectId;
  const was = useWorkspacesStore.getState().byId[workspaceId];
  const workspace = was?.name ?? workspaceId;
  const undo: Record<string, string> = { "add-project": projectId, workspace: workspaceId };
  if (was?.defaultPrimary === projectId) undo.primary = projectId;
  const ctx = workspaceContext(workspaceId);
  const res = await runCommandForResult("workspace.edit", { "remove-project": projectId, workspace: workspaceId }, { ctx, inView: true, asked: true });
  if (res === null) return false;
  notify({
    level: "success",
    title: `${project} is out of “${workspace}”`,
    action: {
      label: "Undo",
      onClick: () => {
        void runCommand("workspace.edit", undo, ctx, { inView: true });
      },
    },
  });
  return true;
}

/** workspace.remove (the daemon confirms: a synthetic workspace's instructions and skills go too). Named by name, which reads better in the prompt. */
export function removeWorkspace(workspaceId: string, source: CommandSource = {}): Promise<boolean> {
  const name = useWorkspacesStore.getState().byId[workspaceId]?.name ?? workspaceId;
  return runCommand("workspace.remove", { workspace: name }, workspaceContext(workspaceId), source);
}

/** file.open-in --workspace: its root, else its own folder, in Finder. */
export function revealWorkspace(workspaceId: string): Promise<boolean> {
  return runCommand("file.open-in", { workspace: workspaceId, app: FINDER_BUNDLE_ID }, workspaceContext(workspaceId));
}

/** file.open-in --workspace: its root, else its own folder, in an installed editor app (its bundle id). */
export function openWorkspaceInEditor(workspaceId: string, app: string): Promise<boolean> {
  return runCommand("file.open-in", { workspace: workspaceId, app }, workspaceContext(workspaceId));
}

/**
 * Whether a workspace's New terminal has a place: a folder (workspaceFolder), and a registered member whose
 * main checkout owns the shell, as terminal.new --workspace has it (a shell belongs to a thread or a
 * checkout, and the folder is neither).
 */
export function hasWorkspaceTerminal(ws: WorkspaceView | undefined, projects: ProjectsData): boolean {
  return !!ws && !!workspaceFolder(ws) && ws.members.some((m) => projects.byId[m.projectId] !== undefined);
}

/** terminal.new --workspace: a shell in the workspace's folder, which the daemon gives its owner. */
export function newWorkspaceTerminal(workspaceId: string): Promise<boolean> {
  return newTerminalWith(workspaceContext(workspaceId), { workspace: workspaceId });
}

/** The instructions file as a File tab beside the page (not focused, like the page's worktree rows). */
export function openWorkspaceInstructions(workspaceId: string): boolean {
  const ws = useWorkspacesStore.getState().byId[workspaceId];
  if (!ws?.instructions) return false;
  return openFileInPanel("current", { project: "", base: workspaceFolder(ws), path: ws.instructions });
}

/** Per workspace, the thread the last "Edit instructions" press sent to or started (lib/workspaceCard.ts instructionsStep). */
const lastEdit = new Map<string, string>();

/** Test hook: forget every press. */
export function resetInstructionsPresses(): void {
  lastEdit.clear();
}

function selectThread(id: string): void {
  useUiStore.getState().select({ kind: "thread", id });
}

/**
 * "Edit instructions" (lib/workspaceCard.ts instructionsStep): steers the user's thread
 * already in the workspace's folder and selects it, else starts one there (thread.new
 * --workspace <id> --project workspace, in the members' own checkouts: it edits
 * instructions, not code, so no worktrees are made) with the file as context; the daemon
 * focuses a new thread itself. While the thread a press sent to is still live, a press
 * only selects it (no second copy of the prompt). No success toast: the selected thread
 * shows the prompt it was sent (and the button's tooltip named it).
 */
export async function editWorkspaceInstructions(workspaceId: string): Promise<boolean> {
  const ws = useWorkspacesStore.getState().byId[workspaceId];
  if (!ws) return false;
  const step = instructionsStep(useThreadsStore.getState(), ws, lastEdit.get(workspaceId) ?? "");
  if (step.kind === "focus") {
    selectThread(step.id);
    return true;
  }
  const prompt = editInstructionsPrompt(ws);
  if (step.kind === "steer") {
    const res = await runCommandForResult("thread.send", { text: prompt }, { ctx: { ...emptyContext, activeView: "thread", activeThreadId: step.id, activeWorkspaceId: workspaceId }, quiet: true });
    if (!res) return false;
    lastEdit.set(workspaceId, step.id);
    selectThread(step.id);
    return true;
  }
  const res = await runCommandForResult(
    "thread.new",
    { workspace: workspaceId, project: WORKSPACE_PRIMARY, "new-worktree": "false", prompt },
    // The composer's context (thread.new is offered there with no project, as for a workspace without one).
    { ctx: { ...emptyContext, activeView: "compose", activeWorkspaceId: workspaceId }, quiet: true },
  );
  if (!res) return false;
  const id = createdThreadId(res.resultJson);
  if (id) lastEdit.set(workspaceId, id);
  return true;
}

/**
 * workspace.new with its members (the New workspace dialog). Resolves with the daemon's
 * error message on failure (shown in the dialog), "" on success.
 */
export async function createWorkspace(name: string, projectIds: readonly string[]): Promise<string> {
  let error = "";
  const asked = useNewWorkspaceDialogStore.getState().asked;
  const res = await runCommandForResult(
    "workspace.new",
    // With the ask of a caller that waits, this run is its answer.
    { name: name.trim(), projects: projectIds.map(ref).join(","), ...askedArgs(asked) },
    {
      ctx: { ...emptyContext, activeView: "projects" },
      quiet: true,
      onError: (m) => {
        error = m;
      },
      expected: () => true,
    },
  );
  if (res && useNewWorkspaceDialogStore.getState().asked === asked) useNewWorkspaceDialogStore.setState({ asked: null });
  return res ? "" : error || "cancelled";
}

interface NewWorkspaceDialogState {
  open: boolean;
  /** Incremented on every open, so the dialog's body starts fresh. */
  seq: number;
  /** What the call that opened it gave: the name, and the projects by id. */
  name: string;
  projectIds: readonly string[];
  /** The caller's ask that waits for the dialog (stores/askedDialog). */
  asked: AskedDialog | null;
  /** The thread whose projects it saves (Save as workspace), "" for a new one. */
  threadId: string;
}

export const useNewWorkspaceDialogStore = create<NewWorkspaceDialogState>()(() => ({ open: false, seq: 0, name: "", projectIds: [], asked: null, threadId: "" }));
// A page's guarded question waits while it is open, as for the app's other dialogs.
registerOwnDialog(useNewWorkspaceDialogStore, (s) => s.open);

/** What a call of workspace.new with ask gave, which the dialog starts with. */
export interface GivenWorkspace {
  name?: string;
  /** workspace.new's projects: ids, names or paths, comma-separated. */
  projects?: string;
}

/**
 * workspace.new's presenter (the page's New workspace button, the palette, a caller's ask): the
 * dialog. Deferred like openPublishDialog. With a thread, it saves that thread's projects (Save as
 * workspace): see components/workspaces/NewWorkspaceDialog.
 */
export function openNewWorkspaceDialog(given: GivenWorkspace = {}, asked: AskedDialog | null = null, threadId = ""): boolean {
  queueMicrotask(() => {
    declineWorkspaceAsk();
    const projects = useProjectsStore.getState();
    const projectIds = (given.projects ?? "")
      .split(",")
      .map((r) => r.trim().toLowerCase())
      .filter(Boolean)
      .flatMap((r) => projects.order.filter((id) => id.toLowerCase() === r || projects.byId[id]?.name.toLowerCase() === r || projects.byId[id]?.path.toLowerCase() === r));
    useNewWorkspaceDialogStore.setState((s) => ({ open: true, seq: s.seq + 1, name: given.name ?? "", projectIds, asked, threadId }));
    onAskedClose(asked, () => {
      if (useNewWorkspaceDialogStore.getState().asked === asked) useNewWorkspaceDialogStore.setState({ open: false, asked: null });
    });
  });
  return true;
}

/** Closes the dialog; a caller that waits for it hears that the user closed it (declined). */
export function closeNewWorkspaceDialog(): void {
  declineWorkspaceAsk();
  useNewWorkspaceDialogStore.setState({ open: false });
}

function declineWorkspaceAsk(): void {
  const { asked } = useNewWorkspaceDialogStore.getState();
  if (!asked) return;
  useNewWorkspaceDialogStore.setState({ asked: null });
  answerAsked(asked, "declined");
}
