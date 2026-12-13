import { dirPart, fileName, resolvePath } from "./filePath";
import { tildify } from "./path";

/** The default frame height for page.check. */
export const DEFAULT_HEIGHT = 420;

/** Where a thread's Page link points. */
export interface InlinePage {
  /** The absolute path. */
  abs: string;
  name: string;
  /** Its directory as shown: relative to the thread's cwd as stored, `~/…` when absolute; "" in the cwd itself. */
  dir: string;
  /** The item's own path and the base it resolves against (FilesystemService takes both). */
  baseDir: string;
  path: string;
  title: string;
}

export function inlinePage(it: { path: string; baseDir: string; title: string }): InlinePage {
  const dir = dirPart(it.path).replace(/\/$/, "");
  return {
    abs: resolvePath(it.baseDir, it.path),
    name: fileName(it.path),
    dir: dir.startsWith("/") ? tildify(dir) : dir,
    baseDir: it.baseDir,
    path: it.path,
    title: it.title,
  };
}
