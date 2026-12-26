import { cleanup, initGit, newTerminalIn, newThreadIn, newWorkspaceTerminal, openWorkspaceWith, publish, removeProject, removeWorkspace, reveal, revealWorkspace, run } from "./actions.js";
import type { Entry, OpenInTarget } from "./menus.js";
import type { NextStep, ProjectKind } from "./model.js";
import { openAdding, projectKey, startRename, workspaceKey } from "./state.js";
import type { Place } from "./page.js";
import { view } from "@cf/view";

/** A checkout's: Finder or an editor, and a terminal there. */
export function checkoutOpenIn(path: string): OpenInTarget {
  return { reveal: () => reveal(path), openWith: (app) => void run(view.invoke("file.open-in", { base: path, app })), terminal: () => newTerminalIn(path) };
}

/** A workspace's folder (its root, else the one the app keeps), with Terminal while it has a place for one. */
export function workspaceOpenIn(workspace: string, terminal: boolean): OpenInTarget {
  return { reveal: () => revealWorkspace(workspace), openWith: (app) => openWorkspaceWith(workspace, app), terminal: terminal ? () => newWorkspaceTerminal(workspace) : null };
}

/**
 * A project's menu, one list for its index row and its page's ⋯ (`page`, where Details has Open in
 * Finder): new thread and terminal, rename, clean up (`cleanup` null hides it), its setup step,
 * remove.
 */
export function projectMenu(id: string, f: { kind: ProjectKind; step: NextStep; cleanup: number | null; main: string }, page: boolean): Entry[] {
  const items: Entry[] = [
    { label: "New thread", onSelect: () => newThreadIn(id) },
    { label: "New terminal", onSelect: () => newTerminalIn(f.main) },
  ];
  if (!page) items.push({ label: "Open in Finder", onSelect: () => reveal(f.main) });
  items.push("separator", { label: "Rename", onSelect: () => startRename(projectKey(id)) });
  if (f.kind !== "nogit" && f.cleanup !== null) items.push({ label: "Clean up merged worktrees", badge: f.cleanup, disabled: f.cleanup === 0, onSelect: () => void cleanup(id, page) });
  if (f.step === "publish") items.push({ label: "Publish to GitHub", onSelect: () => publish(id) });
  if (f.step === "init") items.push({ label: "Initialize git", onSelect: () => initGit(id) });
  items.push("separator", { label: "Remove project", destructive: true, onSelect: () => removeProject(id) });
  return items;
}

/** A workspace's menu, for its index row and its page's ⋯; Add project shows its page with the list open. */
export function workspaceMenu(id: string, folder: boolean, go: (to: Place) => void): Entry[] {
  const items: Entry[] = [{ label: "New thread", onSelect: () => void run(view.invoke("composer.open", { workspace: id })) }];
  if (folder) items.push({ label: "New terminal", onSelect: () => newWorkspaceTerminal(id) });
  items.push(
    { kind: "open-in", target: workspaceOpenIn(id, folder) },
    "separator",
    { label: "Rename", onSelect: () => startRename(workspaceKey(id)) },
    { label: "Add project", onSelect: () => { go({ workspace: id }); openAdding(id); } },
    "separator",
    { label: "Remove workspace", destructive: true, onSelect: () => removeWorkspace(id) },
  );
  return items;
}
