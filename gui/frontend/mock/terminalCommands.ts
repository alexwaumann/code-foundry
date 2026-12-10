/**
 * The terminal verbs, as internal/command registers them (commands_terminal.go,
 * commands_terminal_shell.go, commands_terminal_quick.go, and ui.focus.terminal in
 * commands_ui.go with commands_ui_focus_terminal.go): who owns a new shell, where it starts,
 * the tab it gets, a quick terminal, a reset, "Run again", and the ring of a thread's terminal
 * tabs. Their declarations are the daemon's (verb); this file is what each one does over the
 * mock's terminals (mock/world.ts) and layout (mock/layout.ts).
 */
import { create, toJsonString } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { TerminalSchema, TerminalState } from "../src/gen/codefoundry/v1/terminal_pb";
import type { UiContext } from "../src/gen/codefoundry/v1/command_pb";
import { verb, type CommandEntry } from "./command";
import { CommandError } from "./errors";
import { HOME } from "./filesystem";
import type { InvokeOut } from "./gitops";
import { callerIsUser, callerUntrusted, givenArg, goQuote, pageAskFits, untrusted } from "./invoke";
import { pageAsks } from "./areas/settingsCommands";
import { layoutRpcError, panes, type Op, type Result, type State, type Tab } from "./layout";
import type { World } from "./world";

/** defaultShell: the user's login shell ($SHELL of the mock's user). */
export const DEFAULT_SHELL: readonly string[] = ["/bin/zsh", "-l"];

/**
 * The mock machine's PATH and what its folders hold: the daemon looks a program up on the
 * PATH of the terminal's environment (its own, under a spec's PATH), which the mock cannot
 * read from a machine, so this fixture stands in for it.
 */
export const MOCK_PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";
const EXECUTABLES: Record<string, readonly string[]> = {
  "/opt/homebrew/bin": ["bun", "claude", "fish", "gh", "go", "node", "npm", "npx", "pnpm", "rg", "tmux"],
  "/usr/local/bin": ["code-foundry"],
  "/usr/bin": ["awk", "curl", "env", "false", "find", "git", "grep", "head", "less", "make", "open", "python3", "say", "sed", "ssh", "tail", "top", "true", "vim", "yes"],
  "/bin": ["bash", "cat", "cp", "date", "echo", "kill", "ls", "mkdir", "mv", "ps", "pwd", "rm", "sh", "sleep", "zsh"],
  "/usr/sbin": [],
  "/sbin": [],
};

/** Folders of the machine outside the mock's tree that every Mac has. */
const SYSTEM_FOLDERS = new Set(["/", "/tmp", "/private/tmp", "/Users", "/usr", "/opt", "/Applications", ...Object.keys(EXECUTABLES)]);

/** filepath.Join + Clean for the paths a spec names. */
function joinPath(dir: string, name: string): string {
  const out: string[] = [];
  for (const part of `${name.startsWith("/") ? "" : dir}/${name}`.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return `/${out.join("/")}`;
}

/**
 * os.Stat(path).IsDir() on the mock's machine: a folder of the mock's tree or disk, one every
 * Mac has, or a place inside a registered checkout (the mock's tree does not list a
 * checkout folder by folder).
 */
export function isDir(world: World, path: string): boolean {
  const kind = world.files?.kindAt(path);
  if (kind !== undefined) return kind === "dir";
  return SYSTEM_FOLDERS.has(path) || [...world.projects.values()].some((r) => [r.path, ...r.worktrees.map((w) => w.path)].some((root) => path === root || path.startsWith(`${root}/`)));
}

/** A fixture executable, or a file on the mock's disk (its mode is not modelled). */
function executable(world: World, abs: string): boolean {
  const slash = abs.lastIndexOf("/");
  return (EXECUTABLES[abs.slice(0, slash) || "/"] ?? []).includes(abs.slice(slash + 1)) || world.files?.kindAt(abs) === "file";
}

/**
 * The terminal store's prepare and start for a spec (internal/store/terminal manager.go,
 * env.go, pty.go), past the size: its folder must be a folder, and its program on the
 * environment's PATH (a name with a slash is exec'd as it is, and fails to start when
 * nothing is there). Returns the folder the terminal starts in.
 */
export function checkTerminalSpec(world: World, argv: readonly string[], cwd: string, env: readonly string[] = []): string {
  if (argv.length === 0 || argv[0] === "") throw new CommandError("invalid", "invalid terminal spec: empty argv");
  const dir = cwd || HOME;
  if (!isDir(world, dir)) throw new CommandError("invalid", `invalid terminal spec: cwd ${goQuote(dir)} is not a directory`);
  const name = argv[0] ?? "";
  if (name.includes("/")) {
    if (!executable(world, joinPath(dir, name))) throw new ConnectError(`start ${name}: fork/exec ${name}: no such file or directory`, Code.Internal);
    return dir;
  }
  // envValue: the last PATH= the spec's environment sets wins over the daemon's own.
  const path = env.findLast((kv) => kv.startsWith("PATH="))?.slice("PATH=".length) ?? MOCK_PATH;
  for (const d of path.split(":")) {
    if (executable(world, joinPath(d || dir, name))) return dir;
  }
  throw new CommandError("invalid", `invalid terminal spec: ${goQuote(name)} not found in PATH`);
}

/**
 * resetAsks: a reset starts the old terminal's argv again, so one started with a command
 * line of its own (terminal.new --argv, which asks a page) asks a page again before its
 * reset runs it. A plain shell's reset runs unasked, as a plain shell's start does.
 */
function resetAsks(ctx: UiContext | undefined, old: { id: string; argv: readonly string[] }): void {
  if (old.argv.length === 0 || (old.argv.length === DEFAULT_SHELL.length && old.argv.every((w, i) => w === DEFAULT_SHELL[i]))) return;
  const ask = `Run this?\nterminal.reset --id ${goQuote(old.id)}\nIt starts again: ${old.argv.map(goQuote).join(" ")}`;
  if (callerUntrusted(ctx)) pageAskFits("terminal.reset", ask);
  pageAsks(ctx, "terminal.reset", "Reset Terminal", "Allow", ask);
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
const isPanel = (l: Record<string, string>) => isShell(l) || l[KIND] === "action" || l[KIND] === "setup";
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
function terminalJson(world: World, id: string): string {
  return toJsonString(TerminalSchema, create(TerminalSchema, world.terminalMsg(world.term(id))));
}

/** InvalidArg's refusal (an *ArgError: InvalidArgument, its words alone). */
function invalidArg(message: string): never {
  throw new CommandError("invalid", message);
}

function failedPrecondition(message: string): never {
  throw new CommandError("unavailable", message);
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
    throw new CommandError("unavailable", `created terminal ${id}, but could not run the command: ${(err as Error).message}`);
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
    if (!cwd && !s.worktreePath) failedPrecondition(`thread ${s.id} has no checkout yet`);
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
    resultJson: JSON.stringify(json ?? { rev: c.rev, changed: c.changed, ...c.result }),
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
  invalidArg(`from inside a thread, name the ${noun} (--${arg}): the user's focused ${noun} is not yours to act on; \`code-foundry layout show\` lists the ids`);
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
export function openTerminalTab(world: World, ctx: UiContext | undefined, thread: string, id: string, pane: string): string {
  const focus = callerIsUser(ctx);
  let c: ReturnType<typeof apply>;
  try {
    c = apply(world, { op: "open_surface", ...(pane ? { pane } : {}), tab: { id: "", kind: "terminal", ...(thread ? { thread } : {}), params: { terminal: id } }, focus, user: focus }, !focus);
  } catch (err) {
    throw new CommandError("unavailable", `created terminal ${id}, but could not open its tab: ${(err as Error).message}`);
  }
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
    if (!th.worktreePath) failedPrecondition(`thread ${th.id} has no checkout yet`);
    labels[PROJECT] = th.projectId;
    labels[WORKTREE] = th.worktreePath;
    return { cwd: th.worktreePath, labels };
  }
  if (labels[WORKTREE]) return { cwd: labels[WORKTREE], labels };
  return failedPrecondition(`terminal ${old.id} has no directory to reset to`);
}

/** killTerminalName: the terminal's title label, action name or foreground job, quoted; else its id. */
function killTerminalName(world: World, id: string): string {
  const t = world.terms.get(id);
  const name = t ? (t.labels.title ?? "").trim() || (t.labels["action.name"] ?? "").trim() || t.foreground.trim() : "";
  return name ? `“${name}”` : id;
}

/** formatLabels: "k=v" sorted by key, or "-". */
function formatLabels(l: Record<string, string>): string {
  const keys = Object.keys(l).sort();
  return keys.length === 0 ? "-" : keys.map((k) => `${k}=${l[k] ?? ""}`).join(" ");
}

/** A tabwriter table (minwidth 0, padding 2), the last column not padded. */
function table(rows: string[][]): string {
  const widths: number[] = [];
  for (const r of rows) r.forEach((c, i) => (widths[i] = Math.max(widths[i] ?? 0, Array.from(c).length)));
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c + " ".repeat((widths[i] ?? 0) - Array.from(c).length + 2))).join("")).join("\n");
}

export function terminalCommands(world: World): CommandEntry[] {
  // The panel's terminals: a shell, an action run, a skill's setup (IsShellTerminal).
  const isPanelTerminal = (ctx: UiContext | undefined) => {
    const t = world.terms.get(ctx?.activeTerminalId ?? "");
    return t !== undefined && isPanel(t.labels);
  };
  const notShell = (ctx: UiContext | undefined) => {
    if (!hasTerminal(ctx)) return "";
    const id = ctx?.activeTerminalId ?? "";
    return world.terms.has(id) ? `terminal ${id} is not a shell` : `no terminal ${id}`;
  };
  return [
    verb("terminal.new", {
      when: (ctx) => Boolean(ctx?.activeThreadId || ctx?.activeWorktreePath || !ctx?.activeView),
      whyUnavailable: () => "a terminal belongs to a thread or a worktree: select one, or from the CLI run inside a registered project (or pass --cwd)",
      run: async (ctx, a) => {
        // The mock's hooks for a slow or failing start (POST /__mock/terminal/new).
        const fail = world.terminalNewFail;
        world.terminalNewFail = null;
        if (world.terminalNewDelayMs > 0) await new Promise((r) => setTimeout(r, world.terminalNewDelayMs));
        if (fail !== null) throw new CommandError("unavailable", fail);
        let argv = words(a, "argv");
        if (argv.length === 0) argv = [...DEFAULT_SHELL];
        const run = runInput(a.run ?? "");
        const thread = ctx?.activeThreadId ?? "";
        let quick = a.quick === "true";
        let busy = "";
        if (quick) {
          if (!thread) invalidArg("the quick terminal belongs to a thread: run it with a thread (--context-thread)");
          const running = quickTerminal(world, thread);
          // AtPrompt: no foreground job (POST /__mock/terminal/facts sets one).
          if (running && run && world.term(running).foreground) {
            // Busy: never typed into a command that is running; a new shell of the thread runs it.
            quick = false;
            busy = `thread ${thread}'s quick terminal ${running} is busy; `;
          } else if (running) {
            let msg = `thread ${thread}'s quick terminal is ${running}`;
            if (run) {
              await typeRun(world, running, run);
              msg += "; ran the command in it";
            }
            return { message: msg, resultJson: terminalJson(world, running) };
          }
        }
        const owner = shellOwner(world, ctx, a.cwd ?? "", a.here ?? "", "terminal.new needs a thread, a worktree, or --cwd inside a registered project");
        const labels = quick ? quickLabels(owner.thread, owner.project, owner.worktree) : shellLabels(owner.thread, owner.project, owner.worktree);
        checkTerminalSpec(world, argv, owner.cwd);
        const t = world.create(argv, owner.cwd, labels, "shell");
        let msg = `${busy}created terminal ${t.id}`;
        if (quick) msg = `created thread ${owner.thread}'s quick terminal ${t.id}`;
        else msg += openTerminalTab(world, ctx, owner.thread, t.id, a.pane ?? "");
        if (run) {
          await typeRun(world, t.id, run);
          msg += " and ran the command in it";
        }
        return { message: msg, resultJson: terminalJson(world, t.id) };
      },
    }),
    verb("terminal.new-free", {
      run: async (ctx, a) => {
        let argv = words(a, "argv");
        if (argv.length === 0) argv = [...DEFAULT_SHELL];
        const run = runInput(a.run ?? "");
        checkTerminalSpec(world, argv, HOME);
        const t = world.create(argv, HOME, { [KIND]: "shell" }, "shell");
        let msg = `created terminal ${t.id} in ${HOME}`;
        msg += openTerminalTab(world, ctx, "", t.id, a.pane ?? "");
        if (run) {
          await typeRun(world, t.id, run);
          msg += " and ran the command in it";
        }
        return { message: msg, resultJson: terminalJson(world, t.id) };
      },
    }),
    verb("terminal.list", {
      run: (ctx) => {
        // A page does not read what was typed in a terminal (terminalsFor).
        const hide = untrusted(ctx);
        const terms = world.terminalList().map((t) => (hide ? { ...t, foreground: "", lastCommand: "" } : t));
        const rows = [["ID", "STATE", "CWD", "RUNNING", "LABELS"]];
        for (const t of terms) {
          const state = t.state === TerminalState.EXITED ? `exited ${String(t.exitCode ?? 0)}` : "running";
          rows.push([t.id ?? "", state, t.liveCwd || t.cwd || "", t.foreground || "-", formatLabels(t.labels ?? {})]);
        }
        const json = terms.length === 0 ? "{}" : JSON.stringify({ terminals: terms.map((t) => JSON.parse(toJsonString(TerminalSchema, create(TerminalSchema, t))) as unknown) });
        return Promise.resolve({ message: table(rows), resultJson: json });
      },
    }),
    verb("terminal.close", {
      // Only shells and action runs: TerminalService.Create's unlabelled ones end with terminal.kill and terminal.remove.
      when: (ctx) => hasTerminal(ctx) && isPanelTerminal(ctx),
      whyUnavailable: (ctx) => {
        const why = notShell(ctx);
        return why.endsWith("is not a shell") ? `${why}; use terminal.kill` : why;
      },
      run: async (_ctx, a) => {
        const id = a.id ?? "";
        await world.close(id);
        return { message: `closed terminal ${id}`, resultJson: "" };
      },
    }),
    verb("terminal.kill", {
      when: hasTerminal,
      confirm: (_ctx, a) => `Kill terminal ${killTerminalName(world, a.id ?? "")}? Its process is terminated.`,
      run: (_ctx, a) => {
        const id = a.id ?? "";
        void world.hangup(id);
        return Promise.resolve({ message: `killed terminal ${id}`, resultJson: "" });
      },
    }),
    verb("terminal.remove", {
      when: hasTerminal,
      run: (_ctx, a) => {
        const id = a.id ?? "";
        world.remove(id);
        return Promise.resolve({ message: `removed terminal ${id}`, resultJson: "" });
      },
    }),
    verb("terminal.reset", {
      when: (ctx) => hasTerminal(ctx) && isPanelTerminal(ctx),
      whyUnavailable: notShell,
      run: async (ctx, a) => {
        const old = findShell(world, a.id ?? "", "reset");
        resetAsks(ctx, old);
        const { cwd, labels } = resetPlace(world, old);
        labels[REPLACES] = old.id;
        const t = world.create(old.argv, cwd, labels, "shell", { cols: old.cols, rows: old.rows });
        // The daemon's glue: the old terminal's tab follows the new one (replace_terminal).
        world.followReset(old.id, t.id);
        try {
          await world.close(old.id);
        } catch (err) {
          if (!(err instanceof CommandError && err.kind === "notfound")) throw new CommandError("unavailable", `started terminal ${t.id} in ${cwd}, but could not close ${old.id}: ${(err as Error).message}`);
        }
        return { message: `reset terminal ${old.id}: ${t.id} starts in ${cwd}`, resultJson: terminalJson(world, t.id) };
      },
    }),
    verb("terminal.rerun", {
      when: (ctx) => hasTerminal(ctx) && isPanelTerminal(ctx),
      whyUnavailable: notShell,
      run: async (_ctx, a) => {
        const t = findShell(world, a.id ?? "", "rerun");
        if (t.state === TerminalState.EXITED) failedPrecondition(`terminal ${t.id} has exited`);
        if (t.foreground) failedPrecondition(`terminal ${t.id} is running ${t.foreground}; run it again once that has ended`);
        const line = a.command || t.lastCommand;
        if (line.trim() === "") failedPrecondition(`terminal ${t.id} has no last command`);
        if (line.endsWith(COMMAND_CUT)) failedPrecondition(`terminal ${t.id}'s last command is too long to run again`);
        const text = runInput(line);
        await typeRun(world, t.id, text);
        return { message: `ran ${text} in terminal ${t.id}`, resultJson: "" };
      },
    }),
    verb("terminal.quick", {
      run: (ctx, a) => {
        const st = world.layout.state();
        if (a.open === "true" && a.close === "true") invalidArg("--open and --close together");
        let thread = a.id ?? "";
        if (!thread) {
          implicit(ctx, "id", "thread");
          // No focused pane (an empty space) reads the same as a pane whose tab has no thread.
          let p: ReturnType<typeof focusedPane> | undefined;
          try {
            p = focusedPane(st, ctx, "id", "thread");
          } catch {
            p = undefined;
          }
          const tab = p?.tabs?.find((t) => t.id === p.active);
          if (!tab?.thread) invalidArg("the focused tab belongs to no thread: name one");
          thread = tab.thread;
        } else {
          if (!givenArg(ctx, "id")) implicit(ctx, "id", "thread");
          world.thread(thread);
        }
        const open = st.threads?.[thread]?.quick?.open === true;
        const height = Number(a.height ?? "0");
        if (height < 0) invalidArg("a height below zero");
        let want = !open;
        if (givenArg(ctx, "height") && a.open !== "true" && a.close !== "true") {
          // A height drag: the open state stays as it is.
          const c = apply(world, { op: "set_quick", thread, open, height }, !callerIsUser(ctx));
          return Promise.resolve(layoutResult(ctx, c, `thread ${thread}'s quick terminal is ${String(height)} px high`, { rev: c.rev, thread_id: thread, open }));
        }
        if (a.open === "true") want = true;
        else if (a.close === "true") want = false;
        const focus = wantsFocus(ctx, a);
        const res: { rev: number; thread_id: string; open: boolean; terminal_id?: string } = { rev: 0, thread_id: thread, open: want };
        let msg = `closed thread ${thread}'s quick terminal`;
        if (want) {
          const q = ensureQuick(world, ctx, thread);
          res.terminal_id = q.id;
          msg = `opened thread ${thread}'s quick terminal ${q.id}${q.created ? " (started)" : ""}`;
          if (focus) apply(world, { op: "open_thread", thread, focus: true }, false);
        }
        const c = apply(world, { op: "set_quick", thread, open: want, height }, !focus);
        res.rev = c.rev;
        return Promise.resolve(layoutResult(ctx, c, msg, res));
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
    verb("ui.focus.terminal", {
      run: (_ctx, a) => {
        const id = a.id ?? "";
        const t = world.terms.get(id);
        if (!t) throw new CommandError("notfound", `no terminal ${id}`);
        const thread = t.labels[THREAD] ?? "";
        let tab: string;
        if (isQuick(t.labels) && thread) {
          apply(world, { op: "open_thread", thread, focus: true }, false);
          apply(world, { op: "set_quick", thread, open: true }, false);
          tab = `opened thread ${thread}'s quick terminal ${id}; `;
        } else {
          const pane = a.pane ?? "";
          // It takes the focus: the user asked.
          const c = apply(world, { op: "open_surface", ...(pane ? { pane } : {}), tab: { id: "", kind: "terminal", ...(thread ? { thread } : {}), params: { terminal: id } }, focus: true, user: true }, false);
          tab = `terminal ${id} has the focus as tab ${c.result.tab ?? ""} in pane ${c.result.pane ?? ""}; `;
        }
        const sent = world.emitTo({ intent: { case: "focusTerminal", value: { terminalId: id } } });
        return Promise.resolve({ message: tab + sent.windowsPhrase(), resultJson: sent.json() });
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
