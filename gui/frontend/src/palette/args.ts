import { callOf, type ArgSpecView, type CommandView } from "@/api/command";
import { liveArgOf } from "./liveArgs";

/**
 * Args the palette prompts for: required ones, plus enums (a pick list costs one Enter on
 * the highlighted default, and is how thread.new offers model/effort from its ArgSpec),
 * plus the one a live pick list asks for (palette/liveArgs: Switch Space's space, Delete
 * Theme's theme). A command with a live list asks for no enum: the one picked has its own (Run
 * Action's mode, Edit Action's icon, which its editor shows). Other optional args take daemon defaults. Of a command with rows the rows
 * say which optional args are asked (command.Row.Ask), and one a row gives is not asked but
 * where it says so, with what it gives as the default.
 */
export function promptedArgs(c: CommandView): ArgSpecView[] {
  const live = liveArgOf(callOf(c));
  const given = c.given ?? {};
  return c.args
    .filter((a) => (a.required && !(a.name in given)) || (c.asks ? c.asks.includes(a.name) : live === undefined && a.type === "enum" && !PLACE_ENUMS.has(a.name)) || a.name === live)
    .map((a) => (a.name in given ? { ...a, defaultValue: given[a.name] ?? "" } : a));
}

/**
 * The enums of where a verb puts a tab (internal/command's placeArgs: --edge with --beside, and
 * --outer). A tab that the palette opens goes where the placement rules say, so it asks neither,
 * as it asks none of the other place args (Show MCP Servers).
 */
const PLACE_ENUMS: ReadonlySet<string> = new Set(["edge", "outer"]);

/** Pick-list value for "leave this optional arg unset" (an enum without a default). */
export const UNSET_CHOICE = "__unset";

export type ArgResult = { ok: true; value: string } | { ok: false; error: string };

const truthy = new Set(["true", "yes", "y", "1", "on"]);
const falsy = new Set(["false", "no", "n", "0", "off"]);

/**
 * Validates and normalizes one raw palette input for an arg. Paths lose a trailing slash
 * and are otherwise passed through: "~" expansion happens daemon-side.
 */
export function validateArg(spec: ArgSpecView, raw: string): ArgResult {
  if (raw === UNSET_CHOICE && !spec.required) return { ok: true, value: "" };
  const v = spec.type === "string" ? raw : raw.trim();
  if (v === "") {
    if (spec.defaultValue !== "") return { ok: true, value: spec.defaultValue };
    return spec.required ? { ok: false, error: `${spec.name} is required` } : { ok: true, value: "" };
  }
  switch (spec.type) {
    case "int":
      return /^-?\d+$/.test(v) ? { ok: true, value: String(Number.parseInt(v, 10)) } : { ok: false, error: `${spec.name} must be a whole number` };
    case "bool": {
      const lower = v.toLowerCase();
      if (truthy.has(lower)) return { ok: true, value: "true" };
      if (falsy.has(lower)) return { ok: true, value: "false" };
      return { ok: false, error: `${spec.name} must be true or false` };
    }
    case "enum":
      return spec.enumValues.includes(v)
        ? { ok: true, value: v }
        : { ok: false, error: `${spec.name} must be one of ${spec.enumValues.join(", ")}` };
    case "string":
      return { ok: true, value: v };
    case "path":
      // Completion leaves a trailing slash ("~/src/app/"); "/" itself stays.
      return { ok: true, value: v.replace(/(.)\/+$/, "$1") };
  }
}

/** Fixed choices to list for an arg, or null for free text. */
export function argChoices(spec: ArgSpecView): string[] | null {
  if (spec.type === "enum") return !spec.required && spec.defaultValue === "" ? [UNSET_CHOICE, ...spec.enumValues] : spec.enumValues;
  if (spec.type === "bool") return spec.defaultValue === "true" ? ["true", "false"] : ["false", "true"];
  return null;
}

export interface ArgPrompt {
  command: CommandView;
  specs: ArgSpecView[];
  index: number;
  values: Record<string, string>;
}

export type ArgStep = { kind: "next"; prompt: ArgPrompt } | { kind: "done"; values: Record<string, string> } | { kind: "error"; error: string };

export function startPrompt(command: CommandView): ArgPrompt {
  return { command, specs: promptedArgs(command), index: 0, values: { ...command.given } };
}

/** Applies the input for the current arg and advances. */
export function submitArg(p: ArgPrompt, raw: string): ArgStep {
  const spec = p.specs[p.index];
  if (!spec) return { kind: "done", values: p.values };
  const r = validateArg(spec, raw);
  if (!r.ok) return { kind: "error", error: r.error };
  // An optional arg left empty is not sent, so the daemon applies its own default.
  const values = r.value === "" && !spec.required ? { ...p.values } : { ...p.values, [spec.name]: r.value };
  if (p.index + 1 >= p.specs.length) return { kind: "done", values };
  return { kind: "next", prompt: { ...p, index: p.index + 1, values } };
}

/** Goes back one arg; null when already at the first (leave arg mode). */
export function previousArg(p: ArgPrompt): ArgPrompt | null {
  if (p.index === 0) return null;
  const prev = p.specs[p.index - 1];
  const values = Object.fromEntries(Object.entries(p.values).filter(([k]) => k !== prev?.name));
  return { ...p, index: p.index - 1, values };
}

/** Groups commands by category, categories and commands sorted by title. */
export function groupByCategory(commands: readonly CommandView[]): [string, CommandView[]][] {
  const groups = new Map<string, CommandView[]>();
  for (const c of commands) {
    const list = groups.get(c.category);
    if (list) list.push(c);
    else groups.set(c.category, [c]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([cat, list]) => [cat, list.sort((a, b) => a.title.localeCompare(b.title))]);
}
