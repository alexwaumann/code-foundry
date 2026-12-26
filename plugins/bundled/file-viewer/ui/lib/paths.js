export const fileName = (path) => path.slice(path.lastIndexOf("/") + 1);
export const folder = (path) => path.slice(0, path.lastIndexOf("/")) || "/";
/** A path with ~ for the home folder, as the app writes one. */
export const homeShort = (path, outsideHome) => outsideHome ? path : path.replace(/^\/Users\/[^/]+\//, "~/");
/** The path with ~ for the user's own home folder, `home`: another user's folder is no ~, and nor is any while that is not known. */
export function tilde(path, home) {
    if (!home || home === "/")
        return path;
    return path === home ? "~" : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}
/** The folder as the header has it, with its slash: in its checkout, or with ~ for the user's own home folder, but in a temp folder. */
export function shownFolder(path, pathInWorktree, outsideHome, home) {
    if (pathInWorktree !== undefined)
        return pathInWorktree.slice(0, pathInWorktree.lastIndexOf("/") + 1);
    const dir = path.slice(0, path.lastIndexOf("/") + 1) || "/";
    return outsideHome ? dir : tilde(dir, home);
}
const ARCHIVES = new Set(["zip", "gz", "tgz", "tar", "bz2", "xz", "7z", "dmg"]);
const SHELL = new Set(["sh", "bash", "zsh", "fish"]);
const PROSE = new Set(["md", "markdown", "mdx", "txt", "rst", "adoc"]);
export function fileIcon(path, mime, kind) {
    if (kind === "video" || kind === "audio")
        return kind;
    if (kind === "patch")
        return "diff";
    const name = fileName(path);
    const dot = name.lastIndexOf(".");
    const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
    if (mime?.startsWith("image/"))
        return "image";
    if (mime === "application/pdf" || ext === "pdf")
        return "text";
    if (ARCHIVES.has(ext))
        return "archive";
    if (ext === "json" || ext === "jsonc")
        return "json";
    if (SHELL.has(ext))
        return "terminal";
    if (PROSE.has(ext))
        return "text";
    return ext ? "code" : "file";
}
