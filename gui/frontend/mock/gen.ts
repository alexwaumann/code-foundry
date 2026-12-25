/**
 * What the mock reads from the real daemon instead of copying by hand: the command registry
 * and the settings schema, exactly as a fresh daemon answers CommandService.List and
 * SettingsService.GetSchema. cmd/mockgen writes mock/gen/*.json (`make mockgen`, part of
 * `make gen`); nothing here is edited by hand, so a command's title, description, args,
 * default chords and flags, and a setting's every attribute, cannot drift from the daemon's.
 *
 * The mock still owns what depends on state: whether a command is available, what it does,
 * the user's themes in the theme slots, and a plugin's commands (which the daemon registers
 * when the plugin starts, so they are in no generated file).
 */
import { readFileSync } from "node:fs";
import { fromJson, type JsonValue } from "@bufbuild/protobuf";
import { ListCommandsResponseSchema, type Command } from "../src/gen/codefoundry/v1/command_pb";
import type { Capabilities } from "../src/pagelib/operations";
import { GetSettingsSchemaResponseSchema, type SettingField, type SettingGroup, type SettingPage } from "../src/gen/codefoundry/v1/settings_pb";

function read(name: string): JsonValue {
  return JSON.parse(readFileSync(new URL(`./gen/${name}`, import.meta.url), "utf8")) as JsonValue;
}

/** Every command the daemon registers at startup, in its List order (category, title, name). */
export const DAEMON_COMMANDS: readonly Command[] = fromJson(ListCommandsResponseSchema, read("commands.json")).commands;

const byName = new Map(DAEMON_COMMANDS.map((c) => [c.name, c]));

/** The daemon's command of that name: undefined for a plugin's, which only a running plugin registers. */
export function daemonCommand(name: string): Command | undefined {
  return byName.get(name);
}

/** One arg's part of what the registry declares beyond the listing (cmd/mockgen DeclaredArg). */
export interface DeclaredArg {
  /** ArgSpec.Context: the context field the arg defaults from and stands in for. */
  context?: "terminal" | "thread" | "project" | "worktree" | "pr";
  /** ArgSpec.Required as declared: the listing sends a required context-bound arg as not required. */
  required?: boolean;
  /** ArgSpec.ID: the kind of id it holds, a key of ID_KINDS. */
  id?: string;
  idList?: boolean;
  /** ArgSpec.EnumFunc / EnumMiss: the daemon computes the choices, or a miss's refusal, when asked. */
  enumFunc?: boolean;
  enumMiss?: boolean;
  /** ArgSpec.AllowEmpty: an empty value counts as given. */
  allowEmpty?: boolean;
  /** ArgSpec.ShowSize: an unnamed caller's question shows the value's size. */
  showSize?: boolean;
  /** ArgSpec.Internal: only the app's window sets it, or only the answer to a question carries it back. */
  internal?: "window" | "question";
}

/** One command's part (cmd/mockgen DeclaredCommand). */
export interface DeclaredCommand {
  /** Command.Confirm: the confirmation template; set, the command asks. */
  confirm?: string;
  confirmLabel?: string;
  confirmTone?: string;
  /** Command.BindConfirm: the arg the confirmation fills in with a digest of its message. */
  bindConfirm?: string;
  /** Command.Consent: a yes up front leaves it asked. */
  consent?: boolean;
  /** Command.SpeaksForUser: a thread's or a page's call asks the user with the confirm question, in every thread (mock/requests.ts forUser). */
  speaksForUser?: boolean;
  /**
   * Command.Internal: only the app's window runs it (window, and question for the answer to one),
   * only the agent search it belongs to, only the user, or only Ember and the user.
   */
  internal?: "window" | "question" | "search" | "user" | "ember";
  noKeybinding?: boolean;
  keybindingsYield?: boolean;
  /** The funcs the Go Command sets, which follow state and so are the mock entry's to supply. */
  computed?: ("when" | "whyUnavailable" | "title" | "confirm" | "confirmLabel" | "confirmIf" | "confirmBind" | "callDetail" | "callersOwn")[];
  args?: Record<string, DeclaredArg>;
  /** The Go Rows with something beyond the listing, by their call (cmd/mockgen DeclaredRow). */
  rows?: Record<string, { noKeybinding?: boolean; keybindingsYield?: boolean; computed?: ("when" | "title")[] }>;
}

const declared = read("commands-declared.json") as unknown as {
  commands: Record<string, DeclaredCommand>;
  idKinds: Record<string, { prefixes: string[]; noun: string }>;
  minIdSuffix: number;
};

/** What the daemon declares about a command beyond its listing: undefined for a plugin's. */
export function declaredCommand(name: string): DeclaredCommand | undefined {
  return declared.commands[name];
}

/** resolve.go idKinds: each id kind's prefixes (none for one given by reference) and its noun in errors. */
export const ID_KINDS = declared.idKinds as Record<"thread" | "run" | "subscription" | "terminal" | "emberTask" | "project" | "tab" | "pane" | "paneOrSplit" | "tabOrPane" | "space" | "draft" | "notification" | "artifact" | "request", { prefixes: string[]; noun: string }>;

/** command.MinIDSuffix. */
export const MIN_ID_SUFFIX = declared.minIdSuffix;

/** A command whose title the daemon computes when asked (Command.DynamicTitle): the mock's own title stands. */
export function titleFollowsState(command: string): boolean {
  return declared.commands[command]?.computed?.includes("title") ?? false;
}

/** An arg whose choices the daemon computes when asked (ArgSpec.EnumFunc): the mock's own choices stand. */
export function enumFollowsState(command: string, arg: string): boolean {
  return declared.commands[command]?.args?.[arg]?.enumFunc ?? false;
}

const schema = fromJson(GetSettingsSchemaResponseSchema, read("settings-schema.json"));

const KEYBINDING_PREFIX = "keybindings.";

/** settings.Groups: the file's groups in order. */
export const SETTING_GROUPS: readonly SettingGroup[] = schema.groups;

/** The daemon's fields less the keybinding ones, which follow the commands registered now (plugins' included). */
export const STATIC_SETTING_FIELDS: readonly SettingField[] = schema.fields.filter((f) => !f.key.startsWith(KEYBINDING_PREFIX));

/** settings.Pages in order; the keybindings page's sections follow the commands registered now. */
export const SETTING_PAGES: readonly SettingPage[] = schema.pages;

/** One group of daemon.capabilities' index (command.CapabilityRow). */
export interface CapabilityRow {
  name: string;
  count?: number;
  description: string;
  error?: string;
}

/**
 * daemon.capabilities as a daemon of this build with no backends answers it (cmd/mockgen
 * Capabilities): the index's groups, each group's --group text, and the page read
 * daemon.capabilities without its commands, which follow the plugins. A group whose backend
 * mockgen has not (settings) is left out of texts.
 */
export const CAPABILITIES = read("capabilities.json") as unknown as { groups: CapabilityRow[]; texts: Record<string, string>; read: Capabilities };

/** One resource as data.list has it with --paths (internal/command commands_data.go). */
export interface DataResource {
  name: string;
  doc: string;
  watch: boolean;
  args: { name: string; type: string; optional?: boolean; doc?: string }[];
  paths: string[];
}

/** data.list's answers, and why an operation is no resource or cannot be watched (cmd/mockgen DataResources). */
export const DATA = read("data-resources.json") as unknown as {
  text: string; resources: DataResource[]; texts: Record<string, string>; refused: Record<string, string>; unwatched: Record<string, string>;
};

/** The host facts a plugin's when clause may name (plugin.HostFactNames), sorted. */
export const HOST_FACTS = read("plugin-facts.json") as string[];

/** What the daemon says of a command's name from before 1.0.0, or of an argument's (command.WhyGone). */
export const RENAMED = read("renamed.json") as Record<string, string>;

/** The names a manifest may not use, and hostkit.NameRule for the others (cmd/mockgen pluginNames). */
export const PLUGIN_NAMES = read("plugin-names.json") as unknown as { rule: string; reserved: string[]; reservedArgs: string[] };
