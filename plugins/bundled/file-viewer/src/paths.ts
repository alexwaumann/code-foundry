export const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const folder = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";

/** The folder as the header has it: in its checkout, or with ~ for the home folder. */
export function shownFolder(path: string, pathInWorktree: string | undefined, outsideHome: boolean): string {
  if (pathInWorktree !== undefined) return pathInWorktree.includes("/") ? folder(pathInWorktree) : "";
  return outsideHome ? folder(path) : folder(path).replace(/^\/Users\/[^/]+/, "~");
}
