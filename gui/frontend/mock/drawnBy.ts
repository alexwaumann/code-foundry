/**
 * Snapshot.DrawnBy (internal/store/plugin/drawn_by.go): what draws one of the app's views now.
 * mock/drawnBy.test.ts holds it to the table that Go's test reads.
 */
import { fileMatcher } from "../src/api/fileGlobs";
import { viewRoles } from "../src/api/viewRoles";
import { fileGlobsPattern } from "./fileGlobs";

/** What DrawnBy asks of a plugin. */
export interface DrawnByPlugin {
  /** On, with its consent, and running. */
  runs: boolean;
  surfaces: readonly { id: string; scope?: string; provides?: string; when?: string; files?: readonly string[] }[];
}

/** The kind of the surface that draws `view`, `chosen` being the setting's kind and `path` the file
 * a File tab shows (undefined for no one file): chosen while its plugin runs and its surface
 * provides the view, with its scope, no when and, if it names its files, for that file; else
 * `builtIn`, the view's built-in, "" for the original. */
export function drawnBy(pluginOf: (name: string) => DrawnByPlugin | undefined, builtIn: string, view: string, chosen: string, path?: string): string {
  const [, name = "", id = ""] = /^plugin\.([^.]+)\.([^.]+)$/.exec(chosen) ?? [];
  const p = pluginOf(name);
  const s = p?.surfaces.find((x) => x.id === id);
  const role = (viewRoles as Record<string, { scopes: readonly string[] } | undefined>)[view];
  const forFile = !s?.files?.length || path === undefined || fileMatcher(fileGlobsPattern(s.files))(path);
  return p?.runs && s && role && s.provides === view && role.scopes.includes(s.scope || "thread") && !s.when && forFile ? chosen : builtIn;
}
