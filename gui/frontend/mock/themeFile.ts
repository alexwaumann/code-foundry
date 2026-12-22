/**
 * The daemon's theme.ParseFile (internal/theme/file.go) as it refuses a file: encoding/json
 * into theme.File with unknown fields refused (the first problem in document order), then
 * normalise and Validate in its order and words. What it accepts, the GUI's parseThemeFile
 * reads (mock/userThemes.ts parse); only the refusals are worded here.
 */
import { isSlot, RETIRED_SLOTS, schemeProblem } from "../src/themes/slots";
import { goReadValue } from "./goJson";
import { goQuote } from "./invoke";

type Kind = "string" | "strings" | "map" | Shape;
interface Shape {
  [key: string]: Kind;
}

const TERMINAL: Shape = { foreground: "string", cursor: "string", cursorText: "string", selection: "string", ansi: "strings" };
const BASE: Shape = {
  canvas: "string",
  surface: "string",
  text: "string",
  accent: "string",
  success: "string",
  warning: "string",
  error: "string",
  info: "string",
  highlight: "string",
  link: "string",
  terminal: TERMINAL,
};
const FILE: Shape = { id: "string", name: "string", scheme: "string", pair: "string", from: "string", createdBy: "string", created_by: "string", source: "string", base: BASE, overrides: "map" };

const MAX_FILE_BYTES = 64 << 10;
const MAX_ID_LEN = 64;
const MAX_NAME_LEN = 80;
const MAX_OVERRIDES = 256;
const MAX_SOURCE_LEN = 500;
const MAX_THREAD_LEN = 64;

const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const THREAD = /^[A-Za-z0-9_-]+$/;
const OPAQUE = /^#[0-9a-f]{6}$/;
const ANY_HEX = /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/;
const OVERRIDE = /^--(?:cf|terminal|syn|sh)-[a-z0-9]+(?:-[a-z0-9]+)*$/;

const validId = (id: string) => id.length <= MAX_ID_LEN && ID.test(id);

/** UnmarshalTypeError.Value: what a JSON value is. */
function jsonKind(v: unknown): string {
  if (Array.isArray(v)) return "array";
  if (typeof v === "boolean") return "bool";
  return typeof v === "object" ? "object" : typeof v;
}

const withArticle = (noun: string) => (noun !== "" && "aeiou".includes(noun.charAt(0)) ? `an ${noun}` : `a ${noun}`);

/** A Go type's name as reflect prints it. */
function goType(k: Kind): string {
  if (k === "string") return "string";
  if (k === "strings") return "[]string";
  if (k === "map") return "map[string]string";
  return k === TERMINAL ? "theme.Terminal" : k === BASE ? "theme.Base" : "theme.File";
}

/**
 * The decode: each value against its Go type, in document order, the first problem kept (the
 * decoder's saveError); a null leaves the zero value. Field names match case-insensitively,
 * as encoding/json's do. Returns the decoded value or throws the first problem.
 */
function decode(v: unknown, k: Kind, path: string, first: { err: string }): unknown {
  const fail = (msg: string) => {
    if (!first.err) first.err = msg;
  };
  if (v === null) return undefined;
  const mismatch = (): unknown => {
    fail(path ? `${path}: want a ${goType(k)}, got ${withArticle(jsonKind(v))}` : `want a JSON object, got ${withArticle(jsonKind(v))}`);
    return undefined;
  };
  if (k === "string") return typeof v === "string" ? v : mismatch();
  if (k === "strings") {
    if (!Array.isArray(v)) return mismatch();
    return v.map((x: unknown) => {
      if (x === null || typeof x === "string") return x ?? "";
      fail(`${path}: want a string, got ${withArticle(jsonKind(x))}`);
      return "";
    });
  }
  if (k === "map") {
    if (typeof v !== "object" || Array.isArray(v)) return mismatch();
    const out: Record<string, string> = {};
    for (const [key, x] of Object.entries(v as Record<string, unknown>)) {
      if (x === null) out[key] = "";
      else if (typeof x === "string") out[key] = x;
      else fail(`${path}: want a string, got ${withArticle(jsonKind(x))}`);
    }
    return out;
  }
  if (typeof v !== "object" || Array.isArray(v)) return mismatch();
  const out: Record<string, unknown> = {};
  for (const [key, x] of Object.entries(v as Record<string, unknown>)) {
    const field = key in k ? key : Object.keys(k).find((f) => f.toLowerCase() === key.toLowerCase());
    if (field === undefined) {
      fail(`unknown field ${goQuote(key)}`);
      continue;
    }
    const sub = k[field] as Kind;
    out[field] = decode(x, sub, path ? `${path}.${field}` : field, first);
  }
  return out;
}

/**
 * ParseFile's reading of data: the refusal after "invalid theme: " ("" when it takes it), and
 * the file as decoded, its fields under their own names (what the GUI's parser then reads).
 */
export function readThemeFile(data: string): { problem: string; file: unknown } {
  const res: { problem: string; file: unknown } = { problem: "", file: null };
  res.problem = check(data, res);
  return res;
}

function check(data: string, res: { file: unknown }): string {
  if (new TextEncoder().encode(data).length > MAX_FILE_BYTES) return `more than ${String(MAX_FILE_BYTES >> 10)} KiB`;
  // The decoder reads the first value (its syntax error, with Go's words and byte offset),
  // decodes it (a type or unknown field), and only then looks for a second one.
  const bytes = new TextEncoder().encode(data.replace(/^\ufeff/, ""));
  const read = goReadValue(bytes);
  if (!read.ok) {
    if ("syntax" in read) return `not JSON (${read.syntax} at byte ${String(read.offset)})`;
    return read.eof === "eof" ? "empty file" : "not JSON (it ends too soon)";
  }
  const raw: unknown = JSON.parse(new TextDecoder().decode(bytes.subarray(0, read.end)));
  const first = { err: "" };
  const f = (decode(raw, FILE, "", first) ?? {}) as { [k: string]: unknown; base?: { [k: string]: unknown; terminal?: { [k: string]: unknown } }; overrides?: Record<string, string> };
  if (first.err) return first.err;
  if (bytes.subarray(read.end).some((c) => c !== 0x20 && c !== 0x09 && c !== 0x0d && c !== 0x0a)) return "more than one JSON value";
  res.file = f;
  // normalise: trimmed, the colours lower case.
  const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const colour = (v: unknown) => s(v).toLowerCase();
  const id = s(f.id);
  const name = s(f.name);
  const scheme = s(f.scheme);
  const pair = s(f.pair);
  const from = s(f.from);
  const createdBy = s(f.createdBy) || s(f.created_by);
  const source = s(f.source);
  if (id === "") return "no id";
  if (!validId(id)) return `id ${goQuote(id)}: use lowercase letters, digits and dashes (at most ${String(MAX_ID_LEN)})`;
  if (name === "") return "no name";
  if (Array.from(name).length > MAX_NAME_LEN) return `name: at most ${String(MAX_NAME_LEN)} characters`;
  if (/[\p{Cc}\p{Cf}]/u.test(name)) return "name: no control or format characters (a zero-width space, a direction override)";
  if (scheme !== "dark" && scheme !== "light") return `scheme ${goQuote(scheme)}: must be dark or light`;
  if (pair !== "" && !validId(pair)) return `pair ${goQuote(pair)} is not a theme id`;
  if (from !== "" && !validId(from)) return `from ${goQuote(from)} is not a theme id`;
  if (from === id) return "from: a theme cannot be copied from itself";
  if (createdBy !== "" && (createdBy.length > MAX_THREAD_LEN || !THREAD.test(createdBy))) return `createdBy ${goQuote(createdBy)} is not a thread id`;
  if (Array.from(source).length > MAX_SOURCE_LEN) return `source: at most ${String(MAX_SOURCE_LEN)} characters`;
  const b = f.base ?? {};
  const t = b.terminal ?? {};
  const opaque = (where: string, v: string, required: boolean) => {
    if (v === "") return required ? `${where}: missing` : "";
    return OPAQUE.test(v) ? "" : `${where}: ${goQuote(v)} is not #rrggbb`;
  };
  for (const [k, v] of [...["canvas", "surface", "text", "accent", "success", "warning", "error", "info", "highlight"].map((k) => [k, b[k]] as const), ["terminal.foreground", t.foreground] as const]) {
    const p = opaque(`base.${k}`, colour(v), true);
    if (p) return p;
  }
  for (const [k, v] of [
    ["link", b.link],
    ["terminal.cursor", t.cursor],
    ["terminal.cursorText", t.cursorText],
    ["terminal.selection", t.selection],
  ] as const) {
    const p = opaque(`base.${k}`, colour(v), false);
    if (p) return p;
  }
  const ansi = Array.isArray(t.ansi) ? (t.ansi as string[]).map(colour) : [];
  if (ansi.length !== 16) return `base.terminal.ansi: want 16 colors, got ${String(ansi.length)}`;
  for (const [i, c] of ansi.entries()) {
    const p = opaque(`base.terminal.ansi[${String(i)}]`, c, true);
    if (p) return p;
  }
  const overrides = new Map<string, string>();
  for (const [k, v] of Object.entries(f.overrides ?? {})) overrides.set(k.trim(), v.trim().toLowerCase());
  if (overrides.size > MAX_OVERRIDES) return `overrides: at most ${String(MAX_OVERRIDES)}`;
  const problem = schemeProblem(scheme, colour(b.surface));
  if (problem) return problem;
  for (const k of [...overrides.keys()].sort()) {
    const v = overrides.get(k) ?? "";
    if (!OVERRIDE.test(k)) return `overrides: ${goQuote(k)} is not a slot name (--cf-…, --terminal-…, --syn-… or --sh-…)`;
    const hint = RETIRED_SLOTS[k];
    if (hint) return `overrides: ${goQuote(k)} was removed from the app; ${hint}`;
    if (!isSlot(k)) return `overrides: ${goQuote(k)} is not a slot (the Slots section of THEMES.md, the help skill's reference/themes.md, lists them; theme show github-dark prints a file to start from)`;
    if (!ANY_HEX.test(v)) return `overrides[${goQuote(k)}]: ${goQuote(v)} is not #rrggbb or #rrggbbaa`;
  }
  return "";
}
