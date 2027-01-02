/**
 * Registry.Invoke's steps, as internal/command runs them before a command's Run
 * (registry.go, args.go, resolve.go, confirm.go, unnamed_ask.go): the args are checked and
 * parsed against the command's specs, id suffixes resolve, the caller's context takes the
 * explicit context-bound args, and a confirmation is worded. World.invoke strings them
 * together around the entry's own `when` and `run`.
 *
 * Everything here is a pure function of the command's declaration (mock/gen.ts) and the
 * call, so it holds for every command without the entry repeating any of it.
 */
import { createHash } from "node:crypto";
import { ArgType, CallOrigin, type UiContext } from "../src/gen/codefoundry/v1/command_pb";
import type { ArgDef } from "./command";
import { CommandError, wrapError } from "./errors";
import { ID_KINDS, MIN_ID_SUFFIX, RENAMED, type DeclaredArg, type DeclaredCommand } from "./gen";
import { trimSpace } from "./goStrings";
import { HOME } from "./filesystem";

/** command.Context's fields an arg can bind to (ArgSpec.Context). */
type ContextField = NonNullable<DeclaredArg["context"]>;

const CONTEXT_KEY: Record<ContextField, "activeTerminalId" | "activeThreadId" | "activeProjectId" | "activeWorktreePath" | "activePullRequest" | "activeWorkspaceId"> = {
  terminal: "activeTerminalId",
  thread: "activeThreadId",
  project: "activeProjectId",
  worktree: "activeWorktreePath",
  pr: "activePullRequest",
  workspace: "activeWorkspaceId",
};

/** ContextField.Describe. */
const CONTEXT_PHRASE: Record<ContextField, string> = {
  terminal: "the active terminal",
  thread: "the active thread",
  project: "the active project",
  worktree: "the active worktree",
  pr: "the pull request tab, else the active thread's pull request",
  workspace: "the active workspace",
};

const PR_REF = /^([^#\s]+)#([1-9][0-9]{0,9})$/;
const PR_URL = /^https:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/([1-9][0-9]{0,9})\/?$/;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38})\/[a-z0-9._-]{1,100}$/;

/** command.NormalizePullRequestRef: owner/name#123 (or the pull request's URL), the slug lower case. */
export function normalizePullRequestRef(v: string): string {
  const t = v.trim();
  const m = PR_REF.exec(t) ?? PR_URL.exec(t);
  const slug = (m?.[1] ?? "").toLowerCase();
  const n = Number(m?.[2] ?? "");
  if (!m || !SLUG.test(slug) || slug.endsWith("/.") || slug.endsWith("/..") || n > 2147483647) throw new Error(`want a pull request as owner/name#123, got ${goQuote(t)}`);
  return `${slug}#${String(n)}`;
}

/**
 * What a call says to its command's question before anybody asks it (command.invokeOptions):
 * true, the user agreed (Confirmed); "yes", a page's or a plugin's own yes up front (Yes); "ask",
 * the command's dialog in the app asks the user (Ask, appDialogs.ts), which a Run never sees; "pick",
 * the user picks in the command's picker (Pick).
 */
export type Answer = boolean | "yes" | "ask" | "pick";

/**
 * The context a command's `when` and `run` see: the caller's with the explicit
 * context-bound args laid over (command.Context after parseArgs and resolveIDs), the
 * thread the caller itself is in (Context.CallerThreadID), which `when` must not read, and
 * which args the caller gave (Args.Given) or gave empty (Args.Blank), for `run`.
 */
export type CallContext = UiContext & {
  callerThreadId: string;
  /** answerIn: how the call was answered before it ran. */
  answer?: Answer;
  /** Context.Unnamed as the call came in (a caller that did not say who it is); false for the mock's own calls. */
  unnamed?: boolean;
  /** Context.FromUser as the call came in; true for the mock's own calls. */
  fromUser?: boolean;
  /** Args.Given and Args.Blank: the args the caller passed, and passed empty. */
  given?: ReadonlySet<string>;
  blank?: ReadonlySet<string>;
  /** The call's ctx.Done: the caller went away (CommandService.Invoke's request ended). */
  signal?: AbortSignal;
  /**
   * Context.ViewFile: the file of the File tab whose plugin's view called, where its links lead.
   * Only the plugin store sets it, from the tab (PageCaller.file); nothing on the wire has it.
   */
  viewFile?: string;
  /**
   * Context.AfterClick: a page's act that the page's own click started, which may open the app's
   * dialogs. Only the plugin store sets it, for that act alone; nothing on the wire has it.
   */
  afterClick?: boolean;
  /**
   * command.DialogCaller: the page that a call with ask comes from, as the page act says it: its
   * name for the dialog, and `still`, which throws when it is no longer the page that asked.
   */
  dialogCaller?: DialogCaller;
};

/** command.DialogCaller (the mock's): who asks (an HTML page's file name too, `page`), and the check of a Guarded dialog at the answer. */
/** forUser: a backend's call while one of its commands runs for the user (DialogCaller.ForUser), which may show a pick. */
export interface DialogCaller {
  name: string; page?: string; still?: () => void; forUser?: boolean;
  /** The plugin that asks, by its id, and whether its backend does (DialogCaller.Plugin, Backend). */
  plugin?: string; backend?: boolean;
  /** A trusted HTML page's document (DialogCaller.Document). */
  document?: string;
  /** The window that sent a page's act, and whether it says the page's own dialog is on top there (DialogCaller.Window, OverOwnDialog). */
  window?: string; overOwnDialog?: boolean;
}

/** The DialogCaller of a call's context, if a page put one there. */
export function dialogCaller(ctx: UiContext | undefined): DialogCaller | undefined {
  return (ctx as Partial<CallContext> | undefined)?.dialogCaller;
}

/** The abort signal of a call's request, when it came over CommandService.Invoke. */
export function callSignal(ctx: UiContext | undefined): AbortSignal | undefined {
  return (ctx as Partial<CallContext> | undefined)?.signal;
}

/** Args.Given of the call `ctx` came with: the caller passed `name` (not a context's or a default). */
export function givenArg(ctx: UiContext | undefined, name: string): boolean {
  return (ctx as Partial<CallContext> | undefined)?.given?.has(name) ?? false;
}

/** Args.Blank of the call `ctx` came with: the caller passed `name` empty. */
export function blankArg(ctx: UiContext | undefined, name: string): boolean {
  return (ctx as Partial<CallContext> | undefined)?.blank?.has(name) ?? false;
}

/** Context.CallerThreadID of a context a command was run with; "" outside Invoke. */
export function callerThread(ctx: UiContext | undefined): string {
  return (ctx as Partial<CallContext> | undefined)?.callerThreadId ?? "";
}

/** answerIn of a Run's context, for another call that the command makes for the same caller. */
export function answerIn(ctx: UiContext | undefined): Answer {
  return (ctx as Partial<CallContext> | undefined)?.answer ?? false;
}

/** ConfirmedIn of a Run's context. */
export const confirmedIn = (ctx: UiContext | undefined): boolean => answerIn(ctx) !== false;

/** Context.Unnamed of a Run's context. */
export function callerUnnamed(ctx: UiContext | undefined): boolean {
  return (ctx as Partial<CallContext> | undefined)?.unnamed ?? false;
}

/** Context.FromUser of a Run's context: the app's window, or a CLI not run from a thread. */
export function callerIsUser(ctx: UiContext | undefined): boolean {
  return (ctx as Partial<CallContext> | undefined)?.fromUser ?? true;
}

/** Context.AskingThread: the thread whose own CLI asked, or "" (a page or a plugin is not one). */
export function askingThread(ctx: UiContext | undefined): string {
  if (callerIsUser(ctx) || ctx?.origin === CallOrigin.PAGE || ctx?.origin === CallOrigin.PLUGIN) return "";
  return callerThread(ctx);
}

/** Context.FromUser of a caller's context: the app with a view, or a CLI with a view or outside a thread. */
export function fromUser(ctx: UiContext | undefined, caller: string): boolean {
  const origin = ctx?.origin ?? CallOrigin.UNSPECIFIED;
  if (origin === CallOrigin.UNSPECIFIED) return !!ctx?.activeView;
  return origin === CallOrigin.CLI && (!!ctx?.activeView || caller === "");
}

/** Args.Given: the caller passed a value for name (not a context's or a default). Outside Invoke every value counts as given. */
export function given(ctx: UiContext | undefined, name: string, args: Record<string, string> = {}): boolean {
  const set = (ctx as Partial<CallContext> | undefined)?.given;
  return set ? set.has(name) : args[name] !== undefined;
}

/** Args.Blank: the caller passed name empty (an opt-out such as --created-by=). */
export function blank(ctx: UiContext | undefined, name: string): boolean {
  return (ctx as Partial<CallContext> | undefined)?.blank?.has(name) ?? false;
}

/** Context.Unnamed: a caller that named neither an origin nor a view (internal/api callerContext). */
export function unnamed(ctx: UiContext | undefined): boolean {
  return (ctx?.origin ?? CallOrigin.UNSPECIFIED) === CallOrigin.UNSPECIFIED && !ctx?.activeView;
}

/** Context.FromWindow: a window's own controls asked (the app's origin with a view). */
export function fromWindow(ctx: UiContext | undefined): boolean {
  return (ctx?.origin ?? CallOrigin.UNSPECIFIED) === CallOrigin.UNSPECIFIED && Boolean(ctx?.activeView);
}

/** takesKeyboard: a call that moves the user's focus asks the windows to move the keyboard there too, unless a window's own controls made it. */
export function takesKeyboard(ctx: UiContext | undefined, focus: boolean): boolean {
  return focus && !fromWindow(ctx);
}

/** Context.ViewOf: a plugin's view of the File tab of real asked, the file where its links lead. */
export function viewOf(ctx: UiContext | undefined, real: string): boolean {
  const file = (ctx as Partial<CallContext> | undefined)?.viewFile ?? "";
  return ctx?.origin === CallOrigin.PLUGIN && file !== "" && file === real;
}

/** Context.ViewFile of a Run's context: "" but for a plugin's view of a File tab. */
export function viewFile(ctx: UiContext | undefined): string {
  return (ctx as Partial<CallContext> | undefined)?.viewFile ?? "";
}

/** Context.AfterClick of a call's context: a page's act that the page's own click started. */
export function afterClick(ctx: UiContext | undefined): boolean {
  return (ctx as Partial<CallContext> | undefined)?.afterClick ?? false;
}

/** Context.ByUser of a Run's context: the window's own controls, or a CLI that no thread runs. */
export function byUser(ctx: UiContext | undefined): boolean {
  return fromWindow(ctx) || (ctx?.origin === CallOrigin.CLI && !callerThread(ctx));
}

/**
 * Internal.refusal (internal.go): why a command that is not the caller's to run is refused;
 * undefined for a public one. The mock has no tokens: the window is a call with the app's origin
 * and a view, and there is no agent search's own run.
 */
export function internalRefusal(command: string, declared: DeclaredCommand | undefined): string | undefined {
  switch (declared?.internal) {
    case undefined:
    case "question": // what a question carries back is checked by its seal (ownArgs)
      return undefined;
    case "search":
      return `${command} is agent search's own: only the search it belongs to runs it`;
    case "user":
      return `${command} is the user's alone: only they run it, in the app or in a terminal of theirs`;
    case "ember":
      return `${command} is Ember's own: only Ember and the user run it; send Ember a message instead`;
    case "undo":
      return `${command} is an undo's way back: only undo run runs it, with what the change recorded`;
    default:
      return `${command} is the app's own: only its window runs it`;
  }
}

/**
 * Registry.mayRun (internal.go): whether who asks may run a command that is internal. window is
 * the window's own call, ember Ember's thread. The mock has no tokens: a CLI call is the thread
 * it names, as the daemon's token would be. Agent search's run is never the one that asks: a
 * window's own call stands in for it (the caller refuses the RPC).
 */
export function mayRunInternal(declared: DeclaredCommand | undefined, ctx: UiContext | undefined, window: boolean, ember = ""): boolean {
  const cli = ctx?.origin === CallOrigin.CLI;
  const caller = callerThread(ctx) || (cli ? ctx.activeThreadId : "");
  switch (declared?.internal) {
    case undefined:
      return true;
    case "user":
      return window || (cli && !caller);
    case "ember":
      return window || (cli && (!caller || caller === ember));
    case "undo":
      return false; // the mock's undos put a change back themselves (undos.ts)
    default:
      return window;
  }
}

/** Registry.seal: a value that a question hands out, so that only the answer to it carries it back. */
export function sealed(command: string, arg: string, value: string): string {
  return `${value}.${createHash("sha256").update(JSON.stringify(["the mock's key", command, arg, value]), "utf8").digest("hex")}`;
}

/** Registry.ownArgs: raw with what a question carried opened; an internal arg is refused from who may not give it. */
export function ownArgs(command: string, declared: DeclaredCommand | undefined, raw: Record<string, string>, window: boolean): Record<string, string> {
  const out = { ...raw };
  for (const [name, spec] of Object.entries(declared?.args ?? {})) {
    const v = raw[name];
    if (v === undefined || !spec.internal) continue;
    if (spec.internal === "window") {
      if (!window) throw new CommandError("invalid", `${command}: argument ${goQuote(name)} is the app's own: only its window sets it`);
      continue;
    }
    const value = v.slice(0, Math.max(0, v.lastIndexOf(".")));
    if (sealed(command, name, value) !== v) throw new CommandError("invalid", `${command}: argument ${goQuote(name)} is the app's own: it comes with the answer to the command's question`);
    out[name] = value;
  }
  return out;
}

/** command.Args: the values after parsing, defaults and context, and which the caller gave. */
export interface ParsedArgs {
  /** Every arg with a value, as the daemon would hand it to Run, as a string ("true", "12", a cleaned path). */
  values: Record<string, string>;
  /** Args.Given: the caller passed a value (not a context's or a default). */
  given: Set<string>;
  /** Args.Blank: the caller passed it empty (an opt-out such as --created-by=). */
  blank: Set<string>;
}

/** strconv.Quote for the strings a command's args hold. */
export function goQuote(s: string): string {
  let out = '"';
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    if (ch === '"' || ch === "\\") out += `\\${ch}`;
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (c === 0x07) out += "\\a";
    else if (c === 0x08) out += "\\b";
    else if (c === 0x0c) out += "\\f";
    else if (c === 0x0b) out += "\\v";
    else if (c < 0x20 || c === 0x7f) out += `\\x${c.toString(16).padStart(2, "0")}`;
    // strconv.IsPrint: letters, marks, numbers, punctuation, symbols and the ASCII space; any other rune is escaped.
    else if (c >= 0x80 && !/[\p{L}\p{M}\p{N}\p{P}\p{S}]/u.test(ch)) out += c > 0xffff ? `\\U${c.toString(16).padStart(8, "0")}` : `\\u${c.toString(16).padStart(4, "0")}`;
    else out += ch;
  }
  return `${out}"`;
}

/** ExpandPath: a leading ~ is the home directory, the result absolute and cleaned. */
export function expandPath(p: string): string {
  let path = p;
  if (path === "~" || path.startsWith("~/")) path = HOME + path.slice(1);
  else if (path.startsWith("~")) throw new Error(`~user paths are not supported: ${goQuote(p)}`);
  if (!path.startsWith("/")) throw new Error(`want an absolute path, got ${goQuote(p)}`);
  // filepath.Clean of an absolute path.
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return `/${out.join("/")}`;
}

/** maxEnumListed. */
const MAX_ENUM_LISTED = 30;

/** ArgSpec.parse: one non-empty raw value in its canonical form; throws the daemon's words. */
function parseValue(spec: ArgDef, v: string): string {
  switch (spec.type) {
    case ArgType.BOOL:
      // strconv.ParseBool.
      if (["1", "t", "T", "TRUE", "true", "True"].includes(v)) return "true";
      if (["0", "f", "F", "FALSE", "false", "False"].includes(v)) return "false";
      throw new Error(`want true or false, got ${goQuote(v)}`);
    case ArgType.INT:
      if (!/^[+-]?\d+$/.test(v)) throw new Error(`want an integer, got ${goQuote(v)}`);
      return String(Number(v));
    case ArgType.ENUM: {
      const values = spec.enumValues ?? [];
      if (values.includes(v)) return v;
      const miss = spec.enumMiss?.(v);
      if (miss) throw new Error(miss);
      // An EnumFunc's list can be empty: the user's themes.
      if (values.length === 0) throw new Error(`there is nothing to choose from, got ${goQuote(v)}`);
      let list = values.slice(0, MAX_ENUM_LISTED).join(", ");
      if (values.length > MAX_ENUM_LISTED) list += ` and ${String(values.length - MAX_ENUM_LISTED)} more`;
      throw new Error(`want one of ${list}, got ${goQuote(v)}`);
    }
    case ArgType.PATH: {
      if (!spec.repeatable) return expandPath(v);
      const paths = v.split("\n");
      return paths
        .map((p) => {
          try {
            return expandPath(p);
          } catch (err) {
            if (paths.length > 1) throw new Error(`a path cannot hold a newline, which separates repeated paths: ${(err as Error).message}`, { cause: err });
            throw err;
          }
        })
        .join("\n");
    }
    default:
      return v;
  }
}

/** resolve.go activeWord: the active thread's id, as the value of an arg that holds a thread's id. */
const ACTIVE_WORD = "active";

function activeThread(command: string, ctx: UiContext | undefined): string {
  if (!ctx?.activeThreadId) throw new CommandError("invalid", `${command}: no thread is active: name one`);
  return ctx.activeThreadId;
}

/**
 * parseArgs: raw checked against specs, with defaults applied, and ctx with the explicit
 * context-bound args laid over. An empty string counts as absent. Required args are
 * checked apart (checkRequired), so availability is reported first.
 */
export function parseArgs(command: string, specs: ArgDef[], declared: DeclaredCommand | undefined, raw: Record<string, string>, ctx: UiContext | undefined): { args: ParsedArgs; eff: UiContext | undefined } {
  for (const name of Object.keys(raw).sort()) {
    if (!specs.some((s) => s.name === name)) throw new CommandError("invalid", RENAMED[`${command} --${name}`] ?? `${command}: unknown argument ${goQuote(name)}`);
  }
  const values: Record<string, string> = {};
  const given = new Set<string>();
  const blank = new Set<string>();
  let eff = ctx;
  for (const s of specs) if (raw[s.name] === "") blank.add(s.name);
  for (const s of specs) {
    const v = declared?.args?.[s.name]?.id === "thread" && raw[s.name] === ACTIVE_WORD ? activeThread(command, ctx) : raw[s.name];
    if (v === undefined || v === "") continue;
    try {
      values[s.name] = declared?.args?.[s.name]?.context === "pr" ? normalizePullRequestRef(v) : parseValue(s, v);
    } catch (err) {
      throw new CommandError("invalid", `${command}: argument ${goQuote(s.name)}: ${(err as Error).message}`);
    }
    given.add(s.name);
    const field = declared?.args?.[s.name]?.context;
    if (field) eff = { ...eff, [CONTEXT_KEY[field]]: values[s.name] } as UiContext;
  }
  for (const s of specs) {
    if (values[s.name] !== undefined) continue;
    const field = declared?.args?.[s.name]?.context;
    const fromContext = field ? (ctx?.[CONTEXT_KEY[field]] ?? "") : "";
    if (fromContext) values[s.name] = fromContext;
    else if (s.defaultValue) values[s.name] = parseValue(s, s.defaultValue);
  }
  return { args: { values, given, blank }, eff };
}

/**
 * Whether the daemon requires the arg: the listing sends a context-bound required arg as
 * not required (the caller may leave it out), so the declaration's own word is asked for.
 */
function requiredArg(spec: ArgDef, declared: DeclaredCommand | undefined): boolean {
  return spec.required || (declared?.args?.[spec.name]?.required ?? false);
}

/** checkRequired: the first required spec without a value. */
export function checkRequired(command: string, specs: ArgDef[], declared: DeclaredCommand | undefined, args: ParsedArgs): void {
  for (const s of specs) {
    if (declared?.args?.[s.name]?.allowEmpty && args.blank.has(s.name)) continue;
    if (requiredArg(s, declared) && args.values[s.name] === undefined) throw new CommandError("invalid", `${command}: missing required argument ${goQuote(s.name)}`);
  }
}

/** missingContextArg: the first required context-bound spec without a value, as a CLI is told. */
export function missingContextArg(command: string, specs: ArgDef[], declared: DeclaredCommand | undefined, args: ParsedArgs): CommandError | undefined {
  for (const s of specs) {
    const field = declared?.args?.[s.name]?.context;
    if (field && requiredArg(s, declared) && args.values[s.name] === undefined) {
      return new CommandError("invalid", `${command}: missing --${s.name} (default: ${CONTEXT_PHRASE[field]}; there is none)`);
    }
  }
  return undefined;
}

/** A kind of id an arg can hold (resolve.go IDKind), by cmd/mockgen's name for it. */
export type IdKind = keyof typeof ID_KINDS;

/** What resolves ids for World: every id of a kind now (IDLister), its fallback, and a reference resolver. */
export interface IdSources {
  /** Registry.idLister: undefined for a kind whose values pass through. */
  list(kind: IdKind): string[] | undefined;
  /** Registry.idFallbacks: ids a suffix naming no listed id resolves against (the threads removed in the last day). */
  fallback(kind: IdKind): string[] | undefined;
  /** Registry.refResolver: a kind given by reference (a project's name or a path inside it); undefined to resolve by suffix. */
  ref(kind: IdKind): ((ref: string) => string) | undefined;
}

/** whole: v has one of the kind's prefixes, and so is a full id. */
const whole = (kind: IdKind, v: string): boolean => ID_KINDS[kind].prefixes.some((p) => v.startsWith(p));

/** needsResolve: v may be a suffix (long enough, and not a full id with one of the kind's prefixes). */
function needsResolve(kind: IdKind, v: string): boolean {
  return ID_KINDS[kind].prefixes.length > 0 && Buffer.byteLength(v) >= MIN_ID_SUFFIX && !whole(kind, v);
}

/** ResolveID: the id itself when listed, else the one id ending in ref. */
export function resolveId(kind: IdKind, ref: string, ids: string[]): string {
  if (!needsResolve(kind, ref) || ids.includes(ref)) return ref;
  const matches = ids.filter((id) => id.endsWith(ref));
  const noun = ID_KINDS[kind].noun;
  if (matches.length === 1) return matches[0] ?? ref;
  if (matches.length === 0) throw new CommandError("notfound", `no ${noun} id ends in ${goQuote(ref)}`);
  matches.sort();
  throw new CommandError("invalid", `${goQuote(ref)} is ambiguous: ${String(matches.length)} ${noun} ids end in it (${matches.join(", ")}); give more characters`);
}

/** resolveRef: against the listed ids, then, when none ends in it, the kind's fallback ids. */
function resolveRef(sources: IdSources, kind: IdKind, ref: string, ids: string[]): string {
  try {
    return resolveId(kind, ref, ids);
  } catch (err) {
    if (!(err instanceof CommandError) || err.kind !== "notfound") throw err;
    const more = sources.fallback(kind);
    if (!more) throw err;
    try {
      return resolveId(kind, ref, more);
    } catch {
      throw err;
    }
  }
}

/**
 * resolveIDs: every id arg given as a suffix becomes the full id, in args and, for a
 * context-bound one, in the context. A resolution error carries the command's name.
 */
export function resolveIds(command: string, specs: ArgDef[], declared: DeclaredCommand | undefined, args: ParsedArgs, ctx: UiContext | undefined, sources: IdSources): UiContext | undefined {
  let eff = ctx;
  const named = <T>(fn: () => T): T => {
    try {
      return fn();
    } catch (err) {
      // Invoke wraps it with the name, a NotFound (a connect error) too.
      throw wrapError(command, err);
    }
  };
  for (const s of specs) {
    const d = declared?.args?.[s.name];
    const kind = d?.id as IdKind | undefined;
    const v = args.values[s.name] ?? "";
    if (!kind) continue;
    if (d?.idList && v !== "") {
      const ids = sources.list(kind);
      const out: string[] = [];
      for (const ref of v.replaceAll("\n", ",").split(",").map((p) => trimSpace(p)).filter(Boolean)) {
        const full = ids && needsResolve(kind, ref) ? named(() => resolveRef(sources, kind, ref, ids)) : ref;
        if (!out.includes(full)) out.push(full);
      }
      if (out.length === 0) throw new CommandError("invalid", `${command}: ${s.name} holds no ${ID_KINDS[kind].noun} ids`);
      args.values[s.name] = out.join(",");
      continue;
    }
    const byRef = sources.ref(kind);
    let full: string;
    if (byRef) {
      // Only a value the caller gave: a context's is an id already.
      if (v === "" || !args.given.has(s.name)) continue;
      // The resolver's words after the command's name, as Registry.prepare wraps them and the
      // daemon's commandError keeps them (withWords): space.remove: no space "sp-1" (…).
      full = named(() => byRef(v));
    } else {
      if (!needsResolve(kind, v)) continue;
      const ids = sources.list(kind);
      if (!ids) continue;
      full = named(() => resolveRef(sources, kind, v, ids));
    }
    args.values[s.name] = full;
    if (d?.context) eff = { ...eff, [CONTEXT_KEY[d.context]]: full } as UiContext;
  }
  return eff;
}

/**
 * shortIDHint: what Invoke adds to a NotFound when an id arg was given fewer characters
 * than a suffix needs, without its kind's prefix ("5b6"); "" otherwise.
 */
export function shortIdHint(specs: ArgDef[], declared: DeclaredCommand | undefined, args: ParsedArgs): string {
  for (const s of specs) {
    const kind = declared?.args?.[s.name]?.id as IdKind | undefined;
    const v = args.values[s.name] ?? "";
    if (!kind) continue;
    if (ID_KINDS[kind].prefixes.length === 0 || !args.given.has(s.name) || v === "" || Buffer.byteLength(v) >= MIN_ID_SUFFIX || whole(kind, v)) continue;
    return ` (an id suffix needs at least ${String(MIN_ID_SUFFIX)} characters)`;
  }
  return "";
}

/** renderConfirm: each {arg} of the template is the arg's value; an absent bool reads "false", anything else absent "(none)". */
export function renderConfirm(template: string, specs: ArgDef[], args: ParsedArgs): string {
  return template.replace(/\{([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\}/g, (_m, name: string) => {
    const v = args.values[name];
    if (v !== undefined && v !== "") return v;
    return specs.some((s) => s.name === name && s.type === ArgType.BOOL) ? "false" : "(none)";
  });
}

/** ConfirmDigest: what Command.BindConfirm carries, binding the yes to the message shown. */
export function confirmDigest(message: string): string {
  return createHash("sha256").update(message, "utf8").digest("hex").slice(0, 32);
}

/** The daemon's byteSize (export_writes.go), as unnamed_ask.go words a value's size. */
export function byteSize(n: number): string {
  if (n < 1024) return n === 1 ? "1 byte" : `${String(n)} bytes`;
  let f = n / 1024, unit = "KiB";
  for (const u of ["MiB", "GiB"]) {
    if (f < 1024) break;
    f /= 1024; unit = u;
  }
  return `${f.toFixed(1)} ${unit}`;
}

/** callLine: the call in the CLI's words, every arg with a value, defaults and context included. */
function callLine(command: string, specs: ArgDef[], declared: DeclaredCommand | undefined, args: ParsedArgs): string {
  let out = command;
  for (const s of specs) {
    const v = args.values[s.name];
    if (v === undefined) continue;
    if (s.type === ArgType.BOOL) out += v === "true" ? ` --${s.name}` : ` --${s.name}=false`;
    else if (s.type === ArgType.INT) out += ` --${s.name} ${v}`;
    else if (declared?.args?.[s.name]?.showSize && args.given.has(s.name)) out += ` --${s.name} <${byteSize(Buffer.byteLength(v, "utf8"))}>`;
    else if (v !== "") out += ` --${s.name} ${goQuote(v)}`;
  }
  return out;
}

/** unnamedAskMax: a question longer than this is refused, not cut (unnamedAskFits). */
const UNNAMED_ASK_MAX = 800;

function unnamedAskFits(command: string, msg: string): void {
  // utf8.RuneCountInString: code points.
  const n = Array.from(msg).length;
  if (n > UNNAMED_ASK_MAX) throw new CommandError("refused", `${command}: this call is too long to show the user (${String(n)} characters, at most ${String(UNNAMED_ASK_MAX)})`, true);
}

/** unnamedQuestion: the call as it will run, every value quoted, and what the call alone does not show. */
export function unnamedQuestion(command: string, specs: ArgDef[], declared: DeclaredCommand | undefined, args: ParsedArgs, detail: string): string {
  let msg = `Run this?\n${callLine(command, specs, declared, args)}`;
  if (detail) msg += `\n${detail}`;
  unnamedAskFits(command, msg);
  return msg;
}

/** unnamedConfirm: a Confirm command's own words to an unnamed caller, values that would draw lines quoted, then the call. */
export function unnamedConfirm(command: string, specs: ArgDef[], declared: DeclaredCommand | undefined, args: ParsedArgs, message: string, detail = ""): [message: string, detail: string] {
  let msg = message;
  let under = detail;
  for (const s of specs) {
    const v = args.values[s.name];
    if (s.type === ArgType.BOOL || s.type === ArgType.INT || v === undefined || v === "") continue;
    const q = goQuote(v);
    if (q.slice(1, -1) !== v) [msg, under] = [msg.replaceAll(v, q), under.replaceAll(v, q)];
  }
  // The call goes under the question, with its text.
  under = under ? `${under}\n${callLine(command, specs, declared, args)}` : callLine(command, specs, declared, args);
  unnamedAskFits(command, `${msg}\n${under}`);
  return [msg, under];
}
