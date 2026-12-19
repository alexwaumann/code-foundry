/**
 * The Plugins ▸ submenus of a thread's menus and a pull request's ⋯ menu: what plugin.menu
 * says each thread or pull request is offered, kept by target so a menu opened again shows
 * the last answer at once while it asks again, and running a picked command for the menu's
 * own item (not the focused thread). Components call these, never RPCs.
 */
import { create } from "zustand";
import { fetchPluginMenu, pluginMenuKey, type PluginMenuCommandView, type PluginMenuGroupView, type PluginMenuTarget } from "@/api/pluginMenu";
import { runCommand } from "./commands";
import { getUiContext } from "./context";

interface PluginMenusState {
  /** pluginMenuKey → the groups plugin.menu last gave for it. */
  byKey: Readonly<Record<string, readonly PluginMenuGroupView[]>>;
}

export const usePluginMenusStore = create<PluginMenusState>()(() => ({ byKey: {} }));

const NONE: readonly PluginMenuGroupView[] = [];

/** The groups target's menu offers, as last read (none before the first answer). */
export function usePluginMenu(target: PluginMenuTarget): readonly PluginMenuGroupView[] {
  const key = pluginMenuKey(target);
  return usePluginMenusStore((s) => s.byKey[key] ?? NONE);
}

/**
 * Asks the daemon again what target's menu offers (the menu opened). A failure, an older
 * daemon without plugin.menu among them, leaves the menu without plugins.
 */
export async function loadPluginMenu(target: PluginMenuTarget): Promise<void> {
  const key = pluginMenuKey(target);
  let groups: PluginMenuGroupView[];
  try {
    groups = await fetchPluginMenu(target, getUiContext());
  } catch {
    groups = [];
  }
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
