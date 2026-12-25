/**
 * command.list with a menu: the plugin commands a thread's or a pull request's menu offers for
 * that thread or pull request (a manifest command's `menus`), by plugin, as the daemon evaluates
 * them for the item and not for what the window has open.
 */
import { invokeCommand, type UiContextView } from "./command";
import { daemon, type DaemonConnection } from "./endpoint";

/** What a Plugins ▸ submenu is for: a thread (its id), or a pull request (owner/name#123). */
export type PluginMenuTarget = { kind: "thread"; id: string } | { kind: "pr"; ref: string };

/** One plugin command a menu offers (pageapi.Command). */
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

/** One plugin's commands in a menu, under its display name. */
export interface PluginMenuGroupView {
  plugin: string;
  displayName: string;
  commands: PluginMenuCommandView[];
}

/** The key a target's menu is kept under. */
export function pluginMenuKey(t: PluginMenuTarget): string {
  return t.kind === "thread" ? `thread:${t.id}` : `pr:${t.ref}`;
}

/** command.list's args for a target's menu: --menu thread --thread, or --menu pr --repo --number. */
export function pluginMenuArgs(t: PluginMenuTarget): Record<string, string> {
  if (t.kind === "thread") return { menu: "thread", thread: t.id };
  const i = t.ref.lastIndexOf("#");
  return { menu: "pr", repo: t.ref.slice(0, i), number: t.ref.slice(i + 1) };
}

/**
 * command.list's JSON for a menu ({items}, pageapi.Commands, by plugin) as a group for each plugin;
 * commands it cannot read are left out.
 */
export function parsePluginMenu(json: string): PluginMenuGroupView[] {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return [];
  }
  const items = raw && typeof raw === "object" ? (raw as { items?: unknown }).items : undefined;
  if (!Array.isArray(items)) return [];
  const out: PluginMenuGroupView[] = [];
  for (const c of items as unknown[]) {
    if (!c || typeof c !== "object") continue;
    const { name, title, confirm, arg, unavailable, plugin, category } = c as Record<string, unknown>;
    if (typeof name !== "string" || typeof plugin !== "string" || typeof arg !== "string" || arg === "") continue;
    const command = { name, title: typeof title === "string" && title ? title : name, confirm: confirm === true, arg, available: !unavailable };
    const last = out.at(-1);
    if (last?.plugin === plugin) last.commands.push(command);
    else out.push({ plugin, displayName: typeof category === "string" && category ? category : plugin, commands: [command] });
  }
  return out;
}

/** What target's menu offers of the plugins' commands; ctx is the window's (the answer does not depend on it). */
export async function fetchPluginMenu(t: PluginMenuTarget, ctx: UiContextView, conn: DaemonConnection = daemon): Promise<PluginMenuGroupView[]> {
  const res = await invokeCommand("command.list", ctx, pluginMenuArgs(t), conn);
  return parsePluginMenu(res.resultJson);
}
