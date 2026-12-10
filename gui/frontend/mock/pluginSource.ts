/**
 * A plugin's folder as the store's discover reads it (internal/store/plugin manager.go
 * discover, readManifest; pluginsdk LoadManifest): the plugin.json on the mock disk, its
 * JSON errors as encoding/json words them, the checks of Manifest.Validate that name, version,
 * protocol and exec make, and the folder-name check. Restart and Reload read it
 * (mock/pluginStore.ts); POST /__mock/fs/write and /__mock/fs/remove change it.
 *
 * Not ported: Validate's checks of commands, args, surfaces, wakes and permission globs, and
 * encoding/json's type errors inside the object (a field of the wrong JSON type).
 */
import { goReadValue } from "./goJson";
import { goQuote } from "./invoke";
import { manifest, type Manifest } from "./pluginManifests";

/** What is at a plugin's folder: nothing (the link dangles), a folder without plugin.json, the seeded manifest, or a plugin.json written on the mock disk. */
export type PluginSource = "gone" | "nomanifest" | "seed" | { text: string };

const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SEGMENT = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;
/** pluginsdk.ReservedNames. */
const RESERVED = ["list", "show", "install", "uninstall", "enable", "disable", "restart", "logs", "dev", "reload", "surface", "act", "secrets", "update", "env", "threads", "terminals", "browse", "wakes", "new", "removals"];
const NAME_SRC = "^[a-z0-9][a-z0-9-]{0,63}$";
const PROTOCOL_VERSION = 1;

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

/** validateExec. */
function execError(argv: unknown): string {
  const a = Array.isArray(argv) ? (argv as unknown[]) : [];
  const p = typeof a[0] === "string" ? a[0] : "";
  if (a.length === 0 || p.trim() === "") return "required: the argv to start";
  if (!p.includes("/")) return "";
  if (p.startsWith("/") || p.startsWith("~")) return `${goQuote(p)} must be relative to the package directory`;
  const parts: string[] = [];
  for (const s of p.split("/")) {
    if (s === "" || s === ".") continue;
    if (s === ".." && parts.length > 0 && parts[parts.length - 1] !== "..") parts.pop();
    else parts.push(s);
  }
  if (parts[0] === "..") return `${goQuote(p)} leaves the package directory`;
  return "";
}

/**
 * LoadManifest of plugin.json's text, then discover's folder-name check: the manifest Go
 * keeps (empty when the JSON did not parse) and the entry's load error ("" when valid).
 */
export function loadManifest(text: string, dirName: string): { m: Manifest; err: string } {
  const empty = manifest({ name: "", version: "", exec: [], protocol: 0 });
  const data = new TextEncoder().encode(text);
  const syntax = jsonError(data);
  if (syntax) return { m: empty, err: `manifest: plugin.json: ${syntax}` };
  // null leaves the struct as it was: empty, and Validate says why.
  const raw: unknown = JSON.parse(text) ?? {};
  if (typeof raw !== "object" || Array.isArray(raw)) {
    const kind = Array.isArray(raw) ? "array" : typeof raw === "string" ? "string" : typeof raw === "number" ? "number" : "bool";
    return { m: empty, err: `manifest: plugin.json: json: cannot unmarshal ${kind} into Go value of type pluginsdk.Manifest` };
  }
  const o = raw as Partial<Manifest>;
  const m = manifest({ ...o, name: typeof o.name === "string" ? o.name : "", version: typeof o.version === "string" ? o.version : "", protocol: typeof o.protocol === "number" ? o.protocol : 0, exec: Array.isArray(o.exec) ? o.exec : [] });
  const errs: string[] = [];
  if (!NAME.test(m.name)) errs.push(`name: ${goQuote(m.name)} must match ${NAME_SRC}`);
  else if (RESERVED.includes(m.name)) errs.push(`name: ${goQuote(m.name)} is reserved (a plugin.* verb)`);
  else if ((m.commands.length > 0 || m.surfaces.length > 0) && !SEGMENT.test(m.name))
    errs.push(`name: ${goQuote(m.name)} cannot carry commands or surfaces: a command segment starts with a letter and has no double or trailing hyphen`);
  if (!SEMVER.test(m.version)) errs.push(`version: ${goQuote(m.version)} is not a semantic version (1.2.3, no leading v)`);
  if (m.minHostVersion && !SEMVER.test(m.minHostVersion)) errs.push(`minHostVersion: ${goQuote(m.minHostVersion)} is not a semantic version (0.31.0, no leading v)`);
  if ((m.protocol ?? 0) < 1) errs.push(`protocol: must be a protocol major (${String(PROTOCOL_VERSION)})`);
  const ex = execError(o.exec);
  if (ex) errs.push(`exec: ${ex}`);
  if (errs.length > 0) return { m, err: `manifest: ${errs.join("\n")}` };
  if (m.name !== dirName) return { m, err: `manifest: the directory is ${goQuote(dirName)} but plugin.json names ${goQuote(m.name)}` };
  return { m, err: "" };
}
