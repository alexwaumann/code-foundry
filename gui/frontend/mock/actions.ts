/**
 * Actions in the mock daemon: per-project commands and their runs. The action.* reads
 * (mock/pageServices.ts), the `action` event source, and the action.* commands. A terminal run
 * is a mock terminal (labels kind=action, internal/termlabel) whose output plays from
 * a script on timers; a background run keeps its output. Runs finish with their script's
 * exit code, or when their terminal is killed (129), exits (terminal.remove,
 * ^C: 130) or is removed while running (-1). Debug daemon ignores SIGHUP
 * like a real `make dev` child: killing its terminal ends it with SIGKILL (137) after
 * KILL_GRACE_MS, like the daemon's grace period, as does a command that runs `trap '' HUP`
 * first.
 *
 * Seeds (repo-cf only, in order; ids fixed for e2e):
 *   a-dev000000000  Dev           play       pnpm dev          terminal, runs until stopped
 *   a-test00000000  Test          test       go test ./...     terminal, exits 1 after ~2.6 s
 *   a-check0000000  Check         lint       make check        terminal, exits 0 after ~4.1 s
 *   a-build0000000  Build         build      make build        terminal, exits 0 after ~1.5 s
 *   a-install00000  Install deps  configure  pnpm install      terminal, on worktree create, exits 0 after ~1.2 s
 *   a-debug0000000  Debug daemon  debug      make dev          terminal, runs until stopped
 * pnpm dev listens on 5173 once Vite says so, and a run's end clears its ports, as the
 * daemon's probe does.
 * echo, true, false, exit N, sleep N and trap '' HUP (joined by ;, && or ||) print and end as sh
 * runs them.
 * Any other command prints two lines and exits after ~1.2 s with the code in "exit N"
 * (else 0); one containing "sleep infinity" or the word "dev" runs until stopped.
 * Store refusals read like internal/store/action's: the sentinel first ("failed
 * precondition: this project already has…"), which Connect's rawMessage keeps.
 */
import { randomBytes } from "node:crypto";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError } from "@connectrpc/connect";
import {
  ActionIcon,
  ActionRunMode,
  type ActionRunSchema,
  ActionRunState,
  ActionRunTrigger,
  type ActionSchema,
  type ActionEventSchema,
  type ActionRunRecordSchema,
} from "../src/gen/codefoundry/v1/action_pb";
import type { UiContext } from "../src/gen/codefoundry/v1/command_pb";
import type { ActionListResult, ActionRunRecord, ActionRunsResult, ActionRunText } from "../src/pagelib/operations";
import { verb, type CommandEntry } from "./command";
import { callSignal, expandPath, goQuote } from "./invoke";
import { appDialog } from "./appDialogs";
import { CommandError } from "./errors";
import type { InvokeOut } from "./gitops";
import { DENY_LABEL, shown } from "./requests";
import type { World } from "./world";

export type ActionEventInit = MessageInitShape<typeof ActionEventSchema>;
type ActionInit = MessageInitShape<typeof ActionSchema>;
type RunInit = MessageInitShape<typeof ActionRunSchema>;
type RecordInit = MessageInitShape<typeof ActionRunRecordSchema>;

/** What the world offers MockActions. */
export interface ActionHost {
  /** Into world.events as EventSource.ACTION. */
  publish(e: ActionEventInit): void;
  /** A background run printed something. */
  printed(): void;
  /** Registered projects and their worktree paths. */
  projects(): { id: string; name: string; worktrees: string[] }[];
  /** A thread's project ("" for none), worktree and each member's checkout by project id; undefined when unknown. */
  thread(id: string): { projectId: string; worktreePath: string; checkouts: Record<string, string> } | undefined;
  /** Starts a kind=action terminal and returns its id. */
  startTerminal(argv: string[], cwd: string, labels: Record<string, string>): string;
  /** action.run's terminal run gets its tab (internal/command openTerminalTab): linked to `thread` ("" for a worktree's run); the message's phrase. */
  openTerminalTab(ctx: UiContext | undefined, terminalId: string, thread: string): string;
  /** Store.Kill of the run's terminal: SIGHUP, then SIGKILL after the grace for one that ignores it. */
  hangup(terminalId: string): Promise<void>;
  /** shellOwner (mock/terminalCommands.ts): who owns what a command starts for ctx. */
  shellOwner(ctx: UiContext | undefined, cwd: string, here: string, missing: string): { thread: string; project: string; worktree: string; cwd: string };
  /** Output to a running terminal (no-op when it is gone or exited). */
  write(terminalId: string, text: string): void;
  /** The terminal's process exits with code (world.kill); the world reports it back with terminalExited. */
  exit(terminalId: string, code: number): void;
}

export interface MockAction {
  id: string;
  projectId: string;
  name: string;
  command: string;
  icon: ActionIcon;
  inTerminal: boolean;
  onWorktreeCreate: boolean;
  position: number;
  createdAt: Date;
  updatedAt: Date;
}

/** A run's persisted record (the daemon's action_runs row), newest first in MockActions.records. */
interface MockRecord {
  runId: string;
  actionId: string;
  projectId: string;
  threadId: string;
  mode: ActionRunMode;
  trigger: ActionRunTrigger;
  startedAt: Date;
}

interface MockRun {
  id: string;
  actionId: string;
  actionName: string;
  command: string;
  projectId: string;
  threadId: string;
  worktreePath: string;
  mode: ActionRunMode;
  terminalId: string;
  state: ActionRunState;
  exitCode: number;
  startedAt: Date;
  finishedAt: Date | null;
  trigger: ActionRunTrigger;
  output: string;
  outputTruncated: boolean;
  /** How many bytes it has printed in all. */
  outputBytes: number;
  timers: ReturnType<typeof setTimeout>[];
  waiters: ((err?: Error) => void)[];
  /** A terminal kill's SIGHUP does not end it; SIGKILL follows after KILL_GRACE_MS. */
  ignoresHangup: boolean;
  /** The TCP ports it listens on (the daemon's probe), ascending; [] for none. */
  ports: number[];
}

/** Output lines at times (ms after the start), then an exit; exit null runs until stopped. */
interface Script {
  steps: { at: number; text: string }[];
  exit: { at: number; code: number } | null;
  /** The ports it starts listening on, at a time. */
  listen?: { at: number; ports: number[] };
  /** A terminal kill's SIGHUP does not end it (SIGKILL, 137, follows after KILL_GRACE_MS). */
  ignoresHangup?: boolean;
}

/** How long a terminal kill waits before SIGKILL for a run that ignores SIGHUP (the terminal store's KillGrace). */
export const KILL_GRACE_MS = 3000;

const RUNS_PER_PROJECT = 50;
const OUTPUT_CAP = 64 * 1024;
const MAX_NAME = 64;

const G = "\x1b[32m";
const R = "\x1b[31m";
const B = "\x1b[1m";
const D = "\x1b[2m";
const C = "\x1b[36m";
const X = "\x1b[0m";
const PKG = "github.com/alexwaumann/code-foundry";

/** Lines `gap` ms apart starting at `from`. */
function lines(from: number, gap: number, text: readonly string[]): Script["steps"] {
  return text.map((t, i) => ({ at: from + i * gap, text: `${t}\n` }));
}

const SCRIPTS: { match: (cmd: string) => boolean; script: (cwd: string) => Script }[] = [
  {
    match: (c) => c.includes("go test"),
    script: () => ({
      steps: [
        ...lines(300, 350, [`${G}ok${X}  \t${PKG}/internal/api\t2.114s`, `${G}ok${X}  \t${PKG}/internal/command\t0.381s`]),
        ...lines(1200, 120, [
          `${R}--- FAIL: TestFingerprintChangesOnForcePush (0.00s)${X}`,
          "    fingerprint_test.go:41: fingerprint unchanged after the head moved",
          "        got:  {CheckCount:3 ReviewState:APPROVED}",
          "        want: a different fingerprint",
          `${R}FAIL${X}`,
          `${R}FAIL${X}\t${PKG}/internal/store/pr\t0.412s`,
        ]),
        ...lines(2300, 200, [`${G}ok${X}  \t${PKG}/internal/store/thread\t1.902s`, `${R}FAIL${X}`]),
      ],
      exit: { at: 2600, code: 1 },
    }),
  },
  {
    match: (c) => c.includes("make check"),
    script: () => ({
      steps: [
        ...lines(200, 500, ["gofmt -l .", "go vet ./...", "staticcheck ./...", "go test ./..."]),
        ...lines(2300, 300, [
          `${G}ok${X}  \t${PKG}/internal/api\t2.114s`,
          `${G}ok${X}  \t${PKG}/internal/command\t0.381s`,
          `${G}ok${X}  \t${PKG}/internal/model\t0.092s`,
          `${G}ok${X}  \t${PKG}/internal/store/pr\t0.412s`,
          `?   \t${PKG}/internal/store/prtest\t[no test files]`,
        ]),
        ...lines(3700, 200, ["cd gui/frontend && pnpm run typecheck && pnpm run lint && pnpm test", ` ${G}Test Files${X}  48 passed (48)`]),
      ],
      exit: { at: 4100, code: 0 },
    }),
  },
  {
    match: (c) => c.includes("make build"),
    script: () => ({
      steps: [
        ...lines(100, 150, [
          "go build -trimpath -o bin/code-foundry ./cmd/code-foundry",
          "cd gui && wails3 task build",
          "task: [build:frontend] pnpm run build",
          `${C}vite v7.1.4${X} ${G}building for production...${X}`,
          `${G}✓${X} 2214 modules transformed.`,
          `${D}dist/${X}index.html                 0.61 kB`,
          `${D}dist/${X}assets/index-Bq3x8Yc1.css   88.40 kB │ gzip: 14.21 kB`,
          `${D}dist/${X}assets/index-C2fWm0aT.js  1,412.73 kB │ gzip: 401.66 kB`,
          `${G}✓ built in 6.12s${X}`,
        ]),
        { at: 1400, text: "task: [build:darwin] go build -o bin/code-foundry-gui .\n" },
      ],
      exit: { at: 1500, code: 0 },
    }),
  },
  {
    match: (c) => c.includes("pnpm install"),
    script: () => ({
      steps: lines(150, 200, [
        "Lockfile is up to date, resolution step is skipped",
        "Packages: +412",
        `${G}++++++++++++++++++++++++++++++++++++++++${X}`,
        "Progress: resolved 412, reused 412, downloaded 0, added 412, done",
        `${B}dependencies:${X} react 19.2.0, zustand 5.0.8, @xterm/xterm 5.5.0`,
        "Done in 1.1s",
      ]),
      exit: { at: 1200, code: 0 },
    }),
  },
  {
    match: (c) => c.includes("make dev"),
    script: () => ({
      steps: lines(200, 300, [
        "go run ./cmd/code-foundry daemon --dev",
        `time=09:14:02.118 level=${G}INFO${X} msg="opened database" path=~/.code-foundry/db.sqlite migrations=19`,
        `time=09:14:02.140 level=${G}INFO${X} msg="daemon listening" addr=127.0.0.1:7788 pid=52169`,
        `time=09:14:02.902 level=${G}INFO${X} msg="gh poll" repos=3 prs=7 took=761ms`,
      ]),
      exit: null,
      ignoresHangup: true,
    }),
  },
  {
    match: (c) => c.includes("pnpm dev"),
    script: (cwd) => ({
      steps: lines(200, 150, [
        "",
        `> code-foundry-gui@0.0.0 dev ${cwd}/gui/frontend`,
        "> vite",
        "",
        `  ${G}${B}VITE${X} ${G}v7.1.4${X}  ${D}ready in${X} ${B}412${X} ms`,
        "",
        `  ${G}➜${X}  ${B}Local${X}:   ${C}http://localhost:5173/${X}`,
        `  ${G}➜${X}  ${D}Network: use ${B}--host${X}${D} to expose${X}`,
      ]),
      exit: null,
      listen: { at: 1100, ports: [5173] },
    }),
  },
];

/**
 * A command line of commands whose effect is known (echo, true, false, exit N, sleep N; plain
 * words and quotes, joined by ;, && and ||): what sh prints and how it ends. Anything else is
 * undefined (the mock cannot know it).
 */
function simpleScript(command: string): Script | undefined {
  if (/[$`\\*?<>|(){}~[\]#!]/.test(command.replace(/\|\||&&/g, ""))) return undefined;
  const parts = command.trim().split(/\s*(;|&&|\|\|)\s*/);
  const steps: Script["steps"] = [];
  let at = 0;
  let code = 0;
  let ignoresHangup = false;
  for (let i = 0; i < parts.length; i += 2) {
    const op = i === 0 ? ";" : parts[i - 1];
    const words = (parts[i] ?? "").match(/(?:'[^']*'|"[^"]*"|[^\s'"]+)+/g)?.map((w) => w.replace(/'([^']*)'|"([^"]*)"/g, "$1$2")) ?? [];
    if (words.length === 0) {
      if (i === parts.length - 1 && i > 0 && op === ";") break;
      return undefined;
    }
    if ((op === "&&" && code !== 0) || (op === "||" && code === 0)) continue;
    const [name, ...rest] = words;
    if (name === "echo") {
      if (rest[0]?.startsWith("-")) return undefined;
      steps.push({ at, text: `${rest.join(" ")}\n` });
      code = 0;
    } else if (name === "trap" && rest.length === 2 && rest[0] === "" && ["HUP", "SIGHUP", "1"].includes(rest[1] ?? "")) {
      // The shell and what it runs from now on ignore SIGHUP: a stop ends them with SIGKILL after the grace.
      ignoresHangup = true;
      code = 0;
    } else if (name === "true" || name === ":") code = 0;
    else if (name === "false") code = 1;
    else if (name === "exit" && rest.length <= 1 && /^\d*$/.test(rest[0] ?? "")) return { steps, exit: { at, code: rest[0] ? Number(rest[0]) % 256 : code }, ignoresHangup };
    else if (name === "sleep" && rest.length === 1 && /^\d+(\.\d+)?$/.test(rest[0] ?? "")) {
      at += Number(rest[0]) * 1000;
      code = 0;
    } else return undefined;
  }
  return { steps, exit: { at, code }, ignoresHangup };
}

/** The script a command plays (see the header). */
export function scriptFor(command: string, cwd: string): Script {
  const known = SCRIPTS.find((s) => s.match(command));
  if (known) return known.script(cwd);
  const simple = simpleScript(command);
  if (simple) return simple;
  if (/sleep infinity|\bdev\b/.test(command)) return { steps: lines(150, 0, [`${D}[mock] running until stopped${X}`]), exit: null };
  const code = Number(/exit (\d+)/.exec(command)?.[1] ?? "0");
  return { steps: lines(150, 400, ["[mock] this command has no script", `[mock] exiting with code ${String(code)}`]), exit: { at: 1200, code } };
}

/** A worktree-create run for POST /__mock/action/setup: some output, then `code` after ~600 ms. */
export function setupScript(code: number): Script {
  const fail = [`${R}ERR_PNPM_FETCH_404${X}  GET https://registry.npmjs.org/@codefoundry%2Fnope: Not Found - 404`, "This error happened while installing a direct dependency."];
  return {
    steps: lines(100, 150, ["Lockfile is up to date, resolution step is skipped", "Packages: +412", ...(code === 0 ? ["Done in 0.6s"] : fail)]),
    exit: { at: 600, code },
  };
}

// oxlint-disable-next-line no-control-regex
const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

const ICONS: readonly { name: string; icon: ActionIcon }[] = [
  { name: "play", icon: ActionIcon.PLAY },
  { name: "test", icon: ActionIcon.TEST },
  { name: "lint", icon: ActionIcon.LINT },
  { name: "configure", icon: ActionIcon.CONFIGURE },
  { name: "build", icon: ActionIcon.BUILD },
  { name: "debug", icon: ActionIcon.DEBUG },
];

function cleanName(raw: string): string {
  const name = raw.trim();
  if (!name) throw new CommandError("invalid", "invalid argument: an action needs a name");
  if (Array.from(name).length > MAX_NAME) throw new CommandError("invalid", `invalid argument: an action name has at most ${String(MAX_NAME)} characters`);
  // oxlint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(name)) throw new CommandError("invalid", "invalid argument: an action name is one line without control characters");
  return name;
}

function cleanCommand(raw: string): string {
  const cmd = raw.replace(/\r\n/g, "\n").replace(/\s+$/, "");
  if (!cmd.trim()) throw new CommandError("invalid", "invalid argument: an action needs a command");
  if (cmd.includes("\0")) throw new CommandError("invalid", "invalid argument: the command contains a NUL byte");
  return cmd;
}

/** Create's icon: one the daemon does not know reads as none (actionIconFromProto), which is play. */
function checkIcon(icon: ActionIcon): ActionIcon {
  return ICONS.some((x) => x.icon === icon) ? icon : ActionIcon.PLAY;
}

/** asks_action.go actionRunsFreely: what a yes to an action's command line means from then on. */
const ACTION_RUNS_FREELY = "From then on threads run it outside the sandbox without asking.";
const noProject = "actions belong to a project: pass --project, select a thread or a worktree, or run inside a registered project";

/** InvokeOut with the command's exit code (InvokeCommandResponse.exit_code). */
type InvokeWithCode = InvokeOut & { exitCode?: number; outputJson?: string };

/** Space-padded columns, like the CLI's tabwriter. */
function table(rows: string[][]): string {
  const widths = rows[0]?.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? "").length))) ?? [];
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd((widths[i] ?? 0) + 2))).join("")).join("\n");
}

/** oneLine: a command's first line, with an ellipsis when there are more. */
function oneLine(s: string): string {
  const i = s.indexOf("\n");
  if (i < 0) return s;
  return s.slice(i + 1).trim() ? `${s.slice(0, i)} …` : s.slice(0, i);
}

/** mcpAgo: how long ago, as the CLI words it. */
function ago(ms: number): string {
  if (ms < 5000) return "just now";
  if (ms < 60_000) return `${String(Math.floor(ms / 1000))}s ago`;
  if (ms < 3_600_000) return `${String(Math.floor(ms / 60_000))} min ago`;
  return `${String(Math.floor(ms / 3_600_000))} h ago`;
}

function recordMsg(r: MockRecord): RecordInit {
  return { runId: r.runId, actionId: r.actionId, projectId: r.projectId, threadId: r.threadId, mode: r.mode, trigger: r.trigger, startedAt: timestampFromDate(r.startedAt) };
}

export class MockActions {
  private actions = new Map<string, MockAction>();
  /** Newest first. */
  private runs: MockRun[] = [];
  /** Every run's record, newest first: a restart keeps them, like the daemon's database; reset() does not. */
  private records: MockRecord[] = [];
  /** Bumped by reset and restart, so a worktree-create chain from before stops. */
  private generation = 0;

  constructor(private readonly host: ActionHost) {}

  // ---- State --------------------------------------------------------------------

  /** The seeds (repo-cf only); every run is forgotten. Publishes a snapshot. */
  reset(): void {
    this.dropRuns();
    this.records = [];
    this.actions.clear();
    const at = new Date(Date.now() - 3 * 24 * 3_600_000);
    const seed = (id: string, name: string, icon: ActionIcon, command: string, onWorktreeCreate = false) => {
      const position = this.actions.size;
      this.actions.set(id, { id, projectId: "repo-cf", name, command, icon, inTerminal: true, onWorktreeCreate, position, createdAt: at, updatedAt: at });
    };
    if (this.host.projects().some((r) => r.id === "repo-cf")) {
      seed("a-dev000000000", "Dev", ActionIcon.PLAY, "pnpm dev");
      seed("a-test00000000", "Test", ActionIcon.TEST, "go test ./...");
      seed("a-check0000000", "Check", ActionIcon.LINT, "make check");
      seed("a-build0000000", "Build", ActionIcon.BUILD, "make build");
      seed("a-install00000", "Install deps", ActionIcon.CONFIGURE, "cd gui/frontend\npnpm install --frozen-lockfile", true);
      seed("a-debug0000000", "Debug daemon", ActionIcon.DEBUG, "make dev");
    }
    this.host.publish(this.snapshot());
  }

  /** A daemon restart: runs live in memory only, so they are gone (no events; the streams end). */
  restart(): void {
    this.dropRuns();
  }

  private dropRuns(): void {
    this.generation++;
    for (const r of this.runs) {
      for (const t of r.timers) clearTimeout(t);
      r.timers = [];
      for (const w of r.waiters.splice(0)) w(new ConnectError(`run ${r.id} is gone`, Code.Canceled));
    }
    this.runs = [];
  }

  snapshot(): ActionEventInit {
    return { event: { case: "snapshot", value: this.list("") } };
  }

  private sorted(projectId: string): MockAction[] {
    return [...this.actions.values()].filter((a) => !projectId || a.projectId === projectId).sort((a, b) => (a.projectId === b.projectId ? a.position - b.position : a.projectId < b.projectId ? -1 : 1));
  }

  /** The actions, the runs, and each action's last start: one in that thread, of that kind, when they are given (action.list). */
  list(projectId: string, last: { thread?: string; trigger?: ActionRunTrigger } = {}): { actions: ActionInit[]; runs: RunInit[]; lastRuns: RecordInit[] } {
    const lastRuns = new Map<string, MockRecord>();
    for (const r of this.records) {
      if (last.thread && r.threadId !== last.thread) continue;
      if (last.trigger !== undefined && r.trigger !== last.trigger) continue;
      if ((!projectId || r.projectId === projectId) && this.actions.has(r.actionId) && !lastRuns.has(r.actionId)) lastRuns.set(r.actionId, r);
    }
    return {
      actions: this.sorted(projectId).map((a) => this.actionMsg(a)),
      runs: this.runs.filter((r) => !projectId || r.projectId === projectId).map((r) => this.runMsg(r, false)),
      lastRuns: [...lastRuns.values()].map(recordMsg),
    };
  }

  actionMsg(a: MockAction): ActionInit {
    return {
      id: a.id,
      projectId: a.projectId,
      name: a.name,
      command: a.command,
      icon: a.icon,
      inTerminal: a.inTerminal,
      onWorktreeCreate: a.onWorktreeCreate,
      position: a.position,
      createdAt: timestampFromDate(a.createdAt),
      updatedAt: timestampFromDate(a.updatedAt),
    };
  }

  runMsg(r: MockRun, withOutput: boolean): RunInit {
    return {
      id: r.id,
      actionId: r.actionId,
      actionName: r.actionName,
      command: r.command,
      projectId: r.projectId,
      threadId: r.threadId,
      worktreePath: r.worktreePath,
      mode: r.mode,
      terminalId: r.terminalId,
      state: r.state,
      exitCode: r.exitCode,
      startedAt: timestampFromDate(r.startedAt),
      finishedAt: r.finishedAt ? timestampFromDate(r.finishedAt) : undefined,
      trigger: r.trigger,
      output: withOutput ? r.output : "",
      outputTruncated: withOutput && r.outputTruncated,
      ports: r.ports,
    };
  }

  /** What a background run printed and how many bytes that was in all, or the terminal that has it; undefined for no run. */
  printed(id: string): { text: string; total: number; terminalId: string } | undefined {
    const r = this.runs.find((x) => x.id === id);
    return r && { text: r.output, total: r.outputBytes, terminalId: r.terminalId };
  }

  // ---- Actions ------------------------------------------------------------------

  private action(id: string): MockAction {
    const a = this.actions.get(id);
    if (!a) throw new CommandError("notfound", `not found: no action "${id}"`);
    return a;
  }

  private checkUnique(projectId: string, name: string, self = ""): void {
    const lower = name.toLowerCase();
    const dup = [...this.actions.values()].find((a) => a.projectId === projectId && a.id !== self && a.name.toLowerCase() === lower);
    if (dup) throw new CommandError("refused", `failed precondition: this project already has an action named "${dup.name}"`);
  }

  create(req: { projectId: string; name: string; command: string; icon: ActionIcon; inTerminal: boolean; onWorktreeCreate: boolean }): ActionInit {
    const name = cleanName(req.name);
    const command = cleanCommand(req.command);
    const icon = checkIcon(req.icon);
    if (!this.host.projects().some((r) => r.id === req.projectId)) throw new CommandError("notfound", `not found: project "${req.projectId}" is not registered`);
    this.checkUnique(req.projectId, name);
    const now = new Date();
    const id = `a-${randomBytes(6).toString("hex")}`;
    const a: MockAction = { id, projectId: req.projectId, name, command, icon, inTerminal: req.inTerminal, onWorktreeCreate: req.onWorktreeCreate, position: this.sorted(req.projectId).length, createdAt: now, updatedAt: now };
    this.actions.set(id, a);
    this.host.publish({ event: { case: "updated", value: this.actionMsg(a) } });
    return this.actionMsg(a);
  }

  update(req: { id: string; name?: string; command?: string; icon?: ActionIcon; inTerminal?: boolean; onWorktreeCreate?: boolean; position?: number }): ActionInit {
    // The handler refuses an unknown icon before the store looks for the action.
    if (req.icon !== undefined && !ICONS.some((x) => x.icon === req.icon)) throw new CommandError("invalid", "icon: unspecified");
    const a = this.action(req.id);
    const name = req.name === undefined ? a.name : cleanName(req.name);
    const command = req.command === undefined ? a.command : cleanCommand(req.command);
    const icon = req.icon ?? a.icon;
    this.checkUnique(a.projectId, name, a.id);
    const now = new Date();
    Object.assign(a, { name, command, icon, inTerminal: req.inTerminal ?? a.inTerminal, onWorktreeCreate: req.onWorktreeCreate ?? a.onWorktreeCreate, updatedAt: now });
    const moved = new Set<MockAction>([a]);
    if (req.position !== undefined) {
      const list = this.sorted(a.projectId).filter((x) => x !== a);
      list.splice(Math.max(0, Math.min(req.position, list.length)), 0, a);
      for (const [i, x] of list.entries()) {
        if (x.position !== i) {
          moved.add(x);
          x.updatedAt = now;
        }
        x.position = i;
      }
    }
    for (const x of this.sorted(a.projectId)) if (moved.has(x)) this.host.publish({ event: { case: "updated", value: this.actionMsg(x) } });
    return this.actionMsg(a);
  }

  delete(id: string): void {
    const a = this.action(id);
    this.actions.delete(id);
    this.host.publish({ event: { case: "removedId", value: id } });
    for (const [i, x] of this.sorted(a.projectId).entries()) {
      if (x.position === i) continue;
      x.position = i;
      this.host.publish({ event: { case: "updated", value: this.actionMsg(x) } });
    }
  }

  /** The project's actions, in their order, as project.remove's undo records them. */
  ofProject(projectId: string): MockAction[] {
    return this.sorted(projectId).map((a) => ({ ...a }));
  }

  /** How many of the project's runs run: what its removal stops (action.Manager.Running). */
  running(projectId: string): number {
    return this.runs.filter((r) => r.projectId === projectId && r.state === ActionRunState.RUNNING).length;
  }

  /** Puts back an action that a project's removal took, with its id, after the project's others; a reason when it is refused (action.Manager.Restore). */
  restore(a: MockAction): string {
    if (this.actions.has(a.id)) return "";
    const dup = [...this.actions.values()].find((x) => x.projectId === a.projectId && x.name.toLowerCase() === a.name.toLowerCase());
    if (dup) return `an action named “${dup.name}” was made since`;
    const back = { ...a, position: this.sorted(a.projectId).length };
    this.actions.set(a.id, back);
    this.host.publish({ event: { case: "updated", value: this.actionMsg(back) } });
    return "";
  }

  /** A project was unregistered: its actions and runs go (background runs are stopped first). */
  removeProject(projectId: string): void {
    this.stopBackground((r) => r.projectId === projectId);
    for (const a of this.sorted(projectId)) {
      this.actions.delete(a.id);
      this.host.publish({ event: { case: "removedId", value: a.id } });
    }
    for (const r of this.runs.filter((x) => x.projectId === projectId)) this.forget(r);
  }

  // ---- Runs ---------------------------------------------------------------------

  private run_(id: string): MockRun {
    const r = this.runs.find((x) => x.id === id);
    if (!r) throw new CommandError("notfound", `not found: no run "${id}" (code-foundry action runs)`);
    return r;
  }

  getRun(id: string): RunInit {
    return this.runMsg(this.run_(id), true);
  }

  /** Resolves with the run (and its output) once it has finished; the signal stops waiting, not the run. */
  async waitRun(id: string, signal?: AbortSignal): Promise<RunInit> {
    const r = this.run_(id);
    if (r.state === ActionRunState.RUNNING) {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          reject(new ConnectError("wait cancelled", Code.Canceled));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        r.waiters.push((err) => {
          signal?.removeEventListener("abort", onAbort);
          if (err) reject(err);
          else resolve();
        });
      });
    }
    return this.runMsg(r, true);
  }

  /**
   * action.run: an action by id, else by name in the owner's project (or projectId's).
   * A thread runs an action of any project of its set in its checkout of that project
   * (the daemon's action/thread_run.go): a name in the cwd's project first, then in one other member.
   */
  run(
    req: { action: string; threadId?: string; worktreePath?: string; projectId?: string; mode?: ActionRunMode },
    trigger = ActionRunTrigger.USER,
    script?: Script,
  ): RunInit {
    const ref = req.action.trim();
    if (req.threadId) {
      const { a, owner } = this.threadRun(req.threadId, req.projectId ?? "", ref);
      const mode = req.mode === ActionRunMode.TERMINAL || req.mode === ActionRunMode.BACKGROUND ? req.mode : a.inTerminal ? ActionRunMode.TERMINAL : ActionRunMode.BACKGROUND;
      return this.runMsg(this.start(a, owner, mode, trigger, script ?? scriptFor(a.command, owner.worktree)), true);
    }
    const owner = this.owner("", req.worktreePath ?? "", req.projectId ?? "");
    const a = this.resolve(owner.projectId, ref);
    const mode = req.mode === ActionRunMode.TERMINAL || req.mode === ActionRunMode.BACKGROUND ? req.mode : a.inTerminal ? ActionRunMode.TERMINAL : ActionRunMode.BACKGROUND;
    return this.runMsg(this.start(a, owner, mode, trigger, script ?? scriptFor(a.command, owner.worktree)), true);
  }

  private threadRun(threadId: string, projectId: string, ref: string): { a: MockAction; owner: { threadId: string; projectId: string; worktree: string } } {
    const s = this.host.thread(threadId);
    if (!s) throw new CommandError("notfound", `not found: thread ${threadId}`);
    const members: Record<string, string> = { ...s.checkouts };
    if (s.projectId) members[s.projectId] = s.worktreePath;
    const ids = Object.keys(members).sort();
    if (ids.length === 0) throw new CommandError("refused", `failed precondition: thread ${threadId} has no project; actions belong to a project`);
    if (projectId && !ids.includes(projectId)) throw new CommandError("invalid", `invalid argument: project ${projectId} is not one of thread ${threadId}'s projects (${ids.join(", ")})`);
    const a = projectId ? this.resolve(projectId, ref) : this.resolveForThread(s.projectId, ids, threadId, ref);
    const path = members[a.projectId] ?? "";
    if (!path) throw new CommandError("refused", `failed precondition: thread ${threadId} has no checkout of project ${a.projectId} yet (it is made at the thread's next start)`);
    return { a, owner: { threadId, projectId: a.projectId, worktree: path } };
  }

  /** Snapshot.Resolve: an action by id (in projectId when given), else by name in projectId. */
  private resolve(projectId: string, raw: string): MockAction {
    const ref = raw.trim();
    if (!ref) throw new CommandError("invalid", "an action id or name is required");
    const byId = this.actions.get(ref);
    if (byId) {
      if (projectId && byId.projectId !== projectId) throw new CommandError("refused", `action ${byId.name} (${byId.id}) belongs to another project`);
      return byId;
    }
    if (!projectId) throw new CommandError("invalid", `action ${ref}: name a project to find it by name`);
    const a = this.sorted(projectId).find((x) => x.name.toLowerCase() === ref.toLowerCase());
    if (!a) throw new CommandError("notfound", `no action "${ref}" in this project`);
    return a;
  }

  /** resolveForThread: an id of any member's action, else a name in the cwd's project first, then in exactly one other member. */
  private resolveForThread(cwdProject: string, members: string[], threadId: string, raw: string): MockAction {
    const ref = raw.trim();
    const name = (id: string) => this.host.projects().find((r) => r.id === id)?.name || id;
    const byId = this.actions.get(ref);
    if (byId) {
      if (!members.includes(byId.projectId)) throw new CommandError("refused", `action ${byId.name} (${byId.id}) belongs to project ${name(byId.projectId)}, which is not one of thread ${threadId}'s projects`);
      return byId;
    }
    if (cwdProject) {
      try {
        return this.resolve(cwdProject, ref);
      } catch (err) {
        if (ref === "") throw err;
      }
    } else if (ref === "") return this.resolve("", ref);
    const found = members.filter((pid) => pid !== cwdProject).flatMap((pid) => this.sorted(pid).filter((x) => x.name.toLowerCase() === ref.toLowerCase()));
    if (found.length === 0) throw new CommandError("notfound", `no action "${ref}" in thread ${threadId}'s projects`);
    if (found.length > 1) throw new CommandError("invalid", `action "${ref}" is in several of thread ${threadId}'s projects: ${found.map((x) => `${x.id} (${name(x.projectId)})`).join(", ")}; pass its id`);
    return found[0] as MockAction;
  }

  private owner(threadId: string, worktree: string, projectId: string): { threadId: string; projectId: string; worktree: string } {
    if (threadId) {
      const s = this.host.thread(threadId);
      if (!s) throw new CommandError("notfound", `not found: thread ${threadId}`);
      if (!s.projectId) throw new CommandError("refused", `failed precondition: thread ${threadId} has no project; actions belong to a project`);
      if (projectId && projectId !== s.projectId) throw new CommandError("invalid", `invalid argument: thread ${threadId} is in project ${s.projectId}, not ${projectId}`);
      return { threadId, projectId: s.projectId, worktree: s.worktreePath };
    }
    if (worktree) {
      const project = this.host.projects().find((r) => r.worktrees.includes(worktree));
      if (!project) throw new CommandError("invalid", `invalid argument: ${worktree} is not a worktree of a registered project`);
      return { threadId: "", projectId: project.id, worktree };
    }
    throw new CommandError("invalid", "invalid argument: a run needs a thread or a worktree");
  }

  private start(a: MockAction, owner: { threadId: string; projectId: string; worktree: string }, mode: ActionRunMode, trigger: ActionRunTrigger, script: Script): MockRun {
    const r: MockRun = {
      id: `r-${randomBytes(6).toString("hex")}`,
      actionId: a.id,
      actionName: a.name,
      command: a.command,
      projectId: owner.projectId,
      threadId: owner.threadId,
      worktreePath: owner.worktree,
      mode,
      terminalId: "",
      state: ActionRunState.RUNNING,
      exitCode: 0,
      startedAt: new Date(),
      finishedAt: null,
      trigger,
      output: "",
      outputTruncated: false,
      outputBytes: 0,
      timers: [],
      waiters: [],
      ignoresHangup: script.ignoresHangup === true,
      ports: [],
    };
    this.runs.unshift(r);
    this.records.unshift({ runId: r.id, actionId: r.actionId, projectId: r.projectId, threadId: r.threadId, mode: r.mode, trigger: r.trigger, startedAt: r.startedAt });
    if (mode === ActionRunMode.TERMINAL) {
      const labels: Record<string, string> = { kind: "action", project: owner.projectId, worktree: owner.worktree, action: a.id, "action.name": a.name, "action.run": r.id };
      if (owner.threadId) labels.thread = owner.threadId;
      r.terminalId = this.host.startTerminal(["/bin/zsh", "-lc", a.command], owner.worktree, labels);
    }
    this.host.publish({ event: { case: "runUpdated", value: this.runMsg(r, false) } });
    this.trim(r.projectId);
    for (const step of script.steps) r.timers.push(
        setTimeout(() => {
          this.emit(r, step.text);
        }, step.at),
      );
    const listen = script.listen;
    if (listen) r.timers.push(
        setTimeout(() => {
          // Ports a test or fixture already set (setPorts) win over the script's.
          if (r.ports.length === 0) this.listen(r, listen.ports);
        }, listen.at),
      );
    const exit = script.exit;
    if (exit) r.timers.push(
        setTimeout(() => {
          this.exitProcess(r, exit.code);
        }, exit.at),
      );
    return r;
  }

  /** The probe found these ports: published only when they changed, as the daemon's setPorts. */
  private listen(r: MockRun, ports: number[]): void {
    const next = [...ports].sort((a, b) => a - b);
    if (r.state !== ActionRunState.RUNNING || next.join() === r.ports.join()) return;
    r.ports = next;
    this.host.publish({ event: { case: "runUpdated", value: this.runMsg(r, false) } });
  }

  private emit(r: MockRun, text: string): void {
    if (r.state !== ActionRunState.RUNNING) return;
    if (r.mode === ActionRunMode.TERMINAL) {
      this.host.write(r.terminalId, text.replace(/\n/g, "\r\n"));
      return;
    }
    r.output += stripAnsi(text);
    r.outputBytes += Buffer.byteLength(stripAnsi(text));
    if (r.output.length > OUTPUT_CAP) {
      r.output = r.output.slice(r.output.length - OUTPUT_CAP);
      r.outputTruncated = true;
    }
    this.host.printed();
  }

  /** The run's process exits now: a terminal run through its terminal (which reports back), a background run at once. */
  private exitProcess(r: MockRun, code: number): void {
    if (r.state !== ActionRunState.RUNNING) return;
    if (r.mode === ActionRunMode.TERMINAL) this.host.exit(r.terminalId, code);
    // The terminal reported it (terminalExited); a terminal already gone or a background run ends here.
    this.finish(r, code);
  }

  private finish(r: MockRun, code: number): void {
    if (r.state !== ActionRunState.RUNNING) return;
    for (const t of r.timers) clearTimeout(t);
    r.timers = [];
    r.state = ActionRunState.EXITED;
    r.exitCode = code;
    r.finishedAt = new Date();
    r.ports = [];
    this.host.publish({ event: { case: "runUpdated", value: this.runMsg(r, false) } });
    this.host.publish({
      event: {
        case: "runFinished",
        value: { runId: r.id, actionId: r.actionId, actionName: r.actionName, projectId: r.projectId, threadId: r.threadId, exitCode: code, mode: r.mode, trigger: r.trigger, terminalId: r.terminalId },
      },
    });
    for (const w of r.waiters.splice(0)) w();
    this.trim(r.projectId);
  }

  /** Keeps the newest RUNS_PER_PROJECT runs of a project; a running run is never dropped. */
  private trim(projectId: string): void {
    const mine = this.runs.filter((r) => r.projectId === projectId);
    let extra = mine.length - RUNS_PER_PROJECT;
    for (let i = mine.length - 1; i >= 0 && extra > 0; i--) {
      const r = mine[i];
      if (!r || r.state === ActionRunState.RUNNING) continue;
      this.forget(r);
      extra--;
    }
  }

  private forget(r: MockRun): void {
    for (const t of r.timers) clearTimeout(t);
    this.runs = this.runs.filter((x) => x !== r);
    this.host.publish({ event: { case: "runRemovedId", value: r.id } });
  }

  /** A terminal kill: how long its SIGHUP goes unheeded (0: it ends the run at once). */
  hangupGraceMs(terminalId: string): number {
    const r = this.runs.find((x) => x.terminalId === terminalId && x.state === ActionRunState.RUNNING);
    return r?.ignoresHangup ? KILL_GRACE_MS : 0;
  }

  /** world.kill: a terminal's process exited. */
  terminalExited(terminalId: string, code: number): void {
    const r = this.runs.find((x) => x.terminalId === terminalId && x.state === ActionRunState.RUNNING);
    if (r) this.finish(r, code);
  }

  /** world.remove: a terminal went; a run still waiting on it finishes with -1. */
  terminalRemoved(terminalId: string): void {
    this.terminalExited(terminalId, -1);
  }

  /** Background runs matching are killed (SIGTERM: 143): their thread, worktree or project went. */
  stopBackground(match: (r: { threadId: string; worktreePath: string; projectId: string }) => boolean): void {
    for (const r of this.runs) if (r.mode === ActionRunMode.BACKGROUND && r.state === ActionRunState.RUNNING && match(r)) this.finish(r, 143);
  }

  /** A running run (by run id or terminal id) exits now with code. */
  finishNow(ref: { run?: string; terminal?: string }, code: number): RunInit {
    const r = this.runs.find((x) => (ref.run ? x.id === ref.run : x.terminalId === ref.terminal));
    if (!r) throw new CommandError("notfound", `no run ${ref.run ?? `in terminal ${ref.terminal ?? ""}`}`);
    if (r.state !== ActionRunState.RUNNING) throw new CommandError("refused", `run ${r.id} has already finished`);
    this.exitProcess(r, code);
    return this.runMsg(r, true);
  }

  /**
   * StopRun: a background run takes SIGTERM (143) and ends a moment later; a terminal run's
   * terminal is killed as Store.Kill does (SIGHUP, SIGKILL after the grace). It answers the run
   * as it was, usually still running; one whose terminal is gone finishes with -1 at once. A
   * finished run stays as it is.
   */
  stopRun(id: string): RunInit {
    const r = this.runs.find((x) => x.id === id);
    if (!r) throw new CommandError("notfound", `not found: no run "${id}" (code-foundry action runs)`);
    const out = this.runMsg(r, false);
    if (r.state !== ActionRunState.RUNNING) return out;
    if (r.mode === ActionRunMode.BACKGROUND) {
      r.timers.push(
        setTimeout(() => {
          this.finish(r, 143);
        }, 0),
      );
      return out;
    }
    if (!r.terminalId) return out;
    try {
      void this.host.hangup(r.terminalId);
    } catch (err) {
      if (!(err instanceof CommandError && err.kind === "notfound")) throw err;
      this.finish(r, -1);
      return this.runMsg(r, true);
    }
    return out;
  }

  /** A running run (by run id or terminal id) listens on ports now; [] closes them. */
  setPorts(ref: { run?: string; terminal?: string }, ports: number[]): RunInit {
    const r = this.runs.find((x) => (ref.run ? x.id === ref.run : x.terminalId === ref.terminal));
    if (!r) throw new CommandError("notfound", `no run ${ref.run ?? `in terminal ${ref.terminal ?? ""}`}`);
    if (r.state !== ActionRunState.RUNNING) throw new CommandError("refused", `run ${r.id} has already finished`);
    this.listen(r, ports);
    return this.runMsg(r, true);
  }

  /** A new thread created its worktree: the project's on-worktree-create actions, one after another, in the background. */
  worktreeCreated(threadId: string, projectId: string, worktree: string): void {
    const list = this.sorted(projectId).filter((a) => a.onWorktreeCreate);
    const gen = this.generation;
    void (async () => {
      for (const a of list) {
        if (gen !== this.generation || !this.actions.has(a.id)) continue;
        try {
          const r = this.start(a, { threadId, projectId, worktree }, ActionRunMode.BACKGROUND, ActionRunTrigger.WORKTREE_CREATE, scriptFor(a.command, worktree));
          await this.waitRun(r.id);
        } catch {
          // A reset dropped the run: stop.
          return;
        }
      }
    })();
  }

  /** POST /__mock/action/setup: a worktree-create run for a thread that exits with `code` after ~600 ms. */
  setupRun(threadId: string, code: number, actionRef = ""): RunInit {
    const owner = this.owner(threadId, "", "");
    const list = this.sorted(owner.projectId);
    const a = actionRef ? list.find((x) => x.id === actionRef || x.name.toLowerCase() === actionRef.toLowerCase()) : (list.find((x) => x.onWorktreeCreate) ?? list[0]);
    if (!a) throw new CommandError("notfound", `no action ${actionRef ? `"${actionRef}" ` : ""}in project ${owner.projectId}`);
    return this.runMsg(this.start(a, owner, ActionRunMode.BACKGROUND, ActionRunTrigger.WORKTREE_CREATE, setupScript(code)), true);
  }

  // ---- Commands -----------------------------------------------------------------

  /**
   * actionProject: --project (an id, a name, or a path inside it; the GUI's active project),
   * else the project of the owner terminal.new would pick (thread, worktree, the CLI's
   * working directory).
   */
  /** actionListProject: the project --project names, "" for every one, and for every one's list the projects' names by id. */
  private listProject(args: Record<string, string>): { projectId: string; names: Map<string, string> | null } {
    const ref = (args.project ?? "").trim();
    if (ref) return { projectId: this.projectRef(ref), names: null };
    return { projectId: "", names: new Map(this.host.projects().map((r) => [r.id, r.name])) };
  }

  private projectFor(ctx: UiContext | undefined, args: Record<string, string>): string {
    const ref = (args.project ?? "").trim();
    if (ref) return this.projectRef(ref);
    const o = this.host.shellOwner(ctx, "", args.here ?? "", noProject);
    if (!o.project) throw new CommandError("invalid", `thread ${o.thread} has no project; ${noProject}`);
    return o.project;
  }

  /** resolveProjectRef: a registered project by id, else by name (when unique), else the deepest worktree containing an absolute path. */
  private projectRef(ref: string): string {
    const projects = this.host.projects();
    if (projects.some((r) => r.id === ref)) return ref;
    const named = projects.filter((r) => r.name === ref);
    if (named.length === 1) return named[0]?.id ?? ref;
    if (named.length > 1) throw new CommandError("invalid", `${String(named.length)} projects are named ${ref}; pass an id (code-foundry project list)`);
    let path: string;
    try {
      path = expandPath(ref);
    } catch {
      throw new CommandError("invalid", `no project "${ref}" (code-foundry project list)`);
    }
    let best: { id: string; len: number } | null = null;
    for (const r of projects) for (const w of r.worktrees) if ((path === w || path.startsWith(`${w}/`)) && w.length > (best?.len ?? 0)) best = { id: r.id, len: w.length };
    if (!best) throw new CommandError("invalid", `${ref} is not inside a registered project (code-foundry project list)`);
    return best.id;
  }

  /** The project's name, for a question about it. */
  private projectName(id: string): string {
    return this.host.projects().find((r) => r.id === id)?.name ?? id;
  }

  /** findAction: an action by id anywhere, else by name in projectFor's project. */
  private find(ctx: UiContext | undefined, args: Record<string, string>): MockAction {
    const ref = (args.action ?? "").trim();
    const byId = this.actions.get(ref);
    if (byId) return byId;
    const projectId = this.projectFor(ctx, args);
    const a = this.sorted(projectId).find((x) => x.name.toLowerCase() === ref.toLowerCase());
    if (!a) throw new CommandError("notfound", `no action "${ref}" in this project (code-foundry action list)`);
    return a;
  }

  /** waitRun: a background run's output, then a line with the exit code, which is also the result's. */
  private async waitMessage(world: World, id: string, signal?: AbortSignal): Promise<InvokeWithCode> {
    const run = await this.waitRun(id, signal);
    const code = run.exitCode ?? 0;
    let msg = "";
    if (run.mode === ActionRunMode.BACKGROUND) {
      if (run.outputTruncated) msg += "[earlier output dropped; the last 64 KiB follow]\n";
      const out = (run.output ?? "").replace(/\n+$/, "");
      if (out) msg += `${out}\n`;
    }
    const name = run.actionName ?? "";
    const runId = run.id ?? "";
    const term = run.terminalId ?? "";
    if (run.mode === ActionRunMode.TERMINAL && code === -1) msg += `terminal ${term} was closed before ${name} finished (run ${runId})`;
    else if (run.mode === ActionRunMode.TERMINAL) msg += `${name} exited with code ${String(code)} in terminal ${term} (run ${runId})`;
    else msg += `${name} exited with code ${String(code)} (run ${runId})`;
    // The run as action.runs has it, with what a run in the background printed.
    const got = (await world.operationResult("action.runs", { run: runId }) as ActionRunsResult).items[0];
    const printed = run.mode === ActionRunMode.BACKGROUND ? { ...(run.output ? { output: run.output } : {}), ...(run.outputTruncated ? { truncated: true } : {}) } : {};
    // action.output --watch: the output as action.output has it, and the exit code.
    const text: ActionRunText = { text: run.mode === ActionRunMode.BACKGROUND ? run.output ?? "" : "", start: 0, end: (run.output ?? "").length, exitCode: code };
    return { message: msg, resultJson: JSON.stringify({ ...got, ...printed }), outputJson: JSON.stringify(text), exitCode: code < 0 || code > 255 ? 125 : code };
  }

  /** Gives action.add and action.edit the action editor (AppDialog), with what the call gives. */
  private editorDialogs(): void {
    const given = (values: Record<string, string>, call: { given?: ReadonlySet<string> }, params: Record<string, string>) => {
      for (const n of ["name", "command", "icon", "mode", "on-worktree-create"]) if (values[n] !== undefined && (call.given?.has(n) ?? true)) params[n] = values[n];
      return params;
    };
    appDialog("action.add", {
      view: "action.add",
      name: "the action editor",
      shows: "action.list",
      params: (_w, call, values) => given(values, call, { project: this.projectFor(call, values) }),
    });
    appDialog("action.edit", {
      view: "action.edit",
      name: "the action editor",
      shows: "action.list",
      params: (_w, call, values) => {
        if (values.position !== undefined && (call.given?.has("position") ?? true)) throw new CommandError("invalid", 'argument "position": the action editor does not ask for position: give it without ask');
        const a = this.find(call, values);
        return given(values, call, { action: a.id, project: a.projectId });
      },
    });
  }

  /** The action.* commands (internal/command/commands_action.go). */
  commands(world: World): CommandEntry[] {
    this.editorDialogs();
    // canUseActions, canStartShell.
    const canUse = (ctx: UiContext | undefined) => Boolean(ctx?.activeThreadId || ctx?.activeProjectId || ctx?.activeWorktreePath || !ctx?.activeView);
    const canRun = (ctx: UiContext | undefined) => Boolean(ctx?.activeThreadId || ctx?.activeWorktreePath || !ctx?.activeView);
    const whyNoProject = () => noProject;
    const icon = (name: string | undefined) => ICONS.find((x) => x.name === (name || "play"))?.icon ?? ActionIcon.UNSPECIFIED;
    // The action as action.list has it, a run as action.runs has it.
    const first = async (name: string, args: Record<string, unknown>) => JSON.stringify(((await world.operationResult(name, args)) as { items: unknown[] }).items[0]);
    const actionJson = (a: ActionInit) => first("action.list", { action: a.id ?? "" });
    const runJson = (r: RunInit) => first("action.runs", { run: r.id ?? "" });
    const noActions = "no actions in this project (add one: code-foundry action add <name> --command '<command line>')";
    return [
      verb("action.list", {
        run: async (ctx, args) => {
          const { projectId, names } = this.listProject(args);
          // One read, which the text shows and --json is.
          const list = (await world.operationResult("action.list", projectId ? { project: projectId } : {})) as ActionListResult;
          const thread = ctx?.activeThreadId ?? "";
          const now = Date.now();
          // lastRunCell: "never", else when and where.
          const lastCell = (r: ActionRunRecord | undefined) => {
            if (!r?.startedAt) return "never";
            const where = thread && r.threadId === thread ? "here" : r.threadId ? `thread ${r.threadId}` : "worktree";
            return `${ago(now - Date.parse(r.startedAt))}, ${where}`;
          };
          // projectColumn and projectCell: every project's list says whose each one is.
          const whose = (id: string) => (names ? [names.get(id) || id] : []);
          const message =
            list.items.length === 0
              ? names
                ? "no actions in any project (add one: code-foundry action add <name> --command '<command line>')"
                : noActions
              : table([
                  [...(names ? ["PROJECT"] : []), "NAME", "ID", "ICON", "RUNS IN", "ON NEW WORKTREE", "LAST RUN", "COMMAND"],
                  ...list.items.map((a) => [
                    ...whose(a.projectId),
                    a.name,
                    a.id,
                    a.icon,
                    a.mode,
                    a.onWorktreeCreate ? "yes" : "no",
                    lastCell(a.lastRun),
                    oneLine(a.command),
                  ]),
                ]);
          return { message, resultJson: JSON.stringify(list) };
        },
      }),
      verb("action.add", {
        when: canUse,
        whyUnavailable: whyNoProject,
        // addActionAsk (asks_action.go): an action runs outside the sandbox without asking, so adding one asks.
        asks: (ctx, args) => {
          // Nothing is added: the action editor opens, or the call fails, in run.
          if (missingAction(args)) return null;
          const projectId = this.projectFor(ctx, args);
          const name = args.name ?? "", line = args.command ?? "";
          shown("name", name);
          shown("command", line);
          const onCreate = args["on-worktree-create"] === "true";
          return {
            title: `Add the action “${name}” to ${this.projectName(projectId)}?`, summary: `Add the action ${name}`, command: line,
            note: ACTION_RUNS_FREELY + (onCreate ? " It also runs by itself when a new thread creates a worktree." : ""), allow: "Add action", deny: DENY_LABEL, inThread: false,
            call: { command: "action.add", args: { name, command: line, icon: args.icon ?? "", project: projectId, mode: args.mode || "terminal", "on-worktree-create": String(onCreate) } },
          };
        },
        run: async (ctx, args) => {
          const missing = missingAction(args);
          if (missing) throw missing;
          const projectId = this.projectFor(ctx, args);
          const a = this.create({
            projectId,
            name: args.name ?? "",
            command: args.command ?? "",
            icon: icon(args.icon),
            inTerminal: args.mode !== "background",
            onWorktreeCreate: args["on-worktree-create"] === "true",
          });
          return { message: `added action ${a.name ?? ""} (${a.id ?? ""})`, resultJson: await actionJson(a) };
        },
      }),
      verb("action.edit", {
        when: canUse,
        whyUnavailable: whyNoProject,
        // editActionAsk: only a new command line asks.
        asks: (ctx, args) => {
          if (args.command === undefined) return null;
          const act = this.find(ctx, args);
          const line = args.command;
          if (line === act.command) return null;
          const name = act.name;
          const call: Record<string, string> = { action: act.id, command: line, project: act.projectId };
          let note = ACTION_RUNS_FREELY;
          if (args.name !== undefined && args.name !== name) {
            call.name = args.name;
            note = `Its name becomes “${args.name}”. ${note}`;
          }
          shown("name", name + (call.name ?? ""));
          shown("command", line);
          if (args.icon !== undefined) call.icon = args.icon;
          if (args.position !== undefined) call.position = args.position;
          if (args.mode !== undefined) call.mode = args.mode;
          if (args["on-worktree-create"] !== undefined) call["on-worktree-create"] = String(args["on-worktree-create"] === "true");
          if (args["on-worktree-create"] === "true" || (args["on-worktree-create"] === undefined && act.onWorktreeCreate)) note += " It also runs by itself when a new thread creates a worktree.";
          return {
            title: `Change what the action “${name}” of ${this.projectName(act.projectId)} runs?`, summary: `Change the action ${name}`, command: line,
            note, allow: "Change action", deny: DENY_LABEL, inThread: false, call: { command: "action.edit", args: call },
          };
        },
        run: async (ctx, args) => {
          const a = this.find(ctx, args);
          const has = (name: string) => args[name] !== undefined;
          if (!["name", "command", "icon", "mode", "on-worktree-create", "position"].some(has)) {
            throw new CommandError("invalid", "nothing to change: pass --name, --command, --icon, --mode, --on-worktree-create or --position, or ask for the action editor");
          }
          const out = this.update({
            id: a.id,
            name: args.name,
            command: args.command,
            icon: has("icon") ? icon(args.icon) : undefined,
            inTerminal: has("mode") ? args.mode !== "background" : undefined,
            onWorktreeCreate: has("on-worktree-create") ? args["on-worktree-create"] === "true" : undefined,
            position: has("position") ? Number(args.position) : undefined,
          });
          return { message: `updated action ${out.name ?? ""}`, resultJson: await actionJson(out) };
        },
      }),
      verb("action.remove", {
        when: canUse,
        whyUnavailable: whyNoProject,
        run: (ctx, args) => {
          const a = this.find(ctx, args);
          this.delete(a.id);
          return `removed action ${a.name}`;
        },
      }),
      verb("action.run", {
        when: canRun,
        whyUnavailable: () => "an action runs for a thread or a worktree: select one, or from the CLI run inside a registered project",
        // actionCommandLines: the command line of every action the name or id can mean.
        callDetail: (_ctx, args) => {
          const ref = args.action ?? "";
          const lines = [...new Set([...this.actions.values()].filter((x) => x.id === ref || x.name.toLowerCase() === ref.toLowerCase()).map((x) => `Its command line: ${goQuote(x.command)}`))];
          if (lines.length === 0) throw new CommandError("refused", `no action ${goQuote(ref)}`, true);
          return lines.join("\n");
        },
        run: async (ctx, args) => {
          const mode = args.mode === "background" ? ActionRunMode.BACKGROUND : args.mode === "terminal" ? ActionRunMode.TERMINAL : ActionRunMode.UNSPECIFIED;
          const o = this.host.shellOwner(ctx, "", args.here ?? "", "action.run needs a thread, a worktree, or to run inside a registered project");
          // A thread's run: any project of the thread's, which the store finds the action among.
          const run = this.run({ action: args.action ?? "", threadId: o.thread, worktreePath: o.worktree, projectId: o.thread ? "" : o.project, mode });
          let tab = "";
          // The run is seen in its terminal's tab, linked to the run's thread (a worktree's: unlinked, in the focused pane).
          if (run.mode === ActionRunMode.TERMINAL && run.terminalId) tab = this.host.openTerminalTab(ctx, run.terminalId, o.thread);
          if (args.wait === "true") {
            const signal = callSignal(ctx);
            try {
              return await this.waitMessage(world, run.id ?? "", signal);
            } catch (err) {
              // The caller went away: the background run it started for itself stops too (stopAbandoned).
              if (signal?.aborted && run.mode === ActionRunMode.BACKGROUND) this.stopRun(run.id ?? "");
              throw err;
            }
          }
          if (run.mode === ActionRunMode.TERMINAL) return { message: `started ${run.actionName ?? ""} in terminal ${run.terminalId ?? ""} (run ${run.id ?? ""})${tab}`, resultJson: await runJson(run) };
          return {
            message: `started ${run.actionName ?? ""} in the background (run ${run.id ?? ""}); \`code-foundry action output ${run.id ?? ""} --watch\` prints its output as it runs and waits for its end`,
            resultJson: await runJson(run),
          };
        },
      }),
      verb("action.output", {
        run: async (ctx, args) => {
          if (args.watch === "true") {
            const { message, outputJson, exitCode } = await this.waitMessage(world, args.run ?? "", callSignal(ctx));
            return { message, resultJson: outputJson ?? "", ...(exitCode !== undefined && { exitCode }) };
          }
          const text = (await world.operationResult("action.output", {
            run: args.run ?? "", ...(args.before && { before: Number(args.before) }), ...(args.limit && { limit: Number(args.limit) }),
          })) as ActionRunText;
          return { message: text.text.replace(/\n+$/, ""), resultJson: JSON.stringify(text) };
        },
      }),
      verb("action.stop", {
        run: async (_ctx, args) => {
          const run = this.stopRun(args.run ?? "");
          const message =
            run.state === ActionRunState.EXITED
              ? `${run.actionName ?? ""} had finished already, with code ${String(run.exitCode ?? 0)} (run ${run.id ?? ""})`
              : `stopping ${run.actionName ?? ""} (run ${run.id ?? ""})`;
          return { message, resultJson: await runJson(run) };
        },
      }),
      verb("action.runs", {
        run: async (_ctx, args) => {
          const { projectId, names } = this.listProject(args);
          const res = (await world.operationResult("action.runs", projectId ? { project: projectId } : {})) as ActionRunsResult;
          const message =
            res.items.length === 0
              ? names
                ? "no action runs since the daemon started"
                : "no action runs in this project since the daemon started"
              : table([
                  [...(names ? ["PROJECT"] : []), "RUN", "ACTION", "STATE", "WHERE", "OWNER", "STARTED", "PORTS"],
                  ...res.items.map((r) => [
                    ...(names ? [names.get(r.projectId) || r.projectId] : []),
                    r.id,
                    r.actionName,
                    r.exitCode !== undefined ? `exited ${String(r.exitCode)}` : "running",
                    r.mode === "terminal" ? `terminal ${r.terminalId ?? ""}` : "background",
                    r.threadId ? `thread ${r.threadId}` : r.worktreePath,
                    r.startedAt ? new Date(r.startedAt).toTimeString().slice(0, 8) : "",
                    r.ports.map((p) => `localhost:${String(p)}`).join(", "),
                  ]),
                ]);
          return { message, resultJson: JSON.stringify(res) };
        },
      }),
    ];
  }
}

/** missingAction (commands_action.go): action.add without a name or a command, which the action editor asks for. */
function missingAction(args: Record<string, string>): CommandError | null {
  for (const name of ["name", "command"]) {
    if (!args[name]) return new CommandError("invalid", `action.add: missing required argument ${goQuote(name)}: give it, or pass ask for the action editor`);
  }
  return null;
}
