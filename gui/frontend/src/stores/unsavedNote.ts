import { tildify } from "@/lib/path";

/**
 * command.UnsavedNote: what a restart does to the daemon's unsaved text, as a sentence; "" for
 * none. A log out, a restart or a shutdown of the Mac says the same (quitFirst.ts beforeEnd).
 */
export function unsavedNote(paths: readonly string[]): string {
  if (paths.length === 0) return "";
  let list = paths.slice(0, 3).map(tildify).join(", ");
  if (paths.length > 3) list += ` and ${String(paths.length - 3)} more`;
  return paths.length === 1 ? `The unsaved text in ${list} is lost.` : `The unsaved text in ${String(paths.length)} files (${list}) is lost.`;
}

/**
 * unsavedNote for a question about what ends the daemon's text, which says too when the window
 * could not read what the daemon holds (`unknown`): there may be more than `paths` to lose.
 */
export function heldNote(paths: readonly string[], unknown: boolean): string {
  const note = unsavedNote(paths);
  if (!unknown) return note;
  if (note === "") return "Code Foundry could not read which files have unsaved text: any it holds is lost.";
  return `${note} Code Foundry could not read whether other files have unsaved text too.`;
}
