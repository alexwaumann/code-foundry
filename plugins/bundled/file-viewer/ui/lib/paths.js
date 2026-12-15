export const fileName = (path) => path.slice(path.lastIndexOf("/") + 1);
export const folder = (path) => path.slice(0, path.lastIndexOf("/")) || "/";
/** The folder as the header has it: in its checkout, or with ~ for the home folder. */
export function shownFolder(path, pathInWorktree, outsideHome) {
    if (pathInWorktree !== undefined)
        return pathInWorktree.includes("/") ? folder(pathInWorktree) : "";
    return outsideHome ? folder(path) : folder(path).replace(/^\/Users\/[^/]+/, "~");
}
