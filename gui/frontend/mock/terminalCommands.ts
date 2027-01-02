/**
 * The terminal verbs, as internal/command registers them (commands_terminal.go,
 * commands_terminal_shell.go, commands_terminal_quick.go, and terminal.open in
 * commands_ui.go with commands_ui_focus_terminal.go): who owns a new shell, where it starts,
 * the tab it gets, a quick terminal, a reset, "Run again", and the ring of a thread's terminal
 * tabs. Their declarations are the daemon's (verb); this file is what each one does over the
 * mock's terminals (mock/world.ts) and layout (mock/layout.ts).
 */
import { TerminalState } from "../src/gen/codefoundry/v1/terminal_pb";
import type { UiContext } from "../src/gen/codefoundry/v1/command_pb";
import { verb, type CommandEntry } from "./command";
import { CommandError, commandPassing } from "./errors";
import { HOME } from "./filesystem";
import type { InvokeOut } from "./gitops";
import { askingThread, callerIsUser, callerThread, givenArg, goQuote } from "./invoke";
import { DENY_LABEL, legible, quoteArgs, shown, tildePath, type MockAsk } from "./requests";
import { layoutChange, layoutRpcError, panes, type Op, type Result, type State, type Tab } from "./layout";
import type { World } from "./world";
import { findWorkspace } from "./areas/projectWorkspaces";
import type { TerminalListResult } from "../src/pagelib/operations";

/** defaultShell: the user's login shell ($SHELL of the mock's user). */
export const DEFAULT_SHELL: readonly string[] = ["/bin/zsh", "-l"];

/** resetDetail: the command line a reset starts again, when it is not the plain shell's. */
function resetDetail(old: { argv: readonly string[] }): string {
  if (old.argv.length === 0 || (old.argv.length === DEFAULT_SHELL.length && old.argv.every((w, i) => w === DEFAULT_SHELL[i]))) return "";
  return `It starts again: ${old.argv.map(goQuote).join(" ")}`;
}
/** How long a new shell takes to print its prompt before --run types into it (typeRun's wait). */
const RUN_PROMPT_MS = 150;
/** commandCut: how the daemon ends a command line it cut at its cap. */
const COMMAND_CUT = "…";
/** notInProject. */
const NOT_IN_PROJECT = "is not inside a registered project";

// The terminal label contract (internal/termlabel).
const KIND = "kind";
const THREAD = "thread";
const PROJECT = "project";
const WORKTREE = "worktree";
const SLOT = "slot";
const REPLACES = "replaces";
const isShell = (l: Record<string, string>) => l[KIND] === "shell";
const isPanel = (l: Record<string, string>) => isShell(l) || l[KIND] === "action" || l[KIND] === "setup" || l[KIND] === "command";
const isQuick = (l: Record<string, string>) => isShell(l) && (l[THREAD] ?? "") !== "" && l[SLOT] === "quick";
const isFree = (l: Record<string, string>) => isShell(l) && !l[THREAD] && !l[PROJECT] && !l[WORKTREE];

/** termlabel.Shell: a shell owned by a worktree, and by a thread when one is given. */
export function shellLabels(thread: string, project: string, worktree: string): Record<string, string> {
  const l: Record<string, string> = { [KIND]: "shell", [PROJECT]: project, [WORKTREE]: worktree };
  if (thread) l[THREAD] = thread;
  return l;
}

/** termlabel.QuickShell: a thread's quick terminal. */
function quickLabels(thread: string, project: string, worktree: string): Record<string, string> {
  return { ...shellLabels(thread, project, worktree), [SLOT]: "quick" };
}

/** A terminal as a command's JSON gives it (protojson of the Terminal). */
/** The terminal as terminal.list has it now: the --json of a verb that starts one (terminalResult). */
async function terminalJson(world: World, id: string): Promise<string> {
  const list = (await world.operationResult("terminal.list", { terminal: id })) as { items: unknown[] };
  return JSON.stringify(list.items[0] ?? {});
}

/** InvalidArg's refusal (an *ArgError: InvalidArgument, its words alone). */
function invalidArg(message: string): never {
  throw new CommandError("invalid", message);
}

function failedPrecondition(message: string): never {
  throw new CommandError("refused", message);
}

/** SplitWords: s split into words like a POSIX shell would, without expansion. */
export function splitWords(s: string): string[] {
  const words: string[] = [];
  let cur = "";
  let inWord = false;
  const rs = Array.from(s);
  for (let i = 0; i < rs.length; i++) {
    const r = rs[i] ?? "";
    if (r === " " || r === "\t" || r === "\n") {
      if (inWord) words.push(cur);
      cur = "";
      inWord = false;
    } else if (r === "\\") {
      if (i + 1 >= rs.length) throw new Error("trailing backslash");
      cur += rs[++i] ?? "";
      inWord = true;
    } else if (r === "'") {
      const end = rs.indexOf("'", i + 1);
      if (end < 0) throw new Error("unterminated single quote");
      cur += rs.slice(i + 1, end).join("");
      i = end;
      inWord = true;
    } else if (r === '"') {
      i++;
      for (; i < rs.length && rs[i] !== '"'; i++) {
        if (rs[i] === "\\" && i + 1 < rs.length && '"\\$`'.includes(rs[i + 1] ?? "")) i++;
        cur += rs[i] ?? "";
      }
      if (i >= rs.length) throw new Error("unterminated double quote");
      inWord = true;
    } else {
      cur += r;
      inWord = true;
    }
  }
  if (inWord) words.push(cur);
  return words;
}

/** Args.Words. */
function words(args: Record<string, string>, name: string): string[] {
  try {
    return splitWords(args[name] ?? "");
  } catch (err) {
    return invalidArg(`argument "${name}": ${(err as Error).message}`);
  }
}

/**
 * runInput: a command line as the text to enter: CRLF becomes LF, trailing blank lines and
 * spaces go, and control characters other than tab and newline are refused. "" when blank.
 */
export function runInput(s: string): string {
  const text = s.replaceAll("\r\n", "\n").replace(/[\n\t ]+$/, "");
  if (text.trim() === "") return "";
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0;
    if ((c < 0x20 && ch !== "\t" && ch !== "\n") || c === 0x7f) invalidArg(`the command has a control character (U+${c.toString(16).toUpperCase().padStart(4, "0")})`);
  }
  return text;
}

/** runKeys without bracketed paste (the mock's shells never turn mode 2004 on): each newline is Return, one Return ends it. */
function runKeys(text: string): Uint8Array {
  return new TextEncoder().encode(`${text.replaceAll("\n", "\r")}\r`);
}

/** typeRun: once the shell has printed its prompt, the text entered into it. */
async function typeRun(world: World, id: string, text: string): Promise<void> {
  await new Promise((r) => setTimeout(r, RUN_PROMPT_MS));
  try {
    world.write(id, runKeys(text));
  } catch (err) {
    throw new CommandError("refused", `created terminal ${id}, but could not run the command: ${(err as Error).message}`);
  }
}

/** Who owns a new shell (its labels) and where it starts. */
export interface ShellOwner {
  thread: string;
  project: string;
  worktree: string;
  cwd: string;
}

/** within, as macOS volumes compare paths (case-insensitively). */
function within(path: string, root: string): boolean {
  if (!root) return false;
  const p = path.toLowerCase();
  const r = root.toLowerCase();
  return p === r || p.startsWith(`${r.replace(/\/$/, "")}/`);
}

/** The top-level folders of a Mac's disk: outside the home, the mock takes a path under one as a folder. */
const ROOT_FOLDERS = new Set(["Applications", "Library", "System", "Users", "Volumes", "bin", "cores", "dev", "etc", "opt", "private", "sbin", "tmp", "usr", "var"]);

/** Whether the mock's machine has a folder at abs (the terminal store's os.Stat): a checkout, a folder on the mock's disk, a path under a top-level folder outside the home. */
export function folderOnDisk(world: World, abs: string): boolean {
  if (!abs.startsWith("/")) return false;
  if (abs === "/") return true;
  for (const p of world.projects.values()) if ([p.path, ...p.worktrees.map((w) => w.path)].includes(abs)) return true;
  // A workspace's folder: the store makes its managed dir (dirs.go), and says when a root went.
  for (const w of world.workspaces.values()) if (!w.rootMissing && world.workspaceDirOf(w) === abs) return true;
  if (world.files?.kindAt(abs) === "dir") return true;
  if (world.files?.kindAt(abs) === "file") return false;
  if (within(abs, HOME)) return false;
  return ROOT_FOLDERS.has(abs.split("/")[1] ?? "");
}

/**
 * shellOwner: the active thread; else the active worktree (matched with the active project
 * when given, else the registered worktree containing it); else the worktree containing cwd,
 * else here. The shell starts in cwd, else where the owner was found. Without any of them it
 * fails with `missing`.
 */
export function shellOwner(world: World, ctx: UiContext | undefined, cwd: string, here: string, missing: string): ShellOwner {
  if (ctx?.activeThreadId) {
    const s = world.thread(ctx.activeThreadId);
    // Its worktree is still being made, or its setup failed before it was.
    if (!cwd && !s.worktreePath) throw commandPassing(`thread ${s.id} has no checkout yet`);
    return { thread: s.id, project: s.projectId, worktree: s.worktreePath, cwd: cwd || s.worktreePath };
  }
  let path = ctx?.activeWorktreePath ?? "";
  let start = cwd || path;
  if (!path) {
    path = cwd || here;
    start = path;
  }
  if (!path) invalidArg(missing);
  const wtPath = ctx?.activeWorktreePath ?? "";
  const projectId = ctx?.activeProjectId ?? "";
  let best: { project: string; path: string } | null = null;
  for (const p of world.projects.values()) {
    for (const w of p.worktrees) {
      if (wtPath && w.path === wtPath && (!projectId || p.id === projectId)) return { thread: "", project: p.id, worktree: w.path, cwd: start };
      if (within(path, w.path) && w.path.length > (best?.path.length ?? 0)) best = { project: p.id, path: w.path };
    }
  }
  if (!best) invalidArg(`${path} ${NOT_IN_PROJECT}`);
  return { thread: "", project: best.project, worktree: best.path, cwd: start };
}

/** A layout op as a command runs it, keep_focus for a call that does not move the user's focus. */
function apply(world: World, op: Op, keepFocus: boolean): { rev: number; changed: boolean; result: Result } {
  const before = world.layout.rev;
  try {
    const out = world.layout.apply(op, "", { keep_focus: keepFocus });
    return { ...out, changed: out.rev !== before };
  } catch (err) {
    throw layoutRpcError(err) as Error;
  }
}

/** layoutResult: the commit's JSON, with the message for the CLI only. */
function layoutResult(ctx: UiContext | undefined, c: { rev: number; changed: boolean; result: Result }, message: string, json?: unknown): InvokeOut {
  return {
    message: ctx?.activeView ? "" : message + (c.changed ? "" : " (nothing changed)"),
    resultJson: JSON.stringify(json ?? layoutChange(c)),
    layoutRevision: BigInt(c.rev),
  };
}

/** wantsFocus: --focus when given, else whether the user asked. */
function wantsFocus(ctx: UiContext | undefined, args: Record<string, string>): boolean {
  return givenArg(ctx, "focus") ? args.focus === "true" : callerIsUser(ctx);
}

/** onlyFocus: a verb that only moves the focus is refused from inside a thread without --focus. */
function onlyFocus(ctx: UiContext | undefined, args: Record<string, string>, name: string): void {
  if (!wantsFocus(ctx, args)) failedPrecondition(`${name} only moves the user's focus; from inside a thread pass --focus, and only when the user asked to be taken there`);
}

/** implicit: a default from the user's focus is refused for a call from inside a thread. */
function implicit(ctx: UiContext | undefined, arg: string, noun: string): void {
  if (callerIsUser(ctx)) return;
  invalidArg(`from inside a thread, name the ${noun} (--${arg}): the user's focused ${noun} is not yours to act on; \`code-foundry layout get\` lists the ids`);
}

/** The current space's focused pane (focused), refused from inside a thread. */
function focusedPane(st: State, ctx: UiContext | undefined, arg: string, noun: string) {
  implicit(ctx, arg, noun);
  const sp = st.spaces.find((s) => s.id === st.current_space);
  if (!sp?.focus) failedPrecondition("the current space has no pane");
  return panes(sp.root).find((p) => p.id === sp.focus);
}

function findTab(st: State, id: string): Tab | undefined {
  for (const sp of st.spaces) for (const p of panes(sp.root)) for (const t of p.tabs ?? []) if (t.id === id) return t;
  return undefined;
}

/**
 * openTerminalTab: new terminal id's tab, linked to thread and placed by the rules (or in
 * pane); from the user it takes the focus, from inside a thread it never does. The phrase for
 * the command's message.
 */
export function openTerminalTab(world: World, ctx: UiContext | undefined, thread: string, id: string, pane: string, focus = callerIsUser(ctx)): string {
  let c: ReturnType<typeof apply>;
  try {
    c = apply(world, { op: "open_surface", ...(pane ? { pane } : {}), tab: { id: "", kind: "terminal", ...(thread ? { thread } : {}), params: { terminal: id } }, focus, user: focus, by: askingThread(ctx) }, !focus);
  } catch (err) {
    throw new CommandError("refused", `created terminal ${id}, but could not open its tab: ${(err as Error).message}`);
  }
  if (!c.result.pane) return `; tab ${c.result.tab ?? ""} beside thread ${thread}`;
  return `; tab ${c.result.tab ?? ""} in pane ${c.result.pane ?? ""}`;
}

/** quickTerminal: thread's running quick terminal. */
function quickTerminal(world: World, thread: string): string {
  for (const t of world.terms.values()) if (isQuick(t.labels) && t.labels[THREAD] === thread && t.state !== TerminalState.EXITED) return t.id;
  return "";
}

/** ensureQuick: thread's running quick terminal, started in its checkout when it has none. */
function ensureQuick(world: World, ctx: UiContext | undefined, thread: string): { id: string; created: boolean } {
  const running = quickTerminal(world, thread);
  if (running) return { id: running, created: false };
  const o = shellOwner(world, { ...(ctx ?? {}), activeThreadId: thread } as UiContext, "", "", "the quick terminal needs a thread");
  return { id: world.create([...DEFAULT_SHELL], o.cwd, quickLabels(o.thread, o.project, o.worktree), "shell").id, created: true };
}

/** hasTerminal. */
const hasTerminal = (ctx: UiContext | undefined) => (ctx?.activeTerminalId ?? "") !== "";

/** findShell: terminal id when it is a shell. */
function findShell(world: World, id: string, name: string) {
  const t = world.terms.get(id);
  if (!t) throw new CommandError("notfound", `no terminal ${id}`);
  if (!isShell(t.labels)) failedPrecondition(`terminal.${name}: terminal ${id} is not a shell`);
  return t;
}

/** resetPlace: where a reset of shell old starts, and its labels (a copy without replaces). */
function resetPlace(world: World, old: { id: string; labels: Record<string, string> }): { cwd: string; labels: Record<string, string> } {
  const { [REPLACES]: _replaced, ...labels } = old.labels;
  if (isFree(labels)) return { cwd: HOME, labels };
  if (labels[THREAD]) {
    const th = world.thread(labels[THREAD]);
    if (!th.worktreePath) throw commandPassing(`thread ${th.id} has no checkout yet`);
    labels[PROJECT] = th.projectId;
    labels[WORKTREE] = th.worktreePath;
    return { cwd: th.worktreePath, labels };
  }
  if (labels[WORKTREE]) return { cwd: labels[WORKTREE], labels };
  return failedPrecondition(`terminal ${old.id} has no directory to reset to`);
}

/** killTerminalName: the terminal's title label, action name or foreground job, quoted; else its id. */
/** command.RunningIn: what runs in terminal id, "" for none (exited, or a shell at its prompt). */
export function runningIn(world: World, id: string): string {
  const t = world.terms.get(id);
  if (!t || t.state === TerminalState.EXITED) return "";
  if (isShell(t.labels)) return t.foreground.trim();
  return t.foreground.trim() || t.argv.join(" ");
}

function killTerminalName(world: World, id: string): string {
  const t = world.terms.get(id);
  const name = t ? (t.labels.title ?? "").trim() || (t.labels["action.name"] ?? "").trim() || t.foreground.trim() : "";
  return name ? `“${name}”` : id;
}


/** A tabwriter table (minwidth 0, padding 2), the last column not padded. */
function table(rows: string[][]): string {
  const widths: number[] = [];
  for (const r of rows) r.forEach((c, i) => (widths[i] = Math.max(widths[i] ?? 0, Array.from(c).length)));
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c + " ".repeat((widths[i] ?? 0) - Array.from(c).length + 2))).join("")).join("\n");
}

/** sendLine: the shell that terminal.send types into, and the line. */
function sendLine(world: World, a: Record<string, string>) {
  const t = findShell(world, a.terminal ?? "", "send");
  if (t.state === TerminalState.EXITED) failedPrecondition(`terminal ${t.id} has exited`);
  if (t.foreground) throw commandPassing(`terminal ${t.id} is running ${t.foreground}; run it again once that has ended`);
  const line = a.run || t.lastCommand;
  if (line.trim() === "") failedPrecondition(`terminal ${t.id} has no last command`);
  if (line.endsWith(COMMAND_CUT)) failedPrecondition(`terminal ${t.id}'s last command is too long to run again`);
  return { t, text: runInput(line) };
}

/** terminal_keys.go: what --keys names, as xterm sends it in its normal cursor mode. */
const KEY_BYTES: Record<string, string> = {
  enter: "\r", tab: "\t", "shift-tab": "\x1b[Z", escape: "\x1b", backspace: "\x7f", delete: "\x1b[3~", space: " ",
  up: "\x1b[A", down: "\x1b[B", right: "\x1b[C", left: "\x1b[D", home: "\x1b[H", end: "\x1b[F", pageup: "\x1b[5~", pagedown: "\x1b[6~",
};
const MAX_SEND_TEXT = 4096;
const MAX_SEND_KEYS = 64;

/** typedInput: the --text or --keys of a call, arg "" for neither; one of --run, --text and --keys at most. */
function typedInput(a: Record<string, string>): { data: string; shown: string; arg: "" | "text" | "keys" } {
  if (["run", "text", "keys"].filter((n) => a[n]).length > 1) invalidArg("pass one of --run, --text and --keys");
  const text = a.text ?? "";
  if (text) {
    const bytes = new TextEncoder().encode(text).length;
    if (bytes > MAX_SEND_TEXT) invalidArg(`${String(bytes)} bytes, over ${String(MAX_SEND_TEXT)}: type it in parts, or write it to a file`);
    const t = text.replaceAll("\r\n", "\n");
    for (const ch of t) {
      const c = ch.codePointAt(0) ?? 0;
      if ((c < 0x20 && ch !== "\t" && ch !== "\n") || c === 0x7f) invalidArg(`the text has a control character (U+${c.toString(16).toUpperCase().padStart(4, "0")}): press it with --keys`);
    }
    return { data: t.replaceAll("\n", "\r"), shown: t, arg: "text" };
  }
  const names = (a.keys ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (names.length === 0) return { data: "", shown: "", arg: "" };
  if (names.length > MAX_SEND_KEYS) invalidArg(`${String(names.length)} keys, over ${String(MAX_SEND_KEYS)}`);
  const data = names.map((n) => {
    const ctrl = /^ctrl-([a-z])$/.exec(n);
    const k = KEY_BYTES[n] ?? (ctrl ? String.fromCharCode((ctrl[1] ?? "a").charCodeAt(0) - 96) : undefined);
    if (k === undefined) invalidArg(`no key ${goQuote(n)}: enter, tab, shift-tab, escape, backspace, delete, space, up, down, left, right, home, end, pageup, pagedown, or ctrl-a to ctrl-z`);
    return k;
  }).join("");
  return { data, shown: names.join(" "), arg: "keys" };
}

/** typeTarget: any terminal of the app's that still runs. */
function typeTarget(world: World, id: string) {
  if (!id) invalidArg("name a terminal");
  const t = world.terms.get(id);
  if (!t) throw new CommandError("notfound", `no terminal ${id}`);
  if (t.state === TerminalState.EXITED) failedPrecondition(`terminal ${id} has exited`);
  return t;
}

/** typeAsk: terminal.send's question for --text and --keys, none for the caller's own command's terminal. */
function typeAsk(world: World, ctx: UiContext | undefined, a: Record<string, string>, typed: ReturnType<typeof typedInput>): MockAsk | null {
  const t = typeTarget(world, a.terminal ?? "");
  const caller = callerThread(ctx);
  if (caller && t.labels.kind === "command" && t.labels.thread === caller) return null;
  shown(typed.arg, typed.shown);
  return {
    title: `Type ${typed.arg === "keys" ? "these keys" : "this text"} into your terminal?`, summary: `Type ${typed.shown} into a terminal`, command: typed.shown,
    note: `It goes to ${terminalPlace(t)}. What is typed there can run a command, outside the sandbox. The thread does not get its output.`,
    allow: "Type once", deny: DENY_LABEL, inThread: true, call: { command: "terminal.send", args: { terminal: t.id, [typed.arg]: a[typed.arg] ?? "" } },
  };
}

/** terminalPlace: a terminal by what the user knows it by, and what runs there now: what gets what is typed. */
function terminalPlace(t: { labels: Record<string, string>; cwd: string; liveCwd?: string; title?: string; foreground?: string; argv: string[] }): string {
  const cwd = t.liveCwd || t.cwd;
  const name = isQuick(t.labels) ? "a thread's quick terminal" : t.title ? `the terminal \u201c${cardWords(t.title)}\u201d` : "the terminal";
  return `${name} in ${legible(tildePath(cwd))}, where ${cardWords(t.foreground || quoteArgs(t.argv))} runs`;
}

/** cardWords: what the call did not give, legible and cut at 80 characters. */
function cardWords(s: string): string {
  const chars = Array.from(s);
  return legible(chars.length > 80 ? `${chars.slice(0, 79).join("")}\u2026` : s);
}

/**
 * newTerminalAsk (asks_terminal.go): terminal.new's question for a call with a command line. The
 * command gets a terminal of its own rather than a shell with the line typed in, so that all of
 * its text is that command's. --replace only says where it runs, and --no-thread runs it in the
 * home folder. --replace alone starts the old shell's program again: a login shell asks nothing,
 * and any other is a command line.
 */
function newTerminalAsk(world: World, ctx: UiContext | undefined, a: Record<string, string>): MockAsk | null {
  let argv = words(a, "argv");
  let line = runInput(a.run ?? "");
  if (argv.length === 0 && line === "" && a.replace) argv = againArgv(world, a.replace);
  let arg = "run";
  if (argv.length === 0 && line === "") return null; // a shell for the user, with nothing in it
  if (argv.length > 0 && line !== "") invalidArg("pass --run or --argv, not both: the command that the user allows is the terminal's own program, not a line typed into another one");
  if (line !== "") argv = [DEFAULT_SHELL[0] ?? "/bin/zsh", "-lc", line];
  else [arg, line] = ["argv", quoteArgs(argv)];
  shown(arg, line);
  return runAsk(argv, line, askOwner(world, ctx, a));
}

/** againArgv: what terminal.new --replace starts again of shell id; none for a login shell, or for a shell that is not there (the call refuses it). */
function againArgv(world: World, id: string): string[] {
  const t = world.terms.get(id);
  if (!t || !isShell(t.labels) || resetDetail(t) === "") return [];
  return [...t.argv];
}

/** workspaceAlone: --workspace names where the shell starts, so nothing else may (commands_terminal.go). */
function workspaceAlone(a: Record<string, string>): void {
  if (!(a.workspace ?? "").trim()) return;
  for (const other of ["cwd", "no-thread", "replace", "key"]) {
    if (a[other] !== undefined && a[other] !== "") invalidArg(`the workspace's folder is where it starts: not with --${other}`);
  }
}

/** workspaceShellOwner: the asking thread, else the main checkout of the workspace's first registered project, in the workspace's folder. */
function workspaceShellOwner(world: World, ctx: UiContext | undefined, ref: string): ShellOwner {
  const w = findWorkspace(world, ref);
  const dir = world.workspaceDirOf(w);
  if (w.rootMissing) failedPrecondition(`workspace ${w.name}'s folder ${dir} is missing: workspace edit --root sets where it went`);
  if (ctx?.activeThreadId) return shellOwner(world, ctx, dir, "", "");
  const id = w.members.find((m) => world.projects.has(m));
  if (!id) failedPrecondition(`workspace ${w.name} has no registered project to own a shell`);
  return { thread: "", project: id, worktree: world.mainPathOf(id), cwd: dir };
}

/** newShellOwner: who owns a new shell and where it starts. */
function newShellOwner(world: World, ctx: UiContext | undefined, a: Record<string, string>): ShellOwner {
  const ref = (a.workspace ?? "").trim();
  if (ref) return workspaceShellOwner(world, ctx, ref);
  return shellOwner(world, ctx, a.cwd ?? "", a.here ?? "", "terminal.new needs a thread, a worktree, or --cwd inside a registered project");
}

/** askOwner: where terminal.new would start the shell. */
function askOwner(world: World, ctx: UiContext | undefined, a: Record<string, string>): { cwd: string; project: string; worktree: string } {
  workspaceAlone(a);
  if (a.replace) {
    const { cwd, labels } = resetPlace(world, findShell(world, a.replace, "new --replace"));
    return { cwd, project: labels[PROJECT] ?? "", worktree: labels[WORKTREE] ?? "" };
  }
  if (a["no-thread"] === "true") return { cwd: HOME, project: "", worktree: "" };
  return newShellOwner(world, ctx, a);
}

/** runAsk: the question before argv runs for o. */
function runAsk(argv: string[], line: string, o: { cwd: string; project: string; worktree: string }): MockAsk {
  shown("cwd", o.cwd);
  return {
    title: "Run this command outside the sandbox?", summary: `Run ${line}`, command: line,
    note: `Runs in ${tildePath(o.cwd)}, in a terminal of its own, which the thread can type into.`, allow: "Run once", deny: DENY_LABEL, inThread: true,
    run: { argv, cwd: o.cwd, project: o.project, worktree: o.worktree },
  };
}

/** replaceShell: terminal.new --replace, a fresh shell in place of shell old, in its owner's folder now, with its labels. */
async function replaceShell(world: World, a: Record<string, string>, argv: string[], run: string): Promise<InvokeOut> {
  if (a["no-thread"] === "true" || a.cwd) invalidArg("a shell in place of another starts where its owner works: leave out --no-thread and --cwd");
  const old = findShell(world, a.replace ?? "", "new --replace");
  const { cwd, labels } = resetPlace(world, old);
  labels[REPLACES] = old.id;
  const t = world.create(argv.length ? argv : old.argv, cwd, labels, "shell", { cols: old.cols, rows: old.rows });
  // The daemon's glue: the old terminal's tab follows the new one (replace_terminal).
  world.followReset(old.id, t.id);
  try {
    await world.close(old.id);
  } catch (err) {
    if (!(err instanceof CommandError && err.kind === "notfound")) throw new CommandError("refused", `started terminal ${t.id} in ${cwd}, but could not close ${old.id}: ${(err as Error).message}`);
  }
  let msg = `replaced terminal ${old.id}: ${t.id} starts in ${cwd}`;
  if (run) {
    await typeRun(world, t.id, run);
    msg += " and ran the command in it";
  }
  return { message: msg, resultJson: await terminalJson(world, t.id) };
}

/** quickRun: terminal.quick --run, typed into the thread's quick terminal at its prompt, else a new terminal of the thread runs it. */
async function quickRun(world: World, ctx: UiContext | undefined, a: Record<string, string>): Promise<InvokeOut> {
  if (a.open === "false") invalidArg("--run types into the quick terminal, so it does not close it");
  const run = runInput(a.run ?? "");
  const thread = a.thread || ctx?.activeThreadId || "";
  if (!thread) invalidArg("the quick terminal belongs to a thread: run it with a thread (--thread)");
  const result = (terminalId: string, message: string) => ({ message, resultJson: JSON.stringify({ revision: 0, threadId: thread, open: false, terminalId }) });
  const running = quickTerminal(world, thread);
  // AtPrompt: no foreground job (POST /__mock/terminal/facts sets one).
  if (running && !world.term(running).foreground) {
    await typeRun(world, running, run);
    return result(running, `thread ${thread}'s quick terminal is ${running}; ran the command in it`);
  }
  const c = { ...(ctx ?? {}), activeThreadId: thread } as UiContext;
  const owner = shellOwner(world, c, "", "", "the quick terminal belongs to a thread");
  const labels = running ? shellLabels(owner.thread, owner.project, owner.worktree) : quickLabels(owner.thread, owner.project, owner.worktree);
  const t = world.create([...DEFAULT_SHELL], owner.cwd, labels, "shell");
  let msg = running ? `thread ${thread}'s quick terminal ${running} is busy; created terminal ${t.id}` : `created thread ${thread}'s quick terminal ${t.id}`;
  // Busy: never typed into a command that is running; a new shell of the thread runs it.
  if (running) msg += openTerminalTab(world, c, owner.thread, t.id, "", wantsFocus(c, a));
  await typeRun(world, t.id, run);
  return result(t.id, `${msg} and ran the command in it`);
}

export function terminalCommands(world: World): CommandEntry[] {
  // The panel's terminals: a shell, an action run, a skill's setup (IsShellTerminal).
  const isPanelTerminal = (ctx: UiContext | undefined) => {
    const t = world.terms.get(ctx?.activeTerminalId ?? "");
    return t !== undefined && isPanel(t.labels);
  };
  return [
    verb("terminal.new", {
      // No When: only the call without arguments needs a thread or a worktree to own the shell
      // (canStartShell). Run says what it lacks.
      callWhen: (ctx) => Boolean(ctx?.activeThreadId || ctx?.activeWorktreePath || !ctx?.activeView),
      callDetail: (_ctx, a) => (a.replace ? resetDetail(findShell(world, a.replace, "new --replace")) : ""),
      asks: (ctx, a) => newTerminalAsk(world, ctx, a),
      run: async (ctx, a) => {
        if (a.key) invalidArg("a key names a plugin's own terminal: only that plugin's page opens one by it");
        workspaceAlone(a);
        // The mock's hooks for a slow or failing start (POST /__mock/terminal/new).
        const fail = world.terminalNewFail;
        world.terminalNewFail = null;
        if (world.terminalNewDelayMs > 0) await new Promise((r) => setTimeout(r, world.terminalNewDelayMs));
        if (fail !== null) throw new CommandError("refused", fail);
        let argv = words(a, "argv");
        const run = runInput(a.run ?? "");
        if (a.replace) return replaceShell(world, a, argv, run);
        if (argv.length === 0) argv = [...DEFAULT_SHELL];
        if (a["no-thread"] === "true") {
          // Given, not filled in from the active thread (Args.Given).
          if (givenArg(ctx, "thread") || a.cwd) invalidArg("a shell of no thread starts in the home folder: leave out --thread and --cwd");
          const t = world.create(argv, HOME, { [KIND]: "shell" }, "shell");
          let msg = `created terminal ${t.id} in ${HOME}`;
          msg += openTerminalTab(world, ctx, "", t.id, a.pane ?? "", wantsFocus(ctx, a));
          if (run) {
            await typeRun(world, t.id, run);
            msg += " and ran the command in it";
          }
          return { message: msg, resultJson: await terminalJson(world, t.id) };
        }
        const owner = newShellOwner(world, ctx, a);
        // Manager.Create: the shell starts only in a folder.
        if (!folderOnDisk(world, owner.cwd)) throw new CommandError("invalid", `invalid terminal spec: cwd ${goQuote(owner.cwd)} is not a directory`);
        const t = world.create(argv, owner.cwd, shellLabels(owner.thread, owner.project, owner.worktree), "shell");
        let msg = `created terminal ${t.id}`;
        msg += openTerminalTab(world, ctx, owner.thread, t.id, a.pane ?? "", wantsFocus(ctx, a));
        if (run) {
          await typeRun(world, t.id, run);
          msg += " and ran the command in it";
        }
        return { message: msg, resultJson: await terminalJson(world, t.id) };
      },
    }),
    verb("terminal.list", {
      run: async (_ctx, a) => {
        // One read, which the text shows and the JSON is. It has no command lines, so the text says only whether something runs.
        const args = Object.fromEntries(["terminal", "key", "thread", "plugin"].filter((k) => a[k]).map((k) => [k, a[k]]));
        const list = (await world.operationResult("terminal.list", args)) as TerminalListResult;
        const rows = [["ID", "STATE", "CWD", "BUSY", "LABELS"]];
        for (const t of list.items) {
          const state = t.state === "exited" && t.exitCode !== undefined ? `exited ${String(t.exitCode)}` : t.state;
          const labels = t.labels.length === 0 ? "-" : t.labels.map((l) => `${l.name}=${l.value}`).join(" ");
          rows.push([t.id, state, t.liveCwd || t.cwd, t.busy ? "yes" : "-", labels]);
        }
        return { message: table(rows), resultJson: JSON.stringify(list) };
      },
    }),
    verb("terminal.remove", {
      when: hasTerminal,
      // A terminal that is neither a shell nor an action's run asks first while it runs (ConfirmIf).
      confirmIf: (_ctx, a) => {
        const t = world.terms.get(a.terminal ?? "");
        return t !== undefined && t.state !== TerminalState.EXITED && !isPanel(t.labels);
      },
      confirm: (_ctx, a) => {
        const t = world.terms.get(a.terminal ?? "");
        const running = t ? t.foreground.trim() || t.argv.join(" ") : "";
        return [`End ${killTerminalName(world, a.terminal ?? "")}?`, `${running || "Its program"} is still running in it.`];
      },
      run: async (_ctx, a) => {
        const id = a.terminal ?? "";
        const t = world.terms.get(id);
        if (!t) throw new CommandError("notfound", `no terminal ${id}`);
        if (t.state === TerminalState.EXITED) {
          world.remove(id);
          return { message: `removed terminal ${id}`, resultJson: "" };
        }
        if (isPanel(t.labels)) {
          await world.close(id);
          return { message: `closed terminal ${id}`, resultJson: "" };
        }
        await world.hangup(id);
        try {
          world.remove(id);
        } catch (err) {
          if (!(err instanceof CommandError && err.kind === "notfound")) throw err;
        }
        return { message: `killed and removed terminal ${id}`, resultJson: "" };
      },
    }),
    verb("terminal.send", {
      // Text and keys go to any terminal; a line only to a shell, which run says.
      when: hasTerminal,
      callWhen: isPanelTerminal,
      // sendAsk: the line goes into a shell of the user's, as if they had typed it; text and keys can run one too.
      asks: (ctx, a) => {
        const typed = typedInput(a);
        if (typed.arg) return typeAsk(world, ctx, a, typed);
        const { t, text } = sendLine(world, a);
        shown("run", text);
        return {
          title: "Type this command into your terminal?", summary: `Type ${text} into a terminal`, command: text,
          note: `It runs outside the sandbox, in ${terminalPlace(t)}. The thread does not get its output.`,
          allow: "Run once", deny: DENY_LABEL, inThread: true, call: { command: "terminal.send", args: { terminal: t.id, run: text } },
        };
      },
      run: async (_ctx, a) => {
        const typed = typedInput(a);
        if (typed.arg) {
          const t = typeTarget(world, a.terminal ?? "");
          world.write(t.id, new TextEncoder().encode(typed.data));
          return { message: `typed into terminal ${t.id}`, resultJson: "" };
        }
        const { t, text } = sendLine(world, a);
        await typeRun(world, t.id, text);
        return { message: `ran ${text} in terminal ${t.id}`, resultJson: "" };
      },
    }),
    verb("terminal.quick", {
      // quickRunAsk: --run runs as terminal.new --run would run it for the thread.
      asks: (ctx, a) => {
        const line = runInput(a.run ?? "");
        if (!line) return null;
        shown("run", line);
        const at = a.thread ? { ...ctx, activeThreadId: a.thread } as UiContext : ctx;
        return runAsk([DEFAULT_SHELL[0] ?? "/bin/zsh", "-lc", line], line, shellOwner(world, at, "", "", "the quick terminal belongs to a thread: name one"));
      },
      run: async (ctx, a) => {
        if (a.run) return quickRun(world, ctx, a);
        const st = world.layout.state();
        let thread = a.thread ?? "";
        if (!thread) {
          const p = focusedPane(st, ctx, "thread", "thread");
          const tab = p?.tabs?.find((t) => t.id === p.active);
          if (!tab?.thread) invalidArg("the focused tab belongs to no thread: name one");
          thread = tab.thread;
        } else {
          if (!givenArg(ctx, "thread")) implicit(ctx, "thread", "thread");
          world.thread(thread);
        }
        const open = st.threads?.[thread]?.quick?.open === true;
        const height = Number(a.height ?? "0");
        if (height < 0) invalidArg("a height below zero");
        const want = a.open !== undefined ? a.open === "true" : !open;
        if (givenArg(ctx, "height") && a.open === undefined) {
          // A height drag: the open state stays as it is.
          const c = apply(world, { op: "set_quick", thread, open, height }, !callerIsUser(ctx));
          return layoutResult(ctx, c, `thread ${thread}'s quick terminal is ${String(height)} px high`, { revision: c.rev, threadId: thread, open });
        }
        const focus = wantsFocus(ctx, a);
        const res: { revision: number; threadId: string; open: boolean; terminalId?: string } = { revision: 0, threadId: thread, open: want };
        let msg = `closed thread ${thread}'s quick terminal`;
        if (want) {
          const q = ensureQuick(world, ctx, thread);
          res.terminalId = q.id;
          msg = `opened thread ${thread}'s quick terminal ${q.id}${q.created ? " (started)" : ""}`;
          if (focus) apply(world, { op: "open_thread", thread, focus: true }, false);
        }
        const c = apply(world, { op: "set_quick", thread, open: want, height }, !focus);
        res.revision = c.rev;
        return layoutResult(ctx, c, msg, res);
      },
    }),
    verb("terminal.detach-companion", {
      run: (ctx, a) => {
        if (!callerIsUser(ctx)) failedPrecondition("only the user can detach another plugin's terminal");
        const st = world.layout.state();
        const id = a.tab || focusedPane(st, ctx, "tab", "tab")?.active;
        const tab = id && findTab(st, id);
        if (!tab || tab.kind !== "terminal" || !tab.params?.companion) failedPrecondition("this tab has no plugin link");
        const { companion: _link, companionPlugin: name, ...params } = tab.params;
        const c = apply(world, { op: "set_tab_params", tab: tab.id, params }, false);
        return Promise.resolve(layoutResult(ctx, c, `detached terminal from ${name ?? ""}`));
      },
    }),
    verb("terminal.cycle", {
      run: (ctx, a) => {
        onlyFocus(ctx, a, "terminal.cycle");
        const st = world.layout.state();
        let from: Tab | undefined;
        if (a.tab) {
          from = findTab(st, a.tab);
          if (!from) throw new CommandError("notfound", `no tab ${a.tab}`);
        } else {
          const p = focusedPane(st, ctx, "tab", "tab");
          from = p?.tabs?.find((t) => t.id === p.active);
          if (!from) failedPrecondition("no tab has the focus");
        }
        const step = nextInRing(st, from);
        let op: Op = { op: "focus_tab", tab: step.tab };
        let msg = `focused tab ${step.tab}`;
        if (step.tab === "") {
          op = { op: "open_thread", thread: step.thread, focus: true };
          msg = `opened thread ${step.thread}`;
        } else if (step.tab === from.id) msg = `thread ${step.thread} has no terminal tab to cycle to`;
        const c = apply(world, op, false);
        return Promise.resolve(layoutResult(ctx, c, msg));
      },
    }),
    verb("terminal.open", {
      run: (ctx, a) => {
        const id = a.terminal ?? "";
        const focus = wantsFocus(ctx, a);
        const t = world.terms.get(id);
        if (!t) throw new CommandError("notfound", `no terminal ${id}`);
        const thread = t.labels[THREAD] ?? "";
        let tab: string;
        let existing: boolean;
        if (isQuick(t.labels) && thread) {
          existing = apply(world, { op: "open_thread", thread, focus }, !focus).result.existing ?? false;
          apply(world, { op: "set_quick", thread, open: true }, !focus);
          tab = `opened thread ${thread}'s quick terminal ${id}`;
        } else {
          const pane = a.pane ?? "";
          const c = apply(world, { op: "open_surface", ...(pane ? { pane } : {}), tab: { id: "", kind: "terminal", ...(thread ? { thread } : {}), params: { terminal: id } }, focus, user: focus }, !focus);
          existing = c.result.existing ?? false;
          tab = `terminal ${id} ${focus ? "has the focus" : "is open"} as tab ${c.result.tab ?? ""} in pane ${c.result.pane ?? ""}`;
        }
        const resultJson = JSON.stringify({ existing, focused: focus });
        if (!focus) return Promise.resolve({ message: tab, resultJson });
        const sent = world.emitTo({ intent: { case: "focusTerminal", value: { terminalId: id } } });
        return Promise.resolve({ message: `${tab}; ${sent.windowsPhrase()}`, resultJson });
      },
    }),
  ];
}

/**
 * NextInRing (internal/layout/terminals.go): the thread's tab, then each of its terminal tabs
 * in its space in layout order, then the thread's tab again; from any other of its tabs, the
 * first terminal. "" for the thread's tab when it has none open (the verb opens the thread).
 */
function nextInRing(st: State, from: Tab): { thread: string; tab: string } {
  const thread = from.thread ?? "";
  if (!thread) failedPrecondition(`tab ${from.id} belongs to no thread: failed precondition`);
  // SpaceOf: the thread's space, else the default one.
  const space = st.threads?.[thread]?.space ?? st.default_space;
  const ring: string[] = [];
  let threadTab = "";
  for (const sp of st.spaces) {
    for (const p of panes(sp.root)) {
      for (const x of p.tabs ?? []) {
        if (sp.id === space && x.kind === "terminal" && x.thread === thread) ring.push(x.id);
        if (!threadTab && x.kind === "thread" && x.thread === thread) threadTab = x.id;
      }
    }
  }
  const i = ring.indexOf(from.id);
  let next = threadTab;
  if (from.kind === "terminal" && i >= 0 && i + 1 < ring.length) next = ring[i + 1] ?? "";
  else if (from.kind === "terminal" && i >= 0) {
    // the last terminal: back to the thread
  } else if (ring.length > 0) next = ring[0] ?? "";
  return { thread, tab: next };
}
