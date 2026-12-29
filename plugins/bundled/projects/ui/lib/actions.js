import { copyText, view } from "@cf/view";
/** Finder's bundle id: file.open-in with it reveals the folder. */
export const FINDER = "com.apple.finder";
/** A toast, as the app's own pages give one. */
export function toast(title, level = "success", body) {
    void view.invoke("notification.post", { title, level, toast: true, ...(body ? { body } : {}) });
}
/**
 * The result of an action: a refusal is said in a toast, as the app's own commands say it. One
 * the user declined, or that the page ended, says nothing.
 */
async function said(call, quiet = ["declined", "cancelled"]) {
    const res = await call;
    if (res.ok)
        return res.data;
    if (!quiet.includes(res.code))
        toast(res.error, "error");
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
export const runAsked = (call) => said(call, ["declined", "cancelled", "timeout", "running"]);
export const openUrl = (url) => void run(view.invoke("url.open", { url }));
/** Copies `text`, saying so in a toast: a menu item has no other place to. */
export async function copyWithToast(text, what) {
    if (await copyText(text))
        toast(`${what} copied`, "success", text);
    else
        toast("Copy failed", "error");
}
export const newThreadIn = (project, worktree) => void run(view.invoke("composer.open", { project, ...(worktree ? { worktree } : {}) }));
export const newTerminalIn = (cwd) => void run(view.invoke("terminal.new", { cwd }));
export const newWorkspaceTerminal = (workspace) => void run(view.invoke("terminal.new", { workspace }));
export const reveal = (path) => void run(view.invoke("file.open-in", { base: path, app: FINDER }));
export const openWith = (path, app) => void run(view.invoke("file.open-in", { base: path, app }));
export const revealWorkspace = (workspace) => void run(view.invoke("file.open-in", { workspace, app: FINDER }));
export const openWorkspaceWith = (workspace, app) => void run(view.invoke("file.open-in", { workspace, app }));
export const showChanges = (project, worktree) => void run(view.invoke("diff.open", { project, worktree }));
// Taken there, as the original was: without focus the tab would wait behind the page's own tab
// whenever it opens in the page's pane.
export const openThread = (thread) => void run(view.invoke("thread.open", { thread, focus: true }));
export const removeWorktree = (worktree) => void run(view.invoke("worktree.delete", { worktree }));
export const publish = (project) => void runAsked(view.invoke("project.publish", { project }, { ask: true }));
export const initGit = (project) => void run(view.invoke("git.init", { project }));
export const removeProject = (project) => void run(view.invoke("project.remove", { project }));
export const removeWorkspace = (workspace) => void run(view.invoke("workspace.remove", { workspace }));
/** worktree.cleanup. From the index, which lists no worktrees, the toast names what went; on the page the rows going say it. */
export async function cleanup(project, inView) {
    const res = await said(view.invoke("worktree.cleanup", { project }));
    if (!res)
        return;
    const gone = res.removed.map((w) => w.branch || w.path.slice(w.path.lastIndexOf("/") + 1));
    if (gone.length === 0)
        toast("No merged worktrees to remove");
    else if (!inView)
        toast(`Removed ${String(gone.length)} ${gone.length === 1 ? "worktree" : "worktrees"}`, "success", gone.join("\n"));
}
