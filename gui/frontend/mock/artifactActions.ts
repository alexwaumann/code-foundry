import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { pageOperations } from "../src/api/pageOperations";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { launches } from "./artifactApps";
import { navigations, type Args, type Destination } from "./artifactNavigation";
import { diffRefused } from "./diffShow";
import { isCommitSha, normalizeSlug } from "./ghRules";
import { pageCallError, pageReadFailed, pageReadRefused } from "./pageReadFailed";
import type { DialogCaller } from "./invoke";
import { resolve } from "./pageFiles";
import { menuContext, menuRunItem, offered } from "./pluginMenu";
import type { PageCaller } from "./pageResources";
import { declaredArgs, declaredResult } from "./pageResults";
import { ConfirmNeeded, type World } from "./world";
import { upfrontAnswer, type Upfront } from "./appDialogs";

/** The registry's name of a page's argument (internal/store/plugin CommandArg). */
const commandArg = (name: string) => name.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
// A list is a repeatable argument or a list of ids: one value on each line, as the command line
// sends a flag given more than once; an empty one is left out (internal/store/plugin commandArg).
const commandValue = (key: string, value: unknown): string => {
  if (!Array.isArray(value)) return String(value);
  if (value.some((w) => typeof w !== "string" || /[\r\n]/.test(w))) throw pageReadRefused(`each of ${key} is one line`);
  return value.join("\n");
};
// An object's members are arguments of their own (quote.file is quote-file), and a list of objects
// is one argument, its JSON (internal/store/plugin commandArg).
const commandArgs = (args: Args): Record<string, string> => {
  const out: Record<string, string> = {};
  const put = (key: string, value: unknown, nested: boolean) => {
    if (Array.isArray(value)) {
      if (value.length === 0) return;
      out[key] = nested && value.some((v) => typeof v === "object" && v !== null) ? JSON.stringify(value) : commandValue(key, value);
    } else if (typeof value === "object" && value !== null) {
      if (!nested) throw pageReadRefused(`a command has no argument like ${key}`);
      for (const [member, v] of Object.entries(value)) put(key + "-" + commandArg(member), v, false);
    } else out[key] = String(value);
  };
  for (const [key, value] of Object.entries(args)) put(commandArg(key), value, true);
  return out;
};

const isSha = (value: unknown) => typeof value === "string" && isCommitSha(value);

const NOT_WEB = "expected an http or https address without a user name or a password";

/** pageop.webAddress. */
function isWeb(url: string): boolean {
  if (/[\\\p{Cc}]/u.test(url)) return false;
  try {
    const { protocol, username, password } = new URL(url);
    return /^https?:$/.test(protocol) && !username && !password;
  } catch { return false; }
}

// What an operation checks beyond its declaration (internal/pageop), as why it is refused.
const refused: Readonly<Record<string, (args: Args) => string | false>> = {
  "file.open": (a) => !!a.endLine && Number(a.endLine) < Number(a.line ?? Infinity) ? "endLine is the last line of a range, and line is its first"
    : !!a.look && !!a.edit && "look goes without edit, which opens the file to edit",
  "diff.open": (a) => diffRefused(a),
  "file.open-in": (a) =>
    a.app === "com.apple.finder" && !!a.line ? "line is for an editor: Finder shows the file" : !!String(a.workspace ?? "").trim() && !!a.base && "workspace is the base: give no other",
  "url.open": (a) => !isWeb(String(a.url)) && NOT_WEB,
  "pr.merge": (a) => !isSha(a.head) && "pr.merge needs the full head shown in the review",
  "pr.auto-merge": (a) => a.on === false
    ? (!!a.method || !!a.head) && "omit method and head when turning off auto-merge"
    : (!a.method || !isSha(a.head)) && "pr.auto-merge needs a method and the full head shown in the review",
  // No text, which only ask leaves out: the app's comment dialog asks for it.
  "pr.comment": (a) => !!a.body && !String(a.body).trim() && "a body is required",
  // No verdict, which only ask leaves out: the app's review dialog asks for it, and for the text.
  "pr.review": (a) => !isSha(a.head) ? "pr.review needs the full head shown in the review"
    : (a.verdict !== undefined || !!String(a.body ?? "").trim()) && a.verdict !== "approve" && !String(a.body ?? "").trim() && "a body is required",
};

/** plugin is whose page calls, none for an HTML page; ask: the call opens the command's dialog. */
export function checkedArgs(name: string, json: string, thread?: string, plugin?: string, ask = false): Args {
  const args = declaredArgs(name, json, thread, ask) as Args;
  // plugin.open (internal/store/plugin openSurface): a plugin's page opens a view of its own, an
  // HTML page the one of the plugin that it names.
  if (name === "plugin.open") {
    if (plugin && args.plugin !== undefined) throw pageReadRefused("a plugin's page opens its own views: leave plugin out");
    if (!plugin && !args.plugin) throw pageReadRefused("plugin is required: the plugin whose view it opens");
    args.plugin ??= plugin;
  }
  const declared = pageOperations.get(name)?.args ?? {};
  const why = refused[name]?.(args);
  if (why) throw pageReadRefused(why);
  // A pull request is optional where a checkout can be named instead (diff.open).
  if (declared.repo && (declared.repo.required || args.repo !== undefined)) {
    try { args.repo = normalizeSlug(String(args.repo)); } catch { throw pageReadRefused("repo must be owner/name"); }
    if (Number(args.number) < 1) throw pageReadRefused("number must be a positive integer");
  }
  // The path made absolute for the command, which refuses what it may not write (pageop fileWriteTarget),
  // or what is not the file of the view's own tab (fileEditTarget, fileDiscardTarget).
  if (name === "file.write" || name === "file.edit" || name === "file.discard") {
    args.path = resolve(args);
    delete args.base;
  }
  if (name === "terminal.new") {
    if (args.cwd && !String(args.cwd).startsWith("/")) throw pageReadRefused("cwd is an absolute path");
  } else if (name === "terminal.open") {
    if (!args.terminal) throw pageReadRefused("expected a terminal's id");
  } else {
    // A command takes the end of a thread's id for the whole (pageapi.ThreadOf: the Thread arg).
    const key = Object.keys(declared).find((k) => declared[k]?.thread);
    if (key !== undefined && !/^s-[^,\s]+$/.test(String(args[key]))) throw pageReadRefused("supply an explicit thread id");
  }
  return args;
}

/**
 * Who calls: the context the command runs with, the file of the File tab of a plugin's view
 * (Context.ViewFile) and the tab the window shows the page in (Context.ViewTab), and whether the
 * page's click started the act (Context.AfterClick), which only the plugin store says.
 */
export type By = MessageInitShape<typeof UiContextSchema> & { viewFile?: string; viewTab?: string; afterClick?: boolean; dialogCaller?: DialogCaller };
const contextOf = (by: By) => Object.assign(create(UiContextSchema, by), by.viewFile ? { viewFile: by.viewFile } : {}, by.afterClick ? { afterClick: true } : {},
  by.dialogCaller ? { dialogCaller: by.dialogCaller } : {});

/** An action that is done, or that asks first: what it says, its result as JSON, and its exit code. */
export interface Outcome extends Pick<Destination, "question"> { result?: { message?: string; dataJson?: string; exitCode?: number; layoutRevision?: bigint; layoutTab?: string; undoJson?: string } }

/** A navigation's tab for the window (Destination.opened), as the reply carries it. */
const openedTab = (opened: Destination["opened"]) => opened ? { layoutRevision: BigInt(opened.rev), layoutTab: opened.tab } : {};

// One call as internal/store/plugin runs it: yes is the user's answer to the question it had.
// The page's own (said) answers a command's question alone.
export type Run = (yes: boolean, signal: AbortSignal) => Promise<Outcome>;

const dataJson = (name: string, value: unknown) => {
  const data = declaredResult(name, value);
  return data === null ? {} : { dataJson: JSON.stringify(data) };
};

function navigation(world: World, name: string, args: Args, by: By): Run {
  return (yes) => {
    const { data, question, opened } = navigations[name]?.(world, args, by.viewTab ?? "") ?? {};
    return Promise.resolve(question && !yes ? { question } : { result: { ...dataJson(name, data), ...openedTab(opened) } });
  };
}

// A navigation that artifactNavigation does not answer itself is a tab of the app's own, such as a
// thread's: the command of the same name opens it, and a click in the window moves the focus to it.
// Its JSON is the result (internal/store/plugin ToOwnTab). Worked out rather than listed, so that a
// command that becomes a page's navigation adds no line here.
export function isOwnTab(name: string): boolean {
  const op = pageOperations.get(name);
  return op?.kind === "navigation" && !op.pluginPagesOnly && !(name in navigations);
}

function ownTab(world: World, name: string, args: Args, by: By): Run {
  return async (_yes, signal) => {
    const result = await world.invoke(name, contextOf(by), { ...commandArgs(args), focus: String(args.focus !== false) }, false, true, signal);
    if (typeof result === "string") return { result: dataJson(name, {}) };
    const data = JSON.parse(result.resultJson || "{}") as { focused?: boolean };
    // The tab only when the navigation took the focus: a thread's own is named by its layout verb either way (ToOwnTab).
    const opened = data.focused === true && result.layoutTab && result.layoutRevision ? { layoutRevision: result.layoutRevision, layoutTab: result.layoutTab } : {};
    return { result: { ...dataJson(name, data), ...opened } };
  };
}

function launch(world: World, name: string, args: Args): Run {
  return async () => {
    await launches[name]?.(world, args);
    return { result: {} };
  };
}

// The command of the action's name does it (internal/store/plugin ByCommand).
function byCommand(world: World, name: string, args: Args, by: By, said: Upfront): Run {
  const given = commandArgs(args);
  // InNewTab and MovesFocus: a click, which every call here comes after, takes the user there
  // unless the page says false. No plugin's page types into the shell.
  if (name === "terminal.new" && args.run !== undefined && by.origin === CallOrigin.PLUGIN) {
    throw pageReadRefused("run of terminal.new is for HTML pages: a plugin's page types nothing into a shell");
  }
  if (pageOperations.get(name)?.args.focus) given.focus = String(args.focus !== false);
  return async (yes, signal) => {
    try {
      const result = await world.invoke(name, contextOf(by), given, upfrontAnswer(yes, said), true, signal);
      if (typeof result === "string") return { result: { message: result } };
      return { result: { message: result.message, ...dataJson(name, JSON.parse(result.resultJson || "null")), ...(result.undoJson && { undoJson: result.undoJson }) } };
    } catch (error) {
      if (!(error instanceof ConfirmNeeded)) throw error;
      // A command may ask again about what it has done in part, which no action has an answer for.
      if (yes || error.command !== name || error.declined || Object.keys(error.args).length) {
        throw pageReadFailed(`${error.command} asks the user first: ${error.text().replaceAll("\n", " ")}`);
      }
      Object.assign(given, error.bind);
      return { question: { title: error.title, message: error.message, detail: error.detail, label: error.confirmLabel, tone: error.tone } };
    }
  };
}

/** The actions this file runs itself, neither a command nor a launch. */
export const ownRuns: ReadonlySet<string> = new Set(["plugin.menu.run"]);

// plugin.menu.run (internal/store/plugin ByMenu): a command that command.list with menu offers
// for the item now, with the item in its menu arg and as its context, asking what the command asks.
function byMenu(world: World, args: Args, by: MessageInitShape<typeof UiContextSchema>, said: Upfront): Run {
  const { command, item: it } = menuRunItem(world, args);
  return async (yes, signal) => {
    const c = offered(world, it, command);
    try {
      const result = await world.invoke(command, menuContext(world, it, by.origin ?? CallOrigin.PAGE), { [c.arg ?? ""]: it.item }, upfrontAnswer(yes, said), true, signal);
      return { result: { message: typeof result === "string" ? result : result.message } };
    } catch (error) {
      if (!(error instanceof ConfirmNeeded)) throw error;
      if (yes || error.command !== command || error.declined || Object.keys(error.args).length) {
        throw pageReadFailed(`${error.command} asks the user first: ${error.text().replaceAll("\n", " ")}`);
      }
      return { question: { title: error.title, message: error.message, detail: error.detail, label: error.confirmLabel, tone: error.tone } };
    }
  };
}

export function running(world: World, name: string, args: Args, by: By, said: Upfront): Run {
  return name === "plugin.menu.run" ? byMenu(world, args, by, said)
    : isOwnTab(name) ? ownTab(world, name, args, by)
    : pageOperations.get(name)?.kind === "navigation" ? navigation(world, name, args, by)
    : name in launches ? launch(world, name, args) : byCommand(world, name, args, by, said);
}

/** plugin check's invoke (internal/api plugin_inspect.go): a plugin page's action run once, as the
 * plugin store runs it for the page, whose question is told and kept by nobody. */
export async function checkAct(world: World, { view, thread, file }: PageCaller, command: string, argsJson: string, signal: AbortSignal): Promise<{ asked: boolean; message?: string; dataJson?: string }> {
  const args = checkedArgs(command, argsJson, thread, view.split("/")[0]);
  try {
    const { question, result = {} } = await running(world, command, args, { origin: CallOrigin.PLUGIN, activeThreadId: thread ?? "", ...(file && { viewFile: file }) }, false)(false, signal);
    return question ? { asked: true } : { asked: false, ...result };
  } catch (err) {
    throw pageCallError(err);
  }
}
