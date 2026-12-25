/**
 * The plugins' actions for a thread or a pull request, as the app's own menus offer them under
 * Plugins ▸ (components/plugins/PluginsSubmenu.tsx): the read command.list with a menu, and
 * plugin.menu.run to run one for that thread or pull request. A page that draws its own menu of
 * them uses this; `PluginsMenu` (PluginsMenu.tsx) is the ready-made one.
 */
import { useMemo } from "react";
import { client } from "./client";
import type { Command, PageErrorCode } from "./operations";
import type { PageResult } from "./result";
import { useResource } from "./view";

/** What the actions are for: a thread, by its id, or a pull request. */
export type PluginActionsTarget = { thread: string } | { repo: string; number: number };

/** One plugin's actions, in the order that the plugin declares them. */
export interface PluginActionGroup {
  plugin: string;
  displayName: string;
  commands: readonly Command[];
}

/** What usePluginActions gives. */
export interface PluginActions {
  /** One for each plugin that offers an action here, by display name; empty when none does, and until they are read. */
  groups: readonly PluginActionGroup[];
  loading: boolean;
  error?: string;
  code?: PageErrorCode;
  /**
   * Runs one of them for the target, from a click or a key press, as the app's menu does. The app
   * asks the user first when the command asks. The result's message is the command's.
   */
  run: (command: Command) => Promise<PageResult<null>>;
}

const none: readonly PluginActionGroup[] = [];

function targetArgs(target: PluginActionsTarget): { thread: string } | { repo: string; number: number } {
  return "thread" in target ? { thread: target.thread } : { repo: target.repo, number: target.number };
}

/** command.list's items of a menu, which come by plugin, as a group for each plugin. */
function byPlugin(items: readonly Command[]): readonly PluginActionGroup[] {
  const out: { plugin: string; displayName: string; commands: Command[] }[] = [];
  for (const c of items) {
    const last = out[out.length - 1];
    if (last && last.plugin === c.plugin) last.commands.push(c);
    else out.push({ plugin: c.plugin ?? "", displayName: c.category, commands: [c] });
  }
  return out.length ? out : none;
}

/**
 * The plugins' actions that the app's menus offer for a thread or a pull request (command.list
 * with menu), kept up to date: a plugin turned on or off, or a pull request's checks that a
 * condition waits on. Pass null to read nothing.
 */
export function usePluginActions(target: PluginActionsTarget | null): PluginActions {
  const args = target && targetArgs(target);
  const { data, loading, error, code } = useResource("command.list", args && { menu: "thread" in args ? "thread" : "pr", ...args });
  const items = data?.items;
  const groups = useMemo(() => (items ? byPlugin(items) : none), [items]);
  return {
    groups, loading, ...(error !== undefined && { error }), ...(code !== undefined && { code }),
    run: (command) => args ? client.invoke("plugin.menu.run", { command: command.name, ...args }) : Promise.resolve({ ok: false, code: "invalid", error: "no thread or pull request" }),
  };
}
