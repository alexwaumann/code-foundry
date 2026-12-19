/**
 * plugin.menu: the plugin commands a thread's or a pull request's menu offers for that thread
 * or pull request (a manifest command's `menus`), by plugin, as the daemon evaluates them for
 * the item and not for what the window has open.
 */
import { invokeCommand, type UiContextView } from "./command";
import { daemon, type DaemonConnection } from "./endpoint";

/** What a Plugins ▸ submenu is for: a thread (its id), or a pull request (owner/name#123). */
export type PluginMenuTarget = { kind: "thread"; id: string } | { kind: "pr"; ref: string };

/** One plugin command a menu offers (pageapi.PluginMenuCommand). */
export interface PluginMenuCommandView {
  /** plugin.<plugin>.<command>: what picking it runs. */
  name: string;
  title: string;
  /** It asks before it runs: its item shows "…". */
  confirm: boolean;
  /** The arg that takes the item: the thread's id or the pull request's ref. */
  arg: string;
  /** False while its condition waits on the pull request's checks: run then, it says why. */
  available: boolean;
}

/** One plugin's commands in a menu (pageapi.PluginMenuGroup). */
export interface PluginMenuGroupView {
  plugin: string;
  displayName: string;
  commands: PluginMenuCommandView[];
}

/** The key a target's menu is kept under. */
export function pluginMenuKey(t: PluginMenuTarget): string {
  return t.kind === "thread" ? `thread:${t.id}` : `pr:${t.ref}`;
}

/** plugin.menu's args for a target: --thread, or --repo with --number. */
export function pluginMenuArgs(t: PluginMenuTarget): Record<string, string> {
  if (t.kind === "thread") return { thread: t.id };
  const i = t.ref.lastIndexOf("#");
  return { repo: t.ref.slice(0, i), number: t.ref.slice(i + 1) };
}

/** plugin.menu's JSON ({groups}, pageapi.PluginMenuList) as view models; groups or commands it cannot read are left out. */
export function parsePluginMenu(json: string): PluginMenuGroupView[] {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return [];
  }
  const groups = raw && typeof raw === "object" ? (raw as { groups?: unknown }).groups : undefined;
  if (!Array.isArray(groups)) return [];
  const out: PluginMenuGroupView[] = [];
  for (const g of groups as unknown[]) {
    if (!g || typeof g !== "object") continue;
    const { plugin, displayName, commands } = g as Record<string, unknown>;
    if (typeof plugin !== "string" || !Array.isArray(commands)) continue;
    const cmds: PluginMenuCommandView[] = [];
    for (const c of commands as unknown[]) {
      if (!c || typeof c !== "object") continue;
      const { name, title, confirm, arg, available } = c as Record<string, unknown>;
      if (typeof name !== "string" || typeof arg !== "string" || arg === "") continue;
      cmds.push({ name, title: typeof title === "string" && title ? title : name, confirm: confirm === true, arg, available: available !== false });
    }
    if (cmds.length > 0) out.push({ plugin, displayName: typeof displayName === "string" && displayName ? displayName : plugin, commands: cmds });
  }
  return out;
}

/** What target's menu offers of the plugins' commands; ctx is the window's (the answer does not depend on it). */
export async function fetchPluginMenu(t: PluginMenuTarget, ctx: UiContextView, conn: DaemonConnection = daemon): Promise<PluginMenuGroupView[]> {
  const res = await invokeCommand("plugin.menu", ctx, pluginMenuArgs(t), conn);
  return parsePluginMenu(res.resultJson);
}
