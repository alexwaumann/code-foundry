/**
 * plugin.menu.run (internal/pageop command_list.go, internal/store/plugin menus.go): running
 * one of the commands that command.list with menu offers for a thread or a pull request, as the
 * app's menus do.
 */
import { create } from "@bufbuild/protobuf";
import { UiContextSchema, type CallOrigin } from "../src/gen/codefoundry/v1/command_pb";
import type { Command } from "../src/pagelib/operations";
import { menuCommands, menuItemOf, type MenuItem } from "./commandList";
import { pageReadFailed, pageReadRefused } from "./pageReadFailed";
import type { World } from "./world";

/** Deps.menuRun: the command, and the item of the menu that thread, or repo and number, name. */
export function menuRunItem(world: World, args: Record<string, unknown>): { command: string; item: MenuItem } {
  const command = typeof args.command === "string" ? args.command.trim() : "";
  if (!command.startsWith("plugin.")) throw pageReadRefused("command is a plugin's, plugin.<plugin>.<command>, as command.list gives it");
  const thread = typeof args.thread === "string" ? args.thread.trim() : "";
  const repo = typeof args.repo === "string" ? args.repo.trim() : "";
  if (thread && (repo || args.number !== undefined)) throw pageReadRefused("give thread, or repo with number, not both");
  if (!thread && !repo && args.number === undefined) throw pageReadRefused("give thread, or repo with number");
  return { command, item: menuItemOf(world, thread ? "thread" : "pr", args) };
}

/** Manager.menuContext: the thread's with its place, the pull request's alone. */
export function menuContext(world: World, { menu, item }: MenuItem, origin: CallOrigin) {
  if (menu === "pr") return create(UiContextSchema, { activePullRequest: item, origin });
  const t = world.threads.get(item);
  return create(UiContextSchema, { activeThreadId: item, activeProjectId: t?.projectId ?? "", activeWorktreePath: t?.worktreePath ?? "", activeWorkspaceId: t?.workspaceId ?? "", origin });
}

/** Manager.offered: the command as the menu offers it for the item now, or why it is not. */
export function offered(world: World, it: MenuItem, command: string): Command {
  const c = menuCommands(world, it).find((x) => x.name === command);
  if (!c) throw pageReadFailed(`${command} is not offered for ${it.menu === "thread" ? "this thread" : "this pull request"}`, "not-found");
  if (c.unavailable) throw pageReadFailed(`${command} is not available yet: ${c.unavailable}`, "unavailable");
  return c;
}
