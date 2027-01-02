import type { UiContextView } from "@/api/command";
import { canRunElsewhere, isNoProject } from "@/lib/threadRow";
import { setupUnfinished } from "@/lib/threadSetup";
import { canMoveThread } from "@/stores/movePicker";
import { useProjectsStore } from "@/stores/projects";
import { useThreadsStore } from "@/stores/threads";
import type { ThreadView } from "@/api/threads";
import { actionsIn, projectsToAdd, projectsToTakeOut } from "../liveArgs";

/** Why a thread's projects cannot change, as the daemon's CheckMembersChange refuses it; "" when they can. */
function membersFixed(t: ThreadView): string {
  if (setupUnfinished(t.setup)) return "Its setup has not finished";
  if (t.archivedAtMs !== null) return "Archived";
  if (t.projectIds.length === 0 && !t.workspaceId) return "No project";
  if (!t.projectId && t.workspaceId) return "Runs in its workspace's folder";
  return "";
}

/** A thread's reason for a change of its projects: the daemon's refusal, else `none` when the list it would pick from is empty. */
function membersReason(id: string, choices: (id: string) => readonly unknown[], none: string): string {
  const t = useThreadsStore.getState().byId[id];
  if (!t) return "";
  return membersFixed(t) || (choices(id).length === 0 ? none : "");
}

/**
 * Why the window cannot go on with a command for one subject, where the daemon would let it
 * (its availability is "a thread is named", "a project is named"): the window has nothing to show
 * for it, as the palette leaves the command's own row out for the one in front (keys/bindings
 * inPalette, liveArgs). "" when it can. `ctx` is the context the subject's pick gives. The daemon's
 * reasons join these when it has said (palette/subjectPicks).
 */
const reasons: Readonly<Record<string, (ctx: UiContextView) => string>> = {
  // No move picker and nowhere else to run (lib/move canMove, lib/threadRow canRunElsewhere), as the daemon's noMovePicker.
  "thread.move": ({ activeThreadId: id }) => {
    const t = useThreadsStore.getState().byId[id];
    if (!t || canMoveThread(id) || canRunElsewhere(t)) return "";
    if (setupUnfinished(t.setup)) return "Its setup has not finished";
    if (t.archivedAtMs !== null) return "Archived";
    if (t.pendingMove) return "Moving";
    return isNoProject(t, useProjectsStore.getState()) ? "Cannot move" : "Nowhere else to run";
  },
  // A thread whose projects the daemon would not change, or nothing in the prompt's list: every project is one of its own, or it has none to take out, or no action to name.
  "thread.project.add": ({ activeThreadId: id }) => membersReason(id, projectsToAdd, "Has every project"),
  "thread.project.remove": ({ activeThreadId: id }) => membersReason(id, projectsToTakeOut, "No project to take out"),
  "action.run": (ctx) => (actionsIn(ctx).length === 0 ? "No actions" : ""),
  "action.edit": (ctx) => (actionsIn(ctx).length === 0 ? "No actions" : ""),
};

/** Why the window cannot go on with `command` run in `ctx`; "" when it can, or has no rule of its own. */
export function windowReason(command: string, ctx: UiContextView): string {
  return Object.hasOwn(reasons, command) ? (reasons[command]?.(ctx) ?? "") : "";
}
