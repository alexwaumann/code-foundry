/**
 * The packages that come with the app (plugins/bundled/<name>), read from the repository as they are
 * built: the store's bundled catalog (internal/store/plugin bundled.go) has them embedded, and the
 * mock has the folder. Read at each use, so that an edit there, once built, shows at the next open
 * of the page: a reload in `make drive`.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../../plugins/bundled/", import.meta.url));

/** Whether the app comes with a package of that name. */
export function isBundled(name: string): boolean {
  return /^[a-z0-9-]+$/.test(name) && existsSync(`${ROOT}${name}/plugin.json`);
}

/**
 * A bundled package's manifest and the text files of its ui/, by path in its folder, the libraries
 * it ships among them. Text only: a bundled package has no other kind of file.
 */
export function bundledPlugin(name: string): Record<string, string> {
  const root = `${ROOT}${name}/`;
  const files = ["plugin.json", ...readdirSync(`${root}ui`, { recursive: true }).map((file) => `ui/${String(file)}`)].filter((file) => /\.(?:json|m?js|html|css|svg)$/.test(file));
  return Object.fromEntries(files.map((file) => [file, readFileSync(root + file, "utf8")]));
}
