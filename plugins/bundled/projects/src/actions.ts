import { copyText, view, type PageResult } from "@cf/view";
import { nothingToClean, refusal } from "./model.js";

/** Finder's bundle id: file.open-in with it reveals the folder. */
export const FINDER = "com.apple.finder";

/** A toast, as the app's own pages give one. */
export function toast(title: string, level: "success" | "error" = "success", body?: string): void {
  void view.invoke("notification.post", { title, level, toast: true, ...(body ? { body } : {}) });
}

/**
 * The result of an action: a refusal is said in a toast, as the app's own commands say it. One
 * the user declined, or that the page ended, says nothing.
 */
async function said<T>(call: Promise<PageResult<T>>, quiet: readonly string[] = ["declined", "cancelled"]): Promise<T | null> {
  const res = await call;
  if (res.ok) return res.data;
  if (!quiet.includes(res.code)) toast(refusal(res.error), "error");
  return null;
}

/**
 * A command run from a click or a key press, its refusal said. Each place writes out the whole
 * call with its name, so that the package's names can be checked as public.
 */
export const run = said;

/**
 * A call with ask, which waits for the app's dialog: as run, and also quiet when the wait ends
 * with the dialog still the user's (timeout) or with the work they started there going on
 * (running). The dialog, and then this page's watches, show what becomes of it.
 */
export const runAsked = <T>(call: Promise<PageResult<T>>) => said(call, ["declined", "cancelled", "timeout", "running"]);

export const openUrl = (url: string) => void run(view.invoke("url.open", { url }));

/** Copies `text`, saying so in a toast: a menu item has no other place to. */
export async function copyWithToast(text: string, what: string): Promise<void> {
  if (await copyText(text)) toast(`${what} copied`, "success", text);
  else toast("Copy failed", "error");
}

export const newThreadIn = (project: string, worktree?: string) => void run(view.invoke("composer.open", { project, ...(worktree ? { worktree } : {}) }));
export const newTerminalIn = (cwd: string) => void run(view.invoke("terminal.new", { cwd }));
export const newWorkspaceTerminal = (workspace: string) => void run(view.invoke("terminal.new", { workspace }));
export const reveal = (path: string) => void run(view.invoke("file.open-in", { base: path, app: FINDER }));
export const openWith = (path: string, app: string) => void run(view.invoke("file.open-in", { base: path, app }));
export const revealWorkspace = (workspace: string) => void run(view.invoke("file.open-in", { workspace, app: FINDER }));
export const openWorkspaceWith = (workspace: string, app: string) => void run(view.invoke("file.open-in", { workspace, app }));
export const showChanges = (project: string, worktree: string) => void run(view.invoke("diff.open", { project, worktree }));
// Taken there, as the original was: without focus the tab would wait behind the page's own tab
// whenever it opens in the page's pane.
export const openThread = (thread: string) => void run(view.invoke("thread.open", { thread, focus: true }));
// The app's Remove Worktree dialog, which shows the uncommitted files that go and says a refusal itself.
export const removeWorktree = (worktree: string) => void runAsked(view.invoke("worktree.delete", { worktree }, { ask: true }));
export const publish = (project: string) => void runAsked(view.invoke("project.publish", { project }, { ask: true }));
export const initGit = (project: string) => void run(view.invoke("git.init", { project }));
export const removeProject = (project: string) => void run(view.invoke("project.remove", { project }));
export const removeWorkspace = (workspace: string) => void run(view.invoke("workspace.remove", { workspace }));

/**
 * worktree.cleanup in the app's Clean Up Worktrees dialog, where the user picks which go. From the
 * index, which lists no worktrees, a toast names what went; on the page the rows going say it. When
 * worktree.cleanable lists nothing no dialog opens: a toast says so, with a fetch and a look again,
 * as the app's own Clean up does. Any other refusal says its own reason, an `unavailable` too (no
 * window to show the dialog, or one that could not list the worktrees).
 */
export async function cleanup(project: string, inView: boolean): Promise<void> {
  if (nothingToClean(await view.read("worktree.cleanable", { project }))) {
    const posted = await view.invoke("notification.post", { title: "No merged worktrees", level: "info", toast: true, action: "Fetch and look again" });
    if (!posted.ok || posted.data?.action !== "pressed") return;
    if ((await run(view.invoke("git.fetch", { project }))) === null) return;
    await cleanup(project, inView);
    return;
  }
  const res = await runAsked(view.invoke("worktree.cleanup", { project }, { ask: true }));
  if (res === null) return;
  const gone = (res.removed ?? []).map((w) => w.branch || w.path.slice(w.path.lastIndexOf("/") + 1));
  if (gone.length === 0) toast("No merged worktrees to remove");
  else if (!inView) toast(`Removed ${String(gone.length)} ${gone.length === 1 ? "worktree" : "worktrees"}`, "success", gone.join("\n"));
}

/**
 * workspace.edit --remove-project: the user's Remove is their yes, so it asks nothing; nothing on
 * disk changes. A toast says so with Undo, which adds the project back, and where new threads start
 * when they started in it.
 */
export async function removeMember(ws: { id: string; name: string; defaultPrimary: string }, project: string, name: string): Promise<void> {
  if ((await run(view.invoke("workspace.edit", { workspace: ws.id, removeProject: [project] }, { yes: true }))) === null) return;
  const posted = await view.invoke("notification.post", { title: `${name} is out of “${ws.name}”`, level: "success", toast: true, action: "Undo" });
  if (!posted.ok || posted.data?.action !== "pressed") return;
  void run(view.invoke("workspace.edit", { workspace: ws.id, addProject: [project], ...(ws.defaultPrimary === project ? { primary: project } : {}) }));
}
