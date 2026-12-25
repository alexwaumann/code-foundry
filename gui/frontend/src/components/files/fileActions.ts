/** The File and Diff tabs' Open in editor and Open in Finder: file.open-in with a file. */
import { FINDER_BUNDLE_ID } from "@/api/gitops";
import { runCommand } from "@/stores/commands";
import { worktreeContext } from "@/stores/context";

/** Where a file lives for the editor and Finder commands: its project and the directory they run in. */
export interface FilePlace {
  project: string;
  /** The worktree (or home, for a file outside any project): file.open-in's base. */
  dir: string;
  /** Absolute path of the file. */
  file: string;
}

/** file.open-in with the file (and line, where the editor takes one). */
export function openInEditor(p: FilePlace, line?: number): void {
  const args: Record<string, string> = { path: p.file, base: p.dir };
  if (line !== undefined && line > 0) args.line = String(line);
  void runCommand("file.open-in", args, worktreeContext(p.project, p.dir));
}

/** file.open-in Finder with the file: Finder selects it. */
export function revealInFinder(p: FilePlace): void {
  void runCommand("file.open-in", { path: p.file, base: p.dir, app: FINDER_BUNDLE_ID }, worktreeContext(p.project, p.dir));
}
