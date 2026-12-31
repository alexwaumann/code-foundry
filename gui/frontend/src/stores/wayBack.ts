/**
 * What the app says after a command that no longer asks the user first (the agreed dialogs, 57 to
 * 69, "Questions that go"): what is taken back as easily as it was done just happens, and a toast
 * says so, with the way back where one is needed ("Removed the dictation model (0.9 GB)", Download again).
 * Taking a project out of a thread or a workspace says so from where it is done
 * (stores/threadProjects.ts, stores/workspaceActions.ts).
 *
 * It hears of the command through the command runner's watchers (stores/commands.ts
 * watchCommands): what this window ran for the user, never a page's, a plugin's or a thread's call,
 * which the daemon still asks about. It reads the window as it was before the command ran (the
 * model's size), and its toast replaces the command's success toast. A failure or a
 * declined question shows nothing.
 *
 * An archive's Undo is the put-away toast's (stores/putAwayUndo.ts).
 */
import { gigabytes } from "@/lib/dictation";
import { notify } from "@/lib/notify";
import { runCommandForResult, watchCommands, type CommandResult } from "./commands";
import { useDictationStore } from "./dictation";

/** What the toast says, and its way back: a button that runs it, or none where the control on screen is the way back. */
export interface WayBack {
  title: string;
  back?: { label: string; run: () => void };
}

/**
 * Called before the command runs, with what it was given; answers what to say once it succeeded
 * (null: the command's own success toast).
 */
type WayBackOf = (args: Readonly<Record<string, string>>) => ((res: CommandResult) => WayBack | null) | null;

/**
 * The commands whose question went, each with what it says. Only these few, all of them the app's
 * own: a plugin's command keeps its question.
 */
const WAY_BACKS: Record<string, WayBackOf> = {
  "dictation.model.remove": () => {
    const model = useDictationStore.getState().snapshot?.model;
    // While it downloads, Remove stops the download, which resumes: nothing to take back.
    if (!model?.downloaded) return null;
    const size = model.sizeBytes > 0 ? ` (${gigabytes(model.sizeBytes)})` : "";
    return () => ({
      title: `Removed the dictation model${size}`,
      back: { label: "Download again", run: () => void runCommandForResult("dictation.model.download", {}, { undo: true }) },
    });
  },
  "thread.restart": () => (res) => (restarted(res.resultJson) ? { title: "Restarted Claude" } : null),
  "thread.unsubscribe": (args) => {
    if (args.all !== "true" || args.shells !== "true") return null;
    return (res) => {
      const shells = stoppedShells(res.resultJson);
      return shells.length > 0 ? { title: `Stopped ${shells.join(", ")}` } : null;
    };
  },
};

/** Whether thread.restart's result says Claude was restarted (false: it was not running). */
function restarted(json: string): boolean {
  try {
    return (JSON.parse(json) as { restarted?: boolean }).restarted === true;
  } catch {
    return false;
  }
}

/** The shells thread.unsubscribe --shells stops, by what they run. */
function stoppedShells(json: string): string[] {
  try {
    const shells = (JSON.parse(json) as { stoppedShells?: { command?: string; description?: string; taskId?: string }[] }).stoppedShells ?? [];
    return shells.map((s) => s.command || s.description || s.taskId || "").filter(Boolean);
  } catch {
    return [];
  }
}

/** Starts saying what the commands above did, with their way back; returns the stop. */
export function startWayBack(): () => void {
  return watchCommands((name, args) => {
    const after = WAY_BACKS[name]?.(args);
    if (!after) return null;
    return (res) => {
      const w = after(res);
      if (!w) return false;
      notify({ level: "success", title: w.title, ...(w.back && { action: { label: w.back.label, onClick: w.back.run } }) });
      return true;
    };
  });
}
