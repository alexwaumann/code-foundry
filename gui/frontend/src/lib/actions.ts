/**
 * Pure helpers for actions in the GUI: an action tab's status, its status line's
 * durations, the dimmed command echo above its terminal, and the editor's draft and
 * what Save sends.
 */
import type { ActionIconName, ActionView } from "@/api/actions";
import type { CommandArgNames } from "@/api/commandArgs";
import { formatDuration, type DurationUnits } from "./duration";

export type ActionTabStatus = "running" | "stopping" | "ok" | "stopped" | "failed";

/**
 * Exit codes of a run the user stopped: action.stop kills its terminal, SIGHUP (129), and SIGKILL (137)
 * after the daemon's grace period when the command ignores it.
 */
const STOPPED_CODES: ReadonlySet<number> = new Set([129, 137]);

/**
 * An action tab's status from its terminal and whether the user pressed Stop on it:
 * running (or stopping, after Stop), exited 0, stopped (exited 129 or 137 after Stop), or
 * failed (anything else, including a command that exits 137 on its own).
 */
export function actionTabStatus(t: { state: string; exitCode: number }, stopRequested = false): ActionTabStatus {
  if (t.state !== "exited") return stopRequested ? "stopping" : "running";
  if (t.exitCode === 0) return "ok";
  return stopRequested && STOPPED_CODES.has(t.exitCode) ? "stopped" : "failed";
}

/** A finished run's duration: "4.2s" under 10 s, "42s", "3m 5s", "1h 2m". */
export const RUN_DURATION: DurationUnits = { hours: true, minutes: true, seconds: true, tenths: true };

/**
 * The command a terminal runs, for the dimmed `$ command` echo: the run's command when the
 * store has it, else the terminal's argv (`[$SHELL, -lc, command]`), else "".
 */
export function actionCommandOf(runCommand: string | undefined, argv: readonly string[]): string {
  if (runCommand) return runCommand;
  return argv.length >= 3 && argv[1] === "-lc" ? (argv[2] ?? "") : "";
}

/** The echo's first line and how many lines follow it (a multi-line command shows "+N lines"). */
export function commandEcho(command: string): { first: string; more: number } {
  const lines = command.split("\n").filter((l) => l.trim() !== "");
  return { first: lines[0] ?? "", more: Math.max(0, lines.length - 1) };
}

/**
 * A command's arguments by the names the daemon takes: saveAction passes them on as a plain
 * Record, which runCommand's own check (api/commandCall.ts) lets through.
 */
type ArgsOf<N extends keyof CommandArgNames> = { [K in CommandArgNames[N]]?: string };

/** What the editor edits. Only terminal runs are offered in the GUI (its mode stays terminal). */
export interface ActionDraft {
  name: string;
  command: string;
  icon: ActionIconName;
  onWorktreeCreate: boolean;
}

export const NEW_ACTION_DRAFT: ActionDraft = { name: "", command: "", icon: "play", onWorktreeCreate: false };

export function draftOf(a: ActionView): ActionDraft {
  return { name: a.name, command: a.command, icon: a.icon, onWorktreeCreate: a.onWorktreeCreate };
}

/** Why Save is off before the daemon is asked: a name and a command are both needed. */
export function draftProblem(d: ActionDraft): string | null {
  if (d.name.trim() === "") return "Give the action a name.";
  if (d.command.trim() === "") return "Give the action a command.";
  return null;
}

/** action.add's args for a new action of project `projectId`. */
export function addArgs(projectId: string, d: ActionDraft): Record<string, string> {
  return {
    name: d.name.trim(),
    command: d.command,
    icon: d.icon,
    mode: "terminal",
    "on-worktree-create": String(d.onWorktreeCreate),
    project: projectId,
  } satisfies ArgsOf<"action.add">;
}

/**
 * action.edit's args: only the fields that changed (the daemon refuses an edit with
 * none, so the caller skips it when this returns null). mode is left alone: an
 * action an agent made a background one stays so.
 */
export function editArgs(a: ActionView, d: ActionDraft): Record<string, string> | null {
  const out: ArgsOf<"action.edit"> = {};
  const name = d.name.trim();
  if (name !== a.name) out.name = name;
  if (d.command !== a.command) out.command = d.command;
  if (d.icon !== a.icon) out.icon = d.icon;
  if (d.onWorktreeCreate !== a.onWorktreeCreate) out["on-worktree-create"] = String(d.onWorktreeCreate);
  if (Object.keys(out).length === 0) return null;
  return { action: a.id, ...out, project: a.projectId };
}

/** How a failed run ended, for the setup-failed dialog: "Exited with code 1 after 0.6s", or without the time when the run did not record it. */
export function exitLine(exitCode: number, startedAtMs: number | null, finishedAtMs: number | null): string {
  const took = startedAtMs !== null && finishedAtMs !== null ? ` after ${formatDuration(finishedAtMs - startedAtMs, RUN_DURATION)}` : "";
  return `Exited with code ${String(exitCode)}${took}`;
}
