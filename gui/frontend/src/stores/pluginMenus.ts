/**
 * The Plugins ▸ submenus of a thread's menus and a pull request's ⋯ menu: what command.list
 * with a menu says each thread or pull request is offered, kept by target so a menu opened again shows
 * the last answer at once while it asks again, and running a picked command for the menu's
 * own item (not the focused thread). Components call these, never RPCs.
 */
import { create } from "zustand";
import { fetchPluginMenu, pluginMenuKey, type PluginMenuCommandView, type PluginMenuGroupView, type PluginMenuTarget } from "@/api/pluginMenu";
import { runCommand } from "./commands";
import { getUiContext } from "./context";

interface PluginMenusState {
  /** pluginMenuKey → the groups command.list last gave for it. */
  byKey: Readonly<Record<string, readonly PluginMenuGroupView[]>>;
}

export const usePluginMenusStore = create<PluginMenusState>()(() => ({ byKey: {} }));

const NONE: readonly PluginMenuGroupView[] = [];

/** The groups target's menu offers, as last read (none before the first answer). */
export function usePluginMenu(target: PluginMenuTarget): readonly PluginMenuGroupView[] {
  const key = pluginMenuKey(target);
  return usePluginMenusStore((s) => s.byKey[key] ?? NONE);
}

/** The pointer is on an item of an open menu. */
const pointerOnMenuItem = (): boolean => document.querySelector('[role="menuitem"]:hover') !== null;

/** pluginMenuKey → how many of its menus are open, and the answers waiting for them to close. */
const openMenus = new Map<string, { count: number; waiting: (() => void)[] }>();

/** Resolves once no menu of key is open. */
function menusClosed(key: string): Promise<void> {
  const open = openMenus.get(key);
  if (!open) return Promise.resolve();
  return new Promise((resolve) => open.waiting.push(resolve));
}

/**
 * A menu of target opened: asks the daemon again what it offers, and returns what to call when
 * the menu closes. A failure, a daemon from before command.list among them, leaves the menu
 * without plugins. An answer can add or take away the Plugins item, which moves the items below it: with
 * the pointer on an item it waits until the menu closes, or a click would land on another item
 * or, between press and release, on none. Counted per target rather than per call: StrictMode
 * closes a menu and opens it again in one commit, and its first answer must still wait.
 */
export function openPluginMenu(target: PluginMenuTarget): () => void {
  const key = pluginMenuKey(target);
  const open = openMenus.get(key) ?? { count: 0, waiting: [] };
  open.count++;
  openMenus.set(key, open);
  void loadPluginMenu(target, key);
  return () => {
    if (--open.count > 0) return;
    openMenus.delete(key);
    for (const resolve of open.waiting) resolve();
  };
}

async function loadPluginMenu(target: PluginMenuTarget, key: string): Promise<void> {
  let groups: PluginMenuGroupView[];
  try {
    groups = await fetchPluginMenu(target, getUiContext());
  } catch {
    groups = [];
  }
  if (pointerOnMenuItem()) await menusClosed(key);
  usePluginMenusStore.setState((s) => ({ byKey: { ...s.byKey, [key]: groups } }));
}

/**
 * Runs a menu's plugin command for its item: the thread's id or the pull request's ref in the
 * command's menu arg, in the thread's own context or the pull request's alone, so its
 * condition and its defaults are the item's and not the focused thread's. The command's own
 * question and its result toast are the palette's (runCommand).
 */
export function runPluginMenuCommand(target: PluginMenuTarget, c: PluginMenuCommandView): Promise<boolean> {
  if (target.kind === "thread") return runCommand(c.name, { [c.arg]: target.id }, getUiContext({ kind: "thread", id: target.id }));
  const win = getUiContext();
  const ctx = { activeTerminalId: "", activeThreadId: "", activeProjectId: "", activeWorktreePath: "", activeWorkspaceId: "", activeView: win.activeView, activePullRequest: target.ref };
  return runCommand(c.name, { [c.arg]: target.ref }, ctx);
}
