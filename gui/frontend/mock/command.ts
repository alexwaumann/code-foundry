/**
 * A command as the mock's registry holds it (World.registry and mock/areas): what the daemon
 * declares about it, which mock/gen.ts supplies for every command the daemon registers, and
 * what the mock does with it.
 */
import type { ArgType, UiContext } from "../src/gen/codefoundry/v1/command_pb";
import { daemonCommand, declaredCommand, enumFollowsState, titleFollowsState, type DeclaredCommand } from "./gen";
import type { InvokeOut } from "./gitops";
import type { CallContext } from "./invoke";
import type { MockAsk } from "./requests";
import type { ConsentParts } from "./pluginManifests";

export interface ArgDef {
  name: string;
  type: ArgType;
  required: boolean;
  description: string;
  enumValues?: string[];
  defaultValue?: string;
  positional?: boolean;
  /** Like the daemon's ArgSpec.default_to_thread_env: the CLI (and a page's bridge) sends the caller's thread. */
  defaultToThreadEnv?: boolean;
  /** ArgSpec.thread_env_unless: the args that, given, keep defaultToThreadEnv from sending the thread. */
  threadEnvUnless?: string[];
  /**
   * ArgSpec.EnumMiss: the refusal of a value that is not one of an enum's, in place of the
   * list of them ("" falls back to the list). Only for an arg whose declaration says the
   * daemon computes one (commands-declared.json enumMiss).
   */
  enumMiss?: (value: string) => string;
  /** The rest of ArgSpec, filled from the daemon's registry (mock/gen.ts). */
  defaultToCwd?: boolean;
  fileOrStdin?: boolean;
  repeatable?: boolean;
  rest?: boolean;
  id?: boolean;
  contextBound?: boolean;
  /** ArgSpec.pick: what the palette picks for it where nothing in front names it. */
  pick?: string;
}

/** command.Row: one more call of a command, with a title, chords and a palette row of its own. */
export interface RowDef {
  /** The call as a person writes it (mock/call.ts). */
  call: string;
  args: Record<string, string>;
  title: string;
  description: string;
  category: string;
  keybindings: string[];
  noPalette?: boolean;
  noKeybinding?: boolean;
  keybindingsYield?: boolean;
  ask?: string[];
  /** Row.When: unset, wherever the command is available. */
  when?: (ctx: UiContext | undefined) => boolean;
  /** Row.DynamicTitle: the title in this context; "" keeps `title`. */
  dynamicTitle?: (ctx: UiContext | undefined) => string;
}

export interface CmdDef {
  name: string;
  title: string;
  category: string;
  description: string;
  keybindings: string[];
  /** Command.NoKeybinding and KeybindingsYield. */
  noKeybinding?: boolean;
  keybindingsYield?: boolean;
  args: ArgDef[];
  /** Command.Rows. A daemon command's are the daemon's, but for what follows state. */
  rows?: RowDef[];
  /** Command.DynamicTitle: the title in this context; "" keeps `title`. */
  dynamicTitle?: (ctx: UiContext | undefined) => string;
  /** Command.Ask: what the command itself asks for, of one with rows. A daemon command's is the daemon's. */
  ask?: string[];
  /**
   * Command.WhyUnavailable: why `when` is false, added to the refusal ("" adds nothing). It
   * sees the context `when` saw.
   */
  whyUnavailable?: (ctx: UiContext | undefined) => string;
  /** Command.WhenUnknown: `when` is false only because what it reads is not known yet, which passes: the refusal is then unavailable, not not-applicable. */
  whenUnknown?: (ctx: UiContext | undefined) => boolean;
  /**
   * The confirmation: the question alone, or the question and the text under it. For a daemon
   * command with a Confirm template the templates are the question and its detail, and this is
   * Command.DynamicConfirm: used only where the daemon computes one, and only when it returns a
   * question ("" keeps the templates). For a command without a template (a plugin's, or one whose
   * question the daemon's Run raises) it makes the command ask, with these words.
   */
  confirm?: (ctx: UiContext | undefined, args: Record<string, string>) => string | readonly [question: string, detail: string];
  /** Command.ConsentParts: the consent asked (message) in parts, undefined when they do not word it. */
  consentParts?: (ctx: UiContext | undefined, args: Record<string, string>, message: string) => ConsentParts | undefined;
  /** Command.ConfirmIf: whether this call needs the confirmation at all; unset, always. */
  confirmIf?: (ctx: UiContext | undefined, args: Record<string, string>) => boolean;
  /**
   * The confirm button's words. A daemon command's are its declared ConfirmLabel; a function
   * here is Command.DynamicConfirmLabel, used where the daemon computes one and it returns words.
   */
  confirmLabel?: string | ((ctx: UiContext | undefined, args: Record<string, string>) => string);
  /** Command.ConfirmTone for a command the daemon does not declare; a daemon command's is its own. */
  confirmTone?: "success";
  /**
   * Command.ConfirmBind: what the confirmation's bind carries in place of the digest of
   * its message, for a command whose declaration names a bind arg.
   */
  confirmBind?: (ctx: UiContext | undefined, args: Record<string, string>, message: string) => string;
  /** Command.CallDetail: what an unnamed caller's question adds to the call ("" adds nothing). */
  callDetail?: (ctx: UiContext | undefined, args: Record<string, string>) => string;
  /** Command.CallersOwn: a thread's or a page's call that is its own business, which speaks for the user and yet asks no more than the user's own. */
  callersOwn?: (ctx: UiContext | undefined, args: Record<string, string>) => boolean;
  /** Command.CardQuestion: a thread's card's own title and note, where they are not the user's question's ("" title: the question's). */
  cardQuestion?: (ctx: UiContext | undefined, args: Record<string, string>) => [title: string, note: string];
  /** Like the daemon's Command.read_only: it changes nothing (a page's bridge runs it without a click). */
  readOnly?: boolean;
  /** Like the daemon's Command.no_palette: the palette does not list it. */
  noPalette?: boolean;
  /** Like the daemon's Command.no_index: the agents' command index leaves it out. */
  noIndex?: boolean;
}

/**
 * A registry entry's command as the daemon declares it (mock/gen.ts): its title, description,
 * category, args, default chords and flags are the daemon's, whatever the entry wrote. The
 * entry keeps what follows state (a title or an arg's choices the daemon computes when
 * asked) and everything about a command only the mock has (a plugin's).
 */
export function asDaemonDeclares(cmd: CmdDef): CmdDef {
  const d = daemonCommand(cmd.name);
  if (!d) return cmd;
  const own = new Map(cmd.args.map((a) => [a.name, a]));
  const decl = declaredCommand(cmd.name);
  const ownRow = new Map(cmd.rows?.map((r) => [r.call, r]));
  return {
    ...cmd,
    // A computed title that says nothing leaves the declared one, as registry.go List does.
    title: titleFollowsState(d.name) ? cmd.title || d.title : d.title,
    description: d.description,
    category: d.category,
    keybindings: [...d.keybindings],
    noKeybinding: decl?.noKeybinding,
    keybindingsYield: decl?.keybindingsYield,
    rows: d.rows.map((r) => ({
      call: r.call,
      args: { ...r.args },
      title: ownRow.get(r.call)?.title || r.title,
      description: r.description,
      category: r.category,
      keybindings: [...r.keybindings],
      noPalette: r.noPalette,
      ask: [...r.ask],
      noKeybinding: decl?.rows?.[r.call]?.noKeybinding,
      keybindingsYield: decl?.rows?.[r.call]?.keybindingsYield,
      when: ownRow.get(r.call)?.when,
      dynamicTitle: ownRow.get(r.call)?.dynamicTitle,
    })),
    ask: [...d.ask],
    readOnly: d.readOnly,
    noPalette: d.noPalette,
    noIndex: d.noIndex,
    args: d.args.map((a) => ({
      name: a.name,
      type: a.type,
      required: a.required,
      description: a.description,
      enumValues: enumFollowsState(d.name, a.name) ? (own.get(a.name)?.enumValues ?? [...a.enumValues]) : [...a.enumValues],
      enumMiss: own.get(a.name)?.enumMiss,
      defaultValue: a.defaultValue,
      positional: a.positional,
      defaultToThreadEnv: a.defaultToThreadEnv,
      threadEnvUnless: a.threadEnvUnless.length > 0 ? [...a.threadEnvUnless] : undefined,
      defaultToCwd: a.defaultToCwd,
      fileOrStdin: a.fileOrStdin,
      repeatable: a.repeatable,
      rest: a.rest,
      id: a.id,
      contextBound: a.contextBound,
      ...(a.pick && { pick: a.pick }),
    })),
  };
}

/** settings.CommandInfos: the command and its rows, each with its own keybinding. */
export function callsOf(cmd: CmdDef): Omit<RowDef, "args" | "ask" | "when">[] {
  return [{ ...cmd, call: cmd.name }, ...(cmd.rows ?? [])];
}

/** Registry.List's order: category, title, name, compared as Go compares strings. */
export function listOrder(a: CmdDef, b: CmdDef): number {
  const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  return cmp(a.category, b.category) || cmp(a.title, b.title) || cmp(a.name, b.name);
}

/** One registry entry: the command, when it is available, and what running it does. */
export interface CommandEntry {
  cmd: CmdDef;
  /**
   * What the registry declares beyond the listing, for a command no generated file has: a
   * plugin's, which the store registers while the plugin is enabled (its context-bound and
   * id args, its confirm template). A daemon command's is mock/gen's.
   */
  declared?: DeclaredCommand;
  when: (ctx: UiContext | undefined) => boolean;
  /** Command.CallWhen; unset, wherever `when` holds. */
  callWhen?: (ctx: UiContext | undefined) => boolean;
  run: (ctx: UiContext | undefined, args: Record<string, string>) => string | Promise<InvokeOut>;
  /**
   * Command.Asks: what a sandboxed thread's call, or a page's, asks the user before it runs, and
   * what a yes carries out (mock/requests.ts); null when this call asks nothing.
   */
  asks?: (ctx: CallContext, args: Record<string, string>) => MockAsk | null;
  /**
   * Command.AskedAgain: what the yes of args was given for has changed since its question, so
   * nothing runs and the user is asked again (AskedAgain); a request is checked so before its
   * yes is carried out (World.askedAgainOf).
   */
  askedAgain?: (args: Record<string, string>) => boolean;
}

/** What an entry for a daemon command still has to say: the rest is the daemon's declaration. */
export interface VerbBehaviour extends Pick<CmdDef, "dynamicTitle" | "whyUnavailable" | "whenUnknown" | "confirm" | "consentParts" | "confirmIf" | "confirmLabel" | "confirmBind" | "callDetail" | "callersOwn" | "cardQuestion"> {
  /** ArgSpec.EnumFunc and EnumMiss, by arg: the choices and the refusal the daemon computes when asked. */
  enums?: Record<string, { values?: () => string[]; miss?: (value: string) => string }>;
  /** Command.When: unset, always available. */
  when?: CommandEntry["when"];
  /** Command.CallWhen: whether the call without arguments is offered (a key, the palette) where `when` holds. */
  callWhen?: CommandEntry["when"];
  /** What a row computes when asked (Row.When, Row.DynamicTitle), by its call. */
  rows?: Record<string, { when?: CommandEntry["when"]; title?: string; dynamicTitle?: RowDef["dynamicTitle"] }>;
  run: CommandEntry["run"];
  asks?: CommandEntry["asks"];
  askedAgain?: CommandEntry["askedAgain"];
}

/**
 * The entry of a command the daemon registers: its name and what it does here. The title,
 * description, category, args, chords and flags come from the daemon's declaration, so they
 * are not written again.
 */
export function verb(name: string, behaviour: VerbBehaviour): CommandEntry {
  if (!daemonCommand(name)) throw new Error(`${name} is not a command the daemon registers (mock/gen/commands.json; make mockgen)`);
  const { when, callWhen, run, enums, rows, asks, askedAgain, ...rest } = behaviour;
  // asDaemonDeclares keeps an own arg only for what the daemon computes: its choices and its miss.
  const args = Object.entries(enums ?? {}).map(([arg, e]) => ({ name: arg, type: 0 as ArgType, required: false, description: "", enumValues: e.values?.(), enumMiss: e.miss }));
  const ownRows = Object.entries(rows ?? {}).map(([call, r]) => ({ call, args: {}, description: "", category: "", keybindings: [], title: r.title ?? "", when: r.when, dynamicTitle: r.dynamicTitle }));
  return {
    cmd: asDaemonDeclares({ name, title: "", category: "", description: "", keybindings: [], args, rows: ownRows, ...rest }),
    when: when ?? (() => true),
    ...(callWhen && { callWhen }),
    run,
    ...(asks ? { asks } : {}),
    ...(askedAgain ? { askedAgain } : {}),
  };
}
