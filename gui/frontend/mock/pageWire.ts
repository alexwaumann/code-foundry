import { create, ScalarType, toJson, type DescMessage, type MessageInitShape } from "@bufbuild/protobuf";

type Json = Record<string, unknown>;

/**
 * A message as the page reads that are made from one have it: every field, also one with its
 * zero value, an int64 as a number, and "" for an enum that says nothing.
 */
export const wire = <D extends DescMessage>(schema: D, init: MessageInitShape<D>): Json =>
  plain(schema, toJson(schema, create(schema, init), { alwaysEmitImplicit: true }) as Json);

const LONG = new Set([ScalarType.INT64, ScalarType.UINT64]);

function plain(schema: DescMessage, value: Json): Json {
  const out = { ...value };
  for (const field of schema.fields) {
    const v = out[field.jsonName];
    if (v === undefined) continue;
    if (field.fieldKind === "scalar" && LONG.has(field.scalar)) out[field.jsonName] = Number(v);
    if (field.fieldKind === "enum" && v === field.enum.values.find((e) => e.number === 0)?.name) out[field.jsonName] = "";
    // A time is a string.
    if (field.message && field.fieldKind === "message" && typeof v === "object") out[field.jsonName] = plain(field.message, v as Json);
    if (field.fieldKind === "list" && field.listKind === "message" && Array.isArray(v)) {
      out[field.jsonName] = v.map((m) => (typeof m === "object" ? plain(field.message, m as Json) : m as unknown));
    }
  }
  return out;
}
