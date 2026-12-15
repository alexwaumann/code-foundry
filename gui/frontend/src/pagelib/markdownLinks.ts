/** Where the links and images of a document on the disk lead, from the folder that it is in. */
import { client } from "./client";

/** As typed when it is no valid percent-encoding: "100%.png". */
export function decoded(text: string): string {
  try {
    return decodeURI(text);
  } catch {
    return text;
  }
}

/** The path that a link or an image names, or null for an address on the web and for an anchor. */
export function localPath(href: string): string | null {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) return null;
  return decoded(href.replace(/[?#].*$/, "")) || null;
}

/** The lines that a link names, as "#L28" or "#L28-L35". */
export function linkLines(href: string): { line?: number; endLine?: number } {
  const [, line, endLine] = /#L(\d+)(?:-L?(\d+))?$/.exec(href) ?? [];
  return Number(line) ? { line: Number(line), ...(Number(endLine) && { endLine: Number(endLine) }) } : {};
}

/** Opens a file at the link's lines, or an address in the browser. `tell` gets what went wrong, and "" before. */
export function openLink(href: string, base: string, tell: ((error: string) => void) | undefined): void {
  const path = localPath(href);
  tell?.("");
  const opened = path === null ? client.invoke("url.open", { url: href }) : client.invoke("file.open", { path, base, ...linkLines(href) });
  void opened.then((result) => { if (!result.ok && result.reason !== "cancelled") tell?.(result.error); });
}
