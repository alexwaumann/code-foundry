/**
 * command.list (internal/pageop command_list.go, internal/command commands_command_list.go):
 * every action and read by name, one of them in full, or what a menu of a thread or of a pull
 * request offers of the plugins' commands. The daemon's commands are its own answer, which
 * cmd/mockgen writes to mock/gen/command-catalog.json; the plugins' follow the plugins.
 */
import { ArgType } from "../src/gen/codefoundry/v1/command_pb";
import type { Command, CommandArgType, CommandArgument, CommandKind, CommandOwner, ReadTypes } from "../src/pagelib/operations";
import type { ChatAsker } from "./emberChatKept";
import { CATALOG, RENAMED } from "./gen";
import { goQuote, normalizePullRequestRef } from "./invoke";
import { pageReadFailed, pageReadRefused } from "./pageReadFailed";
import type { World } from "./world";

/** command.list's arguments. */
export type CommandListArgs = ReadTypes["command.list"][0];

const daemonCommands = new Map(CATALOG.items.map((c) => [c.name, c]));

const ARG_TYPES: Partial<Record<ArgType, CommandArgType>> = {
  [ArgType.STRING]: "string", [ArgType.BOOL]: "bool", [ArgType.INT]: "int", [ArgType.ENUM]: "enum", [ArgType.PATH]: "path",
};

/** A plugin's command as the registry has it (plugin commands.go): an action of the plugin's display name. */
function pluginCommand(c: ReturnType<World["listCommands"]>[number]): Command {
  // catalogArgs: the positional ones first.
  const args: CommandArgument[] = c.args.map((a) => ({
    name: a.name, type: ARG_TYPES[a.type] ?? "string",
    ...(a.description && { description: a.description }), ...(a.required && { required: true }), ...(a.positional && { positional: true }),
    values: [...(a.enumValues ?? [])], ...(a.defaultValue && { default: a.defaultValue }),
  }));
  args.sort((x, y) => Number(y.positional ?? false) - Number(x.positional ?? false));
  return {
    name: c.name, title: c.title, kind: "action", category: c.category, ...(c.requiresConfirmation && { confirm: true }),
    ...(c.description && { description: c.description }), args, result: [],
  };
}

/** Every command the registry has now, in full: the daemon's and the running plugins'. */
function registered(world: World): Command[] {
  const plugins = world.listCommands(undefined, true).filter((c) => !daemonCommands.has(c.name));
  return [...CATALOG.items, ...plugins.map(pluginCommand)];
}

/** The line of a command without what command gives in full. */
const listed = ({ description: _d, ...c }: Command): Command => ({ ...c, args: [], result: [] });

/** Registry.Catalog: the commands as command.list gives them, whoever asks. */
function catalog(world: World, { command: name = "", kind, all }: CommandListArgs): Command[] {
  const out = registered(world)
    .filter((c) => (name ? c.name === name : !c.internal || all))
    .filter((c) => !kind || c.kind === kind)
    .map((c) => (name ? c : listed(c)));
  if (name && out.length === 0) {
    if (registered(world).some((c) => c.name === name)) throw pageReadRefused(`${name} is not one of the ${kind ?? ""}s`);
    // Registry.WhyAbsent: a plugin's that does not run says what it needs, as Invoke does.
    const why = world.plugins.whyAbsent(name);
    if (why) throw pageReadFailed(why, "unavailable");
    throw pageReadRefused(`there is no command ${goQuote(name)}${RENAMED[name] ? `; ${RENAMED[name]}` : ""}`);
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** A menu and its item: a thread's id, or a pull request as owner/name#123. */
export interface MenuItem {
  menu: "thread" | "pr";
  item: string;
}

/** pageop.normalizeMenuItem, and a thread that there is (Deps.menuItem). */
export function menuItemOf(world: World, menu: "thread" | "pr", args: { thread?: unknown; repo?: unknown; number?: unknown }): MenuItem {
  const thread = typeof args.thread === "string" ? args.thread.trim() : "";
  const repo = typeof args.repo === "string" ? args.repo.trim() : "";
  const number = typeof args.number === "number" ? args.number : undefined;
  if (menu === "thread") {
    if (repo || number !== undefined) throw pageReadRefused("a thread's menu is thread, not repo and number");
    if (!thread) throw pageReadRefused("a thread's menu needs thread");
    if (!world.threads.has(thread)) throw pageReadFailed(`no thread ${goQuote(thread)}`, "not-found");
    return { menu, item: thread };
  }
  if (thread) throw pageReadRefused("a pull request's menu is repo with number, not thread");
  if (!repo || number === undefined) throw pageReadRefused("a pull request's menu needs repo, owner/name, with number");
  try {
    return { menu, item: normalizePullRequestRef(`${repo}#${String(number)}`) };
  } catch (err) {
    throw pageReadRefused((err as Error).message);
  }
}

/** Manager.Menu: the plugins' commands that the menu offers for the item, by plugin. */
export function menuCommands(world: World, { menu, item }: MenuItem): Command[] {
  return world.plugins.menu(menu, item);
}

/** The read command.list: Normalize, Keep for a page and a plugin, then Read. */
export function commandList(world: World, args: CommandListArgs, by: ChatAsker = {}): { items: Command[] } {
  const name = (args.command ?? "").trim();
  if (!args.menu && (args.thread || args.repo || args.number !== undefined)) throw pageReadRefused("thread, repo and number name the item of a menu: give menu too");
  if (args.menu && (name || args.all)) throw pageReadRefused("a menu offers the plugins' commands: not with command or all");
  if (args.menu) {
    const items = menuCommands(world, menuItemOf(world, args.menu, args)).filter((c) => !args.kind || c.kind === args.kind);
    return { items };
  }
  // Keep: what is internal is the app's, the user's or Ember's alone.
  if (by.outside && name && daemonCommands.get(name)?.internal) throw pageReadRefused(`there is no command ${goQuote(name)} that a page or a plugin may call`);
  const items = catalog(world, { ...args, command: name });
  return { items: by.outside ? items.filter((c) => !c.internal) : items };
}

/** plural. */
const plural = (n: number, noun: string) => `${String(n)} ${noun}${n === 1 ? "" : "s"}`;

/** formatCatalog: a line for each command, its name, whether it is a read and its title. */
export function formatCatalog(items: readonly Command[], kind: CommandKind | ""): string {
  const reads = items.filter((c) => c.kind === "read").length;
  let head: string;
  if (kind === "") head = `${plural(items.length - reads, "action")} and ${plural(reads, "read")} (R: a read, W: --watch follows it).`;
  else if (kind === "read") head = `${plural(reads, "read")} (W: --watch follows it).`;
  else head = `${plural(items.length, "action")}.`;
  const lines = items.map((c) => {
    const mark = c.kind === "read" ? (c.watch ? " (RW)" : " (R)") : "";
    return `${c.name}${mark}: ${c.title}${c.internal ? ` (internal: ${c.internal})` : ""}`;
  });
  return [`${head} One in full: code-foundry command list <name>.`, ...lines].join("\n");
}

/** ownerWords. */
const OWNER_WORDS: Record<CommandOwner | "", string> = {
  "": "anybody: the window, the user's terminal, threads, pages and plugins",
  window: "only the app's window",
  user: "only the user, in the window or a terminal of theirs",
  ember: "only Ember and the user",
  search: "only the agent search it belongs to",
  undo: "only undo run, as the way back of the change it recorded",
};

/** argWords: a line for an argument, its flag and value, then what it is. */
function argWords(a: CommandArgument): string {
  let flag = `--${a.name}`;
  if (a.type === "enum") flag += ` ${a.values.join("|")}`;
  else if (a.type !== "bool") flag += ` <${a.type}>`;
  const notes = [
    a.positional && "or as a word", a.required && "required", a.repeatable && "several",
    a.default && `default ${a.default}`, a.commandLine && "command line only",
  ].filter(Boolean);
  return `${flag}${notes.length > 0 ? ` (${notes.join(", ")})` : ""}${a.description ? `: ${a.description}` : ""}`;
}

/** formatCommand: one command in full. */
export function formatCommand(c: Command): string {
  const kind = c.kind === "read" ? (c.watch ? "a read that --watch follows" : "a read") : "an action";
  let who = `Who may call it: ${OWNER_WORDS[c.internal ?? ""]}.`;
  if (c.confirm) who += " It asks first, as before something is deleted: --yes answers.";
  if (c.asks) who += " From a thread or a page it can wait for the user's yes.";
  const lines = [`${c.name}: ${c.title} (${kind}, in ${c.category})`, ...(c.description ? [c.description] : []), who];
  if (c.args.length) lines.push("Arguments:", ...c.args.map((a) => `  ${argWords(a)}`));
  if (c.result.length) lines.push(`Fields of --json (--select): ${c.result.join(", ")}`);
  return lines.join("\n");
}

/** formatMenu: each plugin's display name, then its commands with the argument that takes the item. */
export function formatMenu(items: readonly Command[]): string {
  if (items.length === 0) return "no plugin command is offered here";
  const out: string[] = [];
  items.forEach((c, i) => {
    if (i === 0 || items[i - 1]?.plugin !== c.plugin) {
      if (i > 0) out.push("");
      out.push(c.category);
    }
    out.push(`  ${c.name}  ${c.title}${c.confirm ? "…" : ""} (--${c.arg ?? ""})${c.unavailable ? `: not available yet, ${c.unavailable}` : ""}`);
  });
  return out.join("\n");
}
