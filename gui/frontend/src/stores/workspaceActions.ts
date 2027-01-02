/**
 * workspace.new from the New workspace dialog, a registry command invoked with explicit args, so the
 * palette and the CLI reach the same code.
 */
import { projectRef } from "@/lib/projects";
import { commandRun, type AskedRun } from "./askedOpenDialog";
import type { CommandResult } from "./commands";
import { emptyContext } from "./context";
import { useProjectsStore } from "./projects";

function ref(projectId: string): string {
  return projectRef(useProjectsStore.getState(), projectId);
}

/**
 * workspace.new with its members (the New workspace dialog): its result, or the daemon's refusal,
 * which the dialog shows (stores/askedOpenDialog.ts commandRun).
 */
export function createWorkspace(name: string, projectIds: readonly string[], args: Readonly<Record<string, string>> = {}): Promise<AskedRun<CommandResult>> {
  // With the ask of a caller that waits (AskedAnswer.args), this run is its answer.
  return commandRun("workspace.new", { name: name.trim(), projects: projectIds.map(ref).join(","), ...args }, { ctx: { ...emptyContext, activeView: "projects" } });
}
