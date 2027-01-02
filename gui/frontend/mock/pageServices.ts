/**
 * The page reads of project actions, terminals and the apps that open files, over the mock's world,
 * and the Git operations that worktree.list has in a checkout: internal/pageop action_list.go,
 * action_runs.go, terminals.go, worktree_list.go and editors.go.
 */
import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { timestampDate, type Timestamp } from "@bufbuild/protobuf/wkt";
import {
  ActionIcon, ActionRunMode, ActionRunRecordSchema, ActionRunSchema, ActionRunState, ActionRunTrigger, ActionSchema,
} from "../src/gen/codefoundry/v1/action_pb";
import { GitOpKind, GitOpState, type GitOp as GitOpMessage } from "../src/gen/codefoundry/v1/gitops_pb";
import { TerminalSchema, TerminalState } from "../src/gen/codefoundry/v1/terminal_pb";
import type {
  ActionRun, ActionRunRecord, ActionRunText, FileAppsResult, GitOp, ProjectAction, ReadTypes, Terminal, TerminalRows,
} from "../src/pagelib/operations";
import { EDITOR_APPS } from "./gitops";
import { goQuote } from "./invoke";
import { limited } from "./pageOwnReads";
import { pageReadFailed, pageReadRefused } from "./pageReadFailed";
import { publicWord } from "./publicValue";
import type { World } from "./world";

type Args<K extends keyof ReadTypes> = ReadTypes[K][0];
type RunInit = MessageInitShape<typeof ActionRunSchema>;

const iso = (at: Timestamp | undefined) => (at ? timestampDate(at).toISOString() : undefined);
/** A protobuf enum's value as a page's word: PR_CREATE is pr-create. */
const word = (name: string | undefined) => publicWord(name ?? "");

function needId(id: string, whose: string): string {
  if (!id) throw pageReadRefused(`expected ${whose} id`);
  return id;
}

function knownProject(world: World, id: string | undefined): string {
  if (id && !world.projects.has(id)) throw pageReadFailed(`no project with the id ${goQuote(id)}`, "not-found");
  return id ?? "";
}

// ---- Actions --------------------------------------------------------------------

function record(init: MessageInitShape<typeof ActionRunRecordSchema>): ActionRunRecord {
  const r = create(ActionRunRecordSchema, init);
  return {
    runId: r.runId, actionId: r.actionId, projectId: r.projectId, ...(r.threadId && { threadId: r.threadId }),
    mode: word(ActionRunMode[r.mode]) as ActionRunRecord["mode"], trigger: word(ActionRunTrigger[r.trigger]) as ActionRunRecord["trigger"], startedAt: iso(r.startedAt),
  };
}

function actions(world: World, projectId: string, last: Pick<Args<"action.list">, "thread" | "trigger"> = {}): ProjectAction[] {
  const trigger = last.trigger === "user" ? ActionRunTrigger.USER : last.trigger === "worktree-create" ? ActionRunTrigger.WORKTREE_CREATE : undefined;
  const { actions, lastRuns } = world.actions.list(projectId, { thread: last.thread, trigger });
  return actions.map((init) => {
    const a = create(ActionSchema, init);
    const last = lastRuns.find((r) => r.actionId === a.id);
    return {
      id: a.id, projectId: a.projectId, name: a.name, command: a.command, icon: word(ActionIcon[a.icon]) as ProjectAction["icon"],
      mode: a.inTerminal ? "terminal" : "background", onWorktreeCreate: a.onWorktreeCreate, position: a.position, createdAt: iso(a.createdAt), updatedAt: iso(a.updatedAt),
      ...(last && { lastRun: record(last) }),
    };
  });
}

export function actionList(world: World, a: Args<"action.list">) {
  let project = knownProject(world, a.project);
  if (a.action) {
    const found = actions(world, "").find((x) => x.id === a.action);
    if (!found || (a.project && found.projectId !== a.project)) throw pageReadFailed(`no action with the id ${goQuote(a.action)}`, "not-found");
    project = found.projectId;
  }
  return { items: actions(world, project, a).filter((x) => !a.action || x.id === a.action) };
}

/** How a run goes or went (pageop.runState). */
export const runState = (r: RunInit): ActionRun["state"] => r.state === ActionRunState.RUNNING ? "running" : r.exitCode ? "failed" : "done";

function run(init: RunInit): ActionRun {
  const r = create(ActionRunSchema, init);
  const exited = r.state === ActionRunState.EXITED;
  return {
    id: r.id, actionId: r.actionId, actionName: r.actionName, command: r.command, projectId: r.projectId, ...(r.threadId && { threadId: r.threadId }),
    worktreePath: r.worktreePath, mode: word(ActionRunMode[r.mode]) as ActionRun["mode"], ...(r.terminalId && { terminalId: r.terminalId }),
    state: runState(r), ...(exited && { exitCode: r.exitCode }), startedAt: iso(r.startedAt), endedAt: iso(r.finishedAt),
    trigger: word(ActionRunTrigger[r.trigger]) as ActionRun["trigger"], ports: r.ports,
  };
}

export function actionRuns(world: World, a: Args<"action.runs">) {
  const project = knownProject(world, a.project);
  const items = world.actions.list(project).runs
    .filter((r) => (!a.thread || r.threadId === a.thread) && (!a.worktree || r.worktreePath === a.worktree) && (!a.run || r.id === a.run)).map(run);
  if (a.run && !items.length) throw pageReadFailed(`no run with the id ${goQuote(a.run)}`, "not-found");
  return { items };
}

export function actionOutput(world: World, a: Args<"action.output">): ActionRunText {
  const out = world.actions.printed(needId(a.run, "a run's"));
  if (!out) throw pageReadFailed(`not found: no run ${goQuote(a.run)} (code-foundry action runs)`, "not-found");
  if (out.terminalId) throw pageReadFailed(`the run prints to its terminal: read terminal.text with the id ${goQuote(out.terminalId)}`, "not-applicable");
  const kept = Buffer.from(out.text), limit = limited(a.limit, 16 << 10, 64 << 10);
  const first = out.total - kept.length, end = a.before ? Math.max(Math.min(a.before, out.total), first) : out.total;
  let part = kept.subarray(0, end - first);
  let cut = first > 0;
  if (part.length > limit) {
    cut = part[part.length - limit - 1] !== 10;
    part = part.subarray(part.length - limit);
  }
  // From the start of a line, if one starts in what there is.
  const line = cut ? part.indexOf(10) + 1 : 0;
  if (line < part.length) part = part.subarray(line);
  const start = end - part.length;
  const ended = world.actions.list("").runs.find((r) => r.id === a.run && r.state === ActionRunState.EXITED);
  return { text: part.toString(), start, end, ...(start > first && { before: start }), ...(ended && { exitCode: ended.exitCode ?? 0 }) };
}

// ---- Terminals ------------------------------------------------------------------

const KINDS: ReadonlySet<string> = new Set(["shell", "action", "setup", "plugin"]);

/** Without what runs in it and what ran last, whose arguments can hold a secret. */
function terminal(init: MessageInitShape<typeof TerminalSchema>): Terminal {
  const t = create(TerminalSchema, init), l = t.labels;
  const exited = t.state === TerminalState.EXITED;
  const optional = {
    title: t.title, name: l.title || l["action.name"], endedAt: iso(t.exitedAt), threadId: l.thread, projectId: l.project, worktreePath: l.worktree,
    actionId: l.action, actionRunId: l["action.run"], plugin: l.plugin, skill: l.skill, replaces: l.replaces,
  };
  return {
    id: t.id, argv: t.argv, cwd: t.cwd, liveCwd: t.liveCwd, cols: t.cols, rows: t.rows, state: exited ? "exited" : "running", ...(exited && { exitCode: t.exitCode }),
    startedAt: iso(t.startedAt), altScreen: t.altScreen, busy: t.foreground !== "", kind: (KINDS.has(l.kind ?? "") ? l.kind : "other") as Terminal["kind"],
    quick: l.kind === "shell" && !!l.thread && l.slot === "quick",
    labels: Object.entries(l).map(([name, value]) => ({ name, value })).sort((a, b) => (a.name < b.name ? -1 : 1)),
    ...Object.fromEntries(Object.entries(optional).filter(([, v]) => v)),
  };
}

export function terminalList(world: World, args: Args<"terminal.list">) {
  if (args.key) throw pageReadRefused("key names a plugin page's own shell: only that page reads it, and once, not followed");
  if (args.terminal) {
    const t = terminal(world.terminalMsg(term(world, args.terminal)));
    return { items: (!args.plugin || t.plugin === args.plugin) && (!args.thread || t.threadId === args.thread) ? [t] : [] };
  }
  return { items: world.terminalList().map(terminal).filter((t) => (!args.plugin || t.plugin === args.plugin) && (!args.thread || t.threadId === args.thread)) };
}

function term(world: World, id: string) {
  const t = world.terms.get(needId(id, "a terminal's"));
  if (!t) throw pageReadFailed("terminal not found", "not-found");
  return t;
}

/** pageop.MaxTerminalChars: the newest rows that fit, and one longer row keeps its end. */
const MAX_TERMINAL_CHARS = 4000;

export function terminalText(world: World, a: Args<"terminal.text">): TerminalRows {
  const t = term(world, a.terminal);
  const rows = terminalRows(world.terminalOutput(t), t.cols);
  const total = Math.max(rows.length, t.rows), end = Math.min(a.before ?? total, total);
  const textOf = (start: number) => {
    const shown = rows.slice(start, end);
    const text = shown.map((r, i) => (a.unwrap && r.wrapped && i > 0 ? "" : i > 0 ? "\n" : "") + (a.unwrap && shown[i + 1]?.wrapped ? r.text : r.text.trimEnd())).join("");
    return text.replace(/\n+$/, "");
  };
  // The first row from which the text fits, or the last row alone.
  let start = Math.max(end - Math.min(a.rows ?? t.rows, 5000), 0);
  for (let hi = Math.max(start, end - 1); start < hi;) {
    const mid = Math.floor((start + hi) / 2);
    if (Array.from(textOf(mid)).length > MAX_TERMINAL_CHARS) start = mid + 1;
    else hi = mid;
  }
  let text = textOf(start);
  const chars = Array.from(text);
  if (chars.length > MAX_TERMINAL_CHARS) text = "…" + chars.slice(chars.length - MAX_TERMINAL_CHARS + 1).join("");
  return { text, start, end, ...(start > 0 && { before: start }), total };
}

/**
 * The rows that raw output is on a terminal of that width. It knows what the mock's programs use:
 * colors, which it drops, a carriage return, a backspace and a cursor sent to the start of a row.
 */
function terminalRows(raw: string, cols: number): { text: string; wrapped: boolean }[] {
  // oxlint-disable-next-line no-control-regex
  const plain = raw.replace(/\x1b\[([2-9]|\d\d);1H/g, "\n").replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
  return plain.split("\n").flatMap((line) => {
    const cells: (string | undefined)[] = [];
    let at = 0;
    for (const ch of line) {
      if (ch === "\r") at = 0;
      else if (ch === "\b") at = Math.max(at - 1, 0);
      else if (ch >= " ") cells[at++] = ch;
    }
    const rows = [];
    for (let i = 0; i === 0 || i < cells.length; i += cols) rows.push({ text: Array.from(cells.slice(i, i + cols), (c) => c ?? " ").join(""), wrapped: i > 0 });
    return rows;
  });
}

// ---- Git operations ----------------------------------------------------------------

/** A Git operation as worktree.list has it in a checkout, with what it printed. */
export function gitOp(o: GitOpMessage): GitOp {
  return {
    id: o.id, kind: word(GitOpKind[o.kind]) as GitOp["kind"], state: word(GitOpState[o.state]) as GitOp["state"], title: o.title,
    ...(o.projectId && { projectId: o.projectId }), worktreePath: o.worktreePath, ...(o.branch && { branch: o.branch }),
    queuedAt: iso(o.queuedAt), startedAt: iso(o.startedAt), endedAt: iso(o.finishedAt), ...(o.summary && { summary: o.summary }), ...(o.url && { url: o.url }),
    // The mock's operations have their whole output when they end, and none before.
    output: { text: o.output, truncated: false },
  };
}

// ---- Apps that open files ----------------------------------------------------------

/** The mock has no app's artwork (file.apps), so no item has an icon. */
export const fileApps = (): FileAppsResult =>
  ({ items: [...EDITOR_APPS, { name: "Finder", bundleId: "com.apple.finder", path: "/System/Library/CoreServices/Finder.app" }] });
