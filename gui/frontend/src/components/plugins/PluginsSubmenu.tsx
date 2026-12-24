import { Fragment, useEffect, type ReactNode } from "react";
import type { PluginMenuTarget } from "@/api/pluginMenu";
import type { MenuKit } from "@/components/thread/menuKit";
import { loadPluginMenu, runPluginMenuCommand, usePluginMenu } from "@/stores/pluginMenus";

/**
 * Plugins ▸ in a thread's menus (after Move to space) and a pull request's ⋯ menu (after Link
 * to thread): the plugin commands the daemon offers for this thread or pull request
 * (plugin.menu), one group per plugin by display name, its name as the group's label, then
 * its commands in the manifest's order, a separator between groups. An item is the command's
 * title, with "…" when it asks first; picking one runs it for the menu's item
 * (runPluginMenuCommand). Asks again each time the menu opens; with nothing offered there is no
 * Plugins item at all. `item` is the thread's id (menu "thread") or the pull request's
 * owner/name#123 (menu "pr"); `trigger` is the sub-trigger's content (the pull request menu's
 * rows wrap their text); `testId` the sub-trigger's test id, its list's with "-commands".
 */
export function PluginsSubmenu({ menu, item, kit, trigger, testId = "menu-plugins" }: { menu: PluginMenuTarget["kind"]; item: string; kit: MenuKit; trigger?: ReactNode; testId?: string }) {
  const target: PluginMenuTarget = menu === "thread" ? { kind: "thread", id: item } : { kind: "pr", ref: item };
  const groups = usePluginMenu(target);
  useEffect(() => {
    let close = () => {};
    const closed = new Promise<void>((resolve) => {
      close = resolve;
    });
    void loadPluginMenu(menu === "thread" ? { kind: "thread", id: item } : { kind: "pr", ref: item }, closed);
    return () => {
      close();
    };
  }, [menu, item]);
  if (groups.length === 0) return null;
  return (
    <kit.Sub>
      <kit.SubTrigger data-testid={testId}>{trigger ?? "Plugins"}</kit.SubTrigger>
      <kit.SubContent className="min-w-52" data-testid={`${testId}-commands`}>
        {groups.map((g, i) => (
          <Fragment key={g.plugin}>
            {i > 0 && <kit.Separator />}
            <kit.Label>{g.displayName}</kit.Label>
            {g.commands.map((c) => (
              <kit.Item
                key={c.name}
                data-testid="menu-plugin-command"
                data-command={c.name}
                onSelect={() => {
                  void runPluginMenuCommand(target, c);
                }}
              >
                {c.title}
                {c.confirm ? "…" : ""}
              </kit.Item>
            ))}
          </Fragment>
        ))}
      </kit.SubContent>
    </kit.Sub>
  );
}
