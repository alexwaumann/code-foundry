/**
 * The file a File tab's page gets: the tab's, absolute, or the one its path meant (findMissing), as
 * FileTab finds it. A file that a request lets the user make is the one named: a namesake elsewhere
 * is not it. Null for what only the viewer shows (a folder).
 *
 * The press that opens the tab starts finding it (pressPagePath), beside the layout's open, rather
 * than once the tab is drawn: it needs no tab, and is the window's own read. The tab's mount takes
 * that one read (takePressedPath), once and soon after, and otherwise finds the file itself. Only the
 * promise is handed over, never an answer kept for later: the page's own watch of the file says
 * what becomes of it after that, as it does today.
 */
import { lookAtPath } from "@/api/files";
import { resolvePath } from "@/lib/filePath";
import type { FileTarget } from "@/surfaces/fileTarget";
import { findMissing } from "./findMissing";

/** A press older than this is not the mount's: the tab opened for something else, or not at all. */
export const PRESSED_MS = 2000;

/** What the find depends on: `named` for a file that a request lets the user make. */
export interface Find { project?: string | undefined; base: string; path: string; named: boolean }

/** The find of a tab's target. */
export const findOf = ({ project, base, path, ask }: FileTarget): Find => ({ project, base, path, named: ask !== undefined });

const keyOf = ({ project, base, path, named }: Find) => JSON.stringify([project ?? "", base, path, named]);

export async function findPagePath({ project, base, path, named }: Find, signal: AbortSignal): Promise<string | null> {
  const file = await lookAtPath(base, path, signal);
  if (file.isDir) return null;
  const abs = file.path || resolvePath(base, path);
  return (file.notFound && project && !named ? await findMissing(project, base, abs, signal) : null) ?? abs;
}

let pressed: { key: string; at: number; found: Promise<string | null> } | undefined;

/** Something that opens target's tab was pressed: its file is looked for from now. Once per press. */
export function pressPagePath(target: Find): void {
  const key = keyOf(target);
  if (pressed?.key === key && Date.now() - pressed.at < PRESSED_MS) return;
  const found = findPagePath(target, AbortSignal.timeout(15_000));
  // Nobody may ever take it: its failure is the mount's to hear, if one does.
  found.catch(() => undefined);
  pressed = { key, at: Date.now(), found };
}

/** The press's find of target, if one started for it within PRESSED_MS; it is the caller's alone. */
export function takePressedPath(target: Find): Promise<string | null> | undefined {
  const p = pressed;
  if (!p || p.key !== keyOf(target) || Date.now() - p.at >= PRESSED_MS) return undefined;
  pressed = undefined;
  return p.found;
}

/** Tests: no press. */
export function resetPressedPath(): void {
  pressed = undefined;
}
