/**
 * The paths in a repository that the daemon's reads take, for the window, which checks what a page
 * sets, and for the mock daemon.
 */

const bytes = (text: string) => new TextEncoder().encode(text).length;

/** A path as the daemon has it, or its text of why not. */
export type CheckedPath = { path: string; refused?: undefined } | { refused: string; path?: undefined };

/** A path in a checkout as Git's reads take it, cleaned (internal/store/project/compare.go comparePath). */
export function comparePath(path: string): CheckedPath {
  if (bytes(path) > 1024) return { refused: `path is ${String(bytes(path))} bytes, at most 1024` };
  const file = `file ${JSON.stringify(path)}`;
  if (path.includes("\0")) return { refused: `${file} holds a NUL` };
  const parts: string[] = [];
  let outside = path === "" || path.startsWith("/");
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part !== "..") parts.push(part);
    else if (parts.pop() === undefined) outside = true;
  }
  if (outside) return { refused: `${file} must be a path inside the worktree` };
  if (parts.some((part) => part.toLowerCase() === ".git")) return { refused: `${file} is inside .git` };
  return { path: parts.join("/") || "." };
}

/**
 * A file of a comparison as its list has it (ComparedPath there): a repository inside the checkout
 * that is not added ends in "/".
 */
export function comparedPath(path: string): CheckedPath {
  const checked = comparePath(path);
  return checked.refused === undefined && path.endsWith("/") ? { path: `${checked.path}/` } : checked;
}

/** Whether path can be a file of a pull request, spelled as Git lists it (internal/store/gh/pr_files.go IsRepoPath). */
export function isRepoPath(path: string): boolean {
  return bytes(path) <= 4096 && !/[\r\n\0]/.test(path) && path.split("/").every((part) => part && part !== "." && part !== "..");
}
