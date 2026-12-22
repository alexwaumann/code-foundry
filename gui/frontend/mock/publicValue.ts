/**
 * The words of the public contract for the app's own enums (internal/publicvalue): pages, flags
 * and wakes say "attention" and "checks-done", the messages and the mock's world keep their names.
 */
import { create, toJson, type DescEnum, type DescField, type DescMessage, type JsonWriteOptions, type MessageInitShape } from "@bufbuild/protobuf";

type Json = Record<string, unknown>;

/** Values that have another word in the contract than in their name. */
const OTHERS: Readonly<Record<string, string>> = {
  THREAD_STATUS_NEEDS_ATTENTION: "attention",
  TOOL_CALL_STATUS_ERROR: "failed",
  SEARCH_STATUS_STOPPED: "cancelled",
  DICTATION_END_REASON_ERROR: "failed",
  PLUGIN_DEV_BUILD_STATE_OK: "done",
  // As flags, when facts and the names of operations call it.
  THREAD_SUBSCRIPTION_TARGET_PULL_REQUEST: "pr",
  DIFF_SIDE_LEFT: "base",
  DIFF_SIDE_RIGHT: "head",
  // Zero means something here: it is of a public marketplace.
  SKILL_TIER_UNSPECIFIED: "public",
};

/** Words that the contract spells or calls otherwise. */
const OTHER_WORDS: Readonly<Record<string, string>> = {
  canceled: "cancelled", followup: "follow-up", needs: "attention", "needs-attention": "attention", succeeded: "done",
};

/** A word of one of the stores as the contract has it: "checks_done" is "checks-done". */
export function publicWord(stored: string): string {
  const word = stored.toLowerCase().replace(/[_ ]/g, "-");
  return OTHER_WORDS[word] ?? word;
}

const prefixes = new Map<DescEnum, string>();

/** An enum's value, given by its full name or its number; "" for one that stands for none. */
export function publicValue(desc: DescEnum, value: string | number | undefined): string {
  const v = desc.values.find((e) => (typeof value === "number" ? e.number : e.name) === (value ?? 0));
  if (!v) return "";
  const other = OTHERS[v.name];
  if (other) return other;
  if (v.number === 0) return "";
  let prefix = prefixes.get(desc);
  if (prefix === undefined) prefixes.set(desc, (prefix = desc.values.find((e) => e.number === 0)?.name.replace(/UNSPECIFIED$/, "") ?? ""));
  return publicWord(v.name.slice(prefix.length));
}

/** The number of the value that the contract spells as word, or undefined. */
export const parsePublic = (desc: DescEnum, word: string): number | undefined =>
  word === "" ? undefined : desc.values.find((e) => publicValue(desc, e.number) === word)?.number;

/** A message as JSON with its enums in the contract's words, "" where one says nothing. */
export const publicJson = <D extends DescMessage>(schema: D, init: MessageInitShape<D>, options?: Partial<JsonWriteOptions>): Json =>
  inMessage(schema, toJson(schema, create(schema, init), options) as Json);

function inMessage(schema: DescMessage, value: Json): Json {
  const out = { ...value };
  for (const field of schema.fields) {
    const v = out[field.jsonName];
    if (v !== undefined) out[field.jsonName] = inField(field, v);
    // The first value is not written, but this one means something.
    else if (field.fieldKind === "enum" && publicValue(field.enum, 0)) out[field.jsonName] = publicValue(field.enum, 0);
  }
  return out;
}

function inField(field: DescField, v: unknown): unknown {
  const one = (x: unknown) => {
    if (field.enum) return publicValue(field.enum, x as string);
    // A time is a string.
    return field.message && typeof x === "object" && x ? inMessage(field.message, x as Json) : x;
  };
  if (field.fieldKind === "list") return (v as unknown[]).map(one);
  if (field.fieldKind === "map") return Object.fromEntries(Object.entries(v as Json).map(([k, x]) => [k, one(x)]));
  return one(v);
}
