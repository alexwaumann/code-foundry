import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { Code, ConnectError, type ServiceImpl } from "@connectrpc/connect";
import { pageOperations } from "../src/api/pageOperations";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { EventSource } from "../src/gen/codefoundry/v1/events_pb";
import type { PageService } from "../src/gen/codefoundry/v1/page_pb";
import type { CallFrontendRequest, CallFrontendResponseSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import { launches } from "./artifactApps";
import { navigations, type Args, type Destination } from "./artifactNavigation";
import { authorized } from "./artifactResources";
import { diffRefused } from "./diffShow";
import { goQuote } from "./invoke";
import { isCommitSha, normalizeSlug } from "./ghRules";
import { pageCallError, pageReadFailed, pageReadRefused } from "./pageReadFailed";
import { resolve } from "./pageFiles";
import { menuContext, menuRunItem, offered } from "./pluginMenu";
import type { PageCaller } from "./pageResources";
import { declaredArgs, declaredResult } from "./pageResults";
import { ConfirmNeeded, type World } from "./world";

/** The registry's name of a page's argument (internal/store/plugin CommandArg). */
const commandArg = (name: string) => name.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
// A list is a repeatable argument or a list of ids: one value on each line, as the command line
// sends a flag given more than once; an empty one is left out (internal/store/plugin commandArg).
const commandValue = (key: string, value: unknown): string => {
  if (!Array.isArray(value)) return String(value);
  if (value.some((w) => typeof w !== "string" || /[\r\n]/.test(w))) throw pageReadRefused(`each of ${key} is one line`);
  return value.join("\n");
};
const commandArgs = (args: Args): Record<string, string> =>
  Object.fromEntries(Object.entries(args).filter(([, value]) => !Array.isArray(value) || value.length > 0)
    .map(([key, value]) => [commandArg(key), commandValue(commandArg(key), value)]));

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
  "file.open": (a) => !!a.endLine && Number(a.endLine) < Number(a.line ?? Infinity) && "endLine is the last line of a range, and line is its first",
  "diff.open": (a) => diffRefused(a),
  "file.open-in": (a) =>
    a.app === "com.apple.finder" && !!a.line ? "line is for an editor: Finder shows the file" : !!String(a.workspace ?? "").trim() && !!a.base && "workspace is the base: give no other",
  "url.open": (a) => !isWeb(String(a.url)) && NOT_WEB,
  "pr.merge": (a) => !isSha(a.head) && "pr.merge needs the full head shown in the review",
  "pr.auto-merge": (a) => a.on === false
    ? (!!a.method || !!a.head) && "omit method and head when turning off auto-merge"
    : (!a.method || !isSha(a.head)) && "pr.auto-merge needs a method and the full head shown in the review",
  "pr.comment": (a) => !String(a.body).trim() && "a body is required",
  "pr.review": (a) => !isSha(a.head) ? "pr.review needs the full head shown in the review" : a.verdict !== "approve" && !String(a.body ?? "").trim() && "a body is required",
  // picked: a page cannot choose the thread itself.
  "pr.task": (a) => a.pick === false && "from a page the user picks the thread: leave pick out, or give true",
  "thread.pr.link": (a) => a.pick === false && "from a page the user picks the thread: leave pick out, or give true",
};

/** plugin is whose page calls, none for an HTML page. */
export function checkedArgs(name: string, json: string, thread?: string, plugin?: string): Args {
  const args = declaredArgs(name, json, thread) as Args;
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

/** Who calls: the context the command runs with, and the file of the File tab of a plugin's view (Context.ViewFile), which only the plugin store says. */
export type By = MessageInitShape<typeof UiContextSchema> & { viewFile?: string };
const contextOf = (by: By) => Object.assign(create(UiContextSchema, by), by.viewFile ? { viewFile: by.viewFile } : {});

/** An action that is done, or that asks first. */
export interface Outcome extends Pick<Destination, "question"> { result?: MessageInitShape<typeof CallFrontendResponseSchema> }

// One call as internal/store/plugin runs it: yes is the user's answer to the question it had.
// The page's own (said) answers a command's question alone.
export type Run = (yes: boolean, signal: AbortSignal) => Promise<Outcome>;

const dataJson = (name: string, value: unknown) => {
  const data = declaredResult(name, value);
  return data === null ? {} : { dataJson: JSON.stringify(data) };
};

function navigation(world: World, name: string, args: Args): Run {
  return (yes) => {
    const { data, question } = navigations[name]?.(world, args) ?? {};
    return Promise.resolve(question && !yes ? { question } : { result: dataJson(name, data) });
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
    return { result: dataJson(name, typeof result === "string" ? {} : JSON.parse(result.resultJson || "{}")) };
  };
}

function launch(world: World, name: string, args: Args): Run {
  return async () => {
    await launches[name]?.(world, args);
    return { result: {} };
  };
}

// The command of the action's name does it (internal/store/plugin ByCommand).
function byCommand(world: World, name: string, args: Args, by: By, said: boolean): Run {
  const given = commandArgs(args);
  // InNewTab and MovesFocus: a click, which every call here comes after, takes the user there
  // unless the page says false. No plugin's page types into the shell.
  if (name === "terminal.new" && args.run !== undefined && by.origin === CallOrigin.PLUGIN) {
    throw pageReadRefused("run of terminal.new is for HTML pages: a plugin's page types nothing into a shell");
  }
  if (pageOperations.get(name)?.args.focus) given.focus = String(args.focus !== false);
  return async (yes, signal) => {
    try {
      const result = await world.invoke(name, contextOf(by), given, yes || (said && "yes"), true, signal);
      if (typeof result === "string") return { result: { message: result } };
      return { result: { message: result.message, ...dataJson(name, JSON.parse(result.resultJson || "null")) } };
    } catch (error) {
      if (!(error instanceof ConfirmNeeded)) throw error;
      // A command may ask again about what it has done in part, which no action has an answer for.
      if (yes || error.command !== name || error.declined || Object.keys(error.args).length) {
        throw pageReadFailed(`${error.command} asks the user first: ${error.message}`);
      }
      Object.assign(given, error.bind);
      return { question: { title: error.title, message: error.message, label: error.confirmLabel, tone: error.tone } };
    }
  };
}

/** The actions this file runs itself, neither a command nor a launch. */
export const ownRuns: ReadonlySet<string> = new Set(["plugin.menu.run"]);

// plugin.menu.run (internal/store/plugin ByMenu): a command that command.list with menu offers
// for the item now, with the item in its menu arg and as its context, asking what the command asks.
function byMenu(world: World, args: Args, by: MessageInitShape<typeof UiContextSchema>, said: boolean): Run {
  const { command, item: it } = menuRunItem(world, args);
  return async (yes, signal) => {
    const c = offered(world, it, command);
    try {
      const result = await world.invoke(command, menuContext(world, it, by.origin ?? CallOrigin.PAGE), { [c.arg ?? ""]: it.item }, yes || (said && "yes"), true, signal);
      return { result: { message: typeof result === "string" ? result : result.message } };
    } catch (error) {
      if (!(error instanceof ConfirmNeeded)) throw error;
      if (yes || error.command !== command || error.declined || Object.keys(error.args).length) {
        throw pageReadFailed(`${error.command} asks the user first: ${error.message}`);
      }
      return { question: { title: error.title, message: error.message, label: error.confirmLabel, tone: error.tone } };
    }
  };
}

export function running(world: World, name: string, args: Args, by: By, said: boolean): Run {
  return name === "plugin.menu.run" ? byMenu(world, args, by, said)
    : isOwnTab(name) ? ownTab(world, name, args, by)
    : pageOperations.get(name)?.kind === "navigation" ? navigation(world, name, args)
    : name in launches ? launch(world, name, args) : byCommand(world, name, args, by, said);
}

/** CallFrontend for the actions of plugins' pages: what one asks is an answer, and the user's comes with a second call. */
export function pluginPageActions(world: World) {
  const questions = new Map<string, { of: string; run: Run }>();
  return async ({ view, thread, file }: PageCaller, req: Pick<CallFrontendRequest, "command" | "argsJson" | "yes" | "confirmationId" | "approved">, signal: AbortSignal): Promise<MessageInitShape<typeof CallFrontendResponseSchema>> => {
    const args = checkedArgs(req.command, req.argsJson, thread, view.split("/")[0]);
    const of = JSON.stringify([view, req.command, args]);
    const answered = questions.get(req.confirmationId);
    if (req.confirmationId) {
      if (answered?.of !== of) throw pageReadFailed("approval expired or does not match this action");
      questions.delete(req.confirmationId);
      if (!req.approved) return {};
    }
    const run = answered?.run ?? running(world, req.command, args, { origin: CallOrigin.PLUGIN, activeThreadId: thread ?? "", ...(file && { viewFile: file }) }, req.yes);
    // One that has begun runs to its end and says how that was, though its page has gone.
    try {
      const { question, result = {} } = await run(req.approved, signal);
      if (!question) return result;
      const id = randomUUID();
      questions.set(id, { of, run });
      return { asked: true, confirmation: { ...question, id, caller: view.split("/")[0] ?? "" } };
    } catch (err) {
      throw pageCallError(err);
    }
  };
}

type Handlers = Pick<ServiceImpl<typeof PageService>, "invokeArtifactAction" | "approveArtifactAction">;
export function artifactActionHandlers(world: World): Handlers {
  const questions = new Map<string, { document: string; approve: () => void }>();
  const active = new Map<string, Set<string>>();
  return {
    approveArtifactAction(req) {
      const pending = questions.get(req.confirmationId);
      if (!pending || pending.document !== (req.documentId || req.path)) throw new ConnectError("confirmation no longer available", Code.FailedPrecondition);
      questions.delete(req.confirmationId);
      pending.approve();
      return {};
    },
    async *invokeArtifactAction(req, { signal }) {
      const { command } = req;
      // A page in a frame is named by its path.
      const document = req.documentId || req.path;
      const spec = pageOperations.get(command);
      if (!spec || spec.kind === "read" || spec.pluginPagesOnly) throw pageReadRefused(`${goQuote(command)} is no action that a page has`);
      const refused = new ConnectError("refused", Code.PermissionDenied);
      const check = () => {
        signal.throwIfAborted();
        if (!authorized(world, req)) throw refused;
      };
      check();
      const args = checkedArgs(command, req.argsJson);
      // The window's own word for the page's thread; one that is gone or archived is none
      // (internal/daemon page_thread.go).
      const thread = req.threadId && world.threads.get(req.threadId);
      const activeThreadId = thread && thread.archivedAt === null ? req.threadId : "";
      const run = running(world, command, args, { origin: CallOrigin.PAGE, activeThreadId }, req.yes);
      const key = command + JSON.stringify(args, Object.keys(args).sort());
      const calls = active.get(document) ?? new Set<string>();
      if (calls.has(key)) throw pageReadFailed("this action is already in progress", "unavailable");
      if (calls.size >= 8) throw pageReadFailed("too many pending actions", "too-many");
      active.set(document, calls);
      calls.add(key);
      try {
        let done = await run(false, signal);
        if (done.question) {
          check();
          const id = randomUUID();
          const { live, leave } = world.events.join(signal, source => source === EventSource.PAGE);
          const approved = new Promise<void>(approve => { questions.set(id, { document, approve }); });
          try {
            yield { result: { asked: true, confirmation: { ...done.question, id, caller: "Page " + JSON.stringify(basename(req.path)) } } };
            await Promise.race([approved, (async () => {
              for await (const event of live) if (event.source === EventSource.PAGE) check();
              throw new ConnectError("disconnected", Code.Canceled);
            })()]);
            check();
          } finally {
            questions.delete(id);
            leave();
          }
          done = await run(true, signal);
        }
        // Done, and the user hears of it. A page that has changed meanwhile gets no more.
        const { result = {} } = done;
        yield { result: authorized(world, req) ? result : { message: result.message ?? "", exitCode: result.exitCode ?? 0 } };
      } catch (err) {
        throw err === refused ? refused : pageCallError(err);
      } finally {
        calls.delete(key);
        if (!calls.size) active.delete(document);
      }
    },
  };
}
