export const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const folder = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";

/** The path that a link or an image of a document names, or null for an address on the web. */
export function localPath(href: string): string | null {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(href)) return null;
  return decoded(href.replace(/[?#].*$/, ""));
}

/** As typed when it is no valid percent-encoding: "100%.png". */
export function decoded(text: string): string {
  try { return decodeURI(text); } catch { return text; }
}

/** The lines a link names, as "#L28" or "#L28-L35". */
export function linkLines(href: string): { line?: number; endLine?: number } {
  const [, line, endLine] = /#L(\d+)(?:-L?(\d+))?$/.exec(href) ?? [];
  return line ? { line: Number(line), ...(endLine && { endLine: Number(endLine) }) } : {};
}

/** A heading's anchor as GitHub makes it: "Run it, twice" is "run-it-twice". */
export const anchor = (heading: string) => heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");

/** The folder as the header has it: in its checkout, or with ~ for the home folder. */
export function shownFolder(path: string, pathInWorktree: string | undefined, outsideHome: boolean): string {
  if (pathInWorktree !== undefined) return pathInWorktree.includes("/") ? folder(pathInWorktree) : "";
  return outsideHome ? folder(path) : folder(path).replace(/^\/Users\/[^/]+/, "~");
}
