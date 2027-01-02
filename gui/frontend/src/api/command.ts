import { create } from "@bufbuild/protobuf";
import { ConnectError } from "@connectrpc/connect";
import {
  ArgType,
  CallOrigin,
  CommandService,
  ConfirmationRequiredSchema,
  UiContextSchema,
  type ArgSpec,
  type Command,
  type UiContext,
} from "@/gen/codefoundry/v1/command_pb";
import type { PageFailure } from "@/pagelib/result";
import { daemon, type DaemonConnection } from "./endpoint";
import { pageFailure } from "./pageFailure";
import { undoOf, type UndoView } from "./undo";

export type ArgTypeView = "string" | "bool" | "int" | "enum" | "path";

export interface ArgSpecView {
  name: string;
  type: ArgTypeView;
  required: boolean;
  description: string;
  enumValues: string[];
  defaultValue: string;
  /** The CLI sends $CODE_FOUNDRY_THREAD when the flag is not given (a page's bridge sends its thread). */
  defaultToThreadEnv?: boolean;
  /** The args that, given, keep defaultToThreadEnv from sending the thread (ArgSpec.thread_env_unless). */
  threadEnvUnless?: string[];
  /** The CLI sends its working directory when the flag is not given (a page's bridge sends its thread's checkout). */
  defaultToCwd?: boolean;
  /** What the arg names, when the palette picks it where nothing in front names it (ArgSpec.pick): "project", "workspace". */
  pick?: string;
}

/**
 * A command, or one of its rows (Command.rows): one more call of it, with args, a title, chords and
 * a place in the palette of its own. A row's `call` and `given` say which; the rest is its command's.
 */
export interface CommandView {
  name: string;
  /** A row's call as a person writes it, "pane.focus left": what names it in the settings (callOf). Absent: the command itself. */
  call?: string;
  /** The args a row gives. */
  given?: Record<string, string>;
  /** Optional args the palette asks for; present on a command with rows (its own ask), and on its rows: they say it, not the arg's type. */
  asks?: string[];
  title: string;
  description: string;
  category: string;
  args: ArgSpecView[];
  keybindings: string[];
  available: boolean;
  /** Invoke asks for confirmation first (FailedPrecondition + ConfirmationRequired). */
  requiresConfirmation?: boolean;
  /** The command only reads (Command.read_only): a page's bridge runs it without a click. */
  readOnly?: boolean;
  /** The palette does not list it (Command.no_palette): a query, a model/CLI verb, or an opaque-id prompt. */
  noPalette?: boolean;
  /** It answers for the user (Command.answers_for_user): no chord pressed in a page runs it (keys/frameKeys.ts). */
  answersForUser?: boolean;
  /** The palette's "Title…" row of the command (palette/subjectPicks): the arg it picks first, and the command's own title. */
  picks?: { arg: string; title: string };
}

/** A destructive command waiting for the user's yes (ConfirmationRequired detail). */
export interface ConfirmationView {
  command: string;
  /** The command's title, for the confirm button's words when it names none. */
  title: string;
  /** The question alone ("Remove “Fix resize race”?"), the dialog's title. */
  message: string;
  /** The text under the question; absent or "" for none. Paragraphs are a blank line apart, and "- " lines a list. */
  detail?: string;
  /**
   * A second-stage confirmation's args (deleting uncommitted work: { force: "true" }):
   * on yes, invoke again with them merged over the original args. Absent on a
   * command's own (first) confirmation.
   */
  args?: Record<string, string>;
  /**
   * Args a command's own confirmation binds the yes to (plugin consent: the digest of
   * the text shown): on yes, invoke again with them merged. Not a second stage, so the
   * command's own presenter still asks.
   */
  bind?: Record<string, string>;
  /** What the command already did, the result when the user declines a second stage. */
  declined?: InvokeResultView;
  /** The confirm button's words when the command names them ("Forget all"). */
  confirmLabel?: string;
  /** How the question looks: absent, a warning; "success", a step forward (a merge); "neutral", a change that loses nothing. */
  tone?: ConfirmTone;
  /** A plugin's consent in parts, when they word the message: the consent dialog lays them out. */
  consent?: PluginConsentView;
}

/** The question a plugin is added with, in parts (PluginConsent). */
export interface PluginConsentView {
  /** What the plugin's author calls it. */
  name: string;
  version: string;
  /** Where its package comes from: "the registry https://…", "the folder ~/src/x"; "" when not known. */
  source: string;
  /** What it runs as the user; empty for a plugin with pages only. */
  program: string[];
  /** How many skills it teaches the user's agents. */
  skills: number;
  /** What enabling it also deletes when it takes the name of a plugin from another source, in the daemon's words; "" when nothing. */
  takeover: string;
}

/** A confirmation's look (ConfirmationRequired.tone): "success" or "neutral"; anything else is the warning. */
export type ConfirmTone = "success" | "neutral";

/**
 * The confirm button's words: the command's own (ConfirmationView.confirmLabel), else
 * its title without a "Category: " prefix ("Ember: Cancel Task" → "Cancel Task").
 */
export function confirmButtonLabel(title: string, confirmLabel?: string): string {
  if (confirmLabel) return confirmLabel;
  const i = title.indexOf(": ");
  return i > 0 && i + 2 < title.length ? title.slice(i + 2) : title;
}

/** What the user is looking at. Mirrors codefoundry.v1.UiContext; empty string = none. */
export interface UiContextView {
  activeTerminalId: string;
  activeThreadId: string;
  activeProjectId: string;
  activeWorktreePath: string;
  activeView: string;
  /** The workspace that owns the active thread (or the composer's workspace); "" otherwise. */
  activeWorkspaceId: string;
  /** What asked, when not the app's own controls (CallOrigin): a plugin's panel; or a page, which only List takes (what cf.run runs). */
  origin?: "page" | "plugin";
  /** The pull request tab the user is on, owner/name#123 (a plugin command's pr arg defaults to it); absent for none. */
  activePullRequest?: string;
}

export interface InvokeResultView {
  message: string;
  resultJson: string;
  /** What the CLI would exit with, when not 0: a command that failed without an error (a removed thread's answer). */
  exitCode?: number;
  /** Notes about the result the CLI prints as "warning: " lines (thread.new's collision hints); absent when none. */
  warnings?: string[];
  /** The layout's revision with the change that the command made in it; absent for a command that changes none. */
  layoutRevision?: number;
  /** The tab of that change (the one it opened, moved or focused), for a command whose JSON is not the layout's; absent for none. */
  layoutTab?: string;
  /** How the change can be taken back (undo.run), which the window that made the call offers; absent for none. */
  undo?: UndoView;
}

const argTypeMap: Record<ArgType, ArgTypeView> = {
  [ArgType.UNSPECIFIED]: "string",
  [ArgType.STRING]: "string",
  [ArgType.BOOL]: "bool",
  [ArgType.INT]: "int",
  [ArgType.ENUM]: "enum",
  [ArgType.PATH]: "path",
};

export function toArgSpecView(a: ArgSpec): ArgSpecView {
  return {
    name: a.name,
    type: argTypeMap[a.type],
    required: a.required,
    description: a.description,
    enumValues: [...a.enumValues],
    defaultValue: a.defaultValue,
    ...(a.defaultToThreadEnv ? { defaultToThreadEnv: true } : {}),
    ...(a.threadEnvUnless.length > 0 ? { threadEnvUnless: [...a.threadEnvUnless] } : {}),
    ...(a.defaultToCwd ? { defaultToCwd: true } : {}),
    ...(a.pick ? { pick: a.pick } : {}),
  };
}

/** What names a command's view among all: its call, or the command's name. */
export function callOf(c: Pick<CommandView, "name" | "call">): string {
  return c.call ?? c.name;
}

/** The command's name in a call. */
export function callName(call: string): string {
  return call.split(" ", 1)[0] ?? "";
}

/** The command, then its rows. */
export function toCommandViews(c: Command): CommandView[] {
  const own = toCommandView(c);
  if (c.rows.length === 0) return [own];
  return [
    { ...own, asks: [...c.ask] },
    ...c.rows.map((r): CommandView => ({
      name: c.name,
      call: r.call,
      given: { ...r.args },
      asks: [...r.ask],
      title: r.title,
      description: r.description,
      category: r.category || own.category,
      args: own.args,
      keybindings: [...r.keybindings],
      available: r.available,
      requiresConfirmation: c.requiresConfirmation,
      ...(c.readOnly ? { readOnly: true } : {}),
      ...(r.noPalette ? { noPalette: true } : {}),
      ...(c.answersForUser ? { answersForUser: true } : {}),
    })),
  ];
}

export function toCommandView(c: Command): CommandView {
  return {
    name: c.name,
    title: c.title || c.name,
    description: c.description,
    category: c.category || "General",
    args: c.args.map(toArgSpecView),
    keybindings: [...c.keybindings],
    available: c.available,
    requiresConfirmation: c.requiresConfirmation,
    ...(c.readOnly ? { readOnly: true } : {}),
    ...(c.noPalette ? { noPalette: true } : {}),
    ...(c.answersForUser ? { answersForUser: true } : {}),
  };
}

/**
 * The dialog's words for a daemon's question: the question is the title and its detail the text
 * under it (ConfirmationRequired.detail). A question not yet written with a detail keeps the
 * command's title over its words, as before, so that it does not become a title of many lines.
 */
export function confirmWords(commandTitle: string, message: string, detail: string | undefined): { title: string; message: string } {
  return detail ? { title: message, message: detail } : { title: commandTitle, message };
}

/** The confirmation an Invoke error asks for, or null for any other error. */
export function confirmationOf(err: unknown): ConfirmationView | null {
  if (!(err instanceof ConnectError)) return null;
  const [d] = err.findDetails(ConfirmationRequiredSchema);
  if (!d) return null;
  const view: ConfirmationView = { command: d.command, title: d.title, message: d.message };
  if (d.detail) view.detail = d.detail;
  if (Object.keys(d.args).length > 0) view.args = { ...d.args };
  if (Object.keys(d.bind).length > 0) view.bind = { ...d.bind };
  if (d.declined) view.declined = { message: d.declined.message, resultJson: d.declined.resultJson };
  if (d.confirmLabel) view.confirmLabel = d.confirmLabel;
  if (d.tone === "success" || d.tone === "neutral") view.tone = d.tone;
  if (d.consent) {
    const c = d.consent;
    view.consent = { name: c.name, version: c.version, source: c.source, program: [...c.program], skills: c.skills, takeover: c.takeover };
  }
  return view;
}

export function toUiContext(ctx: UiContextView): UiContext {
  // Field by field: the view model's names need not be the proto's (activeProjectId).
  return create(UiContextSchema, {
    activeTerminalId: ctx.activeTerminalId,
    activeThreadId: ctx.activeThreadId,
    activeProjectId: ctx.activeProjectId,
    activeWorktreePath: ctx.activeWorktreePath,
    activeView: ctx.activeView,
    activeWorkspaceId: ctx.activeWorkspaceId,
    origin: ctx.origin === "page" ? CallOrigin.PAGE : ctx.origin === "plugin" ? CallOrigin.PLUGIN : CallOrigin.UNSPECIFIED,
    activePullRequest: ctx.activePullRequest ?? "",
  });
}

export async function listCommands(
  ctx: UiContextView,
  opts: { includeUnavailable?: boolean; signal?: AbortSignal } = {},
  conn: DaemonConnection = daemon,
): Promise<CommandView[]> {
  const c = await conn.client(CommandService);
  const res = await c.list(
    { context: toUiContext(ctx), includeUnavailable: opts.includeUnavailable ?? false },
    { signal: opts.signal },
  );
  return res.commands.flatMap(toCommandViews);
}

/** Whether a command is available in a context, and why not (CommandService.Available). */
export interface AvailabilityView {
  available: boolean;
  /** Why not, in the words of the command's refusal; "" when it is available or gives no reason. */
  reason: string;
}

/** Whether the command is available in each of `contexts`, in their order: what the palette's pick dims. */
export async function commandAvailability(name: string, contexts: readonly UiContextView[], conn: DaemonConnection = daemon, opts: { signal?: AbortSignal } = {}): Promise<AvailabilityView[]> {
  const c = await conn.client(CommandService);
  const res = await c.available({ command: name, contexts: contexts.map(toUiContext) }, { signal: opts.signal });
  return res.availability.map((a) => ({ available: a.available, reason: a.reason }));
}

/**
 * What the daemon says of a name that is not among the commands of ctx, as the read command.list by
 * name answers it: unavailable, with what to do, for a command of a plugin that does not run;
 * invalid, in its words, for a name it does not know, such as one from before 1.0.0, whose words
 * give the call to make now. null when it did not answer, or the name is a command after all.
 */
export async function whyNoCommand(name: string, ctx: UiContextView, conn: DaemonConnection = daemon, opts: { signal?: AbortSignal } = {}): Promise<PageFailure<never> | null> {
  try {
    await invokeCommand("command.list", ctx, { command: name }, conn, opts);
    return null;
  } catch (err) {
    const f = pageFailure(err);
    return f.code === "unavailable" || f.code === "invalid" ? f : null;
  }
}

export async function invokeCommand(
  name: string,
  ctx: UiContextView,
  args: Record<string, string>,
  conn: DaemonConnection = daemon,
  opts: { confirmed?: boolean; yes?: boolean; signal?: AbortSignal } = {},
): Promise<InvokeResultView> {
  const c = await conn.client(CommandService);
  const res = await c.invoke({ name, context: toUiContext(ctx), args, confirmed: opts.confirmed ?? false, yes: opts.yes ?? false }, { signal: opts.signal });
  return { message: res.message, resultJson: res.resultJson, ...(res.exitCode !== 0 ? { exitCode: res.exitCode } : {}), ...(res.warnings.length > 0 ? { warnings: [...res.warnings] } : {}), ...(res.layoutRevision > 0n ? { layoutRevision: Number(res.layoutRevision) } : {}), ...(res.layoutTab ? { layoutTab: res.layoutTab } : {}), ...withUndo(res.undoJson) };
}

/** An answer's undo as the field of a view, or nothing. */
export function withUndo(json: string): { undo?: UndoView } {
  const undo = undoOf(json);
  return undo ? { undo } : {};
}
