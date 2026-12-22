/**
 * The page reads of project actions, terminals, Git operations and editors, over the mock's world:
 * internal/pageop action_list.go, action_runs.go, terminals.go, git_operations.go and editors.go.
 */
import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { timestampDate, type Timestamp } from "@bufbuild/protobuf/wkt";
import {
  ActionIcon, ActionPickSource, ActionRunMode, ActionRunRecordSchema, ActionRunSchema, ActionRunState, ActionRunTrigger, ActionSchema,
} from "../src/gen/codefoundry/v1/action_pb";
import { GitOpKind, GitOpState, type GitOp as GitOpMessage } from "../src/gen/codefoundry/v1/gitops_pb";
import { TerminalSchema, TerminalState } from "../src/gen/codefoundry/v1/terminal_pb";
import type {
  ActionRun, ActionRunRecord, ActionRunText, EditorListResult, GitOp, GitOperationLog, OfferedAction, ProjectAction, ReadTypes, Terminal, TerminalRows,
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

function actions(world: World, projectId: string): ProjectAction[] {
  const { actions, lastRuns } = world.actions.list(projectId);
  return actions.map((init) => {
    const a = create(ActionSchema, init);
    const last = lastRuns.find((r) => r.actionId === a.id);
    return {
      id: a.id, projectId: a.projectId, name: a.name, command: a.command, icon: word(ActionIcon[a.icon]) as ProjectAction["icon"],
      inTerminal: a.inTerminal, onWorktreeCreate: a.onWorktreeCreate, position: a.position, createdAt: iso(a.createdAt), updatedAt: iso(a.updatedAt),
      ...(last && { lastRun: record(last) }),
    };
  });
}

export const actionList = (world: World, a: Args<"action.list">) => ({ items: actions(world, knownProject(world, a.project)) });

export function actionGet(world: World, { id }: Args<"action.get">): ProjectAction {
  const found = actions(world, "").find((a) => a.id === needId(id, "an action's"));
  if (!found) throw pageReadFailed(`no action with the id ${goQuote(id)}`, "not-found");
  return found;
}

export function actionLast(world: World, a: Args<"action.last">): OfferedAction {
  const projectId = knownProject(world, needId(a.project, "a project's"));
  const pick = world.actions.lastRun(projectId, a.thread ?? "");
  if (!pick.source || !pick.action) return { source: "none" };
  const action = actions(world, projectId).find((x) => x.id === pick.action?.id);
  return { source: word(ActionPickSource[pick.source]) as OfferedAction["source"], ...(action && { action }), ...(pick.last && { lastRun: record(pick.last) }) };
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

export const actionRuns = (world: World, a: Args<"action.runs">) => ({ items: world.actions.list(knownProject(world, a.project)).runs.map(run) });

export function actionRunGet(world: World, { id }: Args<"action.run.get">): ActionRun {
  const found = world.actions.list("").runs.find((r) => r.id === needId(id, "a run's"));
  if (!found) throw pageReadFailed(`no run with the id ${goQuote(id)}`, "not-found");
  return run(found);
}

export function actionRunOutput(world: World, a: Args<"action.run.output">): ActionRunText {
  const out = world.actions.printed(needId(a.id, "a run's"));
  if (!out) throw pageReadFailed(`not found: no run ${goQuote(a.id)} (code-foundry action runs)`, "not-found");
  if (out.terminalId) throw pageReadRefused(`the run prints to its terminal: read terminal.text with the id ${goQuote(out.terminalId)}`);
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
  return { text: part.toString(), start, end, ...(start > first && { before: start }) };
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

export const terminalList = (world: World, args: ReadTypes["terminal.list"][0]) =>
  ({ items: world.terminalList().map(terminal).filter((t) => !args.plugin || t.plugin === args.plugin) });

function term(world: World, id: string) {
  const t = world.terms.get(needId(id, "a terminal's"));
  if (!t) throw pageReadFailed("terminal not found", "not-found");
  return t;
}

export const terminalGet = (world: World, a: Args<"terminal.get">) => terminal(world.terminalMsg(term(world, a.id)));

export function terminalText(world: World, a: Args<"terminal.text">): TerminalRows {
  const t = term(world, a.id);
  const rows = terminalRows(world.terminalOutput(t), t.cols);
  const total = Math.max(rows.length, t.rows), end = Math.min(a.before ?? total, total), start = Math.max(end - Math.min(a.rows ?? t.rows, 5000), 0);
  const shown = rows.slice(start, end);
  const text = shown.map((r, i) => (a.unwrap && r.wrapped && i > 0 ? "" : i > 0 ? "\n" : "") + (a.unwrap && shown[i + 1]?.wrapped ? r.text : r.text.trimEnd())).join("");
  return { text: text.replace(/\n+$/, ""), start, end, ...(start > 0 && { before: start }), total };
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

function gitOp(o: GitOpMessage): GitOp {
  return {
    id: o.id, kind: word(GitOpKind[o.kind]) as GitOp["kind"], state: word(GitOpState[o.state]) as GitOp["state"], title: o.title,
    ...(o.projectId && { projectId: o.projectId }), worktreePath: o.worktreePath, ...(o.branch && { branch: o.branch }),
    queuedAt: iso(o.queuedAt), startedAt: iso(o.startedAt), endedAt: iso(o.finishedAt), ...(o.summary && { summary: o.summary }), ...(o.url && { url: o.url }),
  };
}

export function gitOperations(world: World, a: Args<"git.operations">) {
  const projectId = knownProject(world, a.project);
  const { active, last } = world.gitops.git();
  return {
    items: [...active, ...last].filter((o) => (!projectId || o.projectId === projectId) && (!a.worktree || o.worktreePath === a.worktree)).map(gitOp),
  };
}

function operation(world: World, id: string): GitOpMessage {
  const { active, last, recent } = world.gitops.git();
  const found = [...active, ...recent, ...last].find((o) => o.id === needId(id, "an operation's"));
  if (!found) throw pageReadFailed(`no git operation with the id ${goQuote(id)}`, "not-found");
  return found;
}

export const gitOperationGet = (world: World, a: Args<"git.operation.get">) => gitOp(operation(world, a.id));

/** The mock's operations have their whole output when they end, and none before. */
export const gitOperationOutput = (world: World, a: Args<"git.operation.output">): GitOperationLog => ({ text: operation(world, a.id).output, truncated: false });

// ---- Editors --------------------------------------------------------------------

export const editorList = (): EditorListResult => ({ items: EDITOR_APPS });

/** The mock has no app's artwork (GitOpsService.ListAppIcons). */
export function editorIcon({ bundle: bundleId }: Args<"editor.icon">): never {
  needId(bundleId, "an app's bundle");
  throw pageReadFailed(`no icon for ${goQuote(bundleId)}: it is not an editor that the app found, or its icon cannot be read`, "not-found");
}
