export const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const folder = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";

/** The path that a link or an image of a document names, or null for an address on the web. */
export function localPath(href: string): string | null {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(href)) return null;
  const path = href.replace(/[?#].*$/, "");
  try { return decodeURI(path); } catch { return path; }
}

/** The folder as the header has it: in its checkout, or with ~ for the home folder. */
export function shownFolder(path: string, pathInWorktree: string | undefined, outsideHome: boolean): string {
  if (pathInWorktree !== undefined) return pathInWorktree.includes("/") ? folder(pathInWorktree) : "";
  return outsideHome ? folder(path) : folder(path).replace(/^\/Users\/[^/]+/, "~");
}
