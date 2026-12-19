import { ContextMenuSeparator } from "@/components/ui/context-menu";
import type { PluginMenuTarget } from "@/api/pluginMenu";
import { tabMenuKit } from "@/components/thread/menuKit";
import { usePluginMenu } from "@/stores/pluginMenus";
import type { TabEntry } from "@/stores/layout";
import { PluginsSubmenu } from "./PluginsSubmenu";

/**
 * Plugins ▸ near the top of a tab's context menu (components/shell/PaneTabStrip.tsx), for a tab
 * about one thread or one pull request (ShellSurface.useMenuTarget): the same submenu as that
 * thread's or pull request's own menus, then a separator before the items that follow. Nothing at
 * all when the tab is about neither, or no plugin offers an action for it.
 */
export function TabPluginsItems({ tab, useTarget }: { tab: TabEntry; useTarget: (tab: TabEntry) => PluginMenuTarget | null }) {
  const target = useTarget(tab);
  return target ? <TargetItems target={target} /> : null;
}

function TargetItems({ target }: { target: PluginMenuTarget }) {
  const offered = usePluginMenu(target).length > 0;
  return (
    <>
      <PluginsSubmenu menu={target.kind} item={target.kind === "thread" ? target.id : target.ref} kit={tabMenuKit} testId="tab-menu-plugins" />
      {offered && <ContextMenuSeparator />}
    </>
  );
}
