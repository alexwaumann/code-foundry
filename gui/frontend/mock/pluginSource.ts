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
import { foreignManifest, needsNewer, parseManifest, PROTOCOL, validateManifest } from "./pluginValidate";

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
export function loadManifest(text: string, dirName: string, host: string): { m: Manifest; err: string; warnings: string[]; needs?: UpdateNeed; forAuthor?: string } {
  const foreign = jsonError(new TextEncoder().encode(text)) ? null : foreignManifest(text, host);
  if (foreign) {
    const m = manifest({ ...(foreign as Partial<Manifest>), name: foreign.name ?? "", version: foreign.version ?? "", protocol: foreign.protocol ?? 0, exec: foreign.exec ?? [] });
    const name = displayName(m) || dirName;
    if ((m.protocol ?? 0) >= PROTOCOL && needsNewer(m.minHostVersion, host)) {
      return { m, err: hostError(name, m.version, m.minHostVersion ?? "", host), warnings: [], needs: "app" };
    }
    const e = protocolError(name, m.version, m.protocol ?? 0);
    return { m, err: e.err, warnings: [], needs: e.needs, forAuthor: e.forAuthor };
  }
  const r = readManifest(text);
  if (r.err) return { ...r, err: `manifest: ${r.err}` };
  if (r.m.name !== dirName) return { ...r, err: `manifest: the directory is ${goQuote(dirName)} but plugin.json names ${goQuote(r.m.name)}` };
  return r;
}

/** HostVersionError: a version that needs a newer Code Foundry. */
export const hostError = (name: string, version: string, min: string, host: string) => `${name} ${version} needs Code Foundry ${min} or newer; this is ${host}`;

/** What has to be updated before a plugin runs (plugin.UpdateNeed). */
export type UpdateNeed = "plugin" | "app";

/** ProtocolError: a version made for another protocol than this Code Foundry's, as the user and as its author read it. */
export function protocolError(name: string, version: string, protocol: number): { err: string; needs: UpdateNeed; forAuthor: string } {
  const what = version ? `${name} ${version}` : name;
  const needs: UpdateNeed = protocol > PROTOCOL ? "app" : "plugin";
  const err = needs === "app" ? `${what} was made for a newer Code Foundry: update Code Foundry to use it` : `${what} was made for an older Code Foundry and needs an update`;
  const has = protocol === 0 ? "has no protocol" : `is for protocol ${String(protocol)}`;
  return { err, needs, forAuthor: `${err} (its plugin.json ${has}, and this Code Foundry runs protocol ${String(PROTOCOL)})` };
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
