/**
 * A page read's arguments and result as pluginsdk/pageapi declares them, from what
 * cmd/pageapigen writes: src/api/pageOperations.ts and mock/gen/page-reads.json.
 */
import { readFileSync } from "node:fs";
import { pageOperations, type PageArg } from "../src/api/pageOperations";
import { goQuote } from "./invoke";
import { pageReadRefused } from "./pageReadFailed";

interface Field { name: string; type: string; optional?: boolean; empty?: boolean }
const declared = JSON.parse(readFileSync(new URL("./gen/page-reads.json", import.meta.url), "utf8")) as {
  reads: Record<string, { result: string; was?: Record<string, string> }>;
  types: Record<string, { fields?: Field[]; values?: string[] }>;
};

/** The manager's check of a page's arguments (internal/store/plugin provider.go decodeArgs). */
export function declaredArgs(name: string, json: string): Record<string, unknown> {
  let data: unknown;
  try { data = Buffer.byteLength(json) <= 8192 ? JSON.parse(json) : null; } catch { data = null; }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw pageReadRefused("expected an argument object of at most 8 KiB");
  const given = { ...data } as Record<string, unknown>;
  // A page may be from before an argument had its name.
  for (const [was, now] of Object.entries(declared.reads[name]?.was ?? {})) {
    if (given[was] === undefined || given[now] !== undefined) continue;
    given[now] = given[was];
    Reflect.deleteProperty(given, was);
  }
  const args = pageOperations.get(name)?.args ?? {};
  onlyDeclared(name, given, args);
  for (const [key, arg] of Object.entries(args)) {
    if (given[key] !== undefined) checkArg(name, key, given[key], arg);
    else if (arg.required) throw pageReadRefused(`${name} needs ${goQuote(key)}`);
  }
  if (pageOperations.get(name)?.needs === "thread" && !given.id) throw pageReadRefused(`${name} needs a thread`);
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
 * there with its zero value, one that is optional left out when it has none. */
export function declaredResult(name: string, value: unknown): unknown {
  const result = declared.reads[name]?.result;
  if (!result) throw new Error(`${name} is not a read of pluginsdk/pageapi`);
  return shaped(result, value, name);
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

const empty = (v: unknown) => v === undefined || v === null || v === "" || v === 0 || v === false || (Array.isArray(v) && !v.length);

/** A time as protobuf's JSON spells it: no fraction, or 3, 6 or 9 digits. */
function wireTime(text: string): string {
  return text.replace(/\.(\d+)(?=Z$)/, (_, digits: string) => {
    const kept = digits.replace(/0+$/, "");
    return kept && "." + kept.padEnd(Math.ceil(kept.length / 3) * 3, "0");
  });
}
