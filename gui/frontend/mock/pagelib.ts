/**
 * GET /cf/v1/<file> for the page library (internal/pagelib/dist, built by `make pagelib`),
 * read from the repository like the bridge script (mock/bridge.ts), so a mock page runs the
 * daemon's own React, @cf/ui, loader and Tailwind runtime.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../../../internal/pagelib/dist/", import.meta.url));

const TYPES: Record<string, string> = { ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".woff2": "font/woff2" };

/**
 * GET /cf/v1/<a .js, .css or .woff2 file in dist>, or its address without the version, where a
 * module is the export of the one with it (pagelib.go aliases); undefined for any other path.
 */
export function pagelibRoute(pathname: string): { type: string; body: Buffer } | undefined {
  if (!pathname.startsWith("/cf/")) return undefined;
  const old = !pathname.startsWith("/cf/v1/");
  const rel = pathname.slice((old ? "/cf/" : "/cf/v1/").length);
  const type = TYPES[path.extname(rel)];
  const file = path.join(dist, rel);
  if (!type || rel.includes("..") || !file.startsWith(dist) || !existsSync(file)) return undefined;
  const body = readFileSync(file);
  if (!old) return { type, body };
  if (rel.startsWith("chunks/")) return undefined;
  if (!rel.endsWith(".js") || rel === "jsx.js" || rel === "tailwind.js") return { type, body };
  const from = `from "./v1/${rel}";\n`;
  return { type, body: Buffer.from(`export * ${from}${/\bas default\b/.test(body.toString()) ? `export { default } ${from}` : ""}`) };
}

// pagelib.ImportMap's paths, which a plugin's page may import.
const pluginModules = new Set(["react.js", "react-dom.js", "react-dom-client.js", "jsx-runtime.js", "ui.js", "icons.js"]);
// pagelib.pluginCanvas: the page view draws the theme's surface behind the document.
const pluginCanvas = ":where(html) {\n  --cf-page-canvas: transparent;\n}\n";

/**
 * cf-sdk://v1/<rel> for a plugin's page, as pagelib.PluginAsset serves it: view.js, its chunks and
 * fonts, the import map's modules, and ui.css after the theme's base (internal/theme/frame.css);
 * undefined for anything else.
 */
export function pluginAssetRoute(rel: string): { type: string; body: Buffer } | undefined {
  if (rel !== "ui.css" && rel !== "view.js" && !rel.startsWith("chunks/") && !rel.startsWith("fonts/") && !pluginModules.has(rel)) return undefined;
  const file = pagelibRoute(`/cf/v1/${rel}`);
  if (!file || rel !== "ui.css") return file;
  const base = readFileSync(fileURLToPath(new URL("../../../internal/theme/frame.css", import.meta.url)));
  return { type: file.type, body: Buffer.concat([base, Buffer.from(pluginCanvas), file.body]) };
}

/** The pages e2e/page-library.spec.ts shows (mock/pagelib/*.html), by file name. */
export function pagelibPages(): Record<string, string> {
  const dir = new URL("./pagelib/", import.meta.url);
  return Object.fromEntries(["board", "tailwind", "broken", "mockup", "roles", "margin", "both", "throw", "mismatch", "pinned", "old", "mixed"].map((n) => [`${n}.html`, readFileSync(new URL(`${n}.html`, dir), "utf8")]));
}
