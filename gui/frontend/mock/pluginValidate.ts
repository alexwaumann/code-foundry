/**
 * pluginsdk's LoadManifest (pluginsdk/manifest.go, wake.go), as the
 * plugin store runs it on a plugin.json the mock disk holds:
 *
 * - encoding/json's decode into the Manifest struct: keys matched exactly, else without
 *   case (bytes.EqualFold), null leaving a field as it was, and the first type error in the
 *   document's order worded as json.UnmarshalTypeError words it (`cannot unmarshal number
 *   1.5 into Go struct field CommandSpec.commands.timeoutSeconds of type int`);
 * - the unknown-field warnings ParseManifest lists ("commands[1].args[0].hint: unknown field");
 * - every check of Validate, joined as errors.Join joins them.
 *
 * The text's syntax is checked first (mock/pluginSource.ts), so the reader here trusts it.
 */
import { viewRoles } from "../src/api/viewRoles";
import { PLUGIN_NAMES } from "./gen";
import { fileGlobProblem, MAX_FILE_GLOBS } from "./fileGlobs";
import { goQuote } from "./invoke";
import { frontendOnly } from "./pluginPages";

type J = { k: "null" } | { k: "bool"; v: boolean } | { k: "number"; lit: string } | { k: "string"; v: string } | { k: "array"; v: J[] } | { k: "object"; v: [string, J][] };

/** Reads one JSON value whose syntax is already known to be good. */
function readJSON(text: string): J {
  let i = 0;
  const ws = () => {
    while (i < text.length && " \t\r\n".includes(text[i] ?? "")) i++;
  };
  const str = (): string => {
    const start = i;
    i++;
    while (text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
    i++;
    const s = JSON.parse(text.slice(start, i)) as string;
    // A lone surrogate escape decodes to U+FFFD, as encoding/json decodes it.
    return s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD");
  };
  const value = (): J => {
    ws();
    const c = text[i];
    if (c === "{") {
      i++;
      const v: [string, J][] = [];
      ws();
      if (text[i] === "}") {
        i++;
        return { k: "object", v };
      }
      for (;;) {
        ws();
        const key = str();
        ws();
        i++; // :
        v.push([key, value()]);
        ws();
        if (text[i++] === "}") return { k: "object", v };
      }
    }
    if (c === "[") {
      i++;
      const v: J[] = [];
      ws();
      if (text[i] === "]") {
        i++;
        return { k: "array", v };
      }
      for (;;) {
        v.push(value());
        ws();
        if (text[i++] === "]") return { k: "array", v };
      }
    }
    if (c === '"') return { k: "string", v: str() };
    if (text.startsWith("true", i)) {
      i += 4;
      return { k: "bool", v: true };
    }
    if (text.startsWith("false", i)) {
      i += 5;
      return { k: "bool", v: false };
    }
    if (text.startsWith("null", i)) {
      i += 4;
      return { k: "null" };
    }
    const m = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i));
    i += m?.[0].length ?? 1;
    return { k: "number", lit: m?.[0] ?? "" };
  };
  return value();
}

// -------------------------------------------------------------------------------------
// The Manifest struct as encoding/json sees it

type Ty = "string" | "int" | "bool" | { list: Ty; nil?: true } | { struct: string };

const S = (s: string): Ty => ({ struct: s });
const L = (t: Ty): Ty => ({ list: t });
/** A list whose nil the manifest's checks tell from an empty one (SurfaceSpec.Files): undefined until the JSON sets it. */
const N = (t: Ty): Ty => ({ list: t, nil: true });

/** Each struct's fields: JSON name and type, in declaration order. */
const STRUCTS: Record<string, [string, Ty][]> = {
  // What foreignManifest reads first.
  Protocol: [["protocol", "int"], ["minHostVersion", "string"]],
  Manifest: [
    ["name", "string"],
    ["displayName", "string"],
    ["version", "string"],
    ["description", "string"],
    ["protocol", "int"],
    ["minHostVersion", "string"],
    ["exec", L("string")],
    ["sessionEnv", "bool"],
    ["background", "bool"],
    ["commands", L(S("CommandSpec"))],
    ["surfaces", L(S("SurfaceSpec"))],
    ["wakes", L(S("WakeSpec"))],
    ["skills", "string"],
  ],
  CommandSpec: [
    ["name", "string"],
    ["title", "string"],
    ["description", "string"],
    ["when", "string"],
    ["confirm", "string"],
    ["timeoutSeconds", "int"],
    ["args", L(S("ArgSpec"))],
    ["menus", L("string")],
  ],
  ArgSpec: [
    ["name", "string"],
    ["type", "string"],
    ["description", "string"],
    ["required", "bool"],
    ["enum", L("string")],
    ["default", "string"],
    ["positional", "bool"],
    ["context", "string"],
  ],
  SurfaceSpec: [
    ["entry", "string"],
    ["id", "string"],
    ["title", "string"],
    ["preferenceVersion", "int"],
    ["icon", "string"],
    ["scope", "string"],
    ["when", "string"],
    ["provides", "string"],
    ["files", N("string")],
    ["gallery", "bool"],
  ],
  WakeSpec: [
    ["name", "string"],
    ["title", "string"],
    ["description", "string"],
    ["args", L(S("WakeArgSpec"))],
  ],
  WakeArgSpec: [
    ["name", "string"],
    ["type", "string"],
    ["description", "string"],
    ["required", "bool"],
    ["enum", L("string")],
    ["default", "string"],
    ["context", "string"],
  ],
};

/** reflect.Type.String of a field's type. */
function goType(t: Ty): string {
  if (typeof t === "string") return t;
  if ("list" in t) return `[]${goType(t.list)}`;
  return `pluginsdk.${t.struct}`;
}

/** bytes.EqualFold of a key and an ASCII field name: ſ folds to s and the Kelvin sign to k. */
function fold(s: string): string {
  return s.replaceAll("ſ", "s").replaceAll("\u212a", "k").toLowerCase();
}

const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;

class TypeError_ extends Error {}

/**
 * decode of v into t: the value with the struct's JSON names, or the first
 * UnmarshalTypeError. where is "Go value" at the top, else "Go struct field <Struct>.<path>".
 * lenient leaves out a field of another type instead, as json.Unmarshal goes on past one.
 */
function decode(v: J, t: Ty, where: string, lenient = false): unknown {
  const fail = (what: string): never => {
    throw new TypeError_(`json: cannot unmarshal ${what} into ${where} of type ${goType(t)}`);
  };
  if (v.k === "null") return undefined;
  if (t === "string") return v.k === "string" ? v.v : fail(v.k);
  if (t === "bool") return v.k === "bool" ? v.v : fail(v.k);
  if (t === "int") {
    if (v.k !== "number") return fail(v.k);
    if (!/^-?\d+$/.test(v.lit)) return fail(`number ${v.lit}`);
    const n = BigInt(v.lit);
    if (n < INT64_MIN || n > INT64_MAX) return fail(`number ${v.lit}`);
    return Number(n);
  }
  if ("list" in t) {
    if (v.k !== "array") return fail(v.k);
    // An element's error names the list's field, with the element's type.
    return v.v.map((e) => (e.k === "null" ? zero(t.list) : decode(e, t.list, where, lenient)));
  }
  if (v.k !== "object") return fail(v.k);
  const fields = STRUCTS[t.struct] ?? [];
  const struct = t.struct;
  const path = where.startsWith("Go struct field ") ? `${where.slice(where.indexOf(".") + 1)}.` : "";
  // Every field is there, as in a Go struct: its zero value until the JSON sets it.
  const out = zero(t) as Record<string, unknown>;
  for (const [key, val] of v.v) {
    const f = fields.find(([n]) => n === key) ?? fields.find(([n]) => fold(n) === fold(key));
    if (!f) continue;
    let got: unknown;
    try {
      got = decode(val, f[1], `Go struct field ${struct}.${path}${f[0]}`, lenient);
    } catch (e) {
      if (lenient && e instanceof TypeError_) continue;
      throw e;
    }
    if (got !== undefined) out[f[0]] = got;
  }
  return out;
}

/** The type's zero value (a nil list reads as an empty one, but for N's). */
function zero(t: Ty): unknown {
  if (t === "string") return "";
  if (t === "int") return 0;
  if (t === "bool") return false;
  if ("list" in t) return t.nil ? undefined : [];
  return Object.fromEntries((STRUCTS[t.struct] ?? []).map(([n, ft]) => [n, zero(ft)]));
}

// -------------------------------------------------------------------------------------
// ParseManifest's unknown-field warnings

/** json.Unmarshal into map[string]json.RawMessage: the object's keys, the last of equal ones winning. */
function rawMap(v: J | undefined): Map<string, J> | null {
  if (!v) return null;
  if (v.k === "null") return new Map();
  if (v.k !== "object") return null;
  return new Map(v.v);
}

function byteSort(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}

function unknownFields(prefix: string, raw: Map<string, J>, struct: string): string[] {
  const known = (STRUCTS[struct] ?? []).map(([n]) => n);
  return [...raw.keys()]
    .filter((k) => !known.includes(k))
    .map((k) => `${prefix}${k}: unknown field`)
    .sort(byteSort);
}

function unknownIn(prefix: string, v: J | undefined, struct: string): string[] {
  const raw = rawMap(v);
  return raw ? unknownFields(`${prefix}.`, raw, struct) : [];
}

function unknownInList(prefix: string, v: J | undefined, struct: string): string[] {
  if (!v || v.k !== "array") return [];
  return v.v.flatMap((item, i) => unknownIn(`${prefix}[${String(i)}]`, item, struct));
}

function warningsOf(top: J): string[] {
  const raw = rawMap(top);
  if (!raw) return [];
  const out = unknownFields("", raw, "Manifest");
  out.push(...unknownInList("commands", raw.get("commands"), "CommandSpec"));
  out.push(...unknownInList("surfaces", raw.get("surfaces"), "SurfaceSpec"));
  out.push(...unknownInList("wakes", raw.get("wakes"), "WakeSpec"));
  // json.Unmarshal into []map[string]json.RawMessage: every element an object (or null).
  const each = (key: string, struct: string) => {
    const v = raw.get(key);
    if (v?.k !== "array" || !v.v.every((e) => e.k === "object" || e.k === "null")) return;
    v.v.forEach((e, i) => out.push(...unknownInList(`${key}[${String(i)}].args`, rawMap(e)?.get("args"), struct)));
  };
  each("wakes", "WakeArgSpec");
  each("commands", "ArgSpec");
  return out;
}

// -------------------------------------------------------------------------------------
// Validate

interface Arg {
  name?: string;
  type?: string;
  description?: string;
  required?: boolean;
  enum?: string[];
  default?: string;
  positional?: boolean;
  context?: string;
}
interface Cmd {
  name?: string;
  title?: string;
  description?: string;
  when?: string;
  confirm?: string;
  timeoutSeconds?: number;
  args?: Arg[];
  menus?: string[];
}
interface Surf {
  entry?: string;
  id?: string;
  title?: string;
  icon?: string;
  scope?: string;
  when?: string;
  provides?: string;
  files?: string[] | null;
  gallery?: boolean;
}
interface Wake {
  name?: string;
  title?: string;
  description?: string;
  args?: Arg[];
}
/** The decoded manifest: every field, its zero value unless the JSON set it. */
export interface DecodedManifest {
  name?: string;
  displayName?: string;
  version?: string;
  description?: string;
  protocol?: number;
  minHostVersion?: string;
  exec?: string[];
  sessionEnv?: boolean;
  background?: boolean;
  commands?: Cmd[];
  surfaces?: Surf[];
  wakes?: Wake[];
  skills?: string;
}

/** manifest.go retiredViews: the roles that went, each with what a manifest says now. */
const RETIRED_VIEWS: Partial<Record<string, string>> = {
  "pr-diff": 'provide "diff", whose one surface draws the diff of a checkout and of a pull request, by its target',
};

/** hostkit.ValidName: the one rule for a name of the protocol. */
export const validName = (name: string) => name.length <= 64 && /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(name);
const ICON = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const PLACEHOLDER = /\{([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\}/g;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;
/** menuContexts: the arg context a command offered in a menu takes the menu's item in. */
const MENU_CONTEXTS: Record<string, string> = { thread: "thread", pr: "pr" };
/** registry.Newer: a > b by major.minor.patch (the fixtures have no pre-releases). */
export function newer(a: string, b: string): boolean {
  const pa = a.replace(/^v/, "").split(".").map(Number);
  const pb = b.replace(/^v/, "").split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

/** Whether min is a release that host is older than (update.AtLeast; a build that is no release runs all). */
export const needsNewer = (min: string | undefined, host: string) => Boolean(min) && newer(min ?? "", host);
/** pluginsdk.ProtocolVersion: what a manifest's protocol must be for this Code Foundry to run it. */
export const PROTOCOL = 2;
const MAX_DISPLAY_NAME = 60;
const MAX_DESCRIPTION = 300;
const MAX_TITLE = 80;
const MAX_COMMANDS = 100;
const MAX_SURFACES = 20;
const MAX_TIMEOUT = 600;
const MAX_WAKES = 50;
const MAX_WAKE_ARGS = 16;
const MAX_WAKE_ARG_LEN = 512;

const runes = (s: string | undefined) => Array.from(s ?? "").length;

/** strconv.ParseBool. */
function parseBool(v: string): boolean {
  return ["1", "t", "T", "TRUE", "true", "True", "0", "f", "F", "FALSE", "false", "False"].includes(v);
}

/** strconv.Atoi on a 64-bit int. */
function atoi(v: string): boolean {
  if (!/^[+-]?\d+$/.test(v)) return false;
  const n = BigInt(v.replace(/^\+/, ""));
  return n >= INT64_MIN && n <= INT64_MAX;
}

/** parseArgValue. */
function argValueError(t: string, en: string[], v: string): string {
  switch (t) {
    case "bool":
      return parseBool(v) ? "" : `want true or false, got ${goQuote(v)}`;
    case "int":
      return atoi(v) ? "" : `want an integer, got ${goQuote(v)}`;
    case "enum":
      return en.includes(v) ? "" : `want one of ${en.join(", ")}, got ${goQuote(v)}`;
    case "path":
      return v === "~" || v.startsWith("~/") || v.startsWith("/") ? "" : `want an absolute path or one under ~/, got ${goQuote(v)}`;
  }
  return "";
}

const UNITS: Record<string, bigint> = { ns: 1n, us: 1000n, "µs": 1000n, "μs": 1000n, ms: 1000000n, s: 1000000000n, m: 60000000000n, h: 3600000000000n };
const MAX_U = 1n << 63n;

/** time.ParseDuration's answer is a duration over zero. */
function positiveDuration(orig: string): boolean {
  let s = orig;
  let neg = false;
  if (s.startsWith("-") || s.startsWith("+")) {
    neg = s.startsWith("-");
    s = s.slice(1);
  }
  if (s === "0" || s === "") return false;
  let d = 0n;
  const digit = (c: string | undefined) => c !== undefined && c >= "0" && c <= "9";
  while (s !== "") {
    if (!(s[0] === "." || digit(s[0]))) return false;
    let i = 0;
    let v = 0n;
    for (; i < s.length && digit(s[i]); i++) {
      if (v > MAX_U / 10n) return false;
      v = v * 10n + BigInt(Number(s[i]));
      if (v > MAX_U) return false;
    }
    const pre = i > 0;
    s = s.slice(i);
    let post = false;
    let f = 0n;
    let scale = 1;
    if (s.startsWith(".")) {
      s = s.slice(1);
      let j = 0;
      let overflow = false;
      for (; j < s.length && digit(s[j]); j++) {
        if (overflow) continue;
        if (f > (MAX_U - 1n) / 10n) {
          overflow = true;
          continue;
        }
        const y = f * 10n + BigInt(Number(s[j]));
        if (y > MAX_U) {
          overflow = true;
          continue;
        }
        f = y;
        scale *= 10;
      }
      post = j > 0;
      s = s.slice(j);
    }
    if (!pre && !post) return false;
    let u = 0;
    while (u < s.length && s[u] !== "." && !digit(s[u])) u++;
    if (u === 0) return false;
    const unit = UNITS[s.slice(0, u)];
    s = s.slice(u);
    if (unit === undefined) return false;
    if (v > MAX_U / unit) return false;
    v *= unit;
    if (f > 0n) {
      v += BigInt(Math.trunc(Number(f) * (Number(unit) / scale)));
      if (v > MAX_U) return false;
    }
    d += v;
    if (d > MAX_U) return false;
  }
  if (neg) return false;
  return d > 0n && d <= MAX_U - 1n;
}

/** validateExec. */
function execError(argv: string[]): string {
  const p = argv[0] ?? "";
  if (argv.length === 0 || p.trim() === "") return "required: the argv to start";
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

/** ArgSpec.validate. */
function argError(a: Arg): string {
  const name = a.name ?? "";
  const t = a.type || "string";
  const en = a.enum ?? [];
  const def = a.default ?? "";
  const ctx = a.context ?? "";
  if (!validName(name)) return `name ${goQuote(name)} ${PLUGIN_NAMES.rule}`;
  if (PLUGIN_NAMES.reservedArgs.includes(name) || name.startsWith("context-")) return `name ${goQuote(name)} is reserved for a CLI flag`;
  if (!["string", "bool", "int", "enum", "path"].includes(t)) return `unknown type ${goQuote(a.type ?? "")}`;
  if (t === "enum" && en.length === 0) return "an enum arg needs values";
  if (t !== "enum" && en.length > 0) return "enum values on a non-enum arg";
  if (a.required && def !== "") return "a required arg cannot have a default";
  if (ctx !== "" && !["thread", "project", "worktree", "terminal", "pr"].includes(ctx)) return `unknown context ${goQuote(ctx)}`;
  if (ctx !== "" && t !== "string" && t !== "path") return "a context arg must be a string or a path";
  if (ctx === "pr" && t !== "string") return "a pr arg is a string (owner/name#123)";
  if (t === "enum" && def !== "" && !en.includes(def)) return `default ${goQuote(def)} is not one of the values`;
  if (def !== "") {
    const e = argValueError(t, en, def);
    if (e) return `default: ${e}`;
  }
  return "";
}

/** WakeArgSpec.Check. */
function wakeValueError(t: string, en: string[], v: string): string {
  if (v === "") return "empty value";
  if (Buffer.byteLength(v) > MAX_WAKE_ARG_LEN) return `longer than ${String(MAX_WAKE_ARG_LEN)} bytes`;
  if (/[\n\r]/.test(v)) return "more than one line";
  if (t === "duration") return positiveDuration(v) ? "" : `want a duration over zero (10s, 1m30s), got ${goQuote(v)}`;
  return argValueError(t, en, v);
}

/** WakeArgSpec.validate. */
function wakeArgError(a: Arg): string {
  const name = a.name ?? "";
  const t = a.type || "string";
  const en = a.enum ?? [];
  const def = a.default ?? "";
  const ctx = a.context ?? "";
  if (!validName(name)) return `name ${goQuote(name)} ${PLUGIN_NAMES.rule}`;
  if (!["string", "int", "bool", "enum", "duration"].includes(t)) return `unknown type ${goQuote(a.type ?? "")} (string, int, bool, enum or duration)`;
  if (t === "enum" && en.length === 0) return "an enum arg needs values";
  if (t !== "enum" && en.length > 0) return "enum values on a non-enum arg";
  if (a.required && def !== "") return "a required arg cannot have a default";
  if (ctx !== "" && !["thread", "pr", "project"].includes(ctx)) return `unknown context ${goQuote(ctx)} (thread, pr or project)`;
  if (ctx !== "" && t !== "string") return "a context arg must be a string";
  if (runes(a.description) > MAX_DESCRIPTION) return `description longer than ${String(MAX_DESCRIPTION)} characters`;
  if (def !== "") {
    const e = wakeValueError(t, en, def);
    if (e) return `default: ${e}`;
  }
  return "";
}

/** FrontendPath of a page: an .html file under ui/. */
const isPageEntry = (entry: string) => entry.length <= 512 && /^ui(\/[A-Za-z0-9_@-][A-Za-z0-9_@.-]*)+$/.test(entry) && entry.endsWith(".html");

/** LoadManifest: one line per problem, in its order. */
export function validateManifest(m: DecodedManifest): string[] {
  const errs: string[] = [];
  const bad = (field: string, msg: string) => errs.push(`${field}: ${msg}`);
  const name = m.name ?? "";
  const commands = m.commands ?? [];
  const surfaces = m.surfaces ?? [];
  if (!validName(name)) bad("name", `${goQuote(name)} ${PLUGIN_NAMES.rule}`);
  else if (PLUGIN_NAMES.reserved.includes(name)) bad("name", `${goQuote(name)} is reserved for Code Foundry's own commands and facts`);
  if (!SEMVER.test(m.version ?? "")) bad("version", `${goQuote(m.version ?? "")} is not a semantic version (1.2.3, no leading v)`);
  if (m.minHostVersion && !SEMVER.test(m.minHostVersion)) bad("minHostVersion", `${goQuote(m.minHostVersion)} is not a semantic version (0.31.0, no leading v)`);
  if (runes(m.displayName) > MAX_DISPLAY_NAME) bad("displayName", `longer than ${String(MAX_DISPLAY_NAME)} characters`);
  if (runes(m.description) > MAX_DESCRIPTION) bad("description", `longer than ${String(MAX_DESCRIPTION)} characters`);
  if (m.protocol !== PROTOCOL) bad("protocol", `must be ${String(PROTOCOL)}, the version that the plugin is made for`);
  const ex = frontendOnly(m) ? "" : execError(m.exec ?? []);
  if (ex) bad("exec", ex);
  if (commands.length > MAX_COMMANDS) bad("commands", `more than ${String(MAX_COMMANDS)}`);
  const seen = new Set<string>();
  commands.forEach((c, i) => {
    const f = `commands[${String(i)}]`;
    const cn = c.name ?? "";
    if (!cn.split(".").every(validName)) bad(`${f}.name`, `${goQuote(cn)}: each part between the dots ${PLUGIN_NAMES.rule}`);
    else if (cn === "show" || cn.startsWith("show.")) bad(`${f}.name`, `${goQuote(cn)} is reserved for surfaces`);
    else if (seen.has(cn)) bad(`${f}.name`, `${goQuote(cn)} declared twice`);
    seen.add(cn);
    if (!c.title || runes(c.title) > MAX_TITLE) bad(`${f}.title`, `required, at most ${String(MAX_TITLE)} characters`);
    const to = c.timeoutSeconds ?? 0;
    if (to < 0 || to > MAX_TIMEOUT) bad(`${f}.timeoutSeconds`, `must be 0 (default 30) to ${String(MAX_TIMEOUT)}`);
    const args = new Set<string>();
    (c.args ?? []).forEach((a, j) => {
      const af = `${f}.args[${String(j)}]`;
      const e = argError(a);
      if (e) bad(af, e);
      if (args.has(a.name ?? "")) bad(`${af}.name`, `${goQuote(a.name ?? "")} declared twice`);
      args.add(a.name ?? "");
    });
    for (const ph of (c.confirm ?? "").matchAll(PLACEHOLDER)) {
      if (!args.has(ph[1] ?? "")) bad(`${f}.confirm`, `names unknown arg ${goQuote(ph[1] ?? "")}`);
    }
    // validateMenus: known, once each, and an arg for each menu's item.
    const menus = new Set<string>();
    for (const menu of c.menus ?? []) {
      const want = MENU_CONTEXTS[menu];
      if (want === undefined) bad(`${f}.menus`, `unknown menu ${goQuote(menu)} (thread or pr)`);
      else if (menus.has(menu)) bad(`${f}.menus`, `${goQuote(menu)} listed twice`);
      else if (!(c.args ?? []).some((a) => a.context === want)) bad(`${f}.menus`, `${goQuote(menu)} needs an arg with context ${goQuote(want)}, which takes the ${menu === "thread" ? "thread" : "pull request"} clicked`);
      menus.add(menu);
    }
  });
  if (surfaces.length > MAX_SURFACES) bad("surfaces", `more than ${String(MAX_SURFACES)}`);
  const ids = new Set<string>();
  surfaces.forEach((s, i) => {
    const f = `surfaces[${String(i)}]`;
    if (!isPageEntry(s.entry ?? "")) bad(`${f}.entry`, "expected a package path such as ui/index.html");
    const id = s.id ?? "";
    if (!validName(id)) bad(`${f}.id`, `${goQuote(id)} ${PLUGIN_NAMES.rule}`);
    else if (ids.has(id)) bad(`${f}.id`, `${goQuote(id)} declared twice`);
    ids.add(id);
    if (!s.title || runes(s.title) > MAX_TITLE) bad(`${f}.title`, `required, at most ${String(MAX_TITLE)} characters`);
    if (s.icon && !ICON.test(s.icon)) bad(`${f}.icon`, `${goQuote(s.icon)} is not a lucide icon name`);
    if (s.provides) {
      const role = (viewRoles as Record<string, { scopes: readonly string[] } | undefined>)[s.provides];
      const instead = RETIRED_VIEWS[s.provides];
      if (!role) bad(`${f}.provides`, instead ? `${goQuote(s.provides)} is no more: ${instead}` : `unknown view ${goQuote(s.provides)}`);
      else if (!role.scopes.includes(s.scope ?? "") || s.when) bad(`${f}.provides`, `${goQuote(s.provides)} needs scope ${role.scopes.map(goQuote).join(" or ")} and no when clause`);
    }
    if (s.scope === "file" && s.provides !== "file") bad(`${f}.scope`, 'file is the scope of a surface with provides "file"');
    if (s.scope && !["global", "thread", "project", "workspace", "worktree", "pr", "item", "file"].includes(s.scope)) bad(`${f}.scope`, `unknown scope ${goQuote(s.scope)}`);
    validateFiles(f, s, bad);
    if (s.gallery && s.provides !== "file") bad(`${f}.gallery`, 'only a surface with provides "file" draws the app\'s Gallery tabs');
  });
  const wakes = m.wakes ?? [];
  if (wakes.length > MAX_WAKES) bad("wakes", `more than ${String(MAX_WAKES)}`);
  const names = new Set<string>();
  wakes.forEach((w, i) => {
    const f = `wakes[${String(i)}]`;
    const wn = w.name ?? "";
    if (!validName(wn)) bad(`${f}.name`, `${goQuote(wn)} ${PLUGIN_NAMES.rule}`);
    else if (names.has(wn)) bad(`${f}.name`, `${goQuote(wn)} declared twice`);
    names.add(wn);
    if (!w.title || runes(w.title) > MAX_TITLE) bad(`${f}.title`, `required, at most ${String(MAX_TITLE)} characters`);
    if (runes(w.description) > MAX_DESCRIPTION) bad(`${f}.description`, `longer than ${String(MAX_DESCRIPTION)} characters`);
    const args = w.args ?? [];
    if (args.length > MAX_WAKE_ARGS) bad(`${f}.args`, `more than ${String(MAX_WAKE_ARGS)}`);
    const seenArgs = new Set<string>();
    args.forEach((a, j) => {
      const af = `${f}.args[${String(j)}]`;
      const e = wakeArgError(a);
      if (e) bad(af, e);
      if (seenArgs.has(a.name ?? "")) bad(`${af}.name`, `${goQuote(a.name ?? "")} declared twice`);
      seenArgs.add(a.name ?? "");
    });
  });
  if (m.skills) {
    const e = skillsDirError(m.skills);
    if (e) bad("skills", e);
  }
  return errs;
}

/** pluginsdk's validateSkillsDir: a folder of the package, below its top. */
function skillsDirError(dir: string): string {
  const parts: string[] = [];
  for (const part of dir.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === ".." && parts.length > 0 && parts[parts.length - 1] !== "..") parts.pop();
    else parts.push(part);
  }
  if (dir.startsWith("/") || dir.startsWith("~")) return `${goQuote(dir)} must be relative to the package directory`;
  if (parts[0] === "..") return `${goQuote(dir)} leaves the package directory`;
  if (parts.length === 0) return "expected a folder of the package, such as skills";
  if (dir.includes("\\")) return `${goQuote(dir)}: use / between folders`;
  return "";
}

/**
 * ParseManifest of a text whose JSON syntax is good: the decoded manifest and its
 * warnings, or encoding/json's type error (`json: cannot unmarshal …`).
 */
/**
 * foreignManifest: a manifest made for another protocol than PROTOCOL, with none, or for a newer
 * release than host, read as far as its fields have today's shapes; null for any other, which
 * LoadManifest reads. Its syntax is known to be good.
 */
export function foreignManifest(text: string, host: string): DecodedManifest | null {
  const top = readJSON(text);
  if (top.k !== "object") return null;
  let made: { protocol?: number; minHostVersion?: string };
  try {
    made = decode(top, { struct: "Protocol" }, "Go value") as typeof made;
  } catch {
    return null;
  }
  if (made.protocol === PROTOCOL && !needsNewer(made.minHostVersion, host)) return null;
  return decode(top, S("Manifest"), "Go value", true) as DecodedManifest;
}

export function parseManifest(text: string): { ok: true; m: DecodedManifest; warnings: string[] } | { ok: false; err: string } {
  const top = readJSON(text);
  try {
    const m = (decode(top, S("Manifest"), "Go value") ?? {}) as DecodedManifest;
    return { ok: true, m, warnings: warningsOf(top) };
  } catch (e) {
    if (e instanceof TypeError_) return { ok: false, err: e.message };
    throw e;
  }
}

/** validateFiles (manifest.go): the files a surface is for. */
function validateFiles(f: string, s: Surf, bad: (field: string, msg: string) => void): void {
  const files = s.files;
  if (files === undefined || files === null) return;
  const whole = s.provides !== "file" ? 'only a surface with provides "file" says which files it is for'
    : files.length === 0 ? "empty: leave files out for every file"
    : files.length > MAX_FILE_GLOBS ? `more than ${String(MAX_FILE_GLOBS)}` : "";
  if (whole) {
    bad(`${f}.files`, whole);
    return;
  }
  const seen = new Set<string>();
  files.forEach((g, i) => {
    const problem = fileGlobProblem(g);
    if (problem) bad(`${f}.files[${String(i)}]`, problem);
    else if (seen.has(g.toLowerCase())) bad(`${f}.files[${String(i)}]`, `${goQuote(g)} declared twice (case does not count)`);
    seen.add(g.toLowerCase());
  });
}
