/**
 * The plugins' actions for a thread or a pull request, as the app's own menus offer them under
 * Plugins ▸ (components/plugins/PluginsSubmenu.tsx): the read plugin.menu, and plugin.menu.run to
 * run one for that thread or pull request (usePluginActions.ts). A page that stands in for one of the
 * app's views drops `PluginsMenu` into its own menu, so the user keeps these actions; one that
 * draws its own uses `usePluginActions`.
 */
import { Fragment, type ReactNode } from "react";
import { ContextMenuItem, ContextMenuLabel, ContextMenuSeparator, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger } from "@/components/ui/context-menu";
import { DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "@/components/ui/dropdown-menu";
import type { PluginMenuCommand } from "./operations";
import type { PageResult } from "./result";
import { usePluginActions, type PluginActionsTarget } from "./usePluginActions";

const kits = {
  dropdown: { Sub: DropdownMenuSub, Trigger: DropdownMenuSubTrigger, Content: DropdownMenuSubContent, Label: DropdownMenuLabel, Item: DropdownMenuItem, Separator: DropdownMenuSeparator },
  context: { Sub: ContextMenuSub, Trigger: ContextMenuSubTrigger, Content: ContextMenuSubContent, Label: ContextMenuLabel, Item: ContextMenuItem, Separator: ContextMenuSeparator },
};

export interface PluginsMenuProps {
  /** The thread or the pull request whose actions it offers. */
  target: PluginActionsTarget;
  /** The menu it is in: a DropdownMenu (the default) or a ContextMenu of `@cf/ui`. */
  menu?: "dropdown" | "context";
  /** The submenu's trigger: "Plugins" if left out. */
  children?: ReactNode;
  /** Its items cannot be picked, such as while the page does something else. */
  disabled?: boolean;
  /**
   * Called when the user picks an action, with what runs it: to show its message, or to wrap it in
   * the page's own busy state. Without it the action just runs.
   */
  onRun?: (run: () => Promise<PageResult<null>>, command: PluginMenuCommand) => void;
}

/**
 * Plugins ▸, for a page's own DropdownMenu or ContextMenu: the actions that the app's menus offer
 * for the thread or the pull request, as they show them. One group for each plugin, its display
 * name over its actions in the plugin's order, a separator between groups, and "…" after an action
 * that asks first. Nothing at all while no plugin offers one.
 */
export function PluginsMenu({ target, menu = "dropdown", children = "Plugins", disabled, onRun }: PluginsMenuProps) {
  const { groups, run } = usePluginActions(target);
  if (groups.length === 0) return null;
  const kit = kits[menu];
  return (
    <kit.Sub>
      <kit.Trigger data-plugins-menu="">{children}</kit.Trigger>
      <kit.Content className="min-w-52" data-plugins-menu-items="">
        {groups.map((g, i) => (
          <Fragment key={g.plugin}>
            {i > 0 && <kit.Separator />}
            <kit.Label>{g.displayName}</kit.Label>
            {g.commands.map((c) => (
              <kit.Item key={c.name} data-command={c.name} disabled={disabled} onSelect={() => {
                const go = () => run(c);
                if (onRun) onRun(go, c);
                else void go();
              }}>
                {c.title || c.name}{c.confirm ? "…" : ""}
              </kit.Item>
            ))}
          </Fragment>
        ))}
      </kit.Content>
    </kit.Sub>
  );
}
