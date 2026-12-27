import { tildify } from "@/lib/path";

/**
 * command.UnsavedNote: what a restart does to the daemon's unsaved text, as a sentence; "" for
 * none. A log out, a restart or a shutdown of the Mac says the same (quitFirst.ts beforeEnd).
 */
export function unsavedNote(paths: readonly string[]): string {
  if (paths.length === 0) return "";
  let list = paths.slice(0, 3).map(tildify).join(", ");
  if (paths.length > 3) list += ` and ${String(paths.length - 3)} more`;
  return paths.length === 1 ? `The unsaved text of ${list} is lost.` : `The unsaved text of ${String(paths.length)} files (${list}) is lost.`;
}
