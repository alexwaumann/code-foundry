/**
 * The arguments and the result of a page's read or action as pluginsdk/pageapi declares them,
 * from what cmd/pageapigen writes: src/api/pageOperations.ts and mock/gen/page-operations.json.
 */
import { readFileSync } from "node:fs";
import { movedFields, pageOperations, sharedArgs, type PageArg } from "../src/api/pageOperations";
import { goQuote } from "./invoke";
import { pageReadRefused } from "./pageReadFailed";

interface Field { name: string; type: string; optional?: boolean; empty?: boolean }
const declared = JSON.parse(readFileSync(new URL("./gen/page-operations.json", import.meta.url), "utf8")) as {
  operations: Record<string, { result?: string; was?: Record<string, string> }>;
  types: Record<string, { fields?: Field[]; values?: string[] }>;
  keepsValue: string[];
};

/** pageapi.ErrorCode.KeepsValue: whether a watch that fails with the code still has its last value. */
export const keepsValue = (code: string) => declared.keepsValue.includes(code);

/** The manager's check of a page's arguments (internal/store/plugin provider.go decodeArgs). `thread` is the caller's own, if it is in one. */
export function declaredArgs(name: string, json: string, thread = ""): Record<string, unknown> {
  const { args = {}, argsLimit = sharedArgs } = pageOperations.get(name) ?? {};
  let data: unknown;
  try { data = Buffer.byteLength(json) <= argsLimit ? JSON.parse(json) : null; } catch { data = null; }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw pageReadRefused(`expected an argument object of at most ${String(argsLimit >> 10)} KiB`);
  const given = { ...data } as Record<string, unknown>;
  // A text with a limit of its own takes no room from the others.
  const own = Object.keys(args).filter((key) => args[key]?.max);
  const rest = Object.entries(given).filter(([key]) => !own.includes(key));
  if (own.length && Buffer.byteLength(JSON.stringify(Object.fromEntries(rest))) > sharedArgs) {
    throw pageReadRefused(`the arguments other than ${own.join(" and ")} exceed ${String(sharedArgs >> 10)} KiB`);
  }
  // A page may be from before an argument had its name.
  for (const [was, now] of Object.entries(declared.operations[name]?.was ?? {})) {
    if (given[was] === undefined || given[now] !== undefined) continue;
    given[now] = given[was];
    Reflect.deleteProperty(given, was);
  }
  onlyDeclared(name, given, args);
  for (const [key, arg] of Object.entries(args)) {
    if (given[key] !== undefined) checkArg(name, key, given[key], arg);
    else if (arg.required) throw pageReadRefused(`${name} needs ${goQuote(key)}`);
    if (!arg.thread || given[key]) continue;
    if (!thread) throw pageReadRefused(`${name} needs a thread`);
    given[key] = thread;
  }
  return given;
}

function onlyDeclared(what: string, given: object, args: Readonly<Record<string, PageArg>>) {
  for (const key of Object.keys(given)) if (!Object.hasOwn(args, key)) throw pageReadRefused(`${what} does not accept ${goQuote(key)}`);
}

/** The manager's checkArg: a plain value, a list of strings, or an object of plain values. */
function checkArg(op: string, name: string, value: unknown, arg: PageArg) {
  if (arg.values && !arg.required && value === "") return; // a form's empty choice: none
  if (!isType(value, arg)) throw pageReadRefused(`invalid ${op} argument ${goQuote(name)}`);
  if (arg.values && !arg.values.includes(value as string)) {
    throw pageReadRefused(`invalid ${op} argument ${goQuote(name)}: expected one of [${arg.values.map(goQuote).join(" ")}]`);
  }
  if (arg.min !== undefined && Number(value) < arg.min) {
    throw pageReadRefused(`invalid ${op} argument ${goQuote(name)}: expected at least ${String(arg.min)}`);
  }
  if (arg.max && Array.from(String(value)).length > arg.max) {
    throw pageReadRefused(`invalid ${op} argument ${goQuote(name)}: expected at most ${String(arg.max)} characters`);
  }
  if (!arg.fields) return;
  const given = value as Record<string, unknown>;
  onlyDeclared(`${op} ${name}`, given, arg.fields);
  for (const [key, member] of Object.entries(arg.fields)) {
    if (given[key] !== undefined) checkArg(op, `${name}.${key}`, given[key], member);
    else if (member.required) throw pageReadRefused(`${op} argument ${goQuote(name)} needs ${goQuote(key)}`);
  }
}

function isType(value: unknown, { type }: PageArg): boolean {
  if (type === "strings") return Array.isArray(value) && value.every((v) => typeof v === "string");
  if (type === "object") return !!value && typeof value === "object" && !Array.isArray(value);
  return typeof value === type && (typeof value !== "number" || (Number.isInteger(value) && Math.abs(value) <= 2147483647));
}

/** Value as the declared result: the fields a page gets and no other, one that is always
 * there with its zero value, one that is optional left out when it has none. An action or a
 * navigation without a result gives null. */
export function declaredResult(name: string, value: unknown): unknown {
  const result = declared.operations[name]?.result;
  if (pageOperations.has(name) && pageOperations.get(name)?.kind !== "read" && (!result || value === undefined || value === null)) return null;
  if (result) return shaped(result, value, name);
  throw new Error(`${name} is no operation of pluginsdk/pageapi`);
}

/** The same for an event about what a read returns: type is the name of the read's result. */
export const declaredValue = (type: string, value: unknown) => shaped(type, value, type);

function shaped(type: string, value: unknown, at: string): unknown {
  if (type.endsWith("[]")) {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) throw new Error(`${at} is no list`);
    return value.map((v, i) => shaped(type.slice(0, -2), v, `${at}[${String(i)}]`));
  }
  const spec = declared.types[type];
  if (spec?.fields) {
    const from = (value ?? {}) as Record<string, unknown>;
    return Object.fromEntries(spec.fields.flatMap((f) => {
      const given = from[f.name];
      if (f.optional && (f.empty ? given === undefined || given === null : empty(given))) return [];
      return [[f.name, shaped(f.type, given, `${at}.${f.name}`)]];
    }));
  }
  if (spec?.values) {
    if (typeof value === "string" && spec.values.includes(value)) return value;
    throw new Error(`${at}: ${JSON.stringify(value)} is not a ${type}`);
  }
  if (type === "time") return wireTime(String(value));
  const zero = type === "number" ? 0 : type === "boolean" ? false : "";
  if (value !== undefined && typeof value !== typeof zero) throw new Error(`${at}: ${JSON.stringify(value)} is not a ${type}`);
  return value ?? zero;
}

/** What to keep of an object's members: true is all of one, anything else what to keep of it in turn. */
interface Selected { [name: string]: true | Selected }

/**
 * What the `select` of a read or a watch leaves of its declared result, the paths checked as the
 * manager does (internal/store/plugin selection.go). No path is the whole result.
 */
export function declaredSelection(name: string, paths: readonly string[] = []): (result: unknown) => unknown {
  if (!paths.length) return (result) => result;
  if (paths.length > 512) throw pageReadRefused("select takes at most 512 fields");
  const fields: Selected = {};
  for (const path of paths) {
    if (Buffer.byteLength(path) > 256) throw pageReadRefused("a path of select is at most 256 characters");
    const names = path.split(".");
    if (!declares(declared.operations[name]?.result ?? "", names)) throw pageReadRefused(undeclared(name, path));
    let at: Selected | true = fields;
    for (const [i, key] of names.entries()) {
      if (at === true) break; // something above it is kept whole
      at = i === names.length - 1 ? at[key] = true : at[key] ??= {};
    }
  }
  return (result) => only(fields, result);
}

/** The manager's undeclared: why path cannot be selected, and where what was there is now. */
function undeclared(name: string, path: string): string {
  const now = moved(name, path).filter((to) => declares(declared.operations[name]?.result ?? "", to.split(".")));
  if (!now.length) return `${name} has no field ${goQuote(path)} to select`;
  return `${name} has no field ${goQuote(path)} any more: select ${now.map(goQuote).join(" and ")}`;
}

/** Operation.Moved of pluginsdk/pageapi. */
function moved(name: string, path: string): readonly string[] {
  const fields = movedFields[name] ?? {};
  const [was = ""] = Object.keys(fields).filter((from) => path === from || path.startsWith(from + ".")).sort((a, b) => b.length - a.length);
  const now = fields[was] ?? [];
  return was === path ? now : now.slice(0, 1).map((to) => to + path.slice(was.length));
}

function declares(type: string, [name, ...below]: string[]): boolean {
  const field = declared.types[type.replace(/(\[\])+$/, "")]?.fields?.find((f) => f.name === name);
  return !!field && (!below.length || declares(field.type, below));
}

function only(fields: Selected | true | undefined, value: unknown): unknown {
  if (fields === true || !value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => only(fields, v));
  return Object.fromEntries(Object.entries(value).filter(([key]) => fields && Object.hasOwn(fields, key)).map(([key, v]) => [key, only(fields?.[key], v)]));
}

const empty = (v: unknown) => v === undefined || v === null || v === "" || v === 0 || v === false || (Array.isArray(v) && !v.length);

/** A time as protobuf's JSON spells it: no fraction, or 3, 6 or 9 digits. */
function wireTime(text: string): string {
  return text.replace(/\.(\d+)(?=Z$)/, (_, digits: string) => {
    const kept = digits.replace(/0+$/, "");
    return kept && "." + kept.padEnd(Math.ceil(kept.length / 3) * 3, "0");
  });
}
