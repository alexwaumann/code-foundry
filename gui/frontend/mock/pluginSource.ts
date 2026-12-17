/**
 * A plugin's folder as the store's discover reads it (internal/store/plugin manager.go
 * discover, readManifest; pluginsdk LoadManifest): the plugin.json on the mock disk, its
 * JSON errors as encoding/json words them, its decode, warnings and Validate
 * (mock/pluginValidate.ts), and the folder-name check. Restart and Reload read it
 * (mock/pluginStore.ts); POST /__mock/fs/write and /__mock/fs/remove change it.
 */
import { goReadValue } from "./goJson";
import { goQuote } from "./invoke";
import { displayName, manifest, type Manifest } from "./pluginManifests";
import { parseManifest, validateManifest } from "./pluginValidate";

/** What is at a plugin's folder: nothing (the link dangles), a folder without plugin.json, the seeded manifest, or a plugin.json written on the mock disk. */
export type PluginSource = "gone" | "nomanifest" | "seed" | { text: string };

/** encoding/json Unmarshal's error for data, or "" when it is one JSON value. */
function jsonError(data: Uint8Array): string {
  const r = goReadValue(data);
  if (!r.ok) return "eof" in r ? "unexpected end of JSON input" : r.syntax;
  for (let i = r.end; i < data.length; i++) {
    const c = data[i] ?? 0;
    if (c !== 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) return `invalid character '${String.fromCharCode(c)}' after top-level value`;
  }
  return "";
}

/**
 * LoadManifest of plugin.json's text, then discover's folder-name check: the manifest Go
 * keeps (empty when the JSON did not parse) and the entry's load error ("" when valid).
 */
export function loadManifest(text: string, dirName: string): { m: Manifest; err: string; warnings: string[] } {
  const r = readManifest(text);
  const old = oldPlugin(r.m);
  if (old) return { m: r.m, err: old, warnings: [] };
  if (r.err) return { ...r, err: `manifest: ${r.err}` };
  if (r.m.name !== dirName) return { ...r, err: `manifest: the directory is ${goQuote(dirName)} but plugin.json names ${goQuote(r.m.name)}` };
  return r;
}

/** OldPluginError: a plugin whose surfaces are not pages stays installed and never starts; "" for any other. */
function oldPlugin(m: Manifest): string {
  if (m.surfaces.length === 0 || (m.uiVersion ?? 0) >= 2) return "";
  return `${displayName(m)} ${m.version} was made for an older Code Foundry and needs an update: its surfaces are not HTML pages (uiVersion 2 in plugin.json)`;
}

/** readManifest's LoadManifest: the manifest Go keeps (empty when the JSON did not decode), its warnings and its error ("" when valid). */
export function readManifest(text: string): { m: Manifest; err: string; warnings: string[] } {
  const empty = manifest({ name: "", version: "", exec: [], protocol: 0 });
  const data = new TextEncoder().encode(text);
  const syntax = jsonError(data);
  if (syntax) return { m: empty, err: `plugin.json: ${syntax}`, warnings: [] };
  const r = parseManifest(text);
  if (!r.ok) return { m: empty, err: `plugin.json: ${r.err}`, warnings: [] };
  const o = r.m;
  const m = manifest({ ...(o as Partial<Manifest>), name: o.name ?? "", version: o.version ?? "", protocol: o.protocol ?? 0, exec: o.exec ?? [] });
  const errs = validateManifest(o);
  return { m, err: errs.join("\n"), warnings: r.warnings };
}
