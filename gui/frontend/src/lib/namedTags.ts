/**
 * Tags that name a record by its id, with the label it had when it was inserted, and that
 * register themselves here rather than adding a case to each place that reads tags: an artifact
 * (lib/artifactTag.ts). A kind adds its name to NamedTagKinds (declaration merging) and calls
 * registerNamedTag once, from its module, which lib/prompt.ts imports.
 *
 * Its token is `[<label>](<scheme><id>)`; Claude gets its projection, which the daemon completes
 * (internal/store/thread refs.go).
 */

/** The registered kinds, by name. A kind's module adds itself: `interface NamedTagKinds { artifact: true }`. */
// oxlint-disable-next-line typescript/no-empty-object-type -- empty here: each kind's module fills it (declaration merging)
export interface NamedTagKinds {}

export type NamedTagKind = Extract<keyof NamedTagKinds, string>;

/** A named tag in the composer's text. */
export interface NamedTag {
  tagKind: NamedTagKind;
  id: string;
  name: string;
}

export interface NamedTagSpec {
  kind: NamedTagKind;
  /** The URL scheme of its token, "cf-artifact://". */
  scheme: string;
  /** What Claude gets for it, before the daemon completes it. */
  projection(label: string, id: string): string;
  /** The word for one, lower case, in a tooltip: "artifact". */
  noun: string;
}

const specs = new Map<string, NamedTagSpec>();

/** Adds a kind. A second registration of a kind replaces the first (a module loaded again in a test). */
export function registerNamedTag(spec: NamedTagSpec): void {
  specs.set(spec.kind, spec);
}

/** The spec of a kind, by its name. */
export function namedTagSpec(kind: string): NamedTagSpec | undefined {
  return specs.get(kind);
}

/** The spec of a kind, by its token's scheme ("cf-artifact"). */
export function namedTagByScheme(scheme: string): NamedTagSpec | undefined {
  for (const s of specs.values()) if (s.scheme === `${scheme}://`) return s;
  return undefined;
}

/** Whether a tag is a named one. */
export function isNamedTag<T extends { tagKind: string }>(tag: T): tag is Extract<T, { tagKind: NamedTagKind }> {
  return specs.has(tag.tagKind);
}

/** A label safe inside a token and a projection's quotes: no brackets, quotes or newlines; the id when blank. */
export function namedTagLabel(name: string, id: string): string {
  return name.replace(/["[\]\r\n]+/g, " ").replace(/\s+/g, " ").trim() || id;
}
