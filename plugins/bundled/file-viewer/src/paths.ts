export const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const folder = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";

/** A path with ~ for the home folder, as the app writes one. */
export const homeShort = (path: string, outsideHome: boolean) => outsideHome ? path : path.replace(/^\/Users\/[^/]+\//, "~/");

/** The path with ~ for the user's own home folder, `home`: another user's folder is no ~, and nor is any while that is not known. */
export function tilde(path: string, home: string): string {
  if (!home || home === "/") return path;
  return path === home ? "~" : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/** The folder as the header has it, with its slash: in its checkout, or with ~ for the user's own home folder, but in a temp folder. */
export function shownFolder(path: string, pathInWorktree: string | undefined, outsideHome: boolean, home: string): string {
  if (pathInWorktree !== undefined) return pathInWorktree.slice(0, pathInWorktree.lastIndexOf("/") + 1);
  const dir = path.slice(0, path.lastIndexOf("/") + 1) || "/";
  return outsideHome ? dir : tilde(dir, home);
}

const ARCHIVES = new Set(["zip", "gz", "tgz", "tar", "bz2", "xz", "7z", "dmg"]);
const SHELL = new Set(["sh", "bash", "zsh", "fish"]);
const PROSE = new Set(["md", "markdown", "mdx", "txt", "rst", "adoc"]);

/** The file's icon in the header, by name, as the app's File tab picks it: by the kind for video, audio and a patch, else by the type and the extension. */
export type FileIconName = "video" | "audio" | "diff" | "image" | "text" | "archive" | "json" | "terminal" | "code" | "file";

export function fileIcon(path: string, mime: string | undefined, kind: string | undefined): FileIconName {
  if (kind === "video" || kind === "audio") return kind;
  if (kind === "patch") return "diff";
  const name = fileName(path);
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  if (mime?.startsWith("image/")) return "image";
  if (mime === "application/pdf" || ext === "pdf") return "text";
  if (ARCHIVES.has(ext)) return "archive";
  if (ext === "json" || ext === "jsonc") return "json";
  if (SHELL.has(ext)) return "terminal";
  if (PROSE.has(ext)) return "text";
  return ext ? "code" : "file";
}

/** Names that are seldom text: pictures, media, documents, archives, fonts, programs, databases. */
const NOT_TEXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "heic", "bmp", "ico", "tif", "tiff", "mp4", "mov", "m4v", "webm", "mkv", "avi",
  "mp3", "wav", "m4a", "aac", "flac", "ogg", "opus", "pdf", "zip", "gz", "tgz", "tar", "bz2", "xz", "7z", "dmg", "woff", "woff2", "ttf", "otf",
  "wasm", "dylib", "so", "a", "o", "class", "jar", "exe", "bin", "sqlite", "db", "docx", "xlsx", "pptx", "key", "pages", "numbers"]);

/** The file's name says it is seldom text, so it is not read before its stat says what it is. */
export function seldomText(path: string): boolean {
  const name = fileName(path);
  const dot = name.lastIndexOf(".");
  return NOT_TEXT.has(dot > 0 ? name.slice(dot + 1).toLowerCase() : "");
}
