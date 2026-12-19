/**
 * plugin.menu and plugin.menu.run (internal/pageop plugin_menu.go, internal/store/plugin
 * menus.go): what a thread's or a pull request's menu offers of the plugins' commands, and
 * running one of them for that thread or pull request as the app's menus do.
 */
import { create } from "@bufbuild/protobuf";
import { UiContextSchema, type CallOrigin } from "../src/gen/codefoundry/v1/command_pb";
import { goQuote, normalizePullRequestRef } from "./invoke";
import { pageReadFailed, pageReadRefused } from "./pageReadFailed";
import type { PluginMenuCommandJSON, PluginMenuGroupJSON } from "./pluginManifests";
import type { World } from "./world";

type Args = Record<string, unknown>;

/** A menu and its item: a thread's id, or a pull request as owner/name#123. */
export interface MenuItem {
  menu: "thread" | "pull-request";
  item: string;
}

/** pageop.normalizeMenuItem, and a thread that there is (Deps.menuItem). */
export function menuItemOf(world: World, args: Args): MenuItem {
  const thread = typeof args.thread === "string" ? args.thread.trim() : "";
  const repo = typeof args.repo === "string" ? args.repo.trim() : "";
  const number = typeof args.number === "number" ? args.number : undefined;
  if (thread && (repo || number !== undefined)) throw pageReadRefused("give thread, or repo with number, not both");
  if (thread) {
    if (!world.threads.has(thread)) throw pageReadFailed(`no thread ${goQuote(thread)}`, "not-found");
    return { menu: "thread", item: thread };
  }
  if (!repo && number === undefined) throw pageReadRefused("give thread, or repo with number");
  if (!repo || number === undefined) throw pageReadRefused("a pull request is repo, owner/name, with number");
  try {
    return { menu: "pull-request", item: normalizePullRequestRef(`${repo}#${String(number)}`) };
  } catch (err) {
    throw pageReadRefused((err as Error).message);
  }
}

/** plugin.menu's result. */
export function pluginMenuList(world: World, args: Args): { groups: PluginMenuGroupJSON[] } {
  const { menu, item } = menuItemOf(world, args);
  return { groups: world.plugins.menu(menu, item) };
}

/** Manager.menuContext: the thread's with its place, the pull request's alone. */
export function menuContext(world: World, { menu, item }: MenuItem, origin: CallOrigin) {
  if (menu === "pull-request") return create(UiContextSchema, { activePullRequest: item, origin });
  const t = world.threads.get(item);
  return create(UiContextSchema, { activeThreadId: item, activeProjectId: t?.projectId ?? "", activeWorktreePath: t?.worktreePath ?? "", activeWorkspaceId: t?.workspaceId ?? "", origin });
}

/** Manager.offered: the command as plugin.menu offers it for the item now, or why it is not. */
export function offered(world: World, { menu, item }: MenuItem, command: string): PluginMenuCommandJSON {
  for (const g of world.plugins.menu(menu, item)) {
    const c = g.commands.find((x) => x.name === command);
    if (!c) continue;
    if (!c.available) throw pageReadFailed(`${command} is not available yet: ${c.reason ?? ""}`, "unavailable");
    return c;
  }
  throw pageReadFailed(`${command} is not offered for ${menu === "thread" ? "this thread" : "this pull request"}`, "not-found");
}
